const { BrowserWindow, session } = require('electron');
const { PageAdapter } = require('./page-adapter');
const PARTITION = 'persist:museapp';
const ALLOWED = new Set(['https://muse.ai', 'https://www.muse.ai', 'https://chat.muse.ai']);
class MuseBrowserSession {
  constructor({ onStatus = () => {}, onLog = () => {} } = {}) {
    this.onStatus = onStatus; this.onLog = onLog;
    this.win = null; this.timer = null; this.adapter = null;
    this.status = { state: 'not-connected', connected: false, message: 'Sign in to Muse to begin.' };
  }
  async initialize() {
    this.partition = session.fromPartition(PARTITION);
    this.partition.setPermissionRequestHandler((_wc, permission, callback) => callback(['notifications'].includes(permission)));
    this.createWindow();
    this.startMonitoring();
    return this.getStatus();
  }
  createWindow() {
    if (this.win && !this.win.isDestroyed()) return;
    this.win = new BrowserWindow({
      width: 1100, height: 800, show: false,
      webPreferences: { partition: PARTITION, contextIsolation: true, nodeIntegration: false, sandbox: true }
    });
    this.adapter = new PageAdapter(() => this.win);
    this.win.webContents.on('did-navigate', (_e, url) => {
      if (!this.allowed(url)) this.win.webContents.loadURL('https://muse.ai');
      else this.checkPage();
    });
    this.win.webContents.on('did-finish-load', () => this.checkPage());
    this.win.webContents.setWindowOpenHandler(({ url }) => {
      if (this.allowed(url)) this.win.loadURL(url);
      return { action: 'deny' };
    });
    this.win.on('closed', () => { this.win = null; this.adapter = null; });
    this.win.loadURL('https://muse.ai');
  }
  allowed(url) { try { const u = new URL(url); return u.protocol === 'https:' && ALLOWED.has(u.origin); } catch { return false; } }
  async checkPage() {
    if (!this.win || this.win.isDestroyed()) return;
    try {
      const result = await this.adapter.inspect();
      this.setStatus(result.loggedIn ? 'connected' : 'needs-login', result.loggedIn, result.message);
    } catch (e) { this.onLog(e.message); }
  }
  setStatus(state, connected, message) {
    this.status = { state, connected, message, checkedAt: new Date().toISOString() };
    this.onStatus(this.status);
  }
  getStatus() { return { ...this.status }; }
  show() { this.createWindow(); this.win.show(); this.win.focus(); return this.getStatus(); }
  hide() { if (this.win && !this.win.isDestroyed()) this.win.hide(); return this.getStatus(); }
  startMonitoring() {
    this.stopMonitoring();
    this.timer = setInterval(() => this.checkPage(), 5000);
  }
  stopMonitoring() { if (this.timer) clearInterval(this.timer); this.timer = null; }
  async reconnect() { this.createWindow(); this.startMonitoring(); await this.checkPage(); return this.getStatus(); }
  async disconnect() { this.stopMonitoring(); this.hide(); this.setStatus('paused', false, 'Background monitoring paused.'); return this.getStatus(); }
  async clearSession() {
    this.stopMonitoring(); this.hide();
    await this.partition.clearStorageData();
    await this.partition.clearCache();
    this.setStatus('needs-login', false, 'Local Muse session cleared. Sign in again.');
    this.startMonitoring();
    return this.getStatus();
  }
  async sendMessage(text) {
    if (!this.status.connected) throw new Error('Muse is not signed in. Sign in first.');
    this.show();
    return this.adapter.send(text);
  }
  shutdown() { this.stopMonitoring(); if (this.win && !this.win.isDestroyed()) this.win.destroy(); this.win = null; }
}
module.exports = { MuseBrowserSession };
