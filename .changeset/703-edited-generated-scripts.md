---
"create-project-calavera": minor
"@schalkneethling/calavera-skill-calavera": minor
---

`apply`, `update`, `init --apply`, and the MCP tool `apply_recipe` now keep a `package.json` script under a name Calavera generates when its value is not one Calavera can show it wrote, such as a `knip` or `lint:html` you edited, instead of replacing it. This covers every generated script, not only the four that used to raise a warning. Apply records each generated script's owner and Calavera's value in a new `packageScripts` record in `.calavera/state.json`, which replaces `qualityScript`, and names a kept script once in the dry run and once in the summary, with your value, Calavera's value, and the command that hands it back. A new flag, `--reown-package-script <name>` (or `--reown-package-scripts <names>` for a comma-separated list), and the MCP input `reownPackageScripts` on `inspect_project`, `dry_run_apply`, and `apply_recipe`, hand a script back, so apply replaces your value with Calavera's. A name the recipe does not write stops the dry run and apply before anything is written.

The `existing-package-script` finding kind is removed from the output of `inspect_project` and `dry_run_apply` over MCP, and from `--json`. In its place, `project-owned-package-script` names a kept script, `package-script-reown` names a script that is handed back, and `package-script-reown-unknown` names a hand-back the recipe does not write. The apply result gains `keptScripts`, and the `package.json` change's `scripts` no longer lists a kept script.

A project that an earlier release applied keeps a script value that release wrote, unless the state proves Calavera wrote it, so the dry run may name such a script once; pass `--reown-package-script` to take Calavera's value. A kept `quality` that still runs `lint`, which the Stylelint rename removes, is named with the reason it fails and the command that fixes it.

When you update the CLI, also update the `create-project-calavera` version pinned in your project's MCP configuration, such as `.mcp.json`. An agent whose MCP server is pinned to an earlier release runs `apply_recipe` from that release, which replaces the scripts this release keeps and drops their record.

The Calavera skill tells agents to show each script in `keptScripts` with the command that hands it back, and to pass `reownPackageScripts` only after the user approves losing their value (#624, #703).
