// The OpenVaultDB publisher files stay in step with the database they describe:
// ovdb.yaml -> model/*.modelspec.{json,hcl} -> the inGitDB collection definitions.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'yaml';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const text = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8');
const manifest = parse(text('ovdb.yaml'));
const model = JSON.parse(text(manifest.model.modelspec));
const hcl = text(manifest.model.hcl);

test('OVDB.md publishes exactly ovdb.yaml', () => {
  const front = text('OVDB.md').match(/^---\n([\s\S]*?)\n---\n/);
  assert.deepEqual(parse(front[1]), { ovdb: 1, publish: ['./ovdb.yaml'] });
});

test('the manifest names the canonical identity, same-origin discovery and both recordsets', () => {
  assert.equal(manifest.format, 'ovdb-manifest/draft-2');
  assert.equal(manifest.id, 'openflange-registry');
  assert.equal(manifest.url, 'https://openflange.com/ovdb/dbs/registry');
  assert.equal(manifest.homepage, 'https://openflange.com/');
  assert.equal(new URL(manifest.deployment.discovery).origin, new URL(manifest.url).origin);
  assert.equal(new URL(manifest.deployment.discovery).pathname, '/.well-known/openvaultdb');
  assert.equal(manifest.publisher.repository, 'https://github.com/openflange/registry');
  assert.deepEqual(manifest.licences, { data: 'CC0-1.0', model: 'CC0-1.0' });
  assert.deepEqual(manifest.recordsets.map((r) => [r.name, r.record_type]), [['pipes', 'Pipe'], ['publishers', 'Publisher']]);
  assert.deepEqual(Object.keys(parse(text('.ingitdb/root-collections.yaml'))).sort(), manifest.recordsets.map((r) => r.name).sort());
});

test('every record type of the model is a recordset, and every column of a collection is a field', () => {
  assert.equal(model.modelspec, '1.0-draft-2');
  assert.deepEqual(Object.keys(model.records).sort(), manifest.recordsets.map((r) => r.record_type).sort());
  for (const recordset of manifest.recordsets) {
    const definition = parse(text(`${recordset.name}/.collection/definition.yaml`));
    const columnToField = (column) => recordset.columns?.[column]?.field ?? column;
    const columns = Object.keys(definition.columns).filter((c) => c !== '$ID');
    const fields = model.records[recordset.record_type].fields;
    assert.deepEqual(columns.map(columnToField).sort(), Object.keys(fields).sort(), recordset.name);
    for (const column of columns) {
      const field = fields[columnToField(column)];
      const col = definition.columns[column];
      assert.equal(field.required === true, col.required === true, `${recordset.name}.${column} required`);
      assert.match(columnToField(column), /^[A-Za-z_][A-Za-z0-9_]*$/);
      if (field.type === 'string' && typeof field.enum !== 'string') {
        if (col.max_length !== undefined) assert.equal(field.max_len, col.max_length, `${recordset.name}.${column} max_len`);
        if (col.min_length !== undefined) assert.equal(field.min_len, col.min_length, `${recordset.name}.${column} min_len`);
      }
      if (typeof field.enum === 'string') assert.deepEqual(model.enums[field.enum].values, col.enum ?? col.columns?.type?.enum, `${recordset.name}.${column} enum`);
      if (field.record) assert.equal(col.foreign_key, manifest.recordsets.find((r) => r.record_type === field.record).name);
      if (field.component) assert.deepEqual(Object.keys(model.components[field.component].fields).sort(), Object.keys(col.columns).sort(), `${recordset.name}.${column} component`);
    }
    for (const key of model.records[recordset.record_type].key) assert.ok(fields[key], key);
  }
  assert.deepEqual(model.enums.DistributionType.values, parse(text('pipes/.collection/definition.yaml')).columns.distribution.columns.type.enum);
});

// A small reader for the subset of HCL the model file uses.
function readHcl(source) {
  const out = { enums: {}, components: {}, records: {} };
  const value = (raw) => JSON.parse(raw);
  const blocks = /^(enum|component|record) "([^"]+)" \{\n([\s\S]*?)\n\}$/gm;
  for (const [, kind, name, body] of source.matchAll(blocks)) {
    if (kind === 'enum') { out.enums[name] = { values: value(body.match(/values = (.*)/)[1]) }; continue; }
    const fields = {};
    for (const [, field, inner] of body.matchAll(/ {2}field "([^"]+)" \{\n([\s\S]*?)\n {2}\}/g)) {
      fields[field] = Object.fromEntries([...inner.matchAll(/^\s+(\w+)\s*= (.*)$/gm)].map(([, k, v]) => [k, value(v)]));
    }
    const key = body.match(/^ {2}key = (.*)$/m);
    (kind === 'record' ? out.records : out.components)[name] = { ...(key ? { key: value(key[1]) } : {}), fields };
  }
  return out;
}

test('the HCL and JSON spellings of the model say the same', () => {
  const { modelspec, module, ...rest } = model;
  assert.deepEqual(readHcl(hcl), rest);
  assert.equal(module.name, 'openflange_registry');
});
