---
"create-project-calavera": minor
"@schalkneethling/calavera-skill-calavera": patch
---

The apply plan moves from `.calavera/apply-plan.json` to `.calavera/tmp/apply-plan.json` (#1599, ADR-0030). `.calavera/tmp/` holds its own `.gitignore`, so the `artifact-cache` block in `.gitignore` no longer lists the plan, and the next apply updates an unedited block once. Apply and `clean` remove the folder when nothing else is in it, `eject` removes it (a file Calavera did not write there needs an interactive approval), and `eject` stages the package folders it removes there. Apply, `clean`, and `eject` delete a plan that an earlier release left in `.calavera/` and never read it, and their dry runs list the deletion. Run the dry run again after you upgrade. The Bun recovery advice in the guidance now names `.calavera/bun-tmp` for `TMPDIR`; if your MCP configuration points `TMPDIR` at `.calavera/tmp`, change it, because `eject` removes that folder.
