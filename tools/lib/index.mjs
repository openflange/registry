// Pure index construction: validated entries in, deterministic documents out.
import { REGISTRY_SPEC } from './registry.mjs';
import { pickLatest } from './semver.mjs';

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** Stable key order for a pipe object; unknown (x-) keys follow, sorted. */
const PIPE_KEYS = ['id', 'spec', 'publisher', 'name', 'title', 'description', 'license', 'keywords', 'languages', 'runtimes', 'mediaTypes', 'distribution', 'deprecated', 'latest', 'versions'];
const VERSION_KEYS = ['version', 'manifest', 'revision', 'integrity', 'publishedAt', 'deprecated'];

function ordered(obj, keys) {
  const out = {};
  for (const k of keys) if (obj[k] !== undefined) out[k] = obj[k];
  for (const k of Object.keys(obj).sort()) if (!(k in out) && obj[k] !== undefined) out[k] = obj[k];
  return out;
}

export function toIndexPipe(entry) {
  const latest = pickLatest(entry.versions);
  return ordered(
    {
      ...entry,
      id: `${entry.publisher}/${entry.name}`,
      keywords: entry.keywords ?? [],
      languages: entry.languages ?? [],
      runtimes: entry.runtimes ?? [],
      mediaTypes: entry.mediaTypes ?? [],
      deprecated: entry.deprecated ?? false,
      latest: latest.version,
      versions: entry.versions.map((v) => ordered({ ...v, deprecated: v.deprecated ?? false }, VERSION_KEYS)),
    },
    PIPE_KEYS,
  );
}

function facet(pipes, valuesOf) {
  const counts = new Map();
  for (const p of pipes) for (const v of new Set(valuesOf(p))) counts.set(v, (counts.get(v) ?? 0) + 1);
  return [...counts].map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count || cmp(a.value, b.value));
}

/**
 * @param entries      entry objects (already validated)
 * @param meta         {generatedAt: ISO string, commit: string|null} (commit is omitted from the output when null)
 * @returns {{index: object, ndjson: string, facets: object, json: string, facetsJson: string}}
 */
export function buildIndex(entries, { generatedAt, commit }) {
  const pipes = entries.map(toIndexPipe).sort((a, b) => cmp(a.id, b.id));
  const index = { spec: REGISTRY_SPEC, generatedAt, ...(commit ? { commit } : {}), pipes };
  const facets = {
    spec: REGISTRY_SPEC,
    generatedAt,
    ...(commit ? { commit } : {}),
    total: pipes.length,
    facets: {
      languages: facet(pipes, (p) => p.languages),
      runtimes: facet(pipes, (p) => p.runtimes),
      licenses: facet(pipes, (p) => (p.license ? [p.license] : [])),
      distributionTypes: facet(pipes, (p) => [p.distribution.type]),
      mediaTypes: facet(pipes, (p) => p.mediaTypes),
      publishers: facet(pipes, (p) => [p.publisher]),
      keywords: facet(pipes, (p) => p.keywords),
    },
  };
  return {
    index,
    facets,
    json: `${JSON.stringify(index, null, 2)}\n`,
    ndjson: pipes.map((p) => `${JSON.stringify(p)}\n`).join(''),
    facetsJson: `${JSON.stringify(facets, null, 2)}\n`,
  };
}
