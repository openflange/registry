// Safe, bounded HTTPS GET for untrusted URLs.
//
// Guarantees:
//  - HTTPS only, port 443 only, no credentials in the URL, no cookies, no
//    ambient credentials; caller-supplied headers are sent to the FIRST
//    request's origin only and are never forwarded across a redirect.
//  - Every hop (the initial URL and each redirect target) is statically
//    validated, resolved through DNS, and refused if ANY resolved address is
//    private/loopback/link-local. The connection is then pinned to the address
//    that was checked, so a second DNS answer cannot be swapped in (rebinding).
//  - At most `maxRedirects` redirects, `maxBytes` of body, `timeoutMs` total
//    wall time for the whole exchange.
//  - Nothing is executed, decompressed or interpreted here: bytes in, bytes out.
//
// `resolver` and `transport` are injectable so that tests (and offline use)
// never touch the network.
import https from 'node:https';
import dns from 'node:dns';
import { checkSafeUrl, isBlockedAddress } from './net-safety.mjs';

export const DEFAULT_MAX_BYTES = 1024 * 1024; // 1 MiB
export const DEFAULT_TIMEOUT_MS = 10_000;
export const DEFAULT_MAX_REDIRECTS = 3;
export const USER_AGENT = 'openflange-registry-validator/0.1';

export class SafeFetchError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'SafeFetchError';
    this.code = code; // E_UNSAFE_URL | E_SSRF | E_DNS | E_REDIRECT | E_TOO_LARGE | E_TIMEOUT | E_NETWORK
  }
}

export async function systemResolver(hostname) {
  const records = await dns.promises.lookup(hostname, { all: true, verbatim: true });
  return records.map((r) => ({ address: r.address, family: r.family }));
}

/** Real transport: one HTTPS GET to a pinned address. Returns {status, headers, body, destroy}. */
export function httpsTransport({ url, address, family, headers, signal }) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = https.request(
      {
        method: 'GET',
        host: u.hostname,
        servername: u.hostname,
        port: 443,
        path: u.pathname + u.search,
        headers,
        agent: false,
        signal,
        // Pin the socket to the address that passed the blocklist check.
        lookup: (_host, opts, cb) => {
          if (opts && opts.all) cb(null, [{ address, family }]);
          else cb(null, address, family);
        },
      },
      (res) => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: res,
          destroy: () => res.destroy(),
        });
      },
    );
    req.on('error', reject);
    req.end();
  });
}

function headerValue(headers, name) {
  const v = headers?.[name] ?? headers?.[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
}

/**
 * @returns {Promise<{status:number, headers:object, body:Buffer, url:string, redirects:string[]}>}
 */
export async function safeFetch(url, options = {}) {
  const {
    maxBytes = DEFAULT_MAX_BYTES,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    maxRedirects = DEFAULT_MAX_REDIRECTS,
    resolver = systemResolver,
    transport = httpsTransport,
    headers = {},
    accept = '*/*',
    allowQuery = false,
  } = options;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const deadline = new Promise((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new SafeFetchError('E_TIMEOUT', `timed out after ${timeoutMs} ms`)), { once: true });
  });
  deadline.catch(() => {});
  const race = (p) => Promise.race([p, deadline]);

  const redirects = [];
  let current = url;
  let open = null;
  try {
    for (let hop = 0; ; hop++) {
      const problems = checkSafeUrl(current, { allowQuery });
      if (problems.length > 0) {
        throw new SafeFetchError(hop === 0 ? 'E_UNSAFE_URL' : 'E_REDIRECT', `${hop === 0 ? 'unsafe URL' : 'unsafe redirect target'} ${current}: ${problems.join('; ')}`);
      }
      const host = new URL(current).hostname;
      let addresses;
      try {
        addresses = await race(resolver(host));
      } catch (err) {
        if (err instanceof SafeFetchError) throw err;
        throw new SafeFetchError('E_DNS', `cannot resolve ${host}: ${err.code ?? err.message}`);
      }
      if (!Array.isArray(addresses) || addresses.length === 0) throw new SafeFetchError('E_DNS', `no addresses for ${host}`);
      const bad = addresses.find((a) => isBlockedAddress(a.address));
      if (bad) {
        throw new SafeFetchError('E_SSRF', `${host} resolves to a private, loopback or link-local address (${bad.address}); refusing to connect`);
      }
      const pinned = addresses[0];
      const requestHeaders = {
        'user-agent': USER_AGENT,
        accept,
        'accept-encoding': 'identity',
        ...(hop === 0 ? headers : {}), // never forward caller headers (e.g. Authorization) across redirects
      };
      let res;
      try {
        res = await race(transport({ url: current, address: pinned.address, family: pinned.family ?? 4, headers: requestHeaders, signal: controller.signal }));
      } catch (err) {
        if (err instanceof SafeFetchError) throw err;
        if (timedOut) throw new SafeFetchError('E_TIMEOUT', `timed out after ${timeoutMs} ms`);
        throw new SafeFetchError('E_NETWORK', `request to ${host} failed: ${err.code ?? err.message}`);
      }
      open = res;
      if ([301, 302, 303, 307, 308].includes(res.status)) {
        res.destroy?.();
        open = null;
        const location = headerValue(res.headers, 'location');
        if (!location) throw new SafeFetchError('E_REDIRECT', `redirect from ${current} without a Location header`);
        if (redirects.length >= maxRedirects) throw new SafeFetchError('E_REDIRECT', `more than ${maxRedirects} redirects`);
        let next;
        try {
          next = new URL(location, current).toString();
        } catch {
          throw new SafeFetchError('E_REDIRECT', `unparseable redirect target from ${current}`);
        }
        redirects.push(next);
        current = next;
        continue;
      }
      const declared = Number(headerValue(res.headers, 'content-length'));
      if (Number.isFinite(declared) && declared > maxBytes) {
        throw new SafeFetchError('E_TOO_LARGE', `response declares ${declared} bytes, limit is ${maxBytes}`);
      }
      const chunks = [];
      let total = 0;
      const read = (async () => {
        for await (const chunk of res.body) {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          total += buf.length;
          if (total > maxBytes) throw new SafeFetchError('E_TOO_LARGE', `response body exceeds ${maxBytes} bytes`);
          chunks.push(buf);
        }
      })();
      try {
        await race(read);
      } catch (err) {
        read.catch(() => {});
        if (err instanceof SafeFetchError) throw err;
        if (timedOut) throw new SafeFetchError('E_TIMEOUT', `timed out after ${timeoutMs} ms`);
        throw new SafeFetchError('E_NETWORK', `reading from ${host} failed: ${err.code ?? err.message}`);
      }
      open = null;
      return { status: res.status, headers: res.headers, body: Buffer.concat(chunks), url: current, redirects };
    }
  } finally {
    clearTimeout(timer);
    try {
      open?.destroy?.();
    } catch {
      /* ignore */
    }
    if (!controller.signal.aborted) controller.abort();
  }
}
