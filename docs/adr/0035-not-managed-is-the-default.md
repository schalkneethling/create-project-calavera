# ADR-0035: Not Managed Is the Default, and Only `--managed --new` Creates a Managed Project

- **Status:** Accepted (2026-12-26, Schalk Neethling)
- **Date:** 2026-12-24, revised 2026-12-26 with the owner's answers and ADR-0033, and 2026-12-27 against the merged code of #1600 and #1602 and with the owner's rule for the tests
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1604
- **Code references:** Code is cited by file and symbol, not by line number.
- **Decides:** the specific change for item 6 of [ADR-0030](./0030-a-project-is-managed-by-calavera-or-not.md), Decision 10, which sets the direction in its Decisions 1 to 4. The state gains one field, `managed`. One function finds the mode of a folder and of its workspace, and every command and tool asks it. An apply in a folder Calavera does not manage installs the tooling and then removes Calavera's own files, under one approval that the apply plan carries. `--managed --new` is the only way to start a managed project. ADR-0030 left seven points open, and [The seven answers](#the-seven-answers) lists how each was settled.

## Context

Today every `apply` manages the project it runs in. It keeps the recipe, `.calavera/`, and the marker lines around its blocks, and it writes a state that later commands read. No record says that a project is _not_ managed, because that case does not exist.

ADR-0030 makes it the default. A run then has to know the mode before it writes anything, because the two modes end differently: a managed run keeps Calavera's records, and a not-managed run deletes them. A wrong answer in one direction leaves files behind, which `eject` can remove. A wrong answer in the other direction deletes the records of a managed project. This ADR therefore spends most of its rules on the second mistake.

**What this ADR builds on.** The numbers are the items of ADR-0030, Decision 10.

| Item      | State on 2026-12-27           | What this ADR uses                                                                                      |
| --------- | ----------------------------- | ------------------------------------------------------------------------------------------------------- |
| 1 (#1599) | Merged                        | The plan in `.calavera/tmp/`                                                                            |
| 2 (#1600) | Merged (`d2e750d8`), ADR-0031 | Schema version 3 of the plan with `force` and `overwrites`, and the question of an apply without a plan |
| 3 (#1601) | Merged, ADR-0032              | The rule that the last record stays when a removal fails                                                |
| 4 (#1602) | Merged (`729afa7c`), ADR-0033 | `findProjectFolders`, `planEject`, `changedItems`, and `removeItems`                                    |
| 5 (#1603) | Merged, ADR-0034              | `CALAVERA.md` and the marked section in `AGENTS.md`                                                     |

**What ADR-0030 already settles, and this ADR does not reopen:** the default; `--managed` only before `--new`; no input for the mode in any MCP tool; recorded mode first, then the state's `profile` or a lock entry, then not managed; one mode per workspace, managed when any folder is; the skipped `skill-calavera`; the recipe outside the project that is read and not copied; the approval by list; the remedies after a failed install and a failed cleanup; the commands that stop in a not-managed folder; and the major version.

## Decision

### 1. The state records the mode in `managed`

`.calavera/state.json` gains one boolean, `managed`.

| Value   | Meaning                                                                                  | Written by                                                                 |
| ------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- |
| `true`  | Calavera manages this project                                                            | `--managed --new`, and every later write of the state in a managed project |
| `false` | A not-managed run started here and has not finished                                      | A not-managed apply, right before its first other write                    |
| Absent  | An earlier release wrote this state, or a bootstrap did in a project that is not managed | Not applicable                                                             |

- **A value that is not a boolean is an error.** `normalizeState` in `packages/cli/src/state.js` stops and names the file, as it does for other invalid fields. Reading `"managed": "yes"` as absent could turn a managed project into one whose records are deleted.
- **Every write takes the mode from the run, not from an earlier copy of the state.** `normalizeState` drops fields it does not know, so the field is added there. That is not enough. `applyRecipeHere` reads the state once near its start and builds every later state from that copy, and `stageArtifactInstall` reads it again and formats its text before its last check. A `managed: false` written in between would be lost, and the folder would then hold a `profile` and lock entries, which read as managed. Each function that builds a state therefore gets the mode as a parameter.
- **The state is replaced with a rename,** through `replaceText` in `utils/fs.js`, because a run that is killed during a plain write leaves half a file, and the mode with it. As with a plain write, a link to a file inside the project is followed, the file keeps its permissions, and a read-only state stops the run. Two things differ. The rename needs write permission for the folder, so a read-only `.calavera/` now stops `--init` and `clean`, which used to write into the file that was there. `--init` writes the state last, so it has already written its other files when it stops there. And a state with a second hard link is split: the new text gets a new file, and the other name keeps the old one. A run that is killed before the rename leaves `.calavera/state.json.<pid>.<uuid>.tmp`. No later run fails on it, and `eject` removes it as an item of the kind `state-leftover`.
- **A link at the state that leads to no file stops every command that writes the state:** `apply`, `update`, `clean`, `--init`, `artifacts install`, and `artifacts update`, with their dry runs. The error names the link and what to do, and nothing is written. `artifacts status` and `artifacts doctor` with `--check-updates` see no state there, so they write nothing. A rename replaces the file at the end of the link, and the file system gives the real path only of a file that exists. For any other link, Calavera would have to find that path itself, and a `..` after a folder link made it write to another place than the one it had checked. `refuseDanglingLink` in `utils/fs.js` is called both before the run and by the write.
- **Every state write in a managed project records `true`,** not only `apply`. `artifacts install`, `artifacts update`, `artifacts status` and `artifacts doctor` with `--check-updates`, `clean`, and `--init` write the state too. A project from an earlier release therefore gets the field from whichever of them runs first, and no longer depends on its `profile` or on a lock entry.
- **`false` never outlives the run that wrote it, unless that run failed.** The state is the last file the cleanup removes.

A mode field in the recipe or in `package.json` was not chosen. A not-managed run deletes the recipe, a recipe is shared between projects, and Calavera writes no records to `package.json`.

### 2. One function finds the mode

One function in a module of its own, `packages/cli/src/project-mode.js`, takes a folder and returns the mode, the folder that decided it, and the reason. No command reads `managed` on its own.

**For one folder,** the first rule that fits decides:

```text
.calavera/artifact-transaction.json exists? ....................... unknown (pending)
state exists but cannot be read, or is invalid? ................... unknown (unreadable)
state has managed: true ........................................... managed
state has managed: false .......................................... not managed
state has a profile ............................................... managed (earlier release)
state records installed tooling ................................... managed (earlier release)
lock exists but cannot be read, or is invalid? .................... unknown (unreadable)
lock has an entry ................................................. managed (earlier release)
anything else ..................................................... not managed
```

"Installed tooling" is an integration, a managed file, or an AI artifact other than the base skill. ADR-0030, Decision 4, names only the profile and the lock entry. The third signal keeps its promise that every project an earlier release manages stays managed, because some old projects have neither of the two (Decision 9) and would lose their records at the next approved apply. A bootstrap records no tooling, so the signal makes no bootstrapped project managed.

A lock is invalid here when it holds no list of artifacts. Its entries are not checked, because an entry of any shape shows that Calavera installed something, and the command that reads the lock afterwards names what is wrong with it. The lock is read only when the state does not settle the mode, so a merge conflict in the lock never changes the mode of a project that records it. "Exists" means that the folder has an entry with that name. `fileExists` cannot tell, because it also returns `false` for a dangling link or a file without read permission, and the project would then read as not managed.

A link at `.calavera` itself counts as a state that cannot be read, because Calavera reads nothing through it (ADR-0033, Decision 3). `apply` and the other commands that write already stop at such a link in the run's own folder, with their own message. So do `artifacts status` and `artifacts doctor` with `--check-updates`. These stops stay, and come before the mode is read. In another folder of the workspace, the mode is then unknown unless a managed folder is found, so a run never deletes the records of a workspace because of a link it did not follow.

**For a workspace,** the function reads the folder and every other folder of its workspace, and combines them:

1. When any folder is managed, the workspace is managed. This holds even when another folder is unknown, because nothing the unknown folder says could change the answer.
2. Otherwise, when any folder is unknown, the mode is unknown.
3. Otherwise, the workspace is not managed.

A folder that says `managed: false` beside a managed one is thus managed, and its next state write records `true` (ADR-0030, Decision 4).

**A workspace manifest that cannot be read is unknown too.** `workspacePackagePatterns` returns nothing when `pnpm-workspace.yaml` does not parse, so a monorepo with a merge conflict in that file would read as a single project without a managed member. The mode is therefore unknown when a `pnpm-workspace.yaml` or a `package.json` exists and cannot be read or parsed, on the way up and among the members. As in ADR-0033, Decision 2, a broken `package.json` does not count where a `pnpm-workspace.yaml` already names the members. Rule 1 still comes first: when a folder that can be read is managed, the workspace is managed.

**Any folder of a workspace that the search meets and cannot read makes the mode unknown.** That is the workspace root itself, each folder below it that a pattern names, the `.calavera` in such a folder, and each folder on the way to a match. The search skips such a folder without an error, so a managed member in it would go unseen, for example when a container created it as another user. The rule has no exception for a folder in a nested clone, or for one that an unrelated workspace above lists. Such exceptions were tried, and one of them made a managed project read as not managed. The price is a stop with a clear reason in those rare cases. `findProjectFolders` returns these folders in `unreadableFolders`, apart from the workspace files, because `eject` does not stop on them. It keeps them and names each one with the reason, in the text and in `keptFolders` of the `--json` result. The exception is a member with a `package.json` whose `.calavera` cannot be read: `eject` covers that member, so it stops before it removes anything and exits with status 1. The folders that cannot be read include a folder that can be listed but not entered, and a member whose Git repository cannot be told because its `.git` is a link that leads into a closed folder or back to itself. The error names the folder nearest to the root. The run's own folder has an unknown mode too when its repository cannot be told.

Two limits are known and accepted. In both, a managed member can read as not managed:

- **A pattern that leaves the workspace root and comes back through a wildcard,** such as `../*/packages/*`, when the folder above the root cannot be listed. The search does not check folders outside the root.
- **A `.calavera` that is a symbolic link into a folder that cannot be entered,** in a member without a `package.json`. The search does not follow the link, so nothing shows that the folder is a member.

**An unknown mode stops every command that would act on it,** before it writes. Calavera never guesses, because a wrong guess deletes records. The run's own folder is the exception for a pending transaction: `apply` recovers it first, as today, and then reads the mode. A transaction in another folder is not this run's to roll back, so the stop names that folder and its remedy.

**Which folder counts as the run's folder.** It is the folder apply writes in. Under `--manifest-choice apply-at-ancestor` that is the ancestor, and under `create-here` it is the folder the command ran in. When the run will create the `package.json` of that folder, the search matches the folder's path against the workspace's patterns. A search by `package.json` alone would miss a folder that becomes a member during the run, and a managed workspace would get tooling that no record covers. `findProjectFolders` takes the option `createsManifest` for this case.

**The workspace search** is `findProjectFolders` in `packages/cli/src/workspace-folders.js` (ADR-0033, Decision 2), and this item adds no second one, so `eject` and the mode never disagree about which folders belong together. That decision also covers a project outside a Git repository, and it leaves out submodules, nested clones, linked members, and patterns that lead out of the root. Such a folder is a project of its own and has its own mode.

**`eject` keeps its own test for which folders to cover.** It covers the whole workspace when any folder holds a state, a lock, a recipe, or a pending transaction (`holdsRecord` in `packages/cli/src/eject.js`). Records behind a link at `.calavera` do not count there. That test asks whether there is something to remove, and it is not the mode: after a failed cleanup the state says `managed: false`, and `eject` must still find it.

The search returns the workspace files it could not read in `unreadable`, beside the folders it found. `eject` stops on them. The mode does not, when a folder that was found is managed.

**The mode is read again in a not-managed run:** before the plan is compared, right before the first write (Decision 5, step 6), and around the last list of the cleanup, so also right before the first removal. A `git pull` during a long install can bring in a managed folder. When a reading in the cleanup is not "not managed", the run removes nothing, keeps its records, and says why.

**Examples.**

| The project                                                                                     | Mode                                     |
| ----------------------------------------------------------------------------------------------- | ---------------------------------------- |
| Applied by 7.2.0: the state has a `profile`                                                     | Managed                                  |
| `artifacts install` by 7.2.0 without an apply: the lock has an entry                            | Managed                                  |
| `--init` by 7.2.0, no apply yet: the state has neither                                          | Not managed                              |
| `init` only: a recipe, no state                                                                 | Not managed                              |
| A monorepo with a state in `packages/ui` and nothing at the root; the run starts at the root    | Managed; the dry run names `packages/ui` |
| The same monorepo, where the lock in `packages/ui` holds a merge conflict and the state is gone | Unknown; the run stops                   |

### 3. `--managed --new` records the mode first

**The order.** `newProject` in `packages/cli/src/index.js` does the following. Step 3 is new.

1. It runs `vp create` and finds the folder it scaffolded, as today.
2. It checks that Vite+ manages the scaffold, as today.
3. It finds the mode of the workspace the scaffold is in, and writes `managed: true` when the project is to be managed.
4. It copies the recipe, when `--config` names one.
5. It runs the bootstrap.

ADR-0030, Decision 3, has the bootstrap record the choice. Recording it one step earlier covers two cases that the bootstrap alone would miss:

- **A recipe without `skill-calavera`.** The bootstrap then writes no state (ADR-0026, Decision 5), so the choice would be lost and the first apply would remove the recipe.
- **A bootstrap that fails.** The remedy is to run `--init` again in the scaffold. `--init` cannot opt a project in, so a project whose mode was not recorded before the failure could never become managed.

**The write does not use the project's formatter.** The formatter may be what fails, for example when `vp create` did not install `vite-plus`. The file holds two short fields, and the next command that writes the state formats it. The write creates the file and never replaces one. When `--directory` names a folder that already holds a `.calavera/state.json`, the command stops, because the folder is not new to Calavera.

**Which mode the scaffold takes.** "Above" means a workspace whose root is not the scaffold itself. A new monorepo is its own workspace root, so `--managed --new` can create one.

| The scaffold is in                | `--new`                                 | `--managed --new`                                                                    |
| --------------------------------- | --------------------------------------- | ------------------------------------------------------------------------------------ |
| No workspace above it             | Records nothing                         | Records `true`                                                                       |
| A managed workspace above it      | Records `true`                          | Records `true`                                                                       |
| A not-managed workspace above it  | Records nothing                         | Stops after `vp create`, keeps the scaffold, copies no recipe, and runs no bootstrap |
| A workspace whose mode is unknown | Stops the same way and names the folder | Stops the same way and names the folder                                              |

**If the mode cannot be written,** the command stops. The scaffold stays and is not managed. The remedy is to fix the cause, remove the scaffold, and run `--managed --new` again, because no other command can record the choice. The same remedy holds when the process is killed between `vp create` and this write, and when `newProject` cannot tell which folder was scaffolded. Today that last stop says to run `--init` in the scaffold, and so does the refusal in a folder that already has a `package.json`. With `--managed`, both say that `--init` sets the project up without management.

**If the recipe cannot be copied after the mode was written,** the message no longer says that Calavera wrote nothing. The project is managed, and the remedy is to save the recipe there and run `--init --config calavera.config.json`.

**The confirmation.** `newProjectConfirmation`, which `--new --dry-run` also prints, says which way the project starts. With `--managed`: "Calavera keeps its recipe and its records in the project and manages its tooling." Without it: "The first apply installs the tooling and then removes Calavera's own files, including the recipe. To have Calavera manage the project, put `--managed` before `--new`."

**The misplaced flag.** `parseArgs` checks the tokens before it returns, so nothing runs:

| Command                               | Result                                                                                                                                  |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `--managed --new`                     | Accepted                                                                                                                                |
| `--new --managed`                     | Refused; the error prints the command with `--managed` before `--new` and every other token kept                                        |
| `--new vite:application -- --managed` | Accepted; the token after `--` goes to the template, and the project is not managed                                                     |
| `--managed` without `--new`           | Refused, as `--manifest-choice` is with a command that ignores it; the error says that only `--managed --new` creates a managed project |

The check for the second row looks at the tokens between `--new` and the next `--`, and matches exactly `--managed`.

### 4. What every command and tool does

"Unknown" is the outcome of Decision 2 when no folder is managed and one cannot be read. A workspace that holds both a managed and a not-managed folder is managed, so it has no column of its own.

| Command or tool                                                                            | Managed                                                    | Not managed                                                                                            | Unknown                                                                                             |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------- |
| `--new`                                                                                    | Records `true` in the new project                          | Records nothing                                                                                        | Stops after `vp create`                                                                             |
| `--managed --new`                                                                          | Records `true` in the new project                          | Records `true`, or stops in a not-managed workspace                                                    | Stops after `vp create`                                                                             |
| `--init`                                                                                   | As today; a state it writes has `true`                     | As today; writes no mode                                                                               | Stops                                                                                               |
| `init`                                                                                     | As today                                                   | As today                                                                                               | As today; it writes only a recipe                                                                   |
| `apply`, `init --apply`, `apply_recipe`                                                    | As today; records `true`                                   | Installs, then cleans up (Decision 5)                                                                  | Recovers its own transaction, then stops if still unknown                                           |
| `apply --dry-run`, `dry_run_apply`                                                         | As today; reports the mode                                 | Lists the installs and then the removals; reports the mode                                             | Stops                                                                                               |
| `update`, `artifacts install`, `artifacts update`, `artifacts migrate`, and their dry runs | As today; a state they write has `true`                    | Stop before writing, and name `apply` for adding tooling and `--managed --new` for a managed project   | Recover their own transaction as today, then stop if still unknown                                  |
| `inspect_project`                                                                          | Reports the mode                                           | Reports the mode                                                                                       | Reports the mode as unknown, with a warning finding; an own state it cannot read stops it, as today |
| `artifacts status`, `artifacts doctor`, `doctor`, `artifact_status`                        | As today; a state that `--check-updates` writes has `true` | As today, with new words for the phase line (below); `--check-updates` writes nothing into the project | As today; `--check-updates` writes nothing into the project                                         |
| `clean`                                                                                    | As today; the state it writes has `true`                   | Removes only leftover plans and temporary files                                                        | Stops                                                                                               |
| `eject`                                                                                    | As #1602 decides                                           | The same; its own mode does not matter                                                                 | The same                                                                                            |
| `compose_recipe`, `validate_recipe`, the lists, and WebMCP                                 | No change                                                  | No change                                                                                              | No change                                                                                           |

- **The mode comes after today's checks of the command's own input.** `update` and the writing `artifacts` commands first refuse a missing or invalid recipe, a missing `package.json`, and anything that is in the way at `calavera.config.json`, as today, and then stop for the mode. Existing errors therefore keep their order and their text.
- **`--init` stays available in a not-managed project,** because an agent that sets the project up through MCP needs the registration and the guidance. The apply that follows removes them.
- **`--check-updates` in a not-managed folder** resolves packages through a temporary cache. Today it writes the `artifact-cache` block and a state when a state exists and the phase is `composed`, `applied`, or `drifted` (ADR-0020, Decision 1). After a failed cleanup that would add to the footprint the person is trying to remove.
- **The doctors keep their exit status.** After a finished not-managed run the folder is `unmanaged`, which is an error in both doctors, as after `eject` (ADR-0032, Decision 2). The `unmanaged` line stops suggesting `init` as the start of management. It says that Calavera does not manage the project, that this is expected after an apply or an `eject`, and that only `--managed --new` creates a managed project. When the state says `managed: false`, the phase line says that a not-managed run did not finish, and names the remedies of Decision 7.
- **Messages that name a command which now stops.** Some errors of `apply` send the person to a command that stops in a not-managed folder. `legacyEntryWiringRefusal` in `packages/cli/src/ai/recipe-items.js` names `artifacts migrate`: in a not-managed folder it prints the ID entry that replaces each old entry, for the person to put into the recipe. `installUnlockedArtifacts` names `artifacts install --dry-run`: there it names `apply --dry-run`. The messages in `packages/cli/src/ai/artifact-wiring.js` and `packages/cli/src/project-phase.js` that name `artifacts install` or `artifacts update` follow the mode the same way. The implementation searches for every message that names `update` or an `artifacts` command that writes.
- **`init --apply` finds the mode before it writes the recipe,** because `initRecipe` writes that file before it calls apply. With an unknown mode it therefore stops with nothing written. In a not-managed run the recipe is on disk before the state records `false`. A failure in between leaves a recipe and no state, which is what `init` alone leaves, and reads as not managed.
- **`clean` leaves the tooling alone in a not-managed folder.** After a failed cleanup, the recipe can be gone while the state still lists the tooling. `clean` treats everything the recipe does not select as stale, so it would delete the tooling the person just installed. It therefore removes only leftover plans and temporary files there, and names `eject` for the rest.
- **A command that reads the project's recipe is printed only while that recipe is there.** After the cleanup it is gone, so a remedy such as `apply --dry-run --force` for a kept script (ADR-0031, Decision 8) would fail. A dry run prints it when the recipe is on disk. `dry_run_apply` gets the recipe as an object, so there may be no file. In that case, and after a not-managed apply, the message names the script and Calavera's value instead, for a change by hand. When the recipe lies outside the project, the command stays, because that file stays.
- **No warning about something the run removes.** Today the dry run and the summary warn about an MCP registration pinned to an earlier release, and name `--init` as the remedy (`earlierMcpPins` in `packages/cli/src/mcp-pin.js`). In a not-managed run that command would put back the entry the cleanup removes. Both leave such a finding out when the item is on the list of removals.
- **`configWritten` of `apply_recipe` is `null` after a finished cleanup,** because the recipe it wrote is gone. When the cleanup kept the recipe, the field names it. `removals` lists the recipe either way.
- **The reported mode.** `inspect_project` and the result of `apply`, `apply --dry-run`, `dry_run_apply`, and `apply_recipe` carry `managed`, and `managedBy` when another folder of the workspace decided it. For `inspect_project`, `managed` is `null` when the mode is unknown.

### 5. The order of a not-managed run

A not-managed run is the managed run with a check in front and a cleanup behind it.

```text
 1. Take the transaction lock and recover a pending transaction in this folder.
 2. Find the mode.
 3. Check and plan every write as today, without skill-calavera.
 4. List every removal, and read each item that exists now.
 5. Compare with the apply plan, or ask when there is none. Ask whether to create a
    package.json, when that question applies.                    <- last stop that changes nothing
 6. Write managed: false into the state, right before the first of the writes in step 7.
 7. Make today's writes, in today's order: the package.json, the artifact transaction, the
    recipe, managed files, .gitignore, wiring, package.json scripts, and the state.
 8. Install the dependencies.                                    <- a failure ends the run here
 9. Find the mode again, list the footprint again, and remove it. The state goes last.
10. Release the lock, and remove .calavera/ when it is empty.
```

- **Step 3 filters by catalog ID,** so a `skill-calavera` entry in the old `src` form is skipped too. The summary names it as skipped, with the reason. The plan's list of artifacts leaves it out. The recipe hash still covers the whole recipe.
- **Steps 4 and 5 come after today's checks,** so a run that stops today stops with the same error, and nobody is asked about a removal in a run that cannot finish. The list itself is made earlier, before the artifacts are downloaded, because the download already writes the cache and `.calavera/.transactions/`, which would otherwise count as items the person did not approve. A cause that stops the list is held back until step 5. What a person changes after the list was made is found by the comparison in step 9.
- **Where step 6 sits in the code.** The first write of step 7 is one of three, and the mode goes right before it:
  - **The run creates a `package.json`:** before `ensurePackageJSON` creates it. The question that `ensurePackageJSON` asks today moves to step 5. Otherwise a person who answers "no" would leave a state behind.
  - **An artifact has no lock entry:** in `stageArtifactInstall`, after `plan.preflight` and before `commitArtifactTransaction`. `plan.preflight` holds the last checks for conflicts and wiring, and the download can fail before it, so an earlier write would survive a refusal. The state that the transaction commits carries `managed: false` itself, from the parameter of Decision 1. The transaction backs up the state it finds, so a rollback restores `managed: false` too.
  - **Neither:** before apply's own first write, after its last check.
- **Step 6 checks the records before it replaces them.** A `git pull` during the download or the question can bring in the records of a managed project. Step 6 writes `managed: false` over the state, and step 9 would then read that value and remove those records. Right before the write, the run therefore finds the mode again, and compares the state and the lock with what they held when it read them. When the mode is not "not managed" anymore, or one of the two files differs, the run stops before it writes to the project, and the arrived files stay. This is the only check of its kind: two Calavera commands at the same time are too rare to design for (owner decision).
- **What a refusal leaves.** Nothing in the second and the third case. In the first, a check that runs after the `package.json` exists can still stop the run, as today. That leaves the `package.json` and the state with `managed: false`.
- **The cleanup of a failed install removes only what the install wrote.** The rollback removes the artifacts, and `installUnlockedArtifacts` removes a `.calavera/cache/npm/` that the install created and then each folder it created that is empty, never through a symbolic link. Everything else in `.calavera/` stays: the state, which step 6 wrote, a lock or a package that arrived in the meantime, and a file that a person saved there (#1629).
- **Step 7 checks the records before each later write of them.** The transaction, the restored package copies, and the final state each replace the state or the lock. Records of a managed project that arrive after step 6 would be lost there, and step 9 would then remove what the run wrote in their place. Right before each of these writes, the run therefore checks that both files still hold what it wrote, or what it read at its start. When one does not, the run stops, and the records stay. The transaction checks right before its first move, so it has nothing to roll back. No check and the write after it are one step, so a file that changes in the moment between them can still be lost, as in every command that writes files. A managed member that arrives after the first removal keeps its own records, and the cleanup goes on, because the files of this folder were approved.
- **Step 7 writes the recipe when `writeConfig` or `--tool` asks for it,** and step 9 removes it (ADR-0030, Decision 3). A failed run can then be repeated from the CLI, which reads the recipe from the project. A recipe outside the project is not copied, so the stops for something else at `calavera.config.json` in the project do not apply. Neither does the refusal of `--tool` with such a recipe, whose reason is the copy: the run adds the tools to the recipe in memory. The cleanup removes a `calavera.config.json` that is already in the project, as an item on the list like any other.
- **The recipe that `--config` names inside the project goes too,** whatever its name (ADR-0030, Decision 2), so `recipes/team.json` is on the list. Under `apply-at-ancestor`, a recipe in the inspected directory stays, because apply writes nothing there.
- **`--config recipe.json --new` copies the recipe into the new project.** The first apply removes that copy, also when it reads the recipe from outside. Otherwise the run would finish with Calavera's recipe still in the project.
- **Step 8 under `--no-install`** installs nothing, and the cleanup still runs, because no later Calavera run would do it. The summary ends with the install command, and the result carries it in `laterInstallCommand`, because after the cleanup nothing in the project names those dependencies.

**What step 9 removes.** It calls the functions of ADR-0033 that list and remove the footprint of one folder. The list is `planEject`, called with this one folder, the formatter that apply already loaded, and the recipe that `--config` names. The removal is `removeItems`. Neither looks at the transaction lock, so an apply that holds it can call them. They list every lock file in `.calavera/` as a leftover, so the cleanup leaves its own out, and step 10 releases it. The run lists the footprint again, because it has just written to it, and compares each item:

| The item                                                        | What happens                           |
| --------------------------------------------------------------- | -------------------------------------- |
| Is on the approved list, with the contents the person approved  | Removed                                |
| Was written by this run, and still holds the text the run wrote | Removed, with the exception below      |
| Anything else: it changed or appeared while the run was working | Kept and reported, and the state stays |

**The exception is a file that the run merged its text into,** such as `.coderabbit.yaml`. The person can save a line there while apply downloads, after the list and before the run reads the file, and the text the run wrote then holds that line. Such a file goes only when the text the run merged into was the approved one.

`eject` removes nothing when one item changed (ADR-0033, Decision 4). The cleanup keeps that item and removes the others, because the tooling is already installed, and stopping would leave the whole footprint for the sake of one file. The comparison is the cleanup's own, because `changedItems` compares whole files, and it passes only the items that may go to the removal. That removal keeps the state after a failure, and the lock after a package folder that failed, but it does not know what the cleanup kept. When an item was kept, the cleanup therefore leaves out the state too, and two more items with it, as `eject` does after a failure: `artifacts.lock.json` when a package folder was kept, and the `.gitignore` edit when the cache was kept.

**The last check comes right before the first removal.** The list of step 9 runs the project's formatter, which can take a second or more, and for an edited file it already holds the new text. A line that a person saves to `.gitignore` in between would be lost, because `removeItems` writes that text and compares nothing itself. `eject` closes the gap by reading every item once more after its last list (ADR-0033, Decision 4). The cleanup does the same with `changedItems`, for the items that passed the comparison above. An item that changed since the list of step 9 is kept and reported like any other changed item. This check compares whole files, for shared files too. Deleting the cache comes before the edits and can take a while, so `removeItems` compares each item once more right before it deletes or edits it, for `eject` too (ADR-0033, Decision 4). Only the cache, which holds copies, and `.calavera/tmp/`, which the removal itself uses, are not compared. A file that changed by then is reported as a failed removal.

**An edit saved while the question waits does not stop the run.** The person approved the list from before the question, and the run compares the listed items only in step 9. The tooling is therefore installed, the edited item is kept with the state, and the cleanup ends unfinished. That is safe, because nothing of the person's is lost and `eject` finishes. A change between a dry run and its apply does stop the run, in step 5.

**When the list cannot be made.** `eject` stops on a harness file it cannot read or parse, such as a `.mcp.json` that is cut off, even when the file never names Calavera (ADR-0033, Decision 8). Today's apply finishes in such a project, and it still must. `planEject` returns such a file in `problems`, and only `eject` turns that into a stop (`refuseProblems`). Apply reports the file, with the remedy to repair it and run `eject`, and goes on. Three causes still make the list itself stop, and they stop the run in step 4 with their own remedy:

- a broken marker of the guidance section in `AGENTS.md` or of the `artifact-cache` block in `.gitignore`;
- a path that Calavera cannot inspect. That includes a link that leads back to itself, and a linked `.gitignore` or hook script when a missing permission hides whether the file is inside the project;
- a formatter that cannot be loaded or fails, in a folder with a guidance section or a `calavera` MCP entry.

The remedy names the next command, so the caller passes other words for each list: "run apply again" in step 4, and "run eject" in step 9. When one of the causes first appears in step 9, the tooling is installed, nothing is removed, and the run ends as an unfinished cleanup.

**An item that Calavera cannot read** does not stop the list. `planEject` marks it as `unreadable`, and `removeItems` keeps it and removes the rest. The dry run says that the item stays. The state stays with it, and the run ends as an unfinished cleanup.

**Leftovers in `.calavera/.staging/`.** Today apply removes an old package copy there itself (`removeStagingLeftovers`). In a not-managed run it leaves that folder to the cleanup. Otherwise the run would change an item on the approved list before the cleanup compares it.

**`.calavera/tmp/` goes whole,** as in ADR-0033. It is not compared and not in the plan (ADR-0030, Decision 3), because the dry run writes the plan there itself. The dry run names each file in it that Calavera did not write, and each folder there that looks like one an interrupted `eject` left.

For a file Calavera shares with the person, such as `.gitignore` or a Git hook script, only the text that would be removed is compared, while `eject` compares the whole file. The run itself can add lines to such files between the approval and the cleanup, and the whole file then differs. The person can also save another line of `.gitignore` during the install without stopping the removal of the markers. The text to compare is the item's `removedLines`. When the run wrote the file, the expected lines are the ones the list gives for the text the run wrote.

**What `eject` keeps, the cleanup keeps.** The rules of ADR-0033, Decision 3, hold here too. What the list only reports, such as Calavera's filter in a `.coderabbit.yaml` of the person's, is reported and is not a removal, so it neither keeps the state nor changes the exit status. A state, lock, or recipe that those rules keep leaves the run unfinished, as it leaves `eject` failed. A `.gitignore` that is blank once Calavera's text is gone is deleted. When it was there before the run with text of Calavera's, the dry run lists it. When it was there and already blank, the dry run has nothing to list, so the cleanup gives it its earlier text back and keeps it.

Each removal is independent. One that fails does not stop the others, except that the state stays as the last record (ADR-0032, Decision 3). A footprint elsewhere in the workspace, such as the bootstrap's files at the root, is reported with `eject` as the remedy and is not removed.

> **Note (2027-01-02, #1425):** [ADR-0033, Amendment 1](0033-make-eject-final-for-the-whole-workspace.md#amendment-1-eject-stops-while-another-calavera-command-runs) changes this. `eject` stops while an apply holds the lock. Only an `eject` that is already removing when the apply starts can still delete its records.

**An `eject` in another process** does not look at the transaction lock either ([#1425](https://github.com/schalkneethling/create-project-calavera/issues/1425)), so it can delete the records of a running apply. In a not-managed run, that apply can fail or find less to remove. An item that is already gone counts as removed. An approved item that the list of step 9 does not name, but whose file is still there, is kept, with the reason the list gives or as changed. A file shared with the person is an exception: when only Calavera's text is gone from it, nothing is left to remove. So is an approved empty folder that the run filled, such as `.calavera/packages/<id>/` after an interrupted run: it goes with the last item in it, and it is kept when an item in it stays or when it holds something Calavera does not name.

**The result.** The result of a not-managed run carries `managed: false` and `removals`, one entry for each item with its `kind`, its `path`, and its outcome: `removed`, `kept`, or `failed`, the last two with a reason. When an item was kept or failed, the CLI exits with status 1, as `eject` does for its status `failed`, and `apply_recipe` returns the result with the same entries. The headline says that the tooling is installed and that the cleanup is not finished, so nobody reads the status as a failed install.

### 6. The plan carries the mode and the removals

`.calavera/tmp/apply-plan.json` gains `managed` and `removals`, and `schemaVersion` (`APPLY_PLAN_SCHEMA_VERSION` in `packages/cli/src/apply-plan.js`) goes from 3, which is on `main` with `force` and `overwrites`, to 4. `isPlanShape` checks the two new fields as exactly as it checks those. Both versions ship in the same release, but a plan can lie in a checkout of `main` between the two merges, and a new number costs nothing.

```json
{
  "schemaVersion": 4,
  "recipeHash": "sha256-…",
  "lockHash": null,
  "managed": false,
  "force": false,
  "overwrites": [],
  "removals": [
    { "kind": "recipe", "path": "calavera.config.json", "digest": "sha256-…" },
    { "kind": "guidance-section", "path": "AGENTS.md", "digest": "sha256-…" }
  ],
  "artifacts": [],
  "packageCopies": []
}
```

- **`removals`** lists only what is in the project before the run and would be removed: a guarded item, in the words of ADR-0030, Decision 3. What the run itself will write is in the dry run's output, marked as written and then removed, and not in the plan. In a managed run, `removals` is empty.
- **What the plan leaves out.** Four kinds of items change between the dry run and apply without the person, so a recorded digest would stop every apply. The dry run names them, and the cleanup removes them without a comparison:
  - `.calavera/tmp/`, with the plan in it (`transient`, only at this path);
  - a plan or a temporary plan file, also at the path of an earlier release, because apply deletes those itself (`apply-plan`);
  - a leftover transaction lock, because apply replaces it when it takes the lock (`transaction-lock`);
  - an empty `.calavera/`, because the plan and the lock fill it (`empty-folder`, only at this path). It goes only when it is empty again. An empty folder below it, such as `.calavera/packages/<id>/`, is in the plan like any other item. When a person saves a file in it during the removal, and the state is already gone, the folder is left to them, and the cleanup is finished.
- **`kind`** is the one of `eject`'s list. All edits of one `.gitignore` or of one hook script are one item there, so they are one entry here.
- **`digest`** is a full SHA-256, made with `digest` and `canonicalJSON` in `packages/cli/src/utils/digest.js` as for `overwrites`, of what the change check of ADR-0033, Decision 4, reads for the item: the kind of entry, the target of a link, the real path, and the contents. For a shared file, the contents are only the text that would be removed (Decision 5). For the cache, which holds copies that can be fetched again, there are none.
- **The dry run's result** carries `removals` with the same entries, and marks an item as edited when a record shows the edit. `approvalBoundary` says that approving the dry run approves the removals.

**When a dry run writes the plan.** The table of ADR-0031, Decision 5, gains `removals` beside `overwrites`: the plan is written when the recipe selects an artifact, `overwrites` is not empty, or `removals` is not empty. Otherwise, an earlier plan is deleted. A dry run without `--force` that stops with an error deletes an earlier plan made with `force: true`, as on `main`.

**When apply checks it.** ADR-0031, Decision 6, lists the runs that use the plan. In `applyRecipeHere` these are a run whose recipe selects an artifact, a run with `--force`, and a run that finds a plan with `force: true`. Two are added: every not-managed run, and every run that finds a plan with `managed: false`. The order is: usable, `managed`, `force`, recipe hash, lock digest, artifacts, overwrites, removals. On `main`, `plannedArtifacts` makes the checks up to the artifacts, and `createOverwriteGate` compares the overwrites later, after the packages are staged. The removals are compared with the overwrites. All of them come before step 6 of Decision 5.

**An apply without a plan** follows ADR-0031, Decision 7, with one question for both lists: the overwrites and the removals. `--yes` answers it. `apply_recipe` stops and asks for `dry_run_apply`. The question extends the one that `createOverwriteGate` asks, and a "no" ends the run with nothing changed and exit status 0, as there. When both lists are empty, which is the case for a folder that holds nothing of Calavera's and a recipe given from outside, apply asks nothing.

**The approval outlives the plan file.** Apply deletes the plan when the artifact transaction commits (ADR-0024, Decision 6), which is before the cleanup. It therefore keeps the approved list in memory until step 9. `init --apply` has no plan and passes its list in memory, as it passes `approvedOverwrites` today.

### 7. Failures, and what is left after each

No failure leaves a project between the modes. Before step 6 the project is what it was. From step 6 until the cleanup ends, the state says `managed: false`. After the cleanup there is no record, which reads as not managed.

| What fails                                                              | What is left                                                                                              | Mode afterward                       | Remedy                                                                                                               |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------ | -------------------------------------------------------------------------------------------------------------------- |
| A check in steps 1 to 5, or a declined question                         | Nothing new; a recovered transaction is rolled back                                                       | As before                            | The one the stop names                                                                                               |
| The write of step 6                                                     | Nothing new, or an empty `.calavera/`                                                                     | As before                            | Fix the cause and run apply again                                                                                    |
| The artifact transaction, with a finished rollback                      | The state with `managed: false`, and a `package.json` that the run created                                | Not managed                          | A new dry run and apply, or `eject` to leave                                                                         |
| The check of step 6: a managed state, or another state or lock, arrived | Nothing new, and the files that arrived                                                                   | As the arrived files say             | Run the dry run to see the mode, and then apply                                                                      |
| The process stops during the transaction's commit                       | The journal. The next `apply`, `artifacts status`, or `eject` rolls back to a state with `managed: false` | Unknown until then, then not managed | Run `artifacts status`, then a new dry run and apply                                                                 |
| A write after the transaction, before the state records the files       | Installed files without a record, the lock, the packages, and the state with `managed: false`             | Not managed                          | A new dry run and apply. It accepts files that equal the planned text. Another one stops it, and `--force` goes past |
| The dependency install                                                  | All files, and the full footprint                                                                         | Not managed                          | A new dry run and apply, or the install command the error names and then `eject`                                     |
| The list of step 9                                                      | The tooling, all files, and the full footprint                                                            | Not managed                          | Fix the cause the message names, then `eject`                                                                        |
| One removal, or an item was kept or cannot be read                      | The tooling, that item, what depends on it, and the state                                                 | Not managed                          | `eject`                                                                                                              |
| The process stops during the cleanup                                    | The tooling, the rest of the footprint, and the state                                                     | Not managed                          | `eject`                                                                                                              |
| Removing the state                                                      | The tooling and the state                                                                                 | Not managed                          | `eject`                                                                                                              |
| Removing the lock file or the empty `.calavera/`                        | The tooling, and that file or folder                                                                      | Not managed                          | Delete the folder by hand; the summary names it                                                                      |

- **A recorded `false` wins over a lock entry.** After a failed cleanup the lock can still hold entries, which alone would read as an earlier managed project. The recorded mode comes first, so it does not.
- **A person who deletes only the state after a failed cleanup** leaves a lock with entries, and the folder then reads as managed. The state is the last record that Calavera removes, so only a deletion by hand causes this. `eject` removes the rest.
- **A retry under `apply-at-ancestor` must work.** `resolveManifestChoice` stops with `ancestorAlreadyManagedError` when the ancestor has a state, and step 6 leaves one there. The check lets a state with `managed: false` pass, because it belongs to an unfinished run and not to a managed project. A recipe there passes only beside such a state, and only when it is the recipe being applied, because the unfinished run can have written it.
- **A managed project keeps its mode through every failure.** `apply` writes `true` with the state it writes today, and no step of a managed run writes `false` or removes the state. An `eject` that fails partway keeps the last record. A state that a command of this release wrote holds `true`, so the folder still reads as managed. Three last records do not say so: a recipe alone, a lock without entries, and a state from an earlier release that records neither a `profile` nor tooling, in a project that was managed only through its lock. Such a folder reads as not managed. That is safe, because the person asked to leave: a second `eject` finishes, and an apply would remove the same leftovers.

### 8. Every stop, with its remedy

In MCP, each remedy names the tool in place of the command.

| Calavera stops when                                                                                                                  | The remedy it names                                                                                                                                    |
| ------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `--managed` comes after `--new`                                                                                                      | The same command with `--managed` before `--new`                                                                                                       |
| `--managed` is given without `--new`                                                                                                 | Remove it. Only `--managed --new` creates a managed project                                                                                            |
| `--managed --new` scaffolded into a workspace that is not managed                                                                    | Set the project up without management with `--init` in the scaffold, or remove it and create the project outside the workspace                         |
| The mode cannot be written after `vp create`                                                                                         | Fix the cause, remove the scaffold, and run `--managed --new` again                                                                                    |
| `update` or a writing `artifacts` command runs in a not-managed folder                                                               | Use `apply` to add tooling. For a managed project, start one with `--managed --new`                                                                    |
| `--managed --new --directory` names a folder that already holds a `.calavera/state.json`                                             | Choose another folder                                                                                                                                  |
| The workspace became managed, its mode became unknown, or the state or the lock changed, before the first write of a not-managed run | Run `apply --dry-run` to see the mode, and then apply. Nothing was written                                                                             |
| The workspace became managed, or its mode became unknown, after the first write of a not-managed run                                 | The tooling stays with its records. Run `apply --dry-run` to see the mode, and then apply                                                              |
| The state or the lock changed after the first write of a not-managed run, and before the last write of the state                     | The run stops, and the records that arrived stay with the tooling written so far. Run `apply --dry-run` to see the mode, and then apply                |
| No folder of the workspace is known to be managed, and a state, a lock, or a workspace manifest cannot be read                       | Restore the named file from version control, or fix it. The error warns that deleting a state or a lock makes Calavera treat the folder as not managed |
| No folder of the workspace is known to be managed, and another one has a pending transaction                                         | Run `artifacts status` in the named folder                                                                                                             |
| The state holds a `managed` that is not a boolean                                                                                    | Restore the file from version control, or set the field to `true` or `false`                                                                           |
| The plan was made for the other mode                                                                                                 | Run the dry run again. The error names the folder that made the workspace managed                                                                      |
| The run would remove an item the plan does not list, or a listed item changed or is gone                                             | Run the dry run again, and review the item it names                                                                                                    |
| The list of removals stops in step 4, on a broken marker, a path it cannot inspect, or a formatter that fails                        | The remedy of ADR-0033, Decision 8, and then apply again                                                                                               |
| There is no plan, the run would remove something, it cannot ask, and `--yes` is not given                                            | Run the dry run and then apply, or add `--yes`                                                                                                         |
| `apply_recipe` would remove something and there is no plan                                                                           | Call `dry_run_apply` and show the result to the user                                                                                                   |
| A not-managed run would write its recipe over a file that is not a Calavera recipe, which `apply_recipe` can do through `config`     | Pass another path, or `writeConfig: false`. The cleanup would remove that file as the recipe, and no list could name it before                         |
| `apply` or `update` finds no `calavera.config.json`                                                                                  | Compose a recipe with `init`, or pass `--config`. The error says that a not-managed `apply` removes the recipe when it is done                         |

The stops of ADR-0031, Decision 6, stay as they are.

### 9. Projects from an earlier release

**What stays managed.** A project whose state has a `profile` or records installed tooling, or whose lock has an entry, reads as managed without any change, and its next state write records `managed: true`. That covers the usual project: one that 2.1.0 or later applied with at least one tool that writes a file, or one that 2.5.0 or later installed an artifact in.

**What has neither signal of ADR-0030 although an earlier release worked there.** Where the last column says "not managed", the next approved apply removes the recipe and the records, and the tooling stays.

| The project                                                                                                         | Why it has neither signal                                                                                                                                                                        | How this ADR handles it                                                                                                                                                     |
| ------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bootstrapped with `--init`, or composed with `init`, and never applied                                              | Only an apply writes a `profile`                                                                                                                                                                 | Not managed (ADR-0030, Decision 4). The release note says it                                                                                                                |
| Applied by 2.0.6 or earlier with a recipe written by hand that names no profile                                     | `applyRecipe` did not validate the recipe before 2.1.0, so the state holds managed files and no `profile`                                                                                        | Managed, through the recorded tooling                                                                                                                                       |
| Applied by 2.1.2 to 2.4.0 with a recipe whose tools write no managed file, and with artifacts in the old `src` form | `mergeRecipeIntoState` dropped the profile when a run wrote artifacts and no managed file (until 7.0.0), and `lockedArtifactSources` asked for a lock entry only for the `id` form (until 2.5.0) | Managed, through the recorded tooling. When the only artifact is the base skill and no tool is recorded: not managed, because that state looks like the one `--init` leaves |
| Artifacts installed with `artifacts install`, never applied, and later deselected and installed again               | The lock is empty                                                                                                                                                                                | Managed, while the state still records an artifact                                                                                                                          |
| A clone whose state and lock are not committed                                                                      | Neither file is there                                                                                                                                                                            | Not managed, see below                                                                                                                                                      |

**A clone that holds only the recipe is not managed.** The README tells people to commit the lock and the packages, but it does not name the state, so a managed project without artifacts can be cloned with its recipe and no record. The rule stays as it is and gains no case: the recipe is on the list of removals, a person is asked, and the recipe stays in Git. The README and the release note say to commit the state.

**What reads as managed although the person ran `eject`.** `eject --yes` in 7.x leaves the package folders and the lock that names them for an interactive run (ADR-0017, Decision 5). The lock has entries, so the folder reads as managed, and the next apply manages it. That `eject` was not finished, and it said so. The release note says to run `eject` once more after the upgrade, which finishes it.

**An older release in a newer project.** `normalizeState` in 7.x drops `managed`, so every 7.x command that writes the state removes it: `apply`, `--init`, `clean`, `artifacts install`, and `artifacts status --check-updates` among them. A managed project that was applied still has its `profile` and stays managed. One that `--managed --new` created and that has no `profile` or lock entry yet loses the choice. In a not-managed folder, a 7.x `apply` manages the project as 7.x always did, and 8.0.0 then reads it as managed. After a failed not-managed run, any of these commands has the same effect, because the state it leaves has a `profile` and no `managed`. A pinned MCP registration is the likely cause, so the release note says to update the pin together with the CLI. Raising the state's `version` would not help, because 7.x does not check it.

### 10. What the Composer shows

The Composer keeps its two steps, the dry run and the apply, and says beside them that they install the tooling and then remove Calavera's own files, including the recipe.

Beside them, a second block offers the managed start, with the recipe the person saved:

```bash
npm create project-calavera -- --managed --config calavera.config.json --new
```

`runnerCommand` in `packages/cli/src/project-local-commands.js` builds it for each package manager; pnpm, Yarn, and Bun take no `--`. The hint says to run it in the folder that holds the saved recipe, and that it creates a new project below that folder. `projectLocalCommandCatalog` and the steps `composerNextCommands` returns gain one entry, `managedNew`. The existing "Starting from nothing?" command stays and says that its project is not managed.

**The Composer can go live before the CLI does.** A 7.x CLI refuses `--managed` as an unknown option. The page already knows the published version (`loadPublishedCliCompatibility` in `apps/composer/cli-compatibility.js`) and hides what that version does not support. The managed command and the new words follow the same check, with 8.0.0 as the minimum.

No WebMCP tool changes (ADR-0030, Decision 3). The bootstrap command that ignores an unchecked skill (#1449) is not part of this item; the managed command passes `--config`, so it follows the recipe.

### 11. Four stacked pull requests

ADR-0030, Decision 10, says one pull request for each item. This item touches the state, the parser, `apply`, the MCP tools, and the Composer, which is too much for one review. It therefore lands as four pull requests, each based on the one before it, an exception to that rule which the project owner approved on 2026-12-26.

| Pull request                                  | Depends on                                             | What a person notices if only this and the earlier ones are on `main`                                                                                                                                         |
| --------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. The mode and the workspace                 | `main` with #1600 and #1602, which it has              | Only that a state link that leads to no file stops the run. Every apply still manages its folder, and says so in the state. A bootstrap alone records nothing, so it does not make a project managed for good |
| 2. The cleanup and its plan entries           | 1: the mode parameter and `project-mode.js`            | A plan that an earlier checkout of `main` wrote is refused, and the dry run has to run again. `eject` keeps a file that was saved while it works, and reports that removal as failed                          |
| 3. The new default and the refusals           | 1 and 2, and the managed start of the tests in 1       | The finished model in the CLI and MCP                                                                                                                                                                         |
| 4. The Composer, the skill, and the documents | 3: the flag, the refusals, and the words of the output | The documents match the CLI                                                                                                                                                                                   |

After each of the four, the whole test suite, the type check, and the linter pass. What "stays green" says below is what the reviewer can rely on beyond that. File names without a folder are in `packages/cli/src/` for code and in `packages/cli/scripts/` for tests.

**1. The mode and the workspace.** Review question: does every state write in a managed project record the mode, and does nothing else change?

- **Files.** New: `project-mode.js`. Changed: `state.js` (`normalizeState`), `index.js` (`formatStateText` and its callers, `applyRecipeHere`, `recordCreatedPackageJSON`, the bootstrap, and `clean`), `artifact-lifecycle.js` (`commitArtifactCacheBlock`, `stageArtifactInstall`), `utils/fs.js`, `utils/project-writer.js`, and `contained-project-writer.js` (the replacement in one step), `workspace-folders.js` (folders that cannot be read), and `eject.js` (`state-leftover`).
- **Behavior.** Each state that `apply` or an `artifacts` command writes has `managed: true`, and so has one that `--init` or `clean` writes where the project already reads as managed. `project-mode.js` answers for a folder and a workspace, but no command stops on its answer yet. A state link that leads to no file stops the commands that write the state (Decision 1).
- **Three paths record `true` in a folder without installed tooling:** `artifacts status --check-updates` after `--init`, an `artifacts install` that fails to resolve a package after it recorded the cache block, and an `apply` that fails after it created `package.json`. By Decision 9, such a folder is not managed. This does no harm, because no release contains it: 8.0.0 ships all four pull requests together. The third one closes each path. The first two commands then write nothing in a not-managed folder (Decision 4), and the state of a failed not-managed `apply` says `false` (Decision 5). The only trace is in a project where a person ran a checkout of `main` in between. That project reads as managed, which keeps every file, and `eject` ends it.
- **Tests.** New: `project-mode.test.mjs`, with a row for each line of Decision 2 and each earlier shape of Decision 9, and the test that lists the callers that read `managed`. The helper that starts a managed project goes into `project-snapshot.mjs`. In a commit of its own, each test that the new default breaks is deleted, runs not managed, or starts managed with that helper, by [the owner's rule](#the-owners-rule-for-the-tests). Groups B, C, and D take their new assertion.
- **Stays green.** The simulation shows both halves. With `managed: true` in every such state, no existing test fails. With the changed tests, the suite passes both on the code of this pull request and in the simulation, except for the tests listed under [the owner's rule](#the-owners-rule-for-the-tests) as waiting for a later pull request.
- **The start is a call in each test,** not a new default of the shared fixtures, because 182 tests that pass under the new default fail when their project starts with a state.

**2. The cleanup and its plan entries.** Review question: does the cleanup remove only what was approved or what the run wrote, and does each failure leave what Decision 7 says?

- **Files.** New: `footprint-cleanup.js`, for the comparison and the cleanup of Decision 5. Changed: `apply-plan.js` (`APPLY_PLAN_SCHEMA_VERSION`, `isPlanShape`), `index.js` (`applyRecipeHere`, `resolveManifestChoice`), `artifact-lifecycle.js` (`stageArtifactInstall`, `installUnlockedArtifacts`), `overwrites.js` (`createOverwriteGate`, one question for both lists), `eject.js` (`removeItems` takes the items the caller kept), and `apply-summary.js`.
- **Behavior.** `applyRecipeObject` takes the mode as a parameter, and no command sets it to not managed. Every plan has `managed: true` and an empty `removals`. The exit status of an unfinished cleanup, the words of `approvalBoundary`, and the folder that the stop for a plan of the other mode names come with the third pull request, because only a command that finds the mode can reach them.
- **Tests.** Changed: groups A and N, and seven tests outside C8 that hold the schema version. New: a test for each row of Decision 7 with a failure injected, each stop of Decision 8 that concerns the plan, the late check, and the comparison of a not-managed apply with a managed one. They call the core with the parameter, as the tests of `eject` call `planEject` and `removeItems`.
- **Stays green.** In the simulation, version 4 with the two fields changes 41 tests, which are groups A and N and those seven. Every test of a command stays as the first pull request left it, because no command uses the new parameter.

**3. The new default and the refusals.** Review question: does every command and tool follow the table of Decision 4?

- **Files.** `index.js` (`parseArgs`, the help text, `newProject`, `newProjectConfirmation`, `inspectProject`, `clean`, `initRecipe`, `applyRecipe`, and the exit status of `apply`), `artifact-lifecycle.js` (the refusals and `--check-updates`), `mcp.js` (`SERVER_INSTRUCTIONS`, `dry_run_apply`, `apply_recipe`), `tool-schemas.js`, `manifest-decision.js` (`ancestorAlreadyManagedError`), `phase-lines.js`, `project-phase.js`, `mcp-pin.js`, `ai/recipe-items.js`, `ai/artifact-wiring.js`, and `scripts/rehearsal-checks.mjs` at the root of the repository. Also the major changeset and a scenario in `scenarios/`.
- **Tests.** Changed: the five tests of `apply-at-ancestor`, the one of an old entry, and the three of the `unmanaged` phase line, all listed below. The tests that quote the help text or the confirmation of `--new` change with those words. New: each row of Decisions 3 and 4, and the stops of Decision 8, through the CLI and, where a tool exists, through MCP.
- **Stays green.** Every test that got the managed start in the first pull request, without a further change. That is the proof that a managed project behaves as before.

**4. The Composer, the skill, and the documents.** Review question: does everything a person or an agent reads describe the third pull request?

- **Files.** `apps/composer/` (`recipe-builder.js`, `script.js`, `index.html`, `cli-compatibility.js`), `project-local-commands.js` (`managedNew`), `agent-guidance.js` with the 8.0.0 texts in `packages/cli/fixtures/agent-guidance/` and their digests in `utils/earlier-guidance.js`, both copies of the skill (`packages/artifacts/skill-calavera/payload/calavera/SKILL.md` and `packages/cli/src/bootstrap/calavera/SKILL.md`), both READMEs, `docs/architecture/versioned-artifacts.md`, `docs/agent-first-calavera-workflow.md`, the notes on earlier ADRs, and the changeset of the skill.
- **Tests.** Changed: `apps/composer/test/recipe-builder.test.mjs`, `cli-compatibility.test.mjs`, and the browser tests of the Composer; the tests that compare the commands in `check-config-schema.test.mjs`; `earlier-guidance-table`, `calavera-guidance`, and `agent-guidance`; and the tests that read the skill (`skill-*`) or the tool list in the documents (`mcp-tool-list-docs`). New: the managed command for each package manager, and the page with a 7.x version of the CLI, where it hides that command.
- **Stays green.** Every test of `apply`, `eject`, and the artifacts, because no behavior of the CLI changes.

**What holds across the four.**

- **`--managed` waits for the third.** In the first it would be an option without an effect, because every apply is still managed.
- **No release between the third and the fourth.** The published skill and README would describe the old default. The release pull request, and with it 8.0.0, therefore waits for the fourth.
- **What `main` records in between.** An apply from `main` after the first pull request writes `managed: true`. That is correct, because that apply did manage the project.

## How C8 holds

- **Only the CLI writes into projects.** The cleanup runs in the same application core as apply. The Composer shows a command and runs nothing.
- **`dry_run_apply` is the approval boundary.** The dry run lists every removal, the plan records each one that touches something already in the project, and apply removes no other. Without a plan, apply asks or stops. The mode is part of the approval, so a plan made for a managed run never deletes, and one made for a not-managed run never leaves records unseen.
- **Local edits are preserved.** The cleanup removes Calavera's own files, edited or not, after an approval that marks the edits (ADR-0030, "How C8 holds"). An item the person changes after the approval is kept.
- **Artifacts are not written to `package.json`.** Unchanged.
- **Conflicts surface as a hard stop or a migration decision.** An unknown mode, a plan for the other mode, and a changed item before the first write are hard stops.

### The tests that change

ADR-0030 names one rule for this item: every C8 test that runs `apply` and expects Calavera's records afterward starts from a project whose state records the managed choice. A helper in `packages/cli/scripts/project-snapshot.mjs` writes that state. What each test guards does not change.

**Groups A to N are approved.** The project owner approved groups A to H on 2026-12-26: A, E, and G with this ADR, and B, C, D, F, and H [on #1604](https://github.com/schalkneethling/create-project-calavera/issues/1604#issuecomment-8103677915), after the measurement below had found them. Groups I and J followed on 2026-12-27, [also on #1604](https://github.com/schalkneethling/create-project-calavera/issues/1604#issuecomment-8125232249), and groups K to N on the same day, [with a rule for all tests that the new default breaks](https://github.com/schalkneethling/create-project-calavera/issues/1604#issuecomment-8128277215). Group D was a decision of its own: `apply` now stops at a `.calavera/state.json` that links to a missing file inside the project. The first pull request brings that stop, for every command that writes the state.

**The reviewer of the implementation checks each changed test against these tables.** A C8 test in no group, and outside the rule of ADR-0030 and the owner's rule below, still needs the owner's approval. If one cannot pass, the implementation stops and opens a decision issue.

#### The owner's rule for the tests

The owner decided on 2026-12-27: "Do not feel like all tests must be kept. If this change makes the test not valuable anymore, rather delete than migrate." The rule covers groups A to N too:

- **Delete** a test when what it proves no longer exists, or when another test already proves it.
- **Run it not managed** when it is about the tooling that `apply` writes.
- **Start it managed** only when it proves something about managed projects.
- **A C8 test** is deleted only when its property no longer exists or another named test proves the same property. The pull request lists each one with that reason. A property that this ADR keeps always has at least one test, in managed and in not-managed projects where both apply.

The first pull request applied the rule to every test that the simulation breaks, and to some that pass there but would prove nothing in a not-managed project:

| Outcome                             | Tests | Of them C8 |
| ----------------------------------- | ----- | ---------- |
| Deleted                             | 155   | 64         |
| Runs not managed                    | 17    | 0          |
| Starts managed                      | 606   | 233        |
| Changes its assertion: group D      | 1     | 1          |
| Unchanged, for a later pull request | 31    | 14         |

Most deleted tests were rows of a matrix in which several commands or folders call one function. The counts in the tables below are from before this step. The groups lost these tests: B 15 of 26, C 1 of 2, E 2 of 7, and M 9 of 29.

The rule also covers three C8 tests that are in no group. They start managed and keep every assertion:

- "a plan for a different lock stops apply_recipe before it writes anything, names the causes, and stays" in `apply-plan.test.mjs`
- "a formatter that cannot format the state skips the cache block: a note in status, an error in doctor" in `artifact-status-phase.test.mjs`
- "a failed auto-install leaves the project unchanged and preserves the cause" in `artifact-auto-install.test.mjs`, for the reason of group H

All of group N starts managed too, so the second pull request changes only the expected fields of the plan.

**What waits for a later pull request.** The third changes the expectation of the five tests of `apply-at-ancestor`, and the ones listed under "Other tests whose assertion changes". The rest fail only because the simulation skips a check that the real command keeps: `clean` still looks for a link and for leftover plans first, and `apply` still refuses a pending transaction and a broken marker block first. They pin that order for the third pull request and do not change.

The groups come from runs of the test suite on `main` (`729afa7c`, with #1600 and #1602) in a throwaway copy, with the rules of this ADR simulated, the removal of `.calavera/tmp/` included. "C8" means the tests in ADR-0024, Decision 8, those that later ADRs or a comment beside the test mark as C8, and the state-file link tests that ADR-0031 treats as C8.

Of 4,341 tests, 806 fail under the new default, in 83 files:

| Tests | What they need                                                                                                                                                    |
| ----- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 732   | Only the managed start                                                                                                                                            |
| 26    | The managed start and a changed assertion: group B                                                                                                                |
| 9     | A changed assertion, for two of them with the managed start: groups C and D, five tests of `apply-at-ancestor`, and one of an old entry                           |
| 38    | Nothing. They run an `artifacts` command on a recipe that is invalid. The simulation stops for the mode first, and Decision 4 keeps the check of the recipe first |
| 1     | Nothing. `apply-plan-callers.test.mjs` counts a call that only the simulation adds                                                                                |

**C8 tests whose assertion changes**

| Group                                                                                                                                                                              | Tests | Asserts today                                                               | Will assert                                                                                            | What still holds                                                                                                    | Approval         |
| ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------- | ---------------- |
| A. The plan's contents: Group 1 of ADR-0024, with one test in `dry-run-linked-cache.test.mjs` that its comment adds, through `expectedApplyPlan` in `project-snapshot.mjs`         | 27    | A dry run writes only the plan, with exactly the expected fields            | The same, with schema version 4, `managed`, and `removals`                                             | The dry run writes nothing else, and the comparison stays exact                                                     | Given 2026-12-26 |
| B. The flows of `vp-project-flow.test.mjs` that use `runFlow`; 21 of them are in group A too                                                                                       | 26    | Apply changes no file that was there before, except the ones the test names | The same, with `.calavera/state.json` added to the named ones, because the project now starts with one | Every file that apply did not plan to change stays byte for byte                                                    | Given 2026-12-26 |
| C. In `apply-outside-config.test.mjs`: "the dry run's text output names the copy and its source" and "update --dry-run with an outside --config names the copy and writes nothing" | 2     | After the dry run, the project holds only `package.json`                    | It holds only `package.json` and the `.calavera/` it started with                                      | A dry run without artifacts writes nothing                                                                          | Given 2026-12-26 |
| D. In `calavera-linked-state-file.test.mjs`: "apply follows a dangling .calavera/state.json link whose target is inside the project"                                               | 1     | Apply writes the state through the link                                     | Apply stops before it writes, and names the link                                                       | Apply never writes through a link to outside the project. A state that cannot be read never counts as "not managed" | Given 2026-12-26 |

Group D also changes the message that eight bootstrap tests expect. In each, the state links to a folder that the bootstrap would create, so the link leads to no file and the new stop comes first. They still assert that nothing changes:

- In `agent-bootstrap-linked-files.test.mjs`, each for `agent-init` and `agent-init --dry-run`: "… refuses a state file link to the skill folder that the copy creates", "… refuses a state file link to the folder of the MCP setup notes before it writes anything", and "… refuses a state file link to .codex, which the Codex config write creates before it writes anything".
- In `agent-bootstrap-run-order.test.mjs`: "agentBootstrap refuses a state file link to the skill folder it creates" and the same for `agentBootstrap --dry-run`.

**C8 tests that only start managed, and that the rule of ADR-0030 does not cover.** Their assertions stay as they are.

| Group                                                                                                                                                                                                                                                     | Tests                                             | Why they need the managed start                                                                                              | Approval         |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| E. In `apply-outside-config.test.mjs`, dry runs that write nothing: an outside recipe that is copied, the project's own recipe under three spellings, a recipe in a subfolder, one whose name starts with `..`, and `update` with a recipe in a subfolder | 7                                                 | A not-managed run copies no recipe, its dry run writes a plan because the recipe would be removed, and `update` stops        | Given 2026-12-26 |
| F. In the same file, the stops for a different file, a dangling link, a link to the recipe itself, or a folder at `calavera.config.json`                                                                                                                  | 4 dry runs, and the same 4 as an apply outside C8 | A not-managed run copies no recipe, so nothing is in the way                                                                 | Given 2026-12-26 |
| G. In `apply-coderabbit-removed-filter.test.mjs`: "artifacts install records the filters it adds, and leaves out one the project removed"                                                                                                                 | 1                                                 | `artifacts install` stops in a not-managed folder                                                                            | Given 2026-12-26 |
| H. In `artifact-auto-install.test.mjs`: "an untracked file at an artifact destination stops apply and dry run without changes"                                                                                                                            | 1                                                 | It expects the remedy `artifacts install --dry-run`, which a not-managed folder replaces with `apply --dry-run` (Decision 4) | Given 2026-12-26 |

**C8 tests found on 2026-12-27, which also only start managed.** The rule of ADR-0030 does not cover them either, and their assertions stay as they are.

| Group                                                                                                                                                                                                          | Tests | Why they need the managed start                                                                                                                                                                                                                          | Approval         |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------- |
| I. In `apply-plan.test.mjs`: "a dry run without artifacts writes no plan, deletes an earlier plan and leftover temporary plan files, and writes nothing else"                                                  | 1     | After the apply, it asserts that a file Calavera did not write stays in `.calavera/tmp/`. A not-managed run removes that folder whole (Decision 5). Every assertion stays as it is                                                                       | Given 2026-12-27 |
| J. In `artifact-cache-gitignore.test.mjs`: "--yes removes the state and the cache block although … was edited, and --check-updates writes nothing back", for the base skill and for the `artifact-cache` block | 2     | They set the project up with `artifacts install`, which stops in a not-managed folder. ADR-0033 lists both under "Tests that ADR-0030 names", but the rule of ADR-0030 for this item covers only a setup through `apply`. Every assertion stays as it is | Given 2026-12-27 |

**C8 tests found in a second look, approved on 2026-12-27.** The run on the merged `main` led to a second look at ADR-0024, Decision 8. Its Group 2 names the test of group K, which this ADR had missed. For groups L to N, that decision does not name the tests, but its words include them: Groups 1 and 2 are defined by what a test does, and Group 4 says that its table is not complete and covers "every other no-write test" of `artifacts` and other commands. All of them except the one in `force-option.test.mjs`, which came with #1600, were on `main` when this ADR was first measured.

| Group                                                                                                                                                                                                                               | Tests | What changes                                                                                                                                            | What still holds                                                | Approval         |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- | ---------------- |
| K. In `manifest-choice.test.mjs`: "create-here writes the manifest and the recipe's files only in the inspected directory, with the ancestor's verdict"                                                                             | 1     | It starts managed. A not-managed dry run writes a plan, because the recipe would be removed                                                             | The dry run writes nothing. Every assertion stays               | Given 2026-12-27 |
| L. In `apply-tool.test.mjs`: "the dry run of apply --tool changes no file and shows the recipe change with every other planned write" and "in process: apply --tool plans and writes the added ids, deduplicated, in catalog order" | 2     | They start managed, for the same reason                                                                                                                 | The dry run writes nothing. Every assertion stays               | Given 2026-12-27 |
| M. Dry runs of an `artifacts` command that write nothing, listed below                                                                                                                                                              | 29    | They start managed, because the command, or the `artifacts install` that sets the project up, stops in a not-managed folder                             | The dry run writes nothing. Every assertion stays               | Given 2026-12-27 |
| N. Whole-project comparisons after a dry run that writes the plan, listed below                                                                                                                                                     | 7     | They expect schema version 4, `managed`, and `removals`, as group A does. They also start managed, the two that run `update` because it stops otherwise | The dry run writes nothing else, and the comparison stays exact | Given 2026-12-27 |

Group M is:

- **`artifact-cache-gitignore.test.mjs`, 15 tests:** "… --dry-run reports the cache block and writes nothing", "… stops before writing anything when the person edited the cache block", and "… --dry-run stops where the command does when the formatter cannot load". Each exists for `artifacts install`, `artifacts update --all`, `artifacts update <id>`, `artifacts status --check-updates`, and `artifacts doctor --check-updates`.
- **`artifact-update-status.test.mjs`, 3 tests:** "a targeted update dry run reports only the artifact it names", and "artifacts update names the lock entries it drops, dry run first" with its twin for `artifacts install`.
- **`state-format.test.mjs`, 3 tests:** "Given a Vite+ project whose vp fmt prints a banner, when artifacts install runs as a dry run, …", "Given a Vite+ project whose vp fmt cannot format calavera.config.json, when artifacts migrate runs, …", and "Given a Vite+ project whose recipe names a legacy artifact path, when artifacts migrate runs as a dry run, …".
- **`artifact-linked-folders.test.mjs`, 2 tests:** "artifacts install --dry-run refuses a linked .agents/skills like the install" and "artifacts status --check-updates --dry-run refuses a linked .calavera when the cache block is already recorded".
- **`artifact-locked-integrity.test.mjs`, 2 tests:** "artifacts install --dry-run refuses a locked version the registry serves with other bytes, and changes nothing" and "artifacts update --all --dry-run refuses a version that stays locked but arrives with other bytes, and changes nothing".
- **`artifacts-migrate-loss.test.mjs`, 2 tests:** "Given a recipe that holds a key twice in one object, …" and "Given a recipe that holds a number Calavera would spell differently, …", where the dry run and the migration stop before writing.
- **`artifact-transaction-lock.test.mjs`, 1 test:** "artifacts install --dry-run, which writes nothing, does not stop at a running command's lock".
- **`dry-run-linked-cache.test.mjs`, 1 test:** "apply --dry-run through the CLI rebuilds a locked package offline from a copy of a linked npm cache and leaves the link target byte-identical". It is the test that group A names there. Its assertion is approved, and its start is not.

Group N is:

- **`apply-plan-cli.test.mjs`, 3 tests:** "… --dry-run writes the plan, and … installs the planned version after the tag moves and deletes the plan", for `apply` then `apply`, `update` then `update`, and `apply` then `update`.
- **`apply-plan.test.mjs`, 2 tests:** "dry_run_apply writes the plan, and apply_recipe installs the planned version after the tag moves and deletes the plan" and "a dry run with every artifact locked writes a plan with no artifacts and the lock's digest, and apply deletes it after its last write".
- **`apply-tool.test.mjs`, 1 test:** "the dry run's apply plan covers the added ids, and an apply whose --tool list differs stops".
- **`force-option.test.mjs`, 1 test:** "the dry run with force lists every item with both versions, writes only the plan, and apply replaces and records them".

**C8 tests found in the review of the third pull request.** All three are dry runs of a project without records. They start managed, and their assertions stay as they are. The owner approved this on 2026-12-29, [on #1604](https://github.com/schalkneethling/create-project-calavera/issues/1604#issuecomment-8166311233).

- In `artifact-auto-install.test.mjs`: "dry_run_apply through the MCP server resolves artifacts from the registry it was given and passes output validation (#1147)".
- In `protected-branch-guard-apply.test.mjs`: "dry_run_apply shows the wiring and the warnings, returns the recipe with the value filled in, and writes nothing".
- In `artifact-cache-gitignore.test.mjs`: "the dry run plans the cache block and says why, and writes nothing".

"dry_run_apply with an artifact writes only its plan in a project that Calavera does not manage" in `mode-in-commands.test.mjs` covers the not-managed start with a comparison of the whole project.

**C8 tests that the rule of ADR-0030 already covers: 31.** They run `apply` first and then read its records. ADR-0024 names 21 of them, ADR-0033 names 2, and a comment beside the test marks the other 8.

"apply-at-ancestor inspects the ancestor again and applies there, leaving the inspected directory untouched" in `manifest-choice.test.mjs`, also in Group 2, does not change. It cannot start managed, because a managed ancestor stops that choice, and its assertions hold in a not-managed run.

**Other tests whose assertion changes.** None of them is on the C8 lists.

- **The schema version, 7 tests:** four in `apply-plan-module.test.mjs`, two in `formatted-package-copies.test.mjs`, and "a plan with another schema version stops apply_recipe before it writes anything and stays" in `apply-plan.test.mjs`, which uses 4 as the unknown version and needs 5.
- **A run under `apply-at-ancestor`, 5 tests,** which cannot start managed. "apply_recipe names the recipe file it wrote …" in `manifest-choice` expects `configWritten` to be `null` and the recipe to be gone. The two tests in `mcp-pin-warning` expect no warning about the pin, the registration gone, and no state. The two in `package-script-ownership`, which are "… MCP dry_run_apply and apply_recipe print the command that runs where apply_recipe wrote the recipe" and "… an apply that recorded a typed answer prints a command that reads the recipe with that answer", expect the script and Calavera's value after the apply in place of the command (Decision 4).
- **The refusal of an old entry, 1 test.** "Given the guard's legacy entry in a project without wiring, apply refuses it before writing" in `apply-legacy-ai-entry` runs in a new folder. It expects the message with the ID entry in place of `artifacts migrate` (Decision 4), and still that nothing is written.
- **The words of the `unmanaged` phase line, 3 tests** in `doctor-in-process` and `phase-lines`. The confirmation of `--new` and the help text change in the same way in the tests that quote them.

**The 732 tests that only start managed** are in 77 files. The C8 tests of groups E to M that fail for that reason alone are among them.

| Where the run stops first                                                     | Tests |
| ----------------------------------------------------------------------------- | ----- |
| An `artifacts` command stops for the mode                                     | 245   |
| `update` stops for the mode                                                   | 7     |
| `apply` without a plan would have to ask, because the recipe would be removed | 39    |
| Another place, for most a missing record of an earlier apply                  | 441   |

A test that starts managed keeps `profile` out of that state, so `applied-before.test.mjs` can still assert that no command but apply writes one.

**One stop is new for a project that works today.** `quality-script.test.mjs`, "an unparseable pnpm-workspace.yaml is not a workspace root, so quality runs vp test --passWithNoTests", applies in a project whose `pnpm-workspace.yaml` does not parse. Under Decision 2 the mode of such a project is unknown, so `apply` stops there unless the project is managed. The test starts managed and keeps its assertion, and a new test covers the stop.

**New tests,** each of which fails when its check is removed:

- each row of the tables in Decisions 2, 3, 4, 7, and 8, through the CLI and, where a tool exists, through MCP;
- a whole-project comparison: a not-managed apply into a project leaves only what a managed apply leaves minus the footprint;
- the same for a project the person bootstrapped first, where the registration, the guidance, and the recipe go;
- a project of each earlier shape in Decision 9, built from a fixture of the state and lock that release wrote, that stays managed;
- a failure injected after each step of Decision 5, after which the function of Decision 2 returns "not managed" and a second run or `eject` finishes;
- a state write after step 6 that was built from the state read before it, which must keep `managed: false`;
- a not-managed `create-here` in a folder that the patterns of a managed workspace match;
- a `pnpm-workspace.yaml` that does not parse, with and without a managed folder that can be read;
- a cleanup in which one item changed during the run, which keeps that item and the state and removes the rest;
- a line a person adds to `.gitignore` during the run, which stays while the markers go;
- a not-managed apply with `recipes/team.json` as its recipe, which goes, and one with a `.mcp.json` that does not parse, which stays and is reported while the rest goes;
- a test that lists the callers that read `managed`, so no command decides the mode on its own.

`scripts/rehearsal-checks.mjs` starts its flow with `--managed --new`, because its later checks need the records, and gains one not-managed flow.

## Changeset and release note

- **`create-project-calavera`: major** (ADR-0030, Decision 10). The default of `apply` changes, `update` and three `artifacts` commands stop in a folder Calavera does not manage, and `dry_run_apply` and `apply_recipe` list and make removals.
- **`@schalkneethling/calavera-skill-calavera`: minor.** Its instructions change with the model.

ADR-0018, Decision 6, asks how each group of users meets the change. A registration with a pinned version keeps the old behavior until the pin changes. One without a version meets the new default on its next launch: `dry_run_apply` lists the removals, and `apply_recipe` stops without that dry run. WebMCP does not change.

The release note says:

> **Calavera no longer stays in your project unless you ask.** `apply` installs the tooling your recipe selects and then removes Calavera's own files: the recipe, `.calavera/`, `CALAVERA.md`, the MCP registration, and the marker comments. The tooling is yours from then on. The dry run lists every removal, and apply asks before it removes anything that was there before.
>
> **Projects Calavera already manages stay managed.** This covers every project whose `.calavera/state.json` records a profile or installed tooling, or whose `.calavera/artifacts.lock.json` has an entry. Commit both files: in a clone without them, Calavera cannot know. Run `apply --dry-run` after you upgrade, and check the line that says whether the project is managed. A project you set up with `--init` or `init` and never applied is not managed. If you ran `eject --yes` with 7.x and it left files for an interactive run, run `eject` once more.
>
> **To start a project that Calavera manages,** run `--managed --new`, in that order. No command brings an existing project under management.
>
> `update`, `artifacts install`, `artifacts update`, and `artifacts migrate` stop in a project Calavera does not manage. Use `apply` to add tooling there.
>
> In a script, `apply --json` in such a project needs `--yes` when it would remove something, and `--yes` also approves the removal of the recipe. Update the version pinned in your MCP registration together with the CLI, because 7.x drops the new record when it writes the state.

## Litmus test

Vite+ has no equivalent. This is Calavera's own lifecycle (ADR-0030, "Litmus test").

## Consequences

- **A not-managed run writes files only to delete them.** It writes the lock, the packages, and the state and then removes them. In exchange, there is one install path, and a run that fails can be repeated or ejected.
- **Adding a second tool later resolves everything again.** No lock is left, so the next apply installs the versions that are current then. An artifact from the first run that differs from the new version stops the apply until `--force`.
- **A mode check reads the whole workspace.** Each run reads a state and a lock for each member. The files are small and local.
- **One unreadable member can stop the others,** but only in a workspace without a managed folder.
- **A workspace search depends on the member patterns.** A folder that is dropped from them is a project of its own and keeps the mode its own records give.
- **`apply --yes` in a not-managed project deletes the recipe without a person seeing the list.** ADR-0030 accepts this for a person who writes `--yes`.

## What this ADR uses from #1602

ADR-0033 is final, and its code is on `main` since 2026-12-27 ([pull request 1621](https://github.com/schalkneethling/create-project-calavera/pull/1621)). This section was checked against that code, with small calls into the functions it names.

**Nothing is missing.** An earlier version of this section named two gaps, and the pull request closed both:

- **The remedies name the caller's next command.** `removeItems` in `eject.js` and `findMarkedBlock` in `utils/marked-block.js` end their messages with `words.again`.
- **A section that takes the whole `AGENTS.md` with it has its lines.** `planAgentsGuidance` returns `removedLines` in that case too, so the cleanup compares only the section, and a line that the person added during the run does not keep it.

**What the code offers.**

| What this ADR needs                                                                                                                       | Where it is                                                                                                                          |
| ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| The list and the removal of one folder, inside an apply that holds the transaction lock                                                   | `planEject(folders, { sources, words, recipe })` with one folder, and `removeItems({ root, items }, words)`. Neither checks the lock |
| A removal that takes only some of the items                                                                                               | `removeItems` removes the items it gets, does not throw for a failed one, and returns `removed`, `failed`, and `skipped`             |
| One search for the workspace, with and without Git                                                                                        | `findProjectFolders`                                                                                                                 |
| Unreadable workspace files as a result                                                                                                    | `findProjectFolders` returns them in `unreadable`, beside `folders`                                                                  |
| A folder without a `package.json`, for `create-here`                                                                                      | The option `createsManifest` of `findProjectFolders`. The folder itself must exist                                                   |
| A harness file that cannot be read or parsed is reported                                                                                  | `planEject` returns it in `problems`                                                                                                 |
| The words of the calling command                                                                                                          | `CommandWords`, with `command`, `stopped`, and `again`. Every remedy ends with `again`                                               |
| `eject` finds a project that is not managed                                                                                               | `holdsRecord` asks for a record and not for the mode, and the message after a kept record does not say "managed"                     |
| The text that goes from a shared file, also when the whole `AGENTS.md` goes                                                               | `removedLines` of the item                                                                                                           |
| A second look at the items right before the removal                                                                                       | `changedItems` returns the paths that changed since the list                                                                         |
| Edited items, a blank `.gitignore`, a harness file left as `{}`, the filter in a `.coderabbit.yaml` of the person's, and `.calavera/tmp/` | As ADR-0033, Decisions 1 and 3, say. This ADR adds no rule                                                                           |

**What stays with #1604.**

- **The verdict for each item.** `eject` removes nothing when one item changed. The cleanup compares each item, passes only those that may go, and leaves out the state, the lock, and the `.gitignore` edit when what they protect was kept (Decision 5).
- **The last check before the removal.** It is in `ejectProject`, not in `removeItems`, so the cleanup makes its own (Decision 5).
- **The digest of the text that would be removed from a shared file.** The value `seen` covers the whole file, so the digest comes from `removedLines` (Decision 6).

## The seven answers

All seven were answered on 2026-12-26. The project owner accepted the recommendation of this ADR on each. Questions 2 and 7 were the owner's to choose, and the other five follow from rules that already existed ([decisions](https://github.com/schalkneethling/create-project-calavera/issues/1604#issuecomment-8101305765) and [correction](https://github.com/schalkneethling/create-project-calavera/issues/1604#issuecomment-8101839199) on #1604).

| Question                                                                 | Answer                                                                                         | Why                                                                          | Decision |
| ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------- | -------- |
| 1. May the rule for earlier releases read more of the state?             | Yes. Recorded tooling other than the base skill also means managed                             | ADR-0030 keeps every project managed that an earlier release manages         | 2, 9     |
| 2. What does an apply do in a clone that holds only the recipe?          | It is not managed, with no extra case. The README and the release note say to commit the state | Owner's choice                                                               | 9        |
| 3. Does the cleanup run under `--no-install`?                            | Yes, and the summary ends with the install command                                             | No later run would do it                                                     | 5        |
| 4. What does `clean` do in a not-managed folder?                         | It removes only leftover plans and temporary files, and names `eject`                          | It could otherwise delete the tooling just installed                         | 4        |
| 5. What does the cleanup do when one item changed during the run?        | It keeps that item, removes the others, and reports it                                         | Independent steps never stop the chain                                       | 5        |
| 6. Does a run with an outside recipe also remove `calavera.config.json`? | Yes, as an item on the list                                                                    | ADR-0030 leaves no recipe behind                                             | 5        |
| 7. May this item land as four stacked pull requests?                     | Yes, and the release waits for the fourth                                                      | Owner's choice, an exception to "one pull request for each item" in ADR-0030 | 11       |

## Alternatives considered

- **Stop when a recipe is there without a state.** Not chosen. It would also stop everyone who composed a recipe with `init` or downloaded one.
- **Refuse `--no-install` in a not-managed project.** Not chosen. The person chose to install the dependencies themselves, and the summary names the command.
- **A text field, `mode: "managed"`.** Not chosen. There are two modes and no plan for a third, and `createdAgentsFile` is already a boolean.
- **A marker file of its own.** Not chosen. It would be one more record to lose, to remove, and to keep in step with the state.
- **Record nothing in a not-managed run, and infer the mode from what is there.** Not chosen. After a failed run, the state has a `profile` and the lock has entries, which is exactly what an earlier managed project looks like.
- **Skip the records in a not-managed run instead of removing them.** Not chosen. ADR-0030, Decision 2, has the run install as a managed run does. Without the lock and the transaction, a failed install could not be rolled back.
- **Treat an unreadable record as managed.** Not chosen. The run would then write new records over a file it could not read. Stopping costs one step and loses nothing.
- **Check the workspace before `vp create`.** Not chosen. Only the scaffold tells where the project is, because `vp create` can ask for the folder.
