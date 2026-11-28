---
"create-project-calavera": patch
---

The generated `scripts/repository-controls.mjs` now opens `.github/repository-controls.json` once, refusing a symlink, and checks and reads that open file. It no longer checks the path and then looks it up again to read it, which CodeQL reported as `js/file-system-race` and which blocked merges under the ruleset the same integration creates. A symlink, a folder, a named pipe, and a file over the size limit are refused with the same messages as before, and a missing or unreadable file reports the file system's error, as before. On Windows, which has no flag to refuse a symlink when opening a file, the script follows a symlink and applies its checks to the file it points to.
