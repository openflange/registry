# Licence: CC0-1.0 (https://github.com/openflange/registry/blob/main/LICENSE).
#
# OpenFlange registry: storage-neutral data model (ModelSpec 1.0-draft-2).
# Module: openflange_registry 0.1.0 (id github.com/openflange/registry/model/openflange-registry),
# stated in the JSON twin of this file, openflange-registry.modelspec.json;
# tools/test/model.test.mjs fails when the two, the inGitDB collection
# definitions or the JSON Schemas disagree.
#
# Reading notes:
# - Record types map to the inGitDB collections: Pipe -> pipes, Publisher -> publishers.
# - A field with `record = "X"` is a reference: it holds X's key value.
# - ModelSpec has no list type, so lists (keywords, versions, owners, ...) are
#   `json`; their exact shape is in the collection definitions
#   (pipes/.collection/definition.yaml) and in schemas/*.schema.json.
# - Field names are the stored column names, except `unpublished`, stored as
#   `x-openflange-unpublished` (ovdb.yaml states that mapping).

# Whether a namespace belongs to one GitHub user or to a GitHub organisation.
enum "PublisherType" {
  values = ["user", "org"]
}

# How a pipe package is distributed.
enum "DistributionType" {
  values = ["git", "npm", "http", "pypi", "cran", "oci"]
}

# Where the pipe package lives. Which members are present depends on `type` (schemas/entry.schema.json).
component "Distribution" {
  field "type" {
    type     = "string"
    enum     = "DistributionType"
    required = true
  }

  # Repository (git), file (http) or image (oci) URL; https only.
  field "url" {
    type    = "string"
    min_len = 12
    max_len = 2048
  }

  # Directory of the pipe package inside the repository, package or image.
  field "path" {
    type    = "string"
    min_len = 1
    max_len = 1024
  }

  # Package name (npm, pypi, cran).
  field "package" {
    type    = "string"
    min_len = 1
    max_len = 214
  }

  # Default branch or tag (git). Versions are pinned separately by `revision`.
  field "ref" {
    type    = "string"
    min_len = 1
    max_len = 200
  }
}

# Marks an entry whose source repository is not published yet (only ids in tools/unpublished-allowlist.json; none today).
component "Unpublished" {
  field "reason" {
    type     = "string"
    required = true
    min_len  = 1
    max_len  = 500
  }

  # placeholder | local-commit
  field "revision" {
    type     = "string"
    required = true
  }

  # placeholder | local-file
  field "integrity" {
    type     = "string"
    required = true
  }
}

# A publisher namespace: a GitHub user or organisation that owns pipes.
record "Publisher" {
  key = ["publisher"]

  # Always openflange.org/registry/v0.1.
  field "spec" {
    type     = "string"
    required = true
  }

  # The GitHub login in lower case; it is the record key.
  field "publisher" {
    type     = "string"
    required = true
    min_len  = 1
    max_len  = 39
  }

  field "type" {
    type     = "string"
    enum     = "PublisherType"
    required = true
  }

  # List of GitHub logins (1 to 50) allowed to change this record and the namespace's pipes.
  field "owners" {
    type     = "json"
    required = true
  }

  field "displayName" {
    type    = "string"
    min_len = 1
    max_len = 120
  }

  field "url" {
    type    = "string"
    min_len = 12
    max_len = 2048
    format  = "uri"
  }
}

# A pipe listed in the registry. Its record key is `<publisher>/<name>`.
record "Pipe" {
  key = ["publisher", "name"]

  # Always openflange.org/registry/v0.1.
  field "spec" {
    type     = "string"
    required = true
  }

  # The namespace: holds the key of a Publisher.
  field "publisher" {
    record   = "Publisher"
    required = true
  }

  # Equals the `id` of the pipe manifest.
  field "name" {
    type     = "string"
    required = true
    min_len  = 1
    max_len  = 64
  }

  field "title" {
    type    = "string"
    min_len = 1
    max_len = 120
  }

  field "description" {
    type    = "string"
    min_len = 1
    max_len = 2000
  }

  # SPDX expression of the pipe itself.
  field "license" {
    type    = "string"
    min_len = 1
    max_len = 256
  }

  # List of strings (at most 32).
  field "keywords" {
    type = "json"
  }

  # List of strings: implementation languages.
  field "languages" {
    type = "json"
  }

  # List of strings: adapters that can run the pipe.
  field "runtimes" {
    type = "json"
  }

  # List of strings: stream media types the pipe reads or writes.
  field "mediaTypes" {
    type = "json"
  }

  field "distribution" {
    component = "Distribution"
    required  = true
  }

  # false, true, or {reason, replacedBy}.
  field "deprecated" {
    type = "json"
  }

  # List, oldest first, of {version, manifest, revision, integrity, publishedAt, deprecated}: SemVer, the https URL of the OPENFLANGE.md manifest pinned to a commit, that commit, sha256-<hex> of the manifest bytes, YYYY-MM-DD, and false, true, or {reason, replacedBy}.
  field "versions" {
    type     = "json"
    required = true
  }

  # Stored in the column `x-openflange-unpublished`.
  field "unpublished" {
    component = "Unpublished"
  }
}
