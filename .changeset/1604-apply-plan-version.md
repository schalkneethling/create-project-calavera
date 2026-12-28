---
"create-project-calavera": patch
---

The apply plan in `.calavera/tmp/apply-plan.json` has `schemaVersion` 4, with two new fields: `managed`, whether Calavera manages the project, and `removals`, the files of its own that `apply` removes from a project it does not manage. `apply` refuses a plan of an earlier version, so run the dry run again.

`eject` compares each file and folder, except the cache and `.calavera/tmp/`, once more right before it deletes or edits it. When you save a file while `eject` works, `eject` keeps the file and reports that removal as failed, with exit status 1. Before, the line you saved was lost.
