---
"create-project-calavera": major
---

`eject` no longer adds the `ejected` block to `.gitignore`, and the `ejected` phase is gone (#1601, ADR-0032). After `eject`, `doctor`, `artifacts doctor`, `artifacts status`, and the MCP `artifact_status` tool report the project as `unmanaged`, as they do for any project without a recipe, a state, or a lock entry. Both doctors still exit with status 1 there.

If a script or an agent reads this output, change it as follows:

- Compare `phase` with `unmanaged` instead of `ejected`.
- Stop reading `phaseNotes` in `artifact_status`, `artifacts status --json`, and `artifacts doctor --json`, the `marker` check in the `issues` of `doctor --json`, and `ejectedBlock` in `eject --json`. They described only the block, and nothing replaces them. The `status` of a finished `eject --json` run is still `ejected`.

A block that an earlier release wrote stays in `.gitignore` as a comment that ignores no path. No command reads, changes, or reports it, and an edited one no longer stops `apply` or `eject`. You can delete it; keep any lines you added inside it.

`eject` now keeps its last record, the state, else the lock, else the recipe, whenever any other removal failed, so a second `eject` finds what is left and removes it. Before, three cases could lose that record: a `.gitignore` that already held the `ejected` block, a `.gitignore` that leads outside the project, and a `--yes` run that left items for an approval.
