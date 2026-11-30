---
"create-project-calavera": patch
---

`apply`, `update`, and `clean`, with or without `--dry-run`, and the MCP tools `dry_run_apply` and `apply_recipe`, now stop before they write anything when `.calavera` is a symbolic link, whatever the recipe selects. Before, a recipe without AI items made `apply` and `update` write `.calavera/state.json` into the link's target, which can lie outside the project, and `clean` did the same for every recipe. The message names the link and says to replace it with a real folder, as it does for the artifact commands.
