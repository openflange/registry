// Namespace ownership rules for pull requests.
//
// Ownership is ALWAYS judged against the BASE branch's records of the
// publishers collection (publishers/$records/<publisher>.yaml): a pull request
// cannot grant itself access by editing its own publisher record.
import fs from 'node:fs';
import path from 'node:path';
import { parseYamlSafe } from './yaml-safe.mjs';
import { MAX_ENTRY_BYTES } from './registry.mjs';
import { LOGIN_RE, parseRecordPath, publisherRecordPath } from './keys.mjs';
import { safeFetch, SafeFetchError } from './safe-fetch.mjs';

// Paths that define how the registry is judged, built or published. A change by a non-maintainer is
// flagged for maintainer review; CI always takes these from the base branch, never from the pull request.
export const PROTECTED_PREFIXES = ['tools/', 'schemas/', '.github/', '.ingitdb/', 'pipes/.collection/', 'publishers/.collection/', 'model/', 'ovdb/'];
export const PROTECTED_FILES = ['OVDB.md', 'ovdb.yaml', 'pipes/README.md', 'publishers/README.md'];

/**
 * Parse a changed-file list. Accepts `git diff --name-status -z` output
 * (NUL separated), `git diff --name-status` lines (TAB separated) or bare
 * paths (one per line, treated as modified). Renames count as delete + add.
 */
export function parseChangedFiles(text) {
  const changes = [];
  const push = (status, p) => {
    if (p !== undefined && p !== '') changes.push({ status, path: p });
  };
  if (text.includes('\0')) {
    const t = text.split('\0');
    for (let i = 0; i < t.length; ) {
      const s = t[i++];
      if (s === '') continue;
      if (/^[RC]\d*$/.test(s)) {
        const from = t[i++];
        const to = t[i++];
        if (s[0] === 'R') push('D', from);
        push('A', to);
      } else if (/^[A-Z]\d*$/.test(s)) {
        push(s[0], t[i++]);
      } else {
        push('M', s);
      }
    }
    return changes;
  }
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue;
    const cols = line.split('\t');
    if (cols.length >= 3 && /^[RC]\d*$/.test(cols[0])) {
      if (cols[0][0] === 'R') push('D', cols[1]);
      push('A', cols[2]);
    } else if (cols.length >= 2 && /^[A-Z]\d*$/.test(cols[0])) {
      push(cols[0][0], cols[1]);
    } else {
      push('M', line.trim());
    }
  }
  return changes;
}

/** Classify a repository path. */
export function classifyPath(p) {
  if (typeof p !== 'string' || p === '' || /[\u0000-\u001f\\"]/.test(p) || p.startsWith('/') || p.split('/').some((s) => s === '..' || s === '.' || s === '')) {
    return { kind: 'invalid' };
  }
  const record = parseRecordPath(p);
  if (record?.kind === 'pipe') return { kind: 'entry', namespace: record.publisher, name: record.name };
  if (record?.kind === 'publisher') return { kind: 'publisher', namespace: record.publisher };
  if (PROTECTED_PREFIXES.some((x) => p.startsWith(x)) || PROTECTED_FILES.includes(p)) return { kind: 'protected' };
  if (record?.kind === 'invalid' || p.startsWith('pipes/') || p.startsWith('publishers/')) return { kind: 'invalid' };
  return { kind: 'other' };
}

function readYaml(dir, rel) {
  const abs = path.join(dir, rel);
  let st;
  try {
    st = fs.lstatSync(abs);
  } catch {
    return undefined;
  }
  if (!st.isFile() || st.size > MAX_ENTRY_BYTES) return null;
  try {
    const data = parseYamlSafe(fs.readFileSync(abs, 'utf8'), { maxBytes: MAX_ENTRY_BYTES });
    return data !== null && typeof data === 'object' && !Array.isArray(data) ? data : null;
  } catch {
    return null;
  }
}

function ownersOf(data) {
  return Array.isArray(data?.owners) ? data.owners.filter((o) => typeof o === 'string').map((o) => o.toLowerCase()) : [];
}

export function githubOwnerOf(repoUrl) {
  if (typeof repoUrl !== 'string') return null;
  const m = /^(?:git\+)?(?:https:\/\/|git:\/\/|ssh:\/\/git@|git@)?(?:www\.)?github\.com[/:]([A-Za-z0-9-]+)\/[A-Za-z0-9._-]+?(?:\.git)?(?:[/#].*)?$/.exec(repoUrl.trim());
  if (m) return m[1].toLowerCase();
  const short = /^(?:github:)?([A-Za-z0-9-]+)\/[A-Za-z0-9._-]+$/.exec(repoUrl.trim());
  return short ? short[1].toLowerCase() : null;
}

/**
 * Facts provider backed by the public GitHub REST API, the npm registry and
 * /.well-known/openflange-publisher, all through the safe bounded fetcher.
 * Any failure to obtain a fact throws: callers fail closed.
 */
export function networkFacts({ token = undefined, fetchImpl = safeFetch } = {}) {
  return {
    async isPublicOrgMember(org, user) {
      const headers = { accept: 'application/vnd.github+json', 'x-github-api-version': '2022-11-28' };
      if (token) headers.authorization = `Bearer ${token}`; // read-only token, sent to api.github.com only, never across redirects
      const res = await fetchImpl(`https://api.github.com/orgs/${encodeURIComponent(org)}/public_members/${encodeURIComponent(user)}`, { headers, maxRedirects: 0 });
      if (res.status === 204) return true;
      if (res.status === 404) return false;
      throw new SafeFetchError('E_NETWORK', `GitHub API answered HTTP ${res.status} for the public membership of ${user} in ${org}`);
    },
    async npmRepository(pkg) {
      const res = await fetchImpl(`https://registry.npmjs.org/${pkg}/latest`, { headers: { accept: 'application/json' } });
      if (res.status === 404) return null;
      if (res.status !== 200) throw new SafeFetchError('E_NETWORK', `npm registry answered HTTP ${res.status} for ${pkg}`);
      const doc = JSON.parse(res.body.toString('utf8'));
      const repo = doc?.repository;
      return typeof repo === 'string' ? repo : typeof repo?.url === 'string' ? repo.url : null;
    },
    async wellKnownPublisher(origin) {
      const res = await fetchImpl(`${origin}/.well-known/openflange-publisher`, { headers: { accept: 'text/plain' }, maxBytes: 64 * 1024 });
      if (res.status === 404) return null;
      if (res.status !== 200) throw new SafeFetchError('E_NETWORK', `HTTP ${res.status} from ${origin}/.well-known/openflange-publisher`);
      return res.body.toString('utf8');
    },
  };
}

/** Facts provider for --dry-run and tests: answers only from injected data, never the network. */
export function injectedFacts(facts = {}) {
  const lower = (o) => Object.fromEntries(Object.entries(o ?? {}).map(([k, v]) => [k.toLowerCase(), v]));
  const orgs = lower(facts.orgPublicMembers);
  return {
    async isPublicOrgMember(org, user) {
      if (!(org in orgs)) return false;
      return orgs[org].map((x) => String(x).toLowerCase()).includes(user);
    },
    async npmRepository(pkg) {
      if (!facts.npmRepositories || !(pkg in facts.npmRepositories)) return null;
      return facts.npmRepositories[pkg];
    },
    async wellKnownPublisher(origin) {
      if (!facts.wellKnown || !(origin in facts.wellKnown)) return null;
      return facts.wellKnown[origin];
    },
  };
}

/** Facts provider used when there is no network permission at all. */
export function noFacts() {
  const fail = async () => {
    throw new SafeFetchError('E_NETWORK', 'network lookups are disabled');
  };
  return { isPublicOrgMember: fail, npmRepository: fail, wellKnownPublisher: fail };
}

/**
 * @param o.changes     [{status:'A'|'M'|'D'|…, path}]
 * @param o.author      GitHub login of the PR author
 * @param o.baseDir     checkout of the base branch (trusted publishers/)
 * @param o.headDir     checkout of the PR head/merge (untrusted data, only parsed)
 * @param o.maintainers logins allowed to change anything
 * @param o.facts       facts provider (networkFacts | injectedFacts | noFacts)
 * @param o.external    verify npm/http ownership through `facts` (the --fetch switch)
 * @returns {{allowed:boolean, denials:object[], review:object[], notes:string[]}}
 */
export async function checkOwnership({ changes, author, baseDir, headDir, maintainers = [], facts = noFacts(), external = false }) {
  const denials = [];
  const review = [];
  const notes = [];
  const deny = (p, reason) => denials.push({ path: p, reason });
  const login = typeof author === 'string' ? author.trim().toLowerCase() : '';
  if (!LOGIN_RE.test(login)) {
    return { allowed: false, denials: [{ path: '*', reason: `PR author login ${JSON.stringify(author)} is missing or not a valid GitHub login` }], review, notes };
  }
  const isMaintainer = maintainers.map((m) => String(m).toLowerCase()).includes(login);
  if (isMaintainer) notes.push(`${login} is a registry maintainer`);

  const namespaces = new Map(); // namespace -> [paths]
  const entryChanges = [];
  for (const c of changes) {
    const cls = classifyPath(c.path);
    if (cls.kind === 'invalid') {
      deny(c.path, 'not a valid registry path (expected pipes/$records/<publisher>~2F<name>.yaml or publishers/$records/<publisher>.yaml)');
    } else if (cls.kind === 'protected') {
      if (!isMaintainer) review.push({ path: c.path, reason: 'changes registry tooling, schemas, collection definitions, the OVDB publisher files or workflows: maintainer review required' });
    } else if (cls.kind === 'other') {
      if (!isMaintainer) review.push({ path: c.path, reason: 'not registry data: maintainer review required' });
    } else {
      if (!namespaces.has(cls.namespace)) namespaces.set(cls.namespace, []);
      namespaces.get(cls.namespace).push(c.path);
      if (cls.kind === 'entry' && c.status !== 'D') entryChanges.push({ ...cls, path: c.path });
    }
  }

  const approvedNamespaces = new Set();
  for (const [ns, paths] of namespaces) {
    const denyAll = (reason) => paths.forEach((p) => deny(p, reason));
    const pubFile = publisherRecordPath(ns);
    const base = readYaml(baseDir, pubFile);
    if (base === null) {
      if (isMaintainer) approvedNamespaces.add(ns);
      else denyAll(`${pubFile} on the base branch is unreadable; only a maintainer can repair it`);
      continue;
    }
    if (base !== undefined) {
      // Existing namespace: the author must already be an owner on the base branch.
      if (ownersOf(base).includes(login) || isMaintainer) approvedNamespaces.add(ns);
      else denyAll(`${login} is not listed in owners of ${pubFile} on the base branch`);
      continue;
    }
    // Brand-new namespace.
    const head = readYaml(headDir, pubFile);
    if (head === undefined || head === null) {
      denyAll(`new namespace "${ns}": the pull request must add a valid ${pubFile}`);
      continue;
    }
    if (isMaintainer) {
      approvedNamespaces.add(ns);
      continue;
    }
    if (!ownersOf(head).includes(login)) {
      denyAll(`new namespace "${ns}": owners in ${pubFile} must include the PR author ${login}`);
      continue;
    }
    if (ns === login) {
      if (head.type !== 'user') denyAll(`new namespace "${ns}" equals the author's login, so ${pubFile} must say type: user`);
      else approvedNamespaces.add(ns);
      continue;
    }
    let member;
    try {
      member = await facts.isPublicOrgMember(ns, login);
    } catch (err) {
      denyAll(`new namespace "${ns}": could not verify that ${login} is a public member of the GitHub organisation "${ns}" (${err.message}); failing closed`);
      continue;
    }
    if (!member) {
      denyAll(`new namespace "${ns}": it is neither ${login}'s own login nor a GitHub organisation where ${login} is a PUBLIC member (make the membership public, then re-run)`);
    } else if (head.type !== 'org') {
      denyAll(`new namespace "${ns}" is a GitHub organisation, so ${pubFile} must say type: org`);
    } else {
      approvedNamespaces.add(ns);
      notes.push(`${login} is a public member of the organisation ${ns}`);
    }
  }

  // External ownership: is the package / endpoint the entry points at controlled by the publisher?
  for (const e of entryChanges) {
    if (!approvedNamespaces.has(e.namespace)) continue;
    const data = readYaml(headDir, e.path);
    const d = data?.distribution;
    if (!d || typeof d !== 'object') continue; // schema errors are validate.mjs' job
    const flag = (reason) => {
      if (!isMaintainer) review.push({ path: e.path, reason });
    };
    if (d.type === 'git') {
      const owner = githubOwnerOf(d.url);
      if (owner === e.namespace) notes.push(`${e.path}: GitHub repository is owned by ${e.namespace}`);
      else flag(`external ownership not machine-verifiable: git repository ${JSON.stringify(d.url)} is not a GitHub repository owned by "${e.namespace}"`);
    } else if (d.type === 'npm' || d.type === 'http') {
      if (!external) {
        flag(`external ownership of the ${d.type} distribution was not verified (run with --fetch)`);
        continue;
      }
      try {
        if (d.type === 'npm') {
          if (typeof d.package !== 'string' || !/^(@[a-z0-9~-][a-z0-9._~-]*\/)?[a-z0-9~-][a-z0-9._~-]*$/.test(d.package)) continue;
          const repo = await facts.npmRepository(d.package);
          const owner = githubOwnerOf(repo);
          if (owner === e.namespace) notes.push(`${e.path}: npm package ${d.package} declares a repository owned by ${e.namespace}`);
          else deny(e.path, `npm package "${d.package}" ${repo ? `declares repository ${JSON.stringify(repo)}` : 'does not exist or declares no repository'}; its "repository" field must point at a GitHub repository owned by "${e.namespace}"`);
        } else {
          let origin;
          try {
            origin = new URL(d.url).origin;
          } catch {
            continue;
          }
          const text = await facts.wellKnownPublisher(origin);
          const lines = typeof text === 'string' ? text.split(/\r?\n/).map((l) => l.trim().toLowerCase()) : [];
          if (lines.includes(e.namespace)) notes.push(`${e.path}: ${origin} lists ${e.namespace} in /.well-known/openflange-publisher`);
          else deny(e.path, `${origin}/.well-known/openflange-publisher must exist and contain the line "${e.namespace}" to prove control of the endpoint`);
        }
      } catch (err) {
        deny(e.path, `could not verify external ownership of the ${d.type} distribution (${err.message}); failing closed`);
      }
    } else if (typeof d.type === 'string') {
      flag(`external ownership of ${d.type} distributions cannot be verified automatically: maintainer review required`);
    }
  }

  return { allowed: denials.length === 0, denials, review, notes };
}
