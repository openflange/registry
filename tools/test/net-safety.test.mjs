import test from 'node:test';
import assert from 'node:assert/strict';
import { isBlockedAddress, checkSafeUrl, checkSafeRelativePath } from '../lib/net-safety.mjs';

test('private, loopback, link-local and special addresses are blocked', () => {
  for (const ip of [
    '127.0.0.1', '127.255.255.254', '10.0.0.1', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0', '224.0.0.1', '255.255.255.255', '198.18.0.1', '192.0.2.1',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', 'ff02::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '::ffff:a9fe:a9fe', '64:ff9b::7f00:1', '2001:db8::1', '2002:7f00:1::', '::7f00:1', 'fec0::1',
    'not-an-ip', '', undefined, '999.1.1.1',
  ]) {
    assert.equal(isBlockedAddress(ip), true, String(ip));
  }
});

test('public addresses are allowed', () => {
  for (const ip of ['8.8.8.8', '140.82.112.3', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '2a00:1450:4001::200e', '::ffff:8.8.8.8']) {
    assert.equal(isBlockedAddress(ip), false, ip);
  }
});

test('safe URLs pass', () => {
  for (const u of ['https://raw.githubusercontent.com/acme/pipes/' + 'a'.repeat(40) + '/hello/OPENFLANGE.md', 'https://github.com/acme/pipes', 'https://pipes.example.com:443/base']) {
    assert.deepEqual(checkSafeUrl(u), [], u);
  }
});

const UNSAFE = {
  'plain http': 'http://example.com/OPENFLANGE.md',
  'uppercase scheme trick': 'HTTPS://example.com/x',
  'file scheme': 'file:///etc/passwd',
  'git ssh scheme': 'git+ssh://git@github.com/acme/pipes',
  'credentials (user:pass)': 'https://user:pass@example.com/x',
  'credentials (token)': 'https://ghp_abcdef@github.com/acme/pipes',
  'empty userinfo': 'https://@example.com/x',
  'query string token': 'https://example.com/x?token=abc',
  fragment: 'https://example.com/x#frag',
  'non-default port': 'https://example.com:8443/x',
  'loopback IP': 'https://127.0.0.1/x',
  'private IP': 'https://10.1.2.3/x',
  'metadata IP': 'https://169.254.169.254/latest/meta-data/',
  'public IP literal': 'https://8.8.8.8/x',
  'IPv6 loopback': 'https://[::1]/x',
  'IPv6 mapped IPv4': 'https://[::ffff:127.0.0.1]/x',
  'decimal IPv4': 'https://2130706433/x',
  'hex IPv4': 'https://0x7f.0.0.1/x',
  'octal IPv4': 'https://0177.0.0.1/x',
  localhost: 'https://localhost/x',
  'localhost subdomain': 'https://foo.localhost/x',
  'trailing-dot localhost': 'https://localhost./x',
  'single-label host': 'https://intranet/x',
  '.local': 'https://printer.local/x',
  '.internal': 'https://metadata.google.internal/x',
  'path traversal': 'https://example.com/a/../../etc/passwd',
  'encoded traversal': 'https://example.com/a/%2e%2e/b',
  'encoded slash': 'https://example.com/a%2fb',
  'dot segment': 'https://example.com/a/./b',
  backslash: 'https://example.com\\@evil.com/x',
  'embedded whitespace': 'https://example.com/a b',
  'embedded newline': 'https://example.com/a\nb',
  'empty path segment': 'https://example.com//x',
  'not a string': 42,
};
for (const [label, u] of Object.entries(UNSAFE)) {
  test(`unsafe URL rejected: ${label}`, () => {
    assert.notDeepEqual(checkSafeUrl(u), []);
  });
}

test('relative paths: traversal and absolute paths are rejected', () => {
  assert.deepEqual(checkSafeRelativePath('examples/email/pipes/lowercase'), []);
  for (const p of ['../x', 'a/../../b', '/etc/passwd', 'a//b', './a', 'a\\b', 'C:/x', '~/x', '', 'a/\u0000b']) {
    assert.notDeepEqual(checkSafeRelativePath(p), [], JSON.stringify(p));
  }
});
