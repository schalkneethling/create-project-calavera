# ADR-0031: `--force` Replaces the Four Reown Options

- **Status:** Accepted (2026-12-24, Schalk Neethling, on #1600)
- **Date:** 2026-12-23
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1600
- **Code references:** Code is cited by file and symbol, not by line number.
- **Decides:** the specific change behind [ADR-0030](0030-a-project-is-managed-by-calavera-or-not.md), Decision 5 and the `--force` parts of Decision 3 (item 2 of its Decision 10). `--reown-managed-file`, `--reown-managed-files`, `--reown-package-script`, and `--reown-package-scripts` are removed, and `apply`, `update`, and `init --apply` gain `--force`. The Model Context Protocol (MCP) tools `inspect_project`, `dry_run_apply`, and `apply_recipe` take one boolean input, `force`, in place of `reownManagedFiles` and `reownPackageScripts`. The apply plan gains two fields, `force` and `overwrites`, and its schema version becomes 3. An apply with a plan overwrites only the items the plan lists, and an apply without one asks first.

## Context

ADR-0030 gives the direction and the reasons, and this ADR does not repeat them. It exists because the change is a removal, and because it narrows the inputs of three public tools (ADR-0018, Decision 6).

The apply plan is `.calavera/tmp/apply-plan.json`, where #1599 moved it. A dry run that writes the plan also writes the `.gitignore` of that folder, so "writes only the plan" below covers both files. The dry run names that file by its full path, `.calavera/tmp/.gitignore`. Since #1599 it said "the `.gitignore`", which reads as the project's own file, and the release rehearsal failed because of it. #1600 fixes that regression.

## What exists today

| What apply meets                                                                                                                           | Without an option                                   | With a reown option                                                                   |
| ------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------- | ------------------------------------------------------------------------------------- |
| A managed file the state records, with other contents (`edited` in `managedFileDifference`, `managed-file-plans.js`)                       | Stops: "It appears to have local edits"             | `--reown-managed-file <path>` overwrites it                                           |
| A managed file the state does not record, with other contents (`unrecorded`)                                                               | Stops: "It is not recorded as Calavera-managed."    | Stops: `assertSafeManagedFileWrite` in `index.js` honors the option only for `edited` |
| An artifact output that differs from its source and from its record, or has no record (`assertSafeAiWrite`, `ai/artifacts.js`)             | Stops: "Refusing to overwrite existing AI artifact" | Stops: no option exists                                                               |
| A script under a name the plan writes, whose value Calavera cannot show it wrote (`classifyPackageScripts`, `package-script-ownership.js`) | Keeps the value as the person's (ADR-0025)          | `--reown-package-script <name>` replaces it                                           |

Four more facts shape the decision:

- **The plan does not know about overwrites.** `ApplyPlan` in `apply-plan.js` records the recipe hash, the lock digest, the artifacts, and the package copies. Nothing ties an overwrite to what the dry run showed, so an apply with a reown option replaces whatever the file holds by then.
- **The plan is ignored for a recipe without artifacts.** `readApplyPlanForRecipe` in `index.js` writes no plan for such a recipe, and such an apply reads a plan only to delete it.
- **`--yes` means two things.** `dryRunApplyTool` and `applyRecipeTool` in `mcp.js` both pass `assumeYes: true` and `json: true`, so the shared core cannot tell an `apply_recipe` call from a person who typed `--yes`.
- **MCP drops unknown inputs silently.** The three input schemas in `toolConfigs` are `z.object`, which strips a key it does not know. If the old inputs were only deleted, a call that passes `reownManagedFiles` would succeed and ignore it.

## Decision

### 1. The CLI

`--force` is a boolean option of `apply`, `update`, and `init --apply`. It takes no value and covers the whole run.

`parseArgs` refuses `--force` with every other command, and before `--new`, with a message that names the three commands it works with. This follows `--manifest-choice`, which `parseArgs` refuses in the same way, because an option that is silently ignored misleads: `clean --force` reads as if it deleted edited files. A `--force` after `--new` still goes to `vp create`, as every token there does (ADR-0010).

The four reown options are removed from `cliParseOptions`, with `reownManagedFiles` and `reownPackageScripts` in `CliOptions`. `parseArgs` then refuses each one before anything runs, with the "Unknown option" error every unknown option gets. No alias remains.

The `--help` text is:

```text
  --force              With apply, update, or init --apply: replace the managed
                       files, AI artifacts, and package.json scripts that apply
                       would otherwise stop on or keep as your own. Your version
                       is lost unless you save a copy first; --dry-run --force
                       lists each one
```

npm has a `--force` option of its own, so `npm create project-calavera apply --force` gives the option to npm, not to Calavera. The apply then runs without it, which is the safe outcome: it stops, or keeps the script. Every command Calavera prints comes from `calaveraCommand`, which adds the `--` npm needs.

### 2. The MCP tools

`inspect_project`, `dry_run_apply`, and `apply_recipe` take `force`, an optional boolean that defaults to `false`.

The three input schemas become strict, so a call with an input the tool does not declare fails with an error that names the input, before the tool runs. This is how the tools reject `reownManagedFiles` and `reownPackageScripts`, which #1600 requires. Rejecting only those two names would keep them in the code, which the removal rule in AGENTS.md rules out. The consequence is wider than the two names: any other undeclared input to these three tools, which is ignored today, is an error too. An agent that passes `config` to `inspect_project`, which only the other two tools declare, is one example. No declared input changes. The owner approved this for #1600. `callMcpTool`, which tests call without the server, applies the same check.

- **`inspect_project`** with `force: true` reports the managed files and scripts `--force` would replace as warnings, not as conflicts. It does not report AI artifacts, with or without `force`, because comparing them needs the package from the registry or the cache. The input description says that `dry_run_apply` gives the whole list.
- **`dry_run_apply`** with `force: true` returns the whole list (Decision 4) and writes the plan (Decision 5).
- **`apply_recipe`** with `force: true` overwrites only what the plan lists (Decision 6).

The core tells an MCP call from `--yes` by a separate option that `applyRecipeTool` passes, so `assumeYes: true` from MCP never approves an overwrite.

The descriptions in `recipeToolDescriptions` and `recipeToolInputDescriptions` (`recipe.js`), and both copies of the skill, tell the agent to pass `force` only after the user has seen the list and agreed to lose each item on it.

### 3. What `--force` overwrites, and what it does not

`--force` overwrites three kinds of item. Each is an item apply refuses to overwrite, or keeps, without it:

1. A managed file that `managedFileDifference` classifies as `edited` or `unrecorded`.
2. An AI artifact output that `assertSafeAiWrite` refuses. For a skill, the output is the whole folder: `copySkillDirectory` removes the folder and writes it again, so files the person added to it are deleted.
3. A script that `classifyPackageScripts` keeps as the person's, including one that a run without `--force` no longer names because it named it before.

A file, an output, or a script that already equals Calavera's is not an overwrite, as today. An overwritten item is recorded as Calavera's, as a reowned one is today.

Everything else keeps its rule, with or without `--force`:

- **Marked blocks.** An edited block in `.gitignore` or `.vite-hooks/`, and a hook group the person edited, stop apply (ADR-0015, Decision 5; ADR-0016, Decision 2).
- **A blocked rename.** When `lint` holds a value Calavera wrote and `lint:styles` holds one of the person's, the plan does not write `lint:styles` (`planScriptRenames`), and today's reown option refuses the name for that reason. `--force` replaces what `--reown-package-script` replaces today (ADR-0030, Decision 5), so both scripts stay, and `legacy-package-script-conflict` keeps naming the remedy.
- **The recipe.** A `calavera.config.json` that differs from one given with `--config`, or that `init` composes, keeps its own checks.
- **A file behind a link that leads outside the project.** Apply and its dry run stop when `--force` would overwrite one, as "Symbolic links" below explains.
- **An item of the wrong kind,** such as a folder where a managed file goes. Apply cannot show or replace its contents as a file, so it stops, as today. The error names the path, which today's `EISDIR` error does not.
- **The `artifacts` commands and the bootstrap.** They have no `--force`. They still refuse to overwrite an edited artifact, with the message they have today.

**Symbolic links.** When `--force` would overwrite a file through a link that leads outside the project, apply and its dry run stop, and the remedy is to replace the link with a file. Apply writes a managed file with `writeFile`, which follows a link. On 2026-12-23, `.editorconfig` was made a link to an edited file outside the project, and `apply --reown-managed-file .editorconfig` replaced the contents of the outside file. `--force` would extend this to unrecorded files, where such links are more likely: a person who links `.editorconfig` to a shared one in their home folder never had Calavera write it. The files the bootstrap writes (#1239) and the state file (#1434) follow the same rule.

For every other link, the dry run says which case applies:

| The link                                                                       | What `--force` does                                                              |
| ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------- |
| A managed file, or a locked hook or agent, that leads to a file in the project | Overwrites the file it leads to                                                  |
| A hook or agent without a lock entry                                           | Replaces the link itself, because the install transaction moves files into place |
| A skill folder                                                                 | Replaces the link itself, and never touches what it leads to                     |

Two related cases exist today without any option, and neither is an overwrite in the sense of this ADR: apply creates a missing file through a dangling link, and it updates a recorded, unedited file through a link. Both can write outside the project. This ADR does not change them, and they need an issue of their own.

### 4. What the dry run shows

The result gains `overwrites`, a list with one entry for each item `--force` replaces. It is empty when there is none.

| Field      | Managed file or AI artifact                                                                                                                         | Script                                  |
| ---------- | --------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| `kind`     | `managed-file` or `ai-artifact`                                                                                                                     | `package-script`                        |
| `path`     | The path of the file or folder                                                                                                                      | `package.json`                          |
| `script`   | Absent                                                                                                                                              | The name of the script                  |
| `reason`   | `edited` or `unrecorded`                                                                                                                            | `project-owned`                         |
| `contents` | One entry for each file that changes, with `path`, `current` (the person's text), and `replacement` (Calavera's text, or `null` when it is deleted) | One entry, with both values as they are |

For a skill folder, `contents` names every file that `--force` changes or deletes, and every symbolic link in the folder, with where it leads, because replacing the folder removes the link. A file that is not valid UTF-8 text is shown by its size and digest, and not by its bytes.

The human summary prints the same list, with both versions of each file and each value. It escapes control and format characters as `quoteScriptValue` does (#623), so a file cannot recolor or reorder the output. The MCP result carries the same texts, so the agent can show them.

Errors never carry contents. A stop names the path or the script only, because error text travels further than a dry-run result does, into logs and reports.

The finding kinds that name the removed options are renamed, because the kind is what an agent reads:

| Today                          | After                                                        | Severity |
| ------------------------------ | ------------------------------------------------------------ | -------- |
| `managed-file-reown`           | `managed-file-overwrite`                                     | Warning  |
| `package-script-reown`         | `package-script-overwrite`                                   | Warning  |
| None                           | `ai-artifact-overwrite`                                      | Warning  |
| `package-script-reown-unknown` | Removed: `--force` takes no names, so no name can be unknown | Error    |

A completed apply returns the same findings with the same kinds in the past tense: "apply replaced its contents with Calavera's" (#1264). Its `overwrites` lists the items without `contents`, and the human summary names each item it replaced.

### 5. The plan

The plan's schema version becomes 3, with two new required fields:

```json
{
  "schemaVersion": 3,
  "recipeHash": "sha256-…",
  "lockHash": null,
  "force": true,
  "overwrites": [
    { "kind": "managed-file", "path": ".editorconfig", "digest": "sha256-…" },
    { "kind": "ai-artifact", "path": ".agents/skills/goal", "digest": "sha256-…" },
    { "kind": "package-script", "path": "package.json", "script": "knip", "digest": "sha256-…" }
  ],
  "artifacts": [],
  "packageCopies": []
}
```

`digest` covers what the person has now, in the `sha256-` form the plan already uses. It is computed in full, not shortened as `textHash` is:

- **A file:** its bytes, and, when the path is a symbolic link, where the link leads. A link that is pointed at another file with the same bytes is therefore a change.
- **A skill folder:** the path and bytes of every file in it, and the path and target of every symbolic link. `hashDirectory` is not enough, because `collectFiles` skips links.
- **A script:** its value as canonical JSON (`canonicalJSON`), because the value may not be a string.

`overwrites` is empty when `force` is `false`. The mode and the removals of a not-managed run are for #1604 (ADR-0035) to add. `overwrites` holds only overwrites, so that ADR can add its own field without changing this one.

**When a dry run writes or deletes the plan.** This replaces the first two rows and the error row of the table in ADR-0024, Decision 2. The rows for `apply-at-ancestor` and `create-here` still say which folder holds the plan, and the conditions below decide whether one is written there. The other rows stay.

| The dry run                                                                       | The plan                                           |
| --------------------------------------------------------------------------------- | -------------------------------------------------- |
| Finishes, and the recipe selects an artifact or `overwrites` is not empty         | Written, replacing an earlier one                  |
| Finishes, the recipe selects no artifact, and `overwrites` is empty               | Not written; an earlier one is deleted             |
| Stops with an error, ran without `--force`, and an earlier plan has `force: true` | The earlier plan is deleted, and the error says so |
| Stops with any other error                                                        | An earlier plan stays, as today                    |

The third row is needed because of an ordinary sequence. A person runs the dry run with `--force`, sees an edited file they want to keep, and runs the dry run without `--force`. That run stops on the same file. If it left the plan, the person could move the file away and still have their next `apply` stop, on a plan for a choice they had dropped. The row covers every error, because #1600 asks that no dry run without `--force` leaves such a plan. Without the plan, apply still asks before it overwrites anything (Decision 7), but it resolves the version of an unlocked artifact again, as any apply without a plan does. The error therefore tells the person to run the dry run again before they apply. In the last row, the plan stays for the reason ADR-0024 gives: it is still the last one the person reviewed.

The third row applies once the core has settled which folder it plans for. A run that fails earlier, for example on a recipe that is not valid JSON, or that ends at the manifest question, leaves the plan.

A dry run deletes the plan with `deleteApplyPlan`, which removes only the bytes the run read, and reports it in `removedPlanPath`. A plan it cannot delete is reported as a leftover. `approvalBoundary` and the summary headline say that the earlier plan was deleted, in place of "No files were changed."

### 6. What apply checks, and every stop

**When apply uses the plan.** Apply checks the plan when the recipe selects an artifact, when the run uses `--force`, or when the plan has `force: true`. Any other apply, which is one without artifacts and without `--force` on either side, can overwrite nothing of the person's. It ignores the plan and deletes it at the end, even when the plan is damaged or has an old schema version, as today.

**The order of the checks.** Apply checks that the plan is usable, then `force`, then the recipe hash, the lock digest, and the artifact list as today, and then the overwrites. All of them run before apply writes anything, except for the rollback of an interrupted transaction, which `errorAfterRollback` already reports. Resolving packages can still fill the registry cache, as today.

Two parts of the code must move for that to be true:

- In a folder without a `package.json`, with or without `--manifest-choice create-here`, apply creates one (`ensurePackageJSON`) and records it in the state before it checks the managed files and prepares the artifacts. The comparison moves before that write.
- An artifact that has no lock entry is installed in a transaction (`stageArtifactInstall`), which commits before apply writes the managed files. The comparison covers every kind of item and runs before that commit. Both that install and `buildAiApplyResult` receive the approved list, so no path overwrites an artifact without it. `installUnlockedArtifacts` adds the remedy `artifacts install --dry-run` to an error raised before the commit. The stops below keep their own remedy instead, as a refused approved version does today, because that command has no `--force`. The first row is the exception: the refusal without `--force` exists today, and a C8 test in ADR-0024, Decision 8, Group 4 ("an untracked file at an artifact destination stops apply and dry run without changes") requires the existing remedy, so it carries both.

Apply reads each item again right before it overwrites it, and stops when it changed. This closes the time a prompt or an install leaves open. With `--force`, the same holds for the files apply merges its own lines into without listing them, `package.json`, `.gitignore`, `.env.schema`, and `.coderabbit.yaml`, because the question of Decision 7 can wait while the person edits one. It holds for the files that hold an artifact's wiring too, `.vite-hooks/*` and `.claude/settings.json`. Apply also plans the wiring again after the question and before an install, so an edit made while the question waited that conflicts with the wiring stops apply before the artifacts are installed. In a folder without a `package.json`, apply has already created that file and `.calavera/state.json` by then. A conflict that appears while the install commits stops apply after the install, and the error says so. For an artifact without a lock entry, the check comes right before the transaction commits.

| Apply stops when                                                                                      | The remedy it names                                                                                                                                |
| ----------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| A managed file or artifact is edited or unrecorded, and the run has no `--force`                      | Keep it: move or rename the file, or deselect the tool. Replace it: run the dry run with `--force`, which lists everything `--force` would replace |
| The plan cannot be used, including one with schema version 2                                          | Run the dry run again, or delete the plan                                                                                                          |
| The plan has `force: true`, and the run has no `--force`                                              | Run apply with `--force` to apply what the dry run showed, or run the dry run again without it                                                     |
| The plan has `force: false`, and the run has `--force`                                                | Run the dry run with `--force`, or run apply without it                                                                                            |
| The recipe, the lock, or the artifact list differs from the plan                                      | As today, with `--force` in the dry-run command when the run has it                                                                                |
| Apply would overwrite an item the plan does not list                                                  | Run the dry run with `--force` again, and review the item it names                                                                                 |
| A listed item changed, or no longer exists, since the dry run                                         | The same                                                                                                                                           |
| An item changed between the comparison and its write                                                  | The same; the error names what this run already wrote                                                                                              |
| There is no plan, the run has an overwrite, it cannot ask, and `--yes` is not given                   | Run the dry run with `--force` and then apply, or add `--yes`                                                                                      |
| `apply_recipe` has an overwrite and no plan                                                           | Call `dry_run_apply` with `force: true` and show the result to the user                                                                            |
| An item is of the wrong kind                                                                          | Move it away, then run the command again                                                                                                           |
| `--force` would overwrite a file through a link that leads outside the project; the dry run stops too | Replace the link with a file, then run the command again                                                                                           |

In MCP, each remedy names `dry_run_apply` and `force: true` in place of the command.

A listed item that now equals Calavera's text also stops apply, because its contents changed. Letting it pass would be safe, but it would be a second rule for the same field, and a new dry run costs little.

### 7. An apply without a plan

Running `apply` without a dry run stays possible. When the run has no overwrite, nothing changes, with or without `--force`. When it has one:

| The run                                | What happens                                                                                                                                                                                                                                                           |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| In a terminal                          | Apply prints the list the dry run prints, with both versions of each item, and asks once whether to replace them all. The default answer is no. "No" and a cancel both end the run through the normal cleanup, with exit code 0 and a message that nothing was changed |
| With `--json`, or without a terminal   | Apply stops, names each item, and writes nothing                                                                                                                                                                                                                       |
| With `--yes`, with or without `--json` | Apply overwrites, and names each item afterward                                                                                                                                                                                                                        |
| `apply_recipe`                         | It stops and asks for `dry_run_apply`                                                                                                                                                                                                                                  |

The question comes after apply has staged the packages, so it does not use `exitIfCancel`, which ends the process and would leave the staging folder behind. `canPrompt` decides whether a run can ask, as it does for the other prompts of apply.

With a plan, apply does not ask again, because the plan is the approval. `--yes` does not get past a plan that no longer matches: a mismatch is a conflict, and `--yes` only answers a question.

**`init --apply`** writes and reads no plan (ADR-0024, Decision 2). With `--force`, its dry run prints the list, its existing question covers it, and the list goes to the apply in memory with the digests, as `approvedArtifacts` and `approvedPackageCopies` do. The list is an approval even when it is empty. `init` passes `assumeYes: true`, so a missing list would otherwise count as `--yes`. An item that changed or appeared while the question waited stops the apply, with `apply --dry-run --force` as the remedy.

**`--manifest-choice apply-at-ancestor`** passes `force` on. The ancestor has no state, or the choice stops, so every differing file there is `unrecorded`. The plan is read and written in the ancestor's folder, as today.

### 8. The messages and documents that change

- **A kept script.** `project-owned-package-script` ends with the dry run, not the apply: "To replace it with Calavera's value, run: `npm create project-calavera apply -- --dry-run --force`. It lists everything `--force` would replace, not only this script." A direct `apply --force` would stop on the plan the current dry run may have written, and it would replace items the person had not seen. `handBackCommandFor` keeps the working directory, the recipe path, and the flags it adds today, and a dry run's command also keeps its `--tool` flags. Without them, the suggested dry run would plan a recipe without the added tool and not list the script. Today that mistake ends in the unknown-name error, which this ADR removes.
- **The doctors.** The remedy for an edited managed file (`managedFileIssue` in `doctor-report.js`) names the dry run with `--force` in place of `--reown-managed-file`. The notes about an unrecorded file keep offering only ways to keep it (`unrecordedFileNote` in `phase-lines.js`), but their comments change, because `--force` does have an effect on such a file.
- **Texts that become false without naming an option.** These say that only a recipe with an artifact gets a plan, that any other dry run writes nothing, or that the plan holds only artifact versions: the `--dry-run` text in `formatHelp`, `dry_run_apply` in `recipeToolDescriptions`, the `planPath` description and `approvalBoundary` in `mcp.js`, `planHeadline` in `apply-summary.js`, and the README's section on the plan.
- **Documents.** The README, `docs/vite-plus.md`, `SKILL.md` in `packages/cli/src/bootstrap/calavera/` and in `packages/artifacts/skill-calavera/`, and the line patterns in `scripts/rehearsal-checks.mjs`.
- **Earlier ADRs.** The pull request with the code adds a dated note to ADR-0018, ADR-0024, and ADR-0025.

## How C8 holds

- **Only the CLI writes into projects.** `--force` adds no writer. It stops at a link that leads outside the project instead of overwriting the file there (Decision 3).
- **`dry_run_apply` is the approval boundary.** The dry run lists every overwrite with both versions, the plan records each with a digest, and an apply with a plan overwrites no other item. `apply_recipe` overwrites nothing without a plan. Today, by contrast, a reown input replaces whatever the file holds when apply runs.
- **Local edits are preserved.** Without `--force`, every refusal and every kept script stays. With it, the person has asked for the loss and has seen it, or has accepted it unseen by typing `--yes`.
- **Artifacts are not written to `package.json`.** Unchanged.
- **Conflicts surface as a hard stop or a migration decision.** Every mismatch between the plan and the run is a hard stop. `--force` is the migration decision.

### The tests that change

The C8 tests that change are those ADR-0030 names for this item, two more that the owner approved for #1600 on 2026-12-24, because both follow from ADR-0030, Decision 3, and three that the owner approved on 2026-12-26, because they follow from Decision 2 of this ADR. If any other cannot pass, the implementation stops and opens a decision issue.

The two approved on 2026-12-24 are:

- `expectedApplyPlan` in `project-snapshot.mjs`, which `assertOnlyApplyPlanWritten` compares the plan with, expects schema version 3, `force`, and `overwrites`. The comparison stays exact. Eight test files use it.
- In `apply-plan.test.mjs`, "a dry run without artifacts writes no plan, and its apply deletes an earlier plan …" starts from an earlier plan and asserts that the dry run changes nothing. It asserts instead that the dry run deletes that plan and writes nothing else.

The three approved on 2026-12-26 passed `noInstall: true` to `dry_run_apply`, which never declared that input. The strict inputs refuse the call before the link is checked, so the tests pass `noInstall` only to `apply_recipe`. Every assertion stays, the refusal message included:

- In `calavera-linked-state-folder.test.mjs`, "MCP dry_run_apply refuses a linked .calavera for a recipe without AI items and changes nothing", which ADR-0024, Decision 8, lists in Group 3.
- In `calavera-linked-state-file.test.mjs`, the two tests "MCP dry_run_apply refuses a … .calavera/state.json link to outside the project and changes nothing", one for a link to a state file and one for a dangling link.

The other tests that change are:

- **`check-config-schema.test.mjs`:** "apply can re-own approved managed file drift before writing recipe updates" passes `force: true`. It keeps its assertions that apply refuses the edited file without the option and replaces it with the option. Its title says that the edit is replaced, which settles #1260. The case for the option parser covers `--force`.
- **`reown-managed-file-wording.test.mjs`:** is renamed after `--force`, and checks the same warning, help text, input description, and skill line in the new words.
- **`package-script-ownership.test.mjs`** and the ADR-0025 cases in **`dry-run-unchanged.test.mjs`:** pass `--force` where they passed a name. The two tests of an unknown name go with the error they test. The blocked rename gains a test that `--force` keeps both scripts.
- **The tests of a dry run without artifacts:** still assert that it writes nothing when there is no overwrite and no earlier plan.
- **Two fixtures with the schema version:** `apply-plan-module.test.mjs` and `formatted-package-copies.test.mjs` hold the number 2, which becomes 3.
- **Tests outside C8 that pass a reown option or assert its messages:** change their input and expected text only. `git grep -i reown` lists them.
- **`manifest-choice.test.mjs`:** the two tests of the `package.json` that a stopped apply leaves behind stop apply with an artifact that has no reachable registry. A refused file now stops apply before `package.json` exists. Their assertions on the created file stay. They are not C8 tests.

New tests cover each row of the tables in Decisions 5, 6, and 7, through the CLI and through MCP, and each fails when its check is removed. They include a file that appears after the dry run, a file added to a skill folder, a symbolic link in a skill folder, a link that leads outside the project, a script whose value is not a string, an unlocked artifact whose output exists, a folder without a `package.json`, with and without `create-here`, where a stop leaves none behind, a dry run with `--tool`, a declined question that leaves no staging folder, and the old inputs refused by the running MCP server.

## Changeset and release note

- **`create-project-calavera`: major.** It removes four options and two inputs, and it renames finding kinds.
- **`@schalkneethling/calavera-skill-calavera`: minor,** as the changeset that added the guidance on `reownPackageScripts` was, because the skill names an input that older servers do not have.

The release note says:

> **`--force` replaces the reown options.** `--reown-managed-file`, `--reown-managed-files`, `--reown-package-script`, and `--reown-package-scripts` are gone. Run `apply --dry-run --force` to see every file, AI artifact, and script that Calavera would replace, with your version and Calavera's, and then `apply --force`. `--force` covers all of them at once: to keep one, save a copy first. It also replaces files Calavera has no record of, which no option did before.
>
> When the dry run lists something to replace, apply replaces only that. If a listed item changed since, or another one appeared, it stops and asks for a new dry run. Without a dry run, `apply --force` asks first, and `apply --force --json` needs `--yes`. A script that passes a reown option with `--json` must pass `--force --yes` instead.
>
> In MCP, `inspect_project`, `dry_run_apply`, and `apply_recipe` take `force: true` in place of `reownManagedFiles` and `reownPackageScripts`, and they refuse an input they do not know. `apply_recipe` replaces nothing without a `dry_run_apply` that listed it. The finding kinds `managed-file-reown` and `package-script-reown` are now `managed-file-overwrite` and `package-script-overwrite`, and `package-script-reown-unknown` is gone. When you update the skill, update the `create-project-calavera` version pinned in your MCP configuration too.
>
> A plan that an earlier release wrote is refused. Run the dry run again.

ADR-0018, Decision 6, asks how each group of users meets the change. A registration with a pinned version keeps the old inputs until the pin changes. One without a version meets the new inputs on its next launch, where an old input is refused by name. WebMCP does not change. A new skill with an older pinned server may pass `force`, which that server drops: the apply then stops or keeps the script, so nothing is lost.

## Litmus test

Vite+ has no equivalent. This is Calavera's own lifecycle (ADR-0030, "Litmus test").

## Consequences

- **There is no choice per file.** A person with an edited file and a script of their own cannot replace only one with an option. They save the other one first, or remove the edited file so that apply writes it again.
- **`--force --yes` without a plan overwrites unseen.** That includes a run after a dry run that listed nothing for a recipe without artifacts, because that dry run writes no plan (ADR-0030, Decision 3). A file that appears in between is replaced without anyone having read it. ADR-0030 accepts this for a person who writes `--yes`. A pipeline that wants the protection runs the dry run first and leaves `--yes` out, because a plan needs no question.
- **Calavera's text can differ from the text the dry run showed.** The plan protects the person's version, not Calavera's. The recipe hash does not cover `--package-manager`, the formatter's settings, or the Calavera version, so a change to one of them between the two runs changes what apply writes, as it does for every other file today.
- **A plan made with `--force` stops a plain apply,** even when its list is empty because the recipe selects an artifact and nothing else differs. The error names both ways out.
- **The dry-run result carries file contents.** An MCP client therefore sends the text of an overwritten file to the agent. The files are tool configuration and agent files at paths Calavera chooses, in a project the agent already works in.
- **Other undeclared MCP inputs are refused** (Decision 2).

## Alternatives considered

- **Reject only the two old MCP inputs.** Not chosen. The code would keep both names, as a legacy path that must later be removed.
- **Delete the old inputs and let the schema drop them.** Not chosen. A call with an old input would succeed and do something else than it asked for.
- **Record Calavera's text in the plan too.** Not chosen. ADR-0030 has the plan record a digest of what the person would lose, which cannot be recovered. Calavera's text can be written again.
- **Keep the earlier plan whenever a dry run stops.** Not chosen. A plan made with `--force` would then stop the next plain apply, which #1600 rules out.
- **Delete the earlier plan whenever a dry run stops.** Not chosen. A registry failure would discard the artifact versions the person reviewed, and the next apply would resolve them again (ADR-0024, Decision 2).
- **Let `--yes` get past a plan that does not match.** Not chosen. It would turn the plan's hard stop into a question that is already answered.
- **Print `apply --force` as the command that replaces a kept script.** Not chosen. The person asked about one script, and the command replaces every item (Decision 8).
- **Follow a link that leads outside the project.** Not chosen (Decision 3). `--force` would replace a file that other projects may share.
