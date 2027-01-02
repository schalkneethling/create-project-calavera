# ADR-0033: `eject` Removes Everything It Lists, in Every Folder of the Workspace

- **Status:** Accepted (2026-12-26, Schalk Neethling, on #1602)
- **Date:** 2026-12-24
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1602
- **Code references:** Code is cited by file and symbol, not by line number.
- **Decides:** the specific change for item 4 of [ADR-0030](./0030-a-project-is-managed-by-calavera-or-not.md), Decision 10, which sets the direction in its Decisions 4, 6, and 8. Approving the list removes every item on it, edited or not, with or without `--yes`, in every folder of the workspace. The marker lines around blocks that stay are removed, and the planners no longer add a line the file already holds. This ADR settles how the workspace is found, what `eject` never touches, what the check before removal reads, the order of removal, every stop, the output, the tests, the changeset, and the release note.

> **Note (2027-01-02, #1425):** [Amendment 1](#amendment-1-eject-stops-while-another-calavera-command-runs) changes Decision 7 and adds one stop to Decision 8. `eject` stops while another Calavera command runs.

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

The rows about `--config`, the folder at the state's path, the encoding, and the patterns were confirmed by running the code on 2026-12-24. The first is a defect in the current code, not only a later danger: approving the list of `eject --config .` interactively deletes the project folder. The published versions 7.0.0 to 7.2.0 have it too ([#1612](https://github.com/schalkneethling/create-project-calavera/issues/1612)). Decision 3 fixes it in 8.0.0, in the same change that lets `--yes` remove everything. There is no separate 7.2.x release for it (owner decision, 2026-12-27).

## Decision

### 1. What each kind of item does

"Removed" means after approval, or with `--yes`. The list still marks an item as edited when a record shows the edit.

| Item                                                                                                                                     | Today                                                                           | After this ADR                                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Recipe, package folders                                                                                                                  | `--yes` leaves them                                                             | Removed                                                                                                                                                 |
| State, lock                                                                                                                              | `--yes` leaves them while an item it leaves needs them                          | Removed, one of them last (Decision 5)                                                                                                                  |
| Base skill, setup notes, a `.coderabbit.yaml` Calavera created                                                                           | `--yes` leaves an edited one                                                    | Removed                                                                                                                                                 |
| `CALAVERA.md` and `AGENTS.calavera.md`                                                                                                   | `--yes` leaves an edited one                                                    | Removed, edited or not, because Calavera generates them (question 2)                                                                                    |
| Cache                                                                                                                                    | `--yes` leaves a linked one                                                     | Removed; for a link, only the link                                                                                                                      |
| `artifact-cache` block in `.gitignore`                                                                                                   | `--yes` leaves an edited one                                                    | Removed with every line inside it                                                                                                                       |
| Marker lines of any other block in `.gitignore` and `.vite-hooks/`                                                                       | Kept                                                                            | Removed; the lines between them stay (Decision 6)                                                                                                       |
| Calavera's section in `AGENTS.md`                                                                                                        | An edited one is kept and reported                                              | Removed with every line inside it, the reference to `CALAVERA.md` included                                                                              |
| Calavera's `calavera` MCP entry                                                                                                          | `--yes` leaves it when removal changes the layout of the rest of the file       | Removed; the list still says that the layout changes                                                                                                    |
| `.calavera/.staging/`, `.calavera/.transactions`                                                                                         | Removed; the check reads the kind of entry                                      | Removed; the check reads the contents, and the list says `.transactions` may hold backups                                                               |
| `.calavera/tmp/`                                                                                                                         | Removed when it holds only Calavera's files; otherwise `--yes` leaves all of it | Removed whole; the list names each file in it that Calavera did not write (question 1), and each folder that looks like one an interrupted `eject` left |
| A file or folder in `.calavera/` that Calavera did not write                                                                             | Kept and listed                                                                 | Unchanged                                                                                                                                               |
| A `.gitignore`, as a regular file, that is blank once Calavera's text is gone                                                            | Kept, empty                                                                     | Deleted, and the list says so (question 3)                                                                                                              |
| Empty folders an interrupted run left, such as `.calavera/packages/<id>/`                                                                | Kept and listed, or left without a word                                         | Listed and removed (Decision 5)                                                                                                                         |
| The transaction lock (`artifact-transaction.lock`) and the temporary files beside it                                                     | Kept and listed as the person's                                                 | Removed as Calavera's own (Decision 7)                                                                                                                  |
| An edited whole-file `AGENTS.md` from an earlier release, guidance with only a marker, an MCP entry that is the person's, `package.json` | Kept and reported                                                               | Unchanged                                                                                                                                               |

`selectEjectItems` and the fields it needs are deleted. There is no selection anymore: the list is what goes.

**Generated files say that they are generated** (owner decision, 2026-12-25). `eject` removes these files with any edit in them, so each one warns the person first. `CALAVERA.md`, `.agents/calavera/mcp.md`, and the base skill's `SKILL.md` get this line as close to the top as their format allows, which is below the marker in the first and below the front matter in the last:

```md
<!-- Generated by Calavera. Do not edit this file by hand: Calavera replaces or removes it. -->
```

- The state, the lock, and the apply plan are JSON, which has no comments, so they get no line.
- `calavera.config.json` gets none, because a person may edit the recipe.
- `AGENTS.md`, `.gitignore`, and the hook scripts get none, because they are the person's files. The markers there already show which lines are Calavera's.
- The tooling Calavera installs, such as `lint-html.mjs`, gets none, because it stays after `eject` and is then the person's to change.

The bootstrap keeps its rule from ADR-0034, Decision 2: it does not overwrite an edited `CALAVERA.md`. The new texts are registered as `packages/cli/src/utils/earlier-guidance.js` requires, so a file without the line still counts as unedited.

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

**A parent workspace without anything of Calavera's is ignored** (owner decision, 2026-12-25). `eject` lists nothing there and changes nothing there. A workspace counts when any of its folders holds a state, a lock, or a recipe. A pending transaction counts too, because its recovery can bring a state back. Records behind a link at `.calavera` do not count, because `eject` reads nothing through that link. This asks whether there is something to remove, not whether Calavera manages the project, which item 6 decides from the state alone. A root without records of its own therefore still counts when another of its members has some, because an integration can be applied from each member and leave nothing at the root. When no folder of the workspace holds a record, `eject` covers only the folder it runs in.

A folder counts as a member of a root only when a pattern of the root names it and all of these hold:

- **It holds a `package.json` or one of the records above.** A folder that Calavera set up and that has no `package.json` would otherwise be left out without a word. Other folders that a pattern matches are only folders.
- **It is below that root.** A `../shared` pattern finds no member.
- **No link leads to it.** No folder between the root and the member, the member included, is a symbolic link. `firstLinkedFolder` in `packages/cli/src/artifact-lifecycle.js` tests this folder by folder, because comparing paths as text would mistake `Packages/app` for a link on a file system that ignores case. Folders are then made unique by their real paths.
- **It is in the same Git repository as that root.** `findRepositoryRoot` in `packages/cli/src/repository-root.js` gives the same answer for both. A submodule, a linked worktree, and a nested clone each have a `.git` of their own, so they are outside. Run inside a submodule, `eject` therefore covers the submodule and never the repository around it.

A folder that a root lists and that fails one of these tests is outside. When it has a footprint, `elsewhere` names it with the reason, and the remedy is to run `eject` there. As today, `elsewhere` also names a footprint at the root of the Git repository when that folder is not part of the project, for example when `eject` runs in `examples/demo`.

**Without Git**, there is no repository edge. The same relation still bounds the project, because a folder joins only when a root lists it, and a member with its own `.git` stays outside (question 4).

`pnpm-workspace.yaml` is read first and `workspaces` in `package.json` second, as `ejectFootprintElsewhere` reads them today. A `package.json` or a `pnpm-workspace.yaml` that exists and cannot be read or parsed stops `eject` before it removes anything, because `eject` cannot know which folders belong to the project. This replaces the silent choice of `workspacePackagePatterns`, which treats an unreadable file as absent, for `eject` only. The exception is a `package.json` in a folder where `pnpm-workspace.yaml` already answers the question: it is reported, as today.

### 3. What `eject` never touches

These rules hold for each folder of the project. They are the answer to "can it delete something the list did not show?".

- **One test of the location, for every item.** `eject` resolves the real path of the folder that holds the item. That real path must be inside the item's own project folder, and `findRepositoryRoot` must give the same answer for both. Otherwise the item is kept and reported. The test applies to deletions, edits, and `--config` alike, whether or not a link is involved, so it also covers an `.agents/` that is a submodule. Today a path that leads out is the stop "Eject path must stay inside the current project workspace" for deletions and a report for edits. In a workspace, that stop would let one linked `.agents/` in one member block every folder.
- **A link is removed, never followed.** When a path Calavera deletes is itself a link, only the link goes. This now includes a link at `.calavera`, at `.calavera/packages/`, or at a package folder; `eject` keeps the last two today. Where `eject` has to read the file to know whether it is Calavera's, as for `.coderabbit.yaml`, a link it cannot read through is kept and reported, as today. The same is true for a `.gitignore` or a hook script outside the project that `eject` cannot read. When `eject` cannot tell whether such a file is outside, it stops.
- **A linked `.calavera` is one item.** `eject` removes the link and says where it leads, because the folder it leads to stays. It reads nothing through the link: no record, no pending transaction, and no lock. The link takes the place of the state in the order of removal, so it goes last.
- **An edit through a link stays in the folder.** An edited file, such as `.gitignore`, must also have its own real path pass the test of the location. When a path leads to a file or folder that another folder of the project already plans, such as an `AGENTS.md` shared by the root and a member, that folder's item covers it, whichever of the two is the link, and nothing is reported.
- **Another repository is never removed.** When a folder `eject` would delete has a `.git` in it at any depth, the item is kept and reported with that path. This covers a clone someone made inside a package folder or `.calavera/.staging/`.
- **Something of another kind is kept and reported.** A folder where Calavera writes a file stays, because the list would name a file and not what the folder holds. A regular file where Calavera writes `.calavera/packages/`, a folder below it, or `.calavera/tmp/` stays too.
- **A file that is not UTF-8 is never rewritten.** It is kept and reported with the lines to remove by hand. This test comes before a harness file is parsed.
- **One file is written once.** `withoutSharedFiles` compares the real paths of the edits of all folders, not only of one. Edits of different kinds that lead to one file are kept and reported, as today.
- **A `.gitignore` that is a link to nothing, or a folder, holds no text of Calavera's.** It is no item and no error. Today `eject` stops with a bare `ENOENT` or `EISDIR`.

When `eject` keeps the state, the lock, or the recipe under one of these rules, a part of Calavera stays in the project. The run then ends as `failed` with exit status 1 and names that record, because `ejected` would be false.

**The recipe.** `calavera.config.json` is an item in every folder. `--config <path>` adds one more file, in the folder `eject` runs in. `eject` stops before anything else unless all of these hold:

- the path passes the test of the location, and does not lie in `.calavera/` or in another folder of the project;
- it is a regular file, or a link to one;
- `recipeFromJSON` in `packages/cli/src/index.js` accepts the content, which has the field `integrations` or `ai`.

The system must also read the path as its text says. For `link/../recipe.json`, the system follows the link before it goes up, and a check of the text alone would approve one file and delete another. A path with a slash after a file, such as `calavera.config.json/`, names no file at all. Both are refused, and the remedy is to pass the path of the recipe. The path is checked a second time after a pending transaction was rolled back, because the rollback can put something else there.

The refusal of `package.json` stays. Two spellings of one path, such as `./calavera.config.json`, are one item. On a file system that ignores case, a name that differs only in case, such as `Package.json`, gets the same refusal, and a file such as `calavera.md` is not `CALAVERA.md`. `calavera.config.json` itself needs no test of its content, because its name is Calavera's.

### 4. The list and the check before removal

The list groups the items by folder. A heading names the folder relative to the root of the project, and `.` is the root. Folders without anything to say are left out. Above the groups, the list says how many folders it covers, and it names the folder `eject` ran in when that folder is not the root, because that person may not expect the rest.

After approval, `eject` reads every item of every folder again. When one item changed, nothing is removed in any folder, and the message names the folder and the item. `eject` then lists every folder a second time, and stops in the same way when the second list has something that the first one did not, such as a state that arrived while the prompt waited, or when the folders of the workspace are not the same anymore. That second list runs the project's formatter, which can take a second or more, so `eject` then reads every item once more, and an edit made meanwhile stops the run too. The removal starts directly after that.

**Each file and each folder is compared once more right before it goes** (added on 2026-12-28 with #1604, ADR-0035, Decision 5). Deleting the cache comes first and can take a while, and an edited file is written with the text made for the list. `removeItems` therefore compares each of them again directly before it deletes or edits it, except the cache, which holds copies, and `.calavera/tmp/`, which the removal itself uses. A file that changed by then stays, its removal is reported as failed, and the last record of the folder stays with it. The other items still go, because the removal has already started. Of a link that is deleted, only the link itself is compared, because an earlier step can have changed the file it leads to.

| Item                                                                                                                     | What the check reads                                                                       |
| ------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------ |
| Recipe, state, lock, apply plan and its temporary files, guidance files, setup notes, `.coderabbit.yaml`, lock leftovers | The bytes                                                                                  |
| Shared files that are edited (`.gitignore`, `AGENTS.md`, hook scripts, harness files)                                    | The bytes                                                                                  |
| Package folders, base skill, `.calavera/.staging/`, `.calavera/.transactions`, `.calavera/tmp/`                          | Every name at every depth, its kind, the hash of every file, the target of every link      |
| Cache                                                                                                                    | Nothing more (ADR-0030, Decision 6), because it holds only copies Calavera can fetch again |
| Empty folders                                                                                                            | Nothing: `rmdir` refuses a folder that is no longer empty                                  |

For every item, the check also reads the kind of entry, the target of a link, and the real path, as `entryIdentity` does today. A parent folder swapped for a link to identical content therefore counts as a change.

One function computes the value for the third row. It extends what `packageCopyHash` hashes with links, empty folders, and kinds.

**An entry that `eject` cannot read** does not stop the run, because independent steps never stop the chain. The rule is the same for every item that is Calavera's by its path, `.calavera/tmp/` included:

1. The list shows the item with the note that its edits cannot be detected.
2. `eject` leaves that item whole and removes everything else.
3. The run ends as `failed`, names the item and the remedy, and keeps the last record of that folder, so a second run finishes.

An item that could be read at only one of the two times, when it was listed or at the check, counts as changed and stops the run. For a link, it does not matter that `eject` cannot read what it leads to, because only the link goes. A file whose contents decide whether it is Calavera's, such as `.gitignore`, still stops the run when it cannot be read, and so does a path that `eject` cannot inspect at all.

**A single file is removed as a file.** `eject` deletes it with `unlink`, which refuses a folder. A folder that takes the place of a listed file after the check is therefore never deleted.

The state, the lock, and the plan can change or arrive through Calavera itself, for example when another command runs while the prompt waits. The check catches that as it catches any other change.

**Edits that `eject` cannot detect.** No record covers the contents of `.calavera/.staging/`, `.calavera/.transactions`, `.calavera/cache`, or the files in a package folder outside its payload, so the list cannot mark an edit there. This ADR adds no record for it. The list says that edits cannot be detected, as today. The check above catches every change made after the list, except inside the cache, which ADR-0030 accepts.

### 5. The order, and the last record of each folder

`eject` works folder by folder, members first in the order of their paths and the root of the project last. Within a folder, `STEP_ORDER` stays as it is, with the edits of hook scripts in the same step as the other shared files.

```text
packages/app:  cache → .gitignore → recipe, skill, guidance, hooks, … → package folders → lock → state
packages/lib:  the same
.           :  the same
```

- **Each folder keeps its own last record.** ADR-0032, Decision 3, applies to each folder separately. A failure in `packages/app` keeps the state of `packages/app` and does not stop or change any other folder (ADR-0030, Decision 4).
- **The run then ends as `failed`,** with exit status 1. The report names each failed item, its cause, and the remedy: fix the cause and run `eject` again in the folder that failed. A run there always covers that folder, also when no record is left in the workspace.
- **The next run finds what is left,** because the folders are found through the workspace files of the package manager, not through Calavera's records.
- **Empty folders are items.** `eject` removes the folders it emptied before it removes the last record, so a folder that cannot go keeps that record. An interrupted run can stop between the two, and today such an empty folder stays forever, because `eject` reports it as the person's. An empty `.calavera/`, an empty folder below it where Calavera writes, and an empty `.agents/calavera/` are therefore listed and removed. No file is lost, because an empty folder holds none.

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

> **Note (2027-01-02, #1425):** [Amendment 1](#amendment-1-eject-stops-while-another-calavera-command-runs) changes this. `eject` stops while another Calavera command runs.

`apply`, `apply_recipe`, and the `artifacts` commands that write create `.calavera/artifact-transaction.lock` when they start and delete it when they end (#611). The file names the running process, so a second one of them stops instead of writing at the same time. `eject` ignores that file today ([#1425](https://github.com/schalkneethling/create-project-calavera/issues/1425)). It can therefore delete the state, the lock, and the package folders while an agent's `apply_recipe` still installs, and the apply then fails or leaves files that no record covers.

`eject` does not look for a running command, because the case is too rare (question 6). Whoever meets it runs `eject` a second time, and #1425 stays open.

- The lock file and the temporary files beside it are Calavera's own. `eject` lists and removes them, whoever holds the lock.
- A command that writes while the prompt waits changes or creates files, so the checks before removal usually find it (Decision 4).

A pending transaction is recovered in each folder before that folder is planned, and the recovery takes the lock while it runs, as today. A dry run and a refused run stop instead and name every folder that has one. A recovery that fails stops the whole run before any removal. Folders that were already recovered stay recovered, and the message names them.

The recovery, `planEject`, and `executeEject` read their paths relative to the current folder today. All of them take the folder as an argument instead, so `eject` never changes the working directory of the process.

### 8. Every stop, with its remedy

Each stop comes before anything is removed in any folder. Each message names the folder, and running `eject` again is always the last step of the remedy.

| Stop                                                                                               | Remedy                                                 | New                     |
| -------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ----------------------- |
| No `--yes`, and `--json` or no terminal                                                            | Read the printed list, then pass `--yes`               | No                      |
| `--config` names `package.json`                                                                    | Pass the recipe's path, or leave `--config` out        | No                      |
| `--config` names something that Decision 3 does not accept as a recipe                             | The same                                               | Yes                     |
| A workspace file cannot be read or parsed                                                          | Repair the file                                        | Yes                     |
| The project's formatter cannot be loaded, in a folder with guidance or a `calavera` MCP entry      | Install the dependencies                               | Only where it is needed |
| A pending transaction in a dry run or a refused run                                                | Run without `--dry-run`, in a terminal or with `--yes` | Names the folders       |
| A recovery fails                                                                                   | The remedy the recovery gives today, and no second one | No                      |
| A broken marker of `artifact-cache` or of the guidance section, or another marker inside the first | Repair or delete the marker lines                      | Partly                  |
| A harness file cannot be read or parsed                                                            | Repair the file                                        | No                      |
| A path cannot be inspected, or a file whose contents decide cannot be read                         | Fix the permission                                     | No                      |
| A symbolic link above an item, such as `.agents`, leads back to itself                             | Repair or remove the link                              | Yes                     |
| An item changed after the list                                                                     | Read the new list                                      | All folders             |

Everything else that `eject` cannot remove is kept and reported, and does not stop the run.

**What another command needs from these parts.** [#1604](https://github.com/schalkneethling/create-project-calavera/issues/1604) cleans up after a not-managed apply with the functions that list and remove, for one folder and one item at a time:

- The list returns a harness file that it cannot read or parse, with the reason and the remedy. The search for the folders of the project returns a workspace file in the same way. `eject` stops for either one, and another caller can go on without it.
- The caller passes the words that name the command, such as `eject stopped before removing anything`, so no message of an apply speaks of `eject`.
- `findProjectFolders` takes the option `createsManifest`, for a caller that is about to create the `package.json` of the folder it starts in. That folder then counts as a member when a pattern names it.

### 9. The output

`eject --json` changes shape, because a flat list cannot say which folder an item is in:

| Field                                                               | Before                                                                  | After                                                                                     |
| ------------------------------------------------------------------- | ----------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| `items`, `reported`, `kept`, `packageJson`, `rolledBackTransaction` | At the top level                                                        | In each entry of `folders`                                                                |
| `folders`                                                           | None                                                                    | `[{ directory, items, reported, kept, packageJson, rolledBackTransaction? }]`             |
| `directory`                                                         | None                                                                    | Relative to the root of the project; `.` for the root                                     |
| `outcome: "left"` and `keptRecord` on an item                       | What `--yes` leaves                                                     | Removed                                                                                   |
| `matchesRecords` on an item                                         | Whether `--yes` removes it                                              | Removed; `edits` says whether the item was edited                                         |
| `kind: "artifact-cache-block"`                                      | The block                                                               | Replaced by `gitignore`, one item for all edits of the file                               |
| `kind`                                                              | None                                                                    | Gains `hook-script`, `empty-folder`, `transaction-lock`, and `calavera-link`              |
| `elsewhere`                                                         | Every other folder of the workspace, and the root of the Git repository | Only folders outside the project, each with a `reason`                                    |
| `keptFolders`                                                       | None                                                                    | `[{ directory, reason }]`, the folders that `eject` could not read (ADR-0035, Decision 2) |
| `ignoreChanges` in `apply` and `dry_run_apply`                      | `lines`                                                                 | Gains `skippedLines`, each with the negation, if any                                      |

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
>
> The skills, subagents, and hooks you installed stay, edited or not, with their wiring. The only skill `eject` removes is Calavera's own.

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

`AGENTS.md` forbids changing a safety test to make a change pass, so each of these needs the owner's approval. The owner approved all of them (questions 1 and 7):

| Test in `packages/cli/scripts/`                                                                                          | Asserts today                                              | Would assert                                                                                                   | Property that still holds                      |
| ------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- | ---------------------------------------------- |
| `eject-plan.test.mjs`: "a footprint path that leads out of the project stops the plan"                                   | A stop                                                     | The path is kept and reported, and the rest goes                                                               | Nothing outside the project changes            |
| `eject-plan.test.mjs`: "a symbolic link where a package folder would be is kept, not followed"                           | The link stays                                             | The link goes                                                                                                  | What it leads to is unchanged                  |
| `eject-plan.test.mjs`: "a packages entry that is not a folder, and an empty package ID folder, are kept and listed"      | The link at `.calavera/packages` and the empty folder stay | Both go; a regular file there stays                                                                            | What the link leads to is unchanged            |
| `eject-plan.test.mjs`: "eject keeps what a linked .calavera leads to under tmp/, and lists it for approval"              | `.calavera/tmp` is listed and left by `--yes`              | The link `.calavera` is listed and goes                                                                        | The person's file behind the link is unchanged |
| `eject-guidance.test.mjs`: "an empty .agents/calavera that eject did not empty is left alone"                            | The folder stays                                           | The folder goes                                                                                                | No file is lost                                |
| `eject-mcp.test.mjs`: "--yes leaves an entry whose removal would change the layout of the rest of the file"              | `--yes` leaves the entry                                   | `--yes` removes it, and the list says that the layout changes                                                  | Every other server and key keeps its value     |
| `apply-plan-tmp.test.mjs`: "eject --yes finishes and keeps a .calavera/tmp/ it cannot read"                              | The folder and the recipe stay, and the run succeeds       | The folder and the state stay, and the run ends as `failed`, because package folders are staged in that folder | What `eject` cannot read is not deleted        |
| `eject-command.test.mjs`: "a package.json that cannot be read stops nothing and says why it is not reported"             | The run ejects                                             | The run stops and names the file                                                                               | `package.json` is unchanged                    |
| `eject-mcp.test.mjs`: "two deletes of one file are not a conflict, because the second finds it gone"                     | `--config .calavera/state.json` is accepted                | `--config` is refused                                                                                          | One file is never planned twice                |
| `apply-plan-tmp.test.mjs`: "eject --yes keeps .calavera/tmp/ while it holds a file Calavera did not write, and names it" | `--yes` leaves the folder                                  | `--yes` removes the folder                                                                                     | The list names the file before it goes         |

Three other tests of a person's file at or in `.calavera/tmp/` keep their assertion about the file, and only stop calling `selectEjectItems`: "--yes keeps a file a person has at .calavera/tmp", "eject --yes keeps a file that arrives in .calavera/tmp/ while the plan is made", and "eject removes nothing when a file arrives in .calavera/tmp/ after the plan was made", all in `eject-plan.test.mjs`. The two tests of a folder at the plan's path in `apply-plan-cleanup.test.mjs` pass as they are.

The owner approved one more change on 2026-12-26: "a linked parent folder retargeted to an identical copy after the plan stops the removal" in `eject-plan.test.mjs`. For a linked `.calavera`, the item and the message now name `.calavera`, because the link is one item (Decision 3). The stop and the unchanged project stay asserted, and the case of `.agents/skills` does not change.

The tests of #1603 in `calavera-guidance.test.mjs` came after this list was written. Three of them change as Decision 1 says: "an edited section stays and is reported", "an edited CALAVERA.md is listed as edited and removed only after approval", and "eject says why an edited CALAVERA.md needs approval". The list still marks the edit, and the item now goes.

These lists come from reading the tests, not from running them against the new code. If the implementation finds another C8 test that cannot pass, the work stops and a decision issue is opened.

### New tests

- One case for each kind of item that changes after the list, in the first and in another folder, with a comparison of the whole workspace before and after. One case adds a file outside a package folder's payload.
- One case for each rule of Decision 3, with a folder outside the repository that is compared before and after: a `..` pattern, a linked member, a linked parent, an `.agents/` that is a submodule, a nested clone in each folder `eject` deletes, `--config .`, `--config tsconfig.json`, a recipe in a submodule, and a folder in place of the state.
- The same result from the root, a member, and a nested workspace; a submodule that is only reported; and a run inside that submodule, which leaves the repository around it unchanged.
- `eject --yes` and an approved interactive run leave the same files behind.
- An edit made while `eject` reads the list a second time stops the run.
- The lock of a command that still runs is listed and removed.
- For each kind of item, an entry that cannot be read is listed and kept, the rest goes, and a second run finishes. An entry that becomes readable or unreadable after the list stops the run.
- `eject --yes` from a workspace member leaves an installed skill, subagent, and hook, one of each edited, byte for byte, with their wiring.
- Each path of `--config` that the system reads differently than its text, and a recipe that a folder replaces before and after the check.
- The functions that #1604 calls name the command that calls them in every message.
- Each generated Markdown file holds the line that says not to edit it.
- After `eject`, Git still ignores the paths of each integration, each hook still runs its line, and a later `apply` adds no line twice.
- A failure in one folder keeps that folder's last record only, and a second run from another folder finishes.

## Litmus test

Vite+ has no equivalent, because this is Calavera's own lifecycle (ADR-0030, "Litmus test").

## What the owner decided

ADR-0030 already settles these, so this ADR does not ask about them: `--yes` removes edited items; the whole workspace leaves at once; an edited section in `AGENTS.md` goes; the markers go; the backups in `.calavera/.transactions` go after the list warns about them; the cache keeps its simpler check; submodules stay outside.

### Settled by the owner on 2026-12-26

- **Question 1: a file in `.calavera/tmp/` that Calavera did not write.** `eject` removes the folder whole, after the list names that file. Such a file is rare. Two ways lead to one: a person or an agent saves a scratch file there because Git ignores the folder, or a program whose `TMPDIR` points there, which releases before #1599 advised for Bun, leaves one. ADR-0030, Decision 9, already says that `eject` removes the folder, and removing it whole needs no rule for its contents. The first version of this ADR recommended keeping the file.
- **Question 6: the transaction lock (#1425).** "No, too rare": `eject` does not check whether another Calavera command runs. This answer came after the one that accepted the check with this ADR, once the scenario was explained, so it replaces that one.
- **Installed artifacts.** The owner restated that `eject` never deletes the skills, subagents, and hooks a project uses, edited or not.

### Settled by the owner on 2026-12-25

The numbers are those of the first version, which the text above cites.

| Question                                                     | Answer                                                                                                                                   |
| ------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| 2. A `CALAVERA.md` without Calavera's first line             | It is a generated file that nobody should edit, so it goes, marked as edited in the list. Generated files say so at the top (Decision 1) |
| 3. A `.gitignore` that is blank once Calavera's text is gone | Deleted, and the list says so. This reverses, for `eject`, ADR-0016, Decision 4                                                          |
| 4. A workspace without Git                                   | `eject` covers the root and every member, as with Git                                                                                    |
| 5. A member that only a higher root lists                    | It belongs to that root's workspace, unless Calavera does not manage that workspace (Decision 2)                                         |
| 7. The tests that ADR-0030 does not name                     | They may change as the table describes. Aim for simplicity                                                                               |

## Consequences

**A person can lose an edit with `eject --yes`.** ADR-0030 accepts this. The dry run, the mark, and the release note are the warning.

**A person in one member removes Calavera from all of them.** The list says so above the first group, and nothing goes before approval.

**One problem can stop the whole workspace.** A broken marker or an unreadable workspace file in one member stops every folder. The alternative, to go on without that folder, would leave the mix ADR-0030 rules out.

**Backups in `.calavera/.transactions` go with `--yes`.** After a recovery that failed partway, that folder can hold the only copy of a person's file. The list says so, but with `--yes` no person reads it before the removal.

**Rare text stays.** A changed marker, a script in another encoding, and a footprint behind a link that leads away are reported and left for the person.

**Some leftovers are not named.** The state does not record the path of a recipe, so a recipe under another name in a member stays, unless `eject` runs there with `--config`. A pattern such as `packages/*` skips linked folders, so `eject` does not report them. It does name the folders that it cannot read, in `keptFolders` (ADR-0035, Decision 2).

**A link inside the project can lead to another project below it.** When `.agents` links to the `.agents` folder of a project that the workspace does not list, that folder lies in the same root and the same Git repository, so `eject` removes the base skill there. The list shows the path through the link, not the real one.

**`--config` can name a file that only looks like a recipe.** A recipe has no mark of its own, so any JSON object in the folder that has an `ai` or an `integrations` key and passes the recipe's validation is accepted. The list names the file before it goes.

**A member that cannot be entered is skipped without a word,** also when the workspace lists it by its name and not with a pattern. `eject` finds a member by the files in it, and it cannot see them there.

**Another protected branch after `eject` adds a second guard line.** `eject` leaves the line of the branch guard in the hook without its markers. An `apply` that protects another branch does not recognize that line, so it adds its own block, and the earlier line keeps protecting the earlier branch until the person deletes it.

**A short window remains.** A file that changes between the check and its own removal, while `eject` is already removing, goes unnoticed. The same is true for an `apply` that runs at the same time: it can fail, or leave files that a second `eject` removes. A second read of each item would narrow that window, but it would also see `eject`'s own changes, such as the plan it has just removed from `.calavera/tmp/`.

**A person's own `CALAVERA.md` goes.** Someone who wrote a file with that name before Calavera came loses it with `--yes`. The list marks it as edited.

**#1604 reuses the parts.** The list of one folder, the check, and the removal of one folder are separate from finding the workspace, so the cleanup of a not-managed run can call them for its own folder only.

## Alternatives considered

- **Keep the rules for what `--yes` leaves.** Not chosen: ADR-0030 settles it.
- **Remove each folder only when its own items are unchanged.** One change would then stop one folder and not the others. Not chosen: the approval covers one list, and a partly removed workspace is the mix ADR-0030 rules out.
- **Stop when an item cannot be read.** The accepted version did, except in `.calavera/tmp/`. Not chosen: one folder without a permission would block the whole workspace, and nothing is lost by leaving it.
- **Stop when any path leads outside.** Safe and simple, but one linked folder in one member would block the whole workspace, with no way around it.
- **Report a broken `artifact-cache` or guidance marker instead of stopping.** One stop fewer, and the same rule for every marker. Not chosen: Calavera's own block would stay after a run that says it is done, and the stop is a C8 conflict that ADR-0030 does not change.
- **Keep the marker lines when a hook script or `.gitignore` was edited.** Not chosen: the markers are Calavera's text whatever surrounds them.
- **Record which file created `.gitignore`.** This would answer question 3 exactly, but only for projects a new release sets up, and it adds a field to the state for an empty file.
- **Evaluate `.gitignore` as Git does to find every negation.** Not chosen: `git check-ignore` needs a repository, and a second implementation of the pattern rules would be wrong in corner cases.
- **Stop while another Calavera command runs.** The accepted version of this ADR checked the transaction lock before the list and again before the removal. Not chosen: the case is too rare for one more rule and one more message (question 6).
- **Take the transaction lock in every folder for the whole run.** The first version did this. Not chosen: it adds an order for taking and releasing the locks, needs a writable `.calavera/` in every folder, and blocks other commands while the prompt waits.
- **Search the whole repository for footprints.** Not chosen: a folder no root lists is a project of its own (ADR-0030, Decision 4).

## Amendment 1: `eject` Stops While Another Calavera Command Runs

- **Status:** Proposed
- **Date:** 2027-01-02
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1425

Decision 7 says that `eject` does not look for a running command, because the case is too rare (question 6). The kickoff of the release that adds `remove` ([#1705](https://github.com/schalkneethling/create-project-calavera/issues/1705)), which the owner approved on 2027-01-02, includes #1425 in full. Its exit condition says that `eject` stops and changes nothing while another command holds the artifact transaction lock. This amendment replaces the answer to question 6.

`eject` checks the lock and takes none of its own:

- It looks for a running command in every folder of the project before it lists anything, and twice in the check before removal (Decision 4). The first of those two comes before the comparison, so that the message names the command when its changes would also stop `eject`. The second comes after the list is made again, because that runs the project's formatter and takes time.
- When it finds one, it removes nothing in any folder. It stops with the message and the remedy that the lock gives to every other command, and, in a workspace, with the folder.
- A dry run and a refused run make only the check before the list. They stop too, because what they would list is still changing.
- A lock that does not name its command also stops `eject`, as it stops every command that takes the lock. The remedy is to delete it when no Calavera command runs.
- A lock whose command has ended stays an item that `eject` lists and removes, as do the temporary files beside the lock.
- Something other than a file at the path of the lock is not a lock. The rules for the list cover it (Decision 3).

Only the command `eject` makes the check. The functions that list and remove do not, because the cleanup of a not-managed run calls them while it holds the lock.

One gap stays. A command that starts after the last check, while `eject` is already removing, is not stopped. "Take the transaction lock in every folder for the whole run", under "Alternatives considered", would close it and stays rejected for the reasons given there.

`clean` and `agent-init` change one folder and rewrite its state, so they take the lock for their whole run, as `apply` does. A dry run of either takes no lock, and a running command alone does not stop it. It still stops at a pending transaction, as before. `clean` takes no lock when there is no `.calavera` folder, because there is nothing to clean.
