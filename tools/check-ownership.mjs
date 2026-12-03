#!/usr/bin/env node
// Verify that a pull request's author may change the namespaces it touches.
//
//   node tools/check-ownership.mjs --base <base checkout> --head <PR checkout> \
//        --changed-files <list> [--author <login>] [--fetch] [--dry-run --facts <json>] [--json]
//
// Exit codes: 0 allowed, 1 denied, 2 usage error, 3 allowed but needs
// maintainer review (only with --fail-on-review).
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs, UsageError } from './lib/args.mjs';
import { TOOLS_DIR, oneLine } from './lib/registry.mjs';
import { checkOwnership, parseChangedFiles, networkFacts, injectedFacts } from './lib/ownership.mjs';

const HELP = `Usage: node tools/check-ownership.mjs --changed-files <file> [options]

  --changed-files <file>  changed paths: bare, or \`git diff --name-status [-z]\` output ("-" = stdin)
  --author <login>        PR author login (default: env PR_AUTHOR)
  --base <dir>            checkout of the BASE branch; its publishers collection decides ownership (default: repo of tools/)
  --head <dir>            checkout of the PR; only parsed, never executed (default: same as --base)
  --maintainers <file>    JSON {"maintainers":[logins]} (default: <tools>/maintainers.json, i.e. the base branch's)
  --fetch                 also verify external ownership: npm "repository" field, HTTP
                          /.well-known/openflange-publisher (safe bounded fetches)
  --dry-run               no network at all; answer lookups from --facts
  --facts <file>          JSON {"orgPublicMembers":{org:[logins]},"npmRepositories":{pkg:url},"wellKnown":{origin:text}}
  --fail-on-review        exit 3 when the change needs maintainer review
  --json                  machine-readable result on stdout

Environment: PR_AUTHOR; GITHUB_TOKEN (optional, read-only; raises GitHub API rate limits; sent only
to api.github.com). Without network access the check fails closed for anything it cannot verify.
`;

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2), {
      flags: ['fetch', 'dry-run', 'json', 'help', 'fail-on-review'],
      values: ['changed-files', 'author', 'base', 'head', 'maintainers', 'facts'],
    });
    if (args._.length > 0) throw new UsageError(`unexpected argument ${args._[0]}`);
    if (args.help) {
      process.stdout.write(HELP);
      return 0;
    }
    if (!args['changed-files']) throw new UsageError('--changed-files is required');
    if (args.facts && !args['dry-run']) throw new UsageError('--facts is only meaningful with --dry-run');
  } catch (err) {
    process.stderr.write(`${err.message}\n\n${HELP}`);
    return 2;
  }
  const baseDir = path.resolve(args.base ?? path.join(TOOLS_DIR, '..'));
  const headDir = path.resolve(args.head ?? baseDir);
  const author = args.author ?? process.env.PR_AUTHOR ?? '';
  let changes;
  let maintainers;
  let facts;
  try {
    changes = parseChangedFiles(fs.readFileSync(args['changed-files'] === '-' ? 0 : args['changed-files'], 'utf8'));
    const mfile = args.maintainers ?? path.join(TOOLS_DIR, 'maintainers.json');
    maintainers = JSON.parse(fs.readFileSync(mfile, 'utf8')).maintainers ?? [];
    if (args['dry-run']) facts = injectedFacts(args.facts ? JSON.parse(fs.readFileSync(args.facts, 'utf8')) : {});
    else facts = networkFacts({ token: process.env.GITHUB_TOKEN || undefined });
  } catch (err) {
    process.stderr.write(`${err.message}\n`);
    return 2;
  }

  const result = await checkOwnership({ changes, author, baseDir, headDir, maintainers, facts, external: Boolean(args.fetch) || Boolean(args['dry-run'] && args.facts) });
  const needsReview = result.review.length > 0;
  if (args.json) {
    process.stdout.write(`${JSON.stringify({ author: author.toLowerCase(), dryRun: Boolean(args['dry-run']), ...result, needsMaintainerReview: needsReview }, null, 2)}\n`);
  } else {
    const out = [];
    out.push(`Ownership check for PR author "${oneLine(author)}" over ${changes.length} changed file(s)${args['dry-run'] ? ' [dry run: injected facts, no network]' : ''}`);
    for (const n of result.notes) out.push(`NOTE    ${oneLine(n)}`);
    for (const r of result.review) out.push(`REVIEW  ${oneLine(r.path)}: ${oneLine(r.reason)}`);
    for (const d of result.denials) out.push(`DENIED  ${oneLine(d.path)}: ${oneLine(d.reason)}`);
    out.push(result.allowed ? (needsReview ? 'ALLOWED, but maintainer review is required for the paths marked REVIEW' : 'ALLOWED') : 'DENIED');
    process.stdout.write(`${out.join('\n')}\n`);
  }
  if (process.env.GITHUB_ACTIONS === 'true') {
    // Workflow annotations; values are our own messages, paths are sanitised by classifyPath.
    for (const r of result.review) process.stdout.write(`::warning::Maintainer review required: ${oneLine(r.reason).replace(/[%:]{2,}|%/g, ' ')}\n`);
  }
  if (!result.allowed) return 1;
  return needsReview && args['fail-on-review'] ? 3 : 0;
}

process.exitCode = await main();
