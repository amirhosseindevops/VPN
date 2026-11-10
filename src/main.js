'use strict';
const { app, BrowserWindow, ipcMain, dialog, safeStorage, net: eNet } = require('electron');
const path = require('path'), fs = require('fs'), net = require('net'), crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');
const { parseText, parseWg, parseOvpn } = require('./parser');
const { buildSingbox } = require('./config');

if (!app.requestSingleInstanceLock()) app.quit();

const data = app.getPath('userData');
const storeFile = path.join(data, 'store.bin'), ksFlag = path.join(data, 'ks.flag'), pxFlag = path.join(data, 'proxy.flag');
const coreDir = app.isPackaged ? path.join(process.resourcesPath, 'cores') : path.join(__dirname, '..', 'cores');
const singbox = path.join(coreDir, 'sing-box.exe');
const defaults = { lang: 'fa', mode: 'tun', port: 2080, killSwitch: true, bypassLan: true, dns: '1.1.1.1', last: null };
const opt = { windowsHide: true, stdio: 'ignore' };
const rm = f => { try { fs.unlinkSync(f); } catch { /* none */ } };

let store = { nodes: [], settings: { ...defaults } }, win = null, proc = null, logs = [], status = { state: 'idle' }, busy = false;

// ---------- storage (encrypted with Windows DPAPI via safeStorage) ----------
function load() {
  try {
    const b = fs.readFileSync(storeFile);
    const j = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : b.toString());
    store = { nodes: j.nodes || [], settings: { ...defaults, ...j.settings } };
  } catch { /* first run */ }
}
function save() {
  const j = JSON.stringify(store);
  fs.writeFileSync(storeFile, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(j) : j);
}
const send = (c, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(c, ...a); };
function log(s) { s = String(s).replace(/\x1b\[[0-9;]*m/g, '').trimEnd(); if (!s) return; logs.push(s); if (logs.length > 300) logs.shift(); send('log', s); }
function setStatus(state, extra = {}) { status = { state, ...extra }; send('status', status); }

// ---------- Windows helpers ----------
const RULE = 'ShieldVPN-KS';
const netsh = a => { try { execFileSync('netsh', a, opt); } catch (e) { log('netsh: ' + e.message); } };
function ksOn(exe) {
  ksOff(true);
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

// ---------- process control ----------
function run(exe, args, okRe, failRe, ms) {
  return new Promise((resolve, reject) => {
    const p = spawn(exe, args, { windowsHide: true, cwd: path.dirname(exe) });
    proc = p; let done = false;
    const fin = e => { if (done) return; done = true; clearTimeout(tm); e ? reject(e) : resolve(); };
    const tm = setTimeout(() => fin(new Error('Timeout while connecting')), ms);
    const on = d => { for (const l of d.toString().split(/\r?\n/)) { log(l); if (okRe.test(l)) fin(); else if (failRe && failRe.test(l)) fin(new Error(l)); } };
    p.stdout.on('data', on); p.stderr.on('data', on);
    p.on('error', fin);
    p.on('exit', code => {
      if (!done) return fin(new Error('Core exited (' + code + ')'));
      if (proc === p) { proc = null; setSysProxy(false); setStatus('error', { id: status.id, message: 'CLOSED' }); } // kill switch stays ON on purpose
    });
  });
}
const authFile = path.join(data, 'ovpn.auth'), ovpnFile = path.join(data, 'ovpn.ovpn');
function findOpenVPN() {
  const pf = [process.env.ProgramFiles, process.env['ProgramFiles(x86)']].filter(Boolean);
  return [...pf.map(p => path.join(p, 'OpenVPN', 'bin', 'openvpn.exe')), path.join(coreDir, 'openvpn', 'openvpn.exe')].find(f => fs.existsSync(f));
}
async function startOpenVPN(n) {
  const exe = findOpenVPN(); if (!exe) throw new Error('OPENVPN_MISSING');
  fs.writeFileSync(ovpnFile, n.config);
  const args = ['--config', ovpnFile, '--block-outside-dns', '--verb', '3'];
  if (!/redirect-gateway/.test(n.config)) args.push('--redirect-gateway', 'def1');
  if (n.user) { fs.writeFileSync(authFile, `${n.user}\n${n.pass || ''}\n`); args.push('--auth-user-pass', authFile); }
  await run(exe, args, /Initialization Sequence Completed/, /AUTH_FAILED|Exiting due to fatal error/, 60000);
}
async function disconnect(quiet) {
  const p = proc; proc = null;
  if (p) { try { execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], opt); } catch { /* gone */ } }
  setSysProxy(false); ksOff(); rm(authFile); rm(ovpnFile);
  if (!quiet) setStatus('idle');
}
async function connect(id) {
  if (busy) return; busy = true;
  try {
    await disconnect(true);
    const n = store.nodes.find(x => x.id === id); if (!n) return;
    store.settings.last = id; save();
    setStatus('connecting', { id });
    const s = store.settings, tun = s.mode === 'tun' || n.type === 'openvpn';
    if (n.type === 'openvpn') await startOpenVPN(n);
    else {
      if (!fs.existsSync(singbox)) throw new Error('CORE_MISSING');
      const cfgFile = path.join(data, 'config.json');
      fs.writeFileSync(cfgFile, JSON.stringify(buildSingbox(n, { ...s, mode: tun ? 'tun' : 'proxy' }), null, 1));
      await run(singbox, ['run', '-c', cfgFile], /sing-box started/i, /FATAL/, 25000);
      if (tun) { if (s.killSwitch) ksOn(singbox); } else setSysProxy(true, s.port);
    }
    setStatus('connected', { id });
  } catch (e) { await disconnect(true); setStatus('error', { id, message: e.message }); }
  finally { busy = false; }
}

// ---------- misc ----------
function tcpPing(host, port) {
  return new Promise(res => {
    const t = Date.now(), s = net.connect({ host, port, timeout: 4000 }, () => { s.destroy(); res(Date.now() - t); });
    s.on('error', () => res(-1)); s.on('timeout', () => { s.destroy(); res(-1); });
  });
}
function addNodes(list) { list.forEach(n => { n.id = crypto.randomUUID(); store.nodes.push(n); }); save(); return list.length; }

ipcMain.handle('state', () => ({ nodes: store.nodes, settings: store.settings, status, logs }));
ipcMain.handle('add', (_, text) => addNodes(parseText(String(text || ''))));
ipcMain.handle('sub', async (_, url) => {
  if (!/^https?:\/\//i.test(url)) return -1;
  try {
    const r = await eNet.fetch(url, { headers: { 'User-Agent': 'ShieldVPN' } });
    if (!r.ok) return -1;
    return addNodes(parseText(await r.text()));
  } catch { return -1; }
});
ipcMain.handle('file', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], filters: [{ name: 'OpenVPN / WireGuard', extensions: ['ovpn', 'conf'] }] });
  if (r.canceled) return { added: 0, needAuth: [] };
  const list = [];
  for (const f of r.filePaths) {
    const txt = fs.readFileSync(f, 'utf8'), name = path.basename(f).replace(/\.\w+$/, '');
    const n = f.toLowerCase().endsWith('.ovpn') ? parseOvpn(txt, name) : parseWg(txt, name);
    if (n) list.push(n);
  }
  addNodes(list);
  return { added: list.length, needAuth: list.filter(n => n.needAuth).map(n => n.id) };
});
ipcMain.handle('fileText', (_, name, txt) => {
  name = String(name); txt = String(txt);
  const base = name.replace(/\.\w+$/, ''); let n = null;
  if (/\.ovpn$/i.test(name)) n = parseOvpn(txt, base);
  else if (/\.conf$/i.test(name)) n = parseWg(txt, base);
  else { const l = parseText(txt); addNodes(l); return { added: l.length, needAuth: [] }; }
  if (!n) return { added: 0, needAuth: [] };
  addNodes([n]);
  return { added: 1, needAuth: n.needAuth ? [n.id] : [] };
});

// ---------- manual entry (form) ----------
const S = (v, max = 4096) => String(v ?? '').trim().slice(0, max);
const pick = (v, list, d = '') => (list.includes(v) ? v : d);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const bad = err => ({ ok: false, err });
ipcMain.handle('manual', (_, f) => {
  f = f || {};
  const type = pick(S(f.type, 20), ['vless', 'vmess', 'trojan', 'ssh', 'wireguard', 'openvpn']);
  if (!type) return bad('errServer');
  const name = S(f.name, 100);
  let n;
  if (type === 'openvpn') {
    n = parseOvpn(S(f.config, 300000), name || 'OpenVPN');
    if (!n) return bad('errOvpn');
    if (!name) n.name = n.server;
    n.user = S(f.user, 256) || undefined; n.pass = S(f.pass, 256) || undefined;
    if (n.user) n.needAuth = false;
  } else {
    const server = S(f.server, 255), port = parseInt(f.port, 10);
    if (!server) return bad('errServer');
    if (!(port >= 1 && port <= 65535)) return bad('errPort');
    n = { type, name: name || server, server, port };
    if (type === 'ssh') {
      n.user = S(f.user, 128); n.password = S(f.password, 256);
      n.privateKey = S(f.privateKey, 16384).replace(/\r\n/g, '\n') || undefined;
      if (!n.user) return bad('errUser');
      if (!n.password && !n.privateKey) return bad('errAuth');
    } else if (type === 'wireguard') {
      n.privateKey = S(f.privateKey, 200); n.publicKey = S(f.publicKey, 200); n.psk = S(f.psk, 200) || undefined;
      n.mtu = Math.min(1500, Math.max(576, parseInt(f.mtu, 10) || 1280));
      n.address = S(f.address, 300).split(',').map(a => a.trim()).filter(Boolean)
        .map(a => (a.includes('/') ? a : a + (a.includes(':') ? '/128' : '/32')));
      if (!n.privateKey || !n.publicKey || !n.address.length || n.address.some(a => !/^[0-9a-fA-F:.]+\/\d{1,3}$/.test(a))) return bad('errKey');
    } else {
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
  addNodes([n]);
  return { ok: true, needAuth: n.type === 'openvpn' && n.needAuth ? [n.id] : [] };
});
ipcMain.handle('creds', (_, id, user, pass) => { const n = store.nodes.find(x => x.id === id); if (n) { n.user = user; n.pass = pass; save(); } });
ipcMain.handle('remove', async (_, id) => { if (status.id === id && status.state !== 'idle') await disconnect(); store.nodes = store.nodes.filter(n => n.id !== id); save(); });
ipcMain.handle('ping', (_, id) => { const n = store.nodes.find(x => x.id === id); if (!n) return -1; return ['wireguard', 'openvpn'].includes(n.type) ? -2 : tcpPing(n.server, n.port); });
ipcMain.handle('connect', (_, id) => connect(id));
ipcMain.handle('disconnect', () => disconnect());
ipcMain.handle('restore', () => { ksOff(true); setSysProxy(false, 0, true); log('Network restored'); });
ipcMain.handle('settings', (_, s) => {
  const o = store.settings;
  if (['fa', 'en'].includes(s.lang)) o.lang = s.lang;
  if (['proxy', 'tun'].includes(s.mode)) o.mode = s.mode;
  if (Number.isInteger(s.port) && s.port >= 1024 && s.port <= 65535) o.port = s.port;
  if (typeof s.killSwitch === 'boolean') o.killSwitch = s.killSwitch;
  if (typeof s.bypassLan === 'boolean') o.bypassLan = s.bypassLan;
  if (['1.1.1.1', '8.8.8.8', '9.9.9.9', '94.140.14.14'].includes(s.dns)) o.dns = s.dns;
  if (store.nodes.some(n => n.id === s.last)) o.last = s.last;
  save(); return o;
});

function createWindow() {
  win = new BrowserWindow({
    width: 980, height: 660, minWidth: 840, minHeight: 580, backgroundColor: '#0d1220', title: 'Shield VPN',
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  win.setMenu(null);
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', e => e.preventDefault());
  win.webContents.on('before-input-event', (_, i) => { if (i.type === 'keyDown' && i.key === 'F12') win.webContents.toggleDevTools(); });
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('before-quit', () => { disconnect(true); });
app.on('window-all-closed', () => app.quit());
app.whenReady().then(() => {
  load();
  if (fs.existsSync(ksFlag)) ksOff(true);   // recover from a crash: never leave the user offline
  setSysProxy(false);
  createWindow();
});
