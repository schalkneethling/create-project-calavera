---
"create-project-calavera": minor
---

Apply now refuses artifact bytes that differ from the ones it pinned. When apply rebuilds a locked package that is missing from `.calavera/packages`, it compares the integrity the registry or the project's artifact cache reports with the one the artifact lock records. When `init --apply` installs the artifact versions its dry run approved, it compares the integrity the registry reports with the one the dry run reported. A difference stops apply before it downloads the package or changes the lock or the installed artifact, and the error names the package, the version, both integrity values, and the registry's origin. A refused approved version, and an approved version the registry no longer serves, name the dry run to run again, `apply --dry-run` for `init --apply`, instead of `artifacts install --dry-run`, which resolves the tag again (#1364).
