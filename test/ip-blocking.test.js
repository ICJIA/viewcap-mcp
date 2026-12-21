import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { _test } from '../src/capture.js';
import { CONFIG } from '../src/config.js';

const { isBlockedIp, isBlockedAddress } = _test;

describe('isBlockedIp', () => {
  it('does not block localhost', async () => {
    assert.equal(await isBlockedIp('localhost'), false);
  });

  it('does not block 127.0.0.1', async () => {
    assert.equal(await isBlockedIp('127.0.0.1'), false);
  });

  it('does not block ::1', async () => {
    assert.equal(await isBlockedIp('::1'), false);
  });

  it('does not block [::1]', async () => {
    assert.equal(await isBlockedIp('[::1]'), false);
  });

  it('blocks unresolvable hostnames (fail closed)', async () => {
    assert.equal(await isBlockedIp('this-will-never-resolve-viewcap-test.invalid'), true);
  });

  it('does not block normal external hostnames', async () => {
    // example.com resolves to 93.184.215.14 — not in blocked ranges
    assert.equal(await isBlockedIp('example.com'), false);
  });
});

describe('BLOCKED_IP_PREFIXES coverage', () => {
  it('includes IPv4 link-local (169.254.x)', () => {
    assert.ok(CONFIG.BLOCKED_IP_PREFIXES.includes('169.254.'));
  });

  it('includes RFC1918 Class A (10.x)', () => {
    assert.ok(CONFIG.BLOCKED_IP_PREFIXES.includes('10.'));
  });

  it('includes RFC1918 Class B (172.16-31.x)', () => {
    for (let i = 16; i <= 31; i++) {
      assert.ok(
        CONFIG.BLOCKED_IP_PREFIXES.includes(`172.${i}.`),
        `Missing 172.${i}.`
      );
    }
  });

  it('includes RFC1918 Class C (192.168.x)', () => {
    assert.ok(CONFIG.BLOCKED_IP_PREFIXES.includes('192.168.'));
  });

  it('includes IPv6 unique-local (fd00:)', () => {
    assert.ok(CONFIG.BLOCKED_IP_PREFIXES.includes('fd00:'));
  });

  it('includes IPv6 link-local (fe80:)', () => {
    assert.ok(CONFIG.BLOCKED_IP_PREFIXES.includes('fe80:'));
  });

  it('prefix matching works for all blocked ranges', () => {
    const testIPs = [
      '169.254.169.254',
      '10.0.0.1',
      '10.255.255.255',
      '172.16.0.1',
      '172.31.255.255',
      '192.168.0.1',
      '192.168.255.255',
      'fd00::1',
      'fe80::1',
    ];
    for (const ip of testIPs) {
      const blocked = CONFIG.BLOCKED_IP_PREFIXES.some(prefix => ip.startsWith(prefix));
      assert.ok(blocked, `Expected ${ip} to be blocked`);
    }
  });

  it('does not block public IPs', () => {
    const publicIPs = [
      '93.184.215.14',   // example.com
      '8.8.8.8',         // Google DNS
      '1.1.1.1',         // Cloudflare DNS
      '172.15.0.1',      // Just outside 172.16-31 range
      '172.32.0.1',      // Just outside 172.16-31 range
      '11.0.0.1',        // Not 10.x
      '193.168.0.1',     // Not 192.168.x
    ];
    for (const ip of publicIPs) {
      const blocked = CONFIG.BLOCKED_IP_PREFIXES.some(prefix => ip.startsWith(prefix));
      assert.ok(!blocked, `Expected ${ip} to NOT be blocked`);
    }
  });
});

describe('isBlockedAddress — numeric classification', () => {
  const blocked = [
    '169.254.169.254', '10.0.0.1', '10.255.255.255', '172.16.0.1', '172.31.255.255', '192.168.1.1',
    // unique-local is fc00::/7, not only fd00:
    'fc00::1', 'fd12:3456::1', 'fdff:ffff::1',
    // link-local is fe80::/10: fe80: through febf:
    'fe80::1', 'fe90::1', 'febf::1',
    // IPv4-mapped IPv6, dotted and hex, upper and lower case
    '::ffff:10.0.0.1', '::ffff:169.254.169.254', '::ffff:a00:1', '::FFFF:A9FE:A9FE', '::ffff:c0a8:101',
    '0:0:0:0:0:ffff:10.0.0.1', '0:0:0:0:0:ffff:a00:1',
    // other non-public IPv4
    '0.0.0.0', '0.1.2.3', '198.18.0.1', '198.19.255.255',
    // IPv4 carried inside NAT64 and 6to4 addresses
    '64:ff9b::a00:1', '64:ff9b::10.0.0.1', '64:ff9b::a9fe:a9fe', '2002:a00:1::1', '2002:c0a8:101::', '2002:a9fe:a9fe::1',
    // local-use NAT64 prefix is refused whole
    '64:ff9b:1::a9fe:a9fe', '64:ff9b:1::a00:1', '64:ff9b:1::808:808',
    // zone id does not hide a link-local address
    'fe80::1%en0',
    // in brackets, as Chromium reports the address a response came from: still judged by the address
    '[fe80::1]', '[fc00::1]', '[::ffff:10.0.0.1]', '[64:ff9b:1::a00:1]',
    // not an address at all: fail closed
    '', 'not-an-ip', '10.0.0', '999.1.1.1', '[]', '[not-an-ip]', '[10.0.0.1', '[127.0.0.1]',
  ];
  const allowed = [
    '127.0.0.1', '::1', '93.184.215.14', '8.8.8.8', '172.15.255.255', '172.32.0.1', '11.0.0.1',
    '2606:2800:220:1:248:1893:25c8:1946', 'fec0::1', '::ffff:8.8.8.8', '::ffff:808:808',
    // NAT64 / 6to4 wrapping a public address stays allowed
    '64:ff9b::808:808', '64:ff9b::8.8.8.8', '2002:808:808::1', '198.17.255.255', '198.20.0.1', '1.0.0.1',
    // in brackets, as Chromium reports them: IPv6 loopback and a public IPv6 address
    '[::1]', '[2606:2800:220:1:248:1893:25c8:1946]',
  ];
  for (const ip of blocked) {
    it(`blocks ${ip || '(empty)'}`, () => assert.equal(isBlockedAddress(ip), true));
  }
  for (const ip of allowed) {
    it(`allows ${ip}`, () => assert.equal(isBlockedAddress(ip), false));
  }
});
