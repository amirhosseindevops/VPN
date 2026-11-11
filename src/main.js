'use strict';
const { app, BrowserWindow, ipcMain, dialog, safeStorage, net: eNet } = require('electron');
const path = require('path'), fs = require('fs'), net = require('net'), os = require('os'), http = require('http'), crypto = require('crypto');
const { spawn, execFile, execFileSync } = require('child_process');
const { parseText, parseWg, parseOvpn } = require('./parser');
const { buildSingbox, CHAIN } = require('./config');

if (!app.requestSingleInstanceLock()) app.quit();

const data = app.getPath('userData');
const storeFile = path.join(data, 'store.bin'), ksFlag = path.join(data, 'ks.flag'), pxFlag = path.join(data, 'proxy.flag'), lanFlag = path.join(data, 'lan.flag');
const coreDir = app.isPackaged ? path.join(process.resourcesPath, 'cores') : path.join(__dirname, '..', 'cores');
const singbox = path.join(coreDir, 'sing-box.exe');
const defaults = { lang: 'fa', mode: 'tun', port: 2080, killSwitch: true, bypassLan: true, dns: '1.1.1.1', last: null,
  shareLan: false, lanPort: 2081, lanUser: '', lanPass: '' };
const NATIVE = { ikev2: 'Ikev2', l2tp: 'L2tp', sstp: 'Sstp', pptp: 'Pptp' };   // Windows built-in VPN client
const opt = { windowsHide: true, stdio: 'ignore' };
const rm = f => { try { fs.unlinkSync(f); } catch { /* none */ } };

let store = { nodes: [], settings: { ...defaults }, usage: { total: { up: 0, down: 0 }, days: {} } };
let win = null, proc = null, logs = [], status = { state: 'idle' }, busy = false, nativeName = null, statsReq = null, lastSave = 0;

// ---------- storage (encrypted with Windows DPAPI via safeStorage) ----------
function load() {
  try {
    let f = storeFile;
    if (!fs.existsSync(f)) f = path.join(app.getPath('appData'), 'shield-vpn', 'store.bin'); // migrate from the old name
    const b = fs.readFileSync(f);
    const j = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(b) : b.toString());
    store = { nodes: j.nodes || [], settings: { ...defaults, ...j.settings }, usage: j.usage || store.usage };
  } catch { /* first run */ }
}
function save() {
  const j = JSON.stringify(store);
  fs.writeFileSync(storeFile, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(j) : j);
}
const send = (c, ...a) => { if (win && !win.isDestroyed()) win.webContents.send(c, ...a); };
function log(s) { s = String(s).replace(/\x1b\[[0-9;]*m/g, '').trimEnd(); if (!s) return; logs.push(s); if (logs.length > 300) logs.shift(); send('log', s); }
function setStatus(state, extra = {}) { status = { state, ...extra }; send('status', status); }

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
const RULE = 'Parvaz-KS', LAN_RULE = 'Parvaz-LAN';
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
      if (proc === p) { proc = null; stopStats(); setSysProxy(false); lanOff(); setStatus('error', { id: status.id, message: 'CLOSED' }); } // kill switch stays ON on purpose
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
  const name = 'Parvaz-' + n.id.slice(0, 8);
  await ps(ADD_VPN, { PV_NAME: name, PV_SERVER: n.server, PV_TYPE: NATIVE[n.type], PV_PSK: n.psk || '' });
  nativeName = name;
  await new Promise((res, rej) => execFile('rasdial', [name, n.user || '', n.password || ''], { windowsHide: true, timeout: 60000 }, (e, so) => {
    log(String(so)); e ? rej(new Error(String(so).trim().split(/\r?\n/).filter(Boolean).pop() || e.message)) : res();
  }));
}
async function disconnect(quiet) {
  stopStats();
  const p = proc; proc = null;
  if (p) { try { execFileSync('taskkill', ['/PID', String(p.pid), '/T', '/F'], opt); } catch { /* gone */ } }
  if (nativeName) {
    try { execFileSync('rasdial', [nativeName, '/disconnect'], opt); } catch { /* not connected */ }
    ps("Remove-VpnConnection -Name $env:PV_NAME -Force -ErrorAction SilentlyContinue", { PV_NAME: nativeName }).catch(() => {});
    nativeName = null;
  }
  setSysProxy(false); ksOff(); lanOff(); rm(authFile); rm(ovpnFile); save();
  if (!quiet) setStatus('idle');
}
async function connect(id) {
  if (busy) return; busy = true;
  try {
    await disconnect(true);
    const n = store.nodes.find(x => x.id === id); if (!n) return;
    store.settings.last = id; save();
    setStatus('connecting', { id });
    const s = store.settings, sys = n.type === 'openvpn' || !!NATIVE[n.type], tun = s.mode === 'tun' || sys;
    if (n.type === 'openvpn') await startOpenVPN(n);
    else if (NATIVE[n.type]) await startNative(n);
    else {
      if (!fs.existsSync(singbox)) throw new Error('CORE_MISSING');
      if (s.shareLan && s.lanPort === s.port) throw new Error('Port conflict');
      const apiPort = 20000 + Math.floor(Math.random() * 30000), apiSecret = crypto.randomBytes(16).toString('hex');
      const cfgFile = path.join(data, 'config.json');
      fs.writeFileSync(cfgFile, JSON.stringify(buildSingbox(n, { ...s, mode: tun ? 'tun' : 'proxy', apiPort, apiSecret }, store.nodes), null, 1));
      await run(singbox, ['run', '-c', cfgFile], /sing-box started/i, /FATAL/, 25000);
      if (tun) { if (s.killSwitch) ksOn(singbox); } else setSysProxy(true, s.port);
      if (s.shareLan) lanOn(s.lanPort);
      setStatus('connected', { id, since: Date.now() });
      startStats(apiPort, apiSecret);
      return;
    }
    setStatus('connected', { id, since: Date.now() });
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
const NOPING = ['wireguard', 'openvpn', 'hysteria', 'hysteria2', 'tuic', 'relay', 'ikev2', 'l2tp', 'sstp', 'pptp'];   // UDP/system based: a TCP ping would be misleading

ipcMain.handle('state', () => ({ nodes: store.nodes, settings: store.settings, status, logs, lan: lanIps(), ...usageSummary() }));
ipcMain.handle('lan', () => lanIps());
ipcMain.handle('resetUsage', () => { store.usage = { total: { up: 0, down: 0 }, days: {} }; save(); return usageSummary(); });
ipcMain.handle('add', (_, text) => addNodes(parseText(String(text || ''))));
ipcMain.handle('sub', async (_, url) => {
  if (!/^https?:\/\//i.test(url)) return -1;
  try {
    const r = await eNet.fetch(url, { headers: { 'User-Agent': 'Parvaz' } });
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
const SS_METHODS = ['aes-128-gcm', 'aes-192-gcm', 'aes-256-gcm', 'chacha20-ietf-poly1305', 'xchacha20-ietf-poly1305', '2022-blake3-aes-128-gcm', '2022-blake3-aes-256-gcm', '2022-blake3-chacha20-poly1305', 'none'];
const ALL = ['vless', 'vmess', 'trojan', 'shadowsocks', 'socks', 'http', 'hysteria2', 'hysteria', 'tuic', 'anytls', 'ssh', 'wireguard', 'openvpn', 'relay', 'ikev2', 'l2tp', 'sstp', 'pptp'];
const bad = err => ({ ok: false, err });
const mbps = v => { const x = parseInt(v, 10); return x > 0 && x <= 100000 ? x : undefined; };
function finish(n) { addNodes([n]); return { ok: true, needAuth: n.type === 'openvpn' && n.needAuth ? [n.id] : [] }; }

ipcMain.handle('manual', (_, f) => {
  f = f || {};
  const type = pick(S(f.type, 20), ALL);
  if (!type) return bad('errServer');
  const name = S(f.name, 100);
  if (type === 'openvpn') {
    const n = parseOvpn(S(f.config, 300000), name || 'OpenVPN');
    if (!n) return bad('errOvpn');
    if (!name) n.name = n.server;
    n.user = S(f.user, 256) || undefined; n.pass = S(f.pass, 256) || undefined;
    if (n.user) n.needAuth = false;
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
      n.obfsPassword = S(f.obfsPassword, 256) || undefined; n.up = mbps(f.up); n.down = mbps(f.down); tlsF();
      break;
    case 'hysteria':
      n.auth = S(f.auth, 256) || undefined; n.obfs = S(f.obfs, 256) || undefined; n.up = mbps(f.up); n.down = mbps(f.down); tlsF();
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

ipcMain.handle('creds', (_, id, user, pass) => { const n = store.nodes.find(x => x.id === id); if (n) { n.user = user; n.pass = pass; save(); } });
ipcMain.handle('remove', async (_, id) => {
  if (status.id === id && status.state !== 'idle') await disconnect();
  store.nodes = store.nodes.filter(n => n.id !== id);
  store.nodes.forEach(r => { if (r.type === 'relay') r.chain = (r.chain || []).filter(x => x !== id); });
  save();
});
ipcMain.handle('ping', (_, id) => { const n = store.nodes.find(x => x.id === id); if (!n) return -1; return NOPING.includes(n.type) ? -2 : tcpPing(n.server, n.port); });
ipcMain.handle('connect', (_, id) => connect(id));
ipcMain.handle('disconnect', () => disconnect());
ipcMain.handle('restore', () => { ksOff(true); lanOff(true); setSysProxy(false, 0, true); log('Network restored'); });
ipcMain.handle('settings', (_, s) => {
  const o = store.settings, port = n => Number.isInteger(n) && n >= 1024 && n <= 65535;
  if (['fa', 'en'].includes(s.lang)) o.lang = s.lang;
  if (['proxy', 'tun'].includes(s.mode)) o.mode = s.mode;
  if (port(s.port) && s.port !== o.lanPort) o.port = s.port;
  if (port(s.lanPort) && s.lanPort !== o.port) o.lanPort = s.lanPort;
  for (const k of ['killSwitch', 'bypassLan', 'shareLan']) if (typeof s[k] === 'boolean') o[k] = s[k];
  for (const k of ['lanUser', 'lanPass']) if (typeof s[k] === 'string') o[k] = s[k].replace(/[\x00-\x1f]/g, '').slice(0, 64);
  if (['1.1.1.1', '8.8.8.8', '9.9.9.9', '94.140.14.14'].includes(s.dns)) o.dns = s.dns;
  if (store.nodes.some(n => n.id === s.last)) o.last = s.last;
  save(); return o;
});

function createWindow() {
  win = new BrowserWindow({
    width: 1120, height: 760, minWidth: 940, minHeight: 660, backgroundColor: '#090d1a', title: 'Parvaz',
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
  lanOff(); setSysProxy(false);
  createWindow();
});
