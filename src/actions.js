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

// Plain CSS only. Puppeteer's own selector extensions (::-p-xpath, ::-p-text,
// "xpath/", "pierce/", ">>>" …) are queries, not code, but they are a larger
// surface than this feature needs; `text` covers matching by visible text.
function checkSelector(selector, index, type) {
  if (typeof selector !== 'string' || selector.trim() === '') {
    throw fail(index, type, 'selector must be a non-empty string');
  }
  if (selector.length > CONFIG.SELECTOR_MAX_LENGTH) {
    throw fail(index, type, 'selector too long');
  }
  if (/::-p-|>>>|^\s*(xpath|pierce|text|aria)\//i.test(selector)) {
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
const squash = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

// The only functions this module ever runs inside the page. They are fixed
// here — nothing from the caller is interpolated into them.
const readLabel = (el) => [el.innerText ?? el.textContent ?? '', el.value ?? '', el.getAttribute('aria-label') ?? ''];
const readTagName = (el) => el.tagName;
const clearWebStorage = () => {
  try { localStorage.clear(); } catch { /* storage unavailable */ }
  try { sessionStorage.clear(); } catch { /* storage unavailable */ }
};

// First visible element matching `selector` (and `text`, when given). With
// text, an element whose label equals it exactly wins over one that merely
// contains it — "5×" must not click "0.5×". Polls until `timeout`.
async function locate(page, { selector, text, timeout }) {
  const deadline = Date.now() + timeout;
  for (;;) {
    // A query can fail while the page is mid-navigation (a previous click);
    // treat that as "nothing yet" and keep polling.
    const handles = await page.$$(selector).catch(() => []);
    let partial = null;
    let found = null;
    for (const handle of handles) {
      if (found || !(await handle.isVisible().catch(() => false))) continue;
      if (text === undefined) { found = handle; continue; }
      const labels = (await handle.evaluate(readLabel).catch(() => [])).map(squash);
      if (labels.includes(squash(text))) found = handle;
      else if (!partial && labels.some((l) => l.includes(squash(text)))) partial = handle;
    }
    const chosen = found ?? partial;
    for (const handle of handles) {
      if (handle !== chosen) handle.dispose().catch(() => {});
    }
    if (chosen) return chosen;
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
      await el.click({ clickCount: 3 });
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

// A click can navigate. Every main-frame navigation the page attempts while
// actions run goes through the same URL check as the original URL, and is
// aborted before the request is sent if it fails — the post-step recheck
// below alone would only notice after the request had gone out.
async function guardNavigation(page, validateUrl) {
  const state = { blocked: false };
  await page.setRequestInterception(true);
  page.on('request', async (req) => {
    if (req.isInterceptResolutionHandled()) return;
    try {
      if (req.isNavigationRequest() && req.frame() === page.mainFrame()) {
        try {
          await validateUrl(req.url());
        } catch {
          state.blocked = true;
          await req.abort('blockedbyclient');
          return;
        }
      }
      await req.continue();
    } catch {
      // Request already gone (page closed, navigation superseded).
    }
  });
  // A dialog would block the page forever; nothing here can answer one.
  page.on('dialog', (dialog) => { dialog.dismiss().catch(() => {}); });
  return state;
}

// A stopped navigation is reported, not swallowed: the capture would
// otherwise show the page the caller was trying to leave.
const BLOCKED_MESSAGE = 'Blocked URL: an action tried to navigate to a blocked address';

export function assertNoBlockedNavigation(state) {
  if (state?.blocked) throw new ActionError(BLOCKED_MESSAGE);
}

// The block itself is immediate, but it can land after the last check, and
// the capture then fails on Chromium's error page with an unrelated message
// ("selector not found"). Report the real cause instead.
export function explainFailure(state, err) {
  return state?.blocked ? new ActionError(BLOCKED_MESSAGE) : err;
}

// Runs a validated action list against a loaded page. `validateUrl` is the
// caller's URL check (capture.js), applied to every navigation. Returns the
// guard state; the caller passes it to assertNoBlockedNavigation() once more
// just before capturing, since a navigation can start after the last step.
export async function runActions(page, actions, { validateUrl }) {
  if (!actions || actions.length === 0) return null;
  const guard = await guardNavigation(page, validateUrl);

  const started = Date.now();
  for (let i = 0; i < actions.length; i++) {
    const action = actions[i];
    if (Date.now() - started > CONFIG.ACTIONS_BUDGET_MS) {
      throw fail(i, action.type, `actions exceeded the ${CONFIG.ACTIONS_BUDGET_MS / 1000}s time budget`);
    }
    log('debug', `Action ${i + 1}/${actions.length}: ${action.type}`);
    try {
      await runStep(page, action);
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
  return guard;
}
