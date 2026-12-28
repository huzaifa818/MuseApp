'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8');

test('package metadata is a pinned Windows desktop app', () => {
  const p = require('../package.json');
  assert.equal(p.name, 'museapp');
  assert.deepEqual(p.os, ['win32']);
  assert.equal(p.devDependencies.electron, '45.8.2');
  assert.ok(p.build.win.target.includes('nsis'));
  assert.ok(p.build.win.target.includes('portable'));
  assert.equal(p.build.nsis.artifactName, 'MuseApp-${version}-${arch}-Setup.${ext}');
  assert.equal(p.build.portable.artifactName, 'MuseApp-${version}-${arch}-Portable.${ext}');
  assert.match(p.scripts['build:win'], /--publish never/);
});

test('main renderer disables Node integration and enables isolation', () => {
  const source = read('src/main/index.js');
  assert.match(source, /nodeIntegration:\s*false/);
  assert.match(source, /contextIsolation:\s*true/);
  assert.match(source, /sandbox:\s*true/);
  assert.match(source, /assertTrustedRenderer/);
});

test('preload exposes only a narrow immutable API with unsubscribe support', () => {
  const source = read('src/preload/index.js');
  assert.match(source, /contextBridge\.exposeInMainWorld/);
  assert.match(source, /Object\.freeze/);
  assert.match(source, /removeListener/);
  assert.doesNotMatch(source, /child_process|shell\.openExternal/);
});

test('session uses a persistent isolated partition and guards popups', () => {
  const source = read('src/main/muse/browser-session.js');
  assert.match(source, /persist:museapp/);
  assert.match(source, /did-create-window/);
  assert.match(source, /childGuard/);
  assert.match(source, /contextIsolation:\s*true/);
  assert.match(source, /nodeIntegration:\s*false/);
});

test('sending a message does not show the hidden browser window', () => {
  const source = read('src/main/muse/browser-session.js');
  const method = source.slice(source.indexOf('async sendMessage'), source.indexOf('\n  shutdown()'));
  assert.doesNotMatch(method, /this\.show\(/);
  assert.match(method, /this\.adapter\.send\(text,\s*\{\s*image,\s*signal\s*\}\)/);
});

test('MuseApp uses the built-in localhost MuseDesktop client', () => {
  const source = read('src/main/muse/desktop-client.js');
  assert.match(source, /127\.0\.0\.1/);
  assert.match(source, /pair\/auto/);
  assert.match(source, /muse\/queue/);
  assert.match(source, /muse\/reply/);
  assert.match(source, /redirect:\s*'error'/);
});

test('page adapter never reads cookies or reports a send without a reply', () => {
  const source = read('src/main/muse/page-adapter.js');
  assert.doesNotMatch(source, /document\.cookie/);
  assert.match(source, /receivedAt/);
  assert.match(source, /No new Muse reply was detected/);
});

test('CI runs on pull requests and installs without a missing lockfile cache', () => {
  const source = read('.github/workflows/build-windows.yml');
  assert.match(source, /pull_request:/);
  assert.match(source, /npm install/);
  assert.doesNotMatch(source, /cache:\s*npm/);
});

test('main process uses the built-in MuseDesktop client and does not host a second bridge server', () => {
  const source = read('src/main/index.js');
  assert.match(source, /MuseDesktopClient/);
  assert.match(source, /new MuseDesktopClient/);
  assert.doesNotMatch(source, /MuseDesktopBridge/);
});
