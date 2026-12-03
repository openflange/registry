import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { buildIndex, toIndexPipe } from '../lib/index.mjs';
import { loadSchemas } from '../lib/registry.mjs';
import { tmpDir, writeTree, validRegistry, entry, manifestUrl, SHA_A, SHA_B } from './helpers.mjs';

const cli = path.resolve(import.meta.dirname, '..', 'build-index.mjs');
const META = ['--commit', 'c'.repeat(40), '--generated-at', '2026-12-03T10:00:00Z'];
const build = (root, extra = []) => spawnSync(process.execPath, [cli, '--root', root, ...META, ...extra], { encoding: 'utf8' });
const read = (root, f) => fs.readFileSync(path.join(root, 'dist', f), 'utf8');
const ids = (root) => JSON.parse(read(root, 'index.json')).pipes.map((p) => p.id);

test('pipe shape: entry fields + id + latest, defaults filled in', () => {
  const p = toIndexPipe({
    spec: 'openflange.org/registry/v0.1',
    publisher: 'acme',
    name: 'hello',
    distribution: { type: 'npm', package: 'hello' },
    versions: [
      { version: '0.1.0', manifest: 'https://x.example.com/1/OPENFLANGE.md', integrity: 'sha256-' + '1'.repeat(64) },
      { version: '0.2.0', manifest: 'https://x.example.com/2/OPENFLANGE.md', integrity: 'sha256-' + '2'.repeat(64), deprecated: { reason: 'broken' } },
    ],
    'x-acme': 1,
  });
  assert.equal(p.id, 'acme/hello');
  assert.equal(p.latest, '0.1.0');
  assert.equal(p.deprecated, false);
  assert.deepEqual([p.keywords, p.languages, p.runtimes, p.mediaTypes], [[], [], [], []]);
  assert.equal(p.versions[0].deprecated, false);
  assert.deepEqual(Object.keys(p), ['id', 'spec', 'publisher', 'name', 'keywords', 'languages', 'runtimes', 'mediaTypes', 'distribution', 'deprecated', 'latest', 'versions', 'x-acme']);
});

test('index is sorted and independent of input order; documents validate against the schemas', () => {
  const a = entry('acme', 'alpha');
  const b = entry('acme', 'beta', { languages: ['r'], license: 'MIT' });
  const z = entry('zed', 'a');
  const meta = { generatedAt: '2026-12-03T10:00:00Z', commit: 'c'.repeat(40) };
  const one = buildIndex([z, b, a], meta);
  const two = buildIndex([a, z, b], meta);
  assert.equal(one.json, two.json);
  assert.equal(one.ndjson, two.ndjson);
  assert.equal(one.facetsJson, two.facetsJson);
  assert.deepEqual(one.index.pipes.map((p) => p.id), ['acme/alpha', 'acme/beta', 'zed/a']);
  const lines = one.ndjson.trimEnd().split('\n');
  assert.equal(lines.length, 3);
  assert.deepEqual(lines.map((l) => JSON.parse(l)), one.index.pipes);
  assert.ok(one.ndjson.endsWith('\n'));
  const schemas = loadSchemas();
  assert.equal(schemas.index(one.index), true, JSON.stringify(schemas.index.errors));
  assert.equal(schemas.facets(one.facets), true, JSON.stringify(schemas.facets.errors));
  assert.deepEqual(one.facets.facets.languages, [{ value: 'starlark', count: 2 }, { value: 'r', count: 1 }]);
  assert.deepEqual(one.facets.facets.licenses, [{ value: 'Apache-2.0', count: 2 }, { value: 'MIT', count: 1 }]);
  assert.deepEqual(one.facets.facets.distributionTypes, [{ value: 'git', count: 3 }]);
  assert.equal(one.facets.total, 3);
  assert.equal('commit' in buildIndex([a], { generatedAt: meta.generatedAt, commit: null }).index, false);
});

test('add → change → remove: the index follows the repository and rebuilds are byte-identical', (t) => {
  const root = validRegistry(t);
  assert.equal(build(root).status, 0);
  const baseline = { json: read(root, 'index.json'), ndjson: read(root, 'index.ndjson'), facets: read(root, 'facets.json') };
  assert.deepEqual(ids(root), ['acme/hello']);

  // same input, second build: identical bytes
  assert.equal(build(root).status, 0);
  assert.equal(read(root, 'index.json'), baseline.json);

  // add
  writeTree(root, { 'pipes/$records/acme~2Fextra.yaml': entry('acme', 'extra', { languages: ['r'] }) });
  assert.equal(build(root).status, 0);
  assert.deepEqual(ids(root), ['acme/extra', 'acme/hello']);
  assert.equal(JSON.parse(read(root, 'facets.json')).facets.languages.find((f) => f.value === 'r').count, 1);

  // change: new version + description
  const changed = entry('acme', 'extra', { languages: ['r'], description: 'Changed.' });
  changed.versions.push({ version: '0.2.0', manifest: manifestUrl('acme', 'extra', SHA_B), revision: SHA_B, integrity: 'sha256-' + '2'.repeat(64) });
  writeTree(root, { 'pipes/$records/acme~2Fextra.yaml': changed });
  assert.equal(build(root).status, 0);
  const pipe = JSON.parse(read(root, 'index.json')).pipes.find((p) => p.id === 'acme/extra');
  assert.equal(pipe.latest, '0.2.0');
  assert.equal(pipe.description, 'Changed.');
  assert.equal(pipe.versions.length, 2);

  // remove: gone from every artifact, and the result equals the baseline byte for byte
  fs.rmSync(path.join(root, 'pipes/$records/acme~2Fextra.yaml'));
  assert.equal(build(root).status, 0);
  assert.equal(read(root, 'index.json'), baseline.json);
  assert.equal(read(root, 'index.ndjson'), baseline.ndjson);
  assert.equal(read(root, 'facets.json'), baseline.facets);
});

test('stale files in dist/ do not survive a rebuild', (t) => {
  const root = validRegistry(t);
  writeTree(root, { 'dist/stale.json': '{}', 'dist/pipes/old/page.html': 'old' });
  assert.equal(build(root).status, 0);
  assert.deepEqual(fs.readdirSync(path.join(root, 'dist')).sort(), ['facets.json', 'index.json', 'index.ndjson']);
});

test('an invalid registry builds nothing and keeps the previous output', (t) => {
  const root = validRegistry(t);
  assert.equal(build(root).status, 0);
  const before = read(root, 'index.json');
  writeTree(root, { 'pipes/$records/acme~2Fbad.yaml': entry('acme', 'bad', { license: 'not spdx at all' }) });
  const r = build(root);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /E_LICENSE/);
  assert.equal(read(root, 'index.json'), before);
});

test('commit and generatedAt come from Git when available, so a commit builds reproducibly', (t) => {
  const root = validRegistry(t);
  const git = (...a) => spawnSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...a], { encoding: 'utf8', env: { ...process.env, GIT_COMMITTER_DATE: '2026-12-01T08:00:00Z', GIT_AUTHOR_DATE: '2026-12-01T08:00:00Z' } });
  if (git('init', '-q').status !== 0) return t.skip('git not available');
  git('add', '.');
  assert.equal(git('commit', '-q', '-m', 'init').status, 0);
  const head = git('rev-parse', 'HEAD').stdout.trim();
  const env = { ...process.env };
  delete env.SOURCE_DATE_EPOCH;
  const r = spawnSync(process.execPath, [cli, '--root', root], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stderr);
  const idx = JSON.parse(read(root, 'index.json'));
  assert.equal(idx.commit, head);
  assert.equal(idx.generatedAt, '2026-12-01T08:00:00Z');
  const first = read(root, 'index.json');
  spawnSync(process.execPath, [cli, '--root', root], { encoding: 'utf8', env });
  assert.equal(read(root, 'index.json'), first);
});

test('the output directory cannot be the registry itself', (t) => {
  const root = validRegistry(t);
  assert.equal(build(root, ['--out', root]).status, 2);
  assert.ok(fs.existsSync(path.join(root, 'pipes/$records/acme~2Fhello.yaml')));
});
