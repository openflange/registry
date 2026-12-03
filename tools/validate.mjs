#!/usr/bin/env node
// Validate a registry working tree. Never executes anything from a submission.
//
//   node tools/validate.mjs [--root <dir>] [--json]
//        [--fetch] [--fetch-files <list>] [--mirror <url-prefix>=<local-dir>]...
//
// Exit codes: 0 valid, 1 validation errors, 2 usage error.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, UsageError } from './lib/args.mjs';
import { validateRegistry, formatProblem, TOOLS_DIR } from './lib/registry.mjs';
import { verifyManifests, parseMirror } from './lib/verify.mjs';
import { parseChangedFiles } from './lib/ownership.mjs';

const HELP = `Usage: node tools/validate.mjs [options]

  --root <dir>          registry working tree to validate (default: the repository containing tools/)
  --schemas <dir>       JSON Schemas to validate against (default: <tools>/../schemas)
  --fetch               also download every version's manifest (HTTPS only, 1 MiB, 10 s, max 3
                        re-validated redirects, no credentials) and check integrity, safe frontmatter,
                        id/version and the attribution link
  --fetch-files <file>  with --fetch: only verify entries named in this changed-file list
                        (bare paths or \`git diff --name-status [-z]\` output)
  --mirror <p>=<dir>    with --fetch: read URLs starting with <p> from <dir> instead of the network
                        (repeatable; offline verification against a local checkout)
  --json                machine-readable result on stdout
`;

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2), { flags: ['fetch', 'json', 'help'], values: ['root', 'schemas', 'fetch-files'], multi: ['mirror'] });
    if (args._.length > 0) throw new UsageError(`unexpected argument ${args._[0]}`);
  } catch (err) {
    process.stderr.write(`${err.message}\n\n${HELP}`);
    return 2;
  }
  if (args.help) {
    process.stdout.write(HELP);
    return 0;
  }
  const root = path.resolve(args.root ?? path.join(TOOLS_DIR, '..'));
  let mirrors;
  let only = null;
  try {
    mirrors = args.mirror.map(parseMirror);
    if (args['fetch-files'] !== undefined) {
      only = new Set(parseChangedFiles(fs.readFileSync(args['fetch-files'], 'utf8')).filter((c) => c.status !== 'D').map((c) => c.path));
    }
    if (!fs.statSync(root).isDirectory()) throw new Error(`${root} is not a directory`);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 2;
  }

  const { problems, entries, publishers } = validateRegistry(root, args.schemas ? { schemasDir: path.resolve(args.schemas) } : {});
  let fetched = null;
  if (args.fetch) {
    fetched = await verifyManifests(entries, { mirrors, only });
    problems.push(...fetched.problems);
  }
  const errors = problems.filter((p) => p.level === 'error');
  const warnings = problems.filter((p) => p.level !== 'error');
  const summary = {
    ok: errors.length === 0,
    entries: entries.length,
    publishers: publishers.size,
    errors: errors.length,
    warnings: warnings.length,
    manifestsVerified: fetched ? fetched.verified : null,
    manifestsSkipped: fetched ? fetched.skipped : null,
  };
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ ...summary, problems }, null, 2)}\n`);
  } else {
    for (const p of problems) process.stdout.write(`${formatProblem(p)}\n`);
    const fetchNote = fetched ? `, ${fetched.verified} manifest(s) verified, ${fetched.skipped} skipped` : ' (offline checks only; pass --fetch to verify manifests)';
    process.stdout.write(`${summary.ok ? 'OK' : 'FAILED'}: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}, ${publishers.size} publisher(s), ${errors.length} error(s), ${warnings.length} warning(s)${fetchNote}\n`);
  }
  return summary.ok ? 0 : 1;
}

process.exitCode = await main();
