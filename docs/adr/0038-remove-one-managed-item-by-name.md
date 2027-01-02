# ADR-0038: `remove <name>` Removes One Managed Item

- **Status:** Accepted (2027-01-01, Schalk Neethling, on #1685)
- **Date:** 2026-12-31, revised 2027-01-01 after the owner's review
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1681
- **Code references:** Code is cited by file and symbol, not by line number.
- **Decides:** that `create-project-calavera remove <name>` takes one skill, hook, agent, or integration out of the recipe and the project, in the CLI and, as `dry_run_remove` and `apply_remove`, in the Model Context Protocol (MCP) server. This amends [ADR-0018](0018-cli-mcp-webmcp-responsibilities.md), Decisions 1 and 3.

> **Note (2027-01-02, #1702):** [Amendment 1](#amendment-1-rollback---force-and-a-list-of-items) changes when `remove` rolls back an interrupted transaction (Decisions 1, 5, and 7), what `--force` covers (Decision 4), and the input of `dry_run_remove` (Decision 6).

## Context

Removing one skill from a managed project takes three steps today: delete its entry from `calavera.config.json`, run `clean`, and run `artifacts install` to drop its entry from `.calavera/artifacts.lock.json`. Dropping an integration also leaves its `package.json` scripts and development dependency behind (#1409).

The owner decided that one command, `remove <name>`, covers every kind of managed item, works out the kind from the name, and works in the CLI and in MCP.

## Decision

### 1. Planning before writing

`remove` plans the whole removal first. When any part cannot go, it stops before it writes anything. Only a write that fails can leave a removal unfinished, and running the command again finishes it (Decision 7).

It works only in a project that Calavera manages, because only there do records show which files belong to the item. It takes one name, and the options `--config`, `--dry-run`, `--force`, `--json`, and `--yes`.

### 2. Matching the name

Matching ignores case and reads the catalog, so a new kind of item needs no new flag.

| The name is                                                                                         | In a terminal             | In MCP, or when the CLI cannot ask |
| --------------------------------------------------------------------------------------------------- | ------------------------- | ---------------------------------- |
| An ID (`skill-goal`), an ID without its type prefix (`goal`), or a label, of an item in the project | Continues                 | Continues                          |
| Only a part of one or more of those                                                                 | Asks which item is meant  | Stops and lists the matches        |
| Anything else                                                                                       | Stops and lists the items | Stops and lists the items          |

An item is in the project when the recipe selects it, directly or through another integration, or when Calavera's records still hold it.

A whole name must always mean one item. No two items in the catalog share a name today, and a test will fail when an ID, an ID without its prefix, or a label matches two items.

### 3. What goes

- The item's recipe entry and its options. The rest of the recipe's text does not change.
- Its files, hook blocks, Claude Code settings groups, and `.gitignore` block.
- Its `package.json` scripts, and each development dependency that no other selected integration needs. `remove` runs the project's own command for this, such as `pnpm remove` or `vp remove`, so the lockfile stays correct.
- Its state records, its lock entry, and the package copy that the lock entry names.

Removing a plugin keeps the tool it extends. Removing `stylelint-order` keeps `stylelint` and every other Stylelint plugin. When `stylelint-order` was the only entry that brought `stylelint` in, `stylelint` takes its place in the recipe. The person can then remove `stylelint` by name.

A file that several integrations contribute to, such as `.stylelintrc.json` or the `quality` script, is written again from the integrations that stay.

### 4. When it stops

> **Note (2027-01-02, #1702):** Amendment 1 changes what `--force` does with scripts and shared settings groups, adds a cause that it does not lift, and corrects what is known about a package copy.

| Cause                                                                                                                          | With `--force`   | What the message says                                            |
| ------------------------------------------------------------------------------------------------------------------------------ | ---------------- | ---------------------------------------------------------------- |
| The person edited something that `remove` would delete or write again, including a script under a name that Calavera generates | Removes the item | What was edited, and the full command, with `-- --force` for npm |
| A selected item needs this one: a Stylelint plugin needs `stylelint`                                                           | Still stops      | Which items need it, and to remove those first                   |
| Something else of the person's still runs the item, such as a hook line or a `package.json` script under another name          | Still stops      | Where it is, and to remove that line first                       |
| The item is `skill-calavera`, which only `eject` removes (ADR-0017, Decision 2)                                                | Still stops      | To use `eject`                                                   |

`--force` only accepts the loss of the person's edits. It never overrides the other three causes, because they would leave the project broken or belong to `eject`, and the message explains why.

For a skill folder, an edit includes a file, a symbolic link, or an empty folder that the person added. `hashDirectory` misses the last two, so `clean` can delete them today (#1684). `remove`, `clean`, and `eject` use one shared check that finds all three.

For a package copy, the lock's `payloadHash` shows a changed or added file or folder in the payload, but it misses symbolic links. The shared check covers the payload too, and an edit there stops `remove` like any other edit. Nothing checks the rest of the package copy. The list therefore marks the payload as edited or unedited and the rest as "edits cannot be detected", as `eject` does, and approving the list approves deleting the whole copy.

### 5. Approval in the CLI

`remove` lists every change, marks each edited item, and asks before it writes. `--yes` approves the list. Without a terminal, or with `--json`, `remove` refuses to run unless `--yes` or `--dry-run` is given.

`--dry-run` prints the same list and writes nothing. npm keeps `--dry-run` for itself when the `--` is missing, as in `npm create project-calavera remove goal --dry-run`. The command then receives only `remove goal`, but npm sets the environment variable `npm_config_dry_run` to `true`. When `remove` finds that variable and did not receive `--dry-run`, it stops and prints the correct command, with `--`. npm 11.21.3 behaved this way when checked on 2027-01-01.

### 6. Approval in MCP

> **Note (2027-01-02, #1702):** In Amendment 1, `dry_run_remove` takes `names`, an array of one, in place of `name`.

| Tool             | Inputs                      | What it does                                                                               |
| ---------------- | --------------------------- | ------------------------------------------------------------------------------------------ |
| `dry_run_remove` | `name`, `config`?, `force`? | Writes the list to `.calavera/tmp/remove-plan.json`, and returns it with the plan's digest |
| `apply_remove`   | `planDigest`                | Removes what that plan lists. Annotated as destructive                                     |

The agent shows the list to the user and calls `apply_remove` only after the user approves it. When `dry_run_remove` stops because of an edit, the agent asks the user whether to lose that edit, with its client's question tool, such as `AskUserQuestion` in Claude Code. It calls `dry_run_remove` with `force: true` only after a yes. The tool descriptions say so.

The plan records the name, the recipe's path, and `force`, so `apply_remove` needs only the digest. It refuses to run when there is no plan, when the digest is not that of the plan on disk, or when the project no longer matches the plan. The digest ties the removal to the list this user approved, even when another agent runs a dry run in between. This is a second approval boundary. `dry_run_apply` stays the boundary for apply, and no existing safety test changes.

WebMCP gets no removal tool. The Composer web page cannot write to a project, so it could only change the recipe and leave everything else behind.

### 7. Writing

> **Note (2027-01-02, #1702):** Amendment 1 moves the lock and the rollback before planning. The order of the writes does not change.

Right before it writes, `remove` takes the artifact transaction lock, rolls back an interrupted artifact transaction as `apply` does, and checks the project again. It stops when the approved list no longer holds. A dry run that finds an interrupted transaction stops and names the remedy.

It then writes in this order:

1. Hook blocks, settings groups, scripts, and the `.gitignore` block, so that nothing runs a deleted file.
2. The files.
3. The development dependencies.
4. The package copy, and then the lock entry.
5. The recipe.
6. The state.

A skill folder or a package copy first moves into `.calavera/tmp/` in one rename, and `remove` deletes it there. A delete that fails therefore never leaves half of the folder in place, where the next run would take it for an edit.

The recipe and the state come last so that one of them still names the item when a step fails. The error names what was done and what was not, and running the same command again finishes the removal. In MCP, the agent starts again with `dry_run_remove`. While the recipe still selects the item, `apply` would install it again.

Anything that is already gone, or already holds what `remove` would write, is not an edit. The next run also deletes a folder that a failed run left in `.calavera/tmp/`.

### 8. Shared planner and required fixes

`remove` and `clean` share one planner, so the rules for what belongs to an item exist once. `clean` still keeps edited files and still has no `--force`.

`remove` ships with support for every kind of item. These fixes are part of the work and land before it:

| Issue | What it fixes                                                                                          |
| ----- | ------------------------------------------------------------------------------------------------------ |
| #1684 | The shared check for links and empty folders                                                           |
| #1679 | `clean` removes the lock entry of each item it removes, and keeps the entry of an edited item it keeps |
| #1409 | `clean` removes the files, scripts, and dependencies of an integration                                 |

#1682 then adds the CLI command and #1683 adds the MCP tools. Package copies that `artifacts update` leaves behind are a separate question (#1575).

## Consequences

- A person no longer edits the recipe by hand or runs `artifacts install` to remove an item.
- `remove` ships later than a version for skills only would, because it waits for the three fixes.
- `editJson` must learn to remove or replace one array entry without changing the text around it.
- The state does not record who added a development dependency. `remove` therefore takes out one that the person had installed before Calavera, and the list shows it before approval.
- `remove` does not search source files for imports. Tests that import `fast-check` fail after it is removed, and the list says so.

## Alternatives considered

- **`clean --integration <name>`.** Rejected by the owner. npm keeps the flag without `--`, and `clean` would gain a second job, editing the recipe.
- **Keep edited files and remove the rest.** Rejected by the owner. It leaves half an item behind, and `--force` states the intent clearly.
- **Remove dependent items too.** Rejected. A person who names one item should not lose another.
- **Ship skills first and integrations later.** Rejected by the owner, because the final design is already known.
- **One MCP tool with a `dryRun` input.** Rejected. An agent could skip the preview.

## Amendment 1: Rollback, `--force`, and a List of Items

- **Status:** Proposed
- **Date:** 2027-01-02
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1702

A review of Decisions 4 and 7 against the code found statements that do not hold and cases that no decision covered. On 2027-01-02 the owner settled when `remove` rolls back, that the project's scripts stay, that `--force` covers only edits, and what happens to a shared settings group. The owner also asked for a list of items from the first version. The details below follow from those answers and from the code.

### When it rolls back

`remove` takes the artifact transaction lock and rolls back an interrupted transaction before it plans, as `apply` does, and checks the project again after approval. In the order of Decision 7, a pending transaction usually stops `remove` before it reaches the rollback: `folderMode` in `project-mode.js` reports the mode as unknown, and `remove` works only in a managed project.

This is the one exception to Decisions 1 and 5: the rollback writes before the plan and before approval. Nothing of the removal itself is written before then.

The refusals in Decision 5, a list with more than one name, and those of `apply_remove` for a missing plan or a wrong digest, come first and change nothing. `apply_remove` compares the project with the plan after the rollback. `remove` rolls back only the folder it runs in. When the rollback itself refuses, because a file changed since the interruption, `remove` stops, also with `--force`.

A run that stops or is cancelled after a rollback has already changed files, so its message says what the rollback changed. A dry run that finds an interrupted transaction, `dry_run_remove` included, rolls nothing back and writes no plan. It stops and names the command that does the rollback.

### What `--force` covers

| What `remove` finds                                                                                                                                                                                           | Without `--force`              | With `--force`                                            |
| ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------ | --------------------------------------------------------- |
| A script that `remove` would delete or write again, when the script is the project's                                                                                                                          | Stops, as for any edit         | Removes the item. The script stays, and the list names it |
| The person's own hook in the Claude Code settings group that holds Calavera's                                                                                                                                 | Stops, as for any edit         | Removes only Calavera's hook. The person's hook stays     |
| Something it cannot read or safely write again, such as a damaged marker pair in a hook or `.gitignore`, a `.claude/settings.json` that is not valid JSON, or a hook file that is unreadable or a broken link | Stops, and says what to repair | Still stops                                               |

ADR-0025 decides which scripts are the project's. The state gives an edited script and a script that predates Calavera the same record, `owner: "project"` (`classifyPackageScripts` in `package-script-ownership.js`), so `--force` cannot delete one without risking the other. An edited copy of Calavera's script therefore stays too. A script that stays can still run the removed item and then fails, so the list says which ones do. A value that `remove` itself wrote in a run that failed part way is not the project's (Decision 7).

In that settings group, a hook that equals the recorded one is Calavera's. When the recorded hook is missing and exactly one hook in the group runs the item, that hook is the edited copy, and `--force` removes it. Any other hook that runs the item is the person's, so the third row of the table in Decision 4 applies and `remove` stops, also with `--force`.

### A list with one item

The owner wants a later version to remove several items without a redesign. The core function, the shared planner, the plan file, and the `--json` output therefore hold a list of items, and `dry_run_remove` takes `names`, an array, in place of `name`. For now the list holds exactly one item. With more than one name, the CLI and `dry_run_remove` stop before anything is written and say that only one is supported.

### What the code can detect

Two statements in Decision 4 need a correction:

- In a project that Vite+ manages, the state records a hash of each whole package copy (`packageCopies` in `state.js`). When a recorded hash differs, the copy changed after `apply` recorded it. `artifacts install` can also cause this, because it writes copies without updating the record. `remove` cannot tell that from an edit, so it stops as for an edit, and the message says that the copy changed. When it matches, or when none is recorded, edits outside the payload cannot be detected: `apply` records a copy as it finds it, and the hash skips symbolic links and empty folders.
- No code searches `package.json` scripts for a use of the item. `wiringFilesThatMention` reads only `.vite-hooks/` and the Claude Code settings files. The third row of the table in Decision 4 needs that search, and #1682 adds it.
