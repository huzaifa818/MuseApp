'use strict';

const crypto = require('node:crypto');
const MAX_SCREENSHOT_BYTES = 8 * 1024 * 1024;

function validateScreenshot(image) {
  if (image == null) return null;
  if (typeof image !== 'string') throw new Error('Screenshot must be a PNG or JPEG data URL.');
  const match = image.match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/);
  if (!match) throw new Error('Screenshot must be a PNG or JPEG data URL.');
  const bytes = Buffer.from(match[2], 'base64');
  if (!bytes.length || bytes.length > MAX_SCREENSHOT_BYTES) throw new Error('Screenshot must be smaller than 8 MiB.');
  return image;
}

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

  async cancelRequest(requestId) {
    try {
      await this.evaluate((id) => {
        window.__museAppCancelledRequests ||= new Set();
        window.__museAppCancelledRequests.add(id);
        const visible = (element) => {
          if (!(element instanceof HTMLElement)) return false;
          const style = getComputedStyle(element), rect = element.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' &&
            Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
        };
        const stopButtons = [...document.querySelectorAll('button,[role="button"]')].filter((element) => {
          const label = [element.getAttribute('aria-label'), element.getAttribute('title'), element.innerText]
            .filter(Boolean).join(' ').toLowerCase();
          return visible(element) && /stop generating|stop response|stop generation/.test(label);
        });
        if (stopButtons.length === 1) stopButtons[0].click();
      }, requestId);
    } catch {
      // The browser may close while the request is being cancelled.
    }
  }

  async send(message, { timeoutMs = 150000, image = null, signal } = {}) {
    if (typeof message !== 'string' || !message.trim() || message.length > 30000)
      throw new Error('Message must contain 1 to 30,000 characters.');
    if (signal?.aborted) throw new Error('Cancelled');
    const screenshot = validateScreenshot(image);
    const requestId = crypto.randomUUID();
    const onAbort = () => { void this.cancelRequest(requestId); };
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const result = await this.evaluate(async (value, limitMs, imageData, id) => {
        const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const cancelled = () => Boolean(window.__museAppCancelledRequests?.has(id));
        const checkCancelled = () => {
          if (cancelled()) {
            window.__museAppCancelledRequests.delete(id);
            throw new Error('Cancelled');
          }
        };
        const visible = (element) => {
          if (!(element instanceof HTMLElement)) return false;
          const style = getComputedStyle(element), rect = element.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' &&
            Number(style.opacity) !== 0 && rect.width > 0 && rect.height > 0;
        };
        const hint = (element) => [
          element.getAttribute('aria-label'), element.getAttribute('placeholder'),
          element.getAttribute('data-placeholder'), element.getAttribute('name'),
          element.id, element.getAttribute('data-testid'), element.getAttribute('title')
        ].filter(Boolean).join(' ').toLowerCase();
        const composer = () => {
          const fields = [...document.querySelectorAll(
            'textarea,[contenteditable="true"],[role="textbox"],input[type="text"]'
          )].filter((element) => visible(element) && !element.disabled && !element.readOnly &&
            !/search|email|password|verification|one.time.code|\bcode\b/.test(hint(element)));
          const ranked = fields.map((element) => {
            let score = /message|ask|chat|prompt|reply/.test(hint(element)) ? 20 : 0;
            if (element.matches('textarea')) score += 5;
            if (element.isContentEditable) score += 4;
            if (element.closest('form')) score += 3;
            if (element.getAttribute('role') === 'textbox') score += 1;
            return { element, score };
          }).sort((a, b) => b.score - a.score);
          if (!ranked.length) throw new Error(
            /sign in|log in|continue with/i.test(document.body?.innerText || '')
              ? 'Muse is signed out. Sign in inside MuseApp, then retry.'
              : 'Muse chat input was not found. Open a new Muse chat and retry.'
          );
          if (ranked[0].score < 5 || (ranked[1] && ranked[0].score === ranked[1].score))
            throw new Error('Muse chat input could not be identified safely. No message was sent.');
          return ranked[0].element;
        };

        checkCancelled();
        if (imageData) {
          const imageInputs = [...document.querySelectorAll('input[type="file"]')].filter((element) => {
            const accept = String(element.accept || '').toLowerCase();
            return !element.disabled && (accept.includes('image') || /\.png|\.jpe?g/.test(accept));
          });
          if (imageInputs.length !== 1)
            throw new Error('Muse screenshot upload control could not be identified safely. No message was sent.');
          const match = imageData.match(/^data:image\/(png|jpeg);base64,([A-Za-z0-9+/]+={0,2})$/);
          if (!match) throw new Error('Screenshot must be a PNG or JPEG data URL.');
          const binary = atob(match[2]);
          if (!binary.length || binary.length > 8 * 1024 * 1024)
            throw new Error('Screenshot must be smaller than 8 MiB.');
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          const mime = match[1] === 'png' ? 'image/png' : 'image/jpeg';
          const extension = match[1] === 'png' ? 'png' : 'jpg';
          const file = new File([bytes], 'muse-desktop-screen.' + extension, { type: mime });
          const transfer = new DataTransfer();
          transfer.items.add(file);
          imageInputs[0].files = transfer.files;
          imageInputs[0].dispatchEvent(new Event('input', { bubbles: true }));
          imageInputs[0].dispatchEvent(new Event('change', { bubbles: true }));
          await wait(900);
          checkCancelled();
          if (imageInputs[0].files?.length !== 1)
            throw new Error('Muse did not accept the screenshot attachment. No message was sent.');
        }

        const input = composer();
        const textOf = (element) => ('value' in element
          ? element.value : element.innerText || element.textContent || '').trim();
        const selectors = [
          '[data-message-author-role="assistant"]', '[data-role="assistant"]',
          '[data-author="assistant"]', '[data-testid*="assistant-message"]',
          '[data-testid*="assistantMessage"]', '[data-testid*="message-assistant"]',
          '[data-testid*="response-message"]', '[class*="assistant-message"]',
          '[class*="assistantMessage"]'
        ];
        const messages = () => {
          const found = new Set();
          for (const selector of selectors)
            for (const element of document.querySelectorAll(selector))
              if (visible(element)) found.add(element);
          return [...found].map((element) => ({ element, text: textOf(element) }))
            .filter((item) => item.text)
            .sort((a, b) => {
              const relation = a.element.compareDocumentPosition(b.element);
              return relation & Node.DOCUMENT_POSITION_FOLLOWING ? -1 :
                relation & Node.DOCUMENT_POSITION_PRECEDING ? 1 : 0;
            });
        };
        const busy = () => Boolean(document.querySelector(
          '[aria-busy="true"],[data-loading="true"],[data-testid*="stop-generating"],button[aria-label*="Stop"]'
        ));
        const before = messages();
        const beforeElements = new Set(before.map((item) => item.element));
        const beforeText = new Map(before.map((item) => [item.element, item.text]));

        checkCancelled();
        input.focus();
        if (input.isContentEditable) {
          const selection = getSelection(), range = document.createRange();
          range.selectNodeContents(input);
          selection.removeAllRanges();
          selection.addRange(range);
          if (!document.execCommand('insertText', false, value)) input.textContent = value;
          input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
        } else {
          const prototype = input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype :
            input instanceof HTMLInputElement ? HTMLInputElement.prototype : Object.getPrototypeOf(input);
          const setter = Object.getOwnPropertyDescriptor(prototype, 'value')?.set;
          if (setter) setter.call(input, value);
          else input.value = value;
          input.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: value }));
          input.dispatchEvent(new Event('change', { bubbles: true }));
        }
        checkCancelled();

        const form = input.closest('form'), scope = form || document;
        const buttons = [...scope.querySelectorAll('button,[role="button"]')].filter(visible);
        const rankedButtons = buttons.map((button) => {
          const label = (hint(button) + ' ' + (button.innerText || '')).toLowerCase();
          let score = /send|submit|message/.test(label) ? 20 : 0;
          if (button.type === 'submit') score += 10;
          if (/voice|microphone|audio|attach|upload|file/.test(label)) score = -100;
          return { button, score };
        }).filter((item) => item.score > 0).sort((a, b) => b.score - a.score);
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
          checkCancelled();
          await wait(400);
          if (busy()) {
            sawBusy = true;
            candidate = '';
            stableSince = 0;
            continue;
          }
          const changed = messages().filter((item) =>
            !beforeElements.has(item.element) || item.text !== beforeText.get(item.element)
          );
          const latest = changed.at(-1)?.text || '';
          if (latest && latest !== value) {
            if (latest !== candidate) {
              candidate = latest;
              stableSince = Date.now();
            } else if (Date.now() - stableSince >= (sawBusy ? 1500 : 3500) &&
              Date.now() - start >= 1800) {
              return { ok: true, text: latest.slice(0, 100000), receivedAt: new Date().toISOString() };
            }
          }
        }
        checkCancelled();
        throw new Error(candidate
          ? 'Muse response did not finish before the timeout. Check the Muse window before retrying.'
          : 'No new Muse reply was detected. The page may have changed; the message was not repeated.');
      }, message, timeoutMs, screenshot, requestId);
      if (!result || result.ok !== true || typeof result.text !== 'string')
        throw new Error('Muse did not return a verifiable text response.');
      return result;
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }
}

module.exports = { PageAdapter, isMuseUrl, isHttpsUrl, isAllowedNavigation, MUSE_HOSTS, validateScreenshot, MAX_SCREENSHOT_BYTES };
