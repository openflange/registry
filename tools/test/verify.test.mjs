import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { validateRegistry } from '../lib/registry.mjs';
import { verifyManifests, checkManifestBytes, parseMirror, readFromMirror } from '../lib/verify.mjs';
import { hasAttributionLink, parseManifest, ManifestError } from '../lib/manifest.mjs';
import { tmpDir, writeTree, validRegistry, entry, manifestText, manifestUrl, integrityOf, codes, fakeNet, SHA_A } from './helpers.mjs';

const PREFIX = `https://raw.githubusercontent.com/acme/pipes/${SHA_A}/`;

function setup(t, manifest = manifestText(), entryOver = {}) {
  const e = entry('acme', 'hello', entryOver);
  if (!entryOver.versions) e.versions[0].integrity = integrityOf(manifest);
  const dir = validRegistry(t, { 'pipes/$records/acme~2Fhello.yaml': e });
  const checkout = writeTree(tmpDir(t), { 'hello/OPENFLANGE.md': manifest });
  const { entries, problems } = validateRegistry(dir, { unpublishedAllowlist: new Set(['acme/hello']) });
  assert.deepEqual(codes(problems), []);
  return { dir, checkout, entries, mirrors: [{ prefix: PREFIX, dir: checkout }] };
}
const verifyCodes = async (s, opts = {}) => codes((await verifyManifests(s.entries, { mirrors: s.mirrors, ...opts })).problems);

test('mirror: a correct manifest verifies offline', async (t) => {
  const s = setup(t);
  const r = await verifyManifests(s.entries, { mirrors: s.mirrors });
  assert.deepEqual(r.problems, []);
  assert.equal(r.verified, 1);
});

test('integrity mismatch is detected', async (t) => {
  const s = setup(t);
  fs.appendFileSync(path.join(s.checkout, 'hello/OPENFLANGE.md'), '\nextra line\n');
  assert.deepEqual(await verifyCodes(s), ['E_INTEGRITY']);
});

test('missing attribution link is detected', async (t) => {
  assert.deepEqual(await verifyCodes(setup(t, manifestText({ body: '# Hello\n\nNo link here.\n' }))), ['E_ATTRIBUTION']);
});

test('attribution link only counts when visible', () => {
  const yes = [
    'Built for [OpenFlange](https://openflange.org/).',
    'See [the standard](https://openflange.org/ "OpenFlange") for details.',
    'Autolink: <https://openflange.org/>',
    'Reference style: [OpenFlange][of]\n\n[of]: https://openflange.org/\n',
    'Collapsed reference: [OpenFlange][]\n\n[openflange]: https://openflange.org/\n',
    '```\ncode\n```\n\nAfter the fence: [OpenFlange](https://openflange.org/)\n',
  ];
  const no = [
    '',
    'https://openflange.org/ as bare text',
    '<!-- [OpenFlange](https://openflange.org/) -->',
    '<!--\n[OpenFlange](https://openflange.org/)\n-->\ntext',
    '<!-- unterminated [OpenFlange](https://openflange.org/)',
    '```md\n[OpenFlange](https://openflange.org/)\n```',
    '~~~\n[OpenFlange](https://openflange.org/)\n~~~',
    '````\n```\n[OpenFlange](https://openflange.org/)\n```\n````',
    '```\nunterminated fence\n[OpenFlange](https://openflange.org/)',
    'Inline code: `[OpenFlange](https://openflange.org/)`',
    'Double backticks: ``[OpenFlange](https://openflange.org/)``',
    '    [OpenFlange](https://openflange.org/)   (indented code block)',
    '[](https://openflange.org/)',
    '[ ](https://openflange.org/)',
    '![logo](https://openflange.org/)',
    '[OpenFlange](https://openflange.org)',
    '[OpenFlange](http://openflange.org/)',
    '[OpenFlange](https://openflange.org/docs)',
    '[OpenFlange](https://openflange.org.evil.example/)',
    '[OpenFlange](https://evil.example/?https://openflange.org/)',
    '[of]: https://openflange.org/\n\n(definition that nothing references)',
    '<a href="https://openflange.org/"></a>',
    '<script>[OpenFlange](https://openflange.org/)</script>',
  ];
  for (const md of yes) assert.equal(hasAttributionLink(md), true, md);
  for (const md of no) assert.equal(hasAttributionLink(md), false, md);
});

test('id and version must match the entry', async (t) => {
  assert.deepEqual(await verifyCodes(setup(t, manifestText({ id: 'other' }))), ['E_MANIFEST']);
  assert.deepEqual(await verifyCodes(setup(t, manifestText({ version: '0.2.0' }))), ['E_MANIFEST']);
  const wrongSpec = manifestText().replace('openflange.org/pipe/v0.1', 'openflange.org/pipe/v9');
  assert.deepEqual(await verifyCodes(setup(t, wrongSpec)), ['E_MANIFEST']);
});

test('unsafe frontmatter is rejected: aliases, tags, duplicate keys, no frontmatter', async (t) => {
  const fm = (yaml) => `---\n${yaml}\n---\n[OpenFlange](https://openflange.org/)\n`;
  for (const m of [
    fm('spec: openflange.org/pipe/v0.1\nid: hello\nversion: 0.1.0\na: &a [x]\nb: *a'),
    fm('spec: openflange.org/pipe/v0.1\nid: hello\nversion: 0.1.0\nboom: !!python/object/apply:os.system ["id"]'),
    fm('spec: openflange.org/pipe/v0.1\nid: hello\nid: hello\nversion: 0.1.0'),
    fm('- a\n- b'),
    '# No frontmatter\n\n[OpenFlange](https://openflange.org/)\n',
    '---\nspec: unterminated\n',
  ]) {
    assert.deepEqual(await verifyCodes(setup(t, m)), ['E_MANIFEST'], m);
  }
  assert.throws(() => parseManifest(Buffer.from([0x2d, 0x2d, 0x2d, 0x0a, 0xff, 0xfe, 0x0a, 0x2d, 0x2d, 0x2d, 0x0a])), ManifestError);
});

test('billion-laughs frontmatter is refused quickly', () => {
  let y = 'a0: &a0 ["x","x","x","x","x","x","x","x","x"]\n';
  for (let i = 1; i < 12; i++) y += `a${i}: &a${i} [${Array(9).fill(`*a${i - 1}`).join(',')}]\n`;
  const started = Date.now();
  const found = checkManifestBytes(Buffer.from(`---\n${y}---\nx\n`), { name: 'hello' }, { version: '0.1.0', integrity: 'sha256-x' });
  assert.ok(found.some((p) => p.code === 'E_MANIFEST'));
  assert.ok(Date.now() - started < 2000);
});

test('network path: manifests are fetched through the safe fetcher', async (t) => {
  const s = setup(t);
  const url = manifestUrl('acme', 'hello');
  const net = fakeNet({ dns: { 'raw.githubusercontent.com': ['185.199.108.133'] }, routes: { [url]: { body: manifestText() } } });
  const r = await verifyManifests(s.entries, { fetchOptions: net });
  assert.deepEqual(r.problems, []);
  assert.equal(net.requests.length, 1);

  const tampered = fakeNet({ dns: { 'raw.githubusercontent.com': ['185.199.108.133'] }, routes: { [url]: { body: manifestText() + 'tampered' } } });
  assert.deepEqual(codes((await verifyManifests(s.entries, { fetchOptions: tampered })).problems), ['E_INTEGRITY']);

  const missing = fakeNet({ dns: { 'raw.githubusercontent.com': ['185.199.108.133'] } });
  assert.deepEqual(codes((await verifyManifests(s.entries, { fetchOptions: missing })).problems), ['E_FETCH']);

  const rebound = fakeNet({ dns: { 'raw.githubusercontent.com': ['127.0.0.1'] }, routes: { [url]: { body: manifestText() } } });
  const res = await verifyManifests(s.entries, { fetchOptions: rebound });
  assert.deepEqual(codes(res.problems), ['E_FETCH']);
  assert.match(res.problems[0].message, /E_SSRF/);
  assert.equal(rebound.requests.length, 0);

  const redirecting = fakeNet({ dns: { 'raw.githubusercontent.com': ['185.199.108.133'], 'internal.example.com': ['10.0.0.1'] }, routes: { [url]: { status: 302, headers: { location: 'https://internal.example.com/x' } } } });
  const res2 = await verifyManifests(s.entries, { fetchOptions: redirecting });
  assert.match(res2.problems[0].message, /E_SSRF/);
});

test('oversized manifests are refused (network and mirror)', async (t) => {
  const s = setup(t);
  const url = manifestUrl('acme', 'hello');
  const big = Buffer.alloc(1024 * 1024 + 1, 0x20);
  const net = fakeNet({ dns: { 'raw.githubusercontent.com': ['185.199.108.133'] }, routes: { [url]: { body: big } } });
  const r = await verifyManifests(s.entries, { fetchOptions: net });
  assert.match(r.problems[0].message, /E_TOO_LARGE/);
  fs.writeFileSync(path.join(s.checkout, 'hello/OPENFLANGE.md'), big);
  const r2 = await verifyManifests(s.entries, { mirrors: s.mirrors });
  assert.match(r2.problems[0].message, /E_TOO_LARGE/);
});

test('--fetch-files restricts verification to the listed entries', async (t) => {
  const s = setup(t);
  let calls = 0;
  const fetchImpl = async () => {
    calls++;
    throw new Error('should not be called');
  };
  const r = await verifyManifests(s.entries, { only: new Set(['pipes/$records/acme~2Fother.yaml']), fetchImpl });
  assert.equal(calls, 0);
  assert.equal(r.verified, 0);
});

test('mirror parsing and path safety', (t) => {
  assert.deepEqual(parseMirror('https://x.example.com/a=/tmp/dir'), { prefix: 'https://x.example.com/a/', dir: '/tmp/dir' });
  assert.throws(() => parseMirror('http://x.example.com/=/tmp'), /https/);
  assert.throws(() => parseMirror('nonsense'), /expects/);
  const root = writeTree(tmpDir(t), { 'in/OPENFLANGE.md': 'inside', 'secret.txt': 'outside' });
  const mirrors = [{ prefix: 'https://m.example.com/', dir: path.join(root, 'in') }];
  assert.equal(readFromMirror('https://m.example.com/OPENFLANGE.md', mirrors).toString(), 'inside');
  assert.equal(readFromMirror('https://elsewhere.example.com/OPENFLANGE.md', mirrors), null);
  assert.throws(() => readFromMirror('https://m.example.com/../secret.txt', mirrors), /plain relative path/);
  fs.symlinkSync(path.join(root, 'secret.txt'), path.join(root, 'in', 'link.md'));
  assert.throws(() => readFromMirror('https://m.example.com/link.md', mirrors), /escapes/);
  assert.throws(() => readFromMirror('https://m.example.com/missing.md', mirrors), /not found/);
});

test('unpublished seed entries: skipped without a mirror, verified with one, placeholders never verified', async (t) => {
  const marker = { reason: 'not published', revision: 'placeholder', integrity: 'local-file' };
  const s = setup(t, manifestText(), { 'x-openflange-unpublished': marker });
  const fetchImpl = async () => {
    throw new Error('must not reach the network');
  };
  const skipped = await verifyManifests(s.entries, { fetchImpl });
  assert.deepEqual(codes(skipped.problems), []);
  assert.deepEqual(codes(skipped.problems, 'warning'), ['W_UNPUBLISHED']);
  assert.equal(skipped.skipped, 1);
  const verified = await verifyManifests(s.entries, { mirrors: s.mirrors, fetchImpl });
  assert.equal(verified.verified, 1);
  fs.appendFileSync(path.join(s.checkout, 'hello/OPENFLANGE.md'), 'drift');
  assert.deepEqual(codes((await verifyManifests(s.entries, { mirrors: s.mirrors, fetchImpl })).problems), ['E_INTEGRITY']);
  s.entries[0].data['x-openflange-unpublished'] = { ...marker, integrity: 'placeholder' };
  const ph = await verifyManifests(s.entries, { mirrors: s.mirrors, fetchImpl });
  assert.deepEqual(codes(ph.problems), []);
  assert.equal(ph.skipped, 1);
});

test('CLI: validate --fetch --mirror verifies offline and fails on a mismatch', (t) => {
  const s = setup(t);
  const cli = path.resolve(import.meta.dirname, '..', 'validate.mjs');
  const args = [cli, '--root', s.dir, '--fetch', '--mirror', `${PREFIX}=${s.checkout}`];
  const ok = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(ok.status, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /1 manifest\(s\) verified/);
  fs.appendFileSync(path.join(s.checkout, 'hello/OPENFLANGE.md'), 'x');
  const bad = spawnSync(process.execPath, args, { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stdout, /E_INTEGRITY/);
});
