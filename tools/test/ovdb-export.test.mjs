// The OpenVaultDB export (ovdb/export/): the SQLite file holds exactly the
// records, the provider documents agree with it and with ovdb.yaml, and the
// committed export of this repository is up to date.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';
import { TABLES, ARTIFACT_PATH, MANIFEST_PATH, CONTRACT_PATH, CHECKSUMS_PATH, DESCRIPTOR_PATH, buildRows, buildDocuments, schemaSql } from '../lib/ovdb-export.mjs';
import { validateRegistry } from '../lib/registry.mjs';
import { PROTECTED_PREFIXES, classifyPath } from '../lib/ownership.mjs';
import { validRegistry, writeTree, entry, publisher, SHA_A, SHA_B } from './helpers.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const cli = path.resolve(import.meta.dirname, '..', 'build-ovdb-export.mjs');
const run = (root, extra = []) => spawnSync(process.execPath, [cli, '--root', root, ...extra], { encoding: 'utf8' });
const sha256 = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const readJson = (root, rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
const rowsOf = (root) => {
  const { problems, entries, publishers } = validateRegistry(root);
  assert.deepEqual(problems.filter((p) => p.level === 'error'), []);
  return buildRows(entries, publishers);
};
async function query(file, sql) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(sql).all().map((r) => ({ ...r }));
  } finally {
    db.close();
  }
}

test('rows: a column per collection column, the record key for pipes, JSON text for lists and objects, NULL for absent', (t) => {
  const root = validRegistry(t, { 'pipes/$records/acme~2Fbare.yaml': entry('acme', 'bare', { title: undefined, keywords: undefined, deprecated: { reason: 'old' } }) });
  const rows = rowsOf(root);
  const names = TABLES.find((x) => x.name === 'pipes').columns.map((c) => c.name);
  const asObject = (row) => Object.fromEntries(row.map((v, i) => [names[i], v]));
  assert.deepEqual(rows.pipes.map((r) => r[0]), ['acme/bare', 'acme/hello']);
  const bare = asObject(rows.pipes[0]);
  assert.equal(bare.title, null);
  assert.equal(bare.keywords, null);
  assert.equal(bare.deprecated, '{"reason":"old"}');
  assert.equal(bare['x-openflange-unpublished'], null);
  const hello = asObject(rows.pipes[1]);
  assert.equal(hello.publisher, 'acme');
  assert.equal(hello.name, 'hello');
  assert.equal(hello.keywords, '["text"]');
  assert.deepEqual(JSON.parse(hello.distribution), { type: 'git', url: 'https://github.com/acme/pipes', path: 'hello' });
  assert.equal(JSON.parse(hello.versions)[0].version, '0.1.0');
  assert.deepEqual(rows.publishers, [['openflange.org/registry/v0.1', 'acme', 'org', '["alice"]', null, null]]);
});

test('the tables hold every column of the collection definitions, in their order, and nothing else but the pipe key', () => {
  for (const table of TABLES) {
    const definition = parse(fs.readFileSync(path.join(REPO, table.name, '.collection', 'definition.yaml'), 'utf8'));
    const expected = [...(table.name === 'pipes' ? ['key'] : []), ...definition.columns_order];
    const actual = table.columns.map((c) => c.name);
    assert.deepEqual(actual, expected, table.name);
    for (const key of [...table.primaryKey, ...table.unique]) assert.equal(table.columns.find((c) => c.name === key).required, true, `${table.name}.${key}`);
    for (const column of table.columns.filter((c) => c.name !== 'key')) {
      const declared = definition.columns[column.name];
      assert.equal(column.required === true, declared.required === true, `${table.name}.${column.name} required`);
      assert.equal(column.json === true, declared.type !== 'string', `${table.name}.${column.name} JSON text`);
    }
  }
  const [publishersSql, pipesSql] = schemaSql();
  assert.match(publishersSql, /PRIMARY KEY \("publisher"\)/);
  // A record id with a slash cannot be addressed in an OpenVaultDB record URL: the pair is the key.
  assert.match(pipesSql, /"key" TEXT NOT NULL UNIQUE,/);
  assert.match(pipesSql, /PRIMARY KEY \("publisher", "name"\)/);
  assert.match(pipesSql, /FOREIGN KEY \("publisher"\) REFERENCES "publishers" \("publisher"\)/);
});

test('documents: the pins OpenVaultDB Cloud verifies agree with each other', (t) => {
  const rows = rowsOf(validRegistry(t));
  const sqlite = Buffer.from('not really SQLite, only bytes to pin');
  const files = buildDocuments(rows, sqlite, SHA_A);
  const doc = (rel) => JSON.parse(files.get(rel).toString('utf8'));
  const manifest = doc(MANIFEST_PATH);
  const contract = doc(CONTRACT_PATH);
  const checksums = doc(CHECKSUMS_PATH);
  const descriptor = doc(DESCRIPTOR_PATH);
  const artifact = { sha256: sha256(sqlite), bytes: sqlite.length };

  assert.deepEqual(checksums.files[ARTIFACT_PATH], artifact);
  for (const rel of [MANIFEST_PATH, CONTRACT_PATH, DESCRIPTOR_PATH]) assert.deepEqual(checksums.files[rel], { sha256: sha256(files.get(rel)), bytes: files.get(rel).length }, rel);
  assert.deepEqual(contract.exports, [{ path: ARTIFACT_PATH, format: 'sqlite', ...artifact }]);
  assert.deepEqual(contract.manifest, manifest);
  assert.equal(contract.schema.database.id, manifest.id);
  assert.equal(manifest.source.databaseSha256, artifact.sha256);
  assert.equal(descriptor.provenance.sha256, artifact.sha256);
  for (const key of ['repository', 'revision', 'path', 'license']) assert.equal(descriptor.provenance[key], manifest.source[key], key);
  assert.equal(manifest.source.revision, SHA_A);
  assert.equal(descriptor.localId, manifest.id);
  assert.equal(descriptor.id, manifest.capabilities.ovdb.canonicalUrl);
  assert.equal(descriptor.homepage, manifest.homepage);
  assert.equal(descriptor.licences.data, manifest.source.license);
  assert.deepEqual(descriptor.capabilities, { read: true, query: true, write: false });
  assert.equal(manifest.capabilities.ovdb.readOnly, true);
  assert.deepEqual(contract.schema.tables.map((x) => [x.name, x.rowCount]), [['publishers', 1], ['pipes', 1]]);
  assert.deepEqual(contract.schema.tables[1].foreignKeys, [{ column: 'publisher', table: 'publishers', referencedColumn: 'publisher', constraint: 0, position: 0 }]);
  assert.deepEqual(descriptor.recordsets, contract.schema.tables);
  assert.throws(() => buildDocuments(rows, sqlite, 'main'), /full commit SHA/);
});

test('the documents describe the database ovdb.yaml publishes', () => {
  const manifest = parse(fs.readFileSync(path.join(REPO, 'ovdb.yaml'), 'utf8'));
  const descriptor = readJson(REPO, DESCRIPTOR_PATH);
  const provider = readJson(REPO, MANIFEST_PATH);
  assert.equal(descriptor.localId, manifest.id);
  assert.equal(descriptor.id, manifest.url);
  assert.equal(descriptor.title, manifest.title);
  assert.equal(descriptor.description, manifest.description);
  assert.equal(descriptor.homepage, manifest.homepage);
  assert.deepEqual(descriptor.deployment, { engine: manifest.deployment.engine, url: manifest.deployment.url, discovery: manifest.deployment.discovery });
  assert.equal(manifest.deployment.engine, 'sqlite');
  assert.equal(manifest.deployment.recordset_page, `${descriptor.serverDbBaseUrl}/collections/{name}`);
  assert.equal(descriptor.apiUrl, `https://cloud.openvaultdb.com/v1/databases/${manifest.id}`);
  assert.deepEqual(descriptor.publisher, manifest.publisher);
  assert.deepEqual(descriptor.licences, manifest.licences);
  assert.equal(provider.source.license, manifest.licences.data);
  assert.ok(fs.statSync(path.join(REPO, provider.source.licenseFile)).isFile());
  assert.deepEqual(descriptor.recordsets.map((r) => [r.name, r.modelEntity]).sort(), manifest.recordsets.map((r) => [r.name, r.record_type]).sort());
});

test('CLI: builds the export, leaves an up-to-date export untouched, and --check notices a changed record', async (t) => {
  const root = validRegistry(t);
  assert.equal(run(root, ['--check']).status, 1);
  const built = run(root, ['--revision', SHA_A]);
  assert.equal(built.status, 0, built.stderr);
  assert.match(built.stdout, /Rebuilt ovdb\/export \(1 pipe\(s\), 1 publisher\(s\); revision a{40}\)/);
  assert.equal(built.stderr, '');

  const file = path.join(root, ARTIFACT_PATH);
  assert.deepEqual(await query(file, 'SELECT "key", "publisher", "name", json_extract("versions", \'$[0].version\') AS v FROM "pipes"'), [{ key: 'acme/hello', publisher: 'acme', name: 'hello', v: '0.1.0' }]);
  assert.deepEqual(await query(file, 'SELECT "publisher", "owners" FROM "publishers"'), [{ publisher: 'acme', owners: '["alice"]' }]);
  assert.deepEqual(await query(file, 'PRAGMA foreign_key_check'), []);
  assert.equal(readJson(root, CHECKSUMS_PATH).files[ARTIFACT_PATH].sha256, sha256(fs.readFileSync(file)));

  const before = fs.readdirSync(path.join(root, 'ovdb/export')).sort().map((f) => [f, sha256(fs.readFileSync(path.join(root, 'ovdb/export', f)))]);
  assert.deepEqual(before.map(([f]) => f), ['checksums.json', 'contract.json', 'manifest.json', 'openflange-registry.sqlite', 'ovdb-database.json']);
  assert.equal(run(root, ['--check']).status, 0);
  // Up to date: another revision is not a reason to rewrite anything.
  const again = run(root, ['--revision', SHA_B]);
  assert.equal(again.status, 0);
  assert.match(again.stdout, /is up to date/);
  assert.deepEqual(fs.readdirSync(path.join(root, 'ovdb/export')).sort().map((f) => [f, sha256(fs.readFileSync(path.join(root, 'ovdb/export', f)))]), before);

  writeTree(root, { 'pipes/$records/acme~2Fsecond.yaml': entry('acme', 'second') });
  const stale = run(root, ['--check']);
  assert.equal(stale.status, 1);
  assert.match(stale.stderr, /not up to date: .*does not hold the rows the records give/);
  assert.equal(run(root, ['--revision', SHA_B]).status, 0);
  assert.equal(run(root, ['--check']).status, 0);
  assert.equal(readJson(root, DESCRIPTOR_PATH).provenance.revision, SHA_B);
  assert.deepEqual((await query(file, 'SELECT "key" FROM "pipes" ORDER BY "key"')).map((r) => r.key), ['acme/hello', 'acme/second']);
});

test('CLI: an edited document is stale; an invalid registry is not exported; bad usage exits 2', (t) => {
  const root = validRegistry(t);
  assert.equal(run(root, ['--revision', SHA_A]).status, 0);
  const descriptor = readJson(root, DESCRIPTOR_PATH);
  fs.writeFileSync(path.join(root, DESCRIPTOR_PATH), `${JSON.stringify({ ...descriptor, apiUrl: 'https://elsewhere.example.com/v1/databases/x' }, null, 2)}\n`);
  const edited = run(root, ['--check']);
  assert.equal(edited.status, 1);
  assert.match(edited.stderr, /ovdb-database\.json is not what this tool writes/);

  const invalid = validRegistry(t, { 'publishers/$records/acme.yaml': publisher('acme', { type: 'robot' }) });
  const refused = run(invalid, ['--revision', SHA_A]);
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /Refusing to export an invalid registry/);
  assert.equal(fs.existsSync(path.join(invalid, 'ovdb')), false);

  assert.equal(run(root, ['--revision', 'main']).status, 2);
  assert.equal(run(root, ['--nope']).status, 2);
  // Outside a Git repository the revision cannot be found, so it must be given.
  const fresh = validRegistry(t);
  const noGit = run(fresh);
  assert.equal(noGit.status, 2);
  assert.match(noGit.stderr, /--revision/);
});

test('the committed export of this repository is up to date', () => {
  const checked = run(REPO, ['--check']);
  assert.equal(checked.status, 0, checked.stderr);
});

test('the export is maintainer-only: a pull request that changes it is flagged', () => {
  assert.ok(PROTECTED_PREFIXES.includes('ovdb/'));
  assert.deepEqual(classifyPath(ARTIFACT_PATH), { kind: 'protected' });
});
