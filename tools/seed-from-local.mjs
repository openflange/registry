#!/usr/bin/env node
// Write registry entries for the pipes listed in a seed config, from the
// manifests in a local checkout of their repository.
//
//   node tools/seed-from-local.mjs [--source <checkout>] [--config <seed json>] [--root <registry>] [--check]
//       The repository is NOT published yet: entries are marked
//       x-openflange-unpublished and say so in their header.
//
//   node tools/seed-from-local.mjs --published [--published-at YYYY-MM-DD] [...]
//       The repository IS published: every manifest must be committed in the
//       checkout, and its URL (raw.githubusercontent.com at the checkout's
//       HEAD) is downloaded with the safe fetcher and must match the local
//       bytes (integrity, id, version) BEFORE anything is written. Entries
//       carry no unpublished marker. Needs network; never run by CI.
//       publishedAt of a version that is already recorded unchanged is kept;
//       otherwise it is --published-at, or today (UTC).
//
// Exit codes: 0 written (or, with --check, up to date), 1 --check found
// differences or --published could not verify an entry (nothing written), 2 usage error.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from './lib/args.mjs';
import { TOOLS_DIR, oneLine } from './lib/registry.mjs';
import { generateSeeds, PLACEHOLDER_REVISION } from './lib/seed.mjs';
import { verifyManifests } from './lib/verify.mjs';
import { parseYamlSafe } from './lib/yaml-safe.mjs';
import { pipeRecordPath } from './lib/keys.mjs';
import { fileURLToPath } from 'node:url';

const DEFAULT_SOURCE = '/home/ai/projects/github.com/openflange/openflange-go';
const USAGE = 'Usage: node tools/seed-from-local.mjs [--published [--published-at YYYY-MM-DD]] [--source <checkout>] [--config <seed json>] [--root <registry>] [--check]\n';

/** publishedAt already recorded for the same version/revision/integrity, so reruns are stable. */
function recordedDate(file, version, revision) {
  try {
    const v = parseYamlSafe(fs.readFileSync(file, 'utf8')).versions.find((x) => x.version === version && x.revision === revision);
    return typeof v?.publishedAt === 'string' ? v.publishedAt : undefined;
  } catch {
    return undefined;
  }
}

export async function main(argv, { fetchImpl, out = process.stdout, err = process.stderr } = {}) {
  let args;
  let config;
  try {
    args = parseArgs(argv, { flags: ['check', 'help', 'published'], values: ['source', 'config', 'root', 'published-at'] });
    if (args.help) {
      out.write(USAGE);
      return 0;
    }
    if (args['published-at'] !== undefined && !(args.published && /^\d{4}-\d{2}-\d{2}$/.test(args['published-at']))) throw new Error('--published-at needs --published and a YYYY-MM-DD date');
    config = JSON.parse(fs.readFileSync(args.config ?? path.join(TOOLS_DIR, 'seed', 'openflange.seed.json'), 'utf8'));
  } catch (e) {
    err.write(`${e.message}\n${USAGE}`);
    return 2;
  }
  const source = path.resolve(args.source ?? process.env.OPENFLANGE_SEED_SOURCE ?? DEFAULT_SOURCE);
  const root = path.resolve(args.root ?? path.join(TOOLS_DIR, '..'));
  const today = new Date().toISOString().slice(0, 10);
  const results = generateSeeds(config, source, {
    published: Boolean(args.published),
    publishedAt: (name, version, revision) => args['published-at'] ?? recordedDate(path.join(root, pipeRecordPath(config.publisher, name)), version, revision) ?? today,
  });

  if (args.published) {
    let failed = 0;
    for (const r of results.filter((x) => x.status === 'error')) {
      failed++;
      err.write(`ERROR        ${r.file}\n`);
      for (const n of r.notes) err.write(`             - ${oneLine(n)}\n`);
    }
    const entries = results.filter((r) => r.status === 'published').map((r) => ({ file: r.file, id: `${config.publisher}/${r.name}`, data: r.data }));
    const { problems, verified } = await verifyManifests(entries, fetchImpl ? { fetchImpl } : {});
    for (const p of problems) {
      failed++;
      err.write(`ERROR        ${p.file}: [${p.code}] ${oneLine(p.message)}\n`);
    }
    if (failed > 0) {
      err.write(`Nothing written: ${failed} problem(s). A published entry must resolve over HTTPS and match the local manifest.\n`);
      return 1;
    }
    out.write(`Verified ${verified} manifest URL(s) over HTTPS against the local checkout.\n`);
  }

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
    out.write(`${r.status.padEnd(12)} ${r.file}${changed ? (args.check ? '  (differs)' : '  (written)') : '  (unchanged)'}\n`);
    for (const n of r.notes) out.write(`             - ${n}\n`);
  }
  const m = /^https:\/\/github\.com\/([^/]+)\/([^/]+?)\/?$/.exec(config.repository);
  const revs = new Set(results.filter((r) => r.status !== 'placeholder').map((r) => /revision: "?([0-9a-f]{40})/.exec(r.text)?.[1] ?? PLACEHOLDER_REVISION));
  if (args.published) out.write('\nVerify again, live, with:\n  node tools/validate.mjs --fetch\n');
  else if (m && revs.size > 0) {
    out.write('\nVerify offline against the local checkout with:\n  node tools/validate.mjs --fetch');
    for (const rev of revs) out.write(` \\\n    --mirror https://raw.githubusercontent.com/${m[1]}/${m[2]}/${rev}/=${source}`);
    out.write('\n');
  }
  return args.check && differs > 0 ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
