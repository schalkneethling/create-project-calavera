# ADR-0033: `eject` Removes Everything It Lists, in Every Folder of the Workspace

- **Status:** Proposed (2026-12-24)
- **Date:** 2026-12-24
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1602
- **Code references:** Code is cited by file and symbol, not by line number.
- **Decides:** the specific change for item 4 of [ADR-0030](./0030-a-project-is-managed-by-calavera-or-not.md), Decision 10, which sets the direction in its Decisions 4, 6, and 8. Approving the list removes every item on it, edited or not, with or without `--yes`, in every folder of the workspace. The marker lines around blocks that stay are removed, and the planners no longer add a line the file already holds. This ADR settles how the workspace is found, what `eject` never touches, what the check before removal reads, the order of removal, every stop, the output, the tests, the changeset, and the release note.

## Context

ADR-0030 decided what `eject` removes. It left open how. Three facts make the details matter:

- **A mistake cannot be undone.** `eject` deletes files the person may have edited, and Git does not hold all of them.
- **`--yes` protects the person today.** It leaves every item that no record covers. Once `--yes` removes everything on the list, the list and the check before removal are the only protection left.
- **The workspace widens the reach.** One run now deletes files in folders the person may not have in mind.

The code has gaps that are harmless or rare today and become dangerous with this change:

| Today, in `packages/cli/src/eject.js`                                                                              | What would happen once `--yes` removes everything                          |
| ------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| `eject --config .` lists the project folder itself as the recipe, and removal is recursive                         | The whole project is deleted                                               |
| `eject --config tsconfig.json` lists that file as the recipe                                                       | The person's file is deleted                                               |
| A folder at `.calavera/state.json` is listed as the state, and `--yes` removes it already                          | The folder and what it holds are deleted, although the list names one file |
| The check before removal reads only the kind of entry for the recipe, the state, the lock, and the plan            | An edit made while the list is on screen is lost                           |
| `.gitignore` is read as UTF-8 without a check, so a byte in another encoding is replaced when the block is removed | The person's own line changes; this happens today too                      |
| A workspace pattern such as `../shared`, or one that names a linked folder, finds a folder outside the workspace   | Files outside the repository are deleted                                   |

The rows about `--config`, the folder at the state's path, the encoding, and the patterns were confirmed by running the code on 2026-12-24. The first is a defect in the current code, not only a later danger: approving the list of `eject --config .` interactively deletes the project folder.

## Decision

### 1. What each kind of item does

"Removed" means after approval, or with `--yes`. The list still marks an item as edited when a record shows the edit.

| Item                                                                                                                                     | Today                                                                     | After this ADR                                                                                                            |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| Recipe, package folders                                                                                                                  | `--yes` leaves them                                                       | Removed                                                                                                                   |
| State, lock                                                                                                                              | `--yes` leaves them while an item it leaves needs them                    | Removed, one of them last (Decision 5)                                                                                    |
| Base skill, setup notes, a `.coderabbit.yaml` Calavera created                                                                           | `--yes` leaves an edited one                                              | Removed                                                                                                                   |
| `CALAVERA.md` and `AGENTS.calavera.md`                                                                                                   | `--yes` leaves an edited one                                              | Removed when the first line is Calavera's marker, edited or not; otherwise kept and reported as the person's (question 2) |
| Cache                                                                                                                                    | `--yes` leaves a linked one                                               | Removed; for a link, only the link                                                                                        |
| `artifact-cache` block in `.gitignore`                                                                                                   | `--yes` leaves an edited one                                              | Removed with every line inside it                                                                                         |
| Marker lines of any other block in `.gitignore` and `.vite-hooks/`                                                                       | Kept                                                                      | Removed; the lines between them stay (Decision 6)                                                                         |
| Calavera's section in `AGENTS.md`                                                                                                        | An edited one is kept and reported                                        | Removed with every line inside it, the reference to `CALAVERA.md` included                                                |
| Calavera's `calavera` MCP entry                                                                                                          | `--yes` leaves it when removal changes the layout of the rest of the file | Removed; the list still says that the layout changes                                                                      |
| `.calavera/.staging/`, `.calavera/.transactions`                                                                                         | Removed; the check reads the kind of entry                                | Removed; the check reads the contents, and the list says `.transactions` may hold backups                                 |
| `.calavera/tmp/` with only Calavera's files                                                                                              | Removed                                                                   | Removed                                                                                                                   |
| `.calavera/tmp/` that also holds something Calavera did not write                                                                        | Interactive approval deletes the whole folder; `--yes` leaves all of it   | Calavera's plans and leftovers go; the rest stays, with the folder's `.gitignore`, and is listed as kept (question 1)     |
| A file or folder in `.calavera/` that Calavera did not write                                                                             | Kept and listed                                                           | Unchanged                                                                                                                 |
| A `.gitignore`, as a regular file, that is blank once Calavera's text is gone                                                            | Kept, empty                                                               | Deleted, and the list says so (question 3)                                                                                |
| Empty folders an interrupted run left, such as `.calavera/packages/<id>/`                                                                | Kept and listed, or left without a word                                   | Listed and removed (Decision 5)                                                                                           |
| The transaction lock's leftovers of a stopped command (`artifact-transaction.lock` and the temporary files beside it)                    | Kept and listed as the person's                                           | Removed as Calavera's own (Decision 7)                                                                                    |
| An edited whole-file `AGENTS.md` from an earlier release, guidance with only a marker, an MCP entry that is the person's, `package.json` | Kept and reported                                                         | Unchanged                                                                                                                 |

`selectEjectItems` and the fields it needs are deleted. There is no selection anymore: the list is what goes.

An empty `AGENTS.md` keeps the rule of ADR-0034, Decision 3: it goes only when the state records that Calavera created it. A JSON harness file that is left as `{}` stays, as today.

### 2. Which folders belong to the project

Two folders belong to the same project when a workspace root lists one of them as a member. `eject` starts in its folder and follows that relation up and down until it finds no new folder. The result is the same from every folder of the workspace, because the relation does not depend on the direction.

```text
repo/                     workspaces: packages/*
├─ packages/app/          workspaces: plugins/*   (a member and a root)
│  └─ plugins/one/        a member of app
├─ packages/lib/          a member of repo
├─ packages/vendor/.git   a submodule: outside
└─ examples/demo/         listed by no root: a project of its own
```

Run in `repo`, `app`, `one`, or `lib`, `eject` covers those four folders. Run in `demo`, it covers only `demo`.

ADR-0030, Decision 4, walks up to the nearest folder that `isWorkspaceRoot` recognizes. This ADR refines that in one case (question 5): when the nearest root does not list the folder but a higher one does, the higher one counts. Otherwise the root would include the member while the member would not include the root. Item 6 finds the mode of a project with the same function, so the two never disagree about which folders belong to it.

A folder counts as a member of a root only when all of these hold:

- **It is below that root.** A `../shared` pattern finds no member.
- **No link leads to it.** No folder between the root and the member, the member included, is a symbolic link. `firstLinkedFolder` in `packages/cli/src/artifact-lifecycle.js` tests this folder by folder, because comparing paths as text would mistake `Packages/app` for a link on a file system that ignores case. Folders are then made unique by their real paths.
- **It is in the same Git repository as that root.** `findRepositoryRoot` in `packages/cli/src/repository-root.js` gives the same answer for both. A submodule, a linked worktree, and a nested clone each have a `.git` of their own, so they are outside. Run inside a submodule, `eject` therefore covers the submodule and never the repository around it.

A folder that a root lists and that fails one of these tests is outside. When it has a footprint, `elsewhere` names it with the reason, and the remedy is to run `eject` there. As today, `elsewhere` also names a footprint at the root of the Git repository when that folder is not part of the project, for example when `eject` runs in `examples/demo`.

**Without Git**, there is no repository edge. The same relation still bounds the project, because a folder joins only when a root lists it, and a member with its own `.git` stays outside (question 4).

`pnpm-workspace.yaml` is read first and `workspaces` in `package.json` second, as `ejectFootprintElsewhere` reads them today. A `package.json` or a `pnpm-workspace.yaml` that exists and cannot be read or parsed stops `eject` before it removes anything, because `eject` cannot know which folders belong to the project. This replaces the silent choice of `workspacePackagePatterns`, which treats an unreadable file as absent, for `eject` only. The exception is a `package.json` in a folder where `pnpm-workspace.yaml` already answers the question: it is reported, as today.

### 3. What `eject` never touches

These rules hold for each folder of the project. They are the answer to "can it delete something the list did not show?".

- **One test of the location, for every item.** `eject` resolves the real path of the folder that holds the item. That real path must be inside the item's own project folder, and `findRepositoryRoot` must give the same answer for both. Otherwise the item is kept and reported. The test applies to deletions, edits, and `--config` alike, whether or not a link is involved, so it also covers an `.agents/` that is a submodule. Today a path that leads out is the stop "Eject path must stay inside the current project workspace" for deletions and a report for edits. In a workspace, that stop would let one linked `.agents/` in one member block every folder.
- **A link is removed, never followed.** When a path Calavera deletes is itself a link, only the link goes. This now includes a link at `.calavera`, at `.calavera/packages/`, or at a package folder; `eject` keeps the last two today. Where `eject` has to read the file to know whether it is Calavera's, as for `CALAVERA.md` and `.coderabbit.yaml`, a link it cannot read through is kept and reported, as today.
- **A linked `.calavera` is one item.** `eject` removes the link and says where it leads, because the folder it leads to stays. It reads nothing through the link: no record, no pending transaction, and no lock. The link takes the place of the state in the order of removal, so it goes last.
- **An edit through a link stays in the folder.** An edited file, such as `.gitignore`, must also have its own real path pass the test of the location. When a path leads to a file or folder that another folder of the project already plans, such as an `AGENTS.md` shared by the root and a member, that folder's item covers it, whichever of the two is the link, and nothing is reported.
- **Another repository is never removed.** When a folder `eject` would delete has a `.git` in it at any depth, the item is kept and reported with that path. This covers a clone someone made inside a package folder or `.calavera/.staging/`.
- **Something of another kind is kept and reported.** A folder where Calavera writes a file stays, because the list would name a file and not what the folder holds. A regular file where Calavera writes `.calavera/packages/`, a folder below it, or `.calavera/tmp/` stays too.
- **A file that is not UTF-8 is never rewritten.** It is kept and reported with the lines to remove by hand. This test comes before a harness file is parsed.
- **One file is written once.** `withoutSharedFiles` compares the real paths of the edits of all folders, not only of one. Edits of different kinds that lead to one file are kept and reported, as today.
- **A `.gitignore` that is a link to nothing, or a folder, holds no text of Calavera's.** It is no item and no error. Today `eject` stops with a bare `ENOENT` or `EISDIR`.

When `eject` keeps the state, the lock, or the recipe under one of these rules, the project is still managed. The run then ends as `failed` with exit status 1 and names that record, because `ejected` would be false.

**The recipe.** `calavera.config.json` is an item in every folder. `--config <path>` adds one more file, in the folder `eject` runs in. `eject` stops before anything else unless all of these hold:

- the path passes the test of the location, and does not lie in `.calavera/` or in another folder of the project;
- it is a regular file, or a link to one;
- `recipeFromJSON` in `packages/cli/src/index.js` accepts the content, which has the field `integrations` or `ai`.

The refusal of `package.json` stays. Two spellings of one path, such as `./calavera.config.json`, are one item. `calavera.config.json` itself needs no test of its content, because its name is Calavera's.

### 4. The list and the check before removal

The list groups the items by folder. A heading names the folder relative to the root of the project, and `.` is the root. Folders without anything to say are left out. Above the groups, the list says how many folders it covers, and it names the folder `eject` ran in when that folder is not the root, because that person may not expect the rest.

After approval, `eject` reads every item of every folder again. When one item changed, nothing is removed in any folder, and the message names the folder and the item. The removal starts directly after that check.

| Item                                                                                                                     | What the check reads                                                                       |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Recipe, state, lock, apply plan and its temporary files, guidance files, setup notes, `.coderabbit.yaml`, lock leftovers | The bytes                                                                                  |
| Shared files that are edited (`.gitignore`, `AGENTS.md`, hook scripts, harness files)                                    | The bytes                                                                                  |
| Package folders, base skill, `.calavera/.staging/`, `.calavera/.transactions`, `.calavera/tmp/`                          | Every name at every depth, its kind, the hash of every file, the target of every link      |
| Cache                                                                                                                    | Nothing more (ADR-0030, Decision 6), because it holds only copies Calavera can fetch again |
| Empty folders                                                                                                            | Nothing: `rmdir` refuses a folder that is no longer empty                                  |

For every item, the check also reads the kind of entry, the target of a link, and the real path, as `entryIdentity` does today. A parent folder swapped for a link to identical content therefore counts as a change.

One function computes the value for the third row. It extends what `packageCopyHash` hashes with links, empty folders, and kinds. An entry it cannot read stops the run, except in `.calavera/tmp/`, which is kept and reported, as today.

The state, the lock, and the plan can change through Calavera itself, for example when another command runs while the prompt waits. Decision 7 closes that case for `eject`.

**Edits that `eject` cannot detect.** No record covers the contents of `.calavera/.staging/`, `.calavera/.transactions`, `.calavera/cache`, or the files in a package folder outside its payload, so the list cannot mark an edit there. This ADR adds no record for it. The list says that edits cannot be detected, as today. The check above catches every change made after the list, except inside the cache, which ADR-0030 accepts. In `.calavera/tmp/`, a file Calavera did not write stays; an edit inside one of Calavera's own files there is removed with it.

### 5. The order, and the last record of each folder

`eject` works folder by folder, members first in the order of their paths and the root of the project last. Within a folder, `STEP_ORDER` stays as it is, with the edits of hook scripts in the same step as the other shared files.

```text
packages/app:  cache → .gitignore → recipe, skill, guidance, hooks, … → package folders → lock → state
packages/lib:  the same
.           :  the same
```

- **Each folder keeps its own last record.** ADR-0032, Decision 3, applies to each folder separately. A failure in `packages/app` keeps the state of `packages/app` and does not stop or change any other folder (ADR-0030, Decision 4).
- **The run then ends as `failed`,** with exit status 1. The report names each failed item, its cause, and the remedy: fix the cause and run `eject` again from any folder of the workspace.
- **The next run finds what is left,** because the folders are found through the workspace files of the package manager, not through Calavera's records.
- **Empty folders are items.** After the last file goes, `eject` removes the folders it emptied. An interrupted run can stop between the two, and today such an empty folder stays forever, because `eject` reports it as the person's. An empty `.calavera/`, an empty folder below it where Calavera writes, and an empty `.agents/calavera/` are therefore listed and removed. No file is lost, because an empty folder holds none.

### 6. The marker lines

`eject` looks in the `.gitignore` of each folder and in the files directly in its `.vite-hooks/`, linked ones included, for the text `calavera:<id>:start` or `calavera:<id>:end` anywhere in a line. For every ID it finds, `findBlock` in `packages/cli/src/utils/marked-block.js` decides:

| What `findBlock` finds                                  | What `eject` does                                                                         |
| ------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| One start line and one end line, in that order          | Removes those two lines; every line between them stays, byte for byte                     |
| A changed marker line, a missing one, or a repeated one | Keeps every line of the block and reports it with the remedy to delete the marker by hand |
| The block `artifact-cache`                              | Removes the block whole; a broken marker stops `eject`, as today                          |
| The block `ejected` of an earlier release               | Nothing: ADR-0032 makes it plain text                                                     |

The ID does not have to be in the catalog or in the state, because an integration an earlier release offered can have left a block. All edits of one file are one item, so `.gitignore` is listed once, with every line that goes. A script keeps its mode and its line endings. When a marker of another block lies inside the `artifact-cache` block, `eject` stops like it does for a broken marker, because removing the block would remove half of the other one.

**The planners skip a line that is there.** `planGitignoreBlocks` in `packages/cli/src/ignore-lines.js` and `planViteHookBlock` in `packages/cli/src/ai/vite-hook-blocks.js` compare each line they would add with the lines outside Calavera's blocks. The comparison is exact, apart from the line ending.

- A line that is already in Calavera's own block stays there. No line moves, so no existing project changes.
- When only some lines are missing, the block holds only those.
- When no line is missing, Calavera writes no block and records none. A recorded block whose every line the person has since removed from it, and which the file holds elsewhere, is dropped with its record.
- This holds for every block, `artifact-cache` included, and for managed and not-managed runs.

The dry run and the summary list each skipped line as already there. When a later line in `.gitignore` is `!` followed by the same pattern, ignoring a slash at its start or end, they name that line and do not call the path ignored. They do not evaluate other patterns, so a broader negation such as `!reports/` after `reports/mutation/` is not named.

This changes one sentence of ADR-0016, Decision 2, which says that apply does not leave a line out because the person's own lines list it. A trial of this rule in both planners broke none of the 1,443 tests in the files that name `.gitignore` or `.vite-hooks`.

`.claude/settings.json` needs no change. It has no markers, and its planner already leaves a group alone that is equal to its own.

### 7. The transaction lock and a pending transaction

[#1425](https://github.com/schalkneethling/create-project-calavera/issues/1425) reports that `eject`, `clean`, `agent-init`, and the doctors ignore the artifact transaction lock. This ADR takes in the part about `eject` (question 6). Without it, an `eject --yes` in one member could delete the state under an apply that runs in another.

- A run that removes takes the lock in every folder of the project that has a real `.calavera/` of the same repository, through `withArtifactTransactionLock`, before the recovery and until its last removal. It holds the locks while the prompt waits.
- When a running command holds one of them, `eject` releases the ones it took and stops before it lists anything. The message and the remedy are the ones the lock gives today, with the folder, also for a lock that names no command or one on another computer. The lock never waits, so two runs cannot block each other forever.
- A dry run and a refused run take no lock, because they write nothing. They stop with the same message when a running command holds one, because the list would show a half-written project.
- `eject` knows the lock file and its temporary files as Calavera's own. It lists the ones a stopped command left, and never its own.
- `.calavera/` itself goes after the lock is released, because the lock lives in it.

The lock and the recovery read their paths relative to the current folder today, as `planEject` and `executeEject` do. All of them take the folder as an argument instead, so `eject` never changes the working directory of the process.

The lock is reentrant for one chain of calls. [#1604](https://github.com/schalkneethling/create-project-calavera/issues/1604) can therefore run this removal inside an apply that holds the lock. `clean`, `agent-init`, and the doctors stay in #1425.

A pending transaction is recovered in each folder before that folder is planned, as today. A dry run and a refused run stop instead and name every folder that has one. A recovery that fails stops the whole run before any removal. Folders that were already recovered stay recovered, and the message names them.

### 8. Every stop, with its remedy

Each stop comes before anything is removed in any folder. Each message names the folder, and running `eject` again is always the last step of the remedy.

| Stop                                                                                               | Remedy                                                                          | New                     |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------- |
| No `--yes`, and `--json` or no terminal                                                            | Read the printed list, then pass `--yes`                                        | No                      |
| `--config` names `package.json`                                                                    | Pass the recipe's path, or leave `--config` out                                 | No                      |
| `--config` names something that Decision 3 does not accept as a recipe                             | The same                                                                        | Yes                     |
| A workspace file cannot be read or parsed                                                          | Repair the file                                                                 | Yes                     |
| A transaction lock cannot be taken                                                                 | The one the lock gives: wait for the command, or delete a lock no command holds | Yes                     |
| `.calavera/` is not writable, so the lock cannot be created                                        | Fix the permission                                                              | Yes                     |
| The project's formatter cannot be loaded, in a folder with guidance or a `calavera` MCP entry      | Install the dependencies                                                        | Only where it is needed |
| A pending transaction in a dry run or a refused run                                                | Run without `--dry-run`, in a terminal or with `--yes`                          | Names the folders       |
| A recovery fails                                                                                   | The remedy the recovery gives today                                             | No                      |
| A broken marker of `artifact-cache` or of the guidance section, or another marker inside the first | Repair or delete the marker lines                                               | Partly                  |
| A harness file cannot be parsed                                                                    | Repair the file                                                                 | No                      |
| A path cannot be inspected                                                                         | Fix the permission                                                              | No                      |
| An item changed after the list                                                                     | Read the new list                                                               | All folders             |

Everything else that `eject` cannot remove is kept and reported, and does not stop the run.

### 9. The output

`eject --json` changes shape, because a flat list cannot say which folder an item is in:

| Field                                                               | Before                                                                  | After                                                                         |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------- |
| `items`, `reported`, `kept`, `packageJson`, `rolledBackTransaction` | At the top level                                                        | In each entry of `folders`                                                    |
| `folders`                                                           | None                                                                    | `[{ directory, items, reported, kept, packageJson, rolledBackTransaction? }]` |
| `directory`                                                         | None                                                                    | Relative to the root of the project; `.` for the root                         |
| `outcome: "left"` and `keptRecord` on an item                       | What `--yes` leaves                                                     | Removed                                                                       |
| `matchesRecords` on an item                                         | Whether `--yes` removes it                                              | Removed; `edits` says whether the item was edited                             |
| `kind: "artifact-cache-block"`                                      | The block                                                               | Replaced by `gitignore`, one item for all edits of the file                   |
| `kind`                                                              | None                                                                    | Gains `hook-script`, `empty-folder`, `transaction-lock`, and `calavera-link`  |
| `elsewhere`                                                         | Every other folder of the workspace, and the root of the Git repository | Only folders outside the project, each with a `reason`                        |
| `ignoreChanges` in `apply` and `dry_run_apply`                      | `lines`                                                                 | Gains `skippedLines`, each with the negation, if any                          |

`package.json` is still never written. Its scripts that run Calavera and its development dependency are reported for each folder. `--help` says that `eject --yes` removes everything `eject --dry-run` lists.

### 10. The changeset and the release note

The changeset is a major bump for `create-project-calavera`: `--yes` deletes more, `eject` reaches more folders, and the JSON output changes shape. The base skill describes `eject`, so `@schalkneethling/calavera-skill-calavera` gets a patch bump.

The release note says:

> `eject` is final. Approving its list, or passing `--yes`, removes everything the list shows, including files you edited. Run `eject --dry-run` first, and save what you want to keep.
>
> In a workspace, `eject` covers every folder, whichever one you run it in. Submodules and other nested repositories are only reported.
>
> The `# calavera:<id>` marker lines in `.gitignore` and `.vite-hooks/` go too, and the lines between them stay. `apply` no longer adds a line that such a file already holds.
>
> `eject --json` groups its result by folder in `folders`, and `matchesRecords`, `keptRecord`, and the outcome `left` are gone.

The README, `docs/architecture/versioned-artifacts.md`, the skill, and `--help` change with the code. ADR-0015, ADR-0016, and ADR-0017 get dated notes that point here.

## How C8 holds

- **Only the CLI writes into projects.** `eject` stays CLI-only.
- **`dry_run_apply` is the approval boundary.** Its behavior does not change, and it reports more. For `eject`, the list is the boundary: nothing goes that it did not name, and any change the check finds after the list stops the run.
- **Local edits are preserved.** ADR-0030 narrows this for Calavera's own files and sections. The narrowing stops there: Decision 3 keeps everything outside Calavera's own paths, and the check in Decision 4 now reads the contents of the files that `--yes` used to leave.
- **Artifacts are not written to `package.json`.** Unchanged.
- **Conflicts surface as a hard stop or a migration decision.** Decision 8 lists each stop. A run that leaves a record ends as `failed`.

### Tests that ADR-0030 names

These change as ADR-0030, "The tests that change", describes for item 4:

- **What `--yes` leaves.** The tests that expect `leave`, `left`, `matchesRecords: false`, `keptRecord`, or "needs an interactive approval" now expect the item to be listed, with its mark, and removed. They are in `eject-plan.test.mjs`, `eject-command.test.mjs`, `eject-guidance.test.mjs`, `eject-coderabbit.test.mjs`, and `eject-last-record.test.mjs`, with the two cases of "when --yes keeps the state because … was edited, it keeps the cache block, and --check-updates writes nothing" in `artifact-cache-gitignore.test.mjs` and "--help says what --yes means for eject" in `eject-command.test.mjs`. All are in `packages/cli/scripts/`.
- **The edited section.** "an edited section is kept and reported, the current one and an earlier release's alike" in `eject-guidance.test.mjs` expects the removal, with every line outside the section unchanged.
- **The folder.** "run at a workspace root, eject names a footprint in a workspace package" and "workspace patterns follow the package managers: pnpm, exclusions, and path prefixes" in `eject-command.test.mjs` expect one list for the workspace. "run in a workspace package, eject removes only its own footprint and names the root's" does not change, because its root lists no members, so the two folders are two projects. A new test covers a member that is listed.

The test that an edited whole-file `AGENTS.md` is kept and reported, even after approval, does not change. Tests that only call `selectEjectItems` or read the old JSON shape on the way to another assertion change that call and keep the assertion.

### Tests that ADR-0030 does not name

`AGENTS.md` forbids changing a safety test to make a change pass, so each of these needs the owner's approval (question 7):

| Test in `packages/cli/scripts/`                                                                                     | Asserts today                                              | Would assert                                                                                                   | Property that still holds                      |
| ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `eject-plan.test.mjs`: "a footprint path that leads out of the project stops the plan"                              | A stop                                                     | The path is kept and reported, and the rest goes                                                               | Nothing outside the project changes            |
| `eject-plan.test.mjs`: "a symbolic link where a package folder would be is kept, not followed"                      | The link stays                                             | The link goes                                                                                                  | What it leads to is unchanged                  |
| `eject-plan.test.mjs`: "a packages entry that is not a folder, and an empty package ID folder, are kept and listed" | The link at `.calavera/packages` and the empty folder stay | Both go; a regular file there stays                                                                            | What the link leads to is unchanged            |
| `eject-plan.test.mjs`: "eject keeps what a linked .calavera leads to under tmp/, and lists it for approval"         | `.calavera/tmp` is listed and left by `--yes`              | The link `.calavera` is listed and goes                                                                        | The person's file behind the link is unchanged |
| `eject-guidance.test.mjs`: "an empty .agents/calavera that eject did not empty is left alone"                       | The folder stays                                           | The folder goes                                                                                                | No file is lost                                |
| `eject-mcp.test.mjs`: "--yes leaves an entry whose removal would change the layout of the rest of the file"         | `--yes` leaves the entry                                   | `--yes` removes it, and the list says that the layout changes                                                  | Every other server and key keeps its value     |
| `apply-plan-tmp.test.mjs`: "eject --yes finishes and keeps a .calavera/tmp/ it cannot read"                         | The folder and the recipe stay, and the run succeeds       | The folder and the state stay, and the run ends as `failed`, because package folders are staged in that folder | What `eject` cannot read is not deleted        |
| `eject-command.test.mjs`: "a package.json that cannot be read stops nothing and says why it is not reported"        | The run ejects                                             | The run stops and names the file                                                                               | `package.json` is unchanged                    |
| `eject-command.test.mjs`: "a failed removal skips the items that depend on it and counts both"                      | `.calavera/` is not writable, and the cache fails          | The same result, with the cache folder not writable instead, because the lock needs `.calavera/`               | A failed removal keeps what depends on it      |
| `eject-mcp.test.mjs`: "two deletes of one file are not a conflict, because the second finds it gone"                | `--config .calavera/state.json` is accepted                | `--config` is refused                                                                                          | One file is never planned twice                |
| `calavera-guidance.test.mjs`: "eject says why an edited CALAVERA.md needs approval"                                 | `# Mine` in `CALAVERA.md` is an edited item                | It is kept and reported as the person's own (question 2)                                                       | The person is told that the file may be theirs |

Three tests of a person's file in `.calavera/tmp/` keep their assertion about the file, and only stop calling `selectEjectItems`: "--yes keeps a file a person has at .calavera/tmp", "eject --yes keeps a file that arrives in .calavera/tmp/ while the plan is made", and "eject removes nothing when a file arrives in .calavera/tmp/ after the plan was made", all in `eject-plan.test.mjs`. The two tests of a folder at the plan's path in `apply-plan-cleanup.test.mjs` pass as they are.

These lists come from reading the tests, not from running them against the new code. If the implementation finds another C8 test that cannot pass, the work stops and a decision issue is opened.

### New tests

- One case for each kind of item that changes after the list, in the first and in another folder, with a comparison of the whole workspace before and after. One case adds a file outside a package folder's payload.
- One case for each rule of Decision 3, with a folder outside the repository that is compared before and after: a `..` pattern, a linked member, a linked parent, an `.agents/` that is a submodule, a nested clone in each folder `eject` deletes, `--config .`, `--config tsconfig.json`, a recipe in a submodule, and a folder in place of the state.
- The same result from the root, a member, and a nested workspace; a submodule that is only reported; and a run inside that submodule, which leaves the repository around it unchanged.
- `eject --yes` and an approved interactive run leave the same files behind.
- After `eject`, Git still ignores the paths of each integration, each hook still runs its line, and a later `apply` adds no line twice.
- A failure in one folder keeps that folder's last record only, and a second run from another folder finishes.

## Litmus test

Vite+ has no equivalent, because this is Calavera's own lifecycle (ADR-0030, "Litmus test").

## Questions for the owner

ADR-0030 already settles these, so this ADR does not ask about them: `--yes` removes edited items; the whole workspace leaves at once; an edited section in `AGENTS.md` goes; the markers go; the backups in `.calavera/.transactions` go after the list warns about them; the cache keeps its simpler check; submodules stay outside.

1. **A person's file in `.calavera/tmp/`.** Should `eject` keep it, even after interactive approval? _Recommendation: yes._ ADR-0030, Decision 9, says that `eject` removes the folder, but the file is not Calavera's, and `eject` already keeps such a file everywhere else in `.calavera/`. The folder's `.gitignore` then stays too, so that Git does not suddenly show the file.
2. **A `CALAVERA.md` the person wrote.** Should `eject` keep a `CALAVERA.md` whose first line is not Calavera's marker? _Recommendation: yes._ ADR-0034, Decision 2, leaves such a file alone as the person's own, and `eject` would delete it. The first line already decides for `.coderabbit.yaml`. The cost is that an edited copy without its first line stays and is reported.
3. **An empty `.gitignore`.** Should `eject` delete a `.gitignore` that is blank once Calavera's text is gone? _Recommendation: yes, shown in the list._ An empty file does nothing, and Calavera most likely created it. The cost is that a person's own empty `.gitignore`, to which only Calavera added lines, goes too. This reverses, for `eject`, ADR-0016, Decision 4, which keeps it.
4. **A workspace without Git.** Should `eject` still cover the whole workspace? _Recommendation: yes._ The workspace files alone say which folders belong together, and the alternative is a second rule for projects without Git.
5. **A member that only a higher root lists.** Should it belong to that root's workspace, although a nearer workspace root does not list it? _Recommendation: yes._ ADR-0030, Decision 4, looks only at the nearest root, so `eject` would cover the member from the root and not the root from the member.
6. **The transaction lock (#1425).** Should this item include the part about `eject`? _Recommendation: yes._ `eject` now deletes more, in more folders, and #1604 needs the two to work together. The rest of #1425 stays open.
7. **The eleven tests in the table above.** May they change as described? _Recommendation: yes._ Each keeps the property in its last column.

## Consequences

**A person can lose an edit with `eject --yes`.** ADR-0030 accepts this. The dry run, the mark, and the release note are the warning.

**A person in one member removes Calavera from all of them.** The list says so above the first group, and nothing goes before approval.

**One problem can stop the whole workspace.** A broken marker or an unreadable workspace file in one member stops every folder. The alternative, to go on without that folder, would leave the mix ADR-0030 rules out.

**Backups in `.calavera/.transactions` go with `--yes`.** After a recovery that failed partway, that folder can hold the only copy of a person's file. The list says so, but with `--yes` no person reads it before the removal.

**Rare text stays.** A changed marker, a script in another encoding, and a footprint behind a link that leads away are reported and left for the person.

**Some leftovers are not named.** The state does not record the path of a recipe, so a recipe under another name in a member stays, unless `eject` runs there with `--config`. A pattern such as `packages/*` skips linked folders and folders it cannot read, so `eject` does not report them.

**A short window remains.** A file that changes between the check and its own removal, while `eject` is already removing, goes unnoticed. A second read of each item would narrow that window, but it would also see `eject`'s own changes, such as the plan it has just removed from `.calavera/tmp/`.

**#1604 reuses the parts.** The list of one folder, the check, and the removal of one folder are separate from finding the workspace, so the cleanup of a not-managed run can call them for its own folder only.

## Alternatives considered

- **Keep the rules for what `--yes` leaves.** Not chosen: ADR-0030 settles it.
- **Remove each folder only when its own items are unchanged.** One change would then stop one folder and not the others. Not chosen: the approval covers one list, and a partly removed workspace is the mix ADR-0030 rules out.
- **Stop when any path leads outside.** Safe and simple, but one linked folder in one member would block the whole workspace, with no way around it.
- **Report a broken `artifact-cache` or guidance marker instead of stopping.** One stop fewer, and the same rule for every marker. Not chosen: Calavera's own block would stay after a run that says it is done, and the stop is a C8 conflict that ADR-0030 does not change.
- **Keep the marker lines when a hook script or `.gitignore` was edited.** Not chosen: the markers are Calavera's text whatever surrounds them.
- **Record which file created `.gitignore`.** This would answer question 3 exactly, but only for projects a new release sets up, and it adds a field to the state for an empty file.
- **Evaluate `.gitignore` as Git does to find every negation.** Not chosen: `git check-ignore` needs a repository, and a second implementation of the pattern rules would be wrong in corner cases.
- **Search the whole repository for footprints.** Not chosen: a folder no root lists is a project of its own (ADR-0030, Decision 4).
