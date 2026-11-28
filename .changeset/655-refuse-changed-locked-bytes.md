---
"create-project-calavera": patch
---

`artifacts install`, `artifacts update`, and their dry runs now stop when the registry serves a locked artifact version with an integrity other than the one `.calavera/artifacts.lock.json` records for that version. Before, a mirror or a changed project `.npmrc` could serve other bytes for an already-locked version, and the command installed them and rewrote the lock without saying so. The error names the package, the version, both integrity values, and the registry's origin, without its path, and gives the `artifacts update <id>` command that updates the artifact on purpose. `artifacts update <id>` for the artifact itself still accepts what the registry serves and locks its integrity (#655).
