// The OpenVaultDB export of the registry: one read-only SQLite file with the two
// collections as tables, and the four provider documents OpenVaultDB Cloud pins
// next to it (openvaultdb/cloud, server/providers.json and prepare_providers.py).
//
// Pure construction: validated records in, rows and documents out. The SQLite
// bytes themselves are written by build-ovdb-export.mjs (node:sqlite), because
// they depend on the SQLite library version; everything here is deterministic.
//
// Mapping (docs/openvaultdb-directory.md explains why):
//   * a table per collection, named like the collection (`pipes`, `publishers`);
//   * a column per collection column, named like it, in `columns_order`;
//   * `pipes` gets one more column, `key`, the record key `<publisher>/<name>`
//     (inGitDB keeps it in the file name). It is unique, but the primary key is
//     (publisher, name): a record id that holds a slash cannot be addressed in an
//     OpenVaultDB record URL, and the pair is the pipe's identity anyway;
//   * a list or an object is stored as JSON text, a scalar as text, an absent
//     column as NULL. Nothing is renamed, dropped or invented.
import crypto from 'node:crypto';

export const DATABASE_ID = 'openflange-registry';
export const CANONICAL_URL = 'https://openflange.com/ovdb/dbs/registry';
export const HOMEPAGE = 'https://openflange.com/';
export const REPOSITORY_URL = 'https://github.com/openflange/registry';
export const DATA_LICENCE = 'CC0-1.0';
export const LICENCE_FILE = 'LICENSE';
// OpenVaultDB Cloud serves the export under its own server identity.
export const SERVER_ID = 'https://cloud.openvaultdb.com/ovdb/';
export const SERVER_DB_BASE_URL = `https://cloud.openvaultdb.com/ovdb/dbs/${DATABASE_ID}`;
export const API_URL = `https://cloud.openvaultdb.com/v1/databases/${DATABASE_ID}`;
export const DISCOVERY_URL = 'https://openflange.com/.well-known/openvaultdb';

export const EXPORT_DIR = 'ovdb/export';
export const ARTIFACT_PATH = `${EXPORT_DIR}/${DATABASE_ID}.sqlite`;
export const MANIFEST_PATH = `${EXPORT_DIR}/manifest.json`;
export const CONTRACT_PATH = `${EXPORT_DIR}/contract.json`;
export const CHECKSUMS_PATH = `${EXPORT_DIR}/checksums.json`;
export const DESCRIPTOR_PATH = `${EXPORT_DIR}/ovdb-database.json`;
// The paths whose content the export is made from; its provenance names the last commit that changed them.
export const SOURCE_PATHS = ['.ingitdb', 'pipes', 'publishers'];

const TITLE = 'OpenFlange registry';
const DESCRIPTION =
  'The public registry of OpenFlange pipes: one record per pipe (publisher, name, licence, distribution, and a version history pinned to commits with manifest integrity hashes) and one record per publisher namespace. Metadata only; the registry never hosts or runs pipe code.';

const JSON_NOTE = ' Stored as JSON text.';

/** The tables, in creation order (`publishers` first: `pipes.publisher` references it). */
export const TABLES = [
  {
    name: 'publishers',
    recordType: 'Publisher',
    description: 'One row per publisher namespace: who may publish pipes under it.',
    primaryKey: ['publisher'],
    unique: [],
    columns: [
      { name: 'spec', required: true, description: 'Format of the record: openflange.org/registry/v0.1.' },
      { name: 'publisher', required: true, description: 'The namespace: a GitHub login. The record key.' },
      { name: 'type', required: true, description: 'user or org.' },
      { name: 'owners', required: true, json: true, description: `GitHub logins that may change the namespace.${JSON_NOTE}` },
      { name: 'displayName', description: 'Name to show for the publisher.' },
      { name: 'url', description: "The publisher's own web page." },
    ],
    foreignKeys: [],
  },
  {
    name: 'pipes',
    recordType: 'Pipe',
    description: 'One row per pipe: its identity, licence, distribution and version history. The registry holds metadata only.',
    primaryKey: ['publisher', 'name'],
    unique: ['key'],
    columns: [
      { name: 'key', required: true, description: 'The record key and public registry id: <publisher>/<name>. Unique.' },
      { name: 'spec', required: true, description: 'Format of the record: openflange.org/registry/v0.1.' },
      { name: 'publisher', required: true, description: 'The namespace: a row of publishers. First part of the primary key.' },
      { name: 'name', required: true, description: 'The pipe name; equals the id in its manifest. Second part of the primary key.' },
      { name: 'title', description: 'A short human-readable name.' },
      { name: 'description', description: 'What the pipe does.' },
      { name: 'license', description: 'SPDX expression of the pipe itself, for information; check the licence at the source.' },
      { name: 'keywords', json: true, description: `Search keywords.${JSON_NOTE}` },
      { name: 'languages', json: true, description: `Languages the pipe is written in.${JSON_NOTE}` },
      { name: 'runtimes', json: true, description: `Runtimes the pipe needs.${JSON_NOTE}` },
      { name: 'mediaTypes', json: true, description: `Media types the pipe reads or writes.${JSON_NOTE}` },
      { name: 'distribution', required: true, json: true, description: `Where the pipe is distributed from: {type, url, path, package, ref}.${JSON_NOTE}` },
      { name: 'deprecated', json: true, description: `false, true, or {reason, replacedBy}.${JSON_NOTE}` },
      { name: 'versions', required: true, json: true, description: `Version history, oldest first: [{version, manifest, revision, integrity, publishedAt, deprecated}].${JSON_NOTE}` },
      { name: 'x-openflange-unpublished', json: true, description: `Present only on maintainer-listed seed entries whose repository is not published yet.${JSON_NOTE}` },
    ],
    foreignKeys: [{ column: 'publisher', table: 'publishers', referencedColumn: 'publisher' }],
  },
];

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const quote = (name) => `"${name.replaceAll('"', '""')}"`;

function cell(column, value) {
  if (value === undefined || value === null) {
    if (column.required) throw new Error(`internal error: required column ${column.name} has no value`);
    return null;
  }
  if (column.json) return JSON.stringify(value);
  if (typeof value !== 'string') throw new Error(`internal error: column ${column.name} is not text`);
  return value;
}

/**
 * @param entries     [{id, data}] validated pipe records
 * @param publishers  Map<login, {data}> validated publisher records
 * @returns {{publishers: (string|null)[][], pipes: (string|null)[][]}} rows in primary-key order (compared as text, part by part), cells in column order
 */
export function buildRows(entries, publishers) {
  const [publishersTable, pipesTable] = TABLES;
  const byPrimaryKey = (table) => {
    const at = table.primaryKey.map((name) => table.columns.findIndex((c) => c.name === name));
    return (a, b) => at.reduce((order, i) => order || cmp(a[i], b[i]), 0);
  };
  const publisherRows = [...publishers.values()].map((p) => publishersTable.columns.map((c) => cell(c, p.data[c.name]))).sort(byPrimaryKey(publishersTable));
  const pipeRows = entries.map((e) => pipesTable.columns.map((c) => cell(c, c.name === 'key' ? e.id : e.data[c.name]))).sort(byPrimaryKey(pipesTable));
  return { publishers: publisherRows, pipes: pipeRows };
}

/** The CREATE TABLE statements, in creation order. Every column is TEXT. */
export function schemaSql() {
  return TABLES.map((t) => {
    const lines = t.columns.map((c) => `  ${quote(c.name)} TEXT${c.required ? ' NOT NULL' : ''}${t.unique.includes(c.name) ? ' UNIQUE' : ''}`);
    lines.push(`  PRIMARY KEY (${t.primaryKey.map(quote).join(', ')})`);
    for (const fk of t.foreignKeys) lines.push(`  FOREIGN KEY (${quote(fk.column)}) REFERENCES ${quote(fk.table)} (${quote(fk.referencedColumn)})`);
    return `CREATE TABLE ${quote(t.name)} (\n${lines.join(',\n')}\n)`;
  });
}

export function insertSql(table) {
  return `INSERT INTO ${quote(table.name)} (${table.columns.map((c) => quote(c.name)).join(', ')}) VALUES (${table.columns.map(() => '?').join(', ')})`;
}

export function selectSql(table) {
  return `SELECT ${table.columns.map((c) => quote(c.name)).join(', ')} FROM ${quote(table.name)} ORDER BY ${table.primaryKey.map(quote).join(', ')}`;
}

export const sha256Hex = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const pin = (bytes) => ({ sha256: sha256Hex(bytes), bytes: bytes.length });
const json = (value) => Buffer.from(`${JSON.stringify(value, null, 2)}\n`);

function nativeTables(rows) {
  return TABLES.map((t) => ({
    name: t.name,
    kind: 'table',
    description: t.description,
    rowCount: rows[t.name].length,
    columns: t.columns.map((c) => ({
      name: c.name,
      type: 'TEXT',
      nullable: !c.required,
      primaryKey: t.primaryKey.includes(c.name),
      primaryKeyPosition: t.primaryKey.includes(c.name) ? t.primaryKey.indexOf(c.name) + 1 : null,
      defaultValue: null,
    })),
    primaryKey: t.primaryKey.map((column, i) => ({ column, position: i + 1 })),
    foreignKeys: t.foreignKeys.map((fk, i) => ({ ...fk, constraint: i, position: 0 })),
    modelEntity: t.recordType,
  }));
}

/**
 * The provider documents for one SQLite artifact.
 * @param rows      result of buildRows
 * @param sqlite    Buffer, the artifact's bytes
 * @param revision  full commit SHA: the last commit that changed SOURCE_PATHS
 * @returns {Map<string, Buffer>} repository path -> file bytes (the artifact included)
 */
export function buildDocuments(rows, sqlite, revision) {
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new Error('revision must be a full commit SHA');
  const artifact = pin(sqlite);
  const source = {
    repository: REPOSITORY_URL,
    revision,
    path: '.',
    license: DATA_LICENCE,
    licenseFile: LICENCE_FILE,
    notes:
      'Built by tools/build-ovdb-export.mjs from the inGitDB records of this repository (pipes/$records, publishers/$records) at the revision above. A list or an object is stored as JSON text; nothing else is changed. The records and this export are CC0-1.0; each pipe keeps its own licence, recorded in pipes.license for information only.',
    databaseSha256: artifact.sha256,
  };
  const tables = nativeTables(rows);
  const manifest = {
    contractVersion: 1,
    id: DATABASE_ID,
    name: TITLE,
    description: DESCRIPTION,
    domain: 'Software registry',
    homepage: HOMEPAGE,
    aliases: [],
    source,
    tableDescriptions: Object.fromEntries(TABLES.map((t) => [t.name, t.description])),
    columnDescriptions: Object.fromEntries(TABLES.map((t) => [t.name, Object.fromEntries(t.columns.map((c) => [c.name, c.description]))])),
    capabilities: {
      exports: ['sqlite'],
      ovdb: {
        available: true,
        canonicalUrl: CANONICAL_URL,
        serverId: SERVER_ID,
        serverDbBaseUrl: SERVER_DB_BASE_URL,
        connection: API_URL,
        query: true,
        readOnly: true,
      },
    },
    dataFile: ARTIFACT_PATH,
  };
  const contract = {
    contractVersion: 1,
    manifest,
    schema: { database: { id: DATABASE_ID, engine: 'sqlite' }, tables },
    exports: [{ path: ARTIFACT_PATH, format: 'sqlite', ...artifact }],
  };
  const descriptor = {
    format: 'ovdb-database/draft-1',
    id: CANONICAL_URL,
    localId: DATABASE_ID,
    serverId: SERVER_ID,
    serverDbBaseUrl: SERVER_DB_BASE_URL,
    title: TITLE,
    description: DESCRIPTION,
    homepage: HOMEPAGE,
    apiUrl: API_URL,
    capabilities: { read: true, query: true, write: false },
    deployment: { engine: 'sqlite', url: SERVER_DB_BASE_URL, discovery: DISCOVERY_URL },
    publisher: { name: 'OpenFlange', url: 'https://github.com/openflange', repository: REPOSITORY_URL },
    provenance: { repository: source.repository, revision, path: source.path, sha256: artifact.sha256, license: DATA_LICENCE, notes: source.notes },
    licences: { data: DATA_LICENCE, model: 'CC0-1.0' },
    recordsets: tables,
  };
  const files = new Map([
    [ARTIFACT_PATH, sqlite],
    [MANIFEST_PATH, json(manifest)],
    [CONTRACT_PATH, json(contract)],
    [DESCRIPTOR_PATH, json(descriptor)],
  ]);
  const checksums = { contractVersion: 1, files: Object.fromEntries([...files].sort(([a], [b]) => cmp(a, b)).map(([p, bytes]) => [p, pin(bytes)])) };
  files.set(CHECKSUMS_PATH, json(checksums));
  return files;
}
