'use strict';
// Builds a sing-box (1.12.x) config for a node.
function tlsOf(n) {
  if (n.security !== 'tls' && n.security !== 'reality') return undefined;
  const t = { enabled: true, server_name: n.sni || n.host || n.server };
  if (n.insecure) t.insecure = true;
  if (n.alpn) t.alpn = n.alpn.split(',').map(s => s.trim());
  if (n.security === 'reality') {
    t.reality = { enabled: true, public_key: n.pbk, short_id: n.sid || '' };
    t.utls = { enabled: true, fingerprint: n.fp || 'chrome' };
  } else if (n.fp) t.utls = { enabled: true, fingerprint: n.fp };
  return t;
}

function transportOf(n) {
  const h = n.host || undefined;
  switch (n.net) {
    case 'ws': return { type: 'ws', path: n.path || '/', headers: h ? { Host: h } : undefined };
    case 'grpc': return { type: 'grpc', service_name: n.path || '' };
    case 'httpupgrade': return { type: 'httpupgrade', path: n.path || '/', host: h };
    case 'h2': case 'http': return { type: 'http', path: n.path || '/', host: h ? h.split(',') : undefined };
  }
  return undefined;
}

function outbound(n) {
  const b = { tag: 'proxy', server: n.server, server_port: n.port };
  switch (n.type) {
    case 'vless': return { ...b, type: 'vless', uuid: n.uuid, flow: n.flow || undefined, packet_encoding: 'xudp', tls: tlsOf(n), transport: transportOf(n) };
    case 'vmess': return { ...b, type: 'vmess', uuid: n.uuid, security: n.scy || 'auto', alter_id: n.aid || 0, tls: tlsOf(n), transport: transportOf(n) };
    case 'trojan': return { ...b, type: 'trojan', password: n.password, tls: tlsOf(n) || { enabled: true, server_name: n.sni || n.server }, transport: transportOf(n) };
    case 'ssh': return { ...b, type: 'ssh', user: n.user, password: n.password || undefined, private_key: n.privateKey || undefined };
  }
  throw new Error('Unsupported type: ' + n.type);
}

const TUN_V4 = '172.19.0.1/30', TUN_V6 = 'fdfe:dcba:9876::1/126';

function wgEndpoint(n) {
  return { type: 'wireguard', tag: 'proxy', address: n.address, private_key: n.privateKey, mtu: n.mtu || 1280,
    peers: [{ address: n.server, port: n.port, public_key: n.publicKey, pre_shared_key: n.psk || undefined, allowed_ips: ['0.0.0.0/0', '::/0'] }] };
}

function buildSingbox(n, s) {
  const cfg = {
    log: { level: 'info', timestamp: false },
    dns: {
      servers: [
        { type: 'https', tag: 'remote', server: s.dns || '1.1.1.1', detour: 'proxy' }, // all lookups go through the tunnel
        { type: 'https', tag: 'bootstrap', server: '8.8.8.8' }                          // only resolves the VPN server's own hostname (encrypted DoH)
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
  if (n.type === 'wireguard') cfg.endpoints = [wgEndpoint(n)]; else cfg.outbounds.push(outbound(n));
  if (s.mode === 'tun') {
    // IPv4 + IPv6 both enter the tunnel: no IPv6 leak. strict_route blocks DNS/route bypass on Windows.
    cfg.inbounds.push({ type: 'tun', tag: 'tun-in', address: [TUN_V4, TUN_V6], auto_route: true, strict_route: true, stack: 'mixed' });
    if (s.bypassLan) cfg.route.rules.push({ ip_is_private: true, outbound: 'direct' });
  }
  return cfg;
}

module.exports = { buildSingbox };
