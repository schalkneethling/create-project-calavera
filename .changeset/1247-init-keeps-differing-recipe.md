---
"create-project-calavera": minor
---

`init` no longer replaces, without asking, a `calavera.config.json` that differs from the recipe it composed. Before, `init` wrote over the file with no check and no message, so a recipe you edited by hand was lost. Now `init` leaves a file that already holds the composed recipe alone, even with a byte order mark or Windows line endings, and replaces a differing file only after you confirm in a terminal. Declining keeps the file and ends `init` without writing or applying anything. `init --dry-run` asks nothing and says when `init` would replace the file (#1247).

This can stop a script that relied on `init --yes` replacing a recipe. A run that cannot ask, including one with `--yes` or `--json`, without a terminal, or with `CI` set, now stops with exit code 1 before it writes anything. To keep such a script working, move or remove the existing `calavera.config.json` before it runs `init`, or pass `--config` with another path. No flag approves the replacement.
