# Contributing to the OpenFlange registry

You contribute by pull request. There are no registry accounts: the GitHub
login that opens the pull request is the identity that is checked.

By contributing an entry you release that **metadata** under CC0-1.0 (see
[LICENSING.md](LICENSING.md) and the legal code in [LICENSE](LICENSE)). Your pipe, its manifest, documentation and code keep their
own licence and stay where you host them.

## Before you start

Your pipe needs an `OPENFLANGE.md` manifest that is reachable at an **immutable
HTTPS URL** and whose Markdown body contains a visible link to
`https://openflange.org/`, for example:

```markdown
This is an [OpenFlange](https://openflange.org/) pipe.
```

For a pipe in a GitHub repository the immutable URL is the raw URL at a full
commit SHA:
`https://raw.githubusercontent.com/<owner>/<repo>/<40-hex commit>/<path>/OPENFLANGE.md`.
Branch names, tags and abbreviated SHAs are rejected because they can move.

Compute the integrity of exactly the bytes served at that URL:

```sh
printf 'sha256-%s\n' "$(sha256sum path/to/OPENFLANGE.md | cut -d' ' -f1)"
```

## Add a pipe

1. If your namespace is new, add `publishers/$records/<publisher>.yaml`:

   ```yaml
   spec: openflange.org/registry/v0.1
   publisher: <your GitHub login or organisation, lowercase>
   type: user            # or: org
   owners: [<login>]     # for type user: exactly yourself
   ```

   A new namespace is accepted when it equals your own login, or when it is a
   GitHub organisation and you are a **public** member of it (set this under the
   organisation's *People* tab) and you list yourself in `owners`.

2. Add `pipes/$records/<publisher>~2F<name>.yaml` — the record key is
   `<publisher>/<name>` and `~2F` is how inGitDB writes the slash in a file
   name (see the annotated example in the
   [README](README.md#the-format-openflangeorgregistryv01)). `name` must equal
   the manifest `id`; each `versions[].version` must equal the manifest
   `version` at that URL. Quote dates (`publishedAt: "2026-12-03"`) and use
   only the columns the format defines: inGitDB refuses undeclared columns.

3. Validate locally (Node 22, pnpm):

   ```sh
   cd tools && pnpm install --frozen-lockfile --ignore-scripts && cd ..
   ingitdb validate --path .          # optional locally, always run by CI (inGitDB CLI v0.71+)
   node tools/validate.mjs            # offline rules
   node tools/validate.mjs --fetch    # also downloads and verifies your manifest
   ```

   To verify before you have pushed the commit, map the URL prefix to your
   local checkout: `--mirror https://raw.githubusercontent.com/<owner>/<repo>/<sha>/=/path/to/checkout`.

4. Open the pull request. Keep it to your own namespace; a pull request that
   also touches someone else's namespace is rejected as a whole.

## Update a pipe

Append the new version at the **end** of `versions` (ascending SemVer order)
and update the descriptive fields if they changed. Do not rewrite a published
version's `manifest`, `revision` or `integrity`: publish a new version instead
and, if needed, deprecate the old one.

## Deprecate

Whole pipe:

```yaml
deprecated:
  reason: Superseded by a faster implementation.
  replacedBy: acme/mask-email-v2     # optional registry id
```

One version: the same object (or `true`) under that `versions[]` item. `latest`
in the index skips deprecated versions while a non-deprecated one exists.

## Remove

Delete `pipes/$records/<publisher>~2F<name>.yaml` in a pull request (and
`publishers/$records/<publisher>.yaml` if it was your last pipe and you want to release
the namespace). The pipe disappears from all generated artifacts at the next
build. Prefer deprecation when other people may depend on the pipe.

## Changing owners

An existing owner adds or removes logins in `publishers/$records/<publisher>.yaml`.
Ownership is always evaluated against the file **on `main`**, so a pull request
cannot grant its own author access.

## External ownership

Besides the namespace, CI checks that you control what the entry points at:

| Distribution | Check |
|---|---|
| `git` on github.com | the repository owner equals the publisher; otherwise a maintainer reviews |
| `npm` | the package's `repository` field (latest version) points at a GitHub repository owned by the publisher |
| `http` | `https://<host>/.well-known/openflange-publisher` is a text file containing the publisher login on a line of its own |
| `pypi`, `cran`, `oci`, other Git hosts | cannot be verified automatically in v0.1: a maintainer reviews |

## What CI does with your pull request

It validates the records with inGitDB against the collection definitions on
`main`, parses your YAML and, for the entries you changed, downloads the manifest
with a small bounded HTTPS request. It never installs, builds or runs your
pipe. See [SECURITY.md](SECURITY.md).

## Changing tooling, schemas, collection definitions or workflows

Changes under `tools/`, `schemas/`, `.github/`, `.ingitdb/`,
`pipes/.collection/`, `publishers/.collection/`, `model/`, and to `OVDB.md` or
`ovdb.yaml` are judged by the tooling on
`main`, not by the version in the pull request, and are flagged for maintainer
review. Run `pnpm test` in `tools/` and add tests for behaviour you change.
A new column must be added in three places that a test keeps in step: the
collection definition, the JSON Schema and the ModelSpec model. Format changes must be coordinated with the OpenFlange specification, which
owns the canonical schemas.

## Conduct and disputes

Namespace disputes (for example a login that changed hands) and takedown
requests are handled by the maintainers through issues in this repository. A
governance process for this is planned, not yet written.
