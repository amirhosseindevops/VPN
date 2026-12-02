'use strict';
const { contextBridge, ipcRenderer: r, webUtils } = require('electron');
const call = c => (...a) => r.invoke(c, ...a);
contextBridge.exposeInMainWorld('api', {
  state: call('state'), lan: call('lan'), detect: call('detect'), smart: call('smart'), file: call('file'), importPath: call('importPath'),
  sub: call('sub'), subUpdate: call('subUpdate'), subRemove: call('subRemove'), manual: call('manual'), creds: call('creds'),
  remove: call('remove'), ping: call('ping'), connect: call('connect'), disconnect: call('disconnect'), settings: call('settings'),
  restore: call('restore'), resetUsage: call('resetUsage'), share: call('share'), saveText: call('saveText'), copy: call('copy'),
  clipboardRead: call('clipboardRead'), undoRemove: call('undoRemove'), ipcheck: call('ipcheck'), ovpnInfo: call('ovpnInfo'), fav: call('fav'), pickOpenvpn: call('pickOpenvpn'), openLink: call('openLink'), exportAll: call('exportAll'), importBackup: call('importBackup'),
  pathOf: f => { try { return webUtils.getPathForFile(f); } catch { return ''; } },
  on: (c, f) => r.on(c, (_, ...a) => f(...a))
});
