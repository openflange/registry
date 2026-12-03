import test from 'node:test';
import assert from 'node:assert/strict';
import { encodeRecordKey, decodeRecordKey, parseRecordPath, pipeRecordPath, publisherRecordPath, parsePipeId } from '../lib/keys.mjs';

test('tilde-v1 encoding matches the inGitDB specification table', () => {
  const table = { k3v9q: 'k3v9q', 'a/b': 'a~2Fb', '..': '~2E~2E', 'k3v9q:agr-swim-2026': 'k3v9q~3Aagr-swim-2026', CON: '~43ON', 'é': '~C3~A9', 'openflange/mask-email': 'openflange~2Fmask-email', 'a~b': 'a~7Eb', '.a.': '~2Ea~2E', 'com1.txt': '~63om1.txt' };
  for (const [key, name] of Object.entries(table)) {
    assert.equal(encodeRecordKey(key), name, key);
    assert.equal(decodeRecordKey(name), key, name);
  }
  assert.throws(() => encodeRecordKey(''));
});

test('a file name that is not the one encoding of its key names no record', () => {
  for (const name of ['a~2fb', 'a b', 'a~2', 'a~ZZb', 'a~41b', '', 'a/b', '~FF', 'CON', '.a']) assert.equal(decodeRecordKey(name), null, name);
});

test('record paths', () => {
  assert.equal(pipeRecordPath('acme', 'mask-email'), 'pipes/$records/acme~2Fmask-email.yaml');
  assert.equal(publisherRecordPath('acme'), 'publishers/$records/acme.yaml');
  assert.deepEqual(parseRecordPath('pipes/$records/acme~2Fmask-email.yaml'), { kind: 'pipe', publisher: 'acme', name: 'mask-email', id: 'acme/mask-email' });
  assert.deepEqual(parseRecordPath('publishers/$records/acme.yaml'), { kind: 'publisher', publisher: 'acme' });
  assert.equal(parseRecordPath('README.md'), null);
  assert.equal(parseRecordPath('pipes/.collection/definition.yaml'), null);
  assert.equal(parseRecordPath('pipes/$records/acme.yaml').kind, 'invalid');
  assert.equal(parseRecordPath('pipes/$records/acme~2Fx~2Fy.yaml').kind, 'invalid');
  assert.equal(parseRecordPath('publishers/$records/Acme.yaml').kind, 'invalid');
  assert.deepEqual(parsePipeId('acme/x'), { publisher: 'acme', name: 'x' });
  for (const bad of ['acme', 'acme/x/y', 'Acme/x', 'acme/', '/x', 'a--b/x', 42]) assert.equal(parsePipeId(bad), null, String(bad));
});
