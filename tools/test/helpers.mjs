// Test helpers: build throw-away registries and manifests in temp directories.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { stringify } from 'yaml';
import { Readable } from 'node:stream';

export const SHA_A = 'a'.repeat(40);
export const SHA_B = 'b'.repeat(40);

export function tmpDir(t, prefix = 'ofreg-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  t?.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** files: {relPath: string | object (YAML-serialised)} */
export function writeTree(dir, files) {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, typeof content === 'string' || Buffer.isBuffer(content) ? content : stringify(content, { defaultStringType: 'QUOTE_DOUBLE', defaultKeyType: 'PLAIN' }));
  }
  return dir;
}

export function integrityOf(text) {
  return `sha256-${crypto.createHash('sha256').update(text).digest('hex')}`;
}

export function manifestText({ id = 'hello', version = '0.1.0', body } = {}) {
  return `---
spec: openflange.org/pipe/v0.1
id: ${id}
version: ${version}
title: Hello
license: Apache-2.0
inputs:
  text: {schema: {format: json-schema, definition: {type: string}}}
outputs:
  text: {schema: {format: json-schema, definition: {type: string}}}
implementation: {type: expression, language: starlark, expression: text.lower()}
---
${body ?? '# Hello\n\nAn [OpenFlange](https://openflange.org/) pipe.\n'}`;
}

export function publisher(login = 'acme', over = {}) {
  return { spec: 'openflange.org/registry/v0.1', publisher: login, type: 'org', owners: ['alice'], ...over };
}

export function manifestUrl(pub, name, sha = SHA_A, repo = 'pipes') {
  return `https://raw.githubusercontent.com/${pub}/${repo}/${sha}/${name}/OPENFLANGE.md`;
}

export function entry(pub = 'acme', name = 'hello', over = {}) {
  return {
    spec: 'openflange.org/registry/v0.1',
    publisher: pub,
    name,
    title: 'Hello',
    description: 'Says hello.',
    license: 'Apache-2.0',
    keywords: ['text'],
    languages: ['starlark'],
    runtimes: ['starlark'],
    mediaTypes: ['application/x-ndjson'],
    distribution: { type: 'git', url: `https://github.com/${pub}/pipes`, path: name },
    versions: [{ version: '0.1.0', manifest: manifestUrl(pub, name), revision: SHA_A, integrity: integrityOf(manifestText({ id: name })), publishedAt: '2026-12-03' }],
    ...over,
  };
}

/** A minimal valid registry with acme/hello. */
export function validRegistry(t, extra = {}) {
  return writeTree(tmpDir(t), {
    'publishers/$records/acme.yaml': publisher('acme'),
    'pipes/$records/acme~2Fhello.yaml': entry('acme', 'hello'),
    ...extra,
  });
}

export const codes = (problems, level = 'error') => problems.filter((p) => p.level === level).map((p) => p.code);

/**
 * Fake network for safeFetch: `dns` maps host -> [addresses], `routes` maps
 * URL -> {status, headers, body}. Records every request that was "sent".
 */
export function fakeNet({ dns = {}, routes = {} } = {}) {
  const requests = [];
  const lookups = [];
  return {
    requests,
    lookups,
    resolver: async (host) => {
      lookups.push(host);
      if (!(host in dns)) {
        const e = new Error('ENOTFOUND');
        e.code = 'ENOTFOUND';
        throw e;
      }
      return dns[host].map((address) => ({ address, family: address.includes(':') ? 6 : 4 }));
    },
    transport: async ({ url, address, headers }) => {
      requests.push({ url, address, headers });
      const r = typeof routes[url] === 'function' ? await routes[url]() : routes[url];
      if (!r) return { status: 404, headers: {}, body: Readable.from([]), destroy() {} };
      const body = r.stream ?? Readable.from(r.body === undefined ? [] : [Buffer.from(r.body)]);
      return { status: r.status ?? 200, headers: r.headers ?? {}, body, destroy() {} };
    },
  };
}
