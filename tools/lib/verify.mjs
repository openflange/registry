// Manifest verification for `validate --fetch`: download (or read from a
// mirror) each version's OPENFLANGE.md and check integrity, safe frontmatter,
// id/version agreement and the attribution link. Content is only ever parsed.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { safeFetch, SafeFetchError, DEFAULT_MAX_BYTES } from './safe-fetch.mjs';
import { checkSafeUrl } from './net-safety.mjs';
import { parseManifest, hasAttributionLink, ManifestError, PIPE_SPEC, ATTRIBUTION_URL } from './manifest.mjs';
import { UNPUBLISHED_KEY } from './registry.mjs';

export function sha256Integrity(bytes) {
  return `sha256-${crypto.createHash('sha256').update(bytes).digest('hex')}`;
}

/** Parse `--mirror <url-prefix>=<local-dir>` values. */
export function parseMirror(spec) {
  const i = spec.lastIndexOf('=');
  if (i <= 0 || i === spec.length - 1) throw new Error(`--mirror expects <url-prefix>=<local-dir>, got "${spec}"`);
  let prefix = spec.slice(0, i);
  if (!prefix.startsWith('https://')) throw new Error('--mirror URL prefix must start with https://');
  if (!prefix.endsWith('/')) prefix += '/';
  return { prefix, dir: path.resolve(spec.slice(i + 1)) };
}

/** Read a mirrored URL from disk, or return null when no mirror covers it. */
export function readFromMirror(url, mirrors, maxBytes = DEFAULT_MAX_BYTES) {
  const m = mirrors.find((x) => url.startsWith(x.prefix));
  if (!m) return null;
  const rel = url.slice(m.prefix.length);
  if (rel === '' || rel.split('/').some((s) => s === '' || s === '.' || s === '..') || /[\\\u0000?#%]/.test(rel)) {
    throw new SafeFetchError('E_UNSAFE_URL', `mirror path "${rel}" is not a plain relative path`);
  }
  const abs = path.join(m.dir, rel);
  let real;
  let st;
  try {
    real = fs.realpathSync(abs);
    st = fs.statSync(real);
  } catch {
    throw new SafeFetchError('E_NETWORK', `not found in mirror: ${abs}`);
  }
  const realRoot = fs.realpathSync(m.dir);
  if (real !== realRoot && !real.startsWith(realRoot + path.sep)) throw new SafeFetchError('E_UNSAFE_URL', `mirror path escapes ${m.dir}`);
  if (!st.isFile()) throw new SafeFetchError('E_NETWORK', `not a file in mirror: ${abs}`);
  if (st.size > maxBytes) throw new SafeFetchError('E_TOO_LARGE', `mirror file is ${st.size} bytes, limit is ${maxBytes}`);
  return fs.readFileSync(real);
}

/** Checks on the manifest bytes of one version. Returns problems (without file). */
export function checkManifestBytes(bytes, entry, version) {
  const out = [];
  const actual = sha256Integrity(bytes);
  if (actual !== version.integrity) {
    out.push({ code: 'E_INTEGRITY', message: `integrity mismatch: entry says ${version.integrity}, manifest is ${actual}` });
  }
  let parsed;
  try {
    parsed = parseManifest(bytes);
  } catch (err) {
    if (!(err instanceof ManifestError)) throw err;
    out.push({ code: err.code, message: err.message });
    return out;
  }
  const fm = parsed.frontmatter;
  if (fm.spec !== PIPE_SPEC) out.push({ code: 'E_MANIFEST', message: `manifest spec is ${JSON.stringify(fm.spec)}, expected "${PIPE_SPEC}"` });
  if (fm.id !== entry.name) out.push({ code: 'E_MANIFEST', message: `manifest id ${JSON.stringify(fm.id)} does not match entry name "${entry.name}"` });
  if (fm.version !== version.version) out.push({ code: 'E_MANIFEST', message: `manifest version ${JSON.stringify(fm.version)} does not match entry version "${version.version}"` });
  if (!hasAttributionLink(parsed.body)) {
    out.push({ code: 'E_ATTRIBUTION', message: `manifest body has no visible Markdown link to ${ATTRIBUTION_URL} (links in comments and code do not count)` });
  }
  return out;
}

/**
 * @param entries  [{file, id, data}] from validateRegistry
 * @param options  {mirrors, only:Set<file>|null, fetchOptions, fetchImpl}
 */
export async function verifyManifests(entries, { mirrors = [], only = null, fetchOptions = {}, fetchImpl = safeFetch } = {}) {
  const problems = [];
  let verified = 0;
  let skipped = 0;
  for (const e of entries) {
    if (only && !only.has(e.file)) continue;
    const unpublished = e.data[UNPUBLISHED_KEY];
    for (const [i, v] of e.data.versions.entries()) {
      const where = `versions[${i}] (${v.version})`;
      if (checkSafeUrl(v.manifest).length > 0) continue; // already reported offline; never fetched
      if (unpublished !== undefined && unpublished !== null && typeof unpublished === 'object' && unpublished.integrity === 'placeholder') {
        skipped++;
        problems.push({ level: 'warning', file: e.file, code: 'W_UNPUBLISHED', message: `${where}: placeholder revision/integrity — manifest not verified` });
        continue;
      }
      let bytes;
      try {
        bytes = readFromMirror(v.manifest, mirrors);
        if (bytes === null) {
          if (unpublished !== undefined) {
            skipped++;
            problems.push({ level: 'warning', file: e.file, code: 'W_UNPUBLISHED', message: `${where}: not fetched — seed entry is not published yet and no --mirror covers ${v.manifest}` });
            continue;
          }
          const res = await fetchImpl(v.manifest, { accept: 'text/markdown, text/plain;q=0.9, */*;q=0.1', ...fetchOptions });
          if (res.status !== 200) throw new SafeFetchError('E_NETWORK', `HTTP ${res.status} from ${res.url}`);
          bytes = res.body;
        }
      } catch (err) {
        if (!(err instanceof SafeFetchError)) throw err;
        problems.push({ level: 'error', file: e.file, code: 'E_FETCH', message: `${where}: ${err.code}: ${err.message}` });
        continue;
      }
      const found = checkManifestBytes(bytes, e.data, v);
      for (const p of found) problems.push({ level: 'error', file: e.file, code: p.code, message: `${where}: ${p.message}` });
      verified++;
    }
  }
  return { problems, verified, skipped };
}
