// OPENFLANGE.md handling: frontmatter extraction (parsed safely) and the
// attribution-link rule from the contract baseline §1.
import { parseYamlSafe, YamlSafeError } from './yaml-safe.mjs';

export const ATTRIBUTION_URL = 'https://openflange.org/';
export const PIPE_SPEC = 'openflange.org/pipe/v0.1';

export class ManifestError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ManifestError';
    this.code = code; // E_MANIFEST | E_ATTRIBUTION
  }
}

/** Split `---` fenced YAML frontmatter from the Markdown body. */
export function splitManifest(text) {
  if (text.charCodeAt(0) === 0xfeff) throw new ManifestError('E_MANIFEST', 'manifest must not start with a byte order mark');
  const m = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/.exec(text);
  if (!m) throw new ManifestError('E_MANIFEST', 'manifest has no YAML frontmatter delimited by --- lines');
  return { frontmatterText: m[1], body: text.slice(m[0].length) };
}

export function parseManifest(bytes) {
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ManifestError('E_MANIFEST', 'manifest is not valid UTF-8');
  }
  const { frontmatterText, body } = splitManifest(text);
  let frontmatter;
  try {
    frontmatter = parseYamlSafe(frontmatterText);
  } catch (err) {
    if (err instanceof YamlSafeError) throw new ManifestError('E_MANIFEST', `frontmatter rejected: ${err.message}`);
    throw err;
  }
  if (frontmatter === null || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) {
    throw new ManifestError('E_MANIFEST', 'frontmatter must be a YAML mapping');
  }
  return { frontmatter, body };
}

/** Remove everything in which a link does not count as "visible". */
export function stripInvisible(markdown) {
  let s = markdown.replace(/\r\n?/g, '\n');
  s = s.replace(/<!--[\s\S]*?(?:-->|$)/g, ' '); // HTML comments (unterminated = rest of file)
  // Fenced code blocks (``` or ~~~, closing fence at least as long; unterminated = rest of file).
  const out = [];
  let fence = null;
  for (const line of s.split('\n')) {
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (close && close[1][0] === fence[0] && close[1].length >= fence.length) fence = null;
      continue;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(line);
    if (open) {
      fence = open[1];
      continue;
    }
    if (/^(?: {4}|\t)/.test(line)) continue; // indented code block (conservative)
    out.push(line);
  }
  s = out.join('\n');
  s = s.replace(/(`+)[\s\S]*?\1/g, ' '); // inline code spans
  s = s.replace(/<(script|style|template|pre|code)\b[\s\S]*?<\/\1\s*>/gi, ' '); // raw HTML that hides or literalises text
  return s;
}

/**
 * True when the Markdown body has a visible hyperlink whose target is exactly
 * https://openflange.org/ — inline `[text](url)`, reference-style
 * `[text][ref]` + `[ref]: url`, or an autolink `<url>`. Images and links with
 * empty text do not count.
 */
export function hasAttributionLink(markdownBody) {
  const s = stripInvisible(markdownBody);
  if (s.includes(`<${ATTRIBUTION_URL}>`)) return true;
  const esc = ATTRIBUTION_URL.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const title = `(?:\\s+(?:"[^"\\n]*"|'[^'\\n]*'|\\([^)\\n]*\\)))?`;
  const inline = new RegExp(`(?<!!)\\[([^\\]\\n]*[^\\]\\s][^\\]\\n]*)\\]\\(\\s*<?${esc}>?${title}\\s*\\)`);
  if (inline.test(s)) return true;
  const defs = new Set();
  const defRe = new RegExp(`^ {0,3}\\[([^\\]\\n]+)\\]:\\s*<?${esc}>?${title}\\s*$`, 'gm');
  for (const m of s.matchAll(defRe)) defs.add(m[1].trim().toLowerCase());
  if (defs.size === 0) return false;
  for (const m of s.matchAll(/(?<!!)\[([^\]\n]+)\](?:\[([^\]\n]*)\])?(?![(:])/g)) {
    const label = (m[2] && m[2].trim() ? m[2] : m[1]).trim().toLowerCase();
    if (m[1].trim() && defs.has(label)) return true;
  }
  return false;
}
