---
"create-project-calavera": patch
---

`clean` now keeps a skill folder that the recipe no longer selects when you added a symbolic link or an empty folder to it. Before, `clean` counted such a folder as unedited and deleted it with everything in it, though never what a link points to. The dry run, the summary, and `--json` name each link and empty folder, with the `local-edits` reason (#1684).
