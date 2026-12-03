// Minimal SemVer 2.0.0 parsing and precedence (no ranges needed here).
const RE =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/;

export const SEMVER_PATTERN = RE.source;

export function parseSemver(v) {
  if (typeof v !== 'string' || v.length > 256) return null;
  const m = RE.exec(v);
  if (!m) return null;
  return {
    major: BigInt(m[1]),
    minor: BigInt(m[2]),
    patch: BigInt(m[3]),
    prerelease: m[4] ? m[4].split('.') : [],
    build: m[5] ?? null,
  };
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Precedence comparison; build metadata is ignored (SemVer §10). */
export function compareSemver(x, y) {
  const a = typeof x === 'string' ? parseSemver(x) : x;
  const b = typeof y === 'string' ? parseSemver(y) : y;
  if (!a || !b) throw new Error('invalid SemVer');
  let c = cmp(a.major, b.major) || cmp(a.minor, b.minor) || cmp(a.patch, b.patch);
  if (c) return c;
  if (!a.prerelease.length && !b.prerelease.length) return 0;
  if (!a.prerelease.length) return 1;
  if (!b.prerelease.length) return -1;
  const n = Math.min(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < n; i++) {
    const p = a.prerelease[i];
    const q = b.prerelease[i];
    const pn = /^\d+$/.test(p);
    const qn = /^\d+$/.test(q);
    if (pn && qn) c = cmp(BigInt(p), BigInt(q));
    else if (pn) c = -1;
    else if (qn) c = 1;
    else c = cmp(p, q);
    if (c) return c;
  }
  return cmp(a.prerelease.length, b.prerelease.length);
}

/**
 * The "latest" version of an entry: highest non-deprecated stable version;
 * else highest non-deprecated pre-release; else highest overall.
 */
export function pickLatest(versions) {
  const parsed = versions
    .map((v) => ({ v, s: parseSemver(v.version) }))
    .filter((x) => x.s);
  if (parsed.length === 0) return null;
  const best = (list) => list.reduce((m, x) => (!m || compareSemver(x.s, m.s) > 0 ? x : m), null);
  const live = parsed.filter((x) => !isDeprecated(x.v.deprecated));
  const stable = live.filter((x) => x.s.prerelease.length === 0);
  return (best(stable) ?? best(live) ?? best(parsed)).v;
}

export function isDeprecated(d) {
  return d === true || (d !== null && typeof d === 'object');
}
