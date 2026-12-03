// Generate registry entries from manifests in a LOCAL checkout of a repository.
// Two modes: the default writes SEED entries for a repository that is not
// published yet (marked x-openflange-unpublished); `published: true` writes
// ordinary entries, pinned to the checkout's HEAD, with no marker — the caller
// must then prove that every manifest URL resolves (tools/seed-from-local.mjs
// --published does, before writing anything). Maintainer tooling: it reads files and asks Git
// for the checkout's HEAD; it never runs anything from the checkout.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { stringify } from 'yaml';
import { parseManifest } from './manifest.mjs';
import { sha256Integrity } from './verify.mjs';
import { parseYamlSafe } from './yaml-safe.mjs';
import { REGISTRY_SPEC, UNPUBLISHED_KEY } from './registry.mjs';
import { checkSafeRelativePath } from './net-safety.mjs';
import { pipeRecordPath } from './keys.mjs';

export const PLACEHOLDER_REVISION = '0'.repeat(40);
export const PLACEHOLDER_INTEGRITY = `sha256-${'0'.repeat(64)}`;
const MAX_MANIFEST = 1024 * 1024;

const DEFAULT_MEDIA = {
  records: 'application/x-ndjson',
  values: 'application/x-ndjson',
  batches: 'application/vnd.apache.arrow.stream',
  windows: 'application/x-ndjson; profile="openflange-windows"',
  text: 'text/plain; charset=utf-8',
  binary: 'application/octet-stream',
};
const SCALARS = new Set(['string', 'number', 'integer', 'boolean', 'null']);

function portMediaTypes(port) {
  if (Array.isArray(port?.mediaTypes) && port.mediaTypes.length > 0) return port.mediaTypes.filter((m) => typeof m === 'string');
  let kind = port?.kind;
  if (kind === undefined) {
    const t = port?.schema?.format === 'json-schema' ? port.schema.definition?.type : undefined;
    kind = typeof t === 'string' && SCALARS.has(t) ? 'values' : 'records';
  }
  return DEFAULT_MEDIA[kind] ? [DEFAULT_MEDIA[kind]] : [];
}

const INTERPRETERS = [
  [/^rscript$/i, 'r', 'rscript'],
  [/^python3?$/i, 'python', 'python'],
  [/^node$/i, 'javascript', 'node'],
  [/^duckdb$/i, 'sql', 'duckdb'],
];
const SCRIPT_LANG = { r: ['r', 'rscript'], python: ['python', 'python'], node: ['javascript', 'node'], javascript: ['javascript', 'node'] };

function readManifestFile(file) {
  const st = fs.lstatSync(file);
  if (!st.isFile() || st.size > MAX_MANIFEST) throw new Error(`${file} is not a regular file under 1 MiB`);
  const bytes = fs.readFileSync(file);
  return { bytes, ...parseManifest(bytes) };
}

/** Languages and runtimes implied by an implementation; composites recurse into local children. */
function implementationTraits(fm, dir, sourceRoot, depth = 0) {
  const langs = new Set();
  const runtimes = new Set();
  const impl = fm.implementation ?? {};
  const lang = typeof impl.language === 'string' ? impl.language.toLowerCase() : undefined;
  switch (impl.type) {
    case 'expression':
    case 'script':
      if (lang === 'starlark' || lang === undefined) {
        langs.add('starlark');
        runtimes.add('starlark');
      } else if (SCRIPT_LANG[lang]) {
        langs.add(SCRIPT_LANG[lang][0]);
        runtimes.add(SCRIPT_LANG[lang][1]);
        runtimes.add('subprocess');
      } else {
        langs.add(lang);
        runtimes.add('subprocess');
      }
      break;
    case 'executable': {
      runtimes.add('subprocess');
      const exe = path.basename(String(impl.command?.[0] ?? ''));
      const hit = INTERPRETERS.find(([re]) => re.test(exe));
      if (hit) {
        langs.add(hit[1]);
        runtimes.add(hit[2]);
      }
      break;
    }
    case 'http':
      runtimes.add('http');
      break;
    case 'builtin':
      runtimes.add('go');
      break;
    case 'pipeline': {
      if (depth >= 4 || typeof impl.path !== 'string' || checkSafeRelativePath(impl.path).length > 0) break;
      const file = path.join(dir, impl.path);
      if (!fs.existsSync(file) || fs.statSync(file).size > MAX_MANIFEST) break;
      let pipeline;
      try {
        pipeline = parseYamlSafe(fs.readFileSync(file, 'utf8'));
      } catch {
        break;
      }
      for (const node of Object.values(pipeline?.nodes ?? {})) {
        const ref = node?.pipe;
        if (typeof ref !== 'string' || !(ref.startsWith('./') || ref.startsWith('../'))) continue;
        let child = path.resolve(path.dirname(file), ref);
        if (!child.startsWith(path.resolve(sourceRoot) + path.sep)) continue; // never leave the checkout
        if (fs.existsSync(child) && fs.statSync(child).isDirectory()) child = path.join(child, 'OPENFLANGE.md');
        if (!fs.existsSync(child)) continue;
        try {
          const sub = implementationTraits(readManifestFile(child).frontmatter, path.dirname(child), sourceRoot, depth + 1);
          sub.languages.forEach((l) => langs.add(l));
          sub.runtimes.forEach((r) => runtimes.add(r));
        } catch {
          /* unreadable child: traits stay partial; config overrides can fill in */
        }
      }
      break;
    }
    default:
      break;
  }
  return { languages: [...langs].sort(), runtimes: [...runtimes].sort() };
}

function git(dir, ...argv) {
  try {
    return execFileSync('git', ['-C', dir, ...argv], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

/** HEAD of the checkout if `rel` is committed there and unmodified; else null. */
function committedRevision(source, rel) {
  if (git(source, 'rev-parse', '--show-prefix') !== '') return null; // not the root of its own repository
  const head = git(source, 'rev-parse', 'HEAD');
  if (!head || !/^[0-9a-f]{40}$/.test(head)) return null;
  if (git(source, 'ls-files', '--error-unmatch', '--', rel) === null) return null;
  if (git(source, 'status', '--porcelain', '--', rel) !== '') return null;
  return head;
}

/** Bounded search for OPENFLANGE.md files whose frontmatter id equals `name`. */
function discover(source, name) {
  const hits = [];
  const walk = (rel, depth) => {
    if (depth > 6 || hits.length >= 20) return;
    let dirents;
    try {
      dirents = fs.readdirSync(path.join(source, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const d of dirents.sort((a, b) => (a.name < b.name ? -1 : 1))) {
      if (d.isDirectory() && !d.name.startsWith('.') && d.name !== 'node_modules' && d.name !== 'vendor') walk(path.posix.join(rel, d.name), depth + 1);
      else if (d.isFile() && d.name === 'OPENFLANGE.md') {
        try {
          if (readManifestFile(path.join(source, rel, d.name)).frontmatter.id === name) hits.push(rel);
        } catch {
          /* not a readable manifest */
        }
      }
    }
  };
  walk('', 0);
  return hits;
}

function rawUrl(repository, revision, rel) {
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)\/?$/.exec(repository);
  if (!m) throw new Error(`seed repository must be https://github.com/<owner>/<repo>, got ${repository}`);
  return `https://raw.githubusercontent.com/${m[1]}/${m[2]}/${revision}/${rel}/OPENFLANGE.md`;
}

const uniq = (a) => [...new Set(a)];

/**
 * @param config {publisher, repository, pipes:[{name, path, overrides?, fallback}]}
 * @param source local checkout directory (may be missing or incomplete)
 * @param options.published    write published entries (no unpublished marker); every pipe must then have a
 *                             committed, unmodified manifest, otherwise its result has status 'error'
 * @param options.publishedAt  (name) => 'YYYY-MM-DD' for versions[].publishedAt in published mode
 * @returns [{name, file, text, data, status: 'published'|'local-commit'|'local-file'|'placeholder'|'error', path, notes:[]}]
 */
export function generateSeeds(config, source, { published = false, publishedAt = () => undefined } = {}) {
  const results = [];
  for (const pipe of config.pipes) {
    const notes = [];
    let rel = pipe.path;
    let manifest = null;
    const tryRead = (r) => {
      const file = path.join(source, r, 'OPENFLANGE.md');
      if (!fs.existsSync(file)) return null;
      const m = readManifestFile(file);
      if (m.frontmatter.id !== pipe.name) {
        notes.push(`${r}/OPENFLANGE.md has id ${JSON.stringify(m.frontmatter.id)}, not "${pipe.name}"`);
        return null;
      }
      return m;
    };
    if (fs.existsSync(source)) {
      try {
        manifest = tryRead(rel);
        if (!manifest) {
          const found = discover(source, pipe.name);
          if (found.length > 0) {
            rel = found.sort((a, b) => a.length - b.length || (a < b ? -1 : 1))[0];
            notes.push(`not at configured path ${pipe.path}; discovered at ${rel}${found.length > 1 ? ` (other candidates: ${found.slice(1).join(', ')})` : ''}`);
            manifest = tryRead(rel);
          }
        }
      } catch (err) {
        notes.push(`manifest unreadable: ${err.message}`);
        manifest = null;
      }
    }

    let entry;
    let status;
    const base = { spec: REGISTRY_SPEC, publisher: config.publisher, name: pipe.name };
    if (published && !(manifest && committedRevision(source, `${rel}/OPENFLANGE.md`))) {
      notes.push(manifest ? 'manifest is not committed (or is modified) in the checkout: a published entry must pin a real commit' : 'no manifest found in the checkout');
      results.push({ name: pipe.name, file: pipeRecordPath(config.publisher, pipe.name), text: null, data: null, status: 'error', path: rel, notes });
      continue;
    }
    if (manifest) {
      const fm = manifest.frontmatter;
      const traits = implementationTraits(fm, path.join(source, rel), source);
      const media = uniq([...Object.values(fm.inputs ?? {}), ...Object.values(fm.outputs ?? {})].flatMap(portMediaTypes)).sort();
      const revision = committedRevision(source, `${rel}/OPENFLANGE.md`);
      status = published ? 'published' : revision ? 'local-commit' : 'local-file';
      const rev = revision ?? PLACEHOLDER_REVISION;
      const o = pipe.overrides ?? {};
      const f = pipe.fallback ?? {};
      entry = {
        ...base,
        title: o.title ?? fm.title ?? f.title,
        description: o.description ?? (typeof fm.description === 'string' ? fm.description.trim() : undefined) ?? f.description,
        license: o.license ?? fm.license ?? f.license,
        keywords: o.keywords ?? fm.keywords ?? f.keywords,
        languages: o.languages ?? (traits.languages.length ? traits.languages : f.languages),
        runtimes: o.runtimes ?? (traits.runtimes.length ? traits.runtimes : f.runtimes),
        mediaTypes: o.mediaTypes ?? (media.length ? media : f.mediaTypes),
        distribution: { type: 'git', url: config.repository, path: rel },
        deprecated: false,
        versions: [{ version: String(fm.version), manifest: rawUrl(config.repository, rev, rel), revision: rev, integrity: sha256Integrity(manifest.bytes), publishedAt: published ? publishedAt(pipe.name, String(fm.version), rev) : undefined, deprecated: false }],
        [UNPUBLISHED_KEY]: published ? undefined : {
          reason: `${config.repository} is not published yet, so the manifest URL does not resolve.`,
          revision: revision ? 'local-commit' : 'placeholder',
          integrity: 'local-file',
        },
      };
      for (const k of Object.keys(entry.versions[0])) if (entry.versions[0][k] === undefined) delete entry.versions[0][k];
      if (!revision) notes.push('manifest is not committed (or modified) in the local checkout: revision is an all-zero placeholder');
    } else {
      status = 'placeholder';
      const f = pipe.fallback ?? {};
      entry = {
        ...base,
        title: f.title,
        description: f.description,
        license: f.license,
        keywords: f.keywords,
        languages: f.languages,
        runtimes: f.runtimes,
        mediaTypes: f.mediaTypes,
        distribution: { type: 'git', url: config.repository, path: pipe.path },
        deprecated: false,
        versions: [{ version: f.version ?? '0.1.0', manifest: rawUrl(config.repository, PLACEHOLDER_REVISION, pipe.path), revision: PLACEHOLDER_REVISION, integrity: PLACEHOLDER_INTEGRITY, deprecated: false }],
        [UNPUBLISHED_KEY]: {
          reason: `${config.repository} is not published yet and no local manifest was available when this entry was generated.`,
          revision: 'placeholder',
          integrity: 'placeholder',
        },
      };
      notes.push('no local manifest found: metadata comes from the seed config, revision and integrity are all-zero placeholders');
    }
    for (const k of Object.keys(entry)) if (entry[k] === undefined) delete entry[k];
    const banner = {
      published: `# Generated from the manifest at commit ${entry.versions[0].revision}\n# of ${config.repository} (path ${rel}).\n`,
      'local-commit': '# SEED ENTRY — NOT YET RESOLVABLE. Integrity is of the local manifest; revision is a LOCAL commit\n# of an unpublished repository and will change if that history is rewritten before publication.\n',
      'local-file': '# SEED ENTRY — NOT YET RESOLVABLE. Integrity is of the local manifest file; revision is an\n# ALL-ZERO PLACEHOLDER because the manifest was not committed in the local checkout.\n',
      placeholder: '# PLACEHOLDER SEED ENTRY — NOT RESOLVABLE. Revision and integrity are ALL-ZERO PLACEHOLDERS and the\n# metadata was written by hand; no manifest was available when this file was generated.\n',
    }[status];
    const text = `${banner}# Generated by tools/seed-from-local.mjs — regenerate instead of editing by hand.\n${stringify(entry, { lineWidth: 0 }).replace(/^(\s+publishedAt: )(\d{4}-\d{2}-\d{2})$/m, '$1"$2"')}`;
    results.push({ name: pipe.name, file: pipeRecordPath(config.publisher, pipe.name), text, data: entry, status, path: rel, notes });
  }
  return results;
}
