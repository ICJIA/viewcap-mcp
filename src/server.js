#!/usr/bin/env node

import { McpServer } from '@modelcontextprotocol/server';
import { StdioServerTransport } from '@modelcontextprotocol/server/stdio';
import * as z from 'zod/v4';
import { takeScreenshot, captureSelector, setAllowJs } from './capture.js';
import { takeScreencast } from './screencast.js';
import { ACTION_TYPES, KEY_NAMES } from './actions.js';
import { readPackageVersion, fetchLatestVersion } from './version.js';
import { setVerbosity, VERSION, CONFIG, getVisionTier, getVisionLimits } from './config.js';

const allowJs = process.argv.includes('--allow-js');
if (allowJs) console.error('[viewcap] JavaScript injection ENABLED');
setAllowJs(allowJs);

if (process.argv.includes('--verbose')) setVerbosity('verbose');
if (process.argv.includes('--quiet')) setVerbosity('quiet');

// Page actions: a fixed vocabulary of interactions, run after the page loads
// and before `waitFor` and the capture. Data only — no caller string is ever
// evaluated as code — so this needs no --allow-js. src/actions.js does the
// real validation; this schema is what a client sees.
const actionSchema = z.object({
  type: z.enum(ACTION_TYPES).describe('click, hover, scrollTo, waitForSelector: target by selector and/or text. fill: selector + value. press: key. wait: ms. clearStorage / reload: no fields.'),
  selector: z.string().max(CONFIG.SELECTOR_MAX_LENGTH).optional().describe('Plain CSS selector for the target element'),
  text: z.string().max(CONFIG.ACTION_TEXT_MAX_LENGTH).optional().describe('Visible text (or value / aria-label) the element must contain; an exact match wins. Alone, it searches buttons and links'),
  value: z.string().max(CONFIG.ACTION_VALUE_MAX_LENGTH).optional().describe('fill: text to type into the field (replaces what is there), or the option value for a <select>'),
  key: z.string().max(20).optional().describe(`press: one printable character, or ${KEY_NAMES.join(', ')}`),
  ms: z.number().int().min(0).max(CONFIG.ACTION_WAIT_MAX).optional().describe('wait: delay in ms (max 10000)'),
  timeout: z.number().int().min(0).max(CONFIG.SELECTOR_TIMEOUT_MAX).optional().describe('Max ms to wait for the target to appear (default 5000, max 15000)'),
  hidden: z.boolean().optional().describe('waitForSelector: wait for the element to disappear instead'),
});
const actionsParam = z.array(actionSchema).max(CONFIG.MAX_ACTIONS).optional()
  .describe('Interactions to perform after the page loads and before the capture, in order: [{"type":"click","text":"Start"},{"type":"fill","selector":"#q","value":"hi"},{"type":"press","key":"Enter"},{"type":"waitForSelector","selector":".results"}]. Clicks and keys only — not JavaScript, no --allow-js needed. Max 25 steps.');

const server = new McpServer({
  name: 'viewcap',
  version: VERSION,
});

server.registerTool(
  'take_screenshot',
  {
    description: 'Capture a screenshot of a web page, optimized for Claude Vision. Images are sized to what Claude reads at full resolution (2576 px / 4784 visual tokens on Claude 4.7+); full pages are tiled to fit. Returns base64 PNG images.',
    inputSchema: z.object({
      url: z.string().describe('HTTP or HTTPS URL to screenshot'),
      width: z.number().int().min(1).max(CONFIG.MAX_VIEWPORT).default(CONFIG.DEFAULT_VIEWPORT.width).describe('Viewport width in pixels (default 1280, max 2576)'),
      height: z.number().int().min(1).max(CONFIG.MAX_VIEWPORT).default(CONFIG.DEFAULT_VIEWPORT.height).describe('Viewport height in pixels (default 800, max 2576)'),
      fullPage: z.boolean().default(true).describe('Capture full scrollable page with automatic tiling'),
      waitUntil: z.enum(['load', 'domcontentloaded', 'networkidle0', 'networkidle2']).default('domcontentloaded').describe('Page load event to wait for'),
      waitFor: z.number().int().min(0).max(30000).default(0).describe('Additional delay in ms after page load and any actions (max 30000)'),
      actions: actionsParam,
      javascript: z.string().optional().describe('JS to evaluate before capture (requires --allow-js flag)'),
      directory: z.string().optional().describe('Save PNGs to this directory and return file paths instead of base64'),
    }),
  },
  async (params) => {
    try {
      const content = await takeScreenshot(params);
      return { content };
    } catch (err) {
      return { content: [{ type: 'text', text: `Error: ${err.message}` }] };
    }
  }
);

server.registerTool(
  'capture_selector',
  {
    description: 'Capture a screenshot of a specific DOM element by CSS selector, optimized for Claude Vision. Returns a single base64 PNG image.',
    inputSchema: z.object({
      url: z.string().describe('HTTP or HTTPS URL to load'),
      selector: z.string().describe('CSS selector for the target element'),
      width: z.number().int().min(1).max(CONFIG.MAX_VIEWPORT).default(CONFIG.DEFAULT_VIEWPORT.width).describe('Viewport width in pixels (default 1280, max 2576)'),
      height: z.number().int().min(1).max(CONFIG.MAX_VIEWPORT).default(CONFIG.DEFAULT_VIEWPORT.height).describe('Viewport height in pixels (default 800, max 2576)'),
      waitUntil: z.enum(['load', 'domcontentloaded', 'networkidle0', 'networkidle2']).default('domcontentloaded').describe('Page load event to wait for'),
      waitFor: z.number().int().min(0).max(30000).default(0).describe('Additional delay in ms after page load and any actions (max 30000)'),
      actions: actionsParam,
      selectorTimeout: z.number().int().min(0).max(15000).default(5000).describe('Max ms to wait for selector to appear (max 15000)'),
      directory: z.string().optional().describe('Save PNG to this directory and return file path instead of base64'),
    }),
  },
  async (params) => {
    try {
      const content = await captureSelector(params);
      return { content };
    } catch (err) {
      return { content: [{ type: 'text', text: `Error: ${err.message}` }] };
    }
  }
);

server.registerTool(
  'take_screencast',
  {
    description: 'Capture multiple frames of a web page over time. Returns one image per frame. Captures the top 1280x800 viewport per frame. When saving to directory, also generates an animated WebP.',
    inputSchema: z.object({
      url: z.string().describe('HTTP or HTTPS URL to capture'),
      duration: z.number().min(1).max(60).default(10).describe('Total capture time in seconds (max 60)'),
      interval: z.number().min(0.5).max(30).default(2).describe('Seconds between frames'),
      waitUntil: z.enum(['load', 'domcontentloaded', 'networkidle0', 'networkidle2']).default('domcontentloaded').describe('Page load event to wait for'),
      waitFor: z.number().int().min(0).max(30000).default(0).describe('Pre-capture delay in ms (max 30000)'),
      actions: actionsParam,
      javascript: z.string().optional().describe('JS to execute before first frame (requires --allow-js flag)'),
      directory: z.string().optional().describe('Save frames + animated WebP to this directory'),
    }),
  },
  async (params) => {
    try {
      const content = await takeScreencast(params);
      return { content };
    } catch (err) {
      return { content: [{ type: 'text', text: `Error: ${err.message}` }] };
    }
  }
);

// ─── get_status ────────────────────────────────────────────────────

const puppeteerVersion = readPackageVersion('puppeteer');
const sharpVersion = readPackageVersion('sharp');

// Non-blocking npm registry check, kicked off at startup
let _latestVersion = null;
const _latestPromise = fetchLatestVersion('@icjia/viewcap').then((v) => {
  _latestVersion = v;
  return v;
});

server.registerTool(
  'get_status',
  {
    description: 'Returns viewcap server version, installed Puppeteer and sharp versions, whether JavaScript injection is enabled, and whether a newer viewcap version is available on npm.',
    inputSchema: z.object({}),
  },
  async () => {
    try {
      const latest = _latestVersion ?? await _latestPromise;
      const updateNote = (latest === 'unknown' || latest === VERSION)
        ? '(latest)'
        : `(latest: v${latest} — update available)`;

      const text = [
        'viewcap status',
        `  Server:       @icjia/viewcap v${VERSION} ${updateNote}`,
        `  Puppeteer:    v${puppeteerVersion}`,
        `  sharp:        v${sharpVersion}`,
        `  JS injection: ${allowJs ? 'enabled (--allow-js)' : 'disabled (launch with --allow-js to enable)'}`,
        `  Actions:      ${ACTION_TYPES.join(', ')} (always available; not JavaScript)`,
        `  Vision tier:  ${getVisionTier()} (images up to ${getVisionLimits().maxEdge} px / ${getVisionLimits().maxTokens} visual tokens; set with --vision-tier or VIEWCAP_VISION_TIER)`,
        `  Node:         v${process.versions.node}`,
        `  Platform:     ${process.platform} ${process.arch}`,
      ].join('\n');

      return { content: [{ type: 'text', text }] };
    } catch (err) {
      return { content: [{ type: 'text', text: `Error: ${err.message}` }] };
    }
  }
);

console.error(`[viewcap] Server started — tools: take_screenshot, capture_selector, take_screencast, get_status — vision tier: ${getVisionTier()}`);
const transport = new StdioServerTransport();
await server.connect(transport);
