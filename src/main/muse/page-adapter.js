class PageAdapter {
  constructor(getWindow) { this.getWindow = getWindow; }
  async evaluate(fn, ...args) {
    const win = this.getWindow();
    if (!win || win.isDestroyed()) throw new Error('Muse browser is not available.');
    return win.webContents.executeJavaScript(`(${fn.toString()})(...${JSON.stringify(args)})`);
  }
  async inspect() {
    return this.evaluate(() => {
      const text = (document.body?.innerText || '').slice(0, 12000).toLowerCase();
      const loggedIn = !!document.querySelector('textarea, [contenteditable="true"], [data-testid*="composer"]') ||
        /sign out|log out|my account/.test(text);
      return { loggedIn, message: loggedIn ? 'Muse page appears signed in.' : 'Muse sign-in is required.' };
    });
  }
  async send(message) {
    return this.evaluate((value) => {
      const editor = document.querySelector('textarea, [contenteditable="true"], [data-testid*="composer"]');
      if (!editor) throw new Error('Could not find the Muse message composer. Page selectors may need updating.');
      editor.focus();
      if (editor.tagName === 'TEXTAREA' || editor.tagName === 'INPUT') {
        const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(editor), 'value')?.set;
        setter ? setter.call(editor, value) : editor.value = value;
        editor.dispatchEvent(new Event('input', { bubbles: true }));
      } else {
        editor.textContent = value;
        editor.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      }
      const button = [...document.querySelectorAll('button')].find(b => /send/i.test((b.getAttribute('aria-label') || '') + ' ' + (b.innerText || '')));
      if (button && !button.disabled) { button.click(); return { ok: true, method: 'send-button' }; }
      editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true }));
      return { ok: true, method: 'enter-key', warning: 'Submission could not be independently confirmed.' };
    }, message);
  }
}
module.exports = { PageAdapter };
