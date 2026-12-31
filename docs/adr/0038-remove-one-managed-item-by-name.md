# ADR-0038: `remove <name>` Removes One Managed Item

- **Status:** Proposed
- **Date:** 2026-12-31
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1681
- **Code references:** Code is cited by file and symbol, not by line number.
- **Decides:** that `create-project-calavera remove <name>` takes one skill, hook, agent, or integration out of the recipe and the project in a single command, how it matches the name, and what it keeps. The Model Context Protocol (MCP) server offers the same removal in two steps, `dry_run_remove` and `apply_remove`. WebMCP does not offer it. This amends [ADR-0018](0018-cli-mcp-webmcp-responsibilities.md), Decisions 1 and 3. Implementation is in #1682 (CLI) and #1683 (MCP).

## Context

A person who wants one skill out of a managed project needs three steps today: delete its entry from `calavera.config.json`, run `clean`, and run `artifacts install` to drop its entry from `.calavera/artifacts.lock.json` (#1679). `apply --tool` (#1566) adds an integration by name, and nothing takes one away by name.

On 2026-12-31, the owner decided three things:

1. The command is `remove <name>`.
2. One command covers every kind of managed item. Calavera works out the kind from the name, and asks the person when the match is unclear.
3. Both the CLI and the MCP server offer it.

The rest of this record is proposed.

## Evidence

`npm create` keeps options for itself unless `--` comes first. On 2026-12-31, npm 11.21.3 ran a script that prints its arguments, through `npm exec`, which `npm create` uses:

| Arguments given to npm            | Arguments the script received                 |
| --------------------------------- | --------------------------------------------- |
| `remove foo`                      | `remove`, `foo`                               |
| `remove foo --dry-run`            | `remove`, `foo`                               |
| `remove foo -- --dry-run`         | `remove`, `foo`, `--dry-run`                  |
| `clean --integration bombadil`    | `clean`, `bombadil`, and npm prints a warning |
| `clean -- --integration bombadil` | `clean`, `--integration`, `bombadil`          |

Two consequences follow. A plain name works without `--`, and a flag does not. More important, a person who types `remove foo --dry-run` through npm runs a real removal, so the command must not rely on `--dry-run` alone for safety.

Six facts about the code shape the decision:

- **A short name is unique today.** The catalogs hold 18 artifacts and 18 integrations. No ID, label, or ID without its type prefix names two of them. The lookups in `recipe.js` accept an ID, a label, or, for artifacts, a source path, and not yet the short name.
- **`clean` already has most of the removal.** `cleanManagedItems` in `index.js` removes files and wiring that the recipe no longer selects, keeps edited files, and stops on edited wiring. It takes everything stale, not one item, and it does not write the artifact lock.
- **An integration leaves things behind.** Dropping one from the recipe leaves its `package.json` scripts and development dependency (#1409).
- **The JSON editor cannot remove one array entry.** `editJson` in `utils/json-edit.js` sets or removes object members. Setting `ai` to a shorter array would reformat the entries that stay.
- **The edit check misses links and empty folders.** `hashDirectory` in `utils/hash.js` reads only regular files. A skill folder in which the person placed a symbolic link still counts as unedited, and `clean` deletes the folder. `eject` checks for both (`uncoveredSkillEntries` in `eject.js`).
- **`clean` does not recover an interrupted artifact transaction.** `apply` calls `recoverArtifactTransaction` first, and `clean` does not.

## Decision

### 1. The command

`remove <name>` takes exactly one name. A missing name or a second one stops the run with the usage. Accepting several names later would not break anyone.

It accepts `--config`, `--dry-run`, `--json`, and `--yes`. It refuses every other option, such as `--force` and `--integration`, because an ignored flag misleads (ADR-0031, Decision 1).

It works only in a project that Calavera manages. Elsewhere it stops and says that Calavera keeps no recipe or records there, so it cannot tell which files belong to the item. `--config` must name a recipe inside the project, because `remove` edits it.

### 2. How a name matches

Matching reads catalog metadata, so a new kind of item needs no new flag. Case does not matter. Calavera tries three steps in order and stops at the first that finds something:

1. The full ID, such as `skill-frontend-engineering` or `bombadil`.
2. The ID without its type prefix, such as `frontend-engineering`, or the label, such as "Frontend engineering".
3. Part of an ID or a label, among the items the recipe selects.

| Result                                    | In a terminal                              | MCP, `--json`, `--yes`, or no terminal  |
| ----------------------------------------- | ------------------------------------------ | --------------------------------------- |
| One match in step 1 or 2                  | Continues with it                          | Continues with it                       |
| Several matches in step 2                 | Asks which one, and shows each ID and kind | Stops and lists each ID and kind        |
| Any match in step 3, even a single one    | Asks which one, and shows each ID and kind | Stops and lists each ID and kind        |
| No match, or a match that is not selected | Stops and lists what the recipe selects    | Stops and lists what the recipe selects |

For example, `typescript-types` means `skill-typescript-types` in step 2, although `typescript-types-rules` also contains it. `typescript` alone reaches step 3, and Calavera asks.

An integration counts as selected when another selected one includes it, so naming it reaches the check in Decision 4.

A recipe entry that still uses a legacy `src` path stops the run and names `artifacts migrate`.

### 3. What it removes

For the named item, `remove` takes out:

- its entry in the recipe, with its `integrationOptions` member for an integration, and every other byte of the recipe stays;
- its files, its hook blocks, its Claude Code settings groups, and its `.gitignore` block;
- its records in `.calavera/state.json`, and its entry in `.calavera/artifacts.lock.json`.

Every other stale item, record, and lock entry stays for `clean`. The package copy in `.calavera/packages/` stays too, until #1575 decides about those copies.

An integration that only the named one includes goes with it. For example, when a recipe selects only `stylelint-order`, removing it also removes `stylelint`, and the list says so.

A file that several integrations share, such as `.stylelintrc.json`, is not deleted while one of them stays. It is written again from the integrations that stay, and an edited one is kept and reported. The rules for this belong to the integration work.

**Integrations wait for #1409.** Until it lands, naming an integration stops before anything is written and says that `remove` does not support integrations yet. Otherwise `remove bombadil` would claim more than it did. Skills, hooks, and agents ship first.

### 4. When it stops

`remove` stops before it writes anything in these cases:

- **Something that stays needs the item.** `skill-typescript-types` requires `typescript-types-rules`, and `stylelint-order` includes `stylelint`. The message names both items, and the person removes the dependent one first. Nothing is removed on the person's behalf.
- **The person edited the item's wiring.** An edited hook block or settings group is a conflict that names the file, as it is for `clean`.
- **The item is the base Calavera skill.** `clean` never removes `skill-calavera`, and only `eject` does (ADR-0017, Decision 2). The message names `eject`.

### 5. Files the person edited

An edited skill, hook, agent, or managed file stays in the project, and so does an item that other wiring still runs, under the rules `clean` has. The list marks each one as edited or still in use, with the reason, before anything happens.

A skill folder that holds a symbolic link or an empty folder that Calavera did not install is kept as well, because the recorded hash cannot show that the person did not add it. `clean` has this gap today, and because both commands share one planner, both get the check.

The recipe entry and the lock entry still go, because both say what the project selects. `clean` follows the same rule for the lock entry, which would settle the open question in #1679. The state record stays, so `clean` keeps reporting the item, and removes it once the person restores or deletes it.

`remove` has no `--force`. A person who wants an edited skill gone deletes its folder and runs `clean`.

### 6. Approval in the CLI

In a terminal, `remove` always shows the full list, the recipe edit included, and asks before it changes anything. This protects the person whose `--dry-run` npm kept. `--yes` approves the list. A run that cannot ask, because it has no terminal or uses `--json`, refuses without `--yes`.

`--dry-run` prints the same list and writes nothing.

### 7. Order of the writes

A real run first takes the artifact transaction lock and recovers an interrupted artifact transaction, as `apply` does. A dry run stops at one and names the remedy. `remove` does not hold the lock while it waits for the person. After the answer it takes the lock, plans again, and stops if the list changed.

It writes in this order:

1. The recipe, so that a run that stops later leaves the item stale, not selected and half missing.
2. The wiring and the `.gitignore` block, so that no hook runs a deleted script.
3. The files. A skill folder first moves into `.calavera/tmp/` in one rename and is deleted there, so a failed delete never leaves half a skill in place.
4. The artifact lock.
5. The state, last, so that its records cover everything not yet removed.

When a step fails, the error names what was done, what was not, and the remedy. Running `remove` again does not work then, because the recipe no longer selects the item. `clean` removes the files, wiring, and state records that are left, together with every other stale item, so the message says to run `clean --dry-run` first. `apply` removes a `.gitignore` block that is left, which `clean` does not. A lock entry that is left needs #1679, or `artifacts install` until then. `clean` and `eject` also need to delete a skill folder that a failed delete left in `.calavera/tmp/`, as `clean` does today for what an interrupted `eject` left there.

`remove` leaves an apply plan from an earlier dry run in place. The plan records a hash of the old recipe, so the next `apply` refuses it and asks for a new dry run. Without the plan, `apply` would run with no such stop.

### 8. The MCP tools

| Tool             | Inputs                        | What it does                                                  | Annotations                    |
| ---------------- | ----------------------------- | ------------------------------------------------------------- | ------------------------------ |
| `dry_run_remove` | `name`, and optional `config` | Returns the list, and writes `.calavera/tmp/remove-plan.json` | Not read-only, not destructive |
| `apply_remove`   | `name`, and optional `config` | Removes what the plan lists, then deletes the plan            | Destructive                    |

The names follow `dry_run_apply` and `apply_recipe`. Both input schemas are strict.

The plan records the matched ID, the recipe's path, the digests of the recipe, the state, and the artifact lock, and the whole list: each change with a digest of what it touches, and each kept item with its reason. The digest of a folder covers its symbolic links and empty folders, as ADR-0031, Decision 5, requires for the apply plan.

`apply_remove` plans again under the lock. It stops, and asks for a new dry run, when there is no plan, when the ID or the recipe's path differs, or when the new list differs from the plan's in any way. Comparing only the digests is not enough: a hook added after the preview can run the item's script from a file that the plan does not touch. A plan file, not a token the agent passes back, ties the removal to what the preview showed, as ADR-0024 does for apply.

An unclear name returns the matches as an error, so the agent asks the user. The tool descriptions tell the agent to show the user the list and to call `apply_remove` only after explicit approval.

`clean` and `eject` treat `remove-plan.json` as they treat the apply plan.

`dry_run_apply` stays the approval boundary for apply, and this ADR does not change it. `dry_run_remove` is a second boundary of the same kind, for removal only. No existing safety test changes.

ADR-0018 keeps lifecycle commands CLI-only unless a structured tool adds something a `--json` flag does not. Here it adds two things: an agent in the MCP flow stays in the flow where it added the item, and the removal is tied to an approved preview, which `remove --json --yes` is not. `clean`, `update`, `eject`, and the `artifacts` commands stay CLI-only.

### 9. WebMCP gets no removal tool

The Composer is a web page and cannot read or write a project. It could only produce a recipe without the item, which leaves the files, wiring, and records in place and looks finished when it is not. An agent that wants such a recipe already has `compose_recipe`.

### 10. How the safety properties hold

- **Only the CLI writes into projects.** Both MCP tools call the core function in the CLI package, as `apply_recipe` does.
- **Local edits are preserved.** Edited files stay, folders with links or empty folders that Calavera did not install stay, and edited wiring stops the run.
- **Nothing is removed unseen.** The CLI asks or needs `--yes`, and MCP needs a matching plan.

## Consequences

- Removing a skill takes one command, in the CLI and in MCP.
- The command list and the MCP tool list grow, and the README, the help text, the generated MCP notes, and the bundled skill need updates.
- An agent on an older pinned MCP version does not have the new tools. ADR-0018, Decision 7, covers how the skill handles that.
- `editJson` needs a way to remove one array entry and keep the text around it.
- `remove` and `clean` must share one planner. Two copies of the rules for edited files would drift apart. `clean` changes in three ways as a result: it keeps the skill folders that Decision 5 describes, it drops lock entries (#1679), and it deletes what a failed `remove` left in `.calavera/tmp/`.
- Until #1409 lands, the command covers artifacts only, and says so.

## Alternatives considered

- **`clean --integration <name>`.** Rejected by the owner. npm drops the flag without `--`, `--integration` is already an alias of `--tool`, and `clean` would gain a second job, editing the recipe.
- **A flag for each kind, such as `--skill`.** Rejected. The catalog already knows the kind, and each new kind would need a flag.
- **Remove dependents too.** Rejected. A person who names one item should not lose another. Naming both items makes the second removal a choice.
- **Accept a partial match when only one item fits.** Rejected. The command deletes files, so a guess costs more than a question.
- **Keep removal CLI-only, as ADR-0018 does for `clean`.** Rejected by the owner, for the reasons in Decision 8.
- **One MCP tool with a `dryRun` input.** Rejected. An agent could skip the preview, and one annotation could not describe both uses.
- **Edit the recipe and tell the person to run `clean`.** Rejected. `clean` also removes other stale items, and the work stays at two commands.
