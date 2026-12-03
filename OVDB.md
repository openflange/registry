---
ovdb: 1
publish: [./ovdb.yaml]
---
# OpenVaultDB publisher manifest

This repository publishes the OpenFlange registry (an [inGitDB](https://ingitdb.com)
database of pipe and publisher records) to the
[OpenVaultDB](https://github.com/openvaultdb) Directory.

The list above names the manifest files the Directory may read. It is an
explicit list of paths relative to the repository root, never a glob.
[`ovdb.yaml`](ovdb.yaml) describes one database: its canonical identity, the
deployment, the ModelSpec model, the publisher and the licences.

Status on 2026-12-03: the database is registered in the Directory as a
draft, and the deployment the manifest names is prepared but **not live
yet**; the discovery document is not published.
[`docs/openvaultdb-directory.md`](docs/openvaultdb-directory.md) lists what is
done and what remains, in which repository.
