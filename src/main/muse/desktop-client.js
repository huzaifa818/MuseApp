'use strict';

const EXTENSION_ID = 'jnakhhjmpmoohbjgfccbccfoifnmbdjd';
const EXTENSION_ORIGIN = 'chrome-extension://' + EXTENSION_ID;
const DEFAULT_PORT = 8766;
const DEFAULT_POLL_INTERVAL_MS = 1500;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 30000;
const REQUEST_TIMEOUT_MS = 5000;

class MuseDesktopClient {
  constructor({
    museSession,
    port = Number(process.env.MUSEDESKTOP_PORT || DEFAULT_PORT),
    fetchImpl = globalThis.fetch,
    pollIntervalMs = DEFAULT_POLL_INTERVAL_MS,
    heartbeatIntervalMs = DEFAULT_HEARTBEAT_INTERVAL_MS,
    requestTimeoutMs = REQUEST_TIMEOUT_MS,
    onStatus = () => {},
    onLog = () => {}
  } = {}) {
    if (!museSession || typeof museSession.sendMessage !== 'function') {
      throw new TypeError('museSession.sendMessage is required.');
    }
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      throw new RangeError('MuseDesktop port must be between 1 and 65535.');
    }
    if (typeof fetchImpl !== 'function') throw new TypeError('A fetch implementation is required.');

    this.museSession = museSession;
    this.port = port;
    this.baseUrl = 'http://127.0.0.1:' + port;
    this.fetchImpl = fetchImpl;
    this.pollIntervalMs = pollIntervalMs;
    this.heartbeatIntervalMs = heartbeatIntervalMs;
    this.requestTimeoutMs = requestTimeoutMs;
    this.onStatus = onStatus;
    this.onLog = onLog;
    this.token = null;
    this.cursor = 0;
    this.queueEpoch = null;
    this.completed = new Map();
    this.lastHeartbeatAt = 0;
    this.running = false;
    this.closed = false;
    this.timer = null;
    this.ticking = false;
    this.activeController = null;
    this.status = {
      state: 'waiting',
      ready: false,
      connected: false,
      host: '127.0.0.1',
      port,
      message: 'Waiting for MuseDesktop to start.'
    };
  }

  getStatus() {
    return { ...this.status };
  }

  setStatus(state, ready, message) {
    const changed = this.status.state !== state || this.status.ready !== Boolean(ready) ||
      this.status.message !== message;
    this.status = {
      state,
      ready: Boolean(ready),
      connected: Boolean(ready),
      host: '127.0.0.1',
      port: this.port,
      message
    };
    if (changed) this.onStatus(this.getStatus());
  }

  async request(path, { method = 'GET', body } = {}) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), this.requestTimeoutMs);
    timeout.unref?.();
    const headers = { origin: EXTENSION_ORIGIN };
    const options = { method, headers, signal: controller.signal, redirect: 'error' };
    if (this.token) headers.authorization = 'Bearer ' + this.token;
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    try {
      const response = await this.fetchImpl(this.baseUrl + path, options);
      let payload = null;
      try {
        payload = await response.json();
      } catch {
        payload = null;
      }
      if (!response.ok) {
        const error = new Error(payload?.message || payload?.error || ('MuseDesktop returned HTTP ' + response.status + '.'));
        error.status = response.status;
        throw error;
      }
      return payload;
    } finally {
      clearTimeout(timeout);
    }
  }

  async pair() {
    const result = await this.request('/pair/auto', { method: 'POST', body: {} });
    if (!result?.ok || typeof result.token !== 'string' || !/^[a-f0-9]{64}$/i.test(result.token)) {
      throw new Error('MuseDesktop returned an invalid pairing response.');
    }
    this.token = result.token;
    this.cursor = 0;
    this.queueEpoch = null;
    this.completed.clear();
    this.lastHeartbeatAt = 0;
    this.setStatus('connected', true, 'Connected to MuseDesktop. Waiting for a desktop task.');
    this.onLog('Connected to MuseDesktop through the built-in local integration.');
  }

  async heartbeat() {
    const result = await this.request('/muse/heartbeat');
    if (!result?.ok) throw new Error('MuseDesktop heartbeat was not accepted.');
    this.lastHeartbeatAt = Date.now();
  }

  async fetchQueue(since) {
    const result = await this.request('/muse/queue?since=' + encodeURIComponent(String(since)));
    if (!result || !Array.isArray(result.messages)) {
      throw new Error('MuseDesktop returned an invalid task queue.');
    }
    return result;
  }

  async sendReply(id, text) {
    return this.request('/muse/reply', {
      method: 'POST',
      body: { id, text: String(text).slice(0, 100000) }
    });
  }

  async processMessage(message) {
    const id = Number(message?.id);
    if (!Number.isSafeInteger(id) || id < 1) return false;

    let reply = this.completed.get(id);
    if (reply === undefined) {
      try {
        if (typeof message.text !== 'string' || !message.text.trim()) {
          throw new Error('MuseDesktop task did not contain a text prompt.');
        }
        const result = await this.museSession.sendMessage(message.text, {
          image: message.image ?? null,
          signal: this.activeController?.signal
        });
        if (this.activeController?.signal.aborted) return false;
        if (!result || typeof result.text !== 'string' || !result.text.trim()) {
          throw new Error('MuseApp did not receive a verified Muse reply.');
        }
        reply = result.text;
      } catch (error) {
        if (this.activeController?.signal.aborted || this.closed) return false;
        reply = 'MuseApp could not complete this request: ' +
          String(error?.message || error || 'Unknown Muse error.').slice(0, 500);
        this.onLog('MuseDesktop task failed: ' + String(error?.message || error).slice(0, 180));
      }
      this.completed.set(id, reply);
    }

    await this.sendReply(id, reply);
    this.completed.delete(id);
    this.cursor = Math.max(this.cursor, id);
    return true;
  }

  async tick() {
    if (this.closed || this.ticking) return;
    this.ticking = true;
    this.activeController = new AbortController();
    try {
      if (!this.token) await this.pair();
      if (this.closed || this.activeController.signal.aborted) return;

      if (Date.now() - this.lastHeartbeatAt >= this.heartbeatIntervalMs) {
        await this.heartbeat();
      }

      let queue = await this.fetchQueue(this.cursor);
      if (typeof queue.queueEpoch === 'string') {
        if (this.queueEpoch !== null && this.queueEpoch !== queue.queueEpoch) {
          this.cursor = 0;
          this.completed.clear();
          queue = await this.fetchQueue(0);
        }
        this.queueEpoch = queue.queueEpoch;
      }

      if (queue.truncated && Number.isSafeInteger(queue.oldestId) && queue.oldestId > 0) {
        this.cursor = Math.max(this.cursor, queue.oldestId - 1);
      }

      this.setStatus('connected', true, queue.messages.length
        ? 'MuseDesktop task received. Muse is working.'
        : 'Connected to MuseDesktop. Waiting for a desktop task.');

      const messages = [...queue.messages].sort((a, b) => Number(a.id) - Number(b.id));
      for (const message of messages) {
        if (this.closed || this.activeController.signal.aborted) return;
        if (message?.kind && message.kind !== 'chat') {
          const id = Number(message.id);
          if (Number.isSafeInteger(id) && id > 0) this.cursor = Math.max(this.cursor, id);
          continue;
        }
        await this.processMessage(message);
      }

      if (Number.isSafeInteger(queue.cursor) && queue.cursor >= 0) {
        this.cursor = Math.max(this.cursor, queue.cursor);
      }
      this.setStatus('connected', true, 'Connected to MuseDesktop. Waiting for a desktop task.');
    } catch (error) {
      if (this.closed) return;
      if (error?.status === 401 || error?.status === 403) {
        this.token = null;
        this.cursor = 0;
        this.queueEpoch = null;
        this.completed.clear();
      }
      const message = error?.name === 'AbortError'
        ? 'MuseDesktop connection timed out. Retrying automatically.'
        : 'Waiting for MuseDesktop at 127.0.0.1:' + this.port + '.';
      this.setStatus('waiting', false, message);
    } finally {
      this.activeController = null;
      this.ticking = false;
    }
  }

  schedule(delay = 0) {
    if (!this.running || this.closed || this.timer) return;
    this.timer = setTimeout(async () => {
      this.timer = null;
      await this.tick();
      this.schedule(this.pollIntervalMs);
    }, delay);
    this.timer.unref?.();
  }

  async start() {
    if (this.closed) throw new Error('MuseDesktop integration has been stopped.');
    if (this.running) return this.getStatus();
    this.running = true;
    this.setStatus('waiting', false, 'Waiting for MuseDesktop to start.');
    this.schedule(0);
    return this.getStatus();
  }

  async stop() {
    this.closed = true;
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.activeController?.abort();
    this.token = null;
    this.completed.clear();
    this.setStatus('stopped', false, 'MuseDesktop integration stopped.');
  }
}

module.exports = {
  MuseDesktopClient,
  EXTENSION_ID,
  EXTENSION_ORIGIN,
  DEFAULT_PORT,
  DEFAULT_POLL_INTERVAL_MS,
  DEFAULT_HEARTBEAT_INTERVAL_MS
};
