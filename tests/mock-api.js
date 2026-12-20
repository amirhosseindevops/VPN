// Browser-side mock of the Electron preload API, used to render and test the UI in a plain Chromium.
(() => {
  const H = {}, mk = (id, type, name, server, port, extra = {}) => ({ id, type, name, server, port, ...extra });
  const state = {
    brand: { name: 'GanGVPN', nameFa: 'گنگ وی‌پی‌ان' },
    nodes: [
      mk('1', 'vless', '🇩🇪 Frankfurt Reality', 'de1.example.com', 443, { fav: true }), mk('2', 'hysteria2', '🇳🇱 Amsterdam Hy2', '95.216.10.4', 8443),
      mk('3', 'trojan', '🇫🇮 Helsinki Trojan', 'fi.example.net', 443), mk('4', 'shadowsocks', 'Tokyo SS', '203.0.113.7', 8388),
      mk('5', 'openvpn', 'Office OpenVPN', 'vpn.corp.example', 1194), mk('6', 'wireguard', 'Home WireGuard', '198.51.100.9', 51820),
      mk('7', 'vmess', '🇺🇸 New York VMess WS', 'ny.example.org', 443), mk('8', 'ikev2', 'IKEv2 Work', 'ike.corp.example', 0),
      mk('9', 'relay', 'Relay: FI > DE', 'FI > DE', 0), mk('10', 'tuic', 'Singapore TUIC', 'sg.example.com', 443)],
    subs: [{ id: 's1', name: 'MyProvider', url: 'https://x.example/sub', count: 6, info: { up: 1e9, down: 8e9, total: 5e10, expire: 1798000000 } }],
    settings: { lang: 'fa', mode: 'proxy', port: 2080, killSwitch: true, bypassLan: true, dns: '1.1.1.1', bootstrapDns: 'system', tunStack: 'mixed', last: '1', shareLan: false, lanPort: 2081, lanUser: '', lanPass: '',
      bypassIr: true, directList: '', bypassApps: '', openvpnPath: '', systemProxy: false, proxyOn: true, idleStopMin: 5, closeToTray: true, startMinimized: false, autostart: false, autoConnect: false, autoReconnect: true, autoUpdateSubs: true },
    status: { state: 'idle', armed: true, gwPort: 2080, gwLan: 0, ks: false },
    logs: ['INFO sing-box started (0.12s)', 'INFO inbound/mixed[mixed-in]: tcp server started at 127.0.0.1:34567'], lan: ['192.168.1.23'], today: { up: 3.2e7, down: 4.1e8 }, total: { up: 2.4e9, down: 3.7e10 }
  };
  const calls = [];
  const ok = (v) => Promise.resolve(v);
  window.__calls = calls; window.__state = state;
  window.__emit = (c, ...a) => (H[c] || []).forEach(f => f(...a));
  window.api = new Proxy({
    state: () => ok(JSON.parse(JSON.stringify(state))), lan: () => ok(state.lan), detect: t => ok(/vless:|hysteria2:/.test(t) ? { kind: 'links', counts: { vless: 1, hysteria2: 1 }, invalid: 1, total: 2 } : /^https?:/.test(t.trim()) ? { kind: 'sub', counts: {}, invalid: 0, total: 1 } : { kind: 'empty', counts: {}, invalid: 0, total: 0 }),
    smart: t => { calls.push(['smart', t]); return ok({ ok: true, added: 2, dup: 0, invalid: 1, needAuth: [] }); },
    settings: s => { Object.assign(state.settings, s); calls.push(['settings', s]); return ok(state.settings); },
    ping: id => ok(['5', '8'].includes(id) ? { ms: -2 } : id === '4' ? { ms: -1, err: 'reality', detail: 'REALITY: processed invalid connection' } : { ms: 40 + Number(id) * 37 }),
    ipcheck: () => ok({ ok: true, ip: '65.109.184.60', country: 'Finland', city: 'Helsinki', flag: '🇫🇮' }), undoRemove: () => ok(true),
    fav: id => { const n = state.nodes.find(x => x.id === id); n.fav = !n.fav; return ok(n.fav); },
    ovpnInfo: () => ok('C:\\Program Files\\OpenVPN\\bin\\openvpn.exe'), clipboardRead: () => ok('vless://x'), copy: () => ok(true),
    share: id => ok({ kind: 'link', text: 'vless://11111111-2222-3333-4444-555555555555@de1.example.com:443?type=tcp&security=reality#Frankfurt', qr: null, name: state.nodes.find(x => x.id === id).name }),
    connect: id => { calls.push(['connect', id]); return ok(); }, disconnect: () => { calls.push(['disconnect']); return ok(); }, remove: id => ok(state.nodes.find(x => x.id === id)), manual: f => { calls.push(['manual', f]); return ok({ ok: true, needAuth: [] }); },
    on: (c, f) => { (H[c] = H[c] || []).push(f); }, pathOf: () => '', resetUsage: () => ok(state), subUpdate: () => ok({ ok: true }), restore: () => ok(), file: () => ok({ added: 0, dup: 0, invalid: 0, needAuth: [] })
  }, { get: (t, k) => t[k] || ((...a) => { calls.push([k, ...a]); return ok(); }) });
})();
