'use strict';

const $ = (id) => document.getElementById(id);
let currentStatus = { connected: false, busy: false, state: 'starting' };
let unsubscribeStatus = null;
let unsubscribeLog = null;

function render(status) {
  if (!status || typeof status !== 'object') return;
  currentStatus = { ...currentStatus, ...status };
  $('status').textContent = currentStatus.message || currentStatus.state || 'Checking Muse…';
  $('status').dataset.state = currentStatus.connected
    ? (currentStatus.busy ? 'busy' : 'connected')
    : (currentStatus.state || 'offline');
  $('status-dot').dataset.state = $('status').dataset.state;
  $('login').textContent = currentStatus.connected ? 'Show Muse browser' : 'Sign in to Muse';
  $('pause').textContent = currentStatus.state === 'paused' ? 'Resume monitoring' : 'Pause monitoring';
  $('send').disabled = !currentStatus.connected || currentStatus.busy;
  $('send').textContent = currentStatus.busy ? 'Waiting for Muse…' : 'Send to Muse';
  $('browser-state').textContent = currentStatus.browserVisible ? 'Browser visible' : 'Browser hidden';
  const bridge = currentStatus.desktopBridge;
  $('desktop-bridge-state').textContent = bridge?.ready
    ? 'Ready · 127.0.0.1:' + bridge.port
    : (bridge?.message || 'Waiting for MuseDesktop…');
  $('connection-label').textContent = currentStatus.connected ? 'Connected' : 'Not connected';
}

function feedback(message, kind = 'info') {
  $('feedback').textContent = String(message || '');
  $('feedback').dataset.kind = kind;
}

async function run(action, successMessage) {
  try {
    const result = await action();
    if (result?.state) render(result);
    if (successMessage) feedback(successMessage, 'success');
    return result;
  } catch (error) {
    feedback(error?.message || 'The action failed. Try again.', 'error');
    return null;
  }
}

async function sendMessage() {
  const value = $('message').value.trim();
  if (!value) return feedback('Write a message first.', 'error');
  feedback('Waiting for a verified Muse reply…');
  const result = await run(() => window.museApp.send(value));
  if (!result) return;
  $('reply').textContent = result.text || '(Muse returned an empty reply.)';
  $('reply-panel').hidden = false;
  feedback('Muse replied successfully.', 'success');
  $('message').value = '';
}

$('login').addEventListener('click', () => run(() => window.museApp.login()));
$('reconnect').addEventListener('click', () => run(() => window.museApp.reconnect(), 'Connection check completed.'));
$('hide').addEventListener('click', () => run(() => window.museApp.hide(), 'Muse browser hidden.'));
$('pause').addEventListener('click', () => run(() => currentStatus.state === 'paused'
  ? window.museApp.reconnect() : window.museApp.disconnect()));
$('clear').addEventListener('click', () => {
  if (confirm('Clear the saved Muse sign-in session from this PC?'))
    run(() => window.museApp.clearSession(), 'Local Muse session cleared.');
});
$('send').addEventListener('click', sendMessage);
$('message').addEventListener('keydown', (event) => {
  if ((event.ctrlKey || event.metaKey) && event.key === 'Enter') sendMessage();
});
unsubscribeStatus = window.museApp.onStatus(render);
unsubscribeLog = window.museApp.onLog((items) => {
  $('logs').textContent = items.map((item) => item.time + '  ' + item.message).join('\n');
});
window.museApp.status().then(render).catch((error) => feedback(error.message, 'error'));
window.addEventListener('beforeunload', () => {
  unsubscribeStatus?.();
  unsubscribeLog?.();
});
