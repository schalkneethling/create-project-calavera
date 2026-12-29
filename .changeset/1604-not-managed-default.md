---
"create-project-calavera": major
---

**Calavera no longer stays in your project unless you ask.** `apply` installs the tooling your recipe selects and then removes Calavera's own files: the recipe, `.calavera/`, `CALAVERA.md`, the MCP registration, and the marker comments. The tooling is yours from then on. The dry run lists every removal, and `apply` asks before it removes anything that was there before (#1604, ADR-0035).

**Projects Calavera already manages stay managed.** This covers every project whose `.calavera/state.json` records a profile or installed tooling, or whose `.calavera/artifacts.lock.json` has an entry. Commit both files: in a clone without them, Calavera cannot know. Run `apply --dry-run` after you upgrade, and check the line that says whether Calavera manages the project. A project you set up with `--init` or `init` and never applied is not managed. If you ran `eject --yes` with 7.x and it left files for an interactive run, run `eject` once more.

**To start a project that Calavera manages,** run `--managed --new`, in that order. No command brings an existing project under management.

`update`, `artifacts install`, `artifacts update`, and `artifacts migrate` stop in a project Calavera does not manage. Use `apply` to add tooling there. `apply`, `update`, `clean`, `--init`, and the `artifacts` commands that install or change something stop when Calavera cannot tell whether it manages the project, for example because a state file cannot be read, and name the file.

In a script, or anywhere else without a terminal, `apply` in such a project needs `--yes`, or a dry run before it, when it would remove something, and `--yes` also approves the removal of the recipe. A second `apply` exits with status 1, because the first one removed the recipe. A recipe outside the project stays, so `apply --config <path>` works again there. When something of Calavera's cannot be removed, the tooling is installed, `apply` names what is left, and it exits with status 1. Do what its message says, which is to run `eject` in most cases. Update the version pinned in your MCP registration together with the CLI, because 7.x drops the new record when it writes the state.

For MCP clients, `dry_run_apply` and `apply_recipe` return `managed` and `removals`. `apply_recipe` stops when it would remove something that no `dry_run_apply` listed.
