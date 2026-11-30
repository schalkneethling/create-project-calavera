# ADR-0025: A Generated Script the Person Edited Stays Theirs Until a Flag Hands It Back

- **Status:** Proposed (2026-11-30)
- **Date:** 2026-11-30
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/624, implemented by https://github.com/schalkneethling/create-project-calavera/issues/703
- **Decides:** what `apply` and `apply_recipe` do with a `package.json` script under a name Calavera generates when its value is not one Calavera wrote. Such a script is the person's. Apply keeps it, records it as project-owned in `.calavera/state.json`, and names it once in the dry run and once in the summary, with both values and the command that hands it back. A new flag, `--reown-package-script <name>` (and its list form `--reown-package-scripts <names>`), modeled on `--reown-managed-file`, hands a script back, so apply replaces the person's value with Calavera's. The rule covers every script Calavera generates, not only the four names the `existing-package-script` warning checks today. To know which value Calavera last wrote, the state file gains one record, `packageScripts`, which also takes over the job of the `qualityScript` record. A script with no record is Calavera's when its value is the one this release writes, or, in a project an earlier apply recorded, one an earlier release wrote; any other value is the person's. The owner decided the rule on 2026-11-30 on #624; this document records it and settles the details the ruling left open, two of which need the owner's confirmation (see "Owner decisions"). It changes no code. None of the project brief's safety invariants (C8) is weakened, and one is now enforced where it was not (Decision 10).

## Context

Apply writes the scripts it generates into `package.json` by merging them over the existing ones (`packageJSON.scripts = { ...packageJSON.scripts, ...scripts }`, `packages/cli/src/index.js:3459-3462`). A value the person changed is overwritten on the next apply. #703 reports what that cost in shorty-pants, the owner's project that Calavera manages: a recipe change that touched only `integrationOptions.github-repository-controls.releaseEnvironment` rewrote four scripts the project had customized for a reason:

| Script            | The project's value                                           | After apply (4.1.0)                 |
| ----------------- | ------------------------------------------------------------- | ----------------------------------- |
| `knip`            | `knip --config knip.config.ts --tsConfig tsconfig.build.json` | `knip`                              |
| `lint:html`       | `html-validate "web/**/*.html"`                               | `html-validate "**/*.html"`         |
| `lint:styles`     | `stylelint "**/*.{css,scss}" --allow-empty-input`             | `stylelint "**/*.{css,scss}"`       |
| `lint:styles:fix` | `stylelint "**/*.{css,scss}" --allow-empty-input --fix`       | `stylelint "**/*.{css,scss}" --fix` |

The dry run warned about `lint:styles` and `lint:styles:fix` only. #624 asked the owner to decide the rule under C8 (`docs/evolution-brief.md`), which says that local edits are preserved and that a conflict surfaces as a hard stop or a migration decision. A warning followed by a replacement is neither.

The owner decided on 2026-11-30 (https://github.com/schalkneethling/create-project-calavera/issues/624, owner comment of that date):

- A generated script whose value differs from the value Calavera last wrote is the person's. `apply` and `apply_recipe` keep it, record it as project-owned in `.calavera/state.json`, and name it once in the summary and the dry run, with the command that hands it back.
- A flag modeled on `--reown-managed-file` hands a script back, so `apply` replaces it with Calavera's value. The ADR names the flag.
- The rule covers every script Calavera generates, not only the four names in the `existing-package-script` list.
- Not a hard stop, because an edited script is usually deliberate, as the shorty-pants report shows, so stopping every re-apply would punish the common case.

The owner also ruled that this ADR lands before any test changes, because `packages/cli/scripts/dry-run-unchanged.test.mjs` (line 164 when the ruling was written, line 162 now) asserts the current replace-with-warning behavior, and that #703 is fixed by implementing the rule. Both issues belong to the apply-safety release (#1410).

## What exists today

### The scripts Calavera generates

`buildScripts` (`packages/cli/src/index.js:1819`) plans these names. Each is written only when its integration or recipe flag is selected.

| Script                | Value this release writes                                                                      | Selected by                            |
| --------------------- | ---------------------------------------------------------------------------------------------- | -------------------------------------- |
| `lint:styles`         | `stylelint "**/*.{css,scss}" --allow-empty-input`                                              | `scripts.lint` with `stylelint`        |
| `lint:styles:fix`     | `stylelint "**/*.{css,scss}" --allow-empty-input --fix`                                        | `scripts["lint:fix"]` with `stylelint` |
| `react:doctor`        | `react-doctor --offline`                                                                       | `react-doctor`                         |
| `react:doctor:diff`   | `react-doctor --offline --diff`                                                                | `react-doctor`                         |
| `knip`                | `knip`                                                                                         | `knip`                                 |
| `lint:html`           | `node scripts/lint-html.mjs "**/*.html"`                                                       | `html-validate`                        |
| `env:load`            | `varlock load`                                                                                 | `varlock`                              |
| `test:mutation`       | `stryker run`                                                                                  | `stryker`                              |
| `repo:controls:check` | `node scripts/repository-controls.mjs`                                                         | `github-repository-controls`           |
| `repo:controls:apply` | `node scripts/repository-controls.mjs --apply`                                                 | `github-repository-controls`           |
| `quality`             | the Vite+ steps and the run commands of the scripts above that `quality` aggregates (ADR-0013) | `scripts.quality`                      |

### What apply checks before it writes

Only four names are compared with their existing value: `lint:styles`, `lint:styles:fix`, `repo:controls:check`, and `repo:controls:apply` (`index.js:2637-2664`). For each, when the existing value differs from the planned one, `inspect_project` raises a `warning` of kind `existing-package-script` that says "Calavera will replace that script if this recipe is applied", and apply then replaces it. Before the first apply, inspection plans no scripts (`stateShowsEarlierApply`, `index.js:2621-2634`), so any existing string value under those four names raises the warning. The other names are replaced with no finding at all. The dry run shows each changed value as `Would change script <name> from "<old>" to "<new>"` (#623), and in shorty-pants that line was all that showed `knip` and `lint:html` changing.

### What the state file records about scripts

`.calavera/state.json` records managed files by hash, but it records one script only: `qualityScript`, the value apply last wrote to `quality` (`packages/cli/src/state.js:34`, #230, #968). It is a string, or `null`, and it is absent in a state file written before 7.0.0, the first release that wrote it. `null` does not prove anything about the project's `quality`: `createEmptyState` writes it (`state.js:67`), so `artifacts install` and the bootstrap leave it without any apply, and `qualityScriptRecord` returns it whenever apply cannot show that it wrote the value. Apply removes a `quality` the plan no longer generates only when its value equals a string record (`stateShowsCalaveraWroteQuality`, `index.js:1997`). ADR-0013, Decision 6 says that the rename from `lint` to `lint:styles` "does not add a record of scripts to `.calavera/state.json`", and ADR-0013's Evidence calls the rule for scripts "value equality after an apply".

### Lists of values earlier releases wrote

Two precedents already decide ownership from the values earlier releases wrote, without a record. Both apply only after an earlier apply, which the state shows through its recorded profile (`stateShowsEarlierApply`, ADR-0013, Decision 6):

- `historicalLintValues` (`index.js:942`) lists every `lint` and `lint:fix` value a release wrote before ADR-0013, so apply renames only those to `lint:styles` and `lint:styles:fix`. A value it does not list is the person's and is kept.
- `earlierQualityValues` (`index.js:1847`, #230, #937) lists the `quality` values an earlier release wrote for a recipe whose `quality` the plan now omits. They "prove nothing about who wrote the project's value" (`index.js:1929-1934`), so apply keeps a match, and the dry run names it, but only when `previouslyApplied && previousState.qualityScript === undefined` (`index.js:3331`).

### The managed-file flag this ADR models

`--reown-managed-file <path>` and `--reown-managed-files <paths>` are two parse options of `type: "string", multiple: true` (`index.js:1345-1346`), like the other singular and plural pairs (`--tool` and `--tools`, `--ai-artifact` and `--ai-artifacts`). `collectListValues` (`index.js:1368`) merges both and splits each value on commas, so `--reown-managed-file a --reown-managed-files b,c` names three paths (`index.js:1502-1505`). The parsed list is `reownManagedFiles`. The MCP tools `inspect_project`, `dry_run_apply`, and `apply_recipe` take the same list as the input `reownManagedFiles` (`packages/cli/src/mcp.js:71-74`), described in `recipeToolInputDescriptions` (`packages/cli/src/recipe.js:178`). For a listed path whose file has local edits, the dry run raises a `warning` of kind `managed-file-reown` that says apply replaces the contents and the edits are lost unless the person saves a copy, and apply then writes Calavera's file. A listed path without local edits changes nothing. `--help` documents only the singular form (`index.js:6907-6909`), and the bundled skill tells agents to use `reownManagedFiles` only after the user approves losing the edits (`packages/cli/src/bootstrap/calavera/SKILL.md:37`). The README does not document the flag.

### `clean` and `eject`

`clean` never reads or writes `package.json`. It rewrites the state file with every record it does not change (`index.js:6292-6305`, written at `index.js:6366`). `eject` deletes `.calavera/state.json` with the rest of Calavera's footprint, writes nothing to `package.json`, and reports only the scripts that run Calavera itself (ADR-0017, Decisions 3 and 4).

## Decision

### 1. The rule

A script under a name Calavera generates belongs either to Calavera or to the person. Apply writes Calavera's value only into a script that belongs to Calavera, or into a name the project does not define. It never writes into a script that belongs to the person, unless the person hands that script back with the flag of Decision 5.

The rule applies to every name in the table above, and to every name a later release generates, so a new generated script needs no change to the rule. It applies to `apply`, to `apply_recipe`, and to every command that runs apply, which are `update` and `init --apply`.

The rename of ADR-0013, Decision 6 runs first and does not change. It decides whether `lint` becomes `lint:styles` and whether a rename is blocked. This rule then applies to the names the plan writes after the rename. A blocked rename's new name is not planned, so this rule does not classify it, and `legacy-package-script-conflict` keeps reporting it.

### 2. The record

The state file gains one record, `packageScripts`. It maps each generated name that apply has classified to who owns it and to Calavera's value at that time:

```json
{
  "packageScripts": {
    "knip": { "owner": "project", "calaveraValue": "knip" },
    "lint:styles": {
      "owner": "calavera",
      "calaveraValue": "stylelint \"**/*.{css,scss}\" --allow-empty-input"
    },
    "quality": { "owner": "calavera", "calaveraValue": "npm run lint:styles && npm run knip" }
  }
}
```

- `owner: "calavera"`: `calaveraValue` is the value apply last wrote, and the script held it after that apply. It answers "the value Calavera last wrote" from the owner's ruling.
- `owner: "project"`: the script is the person's. `calaveraValue` is the value Calavera would have written on the run that last named the script, so a later run can tell whether Calavera's own value has changed since (Decision 4). It is absent when Calavera did not plan the script on that run.

The record holds values, not hashes. A script value is one short line that the dry run already prints in full (#623), so a hash would hide nothing and would make the record harder to read. `normalizeState` validates the shape: an object whose keys are strings and whose entries have an `owner` of `calavera` or `project` and, when present, a string `calaveraValue`. Any other shape fails with a message that names `packageScripts`, as `qualityScript` fails today. An absent `packageScripts` stays absent after normalizing, as an absent `qualityScript` does today (`state.js:240-243`), because Decision 3 reads its absence. `createEmptyState` holds an empty `packageScripts`. The record is not written to `package.json`.

`packageScripts` takes over the job of `qualityScript`. Apply stops writing `qualityScript` and reads it once, to convert it (Decision 3). Because `mergeRecipeIntoState` spreads the previous state (`index.js:3891`), apply removes `qualityScript` from the state it writes explicitly. Keeping both would leave two records of the same fact, the value Calavera last wrote to a script, and they could disagree.

### 3. A script with no record

A name has no record in a project Calavera never applied to, in a state file written before this change, and for a name the recipe has just started generating. For a name the plan writes and that has no record, apply compares the project's value with the value this release writes and, after an earlier apply, with the values earlier releases wrote for that name:

- When the project does not define the name, apply writes Calavera's value and records it as Calavera's.
- When the value equals the value this release writes, the script is Calavera's, and apply records it.
- When the state shows an earlier apply (`stateShowsEarlierApply`, the recorded profile) and the value equals one an earlier release wrote, the script is Calavera's. Apply writes this release's value and records it as Calavera's.
- Any other value, including one that is not a string, is the person's. Apply keeps it, records it as project-owned, and names it (Decision 6).

This follows the precedent of ADR-0013, Decision 6, which renames an old Stylelint script only after an earlier apply, because before one a value that matches an earlier release's proves nothing about who wrote it. After an earlier apply, a match counts as Calavera's here, unlike in `earlierQualityValues`, which leaves a match in place. There a match decides a removal, which takes the script away. Here it decides a replacement that the dry run shows with both values before the person approves it (#623), in a project whose state shows that Calavera applied to it. That is what lets a project an earlier release applied pick up a corrected value, such as the `lint:html` wrapper that 5.0.0 introduced. Before any apply, a value that differs from this release's is the person's, whatever an earlier release wrote, which is the same rule the managed files follow: a file with no record that differs from Calavera's is not overwritten (`assertSafeManagedFileWrite`, `index.js:2229-2251`).

The earlier values come from one table, `earlierPackageScriptValues`, keyed by script name, beside `historicalLintParts`. Read from the release tags `release/1.0.1`, `release/1.1.0`, and v2.0.0 to v7.0.1:

| Script                                                                            | Values an earlier release wrote that differ from today's                                   | Releases       |
| --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | -------------- |
| `lint:styles`                                                                     | `stylelint "**/*.{css,scss}"`                                                              | 4.1.0          |
| `lint:styles:fix`                                                                 | `stylelint "**/*.{css,scss}" --fix`                                                        | 4.1.0          |
| `lint:html`                                                                       | `html-validate "**/*.html"`                                                                | 2.3.0 to 4.1.0 |
| `react:doctor`                                                                    | `node .calavera/run-if-files.mjs "React" "js,jsx,ts,tsx" -- react-doctor --offline`        | 1.0.1 to 2.0.6 |
| `react:doctor:diff`                                                               | `node .calavera/run-if-files.mjs "React" "js,jsx,ts,tsx" -- react-doctor --offline --diff` | 1.0.1 to 2.0.6 |
| `knip`, `env:load`, `test:mutation`, `repo:controls:check`, `repo:controls:apply` | none: every release that wrote them wrote today's value                                    |                |

`quality` depends on the recipe and the package manager, so its earlier values are derived, as `earlierQualityValues` derives them today. They are the values `buildScripts` would produce for the same recipe with `lint` in place of `lint:styles` (before ADR-0013, Decision 5), without the Vite+ steps (before ADR-0013), with `lint:html` when the html-validate `quality` option leaves it out (before #644), and as an alias of a single script (before #230). For example, for a recipe with Stylelint and Knip under npm, 4.0.2 wrote `npm run lint && npm run knip`. The values releases before 3.0.0 wrote are not derived, because their `quality` also ran `format:check` and `typecheck`, and their `lint` could include Oxlint or ESLint, which today's recipe cannot select.

The implementation verifies each row against the release tags and pins it with a test that names the release, as ADR-0013 did for `historicalLintValues`. A value the table misses can only make apply keep a script that Calavera wrote. It can never make apply overwrite one the person wrote, so an incomplete table fails safe, and the person can hand the script back with the flag.

**Converting `qualityScript`.** A state file with no `packageScripts` is from a release before this change. For `quality`, apply converts the old record first: a `qualityScript` string becomes `quality: { owner: "calavera", calaveraValue: <that string> }`. A `null` or an absent `qualityScript` makes no entry, so the rules above decide `quality` when the plan writes it.

**The #230 note.** When the plan omits a requested `quality`, the #230 behavior for that case is unchanged: a value with no `calavera` record is kept. The dry run adds that the value matches one an earlier release wrote, so the person can remove it, under the same condition as today, translated to the new record: the state shows an earlier apply, and it has neither `packageScripts` nor `qualityScript`. After the first apply of this release, the state has `packageScripts`, so the note is not repeated, as the `null` record prevents it today.

### 4. A script with a record

For a name the plan writes, a value equal to the value this release writes is Calavera's, whatever the record says. Apply records it as Calavera's and names nothing. This covers an apply interrupted after it wrote `package.json` and before it wrote the state, and a person who sets a script to Calavera's value by hand, as the managed files accept a file whose contents are already the ones apply would write (`managedFileDifference`, "accepted"). Otherwise:

- **Calavera's, unchanged.** The project's value equals `calaveraValue`. Apply writes this release's value and records it. A new release or a recipe change that alters Calavera's value therefore updates the script, as today.
- **Calavera's, edited.** The project's value differs from `calaveraValue`. The person edited it. Apply keeps it, records `{ owner: "project", calaveraValue: <this release's value> }`, and names it (Decision 6).
- **Project-owned.** Apply keeps the value. When this release's value equals the recorded `calaveraValue`, nothing new happened, so apply names nothing. When it differs, because the recipe changed or a new release writes a different value, the person has not seen this value yet, so apply names the script again, with the new value, and updates `calaveraValue`. This covers a recipe change that would alter a script the person edited: apply keeps the script and reports the change it did not make.
- **Missing.** The project no longer defines the name. Apply writes Calavera's value and records it as Calavera's, whatever the record said. A managed file the person deleted is written again in the same way (`assertSafeManagedFileWrite` returns early for a missing file), and a person who wants the script gone deselects the integration or the recipe flag.

For a name the plan does not write, because the recipe no longer selects its integration or omits a requested `quality`, apply changes nothing in `package.json`, except the removal of a `quality` the state shows Calavera wrote (#230), which now reads the `calavera` entry for `quality`. Apply creates no entry for such a name. It only updates the entries that exist: a `calavera` entry whose value the project still holds is kept, as #968 keeps `qualityScript` today, so a later apply can still remove or update it. A `calavera` entry whose value the person changed becomes `{ owner: "project" }`, because that is an edit too. A `project` entry is kept while the project defines the name. An entry for a name the project no longer defines is dropped.

### 5. The flag that hands a script back

The flag follows the grammar of `--reown-managed-file`:

| Surface                                                         | Managed files (today)                                                | Package scripts (new)             |
| --------------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------- |
| CLI, one value                                                  | `--reown-managed-file <path>`                                        | `--reown-package-script <name>`   |
| CLI, list                                                       | `--reown-managed-files <paths>`                                      | `--reown-package-scripts <names>` |
| Parse option                                                    | `{ type: "string", multiple: true, default: [] }`                    | the same                          |
| Merged by                                                       | `collectListValues`, so each form is repeatable and splits on commas | the same                          |
| Option                                                          | `reownManagedFiles`                                                  | `reownPackageScripts`             |
| MCP input on `inspect_project`, `dry_run_apply`, `apply_recipe` | `reownManagedFiles`                                                  | `reownPackageScripts`             |

The name says what it acts on, a `package.json` script, in the words the summary and the findings already use ("package.json script"), and "reown" keeps its meaning: Calavera owns the item again.

For a listed name that is project-owned, or that this run would classify as the person's, the dry run raises a `warning` of kind `package-script-reown` that names the script, the person's value, and Calavera's value, and says that apply replaces the person's value, which is lost unless they save a copy first. A value equal to Calavera's is never the person's (Decision 4), so the warning never claims a loss that does not happen. Apply writes Calavera's value, which the dry run and the summary show as a changed script, `Would change script <name> from "<person's value>" to "<Calavera's value>"`, and records `{ owner: "calavera", calaveraValue }`. The `--help` text, the MCP input description, and the bundled skill say the same, in the words of their `reownManagedFiles` counterparts, and the skill tells agents to pass `reownPackageScripts` only after the user approves losing their value.

A listed name that is already Calavera's changes nothing, as for managed files. A listed name the plan does not write, such as a typing error, is an error. `inspect_project` reports it as an `error` finding of kind `package-script-reown-unknown` that names the script and lists the names the plan writes. The dry run and `dry_run_apply` stop on it before they report a plan, so the approval boundary never shows a plan that apply would refuse, and apply stops before it writes anything. When the name is the new name of a blocked rename (ADR-0013, Decision 6), the error says so and points to the remedy that `legacy-package-script-conflict` gives. This differs from `--reown-managed-file`, which ignores a path it does not plan. A person who mistypes the name would otherwise approve a dry run believing that the script was handed back, and the stop costs nothing because nothing is written. Whether `--reown-managed-file` should stop the same way is a separate question for the backlog.

`--yes` does not hand a script back, and no prompt offers to. The owner's ruling makes the flag the only way.

### 6. How a kept script is named

The owner asked for each kept script to be named once in the dry run and once in the summary, with the command that hands it back. The script is named on the run that first keeps it, and again only when Calavera's value has changed since (Decision 4). A dry run and the apply that follows it each name it, because the apply records it only when it writes. Once recorded, later runs stay quiet about it, which answers the #703 complaint that a warning in a long dry run is easy to miss: each line now means something new.

- `inspect_project` and the dry run report a `warning` of kind `project-owned-package-script` with a `script` field. Its message names the script, the person's value, and Calavera's value, says that Calavera keeps the person's value and records it as theirs, and gives the command that hands it back. For example: `package.json script knip is "knip --config knip.config.ts", not Calavera's "knip", so Calavera keeps it as your own script. To replace it with Calavera's value, run: npm create project-calavera apply -- --reown-package-script knip`. Each value is quoted with `quoteScriptValue` (`packages/cli/src/utils/text.js:53`), so control and format characters are escaped, as in the script change lines (#623).
- The command comes from `calaveraCommand` (`packages/cli/src/project-local-commands.js:87`), so it uses the recipe's package manager and names a recipe outside the default path, as the doctor's remedies do. Inspection receives the recipe path from apply as an option. `inspect_project` over MCP has no `config` input, so it names the default path, which is the recipe MCP reads.
- In the human output of the dry run and of apply, that finding is the one line that names the kept script. The Scripts group does not list it, and `Scripts already set` does not either. A test counts the lines, as `reown-managed-file-wording.test.mjs` does for `managed-file-reown`.
- The apply result gains `keptScripts`, beside `scriptChanges` and for the same reason: the `package.json` change is reported the same before and after apply (`index.js:367`). It lists `{ script, value, calaveraValue }` in plan order for each script this run names, and only those. `value` is the project's value as it is, so a value that is not a string, such as `42`, stays that value. A kept script is not in `scriptChanges`, because apply does not change it, and it is not in the change's `scripts`, which lists the scripts apply writes.

Classifying scripts on the first apply needs the plan, so inspection plans the scripts before an earlier apply too, without the renames, which still wait for one (ADR-0013, Decision 6).

The `existing-package-script` finding is removed. Its message, "Calavera will replace that script", is false under this rule, and `project-owned-package-script` takes its place for every generated name.

### 7. `clean`

`clean` changes nothing in `package.json`, as before. It keeps `packageScripts` as it is in the state file it rewrites, as it keeps `qualityScript` today, because the record describes `package.json`, which `clean` does not touch. A project-owned script stays in place and stays recorded.

### 8. `eject`

`eject` is unchanged. It deletes `.calavera/state.json`, and the `packageScripts` record with it, as part of the footprint, and writes nothing to `package.json` (ADR-0017, Decision 4). Every generated script stays, whoever owns it. A project-owned script was never Calavera's to remove, and a script Calavera wrote is installed tooling, which `eject` keeps (ADR-0017, Decision 3). `eject` reports only the scripts that run Calavera, as before. A project Calavera applies to again after `eject` has no state, so Decision 3 decides each script as on a first apply.

### 9. What else the implementation changes

The implementation of #703 updates every place that describes the current behavior as current:

- The README paragraph on `quality` and `qualityScript` under "Vite+ And Delta Workflows", and `docs/vite-plus.md:342-350`.
- The `--help` options, the MCP input description in `recipe.js`, the `dry_run_apply` tool description (`recipe.js:133`), and the agent guidance (`packages/cli/src/agent-guidance.js:224-227`), which tell agents to show `scriptChanges` and now also `keptScripts` and the hand-back command.
- The bundled skill at `packages/cli/src/bootstrap/calavera/SKILL.md` and its copies that `packages/cli/scripts/bundled-skill-copies.mjs` checks, including `packages/artifacts/skill-calavera/payload/calavera/SKILL.md`, whose package needs its own changeset.
- The comments on `qualityScript` in `state.js` and `index.js`.
- `scripts/rehearsal-checks.mjs`, whose `SCRIPT_LINES` (lines 560-567) lists each script-line shape, so a script name is not counted as a mention of the package it shares a name with (#1128, #1144). The `project-owned-package-script` and `package-script-reown` lines name the script twice, once in the text and once in the command, so their shapes join that list, with tests in `scripts/rehearse-cli-experience.test.mjs`. Otherwise `pnpm release:rehearse:cli`, which the release's exit condition requires, would count `knip` twice.

It does not edit past ADRs: ADR-0013's statements that scripts have no record and that ownership is "value equality after an apply" describe the state before this ADR, which supersedes them. The changeset is a minor bump for `create-project-calavera`, as the kickoff expects, because apply newly keeps scripts it used to replace.

A state file this release writes, read by an earlier release, loses `packageScripts`, because earlier releases keep only the keys they know, and that release replaces edited scripts as before. Calavera does not protect a project from a downgrade elsewhere, so this needs no handling.

Interface contract surface I4 (`docs/cross-repo/interface-contract.md:143`) says that css-evolve's integration appends `lint:css` to Calavera's generated `quality`. A project-owned `quality` does not receive that step, and the dry run names the change once, as for any other step. The contract describes the generated value, which this ADR does not change, so no cross-repo request is needed.

### 10. How C8 holds

The project brief's safety invariants (C8, `docs/evolution-brief.md`) hold, and one is enforced where it was not:

- **Local edits are preserved.** Today, apply overwrites an edited generated script. After this change, it keeps every value it cannot show it wrote, for every generated name. It treats a value as its own only when the value is the one it writes now, when the record says it wrote that value, or, after an earlier apply that the state records, when an earlier release wrote that value for that name. The only path that replaces a value it did not write is the flag.
- **Conflicts surface as a hard stop or a migration decision.** An edited script is a conflict between the person's value and Calavera's. The flag is the migration decision, taken explicitly by name, and the dry run shows its effect before apply runs. An unknown name passed to the flag is a hard stop.
- **`dry_run_apply` is the approval boundary.** The dry run names every kept script, every hand-back, and every value change with both values, and apply does exactly what it showed.
- **Only the CLI writes into projects.** Nothing changes.
- **Artifacts are not written to `package.json`.** The new record goes into `.calavera/state.json`. Nothing new is written to `package.json`.

No C8 test is weakened. Each test listed in Decision 11 either moves from asserting a replacement to asserting that the edit is preserved, which tests the invariant more strictly, or keeps its assertions with a fixture that now describes a state a real release wrote. The two #623 escaping tests keep their assertions on the changed-script line, through the flag, and gain assertions on the kept line.

### 11. Tests whose assertions change

The implementation changes these tests and names ADR-0025 in each. "Assertions unchanged" means only the fixture changes.

**The C8 test the owner's ruling names.**

| File and test                                                                                                                                         | Today                                                                                                                                                                                                                | After                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `packages/cli/scripts/dry-run-unchanged.test.mjs:162`, "a recorded script the user changed keeps the existing-package-script warning and is replaced" | The dry run has one `existing-package-script` finding for `lint:styles` with the message "Calavera will replace that script", the `package.json` change is `update`, and apply writes Calavera's `lint:styles` back. | Renamed "a recorded script the user changed is kept, recorded as project-owned, and named once with the command that hands it back (ADR-0025)". The dry run has exactly one `project-owned-package-script` finding, for `lint:styles`, whose message names `stylelint src`, Calavera's value, and `npm create project-calavera apply -- --reown-package-script lint:styles`, and no finding whose kind starts with `existing-`. The `package.json` change is `unchanged`, and `keptScripts` lists `lint:styles`. After apply, `lint:styles` is still `stylelint src`, and the state records `{ owner: "project", calaveraValue: <Calavera's value> }`. A second dry run has no finding for it and an empty `keptScripts`. A new test beside it covers the hand-back: with `reownPackageScripts: ["lint:styles"]`, the dry run raises `package-script-reown`, and apply writes Calavera's value and records it as Calavera's. |

**The approval-boundary tests of #623**, `packages/cli/scripts/dry-run-script-values.test.mjs`. Their fixture gives `quality` the person's value `echo $CALAVERA_TEST_623_SECRET` in a project Calavera never applied to, and they assert that apply changes it. Under this rule, that value is the person's and is kept. The tests exist to show that the approval boundary prints each changed value as written, so the fixture changes to keep that property and to cover a kept script as well. The project gains a `.calavera/state.json` with a profile and no `packageScripts`, as a release before this change wrote it. `quality` gets `pnpm lint && pnpm knip`, which an earlier release wrote for this recipe under pnpm, so it is still Calavera's and still changed, with that value as `previous`. `knip` gets the person's `echo $CALAVERA_TEST_623_SECRET`, so it is kept. `lint:styles` gets today's value, so it stays the unchanged example. `lint:styles:fix` stays absent, so it is still added.

| Test                                                                                            | After                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `:91` "the --json dry run lists added and changed scripts with their values"                    | `scriptChanges` equals the new expected list, with `previous: "pnpm lint && pnpm knip"` for `quality`. `keptScripts` holds `knip` with the person's value, unexpanded. Line 102: `change.scripts` is `["lint:styles", "lint:styles:fix", "quality"]`, because apply does not write `knip`.                                                                                                                                                             |
| `:108` "dry_run_apply lists added and changed scripts with their values"                        | The same, over MCP.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `:117` "the human dry run shows each added and changed script, and names the unchanged ones"    | `Would change script quality from "pnpm lint && pnpm knip" to "pnpm lint:styles && pnpm knip"`, one `project-owned-package-script` line for `knip` that shows `echo $CALAVERA_TEST_623_SECRET` unexpanded, and `Scripts already set: lint:styles`.                                                                                                                                                                                                     |
| `:141` "apply reports the script changes its dry run showed, and a dry run after it lists none" | As `:91` for both runs. After apply, `knip` still holds the person's value. The second dry run lists no change and an empty `keptScripts`, because the script is recorded.                                                                                                                                                                                                                                                                             |
| `:160` "apply --json carries the script changes apply --dry-run --json showed"                  | `scriptChanges` and `keptScripts` match the dry run's.                                                                                                                                                                                                                                                                                                                                                                                                 |
| `:172` "apply_recipe carries the script changes dry_run_apply showed"                           | The same, over MCP.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| `:234` "the human dry run escapes control and format characters in script values"               | The existing assertions stay, run with `reownPackageScripts: ["quality"]` and `--reown-package-script quality`, so the hostile value is still the `previous` of a `Would change script quality from …` line and is escaped there. Without the flag, the hostile value is kept, and the test also asserts that `keptScripts` holds it and that the `project-owned-package-script` line escapes each character. stdout holds none of them in either run. |
| `:267` "a script whose current value is not a string shows that value"                          | The existing assertions stay, run with the flag, so `previous` is `42` and the line reads `Would change script quality from 42 to "pnpm lint:styles && pnpm knip"`. Without the flag, `keptScripts` holds `{ script: "quality", value: 42, calaveraValue: "pnpm lint:styles && pnpm knip" }`, and the kept line shows `42`.                                                                                                                            |

`:183`, "a renamed script is one entry with its old name and value, and one human line", uses its own manifest after an apply, and its assertions are unchanged.

**The rename tests of ADR-0013**, `packages/cli/scripts/quality-script.test.mjs`. The helper `applyAsBeforeTheRename` (line 850) applies with this release, which records the `quality` it wrote, and then rewrites `quality` to a value from before the rename. No release wrote that combination: the rename shipped in 4.1.0, and the `quality` record first shipped in 7.0.0. With a record, this rule treats the rewritten `quality` as the person's edit and keeps it. The helper therefore also removes `packageScripts` and `qualityScript`, and writes the `quality` that 4.0.2 wrote for the recipe it applies: `npm run lint && npm run knip` for `renameRecipe`, and `npm run lint` for the Stylelint-only recipes of `:571` and `:592`. The state keeps its profile, so it shows an earlier apply. With that fixture, each `quality` is a value an earlier release wrote, so it is Calavera's and is replaced, and these tests keep their assertions:

- `:571` "a managed project applied before the rename, with one check, still warns that the user's lint left quality"
- `:592` "a blocked rename does not promise a quality script that a single check does not get"
- `:873` "a project applied before the rename: the dry run shows lint and lint:fix renamed, and apply renames them"
- `:919` "a project applied before the rename whose lint the user changed keeps it and warns that it left quality"
- `:980` "a lint and lint:fix an earlier release wrote, with Oxlint, ESLint, or the run-if-files helper, are renamed"
- `:1014` "a rename that would overwrite the user's own lint:styles does not happen, and both scripts are kept and reported", except that its check for no `existing-package-script` finding for `lint:styles` (line 1049) becomes a check for no `project-owned-package-script` finding for it, because the blocked rename keeps reporting it through `legacy-package-script-conflict` (Decision 1)
- `:1067`, the loop "a lint of "<value>", without the Stylelint part, is kept with a warning, not renamed"

**The `quality` record tests**, which read `qualityScript` and now read the `quality` entry of `packageScripts`:

| File and test                                                                                                                                  | After                                                                                                                                                                                                                                             |
| ---------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `quality-script.test.mjs:456` "apply records in the state file the quality value it wrote, or null when it wrote none"                         | The entry is `{ owner: "calavera", calaveraValue: <value> }` when apply wrote `quality`, and there is no `quality` entry when it wrote none and the project defines none.                                                                         |
| `quality-script.test.mjs:474` "scripts.quality: false keeps the quality and its record, so a later apply that omits quality removes it"        | The kept record is the `calavera` entry. The removal is unchanged.                                                                                                                                                                                |
| `quality-script.test.mjs:507` "scripts.quality: false records null for a quality the user changed after apply recorded its own"                | The entry becomes `{ owner: "project" }` (Decision 4).                                                                                                                                                                                            |
| `quality-script.test.mjs:535` "clean keeps the quality record in the state file it rewrites"                                                   | `clean` keeps `packageScripts` as it was.                                                                                                                                                                                                         |
| `quality-script.test.mjs:560` "the state file's qualityScript is a string or null, and a state file without it keeps it absent"                | Replaced by a test of the `packageScripts` shape and its error message, of an absent `packageScripts` staying absent, and of `createEmptyState` holding an empty `packageScripts`. A second test converts each `qualityScript` form (Decision 3). |
| `quality-script.test.mjs:231`, the helper `asStateBeforeTheQualityRecord`                                                                      | Removes `packageScripts` and `qualityScript`, so the tests that use it, through `applyAsAnEarlierRelease` (line 245) and at line 329, still describe a state file from before 7.0.0 with a profile. Their assertions are unchanged.               |
| `lint-empty-input.test.mjs:261` "with only lint:html left out, a first apply keeps the project's own quality: "npm run lint:html" and says so" | Line 286 asserts that the state has no `quality` entry, instead of `qualityScript: null`, because apply creates no entry for a name the plan does not write (Decision 4).                                                                         |
| `lint-empty-input.test.mjs:344` "with only lint:html left out, apply keeps a quality an earlier release wrote and names the match"             | Line 350 deletes `packageScripts` and `qualityScript` to describe a state file from before 7.0.0. The assertions are unchanged.                                                                                                                   |

**The earlier-release lint values**, `packages/cli/scripts/lint-empty-input.test.mjs:201`, "a dry run on a project an earlier release applied shows each changed lint script". Its project has no state file, so Calavera cannot see that an earlier release applied it, and under Decision 3 the values would be the person's. Every release since 1.0.1 wrote a state file, so the fixture gains a `.calavera/state.json` with a profile and no `packageScripts`, as such a release wrote it. Each value is then one an earlier release wrote, so each is still changed, and the assertions are unchanged.

**The finding-kind list**, `packages/cli/scripts/inspect-invalid-manifest.test.mjs:91`, "manifest-dependent findings are omitted when package.json is unparseable": `existing-package-script` in the list of kinds that must not appear is replaced by `project-owned-package-script`, `package-script-reown`, and `package-script-reown-unknown`. The test still asserts that no manifest-dependent finding appears.

**The summary's line catalog**, `packages/cli/scripts/apply-summary.test.mjs:643`, "each kind of file, script, and finding has one line, in both tenses": it gains a `project-owned-package-script` finding and a `package-script-reown` finding, each printed on one line. Its existing assertions are unchanged.

These tests keep their assertions, because what they check holds under this rule:

- The #230 and #968 tests that keep or remove an omitted `quality`, in `quality-script.test.mjs` at lines 258, 289, 316, 344, 362, 383, 407, 425, 616, 1110, and 1120, and in `lint-empty-input.test.mjs` at lines 300 and 369. Decision 3 keeps that behavior and the condition for the #230 note, and the tests that need a state file from before 7.0.0 build it with `asStateBeforeTheQualityRecord`.
- The two tests at `scripts/rehearse-cli-experience.test.mjs:957` and `:999`, which build summary lines from synthetic results. The line for a changed script does not change. New tests beside them cover the new line shapes (Decision 9).
- `reown-managed-file-wording.test.mjs`, because managed files keep their flag.

New tests cover each case of Decisions 3 to 6 for every generated name, through the real CLI, so each fails when its check is removed, as the kickoff's exit condition requires: a person's value on the first apply, including one that matches an earlier release's value; an earlier release's value after an earlier apply; an edit after an apply; a value set by hand to Calavera's; a recipe change that alters Calavera's value for a project-owned script; a deleted script; the hand-back; an unknown name passed to the flag, in `inspect_project`, the dry run, and apply; the `qualityScript` conversion; and the shorty-pants case from #703, in which `knip` and `lint:html` are kept and both `lint:styles` scripts, which already hold today's values, are unchanged.

## Litmus test

Not applicable. Vite+ does not manage the scripts Calavera generates, so this rule takes nothing from it.

## Consequences

A project that edited a generated script keeps it through every apply, and the person sees it named once. #703 is fixed by this rule: the next apply in shorty-pants keeps `knip` and `lint:html` and records them as the project's.

A project in which a generated name already holds the person's own value before the first apply now keeps it. Today, apply warns for four names and replaces it, and replaces the others without a word. The person who wants Calavera's value passes the flag.

A project-owned script no longer receives Calavera's improvements to that script, such as a new flag a future release adds. The dry run names that change once, with the command that takes it, so the person decides.

`quality` aggregates scripts by name, so it still runs a project-owned `knip` or `lint:html`, with the person's value. A project-owned `quality` stops receiving the steps a recipe change adds, such as a newly selected integration's script, and the dry run names that once.

The code gains the `packageScripts` record and its conversion from `qualityScript`, the `earlierPackageScriptValues` table, the classification of Decisions 3 and 4, the flag, the new findings, and `keptScripts`. It loses the four-name `existing-package-script` check and `qualityScript` as a written record.

## Owner decisions

The owner decided the rule on 2026-11-30 on #624, as quoted under Context.

Two details this ADR proposes are outward-facing or depart from the model the ruling named, so they need the owner's confirmation before the ADR is accepted:

1. **A script with no record, before any apply, is the person's unless it holds this release's value** (Decision 3). Today, apply replaces such a script, with a warning for four names. The ADR keeps it, because before an earlier apply a match with an earlier release's value proves nothing, as ADR-0013, Decision 6 already holds for the rename. The cost is that a project whose state file was lost keeps old Calavera values until the person passes the flag.
2. **An unknown name passed to `--reown-package-script` stops the run** (Decision 5), where `--reown-managed-file` ignores an unknown path. The ADR stops, because a person who mistypes the name would otherwise believe the script was handed back.

The other details follow from the ruling, from C8, or from consistency with an existing mechanism, and the reason for each is in the decision it belongs to: the record, its values, and folding `qualityScript` into it (Decision 2); a value equal to Calavera's is Calavera's (Decision 4); a deleted script is written again (Decision 4); the flag's name and list form (Decision 5); and "once" meaning the run that first keeps the script, and again only when Calavera's value changes (Decision 6).

## Alternatives considered

- **A hard stop on an edited script.** Rejected by the owner on 2026-11-30: an edited script is usually deliberate, so stopping every re-apply would punish the common case.
- **Keep the warning and the replacement, and extend the warning to every name.** Rejected: C8 says that local edits are preserved, and a warning followed by a replacement preserves nothing. It is also what #703 reported as easy to miss.
- **Decide ownership by value equality alone, with no record**, as ADR-0013 did for the rename. Rejected: without a record, a value the person edited that happens to equal an earlier release's value would be overwritten on every run, and Calavera could not tell a script it already named from a new one, so it would name the same script on every run.
- **Record hashes, as for managed files.** Rejected: a script value is one line that the dry run already prints, so a hash hides nothing and makes the record harder to check by eye.
- **Keep `qualityScript` beside the new record.** Rejected: two records of the value Calavera last wrote to a script can disagree, and every reader would have to know which one wins for `quality`.
- **Treat a match with an earlier release's value as Calavera's before any apply too.** Rejected: before an earlier apply, such a match proves nothing about who wrote the value (ADR-0013, Decision 6), and replacing it would overwrite a value Calavera cannot show it wrote.
- **Treat a script with no record as the person's even after an earlier apply, when it matches an earlier release's value.** Rejected: a project an earlier release applied would then never receive a corrected value, such as the `lint:html` wrapper, without the flag, although its state shows that Calavera applied to it and the dry run shows the replacement with both values (#623).
- **Leave a deleted script deleted.** Rejected for consistency with managed files, which apply writes again when the person deletes them. Deselecting the integration is the way to stop Calavera writing a script.
- **Name a project-owned script on every run.** Rejected: it repeats a line the person has already seen, which is the noise #703 describes, and the record exists so that Calavera can tell what is new.
- **Ignore an unknown name passed to the flag, as `--reown-managed-file` ignores an unknown path.** Rejected: the person would believe the script was handed back. A stop before any write costs nothing.
