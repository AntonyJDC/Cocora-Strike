// desktop/server/preload.cjs
// Puente del panel del servidor (contextIsolation + sandbox): el panel solo ve window.cocoraServer.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cocoraServer', {
  getState: () => ipcRenderer.invoke('server:get-state'),
  start: () => ipcRenderer.invoke('server:start'),
  stop: () => ipcRenderer.invoke('server:stop'),
  restart: () => ipcRenderer.invoke('server:restart'),
  saveSettings: (settings) => ipcRenderer.invoke('server:save-settings', settings),
  setLogging: (opts) => ipcRenderer.invoke('server:set-logging', opts),
  clearLog: () => ipcRenderer.invoke('server:clear-log'),
  publicIp: () => ipcRenderer.invoke('server:public-ip'),
  copy: (text) => ipcRenderer.invoke('server:copy', text),
  openLogs: () => ipcRenderer.invoke('server:open-logs'),
  onState: (fn) => ipcRenderer.on('server:state', (_e, s) => fn(s)),
  onLog: (fn) => ipcRenderer.on('server:log', (_e, line) => fn(line))
});
