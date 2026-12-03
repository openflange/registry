# OpenFlange registry

A public, Git-backed directory of [OpenFlange](https://openflange.org/) pipes.

**This repository is the database.** There is no registry server, no user
accounts and no upload API: a pipe is listed by a small YAML file, changed by
pull request, validated by CI, and published as static files generated from
`main`. Entries *reference* a pipe's manifest and immutable artifacts where the
publisher already hosts them; nothing is copied here.

> **Status — v0.1, experimental, pre-publication.** Nothing has been pushed to
> GitHub yet: the `openflange` organisation, `https://openflange.com/` and the
> repositories the seed entries point at do not exist publicly. See
> [What is available and what is planned](#what-is-available-and-what-is-planned).

## Layout

```
pipes/<publisher>/<name>.yaml   one file per pipe (the registry entry)
publishers/<publisher>.yaml     who may change that namespace
schemas/                        JSON Schemas (2020-12) for entries, publishers, the index
tools/                          validator, ownership check, index builder (Node 22, no build step)
.github/workflows/              PR validation and the publish pipeline
dist/                           generated index (not committed)
```

`<publisher>` is a GitHub user or organisation login in lowercase. The registry
id of a pipe is `<publisher>/<name>`, e.g. `openflange/mask-email`.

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
owners: [alice, bob]   # GitHub logins allowed to change pipes/acme/** and this file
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

- **Add** — create `pipes/<you>/<name>.yaml`. The first time, also add
  `publishers/<you>.yaml`. A new namespace must equal your GitHub login, or be a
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
`tools/`, keep your own `pipes/` and `publishers/`, run `build-index.mjs`, and
point clients at the result with `openflange --registry <url|path>` or
`OPENFLANGE_REGISTRY`. A private registry can serve `index.json` from an
internal host, and several registries can be used side by side. The safe-URL
rules above are the policy of *this public* registry; a private registry
operator may run the tooling with different expectations for internal hosts by
adapting it (not configurable in v0.1).

## Tooling

```sh
cd tools && pnpm install --frozen-lockfile --ignore-scripts
node tools/validate.mjs                      # offline checks of the whole registry
node tools/validate.mjs --fetch              # + download and verify every manifest
node tools/validate.mjs --fetch --mirror https://raw.githubusercontent.com/acme/pipes/<sha>/=/path/to/checkout
node tools/check-ownership.mjs --changed-files changed.txt --author <login> --base <base checkout> --head <pr checkout> [--fetch]
node tools/check-ownership.mjs ... --dry-run --facts facts.json   # no network, injected facts
node tools/build-index.mjs                   # dist/index.json, dist/index.ndjson, dist/facets.json
bash tools/demo-lifecycle.sh                 # add → change → remove demonstration on a temporary copy
(cd tools && pnpm test)                      # node --test
```

Dependencies are limited to `yaml` and `ajv`, pinned exactly with a committed
lockfile. The tools never execute anything from a submission.

## What is available and what is planned

| | Status |
|---|---|
| Registry format, schemas, validator, ownership check, index builder, tests | **Available** (run locally) |
| Seed entries under `pipes/openflange/` | **Placeholders / not resolvable yet** — see below |
| PR validation workflow (`.github/workflows/validate-pr.yml`) | Written, **never executed** (no GitHub repository yet) |
| Publish workflow, Cloudflare Pages deployment, `https://openflange.com/index.json` | Written, **not configured, not live** |
| Schemas reconciled with the canonical copies in the spec repository | **Planned** (differences are listed in the hand-off notes) |
| Private registry hosting, marketplace features | **Planned**, not designed here |
| Signed entries / provenance attestations | **Planned**, not in v0.1 |

### Seed entries are not resolvable yet

The entries under `pipes/openflange/` describe example pipes of the planned
repository `https://github.com/openflange/openflange-go`. **That repository is
not published**, so their `manifest` URLs do not resolve, and they become
resolvable only once the repositories are published. Each seed entry carries an
`x-openflange-unpublished` marker and a comment header saying whether its
`revision`/`integrity` are real local values or all-zero placeholders.
`tools/seed-from-local.mjs` regenerates them from a local checkout; the marker
is accepted only for the ids listed in `tools/unpublished-allowlist.json`, so
ordinary submissions cannot use it to skip verification. When the repository is
published: regenerate the seeds with real commit SHAs, remove the marker and
empty the allow-list.

## Publishing (not yet configured)

On every push to `main`, `.github/workflows/publish.yml` is designed to rebuild
the index, build the `openflange.com` directory from `openflange/websites` with
`REGISTRY_INDEX` pointing at that index, add `index.json`/`index.ndjson`/
`facets.json` to the site output, and deploy that single artifact to the
Cloudflare Pages project `openflange-com`. The deploy job is gated by the
GitHub environment `openflange-com-production`, which must be created with
required reviewers and hold the `CLOUDFLARE_API_TOKEN` and
`CLOUDFLARE_ACCOUNT_ID` secrets. None of this exists yet; nothing has been
deployed.

## Licences

Registry metadata: CC0-1.0. Tooling, schemas and workflows: Apache-2.0
(`tools/LICENSE`). Documentation: CC BY 4.0. CC0 does **not** extend to the
third-party manifests, documentation or code that entries point to. See
[LICENSE](LICENSE). Trademark clearance for the OpenFlange name is not assumed.
