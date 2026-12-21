// Tests for the fixes made after the December 2026 security audit.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { _test } from '../src/capture.js';
import { captureSelector } from '../src/capture.js';
import { launchArgs, launchOptions, sandboxDisabledByEnv } from '../src/browser.js';
import { usesSelectorExtension } from '../src/actions.js';

const { navigationPolicy, isLoopbackUrl, isLoopbackAddress, validateOutputDir } = _test;

describe('loopback classification', () => {
  for (const a of ['127.0.0.1', '127.8.9.10', '::1', '[::1]', '::ffff:127.0.0.1', '::ffff:7f00:1']) {
    it(`${a} is this machine`, () => assert.equal(isLoopbackAddress(a), true));
  }
  for (const a of ['8.8.8.8', '10.0.0.1', '128.0.0.1', '2606:4700:4700::1111', '', 'localhost', undefined]) {
    it(`${String(a) || '(empty)'} is not a loopback address`, () => assert.equal(isLoopbackAddress(a), false));
  }
  for (const u of ['http://localhost:3000/', 'http://app.localhost/', 'http://127.0.0.1/', 'http://[::1]:8080/x', 'http://2130706433/', 'http://0x7f.1/']) {
    it(`${u} leads to this machine`, async () => assert.equal(await isLoopbackUrl(u), true));
  }
  for (const u of ['http://93.184.216.34/', 'http://8.8.8.8/', 'not a url']) {
    it(`${u} does not`, async () => assert.equal(await isLoopbackUrl(u), false));
  }
});

describe('navigationPolicy: a public page cannot take a capture to this machine', () => {
  it('a capture of a public address refuses loopback navigations', async () => {
    const p = await navigationPolicy('http://93.184.216.34/');
    assert.equal(p.local, false);
    await assert.rejects(() => p.validate('http://localhost:3000/admin'), /Blocked URL/);
    await assert.rejects(() => p.validate('http://127.0.0.1:8080/'), /Blocked URL/);
    await assert.rejects(() => p.validate('http://[::1]/'), /Blocked URL/);
    assert.equal(p.isBlockedAddress('127.0.0.1'), true);
    assert.equal(p.isBlockedAddress('::1'), true);
    assert.equal(p.isBlockedAddress('93.184.216.34'), false);
    assert.equal(await p.validate('http://93.184.216.34/next'), 'http://93.184.216.34/next');
  });

  it('and does not send subresource requests to this machine or a private address', async () => {
    const p = await navigationPolicy('http://93.184.216.34/');
    assert.equal(await p.allowsSubresource('http://127.0.0.1:9200/_cat/indices'), false);
    assert.equal(await p.allowsSubresource('http://localhost/x.png'), false);
    assert.equal(await p.allowsSubresource('http://192.168.1.1/x.png'), false);
    assert.equal(await p.allowsSubresource('http://169.254.169.254/latest/meta-data/'), false);
    assert.equal(await p.allowsSubresource('http://metadata.google.internal/'), false);
    assert.equal(await p.allowsSubresource('ws://127.0.0.1:9229/'), false);
    assert.equal(await p.allowsSubresource('wss://192.168.1.1/'), false);
    assert.equal(await p.allowsSubresource('wss://93.184.216.34/socket'), true);
    assert.equal(await p.allowsSubresource('http://93.184.216.34/a.css'), true);
    assert.equal(await p.allowsSubresource('data:image/png;base64,AAAA'), true);
  });

  it('a capture pointed at this machine is left as it was', async () => {
    const p = await navigationPolicy('http://localhost:3000/');
    assert.equal(p.local, true);
    assert.equal(await p.validate('http://127.0.0.1:3001/api'), 'http://127.0.0.1:3001/api');
    assert.equal(p.isBlockedAddress('127.0.0.1'), false);
    assert.equal(await p.allowsSubresource('http://192.168.1.1/x.png'), true);
    // Private addresses stay refused as navigations, local capture or not.
    await assert.rejects(() => p.validate('http://169.254.169.254/'), /Blocked URL/);
    assert.equal(p.isBlockedAddress('10.0.0.1'), true);
  });
});

describe('output directory: inside the home folder by path, not by prefix', () => {
  it('refuses a sibling folder whose name starts with the home folder\'s', () => {
    assert.throws(() => validateOutputDir(os.homedir() + '-other/shots'), /outside allowed paths/);
    assert.throws(() => validateOutputDir('/tmpfoo/shots'), /outside allowed paths/);
  });
  it('accepts a folder inside the home folder', () => {
    const dir = path.join(os.tmpdir(), 'viewcap-audit-test');
    assert.ok(validateOutputDir(path.join(os.homedir(), '.viewcap-audit-test-dir')).length > 0);
    assert.ok(typeof dir === 'string');
  });
});

describe('capture_selector takes plain CSS only', () => {
  for (const s of ['::-p-xpath(//p)', '::-p-text(para)', 'div >>> p', 'xpath=//p', 'text/hello', 'aria/Submit']) {
    it(`refuses ${s}`, async () => {
      assert.equal(usesSelectorExtension(s), true);
      await assert.rejects(() => captureSelector({ url: 'http://localhost:9/', selector: s }), /plain CSS/);
    });
  }
  for (const s of ['#main', 'nav > a.link', 'input[type="text"]', 'p::first-line']) {
    it(`accepts ${s}`, () => assert.equal(usesSelectorExtension(s), false));
  }
});

describe('downloads', () => {
  it('are denied in every launch', () => {
    assert.deepEqual(launchOptions().downloadBehavior, { policy: 'deny' });
    assert.deepEqual(launchOptions({ sandbox: false }).downloadBehavior, { policy: 'deny' });
  });
});

describe('Chromium sandbox', () => {
  it('is on by default, on every platform', () => {
    assert.equal(launchArgs().some((a) => a.includes('no-sandbox')), false);
  });
  it('is turned off only on request', () => {
    assert.ok(launchArgs({ sandbox: false }).includes('--no-sandbox'));
    assert.equal(sandboxDisabledByEnv({}), false);
    assert.equal(sandboxDisabledByEnv({ VIEWCAP_NO_SANDBOX: '0' }), false);
    assert.equal(sandboxDisabledByEnv({ VIEWCAP_NO_SANDBOX: '1' }), true);
    assert.equal(sandboxDisabledByEnv({ VIEWCAP_NO_SANDBOX: 'true' }), true);
  });
});
