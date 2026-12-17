---
"create-project-calavera": patch
---

`apply`, `update`, and `clean`, and the MCP tools `dry_run_apply` and `apply_recipe`, now stop before they write anything, with or without `--dry-run`, when `.calavera/state.json` is a symbolic link that leads outside the project, or a link to a missing file outside the project. Before, they wrote the state through the link and changed or created the file outside the project. The message is the one `--init` and `agent-init` give for the same link: it names the link and its target, and says to replace the link with a real file or point it at a file inside the project. A link whose target is inside the project is still followed.
