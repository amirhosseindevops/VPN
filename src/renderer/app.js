'use strict';
if (!window.api) { document.body.textContent = 'Preload failed: window.api is missing. Press F12 for details.'; throw new Error('no api'); }
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let S = { nodes: [], settings: { lang: 'fa', mode: 'tun' }, status: { state: 'idle' }, logs: [] }, pings = {}, credId = null;
const t = k => (I18N[S.settings.lang] || I18N.fa)[k] || k;
const sel = () => S.nodes.find(n => n.id === S.settings.last) || S.nodes[0];
const live = () => ['connecting', 'connected'].includes(S.status.state);

function errText(m) {
  if (m === 'OPENVPN_MISSING') return t('ovpnMissing');
  if (m === 'CORE_MISSING') return t('coreMissing');
  if (m === 'CLOSED') return t('ksNote');
  return m || '';
}
function toast(msg) { const e = $('#toast'); e.textContent = msg; e.hidden = false; clearTimeout(toast.h); toast.h = setTimeout(() => e.hidden = true, 2600); }

function render() {
  const L = S.settings.lang;
  document.documentElement.lang = L; document.documentElement.dir = L === 'fa' ? 'rtl' : 'ltr';
  document.querySelectorAll('[data-i]').forEach(e => e.textContent = t(e.dataset.i));
  document.querySelectorAll('[data-p]').forEach(e => e.placeholder = t(e.dataset.p));
  $('#lang').textContent = L === 'fa' ? 'English' : 'فارسی';
  const st = S.status.state, n = sel();
  document.body.dataset.state = st;
  $('#stateText').textContent = t(st);
  $('#who').textContent = n ? n.name : t('pickServer');
  document.querySelectorAll('#seg button').forEach(b => { b.classList.toggle('on', b.dataset.mode === S.settings.mode); b.disabled = live(); });
  $('#modeHint').textContent = n && n.type === 'openvpn' ? t('hintOvpn') : t(S.settings.mode === 'tun' ? 'hintTun' : 'hintProxy');
  $('#main').textContent = live() ? t('disconnect') : t('connect');
  $('#main').disabled = !n && !live();
  $('#msg').textContent = st === 'error' ? errText(S.status.message) : '';
  $('#nodes').innerHTML = S.nodes.map(x => {
    const p = pings[x.id], cur = n && n.id === x.id;
    const cls = p == null || p === -2 ? '' : p < 0 ? 'bad' : p < 300 ? 'ok' : 'slow';
    const txt = p == null ? '' : p === -2 ? '—' : p < 0 ? '×' : p + ' ms';
    return `<li data-id="${esc(x.id)}" class="${cur ? 'sel' : ''}"><span class="tag">${esc(x.type)}</span>` +
      `<div class="nm"><b>${esc(x.name)}</b><small dir="ltr">${esc(x.server)}:${esc(x.port)}</small></div>` +
      `<span class="ms ${cls}">${txt}</span><button class="x" data-del aria-label="${esc(t('remove'))}">×</button></li>`;
  }).join('');
  $('#empty').hidden = S.nodes.length > 0;
  if (typeof addTab !== 'undefined' && addTab === 'manual' && $('#dlgAdd').open) renderManual();
}
async function refresh() { S = { ...S, ...(await api.state()) }; render(); }
const setting = async o => { S.settings = await api.settings(o); render(); };

$('#lang').onclick = () => setting({ lang: S.settings.lang === 'fa' ? 'en' : 'fa' });
$('#seg').onclick = e => { const b = e.target.closest('button'); if (b && !live()) setting({ mode: b.dataset.mode }); };
$('#main').onclick = () => { if (live()) return api.disconnect(); const n = sel(); if (n) api.connect(n.id); };
$('#nodes').onclick = async e => {
  const li = e.target.closest('li'); if (!li) return;
  if (e.target.closest('[data-del]')) { await api.remove(li.dataset.id); return refresh(); }
  if (!live()) setting({ last: li.dataset.id });
};
$('#pingAll').onclick = () => S.nodes.forEach(async n => { pings[n.id] = await api.ping(n.id); render(); });

document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());
$('#add').onclick = () => $('#dlgAdd').showModal();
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
$('#addBig').onclick = () => $('#dlgAdd').showModal();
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

$('#openSettings').onclick = () => {
  const s = S.settings;
  $('#sPort').value = s.port; $('#sDns').value = s.dns; $('#sKs').checked = s.killSwitch; $('#sLan').checked = s.bypassLan;
  $('#logBox').textContent = S.logs.join('\n'); $('#dlgSet').showModal();
};
$('#sPort').onchange = e => setting({ port: parseInt(e.target.value, 10) });
$('#sDns').onchange = e => setting({ dns: e.target.value });
$('#sKs').onchange = e => setting({ killSwitch: e.target.checked });
$('#sLan').onchange = e => setting({ bypassLan: e.target.checked });
$('#restore').onclick = async () => { await api.restore(); toast('OK'); };


// ---------- manual entry form ----------
const L = (fa, en) => ({ fa, en });
const F = {
  name: { k: 'name', l: L('نام (اختیاری)', 'Name (optional)'), t: 'text' },
  server: { k: 'server', l: L('آدرس سرور (IP یا دامنه)', 'Server address (IP or domain)'), t: 'text', ph: 'example.com' },
  port: { k: 'port', l: L('پورت', 'Port'), t: 'number' },
  uuid: { k: 'uuid', l: 'UUID', t: 'text' },
  pass: { k: 'password', l: L('رمز عبور', 'Password'), t: 'password' }
};
const TR = [
  { k: 'net', l: L('نوع انتقال', 'Transport'), t: 'select', o: ['tcp', 'ws', 'grpc', 'httpupgrade', 'h2'], re: 1 },
  { k: 'host', l: L('Host (هدر)', 'Host header'), t: 'text', if: v => ['ws', 'httpupgrade', 'h2'].includes(v.net) },
  { k: 'path', l: L('مسیر / نام سرویس gRPC', 'Path / gRPC service name'), t: 'text', if: v => v.net !== 'tcp' },
  { k: 'security', l: L('امنیت', 'Security'), t: 'select', o: ['none', 'tls', 'reality'], re: 1 },
  { k: 'sni', l: 'SNI', t: 'text', if: v => v.security !== 'none' },
  { k: 'fp', l: L('اثر انگشت uTLS', 'uTLS fingerprint'), t: 'select', o: ['', 'chrome', 'firefox', 'safari', 'ios', 'android', 'edge', 'random'], if: v => v.security !== 'none' },
  { k: 'alpn', l: 'ALPN', t: 'text', ph: 'h2,http/1.1', if: v => v.security === 'tls' },
  { k: 'pbk', l: 'Public key (Reality)', t: 'text', if: v => v.security === 'reality' },
  { k: 'sid', l: 'Short ID', t: 'text', if: v => v.security === 'reality' },
  { k: 'insecure', l: L('پذیرفتن گواهی نامعتبر (ناامن)', 'Allow invalid certificate (insecure)'), t: 'check', if: v => v.security === 'tls' }
];
const SCHEMA = {
  vless: [F.name, F.server, F.port, F.uuid, { k: 'flow', l: 'Flow', t: 'select', o: ['', 'xtls-rprx-vision'] }, ...TR],
  vmess: [F.name, F.server, F.port, F.uuid, { k: 'aid', l: 'Alter ID', t: 'number' },
    { k: 'scy', l: L('رمزنگاری', 'Encryption'), t: 'select', o: ['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none'] }, ...TR],
  trojan: [F.name, F.server, F.port, F.pass, ...TR],
  ssh: [F.name, F.server, F.port, { k: 'user', l: L('نام کاربری', 'Username'), t: 'text' }, F.pass,
    { k: 'privateKey', l: L('کلید خصوصی (اختیاری، به‌جای رمز عبور)', 'Private key (optional, instead of password)'), t: 'area', rows: 4 }],
  wireguard: [F.name, F.server, F.port, { k: 'privateKey', l: L('کلید خصوصی', 'Private key'), t: 'password' },
    { k: 'address', l: L('آدرس داخلی (Interface Address)', 'Interface address'), t: 'text', ph: '10.0.0.2/32' },
    { k: 'publicKey', l: L('کلید عمومی سرور', 'Server public key'), t: 'text' },
    { k: 'psk', l: L('Pre-shared key (اختیاری)', 'Pre-shared key (optional)'), t: 'password' }, { k: 'mtu', l: 'MTU', t: 'number' }],
  openvpn: [F.name, { k: 'config', l: L('محتوای فایل .ovpn', '.ovpn file contents'), t: 'area', rows: 8 },
    { k: 'user', l: L('نام کاربری (اختیاری)', 'Username (optional)'), t: 'text' }, { k: 'pass', l: L('رمز عبور (اختیاری)', 'Password (optional)'), t: 'password' }]
};
const PORTS = { vless: '443', vmess: '443', trojan: '443', ssh: '22', wireguard: '51820' };
let mv = {}, addTab = 'link';

function setProto(p) {
  mv = { type: p, name: mv.name || '', server: mv.server || '', port: PORTS[p] || '', net: 'tcp', security: p === 'trojan' ? 'tls' : 'none',
    aid: '0', scy: 'auto', mtu: '1280', flow: '', fp: '' };
  $('#mProto').value = p; renderManual();
}
function renderManual() {
  const box = $('#mFields'); box.textContent = '';
  for (const f of SCHEMA[mv.type] || []) {
    if (f.if && !f.if(mv)) continue;
    const lab = typeof f.l === 'string' ? f.l : f.l[S.settings.lang];
    const wrap = document.createElement('label'), span = document.createElement('span'); span.textContent = lab;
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
    if (f.t === 'check') { wrap.className = 'chk'; wrap.append(el, span); } else { wrap.className = 'fld'; wrap.append(span, el); }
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

api.on('status', st => { S.status = st; render(); });
api.on('log', l => {
  S.logs.push(l); if (S.logs.length > 300) S.logs.shift();
  if ($('#dlgSet').open) { const b = $('#logBox'); b.textContent = S.logs.join('\n'); b.scrollTop = b.scrollHeight; }
});
refresh();
