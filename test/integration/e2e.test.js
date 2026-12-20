// End-to-end tests: real Chromium, real HTTP server, real captures.
// Run with: npm run test:integration
// Not part of the default `npm test` glob (slow — launches Chromium).
import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'http';
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';
import { fileURLToPath } from 'url';
import sharp from 'sharp';
import { CONFIG } from '../../src/config.js';
import { takeScreenshot, captureSelector } from '../../src/capture.js';
import { takeScreencast } from '../../src/screencast.js';
import * as browserMod from '../../src/browser.js';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));

let srv;
let base;
let secretHits = 0;
const tmpDirs = [];

function makeTmpDir() {
  const dir = fs.mkdtempSync('/tmp/viewcap-e2e-');
  tmpDirs.push(dir);
  return dir;
}

// Spawn the packaged bin (restart.js) and capture output, with a hang guard.
function runBin(args, timeoutMs) {
  return new Promise((resolve) => {
    const p = spawn(process.execPath, [path.join(ROOT, 'src/restart.js'), ...args], { cwd: ROOT });
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => (stdout += d));
    p.stderr.on('data', (d) => (stderr += d));
    const t = setTimeout(() => {
      p.kill('SIGKILL');
      resolve({ timedOut: true, code: null, stdout, stderr });
    }, timeoutMs);
    p.on('exit', (code) => {
      clearTimeout(t);
      resolve({ timedOut: false, code, stdout, stderr });
    });
  });
}

before(async () => {
  srv = http.createServer((req, res) => {
    res.setHeader('content-type', 'text/html; charset=utf-8');
    if (req.url === '/tall') {
      res.end('<html><body style="margin:0"><div style="height:3000px;background:linear-gradient(red,blue)">tall</div></body></html>');
    } else if (req.url === '/anim') {
      // Content that visibly changes between frames — consecutive identical
      // frames are (correctly) deduplicated by libvips when building the WebP.
      res.end('<html><body><h1 id="t" style="font-size:80px"></h1><script>setInterval(() => { document.getElementById("t").textContent = Date.now(); }, 100);</script></body></html>');
    } else if (req.url === '/secret') {
      secretHits++;
      res.end('<html><body><h1 id="secret">secret</h1></body></html>');
    } else if (req.url === '/interactive') {
      // Each control leaves a marker element behind, so a test can prove an
      // action really happened by waiting for (or capturing) that marker.
      res.end(`<html><body>
        <button id="start">Start Game</button>
        <button>0.5×</button><button>5×</button>
        <input id="name" value="old text">
        <select id="pick"><option value="a">A</option><option value="b">B</option></select>
        <a id="out" href="http://localhost:${srv.address().port}/secret">leave</a>
        <a id="next" href="/next">next page</a>
        <div id="hover" style="width:50px;height:50px;background:#ccc"></div>
        <div style="height:3000px"></div><div id="far">far</div>
        <p id="count"></p><div id="marks"></div>
        <script>
          const mark = (id) => { if (!document.getElementById(id)) { const d = document.createElement('div'); d.id = id; d.textContent = id; document.getElementById('marks').appendChild(d); } };
          const visits = Number(localStorage.getItem('visits') || 0) + 1;
          localStorage.setItem('visits', visits);
          document.getElementById('count').textContent = 'visits: ' + visits;
          document.getElementById('start').addEventListener('click', (e) => { if (e.isTrusted) mark('ok-click'); });
          for (const b of document.querySelectorAll('button')) b.addEventListener('click', () => mark(b.textContent === '5×' ? 'ok-speed-5' : b.textContent === '0.5×' ? 'bad-speed' : 'x'));
          document.getElementById('name').addEventListener('input', (e) => { if (e.target.value === 'hello') mark('ok-fill'); });
          document.getElementById('pick').addEventListener('change', (e) => { if (e.target.value === 'b') mark('ok-select'); });
          document.getElementById('hover').addEventListener('mouseenter', () => mark('ok-hover'));
          document.addEventListener('keydown', (e) => { if (e.key === 'Enter') mark('ok-key'); });
          addEventListener('scroll', () => { if (scrollY > 1000) mark('ok-scroll'); });
        </script></body></html>`);
    } else if (req.url === '/redirect') {
      res.statusCode = 302;
      res.setHeader('location', `http://localhost:${srv.address().port}/secret`);
      res.end();
    } else if (req.url === '/framed') {
      // An iframe pointing at the "blocked" host, present from page load.
      res.end(`<html><body><div id="marks">m</div><iframe src="http://localhost:${srv.address().port}/secret"></iframe></body></html>`);
    } else if (req.url === '/frame-ok') {
      res.end('<html><body><div id="marks">m</div><iframe srcdoc="<p>inline</p>"></iframe><iframe src="/next"></iframe></body></html>');
    } else if (req.url === '/popup') {
      res.end(`<html><body><div id="marks">m</div><a id="pop" target="_blank" href="/next">new tab</a></body></html>`);
    } else if (req.url === '/many') {
      res.end('<html><body><div id="marks">m</div>' + '<span>x</span>'.repeat(20000) + '</body></html>');
    } else if (req.url === '/next') {
      res.end('<html><body><h1 id="arrived">arrived</h1></body></html>');
    } else {
      res.end('<html><body><h1>ok</h1></body></html>');
    }
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${srv.address().port}`;
});

after(async () => {
  await browserMod.shutdown();
  srv.close();
  for (const dir of tmpDirs) fs.rmSync(dir, { recursive: true, force: true });
});

describe('browser idle lifecycle', () => {
  it('completes an operation longer than IDLE_TIMEOUT without the browser being killed', { timeout: 60_000 }, async () => {
    const orig = CONFIG.IDLE_TIMEOUT;
    CONFIG.IDLE_TIMEOUT = 1200; // scaled: real config is 60s idle vs up to 60s screencast
    try {
      const content = await takeScreencast({
        url: base, duration: 3, interval: 1,
        waitUntil: 'domcontentloaded', waitFor: 0,
      });
      assert.equal(content.length, 4); // frames at 0s, 1s, 2s, 3s
      assert.ok(content.every((c) => c.type === 'image'));
    } finally {
      CONFIG.IDLE_TIMEOUT = orig;
    }
  });

  it('re-arms the idle timer after operations so the browser still idle-closes', { timeout: 30_000 }, async () => {
    assert.ok(browserMod._test, 'browser.js should export _test helpers');
    const orig = CONFIG.IDLE_TIMEOUT;
    CONFIG.IDLE_TIMEOUT = 800;
    try {
      await takeScreenshot({
        url: base, width: 800, height: 600, fullPage: false,
        waitUntil: 'domcontentloaded', waitFor: 0,
      });
      assert.equal(browserMod._test.isBrowserRunning(), true, 'browser should still be up right after an operation');
      await new Promise((r) => setTimeout(r, 2500));
      assert.equal(browserMod._test.isBrowserRunning(), false, 'browser should idle-close after IDLE_TIMEOUT of inactivity');
    } finally {
      CONFIG.IDLE_TIMEOUT = orig;
    }
  });
});

describe('screencast animated WebP', () => {
  it('writes a genuinely animated WebP with per-frame delay matching the interval', { timeout: 60_000 }, async () => {
    const dir = makeTmpDir();
    const content = await takeScreencast({
      url: `${base}/anim`, duration: 2, interval: 2,
      waitUntil: 'domcontentloaded', waitFor: 0, directory: dir,
    });
    const webp = content.find((c) => c.type === 'text' && c.text.endsWith('.webp'));
    assert.ok(webp, 'screencast should produce a .webp when saving to a directory');
    const meta = await sharp(webp.text, { animated: true }).metadata();
    assert.equal(meta.pages, 2, 'WebP should contain one page per frame');
    assert.deepEqual(meta.delay, [2000, 2000], 'frame delay should match the capture interval');
  });
});

describe('full-page tiling output', () => {
  it('names all tiles of one capture with a shared timestamp prefix', { timeout: 60_000 }, async () => {
    const dir = makeTmpDir();
    const content = await takeScreenshot({
      url: `${base}/tall`, width: 1072, height: 1072, fullPage: true,
      waitUntil: 'domcontentloaded', waitFor: 0, directory: dir,
    });
    assert.ok(content.length >= 2, 'a 3000px page should produce multiple tiles');
    const prefixes = new Set(
      content.map((c) => path.basename(c.text).replace(/-tile-\d+\.png$/, ''))
    );
    assert.equal(prefixes.size, 1, `tiles of one capture should share a timestamp prefix, got: ${[...prefixes].join(', ')}`);
  });
});

describe('page actions', () => {
  const shot = (actions, extra = {}) => captureSelector({
    url: `${base}/interactive`, selector: '#marks', width: 800, height: 600,
    waitUntil: 'load', waitFor: 0, selectorTimeout: 2000, actions, ...extra,
  });
  const seen = (id) => ({ type: 'waitForSelector', selector: `#${id}`, timeout: 2000 });

  it('click, fill, press, hover and scrollTo reach the page as real input', { timeout: 60_000 }, async () => {
    const content = await shot([
      { type: 'click', text: 'Start Game' }, seen('ok-click'),
      { type: 'fill', selector: '#name', value: 'hello' }, seen('ok-fill'),
      { type: 'fill', selector: '#pick', value: 'b' }, seen('ok-select'),
      { type: 'press', key: 'Enter' }, seen('ok-key'),
      { type: 'hover', selector: '#hover' }, seen('ok-hover'),
      { type: 'scrollTo', selector: '#far' }, seen('ok-scroll'),
    ]);
    assert.equal(content.length, 1);
    assert.equal(content[0].type, 'image');
  });

  it('text matching prefers an exact label over one that only contains it', { timeout: 60_000 }, async () => {
    await shot([
      { type: 'click', text: '5×' }, seen('ok-speed-5'),
      { type: 'waitForSelector', selector: '#bad-speed', hidden: true, timeout: 300 },
    ]);
  });

  it('a click that navigates is followed, and the new page is captured', { timeout: 60_000 }, async () => {
    const content = await shot([{ type: 'click', selector: '#next' }, { type: 'waitForSelector', text: 'arrived' }], { selector: '#arrived' });
    assert.equal(content[0].type, 'image');
  });

  it('clearStorage + reload start the page from a clean slate', { timeout: 60_000 }, async () => {
    await shot([{ type: 'wait', ms: 50 }], { selector: '#count' }); // make sure storage is not empty
    await shot([
      { type: 'clearStorage' }, { type: 'reload' },
      { type: 'waitForSelector', selector: '#count', text: 'visits: 1', timeout: 2000 },
    ], { selector: '#count' });
  });

  it('reports which step failed when nothing matches', { timeout: 60_000 }, async () => {
    await assert.rejects(
      shot([{ type: 'wait', ms: 10 }, { type: 'click', text: 'No Such Button', timeout: 300 }]),
      /^Error: Action 2 \(click\): no visible element matched within 300ms$/
    );
  });

  it('stops a click from navigating to a blocked address before the request is sent', { timeout: 60_000 }, async () => {
    // The link points at this test server by a hostname we block for the test.
    CONFIG.BLOCKED_HOSTNAMES.push('localhost');
    try {
      secretHits = 0;
      await assert.rejects(
        shot([{ type: 'click', selector: '#out' }, { type: 'wait', ms: 500 }]),
        /Blocked URL/
      );
      assert.equal(secretHits, 0, 'the blocked navigation must never reach the server');
    } finally {
      CONFIG.BLOCKED_HOSTNAMES.pop();
    }
  });

  it('blocks an iframe to a blocked address, even one present at page load', { timeout: 60_000 }, async () => {
    CONFIG.BLOCKED_HOSTNAMES.push('localhost');
    try {
      secretHits = 0;
      await assert.rejects(
        captureSelector({ url: `${base}/framed`, selector: '#marks', width: 800, height: 600, waitUntil: 'load', waitFor: 800, selectorTimeout: 2000 }),
        /Blocked URL/
      );
      assert.equal(secretHits, 0, 'the blocked iframe must never reach the server');
    } finally {
      CONFIG.BLOCKED_HOSTNAMES.pop();
    }
  });

  it('leaves allowed and inline iframes alone', { timeout: 60_000 }, async () => {
    const content = await captureSelector({ url: `${base}/frame-ok`, selector: '#marks', width: 800, height: 600, waitUntil: 'load', waitFor: 300, selectorTimeout: 2000 });
    assert.equal(content[0].type, 'image');
  });

  it('stops a redirect to a blocked address before the request is sent, with no actions at all', { timeout: 60_000 }, async () => {
    CONFIG.BLOCKED_HOSTNAMES.push('localhost');
    try {
      secretHits = 0;
      await assert.rejects(
        takeScreenshot({ url: `${base}/redirect`, width: 800, height: 600, fullPage: false, waitUntil: 'load', waitFor: 0 }),
        /Blocked URL|ERR_BLOCKED_BY_CLIENT/
      );
      assert.equal(secretHits, 0, 'the redirect target must never be requested');
    } finally {
      CONFIG.BLOCKED_HOSTNAMES.pop();
    }
  });

  it('closes a tab opened by a click and still captures the original page', { timeout: 60_000 }, async () => {
    const content = await captureSelector({ url: `${base}/popup`, selector: '#marks', width: 800, height: 600, waitUntil: 'load', waitFor: 300, selectorTimeout: 2000, actions: [{ type: 'click', selector: '#pop' }, { type: 'wait', ms: 500 }] });
    assert.equal(content[0].type, 'image');
    const pages = await (await import('../../src/browser.js'))._test.pageCount();
    assert.equal(pages <= 1, true, `popup should be closed, ${pages} pages open`);
  });

  it('a broad selector that matches nothing fails within its timeout, not after scanning forever', { timeout: 60_000 }, async () => {
    const t = Date.now();
    await assert.rejects(
      captureSelector({ url: `${base}/many`, selector: '#marks', width: 800, height: 600, waitUntil: 'load', waitFor: 0, selectorTimeout: 2000, actions: [{ type: 'click', selector: '*', text: 'not on the page', timeout: 500 }] }),
      /Action 1 \(click\): no visible element matched within 500ms/
    );
    assert.ok(Date.now() - t < 8000, `took ${Date.now() - t}ms`);
  });

  it('rejects an invalid action list before opening a page', { timeout: 15_000 }, async () => {
    await assert.rejects(shot([{ type: 'evaluate', value: 'alert(1)' }]), /unknown type/);
  });

  it('works for take_screenshot and take_screencast too', { timeout: 60_000 }, async () => {
    const actions = [{ type: 'click', text: 'Start Game' }, seen('ok-click')];
    const one = await takeScreenshot({ url: `${base}/interactive`, width: 800, height: 600, fullPage: false, waitUntil: 'load', waitFor: 0, actions });
    assert.equal(one[0].type, 'image');
    const cast = await takeScreencast({ url: `${base}/interactive`, duration: 1, interval: 1, waitUntil: 'load', waitFor: 0, actions });
    assert.equal(cast.length, 2);
  });

  it('the CLI takes the same list as --actions JSON', { timeout: 60_000 }, async () => {
    const dir = makeTmpDir();
    const out = path.join(dir, 'el.png');
    const actions = JSON.stringify([{ type: 'click', text: 'Start Game' }]);
    const r = await runBin(['selector', `${base}/interactive`, '#ok-click', '--actions', actions, '-o', out], 40_000);
    assert.equal(r.code, 0, r.stderr);
    assert.ok(fs.existsSync(out));
    const bad = await runBin(['selector', `${base}/interactive`, '#start', '--actions', '{not json', '-o', out], 40_000);
    assert.notEqual(bad.code, 0);
    assert.match(bad.stderr, /--actions must be valid JSON/);
  });
});

describe('bin routing (restart.js)', () => {
  it('viewcap --help prints usage and exits instead of starting the server', { timeout: 15_000 }, async () => {
    const r = await runBin(['--help'], 10_000);
    assert.equal(r.timedOut, false, '--help must not hang as an MCP server');
    assert.equal(r.code, 0);
    assert.match(r.stdout, /Usage:/);
    assert.match(r.stdout, /capture/);
  });

  it('viewcap --version prints the package.json version and exits', { timeout: 15_000 }, async () => {
    const r = await runBin(['--version'], 10_000);
    assert.equal(r.timedOut, false, '--version must not hang as an MCP server');
    assert.equal(r.code, 0);
    assert.match(r.stdout.trim(), new RegExp(`^viewcap v${PKG.version.replaceAll('.', '\\.')} \\(Puppeteer v[\\d.]+\\)$`));
  });

  it('viewcap --allow-js capture <url> runs the CLI capture, not the server', { timeout: 90_000 }, async () => {
    const dir = makeTmpDir();
    const out = path.join(dir, 'cli-shot.png');
    const r = await runBin(['--allow-js', 'capture', `${base}/`, '-o', out], 60_000);
    assert.equal(r.timedOut, false, 'global flag before subcommand must still route to the CLI');
    assert.equal(r.code, 0, `CLI exited ${r.code}; stderr: ${r.stderr.slice(0, 300)}`);
    assert.ok(fs.existsSync(out), 'capture should write the output PNG');
  });
});
