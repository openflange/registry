#!/usr/bin/env node
// Write seed entries for pipes that live in a repository which is not
// published yet, from manifests in a local checkout.
//
//   node tools/seed-from-local.mjs [--source <checkout>] [--config <seed json>] [--root <registry>] [--check]
//
// Exit codes: 0 written (or, with --check, up to date), 1 --check found differences, 2 usage error.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { TOOLS_DIR } from './lib/registry.mjs';
import { generateSeeds, PLACEHOLDER_REVISION } from './lib/seed.mjs';

const DEFAULT_SOURCE = '/home/ai/projects/github.com/openflange/openflange-go';

function main() {
  let args;
  let config;
  try {
    args = parseArgs(process.argv.slice(2), { flags: ['check', 'help'], values: ['source', 'config', 'root'] });
    if (args.help) {
      process.stdout.write('Usage: node tools/seed-from-local.mjs [--source <checkout>] [--config <seed json>] [--root <registry>] [--check]\n');
      return 0;
    }
    config = JSON.parse(fs.readFileSync(args.config ?? path.join(TOOLS_DIR, 'seed', 'openflange.seed.json'), 'utf8'));
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 2;
  }
  const source = path.resolve(args.source ?? process.env.OPENFLANGE_SEED_SOURCE ?? DEFAULT_SOURCE);
  const root = path.resolve(args.root ?? path.join(TOOLS_DIR, '..'));
  const results = generateSeeds(config, source);
  let differs = 0;
  for (const r of results) {
    const file = path.join(root, r.file);
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    const changed = current !== r.text;
    if (changed) differs++;
    if (!args.check && changed) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, r.text);
    }
    process.stdout.write(`${r.status.padEnd(12)} ${r.file}${changed ? (args.check ? '  (differs)' : '  (written)') : '  (unchanged)'}\n`);
    for (const n of r.notes) process.stdout.write(`             - ${n}\n`);
  }
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)\/?$/.exec(config.repository);
  const revs = new Set(results.filter((r) => r.status !== 'placeholder').map((r) => /revision: "?([0-9a-f]{40})/.exec(r.text)?.[1] ?? PLACEHOLDER_REVISION));
  if (m && revs.size > 0) {
    process.stdout.write('\nVerify offline against the local checkout with:\n  node tools/validate.mjs --fetch');
    for (const rev of revs) process.stdout.write(` \\\n    --mirror https://raw.githubusercontent.com/${m[1]}/${m[2]}/${rev}/=${source}`);
    process.stdout.write('\n');
  }
  return args.check && differs > 0 ? 1 : 0;
}

process.exitCode = main();
