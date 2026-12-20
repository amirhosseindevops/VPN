'use strict';
if (!window.api) { document.body.textContent = 'Preload failed: window.api is missing. Press F12 for details.'; throw new Error('no api'); }
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tpl = (s, o) => s.replace(/\{(\w+)\}/g, (_, k) => o[k]);
let S = { brand: { name: 'GanGVPN', nameFa: 'گنگ وی‌پی‌ان' }, nodes: [], subs: [], settings: { lang: 'fa', mode: 'tun' }, status: { state: 'idle' }, logs: [], lan: [], today: { up: 0, down: 0 }, total: { up: 0, down: 0 }, page: 'home' };
let pings = {}, view = { q: '', sort: 'default' }, live = { up: 0, down: 0, sUp: 0, sDown: 0 }, hist = { up: [], down: [] };
let pingErr = {}, testing = new Set(), lastRemoved = null, offerText = '';
let credId = null, credConnect = false, editId = null, mv = {}, addTab = 'link', lastDet = { total: 0 }, setTab = 'general';
const SYS = ['openvpn', 'ikev2', 'l2tp', 'sstp', 'pptp'];
const CH = ['vless', 'vmess', 'trojan', 'ssh', 'shadowsocks', 'socks', 'http', 'hysteria', 'hysteria2', 'tuic', 'anytls'];
const t = k => (k === 'appName' ? (S.settings.lang === 'fa' ? S.brand.nameFa : S.brand.name) : (I18N[S.settings.lang] || I18N.fa)[k] || k);
const sel = () => S.nodes.find(n => n.id === S.settings.last) || S.nodes[0];
const effMode = () => { const n = sel(); return n && SYS.includes(n.type) ? 'tun' : S.settings.mode; };   // protocols without a local proxy are always full tunnel
const isLive = () => ['connecting', 'connected'].includes(S.status.state) && S.status.mode !== 'proxy';
const kind = type => (['wireguard', 'openvpn'].includes(type) ? 'k-vpn' : type === 'relay' ? 'k-chain' : SYS.includes(type) ? 'k-sys' : 'k-proxy');

function fmt(n) { n = Math.max(0, n || 0); const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; while (n >= 1024 && i < 4) { n /= 1024; i++; } return (i ? n.toFixed(n < 10 ? 2 : 1) : Math.round(n)) + ' ' + u[i]; }
const both = o => `↓ ${fmt(o.down)}   ↑ ${fmt(o.up)}`;
function toast(msg, act) {
  const e = $('#toast'), b = $('#toastAct'); $('#toastText').textContent = msg; e.hidden = false;
  b.hidden = !act; if (act) { b.textContent = act.label; b.onclick = () => { e.hidden = true; act.fn(); }; }
  clearTimeout(toast.h); toast.h = setTimeout(() => e.hidden = true, act ? 7000 : 3000);
}
function errText(m) {
  m = String(m || '');
  const map = { OVPN_NEEDS_KEYPASS: 'ovpnNeedsKeyPass', OVPN_KEYPASS: 'ovpnKeyPass', OVPN_DRIVER: 'ovpnDriver', OPENVPN_MISSING: 'ovpnMissing', CORE_MISSING: 'coreMissing', CLOSED: 'ksNote', RELAY_INVALID: 'RELAY_INVALID', OVPN_NEEDS_AUTH: 'ovpnNeedsAuth', PORT_BUSY: 'portBusy', OVPN_RESET: 'ovpnReset', OVPN_REFUSED: 'ovpnRefused', OVPN_RESOLVE: 'ovpnResolve', NO_SERVER: 'noServer' };
  if (map[m]) return t(map[m]);
  if (/^NO_TRAFFIC:/.test(m)) { const [, code, ...rest] = m.split(':'); return `${t('noTrafficHead')}\n${t('nt_' + code)}${rest.join(':') ? '\n» ' + rest.join(':') : ''}`; }
  if (/^CONFIG:/.test(m)) return `${t('configErr')}\n${m.slice(7)}`;
  if (/^OVPN_INSTALL_FAILED:/.test(m)) return tpl(t('ovpnInstallFail'), { c: m.slice(20) });
  if (/^UNSUPPORTED:/.test(m)) return `${t('unsupported')} (${m.slice(12)})`;
  if (/AUTH_FAILED/.test(m)) return t('ovpnAuth');
  if (/TLS key negotiation failed|TLS handshake failed/i.test(m)) return t('ovpnTls');
  if (/wintun|configure tun|create tun|start tun|access is denied/i.test(m)) return `${t('tunFail')}\n${m}`;
  if (/address already in use|only one usage|bind:/i.test(m)) return t('portBusy');
  if (/\b691\b/.test(m)) return t('err691');
  if (/\b809\b/.test(m)) return t('err809');
  return m;
}
function report(r) {
  if (!r || r.ok === false) return toast(t(r && I18N.fa[r.err] ? r.err : 'subFail'));
  const p = [];
  if (r.kind === 'sub') p.push(`${t('rSub')} (${r.added})`); else if (r.added) p.push(tpl(t('rAdded'), { n: r.added }));
  if (r.dup) p.push(tpl(t('rDup'), { n: r.dup }));
  if (r.invalid) p.push(tpl(t('rInvalid'), { n: r.invalid }));
  toast(p.join(' · ') || t('nothing'));
  if (r.needAuth && r.needAuth.length) askCreds(r.needAuth[0], false);
}
function askCreds(id, connect) {
  const n = S.nodes.find(x => x.id === id); credId = id; credConnect = connect;
  $('#cUser').value = (n && n.user) || ''; $('#cPass').value = (n && n.pass) || ''; $('#cKey').value = (n && n.keyPass) || '';
  $('#credSave').textContent = t(connect ? 'saveConnect' : 'save'); $('#dlgCred').showModal();
}

// ---------- live dashboard ----------
function pts(arr, max) { return arr.map((v, i) => `${(i * 300 / 59).toFixed(1)},${(76 - Math.min(1, v / max) * 70).toFixed(1)}`).join(' '); }
function renderLive() {
  $('#vDown').textContent = fmt(live.down) + '/s'; $('#vUp').textContent = fmt(live.up) + '/s';
  const max = Math.max(2048, ...hist.down, ...hist.up), pad = a => Array(60 - a.length).fill(0).concat(a), d = pad(hist.down), u = pad(hist.up);
  $('#lDown').setAttribute('points', pts(d, max)); $('#lUp').setAttribute('points', pts(u, max));
  $('#aDown').setAttribute('points', `0,79 ${pts(d, max)} 300,79`);
  $('#tSess').textContent = both({ up: live.sUp, down: live.sDown }); $('#tToday').textContent = both(S.today); $('#tAll').textContent = both(S.total);
}
function resetLive() { live = { up: 0, down: 0, sUp: 0, sDown: 0 }; hist = { up: [], down: [] }; renderLive(); }
setInterval(() => {
  const e = $('#timer');
  if (S.status.state === 'connected' && S.status.since) {
    const s = Math.floor((Date.now() - S.status.since) / 1000), p = x => String(x).padStart(2, '0');
    e.textContent = `${p(Math.floor(s / 3600))}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}`;
  } else e.textContent = '';
}, 1000);

// ---------- navigation ----------
function go(p) {
  S.page = p; document.body.dataset.page = p;
  document.querySelectorAll('.page').forEach(x => x.hidden = x.id !== 'pg' + p[0].toUpperCase() + p.slice(1));
  document.querySelectorAll('.nav[data-go]').forEach(b => b.classList.toggle('on', b.dataset.go === p));
  if (p === 'settings') { api.lan().then(l => { S.lan = l; fillSettings(); }); api.ovpnInfo().then(v => { $('#ovpnPath').value = v || t('notFound'); }); showSetTab(setTab); }
  $('.stage').scrollTop = 0; render();
}
document.querySelectorAll('[data-go]').forEach(b => b.onclick = () => go(b.dataset.go));

// ---------- render ----------
const rank = p => (p == null || p === -2 ? 1e9 : p < 0 ? 1e9 + 1 : p);
function visible() {
  let a = S.nodes.filter(n => !view.q || `${n.name} ${n.server} ${n.type}`.toLowerCase().includes(view.q));
  if (view.sort === 'ping') a = [...a].sort((x, y) => rank(pings[x.id]) - rank(pings[y.id]));
  return [...a].sort((x, y) => (y.fav ? 1 : 0) - (x.fav ? 1 : 0));   // favourites first (stable)
}
function pingView(id) {
  const p = pings[id];
  if (testing.has(id)) return { cls: 'testing', txt: '…', tip: '' };
  return { cls: p == null || p === -2 ? '' : p < 0 ? 'bad' : p < 300 ? 'ok' : 'slow', txt: p == null ? '' : p === -2 ? '—' : p < 0 ? '×' : p + ' ms',
    tip: p < 0 && p !== -2 && pingErr[id] ? `${t('nt_' + pingErr[id].err) || ''}${pingErr[id].detail ? '\n' + pingErr[id].detail : ''}` : '' };
}
async function testNode(id) {
  testing.add(id); render();
  const r = await api.ping(id); pings[id] = r && typeof r === 'object' ? r.ms : r; pingErr[id] = r && r.err ? r : null; testing.delete(id); render();
}
function render() {
  const L = S.settings.lang;
  document.documentElement.lang = L; document.documentElement.dir = L === 'fa' ? 'rtl' : 'ltr';
  document.querySelectorAll('[data-i]').forEach(e => e.textContent = t(e.dataset.i));
  document.querySelectorAll('[data-p]').forEach(e => e.placeholder = t(e.dataset.p));
  document.querySelectorAll('[data-title]').forEach(e => { e.title = t(e.dataset.title); e.setAttribute('aria-label', e.title); });
  document.title = t('appName'); $('#bname').textContent = t('appName');
  $('#lang').textContent = L === 'fa' ? 'EN' : 'فا';
  $('#navCount').textContent = S.nodes.length || '';
  const st = S.status.state, n = sel(), sys = n && SYS.includes(n.type), em = effMode(), liveN = isLive() && S.nodes.find(x => x.id === S.status.id);
  document.body.dataset.state = st; document.body.dataset.mode = em; document.body.dataset.armed = String(em === 'proxy' && !!S.status.armed);

  // hero
  document.querySelectorAll('#modes .mode').forEach(b => { b.classList.toggle('on', b.dataset.mode === em); b.disabled = b.dataset.mode === 'proxy' && !!sys; });
  const running = st === 'connected' && S.status.mode === 'proxy';
  $('#stateText').textContent = em === 'proxy' ? (running ? t('proxyActive') : st === 'connecting' ? t('connecting') : st === 'error' ? t('error') : S.status.armed ? t('proxyReady') : t('proxyOff')) : t(st);
  const nt = $('#stateNote'); nt.hidden = !S.status.note; nt.textContent = S.status.note ? t(S.status.note) : '';
  $('#whoName').textContent = liveN ? liveN.name : n ? n.name : t('pickServer');
  $('#modeHint').textContent = t(sys ? 'hintSysForced' : em === 'tun' ? 'hintTun' : 'hintProxy');
  $('#main').hidden = em === 'proxy';
  $('#main').textContent = isLive() ? t('disconnect') : t('connect'); $('#main').disabled = !n && !isLive();
  $('#orb').setAttribute('aria-label', t(isLive() ? 'disconnect' : 'connect')); $('#orb').disabled = em === 'proxy';
  $('#proxyBox').hidden = em !== 'proxy';
  $('#swProxy').checked = !!S.settings.proxyOn; $('#swSys').checked = !!S.settings.systemProxy;
  const pa = $('#proxyAddr'); pa.textContent = '';
  if (em === 'proxy') {
    const addrs = [`127.0.0.1:${S.status.gwPort || S.settings.port}`];
    if (S.status.gwLan) S.lan.forEach(ip => addrs.push(`${ip}:${S.status.gwLan}`));
    addrs.forEach((a, i) => {
      const b = document.createElement('button'), l = document.createElement('small'), v = document.createElement('b');
      b.type = 'button'; b.dataset.copy = a; b.title = t('copy'); l.textContent = i ? t('lanChip') : 'HTTP / SOCKS5'; v.textContent = a; b.append(l, v); pa.appendChild(b);
    });
  }
  const ip = S.lan[0], lanPort = em === 'proxy' ? S.status.gwLan : st === 'connected' ? S.status.lanPort : 0;
  const chip = $('#lanChip'); chip.hidden = !(lanPort && ip && !sys && em === 'tun'); chip.textContent = `${t('lanChip')}  ${ip}:${lanPort}`;
  const kc = $('#ksChip'); kc.hidden = !(st === 'connected' && S.status.ks && em === 'tun'); kc.textContent = t('ksOn');
  $('#msg').textContent = st === 'error' ? errText(S.status.message) : '';
  $('#ipRow').hidden = !((em === 'tun' && st === 'connected') || (em === 'proxy' && (st === 'connected' || S.status.armed)));
  $('#restoreNow').hidden = !(st === 'error' && S.status.ks);
  $('#logBtn').hidden = st !== 'error';
  $('#ovpnHelp').hidden = !(st === 'error' && S.status.message === 'OPENVPN_MISSING');
  $('#errActions').hidden = $('#restoreNow').hidden && $('#logBtn').hidden && $('#ovpnHelp').hidden;
  const note = $('#dashNote'); note.hidden = !(st === 'connected' && sys); note.textContent = t('noStats');

  // quick switch
  const q = $('#quick'); q.textContent = '';
  const qn = visible().slice(0, 12);
  if (!qn.length) { const p = document.createElement('span'); p.className = 'qempty'; p.textContent = t('emptyBody'); q.appendChild(p); }
  for (const x of qn) {
    const b = document.createElement('button'), s = document.createElement('span'), sm = document.createElement('small'), pv = pingView(x.id);
    b.type = 'button'; b.dataset.id = x.id; b.className = 'qchip' + (n && n.id === x.id ? ' sel' : '') + (S.status.id === x.id && st === 'connected' ? ' live' : '');
    s.textContent = x.name; sm.textContent = pv.txt; b.append(s, sm); q.appendChild(b);
  }

  // servers page
  const vis = visible();
  $('#count').textContent = view.q ? `(${vis.length}/${S.nodes.length})` : S.nodes.length ? `(${S.nodes.length})` : '';
  $('#subsBtn').hidden = !S.subs.length; $('#sortBtn').classList.toggle('on', view.sort === 'ping');
  $('#nodes').innerHTML = vis.map(x => {
    const pv = pingView(x.id), cur = n && n.id === x.id, lv = st === 'connected' && S.status.id === x.id;
    return `<li class="node${cur ? ' sel' : ''}${lv ? ' live' : ''}" data-id="${esc(x.id)}">` +
      `<div class="nTop"><span class="tag ${kind(x.type)}">${esc(x.type)}</span>${lv ? '<i class="liveDot"></i>' : ''}<span class="grow"></span><span class="ms ${pv.cls}" title="${esc(pv.tip)}">${pv.txt}</span></div>` +
      `<div class="nm"><b>${esc(x.name)}</b><small dir="ltr">${esc(x.server)}${x.port ? ':' + esc(x.port) : ''}</small></div>` +
      `<div class="acts"><button class="fav${x.fav ? ' on' : ''}" data-act="fav" title="${esc(t('favorite'))}" aria-label="${esc(t('favorite'))}"><svg class="ic"><use href="#i-star"/></svg></button><span class="sp-grow"></span>` +
      `<button class="test" data-act="test" title="${esc(t('testOne'))}" aria-label="${esc(t('testOne'))}"><svg class="ic"><use href="#i-zap"/></svg></button>` +
      `<button data-act="share" title="${esc(t('share'))}" aria-label="${esc(t('share'))}"><svg class="ic"><use href="#i-share"/></svg></button>` +
      `<button data-act="edit" title="${esc(t('edit'))}" aria-label="${esc(t('edit'))}"><svg class="ic"><use href="#i-edit"/></svg></button>` +
      `<button class="del" data-act="del" title="${esc(t('remove'))}" aria-label="${esc(t('remove'))}"><svg class="ic"><use href="#i-trash"/></svg></button></div></li>`;
  }).join('');
  $('#empty').hidden = S.nodes.length > 0; $('#nodes').hidden = !S.nodes.length; $('.serversHint').hidden = !S.nodes.length;
  renderLive();
  if ($('#dlgAdd').open && addTab === 'manual') renderManual();
  if (S.page === 'settings') fillSettings(true);
}
async function refresh() { S = { ...S, ...(await api.state()) }; render(); }
const setting = async o => { S.settings = await api.settings(o); render(); };

// ---------- main controls ----------
$('#lang').onclick = () => setting({ lang: S.settings.lang === 'fa' ? 'en' : 'fa' });
$('#modes').onclick = e => { const b = e.target.closest('.mode'); if (b && !b.disabled && b.dataset.mode !== S.settings.mode) setting({ mode: b.dataset.mode }); };
const mainAction = () => { if (effMode() === 'proxy') return; if (isLive()) return api.disconnect(); const n = sel(); if (n) api.connect(n.id); };
$('#main').onclick = mainAction; $('#orb').onclick = mainAction;
$('#who').onclick = () => go('servers');
$('#ipBtn').onclick = async () => {
  const r = $('#ipRes'); r.className = ''; r.textContent = t('checking');
  const x = await api.ipcheck();
  if (x && x.ok) r.textContent = `${x.flag} ${x.city ? x.city + ' · ' : ''}${x.country} · ${x.ip}`; else { r.className = 'err'; r.textContent = t('ipFail'); }
};
$('#restoreNow').onclick = () => api.restore();
$('#logBtn').onclick = () => { setTab = 'logs'; go('settings'); };
$('#getOvpn').onclick = () => api.openLink('https://openvpn.net/community-downloads/');
async function pickOvpn() {
  const p = await api.pickOpenvpn(); if (!p) return;
  if (p === 'bad') return toast(t('ovpnBadFile'));
  $('#ovpnPath').value = p; toast(t('saved')); render();
}
$('#pickOvpn').onclick = pickOvpn; $('#ovpnPick').onclick = pickOvpn;
$('#swProxy').onchange = e => setting({ proxyOn: e.target.checked });
$('#swSys').onchange = e => setting({ systemProxy: e.target.checked });
$('#proxyAddr').onclick = async e => { const b = e.target.closest('[data-copy]'); if (b) { await api.copy(b.dataset.copy); toast(t('copied')); } };
$('#quick').onclick = e => { const b = e.target.closest('.qchip'); if (b) setting({ last: b.dataset.id }); };
$('#quick').ondblclick = e => { const b = e.target.closest('.qchip'); if (b) setting({ last: b.dataset.id }).then(() => api.connect(b.dataset.id)); };

$('#nodes').onclick = async e => {
  const li = e.target.closest('li'); if (!li) return;
  const id = li.dataset.id, n = S.nodes.find(x => x.id === id), act = e.target.closest('[data-act]');
  if (act) {
    if (act.dataset.act === 'fav') { await api.fav(id); return refresh(); }
    if (act.dataset.act === 'test') return testNode(id);
    if (act.dataset.act === 'share') return openShare(id);
    if (act.dataset.act === 'edit') return openAdd(n);
    if (act.dataset.act === 'del') {
      lastRemoved = await api.remove(id); await refresh();
      return toast(tpl(t('removed'), { name: n.name }), { label: t('undo'), fn: async () => { if (lastRemoved) { await api.undoRemove(lastRemoved); lastRemoved = null; refresh(); } } });
    }
  }
  setting({ last: id });   // proxy mode: takes effect immediately (the core starts on the next request)
};
$('#nodes').ondblclick = e => { const li = e.target.closest('li'); if (li && !e.target.closest('[data-act]')) setting({ last: li.dataset.id }).then(() => api.connect(li.dataset.id)); };
$('#pingAll').onclick = () => S.nodes.forEach(n => testNode(n.id));
$('#q').oninput = e => { view.q = e.target.value.trim().toLowerCase(); render(); };
$('#sortBtn').onclick = () => { view.sort = view.sort === 'ping' ? 'default' : 'ping'; render(); };
$('#subsBtn').onclick = async () => { toast(t('updating')); const r = await api.subUpdate(); toast(r.ok ? t('subUpdated') : t(r.err || 'subFail')); refresh(); };
document.querySelectorAll('[data-close]').forEach(b => b.onclick = () => b.closest('dialog').close());

// ---------- add / edit dialog ----------
const PORTS = { vless: '443', vmess: '443', trojan: '443', shadowsocks: '8388', socks: '1080', http: '8080', hysteria2: '443', hysteria: '443', tuic: '443', anytls: '443', ssh: '22', wireguard: '51820' };
function blank(p) {
  return { type: p, name: '', server: '', port: PORTS[p] || '', net: 'tcp', security: p === 'trojan' ? 'tls' : 'none', aid: '0', scy: 'auto', mtu: '1280', flow: '', fp: '',
    method: 'chacha20-ietf-poly1305', plugin: '', cc: 'bbr', udpMode: 'native', hops: [] };
}
function nodeToForm(n) {
  const v = { ...blank(n.type), ...n };
  v.port = String(n.port || ''); v.net = n.net || 'tcp'; v.security = n.security || 'none'; v.fp = n.fp || ''; v.flow = n.flow || ''; v.aid = String(n.aid ?? 0);
  v.mtu = String(n.mtu || 1280); v.plugin = n.plugin || ''; v.cc = n.cc || 'bbr'; v.udpMode = n.udpMode || 'native'; v.method = n.method || v.method;
  if (n.type === 'http') v.tls = n.security === 'tls';
  if (n.type === 'wireguard') v.address = (n.address || []).join(', ');
  if (n.type === 'relay') v.hops = [...(n.chain || [])];
  delete v.id; delete v.sub; delete v.fav; return v;
}
function openAdd(n, tab) {
  editId = n ? n.id : null;
  $('#addHead').textContent = t(n ? 'editTitle' : 'addTitle');
  $('#addTabs').hidden = !!n; $('#mProto').disabled = !!n;
  if (n) { mv = nodeToForm(n); $('#mProto').value = n.type; showTab('manual'); }
  else { $('#addText').value = ''; runDetect(); if (tab === 'manual') { if (!mv.type) setProto('vless'); showTab('manual'); } else showTab('link'); }
  $('#dlgAdd').showModal();
}
$('#dlgAdd').addEventListener('close', () => { editId = null; $('#addTabs').hidden = false; $('#mProto').disabled = false; });
$('#add').onclick = () => openAdd();
$('#obManual').onclick = () => openAdd(null, 'manual');
$('#obFile').onclick = async () => { const r = await api.file(); if (r.added || r.dup || r.invalid) { report(r); refresh(); } };
$('#obPaste').onclick = async () => { const txt = await api.clipboardRead(); if (txt && txt.trim()) { report(await api.smart(txt)); refresh(); } else openAdd(); };

let detTimer;
async function runDetect() {
  const d = await api.detect($('#addText').value); lastDet = d;
  let msg = '', bad = false;
  if (d.kind === 'sub') msg = t('detSub'); else if (d.kind === 'wireguard') msg = 'WireGuard'; else if (d.kind === 'openvpn') msg = 'OpenVPN';
  else if (d.kind === 'links') {
    msg = Object.entries(d.counts).map(([k, v]) => `${k} ×${v}`).join(' · ');
    if (d.invalid) { msg += (msg ? ' · ' : '') + tpl(t('detInvalid'), { n: d.invalid }); bad = !d.total; }
  }
  $('#detect').textContent = msg; $('#detect').classList.toggle('bad', bad);
  $('#addGo').disabled = !d.total; $('#addGo').textContent = d.total > 1 ? `${t('add')} (${d.total})` : t('add');
}
$('#addText').oninput = () => { clearTimeout(detTimer); detTimer = setTimeout(runDetect, 250); };
$('#addGo').onclick = async () => {
  const r = await api.smart($('#addText').value); report(r);
  if (r && r.ok !== false) { $('#addText').value = ''; $('#dlgAdd').close(); } refresh();
};
$('#addPaste').onclick = async () => { $('#addText').value = await api.clipboardRead(); runDetect(); };
$('#addFile').onclick = async () => { const r = await api.file(); if (r.added || r.dup || r.invalid) { $('#dlgAdd').close(); report(r); refresh(); } };

document.addEventListener('paste', async e => {
  if (document.querySelector('dialog[open]') || (e.target.closest && e.target.closest('input,textarea'))) return;
  const txt = e.clipboardData.getData('text'); if (!txt.trim()) return;
  report(await api.smart(txt)); refresh();
});
document.addEventListener('keydown', e => {
  if (document.querySelector('dialog[open]')) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') { e.preventDefault(); openAdd(); }
  else if (e.key === '/' && !/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)) { e.preventDefault(); go('servers'); $('#q').focus(); }
});
document.addEventListener('dragover', e => e.preventDefault());
document.addEventListener('drop', async e => {
  e.preventDefault();
  for (const f of e.dataTransfer.files) { const p = api.pathOf(f); report(p ? await api.importPath(p) : await api.smart(await f.text())); }
  refresh();
});
$('#credSave').onclick = async () => {
  await api.creds(credId, $('#cUser').value, $('#cPass').value, $('#cKey').value); $('#dlgCred').close(); await refresh();
  if (credConnect) api.connect(credId);
};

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
  sni: { k: 'sni', l: 'SNI', t: 'text' }, alpn: { k: 'alpn', l: 'ALPN', t: 'text', ph: 'h3' },
  insecure: { k: 'insecure', l: L('پذیرفتن گواهی نامعتبر (ناامن)', 'Allow invalid certificate (insecure)'), t: 'check' },
  up: { k: 'up', l: L('سرعت آپلود Mbps (اختیاری)', 'Upload Mbps (optional)'), t: 'number' },
  down: { k: 'down', l: L('سرعت دانلود Mbps (اختیاری)', 'Download Mbps (optional)'), t: 'number' },
  ports: { k: 'ports', l: L('بازه پورت‌ها برای Port hopping (اختیاری)', 'Port range for hopping (optional)'), t: 'text', ph: '20000-30000' }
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
  vmess: [F.name, F.server, F.port, F.uuid, { k: 'aid', l: 'Alter ID', t: 'number' }, { k: 'scy', l: L('رمزنگاری', 'Encryption'), t: 'select', o: ['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none'] }, ...TR],
  trojan: [F.name, F.server, F.port, F.pass, ...TR],
  shadowsocks: [F.name, F.server, F.port, { k: 'method', l: L('روش رمزنگاری', 'Cipher'), t: 'select', o: SS_M }, F.pass,
    { k: 'plugin', l: 'Plugin', t: 'select', o: ['', 'obfs-local', 'v2ray-plugin'], re: 1 },
    { k: 'pluginOpts', l: L('تنظیمات پلاگین', 'Plugin options'), t: 'text', ph: 'obfs=http;obfs-host=example.com', if: v => !!v.plugin }],
  socks: [F.name, F.server, F.port, F.userO, F.passO],
  http: [F.name, F.server, F.port, F.userO, F.passO, { k: 'tls', l: L('HTTPS (با TLS)', 'HTTPS (TLS)'), t: 'check', re: 1 }, { ...F.sni, if: v => !!v.tls }, { ...F.insecure, if: v => !!v.tls }],
  hysteria2: [F.name, F.server, F.port, F.pass, { k: 'obfsPassword', l: L('رمز Obfs (salamander، اختیاری)', 'Obfs password (salamander, optional)'), t: 'password' }, F.sni, F.alpn, F.ports, F.up, F.down, F.insecure],
  hysteria: [F.name, F.server, F.port, { k: 'auth', l: L('رشته احراز هویت', 'Auth string'), t: 'password' }, { k: 'obfs', l: L('Obfs (اختیاری)', 'Obfs (optional)'), t: 'password' }, F.ports, F.up, F.down, F.sni, F.alpn, F.insecure],
  tuic: [F.name, F.server, F.port, F.uuid, F.passO, { k: 'cc', l: L('کنترل ازدحام', 'Congestion control'), t: 'select', o: ['bbr', 'cubic', 'new_reno'] },
    { k: 'udpMode', l: L('حالت UDP', 'UDP relay mode'), t: 'select', o: ['native', 'quic'] }, F.sni, F.alpn, F.insecure],
  anytls: [F.name, F.server, F.port, F.pass, F.sni, F.insecure],
  ssh: [F.name, F.server, F.port, F.user, F.pass, { k: 'privateKey', l: L('کلید خصوصی (اختیاری، به‌جای رمز عبور)', 'Private key (optional, instead of password)'), t: 'area', rows: 4 }],
  wireguard: [F.name, F.server, F.port, { k: 'privateKey', l: L('کلید خصوصی', 'Private key'), t: 'password' },
    { k: 'address', l: L('آدرس داخلی (Interface Address)', 'Interface address'), t: 'text', ph: '10.0.0.2/32' }, { k: 'publicKey', l: L('کلید عمومی سرور', 'Server public key'), t: 'text' },
    { k: 'psk', l: L('Pre-shared key (اختیاری)', 'Pre-shared key (optional)'), t: 'password' }, { k: 'mtu', l: 'MTU', t: 'number' }],
  openvpn: [F.name, { k: 'config', l: L('محتوای فایل ovpn.', '.ovpn file contents'), t: 'area', rows: 8 }, { ...F.userO, k: 'user' }, { k: 'pass', l: L('رمز عبور (اختیاری)', 'Password (optional)'), t: 'password' },
    { k: 'keyPass', l: L('رمز کلید خصوصی — Private key password (اگر کلید رمزدار است)', 'Private key password (if the key is encrypted)'), t: 'password' }],
  relay: [F.name, { k: 'hops', l: L('سرورهای زنجیره (ترتیب انتخاب = ترتیب عبور)', 'Chain servers (click order = hop order)'), t: 'hops' }],
  ikev2: [F.name, F.server, F.user, F.pass, SYSNOTE],
  l2tp: [F.name, F.server, F.user, F.pass, { k: 'psk', l: L('کلید از پیش‌اشتراکی IPsec (PSK)', 'IPsec pre-shared key (PSK)'), t: 'password' }, SYSNOTE],
  sstp: [F.name, F.server, F.user, F.pass, SYSNOTE],
  pptp: [F.name, F.server, F.user, F.pass, { t: 'note', l: L('PPTP رمزنگاری ضعیفی دارد و ناامن است؛ فقط در صورت اجبار استفاده کنید.', 'PPTP is cryptographically broken. Use only if you must.') }, SYSNOTE]
};
function setProto(p) { const keep = { name: mv.name || '', server: mv.server || '' }; mv = { ...blank(p), ...keep }; $('#mProto').value = p; renderManual(); }
function renderManual() {
  const box = $('#mFields'); box.textContent = '';
  for (const f of SCHEMA[mv.type] || []) {
    if (f.if && !f.if(mv)) continue;
    const lab = typeof f.l === 'string' ? f.l : f.l[S.settings.lang];
    if (f.t === 'note') { const p = document.createElement('p'); p.className = 'mnote'; p.textContent = lab; box.appendChild(p); continue; }
    const span = document.createElement('span'); span.textContent = lab;
    if (f.t === 'hops') {
      const wrap = document.createElement('div'), list = document.createElement('div'); wrap.className = 'fld'; list.className = 'hops';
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
    } else if (f.t === 'area') { el = document.createElement('textarea'); el.rows = f.rows || 4; el.value = mv[f.k] || ''; el.spellcheck = false; }
    else if (f.t === 'check') { el = document.createElement('input'); el.type = 'checkbox'; el.checked = !!mv[f.k]; }
    else { el = document.createElement('input'); el.type = f.t; el.value = mv[f.k] ?? ''; if (f.ph) el.placeholder = f.ph; el.autocomplete = 'off'; }
    el.dir = 'ltr';
    el.addEventListener(f.t === 'select' || f.t === 'check' ? 'change' : 'input', () => { mv[f.k] = f.t === 'check' ? el.checked : el.value; if (f.re) renderManual(); });
    const wrap = document.createElement('label');
    if (f.t === 'check') { wrap.className = 'chk'; wrap.append(el, span); } else { wrap.className = 'fld'; wrap.append(span, el); }
    box.appendChild(wrap);
  }
}
function showTab(x) {
  addTab = x;
  document.querySelectorAll('#addTabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === x));
  $('#paneLink').hidden = x !== 'link'; $('#paneManual').hidden = x !== 'manual';
  $('#addGo').hidden = x !== 'link'; $('#mSave').hidden = x !== 'manual';
  if (x === 'manual') renderManual();
}
$('#addTabs').onclick = e => { const b = e.target.closest('button'); if (b) { if (b.dataset.tab === 'manual' && !mv.type) setProto('vless'); showTab(b.dataset.tab); } };
$('#mProto').onchange = e => setProto(e.target.value);
$('#mSave').onclick = async () => {
  const r = await api.manual({ ...mv, id: editId });
  if (!r.ok) return toast(t(r.err));
  $('#dlgAdd').close(); toast(r.dup ? tpl(t('rDup'), { n: r.dup }) : t('saved'));
  mv.name = ''; mv.server = ''; await refresh();
  if (r.needAuth && r.needAuth.length) askCreds(r.needAuth[0], false);
};
setProto('vless');

// ---------- share ----------
async function openShare(id) {
  const r = await api.share(id); if (!r) return;
  $('#shName').textContent = r.name; $('#shText').value = r.text;
  $('#shQr').hidden = !r.qr; if (r.qr) $('#shQr').src = r.qr;
  $('#shSave').hidden = r.kind !== 'file'; $('#shSave').onclick = async () => { if (await api.saveText(r.name, r.text, r.ext)) toast(t('saved')); };
  $('#shCopy').onclick = async () => { await api.copy(r.text); toast(t('copied')); };
  $('#dlgShare').showModal();
}
$('#shText').onclick = e => e.target.select();

// ---------- settings page ----------
function renderLan() {
  $('#shareBox').hidden = !S.settings.shareLan;
  $('#lanList').textContent = S.lan.length ? S.lan.map(ip => `${ip}:${S.settings.lanPort}`).join('\n') : t('lanOff');
}
function renderSubs() {
  const box = $('#subList'); box.textContent = '';
  if (!S.subs.length) { const p = document.createElement('p'); p.className = 'hint left'; p.textContent = t('noSubs'); box.appendChild(p); return; }
  for (const s of S.subs) {
    const row = document.createElement('div'), nm = document.createElement('div'), b = document.createElement('b'), sm = document.createElement('small');
    row.className = 'sub-item'; nm.className = 'nm grow'; b.textContent = s.name;
    const bits = [tpl(t('subNodes'), { n: s.count || 0 })];
    if (s.info && s.info.total) bits.push(tpl(t('subUsed'), { used: fmt(s.info.up + s.info.down), total: fmt(s.info.total) }));
    if (s.info && s.info.expire) bits.push(tpl(t('subExp'), { d: new Date(s.info.expire * 1000).toLocaleDateString(S.settings.lang === 'fa' ? 'fa-IR' : 'en-GB') }));
    sm.textContent = bits.join(' · '); nm.append(b, sm);
    const up = document.createElement('button'), del = document.createElement('button');
    up.className = 'icon'; up.innerHTML = '<svg class="ic"><use href="#i-refresh"/></svg>'; up.title = t('refreshSubs');
    del.className = 'icon'; del.innerHTML = '<svg class="ic"><use href="#i-trash"/></svg>'; del.title = t('remove');
    up.onclick = async () => { toast(t('updating')); const r = await api.subUpdate(s.id); toast(r.ok ? t('subUpdated') : t(r.err || 'subFail')); refresh(); };
    del.onclick = async () => { if (confirm(tpl(t('confirmDel'), { name: s.name }))) { await api.subRemove(s.id, true); refresh(); } };
    row.append(nm, up, del); box.appendChild(row);
  }
}
function fillSettings(keepFocus) {
  document.querySelectorAll('[data-s]').forEach(el => {
    if (keepFocus && el === document.activeElement) return;
    const v = S.settings[el.dataset.s]; if (el.type === 'checkbox') el.checked = !!v; else el.value = v ?? '';
  });
  renderLan(); renderSubs();
}
function showSetTab(x) {
  setTab = x;
  document.querySelectorAll('#setTabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === x));
  document.querySelectorAll('[data-pane]').forEach(p => p.hidden = p.dataset.pane !== x);
  if (x === 'logs') { const b = $('#logBox'); b.textContent = S.logs.join('\n'); b.scrollTop = b.scrollHeight; }
}
$('#setTabs').onclick = e => { const b = e.target.closest('button'); if (b) showSetTab(b.dataset.tab); };
document.querySelectorAll('[data-s]').forEach(el => el.addEventListener('change', async () => {
  const kd = el.dataset.k, v = kd === 'bool' ? el.checked : kd === 'int' ? parseInt(el.value, 10) : el.value;
  await setting({ [el.dataset.s]: v }); fillSettings();
}));
$('#subUpdAll').onclick = async () => { toast(t('updating')); const r = await api.subUpdate(); toast(r.ok ? t('subUpdated') : t(r.err || 'subFail')); refresh(); };
$('#exportAll').onclick = async () => { if (await api.exportAll()) toast(t('saved')); };
$('#importBackup').onclick = async () => { const r = await api.importBackup(); report(r); refresh(); };
$('#restore').onclick = async () => { await api.restore(); toast('OK'); };
$('#copyLog').onclick = async () => { await api.copy(S.logs.join('\n')); toast(t('copied')); };
$('#resetUsage').onclick = async () => { const u = await api.resetUsage(); S.today = u.today; S.total = u.total; renderLive(); toast('OK'); };

// ---------- events from the main process ----------
api.on('status', st => {
  const was = S.status.state; S.status = st;
  if (st.state !== 'connected' && was === 'connected') resetLive();
  render();
  if (st.state === 'error' && st.id && (['OVPN_NEEDS_AUTH', 'OVPN_NEEDS_KEYPASS', 'OVPN_KEYPASS'].includes(st.message) || /AUTH_FAILED/.test(st.message || '')) && !$('#dlgCred').open) askCreds(st.id, true);
});
api.on('stats', s => {
  live = { up: s.up, down: s.down, sUp: s.sUp, sDown: s.sDown }; S.today = s.today; S.total = s.total;
  hist.up.push(s.up); hist.down.push(s.down); if (hist.up.length > 60) { hist.up.shift(); hist.down.shift(); }
  renderLive();
});
api.on('log', l => {
  S.logs.push(l); if (S.logs.length > 300) S.logs.shift();
  if (S.page === 'settings' && setTab === 'logs') { const b = $('#logBox'); b.textContent = S.logs.join('\n'); b.scrollTop = b.scrollHeight; }
});
api.on('refresh', refresh);
api.on('clipOffer', o => {
  const parts = o.kind === 'links' ? Object.entries(o.counts).map(([k, v]) => `${k} ×${v}`).join(' · ') : o.kind === 'wireguard' ? 'WireGuard' : 'OpenVPN';
  $('#bannerText').textContent = `${t('clipFound')} ${parts}`; $('#banner').hidden = false;
});
$('#bannerNo').onclick = () => { $('#banner').hidden = true; };
$('#bannerAdd').onclick = async () => { $('#banner').hidden = true; const txt = await api.clipboardRead(); report(await api.smart(txt)); refresh(); };
refresh().then(() => go('home'));
