'use strict';
const b64d = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
const dec = s => { try { return decodeURIComponent(s); } catch { return s; } };
const strip = h => h.replace(/^\[|\]$/g, '');

function parseLink(line) {
  line = line.trim();
  try {
    if (/^vmess:\/\//i.test(line)) {
      const j = JSON.parse(b64d(line.slice(8)));
      return { type: 'vmess', name: j.ps || j.add, server: j.add, port: +j.port, uuid: j.id, aid: +j.aid || 0,
        scy: j.scy || 'auto', net: j.net === 'tcp' ? '' : j.net, host: j.host, path: j.path,
        security: j.tls === 'tls' ? 'tls' : '', sni: j.sni || j.host, alpn: j.alpn, fp: j.fp };
    }
    const u = new URL(line), p = Object.fromEntries(u.searchParams);
    const host = strip(u.hostname), name = dec(u.hash.slice(1)) || host;
    const base = { name, server: host, port: +u.port || 443, net: p.type === 'tcp' ? '' : p.type, host: p.host,
      path: p.path || p.serviceName, security: p.security || '', sni: p.sni || p.peer, alpn: p.alpn, fp: p.fp,
      pbk: p.pbk, sid: p.sid, flow: p.flow, insecure: p.allowInsecure === '1' || p.insecure === '1' };
    switch (u.protocol) {
      case 'vless:': return { ...base, type: 'vless', uuid: dec(u.username) };
      case 'trojan:': return { ...base, type: 'trojan', password: dec(u.username), security: base.security || 'tls' };
      case 'ssh:': return { type: 'ssh', name, server: host, port: +u.port || 22, user: dec(u.username), password: dec(u.password) };
    }
  } catch { /* ignore bad line */ }
  return null;
}

function parseText(text) {
  text = text.trim();
  if (!/:\/\//.test(text)) { try { text = b64d(text.replace(/\s/g, '')); } catch { /* keep */ } }
  return text.split(/\r?\n/).map(parseLink).filter(n => n && n.server && n.port);
}

function parseWg(text, name) {
  const sec = {}; let cur;
  for (const raw of text.split(/\r?\n/)) {
    const l = raw.trim(); if (!l || l[0] === '#') continue;
    const m = l.match(/^\[(\w+)\]/);
    if (m) { cur = m[1].toLowerCase(); sec[cur] = sec[cur] || {}; continue; }
    const i = l.indexOf('=');
    if (i > 0 && cur) sec[cur][l.slice(0, i).trim().toLowerCase()] = l.slice(i + 1).trim();
  }
  const I = sec.interface || {}, P = sec.peer || {};
  if (!I.privatekey || !P.publickey || !P.endpoint || !I.address) return null;
  const k = P.endpoint.lastIndexOf(':');
  return { type: 'wireguard', name, server: strip(P.endpoint.slice(0, k)), port: +P.endpoint.slice(k + 1),
    privateKey: I.privatekey, address: I.address.split(',').map(s => s.trim()), mtu: +I.mtu || 1280,
    publicKey: P.publickey, psk: P.presharedkey };
}

function parseOvpn(text, name) {
  const m = text.match(/^\s*remote\s+(\S+)\s+(\d+)/m);
  if (!m) return null;
  return { type: 'openvpn', name, server: m[1], port: +m[2], config: text, needAuth: /^\s*auth-user-pass\s*$/m.test(text) };
}

module.exports = { parseText, parseWg, parseOvpn };
