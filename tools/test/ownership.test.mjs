import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { checkOwnership, parseChangedFiles, classifyPath, injectedFacts, noFacts, networkFacts, githubOwnerOf } from '../lib/ownership.mjs';
import { SafeFetchError } from '../lib/safe-fetch.mjs';
import { tmpDir, writeTree, entry, publisher, fakeNet } from './helpers.mjs';

/** base: acme (owners alice, carol) with acme/hello. head starts as a copy of base plus `headFiles`. */
function repos(t, headFiles = {}, remove = []) {
  const baseFiles = { 'publishers/acme.yaml': publisher('acme', { owners: ['alice', 'carol'] }), 'pipes/acme/hello.yaml': entry('acme', 'hello') };
  const baseDir = writeTree(tmpDir(t), baseFiles);
  const headDir = writeTree(tmpDir(t), { ...baseFiles, ...headFiles });
  for (const r of remove) fs.rmSync(path.join(headDir, r));
  return { baseDir, headDir };
}
const run = (r, author, changes, extra = {}) =>
  checkOwnership({ ...r, author, changes: changes.map((c) => (typeof c === 'string' ? { status: 'M', path: c } : c)), maintainers: ['root-admin'], facts: injectedFacts({}), ...extra });

test('changed-file list parsing: bare, name-status and -z forms', () => {
  assert.deepEqual(parseChangedFiles('pipes/a/b.yaml\npublishers/a.yaml\n'), [{ status: 'M', path: 'pipes/a/b.yaml' }, { status: 'M', path: 'publishers/a.yaml' }]);
  assert.deepEqual(parseChangedFiles('A\tpipes/a/b.yaml\nD\tpipes/a/c.yaml\nR100\tpipes/a/x.yaml\tpipes/z/x.yaml\n'), [
    { status: 'A', path: 'pipes/a/b.yaml' },
    { status: 'D', path: 'pipes/a/c.yaml' },
    { status: 'D', path: 'pipes/a/x.yaml' },
    { status: 'A', path: 'pipes/z/x.yaml' },
  ]);
  assert.deepEqual(parseChangedFiles('M\0pipes/a/b.yaml\0R090\0pipes/a/x.yaml\0pipes/z/x.yaml\0'), [
    { status: 'M', path: 'pipes/a/b.yaml' },
    { status: 'D', path: 'pipes/a/x.yaml' },
    { status: 'A', path: 'pipes/z/x.yaml' },
  ]);
});

test('path classification', () => {
  assert.equal(classifyPath('pipes/acme/hello.yaml').kind, 'entry');
  assert.equal(classifyPath('publishers/acme.yaml').kind, 'publisher');
  for (const p of ['tools/validate.mjs', 'schemas/entry.schema.json', '.github/workflows/validate-pr.yml']) assert.equal(classifyPath(p).kind, 'protected', p);
  for (const p of ['README.md', 'LICENSE', 'docs/x.md']) assert.equal(classifyPath(p).kind, 'other', p);
  for (const p of ['pipes/acme/../evil/x.yaml', 'pipes/Acme/x.yaml', 'pipes/acme/x.yml', 'pipes/x.yaml', 'publishers/a/b.yaml', '/etc/passwd', 'pipes/acme/a\nb.yaml', '']) assert.equal(classifyPath(p).kind, 'invalid', JSON.stringify(p));
});

test('ALLOW: an owner listed on the base branch changes their namespace', async (t) => {
  const res = await run(repos(t), 'alice', ['pipes/acme/hello.yaml']);
  assert.equal(res.allowed, true);
  assert.deepEqual(res.review, []);
});

test('ALLOW: login comparison is case-insensitive', async (t) => {
  assert.equal((await run(repos(t), 'Alice', ['pipes/acme/hello.yaml'])).allowed, true);
});

test('ALLOW: an owner deletes an entry', async (t) => {
  const r = repos(t, {}, ['pipes/acme/hello.yaml']);
  assert.equal((await run(r, 'carol', [{ status: 'D', path: 'pipes/acme/hello.yaml' }])).allowed, true);
});

test('DENY: someone who is not an owner', async (t) => {
  const res = await run(repos(t), 'mallory', ['pipes/acme/hello.yaml']);
  assert.equal(res.allowed, false);
  assert.match(res.denials[0].reason, /not listed in owners/);
});

test('DENY: a PR that adds its author to owners is still judged against the BASE owners', async (t) => {
  const r = repos(t, { 'publishers/acme.yaml': publisher('acme', { owners: ['alice', 'carol', 'mallory'] }) });
  const res = await run(r, 'mallory', ['publishers/acme.yaml', 'pipes/acme/hello.yaml']);
  assert.equal(res.allowed, false);
  assert.equal(res.denials.length, 2);
});

test('DENY: one foreign namespace poisons a PR that also touches an owned one', async (t) => {
  const r = repos(t, { 'publishers/bob.yaml': publisher('bob', { type: 'user', owners: ['bob'] }), 'pipes/bob/tool.yaml': entry('bob', 'tool') });
  const res = await run(r, 'alice', ['pipes/acme/hello.yaml', { status: 'A', path: 'pipes/bob/tool.yaml' }, { status: 'A', path: 'publishers/bob.yaml' }]);
  assert.equal(res.allowed, false);
  assert.ok(res.denials.every((d) => d.path.includes('bob')));
});

test('ALLOW: new namespace equal to the author login (type user)', async (t) => {
  const r = repos(t, { 'publishers/dave.yaml': publisher('dave', { type: 'user', owners: ['dave'] }), 'pipes/dave/tool.yaml': entry('dave', 'tool') });
  const res = await run(r, 'Dave', [{ status: 'A', path: 'publishers/dave.yaml' }, { status: 'A', path: 'pipes/dave/tool.yaml' }], { facts: noFacts() });
  assert.equal(res.allowed, true, JSON.stringify(res.denials));
});

test('DENY: new namespace without a publishers file, or one that omits the author', async (t) => {
  const r1 = repos(t, { 'pipes/dave/tool.yaml': entry('dave', 'tool') });
  const res1 = await run(r1, 'dave', [{ status: 'A', path: 'pipes/dave/tool.yaml' }]);
  assert.match(res1.denials[0].reason, /must add a valid publishers\/dave\.yaml/);
  const r2 = repos(t, { 'publishers/neworg.yaml': publisher('neworg', { owners: ['someone-else'] }) });
  const res2 = await run(r2, 'dave', [{ status: 'A', path: 'publishers/neworg.yaml' }], { facts: injectedFacts({ orgPublicMembers: { neworg: ['dave'] } }) });
  assert.match(res2.denials[0].reason, /must include the PR author/);
});

test('ALLOW: new org namespace when the author is a public member', async (t) => {
  const r = repos(t, { 'publishers/neworg.yaml': publisher('neworg', { owners: ['dave', 'erin'] }), 'pipes/neworg/tool.yaml': entry('neworg', 'tool') });
  const facts = injectedFacts({ orgPublicMembers: { NewOrg: ['Dave'] } });
  const res = await run(r, 'dave', [{ status: 'A', path: 'publishers/neworg.yaml' }, { status: 'A', path: 'pipes/neworg/tool.yaml' }], { facts });
  assert.equal(res.allowed, true, JSON.stringify(res.denials));
});

test('DENY: new org namespace when the author is not a public member (namespace squatting)', async (t) => {
  const r = repos(t, { 'publishers/google.yaml': publisher('google', { owners: ['mallory'] }), 'pipes/google/tool.yaml': entry('google', 'tool') });
  const res = await run(r, 'mallory', [{ status: 'A', path: 'publishers/google.yaml' }, { status: 'A', path: 'pipes/google/tool.yaml' }], { facts: injectedFacts({ orgPublicMembers: { google: ['sundar'] } }) });
  assert.equal(res.allowed, false);
  assert.match(res.denials[0].reason, /PUBLIC member/);
});

test('DENY: claiming another user login as a new namespace', async (t) => {
  const r = repos(t, { 'publishers/torvalds.yaml': publisher('torvalds', { type: 'user', owners: ['mallory'] }) });
  const res = await run(r, 'mallory', [{ status: 'A', path: 'publishers/torvalds.yaml' }]);
  assert.equal(res.allowed, false);
});

test('DENY (fail closed): org membership cannot be verified without network', async (t) => {
  const r = repos(t, { 'publishers/neworg.yaml': publisher('neworg', { owners: ['dave'] }) });
  const res = await run(r, 'dave', [{ status: 'A', path: 'publishers/neworg.yaml' }], { facts: noFacts() });
  assert.equal(res.allowed, false);
  assert.match(res.denials[0].reason, /could not verify.*failing closed/);
});

test('DENY: wrong publisher type for a new namespace', async (t) => {
  const r1 = repos(t, { 'publishers/dave.yaml': publisher('dave', { type: 'org', owners: ['dave'] }) });
  assert.equal((await run(r1, 'dave', [{ status: 'A', path: 'publishers/dave.yaml' }])).allowed, false);
  const r2 = repos(t, { 'publishers/neworg.yaml': publisher('neworg', { type: 'user', owners: ['dave'] }) });
  const res = await run(r2, 'dave', [{ status: 'A', path: 'publishers/neworg.yaml' }], { facts: injectedFacts({ orgPublicMembers: { neworg: ['dave'] } }) });
  assert.equal(res.allowed, false);
});

test('DENY: malformed or traversing paths, and a missing author', async (t) => {
  const r = repos(t);
  assert.equal((await run(r, 'alice', ['pipes/acme/../bob/x.yaml'])).allowed, false);
  assert.equal((await run(r, 'alice', ['pipes/acme/hello.yml'])).allowed, false);
  assert.equal((await run(r, '', ['pipes/acme/hello.yaml'])).allowed, false);
  assert.equal((await run(r, 'not a login!', ['pipes/acme/hello.yaml'])).allowed, false);
});

test('REVIEW: tools/, schemas/ and .github/ changes by non-maintainers are flagged, not silently accepted', async (t) => {
  const res = await run(repos(t), 'alice', ['pipes/acme/hello.yaml', 'tools/validate.mjs', 'schemas/entry.schema.json', '.github/workflows/publish.yml', 'README.md']);
  assert.equal(res.allowed, true);
  assert.deepEqual(res.review.map((x) => x.path), ['tools/validate.mjs', 'schemas/entry.schema.json', '.github/workflows/publish.yml', 'README.md']);
  const admin = await run(repos(t), 'root-admin', ['tools/validate.mjs', 'pipes/acme/hello.yaml']);
  assert.equal(admin.allowed, true);
  assert.deepEqual(admin.review, []);
});

test('external ownership: git repository owned by someone else is flagged for review', async (t) => {
  const r = repos(t, { 'pipes/acme/hello.yaml': entry('acme', 'hello', { distribution: { type: 'git', url: 'https://github.com/somebody-else/pipes' } }) });
  const res = await run(r, 'alice', ['pipes/acme/hello.yaml']);
  assert.equal(res.allowed, true);
  assert.match(res.review[0].reason, /not a GitHub repository owned by "acme"/);
});

const npmEntry = entry('acme', 'hello', { distribution: { type: 'npm', package: '@acme/hello-pipe' } });
const httpEntry = entry('acme', 'hello', { distribution: { type: 'http', url: 'https://pipes.acme.example.com/v1' } });

test('external ownership (npm): repository field must point at the publisher', async (t) => {
  const r = repos(t, { 'pipes/acme/hello.yaml': npmEntry });
  const ok = await run(r, 'alice', ['pipes/acme/hello.yaml'], { external: true, facts: injectedFacts({ npmRepositories: { '@acme/hello-pipe': 'git+https://github.com/Acme/hello-pipe.git' } }) });
  assert.equal(ok.allowed, true, JSON.stringify(ok.denials));
  const foreign = await run(r, 'alice', ['pipes/acme/hello.yaml'], { external: true, facts: injectedFacts({ npmRepositories: { '@acme/hello-pipe': 'https://github.com/lodash/lodash' } }) });
  assert.equal(foreign.allowed, false);
  const none = await run(r, 'alice', ['pipes/acme/hello.yaml'], { external: true, facts: injectedFacts({}) });
  assert.equal(none.allowed, false);
  const unverified = await run(r, 'alice', ['pipes/acme/hello.yaml'], { external: false });
  assert.equal(unverified.allowed, true);
  assert.match(unverified.review[0].reason, /not verified/);
  const offline = await run(r, 'alice', ['pipes/acme/hello.yaml'], { external: true, facts: noFacts() });
  assert.match(offline.denials[0].reason, /failing closed/);
});

test('external ownership (http): /.well-known/openflange-publisher must list the publisher', async (t) => {
  const r = repos(t, { 'pipes/acme/hello.yaml': httpEntry });
  const origin = 'https://pipes.acme.example.com';
  const ok = await run(r, 'alice', ['pipes/acme/hello.yaml'], { external: true, facts: injectedFacts({ wellKnown: { [origin]: 'other\nAcme\n' } }) });
  assert.equal(ok.allowed, true, JSON.stringify(ok.denials));
  const wrong = await run(r, 'alice', ['pipes/acme/hello.yaml'], { external: true, facts: injectedFacts({ wellKnown: { [origin]: 'acme-corp\nnot-acme\n' } }) });
  assert.equal(wrong.allowed, false);
  const absent = await run(r, 'alice', ['pipes/acme/hello.yaml'], { external: true, facts: injectedFacts({}) });
  assert.equal(absent.allowed, false);
});

test('repository URL owner extraction', () => {
  for (const u of ['https://github.com/Acme/x', 'git+https://github.com/acme/x.git', 'git://github.com/acme/x.git', 'git@github.com:acme/x.git', 'github:acme/x', 'acme/x', 'https://github.com/acme/x/tree/main/packages/y']) {
    assert.equal(githubOwnerOf(u), 'acme', u);
  }
  for (const u of ['https://gitlab.com/acme/x', 'https://github.com.evil.example/acme/x', 'https://evil.example/github.com/acme/x', '', null, 'https://github.com/']) assert.equal(githubOwnerOf(u), null, String(u));
});

test('network facts: GitHub and npm lookups go through the safe fetcher; token only to api.github.com', async () => {
  const net = fakeNet({
    dns: { 'api.github.com': ['140.82.112.6'], 'registry.npmjs.org': ['104.16.0.35'], 'pipes.acme.example.com': ['93.184.216.34'] },
    routes: {
      'https://api.github.com/orgs/acme/public_members/alice': { status: 204 },
      'https://api.github.com/orgs/acme/public_members/mallory': { status: 404 },
      'https://api.github.com/orgs/acme/public_members/limited': { status: 403 },
      'https://registry.npmjs.org/@acme/hello-pipe/latest': { body: JSON.stringify({ repository: { type: 'git', url: 'git+https://github.com/acme/hello-pipe.git' } }) },
      'https://pipes.acme.example.com/.well-known/openflange-publisher': { body: 'acme\n' },
    },
  });
  const { safeFetch } = await import('../lib/safe-fetch.mjs');
  const facts = networkFacts({ token: 'read-only-token', fetchImpl: (url, o) => safeFetch(url, { ...o, resolver: net.resolver, transport: net.transport }) });
  assert.equal(await facts.isPublicOrgMember('acme', 'alice'), true);
  assert.equal(await facts.isPublicOrgMember('acme', 'mallory'), false);
  await assert.rejects(facts.isPublicOrgMember('acme', 'limited'), SafeFetchError); // rate limit etc. => fail closed
  assert.equal(await facts.npmRepository('@acme/hello-pipe'), 'git+https://github.com/acme/hello-pipe.git');
  assert.equal(await facts.wellKnownPublisher('https://pipes.acme.example.com'), 'acme\n');
  for (const req of net.requests) {
    const toGitHub = new URL(req.url).hostname === 'api.github.com';
    assert.equal(req.headers.authorization, toGitHub ? 'Bearer read-only-token' : undefined, req.url);
  }
});

test('CLI: --dry-run with injected facts, exit codes, env author', (t) => {
  const cli = path.resolve(import.meta.dirname, '..', 'check-ownership.mjs');
  const r = repos(t, { 'publishers/neworg.yaml': publisher('neworg', { owners: ['dave'] }), 'pipes/neworg/tool.yaml': entry('neworg', 'tool') });
  const dir = tmpDir(t);
  const changed = path.join(dir, 'changed.txt');
  fs.writeFileSync(changed, 'A\tpublishers/neworg.yaml\nA\tpipes/neworg/tool.yaml\n');
  const facts = path.join(dir, 'facts.json');
  fs.writeFileSync(facts, JSON.stringify({ orgPublicMembers: { neworg: ['dave'] } }));
  const maint = path.join(dir, 'maintainers.json');
  fs.writeFileSync(maint, JSON.stringify({ maintainers: [] }));
  const base = ['--base', r.baseDir, '--head', r.headDir, '--changed-files', changed, '--maintainers', maint];
  const env = { ...process.env, GITHUB_ACTIONS: '', GITHUB_TOKEN: '' };

  const allow = spawnSync(process.execPath, [cli, ...base, '--dry-run', '--facts', facts], { encoding: 'utf8', env: { ...env, PR_AUTHOR: 'dave' } });
  assert.equal(allow.status, 0, allow.stdout + allow.stderr);
  assert.match(allow.stdout, /ALLOWED/);

  const deny = spawnSync(process.execPath, [cli, ...base, '--dry-run', '--facts', facts, '--author', 'mallory', '--json'], { encoding: 'utf8', env });
  assert.equal(deny.status, 1);
  assert.equal(JSON.parse(deny.stdout).allowed, false);

  const noFactsRun = spawnSync(process.execPath, [cli, ...base, '--dry-run', '--author', 'dave'], { encoding: 'utf8', env });
  assert.equal(noFactsRun.status, 1); // nothing injected => membership unknown => denied

  fs.writeFileSync(changed, 'M\tpipes/acme/hello.yaml\nM\ttools/validate.mjs\n');
  const review = spawnSync(process.execPath, [cli, ...base, '--dry-run', '--author', 'alice'], { encoding: 'utf8', env });
  assert.equal(review.status, 0);
  assert.match(review.stdout, /REVIEW {2}tools\/validate\.mjs/);
  const strict = spawnSync(process.execPath, [cli, ...base, '--dry-run', '--author', 'alice', '--fail-on-review'], { encoding: 'utf8', env });
  assert.equal(strict.status, 3);

  assert.equal(spawnSync(process.execPath, [cli], { encoding: 'utf8', env }).status, 2);
});

test('CLI: without network the real (non-dry-run) check fails closed with a clear message', (t) => {
  const cli = path.resolve(import.meta.dirname, '..', 'check-ownership.mjs');
  const r = repos(t, { 'publishers/neworg.yaml': publisher('neworg', { owners: ['dave'] }) });
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, 'changed.txt'), 'A\tpublishers/neworg.yaml\n');
  // Simulate "no network": an unusable resolver configuration is not portable, so point DNS at nothing
  // by running in a child with --dns-result-order irrelevant; instead we rely on the unit test above
  // (noFacts) for the logic and here only assert the message shape when the lookup fails.
  const preload = path.join(dir, 'no-dns.mjs');
  fs.writeFileSync(preload, "import dns from 'node:dns';\ndns.promises.lookup = async () => { const e = new Error('getaddrinfo EAI_AGAIN'); e.code = 'EAI_AGAIN'; throw e; };\n");
  const res = spawnSync(process.execPath, ['--import', preload, cli, '--base', r.baseDir, '--head', r.headDir, '--changed-files', path.join(dir, 'changed.txt'), '--author', 'dave'], {
    encoding: 'utf8',
    env: { ...process.env, GITHUB_ACTIONS: '', GITHUB_TOKEN: '' },
  });
  assert.equal(res.status, 1, res.stdout + res.stderr);
  assert.match(res.stdout, /could not verify that dave is a public member.*EAI_AGAIN.*failing closed/);
});
