'use strict';

const { contextBridge, ipcRenderer } = require('electron');

function subscribe(channel, callback) {
  if (typeof callback !== 'function') throw new TypeError('Callback must be a function.');
  const listener = (_event, value) => callback(value);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

contextBridge.exposeInMainWorld('museApp', Object.freeze({
  status: () => ipcRenderer.invoke('muse:status'),
  login: () => ipcRenderer.invoke('muse:login'),
  hide: () => ipcRenderer.invoke('muse:hide'),
  reconnect: () => ipcRenderer.invoke('muse:reconnect'),
  disconnect: () => ipcRenderer.invoke('muse:disconnect'),
  clearSession: () => ipcRenderer.invoke('muse:clear'),
  send: (text) => ipcRenderer.invoke('muse:send', text),
  logs: () => ipcRenderer.invoke('muse:logs'),
  onStatus: (callback) => subscribe('muse:status', callback),
  onLog: (callback) => subscribe('muse:log', callback)
}));
