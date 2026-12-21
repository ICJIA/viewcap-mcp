import sharp from 'sharp';
import path from 'path';
import os from 'os';
import fs from 'fs';
import { lookup } from 'dns/promises';
import { BlockList, isIP } from 'net';
import { createHash } from 'crypto';
import { CONFIG, getVisionLimits } from './config.js';
import { maxTileHeight, fitBuffer } from './vision.js';
import { getPage, closePage } from './browser.js';
import { validateActions, runActions, guardNavigation, assertNoBlockedNavigation, explainFailure, usesSelectorExtension } from './actions.js';

let allowJs = false;
export function setAllowJs(flag) { allowJs = flag; }

// Request serialization — one capture at a time
let queue = Promise.resolve();

function enqueue(fn) {
  queue = queue.then(() => fn(), () => fn());
  return queue;
}

export function takeScreenshot(params) {
  return enqueue(() => _takeScreenshot(params));
}

export function captureSelector(params) {
  return enqueue(() => _captureSelector(params));
}

// ─── URL Validation ────────────────────────────────────────────────

const blockList = new BlockList();
for (const [network, prefix, family] of CONFIG.BLOCKED_SUBNETS) {
  blockList.addSubnet(network, prefix, family);
}

// True if an IP address (any textual form) is in a blocked range. Anything
// that is not an IP address at all is treated as blocked. An IPv6 address
// that carries an IPv4 address inside it is judged as that IPv4 address:
// IPv4-mapped (::ffff:10.0.0.1, ::ffff:a00:1), NAT64 (64:ff9b::/96) and 6to4
// (2002::/16). NAT64 is how IPv6-only networks reach ordinary sites, so it is
// unwrapped rather than refused outright.
//
// Chromium reports the address a response came from with an IPv6 address in
// brackets ("[::1]"). The brackets are removed first: left on, every IPv6
// address was "not an IP address" and so blocked, loopback and public alike.
function isBlockedAddress(address) {
  // Only an IPv6 address is ever written in brackets; anything else in them is not an address.
  if (typeof address === 'string' && address.startsWith('[') && address.endsWith(']') && isIP(address.slice(1, -1).split('%')[0]) === 6) address = address.slice(1, -1);
  const family = isIP(address);
  if (family === 4) return blockList.check(address, 'ipv4');
  if (family !== 6) return true;
  const embedded = embeddedIPv4(address);
  if (embedded) return blockList.check(embedded, 'ipv4');
  return blockList.check(address, 'ipv6');
}

// The 16 bytes of an IPv6 address (already validated by net.isIP), or null.
function ipv6Bytes(address) {
  let text = address.toLowerCase().split('%')[0];
  // A dotted IPv4 tail (::ffff:1.2.3.4) becomes two hex groups.
  const tail = /(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(text);
  if (tail) {
    const [a, b2, c, d] = tail.slice(1).map(Number);
    text = text.slice(0, tail.index) + ((a << 8) | b2).toString(16) + ':' + ((c << 8) | d).toString(16);
  }
  const [head, rest] = text.split('::');
  const left = head ? head.split(':') : [];
  const right = rest ? rest.split(':') : [];
  const fill = text.includes('::') ? 8 - left.length - right.length : 0;
  const groups = [...left, ...Array(Math.max(0, fill)).fill('0'), ...right];
  if (groups.length !== 8) return null;
  const bytes = [];
  for (const g of groups) {
    const n = parseInt(g, 16);
    if (Number.isNaN(n) || n < 0 || n > 0xffff) return null;
    bytes.push(n >> 8, n & 255);
  }
  return bytes;
}

// The IPv4 address an IPv6 address stands for, or null if it stands for none.
function embeddedIPv4(address) {
  const b = ipv6Bytes(address);
  if (!b) return null;
  const zero = (from, to) => b.slice(from, to).every((x) => x === 0);
  // ::ffff:a.b.c.d — IPv4-mapped
  if (zero(0, 10) && b[10] === 0xff && b[11] === 0xff) return b.slice(12).join('.');
  // 64:ff9b::a.b.c.d — NAT64 well-known prefix
  if (b[0] === 0x00 && b[1] === 0x64 && b[2] === 0xff && b[3] === 0x9b && zero(4, 12)) return b.slice(12).join('.');
  // 2002:AABB:CCDD::/48 — 6to4
  if (b[0] === 0x20 && b[1] === 0x02) return b.slice(2, 6).join('.');
  return null;
}

async function isBlockedIp(hostname) {
  if (CONFIG.LOCALHOST_HOSTS.includes(hostname)) return false;

  try {
    // Every address the name resolves to must be allowed, not just the
    // first: a name with one public and one private record is refused.
    const addresses = await lookup(hostname, { all: true });
    if (addresses.length === 0) return true;
    return addresses.some(({ address }) => isBlockedAddress(address));
  } catch {
    // DNS resolution failed — fail closed (block the request).
    // Let Puppeteer surface a navigation error instead of allowing
    // a potentially dangerous hostname through.
    return true;
  }
}

// Loopback: this machine. Allowed, because capturing a local dev server is
// what viewcap is for, but only for a capture that was pointed there.
const loopbackList = new BlockList();
loopbackList.addSubnet('127.0.0.0', 8, 'ipv4');
loopbackList.addAddress('::1', 'ipv6');

function isLoopbackAddress(address) {
  if (typeof address !== 'string') return false;
  if (address.startsWith('[') && address.endsWith(']')) address = address.slice(1, -1);
  const family = isIP(address);
  if (family === 4) return loopbackList.check(address, 'ipv4');
  if (family !== 6) return false;
  const embedded = embeddedIPv4(address);
  if (embedded) return loopbackList.check(embedded, 'ipv4');
  return loopbackList.check(address, 'ipv6');
}

// Does this URL lead to this machine? By name (localhost, *.localhost), by
// literal address, or because the name resolves to a loopback address (an
// /etc/hosts entry such as myapp.test).
async function isLoopbackUrl(url) {
  let hostname;
  try {
    hostname = new URL(url).hostname;
  } catch {
    return false;
  }
  if (CONFIG.LOCALHOST_HOSTS.includes(hostname) || hostname === 'localhost.' || /\.localhost\.?$/i.test(hostname)) return true;
  if (isLoopbackAddress(hostname)) return true;
  try {
    const addresses = await lookup(hostname, { all: true });
    return addresses.some(({ address }) => isLoopbackAddress(address));
  } catch {
    return false;
  }
}

// The rules for one capture, fixed by the URL it was asked for.
//
// A capture pointed at this machine may go anywhere a URL may. A capture
// pointed at a public page may NOT be taken to this machine by that page:
// not by a redirect, not by a click, not in an iframe, and not for an image
// or a script. Otherwise a hostile page could put a local service (an admin
// panel, a database console) into a screenshot the caller asked for of
// something else, or make requests to it. The same goes for private-network
// and metadata addresses requested as subresources.
async function navigationPolicy(startUrl) {
  const local = await isLoopbackUrl(startUrl);
  const verdicts = new Map(); // origin -> allowed?, for subresources
  return {
    local,
    validate: async (url) => {
      const href = await validateUrl(url);
      if (!local && await isLoopbackUrl(url)) throw new Error('Blocked URL');
      return href;
    },
    isBlockedAddress: (address) => isBlockedAddress(address) || (!local && isLoopbackAddress(address)),
    // Subresources (images, scripts, fetch): only checked for a capture of a
    // public page. A local page calling services on its own network is the
    // ordinary case in development, and is left alone.
    allowsSubresource: async (url) => {
      if (local) return true;
      let parsed;
      try {
        parsed = new URL(url);
      } catch {
        return true;
      }
      // ws: and wss: are judged like http: and https:. Chromium does not
      // hand WebSocket connections to request interception today, so this
      // only takes effect if it ever does; see the README's Known limitations.
      if (!['http:', 'https:', 'ws:', 'wss:'].includes(parsed.protocol)) return true; // data:, blob:
      if (verdicts.has(parsed.origin)) return verdicts.get(parsed.origin);
      let ok = true;
      if (CONFIG.BLOCKED_HOSTNAMES.includes(parsed.hostname) || await isLoopbackUrl(url) || await isBlockedIp(parsed.hostname)) ok = false;
      verdicts.set(parsed.origin, ok);
      return ok;
    },
  };
}

async function validateUrl(url) {
  const parsed = new URL(url);

  if (!['http:', 'https:'].includes(parsed.protocol)) {
    throw new Error('Blocked URL scheme');
  }

  if (CONFIG.BLOCKED_HOSTNAMES.includes(parsed.hostname)) {
    throw new Error('Blocked URL');
  }

  if (await isBlockedIp(parsed.hostname)) {
    throw new Error('Blocked URL');
  }

  if (!CONFIG.LOCALHOST_HOSTS.includes(parsed.hostname)) {
    console.error(`[viewcap] Navigating to external host: ${parsed.hostname}`);
  }

  return parsed.href;
}

// ─── Directory Validation ──────────────────────────────────────────

function validateOutputDir(dir) {
  const resolved = path.resolve(dir);
  const home = os.homedir();
  const realHome = fs.realpathSync(home);
  const realTmp = fs.realpathSync('/tmp');
  // Inside `root`, or `root` itself: compared by path component, so that
  // "/Users/alice-old" is not taken for a folder inside "/Users/alice".
  const within = (child, root) => {
    const rel = path.relative(root, child);
    return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
  };

  // Logical path check (fast reject for obvious violations)
  if (!within(resolved, home) && !within(resolved, '/tmp') && !within(resolved, '/private/tmp')) {
    throw new Error('Output directory is outside allowed paths');
  }

  // Walk up to the deepest existing ancestor and resolve its real path.
  // This catches symlink escapes BEFORE we create any directories.
  let existing = resolved;
  while (!fs.existsSync(existing)) {
    existing = path.dirname(existing);
  }
  const realExisting = fs.realpathSync(existing);
  if (!within(realExisting, realHome) && !within(realExisting, realTmp)) {
    throw new Error('Output directory is outside allowed paths');
  }

  // Now safe to create — the ancestor is verified
  fs.mkdirSync(resolved, { recursive: true });
  const real = fs.realpathSync(resolved);

  // Final check on the created path (belt and suspenders)
  if (!within(real, realHome) && !within(real, realTmp)) {
    throw new Error('Output directory is outside allowed paths');
  }

  return real;
}

// ─── JS Injection Gate ─────────────────────────────────────────────

function handleJsInjection(javascript) {
  if (!allowJs) {
    throw new Error('JavaScript injection is disabled. Launch viewcap with --allow-js to enable.');
  }
  const hash = createHash('sha256').update(javascript).digest('hex').slice(0, 16);
  console.error(`[viewcap] Executing JS (${hash}): ${javascript.substring(0, 200)}`);
}

// ─── Tiling ────────────────────────────────────────────────────────

// Split an image of `imageHeight` px into tiles of at most `tileHeight` px,
// overlapping by TILE_OVERLAP so text on a seam appears whole in one tile.
// The tile height comes from maxTileHeight() for the image's width, so each
// tile fits the active vision tier.
function calculateTilePositions(imageHeight, tileHeight) {
  const positions = [];
  let y = 0;

  while (y < imageHeight && positions.length < CONFIG.MAX_TILES) {
    const remaining = imageHeight - y;
    positions.push({ y, height: Math.min(tileHeight, remaining) });

    if (y + tileHeight >= imageHeight) break;
    y += tileHeight - CONFIG.TILE_OVERLAP;
  }

  return positions;
}

// ─── take_screenshot ───────────────────────────────────────────────

async function _takeScreenshot({ url, width, height, fullPage, waitUntil, waitFor, actions, javascript, directory }) {
  await validateUrl(url);
  if (actions !== undefined && actions !== null) actions = validateActions(actions);

  let outputDir;
  if (directory) {
    outputDir = validateOutputDir(directory);
  }

  width = Math.min(width, CONFIG.MAX_VIEWPORT);
  height = Math.min(height, CONFIG.MAX_VIEWPORT);

  let buffer;
  let page;
  let guard = null;
  try {
    // What this capture may reach, decided by the URL it was asked for.
    const policy = await navigationPolicy(url);
    page = await getPage(width, height);
    // Every navigation (redirect hops and iframes included) is checked
    // before its request is sent, from the first one on.
    guard = await guardNavigation(page, policy);
    await page.goto(url, { waitUntil, timeout: CONFIG.NAV_TIMEOUT });

    // Post-navigation recheck
    await policy.validate(page.url());

    // Page actions (click, fill, …) run first; waitFor then lets the result settle.
    if (actions) await runActions(page, actions, { validateUrl: policy.validate, guard });

    if (waitFor > 0) {
      await new Promise(r => setTimeout(r, Math.min(waitFor, CONFIG.WAIT_FOR_MAX)));
    }
    assertNoBlockedNavigation(guard);

    if (javascript !== undefined && javascript !== null) {
      handleJsInjection(javascript);
      await page.evaluate(javascript);
    }

    buffer = await page.screenshot({ fullPage, type: 'png', encoding: 'binary' });
    // A blocked address can show up while the shot is taken; never return it.
    assertNoBlockedNavigation(guard);
  } catch (err) {
    throw explainFailure(guard, err);
  } finally {
    if (page) await closePage(page);
  }

  // Image processing — page is closed, work with buffer only
  const limits = getVisionLimits();
  const meta = await sharp(buffer).metadata();
  let workBuffer = buffer;
  let workWidth = meta.width;
  let workHeight = meta.height;

  // Wider than the tier's max edge: scale the whole capture down to that
  // width first (tiles are then cut from the scaled image).
  if (workWidth > limits.maxEdge) {
    workBuffer = await sharp(buffer)
      .resize({ width: limits.maxEdge, withoutEnlargement: true })
      .png()
      .toBuffer();
    const resizedMeta = await sharp(workBuffer).metadata();
    workWidth = resizedMeta.width;
    workHeight = resizedMeta.height;
  }

  // Tallest tile this width allows within the tier's edge and token limits.
  const tileHeight = maxTileHeight(workWidth, limits);

  // One timestamp per capture so all tiles share a filename prefix
  const timestamp = Date.now();

  // Single image — no tiling needed
  if (workHeight <= tileHeight) {
    if (outputDir) {
      const filePath = path.join(outputDir, `screenshot-${timestamp}-tile-1.png`);
      fs.writeFileSync(filePath, workBuffer);
      return [{ type: 'text', text: filePath }];
    }
    return [{ type: 'image', data: workBuffer.toString('base64'), mimeType: 'image/png' }];
  }

  // Tiling
  const tiles = calculateTilePositions(workHeight, tileHeight);
  const content = [];

  for (let i = 0; i < tiles.length; i++) {
    const { y, height: tileHeight } = tiles[i];
    const tileBuffer = await sharp(workBuffer)
      .extract({ left: 0, top: y, width: workWidth, height: tileHeight })
      .png()
      .toBuffer();

    if (outputDir) {
      const filePath = path.join(outputDir, `screenshot-${timestamp}-tile-${i + 1}.png`);
      fs.writeFileSync(filePath, tileBuffer);
      content.push({ type: 'text', text: filePath });
    } else {
      content.push({ type: 'image', data: tileBuffer.toString('base64'), mimeType: 'image/png' });
    }
  }

  return content;
}

// ─── capture_selector ──────────────────────────────────────────────

async function _captureSelector({ url, selector, width, height, waitUntil, waitFor, selectorTimeout, actions, directory }) {
  await validateUrl(url);
  if (actions !== undefined && actions !== null) actions = validateActions(actions);

  if (selector.length > CONFIG.SELECTOR_MAX_LENGTH) {
    throw new Error('Selector too long');
  }
  // Plain CSS only, as for page actions: Puppeteer's own selector syntax
  // (XPath, text, shadow-piercing) is not part of what this tool offers.
  if (usesSelectorExtension(selector)) {
    throw new Error('Only plain CSS selectors are allowed');
  }

  let outputDir;
  if (directory) {
    outputDir = validateOutputDir(directory);
  }

  width = Math.min(width, CONFIG.MAX_VIEWPORT);
  height = Math.min(height, CONFIG.MAX_VIEWPORT);

  let buffer;
  let page;
  let guard = null;
  try {
    // What this capture may reach, decided by the URL it was asked for.
    const policy = await navigationPolicy(url);
    page = await getPage(width, height);
    // Every navigation (redirect hops and iframes included) is checked
    // before its request is sent, from the first one on.
    guard = await guardNavigation(page, policy);
    await page.goto(url, { waitUntil, timeout: CONFIG.NAV_TIMEOUT });

    // Post-navigation recheck
    await policy.validate(page.url());

    // Page actions (click, fill, …) run first; waitFor then lets the result settle.
    if (actions) await runActions(page, actions, { validateUrl: policy.validate, guard });

    if (waitFor > 0) {
      await new Promise(r => setTimeout(r, Math.min(waitFor, CONFIG.WAIT_FOR_MAX)));
    }
    assertNoBlockedNavigation(guard);

    const el = await page.waitForSelector(selector, {
      timeout: Math.min(selectorTimeout, CONFIG.SELECTOR_TIMEOUT_MAX),
    });

    if (!el) {
      throw new Error('Element not found for selector');
    }

    buffer = await el.screenshot({ type: 'png', encoding: 'binary' });
    assertNoBlockedNavigation(guard);
  } catch (err) {
    throw explainFailure(guard, err);
  } finally {
    if (page) await closePage(page);
  }

  // Resize if needed — proportional, to fit the vision tier's edge and
  // token limits
  const { buffer: workBuffer } = await fitBuffer(buffer);

  if (outputDir) {
    const filePath = path.join(outputDir, `selector-${Date.now()}.png`);
    fs.writeFileSync(filePath, workBuffer);
    return [{ type: 'text', text: filePath }];
  }

  return [{ type: 'image', data: workBuffer.toString('base64'), mimeType: 'image/png' }];
}

// ─── Test-only exports ─────────────────────────────────────────────

// Shared queue — also used by screencast.js to prevent concurrent page ops
export { enqueue };

export const _test = {
  validateUrl,
  validateOutputDir,
  navigationPolicy,
  isLoopbackUrl,
  isLoopbackAddress,
  calculateTilePositions,
  handleJsInjection,
  isBlockedIp,
  isBlockedAddress,
};
