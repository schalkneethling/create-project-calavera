---
"create-project-calavera": patch
---

`--init`, `agent-init`, and `bootstrap` now stop before they write anything, with or without `--dry-run`, when the folder of the chosen harness's MCP config is a symbolic link: `.codex` for the `codex` harness and `.cursor` for `cursor`, whether `--mcp-harness` names the harness or the prompt picks it. Before, a run without `--dry-run` wrote `config.toml` or `mcp.json` into the link's target, which can lie outside the project. The message names the link and says to replace it with a real folder, as it does for a linked `.agents` or `.calavera` folder.
