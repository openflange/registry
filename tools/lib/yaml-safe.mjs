// Safe YAML parsing for untrusted registry entries and manifests.
// YAML 1.2 core schema only; rejects duplicate keys, anchors/aliases, explicit
// tags, merge keys, non-string keys, multiple documents and oversized input.
import { parseDocument, visit, isScalar, isMap } from 'yaml';

export const MAX_YAML_BYTES = 1024 * 1024;

export class YamlSafeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'YamlSafeError';
  }
}

export function parseYamlSafe(text, { maxBytes = MAX_YAML_BYTES } = {}) {
  if (typeof text !== 'string') throw new YamlSafeError('input is not text');
  if (Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new YamlSafeError(`YAML exceeds ${maxBytes} bytes`);
  }
  const doc = parseDocument(text, {
    version: '1.2',
    schema: 'core',
    uniqueKeys: true,
    merge: false,
    strict: true,
    prettyErrors: true,
  });
  if (doc.errors.length > 0) {
    throw new YamlSafeError(doc.errors.map((e) => e.message.split('\n')[0]).join('; '));
  }
  if (doc.warnings.length > 0) {
    throw new YamlSafeError(doc.warnings.map((e) => e.message.split('\n')[0]).join('; '));
  }
  visit(doc, {
    Alias() {
      throw new YamlSafeError('YAML aliases are not allowed');
    },
    Node(_key, node) {
      if (node.anchor) throw new YamlSafeError('YAML anchors are not allowed');
      if (node.tag) throw new YamlSafeError(`YAML tags are not allowed (${node.tag})`);
      if (isMap(node)) {
        for (const pair of node.items) {
          if (!isScalar(pair.key) || typeof pair.key.value !== 'string') {
            throw new YamlSafeError('YAML mapping keys must be plain strings');
          }
          if (pair.key.value === '<<') throw new YamlSafeError('YAML merge keys are not allowed');
          if (pair.key.value === '__proto__') throw new YamlSafeError('forbidden key __proto__');
        }
      }
    },
  });
  return doc.toJS({ maxAliasCount: 0 });
}
