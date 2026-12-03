#!/usr/bin/env bash
# Demonstrates add -> change -> remove of a registry entry and asserts that the
# generated index follows each step. Works on a temporary COPY of the registry;
# the real working tree is never modified. Needs: bash, node 22, git, jq.
# With INGITDB_CLI set (or `ingitdb` on PATH) every step is also validated by
# the real inGitDB CLI.
#
#   bash tools/demo-lifecycle.sh
set -euo pipefail

TOOLS="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(dirname "$TOOLS")"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/openflange-registry-demo.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
REG="$WORK/registry"      # the copy of the registry data
SRC="$WORK/pipe-source"   # stands in for the publisher's own repository
SHA1=1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a
SHA2=2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b2b
# The registry is an inGitDB database: the record key demo-publisher/hello is the file below (tilde-v1).
ENTRY='pipes/$records/demo-publisher~2Fhello.yaml'
PUBLISHER='publishers/$records/demo-publisher.yaml'
# Optional first validation layer: the real inGitDB CLI (INGITDB_CLI=/path/to/ingitdb, or `ingitdb` on PATH).
INGITDB="${INGITDB_CLI:-$(command -v ingitdb || true)}"

step() { printf '\n== %s\n' "$*"; }
pass() { printf '   PASS  %s\n' "$*"; }
fail() { printf '   FAIL  %s\n' "$*" >&2; exit 1; }
expect() { # expect <description> <actual> <expected>
  if [ "$2" = "$3" ]; then pass "$1 = $3"; else fail "$1: expected '$3', got '$2'"; fi
}
commit() { git -C "$REG" add -A && git -C "$REG" -c user.name=demo -c user.email=demo@example.com -c commit.gpgsign=false commit -q -m "$1"; }
ingitdb_validate() {
  if [ -z "$INGITDB" ]; then echo "   | (inGitDB CLI not found: set INGITDB_CLI to run the inGitDB layer; skipped)"; return 0; fi
  "$INGITDB" validate --path "$REG" --safe-diagnostics 2>&1 | grep -E 'Validated|invalid|rror' | sed 's/^/   | ingitdb: /'
}
validate() { ingitdb_validate; node "$TOOLS/validate.mjs" --root "$REG" "$@" | sed 's/^/   | /'; }
build() { node "$TOOLS/build-index.mjs" --root "$REG" | sed "s#$WORK#<tmp>#; s/^/   | /"; }
ids() { jq -c '[.pipes[].id]' "$REG/dist/index.json"; }
pipe() { jq -r --arg id demo-publisher/hello ".pipes[] | select(.id == \$id) | $1" "$REG/dist/index.json"; }
manifest() { # manifest <version> <dir>
  mkdir -p "$2/hello"
  cat > "$2/hello/OPENFLANGE.md" <<EOF
---
spec: openflange.org/pipe/v0.1
id: hello
version: $1
title: Hello
license: Apache-2.0
inputs:
  text: {schema: {format: json-schema, definition: {type: string}}}
outputs:
  text: {schema: {format: json-schema, definition: {type: string}}}
implementation: {type: expression, language: starlark, expression: '"hello " + text'}
---
# Hello

A demo pipe for the [OpenFlange](https://openflange.org/) registry lifecycle.
EOF
}
integrity() { printf 'sha256-%s' "$(sha256sum "$1" | cut -d' ' -f1)"; }
version_block() { # version_block <version> <sha> <manifest file>
  cat <<EOF
  - version: $1
    manifest: https://raw.githubusercontent.com/demo-publisher/pipes/$2/hello/OPENFLANGE.md
    revision: "$2"
    integrity: $(integrity "$3")
    publishedAt: "2026-12-03"
EOF
}
entry() { # entry <description> <version blocks>
  cat > "$REG/$ENTRY" <<EOF
spec: openflange.org/registry/v0.1
publisher: demo-publisher
name: hello
title: Hello
description: $1
license: Apache-2.0
keywords: [demo]
languages: [starlark]
runtimes: [starlark]
mediaTypes: [application/x-ndjson]
distribution: {type: git, url: https://github.com/demo-publisher/pipes, path: hello}
versions:
$2
EOF
}
MIRRORS=(--mirror "https://raw.githubusercontent.com/demo-publisher/pipes/$SHA1/=$SRC/v1" --mirror "https://raw.githubusercontent.com/demo-publisher/pipes/$SHA2/=$SRC/v2")

step "0. Copy the registry data to a temporary directory and build the baseline index"
mkdir -p "$REG"
cp -R "$REPO/pipes" "$REPO/publishers" "$REPO/.ingitdb" "$REG/"
printf 'dist/\n' > "$REG/.gitignore"
git -C "$REG" init -q
commit "baseline"
build
BASE_IDS="$(ids)"
BASE_COUNT="$(jq '.pipes | length' "$REG/dist/index.json")"
BASE_PIPES_SHA="$(jq -c '.pipes' "$REG/dist/index.json" | sha256sum | cut -d' ' -f1)"
echo "   baseline: $BASE_COUNT pipe(s): $BASE_IDS"
expect "demo-publisher/hello present before add" "$(jq '[.pipes[] | select(.id == "demo-publisher/hello")] | length' "$REG/dist/index.json")" "0"

step "1. ADD $ENTRY (+ $PUBLISHER), version 0.1.0"
manifest 0.1.0 "$SRC/v1"
cat > "$REG/$PUBLISHER" <<EOF
spec: openflange.org/registry/v0.1
publisher: demo-publisher
type: user
owners: [demo-publisher]
EOF
entry "Says hello." "$(version_block 0.1.0 "$SHA1" "$SRC/v1/hello/OPENFLANGE.md")"
commit "add demo-publisher/hello 0.1.0"
validate --fetch --fetch-files <(printf 'A\t%s\n' "$ENTRY") "${MIRRORS[@]}"
printf 'A\t%s\nA\t%s\n' "$ENTRY" "$PUBLISHER" > "$WORK/changed.txt"
git -C "$REG" worktree add -q "$WORK/base" HEAD~1
node "$TOOLS/check-ownership.mjs" --base "$WORK/base" --head "$REG" --changed-files "$WORK/changed.txt" --author demo-publisher --dry-run | sed 's/^/   | /'
build
expect "pipe count" "$(jq '.pipes | length' "$REG/dist/index.json")" "$((BASE_COUNT + 1))"
expect "latest" "$(pipe .latest)" "0.1.0"
expect "description" "$(pipe .description)" "Says hello."
expect "index.ndjson lines" "$(wc -l < "$REG/dist/index.ndjson" | tr -d ' ')" "$((BASE_COUNT + 1))"
expect "ndjson has the pipe" "$(grep -c '"id":"demo-publisher/hello"' "$REG/dist/index.ndjson")" "1"
expect "index commit = HEAD" "$(jq -r .commit "$REG/dist/index.json")" "$(git -C "$REG" rev-parse HEAD)"
expect "facets publishers has demo-publisher" "$(jq '[.facets.publishers[] | select(.value == "demo-publisher")][0].count' "$REG/dist/facets.json")" "1"

step "2. CHANGE the entry: new description, publish version 0.2.0"
manifest 0.2.0 "$SRC/v2"
entry "Says hello, politely." "$(version_block 0.1.0 "$SHA1" "$SRC/v1/hello/OPENFLANGE.md")
$(version_block 0.2.0 "$SHA2" "$SRC/v2/hello/OPENFLANGE.md")"
commit "demo-publisher/hello 0.2.0"
validate --fetch --fetch-files <(printf 'M\t%s\n' "$ENTRY") "${MIRRORS[@]}"
build
expect "pipe count" "$(jq '.pipes | length' "$REG/dist/index.json")" "$((BASE_COUNT + 1))"
expect "latest" "$(pipe .latest)" "0.2.0"
expect "description" "$(pipe .description)" "Says hello, politely."
expect "versions" "$(pipe '[.versions[].version] | join(",")')" "0.1.0,0.2.0"
expect "ndjson latest" "$(grep '"id":"demo-publisher/hello"' "$REG/dist/index.ndjson" | jq -r .latest)" "0.2.0"

step "2b. A tampered manifest is caught by the integrity check (expected failure)"
echo "tampered" >> "$SRC/v2/hello/OPENFLANGE.md"
if node "$TOOLS/validate.mjs" --root "$REG" --fetch --fetch-files <(printf 'M\t%s\n' "$ENTRY") "${MIRRORS[@]}" > "$WORK/tamper.log" 2>&1; then
  fail "validation accepted a tampered manifest"
fi
grep E_INTEGRITY "$WORK/tamper.log" | cut -c1-150 | sed 's/^/   | /'
pass "validate --fetch exited non-zero with E_INTEGRITY"

step "2c. inGitDB refuses a pipe whose publisher record does not exist (foreign key; expected failure)"
if [ -z "$INGITDB" ]; then
  echo "   SKIP  inGitDB CLI not found (set INGITDB_CLI)"
else
  mv "$REG/$PUBLISHER" "$WORK/publisher.bak"
  if "$INGITDB" validate --path "$REG" --safe-diagnostics > "$WORK/fk.log" 2>&1; then fail "ingitdb validate accepted a dangling publisher reference"; fi
  grep -iE 'foreign|publisher' "$WORK/fk.log" | head -2 | cut -c1-200 | sed 's/^/   | /'
  mv "$WORK/publisher.bak" "$REG/$PUBLISHER"
  pass "ingitdb validate exited non-zero"
fi

step "3. REMOVE the entry and its publisher file"
git -C "$REG" rm -q "$ENTRY" "$PUBLISHER"
commit "remove demo-publisher/hello"
validate
build
expect "pipe count" "$(jq '.pipes | length' "$REG/dist/index.json")" "$BASE_COUNT"
expect "ids" "$(ids)" "$BASE_IDS"
expect "ndjson mentions of the removed pipe" "$(grep -c 'demo-publisher' "$REG/dist/index.ndjson" || true)" "0"
expect "facets mentions of the removed publisher" "$(grep -c 'demo-publisher' "$REG/dist/facets.json" || true)" "0"
expect "pipes array identical to the baseline (sha256)" "$(jq -c '.pipes' "$REG/dist/index.json" | sha256sum | cut -d' ' -f1)" "$BASE_PIPES_SHA"
expect "files in dist/" "$(ls "$REG/dist" | tr '\n' ' ')" "facets.json index.json index.ndjson "

printf '\nLifecycle demo passed: add, change and remove are all reflected by a from-scratch rebuild.\n'
