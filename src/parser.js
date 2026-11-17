'use strict';
const b64d = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString('utf8');
const dec = s => { try { return decodeURIComponent(s); } catch { return s; } };
const strip = h => h.replace(/^\[|\]$/g, '');
const num = v => { const x = parseInt(v, 10); return Number.isFinite(x) && x > 0 ? x : undefined; };
const bool = v => v === '1' || v === 'true';

function parseSS(line) {
  let s = line.slice(5), name = '';
  const h = s.indexOf('#'); if (h >= 0) { name = dec(s.slice(h + 1)); s = s.slice(0, h); }
  let query = ''; const q = s.indexOf('?'); if (q >= 0) { query = s.slice(q + 1); s = s.slice(0, q); }
  s = s.replace(/\/+$/, '');
  let userinfo, hostport; const at = s.lastIndexOf('@');
  if (at >= 0) {
    userinfo = s.slice(0, at); hostport = s.slice(at + 1);
    userinfo = userinfo.includes(':') ? dec(userinfo) : b64d(dec(userinfo));
  } else {
    const d = b64d(dec(s)), i = d.lastIndexOf('@'); if (i < 0) return null;
    userinfo = d.slice(0, i); hostport = d.slice(i + 1);
  }
  const ci = userinfo.indexOf(':'), pi = hostport.lastIndexOf(':');
  if (ci < 0 || pi < 0) return null;
  const host = strip(hostport.slice(0, pi));
  const n = { type: 'shadowsocks', name: name || host, server: host, port: +hostport.slice(pi + 1), method: userinfo.slice(0, ci), password: userinfo.slice(ci + 1) };
  const pl = new URLSearchParams(query).get('plugin');
  if (pl) {
    const parts = pl.split(';'), nm = parts[0] === 'simple-obfs' ? 'obfs-local' : parts[0];
    if (['obfs-local', 'v2ray-plugin'].includes(nm)) { n.plugin = nm; n.pluginOpts = parts.slice(1).join(';'); }
  }
  return n;
}

function parseLink(line) {
  line = line.trim();
  try {
    if (/^ss:\/\//i.test(line)) return parseSS(line);
    if (/^vmess:\/\//i.test(line)) {
      const j = JSON.parse(b64d(line.slice(8)));
      return { type: 'vmess', name: j.ps || j.add, server: j.add, port: +j.port, uuid: j.id, aid: +j.aid || 0,
        scy: j.scy || 'auto', net: j.net === 'tcp' ? '' : j.net, host: j.host, path: j.path,
        security: j.tls === 'tls' ? 'tls' : '', sni: j.sni || j.host, alpn: j.alpn, fp: j.fp };
    }
    const u = new URL(line), p = Object.fromEntries(u.searchParams);
    const host = strip(u.hostname), name = dec(u.hash.slice(1)) || host;
    const pw = dec(u.username) + (u.password ? ':' + dec(u.password) : '');
    const base = { name, server: host, port: +u.port || 443, net: p.type === 'tcp' ? '' : p.type, host: p.host,
      path: p.path || p.serviceName, security: p.security || '', sni: p.sni || p.peer, alpn: p.alpn, fp: p.fp,
      pbk: p.pbk, sid: p.sid, flow: p.flow, insecure: bool(p.allowInsecure) || bool(p.insecure) };
    switch (u.protocol) {
      case 'vless:': return { ...base, type: 'vless', uuid: dec(u.username) };
      case 'trojan:': return { ...base, type: 'trojan', password: dec(u.username), security: base.security || 'tls' };
      case 'ssh:': return { type: 'ssh', name, server: host, port: +u.port || 22, user: dec(u.username), password: dec(u.password) };
      case 'hysteria2:': case 'hy2:':
        return { type: 'hysteria2', name, server: host, port: +u.port || 443, password: pw, obfsPassword: p['obfs-password'], sni: p.sni, alpn: p.alpn, insecure: bool(p.insecure), ports: p.mport };
      case 'hysteria:':
        return { type: 'hysteria', name, server: host, port: +u.port || 443, auth: p.auth, up: num(p.upmbps) || num(p.up), down: num(p.downmbps) || num(p.down),
          obfs: p.obfsParam || p.obfs, sni: p.peer || p.sni, alpn: p.alpn, insecure: bool(p.insecure), ports: p.mport };
      case 'tuic:':
        return { type: 'tuic', name, server: host, port: +u.port || 443, uuid: dec(u.username), password: dec(u.password), cc: p.congestion_control,
          udpMode: p.udp_relay_mode, sni: p.sni, alpn: p.alpn, insecure: bool(p.allow_insecure) || bool(p.insecure) };
      case 'anytls:':
        return { type: 'anytls', name, server: host, port: +u.port || 443, password: pw, sni: p.sni, insecure: bool(p.insecure) };
      case 'socks:': case 'socks5:': case 'socks5h:':
        return { type: 'socks', name, server: host, port: +u.port || 1080, user: dec(u.username) || undefined, password: dec(u.password) || undefined };
      case 'http:': case 'https:':
        // only plain proxy URLs; long URLs with paths/queries are most likely subscription links
        if ((u.pathname === '/' || u.pathname === '') && !u.search)
          return { type: 'http', name, server: host, port: +u.port || (u.protocol === 'https:' ? 443 : 80), user: dec(u.username) || undefined,
            password: dec(u.password) || undefined, security: u.protocol === 'https:' ? 'tls' : '', sni: p.sni };
    }
  } catch { /* ignore bad line */ }
  return null;
}

function parseTextEx(text) {
  text = String(text || '').trim();
  if (!/:\/\//.test(text)) { try { const d = b64d(text.replace(/\s/g, '')); if (/:\/\//.test(d)) text = d; } catch { /* keep */ } }
  const nodes = []; let invalid = 0;
  for (const l of text.split(/\r?\n/).map(s => s.trim()).filter(s => s && !/^(#|\/\/)/.test(s))) {
    const n = parseLink(l);
    if (n && n.server && n.port) nodes.push(n); else invalid++;
  }
  return { nodes, invalid };
}
const parseText = t => parseTextEx(t).nodes;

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
  const m = text.match(/^\s*remote\s+(\S+)(?:\s+(\d+))?/m);
  if (!m) return null;
  return { type: 'openvpn', name, server: m[1], port: +m[2] || 1194, config: text, needAuth: /^\s*auth-user-pass\s*$/m.test(text) };
}

module.exports = { parseText, parseTextEx, parseWg, parseOvpn };
