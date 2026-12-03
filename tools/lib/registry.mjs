// Loading and offline validation of a registry working tree (an inGitDB database).
// Nothing here touches the network or executes submitted content.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import AjvModule from 'ajv/dist/2020.js';
import { parseYamlSafe, YamlSafeError } from './yaml-safe.mjs';
import { parseSemver, compareSemver } from './semver.mjs';
import { looksLikeSpdx } from './spdx.mjs';
import { checkSafeUrl, checkSafeRelativePath } from './net-safety.mjs';
import { PIPES_DIR, PUBLISHERS_DIR, LOGIN_RE, NAME_RE, parseRecordPath, publisherRecordPath } from './keys.mjs';

export { LOGIN_RE, NAME_RE };

const Ajv2020 = AjvModule.default ?? AjvModule;

export const REGISTRY_SPEC = 'openflange.org/registry/v0.1';
export const MAX_ENTRY_BYTES = 256 * 1024;
export const UNPUBLISHED_KEY = 'x-openflange-unpublished';
export const TOOLS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_SCHEMAS_DIR = path.resolve(TOOLS_DIR, '..', 'schemas');
const FULL_SHA_RE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

export function loadSchemas(schemasDir = DEFAULT_SCHEMAS_DIR) {
  const ajv = new Ajv2020({ allErrors: true, strict: true, strictRequired: false, strictTypes: false, allowUnionTypes: true });
  const read = (f) => JSON.parse(fs.readFileSync(path.join(schemasDir, f), 'utf8'));
  const entry = read('entry.schema.json');
  const publisher = read('publisher.schema.json');
  const index = read('index.schema.json');
  const facets = read('facets.schema.json');
  ajv.addSchema(entry, 'entry.schema.json');
  return {
    entry: ajv.compile(entry),
    publisher: ajv.compile(publisher),
    index: ajv.compile(index),
    facets: ajv.compile(facets),
  };
}

export function loadUnpublishedAllowlist(toolsDir = TOOLS_DIR) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(toolsDir, 'unpublished-allowlist.json'), 'utf8'));
    return new Set(Array.isArray(data.entries) ? data.entries : []);
  } catch {
    return new Set();
  }
}

function formatAjv(errors) {
  const seen = new Set();
  const out = [];
  for (const e of errors ?? []) {
    let msg = `${e.instancePath || '/'} ${e.message}`;
    if (e.keyword === 'additionalProperties') msg += ` ("${e.params.additionalProperty}")`;
    if (e.keyword === 'enum') msg += ` (${e.params.allowedValues.join('|')})`;
    if (e.keyword === 'const') msg += ` (${JSON.stringify(e.params.allowedValue)})`;
    if (e.keyword === 'type' && e.params.type === 'string' && /\/(revision|version|publishedAt)$/.test(e.instancePath)) msg += ' — quote the value so YAML does not read it as a number';
    if (!seen.has(msg)) {
      seen.add(msg);
      out.push(msg);
    }
  }
  return out;
}

/** List regular files of a directory tree; symlinks and oddities are reported, never followed. */
function walk(root, relDir, problems, depthLimit) {
  const out = [];
  const abs = path.join(root, relDir);
  let dirents;
  try {
    dirents = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return out;
  }
  dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const d of dirents) {
    const rel = `${relDir}/${d.name}`;
    if (d.isSymbolicLink()) {
      problems.push({ level: 'error', file: rel, code: 'E_LAYOUT', message: 'symbolic links are not allowed in the registry' });
    } else if (d.isDirectory()) {
      if (depthLimit <= 0) problems.push({ level: 'error', file: rel, code: 'E_LAYOUT', message: 'unexpected directory' });
      else out.push(...walk(root, rel, problems, depthLimit - 1));
    } else if (d.isFile()) {
      out.push(rel);
    } else {
      problems.push({ level: 'error', file: rel, code: 'E_LAYOUT', message: 'not a regular file' });
    }
  }
  return out;
}

function readYamlFile(root, rel, problems) {
  const abs = path.join(root, rel);
  const size = fs.statSync(abs).size;
  if (size > MAX_ENTRY_BYTES) {
    problems.push({ level: 'error', file: rel, code: 'E_YAML', message: `file is ${size} bytes; limit is ${MAX_ENTRY_BYTES}` });
    return undefined;
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(abs));
  } catch {
    problems.push({ level: 'error', file: rel, code: 'E_YAML', message: 'file is not valid UTF-8' });
    return undefined;
  }
  // inGitDB reads YAML 1.1: an unquoted 2026-12-03 is a timestamp there, not the string the column declares.
  if (/(?:^|[\s{,])publishedAt:\s*\d{4}-\d{2}-\d{2}\s*(?:[,}#]|$)/m.test(text)) {
    problems.push({ level: 'error', file: rel, code: 'E_QUOTE', message: 'publishedAt must be quoted ("2026-12-03"): unquoted, inGitDB reads a timestamp instead of a string' });
  }
  try {
    const data = parseYamlSafe(text, { maxBytes: MAX_ENTRY_BYTES });
    if (data === null || typeof data !== 'object' || Array.isArray(data)) {
      problems.push({ level: 'error', file: rel, code: 'E_YAML', message: 'file must contain a YAML mapping' });
      return undefined;
    }
    return data;
  } catch (err) {
    if (!(err instanceof YamlSafeError)) throw err;
    problems.push({ level: 'error', file: rel, code: 'E_YAML', message: err.message });
    return undefined;
  }
}

function checkDeprecation(dep, where, selfId, ids, file, problems) {
  if (dep === undefined || typeof dep === 'boolean' || dep === null || typeof dep !== 'object') return;
  if (dep.replacedBy === undefined) return;
  if (dep.replacedBy === selfId) {
    problems.push({ level: 'error', file, code: 'E_DEPRECATION', message: `${where}: replacedBy must not point at the entry itself` });
  } else if (!ids.has(dep.replacedBy)) {
    problems.push({ level: 'warning', file, code: 'W_DEPRECATION', message: `${where}: replacedBy "${dep.replacedBy}" is not in this registry` });
  }
}

function githubRepoOf(url) {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)(?:\.git)?\/?$/.exec(url);
  return m ? { owner: m[1], repo: m[2] } : null;
}

/** Semantic checks beyond the JSON Schema for one schema-valid entry. */
function checkEntry(entry, rel, problems) {
  const err = (code, message) => problems.push({ level: 'error', file: rel, code, message });
  const d = entry.distribution;

  if (entry.license !== undefined && !looksLikeSpdx(entry.license)) {
    err('E_LICENSE', `license "${entry.license}" does not look like an SPDX expression (e.g. Apache-2.0, MIT OR Apache-2.0)`);
  }
  if (d.url !== undefined) for (const p of checkSafeUrl(d.url)) err('E_UNSAFE_URL', `distribution.url: ${p}`);
  if (d.path !== undefined) for (const p of checkSafeRelativePath(d.path)) err('E_PATH', `distribution.path: ${p}`);

  const gh = d.type === 'git' ? githubRepoOf(d.url) : null;
  const seen = new Map();
  let prev = null;
  entry.versions.forEach((v, i) => {
    const where = `versions[${i}]`;
    const sv = parseSemver(v.version);
    if (!sv) {
      err('E_VERSION', `${where}.version "${v.version}" is not SemVer 2.0.0`);
    } else {
      // Uniqueness by precedence: 1.0.0+a and 1.0.0+b are the same version.
      const key = v.version.split('+')[0];
      if (seen.has(key)) err('E_VERSION', `${where}.version "${v.version}" duplicates versions[${seen.get(key)}]`);
      else seen.set(key, i);
      if (prev && compareSemver(prev, sv) > 0) err('E_VERSION', `${where}.version "${v.version}" is out of order; versions must ascend by SemVer precedence (oldest first)`);
      prev = sv;
    }
    const urlProblems = checkSafeUrl(v.manifest);
    for (const p of urlProblems) err('E_UNSAFE_URL', `${where}.manifest: ${p}`);
    if (urlProblems.length === 0 && !/\/OPENFLANGE\.md$/.test(new URL(v.manifest).pathname)) {
      err('E_UNSAFE_URL', `${where}.manifest must point at a file named OPENFLANGE.md`);
    }
    if (d.type === 'git') {
      if (v.revision === undefined) {
        err('E_PIN', `${where}.revision is required for git distributions`);
      } else if (!FULL_SHA_RE.test(v.revision)) {
        err('E_PIN', `${where}.revision must be a full lowercase commit SHA (40 or 64 hex), not a branch, tag or abbreviation`);
      } else if (urlProblems.length === 0) {
        const segs = new URL(v.manifest).pathname.split('/');
        if (!segs.includes(v.revision)) {
          err('E_PIN', `${where}.manifest must be pinned to the commit in revision (the URL has no path segment ${v.revision})`);
        } else if (gh) {
          const u = new URL(v.manifest);
          const ok =
            u.hostname === 'raw.githubusercontent.com' &&
            segs[1]?.toLowerCase() === gh.owner.toLowerCase() &&
            segs[2]?.toLowerCase() === gh.repo.toLowerCase() &&
            segs[3] === v.revision;
          if (!ok) {
            err('E_PIN', `${where}.manifest must be https://raw.githubusercontent.com/${gh.owner}/${gh.repo}/${v.revision}/…/OPENFLANGE.md for this GitHub distribution`);
          } else if (d.path !== undefined && segs.slice(4, -1).join('/') !== d.path) {
            problems.push({ level: 'warning', file: rel, code: 'W_PATH', message: `${where}.manifest directory differs from distribution.path "${d.path}"` });
          }
        }
      }
    }
  });
}

/**
 * Load and validate the records of the two inGitDB collections: <root>/pipes/$records and
 * <root>/publishers/$records. (inGitDB itself validates them against the collection definitions;
 * this is the second layer, for what a column definition cannot express.)
 * @returns {{problems: object[], entries: object[], publishers: Map<string, object>}}
 *   entries: [{file, id, data}] for entries that passed the schema.
 */
export function validateRegistry(root, { schemasDir = DEFAULT_SCHEMAS_DIR, unpublishedAllowlist = loadUnpublishedAllowlist() } = {}) {
  const problems = [];
  const schemas = loadSchemas(schemasDir);
  const entries = [];
  const publishers = new Map();

  const seenLower = new Map();
  const collide = (rel) => {
    const lower = rel.toLowerCase().replace(/\.ya?ml$/, '');
    if (seenLower.has(lower)) problems.push({ level: 'error', file: rel, code: 'E_DUPLICATE', message: `collides (case-insensitively) with ${seenLower.get(lower)}` });
    else seenLower.set(lower, rel);
  };
  // Besides the inGitDB-managed directories, a collection directory may hold only its README.
  for (const collection of ['pipes', 'publishers']) {
    let dirents = [];
    try {
      dirents = fs.readdirSync(path.join(root, collection), { withFileTypes: true });
    } catch {
      /* a missing collection directory simply has no records */
    }
    for (const d of dirents) {
      if (['.collection', '$records'].includes(d.name) && d.isDirectory()) continue;
      if (d.name === 'README.md' && d.isFile()) continue;
      problems.push({ level: 'error', file: `${collection}/${d.name}`, code: 'E_LAYOUT', message: `records live in ${collection}/$records/; this is not part of the inGitDB layout` });
    }
  }

  // --- publishers/$records/<login>.yaml
  for (const rel of walk(root, PUBLISHERS_DIR, problems, 0)) {
    collide(rel);
    const where = parseRecordPath(rel);
    if (where.kind !== 'publisher') {
      const yml = rel.endsWith('.yml');
      problems.push({ level: 'error', file: rel, code: yml || !rel.endsWith('.yaml') ? 'E_LAYOUT' : 'E_FILENAME', message: where.reason });
      continue;
    }
    const login = where.publisher;
    const data = readYamlFile(root, rel, problems);
    if (data === undefined) continue;
    if (!schemas.publisher(data)) {
      for (const m of formatAjv(schemas.publisher.errors)) problems.push({ level: 'error', file: rel, code: 'E_SCHEMA', message: m });
      continue;
    }
    if (data.publisher !== login) problems.push({ level: 'error', file: rel, code: 'E_FILENAME', message: `publisher "${data.publisher}" does not match the record key "${login}"` });
    if (data.type === 'user' && !(data.owners.length === 1 && data.owners[0] === login)) {
      problems.push({ level: 'error', file: rel, code: 'E_PUBLISHER', message: 'a user namespace is owned by exactly that user: owners must be [<publisher>]' });
    }
    if (data.url !== undefined) for (const p of checkSafeUrl(data.url, { allowQuery: true })) problems.push({ level: 'error', file: rel, code: 'E_UNSAFE_URL', message: `url: ${p}` });
    publishers.set(login, { file: rel, data });
  }

  // --- pipes/$records/<publisher>~2F<name>.yaml (record key <publisher>/<name>)
  for (const rel of walk(root, PIPES_DIR, problems, 0)) {
    collide(rel);
    const where = parseRecordPath(rel);
    if (where.kind !== 'pipe') {
      problems.push({ level: 'error', file: rel, code: rel.endsWith('.yaml') ? 'E_FILENAME' : 'E_LAYOUT', message: where.reason });
      continue;
    }
    const { publisher, name } = where;
    const data = readYamlFile(root, rel, problems);
    if (data === undefined) continue;
    if (!schemas.entry(data)) {
      for (const m of formatAjv(schemas.entry.errors)) problems.push({ level: 'error', file: rel, code: 'E_SCHEMA', message: m });
      continue;
    }
    if (data.publisher !== publisher || data.name !== name) {
      problems.push({ level: 'error', file: rel, code: 'E_FILENAME', message: `publisher/name "${data.publisher}/${data.name}" does not match the record key "${publisher}/${name}"` });
      continue;
    }
    entries.push({ file: rel, id: `${publisher}/${name}`, data });
  }

  const ids = new Set(entries.map((e) => e.id));
  for (const e of entries) {
    if (!publishers.has(e.data.publisher)) {
      const exists = fs.existsSync(path.join(root, publisherRecordPath(e.data.publisher)));
      problems.push({ level: 'error', file: e.file, code: 'E_PUBLISHER', message: exists ? `${publisherRecordPath(e.data.publisher)} is invalid` : `missing ${publisherRecordPath(e.data.publisher)} for this namespace` });
    }
    checkEntry(e.data, e.file, problems);
    checkDeprecation(e.data.deprecated, 'deprecated', e.id, ids, e.file, problems);
    e.data.versions.forEach((v, i) => checkDeprecation(v.deprecated, `versions[${i}].deprecated`, e.id, ids, e.file, problems));
    if (e.data[UNPUBLISHED_KEY] !== undefined) {
      if (!unpublishedAllowlist.has(e.id)) {
        problems.push({ level: 'error', file: e.file, code: 'E_UNPUBLISHED', message: `${UNPUBLISHED_KEY} is reserved for maintainer-listed seed entries (tools/unpublished-allowlist.json)` });
      } else {
        problems.push({ level: 'warning', file: e.file, code: 'W_UNPUBLISHED', message: 'seed entry: its URLs are not resolvable until the referenced repository is published' });
      }
    }
  }
  entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return { problems, entries, publishers };
}

/** One line, no control characters: submitted strings must not be able to forge log lines or CI workflow commands. */
export function oneLine(s) {
  return String(s).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

export function formatProblem(p) {
  return `${p.level === 'error' ? 'ERROR  ' : 'WARNING'} ${oneLine(p.file)}: [${p.code}] ${oneLine(p.message)}`;
}
