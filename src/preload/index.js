const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('museApp', {
  status: () => ipcRenderer.invoke('muse:status'),
  login: () => ipcRenderer.invoke('muse:login'),
  hide: () => ipcRenderer.invoke('muse:hide'),
  reconnect: () => ipcRenderer.invoke('muse:reconnect'),
  disconnect: () => ipcRenderer.invoke('muse:disconnect'),
  clearSession: () => ipcRenderer.invoke('muse:clear'),
  send: text => ipcRenderer.invoke('muse:send', text),
  onStatus: callback => ipcRenderer.on('muse:status', (_event, value) => callback(value)),
  onLog: callback => ipcRenderer.on('muse:log', (_event, value) => callback(value))
});
