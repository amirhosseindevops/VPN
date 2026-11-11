'use strict';
if (!window.api) { document.body.textContent = 'Preload failed: window.api is missing. Press F12 for details.'; throw new Error('no api'); }
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let S = { nodes: [], settings: { lang: 'fa', mode: 'tun' }, status: { state: 'idle' }, logs: [], lan: [], today: { up: 0, down: 0 }, total: { up: 0, down: 0 } };
let pings = {}, credId = null, live = { up: 0, down: 0, sUp: 0, sDown: 0 }, hist = { up: [], down: [] };
const t = k => (I18N[S.settings.lang] || I18N.fa)[k] || k;
const sel = () => S.nodes.find(n => n.id === S.settings.last) || S.nodes[0];
const isLive = () => ['connecting', 'connected'].includes(S.status.state);
const SYS = ['openvpn', 'ikev2', 'l2tp', 'sstp', 'pptp'];
const CH = ['vless', 'vmess', 'trojan', 'ssh', 'shadowsocks', 'socks', 'http', 'hysteria', 'hysteria2', 'tuic', 'anytls'];

function fmt(n) { n = Math.max(0, n || 0); const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(n < 10 ? 2 : 1) : Math.round(n)) + ' ' + u[i]; }
const both = o => `↓ ${fmt(o.down)}   ↑ ${fmt(o.up)}`;
function errText(m) {
  if (m === 'OPENVPN_MISSING') return t('ovpnMissing');
  if (m === 'CORE_MISSING') return t('coreMissing');
  if (m === 'CLOSED') return t('ksNote');
  if (m === 'RELAY_INVALID') return t('RELAY_INVALID');
  return m || '';
}
function toast(msg) { const e = $('#toast'); e.textContent = msg; e.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => e.hidden = true, 2600); }

// ---------- live dashboard ----------
function pts(arr, max) { return arr.map((v, i) => `${(i * 300 / 59).toFixed(1)},${(76 - Math.min(1, v / max) * 70).toFixed(1)}`).join(' '); }
function renderLive() {
  $('#vDown').textContent = fmt(live.down) + '/s'; $('#vUp').textContent = fmt(live.up) + '/s';
  const max = Math.max(2048, ...hist.down, ...hist.up), pad = a => Array(60 - a.length).fill(0).concat(a);
  const d = pad(hist.down), u = pad(hist.up);
  $('#lDown').setAttribute('points', pts(d, max)); $('#lUp').setAttribute('points', pts(u, max));
  $('#aDown').setAttribute('points', `0,79 ${pts(d, max)} 300,79`);
  $('#tSess').textContent = both({ up: live.sUp, down: live.sDown });
  $('#tToday').textContent = both(S.today); $('#tAll').textContent = both(S.total);
}
function resetLive() { live = { up: 0, down: 0, sUp: 0, sDown: 0 }; hist = { up: [], down: [] }; renderLive(); }
setInterval(() => {
  const e = $('#timer');
  if (S.status.state === 'connected' && S.status.since) {
    const s = Math.floor((Date.now() - S.status.since) / 1000), p = x => String(x).padStart(2, '0');
    e.textContent = `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
  } else e.textContent = '';
}, 1000);

function render() {
  const L = S.settings.lang;
  document.documentElement.lang = L; document.documentElement.dir = L === 'fa' ? 'rtl' : 'ltr';
  document.querySelectorAll('[data-i]').forEach(e => e.textContent = t(e.dataset.i));
  document.querySelectorAll('[data-p]').forEach(e => e.placeholder = t(e.dataset.p));
  document.title = t('appName');
  $('#lang').textContent = L === 'fa' ? 'English' : 'فارسی';
  const st = S.status.state, n = sel(), sys = n && SYS.includes(n.type);
  document.body.dataset.state = st;
  $('#stateText').textContent = t(st);
  $('#who').textContent = n ? n.name : t('pickServer');
  document.querySelectorAll('#seg button').forEach(b => { b.classList.toggle('on', b.dataset.mode === S.settings.mode); b.disabled = isLive(); });
  $('#modeHint').textContent = t(sys ? 'hintSys' : S.settings.mode === 'tun' ? 'hintTun' : 'hintProxy');
  $('#main').textContent = isLive() ? t('disconnect') : t('connect');
  $('#main').disabled = !n && !isLive();
  $('#msg').textContent = st === 'error' ? errText(S.status.message) : '';
  const chip = $('#lanChip'), ip = S.lan[0];
  chip.hidden = !(S.settings.shareLan && st === 'connected' && ip && !sys);
  chip.textContent = `${t('lanChip')}  ${ip}:${S.settings.lanPort}`;
  const note = $('#dashNote'); note.hidden = !(st === 'connected' && sys); note.textContent = t('noStats');
  $('#nodes').innerHTML = S.nodes.map(x => {
    const p = pings[x.id], cur = n && n.id === x.id;
    const cls = p == null || p === -2 ? '' : p < 0 ? 'bad' : p < 300 ? 'ok' : 'slow';
    const txt = p == null ? '' : p === -2 ? '—' : p < 0 ? '×' : p + ' ms';
    return `<li data-id="${esc(x.id)}" class="${cur ? 'sel' : ''}"><span class="tag">${esc(x.type)}</span>` +
      `<div class="nm"><b>${esc(x.name)}</b><small dir="ltr">${esc(x.server)}${x.port ? ':' + esc(x.port) : ''}</small></div>` +
      `<span class="ms ${cls}">${txt}</span><button class="x" data-del aria-label="${esc(t('remove'))}">×</button></li>`;
  }).join('');
  $('#empty').hidden = S.nodes.length > 0;
  renderLive();
  if (addTab === 'manual' && $('#dlgAdd').open) renderManual();
}
async function refresh() { S = { ...S, ...(await api.state()) }; render(); }
const setting = async o => { S.settings = await api.settings(o); render(); };

$('#lang').onclick = () => setting({ lang: S.settings.lang === 'fa' ? 'en' : 'fa' });
$('#seg').onclick = e => { const b = e.target.closest('button'); if (b && !isLive()) setting({ mode: b.dataset.mode }); };
$('#main').onclick = () => { if (isLive()) return api.disconnect(); const n = sel(); if (n) api.connect(n.id); };
$('#nodes').onclick = async e => {
  const li = e.target.closest('li'); if (!li) return;
  if (e.target.closest('[data-del]')) { await api.remove(li.dataset.id); return refresh(); }
  if (!isLive()) setting({ last: li.dataset.id });
};
$('#pingAll').onclick = () => S.nodes.forEach(async n => { pings[n.id] = await api.ping(n.id); render(); });

document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
$('#add').onclick = () => $('#dlgAdd').showModal();
$('#addBig').onclick = () => $('#dlgAdd').showModal();
const added = c => { toast(c > 0 ? `${c} ${t('addedN')}` : t('nothing')); };
$('#addGo').onclick = async () => { const c = await api.add($('#addText').value); $('#addText').value = ''; added(c); $('#dlgAdd').close(); refresh(); };
$('#subGo').onclick = async () => {
  const c = await api.sub($('#subUrl').value.trim());
  if (c < 0) return toast(t('subFail'));
  $('#subUrl').value = ''; added(c); $('#dlgAdd').close(); refresh();
};
async function afterFile(r) {
  added(r.added); await refresh();
  if (r.needAuth.length) { credId = r.needAuth[0]; $('#cUser').value = ''; $('#cPass').value = ''; $('#dlgCred').showModal(); }
}
$('#addFile').onclick = async () => { const r = await api.file(); $('#dlgAdd').close(); afterFile(r); };
document.addEventListener('paste', async e => {
  if (e.target.closest && e.target.closest('input,textarea')) return;
  const txt = e.clipboardData.getData('text'); if (!txt.trim()) return;
  added(await api.add(txt)); refresh();
});
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', async e => {
  e.preventDefault();
  for (const f of e.dataTransfer.files) afterFile(await api.fileText(f.name, await f.text()));
});
$('#credSave').onclick = async () => { await api.creds(credId, $('#cUser').value, $('#cPass').value); $('#dlgCred').close(); };

// ---------- settings ----------
function renderLan() {
  const l = $('#lanList'); l.textContent = S.lan.length ? S.lan.map(ip => `${ip}:${S.settings.lanPort}`).join('\n') : t('lanOff');
  $('#shareBox').hidden = !S.settings.shareLan;
}
$('#openSettings').onclick = async () => {
  const s = S.settings; S.lan = await api.lan();
  $('#sPort').value = s.port; $('#sDns').value = s.dns; $('#sKs').checked = s.killSwitch; $('#sLan').checked = s.bypassLan;
  $('#sShare').checked = s.shareLan; $('#sLanPort').value = s.lanPort; $('#sLanUser').value = s.lanUser; $('#sLanPass').value = s.lanPass;
  renderLan(); $('#logBox').textContent = S.logs.join('\n'); $('#dlgSet').showModal();
};
const back = () => { $('#sPort').value = S.settings.port; $('#sLanPort').value = S.settings.lanPort; };
$('#sPort').onchange = async e => { await setting({ port: parseInt(e.target.value, 10) }); back(); };
$('#sLanPort').onchange = async e => { await setting({ lanPort: parseInt(e.target.value, 10) }); back(); renderLan(); };
$('#sDns').onchange = e => setting({ dns: e.target.value });
$('#sKs').onchange = e => setting({ killSwitch: e.target.checked });
$('#sLan').onchange = e => setting({ bypassLan: e.target.checked });
$('#sShare').onchange = async e => { await setting({ shareLan: e.target.checked }); renderLan(); };
$('#sLanUser').onchange = e => setting({ lanUser: e.target.value });
$('#sLanPass').onchange = e => setting({ lanPass: e.target.value });
$('#restore').onclick = async () => { await api.restore(); toast('OK'); };
$('#resetUsage').onclick = async () => { const u = await api.resetUsage(); S.today = u.today; S.total = u.total; renderLive(); toast('OK'); };

// ---------- manual entry form ----------
const L = (fa, en) => ({ fa, en });
const F = {
  name: { k: 'name', l: L('نام (اختیاری)', 'Name (optional)'), t: 'text' },
  server: { k: 'server', l: L('آدرس سرور (IP یا دامنه)', 'Server address (IP or domain)'), t: 'text', ph: 'example.com' },
  port: { k: 'port', l: L('پورت', 'Port'), t: 'number' },
  uuid: { k: 'uuid', l: 'UUID', t: 'text' },
  pass: { k: 'password', l: L('رمز عبور', 'Password'), t: 'password' },
  passO: { k: 'password', l: L('رمز عبور (اختیاری)', 'Password (optional)'), t: 'password' },
  user: { k: 'user', l: L('نام کاربری', 'Username'), t: 'text' },
  userO: { k: 'user', l: L('نام کاربری (اختیاری)', 'Username (optional)'), t: 'text' },
  sni: { k: 'sni', l: 'SNI', t: 'text' },
  alpn: { k: 'alpn', l: 'ALPN', t: 'text', ph: 'h3' },
  insecure: { k: 'insecure', l: L('پذیرفتن گواهی نامعتبر (ناامن)', 'Allow invalid certificate (insecure)'), t: 'check' },
  up: { k: 'up', l: L('سرعت آپلود Mbps (اختیاری)', 'Upload Mbps (optional)'), t: 'number' },
  down: { k: 'down', l: L('سرعت دانلود Mbps (اختیاری)', 'Download Mbps (optional)'), t: 'number' }
};
const TR = [
  { k: 'net', l: L('نوع انتقال', 'Transport'), t: 'select', o: ['tcp', 'ws', 'grpc', 'httpupgrade', 'h2'], re: 1 },
  { k: 'host', l: L('Host (هدر)', 'Host header'), t: 'text', if: v => ['ws', 'httpupgrade', 'h2'].includes(v.net) },
  { k: 'path', l: L('مسیر / نام سرویس gRPC', 'Path / gRPC service name'), t: 'text', if: v => v.net !== 'tcp' },
  { k: 'security', l: L('امنیت', 'Security'), t: 'select', o: ['none', 'tls', 'reality'], re: 1 },
  { ...F.sni, if: v => v.security !== 'none' },
  { k: 'fp', l: L('اثر انگشت uTLS', 'uTLS fingerprint'), t: 'select', o: ['', 'chrome', 'firefox', 'safari', 'ios', 'android', 'edge', 'random'], if: v => v.security !== 'none' },
  { ...F.alpn, ph: 'h2,http/1.1', if: v => v.security === 'tls' },
  { k: 'pbk', l: 'Public key (Reality)', t: 'text', if: v => v.security === 'reality' },
  { k: 'sid', l: 'Short ID', t: 'text', if: v => v.security === 'reality' },
  { ...F.insecure, if: v => v.security === 'tls' }
];
const SYSNOTE = { t: 'note', l: L('این پروتکل از اتصال VPN داخلی ویندوز استفاده می‌کند؛ نمودار مصرف و کیل‌سوئیچ ندارد.', 'Uses the built-in Windows VPN client; no live statistics or kill switch.') };
const SS_M = ['chacha20-ietf-poly1305', 'aes-256-gcm', 'aes-128-gcm', 'aes-192-gcm', 'xchacha20-ietf-poly1305', '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305', 'none'];
const SCHEMA = {
  vless: [F.name, F.server, F.port, F.uuid, { k: 'flow', l: 'Flow', t: 'select', o: ['', 'xtls-rprx-vision'] }, ...TR],
  vmess: [F.name, F.server, F.port, F.uuid, { k: 'aid', l: 'Alter ID', t: 'number' },
    { k: 'scy', l: L('رمزنگاری', 'Encryption'), t: 'select', o: ['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none'] }, ...TR],
  trojan: [F.name, F.server, F.port, F.pass, ...TR],
  shadowsocks: [F.name, F.server, F.port, { k: 'method', l: L('روش رمزنگاری', 'Cipher'), t: 'select', o: SS_M }, F.pass,
    { k: 'plugin', l: 'Plugin', t: 'select', o: ['', 'obfs-local', 'v2ray-plugin'], re: 1 },
    { k: 'pluginOpts', l: L('تنظیمات پلاگین', 'Plugin options'), t: 'text', ph: 'obfs=http;obfs-host=example.com', if: v => !!v.plugin }],
  socks: [F.name, F.server, F.port, F.userO, F.passO],
  http: [F.name, F.server, F.port, F.userO, F.passO, { k: 'tls', l: L('HTTPS (با TLS)', 'HTTPS (TLS)'), t: 'check', re: 1 }, { ...F.sni, if: v => !!v.tls }, { ...F.insecure, if: v => !!v.tls }],
  hysteria2: [F.name, F.server, F.port, F.pass, { k: 'obfsPassword', l: L('رمز Obfs (salamander، اختیاری)', 'Obfs password (salamander, optional)'), t: 'password' }, F.sni, F.alpn, F.up, F.down, F.insecure],
  hysteria: [F.name, F.server, F.port, { k: 'auth', l: L('رشته احراز هویت', 'Auth string'), t: 'password' }, { k: 'obfs', l: L('Obfs (اختیاری)', 'Obfs (optional)'), t: 'password' }, F.up, F.down, F.sni, F.alpn, F.insecure],
  tuic: [F.name, F.server, F.port, F.uuid, F.passO, { k: 'cc', l: L('کنترل ازدحام', 'Congestion control'), t: 'select', o: ['bbr', 'cubic', 'new_reno'] },
    { k: 'udpMode', l: L('حالت UDP', 'UDP relay mode'), t: 'select', o: ['native', 'quic'] }, F.sni, F.alpn, F.insecure],
  anytls: [F.name, F.server, F.port, F.pass, F.sni, F.insecure],
  ssh: [F.name, F.server, F.port, F.user, F.pass,
    { k: 'privateKey', l: L('کلید خصوصی (اختیاری، به‌جای رمز عبور)', 'Private key (optional, instead of password)'), t: 'area', rows: 4 }],
  wireguard: [F.name, F.server, F.port, { k: 'privateKey', l: L('کلید خصوصی', 'Private key'), t: 'password' },
    { k: 'address', l: L('آدرس داخلی (Interface Address)', 'Interface address'), t: 'text', ph: '10.0.0.2/32' },
    { k: 'publicKey', l: L('کلید عمومی سرور', 'Server public key'), t: 'text' },
    { k: 'psk', l: L('Pre-shared key (اختیاری)', 'Pre-shared key (optional)'), t: 'password' }, { k: 'mtu', l: 'MTU', t: 'number' }],
  openvpn: [F.name, { k: 'config', l: L('محتوای فایل ovpn.', '.ovpn file contents'), t: 'area', rows: 8 },
    { ...F.userO, k: 'user' }, { k: 'pass', l: L('رمز عبور (اختیاری)', 'Password (optional)'), t: 'password' }],
  relay: [F.name, { k: 'hops', l: L('سرورهای زنجیره (ترتیب انتخاب = ترتیب عبور)', 'Chain servers (click order = hop order)'), t: 'hops' }],
  ikev2: [F.name, F.server, F.user, F.pass, SYSNOTE],
  l2tp: [F.name, F.server, F.user, F.pass, { k: 'psk', l: L('کلید از پیش‌اشتراکی IPsec (PSK)', 'IPsec pre-shared key (PSK)'), t: 'password' }, SYSNOTE],
  sstp: [F.name, F.server, F.user, F.pass, SYSNOTE],
  pptp: [F.name, F.server, F.user, F.pass, { t: 'note', l: L('PPTP رمزنگاری ضعیفی دارد و ناامن است؛ فقط در صورت اجبار استفاده کنید.', 'PPTP is cryptographically broken. Use only if you must.') }, SYSNOTE]
};
const PORTS = { vless: '443', vmess: '443', trojan: '443', shadowsocks: '8388', socks: '1080', http: '8080', hysteria2: '443', hysteria: '443', tuic: '443', anytls: '443', ssh: '22', wireguard: '51820' };
let mv = {}, addTab = 'link';

function setProto(p) {
  mv = { type: p, name: mv.name || '', server: mv.server || '', port: PORTS[p] || '', net: 'tcp', security: p === 'trojan' ? 'tls' : 'none',
    aid: '0', scy: 'auto', mtu: '1280', flow: '', fp: '', method: 'chacha20-ietf-poly1305', plugin: '', cc: 'bbr', udpMode: 'native', hops: [] };
  $('#mProto').value = p; renderManual();
}
function renderManual() {
  const box = $('#mFields'); box.textContent = '';
  for (const f of SCHEMA[mv.type] || []) {
    if (f.if && !f.if(mv)) continue;
    const lab = typeof f.l === 'string' ? f.l : f.l[S.settings.lang];
    if (f.t === 'note') { const p = document.createElement('p'); p.className = 'mnote'; p.textContent = lab; box.appendChild(p); continue; }
    const wrap = document.createElement('div'), span = document.createElement('span'); span.textContent = lab;
    if (f.t === 'hops') {
      wrap.className = 'fld'; const list = document.createElement('div'); list.className = 'hops';
      for (const n of S.nodes.filter(x => CH.includes(x.type))) {
        const row = document.createElement('button'), i = mv.hops.indexOf(n.id), b = document.createElement('i'), nm = document.createElement('span');
        row.type = 'button'; row.className = 'hop' + (i >= 0 ? ' on' : ''); b.textContent = i >= 0 ? String(i + 1) : ''; nm.textContent = `${n.name} (${n.type})`;
        row.append(b, nm);
        row.onclick = () => { const j = mv.hops.indexOf(n.id); if (j >= 0) mv.hops.splice(j, 1); else mv.hops.push(n.id); renderManual(); };
        list.appendChild(row);
      }
      wrap.append(span, list); box.appendChild(wrap); continue;
    }
    let el;
    if (f.t === 'select') {
      el = document.createElement('select');
      for (const o of f.o) { const op = document.createElement('option'); op.value = o; op.textContent = o || '—'; el.appendChild(op); }
      el.value = mv[f.k] ?? f.o[0];
    } else if (f.t === 'area') { el = document.createElement('textarea'); el.rows = f.rows || 4; el.value = mv[f.k] || ''; }
    else if (f.t === 'check') { el = document.createElement('input'); el.type = 'checkbox'; el.checked = !!mv[f.k]; }
    else { el = document.createElement('input'); el.type = f.t; el.value = mv[f.k] ?? ''; if (f.ph) el.placeholder = f.ph; el.autocomplete = 'off'; }
    el.dir = 'ltr';
    el.addEventListener(f.t === 'select' || f.t === 'check' ? 'change' : 'input', () => {
      mv[f.k] = f.t === 'check' ? el.checked : el.value;
      if (f.re) renderManual();
    });
    if (f.t === 'check') { wrap.className = 'chk'; const lbl = document.createElement('label'); lbl.className = 'chk'; lbl.append(el, span); wrap.className = ''; wrap.appendChild(lbl); }
    else { wrap.className = 'fld'; wrap.append(span, el); }
    box.appendChild(wrap);
  }
}
function showTab(x) {
  addTab = x;
  document.querySelectorAll('#addTabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === x));
  $('#paneLink').hidden = x !== 'link'; $('#paneManual').hidden = x !== 'manual';
  if (x === 'manual') renderManual();
}
$('#addTabs').onclick = e => { const b = e.target.closest('button'); if (b) showTab(b.dataset.tab); };
$('#mProto').onchange = e => setProto(e.target.value);
$('#mSave').onclick = async () => {
  const r = await api.manual(mv);
  if (!r.ok) return toast(t(r.err));
  $('#dlgAdd').close(); toast(`1 ${t('addedN')}`);
  mv.name = ''; mv.server = ''; setProto(mv.type);
  await refresh();
  if (r.needAuth.length) { credId = r.needAuth[0]; $('#cUser').value = ''; $('#cPass').value = ''; $('#dlgCred').showModal(); }
};
setProto('vless');

api.on('status', st => {
  const was = S.status.state; S.status = st;
  if (st.state !== 'connected' && was === 'connected') resetLive();
  render();
});
api.on('stats', s => {
  live = { up: s.up, down: s.down, sUp: s.sUp, sDown: s.sDown }; S.today = s.today; S.total = s.total;
  hist.up.push(s.up); hist.down.push(s.down); if (hist.up.length > 60) { hist.up.shift(); hist.down.shift(); }
  renderLive();
});
api.on('log', l => {
  S.logs.push(l); if (S.logs.length > 300) S.logs.shift();
  if ($('#dlgSet').open) { const b = $('#logBox'); b.textContent = S.logs.join('\n'); b.scrollTop = b.scrollHeight; }
});
refresh();
