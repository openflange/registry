// Layer 1 of validation is inGitDB itself. These tests keep the collection
// definitions honest:
//   * always: the definitions, the JSON Schemas and the index builder name the
//     same columns (inGitDB refuses an undeclared column, so a drift would
//     make valid entries unpublishable);
//   * with the real CLI (INGITDB_CLI=/path/to/ingitdb, or `ingitdb` on PATH):
//     the repository validates, and breaking one constraint at a time makes
//     `ingitdb validate` exit 2. Skipped, visibly, when the CLI is absent.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse, stringify } from 'yaml';
import { tmpDir } from './helpers.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const readYaml = (rel) => parse(fs.readFileSync(path.join(REPO, rel), 'utf8'));
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(REPO, rel), 'utf8'));
const cols = (def) => Object.keys(def.columns).filter((c) => c !== '$ID').sort();

const which = () => {
  if (process.env.INGITDB_CLI) return process.env.INGITDB_CLI;
  const r = spawnSync('sh', ['-c', 'command -v ingitdb'], { encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : null;
};
const CLI = which();
const skip = CLI ? false : 'inGitDB CLI not found (set INGITDB_CLI=/path/to/ingitdb)';

test('root collections are pipes and publishers', () => {
  assert.deepEqual(readYaml('.ingitdb/root-collections.yaml'), { pipes: 'pipes', publishers: 'publishers' });
});

test('collection definitions declare exactly the columns of the JSON Schemas', () => {
  const pipes = readYaml('pipes/.collection/definition.yaml');
  const entry = readJson('schemas/entry.schema.json');
  assert.deepEqual(cols(pipes), [...Object.keys(entry.properties), 'x-openflange-unpublished'].sort());
  assert.deepEqual(cols(pipes), [...pipes.columns_order].sort());
  for (const name of entry.required) assert.equal(pipes.columns[name].required, true, name);
  assert.equal(pipes.record_file.key_encoding, 'tilde-v1');
  assert.equal(pipes.columns.publisher.foreign_key, 'publishers');

  const version = entry.$defs?.version ?? entry.properties.versions.items;
  const versionSchema = version.$ref ? entry.$defs[version.$ref.split('/').pop()] : version;
  assert.deepEqual(Object.keys(pipes.columns.versions.items.columns).sort(), Object.keys(versionSchema.properties).sort());
  for (const name of versionSchema.required) assert.equal(pipes.columns.versions.items.columns[name].required, true, name);

  const publishers = readYaml('publishers/.collection/definition.yaml');
  const publisher = readJson('schemas/publisher.schema.json');
  assert.deepEqual(cols(publishers), Object.keys(publisher.properties).sort());
  assert.deepEqual(cols(publishers), [...publishers.columns_order].sort());
  for (const name of publisher.required) assert.equal(publishers.columns[name].required, true, name);
});

function copyDb(t) {
  const dir = tmpDir(t, 'ofreg-ingitdb-');
  for (const rel of ['.ingitdb', 'pipes', 'publishers']) fs.cpSync(path.join(REPO, rel), path.join(dir, rel), { recursive: true });
  return dir;
}
const validate = (dir) => spawnSync(CLI, ['validate', '--path', dir, '--safe-diagnostics'], { encoding: 'utf8' });
const PIPE = 'pipes/$records/openflange~2Flowercase.yaml';
const PUB = 'publishers/$records/openflange.yaml';
const edit = (dir, rel, fn) => {
  const file = path.join(dir, rel);
  const data = parse(fs.readFileSync(file, 'utf8'));
  fn(data);
  fs.writeFileSync(file, stringify(data));
};

test('ingitdb validate accepts the registry', { skip }, (t) => {
  const r = validate(copyDb(t));
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout + r.stderr, /Validated \d+ records in 2 collections/);
});

test('ingitdb select reads a pipe by its <publisher>/<name> key', { skip }, (t) => {
  const r = spawnSync(CLI, ['select', '--path', copyDb(t), '--from', 'pipes', '--where', 'name==lowercase', '--fields', '$id,publisher,name'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /openflange\/lowercase,openflange,lowercase/);
});

const breaks = {
  'an undeclared column': [PIPE, (d) => { d.homepage = 'https://example.org/'; }],
  'a missing required column': [PIPE, (d) => { delete d.distribution; }],
  'a spec outside the enum': [PIPE, (d) => { d.spec = 'openflange.org/registry/v9'; }],
  'a publisher with no record (foreign key)': [PIPE, (d) => { d.publisher = 'nobody'; }],
  'a distribution type outside the enum': [PIPE, (d) => { d.distribution.type = 'ftp'; }],
  'an undeclared key inside distribution': [PIPE, (d) => { d.distribution.token = 'x'; }],
  'an empty versions list': [PIPE, (d) => { d.versions = []; }],
  'a version without integrity': [PIPE, (d) => { delete d.versions[0].integrity; }],
  'an integrity of the wrong length': [PIPE, (d) => { d.versions[0].integrity = 'sha256-abc'; }],
  'an undeclared key inside a version': [PIPE, (d) => { d.versions[0].script = 'curl | sh'; }],
  'a title that is not a string': [PIPE, (d) => { d.title = 42; }],
  'a keyword that is not a string': [PIPE, (d) => { d.keywords = [1]; }],
  'a title over the length limit': [PIPE, (d) => { d.title = 'x'.repeat(121); }],
  'a deprecation object without a reason': [PIPE, (d) => { d.deprecated = { replacedBy: 'openflange/mask-email' }; }],
  'a publisher type outside the enum': [PUB, (d) => { d.type = 'team'; }],
  'an empty owners list': [PUB, (d) => { d.owners = []; }],
  'an undeclared publisher column': [PUB, (d) => { d.admin = true; }],
};
for (const [what, [rel, fn]] of Object.entries(breaks)) {
  test(`ingitdb validate refuses ${what}`, { skip }, (t) => {
    const dir = copyDb(t);
    edit(dir, rel, fn);
    const r = validate(dir);
    assert.equal(r.status, 2, `expected exit 2, got ${r.status}\n${r.stdout}${r.stderr}`);
  });
}

test('ingitdb validate refuses an unquoted date and a record file whose name is not the encoded key', { skip }, (t) => {
  const dir = copyDb(t);
  const file = path.join(dir, PIPE);
  const before = fs.readFileSync(file, 'utf8');
  const after = before.replace(/publishedAt: "(\d{4}-\d{2}-\d{2})"/, 'publishedAt: $1');
  assert.notEqual(after, before);
  fs.writeFileSync(file, after);
  assert.equal(validate(dir).status, 2);
  const dir2 = copyDb(t);
  fs.renameSync(path.join(dir2, PIPE), path.join(dir2, 'pipes/$records/openflange~2flowercase.yaml'));
  assert.notEqual(validate(dir2).status, 0);
});
