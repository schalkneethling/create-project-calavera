---
"create-project-calavera": minor
---

The agent bootstrap now follows the recipe you name with `--config` for the base Calavera skill (ADR-0026, #674).

- **`--new --config <path>`** installs `.agents/skills/calavera` in the new project only when the recipe selects `skill-calavera`. With a recipe that leaves it out, the bootstrap writes no skill, no `.coderabbit.yaml`, and no `.calavera/state.json`, and lists the skill as skipped. The `--new --dry-run` confirmation says which applies, and when the bootstrap fails after the scaffold, the command it tells you to run again passes `--config calavera.config.json`.
- **`--init --config <path>`**, and `agent-init` and `bootstrap` with `--config`, now read that recipe, which they ignored before, and follow it the same way. `--config calavera.config.json` counts too. The bootstrap only reads the recipe; it does not copy or apply it. Its next steps name the recipe: they pass `--config <path>` to `apply` when `apply` can use that path, and otherwise say why `apply --config` would stop and what to do instead. A skill an earlier run installed stays as it is.
- **Without `--config`**, `--new` and `--init` install the skill as before, even when the project's `calavera.config.json` leaves it out.

This can stop a script that passed `--config` to `--init`, `agent-init`, or `bootstrap`. Before, the flag had no effect there. Now a recipe that cannot be read, is not JSON, or is not a valid recipe stops the bootstrap with exit code 1 before it writes anything. To keep such a script working, fix the recipe or drop `--config`.

`apply` with a recipe that does not select `skill-calavera` keeps a base skill that the bootstrap installed, and its record, as before, and now says so in a note under "Notes" (and in `pointers` for `--json`, `dry_run_apply`, and `apply_recipe`). The note is not a change, so a second `apply --dry-run` still reports that nothing changes. Only `eject` removes the base skill.

When the bootstrap stops because `.calavera` is a file, its message now names the folder and the reason without saying that it was about to write state.
