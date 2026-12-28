'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  MuseDesktopClient,
  EXTENSION_ORIGIN
} = require('../src/main/muse/desktop-client');

const response = (body, status = 200) => ({
  ok: status >= 200 && status < 300,
  status,
  json: async () => body
});

test('automatically pairs with MuseDesktop and relays a task through the embedded Muse session', async (t) => {
  const calls = [];
  const replies = [];
  const sent = [];
  const image = 'data:image/jpeg;base64,/9j/2Q==';
  const fetchImpl = async (url, options) => {
    const parsed = new URL(url);
    calls.push({ path: parsed.pathname + parsed.search, options });
    if (parsed.pathname === '/pair/auto') return response({ ok: true, token: 'a'.repeat(64) });
    if (parsed.pathname === '/muse/heartbeat') return response({ ok: true });
    if (parsed.pathname === '/muse/queue') {
      return response({
        queueEpoch: 'desktop-process-1',
        messages: [{ id: 1, kind: 'chat', text: 'Open the requested app.', image }],
        cursor: 1,
        truncated: false
      });
    }
    if (parsed.pathname === '/muse/reply') {
      replies.push(JSON.parse(options.body));
      return response({ ok: true });
    }
    return response({ error: 'not_found' }, 404);
  };

  const session = {
    sendMessage: async (text, options) => {
      sent.push({ text, options });
      return { text: 'Verified result.' };
    }
  };
  const client = new MuseDesktopClient({ museSession: session, fetchImpl });
  t.after(() => client.stop());

  await client.tick();

  assert.equal(client.getStatus().ready, true);
  assert.equal(client.getStatus().port, 8766);
  assert.equal(calls[0].path, '/pair/auto');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.headers.origin, EXTENSION_ORIGIN);
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[1].path, '/muse/heartbeat');
  assert.equal(sent.length, 1);
  assert.equal(sent[0].text, 'Open the requested app.');
  assert.equal(sent[0].options.image, image);
  assert.ok(sent[0].options.signal instanceof AbortSignal);
  assert.deepEqual(replies, [{ id: 1, text: 'Verified result.' }]);
});

test('queue epoch changes reset the cursor and fetch pending tasks from the new session', async (t) => {
  const requested = [];
  const replies = [];
  const fetchImpl = async (url, options) => {
    const parsed = new URL(url);
    requested.push(parsed.pathname + parsed.search);
    if (parsed.pathname === '/muse/queue' && parsed.searchParams.get('since') === '41') {
      return response({ queueEpoch: 'new-desktop-process', messages: [], cursor: 41, truncated: false });
    }
    if (parsed.pathname === '/muse/queue' && parsed.searchParams.get('since') === '0') {
      return response({
        queueEpoch: 'new-desktop-process',
        messages: [{ id: 1, kind: 'chat', text: 'New process task.' }],
        cursor: 1,
        truncated: false
      });
    }
    if (parsed.pathname === '/muse/reply') {
      replies.push(JSON.parse(options.body));
      return response({ ok: true });
    }
    if (parsed.pathname === '/muse/heartbeat') return response({ ok: true });
    return response({ ok: true, token: 'b'.repeat(64) });
  };
  const sent = [];
  const client = new MuseDesktopClient({
    museSession: { sendMessage: async (text) => { sent.push(text); return { text: 'Done.' }; } },
    fetchImpl
  });
  client.token = 'b'.repeat(64);
  client.queueEpoch = 'old-desktop-process';
  client.cursor = 41;
  client.lastHeartbeatAt = Date.now();
  t.after(() => client.stop());

  await client.tick();

  assert.deepEqual(requested, ['/muse/queue?since=41', '/muse/queue?since=0', '/muse/reply']);
  assert.deepEqual(sent, ['New process task.']);
  assert.deepEqual(replies, [{ id: 1, text: 'Done.' }]);
  assert.equal(client.cursor, 1);
});

test('failed Muse responses are returned to MuseDesktop instead of leaving tasks stuck', async (t) => {
  let sentReply;
  const fetchImpl = async (url, options) => {
    const parsed = new URL(url);
    if (parsed.pathname === '/pair/auto') return response({ ok: true, token: 'c'.repeat(64) });
    if (parsed.pathname === '/muse/heartbeat') return response({ ok: true });
    if (parsed.pathname === '/muse/queue') {
      return response({
        queueEpoch: 'desktop-process-2',
        messages: [{ id: 9, kind: 'chat', text: 'A task that cannot run.' }],
        cursor: 9,
        truncated: false
      });
    }
    if (parsed.pathname === '/muse/reply') {
      sentReply = JSON.parse(options.body);
      return response({ ok: true });
    }
    return response({ error: 'not_found' }, 404);
  };
  const client = new MuseDesktopClient({
    museSession: { sendMessage: async () => { throw new Error('Muse is signed out.'); } },
    fetchImpl
  });
  t.after(() => client.stop());

  await client.tick();

  assert.equal(sentReply.id, 9);
  assert.match(sentReply.text, /Muse is signed out/);
  assert.equal(client.cursor, 9);
});

test('invalid pairing tokens are rejected and the client remains waiting', async (t) => {
  const client = new MuseDesktopClient({
    museSession: { sendMessage: async () => ({ text: 'unused' }) },
    fetchImpl: async () => response({ ok: true, token: 'not-a-token' })
  });
  t.after(() => client.stop());

  await client.tick();

  assert.equal(client.getStatus().ready, false);
  assert.equal(client.getStatus().state, 'waiting');
  assert.equal(client.token, null);
});
