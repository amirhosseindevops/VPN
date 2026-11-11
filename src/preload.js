'use strict';
const { contextBridge, ipcRenderer: r } = require('electron');
contextBridge.exposeInMainWorld('api', {
  state: () => r.invoke('state'), add: t => r.invoke('add', t), sub: u => r.invoke('sub', u),
  file: () => r.invoke('file'), fileText: (n, t) => r.invoke('fileText', n, t), manual: f => r.invoke('manual', f),
  creds: (id, u, p) => r.invoke('creds', id, u, p),
  remove: id => r.invoke('remove', id), ping: id => r.invoke('ping', id),
  connect: id => r.invoke('connect', id), disconnect: () => r.invoke('disconnect'),
  settings: s => r.invoke('settings', s), restore: () => r.invoke('restore'),
  lan: () => r.invoke('lan'), resetUsage: () => r.invoke('resetUsage'),
  on: (c, f) => r.on(c, (_, ...a) => f(...a))
});
