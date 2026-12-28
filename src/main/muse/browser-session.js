'use strict';

const { BrowserWindow, session } = require('electron');
const { PageAdapter, isMuseUrl, isHttpsUrl, isAllowedNavigation } = require('./page-adapter');
const { SerialTaskQueue } = require('./task-queue');

const PARTITION = 'persist:museapp';
const MUSE_HOME = 'https://muse.ai';
const MONITOR_INTERVAL_MS = 8000;
const LOGIN_FLOW_WINDOW_MS = 10 * 60 * 1000;

class MuseBrowserSession {
  constructor({ onStatus = () => {}, onLog = () => {} } = {}) {
    this.onStatus = onStatus;
    this.onLog = onLog;
    this.win = null;
    this.partition = null;
    this.timer = null;
    this.adapter = null;
    this.queue = new SerialTaskQueue();
    this.shuttingDown = false;
    this.userVisible = false;
    this.loginFlowUntil = 0;
    this.status = {
      state: 'starting', connected: false, busy: false, browserVisible: false,
      message: 'Preparing the private Muse browser session.'
    };
  }

  async initialize() {
    this.partition = session.fromPartition(PARTITION);
    this.partition.setPermissionRequestHandler((webContents, permission, callback) => {
      const origin = webContents?.getURL?.() || '';
      callback(permission === 'notifications' && isMuseUrl(origin));
    });
    this.partition.setPermissionCheckHandler((_wc, permission, origin) =>
      permission === 'notifications' && isMuseUrl(origin));
    this.createWindow();
    this.startMonitoring();
    return this.getStatus();
  }

  createWindow() {
    if (this.win && !this.win.isDestroyed()) return this.win;
    this.win = new BrowserWindow({
      width: 1120, height: 820, minWidth: 760, minHeight: 580,
      show: false, autoHideMenuBar: true, backgroundColor: '#10131b',
      webPreferences: {
        partition: PARTITION, contextIsolation: true, nodeIntegration: false,
        sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
        webviewTag: false, backgroundThrottling: false, spellcheck: true
      }
    });
    this.userVisible = false;
    this.adapter = new PageAdapter(() => this.win);
    const contents = this.win.webContents;
    const guard = (event, url) => {
      if (!isAllowedNavigation(url, this.isLoginFlowActive())) {
        event.preventDefault();
        this.onLog('Blocked navigation outside Muse and the active secure sign-in flow.');
      }
    };
    contents.on('will-navigate', guard);
    contents.on('will-redirect', guard);
    contents.setWindowOpenHandler(({ url }) => {
      if (!isAllowedNavigation(url, this.isLoginFlowActive())) {
        this.onLog('Blocked a popup outside Muse and the active secure sign-in flow.');
        return { action: 'deny' };
      }
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 900, height: 700, autoHideMenuBar: true,
          webPreferences: {
            partition: PARTITION, contextIsolation: true, nodeIntegration: false,
            sandbox: true, webSecurity: true, allowRunningInsecureContent: false,
            backgroundThrottling: false
          }
        }
      };
    });
    contents.on('did-create-window', (child) => {
      const childGuard = (event, url) => {
        if (!isAllowedNavigation(url, this.isLoginFlowActive())) event.preventDefault();
      };
      child.webContents.on('will-navigate', childGuard);
      child.webContents.on('will-redirect', childGuard);
      child.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
      child.setMenuBarVisibility(false);
    });
    contents.on('did-navigate', (_event, url) => {
      if (isMuseUrl(url)) void this.checkPage();
      else if (this.isLoginFlowActive())
        this.setStatus('sign-in-in-progress', false, 'Complete sign-in in the Muse browser window.');
    });
    contents.on('did-finish-load', () => void this.checkPage());
    contents.on('did-fail-load', (_event, code, description, _url, isMainFrame) => {
      if (!isMainFrame || code === -3 || this.shuttingDown) return;
      this.setStatus('offline', false, 'Muse could not be loaded. Check your internet connection and reconnect.');
      this.onLog('Muse page load failed (' + code + '): ' + String(description).slice(0, 120));
    });
    this.win.on('close', (event) => {
      if (!this.shuttingDown) {
        event.preventDefault();
        this.userVisible = false;
        this.win.hide();
        this.publishStatus();
      }
    });
    this.win.on('closed', () => {
      this.win = null;
      this.adapter = null;
      this.userVisible = false;
      if (!this.shuttingDown)
        this.setStatus('browser-closed', false, 'Muse browser was closed. Reconnect to restore the session.');
    });
    this.win.loadURL(MUSE_HOME).catch((error) => {
      if (!this.shuttingDown) {
        this.setStatus('offline', false, 'Muse could not be loaded. Check your internet connection.');
        this.onLog('Muse navigation failed: ' + String(error.message).slice(0, 160));
      }
    });
    return this.win;
  }

  isLoginFlowActive() { return Date.now() < this.loginFlowUntil; }

  setStatus(state, connected, message) {
    this.status = {
      state, connected: Boolean(connected), busy: this.queue.busy,
      browserVisible: this.userVisible, message: String(message || state),
      checkedAt: new Date().toISOString()
    };
    this.publishStatus();
  }

  publishStatus() {
    this.status = { ...this.status, busy: this.queue.busy, browserVisible: this.userVisible };
    this.onStatus(this.getStatus());
  }

  getStatus() {
    return { ...this.status, busy: this.queue.busy, browserVisible: this.userVisible };
  }

  show() {
    const win = this.createWindow();
    this.userVisible = true;
    win.show();
    win.focus();
    if (!this.status.connected) {
      this.loginFlowUntil = Date.now() + LOGIN_FLOW_WINDOW_MS;
      this.setStatus('sign-in-in-progress', false, 'Sign in to Muse in this window.');
    } else this.publishStatus();
    return this.getStatus();
  }

  hide() {
    if (this.win && !this.win.isDestroyed()) this.win.hide();
    this.userVisible = false;
    this.publishStatus();
    return this.getStatus();
  }

  startMonitoring() {
    this.stopMonitoring();
    this.timer = setInterval(() => {
      if (!this.queue.busy) void this.checkPage();
    }, MONITOR_INTERVAL_MS);
    this.timer.unref?.();
  }

  stopMonitoring() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async checkPage() {
    if (!this.win || this.win.isDestroyed() || this.win.webContents.isDestroyed()) {
      if (!this.shuttingDown)
        this.setStatus('browser-closed', false, 'Muse browser is not running. Reconnect to restore the session.');
      return this.getStatus();
    }
    const url = this.win.webContents.getURL();
    if (!isMuseUrl(url)) {
      if (this.isLoginFlowActive() && isHttpsUrl(url))
        this.setStatus('sign-in-in-progress', false, 'Complete sign-in with your identity provider.');
      else this.setStatus('needs-login', false, 'Open Muse and sign in to continue.');
      return this.getStatus();
    }
    try {
      const result = await this.adapter.inspect();
      if (result.loggedIn) {
        this.loginFlowUntil = 0;
        this.setStatus(this.queue.busy ? 'sending' : 'connected', true,
          this.queue.busy ? 'Muse is working on your request.' : 'Muse session is ready.');
      } else this.setStatus(result.ambiguous ? 'page-ambiguous' : 'needs-login', false, result.message);
    } catch (error) {
      this.setStatus('error', false, 'Muse page could not be inspected. Reload the Muse window and retry.');
      this.onLog('Muse page inspection failed: ' + String(error.message).slice(0, 160));
    }
    return this.getStatus();
  }

  async reconnect() {
    this.createWindow();
    this.startMonitoring();
    if (this.win?.webContents.isLoading()) {
      this.setStatus('checking', false, 'Reconnecting to the saved Muse session.');
      return this.getStatus();
    }
    return this.checkPage();
  }

  async disconnect() {
    this.stopMonitoring();
    this.hide();
    this.setStatus('paused', false, 'Background monitoring is paused. Your saved Muse login was not removed.');
    return this.getStatus();
  }

  async clearSession() {
    if (this.queue.busy)
      throw new Error('Wait for the current Muse request to finish before clearing the session.');
    this.stopMonitoring();
    this.hide();
    this.loginFlowUntil = 0;
    await this.partition.clearStorageData();
    await this.partition.clearCache();
    const win = this.createWindow();
    await win.loadURL(MUSE_HOME);
    this.setStatus('needs-login', false, 'Saved Muse session cleared. Sign in again to reconnect.');
    this.startMonitoring();
    return this.getStatus();
  }

  async sendMessage(text, { image = null, signal } = {}) {
    if (typeof text !== 'string' || !text.trim() || text.length > 30000)
      throw new Error('Message must contain 1 to 30,000 characters.');
    if (signal?.aborted) throw new Error('Cancelled');
    if (!this.status.connected)
      throw new Error('Muse is not signed in. Open MuseApp and sign in first.');
    return this.queue.run(async () => {
      if (signal?.aborted) throw new Error('Cancelled');
      const fresh = await this.checkPage();
      if (signal?.aborted) throw new Error('Cancelled');
      if (!fresh.connected)
        throw new Error('Muse session is no longer ready. Reconnect before sending another request.');
      this.setStatus('sending', true, 'Sending your request to Muse…');
      try {
        const response = await this.adapter.send(text, { image, signal });
        this.setStatus('connected', true, 'Muse replied. Your browser can stay hidden.');
        this.onLog('Received a reply from Muse.');
        return { ok: true, text: response.text, receivedAt: response.receivedAt };
      } catch (error) {
        const message = String(error.message || error).slice(0, 240);
        if (signal?.aborted || /^cancelled$/i.test(message)) {
          await this.checkPage();
          this.onLog('Muse request was cancelled.');
        } else if (/signed out|sign in/i.test(message)) {
          this.setStatus('needs-login', false, 'Muse sign-in is required again.');
        } else {
          this.setStatus('error', false, 'Muse request failed. Check the browser window before retrying.');
        }
        this.onLog('Muse request failed: ' + message);
        throw error;
      }
    });
  }

  shutdown() {
    this.shuttingDown = true;
    this.stopMonitoring();
    this.queue.close();
    const win = this.win;
    this.win = null;
    this.adapter = null;
    if (win && !win.isDestroyed()) win.destroy();
  }
}

module.exports = {
  MuseBrowserSession, PARTITION, MUSE_HOME, MONITOR_INTERVAL_MS,
  LOGIN_FLOW_WINDOW_MS, isAllowedNavigation
};
