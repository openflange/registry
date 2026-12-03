#!/usr/bin/env node
// Build the portable index from scratch: dist/index.json, dist/index.ndjson,
// dist/facets.json. The output directory is emptied first, so removed entries
// disappear and nothing stale survives.
//
//   node tools/build-index.mjs [--root <dir>] [--out <dir>] [--commit <sha>] [--generated-at <iso>]
//
// Determinism: pipes are sorted by id, keys have a fixed order, and
// generatedAt/commit come from Git (commit time of HEAD) unless overridden,
// so the same commit always yields byte-identical files.
// Exit codes: 0 built, 1 registry invalid (nothing written), 2 usage error.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs, UsageError } from './lib/args.mjs';
import { validateRegistry, formatProblem, loadSchemas, TOOLS_DIR } from './lib/registry.mjs';
import { buildIndex } from './lib/index.mjs';

function git(root, ...argv) {
  try {
    // Only read-only plumbing on the trusted registry checkout; hooks and external helpers are not involved.
    return execFileSync('git', ['-C', root, ...argv], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim() || null;
  } catch {
    return null;
  }
}

function resolveMeta(root, args) {
  let commit = args.commit ?? null;
  let generatedAt = args['generated-at'] ?? null;
  const isRepoRoot = git(root, 'rev-parse', '--show-prefix') === null && git(root, 'rev-parse', '--is-inside-work-tree') === 'true';
  if (commit === null && isRepoRoot) commit = git(root, 'rev-parse', 'HEAD');
  if (generatedAt === null && process.env.SOURCE_DATE_EPOCH) generatedAt = new Date(Number(process.env.SOURCE_DATE_EPOCH) * 1000).toISOString();
  if (generatedAt === null && isRepoRoot && commit) {
    const t = git(root, 'show', '-s', '--format=%ct', commit);
    if (t) generatedAt = new Date(Number(t) * 1000).toISOString();
  }
  if (generatedAt === null) generatedAt = new Date().toISOString();
  if (commit !== null && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(commit)) throw new UsageError('--commit must be a full commit SHA');
  const d = new Date(generatedAt);
  if (Number.isNaN(d.getTime())) throw new UsageError('--generated-at must be an ISO 8601 timestamp');
  return { commit, generatedAt: d.toISOString().replace(/\.000Z$/, 'Z') };
}

function main() {
  let args;
  let meta;
  let root;
  try {
    args = parseArgs(process.argv.slice(2), { flags: ['help', 'quiet'], values: ['root', 'out', 'commit', 'generated-at'] });
    if (args._.length > 0) throw new UsageError(`unexpected argument ${args._[0]}`);
    if (args.help) {
      process.stdout.write('Usage: node tools/build-index.mjs [--root <dir>] [--out <dir>] [--commit <sha>] [--generated-at <iso>] [--quiet]\n');
      return 0;
    }
    root = path.resolve(args.root ?? path.join(TOOLS_DIR, '..'));
    meta = resolveMeta(root, args);
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 2;
  }
  const out = path.resolve(args.out ?? path.join(root, 'dist'));

  const { problems, entries } = validateRegistry(root);
  const errors = problems.filter((p) => p.level === 'error');
  if (errors.length > 0) {
    for (const p of errors) process.stderr.write(`${formatProblem(p)}\n`);
    process.stderr.write(`Refusing to build an index from an invalid registry (${errors.length} error(s)).\n`);
    return 1;
  }
  const built = buildIndex(entries.map((e) => e.data), meta);
  const schemas = loadSchemas();
  if (!schemas.index(built.index)) throw new Error(`internal error: generated index violates index.schema.json: ${JSON.stringify(schemas.index.errors)}`);
  if (!schemas.facets(built.facets)) throw new Error(`internal error: generated facets violate facets.schema.json: ${JSON.stringify(schemas.facets.errors)}`);

  if (out === root || root.startsWith(out + path.sep)) {
    process.stderr.write('--out must not be the registry root or one of its parents\n');
    return 2;
  }
  fs.rmSync(out, { recursive: true, force: true });
  fs.mkdirSync(out, { recursive: true });
  fs.writeFileSync(path.join(out, 'index.json'), built.json);
  fs.writeFileSync(path.join(out, 'index.ndjson'), built.ndjson);
  fs.writeFileSync(path.join(out, 'facets.json'), built.facetsJson);
  if (!args.quiet) {
    process.stdout.write(`Built ${built.index.pipes.length} pipe(s) into ${out} (commit ${meta.commit ?? 'none'}, generatedAt ${meta.generatedAt})\n`);
  }
  return 0;
}

process.exitCode = main();
