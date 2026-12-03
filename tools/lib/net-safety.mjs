// Static URL and address safety rules shared by the validator and the fetcher.
import net from 'node:net';

function v4ToInt(ip) {
  const p = ip.split('.').map(Number);
  return ((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0;
}

const V4_BLOCKED = [
  ['0.0.0.0', 8], // "this network"
  ['10.0.0.0', 8], // private
  ['100.64.0.0', 10], // CGNAT
  ['127.0.0.0', 8], // loopback
  ['169.254.0.0', 16], // link-local incl. cloud metadata
  ['172.16.0.0', 12], // private
  ['192.0.0.0', 24], // IETF protocol assignments
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 relay
  ['192.168.0.0', 16], // private
  ['198.18.0.0', 15], // benchmarking
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // multicast
  ['240.0.0.0', 4], // reserved + broadcast
].map(([ip, bits]) => [v4ToInt(ip), bits]);

function isBlockedV4(ip) {
  const n = v4ToInt(ip);
  return V4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (~0 << (32 - bits)) >>> 0;
    return (n & mask) >>> 0 === (base & mask) >>> 0;
  });
}

/** Expand an IPv6 literal to 8 16-bit groups, or null. */
function expandV6(ip) {
  let s = ip.split('%')[0];
  const lastColon = s.lastIndexOf(':');
  if (s.includes('.')) {
    const v4 = s.slice(lastColon + 1);
    if (net.isIP(v4) !== 4) return null;
    const n = v4ToInt(v4);
    s = `${s.slice(0, lastColon + 1)}${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`;
  }
  const halves = s.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const fill = halves.length === 2 ? 8 - head.length - tail.length : 0;
  if (fill < 0) return null;
  const groups = [...head, ...Array(fill).fill('0'), ...tail].map((g) => parseInt(g, 16));
  if (groups.length !== 8 || groups.some((g) => Number.isNaN(g) || g < 0 || g > 0xffff)) return null;
  return groups;
}

function embeddedV4(groups) {
  return `${groups[6] >>> 8}.${groups[6] & 0xff}.${groups[7] >>> 8}.${groups[7] & 0xff}`;
}

/**
 * True when an IP address must never be contacted by the validator: private,
 * loopback, link-local, unique-local, multicast, documentation, transition
 * prefixes that embed IPv4 addresses, and anything that fails to parse.
 */
export function isBlockedAddress(address) {
  if (typeof address !== 'string') return true;
  const kind = net.isIP(address);
  if (kind === 4) return isBlockedV4(address);
  if (kind !== 6) return true; // fail closed
  const g = expandV6(address);
  if (!g) return true;
  if (g.every((x) => x === 0)) return true; // ::
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return true; // ::1
  if (g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff) return isBlockedV4(embeddedV4(g)); // ::ffff:a.b.c.d
  if (g.slice(0, 6).every((x) => x === 0)) return true; // deprecated IPv4-compatible ::a.b.c.d
  if (g[0] === 0x64 && g[1] === 0xff9b) return true; // NAT64 (64:ff9b::/96 and 64:ff9b:1::/48)
  if ((g[0] & 0xfe00) === 0xfc00) return true; // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true; // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true; // fec0::/10 site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true; // multicast
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true; // documentation
  if (g[0] === 0x2001 && g[1] === 0) return true; // Teredo
  if (g[0] === 0x2002) return true; // 6to4
  if (g[0] === 0x100 && g[1] === 0 && g[2] === 0 && g[3] === 0) return true; // discard-only
  return false;
}

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.intranet', '.lan', '.home', '.corp', '.home.arpa', '.test', '.invalid', '.example', '.onion'];
const BLOCKED_HOSTS = new Set(['localhost', 'metadata', 'metadata.google.internal', 'instance-data']);

/**
 * Static checks for a URL that the registry stores or fetches.
 * Returns a list of human-readable problems (empty = acceptable).
 * Options: allowQuery (default false).
 */
export function checkSafeUrl(raw, { allowQuery = false } = {}) {
  const problems = [];
  if (typeof raw !== 'string' || raw.length === 0) return ['URL is not a string'];
  if (raw.length > 2048) return ['URL is longer than 2048 characters'];
  if (/[\u0000- \u007f-\u009f\\]/.test(raw)) problems.push('URL contains whitespace, control characters or backslashes');
  if (!/^https:\/\//.test(raw)) problems.push('URL must use the https:// scheme (lowercase)');
  let u;
  try {
    u = new URL(raw);
  } catch {
    return [...problems, 'URL does not parse'];
  }
  if (u.protocol !== 'https:') return [...new Set([...problems, 'URL must use the https:// scheme (lowercase)'])];
  if (u.username !== '' || u.password !== '' || /^https:\/\/[^/?#]*@/.test(raw)) problems.push('URL must not contain credentials (userinfo)');
  if (u.port !== '' && u.port !== '443') problems.push('URL must not use a non-default port');
  if (u.hash !== '' || raw.includes('#')) problems.push('URL must not contain a fragment');
  if (!allowQuery && (u.search !== '' || raw.includes('?'))) problems.push('URL must not contain a query string (it may carry credentials)');
  // Path traversal: inspect the raw string, because URL parsing normalises dot segments away.
  const rawPath = raw.replace(/^https:\/\/[^/?#]*/, '').split(/[?#]/)[0];
  let decoded = rawPath;
  try {
    decoded = decodeURIComponent(rawPath);
  } catch {
    problems.push('URL path has invalid percent-encoding');
  }
  if (/%(?:2e|2f|5c|00)/i.test(rawPath)) problems.push('URL path must not percent-encode dots, slashes, backslashes or NUL');
  if (decoded.split('/').some((seg) => seg === '..' || seg === '.')) problems.push('URL path must not contain dot segments (path traversal)');
  if (rawPath.includes('//')) problems.push('URL path must not contain empty segments');
  problems.push(...checkSafeHost(u.hostname));
  return [...new Set(problems)];
}

export function checkSafeHost(hostname) {
  const host = String(hostname).toLowerCase().replace(/\.$/, '');
  const bare = host.startsWith('[') && host.endsWith(']') ? host.slice(1, -1) : host;
  if (net.isIP(bare) !== 0) {
    return [isBlockedAddress(bare) ? `host ${bare} is a private, loopback or link-local address` : 'host must be a DNS name, not an IP address literal'];
  }
  // Numeric-looking hosts (decimal/hex/octal IPv4 forms) are normalised to IPs by the URL parser;
  // anything still purely numeric here is refused outright.
  if (/^[0-9.x]+$/i.test(host)) return ['host must be a DNS name, not a numeric address'];
  if (!host.includes('.')) return [`host "${host}" is not a fully qualified public DNS name`];
  if (BLOCKED_HOSTS.has(host) || BLOCKED_HOST_SUFFIXES.some((s) => host.endsWith(s))) {
    return [`host "${host}" is a private or special-use name`];
  }
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(host)) return [`host "${host}" is not a valid DNS name`];
  return [];
}

/** Relative path inside a package/repository: no traversal, no absolute paths. */
export function checkSafeRelativePath(p) {
  if (typeof p !== 'string' || p.length === 0) return ['path is empty'];
  const problems = [];
  if (p.length > 1024) problems.push('path is longer than 1024 characters');
  if (/[\u0000-\u001f\u007f\\]/.test(p)) problems.push('path contains control characters or backslashes');
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p) || p.startsWith('~')) problems.push('path must be relative');
  const segs = p.split('/');
  if (segs.some((s) => s === '..')) problems.push('path must not contain ".." (path traversal)');
  if (segs.some((s) => s === '' || s === '.')) problems.push('path must not contain empty or "." segments');
  return problems;
}
