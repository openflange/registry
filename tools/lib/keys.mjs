// Where records live in the inGitDB layout, and inGitDB's `tilde-v1` record
// key encoding (the pipes collection declares it, because a pipe's key is its
// public id `<publisher>/<name>` and a slash cannot be part of a file name).
//
//   pipes/$records/<publisher>~2F<name>.yaml     key  <publisher>/<name>
//   publishers/$records/<publisher>.yaml         key  <publisher>
//
// tilde-v1 (ingitdb-go, feature record-key-encoding): the key is encoded one
// byte at a time; A-Z a-z 0-9 - _ . @ + = , are kept, every other byte (`~`
// included) is `~` and two upper-case hex digits; a leading or trailing `.`
// and the first byte of a Windows device name are escaped too. A file name
// names a record only if it is exactly what its decoded key encodes to.

export const PIPES_DIR = 'pipes/$records';
export const PUBLISHERS_DIR = 'publishers/$records';
export const LOGIN_RE = /^[a-z0-9](?:[a-z0-9]|-(?=[a-z0-9])){0,38}$/;
export const NAME_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;

const KEPT = /^[A-Za-z0-9\-_.@+=,]$/;
const DEVICE = /^(?:CON|PRN|AUX|NUL|COM[0-9]|LPT[0-9])$/i;
const hex = (byte) => `~${byte.toString(16).toUpperCase().padStart(2, '0')}`;

export function encodeRecordKey(key) {
  const bytes = Buffer.from(String(key), 'utf8');
  if (bytes.length === 0) throw new Error('an empty key has no file name');
  const firstDot = bytes.indexOf(0x2e);
  const stem = bytes.subarray(0, firstDot === -1 ? bytes.length : firstDot).toString('latin1');
  let out = '';
  bytes.forEach((byte, i) => {
    const ch = String.fromCharCode(byte);
    const escape =
      !KEPT.test(ch) ||
      (ch === '.' && (i === 0 || i === bytes.length - 1)) ||
      (i === 0 && DEVICE.test(stem));
    out += escape ? hex(byte) : ch;
  });
  return out;
}

/** The key a file name (without extension) encodes, or null when it names no record. */
export function decodeRecordKey(name) {
  if (typeof name !== 'string' || name === '') return null;
  const bytes = [];
  for (let i = 0; i < name.length; i++) {
    const ch = name[i];
    if (ch === '~') {
      const pair = name.slice(i + 1, i + 3);
      if (!/^[0-9A-F]{2}$/.test(pair)) return null;
      bytes.push(parseInt(pair, 16));
      i += 2;
    } else if (KEPT.test(ch)) {
      bytes.push(ch.charCodeAt(0));
    } else {
      return null;
    }
  }
  let key;
  try {
    key = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes));
  } catch {
    return null;
  }
  return encodeRecordKey(key) === name ? key : null; // one name per key
}

export const pipeId = (publisher, name) => `${publisher}/${name}`;
export const pipeRecordPath = (publisher, name) => `${PIPES_DIR}/${encodeRecordKey(pipeId(publisher, name))}.yaml`;
export const publisherRecordPath = (publisher) => `${PUBLISHERS_DIR}/${publisher}.yaml`;

/** {publisher, name} for a well-formed pipe id, else null. */
export function parsePipeId(id) {
  if (typeof id !== 'string') return null;
  const parts = id.split('/');
  if (parts.length !== 2 || !LOGIN_RE.test(parts[0]) || !NAME_RE.test(parts[1])) return null;
  return { publisher: parts[0], name: parts[1] };
}

/**
 * Classify a repository path of the two collections.
 *   {kind:'pipe', publisher, name, id} | {kind:'publisher', publisher} | null (not a record path)
 *   | {kind:'invalid', reason} for a path inside a records directory that names no valid record.
 */
export function parseRecordPath(p) {
  if (typeof p !== 'string') return null;
  if (p.startsWith(`${PIPES_DIR}/`)) {
    const rest = p.slice(PIPES_DIR.length + 1);
    if (rest.includes('/') || !rest.endsWith('.yaml')) return { kind: 'invalid', reason: `pipe records are files named ${PIPES_DIR}/<publisher>~2F<name>.yaml` };
    const key = decodeRecordKey(rest.slice(0, -5));
    const id = key === null ? null : parsePipeId(key);
    if (!id) return { kind: 'invalid', reason: `the file name must be the tilde-v1 encoding of <publisher>/<name> in lower case (e.g. ${PIPES_DIR}/acme~2Fmask-email.yaml)` };
    return { kind: 'pipe', ...id, id: key };
  }
  if (p.startsWith(`${PUBLISHERS_DIR}/`)) {
    const rest = p.slice(PUBLISHERS_DIR.length + 1);
    if (rest.includes('/') || !rest.endsWith('.yaml') || !LOGIN_RE.test(rest.slice(0, -5))) {
      return { kind: 'invalid', reason: `publisher records are files named ${PUBLISHERS_DIR}/<lower-case GitHub login>.yaml` };
    }
    return { kind: 'publisher', publisher: rest.slice(0, -5) };
  }
  return null;
}
