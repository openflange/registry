import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { validateRegistry, formatProblem } from '../lib/registry.mjs';
import { tmpDir, writeTree, validRegistry, entry, publisher, manifestUrl, codes, SHA_A, SHA_B } from './helpers.mjs';

const errorsOf = (dir, opts) => codes(validateRegistry(dir, opts).problems);
const withEntry = (t, over, files = {}) => validRegistry(t, { 'pipes/$records/acme~2Fhello.yaml': entry('acme', 'hello', over), ...files });

test('a valid registry has no problems', (t) => {
  const r = validateRegistry(validRegistry(t));
  assert.deepEqual(r.problems, []);
  assert.deepEqual(r.entries.map((e) => e.id), ['acme/hello']);
});

test('all distribution types validate', (t) => {
  const v = (name) => [{ version: '1.0.0', manifest: `https://cdn.example.com/${name}/1.0.0/OPENFLANGE.md`, integrity: `sha256-${'1'.repeat(64)}` }];
  const dir = validRegistry(t, {
    'pipes/$records/acme~2Fn.yaml': entry('acme', 'n', { distribution: { type: 'npm', package: '@acme/pipe-n' }, versions: v('n') }),
    'pipes/$records/acme~2Fh.yaml': entry('acme', 'h', { distribution: { type: 'http', url: 'https://pipes.example.com/v1' }, versions: v('h') }),
    'pipes/$records/acme~2Fp.yaml': entry('acme', 'p', { distribution: { type: 'pypi', package: 'acme-pipe' }, versions: v('p') }),
    'pipes/$records/acme~2Fc.yaml': entry('acme', 'c', { distribution: { type: 'cran', package: 'acmePipe' }, versions: v('c') }),
    'pipes/$records/acme~2Fo.yaml': entry('acme', 'o', { distribution: { type: 'oci', url: 'https://ghcr.io/acme/pipe' }, versions: v('o') }),
  });
  assert.deepEqual(validateRegistry(dir).problems, []);
});

test('schema: missing required fields, unknown keys and wrong spec are rejected', (t) => {
  const e = entry();
  delete e.versions;
  assert.deepEqual(errorsOf(validRegistry(t, { 'pipes/$records/acme~2Fhello.yaml': e })), ['E_SCHEMA']);
  assert.ok(errorsOf(withEntry(t, { surprise: 1 })).includes('E_SCHEMA'));
  assert.ok(errorsOf(withEntry(t, { spec: 'openflange.org/registry/v9' })).includes('E_SCHEMA'));
  assert.ok(errorsOf(withEntry(t, { versions: [] })).includes('E_SCHEMA'));
  assert.deepEqual(errorsOf(withEntry(t, { 'x-acme-note': { anything: true } })), []);
});

test('schema: unknown distribution type is rejected', (t) => {
  assert.ok(errorsOf(withEntry(t, { distribution: { type: 'ftp', url: 'https://example.com/x' } })).includes('E_SCHEMA'));
  assert.ok(errorsOf(withEntry(t, { distribution: { type: 'npm' } })).includes('E_SCHEMA'));
  assert.ok(errorsOf(withEntry(t, { distribution: { type: 'npm', package: 'Bad Name' } })).includes('E_SCHEMA'));
});

test('file name must match publisher and name', (t) => {
  assert.deepEqual(errorsOf(validRegistry(t, { 'pipes/$records/acme~2Fhello.yaml': entry('acme', 'goodbye') })), ['E_FILENAME']);
  assert.deepEqual(errorsOf(validRegistry(t, { 'pipes/$records/acme~2Fhello.yaml': entry('other', 'hello') })), ['E_FILENAME']);
});

test('uppercase names, wrong extensions, undecodable names and stray files are rejected', (t) => {
  const R = 'pipes/$records';
  assert.ok(errorsOf(validRegistry(t, { [`${R}/acme~2FHello2.yaml`]: entry('acme', 'Hello2') })).includes('E_FILENAME'));
  assert.ok(errorsOf(validRegistry(t, { [`${R}/acme~2Fother.yml`]: entry('acme', 'other') })).includes('E_LAYOUT'));
  assert.ok(errorsOf(validRegistry(t, { [`${R}/acme~2Fnested/deep.yaml`]: entry('acme', 'deep') })).includes('E_LAYOUT'));
  assert.ok(errorsOf(validRegistry(t, { [`${R}/stray.yaml`]: entry('acme', 'stray') })).includes('E_FILENAME')); // no publisher in the key
  assert.ok(errorsOf(validRegistry(t, { [`${R}/acme~2fother.yaml`]: entry('acme', 'other') })).includes('E_FILENAME')); // ~2f is not the canonical encoding
  assert.ok(errorsOf(validRegistry(t, { [`${R}/acme other.yaml`]: entry('acme', 'other') })).includes('E_FILENAME'));
  assert.ok(errorsOf(validRegistry(t, { [`${R}/acme~2Fa~2Fb.yaml`]: entry('acme', 'a') })).includes('E_FILENAME')); // two slashes
  // the pre-inGitDB layout is refused, not silently ignored
  assert.ok(errorsOf(validRegistry(t, { 'pipes/acme/old.yaml': entry('acme', 'old') })).includes('E_LAYOUT'));
  assert.ok(errorsOf(validRegistry(t, { 'publishers/stray.yaml': publisher('stray') })).includes('E_LAYOUT'));
  // collection definitions and a collection README are part of the layout
  assert.deepEqual(errorsOf(validRegistry(t, { 'pipes/.collection/definition.yaml': 'x: 1\n', 'pipes/README.md': '# Pipes\n', 'publishers/.collection/definition.yaml': 'x: 1\n' })), []);
});

test('uniqueness is case-insensitive', (t) => {
  const dir = validRegistry(t, { 'pipes/$records/acme~2Fhello.yml': entry('acme', 'hello') });
  assert.ok(errorsOf(dir).includes('E_DUPLICATE'));
  // Case-only duplicates need a case-sensitive file system; skipped where unavailable.
  const dir2 = validRegistry(t);
  fs.writeFileSync(path.join(dir2, 'pipes/$records/Acme~2Fhello.yaml'), 'x: 1\n');
  if (fs.readdirSync(path.join(dir2, 'pipes/$records')).length === 2) assert.ok(errorsOf(dir2).includes('E_DUPLICATE'));
});

test('symbolic links are rejected and never followed', (t) => {
  const dir = validRegistry(t);
  fs.symlinkSync('/etc/hostname', path.join(dir, 'pipes/$records/acme~2Flink.yaml'));
  assert.ok(errorsOf(dir).includes('E_LAYOUT'));
});

test('unsafe YAML in an entry is rejected', (t) => {
  for (const text of ['a: &x 1\nb: *x\n', 'spec: openflange.org/registry/v0.1\nspec: again\n', 'x: !!js/function "f"\n', '- just\n- a list\n']) {
    assert.deepEqual(errorsOf(validRegistry(t, { 'pipes/$records/acme~2Fhello.yaml': text })), ['E_YAML']);
  }
});

test('versions must be SemVer, unique and ascending', (t) => {
  const v = (version, sha = SHA_A) => ({ version, manifest: manifestUrl('acme', 'hello', sha), revision: sha, integrity: `sha256-${'1'.repeat(64)}` });
  assert.deepEqual(errorsOf(withEntry(t, { versions: [v('0.1.0'), v('0.2.0', SHA_B), v('1.0.0-rc.1'), v('1.0.0')] })), []);
  assert.deepEqual(errorsOf(withEntry(t, { versions: [v('1.0')] })), ['E_VERSION']);
  assert.deepEqual(errorsOf(withEntry(t, { versions: [v('v1.0.0')] })), ['E_VERSION']);
  assert.deepEqual(errorsOf(withEntry(t, { versions: [v('0.1.0'), v('0.1.0')] })), ['E_VERSION']);
  assert.deepEqual(errorsOf(withEntry(t, { versions: [v('0.1.0+a'), v('0.1.0+b')] })), ['E_VERSION']);
  assert.deepEqual(errorsOf(withEntry(t, { versions: [v('0.2.0'), v('0.1.0')] })), ['E_VERSION']);
  assert.deepEqual(errorsOf(withEntry(t, { versions: [v('1.0.0'), v('1.0.0-rc.1')] })), ['E_VERSION']);
});

test('licence must look like SPDX', (t) => {
  assert.deepEqual(errorsOf(withEntry(t, { license: 'MIT OR Apache-2.0' })), []);
  assert.deepEqual(errorsOf(withEntry(t, { license: 'Apache 2.0' })), ['E_LICENSE']);
  assert.deepEqual(errorsOf(withEntry(t, { license: 'see LICENSE' })), ['E_LICENSE']);
});

test('git versions must be pinned to a full commit SHA', (t) => {
  const v = (manifest, revision) => ({ versions: [{ version: '0.1.0', manifest, ...(revision ? { revision } : {}), integrity: `sha256-${'1'.repeat(64)}` }] });
  const raw = (ref) => `https://raw.githubusercontent.com/acme/pipes/${ref}/hello/OPENFLANGE.md`;
  assert.deepEqual(errorsOf(withEntry(t, v(raw('main'), 'main'))), ['E_PIN']); // branch
  assert.deepEqual(errorsOf(withEntry(t, v(raw('v0.1.0'), 'v0.1.0'))), ['E_PIN']); // tag
  assert.deepEqual(errorsOf(withEntry(t, v(raw('aaaaaaa'), 'aaaaaaa'))), ['E_PIN']); // abbreviated
  assert.deepEqual(errorsOf(withEntry(t, v(raw(SHA_A)))), ['E_PIN']); // revision missing
  assert.deepEqual(errorsOf(withEntry(t, v(raw('main'), SHA_A))), ['E_PIN']); // URL not pinned
  assert.deepEqual(errorsOf(withEntry(t, v(raw(SHA_B), SHA_A))), ['E_PIN']); // URL pinned to another commit
  assert.deepEqual(errorsOf(withEntry(t, v(`https://raw.githubusercontent.com/mallory/pipes/${SHA_A}/hello/OPENFLANGE.md`, SHA_A))), ['E_PIN']); // someone else's repo
  assert.deepEqual(errorsOf(withEntry(t, v(raw(SHA_A.toUpperCase()), SHA_A.toUpperCase()))), ['E_PIN']);
});

test('unsafe references are rejected (never fetched)', (t) => {
  const bad = (manifest) => errorsOf(withEntry(t, { versions: [{ version: '0.1.0', manifest, revision: SHA_A, integrity: `sha256-${'1'.repeat(64)}` }] }));
  assert.ok(bad(`https://user:pw@raw.githubusercontent.com/acme/pipes/${SHA_A}/hello/OPENFLANGE.md`).includes('E_UNSAFE_URL'));
  assert.ok(bad(`https://169.254.169.254/${SHA_A}/OPENFLANGE.md`).includes('E_UNSAFE_URL'));
  assert.ok(bad(`https://localhost/${SHA_A}/OPENFLANGE.md`).includes('E_UNSAFE_URL'));
  assert.ok(bad(`https://raw.githubusercontent.com/acme/pipes/${SHA_A}/../../x/OPENFLANGE.md`).includes('E_UNSAFE_URL'));
  assert.ok(bad(`https://raw.githubusercontent.com/acme/pipes/${SHA_A}/hello/OPENFLANGE.md?token=abc`).includes('E_UNSAFE_URL'));
  assert.ok(bad(`https://raw.githubusercontent.com/acme/pipes/${SHA_A}/hello/README.md`).includes('E_UNSAFE_URL'));
  assert.ok(bad(`http://raw.githubusercontent.com/acme/pipes/${SHA_A}/hello/OPENFLANGE.md`).length > 0); // schema: https only
  assert.ok(errorsOf(withEntry(t, { distribution: { type: 'git', url: 'https://token@github.com/acme/pipes' } })).includes('E_UNSAFE_URL'));
  assert.ok(errorsOf(withEntry(t, { distribution: { type: 'git', url: 'https://10.0.0.8/acme/pipes' } })).includes('E_UNSAFE_URL'));
  assert.ok(errorsOf(withEntry(t, { distribution: { type: 'git', url: 'https://github.com/acme/pipes', path: '../../etc' } })).includes('E_PATH'));
  assert.ok(errorsOf(withEntry(t, { distribution: { type: 'git', url: 'git@github.com:acme/pipes.git' } })).includes('E_SCHEMA'));
});

test('deprecation shape', (t) => {
  assert.deepEqual(errorsOf(withEntry(t, { deprecated: true })), []);
  assert.deepEqual(errorsOf(withEntry(t, { deprecated: { reason: 'superseded' } })), []);
  assert.deepEqual(errorsOf(withEntry(t, { deprecated: { reason: 'superseded', replacedBy: 'acme/hello2' } }, { 'pipes/$records/acme~2Fhello2.yaml': entry('acme', 'hello2') })), []);
  assert.ok(errorsOf(withEntry(t, { deprecated: 'yes' })).includes('E_SCHEMA'));
  assert.ok(errorsOf(withEntry(t, { deprecated: { replacedBy: 'acme/hello2' } })).includes('E_SCHEMA')); // reason required
  assert.ok(errorsOf(withEntry(t, { deprecated: { reason: 'x', replacedBy: 'not an id' } })).includes('E_SCHEMA'));
  assert.deepEqual(errorsOf(withEntry(t, { deprecated: { reason: 'x', replacedBy: 'acme/hello' } })), ['E_DEPRECATION']); // itself
  const dangling = validateRegistry(withEntry(t, { deprecated: { reason: 'x', replacedBy: 'acme/gone' } })).problems;
  assert.deepEqual(codes(dangling), []);
  assert.deepEqual(codes(dangling, 'warning'), ['W_DEPRECATION']);
  const e = entry();
  e.versions[0].deprecated = { reason: 'security fix in 0.1.1' };
  assert.deepEqual(errorsOf(validRegistry(t, { 'pipes/$records/acme~2Fhello.yaml': e })), []);
});

test('publisher files: required, matching, well formed', (t) => {
  const dir = validRegistry(t);
  fs.rmSync(path.join(dir, 'publishers/$records/acme.yaml'));
  assert.deepEqual(errorsOf(dir), ['E_PUBLISHER']);
  assert.ok(errorsOf(validRegistry(t, { 'publishers/$records/acme.yaml': publisher('other') })).includes('E_FILENAME'));
  assert.ok(errorsOf(validRegistry(t, { 'publishers/$records/acme.yaml': publisher('acme', { owners: [] }) })).includes('E_SCHEMA'));
  assert.ok(errorsOf(validRegistry(t, { 'publishers/$records/acme.yaml': publisher('acme', { type: 'team' }) })).includes('E_SCHEMA'));
  assert.ok(errorsOf(validRegistry(t, { 'publishers/$records/acme.yaml': publisher('acme', { owners: ['Alice'] }) })).includes('E_SCHEMA'));
  assert.ok(errorsOf(validRegistry(t, { 'publishers/$records/bob.yaml': publisher('bob', { type: 'user', owners: ['bob', 'eve'] }) })).includes('E_PUBLISHER'));
  assert.deepEqual(errorsOf(validRegistry(t, { 'publishers/$records/bob.yaml': publisher('bob', { type: 'user', owners: ['bob'] }) })), []);
});

test('the unpublished marker is only accepted for allow-listed seed entries', (t) => {
  const dir = withEntry(t, { 'x-openflange-unpublished': { reason: 'trust me', integrity: 'placeholder' } });
  assert.deepEqual(errorsOf(dir, { unpublishedAllowlist: new Set() }), ['E_UNPUBLISHED']);
  const r = validateRegistry(dir, { unpublishedAllowlist: new Set(['acme/hello']) });
  assert.deepEqual(codes(r.problems), []);
  assert.deepEqual(codes(r.problems, 'warning'), ['W_UNPUBLISHED']);
});

test('CLI: exit codes and JSON output', (t) => {
  const cli = path.resolve(import.meta.dirname, '..', 'validate.mjs');
  const good = validRegistry(t);
  const out = JSON.parse(execFileSync(process.execPath, [cli, '--root', good, '--json'], { encoding: 'utf8' }));
  assert.equal(out.ok, true);
  assert.equal(out.entries, 1);
  const bad = withEntry(t, { license: 'nope nope' });
  const r = spawnSync(process.execPath, [cli, '--root', bad], { encoding: 'utf8' });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /ERROR {3}pipes\/\$records\/acme~2Fhello\.yaml: \[E_LICENSE\]/);
  assert.equal(spawnSync(process.execPath, [cli, '--bogus'], { encoding: 'utf8' }).status, 2);
});

test('the committed registry itself is valid', () => {
  const r = validateRegistry(path.resolve(import.meta.dirname, '..', '..'));
  assert.deepEqual(codes(r.problems), []);
  assert.ok(r.entries.length >= 5);
});

test('submitted strings cannot forge log lines or workflow commands', (t) => {
  const dir = withEntry(t, { license: 'MIT\n::error::forged\u001b[31m' });
  const lines = validateRegistry(dir).problems.map(formatProblem);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].includes('\n'), false);
  assert.equal(lines[0].includes('\u001b'), false);
  assert.match(lines[0], /MIT\\u000a::error::forged\\u001b/);
});

test('an unquoted publishedAt is refused (inGitDB would read a timestamp)', (t) => {
  const dir = validRegistry(t);
  const file = path.join(dir, 'pipes/$records/acme~2Fhello.yaml');
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /publishedAt/);
  fs.writeFileSync(file, text.replace(/publishedAt:\s*["']?(\d{4}-\d{2}-\d{2})["']?/, 'publishedAt: $1'));
  assert.ok(errorsOf(dir).includes('E_QUOTE'));
});
