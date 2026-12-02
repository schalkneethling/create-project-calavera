---
"create-project-calavera": minor
---

`apply --dry-run`, the apply summary, `doctor`, and the MCP tools `inspect_project` and `dry_run_apply` now warn when the project's MCP configuration (`.mcp.json`, `.cursor/mcp.json`, `opencode.json`, or `.codex/config.toml`) pins the Calavera MCP server to a `create-project-calavera` release earlier than the one running. The warning, of finding kind `mcp-server-pin-earlier`, names the file and the pinned version, because an agent that applies a recipe through that server runs the earlier release, which can undo what this release does, such as keeping the `package.json` scripts you changed. For an entry Calavera wrote, it gives the `--init --mcp-harness <host>` command that updates the pin; for any other entry, it says which pin to change. A configuration file that exists but cannot be read, or is larger than 1 MiB, gets a warning of kind `mcp-server-config-unreadable` that names the file and the reason and none of its text (#703).
