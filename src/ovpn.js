'use strict';
// Makes an .ovpn file self-contained and Windows-safe: inlines referenced cert/key files,
// keeps binary files (pkcs12), reads auth-user-pass files, and drops Linux-only directives.
const fs = require('fs'), path = require('path');
const DROP = /^(user|group|daemon|syslog|writepid|log|log-append|status|up|down|route-up|route-pre-down|ipchange|learn-address|client-connect|client-disconnect|management[\w-]*|plugin|chroot)(\s|$)/i;
const TEXT = /^(ca|cert|key|dh|crl-verify|extra-certs|tls-crypt|tls-crypt-v2|secret|tls-auth)\s+("[^"]+"|'[^']+'|\S+)(?:\s+(\d))?/i;
const unq = s => s.replace(/^["']|["']$/g, '');

function prepare(text, dir) {
  const out = [], blocks = [], files = {}, warn = [];
  let user, pass, keyPass, askBare = false, open = null;
  for (const raw of String(text).replace(/\r\n?/g, '\n').split('\n')) {
    const line = raw.trim();
    if (open) { out.push(raw); if (line.toLowerCase() === `</${open}>`) open = null; continue; }
    const ob = line.match(/^<([\w-]+)>$/); if (ob) { open = ob[1].toLowerCase(); out.push(raw); continue; }
    if (DROP.test(line)) continue;
    const ap = line.match(/^askpass(?:\s+("[^"]+"|'[^']+'|\S+))?\s*$/i);
    if (ap) {   // the key password lives in a separate file (or is asked interactively); we feed it through --askpass ourselves
      if (ap[1] && dir) { try { keyPass = fs.readFileSync(path.isAbsolute(unq(ap[1])) ? unq(ap[1]) : path.join(dir, unq(ap[1])), 'utf8').split(/\r?\n/)[0].trim(); } catch { warn.push(unq(ap[1])); } }
      if (!keyPass) askBare = true;
      continue;
    }
    let m = line.match(TEXT);
    if (m) {
      const tag = m[1].toLowerCase(), rel = unq(m[2]);
      if (rel === '[inline]') { out.push(raw); continue; }
      if (dir) {
        try {
          const c = fs.readFileSync(path.isAbsolute(rel) ? rel : path.join(dir, rel), 'utf8').trim();
          if (c) { blocks.push(`<${tag}>\n${c}\n</${tag}>`); if (tag === 'tls-auth' && m[3] !== undefined) out.push('key-direction ' + m[3]); continue; }
        } catch { warn.push(rel); }
      }
      out.push(raw); continue;
    }
    m = line.match(/^pkcs12\s+("[^"]+"|'[^']+'|\S+)/i);
    if (m && dir) {
      const rel = unq(m[1]);
      try { files[path.basename(rel)] = fs.readFileSync(path.isAbsolute(rel) ? rel : path.join(dir, rel)).toString('base64'); out.push('pkcs12 ' + path.basename(rel)); continue; }
      catch { warn.push(rel); }
    }
    m = line.match(/^auth-user-pass\s+("[^"]+"|'[^']+'|\S+)/i);
    if (m) {
      if (dir) {
        const rel = unq(m[1]);
        try { const [u, p] = fs.readFileSync(path.isAbsolute(rel) ? rel : path.join(dir, rel), 'utf8').split(/\r?\n/); if (u) { user = u.trim(); pass = (p || '').trim(); } } catch { warn.push(rel); }
      }
      out.push('auth-user-pass'); continue;
    }
    out.push(raw);
  }
  const config = out.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n' + (blocks.length ? '\n' + blocks.join('\n') + '\n' : '');
  const encrypted = askBare || /-----BEGIN ENCRYPTED PRIVATE KEY-----|Proc-Type:\s*4,\s*ENCRYPTED/i.test(config);
  return { config, files, user, pass, keyPass, encrypted, needAuth: /^\s*auth-user-pass\s*$/m.test(config), warn };
}
module.exports = { prepare };
