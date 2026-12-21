// Page actions — a fixed vocabulary of interactions run between page load and
// capture: click, hover, fill, press, scrollTo, wait, waitForSelector,
// clearStorage, reload.
//
// This is NOT JavaScript injection and is not gated by --allow-js. A caller
// supplies data (a selector, a piece of visible text, a key name, a number);
// every step maps to one fixed Puppeteer call. No caller-supplied string is
// ever evaluated as code in the page, so the worst an action list can do is
// what a visitor with a mouse and keyboard could do.
import { CONFIG, log } from './config.js';

export const ACTION_TYPES = [
  'click', 'hover', 'fill', 'press', 'scrollTo',
  'wait', 'waitForSelector', 'clearStorage', 'reload',
];

// Named keys accepted by `press`, besides any single printable ASCII character.
export const KEY_NAMES = [
  'Enter', 'Space', 'Tab', 'Escape', 'Backspace', 'Delete',
  'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
  'Home', 'End', 'PageUp', 'PageDown',
];

// What `click`/`hover` search when only `text` is given.
const CLICKABLE = [
  'button', 'a', 'summary', 'label',
  'input[type="submit"]', 'input[type="button"]',
  '[role="button"]', '[role="tab"]', '[role="menuitem"]', '[role="link"]',
].join(', ');

// Fields each action type accepts. Anything else is rejected, so a typo
// ("selecter") fails loudly instead of being ignored.
const FIELDS = {
  click:           ['selector', 'text', 'timeout'],
  hover:           ['selector', 'text', 'timeout'],
  fill:            ['selector', 'value', 'timeout'],
  press:           ['key'],
  scrollTo:        ['selector', 'text', 'timeout'],
  wait:            ['ms'],
  waitForSelector: ['selector', 'text', 'timeout', 'hidden'],
  clearStorage:    [],
  reload:          [],
};

// Errors whose message is written here and safe to return to the caller.
class ActionError extends Error {}

function fail(index, type, message) {
  return new ActionError(`Action ${index + 1} (${type}): ${message}`);
}

// Plain CSS only. Selectors are handed to document.querySelectorAll (never to
// Puppeteer's selector engine), so its extensions would not work anyway; they
// are refused up front so the caller gets a clear message. Puppeteer accepts
// both "name/" and "name=" prefixes for its query handlers.
// True for a selector that uses one of Puppeteer's own extensions.
export function usesSelectorExtension(selector) {
  return /::-p-|>>>|^\s*(xpath|pierce|text|aria)\s*[=/]/i.test(selector);
}

function checkSelector(selector, index, type) {
  if (typeof selector !== 'string' || selector.trim() === '') {
    throw fail(index, type, 'selector must be a non-empty string');
  }
  if (selector.length > CONFIG.SELECTOR_MAX_LENGTH) {
    throw fail(index, type, 'selector too long');
  }
  if (usesSelectorExtension(selector)) {
    throw fail(index, type, 'only plain CSS selectors are allowed');
  }
}

function checkInt(value, min, max, name, index, type) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw fail(index, type, `${name} must be an integer from ${min} to ${max}`);
  }
}

// Validates an action list and returns a normalized copy (defaults filled
// in). Throws on anything it does not recognize. Pure — no browser needed.
export function validateActions(actions) {
  if (!Array.isArray(actions)) throw new ActionError('actions must be an array');
  if (actions.length > CONFIG.MAX_ACTIONS) {
    throw new ActionError(`Too many actions (max ${CONFIG.MAX_ACTIONS})`);
  }

  return actions.map((raw, i) => {
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new ActionError(`Action ${i + 1}: must be an object`);
    }
    const { type } = raw;
    if (!ACTION_TYPES.includes(type)) {
      throw new ActionError(`Action ${i + 1}: unknown type (valid: ${ACTION_TYPES.join(', ')})`);
    }
    // Undefined fields are treated as absent (schema layers may add them).
    const action = { type };
    for (const [key, value] of Object.entries(raw)) {
      if (key === 'type' || value === undefined) continue;
      if (!FIELDS[type].includes(key)) {
        throw fail(i, type, `unexpected field "${String(key).slice(0, 40)}"`);
      }
      action[key] = value;
    }

    const takesTarget = ['click', 'hover', 'scrollTo', 'waitForSelector'].includes(type);
    if (takesTarget) {
      if (action.selector === undefined && action.text === undefined) {
        throw fail(i, type, 'needs a selector, text, or both');
      }
      if (action.selector !== undefined) checkSelector(action.selector, i, type);
      else action.selector = type === 'waitForSelector' ? '*' : CLICKABLE;
    }
    if (action.text !== undefined) {
      if (typeof action.text !== 'string' || action.text.trim() === '') {
        throw fail(i, type, 'text must be a non-empty string');
      }
      if (action.text.length > CONFIG.ACTION_TEXT_MAX_LENGTH) throw fail(i, type, 'text too long');
    }
    if (FIELDS[type].includes('timeout')) {
      if (action.timeout === undefined) action.timeout = CONFIG.SELECTOR_TIMEOUT_DEFAULT;
      checkInt(action.timeout, 0, CONFIG.SELECTOR_TIMEOUT_MAX, 'timeout', i, type);
    }

    if (type === 'fill') {
      checkSelector(action.selector, i, type);
      if (typeof action.value !== 'string') throw fail(i, type, 'value must be a string');
      if (action.value.length > CONFIG.ACTION_VALUE_MAX_LENGTH) throw fail(i, type, 'value too long');
    }
    if (type === 'press') {
      const ok = typeof action.key === 'string'
        && (KEY_NAMES.includes(action.key) || /^[\x21-\x7E]$/.test(action.key));
      if (!ok) {
        throw fail(i, type, `key must be one printable character or one of: ${KEY_NAMES.join(', ')}`);
      }
    }
    if (type === 'wait') {
      checkInt(action.ms, 0, CONFIG.ACTION_WAIT_MAX, 'ms', i, type);
    }
    if (type === 'waitForSelector') {
      if (action.hidden !== undefined && typeof action.hidden !== 'boolean') {
        throw fail(i, type, 'hidden must be true or false');
      }
      if (action.hidden && action.text !== undefined) {
        throw fail(i, type, 'hidden cannot be combined with text');
      }
    }
    return action;
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ─── In-page functions ─────────────────────────────────────────────
// The only code this module ever runs inside the page. Each is fixed here;
// caller values reach them as serialized arguments (data), never as source.

// First visible element matching `selector` — and `text`, when given: an
// element whose label equals it exactly wins over one that merely contains
// it, so "5×" does not pick "0.5×". One pass over at most `cap` elements, so
// the cost is bounded however broad the selector is. Returns null if none.
const findInPage = (selector, text, cap, labelCap) => {
  const norm = (s) => String(s ?? '').slice(0, labelCap).replace(/\s+/g, ' ').trim();
  const want = text === null ? null : norm(text);
  let partial = null;
  let seen = 0;
  for (const el of document.querySelectorAll(selector)) {
    if (++seen > cap) break;
    const box = el.getBoundingClientRect();
    if (box.width === 0 || box.height === 0) continue;
    const style = getComputedStyle(el);
    if (style.visibility === 'hidden' || style.display === 'none') continue;
    if (want === null) return el;
    const labels = [el.innerText ?? el.textContent, el.value, el.getAttribute('aria-label')].map(norm);
    if (labels.includes(want)) return el;
    if (!partial && labels.some((l) => l.includes(want))) partial = el;
  }
  return partial;
};
const readTagName = (el) => el.tagName;
const clearWebStorage = () => {
  try { localStorage.clear(); } catch { /* storage unavailable */ }
  try { sessionStorage.clear(); } catch { /* storage unavailable */ }
};

// Polls findInPage until it returns an element or `timeout` passes.
async function locate(page, { selector, text, timeout }) {
  const deadline = Date.now() + timeout;
  for (;;) {
    // A query can fail while the page is mid-navigation (a previous click);
    // treat that as "nothing yet" and keep polling.
    const handle = await page
      .evaluateHandle(findInPage, selector, text ?? null, CONFIG.ACTION_MAX_ELEMENTS, CONFIG.ACTION_LABEL_MAX_LENGTH)
      .catch(() => null);
    const el = handle?.asElement() ?? null;
    if (el) return el;
    handle?.dispose().catch(() => {});
    if (Date.now() >= deadline) {
      throw new ActionError(`no visible element matched within ${timeout}ms`);
    }
    await sleep(100);
  }
}

async function runStep(page, action) {
  switch (action.type) {
    case 'click':
      return (await locate(page, action)).click();
    case 'hover':
      return (await locate(page, action)).hover();
    case 'scrollTo':
      return (await locate(page, action)).scrollIntoView();
    case 'fill': {
      const el = await locate(page, action);
      if ((await el.evaluate(readTagName)) === 'SELECT') {
        await el.select(action.value);
        return;
      }
      // Select what is there, delete it, then type — real key events, so
      // framework input handlers fire as they would for a person.
      await el.click({ count: 3 });
      await page.keyboard.press('Backspace');
      if (action.value !== '') await el.type(action.value);
      return;
    }
    case 'press':
      return page.keyboard.press(action.key);
    case 'wait':
      return sleep(action.ms);
    case 'waitForSelector':
      if (action.text !== undefined) return locate(page, action);
      await page.waitForSelector(action.selector, {
        timeout: action.timeout,
        ...(action.hidden ? { hidden: true } : { visible: true }),
      }).catch(() => {
        throw new ActionError(`selector did not become ${action.hidden ? 'hidden' : 'visible'} within ${action.timeout}ms`);
      });
      return;
    case 'clearStorage':
      return page.evaluate(clearWebStorage);
    case 'reload':
      return page.reload({ waitUntil: 'load', timeout: CONFIG.NAV_TIMEOUT });
  }
}

// Longest a step may run: its own wait plus room for the input itself.
function stepLimit(action) {
  if (action.type === 'wait') return action.ms + CONFIG.ACTION_STEP_GRACE_MS;
  if (action.type === 'reload') return CONFIG.NAV_TIMEOUT + CONFIG.ACTION_STEP_GRACE_MS;
  return (action.timeout ?? 0) + CONFIG.ACTION_STEP_GRACE_MS;
}

// Rejects when `ms` passes, whatever the step is doing. The caller closes the
// page on any failure, which is what actually stops the abandoned work.
function withDeadline(promise, ms) {
  let timer;
  const expiry = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new ActionError('timed out')), Math.max(0, ms));
  });
  return Promise.race([promise, expiry]).finally(() => clearTimeout(timer));
}

// ─── Navigation guard ──────────────────────────────────────────────
// Installed on every capture before the first navigation (a click can
// navigate, but so can a redirect or an iframe on a page with no actions at
// all). Every navigation request the page makes — main frame or iframe,
// redirects included — goes through the same
// URL check as the original URL and is aborted before the request is sent if
// it fails. The post-step recheck alone would only notice after the request
// had gone out, and would not see iframes at all.
const WEB_SCHEMES = /^https?:/i;

export async function guardNavigation(page, policy) {
  const { validate: validateUrl, isBlockedAddress, allowsSubresource } = policy;
  const state = { blocked: false };
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    if (req.isInterceptResolutionHandled()) return;
    try {
      if (req.isNavigationRequest()) {
        const isMain = req.frame() === page.mainFrame();
        // An iframe may hold about:blank, srcdoc, data: or blob: content,
        // which makes no network request; the main frame gets the full check.
        if (isMain || WEB_SCHEMES.test(req.url())) {
          try {
            await validateUrl(req.url());
          } catch {
            state.blocked = true;
            await req.abort('blockedbyclient');
            return;
          }
        }
      } else if (allowsSubresource && !(await allowsSubresource(req.url()))) {
        // An image, script or fetch aimed at this machine or a private
        // address, from a public page: not sent. The capture carries on;
        // the page simply does not get that resource.
        await req.abort('blockedbyclient');
        return;
      }
      await req.continue();
    } catch {
      // Request already gone (page closed, navigation superseded).
    }
  });
  // Defence in depth against DNS rebinding: the check above judges the name,
  // but Chromium resolves it again to connect. If a navigation response came
  // from a blocked address after all, the request has been made, but the
  // capture fails rather than returning that page's contents.
  if (isBlockedAddress) {
    page.on('response', (res) => {
      try {
        if (!res.request().isNavigationRequest()) return;
        const ip = res.remoteAddress()?.ip;
        if (ip && isBlockedAddress(ip)) state.blocked = true;
      } catch { /* response already gone */ }
    });
  }
  // A dialog would block the page forever; nothing here can answer one.
  page.on('dialog', (dialog) => { dialog.dismiss().catch(() => {}); });
  // A click can open a new tab (target=_blank, window.open). It is never
  // captured and is not covered by this page's interception, so close it.
  page.on('popup', (popup) => { popup?.close().catch(() => {}); });
  return state;
}

const BLOCKED_MESSAGE = 'Blocked URL: the page tried to navigate to a blocked address';

export function assertNoBlockedNavigation(state) {
  if (state?.blocked) throw new ActionError(BLOCKED_MESSAGE);
}

// The block itself is immediate, but it can land after the last check, and
// the capture then fails on Chromium's error page with an unrelated message
// ("selector not found"). Report the real cause instead.
export function explainFailure(state, err) {
  return state?.blocked ? new ActionError(BLOCKED_MESSAGE) : err;
}

// Runs a validated action list against a loaded page. `guard` is the state
// from guardNavigation(), installed by the caller before the page loaded;
// `validateUrl` is the caller's URL check (capture.js).
export async function runActions(page, actions, { validateUrl, guard }) {
  if (!actions || actions.length === 0) return;

  const started = Date.now();
  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    const remaining = CONFIG.ACTIONS_BUDGET_MS - (Date.now() - started);
    if (remaining <= 0) {
      throw fail(i, action.type, `actions exceeded the ${CONFIG.ACTIONS_BUDGET_MS / 1000}s time budget`);
    }
    log('debug', `Action ${i + 1}/${actions.length}: ${action.type}`);
    try {
      await withDeadline(runStep(page, action), Math.min(remaining, stepLimit(action)));
    } catch (err) {
      // Our own messages are safe to return; anything else (Puppeteer
      // internals, protocol errors) is reduced to a generic failure.
      if (err instanceof ActionError) throw fail(i, action.type, err.message);
      log('debug', `Action ${i + 1} error: ${err.message}`);
      throw fail(i, action.type, 'failed');
    }
    // Same recheck the initial navigation gets.
    assertNoBlockedNavigation(guard);
    await validateUrl(page.url());
  }
}
