---
"create-project-calavera": patch
---

`apply`, `apply_recipe`, `artifacts install`, `artifacts update`, and `artifacts status` and `artifacts doctor` with `--check-updates` no longer leave an empty `.calavera/.transactions` folder in the project. Each artifact transaction removes its staging folder when it finishes or fails, and now removes `.calavera/.transactions` as well once nothing is left in it. A rollback of an interrupted transaction does the same. A folder that holds anything else, such as the staging folder of a pending transaction, stays. When Calavera cannot remove the empty folder, the command still finishes and names the folder once in `temporaryFolderLeftovers`, with the remedy (#606).
