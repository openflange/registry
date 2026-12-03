# The registry in the OpenVaultDB Directory

Goal: the OpenFlange registry is listed at <https://directory.openvaultdb.com/>
as an OpenVaultDB (OVDB) database, with the canonical identity
`https://openflange.com/ovdb/dbs/registry`.

**Status on 2026-12-03: listed as a draft, not served yet.** The page is live at
<https://directory.openvaultdb.com/ovdb/openflange.com/ovdb/dbs/registry/>. The registration
landed as [openvaultdb/directory#55](https://github.com/openvaultdb/directory/pull/55)
(merge commit `0a02897`).
The deployment is prepared as pull request
[openvaultdb/cloud#83](https://github.com/openvaultdb/cloud/pull/83), which
cannot pass its checks until the export commit of this repository is on
GitHub, and which needs a production deploy after it is merged. Until then
`https://cloud.openvaultdb.com/ovdb/dbs/openflange-registry` answers 404, and
the discovery document must not be published.

| # | Step | Where | Status |
|---|---|---|---|
| 0 | Registry is a valid inGitDB database | this repository | **Done** |
| 1 | Publisher files `OVDB.md`, `ovdb.yaml`, ModelSpec model | this repository | **Done** |
| 2 | SQLite export for OpenVaultDB Cloud (`ovdb/export/`) | this repository | **Done** in commit `db8e0a4`; must be pushed to `main` |
| 3 | Registration | `openvaultdb/directory` | **Done** — #55 merged, `status: draft`, pinned to `1a0dd28` — see [(c)](#c-registration) |
| 4 | Provider entry | `openvaultdb/cloud` | **Pull request #83**, red until step 2 is pushed — see [(b)](#b-deployment) |
| 5 | Production deploy of OpenVaultDB Cloud | `openvaultdb/cloud` | **To do** after 4 is merged — see [(b)](#b-deployment) |
| 6 | Discovery document on `openflange.com` | `openflange/websites` | **To do, only after 5** — [exact content](#a-discovery-document-on-openflangecom) |
| 7 | Move the Directory pin to a commit with `engine: sqlite`, then `status: published` | `openvaultdb/directory` | **To do** after 2 (pin) and after 5 and 6 (`published`) |
| 8 | MeaningGraph annotation | this repository + `meaninggraph/registry` | **Not started**, optional — [details](#d-what-the-registry-does-not-satisfy-yet) |

## What is in this repository

| File | Purpose |
|---|---|
| `.ingitdb/root-collections.yaml`, `pipes/.collection/definition.yaml`, `publishers/.collection/definition.yaml` | The inGitDB database: two root collections and their column constraints |
| `OVDB.md` | Publisher marker: `ovdb: 1`, `publish: [./ovdb.yaml]` |
| `ovdb.yaml` | Publisher manifest, `format: ovdb-manifest/draft-2`, `id: openflange-registry` |
| `model/openflange-registry.modelspec.json`, `.modelspec.hcl` | ModelSpec `1.0-draft-2` model: records `Pipe`, `Publisher`; components `Distribution`, `Unpublished`; enums `PublisherType`, `DistributionType` |
| `ovdb/export/` | The SQLite export OpenVaultDB Cloud serves, with its provider documents. Generated: never edit it by hand |
| `tools/build-ovdb-export.mjs`, `tools/lib/ovdb-export.mjs` | Build or check (`--check`) the export |
| `.github/workflows/ovdb-export.yml` | Rebuilds and commits the export when the records on `main` change. Written, **never executed** on GitHub |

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
  `engine: sqlite` — OpenVaultDB Cloud serves a SQLite export of the two
  collections, see [(b)](#b-deployment). The database itself stays inGitDB.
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
- `apiUrl` and the capabilities describe the deployment in (b). **Do not
  publish the document before that deployment answers**: a discovery document
  that points at an API that does not answer is a false claim. The test is
  `curl -fsS https://cloud.openvaultdb.com/v1/databases/openflange-registry`
  returning 200 with `"id":"openflange-registry"`. Only then set
  `PUBLISH_OVDB_DISCOVERY=1` for the `openflange.com` build.
- The canonical URL itself, `https://openflange.com/ovdb/dbs/registry`, should
  answer for people who open it: either a page about the database or a
  redirect to `deployment.url`. `chinookdb.com` does this with a small Worker
  that redirects `/ovdb` and `/ovdb/*`. This is recommended, not checked by
  the Directory.

## (b) Deployment

OpenVaultDB Cloud (`openvaultdb/cloud`, the service behind
`cloud.openvaultdb.com`) mounts only pinned, checksummed artifacts that are
baked into its image; the running service fetches nothing. So it serves a
**SQLite export** of this database, pinned to a commit of this repository.

Why not a live inGitDB mount from GitHub (the first plan): the service has no
such provider kind and does no network fetch at run time; its one inGitDB
provider is specific to another dataset; and it pins `ingitdb-go` v0.9.0,
which cannot read this database (`key_encoding: tilde-v1` and nested columns
need v0.11.0).

**The export** (`ovdb/export/`, written by `node tools/build-ovdb-export.mjs`):

| File | Content |
|---|---|
| `openflange-registry.sqlite` | Tables `publishers` and `pipes`; a list or an object is JSON text |
| `manifest.json`, `contract.json`, `checksums.json` | Provider documents the Cloud verifies against the SQLite file |
| `ovdb-database.json` | The database descriptor: canonical `id`, the Cloud as server, API URL, licence, provenance |

- `pipes` has the primary key `(publisher, name)`. The record key
  `<publisher>/<name>` has a slash, which an OpenVaultDB record URL cannot
  carry (the gateway refuses `%2F`); it is kept as the unique column `key`.
- The export records the last commit that changed `.ingitdb/`, `pipes/` or
  `publishers/` as its provenance.
- An up-to-date export is never rewritten: SQLite file bytes differ between
  SQLite versions. `--check` compares rows and documents. The tooling's test
  suite runs it on this repository; pull-request validation does not, because
  a contributor cannot change `ovdb/` (it is maintainer-only). After a merge
  that changes records the export is stale until the workflow below, or a
  maintainer, rebuilds it.

**In `openvaultdb/cloud`** (pull request #83): one `providers.json` entry with
this repository, a commit and the sha256 of each file; a rule that a provider
without its own OVDB server names the Cloud as its server; `openflange.com` as
an allowed browser origin. The registry is served on `cloud.openvaultdb.com`
only, not on `ovdb.demodb.dev`.

**Production deploy.** Merging #83 does not deploy. A maintainer of
`openvaultdb/cloud` runs the workflow "Deploy OVDB Go gateway" with the id of
the successful "Cloud Go CI" run of the merge commit on `main`:

```sh
gh workflow run deploy-chinook-cloudrun.yml -R openvaultdb/cloud -f ci_run_id=<run id> -f phase=mapped
```

It uses that repository's existing Google Cloud identity; no new secret. It
was not run from here: the last deploy was on 2026-10-23, `main` has moved 21
commits since, and that deploy would ship all of them.

These must answer before the listing is marked `published`:

```sh
curl -fsS https://cloud.openvaultdb.com/v1/databases/openflange-registry
curl -fsS -o /dev/null -w '%{http_code}\n' https://cloud.openvaultdb.com/ovdb/dbs/openflange-registry
curl -fsS -o /dev/null -w '%{http_code}\n' https://cloud.openvaultdb.com/ovdb/dbs/openflange-registry/collections/pipes
curl -fsS -G https://cloud.openvaultdb.com/v1/databases/openflange-registry/tugql \
  --data-urlencode $'q=from: {name: pipes}\nwhere: {op: ==, left: {field: name}, right: {value: mask-email}}\nlimit: 1'
```

On 2026-12-03 the first of them returned 404.

### Updating the served copy

The served copy lags `main` until it is re-pinned. After a merge that changes
records:

1. `.github/workflows/ovdb-export.yml` rebuilds `ovdb/export/` and commits it
   to `main` (no secret; the job token). It has never run on GitHub. By hand:
   `node tools/build-ovdb-export.mjs`, then commit `ovdb/export/`.
2. In `openvaultdb/cloud`, set the provider's `revision` to that commit and
   replace the six file pins in `server/providers.json` (sha256 of each file at
   that commit; `bytes` for the SQLite file) and the entry in
   `measuredProviders` (`server/limits_test.go`). Merge, then deploy as above.
3. In `openvaultdb/directory`, set `commit:` in
   `databases/$records/openflange-registry.yaml` to the same commit, run
   `npm run index`, and merge.

Steps 2 and 3 are pull requests in other repositories. Automating them from
this repository would need a token that can open pull requests there (a
fine-grained token or a GitHub App with `contents` and `pull requests` write on
`openvaultdb/cloud` and `openvaultdb/directory`). No such secret exists and
none was added.

`publish.yml` (the `openflange.com` site build) stays disabled. It needs the
`CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` environment secrets and is
unrelated to the OpenVaultDB listing.

## (c) Registration

Pull request [openvaultdb/directory#55](https://github.com/openvaultdb/directory/pull/55)
(merged) added `databases/$records/openflange-registry.yaml`:

```yaml
format: ovdb-directory/draft-1
title: OpenFlange registry
status: draft
url: https://openflange.com/ovdb/dbs/registry
repository: https://github.com/openflange/registry
commit: 1a0dd2891dea0995407fc9110f22fcc26ac4058f
manifest: ovdb.yaml
maintainers: [trakhimenok]
```

(with a `description`). The page is
`https://directory.openvaultdb.com/ovdb/openflange.com/ovdb/dbs/registry/`.

- The pin `1a0dd28` is the last commit that was on GitHub when the pull request
  was merged. Its `ovdb.yaml` still says `engine: ingitdb`, so the page says so
  until the pin moves to a commit that has the export (step 7).
- The page links the deployment URL, which answers 404 until step 5.
- `status: draft` stays until the deployment and the discovery document
  answer. Then change it to `published` in a pull request there.
- `maintainers: [trakhimenok]` mirrors `tools/maintainers.json`.
- No `meaning_graph` line: the manifest has no `meaning`.

To change the record, in a checkout of `openvaultdb/directory` (Node 24):

```sh
ingitdb validate --path .
npm ci && npm run index            # regenerates index.json; commit it
npm run check && npm test
```

## (d) What the registry does not satisfy yet

| Directory expectation | Status |
|---|---|
| Static checks of record, `OVDB.md`, manifest, model, recordsets | Satisfied (checker run offline: 0 problems, 0 warnings) |
| Pinned commit is on the default branch of the public repository | Satisfied (`1a0dd28`) |
| Deployment at `deployment.url` answers | **No** (404 on 2026-12-03); needs steps 4 and 5 |
| Discovery document on the canonical origin | **No.** 404 on 2026-12-03; publish it only after step 5 |
| Canonical `url` answers | **No.** `openflange.com` is live, but `/ovdb/dbs/registry` returned 404 on 2026-12-03 |
| MeaningGraph annotation (`meaning:` in the manifest, `meaning_graph:` in the record) | **Not provided.** It needs a meaning file in this repository and a graph registered in `meaninggraph/registry`. The Directory accepts a model-only listing; the consequence is that no field of the registry is linked to a concept, so the registry does not appear in concept-based navigation between the Directory and meaninggraph.io |
| ModelSpec registry address (`model.address`) | Not registered; optional |
| `ovdb publisher check` (released CLI) | Refuses draft-2 manifests today, by the Directory's own account; not run here (the `ovdb` CLI is not installed in this environment) |
| Generic `x-` extension columns | inGitDB refuses undeclared columns, so each `x-` key must be declared in the collection definition and mapped in `ovdb.yaml` before use |

## Verification

Run locally on 2026-12-03; none of it contacts the live deployment.

```sh
ingitdb validate --path .                             # 17 records valid in 2 collections
(cd tools && INGITDB_CLI=/path/to/ingitdb pnpm test)  # 178 tests pass
node tools/build-ovdb-export.mjs --check              # ovdb/export is up to date (16 pipes, 1 publisher)
```

- The Directory's own checks on the registration record (`ingitdb validate`,
  `npm run check`: "ok: 7 databases checked") passed in a checkout of
  `openvaultdb/directory` with the record added, and its site generator built
  the registry page from the new index.
- OpenVaultDB Cloud, built from pull request #83 with only this provider and
  the export read from a local checkout: `prepare_providers.py` accepted the
  export, and the server answered 200 for the database page, the API
  descriptor, a TugQL query on `pipes`, a record read and both collection
  pages. This is a local run of the server, not the deployment.
