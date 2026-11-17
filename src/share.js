'use strict';
const crypto = require('crypto');
const enc = encodeURIComponent;
const b64 = s => Buffer.from(s, 'utf8').toString('base64');
const q = o => Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== false)
  .map(([k, v]) => `${k}=${enc(v === true ? '1' : v)}`).join('&');
const host = n => (n.server.includes(':') && !n.server.startsWith('[') ? `[${n.server}]` : n.server);
const tag = n => '#' + enc(n.name || '');

// Returns { kind: 'link'|'file'|'json', text, ext? }
function shareText(n) {
  const hp = `${host(n)}:${n.port}`, grpc = n.net === 'grpc';
  switch (n.type) {
    case 'vless': return { kind: 'link', text: `vless://${n.uuid}@${hp}?${q({ type: n.net || 'tcp', security: n.security || 'none', sni: n.sni, fp: n.fp, alpn: n.alpn, flow: n.flow, pbk: n.pbk, sid: n.sid, host: n.host, path: grpc ? undefined : n.path, serviceName: grpc ? n.path : undefined, allowInsecure: n.insecure })}${tag(n)}` };
    case 'vmess': return { kind: 'link', text: 'vmess://' + b64(JSON.stringify({ v: '2', ps: n.name, add: n.server, port: String(n.port), id: n.uuid, aid: String(n.aid || 0), scy: n.scy || 'auto', net: n.net || 'tcp', type: 'none', host: n.host || '', path: n.path || '', tls: n.security === 'tls' ? 'tls' : '', sni: n.sni || '', alpn: n.alpn || '', fp: n.fp || '' })) };
    case 'trojan': return { kind: 'link', text: `trojan://${enc(n.password)}@${hp}?${q({ type: n.net || 'tcp', security: n.security || 'tls', sni: n.sni, fp: n.fp, alpn: n.alpn, host: n.host, path: grpc ? undefined : n.path, serviceName: grpc ? n.path : undefined, allowInsecure: n.insecure })}${tag(n)}` };
    case 'shadowsocks': return { kind: 'link', text: `ss://${b64(n.method + ':' + n.password).replace(/=+$/, '')}@${hp}${n.plugin ? '/?plugin=' + enc(n.plugin + (n.pluginOpts ? ';' + n.pluginOpts : '')) : ''}${tag(n)}` };
    case 'socks': return { kind: 'link', text: `socks5://${n.user ? enc(n.user) + ':' + enc(n.password || '') + '@' : ''}${hp}${tag(n)}` };
    case 'http': return { kind: 'link', text: `${n.security === 'tls' ? 'https' : 'http'}://${n.user ? enc(n.user) + ':' + enc(n.password || '') + '@' : ''}${hp}${tag(n)}` };
    case 'hysteria2': return { kind: 'link', text: `hysteria2://${enc(n.password)}@${hp}?${q({ sni: n.sni, insecure: n.insecure, obfs: n.obfsPassword ? 'salamander' : undefined, 'obfs-password': n.obfsPassword, alpn: n.alpn, mport: n.ports })}${tag(n)}` };
    case 'hysteria': return { kind: 'link', text: `hysteria://${hp}?${q({ auth: n.auth, upmbps: n.up, downmbps: n.down, obfsParam: n.obfs, peer: n.sni, insecure: n.insecure, alpn: n.alpn, mport: n.ports })}${tag(n)}` };
    case 'tuic': return { kind: 'link', text: `tuic://${n.uuid}:${enc(n.password || '')}@${hp}?${q({ congestion_control: n.cc, udp_relay_mode: n.udpMode, alpn: n.alpn, sni: n.sni, allow_insecure: n.insecure })}${tag(n)}` };
    case 'anytls': return { kind: 'link', text: `anytls://${enc(n.password)}@${hp}?${q({ sni: n.sni, insecure: n.insecure })}${tag(n)}` };
    case 'ssh': return { kind: 'link', text: `ssh://${enc(n.user)}:${enc(n.password || '')}@${hp}${tag(n)}` };
    case 'wireguard': return { kind: 'file', ext: '.conf', text: `[Interface]\nPrivateKey = ${n.privateKey}\nAddress = ${(n.address || []).join(', ')}\nMTU = ${n.mtu || 1280}\n\n[Peer]\nPublicKey = ${n.publicKey}\n${n.psk ? 'PresharedKey = ' + n.psk + '\n' : ''}AllowedIPs = 0.0.0.0/0, ::/0\nEndpoint = ${n.server.includes(':') ? '[' + n.server + ']' : n.server}:${n.port}\n` };
    case 'openvpn': return { kind: 'file', ext: '.ovpn', text: n.config };
  }
  const { id, sub, ...rest } = n; return { kind: 'json', text: JSON.stringify(rest, null, 2) };
}

function fingerprint(n) {
  const o = {};
  for (const k of Object.keys(n).sort()) if (!['id', 'name', 'sub', 'needAuth'].includes(k) && n[k] !== '' && n[k] !== undefined && n[k] !== null && n[k] !== false) o[k] = n[k];
  return crypto.createHash('sha1').update(JSON.stringify(o)).digest('hex');
}
module.exports = { shareText, fingerprint };
