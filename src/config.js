'use strict';
// Builds a sing-box (1.12.x) config for a node.
const CHAIN = ['vless', 'vmess', 'trojan', 'ssh', 'shadowsocks', 'socks', 'http', 'hysteria', 'hysteria2', 'tuic', 'anytls'];
const alpnOf = n => (n.alpn ? n.alpn.split(',').map(s => s.trim()).filter(Boolean) : undefined);

function tlsOf(n) {
  if (n.security !== 'tls' && n.security !== 'reality') return undefined;
  const t = { enabled: true, server_name: n.sni || n.host || n.server };
  if (n.insecure) t.insecure = true;
  if (alpnOf(n)) t.alpn = alpnOf(n);
  if (n.security === 'reality') {
    t.reality = { enabled: true, public_key: n.pbk, short_id: n.sid || '' };
    t.utls = { enabled: true, fingerprint: n.fp || 'chrome' };
  } else if (n.fp) t.utls = { enabled: true, fingerprint: n.fp };
  return t;
}
// for protocols that always run over TLS/QUIC
function tlsReq(n, defAlpn) {
  const t = { enabled: true, server_name: n.sni || n.host || n.server };
  if (n.insecure) t.insecure = true;
  const a = alpnOf(n) || defAlpn; if (a) t.alpn = a;
  return t;
}

function transportOf(n) {
  const h = n.host || undefined, net = (n.net || '').toLowerCase();
  switch (net) {
    case '': case 'tcp': return undefined;
    case 'ws': {
      const t = { type: 'ws', headers: h ? { Host: h } : undefined }, p = n.path || '/', m = p.match(/^(.*?)\?(?:.*&)?ed=(\d+)/);
      if (m) { t.path = m[1] || '/'; t.max_early_data = +m[2]; t.early_data_header_name = 'Sec-WebSocket-Protocol'; } else t.path = p;
      return t;
    }
    case 'grpc': return { type: 'grpc', service_name: n.path || '' };
    case 'httpupgrade': return { type: 'httpupgrade', path: n.path || '/', host: h };
    case 'h2': case 'http': return { type: 'http', path: n.path || '/', host: h ? h.split(',') : undefined };
  }
  throw new Error('UNSUPPORTED:' + net);   // xhttp, kcp, quic... are not available in sing-box
}

const hop = n => (n.ports ? { server_ports: [String(n.ports).replace('-', ':')] } : {});

function outbound(n) {
  const b = { tag: 'proxy', server: n.server, server_port: n.port };
  switch (n.type) {
    case 'vless': return { ...b, type: 'vless', uuid: n.uuid, flow: (!n.net || n.net === 'tcp') ? (n.flow || undefined) : undefined, packet_encoding: 'xudp', tls: tlsOf(n), transport: transportOf(n) };
    case 'vmess': return { ...b, type: 'vmess', uuid: n.uuid, security: n.scy || 'auto', alter_id: n.aid || 0, tls: tlsOf(n), transport: transportOf(n) };
    case 'trojan': return { ...b, type: 'trojan', password: n.password, tls: tlsOf(n) || { enabled: true, server_name: n.sni || n.server }, transport: transportOf(n) };
    case 'ssh': return { ...b, type: 'ssh', user: n.user, password: n.password || undefined, private_key: n.privateKey || undefined };
    case 'shadowsocks': return { ...b, type: 'shadowsocks', method: n.method, password: n.password, plugin: n.plugin || undefined, plugin_opts: n.pluginOpts || undefined };
    case 'socks': return { ...b, type: 'socks', version: '5', username: n.user || undefined, password: n.password || undefined };
    case 'http': return { ...b, type: 'http', username: n.user || undefined, password: n.password || undefined, tls: n.security === 'tls' ? tlsReq(n) : undefined };
    case 'hysteria2': return { ...b, ...hop(n), type: 'hysteria2', password: n.password, up_mbps: n.up || undefined, down_mbps: n.down || undefined,
      obfs: n.obfsPassword ? { type: 'salamander', password: n.obfsPassword } : undefined, tls: tlsReq(n) };
    case 'hysteria': return { ...b, ...hop(n), type: 'hysteria', auth_str: n.auth || undefined, up_mbps: n.up || 100, down_mbps: n.down || 100, obfs: n.obfs || undefined, tls: tlsReq(n) };
    case 'tuic': return { ...b, type: 'tuic', uuid: n.uuid, password: n.password || undefined, congestion_control: n.cc || 'bbr', udp_relay_mode: n.udpMode || 'native', tls: tlsReq(n, ['h3']) };
    case 'anytls': return { ...b, type: 'anytls', password: n.password, tls: tlsReq(n) };
  }
  throw new Error('Unsupported type: ' + n.type);
}

const TUN_V4 = '172.19.0.1/30', TUN_V6 = 'fdfe:dcba:9876::1/126';

function wgEndpoint(n) {
  return { type: 'wireguard', tag: 'proxy', address: n.address, private_key: n.privateKey, mtu: n.mtu || 1280,
    peers: [{ address: n.server, port: n.port, public_key: n.publicKey, pre_shared_key: n.psk || undefined, allowed_ips: ['0.0.0.0/0', '::/0'] }] };
}

// split-routing helpers -------------------------------------------------
function directRules(s) {
  const dom = [], cidr = [];
  if (s.bypassIr) dom.push('ir');
  for (const raw of String(s.directList || '').split(/[\s,;]+/)) {
    const x = raw.trim().toLowerCase(); if (!x) continue;
    if (/^[0-9a-f:.]+\/\d{1,3}$/.test(x)) cidr.push(x);
    else if (/^\d{1,3}(\.\d{1,3}){3}$/.test(x)) cidr.push(x + '/32');
    else if (/^[a-z0-9*._-]+$/.test(x)) dom.push(x.replace(/^\*?\./, ''));
  }
  const apps = String(s.bypassApps || '').split(/[\r\n,;]+/).map(a => a.trim()).filter(a => /^[\w .()-]+\.exe$/i.test(a));
  return { dom, cidr, apps };
}

function buildSingbox(n, s, all = []) {
  const boot = !s.bootstrapDns || s.bootstrapDns === 'system' ? { type: 'local', tag: 'bootstrap' } : { type: 'https', tag: 'bootstrap', server: s.bootstrapDns };
  const cfg = {
    log: { level: 'info', timestamp: false },
    dns: {
      servers: [
        { type: 'https', tag: 'remote', server: s.dns || '1.1.1.1', detour: 'proxy' }, // all lookups go through the tunnel
        boot                                                                            // only resolves the VPN server's own hostname
      ],
      final: 'remote', strategy: 'prefer_ipv4'
    },
    inbounds: [{ type: 'mixed', tag: 'mixed-in', listen: '127.0.0.1', listen_port: s.port }],
    outbounds: [{ type: 'direct', tag: 'direct' }],
    route: {
      auto_detect_interface: true, default_domain_resolver: 'bootstrap', final: 'proxy',
      rules: [{ action: 'sniff' }, { protocol: 'dns', action: 'hijack-dns' }]
    }
  };
  if (s.apiPort) cfg.experimental = { clash_api: { external_controller: `127.0.0.1:${s.apiPort}`, secret: s.apiSecret } }; // live traffic stats
  if (s.shareLan) { // separate listener so local apps never need the LAN password
    const lan = { type: 'mixed', tag: 'lan-in', listen: s.lanListen || '0.0.0.0', listen_port: s.lanPort };
    if (s.lanUser && s.lanPass) lan.users = [{ username: s.lanUser, password: s.lanPass }];
    cfg.inbounds.push(lan);
  }
  if (n.type === 'wireguard') cfg.endpoints = [wgEndpoint(n)];
  else if (n.type === 'relay') {
    const hops = (n.chain || []).map(id => all.find(x => x.id === id)).filter(Boolean);
    if (hops.length < 2 || hops.some(h => !CHAIN.includes(h.type))) throw new Error('RELAY_INVALID');
    hops.forEach((h, i) => {
      const o = outbound(h); o.tag = i === hops.length - 1 ? 'proxy' : 'hop' + i;
      if (i > 0) o.detour = 'hop' + (i - 1);
      cfg.outbounds.push(o);
    });
  } else cfg.outbounds.push(outbound(n));

  const d = directRules(s), r = cfg.route.rules;
  if (s.mode === 'tun') {
    // IPv4 + IPv6 both enter the tunnel: no IPv6 leak. strict_route blocks DNS/route bypass on Windows.
    cfg.inbounds.push({ type: 'tun', tag: 'tun-in', address: [TUN_V4, TUN_V6], auto_route: true, strict_route: true,
      stack: ['mixed', 'system', 'gvisor'].includes(s.tunStack) ? s.tunStack : 'mixed' });
    if (d.apps.length) { cfg.route.find_process = true; r.push({ process_name: d.apps, outbound: 'direct' }); }
    if (s.bypassLan) r.push({ ip_is_private: true, outbound: 'direct' });
  }
  if (d.dom.length) { r.push({ domain_suffix: d.dom, outbound: 'direct' }); cfg.dns.rules = [{ domain_suffix: d.dom, server: 'bootstrap' }]; }
  if (d.cidr.length) r.push({ ip_cidr: d.cidr, outbound: 'direct' });
  return cfg;
}

module.exports = { buildSingbox, CHAIN };
