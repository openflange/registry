import test from 'node:test';
import assert from 'node:assert/strict';
import { parseYamlSafe, YamlSafeError } from '../lib/yaml-safe.mjs';
import { parseSemver, compareSemver, pickLatest } from '../lib/semver.mjs';
import { looksLikeSpdx } from '../lib/spdx.mjs';

test('safe YAML accepts plain core-schema documents', () => {
  assert.deepEqual(parseYamlSafe('a: 1\nb: [x, y]\nv: 0.1.0\nd: 2026-12-03\n'), { a: 1, b: ['x', 'y'], v: '0.1.0', d: '2026-12-03' });
});

for (const [label, src] of [
  ['duplicate keys', 'a: 1\na: 2\n'],
  ['aliases (billion laughs)', 'a: &x [1]\nb: *x\n'],
  ['anchors without alias', 'a: &x 1\n'],
  ['custom tags', 'a: !!js/function "x"\n'],
  ['local tags', 'a: !foo 1\n'],
  ['binary tag', 'a: !!binary aGk=\n'],
  ['merge keys', '<<: {a: 1}\nb: 2\n'],
  ['multiple documents', 'a: 1\n---\nb: 2\n'],
  ['non-string keys', '? [1, 2]\n: 3\n'],
  ['__proto__ keys', '__proto__: {x: 1}\n'],
  ['syntax errors', 'a: [1, 2\n'],
]) {
  test(`safe YAML rejects ${label}`, () => {
    assert.throws(() => parseYamlSafe(src), YamlSafeError);
  });
}

test('safe YAML enforces the size limit', () => {
  assert.throws(() => parseYamlSafe(`a: "${'x'.repeat(2000)}"`, { maxBytes: 1000 }), /exceeds/);
});

test('SemVer parsing and precedence', () => {
  for (const bad of ['1', '1.0', 'v1.0.0', '01.0.0', '1.0.0-', '1.0.0-01', '1.0.0+', ' 1.0.0', 1.0]) assert.equal(parseSemver(bad), null, String(bad));
  const sorted = ['1.0.0-alpha', '1.0.0-alpha.1', '1.0.0-alpha.beta', '1.0.0-beta', '1.0.0-beta.2', '1.0.0-beta.11', '1.0.0-rc.1', '1.0.0', '1.0.1', '1.10.0', '2.0.0'];
  for (let i = 1; i < sorted.length; i++) assert.equal(compareSemver(sorted[i - 1], sorted[i]), -1, `${sorted[i - 1]} < ${sorted[i]}`);
  assert.equal(compareSemver('1.0.0+a', '1.0.0+b'), 0);
});

test('latest prefers non-deprecated stable versions', () => {
  const v = (version, deprecated) => ({ version, deprecated });
  assert.equal(pickLatest([v('0.1.0'), v('0.2.0'), v('0.3.0-rc.1')]).version, '0.2.0');
  assert.equal(pickLatest([v('0.1.0'), v('0.2.0', true)]).version, '0.1.0');
  assert.equal(pickLatest([v('0.1.0'), v('0.2.0', { reason: 'bad' })]).version, '0.1.0');
  assert.equal(pickLatest([v('0.1.0-a'), v('0.1.0-b')]).version, '0.1.0-b');
  assert.equal(pickLatest([v('0.1.0', true), v('0.2.0', true)]).version, '0.2.0');
});

test('SPDX-looking licence expressions', () => {
  for (const ok of ['Apache-2.0', 'MIT', 'MIT OR Apache-2.0', '(MIT AND BSD-3-Clause) OR GPL-2.0-or-later', 'GPL-2.0-only WITH Classpath-exception-2.0', 'LicenseRef-Proprietary', 'GPL-2.0+']) {
    assert.equal(looksLikeSpdx(ok), true, ok);
  }
  for (const bad of ['', 'Apache 2.0', 'MIT OR', 'OR MIT', '(MIT', 'MIT)', 'MIT and Apache-2.0', 'see LICENSE file', 'MIT, Apache-2.0', 'https://example.com/licence', 'MIT WITH']) {
    assert.equal(looksLikeSpdx(bad), false, bad);
  }
});
