'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  MuseDesktopBridge,
  sharedConfigPath,
  parseImage,
  isLoopback,
  PROTOCOL_VERSION
} = require('../src/main/muse/desktop-bridge');

async function createBridge(t, session = {
  getStatus: () => ({ connected: true }),
  sendMessage: async (text) => ({ text: 'reply:' + text, receivedAt: new Date().toISOString() })
}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'museapp-bridge-'));
  const appDataPath = path.join(root, 'Roaming');
  const bridge = new MuseDesktopBridge({ appDataPath, museSession: session });
  await bridge.start();
  const metadata = JSON.parse(await fs.readFile(sharedConfigPath(appDataPath), 'utf8'));
  const base = 'http://127.0.0.1:' + metadata.port;
  const headers = { authorization: 'Bearer ' + metadata.token };
  t.after(async () => {
    await bridge.stop();
    await fs.rm(root, { recursive: true, force: true });
  });
  return { bridge, metadata, base, headers, session };
}

test('shared bridge metadata exposes only loopback address and protocol version', async (t) => {
  const { bridge, metadata, base } = await createBridge(t);
  assert.equal(metadata.protocol, PROTOCOL_VERSION);
  assert.equal(metadata.host, '127.0.0.1');
  assert.ok(metadata.port > 0 && metadata.port < 65536);
  assert.match(metadata.token, /^[A-Za-z0-9_-]{40,}$/);
  assert.equal(bridge.getStatus().ready, true);
  assert.match(base, /^http:\/\/127\.0\.0\.1:/);
});

test('bridge rejects requests without the bearer token or from browser origins', async (t) => {
  const { base, headers } = await createBridge(t);
  assert.equal((await fetch(base + '/v1/health')).status, 401);
  assert.equal((await fetch(base + '/v1/health', {
    headers: { ...headers, origin: 'https://evil.example' }
  })).status, 401);
  assert.equal((await fetch(base + '/v1/health', {
    headers: { authorization: 'Bearer ' + 'x'.repeat(43) }
  })).status, 401);
});

test('authenticated health endpoint reports the MuseApp bridge version', async (t) => {
  const { base, headers } = await createBridge(t);
  const response = await fetch(base + '/v1/health', { headers });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { ok: true, service: 'MuseApp', protocol: PROTOCOL_VERSION });
});

test('desktop requests return a verified reply and forward the approved screenshot', async (t) => {
  const image = 'data:image/png;base64,' + Buffer.from('screen-frame').toString('base64');
  let captured;
  const session = {
    getStatus: () => ({ connected: true }),
    sendMessage: async (text, options) => {
      captured = { text, options };
      return { text: 'Muse response verified.', receivedAt: '2026-12-28T12:00:00.000Z' };
    }
  };
  const { base, headers } = await createBridge(t, session);
  const response = await fetch(base + '/v1/ask', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Use this screen to complete the task.', image })
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.equal(body.text, 'Muse response verified.');
  assert.equal(captured.text, 'Use this screen to complete the task.');
  assert.equal(captured.options.image, image);
  assert.ok(captured.options.signal instanceof AbortSignal);
});

test('bridge refuses work while the Muse browser session is signed out', async (t) => {
  const session = { getStatus: () => ({ connected: false }), sendMessage: async () => assert.fail('must not send') };
  const { base, headers } = await createBridge(t, session);
  const response = await fetch(base + '/v1/ask', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Do this' })
  });
  assert.equal(response.status, 409);
  assert.equal((await response.json()).error, 'muse_session_not_ready');
});

test('bridge validates input size, content type and screenshot format before sending', async (t) => {
  const { base, headers } = await createBridge(t);
  assert.equal((await fetch(base + '/v1/ask', {
    method: 'POST', headers, body: 'hello'
  })).status, 415);
  assert.equal((await fetch(base + '/v1/ask', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: '{'
  })).status, 400);
  assert.equal((await fetch(base + '/v1/ask', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ text: 'Do this', image: 'data:image/svg+xml;base64,PHN2Zz4=' })
  })).status, 400);
  assert.equal((await fetch(base + '/v1/ask', {
    method: 'POST',
    headers: { ...headers, 'content-type': 'application/json' },
    body: JSON.stringify({ text: '  ' })
  })).status, 400);
});

test('bridge stops and removes only its own discovery file', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'museapp-bridge-stop-'));
  const appDataPath = path.join(root, 'Roaming');
  const bridge = new MuseDesktopBridge({
    appDataPath,
    museSession: { getStatus: () => ({ connected: false }) }
  });
  await bridge.start();
  const metadataPath = sharedConfigPath(appDataPath);
  assert.ok(await fs.stat(metadataPath));
  await bridge.stop();
  await assert.rejects(fs.stat(metadataPath), { code: 'ENOENT' });
  await fs.rm(root, { recursive: true, force: true });
  t.after(() => bridge.stop());
});

test('image and loopback validation helpers reject unsafe inputs', () => {
  assert.equal(parseImage(null), null);
  assert.equal(parseImage('data:image/jpeg;base64,' + Buffer.from('abc').toString('base64')).startsWith('data:image/jpeg'), true);
  assert.throws(() => parseImage('data:image/svg+xml;base64,AAAA'), /PNG or JPEG/);
  assert.throws(() => parseImage('not-a-data-url'), /PNG or JPEG/);
  assert.equal(isLoopback('127.0.0.1'), true);
  assert.equal(isLoopback('::1'), true);
  assert.equal(isLoopback('::ffff:127.0.0.1'), true);
  assert.equal(isLoopback('192.168.1.20'), false);
});
