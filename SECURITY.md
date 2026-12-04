# Security model of the OpenFlange registry

Status: v0.1, experimental. The workflows described here are written; whether
GitHub has run them since the repository was pushed has not been verified from
here, and the publish pipeline is not configured. Items that still have
to be done before going live are listed under
[Before enabling](#before-enabling-the-workflows).

## What we protect

1. **The index and the directory site** — what users and tools read to decide
   which code to fetch. A wrong entry can send people to malicious code.
2. **Namespaces** — `acme/…` must only ever be changed by Acme.
3. **CI credentials** — the Cloudflare deployment token; the repository token.
4. **CI itself and the networks it can reach** — runners must not be usable as
   a proxy into private networks or cloud metadata services (SSRF), or to run
   attacker code.

## Who we assume is hostile

Any pull request. Its author controls every byte of the files in the PR
(entries, publishers files, and — if they try — tooling and workflows), the
URLs in those files, and the servers and DNS behind those URLs. They may also
control the content of manifests after submission.

## Controls

### Untrusted pull requests never run code and never see secrets

- `validate-pr.yml` triggers on `pull_request`, **not** `pull_request_target`.
  For pull requests from forks GitHub then provides a read-only token and no
  repository or environment secrets. The workflow additionally declares
  `permissions: contents: read`.
- **Base-branch tooling.** The validator, the ownership check, the JSON
  Schemas, the maintainer list, the (currently empty) unpublished-entry allow-list and the
  `node_modules` they need are checked out and installed from the *base*
  commit into `base/`. The pull request is checked out separately into `pr/`
  and passed to the tools as a data directory. If the validator came from the
  pull request, a submission could simply replace it with one that approves
  everything, or with code that probes the runner; with base-branch tooling a
  pull request cannot modify the program that judges it. Changes to `tools/`,
  `schemas/` and `.github/` only take effect after a maintainer has merged
  them.
- **Base-branch collection definitions.** The inGitDB layer validates a
  directory assembled in the job: `.ingitdb/` and both `.collection/`
  directories from the *base* commit, plus the regular `*.yaml` files of the
  pull request's `$records/` directories (symbolic links are not copied). A
  pull request therefore cannot relax a constraint for its own records by
  editing a definition. The inGitDB CLI is a pinned release downloaded and
  checksum-verified by `ingitdb/ingitdb-action`, itself pinned to a commit
  SHA; it runs with `--safe-diagnostics` and reads records as data only.
- **Nothing from the pull request is executed.** No `npm install` of a
  submitted package, no `git clone` of a submitted repository, no scripts, no
  rendering of submitted Markdown, no schema-supplied code. Dependencies of the
  tooling are installed with `--frozen-lockfile --ignore-scripts` from the base
  lockfile. Submitted YAML is parsed with a restricted parser: YAML 1.2 core
  schema, no tags, no anchors/aliases (billion-laughs), no merge keys, no
  duplicate keys, size limits (256 KiB entries, 1 MiB manifests). The registry
  walker refuses symbolic links instead of following them.
- **Workflow inputs are not interpolated into shell.** The PR author login is
  passed through an environment variable; changed paths are read from a
  NUL-separated file and rejected unless they match the registry path grammar.
- The only credential present in the PR job is the job's own read-only
  `github.token`, given to the ownership step (base tooling) to raise the API
  rate limit for one public lookup. It is sent to `api.github.com` only and
  never follows a redirect.

### Bounded, SSRF-resistant fetches

`validate --fetch` and `check-ownership --fetch` download small documents from
URLs chosen by the submitter. Every such request goes through
`tools/lib/safe-fetch.mjs`:

- HTTPS only, port 443 only, GET only; no cookies, no credentials in URLs, no
  query strings or fragments on manifest URLs; IP-literal and single-label
  hosts and special-use names (`localhost`, `.local`, `.internal`, …) are
  refused before any lookup.
- The host is resolved first and the request is refused if **any** returned
  address is loopback, private (RFC 1918, CGNAT), link-local (including
  `169.254.169.254`), unique-local, multicast, documentation/benchmark space,
  or an IPv6 form that embeds IPv4 (v4-mapped, NAT64, 6to4, Teredo). The socket
  is then **pinned to the address that was checked**, so a DNS-rebinding
  server cannot hand out a different address for the actual connection.
- At most 3 redirects; each redirect target goes through the same static
  checks, a fresh resolution and the same blocklist. Caller-supplied headers
  are never forwarded across a redirect.
- At most 1 MiB of response (declared or streamed) and 10 seconds for the
  whole exchange including redirects; `Accept-Encoding: identity`, so there is
  no decompression bomb.
- The response is only hashed and parsed (UTF-8, frontmatter YAML with the
  restricted parser, a regular-expression link check). It is never rendered or
  executed.

In pull-request CI only the entries changed by that pull request are fetched,
which bounds the number of outbound requests a submission can cause.

### Ownership

- A namespace is bound to a GitHub login. `publishers/$records/<publisher>.yaml` on the
  **base branch** lists the logins that may change it; a pull request that adds
  its own author to `owners` is therefore still denied.
- A **new** namespace is accepted only if it equals the author's login, or if
  it is a GitHub organisation of which the author is a public member (GitHub
  REST API, `GET /orgs/{org}/public_members/{user}`), and the new publishers
  file lists the author. If the API cannot be reached or answers anything but
  204/404, the check **fails closed**.
- **External ownership is verified independently** of the namespace, because
  owning the namespace `acme` does not prove control of an npm package or a
  web endpoint: npm → the package's `repository` field must point at a GitHub
  repository owned by the publisher; HTTP → the endpoint's origin must serve
  `/.well-known/openflange-publisher` containing the publisher login; Git on
  GitHub → the repository owner must be the publisher. Failures deny; cases
  that cannot be decided by machine (other Git hosts, PyPI, CRAN, OCI) are
  flagged for maintainer review rather than silently accepted.
- Changes to `tools/`, `schemas/`, `.github/` and other non-data paths by
  non-maintainers are flagged for maintainer review.

### Integrity and immutability

- Git references must be pinned to a full commit SHA, in both `revision` and
  the manifest URL; mutable references are rejected.
- `integrity` is the SHA-256 of the manifest bytes and is verified at
  submission time. Runners verify integrity again when they resolve a pipe
  (lockfile), so a host that later serves different bytes is detected by the
  consumer, not trusted because the registry once saw the right bytes.

### The OpenVaultDB export is rebuilt from merged content only

`ovdb-export.yml` runs only on pushes to `main`. It reads the merged records as
data with the tooling on `main`, rebuilds `ovdb/export/` and commits it with the
job token (`contents: write` for that one job). It uses no secret, runs nothing
from a record, and never runs for a pull request. `ovdb/` is maintainer-only in
the ownership check, so a submission cannot change what is served.

### Trusted publication is separate

`publish.yml` runs only on pushes to `main`, i.e. on content that passed
review. Its `build` job has no secrets. Its `deploy` job has no checkout and
runs no repository code: it downloads the artifact produced by `build`,
verifies that it belongs to the triggering commit, and uploads it. Deployment
credentials are **environment** secrets of `openflange-com-production`, which
must require reviewer approval, so neither a pull request nor a compromised
build step can obtain them. Pages, `index.json`, `index.ndjson` and the
Pagefind index are deployed as one artifact from one commit.

## Known limitations

- **The registry does not vouch for pipes.** Validation checks form, identity
  and integrity, not behaviour. A listed pipe can be malicious; OpenFlange
  runners enforce declared permissions and consumers decide what to grant.
- Integrity covers the manifest file only, not the implementation files it
  references; those are covered by the consumer's lockfile integrity.
- A manifest host can serve the correct bytes to CI and different bytes later;
  see above — consumers must verify integrity themselves.
- The attribution-link check is a conservative text scan, not a full
  CommonMark parser. It may reject unusual but valid Markdown; it is designed
  not to accept links hidden in comments or code.
- The licence check is syntactic ("looks like SPDX"); identifiers are not
  compared with the SPDX licence list.
- Public organisation membership is the only supported proof for new
  organisation namespaces; private members must make their membership public
  or ask an existing owner.
- The npm check trusts the `repository` field, which the package publisher
  controls; it proves that the npm publisher *claims* the GitHub repository,
  not the reverse. A two-way proof is planned.
- A GitHub login can be renamed or released and re-registered by someone else;
  the registry does not track account ids in v0.1.
- The fetcher connects directly and ignores proxy environment variables; in an
  environment that only has proxied egress `--fetch` fails (closed).
- DNS answers are checked at resolution time and the connection is pinned, but
  the registry cannot prevent a *public* host from proxying to something
  private on its own side.
- The outbound request budget per pull request is bounded per entry
  (redirects, size, time) and by the 10-minute job timeout, not by an explicit
  global counter.
- The inGitDB CLI and `ingitdb/ingitdb-action` are third-party code that runs
  in the PR job (with a read-only token and no secrets). The release is pinned
  and checksum-verified, but its parsing of hostile YAML has not been reviewed
  here; the restricted parser described above protects only the second layer.
- Path-based ownership depends on the record file name. A file name must be
  the one canonical `tilde-v1` encoding of `<publisher>/<name>`; anything else
  under `pipes/` or `publishers/` is rejected, and the ownership check and the
  validator share one path parser (`tools/lib/keys.mjs`).
- `x-openflange-unpublished` lets a maintainer-listed entry skip manifest
  verification while its repository is not public. The allow-list
  (`tools/unpublished-allowlist.json`, read from the base branch) is empty, so
  no entry uses it today; adding an id is a reviewed change to `tools/`.

## Before enabling the workflows

- Pin `actions/checkout`, `actions/setup-node`, `pnpm/action-setup`,
  `actions/upload-artifact`, `actions/download-artifact` and
  `cloudflare/wrangler-action` to full commit SHAs (they are referenced by
  major tag today because the SHAs were not verified offline).
- Protect `main`: require the `Validate pull request` check and a maintainer
  review; add `CODEOWNERS` for `tools/`, `schemas/`, `.github/`, `.ingitdb/`,
  `pipes/.collection/`, `publishers/.collection/`, `model/`, `OVDB.md`,
  `ovdb.yaml` and `publishers/$records/openflange.yaml`.
- Require approval for workflow runs from first-time contributors.
- Create the `openflange-com-production` environment with required reviewers
  and a `main`-only branch rule; store a Cloudflare token limited to
  *Pages: Edit* for the one project there.
- Confirm `tools/maintainers.json` and `publishers/$records/openflange.yaml` owners
  (provisional values today).

## Reporting a vulnerability

Please do not open public issues for vulnerabilities in the tooling or
workflows. Report them privately with GitHub private vulnerability reporting:
the **Report a vulnerability** button on the Security tab of this repository,
or <https://github.com/openflange/registry/security/advisories/new>. The
organisation-wide policy is
[openflange/.github/SECURITY.md](https://github.com/openflange/.github/blob/main/SECURITY.md).

A malicious or compromised **pipe** listed in the registry can be reported the
same way.
