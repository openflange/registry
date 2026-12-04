# OpenFlange registry

A public, Git-backed directory of [OpenFlange](https://openflange.org/) pipes.

**This repository is the database** — literally: it is an
[inGitDB](https://ingitdb.com) database with two collections, `pipes` and
`publishers` ([how to read it](#it-is-an-ingitdb-database)). There is no
registry server, no user accounts and no upload API: a pipe is listed by a
small YAML record, changed by pull request, validated by CI, and published as
static files generated from `main`. Entries *reference* a pipe's manifest and immutable artifacts where the
publisher already hosts them; nothing is copied here.

> **Status — v0.1, experimental.** This repository is public at
> `https://github.com/openflange/registry`, and its entries point at the public
> repository `https://github.com/openflange/openflange-go`.
> `https://openflange.com/` and `https://openflange.com/index.json` are live
> (16 pipes, checked on 2026-12-03); they are deployed from `openflange/websites`,
> not by this repository's publish workflow, which is not configured. The
> registry is listed in the OpenVaultDB Directory as a draft and its deployment
> there is **not live yet**. See
> [What is available and what is planned](#what-is-available-and-what-is-planned).

## Layout

```
.ingitdb/root-collections.yaml              the two inGitDB collections: pipes, publishers
pipes/.collection/definition.yaml           columns and constraints of a pipe record
pipes/$records/<publisher>~2F<name>.yaml    one record per pipe (the registry entry)
publishers/.collection/definition.yaml      columns and constraints of a publisher record
publishers/$records/<publisher>.yaml        who may change that namespace
OVDB.md, ovdb.yaml, model/                  OpenVaultDB publisher manifest and ModelSpec model
ovdb/export/                                generated SQLite export served by OpenVaultDB Cloud
docs/openvaultdb-directory.md               status of the OpenVaultDB Directory listing
schemas/                        JSON Schemas (2020-12) for entries, publishers, the index
tools/                          validator, ownership check, index builder (Node 22, no build step)
.github/workflows/              PR validation and the publish pipeline
dist/                           generated index (not committed)
```

`<publisher>` is a GitHub user or organisation login in lowercase. The registry
id of a pipe is `<publisher>/<name>`, e.g. `openflange/mask-email`, and that id
is the record key in the `pipes` collection. A file name cannot hold a slash,
so the collection uses inGitDB's `tilde-v1` key encoding: `/` is written `~2F`.
The record of `openflange/mask-email` is the file
`pipes/$records/openflange~2Fmask-email.yaml`; every reader shows the decoded
key. (`$records` is a literal directory name: quote it in a shell.)

## It is an inGitDB database

Three ways to read the same data; none needs a server.

**Plain files.** Every record is a YAML file you can read, diff and review.
The generated `index.json` (below) is the same data in one JSON file.

**The inGitDB CLI** (v0.71 or newer, <https://github.com/ingitdb/ingitdb-cli>):

```console
$ ingitdb validate --path .
All 16 records are valid for collection: pipes
All 1 records are valid for collection: publishers
Validated 17 records in 2 collections (2 root collections, 0 subcollections)
$ ingitdb select --path . --from pipes --where 'name==mask-email' --fields '$id,title,license'
$id,title,license
openflange/mask-email,Mask email,Apache-2.0
```

**Go, through [DALgo](https://github.com/dal-go/dalgo)** with the
`github.com/ingitdb/dalgo2ingitdb` adapter (or `dalgo2ingitdb4github` to read
straight from GitHub without a clone): open the repository directory as a
DALgo database and read the collections `pipes` and `publishers` by key. This
needs the adapter built on `ingitdb-go` v0.11 or newer, because the `pipes`
collection uses `key_encoding` and nested column shapes introduced there. A Go
example is not included in this repository and that path was not run here; the
CLI above is built on the same library and was.

**Two validation layers.** inGitDB validates every record against its
collection definition: types, required columns, enums, lengths, the shape of
`distribution` and of each `versions` item, the foreign key
`pipes.publisher → publishers`, and no undeclared column. `tools/validate.mjs`
and `tools/check-ownership.mjs` then check what a column definition cannot
say: the key equals `<publisher>/<name>`, SemVer order, safe URLs, commit
pinning, manifest integrity, ownership. CI runs both
([`validate-pr.yml`](.github/workflows/validate-pr.yml)).

Two consequences of the inGitDB layer worth knowing:

- **No undeclared columns.** inGitDB refuses a column its definition does not
  declare. The format allows `x-` extension keys, but in *this* registry an
  `x-` key is accepted only after a maintainer has declared it in
  `pipes/.collection/definition.yaml` (today: `x-openflange-unpublished`,
  which no entry currently uses).
- **Quote dates.** Write `publishedAt: "2026-12-03"`. Unquoted, inGitDB reads
  a timestamp instead of the string the column declares, and both layers
  refuse it.

The registry is also prepared for the
[OpenVaultDB Directory](https://directory.openvaultdb.com/) (`OVDB.md`,
`ovdb.yaml`, `model/`, and the SQLite export `ovdb/export/` that OpenVaultDB
Cloud serves). It is listed there as a draft; the deployment is **not live
yet** — see [docs/openvaultdb-directory.md](docs/openvaultdb-directory.md).

## The format (`openflange.org/registry/v0.1`)

The format is open: anyone may produce or consume it, and the schemas in
[`schemas/`](schemas/) describe it. An entry:

```yaml
spec: openflange.org/registry/v0.1
publisher: acme                 # GitHub login, lowercase; equals the directory
name: mask-email                # ^[a-z0-9][a-z0-9-]{0,63}$; equals the file name and the manifest `id`
title: Mask email
description: Masks the local part of an email address.
license: Apache-2.0             # SPDX expression of the PIPE (the entry itself is CC0)
keywords: [email, privacy]
languages: [starlark]           # go | r | javascript | python | starlark | sql | ...
runtimes: [starlark]            # adapters a runner needs: starlark | subprocess | node | rscript | http | go | duckdb
mediaTypes: [application/x-ndjson]
distribution:                   # where the pipe package lives
  type: git                     # git | npm | http | pypi | cran | oci
  url: https://github.com/acme/pipes
  path: mask-email
deprecated: false               # or true, or {reason: "...", replacedBy: "acme/other"}
versions:                       # ascending SemVer order, oldest first; append new versions at the end
  - version: 0.1.0              # equals the manifest `version`
    manifest: https://raw.githubusercontent.com/acme/pipes/3f2c…full 40-hex commit…/mask-email/OPENFLANGE.md
    revision: "3f2c…full 40-hex commit…"   # quote it: an all-digit SHA is a number in YAML
    integrity: sha256-<hex of the manifest file bytes>
    publishedAt: 2026-12-03
    deprecated: false           # a single version can be deprecated too
```

Distribution shapes: `git` → `url` (+ `path`, informative `ref`); `npm`, `pypi`,
`cran` → `package` (+ `path`); `http` → `url` (base URL of an HTTP Pipe Protocol
server); `oci` → `url`. Keys starting with `x-` are allowed for extensions.

A publisher file:

```yaml
spec: openflange.org/registry/v0.1
publisher: acme        # equals the file name
type: org              # user | org
owners: [alice, bob]   # GitHub logins allowed to change the pipes of acme and this record
```

For `type: user` the owners list is exactly `[<publisher>]`.

### Rules the validator enforces

| Area | Rule |
|---|---|
| Schema | entry and publisher files match `schemas/*.schema.json`; unknown keys are rejected unless prefixed `x-` |
| YAML safety | YAML 1.2 core schema; no anchors/aliases, no tags, no merge keys, no duplicate keys; ≤ 256 KiB |
| Naming | path, `publisher` and `name` agree; lowercase; unique case-insensitively; no symlinks or stray files |
| Versions | SemVer 2.0.0, unique by precedence, ascending |
| Licence | looks like an SPDX expression |
| Safe references | HTTPS only; no credentials, query strings, fragments, non-443 ports, IP literals, private/loopback/link-local or special-use hosts; no path traversal |
| Immutability | for `git`, `revision` is a full commit SHA and the `manifest` URL is pinned to it (branches, tags and short SHAs are rejected); GitHub repositories must use the matching `raw.githubusercontent.com/<owner>/<repo>/<sha>/…` URL |
| Deprecation | `false`, `true` or `{reason, replacedBy?}`; `replacedBy` is a registry id and not the entry itself |
| With `--fetch` | the manifest is downloaded with a bounded fetch and must match `integrity`, have safely parseable frontmatter whose `id`/`version` equal the entry's, and contain a visible Markdown link to `https://openflange.org/` (links in comments and code do not count) |

Published versions are meant to be immutable: fix a mistake by publishing a new
version and deprecating the old one.

## Adding, updating, deprecating and removing a pipe

Everything is a pull request against `main`; there are no separate accounts.
Your GitHub identity is your publisher identity. Details and a checklist are in
[CONTRIBUTING.md](CONTRIBUTING.md).

- **Add** — create `pipes/$records/<you>~2F<name>.yaml`. The first time, also add
  `publishers/$records/<you>.yaml`. A new namespace must equal your GitHub login, or be a
  GitHub organisation of which you are a *public* member.
- **Update** — append a new item to `versions` (and adjust metadata) in a PR
  opened by someone listed in `owners` on `main`.
- **Deprecate** — set `deprecated: {reason: "...", replacedBy: "<publisher>/<name>"}`
  on the entry or on one version. Deprecated pipes stay in the index, flagged.
- **Remove** — delete the file in a PR. The next build generates the index from
  scratch, so the pipe disappears from `index.json`, `index.ndjson`, the
  directory pages and the search index together. Removal does not un-publish
  anything from where the pipe is hosted, and lockfiles that already pin it keep
  working.

Ownership of what an entry points at is checked independently of the namespace
(see [SECURITY.md](SECURITY.md#ownership)): an npm package must declare a
`repository` owned by the publisher, an HTTP endpoint must serve
`/.well-known/openflange-publisher` containing the publisher login, and a Git
repository on GitHub must be owned by the publisher; anything that cannot be
verified by machine is flagged for maintainer review.

## Generated artifacts

`node tools/build-index.mjs` writes, into an emptied `dist/`:

- `index.json` — `{spec, generatedAt, commit, pipes: [...]}`; each pipe is its
  entry with defaults filled in, plus `id` (`<publisher>/<name>`) and `latest`
  (the version string of the highest non-deprecated stable version). Sorted by `id`.
- `index.ndjson` — the same pipe objects, one per line.
- `facets.json` — distinct languages, runtimes, licences, distribution types,
  media types, publishers and keywords with counts, for directory filters.

`commit` and `generatedAt` come from Git (the commit and its commit time), so a
given commit always produces byte-identical files. `commit` is omitted when the
index is built outside a Git checkout.

There is no search backend. Consumers read the portable index directly (the
`openflange search` CLI, DataTug) or use the static Pagefind index that the
directory site ships for in-browser search.

## Private and federated registries

No central registry is mandatory. Any Git repository, directory or static web
server that follows this format is a registry: fork or copy `schemas/` and
`tools/` (and the collection definitions, if you want the inGitDB layer), keep
your own records under `pipes/$records/` and `publishers/$records/`, run `build-index.mjs`, and
point clients at the result with `openflange --registry <url|path>` or
`OPENFLANGE_REGISTRY`. A private registry can serve `index.json` from an
internal host, and several registries can be used side by side. The safe-URL
rules above are the policy of *this public* registry; a private registry
operator may run the tooling with different expectations for internal hosts by
adapting it (not configurable in v0.1).

## Tooling

```sh
cd tools && pnpm install --frozen-lockfile --ignore-scripts
ingitdb validate --path .                    # layer 1: inGitDB (CLI v0.71+, not installed by pnpm)
node tools/validate.mjs                      # layer 2: offline checks of the whole registry
node tools/validate.mjs --fetch              # + download and verify every manifest
node tools/validate.mjs --fetch --mirror https://raw.githubusercontent.com/acme/pipes/<sha>/=/path/to/checkout
node tools/check-ownership.mjs --changed-files changed.txt --author <login> --base <base checkout> --head <pr checkout> [--fetch]
node tools/check-ownership.mjs ... --dry-run --facts facts.json   # no network, injected facts
node tools/build-index.mjs                   # dist/index.json, dist/index.ndjson, dist/facets.json
bash tools/demo-lifecycle.sh                 # add → change → remove demonstration on a temporary copy
(cd tools && pnpm test)                      # node --test
INGITDB_CLI=/path/to/ingitdb bash tools/demo-lifecycle.sh   # the same, with the real inGitDB CLI at every step
(cd tools && INGITDB_CLI=/path/to/ingitdb pnpm test)        # + tests that break one inGitDB constraint at a time
```

Dependencies are limited to `yaml` and `ajv`, pinned exactly with a committed
lockfile. The tools never execute anything from a submission. The inGitDB CLI
is a separate Go binary: download a release and verify it against the
release's `checksums.txt`; without it the inGitDB tests are reported as skipped.

## What is available and what is planned

| | Status |
|---|---|
| Registry format, schemas, validator, ownership check, index builder, tests | **Available** (run locally) |
| inGitDB database layout, collection definitions, validation with the real `ingitdb` CLI v0.71.1 | **Available** (run locally) |
| 16 entries of the `openflange` publisher | **Available** — every manifest resolves and is verified by `validate --fetch` |
| PR validation workflow (`.github/workflows/validate-pr.yml`) | Written, **never executed** on GitHub |
| OpenVaultDB publisher files (`OVDB.md`, `ovdb.yaml`, `model/`) | **Available**; pass the Directory's checker offline |
| OpenVaultDB export (`ovdb/export/`, `tools/build-ovdb-export.mjs`) | **Available**; its refresh workflow is written, **never executed** on GitHub |
| OpenVaultDB Directory listing | **Listed** (`status: draft`) — [docs/openvaultdb-directory.md](docs/openvaultdb-directory.md) |
| OpenVaultDB deployment, discovery document | **Prepared, not live** — [docs/openvaultdb-directory.md](docs/openvaultdb-directory.md) |
| `https://openflange.com/` and `https://openflange.com/index.json` | **Live** (16 pipes on 2026-12-03) — deployed from `openflange/websites` as Cloudflare Workers static assets |
| This repository's publish workflow (`.github/workflows/publish.yml`) | Written, **not configured**, disabled; it deploys nothing |
| Schemas reconciled with the canonical copies in the spec repository | **Planned** (differences are listed in the hand-off notes) |
| Private registry hosting, marketplace features | **Planned**, not designed here |
| Signed entries / provenance attestations | **Planned**, not in v0.1 |

### The `openflange` entries

The 16 records `pipes/$records/openflange~2F*.yaml` list example pipes of the
public repository `https://github.com/openflange/openflange-go`, each pinned
to commit `ce7146e85e81b5e88f1abb59bf503f511e162555` with the integrity of its
manifest. They are ordinary entries: `node tools/validate.mjs --fetch`
downloads every manifest and verifies it. The LLM examples
(`classify-feedback-llm`, `llm-summarise`, `llm-extract`, `embeddings`) ship
with a deterministic mock provider; they call no model.

They are generated, not hand-written:
`node tools/seed-from-local.mjs --published` reads the manifests from a local
checkout of that repository, downloads each manifest URL with the same bounded
fetcher the validator uses, and writes nothing unless every URL resolves and
matches the local bytes.

The `x-openflange-unpublished` marker still exists for bootstrapping an entry
whose repository is not public yet (the script's default mode writes it). It is
accepted only for ids listed in `tools/unpublished-allowlist.json`, which is
**empty**, so no entry can use it to skip verification.

## Publishing (this repository's workflow is not configured)

On every push to `main`, `.github/workflows/publish.yml` is designed to rebuild
the index, build the `openflange.com` directory from `openflange/websites` with
`REGISTRY_INDEX` pointing at that index, add `index.json`/`index.ndjson`/
`facets.json` to the site output, and deploy that single artifact to the
Cloudflare Pages project `openflange-com`. The deploy job is gated by the
GitHub environment `openflange-com-production`, which must be created with
required reviewers and hold the `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` secrets. None of this exists yet, and the workflow is
disabled: it has deployed nothing. The site that is live at
`https://openflange.com/` (with `index.json`) is deployed from
`openflange/websites` as Cloudflare Workers static assets, so the index there
changes only when that repository deploys.

## Licences

Registry metadata, the inGitDB collection definitions and the ModelSpec model
(`model/`): CC0-1.0. Tooling, schemas and workflows: Apache-2.0
(`tools/LICENSE`). Documentation: CC BY 4.0. CC0 does **not** extend to the
third-party manifests, documentation or code that entries point to. See
[LICENSING.md](LICENSING.md). Trademark clearance for the OpenFlange name is not assumed.
