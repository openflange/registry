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

Status: the manifest and the model are complete and pass the Directory's own
check offline. The deployment and the discovery document it names are **not
live yet**, and the database is not registered in the Directory.
[`docs/openvaultdb-directory.md`](docs/openvaultdb-directory.md) lists what is
done and what remains, in which repository.
