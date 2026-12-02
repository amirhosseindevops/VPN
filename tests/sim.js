'use strict';
// Simulation tests: runs the real main-process code on Linux with a mocked Electron and fake sing-box / OpenVPN / Windows commands.
// It verifies our process control, on-demand proxy, kill switch calls, error mapping and fallbacks (NOT the real binaries).
const fs = require('fs'), os = require('os'), path = require('path'), net = require('net'), Module = require('module');
const http = require('http');
const TD = fs.mkdtempSync(path.join(os.tmpdir(), 'pvsim-')), BIN = path.join(TD, 'bin'), CORES = path.join(TD, 'cores'), LOG = path.join(TD, 'calls.log');
fs.mkdirSync(BIN); fs.mkdirSync(CORES); fs.writeFileSync(LOG, '');
const w = (f, s) => { fs.writeFileSync(f, s, { mode: 0o755 }); };
const NODE = process.execPath;
// ---- fake Windows commands (record calls) ----
for (const c of ['netsh', 'reg', 'schtasks', 'powershell', 'rasdial', 'msiexec']) w(path.join(BIN, c), `#!/bin/sh\necho "${c.toUpperCase()} $@" >> "$PV_LOG"\nexit 0\n`);
w(path.join(BIN, 'where'), '#!/bin/sh\nexit 1\n');
w(path.join(BIN, 'taskkill'), '#!/bin/sh\necho "TASKKILL $@" >> "$PV_LOG"\nwhile [ $# -gt 0 ]; do if [ "$1" = "/PID" ]; then kill -9 "$2" 2>/dev/null; fi; shift; done\nexit 0\n');
// ---- fake sing-box ----
w(path.join(CORES, 'sing-box.exe'), `#!${NODE}
const fs=require('fs'),net=require('net'),http=require('http');
const a=process.argv.slice(2),cmd=a[0],cfgPath=a[a.indexOf('-c')+1],log=s=>fs.appendFileSync(process.env.PV_LOG,s+'\\n');
let cfg;try{cfg=JSON.parse(fs.readFileSync(cfgPath,'utf8'))}catch(e){console.error('FATAL decode config: '+e.message);process.exit(1)}
if(cmd==='check'){ if(!cfg.outbounds||!cfg.inbounds||!cfg.route){console.error('FATAL missing section');process.exit(1)} log('CHECK ok'); process.exit(0) }
const ob=(cfg.outbounds||[]).find(o=>o.tag==='proxy')||(cfg.endpoints||[])[0]||{};
log('RUN '+JSON.stringify((cfg.inbounds||[]).map(i=>i.type+'@'+(i.listen||'')+':'+(i.listen_port||'')))+' outbound='+ob.type+(ob.server?'@'+ob.server:''));
const tun=(cfg.inbounds||[]).find(i=>i.type==='tun');if(tun&&process.env.PV_TUNFILE){fs.writeFileSync(process.env.PV_TUNFILE,tun.stack||'');log('STACK '+tun.stack)}
const bad=ob.server==='bad.example';
for(const i of cfg.inbounds.filter(i=>i.type==='mixed'))net.createServer(s=>{s.on('error',()=>{});s.once('data',()=>{if(bad){console.log('ERROR [1] outbound/vless[proxy]: REALITY: processed invalid connection');s.end('HTTP/1.1 502 Bad Gateway\\r\\nContent-Length: 0\\r\\nConnection: close\\r\\n\\r\\n')}else s.end('HTTP/1.1 200 OK\\r\\nContent-Length: 8\\r\\nConnection: close\\r\\n\\r\\nvia-core')})}).listen(i.listen_port,i.listen);
const api=cfg.experimental&&cfg.experimental.clash_api;
if(api){const [h,p]=api.external_controller.split(':');http.createServer((q,r)=>{if(q.headers.authorization!=='Bearer '+api.secret){r.statusCode=401;return r.end()}if(q.url==='/traffic'){const t=setInterval(()=>r.write('{"up":100,"down":200}\\n'),200);q.on('close',()=>clearInterval(t));return}r.end('{}')}).listen(+p,h)}
setTimeout(()=>console.log('INFO sing-box started (0.1s)'),120);
process.on('SIGTERM',()=>{log('STOP');process.exit(0)});
`);
// ---- fake OpenVPN: behaviour chosen by "# SIM:" markers inside the config ----
const OVPN = path.join(TD, 'openvpn.exe');
w(OVPN, `#!${NODE}
const fs=require('fs'),a=process.argv.slice(2),out=s=>process.stdout.write(s);
if(a.includes('--version')){console.log('OpenVPN 2.6.12 x86_64-w64-mingw32');process.exit(1)}
const cfg=fs.readFileSync(a[a.indexOf('--config')+1],'utf8'),drv=a.includes('--windows-driver')?a[a.indexOf('--windows-driver')+1]:'';
fs.appendFileSync(process.env.PV_LOG,'OVPN drv='+drv+' dco-off='+a.includes('--disable-dco')+' askpass='+a.includes('--askpass')+' auth='+a.includes('--auth-user-pass')+' cd='+a.includes('--cd')+'\\n');
process.on('SIGTERM',()=>process.exit(0));
if(/SIM:reset/.test(cfg)){setInterval(()=>{out('2026-11-22 15:42:10 SIGUSR1[soft,connection-reset] received, proccess restarting\\n');out('2026-11-22 15:42:10 Restart pause, 8 second(s)\\n')},150);return}
if(/SIM:keypass/.test(cfg)&&!a.includes('--askpass')){out('Enter Private Key Password:');setInterval(()=>{},1000);return}
if(/SIM:driver/.test(cfg)&&drv==='wintun'){out('There are no TAP-Windows, Wintun or DCO adapters on this system.\\n');setInterval(()=>{},1000);return}
if(/SIM:authfail/.test(cfg)){setTimeout(()=>out('AUTH_FAILED\\n'),100);setInterval(()=>{},1000);return}
setTimeout(()=>out('Initialization Sequence Completed\\n'),200);setInterval(()=>{},1000);
`);
const TUNFILE = path.join(TD, 'tunstack'); let allowedStacks = ['mixed', 'system', 'gvisor'];
const CHECK_PORT = 38000 + Math.floor(Math.random() * 1500);
const checkSrv = http.createServer((q, r) => { const st = fs.existsSync(TUNFILE) ? fs.readFileSync(TUNFILE, 'utf8').trim() : ''; r.statusCode = allowedStacks.includes(st) ? 204 : 503; r.end(); }).listen(CHECK_PORT, '127.0.0.1');
process.env.PV_CHECK_URL = `http://127.0.0.1:${CHECK_PORT}/generate_204`; process.env.PV_TUNFILE = TUNFILE;
process.env.PATH = BIN + ':' + process.env.PATH; process.env.PV_LOG = LOG; process.env.PV_CORE_DIR = CORES; process.env.PV_IDLE_TICK = '100';
// ---- mocked electron ----
const H = {}, orig = Module._load;
Module._load = function (r, ...a) {
  if (r === 'electron') return { app: { requestSingleInstanceLock: () => true, quit() {}, getPath: n => (n === 'appData' ? TD : path.join(TD, 'userdata')), on() {}, whenReady: () => new Promise(() => {}), isPackaged: false, setAppUserModelId() {} },
    BrowserWindow: function () {}, ipcMain: { handle: (k, f) => (H[k] = f) }, dialog: {}, safeStorage: { isEncryptionAvailable: () => false }, clipboard: {}, shell: {}, Tray: function () {}, Menu: {}, nativeImage: {}, net: {} };
  return orig.call(this, r, ...a);
};
fs.mkdirSync(path.join(TD, 'userdata'), { recursive: true });
require('../src/main.js');
const sleep = ms => new Promise(r => setTimeout(r, ms)), log = () => fs.readFileSync(LOG, 'utf8');
const count = re => (log().match(re) || []).length;
let fails = 0; const ok = (c, m) => { console.log((c ? '  PASS ' : '  FAIL ') + m); if (!c) fails++; };
const freeport = () => new Promise(r => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => r(p)); }); });
const ask = (port, body = 'GET http://example.com/ HTTP/1.1\r\nHost: example.com\r\n\r\n') => new Promise((res, rej) => {
  const s = net.connect(port, '127.0.0.1'); let d = ''; s.on('data', x => (d += x)); s.on('close', () => res(d)); s.on('error', rej); s.write(body); setTimeout(() => { s.destroy(); res(d); }, 4000);
});
const st = () => H.state(null).status;
const uuid = '11111111-2222-3333-4444-555555555555';

(async () => {
  const S = H.state(null).settings;
  await H.smart(null, `vless://${uuid}@a.example:443?type=ws&security=tls&sni=a.example&path=%2Fws#NodeA\ntrojan://pw@b.example:443?security=tls&sni=b.example#NodeB\nhysteria2://pw@c.example:443?sni=c.example#NodeC`);
  const nodes = H.state(null).nodes, A = nodes.find(n => n.name === 'NodeA'), B = nodes.find(n => n.name === 'NodeB');
  S.port = await freeport(); S.lanPort = await freeport(); S.idleStopMin = 0;

  console.log('\n[1] on-demand proxy: listens, does nothing until used');
  await H.settings(null, { last: A.id }); await H.settings(null, { mode: 'proxy' });
  ok(st().armed && st().gwPort === S.port, 'proxy port ' + S.port + ' is listening (armed)');
  ok(count(/^RUN/gm) === 0, 'sing-box NOT started while nobody uses the proxy');
  const r1 = await ask(S.port);
  ok(/via-core/.test(r1), 'first request starts the core and is forwarded through it');
  ok(count(/^RUN/gm) === 1 && /outbound=vless@a\.example/.test(log()), 'core started once for NodeA (vless)');
  ok(st().state === 'connected' && st().mode === 'proxy', 'status = active in proxy mode');
  ok(/via-core/.test(await ask(S.port)) && count(/^RUN/gm) === 1, 'second request reuses the running core');
  const runLine = log().split('\n').find(l => l.startsWith('RUN'));
  ok(/mixed@127\.0\.0\.1:\d+/.test(runLine) && !/tun@/.test(runLine), 'proxy mode config has a mixed inbound and no TUN');

  console.log('\n[2] switching server');
  await H.settings(null, { last: B.id }); await sleep(300);
  ok(count(/^TASKKILL/gm) === 1 && st().state === 'idle' && st().armed, 'old core stopped, proxy stays armed');
  ok(/via-core/.test(await ask(S.port)) && /outbound=trojan@b\.example/.test(log()), 'next request starts the new server (trojan)');

  console.log('\n[3] idle stop');
  S.idleStopMin = 0.001; await sleep(900);
  ok(count(/^TASKKILL/gm) === 2 && st().state === 'idle' && st().armed, 'core stopped after idle time (nothing running when unused), proxy still armed');
  S.idleStopMin = 0;
  ok(/via-core/.test(await ask(S.port)), 'and it starts again by itself on the next request');

  console.log('\n[4] proxy off / unsupported protocol');
  await H.settings(null, { proxyOn: false }); await sleep(200);
  const refused = await new Promise(res => { const s = net.connect(S.port, '127.0.0.1'); s.on('error', () => res(true)); s.on('connect', () => { s.destroy(); res(false); }); });
  ok(refused && !st().armed, 'proxy switch off => port closed, nothing listening');
  await H.settings(null, { proxyOn: true }); await sleep(200);
  ok(st().armed, 'switch on => listening again');
  await H.manual(null, { type: 'openvpn', name: 'OV', config: 'client\nremote ov.example 1194\n' });
  const OV = H.state(null).nodes.find(n => n.name === 'OV'); S.openvpnPath = OVPN;
  await H.settings(null, { last: OV.id }); await sleep(200);
  ok(!st().armed, 'selecting OpenVPN while in proxy mode: no proxy service (full-tunnel only)');
  await H.settings(null, { last: A.id }); await sleep(200);
  ok(st().armed, 'selecting a proxy-capable server arms the proxy again');

  console.log('\n[5] system proxy toggle');
  fs.writeFileSync(LOG, '');
  await H.settings(null, { systemProxy: true }); await sleep(100);
  ok(/REG add .*ProxyServer.*127\.0\.0\.1:/.test(log()) && /ProxyEnable.*\/d 1/.test(log()), 'system proxy set to the app proxy address');
  await H.settings(null, { systemProxy: false }); await sleep(100);
  ok(/ProxyEnable.*\/d 0/.test(log()), 'system proxy cleared');

  console.log('\n[6] full tunnel (TUN) + kill switch');
  fs.writeFileSync(LOG, '');
  await H.settings(null, { mode: 'tun' }); await sleep(100);
  ok(!st().armed, 'switching to tunnel mode closes the proxy listener');
  await H.connect(null, A.id); await sleep(500);
  ok(st().state === 'connected' && st().mode === 'tun', 'tunnel connected');
  ok(/RUN .*tun@/.test(log()), 'config contains the tun inbound');
  ok(/NETSH advfirewall set allprofiles firewallpolicy blockinbound,blockoutbound/.test(log()) && /program=.*sing-box\.exe/.test(log()), 'kill switch rules + block policy applied');
  await H.disconnect(null); await sleep(200);
  ok(st().state === 'idle' && /firewallpolicy blockinbound,allowoutbound/.test(log()), 'disconnect restores the firewall policy');

  console.log('\n[7] OpenVPN scenarios (fake binary)');
  const mk = async (name, cfg, extra = {}) => { await H.manual(null, { type: 'openvpn', name, config: 'client\nremote x.example 1194\n' + cfg + '\n', ...extra }); return H.state(null).nodes.find(n => n.name === name); };
  let n = await mk('ovOK', ''); fs.writeFileSync(LOG, '');
  await H.connect(null, n.id); await sleep(600);
  ok(st().state === 'connected', 'normal config connects'); ok(/OVPN drv=wintun dco-off=true askpass=false auth=false cd=true/.test(log()), 'Wintun driver + --disable-dco + --cd used');
  await H.disconnect(null);
  n = await mk('ovReset', '# SIM:reset'); let t0 = Date.now(); await H.connect(null, n.id);
  ok(st().state === 'error' && st().message === 'OVPN_RESET' && Date.now() - t0 < 4000, 'repeated SIGUSR1 connection-reset fails fast with OVPN_RESET (' + (Date.now() - t0) + ' ms)');
  n = await mk('ovKey', '# SIM:keypass'); await H.connect(null, n.id);
  ok(st().message === 'OVPN_NEEDS_KEYPASS', 'key-password prompt is detected => asks the user');
  await H.creds(null, n.id, '', '', 'secret'); fs.writeFileSync(LOG, ''); await H.connect(null, n.id); await sleep(500);
  ok(st().state === 'connected' && /askpass=true/.test(log()), 'with the key password it connects (--askpass)'); await H.disconnect(null);
  n = await mk('ovDrv', '# SIM:driver'); fs.writeFileSync(LOG, ''); await H.connect(null, n.id); await sleep(800);
  ok(st().state === 'connected' && /drv=wintun/.test(log()) && /drv=tap-windows6/.test(log()), 'Wintun fails => falls back to TAP-Windows6 and connects'); await H.disconnect(null);
  n = await mk('ovAuth', '# SIM:authfail', { user: 'u', pass: 'p' }); await H.connect(null, n.id);
  ok(st().state === 'error' && /AUTH_FAILED/.test(st().message), 'wrong credentials => AUTH_FAILED (UI asks again)');
  n = await mk('ovNeedAuth', 'auth-user-pass'); await H.connect(null, n.id);
  ok(st().message === 'OVPN_NEEDS_AUTH', 'auth-user-pass without credentials => asks the user, no 90 s hang');
  S.openvpnPath = ''; fs.writeFileSync(LOG, ''); n = H.state(null).nodes.find(x => x.name === 'ovOK'); await H.connect(null, n.id);
  ok(st().message === 'OPENVPN_MISSING', 'OpenVPN not installed and no bundled MSI => clear message');
  fs.writeFileSync(path.join(CORES, 'openvpn.msi'), 'x'); await H.connect(null, n.id);
  ok(/MSIEXEC \/i .*openvpn\.msi \/qn/.test(log()), 'bundled MSI is installed silently when OpenVPN is missing');

  console.log('\n[8] config problems are reported');
  S.openvpnPath = OVPN; const cfgBad = H.state(null).nodes.find(x => x.name === 'NodeC');
  await H.settings(null, { mode: 'tun' }); await H.connect(null, cfgBad.id); await sleep(500);
  ok(st().state === 'connected', 'hysteria2 server config passes the (fake) check'); await H.disconnect(null);
  await H.manual(null, { type: 'vless', name: 'X', server: 'x.example', port: 443, uuid, net: 'xhttp', security: 'tls' });
  const X = H.state(null).nodes.find(x => x.name === 'X'); X.net = 'xhttp'; await H.connect(null, X.id);
  ok(/^UNSUPPORTED:xhttp/.test(st().message || ''), 'unsupported transport (xhttp) => clear error');

  console.log('\n[9] TUN stack fallback + kill switch only after success');
  await H.settings(null, { mode: 'tun' }); S.tunStack = 'mixed'; allowedStacks = ['system']; fs.writeFileSync(LOG, '');
  await H.connect(null, A.id);
  ok(st().state === 'connected' && S.tunStack === 'system' && /STACK mixed[\s\S]*STACK system/.test(log()), 'tunnel adapter did not pass traffic with "mixed" => retried with "system" and remembered it');
  ok(/blockoutbound/.test(log()), 'kill switch enabled after the tunnel was proven to work'); await H.disconnect(null); allowedStacks = ['mixed', 'system', 'gvisor'];

  console.log('\n[10] server that does not really work (connects but no traffic)');
  await H.manual(null, { type: 'vless', name: 'Bad', server: 'bad.example', port: 443, uuid, security: 'reality', pbk: 'x', sni: 'a.example' });
  const BAD = H.state(null).nodes.find(n => n.name === 'Bad'); fs.writeFileSync(LOG, ''); S.tunStack = 'mixed';
  await H.connect(null, BAD.id);
  ok(st().state === 'error' && /^NO_TRAFFIC:reality/.test(st().message), 'detected "no traffic" and diagnosed it: ' + st().message.slice(0, 60));
  ok(!/blockoutbound/.test(log()) && /TASKKILL/.test(log()), 'kill switch NOT enabled and the core was stopped (the user is never locked out)');

  console.log('\n[11] real-delay test per server');
  const pg = await H.ping(null, A.id), pb = await H.ping(null, BAD.id), po = await H.ping(null, OV.id);
  ok(pg.ms >= 0 && !pg.err, 'good server => real delay ' + pg.ms + ' ms'); ok(pb.ms === -1 && pb.err === 'reality', 'bad server => failure with reason "' + pb.err + '"'); ok(po.ms === -2, 'OpenVPN is not testable this way');
  const many = await Promise.all(nodes.slice(0, 5).map(n => H.ping(null, n.id))); ok(many.every(r => r && typeof r.ms === 'number'), '5 tests at once finish (queue of 3)');

  console.log('\n[12] proxy mode + bad server => UI gets a diagnosis');
  await H.settings(null, { mode: 'proxy' }); await H.settings(null, { last: BAD.id }); await sleep(200);
  await ask(S.port); await sleep(1300);
  ok(st().state === 'error' && /^NO_TRAFFIC:/.test(st().message), 'on-demand proxy reports NO_TRAFFIC in the background: ' + (st().message || '').slice(0, 40));

  console.log('\n[13] undo delete');
  const removed = await H.remove(null, A.id); ok(removed && removed.id === A.id && !H.state(null).nodes.some(n => n.id === A.id), 'server removed');
  ok(await H.undoRemove(null, removed) && H.state(null).nodes.some(n => n.id === A.id), 'undo brings it back');

  console.log(fails ? `\n${fails} FAILED` : '\nALL PASSED'); checkSrv.close(); fs.rmSync(TD, { recursive: true, force: true }); process.exit(fails ? 1 : 0);
})().catch(e => { console.error('CRASH', e); process.exit(2); });
