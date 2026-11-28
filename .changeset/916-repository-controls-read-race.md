---
"create-project-calavera": patch
---

The generated `scripts/repository-controls.mjs` now opens `.github/repository-controls.json` once, refusing a symlink, and checks and reads that open file. It no longer checks the path and then looks it up again to read it, which CodeQL reported as `js/file-system-race` and which blocked merges under the ruleset the same integration creates. The error messages are unchanged. On Windows, which has no flag to refuse a symlink when opening a file, the script follows a symlink and applies its checks to the file it points to.
