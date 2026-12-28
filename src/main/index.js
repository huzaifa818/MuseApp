const { app, BrowserWindow, ipcMain, session } = require('electron');
const path = require('node:path');
const { MuseBrowserSession } = require('./muse/browser-session');

let mainWindow;
let muse;
let quitting = false;
const logs = [];
function log(message) {
  logs.unshift({ time: new Date().toISOString(), message: String(message) });
  if (logs.length > 100) logs.pop();
  mainWindow?.webContents.send('muse:log', logs.slice(0, 50));
}
function broadcast() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send('muse:status', muse?.getStatus() || { connected: false, state: 'starting' });
}
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1120, height: 760, minWidth: 900, minHeight: 620,
    backgroundColor: '#10131b',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'));
  mainWindow.on('closed', () => { mainWindow = null; if (process.platform !== 'darwin' && !quitting) app.quit(); });
}
function registerIpc() {
  ipcMain.handle('muse:status', () => muse.getStatus());
  ipcMain.handle('muse:login', () => muse.show());
  ipcMain.handle('muse:hide', () => muse.hide());
  ipcMain.handle('muse:reconnect', async () => { const s = await muse.reconnect(); broadcast(); return s; });
  ipcMain.handle('muse:disconnect', async () => { const s = await muse.disconnect(); broadcast(); return s; });
  ipcMain.handle('muse:clear', async () => { const s = await muse.clearSession(); broadcast(); return s; });
  ipcMain.handle('muse:send', async (_e, text) => {
    if (typeof text !== 'string' || !text.trim() || text.length > 20000) throw new Error('Message must be 1-20,000 characters.');
    return muse.sendMessage(text);
  });
}
app.whenReady().then(async () => {
  registerIpc();
  muse = new MuseBrowserSession({
    onStatus: broadcast,
    onLog: log
  });
  createWindow();
  await muse.initialize();
  broadcast();
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
});
app.on('before-quit', () => { quitting = true; muse?.shutdown(); });
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit(); });
