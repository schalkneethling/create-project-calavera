---
"create-project-calavera": patch
---

Record in `.calavera/state.json` that Calavera manages the project, in a new field `managed`. `apply`, `artifacts install`, and `artifacts update` write it, and so do `artifacts status` and `artifacts doctor` with `--check-updates`. `--init` and `clean` write it in a project that Calavera already manages. The file is now replaced in one step, so a command that is stopped while it writes no longer leaves half a file.
