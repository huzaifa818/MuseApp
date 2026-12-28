'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const http = require('node:http');
const path = require('node:path');

const PROTOCOL_VERSION = 1;
const MAX_BODY_BYTES = 14 * 1024 * 1024;
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const SHARED_DIR = 'MuseApp';
const SHARED_FILE = 'desktop-bridge.json';

function sharedConfigPath(appDataPath) {
  if (typeof appDataPath !== 'string' || !appDataPath.trim()) {
    throw new TypeError('A valid Windows AppData path is required.');
  }
  return path.join(appDataPath, SHARED_DIR, SHARED_FILE);
}

function isLoopback(address) {
  return address === '127.0.0.1' || address === '::1' || address === '::ffff:127.0.0.1';
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && left.length > 0 && crypto.timingSafeEqual(left, right);
}

function parseImage(image) {
  if (image == null) return null;
  if (typeof image !== 'string') throw Object.assign(new Error('Screenshot payload must be a data URL.'), { status: 400 });
  const match = image.match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw Object.assign(new Error('Screenshot must be a PNG or JPEG data URL.'), { status: 400 });
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) throw Object.assign(new Error('Screenshot exceeds the 8 MiB limit.'), { status: bytes.length > MAX_IMAGE_BYTES ? 413 : 400 });
  return image;
}

class MuseDesktopBridge {
  constructor({ appDataPath, museSession, onLog = () => {} }) {
    this.appDataPath = appDataPath;
    this.museSession = museSession;
    this.onLog = onLog;
    this.server = null;
    this.port = null;
    this.token = null;
    this.metadataPath = sharedConfigPath(appDataPath);
    this.started = false;
  }

  async start() {
    if (this.started && this.server?.listening) return this.getStatus();
    const server = http.createServer((req, res) => void this.handle(req, res));
    this.server = server;
    server.on('clientError', (_error, socket) => {
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
    });
    server.on('error', (error) => {
      this.onLog('MuseDesktop local bridge server error: ' + String(error.message).slice(0, 120));
    });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', () => {
        server.removeListener('error', reject);
        resolve();
      });
    });
    this.port = server.address().port;
    this.token = crypto.randomBytes(32).toString('base64url');

    await fs.mkdir(path.dirname(this.metadataPath), { recursive: true });
    const metadata = {
      protocol: PROTOCOL_VERSION,
      host: '127.0.0.1',
      port: this.port,
      token: this.token,
      pid: process.pid,
      startedAt: new Date().toISOString()
    };
    const tempPath = this.metadataPath + '.' + process.pid + '.tmp';
    await fs.writeFile(tempPath, JSON.stringify(metadata), { encoding: 'utf8', flag: 'w', mode: 0o600 });
    await fs.rm(this.metadataPath, { force: true });
    await fs.rename(tempPath, this.metadataPath);
    this.started = true;
    this.onLog('MuseDesktop local bridge is ready.');
    return this.getStatus();
  }

  getStatus() {
    return {
      state: this.started ? 'ready' : 'stopped',
      ready: this.started && Boolean(this.server?.listening),
      host: '127.0.0.1',
      port: this.port,
      protocol: PROTOCOL_VERSION
    };
  }

  authenticate(req) {
    if (!isLoopback(req.socket.remoteAddress)) return false;
    if (req.headers.origin) return false;
    const host = req.headers.host || '';
    if (host !== '127.0.0.1:' + this.port) return false;
    const authorization = req.headers.authorization || '';
    const match = authorization.match(/^Bearer ([A-Za-z0-9_-]{40,64})$/);
    return Boolean(match && safeEqual(match[1], this.token));
  }

  send(res, status, payload) {
    if (res.destroyed || res.writableEnded) return;
    const body = JSON.stringify(payload);
    res.writeHead(status, {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store, no-cache, must-revalidate',
      'pragma': 'no-cache',
      'x-content-type-options': 'nosniff',
      connection: 'close'
    });
    res.end(body);
  }

  async readJson(req) {
    const declared = Number(req.headers['content-length'] || 0);
    if (declared > MAX_BODY_BYTES) throw Object.assign(new Error('Request body is too large.'), { status: 413 });
    const chunks = [];
    let total = 0;
    for await (const chunk of req) {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) throw Object.assign(new Error('Request body is too large.'), { status: 413 });
      chunks.push(chunk);
    }
    try {
      return JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch {
      throw Object.assign(new Error('Request body must be valid JSON.'), { status: 400 });
    }
  }

  async handle(req, res) {
    if (req.method === 'GET' && req.url === '/v1/health') {
      if (!this.authenticate(req)) return this.send(res, 401, { ok: false, error: 'unauthorized' });
      return this.send(res, 200, { ok: true, service: 'MuseApp', protocol: PROTOCOL_VERSION });
    }

    if (req.method !== 'POST' || req.url !== '/v1/ask') {
      return this.send(res, 404, { ok: false, error: 'not_found' });
    }
    if (!this.authenticate(req)) return this.send(res, 401, { ok: false, error: 'unauthorized' });
    if (req.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
      return this.send(res, 415, { ok: false, error: 'content_type_must_be_json' });
    }

    const controller = new AbortController();
    req.once('aborted', () => controller.abort());
    res.once('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const body = await this.readJson(req);
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        return this.send(res, 400, { ok: false, error: 'invalid_request' });
      }
      if (typeof body.text !== 'string' || !body.text.trim() || body.text.length > 30000) {
        return this.send(res, 400, { ok: false, error: 'text_must_contain_1_to_30000_characters' });
      }
      const image = parseImage(body.image ?? null);
      const status = this.museSession.getStatus();
      if (!status.connected) {
        return this.send(res, 409, { ok: false, error: 'muse_session_not_ready', message: 'Sign in to Muse inside MuseApp first.' });
      }
      const result = await this.museSession.sendMessage(body.text, { image, signal: controller.signal });
      if (controller.signal.aborted || res.destroyed) return;
      this.send(res, 200, {
        ok: true,
        text: result.text,
        receivedAt: result.receivedAt
      });
    } catch (error) {
      if (controller.signal.aborted || res.destroyed) return;
      const status = Number.isInteger(error.status) ? error.status : 502;
      this.send(res, status, {
        ok: false,
        error: status === 502 ? 'muse_request_failed' : 'invalid_request',
        message: String(error.message || 'Muse request failed.').slice(0, 240)
      });
    }
  }

  async stop() {
    this.started = false;
    const server = this.server;
    this.server = null;
    if (server?.listening) {
      await new Promise((resolve) => server.close(() => resolve()));
    }
    try {
      const raw = await fs.readFile(this.metadataPath, 'utf8');
      const saved = JSON.parse(raw);
      if (saved.pid === process.pid && saved.token === this.token) await fs.unlink(this.metadataPath);
    } catch (error) {
      if (error.code !== 'ENOENT') this.onLog('Could not clean up the MuseDesktop bridge metadata.');
    }
    this.token = null;
    this.port = null;
  }
}

module.exports = {
  MuseDesktopBridge,
  sharedConfigPath,
  parseImage,
  isLoopback,
  safeEqual,
  PROTOCOL_VERSION,
  MAX_BODY_BYTES,
  MAX_IMAGE_BYTES
};
