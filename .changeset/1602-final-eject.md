---
"create-project-calavera": major
---

`eject` is final. Approving its list, or passing `--yes`, removes everything the list shows, including files you edited. Run `eject --dry-run` first, and save what you want to keep (#1602, ADR-0033).

In a workspace, `eject` covers every folder, whichever one you run it in. Submodules and other nested repositories are only reported.

The `# calavera:<id>` marker lines in `.gitignore` and `.vite-hooks/` go too, and the lines between them stay. The `artifact-cache` block goes whole, so move a line you added there out of the block first. `apply` no longer adds a line that such a file already holds, and its dry run lists that line in `skippedLines`.

The skills, subagents, and hooks you installed stay, edited or not, with their wiring. The only skill `eject` removes is Calavera's own.

When `eject` cannot read all of an item, it leaves that item, removes the rest, and exits with status 1. Make the item readable and run `eject` again.

`eject --config` no longer deletes a folder. In 7.0.0 to 7.2.0, approving the list of `eject --config .` in a terminal deleted the whole project folder, `.git` included. Now `--config` accepts only a Calavera recipe in the current folder. For any other path, `eject` stops before it changes anything, and names the path and the fix (#1612).

If a script reads `eject --json`, change it as follows:

- Read `items`, `reported`, `kept`, `packageJson`, and `rolledBackTransaction` from each entry of `folders`, which names its folder in `directory`.
- Stop reading `matchesRecords`, `keptRecord`, and the outcome `left`. Every item on the list goes, and `edits` says whether you edited it.
- Read the kind `gitignore` instead of `artifact-cache-block`. The kinds `hook-script`, `empty-folder`, `transaction-lock`, and `calavera-link` are new.
- `elsewhere` names only folders outside the workspace, each with a `reason`.
