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
  const baseFiles = { 'publishers/$records/acme.yaml': publisher('acme', { owners: ['alice', 'carol'] }), 'pipes/$records/acme~2Fhello.yaml': entry('acme', 'hello') };
  const baseDir = writeTree(tmpDir(t), baseFiles);
  const headDir = writeTree(tmpDir(t), { ...baseFiles, ...headFiles });
  for (const r of remove) fs.rmSync(path.join(headDir, r));
  return { baseDir, headDir };
}
const run = (r, author, changes, extra = {}) =>
  checkOwnership({ ...r, author, changes: changes.map((c) => (typeof c === 'string' ? { status: 'M', path: c } : c)), maintainers: ['root-admin'], facts: injectedFacts({}), ...extra });

test('changed-file list parsing: bare, name-status and -z forms', () => {
  assert.deepEqual(parseChangedFiles('pipes/$records/a~2Fb.yaml\npublishers/$records/a.yaml\n'), [{ status: 'M', path: 'pipes/$records/a~2Fb.yaml' }, { status: 'M', path: 'publishers/$records/a.yaml' }]);
  assert.deepEqual(parseChangedFiles('A\tpipes/$records/a~2Fb.yaml\nD\tpipes/$records/a~2Fc.yaml\nR100\tpipes/$records/a~2Fx.yaml\tpipes/$records/z~2Fx.yaml\n'), [
    { status: 'A', path: 'pipes/$records/a~2Fb.yaml' },
    { status: 'D', path: 'pipes/$records/a~2Fc.yaml' },
    { status: 'D', path: 'pipes/$records/a~2Fx.yaml' },
    { status: 'A', path: 'pipes/$records/z~2Fx.yaml' },
  ]);
  assert.deepEqual(parseChangedFiles('M\0pipes/$records/a~2Fb.yaml\0R090\0pipes/$records/a~2Fx.yaml\0pipes/$records/z~2Fx.yaml\0'), [
    { status: 'M', path: 'pipes/$records/a~2Fb.yaml' },
    { status: 'D', path: 'pipes/$records/a~2Fx.yaml' },
    { status: 'A', path: 'pipes/$records/z~2Fx.yaml' },
  ]);
});

test('path classification', () => {
  assert.deepEqual(classifyPath('pipes/$records/acme~2Fhello.yaml'), { kind: 'entry', namespace: 'acme', name: 'hello' });
  assert.deepEqual(classifyPath('publishers/$records/acme.yaml'), { kind: 'publisher', namespace: 'acme' });
  for (const p of ['tools/validate.mjs', 'schemas/entry.schema.json', '.github/workflows/validate-pr.yml', '.ingitdb/root-collections.yaml', 'pipes/.collection/definition.yaml', 'publishers/.collection/definition.yaml', 'model/openflange-registry.modelspec.json', 'OVDB.md', 'ovdb.yaml', 'pipes/README.md']) {
    assert.equal(classifyPath(p).kind, 'protected', p);
  }
  for (const p of ['README.md', 'LICENSE', 'docs/x.md']) assert.equal(classifyPath(p).kind, 'other', p);
  for (const p of [
    'pipes/acme/hello.yaml', 'pipes/$records/acme/hello.yaml', 'pipes/$records/Acme~2Fx.yaml', 'pipes/$records/acme~2Fx.yml', 'pipes/$records/x.yaml', 'pipes/$records/acme~2fx.yaml',
    'pipes/$records/acme~2F..~2Fx.yaml', 'pipes/$records/../x.yaml', 'pipes/x.yaml', 'publishers/acme.yaml', 'publishers/$records/a/b.yaml', 'publishers/$records/Acme.yaml', '/etc/passwd', 'pipes/$records/acme~2Fa\nb.yaml', '',
  ]) {
    assert.equal(classifyPath(p).kind, 'invalid', JSON.stringify(p));
  }
});

test('ALLOW: an owner listed on the base branch changes their namespace', async (t) => {
  const res = await run(repos(t), 'alice', ['pipes/$records/acme~2Fhello.yaml']);
  assert.equal(res.allowed, true);
  assert.deepEqual(res.review, []);
});

test('ALLOW: login comparison is case-insensitive', async (t) => {
  assert.equal((await run(repos(t), 'Alice', ['pipes/$records/acme~2Fhello.yaml'])).allowed, true);
});

test('ALLOW: an owner deletes an entry', async (t) => {
  const r = repos(t, {}, ['pipes/$records/acme~2Fhello.yaml']);
  assert.equal((await run(r, 'carol', [{ status: 'D', path: 'pipes/$records/acme~2Fhello.yaml' }])).allowed, true);
});

test('DENY: someone who is not an owner', async (t) => {
  const res = await run(repos(t), 'mallory', ['pipes/$records/acme~2Fhello.yaml']);
  assert.equal(res.allowed, false);
  assert.match(res.denials[0].reason, /not listed in owners/);
});

test('DENY: a PR that adds its author to owners is still judged against the BASE owners', async (t) => {
  const r = repos(t, { 'publishers/$records/acme.yaml': publisher('acme', { owners: ['alice', 'carol', 'mallory'] }) });
  const res = await run(r, 'mallory', ['publishers/$records/acme.yaml', 'pipes/$records/acme~2Fhello.yaml']);
  assert.equal(res.allowed, false);
  assert.equal(res.denials.length, 2);
});

test('DENY: one foreign namespace poisons a PR that also touches an owned one', async (t) => {
  const r = repos(t, { 'publishers/$records/bob.yaml': publisher('bob', { type: 'user', owners: ['bob'] }), 'pipes/$records/bob~2Ftool.yaml': entry('bob', 'tool') });
  const res = await run(r, 'alice', ['pipes/$records/acme~2Fhello.yaml', { status: 'A', path: 'pipes/$records/bob~2Ftool.yaml' }, { status: 'A', path: 'publishers/$records/bob.yaml' }]);
  assert.equal(res.allowed, false);
  assert.ok(res.denials.every((d) => d.path.includes('bob')));
});

test('ALLOW: new namespace equal to the author login (type user)', async (t) => {
  const r = repos(t, { 'publishers/$records/dave.yaml': publisher('dave', { type: 'user', owners: ['dave'] }), 'pipes/$records/dave~2Ftool.yaml': entry('dave', 'tool') });
  const res = await run(r, 'Dave', [{ status: 'A', path: 'publishers/$records/dave.yaml' }, { status: 'A', path: 'pipes/$records/dave~2Ftool.yaml' }], { facts: noFacts() });
  assert.equal(res.allowed, true, JSON.stringify(res.denials));
});

test('DENY: new namespace without a publishers file, or one that omits the author', async (t) => {
  const r1 = repos(t, { 'pipes/$records/dave~2Ftool.yaml': entry('dave', 'tool') });
  const res1 = await run(r1, 'dave', [{ status: 'A', path: 'pipes/$records/dave~2Ftool.yaml' }]);
  assert.match(res1.denials[0].reason, /must add a valid publishers\/\$records\/dave\.yaml/);
  const r2 = repos(t, { 'publishers/$records/neworg.yaml': publisher('neworg', { owners: ['someone-else'] }) });
  const res2 = await run(r2, 'dave', [{ status: 'A', path: 'publishers/$records/neworg.yaml' }], { facts: injectedFacts({ orgPublicMembers: { neworg: ['dave'] } }) });
  assert.match(res2.denials[0].reason, /must include the PR author/);
});

test('ALLOW: new org namespace when the author is a public member', async (t) => {
  const r = repos(t, { 'publishers/$records/neworg.yaml': publisher('neworg', { owners: ['dave', 'erin'] }), 'pipes/$records/neworg~2Ftool.yaml': entry('neworg', 'tool') });
  const facts = injectedFacts({ orgPublicMembers: { NewOrg: ['Dave'] } });
  const res = await run(r, 'dave', [{ status: 'A', path: 'publishers/$records/neworg.yaml' }, { status: 'A', path: 'pipes/$records/neworg~2Ftool.yaml' }], { facts });
  assert.equal(res.allowed, true, JSON.stringify(res.denials));
});

test('DENY: new org namespace when the author is not a public member (namespace squatting)', async (t) => {
  const r = repos(t, { 'publishers/$records/google.yaml': publisher('google', { owners: ['mallory'] }), 'pipes/$records/google~2Ftool.yaml': entry('google', 'tool') });
  const res = await run(r, 'mallory', [{ status: 'A', path: 'publishers/$records/google.yaml' }, { status: 'A', path: 'pipes/$records/google~2Ftool.yaml' }], { facts: injectedFacts({ orgPublicMembers: { google: ['sundar'] } }) });
  assert.equal(res.allowed, false);
  assert.match(res.denials[0].reason, /PUBLIC member/);
});

test('DENY: claiming another user login as a new namespace', async (t) => {
  const r = repos(t, { 'publishers/$records/torvalds.yaml': publisher('torvalds', { type: 'user', owners: ['mallory'] }) });
  const res = await run(r, 'mallory', [{ status: 'A', path: 'publishers/$records/torvalds.yaml' }]);
  assert.equal(res.allowed, false);
});

test('DENY (fail closed): org membership cannot be verified without network', async (t) => {
  const r = repos(t, { 'publishers/$records/neworg.yaml': publisher('neworg', { owners: ['dave'] }) });
  const res = await run(r, 'dave', [{ status: 'A', path: 'publishers/$records/neworg.yaml' }], { facts: noFacts() });
  assert.equal(res.allowed, false);
  assert.match(res.denials[0].reason, /could not verify.*failing closed/);
});

test('DENY: wrong publisher type for a new namespace', async (t) => {
  const r1 = repos(t, { 'publishers/$records/dave.yaml': publisher('dave', { type: 'org', owners: ['dave'] }) });
  assert.equal((await run(r1, 'dave', [{ status: 'A', path: 'publishers/$records/dave.yaml' }])).allowed, false);
  const r2 = repos(t, { 'publishers/$records/neworg.yaml': publisher('neworg', { type: 'user', owners: ['dave'] }) });
  const res = await run(r2, 'dave', [{ status: 'A', path: 'publishers/$records/neworg.yaml' }], { facts: injectedFacts({ orgPublicMembers: { neworg: ['dave'] } }) });
  assert.equal(res.allowed, false);
});

test('DENY: malformed or traversing paths, and a missing author', async (t) => {
  const r = repos(t);
  assert.equal((await run(r, 'alice', ['pipes/acme/../bob/x.yaml'])).allowed, false);
  assert.equal((await run(r, 'alice', ['pipes/$records/acme~2Fhello.yml'])).allowed, false);
  assert.equal((await run(r, 'alice', ['pipes/acme/hello.yaml'])).allowed, false); // pre-inGitDB layout
  assert.equal((await run(r, 'alice', ['pipes/$records/acme~2fhello.yaml'])).allowed, false); // non-canonical encoding
  assert.equal((await run(r, 'alice', ['pipes/$records/acme~2Fx~2Fy.yaml'])).allowed, false);
  assert.equal((await run(r, '', ['pipes/$records/acme~2Fhello.yaml'])).allowed, false);
  assert.equal((await run(r, 'not a login!', ['pipes/$records/acme~2Fhello.yaml'])).allowed, false);
});

test('REVIEW: tools/, schemas/ and .github/ changes by non-maintainers are flagged, not silently accepted', async (t) => {
  const res = await run(repos(t), 'alice', ['pipes/$records/acme~2Fhello.yaml', 'tools/validate.mjs', 'schemas/entry.schema.json', '.github/workflows/publish.yml', 'README.md']);
  assert.equal(res.allowed, true);
  assert.deepEqual(res.review.map((x) => x.path), ['tools/validate.mjs', 'schemas/entry.schema.json', '.github/workflows/publish.yml', 'README.md']);
  const admin = await run(repos(t), 'root-admin', ['tools/validate.mjs', 'pipes/$records/acme~2Fhello.yaml']);
  assert.equal(admin.allowed, true);
  assert.deepEqual(admin.review, []);
});

test('external ownership: git repository owned by someone else is flagged for review', async (t) => {
  const r = repos(t, { 'pipes/$records/acme~2Fhello.yaml': entry('acme', 'hello', { distribution: { type: 'git', url: 'https://github.com/somebody-else/pipes' } }) });
  const res = await run(r, 'alice', ['pipes/$records/acme~2Fhello.yaml']);
  assert.equal(res.allowed, true);
  assert.match(res.review[0].reason, /not a GitHub repository owned by "acme"/);
});

const npmEntry = entry('acme', 'hello', { distribution: { type: 'npm', package: '@acme/hello-pipe' } });
const httpEntry = entry('acme', 'hello', { distribution: { type: 'http', url: 'https://pipes.acme.example.com/v1' } });

test('external ownership (npm): repository field must point at the publisher', async (t) => {
  const r = repos(t, { 'pipes/$records/acme~2Fhello.yaml': npmEntry });
  const ok = await run(r, 'alice', ['pipes/$records/acme~2Fhello.yaml'], { external: true, facts: injectedFacts({ npmRepositories: { '@acme/hello-pipe': 'git+https://github.com/Acme/hello-pipe.git' } }) });
  assert.equal(ok.allowed, true, JSON.stringify(ok.denials));
  const foreign = await run(r, 'alice', ['pipes/$records/acme~2Fhello.yaml'], { external: true, facts: injectedFacts({ npmRepositories: { '@acme/hello-pipe': 'https://github.com/lodash/lodash' } }) });
  assert.equal(foreign.allowed, false);
  const none = await run(r, 'alice', ['pipes/$records/acme~2Fhello.yaml'], { external: true, facts: injectedFacts({}) });
  assert.equal(none.allowed, false);
  const unverified = await run(r, 'alice', ['pipes/$records/acme~2Fhello.yaml'], { external: false });
  assert.equal(unverified.allowed, true);
  assert.match(unverified.review[0].reason, /not verified/);
  const offline = await run(r, 'alice', ['pipes/$records/acme~2Fhello.yaml'], { external: true, facts: noFacts() });
  assert.match(offline.denials[0].reason, /failing closed/);
});

test('external ownership (http): /.well-known/openflange-publisher must list the publisher', async (t) => {
  const r = repos(t, { 'pipes/$records/acme~2Fhello.yaml': httpEntry });
  const origin = 'https://pipes.acme.example.com';
  const ok = await run(r, 'alice', ['pipes/$records/acme~2Fhello.yaml'], { external: true, facts: injectedFacts({ wellKnown: { [origin]: 'other\nAcme\n' } }) });
  assert.equal(ok.allowed, true, JSON.stringify(ok.denials));
  const wrong = await run(r, 'alice', ['pipes/$records/acme~2Fhello.yaml'], { external: true, facts: injectedFacts({ wellKnown: { [origin]: 'acme-corp\nnot-acme\n' } }) });
  assert.equal(wrong.allowed, false);
  const absent = await run(r, 'alice', ['pipes/$records/acme~2Fhello.yaml'], { external: true, facts: injectedFacts({}) });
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
  const r = repos(t, { 'publishers/$records/neworg.yaml': publisher('neworg', { owners: ['dave'] }), 'pipes/$records/neworg~2Ftool.yaml': entry('neworg', 'tool') });
  const dir = tmpDir(t);
  const changed = path.join(dir, 'changed.txt');
  fs.writeFileSync(changed, 'A\tpublishers/$records/neworg.yaml\nA\tpipes/$records/neworg~2Ftool.yaml\n');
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

  fs.writeFileSync(changed, 'M\tpipes/$records/acme~2Fhello.yaml\nM\ttools/validate.mjs\n');
  const review = spawnSync(process.execPath, [cli, ...base, '--dry-run', '--author', 'alice'], { encoding: 'utf8', env });
  assert.equal(review.status, 0);
  assert.match(review.stdout, /REVIEW {2}tools\/validate\.mjs/);
  const strict = spawnSync(process.execPath, [cli, ...base, '--dry-run', '--author', 'alice', '--fail-on-review'], { encoding: 'utf8', env });
  assert.equal(strict.status, 3);

  assert.equal(spawnSync(process.execPath, [cli], { encoding: 'utf8', env }).status, 2);
});

test('CLI: without network the real (non-dry-run) check fails closed with a clear message', (t) => {
  const cli = path.resolve(import.meta.dirname, '..', 'check-ownership.mjs');
  const r = repos(t, { 'publishers/$records/neworg.yaml': publisher('neworg', { owners: ['dave'] }) });
  const dir = tmpDir(t);
  fs.writeFileSync(path.join(dir, 'changed.txt'), 'A\tpublishers/$records/neworg.yaml\n');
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
