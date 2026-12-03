# The registry in the OpenVaultDB Directory

Goal: the OpenFlange registry is listed at <https://directory.openvaultdb.com/>
as an OpenVaultDB (OVDB) database, with the canonical identity
`https://openflange.com/ovdb/dbs/registry`.

**Status: prepared, not listed, not served.** Everything that can be done
inside this repository is done and checked. The live listing needs four
actions in other repositories, described below with their exact content.
Nothing in this document has been deployed, and no pull request has been
opened anywhere.

| # | Step | Where | Status |
|---|---|---|---|
| 0 | Registry is a valid inGitDB database | this repository | **Done** — `ingitdb validate` v0.71.1 passes |
| 1 | Publisher files `OVDB.md`, `ovdb.yaml`, ModelSpec model | this repository | **Done** — the Directory's checker reports 0 problems, 0 warnings (run offline, see [Verification](#verification)) |
| 2 | Those files are on the default branch of the public repository | `openflange/registry` | **Done** — pushed by the orchestrator (not re-checked from here) |
| 3 | Discovery document on `openflange.com` | `openflange/websites` | **To do** — [exact content](#a-discovery-document-on-openflangecom) |
| 4 | A deployment serves the database | `openvaultdb/cloud` (and its dependencies) | **To do, blocked** on a library upgrade — [details](#b-deployment) |
| 5 | Registration pull request | `openvaultdb/directory` | **To do**, after 2 (and, for `status: published`, after 3 and 4) — [exact record](#c-registration-pull-request) |
| 6 | MeaningGraph annotation | this repository + `meaninggraph/registry` | **Not started**, optional — [details](#d-what-the-registry-does-not-satisfy-yet) |

## What is in this repository

| File | Purpose |
|---|---|
| `.ingitdb/root-collections.yaml`, `pipes/.collection/definition.yaml`, `publishers/.collection/definition.yaml` | The inGitDB database: two root collections and their column constraints |
| `OVDB.md` | Publisher marker: `ovdb: 1`, `publish: [./ovdb.yaml]` |
| `ovdb.yaml` | Publisher manifest, `format: ovdb-manifest/draft-2`, `id: openflange-registry` |
| `model/openflange-registry.modelspec.json`, `.modelspec.hcl` | ModelSpec `1.0-draft-2` model: records `Pipe`, `Publisher`; components `Distribution`, `Unpublished`; enums `PublisherType`, `DistributionType` |

Choices made in the manifest, and why:

- **`format: ovdb-manifest/draft-2`**, the newest the Directory reads. It is
  needed: the column `x-openflange-unpublished` is not an identifier, and only
  draft-2 can map a column to a model field (`unpublished`). Caveat: the
  Directory's README says no released `ovdb` CLI reads draft-2 yet, so
  `ovdb publisher check` (v0.43.0) refuses this manifest; the Directory's own
  checker accepts it.
- **`url: https://openflange.com/ovdb/dbs/registry`** — canonical identity, on
  an origin OpenFlange controls, with the `ovdb` path segment the Directory
  requires. It does not change if the deployment moves.
- **`deployment.url: https://cloud.openvaultdb.com/ovdb/dbs/openflange-registry`**,
  `engine: ingitdb` — a *proposal*; nothing serves it. If the deployment ends
  up elsewhere (or as a SQLite export, see below), change `deployment` and
  the discovery document together before registering.
- **No `model.address`** — the model is not registered in the ModelSpec
  registry; the Directory then reads the model files of this repository only.
- **No `meaning`** — the model is not annotated (a model-only listing).
- **Licences** — `data: CC0-1.0`, `model: CC0-1.0` (see `LICENSE`).
- Lists (`keywords`, `versions`, `owners`, …) are `json` in the model because
  ModelSpec has no list type; their exact shape is in the collection
  definitions and the JSON Schemas.

## (a) Discovery document on openflange.com

Owner: the web engineer (`openflange/websites`, site `openflange.com`).

- **URL:** `https://openflange.com/.well-known/openvaultdb` (exactly this path,
  no extension, no redirect).
- **Method / status:** `GET` → `200`.
- **Headers:**
  - `Content-Type: application/json; charset=utf-8`
  - `Access-Control-Allow-Origin: *`
  - `Cache-Control: public, max-age=300`
- **Body:**

```json
{
  "name": "OpenFlange OVDB discovery",
  "protocol": "openvaultdb/0.1",
  "authEnabled": false,
  "databases": [
    {
      "id": "openflange-registry",
      "url": "https://openflange.com/ovdb/dbs/registry",
      "apiUrl": "https://cloud.openvaultdb.com/v1/databases/openflange-registry",
      "capabilities": { "read": true, "query": true, "write": false }
    }
  ]
}
```

On Cloudflare Pages the file has no extension, so its content type must be set
explicitly; this is what `chinookdb.com` does in `public/_headers`:

```
/.well-known/openvaultdb
  Content-Type: application/json; charset=utf-8
  Access-Control-Allow-Origin: *
  Cache-Control: public, max-age=300
```

Notes:

- The shape follows the document `chinookdb.com` serves for the same purpose
  and the discovery section of `openvaultdb-go/docs/api.md`. The Directory
  does not fetch this document; OVDB clients do, to confirm that the origin of
  the canonical `url` really lists it. `databases[0].url` must equal the
  manifest's `url` byte for byte.
- `apiUrl` and the capabilities describe the planned deployment in (b). **Do
  not publish the document before that deployment exists**, or publish it and
  the deployment together: a discovery document that points at an API that
  does not answer is a false claim.
- The canonical URL itself, `https://openflange.com/ovdb/dbs/registry`, should
  answer for people who open it: either a page about the database or a
  redirect to `deployment.url`. `chinookdb.com` does this with a small Worker
  that redirects `/ovdb` and `/ovdb/*`. This is recommended, not checked by
  the Directory.

## (b) Deployment

Owner: the maintainers of `openvaultdb/cloud` (the service behind
`cloud.openvaultdb.com`). Nothing here has been configured.

What exists there today, as read from that repository: the Go service mounts
the providers listed in `server/providers.json` (version 2). Every provider is
a **pinned SQLite export**: repository, commit, provider manifest, contract,
checksums and a SQLite artifact, each with a sha256. Public routes are
read-only. No provider is an inGitDB repository mounted from GitHub.

Two ways to serve the registry; the first is the one the manifest declares.

**Option 1 — mount the repository as inGitDB from GitHub (`engine: ingitdb`).**
`openvaultdb-go` supports this storage form (its README, "storage"):

```yaml
database: {id: openflange-registry, schema_mode: strict}
storage:
  engine: ingitdb
  ingitdb:
    github: {owner: openflange, repo: registry, ref: main, token_env: OVDB_GITHUB_TOKEN}
schemas:
  collections:
    pipes: {}        # fields as in pipes/.collection/definition.yaml
    publishers: {}   # fields as in publishers/.collection/definition.yaml
```

Required before this can work:

1. **Library upgrade (blocker).** This database uses two inGitDB features that
   arrived in `ingitdb-go` v0.11.0: `key_encoding: tilde-v1` (the pipe key
   `<publisher>/<name>`) and nested column shapes (`columns`/`items`).
   `openvaultdb/cloud/server/go.mod` currently pins `ingitdb-go/ingitdb`
   v0.9.0, `dalgo2ingitdb` v0.7.3 and `dalgo2ingitdb4github` v0.2.3. Those,
   and the same pins in `openvaultdb-go` and `ovdb`, must move to releases
   built on `ingitdb-go` ≥ 0.11.0. Whether such releases of the two adapters
   exist was not checked here.
2. **A provider kind for it.** `providers.json` and `prepare_providers.py`
   only know pinned SQLite exports. A pull request to `openvaultdb/cloud`
   must add a way to mount a GitHub-backed inGitDB database, read-only, and
   decide whether it follows `main` or a pinned commit (a pinned commit matches
   that repository's existing practice).
3. **Record keys in routes.** A pipe key contains a slash. Record URLs must
   carry it percent-encoded (`openflange%2Fmask-email`); this has to be tested
   in the server.
4. A read-only GitHub token for the service (`OVDB_GITHUB_TOKEN`) if anonymous
   rate limits are not enough. It belongs in that service's secret store,
   never in this repository.

**Option 2 — publish a pinned SQLite export (`engine: sqlite`).** Fits the
existing provider mechanism with no server change: a build step in this
repository would write a SQLite file with tables `pipes` and `publishers`
(lists as JSON text), commit or release it with checksums, and
`openvaultdb/cloud` would add one `providers.json` entry. Cost: the served
copy is a derived artifact that lags `main` until re-pinned, and `ovdb.yaml`
must then say `engine: sqlite`. **Not built.** It is the fallback if option 1
is not wanted.

Either way, the deployment must make these answer before the listing is marked
`published`:

- `https://cloud.openvaultdb.com/ovdb/dbs/openflange-registry` (database page)
- `https://cloud.openvaultdb.com/ovdb/dbs/openflange-registry/collections/pipes`
  and `…/collections/publishers` (the `recordset_page` template)
- `https://cloud.openvaultdb.com/v1/databases/openflange-registry` (API)

## (c) Registration pull request

Owner: a maintainer with write access to a fork of `openvaultdb/directory`.
**Not opened.** Precondition: the pinned commit must be
in the history of the default branch of `https://github.com/openflange/registry`).

Add this file, replacing `<COMMIT>` with the full 40-hex SHA of a commit on
`main` of `openflange/registry` that contains `OVDB.md`, `ovdb.yaml` and
`model/`:

`databases/$records/openflange-registry.yaml`

```yaml
format: ovdb-directory/draft-1
title: OpenFlange registry
description: >-
  The public registry of OpenFlange pipes: one record per pipe (publisher,
  name, licence, distribution, and a version history pinned to commits with
  manifest integrity hashes) and one record per publisher namespace. Metadata
  only; the registry never hosts or runs pipe code.
status: draft
url: https://openflange.com/ovdb/dbs/registry
repository: https://github.com/openflange/registry
commit: <COMMIT>
manifest: ovdb.yaml
maintainers: [trakhimenok]
```

- The file name (`openflange-registry`) must equal `id` in `ovdb.yaml`.
- `status: draft` is the honest value while the deployment and the discovery
  document are not live. Change it to `published` in a later pull request,
  once (a) and (b) answer.
- `maintainers: [trakhimenok]` is provisional (it mirrors
  `tools/maintainers.json`). That maintainer record already exists in the
  Directory, so no maintainer file is added. For a maintainer who is new
  there, add `maintainers/$records/<github-handle>.yaml` containing one line,
  `name: <Full Name>`.
- No `meaning_graph` line: the manifest has no `meaning`.

Then, in the Directory checkout (Node 24, as its `package.json` requires):

```sh
ingitdb validate --path .          # the Directory is an inGitDB database too
npm ci && npm run index            # regenerates index.json; commit it
npm run check
```

and commit the record together with the regenerated `index.json`.

## (d) What the registry does not satisfy yet

| Directory expectation | Status |
|---|---|
| Static checks of record, `OVDB.md`, manifest, model, recordsets | Satisfied (checker run offline: 0 problems, 0 warnings) |
| Pinned commit is on the default branch of the public repository | Satisfied once `<COMMIT>` names a pushed commit of `main` that contains the publisher files |
| Deployment at `deployment.url` answers | **No.** Nothing is deployed; blocked as described in (b) |
| Discovery document on the canonical origin | **No.** `openflange.com` is not live |
| Canonical `url` answers | **No.** Same reason |
| MeaningGraph annotation (`meaning:` in the manifest, `meaning_graph:` in the record) | **Not provided.** It needs a meaning file in this repository and a graph registered in `meaninggraph/registry`. The Directory accepts a model-only listing; the consequence is that no field of the registry is linked to a concept, so the registry does not appear in concept-based navigation between the Directory and meaninggraph.io |
| ModelSpec registry address (`model.address`) | Not registered; optional |
| `ovdb publisher check` (released CLI) | Refuses draft-2 manifests today, by the Directory's own account; not run here (the `ovdb` CLI is not installed in this environment) |
| Generic `x-` extension columns | inGitDB refuses undeclared columns, so each `x-` key must be declared in the collection definition and mapped in `ovdb.yaml` before use |

## Verification

All of this was run locally; none of it contacts a deployment.

```sh
# 1. inGitDB (CLI v0.71.1, release checksum verified)
ingitdb validate --path .

# 2. Registry tooling, including tests that keep ovdb.yaml, the model, the
#    collection definitions and the JSON Schemas in step
(cd tools && INGITDB_CLI=/path/to/ingitdb pnpm test)
```

3. The Directory's own checker. A harness outside both repositories imports
   an unmodified copy of `openvaultdb/directory/scripts/lib/` (commit
   `70eb60d`), builds a temporary Directory containing its collection
   definitions, its maintainers and the single record above with `<COMMIT>`
   set to this repository's local `HEAD`, maps
   `https://github.com/openflange/registry` to the local clone, and runs
   `buildIndex` then `checkDirectory`. Result: `1 database record(s),
   0 problem(s), 0 warning(s)`; `ingitdb validate` on that temporary Directory
   also passes.

Limits of that run: it used Node 22 (the Directory asks for Node 24) with this
repository's `yaml`/`ajv` versions rather than the Directory's lockfile; the
Directory's `sources` records were left out because they need network
registries; and the default-branch test was made against the local clone, not
GitHub. It proves the files are acceptable, not that the registration pull
request will pass CI unchanged.
