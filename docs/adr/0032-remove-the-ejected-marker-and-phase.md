# ADR-0032: Remove the `ejected` Marker and Phase, and Keep the Last Record After Any Failed Removal

- **Status:** Accepted (2026-12-24, Schalk Neethling, on #1601)
- **Date:** 2026-12-23
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1601
- **Code references:** Code is cited by file and symbol, not by line number.
- **Decides:** how the direction of ADR-0030, Decision 6, is carried out. `eject` no longer writes the `ejected` block into `.gitignore`, `apply` no longer removes it, and the `ejected` phase is gone, so a project without a recipe, a state, or a lock entry reads as `unmanaged`. `eject` now deletes its last record only when every other removal succeeded, whatever the item. The `phase` field of the MCP tool `artifact_status` loses the value `ejected`, and its `phaseNotes` field, which held only notes about the block, is removed. `eject --json` loses `ejectedBlock`. The changeset is a major bump.

## Context

ADR-0030, accepted on 2026-12-23, makes `eject` final, so nothing needs to remember that a project was ejected. Its Decision 6 removes the marker that ADR-0017, Amendment 5, defines and the phase that ADR-0020 derives from it. Its Decision 10 makes this item 3 of six and asks for its own ADR, because the change is a removal and because it narrows an output field of a public MCP tool (ADR-0018, Decision 6).

The block did a second job that is easy to miss. `eject` wrote it just before it deleted its last record, and kept that record when the block was not written. The block was not written after any failed removal, so a failed removal of, for example, `AGENTS.md` kept the state only through the block. Removing the block alone would let a run that failed partway delete every record.

That protection also had three gaps, because it applied only when `eject` planned a block:

- `.gitignore` already held a complete block, for example in a project that was ejected, set up again with `init`, and ejected before any `apply`;
- `.gitignore` led to a file outside the project;
- an `eject --yes` run left an item for an interactive approval.

## Decision

### 1. The marker goes

`eject` writes nothing into `.gitignore` except the removal of the `artifact-cache` block, and it creates no `.gitignore`. `apply` has no special case for the block. `packages/cli/src/ejected-marker.js` is deleted, with the parts of the planners and the summaries that served only the block: the `remove` option of `planGitignoreBlocks`, `fixedBlockIn`, and `fixedBlockProblem` in `packages/cli/src/ignore-lines.js`.

A block that an earlier release wrote stays in the person's `.gitignore`. As written, it holds only comments, so Git ignores no path because of it; any lines the person added inside it keep working. No command reads, changes, or reports it, in any state: a complete block, an edited one, and one with a broken marker are all plain text. An edited or broken block therefore no longer stops `apply` or `eject`.

### 2. The phase goes

`phaseFromRecords` in `packages/cli/src/project-phase.js` returns `unmanaged` for a project with no recipe, no state, and no lock entry. `unmanaged` is an error in both doctors, as `ejected` was, so no exit status changes. The `unmanaged` line keeps its words.

### 3. The last record stays after any failed removal

The last record is `.calavera/state.json`, or the lock when there is no state, or the recipe when there is neither. `executeEject` in `packages/cli/src/eject.js` removes it after every other item, and keeps it when any other removal failed or was skipped, whatever the item. The next `eject` plans what is left and removes it.

- **Which items count.** The rule covers the items the run set out to remove, so it holds for an approved run and for `--yes`. An item that `--yes` leaves for an interactive approval is not a failed removal, so what `--yes` leaves does not change here; item 4 of ADR-0030, Decision 10, changes it.
- **The temporary folder counts, although its removal comes late.** `eject` stages the package folders it removes in `.calavera/tmp/` (#1599), which can create that folder again after its own item was removed. `eject` therefore removes it once more, after every other item and before the last record, and a failure there keeps the record too.
- **A record that is already gone does not count.** When the person deletes the state while the list is on screen, the lock is the last record. Otherwise `eject` would protect a file that no longer exists and delete the one that does.
- **The other dependencies stay.** The lock still stays while a package folder it checks stays, and the `artifact-cache` block still stays while the cache it hides stays, whether or not either is the last record. The rule for the state, that it stays while the base skill or the `artifact-cache` block stays, needs no entry of its own, because the state is always the last record.
- **What the person sees.** The kept record is listed under "Skipped" with the reason and the remedy, and the run ends with the status `failed` and exit status 1.

### 4. The public output that changes

| Output                                                                        | Before                                             | After                              |
| ----------------------------------------------------------------------------- | -------------------------------------------------- | ---------------------------------- |
| `phase` in MCP `artifact_status`, `artifacts status`, both doctors (`--json`) | One of eight values                                | `ejected` is gone; use `unmanaged` |
| `phaseNotes` in `artifact_status`, `artifacts status`, and `artifacts doctor` | Notes about an edited, broken, or unreadable block | Removed; nothing replaces it       |
| `check: "marker"` in the `issues` of `doctor --json`                          | The same notes                                     | Removed; nothing replaces it       |
| `ejectedBlock` in `eject --json`                                              | The block and what the run did with it             | Removed; nothing replaces it       |
| `ignoreChanges` in `apply` and `dry_run_apply`                                | Could list the removal of the block                | Never lists it                     |

ADR-0030 names the narrowed `phase`. It does not name `phaseNotes`. That field goes too, because every note it could hold was about the block: a field that is always empty would be the kind of leftover that the removal rule in `AGENTS.md` forbids.

The `status` value `ejected` in `eject --json` is not the phase. It says that the run finished, and it stays.

### 5. The changeset and the release note

The changeset is a major bump for `create-project-calavera`. ADR-0018, Decision 6, counts removing an output field of a public tool as breaking, and a script or an agent that compares `phase` with `ejected` stops matching.

The release note says:

- `eject` no longer adds the `ejected` block to `.gitignore`, and an ejected project reads as `unmanaged`;
- code that reads `phase` compares with `unmanaged` instead of `ejected`, and code that reads `phaseNotes`, `ejectedBlock`, or the `marker` check drops it;
- a block that an earlier release wrote is inert, and the person can delete it, keeping any lines they added inside it;
- `eject` keeps its last record whenever another removal failed.

## How C8 holds

- **Only the CLI writes into projects.** `eject` stays CLI-only, and it writes less than before.
- **`dry_run_apply` is the approval boundary.** Unchanged. `eject` still removes only what its approved list names.
- **Local edits are preserved.** No command changes an earlier block, edited or not.
- **Artifacts are not written to `package.json`.** Unchanged.
- **Conflicts surface as a hard stop or a migration decision.** A failed removal still ends the run as failed, and a record always stays for the next run. An edited `ejected` block is no longer a conflict, because no command writes to it.

**One C8 test changes, which the owner approved on 2026-12-23 (#1601).** ADR-0030, "The tests that change", names no C8 test for this item. ADR-0024, Decision 8, Group 3, lists one that cannot pass as written: "an edited block or a broken marker stops apply before it writes anything" in `packages/cli/scripts/ejected-block.test.mjs`. It edits or breaks the `ejected` block and expects `apply` to stop, and ADR-0030, Decision 6, says that `apply` no longer reads that block. The property it guards, that such a block stops the dry run and `apply` before either writes anything in the project, still holds for every block Calavera manages. The test therefore moves to `packages/cli/scripts/eject-command.test.mjs` under the same title and uses the `artifact-cache` block, with the same comparison of the whole project. One assertion does not move: the refusal for the `ejected` block quoted none of the person's lines, while the refusal for a recorded block shows what the block holds, as ADR-0016, Decision 2, describes.

The other tests of the marker, the phase, and the notes go with them.

## Litmus test

Vite+ has no equivalent, because this is Calavera's own lifecycle.

## Consequences

**The doctors no longer tell an ejected project from one Calavera never managed.** Someone who left a doctor step in CI after `eject` reads that Calavera does not manage the project, not that `eject` removed it. ADR-0030 accepts this, because leaving is final.

**A lock without entries as the last record reads as `unmanaged`.** When it is all that a failed run kept, the doctors do not say that an `eject` is unfinished, as before this ADR. `eject` still finds the lock and finishes.

**More failed runs keep a record.** The three gaps in the Context are closed.

**`eject` can leave an empty `.gitignore`.** This happens when the `artifact-cache` block was all the file held, for example because `apply` created the file. Before, the `ejected` block took its place, so the file was never empty. #1602 decides whether an empty file goes too.

## Alternatives considered

- **Keep `phaseNotes` as an empty list.** This would avoid removing a field, but the field could never hold anything again. Rejected under the removal rule.
- **Remove an earlier block during `apply` or `eject`.** This would tidy old projects, but Calavera would keep reading text it no longer writes. ADR-0030, Decision 6, already settles that the block stays as inert text.
- **List each item the last record depends on.** `dependsOn` could name every kind for each record. A new kind of item would then be unprotected until someone added it, so the rule counts any failed removal instead.
