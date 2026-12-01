---
"create-project-calavera": minor
---

`apply --dry-run`, the apply summary, `doctor`, and the MCP tools `inspect_project` and `dry_run_apply` now warn when the project's MCP configuration, `.mcp.json`, `.cursor/mcp.json`, `opencode.json`, or `.codex/config.toml`, pins the Calavera MCP server to a `create-project-calavera` release earlier than the one running. The warning, of finding kind `mcp-server-pin-earlier`, names the file and the pinned version, because an agent that applies a recipe through that server runs the earlier release, which replaces the `package.json` scripts this release keeps as your own and drops their record. Running `--init` again updates a pin Calavera wrote (#703).
