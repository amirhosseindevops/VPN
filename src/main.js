'use strict';
const { app, BrowserWindow, ipcMain, dialog, safeStorage, clipboard, shell, Tray, Menu, nativeImage, net: eNet } = require('electron');
const path = require('path'), fs = require('fs'), net = require('net'), os = require('os'), http = require('http'), crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');
const { parseTextEx, parseWg, parseOvpn } = require('./parser');
const { buildSingbox, CHAIN } = require('./config');
const brand = require('./brand');
const { prepare } = require('./ovpn');
const { shareText, fingerprint } = require('./share');
let QR = null; try { QR = require('qrcode'); } catch { /* optional */ }

if (!app.requestSingleInstanceLock()) app.quit();
app.setAppUserModelId(brand.appId);

const data = app.getPath('userData');
const storeFile = path.join(data, 'store.bin'), ksFlag = path.join(data, 'ks.flag'), pxFlag = path.join(data, 'proxy.flag'), lanFlag = path.join(data, 'lan.flag');
const ovpnDir = path.join(data, 'ovpn');
const iconPath = path.join(__dirname, '..', 'assets', 'icon.png');
const coreDir = process.env.PV_CORE_DIR || (app.isPackaged ? path.join(process.resourcesPath, 'cores') : path.join(__dirname, '..', 'cores'));   // PV_CORE_DIR: used by the simulation tests
const singbox = path.join(coreDir, 'sing-box.exe');
const defaults = {
  lang: 'fa', mode: 'tun', port: 2080, killSwitch: true, bypassLan: true, dns: '1.1.1.1', bootstrapDns: 'system', tunStack: 'mixed', last: null,
  shareLan: false, lanPort: 2081, lanUser: '', lanPass: '',
  bypassIr: false, directList: '', bypassApps: '',
  openvpnPath: '', systemProxy: false, proxyOn: true, idleStopMin: 5, closeToTray: true, startMinimized: false, autostart: false, autoConnect: false, autoReconnect: true, autoUpdateSubs: true
};
const NATIVE = { ikev2: 'Ikev2', l2tp: 'L2tp', sstp: 'Sstp', pptp: 'Pptp' };   // Windows built-in VPN client
const opt = { windowsHide: true, stdio: 'ignore' };
const rm = f => { try { fs.unlinkSync(f); } catch { /* none */ } };

let store = { nodes: [], subs: [], settings: { ...defaults }, usage: { total: { up: 0, down: 0 }, days: {} }, window: null };
let gw = null, core = null, coreP = null, coreFail = null, checkedKey = '', procKind = 'tun';
let win = null, tray = null, quitting = false, proc = null, logs = [], status = { state: 'idle' }, busy = false, nativeName = null, statsReq = null, lastSave = 0, retry = 0;

// ---------- storage (encrypted with Windows DPAPI via safeStorage) ----------
function load() {
  try {
    let f = storeFile;
    if (!fs.existsSync(f)) f = brand.legacyDirs.map(d => path.join(app.getPath('appData'), d, 'store.bin')).find(p => fs.existsSync(p)) || f; // migrate from earlier names
    const b = fs.readFileSync(f);
    const j = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : b.toString());
    store = { ...store, nodes: j.nodes || [], subs: j.subs || [], settings: { ...defaults, ...j.settings }, usage: j.usage || store.usage, window: j.window || null };
  } catch { /* first run */ }
}
function save() {
  const j = JSON.stringify(store);
  fs.writeFileSync(storeFile, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(j) : j);
}
const send = (c, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(c, ...a); };
function log(s) { s = String(s).replace(/\x1b\[[0-9;]*m/g, '').trimEnd(); if (!s) return; logs.push(s); if (logs.length > 300) logs.shift(); send('log', s); }
function setStatus(state, extra = {}) { status = { state, ...extra, ks: fs.existsSync(ksFlag), armed: !!gw, gwPort: gw ? gw.port : 0, gwLan: gw ? gw.lanPort : 0 }; send('status', status); rebuildTray(); }

// ---------- tray ----------
const showWin = () => { if (win) { win.show(); if (win.isMinimized()) win.restore(); win.focus(); } };
function rebuildTray() {
  if (!tray) return;
  const fa = store.settings.lang === 'fa', on = ['connecting', 'connected'].includes(status.state);
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: fa ? 'نمایش' : 'Show', click: showWin },
    store.settings.mode === 'proxy'
      ? { label: fa ? 'پروکسی فعال' : 'Proxy enabled', type: 'checkbox', checked: !!store.settings.proxyOn, click: m => { store.settings.proxyOn = m.checked; save(); apply().then(() => send('refresh')); } }
      : { label: on ? (fa ? 'قطع اتصال' : 'Disconnect') : (fa ? 'اتصال' : 'Connect'), click: () => { if (on) disconnect(); else if (store.settings.last) connect(store.settings.last); } },
    { type: 'separator' },
    { label: fa ? 'خروج' : 'Quit', click: () => { quitting = true; app.quit(); } }
  ]));
  tray.setToolTip(brand.name + ' — ' + status.state);
}
function createTray() {
  try { tray = new Tray(nativeImage.createFromPath(iconPath).resize({ width: 16, height: 16 })); tray.on('click', showWin); rebuildTray(); }
  catch (e) { tray = null; log('tray: ' + e.message); }
}
function setAutostart(on) {
  const exe = process.env.PORTABLE_EXECUTABLE_FILE || process.execPath;
  try {
    if (on) execFileSync('schtasks', ['/Create', '/TN', brand.name, '/TR', `"${exe}" --autostart`, '/SC', 'ONLOGON', '/RL', 'HIGHEST', '/F'], opt);
    else execFileSync('schtasks', ['/Delete', '/TN', brand.name, '/F'], opt);
  } catch (e) { log('autostart: ' + e.message); }
}

// ---------- usage statistics ----------
const dayKey = () => new Date().toLocaleDateString('en-CA');
const usageSummary = () => ({ today: store.usage.days[dayKey()] || { up: 0, down: 0 }, total: store.usage.total });
function addUsage(up, down) {
  const u = store.usage; u.total.up += up; u.total.down += down;
  const k = dayKey(), d = u.days[k] || (u.days[k] = { up: 0, down: 0 }); d.up += up; d.down += down;
  if (Date.now() - lastSave > 30000) {
    lastSave = Date.now();
    Object.keys(u.days).sort().slice(0, -60).forEach(x => delete u.days[x]);
    save();
  }
}
function stopStats() { if (statsReq) { try { statsReq.destroy(); } catch { /* */ } statsReq = null; } }
function startStats(port, secret, tries = 0) {
  stopStats(); let sUp = 0, sDown = 0, buf = '';
  const req = http.get({ host: '127.0.0.1', port, path: '/traffic', headers: { Authorization: 'Bearer ' + secret } }, res => {
    res.setEncoding('utf8');
    res.on('data', d => {
      buf += d; let i;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i); buf = buf.slice(i + 1);
        try { const j = JSON.parse(line); sUp += j.up; sDown += j.down; addUsage(j.up, j.down); send('stats', { up: j.up, down: j.down, sUp, sDown, ...usageSummary() }); } catch { /* partial */ }
      }
    });
  });
  statsReq = req;
  req.on('error', () => { if (statsReq === req && status.state === 'connected' && tries < 15) setTimeout(() => { if (statsReq === req) startStats(port, secret, tries + 1); }, 1000); });
}

// ---------- Windows helpers ----------
const RULE = brand.name + '-KS', LAN_RULE = brand.name + '-LAN';
const netsh = a => { try { execFileSync('netsh', a, opt); } catch (e) { log('netsh: ' + e.message); } };
function ksOn(exe) {
  netsh(['advfirewall', 'firewall', 'delete', 'rule', `name=${RULE}`]);   // the block policy stays active while rules are refreshed
  const add = extra => netsh(['advfirewall', 'firewall', 'add', 'rule', `name=${RULE}`, 'dir=out', 'action=allow', 'enable=yes', ...extra]);
  add([`program=${exe}`]);                                              // the core itself may reach the VPN server
  add(['localip=172.19.0.0/30,fdfe:dcba:9876::/126']);                  // traffic that enters the tunnel interface
  add(['protocol=udp', 'localport=68', 'remoteport=67']);               // DHCP
  netsh(['advfirewall', 'set', 'allprofiles', 'firewallpolicy', 'blockinbound,blockoutbound']);
  fs.writeFileSync(ksFlag, '1');
}
function ksOff(force) {
  if (!force && !fs.existsSync(ksFlag)) return;
  netsh(['advfirewall', 'set', 'allprofiles', 'firewallpolicy', 'blockinbound,allowoutbound']);
  netsh(['advfirewall', 'firewall', 'delete', 'rule', `name=${RULE}`]);
  rm(ksFlag);
}
function lanOn(port) {   // allow other devices on a Private/Domain network to reach the shared proxy port
  lanOff(true);
  for (const proto of ['TCP', 'UDP'])
    netsh(['advfirewall', 'firewall', 'add', 'rule', `name=${LAN_RULE}`, 'dir=in', 'action=allow', `protocol=${proto}`, `localport=${port}`, 'profile=private,domain']);
  fs.writeFileSync(lanFlag, '1');
}
function lanOff(force) {
  if (!force && !fs.existsSync(lanFlag)) return;
  netsh(['advfirewall', 'firewall', 'delete', 'rule', `name=${LAN_RULE}`]); rm(lanFlag);
}
function lanIps() {
  const r = [];
  for (const l of Object.values(os.networkInterfaces()))
    for (const a of l || []) if (a.family === 'IPv4' && !a.internal && !a.address.startsWith('172.19.0.') && !a.address.startsWith('169.254.')) r.push(a.address);
  return r;
}
const REFRESH = "$s='[DllImport(\"wininet.dll\")]public static extern bool InternetSetOption(IntPtr h,int o,IntPtr b,int l);';" +
  "$t=Add-Type -MemberDefinition $s -Name W -Namespace N -PassThru;" +
  "$t::InternetSetOption([IntPtr]::Zero,39,[IntPtr]::Zero,0)|Out-Null;$t::InternetSetOption([IntPtr]::Zero,37,[IntPtr]::Zero,0)|Out-Null";
function setSysProxy(on, port, force) {
  const k = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings';
  if (!on && !force && !fs.existsSync(pxFlag)) return;
  try {
    if (on) {
      execFileSync('reg', ['add', k, '/v', 'ProxyServer', '/t', 'REG_SZ', '/d', `127.0.0.1:${port}`, '/f'], opt);
      execFileSync('reg', ['add', k, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '1', '/f'], opt);
      fs.writeFileSync(pxFlag, '1');
    } else {
      execFileSync('reg', ['add', k, '/v', 'ProxyEnable', '/t', 'REG_DWORD', '/d', '0', '/f'], opt);
      rm(pxFlag);
    }
  } catch (e) { log('proxy: ' + e.message); }
  execFile('powershell', ['-NoProfile', '-NonInteractive', '-Command', REFRESH], { windowsHide: true }, () => {});
}
const portFree = (p, host) => new Promise(res => { const s = net.createServer(); s.once('error', () => res(false)); s.once('listening', () => s.close(() => res(true))); s.listen(p, host); });
async function freePort(p, host, avoid = []) {
  for (let i = 0; i < 60; i++) { const c = p + i; if (c < 65536 && !avoid.includes(c) && await portFree(c, host)) { if (i) log(`Port ${p} is busy, using ${c}`); return c; } }
  throw new Error('PORT_BUSY');
}

// ---------- process control ----------
function run(exe, args, okRe, failRe, ms, env, onLine) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true, cwd: path.dirname(exe), env: env || process.env });
    proc = p; let done = false; const tail = [];
    const fin = e => { if (done) return; done = true; clearTimeout(tm); e ? reject(e) : resolve(); };
    const tm = setTimeout(() => fin(new Error(tail.slice(-2).join(' | ') || 'Timeout while connecting')), ms);
    const on = d => { for (const l of d.toString().split(/\r?\n/)) { if (!l.trim()) continue; log(l); tail.push(l.trim()); if (tail.length > 6) tail.shift(); const oe = onLine && onLine(l); if (oe) fin(oe); else if (okRe.test(l)) fin(); else if (failRe && failRe.test(l)) fin(new Error(l)); } };
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('error', fin);
    p.on('exit', code => {
      if (!done) return fin(new Error(tail.slice(-2).join(' | ') || 'Core exited (' + code + ')'));
      if (proc !== p) return;
      proc = null; stopStats();
      if (procKind === 'gateway') { core = null; if (gw) setStatus('idle'); return; }   // on-demand proxy: it simply starts again on the next request
      setSysProxy(false); lanOff();                                       // kill switch stays ON on purpose
      const id = status.id; setStatus('error', { id, message: 'CLOSED' });
      if (store.settings.autoReconnect && retry < 3 && !quitting) { retry++; setTimeout(() => { if (status.state === 'error' && status.message === 'CLOSED') connect(id, { keepKs: true }); }, 3000 * retry); }
    });
  });
}

// ---------- connectivity checks, diagnosis, real-delay test ----------
const ANSI = /\x1b\[[0-9;]*m/g, sleep = ms => new Promise(r => setTimeout(r, ms));
const CHECK_URLS = process.env.PV_CHECK_URL ? [process.env.PV_CHECK_URL] : ['http://www.gstatic.com/generate_204', 'http://cp.cloudflare.com/generate_204'];
function httpGet(url, { proxyPort = 0, timeout = 8000 } = {}) {
  return new Promise(res => {
    const u = new URL(url), t0 = Date.now();
    const o = proxyPort
      ? { host: '127.0.0.1', port: proxyPort, method: 'GET', path: url, headers: { Host: u.host, Connection: 'close', 'User-Agent': brand.name }, timeout }
      : { host: u.hostname, port: u.port || 80, method: 'GET', path: u.pathname + u.search, headers: { Connection: 'close', 'User-Agent': brand.name }, timeout, agent: false };
    const req = http.request(o, r => { let b = ''; r.on('data', d => { if (b.length < 4096) b += d; }); r.on('end', () => res({ ok: r.statusCode >= 200 && r.statusCode < 400, status: r.statusCode, ms: Date.now() - t0, body: b })); });
    req.on('timeout', () => { req.destroy(); res({ ok: false, err: 'timeout' }); });
    req.on('error', e => res({ ok: false, err: e.code || e.message }));
    req.end();
  });
}
async function checkVia(proxyPort) { let last; for (const u of CHECK_URLS) { last = await httpGet(u, { proxyPort }); if (last.ok) return last; } return last; }
const recentErrors = () => logs.slice(-30).filter(l => /ERROR|WARN|FATAL|reality|refused|timeout/i.test(l)).slice(-3);
function diagnose(lines) {
  const s = lines.join(' ').toLowerCase();
  if (/reality|public key|short id/.test(s)) return 'reality';
  if (/refused/.test(s)) return 'refused';
  if (/x509|certificate|tls:/.test(s)) return 'tls';
  if (/auth|invalid user|unauthorized|forbidden|bad password|wrong password/.test(s)) return 'auth';
  if (/timeout|timed out|deadline/.test(s)) return 'timeout';
  if (/unreachable|no route|no such host/.test(s)) return 'unreachable';
  return 'unknown';
}
function noTraffic(h) {   // "the core is running but nothing passes": build a message the UI can explain
  const errs = recentErrors(); let code = diagnose(errs);
  if (code === 'unknown' && h && h.err === 'timeout') code = 'timeout';
  return new Error('NO_TRAFFIC:' + code + ':' + String(errs.slice(-1)[0] || (h && (h.err || h.status)) || '').replace(ANSI, '').slice(0, 220));
}
let testActive = 0; const testWait = [];
function withSlot(fn) {   // at most 3 temporary cores at the same time
  return new Promise((res, rej) => {
    const go = () => { testActive++; fn().then(res, rej).finally(() => { testActive--; const nx = testWait.shift(); if (nx) nx(); }); };
    testActive < 3 ? go() : testWait.push(go);
  });
}
async function realTest(n) {   // starts a throw-away core for this server and sends a real HTTP request through it
  if (!fs.existsSync(singbox)) return { ms: await tcpPing(n.server, n.port), err: 'CORE_MISSING' };
  let port; try { port = await freePort(41000 + Math.floor(Math.random() * 20000), '127.0.0.1'); } catch { return { ms: -1, err: 'PORT_BUSY' }; }
  const file = path.join(data, `test-${port}.json`);
  try { fs.writeFileSync(file, JSON.stringify(buildSingbox(n, { ...store.settings, port, lanPort: 0, shareLan: false, mode: 'proxy', apiPort: 0 }, store.nodes))); }
  catch (e) { return { ms: -1, err: 'CONFIG', detail: e.message }; }
  const p = spawn(singbox, ['run', '-c', file], { windowsHide: true, cwd: coreDir, env: { ...process.env, PATH: coreDir + ';' + (process.env.PATH || '') } });
  const out = [], feed = d => String(d).split(/\r?\n/).forEach(l => { l = l.replace(ANSI, '').trim(); if (l) { out.push(l); if (out.length > 40) out.shift(); } });
  p.stdout.on('data', feed); p.stderr.on('data', feed);
  const kill = () => { try { execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], opt); } catch { try { p.kill(); } catch { /* */ } } rm(file); };
  try {
    const started = await new Promise(res => {
      let done = false; const fin = v => { if (!done) { done = true; clearTimeout(tm); res(v); } }, tm = setTimeout(() => fin('timeout'), 9000);
      const look = d => { if (/sing-box started/i.test(String(d))) fin('ok'); else if (/FATAL/.test(String(d))) fin('fatal'); };
      p.stdout.on('data', look); p.stderr.on('data', look); p.on('exit', () => fin('exit')); p.on('error', () => fin('exit'));
    });
    if (started !== 'ok') return { ms: -1, err: 'CONFIG', detail: out.slice(-2).join(' | ') };
    const r = await checkVia(port);
    if (r && r.ok) return { ms: r.ms };
    await sleep(150);
    let code = diagnose(out.filter(l => /ERROR|WARN/.test(l)).slice(-4)); if (code === 'unknown' && r && r.err === 'timeout') code = 'timeout';
    return { ms: -1, err: code, detail: out.filter(l => /ERROR|WARN/.test(l)).slice(-1)[0] || String((r && (r.err || r.status)) || '') };
  } finally { kill(); }
}

function killProc() {
  const p = proc; proc = null;
  if (p) { try { execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], opt); } catch { /* gone */ } }
}
function findOpenVPN() {
  const c = [], env = process.env;
  if (store.settings.openvpnPath) c.push(store.settings.openvpnPath);
  for (const key of ['HKLM\\SOFTWARE\\OpenVPN', 'HKLM\\SOFTWARE\\WOW6432Node\\OpenVPN']) {
    try { const m = execFileSync('reg', ['query', key], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).match(/exe_path\s+REG_SZ\s+(.+)/i); if (m) c.push(m[1].trim()); } catch { /* not installed */ }
  }
  for (const r of [env.ProgramFiles, env.ProgramW6432, env['ProgramFiles(x86)'], 'C:\\Program Files', 'C:\\Program Files (x86)'].filter(Boolean)) {
    c.push(path.join(r, 'OpenVPN', 'bin', 'openvpn.exe'));
    try { for (const d of fs.readdirSync(r)) if (/openvpn/i.test(d)) c.push(path.join(r, d, 'bin', 'openvpn.exe')); } catch { /* */ }
  }
  try { execFileSync('where', ['openvpn.exe'], { windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split(/\r?\n/).forEach(l => l.trim() && c.push(l.trim())); } catch { /* not on PATH */ }
  c.push(path.join(coreDir, 'openvpn', 'openvpn.exe'));
  return c.find(f => { try { return fs.existsSync(f); } catch { return false; } });
}
const ovpnVersion = exe => new Promise(res => execFile(exe, ['--version'], { windowsHide: true, timeout: 8000 }, (e, so) => {
  const m = String(so || '').match(/OpenVPN (\d+)\.(\d+)/); res(m ? [+m[1], +m[2]] : null);
}));
// The OpenVPN installer (with its Wintun/TAP drivers) ships inside the app and is installed silently the first time it is needed.
const MSI_HOSTS = ['https://swupdate.openvpn.org/community/releases/', 'https://build.openvpn.net/downloads/releases/'];
async function fetchMs(url, method, ms) { const ac = new AbortController(), t = setTimeout(() => ac.abort(), ms); try { return await eNet.fetch(url, { method, signal: ac.signal }); } finally { clearTimeout(t); } }
async function downloadOpenVpnMsi(dest) {   // fallback when the installer was not bundled at build time
  for (const base of MSI_HOSTS) {
    let names = [];
    try { const r = await fetchMs(base, 'GET', 15000); if (r.ok) names = [...(await r.text()).matchAll(/OpenVPN-(\d+)\.(\d+)\.(\d+)-I(\d+)-amd64\.msi/g)].map(m => ({ n: m[0], v: [+m[1], +m[2], +m[3], +m[4]] })); } catch { /* probe below */ }
    names.sort((x, y) => { for (let i = 0; i < 4; i++) if (x.v[i] !== y.v[i]) return y.v[i] - x.v[i]; return 0; });
    const pick = names.find(x => x.v[1] === 6) || names[0], list = pick ? [pick.n] : [];
    if (!list.length) for (let p = 30; p >= 5; p--) for (const r of [1, 2, 3, 4, 5]) list.push(`OpenVPN-2.6.${p}-I${String(r).padStart(3, '0')}-amd64.msi`);
    let neterr = 0;
    for (const nm of list) {
      try {
        const h = await fetchMs(base + nm, 'HEAD', 8000); neterr = 0; if (!h.ok) continue;
        const r = await fetchMs(base + nm, 'GET', 240000); if (!r.ok) continue;
        const buf = Buffer.from(await r.arrayBuffer()); if (buf.length < 1e6) continue;
        fs.writeFileSync(dest, buf); return true;
      } catch { if (++neterr >= 2) break; }   // host unreachable: stop probing it
    }
  }
  return false;
}
async function ensureOpenVPN() {
  let exe = findOpenVPN(); if (exe) return exe;
  let msi = path.join(coreDir, 'openvpn.msi');
  if (!fs.existsSync(msi)) {
    msi = path.join(data, 'openvpn.msi');
    if (!fs.existsSync(msi)) {
      log('The OpenVPN installer was not bundled; downloading it from the official site…'); setStatus('connecting', { id: status.id, note: 'ovpnDownloading' });
      if (!(await downloadOpenVpnMsi(msi))) throw new Error('OPENVPN_MISSING');
    }
  }
  const logf = path.join(data, 'openvpn-install.log');
  log('Installing the OpenVPN components (one time)…'); setStatus('connecting', { id: status.id, note: 'ovpnInstalling' });
  await new Promise((res, rej) => execFile('msiexec', ['/i', msi, '/qn', '/norestart', '/L*v', logf], { windowsHide: true, timeout: 600000 },
    e => ((e && ![0, 1641, 3010].includes(e.code)) ? (log('OpenVPN install log: ' + logf), rej(new Error('OVPN_INSTALL_FAILED:' + e.code))) : res())));
  exe = findOpenVPN(); if (!exe) throw new Error('OPENVPN_MISSING');
  setStatus('connecting', { id: status.id });
  return exe;
}
function tapctlCreate(exe, drv) {
  try { execFileSync(path.join(path.dirname(exe), 'tapctl.exe'), ['create', '--hwid', drv === 'wintun' ? 'wintun' : 'root\\tap0901'], { windowsHide: true, stdio: 'ignore', timeout: 30000 }); log('Created a ' + drv + ' adapter'); }
  catch (e) { log('tapctl: ' + e.message); }
}
function mapOvpnError(e) {
  const m = String(e.message);
  if (/Enter (Private Key|Pkcs12)/i.test(m)) return new Error('OVPN_NEEDS_KEYPASS');
  if (/Enter Auth Username/i.test(m)) return new Error('OVPN_NEEDS_AUTH');
  if (/private key password verification failed|bad decrypt|mac verify failure|Cannot load (private key|PKCS ?12)/i.test(m)) return new Error('OVPN_KEYPASS');
  if (/TAP-Windows|Wintun|DCO adapters|adapters? .*(not found|currently in use)/i.test(m)) return new Error('OVPN_DRIVER');
  return e;
}
async function startOpenVPN(n) {
  if (n.needAuth && !n.user) throw new Error('OVPN_NEEDS_AUTH');
  if (n.needKeyPass && !n.keyPass) throw new Error('OVPN_NEEDS_KEYPASS');
  const exe = await ensureOpenVPN();
  fs.rmSync(ovpnDir, { recursive: true, force: true }); fs.mkdirSync(ovpnDir, { recursive: true });
  const cfg = path.join(ovpnDir, 'client.ovpn');
  fs.writeFileSync(cfg, n.config);
  for (const [name, b64] of Object.entries(n.files || {})) fs.writeFileSync(path.join(ovpnDir, path.basename(name)), Buffer.from(b64, 'base64'));
  const ver = await ovpnVersion(exe);
  const base = ['--config', cfg, '--cd', ovpnDir, '--verb', '3'];
  if (!/block-outside-dns/.test(n.config)) base.push('--block-outside-dns');
  if (!/redirect-gateway/.test(n.config)) base.push('--redirect-gateway', 'def1');
  if (ver && (ver[0] > 2 || (ver[0] === 2 && ver[1] >= 6))) base.push('--disable-dco');   // DCO driver breaks many real-world configs
  if (n.user) { const af = path.join(ovpnDir, 'auth.txt'); fs.writeFileSync(af, `${n.user}\n${n.pass || ''}\n`); base.push('--auth-user-pass', af); }
  if (n.keyPass) { const kf = path.join(ovpnDir, 'askpass.txt'); fs.writeFileSync(kf, n.keyPass + '\n'); base.push('--askpass', kf); }
  // try Wintun first, then TAP-Windows6; create the adapter with tapctl if the driver is there but no adapter exists
  const drivers = ver && (ver[0] > 2 || (ver[0] === 2 && ver[1] >= 5)) ? ['wintun', 'tap-windows6'] : [null], plans = [];
  for (const d of drivers) { plans.push({ drv: d, create: false }); if (d) plans.push({ drv: d, create: true }); }
  const seen = { reset: 0, refused: 0, resolve: 0 };
  const onLine = l => {   // a server that keeps resetting / refusing is almost always blocked or mis-configured: fail fast with a clear reason
    if (/SIGUSR1\[soft,(connection-reset|tls-error|ping-restart)\]|Connection reset, restarting|TLS handshake failed/i.test(l) && ++seen.reset >= 2) return new Error('OVPN_RESET');
    if (/ECONNREFUSED/.test(l) && ++seen.refused >= 2) return new Error('OVPN_REFUSED');
    if (/Cannot resolve host address|RESOLVE: Cannot resolve|getaddrinfo\(.*\) failed/i.test(l) && ++seen.resolve >= 2) return new Error('OVPN_RESOLVE');
    return null;
  };
  for (let i = 0; i < plans.length; i++) {
    const { drv, create } = plans[i], args = [...base];
    if (create) tapctlCreate(exe, drv);
    if (drv) args.push('--windows-driver', drv);
    try {
      await run(exe, args, /Initialization Sequence Completed/,
        /AUTH_FAILED|Exiting due to fatal error|Options error|TLS Error: TLS key negotiation failed|Cannot open|cannot load|Enter (Private Key|Pkcs12|Auth Username)|private key password verification failed|bad decrypt|mac verify failure|There are no TAP-Windows|DCO adapters|adapters? .*(not found|currently in use)/i, 90000, undefined, onLine);
      return;
    } catch (e) {
      killProc(); const me = mapOvpnError(e);
      if (me.message !== 'OVPN_DRIVER' || i === plans.length - 1) throw me;
      log('Driver attempt failed, trying the next option…');
    }
  }
}

// IKEv2 / L2TP / SSTP / PPTP through the Windows built-in VPN client. User values go through env vars, never into the script text.
const ADD_VPN = `$ErrorActionPreference='Stop'
$n=$env:PV_NAME
Remove-VpnConnection -Name $n -Force -ErrorAction SilentlyContinue
$p=@{Name=$n;ServerAddress=$env:PV_SERVER;TunnelType=$env:PV_TYPE;SplitTunneling=$false;Force=$true;EncryptionLevel='Required'}
if($env:PV_TYPE -eq 'L2tp'){$p.L2tpPsk=$env:PV_PSK;$p.AuthenticationMethod='MSChapv2'}
elseif($env:PV_TYPE -eq 'Ikev2'){$e=New-EapConfiguration -Mschapv2;$p.AuthenticationMethod='Eap';$p.EapConfigXmlStream=$e.EapConfigXmlStream}
else{$p.AuthenticationMethod='MSChapv2'}
Add-VpnConnection @p`;
const ps = (script, env) => new Promise((res, rej) => execFile('powershell', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', script],
  { windowsHide: true, env: { ...process.env, ...env }, timeout: 60000 }, (e, so, se) => (e ? rej(new Error(String(se || so || e.message).trim().slice(0, 400))) : res(String(so)))));
async function startNative(n) {
  const name = brand.name + '-' + n.id.slice(0, 8);
  if (n.type === 'l2tp') { try { execFileSync('reg', ['add', 'HKLM\\SYSTEM\\CurrentControlSet\\Services\\PolicyAgent', '/v', 'AssumeUDPEncapsulationContextOnSendRule', '/t', 'REG_DWORD', '/d', '2', '/f'], opt); } catch { /* needs admin */ } }
  await ps(ADD_VPN, { PV_NAME: name, PV_SERVER: n.server, PV_TYPE: NATIVE[n.type], PV_PSK: n.psk || '' });
  nativeName = name;
  await new Promise((res, rej) => execFile('rasdial', [name, n.user || '', n.password || ''], { windowsHide: true, timeout: 60000 }, (e, so) => {
    log(String(so)); e ? rej(new Error(String(so).trim().split(/\r?\n/).filter(Boolean).pop() || e.message)) : res();
  }));
}
async function disconnect(quiet, keepKs) {
  stopStats(); killProc();
  if (nativeName) {
    try { execFileSync('rasdial', [nativeName, '/disconnect'], opt); } catch { /* not connected */ }
    ps("Remove-VpnConnection -Name $env:PV_NAME -Force -ErrorAction SilentlyContinue", { PV_NAME: nativeName }).catch(() => {});
    nativeName = null;
  }
  setSysProxy(false); if (!keepKs) ksOff(); lanOff(); fs.rmSync(ovpnDir, { recursive: true, force: true }); save();
  if (!quiet) setStatus('idle');
}
async function connect(id, opts = {}) {
  if (busy) return; busy = true;
  if (!opts.keepKs) retry = 0;
  try {
    await stopProxyService();
    await disconnect(true, opts.keepKs);
    procKind = 'tun';
    const n = store.nodes.find(x => x.id === id); if (!n) return;
    store.settings.last = id; save();
    setStatus('connecting', { id });
    const s = store.settings, sys = isSys(n), tun = true;   // connect() is always a full tunnel; the proxy mode uses the on-demand service below
    if (n.type === 'openvpn') await startOpenVPN(n);
    else if (NATIVE[n.type]) await startNative(n);
    else {
      if (!fs.existsSync(singbox)) throw new Error('CORE_MISSING');
      const port = await freePort(s.port, '127.0.0.1');
      const lanPort = s.shareLan ? await freePort(s.lanPort, '0.0.0.0', [port]) : 0;
      const apiPort = await freePort(20000 + Math.floor(Math.random() * 30000), '127.0.0.1', [port, lanPort]);
      const apiSecret = crypto.randomBytes(16).toString('hex'), cfgFile = path.join(data, 'config.json');
      const order = [s.tunStack, ...['mixed', 'system', 'gvisor'].filter(x => x !== s.tunStack)];
      let ok = false, lastErr = null, used = s.tunStack;
      for (let i = 0; i < order.length && !ok; i++) {
        const stack = order[i];
        setStatus('connecting', { id, note: i ? 'stepStack' : 'stepCore' });
        fs.writeFileSync(cfgFile, JSON.stringify(buildSingbox(n, { ...s, tunStack: stack, port, lanPort, mode: 'tun', apiPort, apiSecret }, store.nodes), null, 1));
        if (i === 0) await new Promise((res, rej) => execFile(singbox, ['check', '-c', cfgFile], { windowsHide: true, timeout: 20000, cwd: coreDir },
          (e, so, se) => (e ? rej(new Error('CONFIG: ' + String(se || so || e.message).replace(ANSI, '').trim().split(/\r?\n/).slice(-2).join(' | '))) : res())));
        await run(singbox, ['run', '-c', cfgFile], /sing-box started/i, /FATAL/, 25000, { ...process.env, PATH: coreDir + ';' + (process.env.PATH || '') });  // coreDir on PATH: shadowsocks plugins live there
        setStatus('connecting', { id, note: 'stepTest' });
        const h = await checkVia(port);                          // 1) does the server answer through the proxy?
        if (!h.ok) { await sleep(300); throw noTraffic(h); }     //    no: another TUN stack will not help (short wait so the core's error line is in the log)
        setStatus('connecting', { id, note: 'stepTun' });
        const d = await checkVia(0);                             // 2) does system traffic pass through the tunnel adapter?
        if (d.ok) { ok = true; used = stack; break; }
        lastErr = new Error('NO_TRAFFIC:tun:' + (d.err || d.status || ''));
        killProc(); await sleep(1200);                           //    no: remove the adapter and try the next stack
      }
      if (!ok) throw lastErr;
      if (used !== s.tunStack) { log('TUN stack switched to ' + used); s.tunStack = used; save(); }
      if (s.killSwitch) ksOn(singbox);                           // only after the tunnel is proven to work: a broken server can never lock the user out
      if (s.shareLan) lanOn(lanPort);
      retry = 0; setStatus('connected', { id, since: Date.now(), port, lanPort, mode: 'tun' });
      startStats(apiPort, apiSecret);
      return;
    }
    retry = 0; setStatus('connected', { id, since: Date.now(), mode: 'tun' });
  } catch (e) {
    await disconnect(true, opts.keepKs); setStatus('error', { id, message: e.message });
    if (opts.keepKs && store.settings.autoReconnect && retry < 3 && !quitting) { retry++; setTimeout(() => { if (status.state === 'error') connect(id, { keepKs: true }); }, 3000 * retry); }
  } finally { busy = false; }
}


// ---------- on-demand local proxy ----------
// The app always listens on the proxy port; the core (sing-box) only starts when something actually uses the proxy
// and stops again after a few idle minutes. Nothing runs when nobody calls it.
const isSys = n => !!n && (n.type === 'openvpn' || !!NATIVE[n.type]);
const gwKey = s => JSON.stringify([s.port, s.shareLan, s.lanPort]);
const coreKey = (s, n) => crypto.createHash('sha1').update(JSON.stringify([fingerprint(n), s.dns, s.bootstrapDns, s.bypassIr, s.directList, s.shareLan, s.lanUser, s.lanPass])).digest('hex');
const gwIdle = () => { if (gw) setStatus('idle'); };

function onConn(g, sock, kind) {
  g.socks.add(sock); sock.pause(); sock.on('error', () => {});
  let up = null, ended = false;
  const end = () => { if (ended) return; ended = true; g.socks.delete(sock); sock.destroy(); if (up) up.destroy(); };
  sock.on('close', end);
  sock.on('data', () => { g.lastData = Date.now(); });
  ensureCore().then(ports => {
    if (ended) return;
    up = net.connect(kind === 'lan' ? ports.lan : ports.main, '127.0.0.1');
    up.on('error', end); up.on('close', end); up.on('data', () => { g.lastData = Date.now(); });
    up.once('connect', () => { sock.pipe(up); up.pipe(sock); sock.resume(); });
  }).catch(end);
}
function ensureCore() {
  if (core) return Promise.resolve(core.ports);
  if (coreP) return coreP;
  if (coreFail && Date.now() - coreFail.at < 3000) return Promise.reject(coreFail.err);   // do not hammer a broken server
  coreP = startProxyCore().then(r => r, e => { coreFail = { at: Date.now(), err: e }; throw e; }).finally(() => { coreP = null; });
  return coreP;
}
async function startProxyCore() {
  const s = store.settings, n = store.nodes.find(x => x.id === s.last);
  if (!n || isSys(n)) throw new Error('NO_SERVER');
  if (!fs.existsSync(singbox)) { setStatus('error', { id: n.id, message: 'CORE_MISSING', mode: 'proxy' }); throw new Error('CORE_MISSING'); }
  setStatus('connecting', { id: n.id, mode: 'proxy' });
  try {
    const main = await freePort(30000 + Math.floor(Math.random() * 20000), '127.0.0.1');
    const lan = s.shareLan ? await freePort(main + 1, '127.0.0.1', [main]) : 0;
    const apiPort = await freePort(main + 2, '127.0.0.1', [main, lan]), apiSecret = crypto.randomBytes(16).toString('hex');
    const cfgFile = path.join(data, 'config.json'), key = coreKey(s, n);
    fs.writeFileSync(cfgFile, JSON.stringify(buildSingbox(n, { ...s, port: main, lanPort: lan, lanListen: '127.0.0.1', mode: 'proxy', apiPort, apiSecret }, store.nodes), null, 1));
    if (checkedKey !== key) {
      await new Promise((res, rej) => execFile(singbox, ['check', '-c', cfgFile], { windowsHide: true, timeout: 20000, cwd: coreDir },
        (e, so, se) => (e ? rej(new Error('CONFIG: ' + String(se || so || e.message).replace(/\x1b\[[0-9;]*m/g, '').trim().split(/\r?\n/).slice(-2).join(' | '))) : res())));
      checkedKey = key;
    }
    procKind = 'gateway';
    await run(singbox, ['run', '-c', cfgFile], /sing-box started/i, /FATAL/, 25000, { ...process.env, PATH: coreDir + ';' + (process.env.PATH || '') });
    core = { id: n.id, key, ports: { main, lan } };
    setStatus('connected', { id: n.id, since: Date.now(), mode: 'proxy' });
    startStats(apiPort, apiSecret);
    healthLater(main, n.id);
    return core.ports;
  } catch (e) { killProc(); core = null; setStatus('error', { id: n.id, message: e.message, mode: 'proxy' }); throw e; }
}
async function healthLater(port, id) {   // traffic is forwarded immediately; this only tells the UI if the server does not really work
  await sleep(500);
  if (!core || core.id !== id) return;
  const h = await checkVia(port);
  if (!core || core.id !== id) return;
  if (!h.ok) { await sleep(300); if (core && core.id === id) setStatus('error', { id, message: noTraffic(h).message, mode: 'proxy' }); }
}
function stopCore() { stopStats(); core = null; killProc(); gwIdle(); }
function idleCheck(g) {
  const m = store.settings.idleStopMin;
  if (!core || !m || Date.now() - g.lastData < m * 60000) return;
  log('Proxy idle: stopping the core until it is needed again'); g.socks.forEach(x => x.destroy()); stopCore();
}
async function startProxyService() {
  const s = store.settings, g = { port: 0, lanPort: 0, socks: new Set(), lastData: Date.now(), timer: null, servers: [], sys: false, key: gwKey(s) };
  const mk = (host, port, kind) => new Promise((res, rej) => { const srv = net.createServer(sock => onConn(g, sock, kind)); srv.once('error', rej); srv.listen(port, host, () => res(srv)); });
  g.port = await freePort(s.port, '127.0.0.1');
  g.servers.push(await mk('127.0.0.1', g.port, 'main'));
  if (s.shareLan) { g.lanPort = await freePort(s.lanPort, '0.0.0.0', [g.port]); g.servers.push(await mk('0.0.0.0', g.lanPort, 'lan')); lanOn(g.lanPort); }
  g.timer = setInterval(() => idleCheck(g), +process.env.PV_IDLE_TICK || 15000);
  gw = g; coreFail = null;
  if (s.systemProxy) { setSysProxy(true, g.port); g.sys = true; }
  setStatus('idle');
}
async function stopProxyService() {
  if (!gw) return;
  const g = gw; clearInterval(g.timer); g.servers.forEach(x => { try { x.close(); } catch { /* */ } }); g.socks.forEach(x => x.destroy());
  stopCore(); gw = null; setSysProxy(false); lanOff();
  if (status.state !== 'connected' || status.mode === 'proxy') setStatus('idle');
}
async function applyProxyService() {
  const s = store.settings, n = store.nodes.find(x => x.id === s.last);
  const want = s.mode === 'proxy' && s.proxyOn && n && !isSys(n);
  if (!want) { await stopProxyService(); return; }
  try {
    if (gw && gw.key !== gwKey(s)) await stopProxyService();
    if (!gw) await startProxyService();
    else if (core && core.key !== coreKey(s, n)) { gw.socks.forEach(x => x.destroy()); stopCore(); }   // server or core-related setting changed: restart lazily
    if (gw && !!s.systemProxy !== gw.sys) { setSysProxy(!!s.systemProxy, gw.port); gw.sys = !!s.systemProxy; }
  } catch (e) { gw = null; setStatus('error', { message: e.code === 'EADDRINUSE' ? 'PORT_BUSY' : e.message, mode: 'proxy' }); }
}
let applying = Promise.resolve();
const apply = () => (applying = applying.then(applyProxyService).catch(() => {}));

// ---------- servers, import, subscriptions ----------
function tcpPing(host, port) {
  return new Promise(res => {
    const t = Date.now(), s = net.connect({ host, port, timeout: 4000 }, () => { s.destroy(); res(Date.now() - t); });
    s.on('error', () => res(-1)); s.on('timeout', () => { s.destroy(); res(-1); });
  });
}
function addNodes(list, subId) {
  const have = new Set(store.nodes.map(fingerprint)), ids = []; let dup = 0;
  for (const n of list) {
    const k = fingerprint(n); if (have.has(k)) { dup++; continue; }
    have.add(k); n.id = crypto.randomUUID(); if (subId) n.sub = subId; store.nodes.push(n); ids.push(n.id);
  }
  save(); return { added: ids.length, dup, ids };
}

const looksOvpn = t => /^\s*remote\s+\S+/im.test(t) && /(^\s*client\s*$|^\s*dev\s|<ca>|^\s*proto\s)/im.test(t);
const isWg = t => /\[Interface\][\s\S]*\[Peer\]/i.test(t);

function ovpnNode(text, name, dir) {
  const p = prepare(text, dir), n = parseOvpn(p.config, name);
  if (!n) return null;
  n.files = Object.keys(p.files).length ? p.files : undefined; n.user = p.user; n.pass = p.pass; n.needAuth = p.needAuth && !p.user;
  n.keyPass = p.keyPass; n.needKeyPass = p.encrypted && !p.keyPass;
  if (p.warn.length) log('Referenced files not found: ' + p.warn.join(', '));
  return n;
}
function importText(text, name, dir) {
  if (isWg(text)) { const n = parseWg(text, name || 'WireGuard'); if (!n) return { added: 0, dup: 0, invalid: 1, needAuth: [] }; if (!name) n.name = n.server; return { ...addNodes([n]), invalid: 0, needAuth: [] }; }
  if (looksOvpn(text)) {
    const n = ovpnNode(text, name || 'OpenVPN', dir); if (!n) return { added: 0, dup: 0, invalid: 1, needAuth: [] };
    if (!name) n.name = n.server;
    const r = addNodes([n]); return { ...r, invalid: 0, needAuth: n.needAuth || n.needKeyPass ? r.ids : [] };
  }
  const { nodes, invalid } = parseTextEx(text);
  return { ...addNodes(nodes), invalid, needAuth: [] };
}
function importPath(p) {
  if (fs.statSync(p).size > 5e6) return { added: 0, dup: 0, invalid: 1, needAuth: [] };
  return importText(fs.readFileSync(p, 'utf8'), path.basename(p).replace(/\.\w+$/, ''), path.dirname(p));
}

async function fetchText(url) {
  const ac = new AbortController(), t = setTimeout(() => ac.abort(), 20000);
  try {
    const r = await eNet.fetch(url, { headers: { 'User-Agent': brand.name + '/2' }, signal: ac.signal });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    return { text: (await r.text()).slice(0, 5e6), info: r.headers.get('subscription-userinfo'), title: r.headers.get('profile-title') };
  } finally { clearTimeout(t); }
}
function parseInfo(h) {
  if (!h) return null; const o = {};
  for (const p of h.split(';')) { const [k, v] = p.trim().split('='); if (k && v) o[k] = +v || 0; }
  return o.total || o.upload || o.download ? { up: o.upload || 0, down: o.download || 0, total: o.total || 0, expire: o.expire || 0 } : null;
}
async function updateSub(id) {
  const sub = store.subs.find(s => s.id === id); if (!sub) return { ok: false, err: 'subFail' };
  const { text, info, title } = await fetchText(sub.url), { nodes } = parseTextEx(text);
  if (!nodes.length) return { ok: false, err: 'subEmpty' };
  const oldMap = new Map(store.nodes.filter(n => n.sub === id).map(n => [fingerprint(n), n])), keep = []; let added = 0;
  for (const n of nodes) {
    const k = fingerprint(n), ex = oldMap.get(k);
    if (ex) { ex.name = n.name; keep.push(ex); oldMap.delete(k); } else { n.id = crypto.randomUUID(); n.sub = id; keep.push(n); added++; }
  }
  store.nodes = store.nodes.filter(n => n.sub !== id).concat(keep);
  let nm = null; if (title) { try { nm = title.startsWith('base64:') ? Buffer.from(title.slice(7), 'base64').toString('utf8') : decodeURIComponent(title); } catch { nm = title; } }
  Object.assign(sub, { updated: Date.now(), count: keep.length, info: parseInfo(info), name: nm || sub.name });
  save(); return { ok: true, added, removed: oldMap.size, total: keep.length };
}
async function addSub(url) {
  let host; try { host = new URL(url).hostname; } catch { return { ok: false, err: 'subFail' }; }
  let s = store.subs.find(x => x.url === url), fresh = false;
  if (!s) { s = { id: crypto.randomUUID(), url, name: host, updated: 0, count: 0 }; store.subs.push(s); fresh = true; }
  try {
    const r = await updateSub(s.id);
    if (!r.ok) throw new Error(r.err);
    return { ok: true, kind: 'sub', added: r.total, dup: 0, invalid: 0, needAuth: [] };
  } catch (e) {
    if (fresh) store.subs = store.subs.filter(x => x !== s); save();
    return { ok: false, err: e.message === 'subEmpty' ? 'subEmpty' : 'subFail' };
  }
}
async function updateAllSubs() { let n = 0; for (const s of [...store.subs]) { try { if ((await updateSub(s.id)).ok) n++; } catch { /* offline */ } } return n; }

function detect(text) {
  text = String(text || '').trim();
  if (!text) return { kind: 'empty', counts: {}, invalid: 0, total: 0 };
  const { nodes, invalid } = parseTextEx(text);
  if (/^https?:\/\/\S+$/i.test(text) && !nodes.length) return { kind: 'sub', counts: {}, invalid: 0, total: 1 };
  if (isWg(text)) return { kind: 'wireguard', counts: {}, invalid: 0, total: 1 };
  if (looksOvpn(text)) return { kind: 'openvpn', counts: {}, invalid: 0, total: 1 };
  const counts = {}; nodes.forEach(n => { counts[n.type] = (counts[n.type] || 0) + 1; });
  return { kind: 'links', counts, invalid, total: nodes.length };
}
async function smartImport(text) {
  text = String(text || '').trim();
  if (!text) return { ok: true, added: 0, dup: 0, invalid: 0, needAuth: [] };
  if (/^https?:\/\/\S+$/i.test(text) && !parseTextEx(text).nodes.length) return addSub(text);
  return { ok: true, ...importText(text) };
}

ipcMain.handle('state', () => ({ brand: { name: brand.name, nameFa: brand.nameFa }, nodes: store.nodes, subs: store.subs, settings: store.settings, status, logs, lan: lanIps(), ...usageSummary() }));
ipcMain.handle('lan', () => lanIps());
ipcMain.handle('detect', (_, t) => detect(t));
ipcMain.handle('smart', (_, t) => smartImport(t));
ipcMain.handle('clipboardRead', () => clipboard.readText());
ipcMain.handle('copy', (_, t) => { clipboard.writeText(String(t)); return true; });
ipcMain.handle('resetUsage', () => { store.usage = { total: { up: 0, down: 0 }, days: {} }; save(); return usageSummary(); });
ipcMain.handle('file', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'Config', extensions: ['ovpn', 'conf', 'txt', 'json'] }, { name: 'All', extensions: ['*'] }] });
  const tot = { ok: true, added: 0, dup: 0, invalid: 0, needAuth: [] };
  if (r.canceled) return tot;
  for (const f of r.filePaths) { try { const x = importPath(f); tot.added += x.added; tot.dup += x.dup; tot.invalid += x.invalid; tot.needAuth.push(...x.needAuth); } catch { tot.invalid++; } }
  return tot;
});
ipcMain.handle('importPath', (_, p) => { try { return { ok: true, ...importPath(String(p)) }; } catch { return { ok: true, added: 0, dup: 0, invalid: 1, needAuth: [] }; } });
ipcMain.handle('sub', (_, url) => (/^https?:\/\//i.test(String(url)) ? addSub(String(url).trim()) : { ok: false, err: 'subFail' }));
ipcMain.handle('subUpdate', async (_, id) => {
  try { if (id) { const r = await updateSub(id); return r; } return { ok: true, n: await updateAllSubs() }; } catch { return { ok: false, err: 'subFail' }; }
});
ipcMain.handle('subRemove', (_, id, withNodes) => {
  store.subs = store.subs.filter(s => s.id !== id);
  if (withNodes) store.nodes = store.nodes.filter(n => n.sub !== id); else store.nodes.forEach(n => { if (n.sub === id) delete n.sub; });
  save(); return true;
});
ipcMain.handle('share', async (_, id) => {
  const n = store.nodes.find(x => x.id === id); if (!n) return null;
  const s = shareText(n); let qr = null;
  if (s.kind === 'link' && QR) { try { qr = await QR.toDataURL(s.text, { margin: 1, width: 300, errorCorrectionLevel: 'L' }); } catch { /* too long */ } }
  return { ...s, qr, name: n.name };
});
ipcMain.handle('saveText', async (_, name, text, ext) => {
  const r = await dialog.showSaveDialog(win, { defaultPath: String(name).replace(/[\\/:*?"<>|]/g, '_') + ext });
  if (r.canceled || !r.filePath) return false; fs.writeFileSync(r.filePath, String(text)); return true;
});
ipcMain.handle('exportAll', async () => {
  const r = await dialog.showSaveDialog(win, { defaultPath: 'parvaz-backup.json', filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return false;
  fs.writeFileSync(r.filePath, JSON.stringify({ v: 2, nodes: store.nodes, subs: store.subs }, null, 1)); return true;
});
ipcMain.handle('importBackup', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled) return { ok: true, added: 0, dup: 0, invalid: 0, needAuth: [] };
  try {
    const j = JSON.parse(fs.readFileSync(r.filePaths[0], 'utf8')), list = (Array.isArray(j.nodes) ? j.nodes : []).filter(n => n && ALL.includes(n.type) && typeof n.server === 'string');
    const idMap = new Map(); list.forEach(n => { idMap.set(n.id, n); delete n.sub; });
    const res = addNodes(list);
    list.forEach(n => { if (n.type === 'relay') n.chain = (n.chain || []).map(x => (idMap.get(x) || {}).id).filter(Boolean); });
    for (const s of Array.isArray(j.subs) ? j.subs : []) if (s && /^https?:\/\//.test(s.url) && !store.subs.some(x => x.url === s.url)) store.subs.push({ id: crypto.randomUUID(), url: s.url, name: s.name || s.url, updated: 0, count: 0 });
    save(); return { ok: true, ...res, invalid: 0, needAuth: [] };
  } catch { return { ok: false, err: 'badBackup' }; }
});

// ---------- manual entry (form) ----------
const S = (v, max = 4096) => String(v ?? '').trim().slice(0, max);
const pick = (v, list, d = '') => (list.includes(v) ? v : d);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SS_METHODS = ['aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305', 'none'];
const ALL = ['vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http', 'hysteria2', 'hysteria', 'tuic', 'anytls', 'ssh', 'wireguard', 'openvpn', 'relay', 'ikev2', 'l2tp', 'sstp', 'pptp'];
const bad = err => ({ ok: false, err });
const mbps = v => { const x = parseInt(v, 10); return x > 0 && x <= 100000 ? x : undefined; };

ipcMain.handle('manual', (_, f) => {
  f = f || {};
  const editId = f.id ? S(f.id, 64) : null, oldIdx = editId ? store.nodes.findIndex(x => x.id === editId) : -1;
  const finish = n => {
    if (oldIdx >= 0) {
      const old = store.nodes[oldIdx]; n.id = old.id;
      if (n.type === 'openvpn' && !n.files && old.files) n.files = old.files;
      store.nodes[oldIdx] = n; save(); return { ok: true, needAuth: n.type === 'openvpn' && (n.needAuth || n.needKeyPass) ? [n.id] : [] };   // edited servers are detached from their subscription
    }
    const r = addNodes([n]); return { ok: true, needAuth: n.type === 'openvpn' && (n.needAuth || n.needKeyPass) ? r.ids : [], dup: r.dup };
  };
  const type = pick(S(f.type, 20), ALL);
  if (!type) return bad('errServer');
  const name = S(f.name, 100);
  if (type === 'openvpn') {
    const n = ovpnNode(S(f.config, 300000), name || 'OpenVPN', null);
    if (!n) return bad('errOvpn');
    if (!name) n.name = n.server;
    n.user = S(f.user, 256) || n.user; n.pass = S(f.pass, 256) || n.pass;
    n.needAuth = /^\s*auth-user-pass\s*$/m.test(n.config) && !n.user;
    n.keyPass = S(f.keyPass, 256) || n.keyPass; n.needKeyPass = !!n.needKeyPass && !n.keyPass;
    return finish(n);
  }
  if (type === 'relay') {
    const ids = Array.isArray(f.hops) ? f.hops.map(x => S(x, 64)) : [];
    const hops = ids.map(id => store.nodes.find(x => x.id === id));
    if (hops.length < 2 || hops.some(h => !h || !CHAIN.includes(h.type))) return bad('errChain');
    const label = hops.map(h => h.name).join(' > ');
    return finish({ type: 'relay', name: name || label, server: label, port: 0, chain: ids });
  }
  const server = S(f.server, 255);
  if (!server) return bad('errServer');
  if (NATIVE[type]) {
    const user = S(f.user, 128); if (!user) return bad('errUser');
    return finish({ type, name: name || server, server, port: 0, user, password: S(f.password, 256), psk: S(f.psk, 256) || undefined });
  }
  const port = parseInt(f.port, 10);
  if (!(port >= 1 && port <= 65535)) return bad('errPort');
  const n = { type, name: name || server, server, port };
  const tlsF = () => { n.sni = S(f.sni, 255) || undefined; n.alpn = S(f.alpn, 100) || undefined; n.insecure = !!f.insecure; };
  switch (type) {
    case 'ssh':
      n.user = S(f.user, 128); n.password = S(f.password, 256);
      n.privateKey = S(f.privateKey, 16384).replace(/\r\n/g, '\n') || undefined;
      if (!n.user) return bad('errUser');
      if (!n.password && !n.privateKey) return bad('errAuth');
      break;
    case 'wireguard':
      n.privateKey = S(f.privateKey, 200); n.publicKey = S(f.publicKey, 200); n.psk = S(f.psk, 200) || undefined;
      n.mtu = Math.min(1500, Math.max(576, parseInt(f.mtu, 10) || 1280));
      n.address = S(f.address, 300).split(',').map(a => a.trim()).filter(Boolean).map(a => (a.includes('/') ? a : a + (a.includes(':') ? '/128' : '/32')));
      if (!n.privateKey || !n.publicKey || !n.address.length || n.address.some(a => !/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(a))) return bad('errKey');
      break;
    case 'shadowsocks':
      n.method = pick(S(f.method, 40), SS_METHODS, 'chacha20-ietf-poly1305'); n.password = S(f.password, 256);
      if (!n.password) return bad('errPass');
      n.plugin = pick(S(f.plugin, 20), ['obfs-local', 'v2ray-plugin']) || undefined;
      n.pluginOpts = n.plugin ? S(f.pluginOpts, 300) || undefined : undefined;
      break;
    case 'socks':
      n.user = S(f.user, 128) || undefined; n.password = S(f.password, 256) || undefined;
      break;
    case 'http':
      n.user = S(f.user, 128) || undefined; n.password = S(f.password, 256) || undefined;
      if (f.tls) { n.security = 'tls'; tlsF(); }
      break;
    case 'hysteria2':
      n.password = S(f.password, 256); if (!n.password) return bad('errPass');
      n.obfsPassword = S(f.obfsPassword, 256) || undefined; n.up = mbps(f.up); n.down = mbps(f.down); n.ports = S(f.ports, 60) || undefined; tlsF();
      break;
    case 'hysteria':
      n.auth = S(f.auth, 256) || undefined; n.obfs = S(f.obfs, 256) || undefined; n.up = mbps(f.up); n.down = mbps(f.down); n.ports = S(f.ports, 60) || undefined; tlsF();
      break;
    case 'tuic':
      n.uuid = S(f.uuid, 64); if (!UUID.test(n.uuid)) return bad('errUuid');
      n.password = S(f.password, 256) || undefined;
      n.cc = pick(S(f.cc, 20), ['bbr', 'cubic', 'new_reno'], 'bbr'); n.udpMode = pick(S(f.udpMode, 10), ['native', 'quic'], 'native'); tlsF();
      break;
    case 'anytls':
      n.password = S(f.password, 256); if (!n.password) return bad('errPass'); tlsF();
      break;
    default: { // vless / vmess / trojan
      if (type === 'trojan') { n.password = S(f.password, 256); if (!n.password) return bad('errPass'); }
      else {
        n.uuid = S(f.uuid, 64); if (!UUID.test(n.uuid)) return bad('errUuid');
        if (type === 'vless') n.flow = pick(S(f.flow, 30), ['xtls-rprx-vision']) || undefined;
        else { n.aid = Math.min(65535, Math.max(0, parseInt(f.aid, 10) || 0)); n.scy = pick(S(f.scy, 30), ['auto', 'aes-128-gcm', 'chacha20-poly1305', 'none'], 'auto'); }
      }
      n.net = pick(S(f.net, 20), ['ws', 'grpc', 'httpupgrade', 'h2'], '');
      n.host = S(f.host, 255) || undefined; n.path = S(f.path, 1024) || undefined;
      n.security = pick(S(f.security, 10), ['tls', 'reality'], type === 'trojan' ? 'tls' : '');
      if (n.security) {
        n.sni = S(f.sni, 255) || undefined; n.alpn = S(f.alpn, 100) || undefined;
        n.fp = pick(S(f.fp, 20), ['chrome', 'firefox', 'safari', 'ios', 'android', 'edge', 'random']) || undefined;
        n.insecure = n.security === 'tls' && !!f.insecure;
      }
      if (n.security === 'reality') { n.pbk = S(f.pbk, 100); n.sid = S(f.sid, 32); if (!n.pbk) return bad('errReality'); }
    }
  }
  return finish(n);
});

ipcMain.handle('creds', (_, id, user, pass, keyPass) => {
  const n = store.nodes.find(x => x.id === id); if (!n) return;
  n.user = S(user, 256) || undefined; n.pass = S(pass, 256) || undefined; n.keyPass = S(keyPass, 256) || undefined;
  if (n.user) n.needAuth = false; if (n.keyPass) n.needKeyPass = false; save();
});
ipcMain.handle('fav', (_, id) => { const n = store.nodes.find(x => x.id === id); if (!n) return false; n.fav = !n.fav; save(); return n.fav; });
ipcMain.handle('ovpnInfo', () => findOpenVPN() || '');
ipcMain.handle('pickOpenvpn', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters: [{ name: 'openvpn.exe', extensions: ['exe'] }] });
  if (r.canceled) return '';
  if (!/openvpn\.exe$/i.test(r.filePaths[0])) return 'bad';
  store.settings.openvpnPath = r.filePaths[0]; save(); return r.filePaths[0];
});
ipcMain.handle('openLink', (_, u) => { if (u === 'https://openvpn.net/community-downloads/') { shell.openExternal(u); return true; } return false; });
ipcMain.handle('remove', async (_, id) => {
  const removed = store.nodes.find(x => x.id === id) || null;
  if (status.id === id && status.state !== 'idle') await disconnect();
  store.nodes = store.nodes.filter(n => n.id !== id);
  store.nodes.forEach(r => { if (r.type === 'relay') r.chain = (r.chain || []).filter(x => x !== id); });
  save();
  return removed;
});
ipcMain.handle('ping', (_, id) => {   // real delay through the server (a temporary core + one HTTP request); OpenVPN/Windows VPNs cannot be tested this way
  const n = store.nodes.find(x => x.id === id); if (!n) return { ms: -1 };
  if (isSys(n)) return { ms: -2 };
  return withSlot(() => realTest(n));
});
ipcMain.handle('undoRemove', (_, n) => {
  if (!n || typeof n.id !== 'string' || !ALL.includes(n.type) || typeof n.server !== 'string' || store.nodes.some(x => x.id === n.id)) return false;
  store.nodes.push(n); save(); return true;
});
ipcMain.handle('ipcheck', async () => {   // shows the exit IP/country: proves the tunnel/proxy really works
  const viaGw = gw && store.settings.mode === 'proxy';
  const r = await httpGet('http://ip-api.com/json/?fields=status,country,countryCode,city,query', { proxyPort: viaGw ? gw.port : 0, timeout: 15000 });
  if (!r.ok) return { ok: false, err: r.err || r.status };
  try {
    const j = JSON.parse(r.body); if (j.status !== 'success') return { ok: false };
    return { ok: true, ip: j.query, country: j.country, city: j.city, flag: String.fromCodePoint(...[...String(j.countryCode).toUpperCase()].map(c => 0x1F1A5 + c.charCodeAt(0))) };
  } catch { return { ok: false }; }
});
let lastOffer = '';
function offerClipboard() {   // a proxy link in the clipboard => offer to add it when the window gets focus
  try {
    const t = clipboard.readText();
    if (!t || t === lastOffer || t.length > 200000) return;
    const d = detect(t); if (!d.total || d.kind === 'sub') return;
    if (d.kind === 'links') { const have = new Set(store.nodes.map(fingerprint)); if (parseTextEx(t).nodes.every(n => have.has(fingerprint(n)))) { lastOffer = t; return; } }
    lastOffer = t; send('clipOffer', { kind: d.kind, total: d.total, counts: d.counts });
  } catch { /* ignore */ }
}
ipcMain.handle('connect', async (_, id) => {
  const n = store.nodes.find(x => x.id === id); if (!n) return;
  if (store.settings.mode === 'proxy' && !isSys(n)) {   // proxy mode never "connects": pick the server and let the on-demand proxy serve it
    store.settings.last = id; store.settings.proxyOn = true; save(); await apply(); if (gw) ensureCore().catch(() => {}); return;
  }
  return connect(id);
});
ipcMain.handle('disconnect', () => disconnect());
ipcMain.handle('restore', () => { ksOff(true); lanOff(true); setSysProxy(false, 0, true); setStatus('idle'); log('Network restored'); });
ipcMain.handle('settings', async (_, s) => {
  const o = store.settings, port = n => Number.isInteger(n) && n >= 1024 && n <= 65535, modeChanged = ['proxy', 'tun'].includes(s.mode) && s.mode !== o.mode;
  if (['fa', 'en'].includes(s.lang)) { o.lang = s.lang; rebuildTray(); }
  if (['proxy', 'tun'].includes(s.mode)) o.mode = s.mode;
  if (port(s.port) && s.port !== o.lanPort) o.port = s.port;
  if (port(s.lanPort) && s.lanPort !== o.port) o.lanPort = s.lanPort;
  for (const k of ['killSwitch', 'bypassLan', 'shareLan', 'bypassIr', 'closeToTray', 'startMinimized', 'autoConnect', 'autoReconnect', 'autoUpdateSubs'])
    if (typeof s[k] === 'boolean') o[k] = s[k];
  if (typeof s.systemProxy === 'boolean') o.systemProxy = s.systemProxy;
  if (Number.isInteger(s.idleStopMin) && s.idleStopMin >= 0 && s.idleStopMin <= 240) o.idleStopMin = s.idleStopMin;
  if (typeof s.proxyOn === 'boolean') o.proxyOn = s.proxyOn;
  if (typeof s.autostart === 'boolean') { o.autostart = s.autostart; setAutostart(s.autostart); }
  for (const k of ['lanUser', 'lanPass']) if (typeof s[k] === 'string') o[k] = s[k].replace(/[\x00-\x1f]/g, '').slice(0, 64);
  for (const k of ['directList', 'bypassApps']) if (typeof s[k] === 'string') o[k] = s[k].replace(/[^\x09\x0a\x0d\x20-\x7e]/g, '').slice(0, 4000);
  if (['1.1.1.1', '8.8.8.8', '9.9.9.9', '94.140.14.14'].includes(s.dns)) o.dns = s.dns;
  if (['system', '1.1.1.1', '8.8.8.8', '9.9.9.9'].includes(s.bootstrapDns)) o.bootstrapDns = s.bootstrapDns;
  if (['mixed', 'system', 'gvisor'].includes(s.tunStack)) o.tunStack = s.tunStack;
  if (store.nodes.some(n => n.id === s.last)) o.last = s.last;
  save();
  if (modeChanged) await disconnect();
  await apply();
  return o;
});

function createWindow() {
  const w = store.window || {}, hidden = process.argv.includes('--autostart') && store.settings.startMinimized && !!tray;
  win = new BrowserWindow({
    width: w.width || 1120, height: w.height || 760, x: w.x, y: w.y, minWidth: 400, minHeight: 540, backgroundColor: '#090d1a', title: brand.name, icon: iconPath, show: !hidden,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  if (w.max) win.maximize();
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('before-input-event', (_, i) => { if (i.type === 'keyDown' && i.key === 'F12') win.webContents.toggleDevTools(); });
  win.on('focus', offerClipboard);
  win.on('close', e => {
    store.window = { ...win.getNormalBounds(), max: win.isMaximized() }; try { save(); } catch { /* */ }
    if (!quitting && store.settings.closeToTray && tray) { e.preventDefault(); win.hide(); }
  });
}

app.on('second-instance', showWin);
app.on('before-quit', () => { quitting = true; disconnect(true); stopProxyService(); });
app.on('window-all-closed', () => { if (quitting || !tray) app.quit(); });
app.whenReady().then(() => {
  load();
  if (fs.existsSync(ksFlag)) ksOff(true);   // recover from a crash: never leave the user offline
  lanOff(); setSysProxy(false);
  for (const old of brand.legacyNames) {   // leftovers of earlier names: firewall rules and the autostart task
    try { execFileSync('netsh', ['advfirewall', 'firewall', 'show', 'rule', `name=${old}-KS`], opt); netsh(['advfirewall', 'set', 'allprofiles', 'firewallpolicy', 'blockinbound,allowoutbound']); netsh(['advfirewall', 'firewall', 'delete', 'rule', `name=${old}-KS`]); } catch { /* none */ }
    try { execFileSync('netsh', ['advfirewall', 'firewall', 'delete', 'rule', `name=${old}-LAN`], opt); } catch { /* none */ }
    try { execFileSync('schtasks', ['/Delete', '/TN', old, '/F'], opt); } catch { /* none */ }
  }
  createTray(); createWindow();
  if (store.settings.autoUpdateSubs && store.subs.length) setTimeout(() => updateAllSubs().then(() => send('refresh')), 4000);
  apply();   // proxy mode: start listening (the core itself only starts on demand)
  const ln = store.nodes.find(n => n.id === store.settings.last);
  if (ln && store.settings.mode === 'tun' && store.settings.autoConnect) setTimeout(() => connect(ln.id), 2500);
});
