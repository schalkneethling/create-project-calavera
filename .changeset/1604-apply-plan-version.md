---
"create-project-calavera": patch
---

The apply plan in `.calavera/tmp/apply-plan.json` has `schemaVersion` 4, with two new fields: `managed`, which is always `true` for now, and `removals`, which is always empty for now. `apply` refuses a plan of an earlier version, so run the dry run again.
