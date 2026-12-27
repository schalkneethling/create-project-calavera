---
"create-project-calavera": major
"@schalkneethling/calavera-skill-calavera": minor
---

**`--force` replaces the reown options** (#1600, ADR-0031). `--reown-managed-file`, `--reown-managed-files`, `--reown-package-script`, and `--reown-package-scripts` are gone. Run `apply --dry-run --force` to see every file, AI artifact, and script that Calavera would replace, with your version and Calavera's, and then `apply --force`. `--force` covers all of them at once: to keep one, save a copy first. It also replaces files Calavera has no record of, which no option did before.

When the dry run lists something to replace, apply replaces only that. If a listed item changed since, or another one appeared, it stops and asks for a new dry run. Without a dry run, `apply --force` asks first, and `apply --force --json` needs `--yes`. A script that passes a reown option with `--json` must pass `--force --yes` instead.

In MCP, `inspect_project`, `dry_run_apply`, and `apply_recipe` take `force: true` in place of `reownManagedFiles` and `reownPackageScripts`, and they refuse an input they do not know. `apply_recipe` replaces nothing without a `dry_run_apply` that listed it. The finding kinds `managed-file-reown` and `package-script-reown` are now `managed-file-overwrite` and `package-script-overwrite`, and `package-script-reown-unknown` is gone. When you update the skill, update the `create-project-calavera` version pinned in your MCP configuration too.

A plan that an earlier release wrote is refused. Run the dry run again.
