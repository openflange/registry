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
