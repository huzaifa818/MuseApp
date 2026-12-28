'use strict';

const MUSE_HOSTS = new Set(['muse.ai', 'www.muse.ai', 'production.museai.com']);

function isHttpsUrl(value) {
  try { return new URL(value).protocol === 'https:'; } catch { return false; }
}
function isMuseUrl(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    return MUSE_HOSTS.has(url.hostname) ||
      url.hostname.endsWith('.preview.museai.com') ||
      url.hostname.endsWith('.preview.muse.ai');
  } catch { return false; }
}
function isAllowedNavigation(value, loginFlowActive = false) {
  return isMuseUrl(value) || (loginFlowActive && isHttpsUrl(value));
}

class PageAdapter {
  constructor(getWindow) {
    if (typeof getWindow !== 'function') throw new TypeError('getWindow must be a function.');
    this.getWindow = getWindow;
  }

  async evaluate(fn, ...args) {
    const win = this.getWindow();
    if (!win || win.isDestroyed() || win.webContents.isDestroyed())
      throw new Error('Muse browser is not available. Reconnect and try again.');
    const payload = JSON.stringify(args);
    return win.webContents.executeJavaScript('(' + fn.toString() + ')(...' + payload + ')', false);
  }

  async inspect() {
    return this.evaluate(() => {
      const visible = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' &&
          Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
      };
      const hint = (el) => [
        el.getAttribute('aria-label'), el.getAttribute('placeholder'),
        el.getAttribute('data-placeholder'), el.getAttribute('name'),
        el.id, el.getAttribute('data-testid'), el.getAttribute('title')
      ].filter(Boolean).join(' ').toLowerCase();
      const candidates = [...document.querySelectorAll(
        'textarea,[contenteditable="true"],[role="textbox"],input[type="text"]'
      )].filter((el) => visible(el) && !el.disabled && !el.readOnly &&
        !/search|email|password|verification|one.time.code|\bcode\b/.test(hint(el)));
      const ranked = candidates.map((el) => {
        let score = 0;
        if (/message|ask|chat|prompt|reply/.test(hint(el))) score += 20;
        if (el.matches('textarea')) score += 5;
        if (el.isContentEditable) score += 4;
        if (el.closest('form')) score += 3;
        if (el.getAttribute('role') === 'textbox') score += 1;
        return score;
      }).sort((a, b) => b - a);
      const loginVisible = /sign in|log in|continue with|create account/i.test(document.body?.innerText || '');
      const loggedIn = ranked.length > 0 && ranked[0] >= 5 &&
        (ranked.length === 1 || ranked[0] > ranked[1]);
      const ambiguous = ranked.length > 1 && ranked[0] === ranked[1];
      return {
        loggedIn, ambiguous, loginVisible,
        message: loggedIn ? 'Muse session is ready.' :
          loginVisible ? 'Sign in to Muse inside this window.' :
          ambiguous ? 'Multiple possible message inputs were found. Open a new chat and retry.' :
          'Muse chat input is not available yet.'
      };
    });
  }

  async send(message, { timeoutMs = 150000 } = {}) {
    if (typeof message !== 'string' || !message.trim() || message.length > 30000)
      throw new Error('Message must contain 1 to 30,000 characters.');
    const result = await this.evaluate(async (value, limitMs) => {
      const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
      const visible = (el) => {
        if (!(el instanceof HTMLElement)) return false;
        const s = getComputedStyle(el), r = el.getBoundingClientRect();
        return s.display !== 'none' && s.visibility !== 'hidden' &&
          Number(s.opacity) !== 0 && r.width > 0 && r.height > 0;
      };
      const hint = (el) => [
        el.getAttribute('aria-label'), el.getAttribute('placeholder'),
        el.getAttribute('data-placeholder'), el.getAttribute('name'),
        el.id, el.getAttribute('data-testid'), el.getAttribute('title')
      ].filter(Boolean).join(' ').toLowerCase();
      const fields = [...document.querySelectorAll(
        'textarea,[contenteditable="true"],[role="textbox"],input[type="text"]'
      )].filter((el) => visible(el) && !el.disabled && !el.readOnly &&
        !/search|email|password|verification|one.time.code|\bcode\b/.test(hint(el)));
      const ranked = fields.map((el) => {
        let score = /message|ask|chat|prompt|reply/.test(hint(el)) ? 20 : 0;
        if (el.matches('textarea')) score += 5;
        if (el.isContentEditable) score += 4;
        if (el.closest('form')) score += 3;
        if (el.getAttribute('role') === 'textbox') score += 1;
        return { el, score };
      }).sort((a, b) => b.score - a.score);
      if (!ranked.length) throw new Error(/sign in|log in|continue with/i.test(document.body?.innerText || '')
        ? 'Muse is signed out. Sign in inside MuseApp, then retry.'
        : 'Muse chat input was not found. Open a new chat and retry.');
      if (ranked[0].score < 5 || (ranked[1] && ranked[0].score === ranked[1].score))
        throw new Error('Muse chat input could not be identified safely. No message was sent.');

      const input = ranked[0].el;
      const getText = (el) => ('value' in el ? el.value : el.innerText || el.textContent || '').trim();
      const selectors = [
        '[data-message-author-role="assistant"]','[data-role="assistant"]',
        '[data-author="assistant"]','[data-testid*="assistant-message"]',
        '[data-testid*="assistantMessage"]','[data-testid*="message-assistant"]',
        '[data-testid*="response-message"]','[class*="assistant-message"]',
        '[class*="assistantMessage"]'
      ];
      const messages = () => {
        const found = new Set();
        for (const selector of selectors)
          for (const el of document.querySelectorAll(selector))
            if (visible(el)) found.add(el);
        return [...found].map((el) => ({ el, text: getText(el) })).filter((x) => x.text)
          .sort((a, b) => {
            const p = a.el.compareDocumentPosition(b.el);
            return p & Node.DOCUMENT_POSITION_FOLLOWING ? -1 :
              p & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
          });
      };
      const busy = () => Boolean(document.querySelector(
        '[aria-busy="true"],[data-loading="true"],[data-testid*="stop-generating"],button[aria-label*="Stop"]'
      ));
      const before = messages();
      const beforeEls = new Set(before.map((x) => x.el));
      const beforeText = new Map(before.map((x) => [x.el, x.text]));
      input.focus();
      if (input.isContentEditable) {
        const selection = getSelection(), range = document.createRange();
        range.selectNodeContents(input); selection.removeAllRanges(); selection.addRange(range);
        if (!document.execCommand('insertText', false, value)) input.textContent = value;
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
      } else {
        const proto = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype :
          input instanceof HTMLInputElement ? HTMLInputElement.prototype : Object.getPrototypeOf(input);
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(input, value); else input.value = value;
        input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const form = input.closest('form'), scope = form || document;
      const buttons = [...scope.querySelectorAll('button,[role="button"]')].filter(visible);
      const rankedButtons = buttons.map((button) => {
        const label = (hint(button) + ' ' + (button.innerText || '')).toLowerCase();
        let score = /send|submit|message/.test(label) ? 20 : 0;
        if (button.type === 'submit') score += 10;
        if (/voice|microphone|audio|attach|upload|file/.test(label)) score = -100;
        return { button, score };
      }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score);
      const sendButton = rankedButtons.length &&
        (!rankedButtons[1] || rankedButtons[0].score > rankedButtons[1].score)
        ? rankedButtons[0].button : form?.querySelector('button[type="submit"]');
      if (sendButton && visible(sendButton)) {
        if (sendButton.disabled) throw new Error('Muse send button is disabled. Wait for the current response to finish.');
        sendButton.click();
      } else {
        input.dispatchEvent(new KeyboardEvent('keydown', {
          key: 'Enter', code: 'Enter', bubbles: true, cancelable: true
        }));
        input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', bubbles: true }));
      }

      const start = Date.now(), timeout = Math.max(10000, Math.min(Number(limitMs) || 150000, 180000));
      let candidate = '', stableSince = 0, sawBusy = false;
      while (Date.now() - start < timeout) {
        await wait(400);
        if (busy()) { sawBusy = true; candidate = ''; stableSince = 0; continue; }
        const changed = messages().filter((x) => !beforeEls.has(x.el) || x.text !== beforeText.get(x.el));
        const latest = changed.at(-1)?.text || '';
        if (latest && latest !== value) {
          if (latest !== candidate) { candidate = latest; stableSince = Date.now(); }
          else if (Date.now() - stableSince >= (sawBusy ? 1500 : 3500) && Date.now() - start >= 1800) {
            return { ok: true, text: latest.slice(0, 100000), receivedAt: new Date().toISOString() };
          }
        }
      }
      throw new Error(candidate
        ? 'Muse response did not finish before the timeout. Check the Muse window before retrying.'
        : 'No new Muse reply was detected. The page may have changed; the message was not repeated.');
    }, message, timeoutMs);
    if (!result || result.ok !== true || typeof result.text !== 'string')
      throw new Error('Muse did not return a verifiable text response.');
    return result;
  }
}

module.exports = { PageAdapter, isMuseUrl, isHttpsUrl, isAllowedNavigation, MUSE_HOSTS };
