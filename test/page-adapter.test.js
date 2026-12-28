'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PageAdapter, isMuseUrl, isAllowedNavigation, validateScreenshot } = require('../src/main/muse/page-adapter');

test('Muse URL allowlist accepts supported HTTPS origins only', () => {
  assert.equal(isMuseUrl('https://muse.ai'), true);
  assert.equal(isMuseUrl('https://www.muse.ai/chat'), true);
  assert.equal(isMuseUrl('https://production.museai.com'), true);
  assert.equal(isMuseUrl('https://app.preview.museai.com'), true);
  assert.equal(isMuseUrl('https://muse.ai.attacker.example'), false);
  assert.equal(isMuseUrl('http://muse.ai'), false);
  assert.equal(isMuseUrl('file:///tmp/muse.html'), false);
  assert.equal(isMuseUrl('not a URL'), false);
});

test('external HTTPS navigation is allowed only during explicit sign-in', () => {
  assert.equal(isAllowedNavigation('https://muse.ai', false), true);
  assert.equal(isAllowedNavigation('https://accounts.google.com', false), false);
  assert.equal(isAllowedNavigation('https://accounts.google.com', true), true);
  assert.equal(isAllowedNavigation('http://accounts.google.com', true), false);
  assert.equal(isAllowedNavigation('javascript:alert(1)', true), false);
});

test('PageAdapter serializes arguments before executing page code', async () => {
  let captured = '';
  const fakeWindow = {
    isDestroyed: () => false,
    webContents: {
      isDestroyed: () => false,
      executeJavaScript: async (source) => { captured = source; return 'ok'; }
    }
  };
  const adapter = new PageAdapter(() => fakeWindow);
  const payload = 'quote " and newline\\n plus <script>';
  assert.equal(await adapter.evaluate((value) => value, payload), 'ok');
  assert.match(captured, /quote/);
  assert.match(captured, /\\\\n/);
  assert.doesNotMatch(captured, /document\\.cookie/);
});

test('PageAdapter fails clearly if its browser window was destroyed', async () => {
  const adapter = new PageAdapter(() => ({ isDestroyed: () => true }));
  await assert.rejects(adapter.inspect(), /not available/);
});

test('PageAdapter validates requests and requires verified reply text', async () => {
  const adapter = new PageAdapter(() => null);
  await assert.rejects(adapter.send(''), /1 to 30,000/);
  await assert.rejects(adapter.send('x'.repeat(30001)), /1 to 30,000/);
  adapter.evaluate = async () => ({ ok: true, text: 'Muse response', receivedAt: '2026-12-28T00:00:00.000Z' });
  assert.equal((await adapter.send('Hello')).text, 'Muse response');
  adapter.evaluate = async () => ({ ok: true, accepted: true });
  await assert.rejects(adapter.send('Hello'), /verifiable text response/);
});

test('screenshot validation accepts PNG/JPEG data URLs and rejects arbitrary content', () => {
  const encoded = Buffer.from('frame').toString('base64');
  assert.equal(validateScreenshot('data:image/png;base64,' + encoded).startsWith('data:image/png'), true);
  assert.equal(validateScreenshot('data:image/jpeg;base64,' + encoded).startsWith('data:image/jpeg'), true);
  assert.equal(validateScreenshot(null), null);
  assert.throws(() => validateScreenshot('data:image/svg+xml;base64,AAAA'), /PNG or JPEG/);
  assert.throws(() => validateScreenshot('not-a-data-url'), /PNG or JPEG/);
});

test('PageAdapter forwards screenshot and cancellation metadata to the page adapter', async () => {
  const adapter = new PageAdapter(() => null);
  const image = 'data:image/png;base64,' + Buffer.from('screen').toString('base64');
  let args;
  adapter.evaluate = async (_fn, ...values) => {
    args = values;
    return { ok: true, text: 'Muse saw the screenshot.', receivedAt: '2026-12-28T00:00:00.000Z' };
  };
  const result = await adapter.send('Describe this screen', { image });
  assert.equal(result.text, 'Muse saw the screenshot.');
  assert.equal(args[0], 'Describe this screen');
  assert.equal(args[2], image);
  assert.match(args[3], /^[0-9a-f-]{36}$/);
});
