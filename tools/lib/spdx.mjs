// "Looks like an SPDX licence expression" check. Deliberately syntactic: the
// registry does not ship the SPDX licence list (dependency-light), so unknown
// identifiers are accepted when they are well formed.
const ID = /^(?:[A-Za-z0-9][A-Za-z0-9.-]*\+?|(?:DocumentRef-[A-Za-z0-9.-]+:)?LicenseRef-[A-Za-z0-9.-]+)$/;
const OPS = new Set(['AND', 'OR', 'WITH']);

export function looksLikeSpdx(expr) {
  if (typeof expr !== 'string' || expr.length === 0 || expr.length > 256) return false;
  const tokens = expr.match(/\(|\)|[^\s()]+/g);
  if (!tokens || tokens.join('').length !== expr.replace(/\s+/g, '').length) return false;
  let pos = 0;
  const peek = () => tokens[pos];
  const isId = (t) => t !== undefined && !OPS.has(t) && !OPS.has(t.toUpperCase()) && ID.test(t);
  // expr := term ((AND|OR) term)* ; term := '(' expr ')' | id (WITH id)?
  function term() {
    if (peek() === '(') {
      pos++;
      if (!expression()) return false;
      if (peek() !== ')') return false;
      pos++;
      return true;
    }
    if (!isId(peek())) return false;
    pos++;
    if (peek() === 'WITH') {
      pos++;
      if (!isId(peek())) return false;
      pos++;
    }
    return true;
  }
  function expression() {
    if (!term()) return false;
    while (peek() === 'AND' || peek() === 'OR') {
      pos++;
      if (!term()) return false;
    }
    return true;
  }
  return expression() && pos === tokens.length;
}
