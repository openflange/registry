#!/usr/bin/env node
// Build (or check) the OpenVaultDB export of the registry: ovdb/export/.
//
//   node tools/build-ovdb-export.mjs [--root <dir>] [--revision <sha>] [--check] [--quiet]
//
// The export is one read-only SQLite file with the tables `pipes` and
// `publishers`, and the provider documents OpenVaultDB Cloud pins next to it
// (manifest.json, contract.json, checksums.json, ovdb-database.json). It is
// committed, because OpenVaultDB Cloud reads provider files only from
// raw.githubusercontent.com at a pinned commit (docs/openvaultdb-directory.md).
//
// "Up to date" means: the rows of the committed SQLite file are exactly the
// rows the records give, and the four documents are exactly the ones this tool
// writes for that file and the revision they record. SQLite file bytes differ
// between SQLite library versions, so an up-to-date export is left untouched
// and never rebuilt just to change its bytes.
//
//   (no flag)  rebuild the export when it is not up to date; otherwise write nothing
//   --check    write nothing; exit 1 when the export is missing or not up to date
//   --revision the commit recorded as provenance; default: the last commit that
//              changed .ingitdb/, pipes/ or publishers/ (those paths must be clean)
//
// Exit codes: 0 up to date or rebuilt, 1 registry invalid or (--check) export stale, 2 usage error.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs, UsageError } from './lib/args.mjs';
import { validateRegistry, formatProblem, TOOLS_DIR } from './lib/registry.mjs';
import { TABLES, ARTIFACT_PATH, DESCRIPTOR_PATH, EXPORT_DIR, SOURCE_PATHS, buildRows, buildDocuments, schemaSql, insertSql, selectSql } from './lib/ovdb-export.mjs';

// node:sqlite is loaded on demand so that `--help` and usage errors need no SQLite.
async function openSqlite(file, options = {}) {
  const emitWarning = process.emitWarning;
  // Node 22 marks node:sqlite experimental and says so on every import; that one line is noise here.
  process.emitWarning = (warning, ...rest) => (String(warning?.message ?? warning).includes('SQLite is an experimental feature') ? undefined : emitWarning.call(process, warning, ...rest));
  try {
    const { DatabaseSync } = await import('node:sqlite');
    return new DatabaseSync(file, options);
  } finally {
    process.emitWarning = emitWarning;
  }
}

async function writeSqlite(rows) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ofreg-ovdb-'));
  const file = path.join(dir, 'export.sqlite');
  try {
    const db = await openSqlite(file);
    try {
      db.exec('PRAGMA page_size = 4096; PRAGMA journal_mode = OFF; PRAGMA foreign_keys = ON;');
      db.exec('BEGIN');
      for (const statement of schemaSql()) db.exec(statement);
      for (const table of TABLES) {
        const insert = db.prepare(insertSql(table));
        for (const row of rows[table.name]) insert.run(...row);
      }
      db.exec('COMMIT');
      db.exec('VACUUM');
      const violations = db.prepare('PRAGMA foreign_key_check').all();
      if (violations.length > 0) throw new Error(`internal error: ${violations.length} foreign-key violation(s) in the export`);
      const integrity = db.prepare('PRAGMA integrity_check').get();
      if (Object.values(integrity)[0] !== 'ok') throw new Error('internal error: the export failed the SQLite integrity check');
    } finally {
      db.close();
    }
    return fs.readFileSync(file);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Rows of an existing SQLite file, in the same shape as buildRows; null when it is not readable as the export. */
async function readSqlite(file) {
  let db;
  try {
    db = await openSqlite(file, { readOnly: true });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((r) => r.name);
    if (JSON.stringify(tables) !== JSON.stringify(TABLES.map((t) => t.name).sort())) return null;
    const rows = {};
    for (const table of TABLES) {
      const names = db.prepare(`PRAGMA table_info("${table.name}")`).all().map((r) => r.name);
      if (JSON.stringify(names) !== JSON.stringify(table.columns.map((c) => c.name))) return null;
      rows[table.name] = db.prepare(selectSql(table)).all().map((r) => table.columns.map((c) => r[c.name]));
    }
    return rows;
  } catch {
    return null;
  } finally {
    db?.close();
  }
}

function git(root, ...argv) {
  // Read-only plumbing on the trusted registry checkout; hooks and external helpers are not involved.
  return execFileSync('git', ['-C', root, ...argv], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

function sourceRevision(root) {
  let dirty;
  let revision;
  try {
    dirty = git(root, 'status', '--porcelain', '--', ...SOURCE_PATHS);
    revision = git(root, 'log', '-1', '--format=%H', '--', ...SOURCE_PATHS);
  } catch {
    throw new UsageError('cannot read the Git history of the registry: pass --revision <sha>');
  }
  if (dirty !== '') throw new UsageError(`commit the changes under ${SOURCE_PATHS.join(', ')} first (the export records the commit it was built from), or pass --revision <sha>`);
  if (!/^[0-9a-f]{40}$/.test(revision)) throw new UsageError('the registry has no commit that changed its records: pass --revision <sha>');
  return revision;
}

const readOptional = (file) => {
  try {
    return fs.readFileSync(file);
  } catch {
    return null;
  }
};

/** Why the committed export is not up to date, or null when it is. */
async function staleReason(root, rows) {
  const sqlite = readOptional(path.join(root, ARTIFACT_PATH));
  if (sqlite === null) return `${ARTIFACT_PATH} is missing`;
  const committed = await readSqlite(path.join(root, ARTIFACT_PATH));
  if (committed === null) return `${ARTIFACT_PATH} is not a readable export (tables or columns differ)`;
  if (JSON.stringify(committed) !== JSON.stringify(rows)) return `${ARTIFACT_PATH} does not hold the rows the records give`;
  let revision;
  try {
    revision = JSON.parse(readOptional(path.join(root, DESCRIPTOR_PATH)))?.provenance?.revision;
  } catch {
    revision = undefined;
  }
  if (typeof revision !== 'string' || !/^[0-9a-f]{40}$/.test(revision)) return `${DESCRIPTOR_PATH} is missing or records no revision`;
  for (const [rel, bytes] of buildDocuments(rows, sqlite, revision)) {
    const existing = readOptional(path.join(root, rel));
    if (existing === null || !existing.equals(bytes)) return `${rel} is not what this tool writes for ${ARTIFACT_PATH}`;
  }
  return null;
}

async function main() {
  let args;
  let root;
  try {
    args = parseArgs(process.argv.slice(2), { flags: ['help', 'quiet', 'check'], values: ['root', 'revision'] });
    if (args._.length > 0) throw new UsageError(`unexpected argument ${args._[0]}`);
    if (args.help) {
      process.stdout.write('Usage: node tools/build-ovdb-export.mjs [--root <dir>] [--revision <sha>] [--check] [--quiet]\n');
      return 0;
    }
    if (args.revision !== undefined && !/^[0-9a-f]{40}$/.test(args.revision)) throw new UsageError('--revision must be a full commit SHA');
    root = path.resolve(args.root ?? path.join(TOOLS_DIR, '..'));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 2;
  }
  const say = (line) => {
    if (!args.quiet) process.stdout.write(`${line}\n`);
  };

  const { problems, entries, publishers } = validateRegistry(root);
  const errors = problems.filter((p) => p.level === 'error');
  if (errors.length > 0) {
    for (const p of errors) process.stderr.write(`${formatProblem(p)}\n`);
    process.stderr.write(`Refusing to export an invalid registry (${errors.length} error(s)).\n`);
    return 1;
  }
  const rows = buildRows(entries, publishers);
  const counts = `${rows.pipes.length} pipe(s), ${rows.publishers.length} publisher(s)`;

  const reason = await staleReason(root, rows);
  if (reason === null) {
    say(`${EXPORT_DIR} is up to date (${counts}).`);
    return 0;
  }
  if (args.check) {
    process.stderr.write(`${EXPORT_DIR} is not up to date: ${reason}. Run: node tools/build-ovdb-export.mjs\n`);
    return 1;
  }

  let revision;
  try {
    revision = args.revision ?? sourceRevision(root);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 2;
  }
  const files = buildDocuments(rows, await writeSqlite(rows), revision);
  fs.rmSync(path.join(root, EXPORT_DIR), { recursive: true, force: true });
  fs.mkdirSync(path.join(root, EXPORT_DIR), { recursive: true });
  for (const [rel, bytes] of files) fs.writeFileSync(path.join(root, rel), bytes);
  say(`Rebuilt ${EXPORT_DIR} (${counts}; revision ${revision}): ${reason}.`);
  return 0;
}

process.exitCode = await main();
