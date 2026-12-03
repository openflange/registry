import test from 'node:test';
import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { safeFetch, SafeFetchError } from '../lib/safe-fetch.mjs';
import { fakeNet } from './helpers.mjs';

const PUBLIC = '93.184.216.34';
const rejectsWith = (code, p) => assert.rejects(p, (err) => err instanceof SafeFetchError && err.code === code, `expected ${code}`);

test('fetches a small public document and pins the checked address', async () => {
  const net = fakeNet({ dns: { 'a.example.com': [PUBLIC] }, routes: { 'https://a.example.com/x': { body: 'hello' } } });
  const res = await safeFetch('https://a.example.com/x', net);
  assert.equal(res.status, 200);
  assert.equal(res.body.toString(), 'hello');
  assert.deepEqual(net.requests.map((r) => r.address), [PUBLIC]);
  const h = net.requests[0].headers;
  assert.equal(h.cookie, undefined);
  assert.equal(h.authorization, undefined);
  assert.equal(h['accept-encoding'], 'identity');
});

test('unsafe URLs are refused before any DNS lookup or request', async () => {
  const net = fakeNet({ dns: { 'a.example.com': [PUBLIC] } });
  for (const u of ['http://a.example.com/x', 'https://user:pw@a.example.com/x', 'https://127.0.0.1/x', 'https://localhost/x', 'https://a.example.com:8443/x', 'https://a.example.com/x?token=1']) {
    await rejectsWith('E_UNSAFE_URL', safeFetch(u, net));
  }
  assert.equal(net.lookups.length, 0);
  assert.equal(net.requests.length, 0);
});

test('SSRF: a public-looking name that RESOLVES to a private address is refused without connecting', async () => {
  for (const addr of ['127.0.0.1', '10.0.0.5', '169.254.169.254', '192.168.0.10', '::1', 'fe80::1', '::ffff:10.0.0.1', 'fd00::1']) {
    const net = fakeNet({ dns: { 'rebind.example.com': [addr] }, routes: { 'https://rebind.example.com/x': { body: 'secret' } } });
    await rejectsWith('E_SSRF', safeFetch('https://rebind.example.com/x', net));
    assert.equal(net.requests.length, 0, `no request for ${addr}`);
  }
});

test('SSRF: one private address among several answers is enough to refuse', async () => {
  const net = fakeNet({ dns: { 'mixed.example.com': [PUBLIC, '10.0.0.1'] } });
  await rejectsWith('E_SSRF', safeFetch('https://mixed.example.com/x', net));
  assert.equal(net.requests.length, 0);
});

test('SSRF: redirect to a private IP literal is refused', async () => {
  const net = fakeNet({
    dns: { 'a.example.com': [PUBLIC] },
    routes: { 'https://a.example.com/x': { status: 302, headers: { location: 'https://169.254.169.254/latest/meta-data/' } } },
  });
  await rejectsWith('E_REDIRECT', safeFetch('https://a.example.com/x', net));
  assert.equal(net.requests.length, 1);
});

test('SSRF: redirect to a host that resolves to a private address is refused after re-resolution', async () => {
  const net = fakeNet({
    dns: { 'a.example.com': [PUBLIC], 'inner.example.com': ['10.0.0.7'] },
    routes: {
      'https://a.example.com/x': { status: 301, headers: { location: 'https://inner.example.com/admin' } },
      'https://inner.example.com/admin': { body: 'internal' },
    },
  });
  await rejectsWith('E_SSRF', safeFetch('https://a.example.com/x', net));
  assert.deepEqual(net.lookups, ['a.example.com', 'inner.example.com']);
  assert.deepEqual(net.requests.map((r) => r.url), ['https://a.example.com/x']);
});

test('redirect to plain http or to a URL with credentials is refused', async () => {
  for (const location of ['http://a.example.com/y', 'https://u:p@a.example.com/y', 'file:///etc/passwd', 'https://localhost/y']) {
    const net = fakeNet({ dns: { 'a.example.com': [PUBLIC] }, routes: { 'https://a.example.com/x': { status: 307, headers: { location } } } });
    await rejectsWith('E_REDIRECT', safeFetch('https://a.example.com/x', net));
  }
});

test('follows at most 3 redirects, re-validating each hop', async () => {
  const hop = (n) => ({ status: 302, headers: { location: `/r${n}` } });
  const routes = { 'https://a.example.com/r0': hop(1), 'https://a.example.com/r1': hop(2), 'https://a.example.com/r2': hop(3), 'https://a.example.com/r3': { body: 'done' } };
  const ok = fakeNet({ dns: { 'a.example.com': [PUBLIC] }, routes });
  const res = await safeFetch('https://a.example.com/r0', ok);
  assert.equal(res.body.toString(), 'done');
  assert.equal(res.redirects.length, 3);
  assert.equal(ok.lookups.length, 4);

  const tooMany = fakeNet({ dns: { 'a.example.com': [PUBLIC] }, routes: { ...routes, 'https://a.example.com/r3': hop(4), 'https://a.example.com/r4': { body: 'never' } } });
  await rejectsWith('E_REDIRECT', safeFetch('https://a.example.com/r0', tooMany));
  assert.equal(tooMany.requests.length, 4);
});

test('caller headers (e.g. Authorization) are never forwarded across a redirect', async () => {
  const net = fakeNet({
    dns: { 'api.example.com': [PUBLIC], 'other.example.com': [PUBLIC] },
    routes: { 'https://api.example.com/x': { status: 302, headers: { location: 'https://other.example.com/y' } }, 'https://other.example.com/y': { body: 'ok' } },
  });
  await safeFetch('https://api.example.com/x', { ...net, headers: { authorization: 'Bearer t0ken' } });
  assert.equal(net.requests[0].headers.authorization, 'Bearer t0ken');
  assert.equal(net.requests[1].headers.authorization, undefined);
});

test('size limit: declared Content-Length over the limit is refused', async () => {
  const net = fakeNet({ dns: { 'a.example.com': [PUBLIC] }, routes: { 'https://a.example.com/x': { headers: { 'content-length': String(2 * 1024 * 1024) }, body: 'x' } } });
  await rejectsWith('E_TOO_LARGE', safeFetch('https://a.example.com/x', net));
});

test('size limit: an endless body is cut off at 1 MiB', async () => {
  let produced = 0;
  const endless = () => ({
    stream: new Readable({
      read() {
        produced += 65536;
        this.push(Buffer.alloc(65536, 0x61));
      },
    }),
  });
  const net = fakeNet({ dns: { 'a.example.com': [PUBLIC] }, routes: { 'https://a.example.com/x': endless } });
  await rejectsWith('E_TOO_LARGE', safeFetch('https://a.example.com/x', net));
  assert.ok(produced <= 4 * 1024 * 1024, `read stopped early (${produced} bytes produced)`);
});

test('timeout covers a stalled response body', async () => {
  const stalled = () => ({ stream: new Readable({ read() {} }) });
  const net = fakeNet({ dns: { 'a.example.com': [PUBLIC] }, routes: { 'https://a.example.com/x': stalled } });
  const started = Date.now();
  await rejectsWith('E_TIMEOUT', safeFetch('https://a.example.com/x', { ...net, timeoutMs: 100 }));
  assert.ok(Date.now() - started < 2000);
});

test('timeout covers a stalled DNS lookup and a stalled connect', async () => {
  const never = () => new Promise(() => {});
  await rejectsWith('E_TIMEOUT', safeFetch('https://a.example.com/x', { resolver: never, transport: never, timeoutMs: 50 }));
  const net = fakeNet({ dns: { 'a.example.com': [PUBLIC] } });
  await rejectsWith('E_TIMEOUT', safeFetch('https://a.example.com/x', { resolver: net.resolver, transport: never, timeoutMs: 50 }));
});

test('DNS failure and transport failure are reported, not thrown raw', async () => {
  const net = fakeNet({ dns: {} });
  await rejectsWith('E_DNS', safeFetch('https://nope.example.com/x', net));
  const boom = fakeNet({ dns: { 'a.example.com': [PUBLIC] } });
  boom.transport = async () => {
    const e = new Error('connect ECONNREFUSED');
    e.code = 'ECONNREFUSED';
    throw e;
  };
  await rejectsWith('E_NETWORK', safeFetch('https://a.example.com/x', boom));
});
