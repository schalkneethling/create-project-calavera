---
"create-project-calavera": minor
"@schalkneethling/calavera-skill-calavera": minor
---

`clean` and `eject` remove `.calavera/apply-plan.json`, the plan a dry run wrote that no apply used, and the temporary files an interrupted dry run left (#613, ADR-0024). `clean` reports the plan in `removedPlanPath`, with or without `.calavera/state.json`, and `clean --dry-run` lists it without removing it. The `artifact-cache` block in `.gitignore` now also lists `.calavera/apply-plan.json` and `.calavera/apply-plan.json.*.tmp`, so neither shows in `git status`; the next apply updates an unedited block that an earlier release wrote, and its dry run lists that change once. The bundled Calavera skill and the agent guidance tell an agent that the dry run writes only the plan, and to run `dry_run_apply` again and ask for approval when `apply_recipe` stops on it.
