import puppeteer from 'puppeteer';
import { CONFIG } from './config.js';

const COMMON_ARGS = [
  '--disable-dev-shm-usage',
  '--disable-gpu',
  '--disable-extensions',
  '--disable-background-networking',
  '--disable-default-apps',
  '--disable-sync',
  '--no-first-run',
];

const NO_SANDBOX_ARGS = ['--no-sandbox', '--disable-setuid-sandbox'];

// Chromium's sandbox is what keeps a page that exploits the renderer away
// from the rest of the machine, so it stays on. It is turned off only when
// asked for (VIEWCAP_NO_SANDBOX=1: some containers and CI runners cannot
// provide one), or, on Linux, as a second try when Chromium will not start
// with it; either way a warning is logged.
export function launchArgs({ sandbox = true } = {}) {
  return sandbox ? [...COMMON_ARGS] : [...COMMON_ARGS, ...NO_SANDBOX_ARGS];
}
// Downloads are denied: without this, a response sent as an attachment (or a
// link with `download`) is saved to the Downloads folder under a name the
// page chooses, so any page could write files to disk.
export function launchOptions({ sandbox = true } = {}) {
  return { headless: true, args: launchArgs({ sandbox }), downloadBehavior: { policy: 'deny' } };
}
export function sandboxDisabledByEnv(env = process.env) {
  return ['1', 'true', 'yes'].includes(String(env.VIEWCAP_NO_SANDBOX ?? '').toLowerCase());
}

let browser = null;
let idleTimer = null;
let intentionalClose = false;

function disarmIdleTimer() {
  if (idleTimer) {
    clearTimeout(idleTimer);
    idleTimer = null;
  }
}

function armIdleTimer() {
  disarmIdleTimer();
  idleTimer = setTimeout(async () => {
    if (browser) {
      console.error('[viewcap] Idle timeout — closing browser');
      intentionalClose = true;
      try { await browser.close(); } catch {}
      browser = null;
    }
  }, CONFIG.IDLE_TIMEOUT);
}

async function launchBrowser() {
  intentionalClose = false;

  if (sandboxDisabledByEnv()) {
    console.error('[viewcap] WARNING: Chromium sandbox DISABLED (VIEWCAP_NO_SANDBOX). Pages run with your account\'s full access if they exploit the browser.');
    try {
      browser = await puppeteer.launch(launchOptions({ sandbox: false }));
    } catch {
      throw new Error('Failed to launch Chromium — is puppeteer installed?');
    }
  } else {
    try {
      browser = await puppeteer.launch(launchOptions());
    } catch {
      // Linux hosts that forbid unprivileged user namespaces, and containers
      // running as root, cannot start the sandbox. Start without it rather
      // than not at all, and say so.
      if (process.platform !== 'linux') throw new Error('Failed to launch Chromium — is puppeteer installed?');
      console.error('[viewcap] WARNING: Chromium would not start with its sandbox on this system; starting WITHOUT it. Pages run with your account\'s full access if they exploit the browser. Set VIEWCAP_NO_SANDBOX=1 to skip the first attempt.');
      try {
        browser = await puppeteer.launch(launchOptions({ sandbox: false }));
      } catch {
        throw new Error('Failed to launch Chromium — is puppeteer installed?');
      }
    }
  }


  browser.on('disconnected', () => {
    if (!intentionalClose) {
      console.error('[viewcap] Browser disconnected unexpectedly');
    }
    browser = null;
    disarmIdleTimer();
  });
}

export async function getPage(width, height) {
  if (!browser) {
    await launchBrowser();
  }
  // The browser must stay alive for the whole operation, however long it runs —
  // the idle countdown starts when the page is closed, not when it opens.
  disarmIdleTimer();

  try {
    const page = await browser.newPage();
    await page.setViewport({ width, height });
    return page;
  } catch (err) {
    if (browser) armIdleTimer();
    throw err;
  }
}

export async function closePage(page) {
  try {
    await page.close();
  } catch {
    // Page may already be closed if browser crashed
  }
  if (browser) armIdleTimer();
}

export async function shutdown() {
  disarmIdleTimer();
  if (browser) {
    intentionalClose = true;
    try { await browser.close(); } catch {}
    browser = null;
  }
}

export const _test = {
  isBrowserRunning: () => browser !== null,
  // Open tabs, not counting the blank one Chromium starts with.
  pageCount: async () => (browser ? (await browser.pages()).filter((p) => p.url() !== 'about:blank').length : 0),
};

process.on('exit', () => { shutdown(); });
process.on('SIGINT', async () => { await shutdown(); process.exit(0); });
process.on('SIGTERM', async () => { await shutdown(); process.exit(0); });
