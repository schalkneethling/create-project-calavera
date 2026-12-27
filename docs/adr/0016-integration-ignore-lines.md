# ADR-0016: Integrations Declare Their Ignore Lines in Catalog Metadata

- **Status:** Proposed (2026-11-07)
- **Date:** 2026-11-07
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/733
- **Decides:** how a catalog integration adds lines to a project's `.gitignore` and to the `.htmlvalidateignore` file that Calavera manages. An integration declares the lines in an optional `ignore` field of its catalog entry. Apply writes the `.gitignore` lines as one marked block per integration, records what it wrote in `.calavera/state.json`, and removes or replaces the block only while it still holds that text. It writes the `.htmlvalidateignore` lines into the managed file, which it already owns as a whole. Varlock keeps its own merge. None of the C8 safety properties is weakened.

## Context

Stryker writes `.stryker-tmp/` and `reports/mutation/` into a project. In a scratch `vp create` library, `vp check` failed on formatting `reports/mutation/mutation.html` until `.gitignore` listed that folder. html-validate does not read `.gitignore`, so the managed `lint:html` wrapper (`packages/cli/src/templates/lint-html.mjs`) also linted the report and failed (#733). The Stryker catalog entry (#734) therefore needs a way to add ignore lines to both files.

Today only Varlock adds lines to `.gitignore`, through `mergeVarlockGitignore` in `packages/cli/src/index.js`. It appends the Varlock lines that are missing, under a `# Varlock` heading, with no markers and no record, so a later apply cannot tell its lines from the person's and never removes them. `.htmlvalidateignore` is a managed file: apply writes it whole from the constant `HTML_VALIDATE_IGNORE` and records its hash, so an edit is already a conflict.

Issue #814 records the owner's longer-term direction: integrations and artifacts declare the ignore lines they need in metadata, and the CLI writes them as a marked block, like the `.vite-hooks` blocks of ADR-0015 Decision 5. It asks for an ADR on the metadata shape and the marker format first. This ADR is that decision for integrations.

The catalog shape is part of interface contract surface I7 (`docs/cross-repo/interface-contract.md`). Calavera owns I7, and I7 freezes at Calavera Checkpoint 3, which has not been reached. An optional field is an additive change, so no cross-repo request is needed.

## Decision

### 1. The `ignore` field

A catalog integration may declare an `ignore` object with two optional lists of lines:

```js
{
  id: "stryker",
  // ...
  ignore: {
    gitignore: [".stryker-tmp/", "reports/mutation/"],
    htmlValidateIgnore: ["reports/mutation/"],
  },
}
```

- `gitignore` holds lines for the project's `.gitignore`.
- `htmlValidateIgnore` holds lines for `.htmlvalidateignore`. They take effect only when the recipe also selects `html-validate`, because only then does the file exist.

Each line is a single line of text in the syntax both files share, the `.gitignore` pattern syntax. A line may not be empty or contain a line break, and a `.gitignore` line may not be a Calavera marker. A catalog test checks every entry, so a bad line fails in this repository rather than in a project.

The `html-validate` entry declares its own four lines, `node_modules/`, `dist/`, `coverage/`, and `.claude/worktrees/`, in `ignore.htmlValidateIgnore`, and the `HTML_VALIDATE_IGNORE` constant goes. A recipe with `html-validate` alone produces the same bytes as before.

### 2. The `.gitignore` block

Apply writes one block per integration that declares `gitignore` lines, delimited by the same markers as the `.vite-hooks` blocks of ADR-0015 Decision 5, with the integration's id in place of the artifact's:

```gitignore
# calavera:stryker:start
.stryker-tmp/
reports/mutation/
# calavera:stryker:end
```

- When `.gitignore` does not exist, apply creates it with the blocks alone.
- When it exists without the block, apply appends the block at the end. Every line already in the file stays as it is, in order. If the last line has no line break, apply adds one before the block. A file with Windows line endings gets them on the added lines too.
- When the block exists and holds the declared lines, nothing changes, and the dry run reports `.gitignore` as unchanged.
- When the block holds what the state record says apply wrote last, apply replaces the lines between the markers. This happens when a newer catalog declares different lines.
- When the block holds anything else, the person edited it. Apply stops before it writes anything, with a conflict that names the file and shows what Calavera wrote, what the file holds, and what Calavera would write. A block with no record is treated the same way.
- When only one marker is present, or a marker line was changed, apply stops with a conflict, because it cannot tell where its block ends.

Blocks are appended in catalog order. Apply does not remove a line from a block because the person's own lines already list it, because the block must stay exactly what apply recorded for an edit to be detectable. A pattern listed twice in `.gitignore` is harmless.

> **Note (2026-12-26, #1602):** ADR-0033, Decision 6, changes the last paragraph. Apply leaves out of the block, and out of its record, each line that `.gitignore` holds outside Calavera's blocks, and writes no block when no line is missing. A line that is already in Calavera's own block stays there. An edit is still detectable, because the record holds the lines of the block, not the lines the catalog declares. The rule covers the `artifact-cache` block of Amendment 1 too, so a line the person moves from a block to their own lines is not a conflict while the recipe selects the integration. For an integration the recipe no longer selects, the emptied block still stops apply with its remedy, as an edited one does.

### 3. The state record

`.calavera/state.json` gains `gitignoreBlocks`, a list of `{ "integration": "<id>", "lines": ["<line>", ...] }`, one entry for each block in the file after apply. It is the only way apply can tell its own unchanged block from one the person edited. `.htmlvalidateignore` needs no new record, because the managed-file hash already covers the whole file.

### 4. Removal

When the recipe no longer selects an integration, or the integration no longer declares `gitignore` lines, apply removes its block, markers included, only while the block still holds the recorded lines. An edited block is a conflict, not a silent deletion. The person removes the block themselves, or deletes its markers to keep the lines as their own, and runs apply again. A block the person already removed needs nothing. After apply, the record lists only the blocks that remain. Removing a block takes out exactly the lines apply added, so a file that ended with a line break before the block was added is byte-for-byte what it was. A `.gitignore` that apply created stays in place, even when it is left empty, because only `clean` removes a file.

For `.htmlvalidateignore`, apply writes the file from the integrations the recipe selects, so a deselected integration's lines are gone after the next apply.

### 5. The dry run

The dry run lists each block apply would add, replace, keep, or remove, with its lines, and the lines each integration adds to `.htmlvalidateignore` and the lines that file loses. `apply --dry-run` prints them, and `dry_run_apply` returns them as `ignoreChanges`. After apply, a second dry run reports `.gitignore` and `.htmlvalidateignore` as unchanged.

### 6. Varlock keeps its own merge

#733 requires Varlock's behavior and tests to stay unchanged. Moving Varlock onto the block would add marker lines to every project that selects Varlock, and a project already applied would get a block that repeats the Varlock lines it already has. Varlock therefore keeps `mergeVarlockGitignore`. When a recipe selects Varlock and an integration with `gitignore` lines, apply plans the blocks first and merges the Varlock lines into the result, so the dry run reports one change to `.gitignore`. Moving Varlock onto the block, with a migration for the unmarked section in existing projects, is a separate decision.

### 7. How C8 holds

No C8 test changes.

- **Only the CLI writes into projects.** Apply writes the blocks and the managed file.
- **`dry_run_apply` is the approval boundary.** The dry run lists every line apply adds or removes (Decision 5).
- **Local edits are preserved.** Apply writes only between its own markers and keeps every other line of `.gitignore` byte for byte and in order. An edited block is a hard stop.
- **Artifacts are not written to `package.json`.** Nothing here touches `package.json`.
- **Conflicts surface as a hard stop.** An edited block, a changed marker, and an unpaired marker stop apply, and the dry run, before anything is written.

## Consequences

#734 can declare Stryker's lines in its catalog entry and write no code for them.

`.gitignore` becomes a file that apply may stop on. Before this ADR, apply never refused because of `.gitignore`.

`doctor` does not yet report a missing or edited block, and `clean` does not remove blocks. Both would follow the wiring behavior that ADR-0015 Decision 5 and #829 describe for hook blocks, and they are left to #857 (`doctor`) and #858 (`clean`).

## Alternatives considered

**Extend Varlock's merge to every integration.** Not chosen. It appends only the missing lines and keeps no record, so apply could never remove an integration's lines without risking the person's own, and could not tell an edit from its own text.

**One shared Calavera block for all integrations.** Not chosen. Removing one integration would mean rewriting a block that holds the others' lines, and an edit to one integration's lines would block every integration.

**Put the html-validate lines under the existing `htmlValidate` field.** Not chosen. `htmlValidate` holds configuration for `.htmlvalidate.json`. Keeping both ignore files under `ignore` puts the knowledge "this tool writes these paths" in one place for each integration.

**Artifacts declaring ignore lines.** #814 also names artifacts. No artifact needs ignore lines today, so this ADR covers integrations only. An artifact would need its own record key, because an artifact id and an integration id can be equal.

## Amendment 1: Calavera's Own Block for the Artifact Cache

- **Date:** 2026-11-16
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/841

Apply resolves artifact packages through an npm cache in `.calavera/cache/npm`. The folder sits next to `.calavera/artifacts.lock.json` and `.calavera/packages/`, which a project commits, and nothing said whether the cache belonged in Git, so the bootstrap readiness check (#749) committed it. The owner decided on 2026-11-14 that the cache is not committed and that Calavera keeps it out of Git with a marked `.gitignore` block, and the apply summary says so.

The cache is not an integration, but the block works exactly as Decisions 2 to 5 describe. Only the owner and the reason it is planned differ:

- The owner id is `artifact-cache`, so the markers are `# calavera:artifact-cache:start` and `# calavera:artifact-cache:end`, and the block holds the single line `.calavera/cache/`.

  > **Note (2026-12-02, #613):** ADR-0024, Decision 5, adds two lines to the block: `.calavera/apply-plan.json`, the plan a dry run writes for the apply that follows it, and `.calavera/apply-plan.json.*.tmp`, the pattern of the temporary files the dry run writes the plan through. The next apply updates an unedited block that an earlier release wrote. The block lists these two lines after `.calavera/cache/` and the transaction lock lines that #611 added. When and why the block is planned does not change.

  > **Note (2026-12-23, #1599):** ADR-0030, Decision 9, moves the plan to `.calavera/tmp/apply-plan.json`, in a folder that ignores itself, and takes the two plan lines out of the block again. The next apply updates an unedited block that lists them.

- Apply plans the block while the recipe selects an artifact package, because apply then resolves packages through the cache, and while `.calavera/cache` exists, because a recipe that drops its artifacts leaves the cache behind. It is planned after the integrations' blocks, so a new block is appended after theirs.
- The record goes into `gitignoreBlocks` with `artifact-cache` in the `integration` field. The field keeps its name, because renaming it would change the state file every applied project holds. The Alternatives section noted that an artifact id and an integration id can be equal, so artifacts would need their own record key. That does not apply here, because `artifact-cache` names Calavera's cache, not an artifact, and a test fails if a catalog integration takes that id.
- When apply adds the block, it adds a pointer that says the folder is a local download cache that does not belong in Git, and that `.calavera/artifacts.lock.json` and `.calavera/packages/` are the files to commit. When the block is removed, the dry run says it is removed because the recipe selects no artifacts and `.calavera/cache/` does not exist.

The `artifacts install`, `artifacts update`, and `artifacts status --check-updates` commands can also write to the cache, but they do not plan `.gitignore` blocks. The next apply adds the block, because the folder then exists. Amendment 2 changes this.

No C8 test changes, for the reasons Decision 7 gives.

## Amendment 2: The `artifacts` Commands Write the Cache Block

- **Date:** 2026-11-17
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/960

Amendment 1 left the cache block to `apply`, so a project that only ran `artifacts install`, `artifacts update`, or `artifacts status --check-updates` showed `.calavera/cache/` in `git status` until its next apply. The owner decided on 2026-11-17 that those commands write the block themselves. `artifacts doctor --check-updates` shares the status code, so it does the same.

- Each command plans the block with the planner and the lines apply uses, before it resolves any package, so an edited block stops the command, and its dry run, before anything is written, exactly as Decision 2 describes for apply. The conflict message names the command to run again.
- The commands plan only the `artifact-cache` block. The integrations' blocks and their records belong to apply, so the commands pass them through unchanged, and they never remove the cache block.
- Each command commits the block and its record in an artifact transaction of its own, right after planning them and before it contacts the registry. A cache that the registry fills is therefore ignored even when the command fails afterwards, and the block and its record stay in place after such a failure. `artifacts status --check-updates` plans the block only while it has a lock entry or a selection to check.
- A block that is already in the file with the declared lines but has no record keeps its bytes and gains its record, as it does in apply.
- A dry run writes nothing. It still formats the state record it would write, so it stops where the command would when the project's formatter cannot load (#838). `artifacts status --check-updates --dry-run` resolves through a temporary cache, as the install dry run already did.
- A conflict about a broken marker, like a conflict about an edited block, names the command to run again.
- When a command adds the block, it prints the pointer apply prints, and its dry run prints the block's lines.
