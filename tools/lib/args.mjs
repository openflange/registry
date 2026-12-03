// Tiny argv parser: --flag, --key value, --key=value; repeatable keys collect.
export function parseArgs(argv, { flags = [], values = [], multi = [] }) {
  const out = { _: [] };
  for (const m of multi) out[m] = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) {
      out._.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    const key = eq === -1 ? a.slice(2) : a.slice(2, eq);
    if (flags.includes(key)) {
      if (eq !== -1) throw new UsageError(`--${key} takes no value`);
      out[key] = true;
      continue;
    }
    if (!values.includes(key) && !multi.includes(key)) throw new UsageError(`unknown option --${key}`);
    const value = eq === -1 ? argv[++i] : a.slice(eq + 1);
    if (value === undefined) throw new UsageError(`--${key} needs a value`);
    if (multi.includes(key)) out[key].push(value);
    else out[key] = value;
  }
  return out;
}

export class UsageError extends Error {}
