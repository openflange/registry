import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { generateSeeds, PLACEHOLDER_REVISION, PLACEHOLDER_INTEGRITY } from '../lib/seed.mjs';
import { validateRegistry } from '../lib/registry.mjs';
import { verifyManifests } from '../lib/verify.mjs';
import { parseYamlSafe } from '../lib/yaml-safe.mjs';
import { tmpDir, writeTree, publisher, integrityOf, codes } from './helpers.mjs';

const LINK = 'Part of [OpenFlange](https://openflange.org/).\n';
const LOWER = `---\nspec: openflange.org/pipe/v0.1\nid: lowercase\nversion: 0.1.0\ntitle: Lowercase\ndescription: Lower-cases strings\nlicense: Apache-2.0\nkeywords: [text]\ninputs:\n  text: {schema: {format: json-schema, definition: {type: string}}}\noutputs:\n  text: {schema: {format: json-schema, definition: {type: string}}}\nimplementation: {type: expression, language: starlark, expression: text.lower()}\n---\n# Lowercase\n\n${LINK}`;
const RSUM = `---\nspec: openflange.org/pipe/v0.1\nid: r-summary\nversion: 0.2.0\ntitle: R summary\nlicense: Apache-2.0\nscope: dataset\ninputs:\n  values: {kind: values}\noutputs:\n  summary: {kind: records}\n  report: {kind: text}\nimplementation: {type: executable, command: [Rscript, --vanilla, summary.R], stdin: values, stdout: summary}\npermissions: {subprocess: true}\n---\n# R summary\n\n${LINK}`;
const COMPOSITE = `---\nspec: openflange.org/pipe/v0.1\nid: normalize\nversion: 0.1.0\ninputs:\n  email: {kind: values}\noutputs:\n  email: {kind: values}\nimplementation: {type: pipeline, path: pipeline.yaml}\n---\n${LINK}`;
const PIPELINE = 'nodes:\n  lowercase:\n    pipe: ./pipes/lowercase\n    inputs: {text: inputs.email}\n  stats:\n    pipe: ./pipes/r-summary\n  limit:\n    pipe: std:limit\noutputs:\n  email: {from: lowercase.outputs.text}\n';

const config = {
  publisher: 'openflange',
  repository: 'https://github.com/openflange/openflange-go',
  pipes: [
    { name: 'lowercase', path: 'examples/email/pipes/lowercase', fallback: { title: 'fallback title' } },
    { name: 'r-summary', path: 'examples/wrong/place', fallback: {} },
    { name: 'normalize', path: 'examples/email', fallback: {} },
    { name: 'ghost', path: 'examples/ghost', fallback: { version: '0.1.0', title: 'Ghost', description: 'Not written yet.', license: 'Apache-2.0', languages: ['go'], runtimes: ['go'] } },
  ],
};

function checkout(t) {
  return writeTree(tmpDir(t), {
    'examples/email/OPENFLANGE.md': COMPOSITE,
    'examples/email/pipeline.yaml': PIPELINE,
    'examples/email/pipes/lowercase/OPENFLANGE.md': LOWER,
    'examples/email/pipes/r-summary/OPENFLANGE.md': RSUM,
    'examples/email/pipes/r-summary/summary.R': 'stop("never executed by the registry")\n',
  });
}
const byName = (seeds) => Object.fromEntries(seeds.map((s) => [s.name, { ...s, data: parseYamlSafe(s.text) }]));

test('seed entries are derived from local manifests', (t) => {
  const src = checkout(t);
  const s = byName(generateSeeds(config, src));
  const lower = s.lowercase.data;
  assert.equal(s.lowercase.status, 'local-file');
  assert.equal(lower.title, 'Lowercase');
  assert.equal(lower.description, 'Lower-cases strings');
  assert.deepEqual([lower.languages, lower.runtimes, lower.mediaTypes], [['starlark'], ['starlark'], ['application/x-ndjson']]);
  assert.deepEqual(lower.distribution, { type: 'git', url: 'https://github.com/openflange/openflange-go', path: 'examples/email/pipes/lowercase' });
  assert.equal(lower.versions[0].integrity, integrityOf(LOWER));
  assert.equal(lower.versions[0].revision, PLACEHOLDER_REVISION);
  assert.deepEqual(lower['x-openflange-unpublished'].revision, 'placeholder');
  assert.equal(lower.versions[0].publishedAt, undefined);
  assert.match(s.lowercase.text, /^# SEED ENTRY — NOT YET RESOLVABLE/);

  // discovered by manifest id when not at the configured path
  const r = s['r-summary'];
  assert.equal(r.path, 'examples/email/pipes/r-summary');
  assert.equal(r.data.versions[0].version, '0.2.0');
  assert.deepEqual(r.data.languages, ['r']);
  assert.deepEqual(r.data.runtimes, ['rscript', 'subprocess']);
  assert.deepEqual(r.data.mediaTypes, ['application/x-ndjson', 'text/plain; charset=utf-8']);

  // composite: traits are the union of its local children
  assert.deepEqual(s.normalize.data.languages, ['r', 'starlark']);
  assert.deepEqual(s.normalize.data.runtimes, ['rscript', 'starlark', 'subprocess']);

  // no manifest: clearly marked placeholder
  assert.equal(s.ghost.status, 'placeholder');
  assert.equal(s.ghost.data.versions[0].integrity, PLACEHOLDER_INTEGRITY);
  assert.equal(s.ghost.data['x-openflange-unpublished'].integrity, 'placeholder');
  assert.match(s.ghost.text, /^# PLACEHOLDER SEED ENTRY — NOT RESOLVABLE/);
});

test('a missing checkout yields only placeholders', (t) => {
  const seeds = generateSeeds(config, path.join(tmpDir(t), 'does-not-exist'));
  assert.deepEqual(seeds.map((s) => s.status), ['placeholder', 'placeholder', 'placeholder', 'placeholder']);
});

test('generated seeds validate, and verify offline against the checkout through --mirror', async (t) => {
  const src = checkout(t);
  const seeds = generateSeeds(config, src);
  const root = writeTree(tmpDir(t), { 'publishers/$records/openflange.yaml': publisher('openflange'), ...Object.fromEntries(seeds.map((s) => [s.file, s.text])) });
  const allow = new Set(seeds.map((s) => `openflange/${s.name}`));
  const r = validateRegistry(root, { unpublishedAllowlist: allow });
  assert.deepEqual(codes(r.problems), []);
  const mirrors = [{ prefix: `https://raw.githubusercontent.com/openflange/openflange-go/${PLACEHOLDER_REVISION}/`, dir: src }];
  const v = await verifyManifests(r.entries, { mirrors, fetchImpl: async () => assert.fail('network must not be used') });
  assert.deepEqual(codes(v.problems), []);
  assert.equal(v.verified, 3);
  assert.equal(v.skipped, 1); // ghost
});

test('a committed manifest gets the local HEAD as revision; a modified one does not', (t) => {
  const src = checkout(t);
  const git = (...a) => spawnSync('git', ['-C', src, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
  if (git('init', '-q').status !== 0) return t.skip('git not available');
  git('add', '.');
  assert.equal(git('commit', '-q', '-m', 'init').status, 0);
  const head = git('rev-parse', 'HEAD').stdout.trim();
  let s = byName(generateSeeds(config, src));
  assert.equal(s.lowercase.status, 'local-commit');
  assert.equal(s.lowercase.data.versions[0].revision, head);
  assert.ok(s.lowercase.data.versions[0].manifest.includes(`/${head}/examples/email/pipes/lowercase/OPENFLANGE.md`));
  fs.appendFileSync(path.join(src, 'examples/email/pipes/lowercase/OPENFLANGE.md'), '\nlocal edit\n');
  s = byName(generateSeeds(config, src));
  assert.equal(s.lowercase.status, 'local-file');
  assert.equal(s.lowercase.data.versions[0].revision, PLACEHOLDER_REVISION);
});

test('CLI: writes files, --check detects drift', (t) => {
  const src = checkout(t);
  const root = tmpDir(t);
  const cfg = path.join(tmpDir(t), 'seed.json');
  fs.writeFileSync(cfg, JSON.stringify(config));
  const cli = path.resolve(import.meta.dirname, '..', 'seed-from-local.mjs');
  const run = (...extra) => spawnSync(process.execPath, [cli, '--source', src, '--config', cfg, '--root', root, ...extra], { encoding: 'utf8' });
  const first = run();
  assert.equal(first.status, 0, first.stderr);
  assert.match(first.stdout, /--mirror https:\/\/raw\.githubusercontent\.com\/openflange\/openflange-go\/0{40}\/=/);
  assert.ok(fs.existsSync(path.join(root, 'pipes/$records/openflange~2Flowercase.yaml')));
  assert.equal(run('--check').status, 0);
  fs.appendFileSync(path.join(src, 'examples/email/pipes/lowercase/OPENFLANGE.md'), 'drift\n');
  assert.equal(run('--check').status, 1);
});

// ---- --published: entries for a repository that IS public ----
import { main as seedMain } from '../seed-from-local.mjs';

function committedCheckout(t) {
  const src = checkout(t);
  const git = (...a) => spawnSync('git', ['-C', src, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8' });
  if (git('init', '-q').status !== 0) return null;
  git('add', '.');
  git('commit', '-q', '-m', 'init');
  return { src, head: git('rev-parse', 'HEAD').stdout.trim() };
}
const publishedConfig = { ...config, pipes: config.pipes.filter((p) => p.name !== 'ghost') };
const sink = () => {
  const chunks = [];
  return { write: (s) => chunks.push(s), text: () => chunks.join('') };
};
// Serves the checkout as raw.githubusercontent.com would; `tamper` changes the bytes of matching URLs.
const rawHost = (src, head, { tamper = () => false, calls = [] } = {}) => async (url) => {
  calls.push(url);
  const prefix = `https://raw.githubusercontent.com/openflange/openflange-go/${head}/`;
  if (!url.startsWith(prefix)) return { status: 404, url, body: Buffer.from('Not Found') };
  const body = fs.readFileSync(path.join(src, url.slice(prefix.length)));
  return { status: 200, url, body: tamper(url) ? Buffer.concat([body, Buffer.from('tampered\n')]) : body };
};

test('published mode: no marker, real commit, quoted publishedAt, accurate header', (t) => {
  const c = committedCheckout(t);
  if (!c) return t.skip('git not available');
  const seeds = generateSeeds(publishedConfig, c.src, { published: true, publishedAt: () => '2026-12-03' });
  const s = byName(seeds);
  assert.deepEqual(seeds.map((x) => x.status), ['published', 'published', 'published']);
  assert.equal(s.lowercase.data['x-openflange-unpublished'], undefined);
  assert.equal(s.lowercase.data.versions[0].revision, c.head);
  assert.equal(s.lowercase.data.versions[0].publishedAt, '2026-12-03');
  assert.match(s.lowercase.text, /^ {4}publishedAt: "2026-12-03"$/m);
  assert.doesNotMatch(s.lowercase.text, /NOT YET RESOLVABLE|PLACEHOLDER|unpublished/);
  assert.ok(s.lowercase.text.startsWith(`# Generated from the manifest at commit ${c.head}\n# of https://github.com/openflange/openflange-go (path examples/email/pipes/lowercase).\n`));
});

test('published mode refuses a pipe without a committed, unmodified manifest', (t) => {
  const c = committedCheckout(t);
  if (!c) return t.skip('git not available');
  fs.appendFileSync(path.join(c.src, 'examples/email/pipes/lowercase/OPENFLANGE.md'), '\nlocal edit\n');
  const s = byName(generateSeeds(config, c.src, { published: true }).map((x) => ({ ...x, text: x.text ?? 'x: 1' })));
  assert.equal(s.lowercase.status, 'error');
  assert.equal(s.ghost.status, 'error');
  assert.equal(s['r-summary'].status, 'published');
});

test('CLI --published: verifies every URL over the fetcher, then writes entries that validate with an EMPTY allow-list', async (t) => {
  const c = committedCheckout(t);
  if (!c) return t.skip('git not available');
  const root = writeTree(tmpDir(t), { 'publishers/$records/openflange.yaml': publisher('openflange', { type: 'org', owners: ['someone'] }) });
  const cfg = path.join(tmpDir(t), 'seed.json');
  fs.writeFileSync(cfg, JSON.stringify(publishedConfig));
  const argv = ['--published', '--published-at', '2026-12-03', '--source', c.src, '--config', cfg, '--root', root];
  const calls = [];
  const out = sink();
  assert.equal(await seedMain(argv, { fetchImpl: rawHost(c.src, c.head, { calls }), out, err: sink() }), 0);
  assert.equal(calls.length, 3);
  assert.match(out.text(), /Verified 3 manifest URL\(s\) over HTTPS/);
  const r = validateRegistry(root, { unpublishedAllowlist: new Set() });
  assert.deepEqual(codes(r.problems), []);
  assert.deepEqual(codes(r.problems, 'warning'), []);
  const v = await verifyManifests(r.entries, { fetchImpl: rawHost(c.src, c.head) });
  assert.deepEqual([v.problems.length, v.verified, v.skipped], [0, 3, 0]);
  // a rerun without --published-at keeps the recorded date, so --check is stable on later days
  assert.equal(await seedMain([...argv.filter((a) => a !== '--published-at' && a !== '2026-12-03'), '--check'], { fetchImpl: rawHost(c.src, c.head), out: sink(), err: sink() }), 0);
});

test('CLI --published writes NOTHING when a URL does not resolve or serves other bytes', async (t) => {
  const c = committedCheckout(t);
  if (!c) return t.skip('git not available');
  const cfg = path.join(tmpDir(t), 'seed.json');
  fs.writeFileSync(cfg, JSON.stringify(publishedConfig));
  for (const [fetchImpl, expected] of [
    [rawHost(c.src, '0'.repeat(40)), /E_FETCH.*HTTP 404/], // repository not public / commit not pushed
    [rawHost(c.src, c.head, { tamper: (u) => u.includes('r-summary') }), /E_INTEGRITY/],
  ]) {
    const root = tmpDir(t);
    const err = sink();
    assert.equal(await seedMain(['--published', '--source', c.src, '--config', cfg, '--root', root], { fetchImpl, out: sink(), err }), 1);
    assert.match(err.text(), expected);
    assert.match(err.text(), /Nothing written/);
    assert.deepEqual(fs.readdirSync(root), []);
  }
  // a pipe with no manifest is an error too, before any fetch
  fs.writeFileSync(cfg, JSON.stringify(config));
  const err = sink();
  assert.equal(await seedMain(['--published', '--source', c.src, '--config', cfg, '--root', tmpDir(t)], { fetchImpl: rawHost(c.src, c.head), out: sink(), err }), 1);
  assert.match(err.text(), /openflange~2Fghost\.yaml\n\s+- no manifest found/);
  assert.equal(await seedMain(['--published-at', '2026-12-03'], { out: sink(), err: sink() }), 2);
});
