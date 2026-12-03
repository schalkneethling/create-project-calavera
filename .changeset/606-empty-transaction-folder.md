---
"create-project-calavera": patch
---

`apply`, `apply_recipe`, `artifacts install`, `artifacts update`, and `artifacts status` and `artifacts doctor` with `--check-updates` no longer leave an empty `.calavera/.transactions` folder in the project. Each artifact transaction removes its staging folder when it finishes or fails, and now removes `.calavera/.transactions` as well once nothing is left in it. A rollback of an interrupted transaction does the same. A folder that holds anything else, such as the staging folder of a pending transaction, stays. When Calavera cannot remove that folder, the command still finishes and prints a warning that tells you to remove the folder once it is empty and `.calavera/artifact-transaction.json` is gone, because a pending transaction can keep its backups there (#606).
