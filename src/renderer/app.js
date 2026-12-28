const $ = id => document.getElementById(id);
function render(s) { $('status').textContent = s.message || s.state; $('status').style.color = s.connected ? '#8de0b1' : '#d9bd83'; }
async function run(fn) { try { const result = await fn(); if (result?.state) render(result); return result; } catch (e) { $('feedback').textContent = e.message; throw e; } }
$('login').onclick = () => run(() => window.museApp.login());
$('reconnect').onclick = () => run(() => window.museApp.reconnect());
$('hide').onclick = () => run(() => window.museApp.hide());
$('pause').onclick = () => run(() => window.museApp.disconnect());
$('clear').onclick = async () => { if (confirm('Clear the saved Muse sign-in session from this PC?')) await run(() => window.museApp.clearSession()); };
$('send').onclick = async () => { const value = $('message').value.trim(); if (!value) return; $('feedback').textContent = 'Sending…'; try { const r = await window.museApp.send(value); $('feedback').textContent = r.warning || 'Submitted to Muse.'; } catch (e) { $('feedback').textContent = e.message; } };
window.museApp.onStatus(render);
window.museApp.onLog(items => { $('logs').textContent = items.map(x => x.time + '  ' + x.message).join('\n'); });
window.museApp.status().then(render).catch(e => $('status').textContent = e.message);
