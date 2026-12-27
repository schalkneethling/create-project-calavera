---
"create-project-calavera": patch
---

Record in `.calavera/state.json` that Calavera manages the project, in a new field `managed`. `apply` and the `artifacts` commands write it, and so do `--init` and `clean` in a project that Calavera already manages. The file is now replaced in one step, so a command that is stopped while it writes no longer leaves half a file.
