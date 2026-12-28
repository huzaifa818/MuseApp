'use strict';

const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { MuseBrowserSession } = require('./muse/browser-session');
const { MuseDesktopBridge } = require('./muse/desktop-bridge');

let mainWindow = null;
let muse = null;
let desktopBridge = null;
let quitting = false;
let shutdownRequested = false;
const logs = [];
const rendererUrl = pathToFileURL(path.resolve(__dirname, '../renderer/index.html')).href;

const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });
}

function safeLog(message) {
  return String(message)
    .replace(/https?:\/\/[^\s]+/gi, '[URL]')
    .replace(/(token|authorization|cookie|password)\s*[:=]\s*[^\r\n]+/gi, '$1=[redacted]')
    .slice(0, 240);
}

function log(message) {
  const entry = { time: new Date().toISOString(), message: safeLog(message) };
  logs.unshift(entry);
  if (logs.length > 100) logs.pop();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('muse:log', logs.slice(0, 50));
  }
}

function broadcast(status) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('muse:status', {
    ...(status || muse?.getStatus() || { state: 'starting', connected: false, message: 'Starting MuseApp.' }),
    desktopBridge: desktopBridge?.getStatus() || { state: 'starting', ready: false }
  });
}

function assertTrustedRenderer(event) {
  if (!mainWindow || mainWindow.isDestroyed() || event.sender !== mainWindow.webContents) {
    throw new Error('This action is only available from the MuseApp window.');
  }
  const senderUrl = event.senderFrame?.url || '';
  if (senderUrl !== rendererUrl) {
    throw new Error('Untrusted renderer rejected.');
  }
}

function createWindow() {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.show();
    mainWindow.focus();
    return mainWindow;
  }

  mainWindow = new BrowserWindow({
    width: 1120,
    height: 780,
    minWidth: 820,
    minHeight: 620,
    show: false,
    autoHideMenuBar: true,
    backgroundColor: '#10131b',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false
    }
  });

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (url !== rendererUrl) event.preventDefault();
  });
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    log(`Main UI process stopped (${details.reason || 'unknown'}).`);
  });
  mainWindow.once('ready-to-show', () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.show();
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
    if (process.platform !== 'darwin' && !quitting) app.quit();
  });

  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html')).catch((error) => {
    log(`Could not load MuseApp interface: ${error.message}`);
    dialog.showErrorBox('MuseApp could not start', 'The application interface could not be loaded. Reinstall MuseApp and try again.');
    app.quit();
  });
  return mainWindow;
}

function registerIpc() {
  const handle = (channel, callback) => {
    ipcMain.handle(channel, async (event, ...args) => {
      assertTrustedRenderer(event);
      return callback(...args);
    });
  };

  handle('muse:status', () => muse.getStatus());
  handle('muse:login', () => muse.show());
  handle('muse:hide', () => muse.hide());
  handle('muse:reconnect', () => muse.reconnect());
  handle('muse:disconnect', () => muse.disconnect());
  handle('muse:clear', () => muse.clearSession());
  handle('muse:send', (text) => muse.sendMessage(text));
  handle('muse:logs', () => logs.slice(0, 50));
}

if (hasSingleInstanceLock) {
  app.whenReady().then(async () => {
    muse = new MuseBrowserSession({ onStatus: broadcast, onLog: log });
    registerIpc();
    createWindow();
    await muse.initialize();
    desktopBridge = new MuseDesktopBridge({
      appDataPath: app.getPath('appData'),
      museSession: muse,
      onLog: log
    });
    await desktopBridge.start();
    broadcast(muse.getStatus());
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  }).catch((error) => {
    log(`Startup failed: ${error.message}`);
    dialog.showErrorBox('MuseApp startup failed', 'MuseApp could not initialize its private browser session. Restart the app and try again.');
    app.quit();
  });
}

app.on('before-quit', (event) => {
  if (shutdownRequested) return;
  event.preventDefault();
  shutdownRequested = true;
  quitting = true;
  Promise.resolve(desktopBridge?.stop())
    .catch((error) => log(`Could not stop the MuseDesktop bridge cleanly: ${error.message}`))
    .finally(() => {
      muse?.shutdown();
      app.quit();
    });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});
