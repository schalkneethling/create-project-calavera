# ADR-0026: With `--config`, the Bootstrap Installs the Calavera Skill Only When the Recipe Selects It

- **Status:** Proposed (2026-11-30). The owner chose the option on 2026-11-30 (https://github.com/schalkneethling/create-project-calavera/issues/673#issuecomment-7291996837); this record awaits acceptance in its pull request.
- **Date:** 2026-11-30
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/673; implementation https://github.com/schalkneethling/create-project-calavera/issues/674
- **Decides:** when the agent bootstrap installs the base Calavera skill in `.agents/skills/calavera`. When the person names a recipe with `--config`, the bootstrap that `--new`, `--init`, `agent-init`, and `bootstrap` run installs the skill only when that recipe selects the `skill-calavera` artifact. Without `--config`, the bootstrap installs the skill as it does today, because the agent-first flow needs the skill to drive the MCP tools. The bootstrap never removes the skill, `apply` keeps the record of a skill the recipe does not select, and only `eject` removes it (ADR-0017). None of the project brief's safety invariants (C8, `docs/evolution-brief.md`) is weakened (Decision 10).

## Context

#673 was found while dogfooding `--new` on 2026-10-09. A person who composes a recipe in the Composer without the Calavera skill, then runs `--new --config`, finds `.agents/skills/calavera` in the new project anyway. The Composer leaves the `skill-calavera` checkbox unchecked by default, because `selectableRow` renders every artifact checkbox without `checked` (`apps/composer/script.js:135-149`), and nothing in the Composer says that the bootstrap installs the skill regardless.

#673 weighed four options:

1. Keep the current behavior, and say so in the Composer and in the `--new` confirmation.
2. With `--config`, follow the recipe: install the skill only when the recipe selects `skill-calavera`.
3. Always install the skill as bootstrap infrastructure, and have `apply` adopt it into the recipe's state or remove it when the recipe leaves it out.
4. Ask during the bootstrap, defaulting to the recipe's choice when one is given.

The owner chose option 2 on 2026-11-30. The kickoff issue of the apply-safety release (#1410) records the same ruling and orders this ADR before #674, which implements it.

#674 reported a related defect: after `apply` with a recipe that does not select the skill, `.calavera/state.json` lost the skill's record while the files stayed on disk. That reproduction no longer holds on `main` (Section "What `apply`, `clean`, and `eject` do with the record today").

## What exists today

### The bootstrap and its entry points

`agentBootstrap` (`packages/cli/src/index.js:4501`) installs the skill from a fixed recipe, `AGENT_BOOTSTRAP_SKILL_RECIPE` (`index.js:496-498`), whose one entry is the legacy form `{ type: "skill", src: "skills/calavera" }`. The source is the copy bundled in the CLI package at `packages/cli/src/bootstrap/calavera/` (`agentBootstrapSkillSources`, `index.js:507-509`), not the versioned `skill-calavera` package that `apply` installs. The bootstrap never reads a recipe. It plans the skill through `buildAiApplyResult` (`index.js:4558-4563`), writes it (`index.js:4587-4594`), merges its record into the state with `mergeAiArtifactsIntoState` (`index.js:4574-4577`, `index.js:3913`), and writes `.calavera/state.json` (`index.js:4643`). Installing any skill also plans the CodeRabbit path filters, so the bootstrap writes or updates `.coderabbit.yaml` (`packages/cli/src/ai/artifacts.js:642-644`).

These commands run the bootstrap:

| Entry point                  | How it reaches `agentBootstrap`                                                                                                                                                 | Reads `--config` today                                                                                                                                                                                                    |
| ---------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--init`                     | `commandFor` maps `--init` to the `agent-init` command (`index.js:1456-1464`), which `runAgentBootstrap` runs (`index.js:7213`)                                                 | No. `parseArgs` sets `config` to `calavera.config.json` when the flag is absent (`index.js:1487`), and the bootstrap ignores it                                                                                           |
| `agent-init` and `bootstrap` | The command map sends both to `runAgentBootstrap` (`index.js:7245-7246`)                                                                                                        | No, as for `--init`                                                                                                                                                                                                       |
| `--new`                      | `newProject` (`index.js:5070`) runs `vp create`, copies the recipe when `--config` comes before `--new`, and then calls `agentBootstrap` in the scaffold (`index.js:5244-5248`) | Only to copy it. `parseArgs` records `newConfig` only when `--config` was given (`index.js:1514-1521`), and `readNewProjectRecipe` reads, parses, and validates the recipe before `vp create` runs (`index.js:4926-4966`) |

These commands do not run the bootstrap, and this ADR does not change them:

- **`init` and `init --apply`.** `initRecipe` (`index.js:5576`) writes the recipe, and `init --apply` then calls `applyRecipeObject` (`index.js:5680`, `:5703`), not the bootstrap. A recipe that selects `skill-calavera` installs the versioned package there, as any selected artifact does.
- **`apply` and `update`.** They apply the recipe through `applyRecipeObject` (`index.js:3030`).
- **The MCP tools.** No MCP tool runs the bootstrap. `dry_run_apply` and `apply_recipe` call the apply pipeline (`packages/cli/src/mcp.js:382`, `:424`), and the other tools read or compose.

### How a recipe selects `skill-calavera`

A recipe selects an artifact through its `ai` list. `normalizeAiItems` (`packages/cli/src/ai/recipe-items.js:235`) accepts an ID entry, such as `{ "id": "skill-calavera" }`, or a legacy entry with `type` and `src`, and resolves both to the catalog ID it returns as `catalogId` (`recipe-items.js:288`). `resolveAiArtifacts` (`ai/artifacts.js:506-531`) returns that ID as `id`. A skill always installs to `.agents/skills/<name>`, whatever the entry's `target` (`aiInstallPath`, `ai/artifacts.js:330-333`), so `skill-calavera` always installs to `.agents/skills/calavera`, the path `BASE_SKILL_PATH` names (`ai/artifacts.js:358-363`).

### What `apply`, `clean`, and `eject` do with the record today

The record in the `aiArtifacts` list of `.calavera/state.json` is how Calavera tells its own copy of the skill from the person's files. It holds the path and the hash of what Calavera wrote. No lock entry exists for the bootstrap's copy, because the bootstrap does not install a versioned package.

- **`apply` keeps the record of an artifact the recipe does not select.** `mergeRecipeIntoState` merges the previous records through `mergeInstalledAiArtifacts` (`index.js:3899-3901`, `packages/cli/src/state.js:303-306`). #829 introduced that behavior on 2026-11-09, and #1139 moved it into `mergeInstalledAiArtifacts`. A run of #674's reproduction steps on `main` at commit ec7ab43, on 2026-11-30, kept `".agents/skills/calavera"` in `aiArtifacts` after `apply --no-install --yes` with a recipe that selects only `editorconfig`. The defect #674 describes no longer occurs. Nothing in the dry run or the summary mentions the kept skill, though.
- **`apply` refuses to overwrite a copy it cannot vouch for.** When a selected artifact's output exists and differs from the source, `assertSafeAiWrite` (`ai/artifacts.js:602-632`) lets the write proceed only when the installed files match the state record. Otherwise it stops with "Refusing to overwrite existing AI artifact" and either "It appears to have local edits" or "It is not recorded as Calavera-managed."
- **`clean` never removes the base skill.** `clean` counts `.agents/skills/calavera` as expected whatever the recipe selects (`index.js:6140-6146`, #1007), so it keeps the files and the record.
- **`eject` removes the base skill** as part of Calavera's footprint, whatever the recipe selects, and lists it as edited when it fails the hash check or has no record (ADR-0017, Decision 2).

## Decision

### 1. The rule

When the person gives `--config`, the bootstrap reads that recipe and installs the base skill only when the recipe selects `skill-calavera`, through an ID entry or a legacy entry that resolves to it. When the person does not give `--config`, the bootstrap installs the skill as it does today and reads no recipe, even when `calavera.config.json` exists in the project.

"Gives `--config`" means the flag is on the command line, whatever its value. `--init --config calavera.config.json` follows the recipe, although its value equals the default. `parseArgs` therefore records whether the flag was given for every command, as it already does for `--new` through `newConfig`, instead of comparing `options.config` with the default.

The bootstrap never removes the skill or its record. When the recipe does not select `skill-calavera`, a skill that an earlier run installed stays, with its record, and its files are not read or written.

### 2. The behavior of each entry point

| Entry point                                          | Without `--config`                                  | With `--config`, the recipe selects `skill-calavera` | With `--config`, the recipe does not select it                                    |
| ---------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------- | --------------------------------------------------------------------------------- |
| `--new`                                              | Installs the bundled skill and records it, as today | Installs the bundled skill and records it, as today  | Installs no skill, writes no `.coderabbit.yaml`, and writes no state (Decision 5) |
| `--init`, `agent-init`, and `bootstrap`              | Installs the bundled skill and records it, as today | Installs the bundled skill and records it, as today  | Installs no skill, writes no `.coderabbit.yaml`, and writes no state (Decision 5) |
| `init`, `init --apply`, `apply`, `update`, MCP tools | No bootstrap runs; unchanged                        | No bootstrap runs; unchanged                         | No bootstrap runs; unchanged                                                      |

`agent-init` and `bootstrap` follow the same rule as `--init`, because they are the same command under other names (`index.js:7209-7215`). A different rule for an alias would make the name the person types decide what Calavera writes.

The bootstrap writes every other file (the agent guidance, the MCP registration, and the manual MCP setup notes) whatever the recipe selects, because the recipe has no setting for them.

### 3. How the bootstrap reads the recipe

**`--new`** decides from the recipe that `readNewProjectRecipe` already validated before `vp create` runs, so the confirmation and the bootstrap use the same bytes that Calavera copies into the scaffold. It reads no file a second time.

**`--init`, `agent-init`, and `bootstrap`** read, parse, and validate the recipe at the `--config` path, resolved from the working folder as `apply` resolves it, before the first prompt and before any write. Each failure stops the run with exit code 1 and nothing written, with a message that names the path, the flag, and the problem, in the form `readNewProjectRecipe` uses for `--new` (#1157): the file cannot be read, it is not JSON, or it is not a valid recipe. The underlying error stays the `cause`, except for a JSON parse error, whose message would quote the file. The bootstrap does not fall back to installing the skill when the recipe cannot be read, because the person named a recipe on purpose, and installing the skill anyway is the surprise this ADR removes. The remedy in the message is to fix the recipe or run the command without `--config`.

The bootstrap only reads the recipe. It does not copy it, write it, or apply it, and `--init --config` does not change what `apply` later reads. This differs from `--new --config`, which copies the recipe because the new project cannot hold one yet, and from `apply --config`, which copies a recipe from outside the project (#603). `--init` neither scaffolds nor applies, and `apply --config <path>` already copies the recipe in when the person applies it, so a copy at bootstrap time would add a second writer of `calavera.config.json` for no gain.

### 4. What the bootstrap reports

The person sees the choice before and after the run, so that an absent skill never looks like a failure:

- **The bootstrap's changes**, in the dry run, the summary, and `--json`, list `.agents/skills/calavera` as a `skip` with the reason "`<recipe path>` does not select skill-calavera." when the recipe does not select it.
- **The `--new` confirmation**, which `--new --dry-run` prints, adds a line after the recipe-copy line: "The bootstrap installs the Calavera skill, because the recipe selects skill-calavera." or "The bootstrap does not install the Calavera skill, because the recipe does not select skill-calavera."
- **The `--new` failure remedy.** When the bootstrap fails after a successful scaffold with a recipe, the command it names to run again includes `--config calavera.config.json`, so the retried bootstrap follows the copied recipe instead of installing the skill (`index.js:5264-5271`).
- **The next steps after `--init --config`.** `recipeNextSteps` looks only for `calavera.config.json` (`index.js:4683-4700`), so after `--init --config ~/Downloads/recipe.json` it would tell the person to compose a recipe they just named. With `--config`, the next steps name the recipe the person gave and print the preview and apply commands with `--config <path>`, which `calaveraCommand` already builds (`packages/cli/src/project-local-commands.js:87-97`). Running `apply --config <path>` then copies the recipe into the project (#603).

The implementation may adjust the wording of these lines. The outcome each one reports may not change.

### 5. What the bootstrap writes when it installs no skill

When the recipe does not select `skill-calavera`, the bootstrap skips the skill's planning and copy. Three effects follow:

- **No `.coderabbit.yaml`.** The bootstrap writes its CodeRabbit filters only because it installs a skill (`ai/artifacts.js:642-644`). A later `apply` that installs a skill writes them, as it does today.
- **No state file.** The skill's record is the only content the bootstrap merges into `.calavera/state.json`. With nothing to record, the bootstrap leaves an existing state file unchanged and creates none. An empty state file would also misstate the project's phase when the recipe is saved somewhere other than `calavera.config.json`. The phase function reads a state without a recipe or a base skill as `incomplete` (`phaseFromRecords`, `packages/cli/src/project-phase.js:353-364`). Without a state file, the same project reads as `unmanaged`, whose phase line tells the person to pass `--config <path>` (`packages/cli/src/phase-lines.js:59-60`). With `--new --config`, the recipe is at `calavera.config.json`, so the project reads as `composed` either way. This also answers the question ADR-0020 left open ("If #673 stops the bootstrap from installing the base skill, this test needs another signal"): a bootstrap that installs no skill leaves no state, so a state without a recipe still comes only from a bootstrap that installed the skill, and the base skill still tells `bootstrapped` apart from a stopped `eject`.
- **The same folder checks.** The bootstrap still refuses a symbolic link on every folder it checks today (`index.js:4530-4537`), and still stops when `.calavera` exists and is not a folder (`index.js:4538`), whatever the recipe selects. For `.calavera`, this follows the owner's 2026-11-30 ruling on #1258, which refuses a linked `.calavera` for every command. For `.agents/skills/calavera`, #1231 refuses a link because the bootstrap writes into that folder, which it no longer does when the recipe leaves the skill out. Keeping that check anyway is this ADR's choice: one set of checks for every run is simpler to test, and a link there would stop the next run that installs the skill. The message of the `.calavera` check, "Cannot write Calavera bootstrap state" (`index.js:4019-4021`), names a write that this run does not make, so the implementation rewords it to name the folder and the reason without promising a write.

### 6. Who owns `.agents/skills/calavera` after a bootstrap

"Owns" means which side Calavera treats the folder as belonging to: Calavera owns it when the state records its hash, and the person owns it otherwise.

| Bootstrap run                                                   | `.agents/skills/calavera` afterward | Owner                                                  | Lock entry |
| --------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------ | ---------- |
| Without `--config`                                              | The bundled copy                    | Calavera, through the record in `aiArtifacts`          | Unchanged  |
| With `--config`, the recipe selects `skill-calavera`            | The bundled copy                    | Calavera, through the record in `aiArtifacts`          | Unchanged  |
| With `--config`, the recipe does not select it, no earlier copy | Absent                              | Nobody; nothing exists                                 | None       |
| With `--config`, the recipe does not select it, an earlier copy | Unchanged                           | Unchanged: Calavera when recorded, the person when not | Unchanged  |

The bootstrap writes no lock entry, so a project bootstrapped for the first time has none. When the bootstrap installs the skill and the folder already holds files that the state does not record, or that differ from the record, it stops before it writes anything, as it does today through `assertSafeAiWrite`. One existing gap remains, with or without `--config`: when an earlier `apply` installed the versioned package, the installed files match the record, so the bootstrap replaces them with the bundled copy and leaves the package's lock entry behind. This ADR does not change that, and #1412 tracks it in the backlog.

### 7. What a later `apply` does

This is the outcome #674 implements. The rule for an artifact the recipe does not select is the existing one: `apply` keeps the record (#829), `clean` keeps the base skill (#1007), and only `eject` removes it (ADR-0017). Of the two outcomes #674's acceptance criteria offer, "the skill stays owned in state" and "reported in the dry run and removed only when unmodified", this ADR takes the first, because ADR-0017 Decision 2 and #1007 already settled that the base skill leaves only through `eject`.

| Before `apply`                            | The recipe selects `skill-calavera`                                                                                                                                                                                                                    | The recipe does not select it                                                                                     |
| ----------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------- |
| A recorded, unedited copy                 | `apply` installs the versioned package, as for every selected artifact. When its files match the copy, the change is `unchanged`; when they differ, the change is `write`. Either way, the record takes the package's hash and the lock gains an entry | Keeps the files and the record. The dry run and the summary list the folder as a `skip` with a reason (new, #674) |
| A recorded copy with local edits          | Stops before any write: "Refusing to overwrite existing AI artifact: .agents/skills/calavera. It appears to have local edits"                                                                                                                          | Keeps the files and the record, and reports the `skip` as above                                                   |
| Files without a record (the person's own) | Stops before any write: "It is not recorded as Calavera-managed."                                                                                                                                                                                      | Does not read or touch them, as today                                                                             |
| A record whose folder is gone             | Installs the versioned package, records it, and adds the lock entry                                                                                                                                                                                    | Keeps the record, as today, and reports nothing, because no folder is kept                                        |
| Nothing                                   | Installs the versioned package, records it, and adds the lock entry                                                                                                                                                                                    | Nothing                                                                                                           |

The `skip` reason for a kept skill names the outcome and the command that removes it, for example: "Kept: `<recipe path>` does not select skill-calavera, but the base Calavera skill stays until eject removes it." The new `skip` covers only the base skill. Other artifacts the recipe stops selecting keep today's behavior, because #674's scope starts with the bootstrap skill and the base skill is the only artifact that `clean` never removes. `dry_run_apply` and `apply_recipe` return the same change, because they share the apply pipeline. A lock entry for `skill-calavera` that an earlier `apply` wrote follows the existing rule for every artifact the recipe stops selecting; this ADR does not change it.

### 8. Documentation that changes

The implementation updates every place that describes the old behavior as current:

- **`README.md`.** "The `--init` bootstrap installs the base Calavera skill" (line 699) says that the skill is installed without `--config`, and with `--config` only when the recipe selects `skill-calavera`. The `--new --config` paragraph (lines 49-53) says the same for `--new`.
- **`README.md`, the link checks.** The paragraph on symbolic links (lines 1157-1161) says the bootstrap checks those folders "because those are the folders the bootstrap writes the base skill, the MCP setup notes, and its state into". The checks stay, so the paragraph says that they apply whatever the recipe selects.
- **`docs/agent-first-calavera-workflow.md`.** "The bootstrap writes Calavera guidance for agents, the base Calavera skill, and optionally one project-local MCP config" (line 33) gets the same condition. The summary paragraph (lines 330-336), which says "Changes" always includes `.calavera/state.json`, and the `--new --config` paragraph (lines 370-381), which says Calavera "runs the bootstrap", say what changes when the recipe leaves the skill out.
- **The CLI help.** The `agent-init` and `--init` lines, "Bootstrap agent guidance, MCP notes, and the Calavera skill" (`index.js:6871`, `:6886`), gain the condition in the help's own short form. The `--config` entry (`index.js:6891-6893`) gains a line for `--init`, `agent-init`, and `bootstrap`.
- **The Composer.** The `skill-calavera` row keeps its unchecked default, and its details say that the CLI's `--new --config` and `--init --config` install the Calavera skill only when it is checked, while the agent bootstrap without a recipe installs it. Following "metadata before code" (AGENTS.md), the text comes from a field on the `skill-calavera` entry of the catalog (`packages/artifact-core/src/catalog.js:29`), which `artifactRow` renders with the type and the package (`apps/composer/script.js:384-410`), not from a check for the ID in the Composer script. The `--new` hint in `apps/composer/index.html` (lines 87-91) needs no change, because it describes `--new` without a recipe.
- **Code comments.** The comment on `BASE_SKILL_PATH` (`packages/cli/src/ai/artifacts.js:358-362`) and the `baseSkillRecorded` property (`packages/cli/src/project-phase.js:78`) say that `--init` installs the skill. They gain the condition, and the implementation searches for other comments and test descriptions that state the old rule.
- **ADR-0010.** Its Context and Decision 7 say that `--new` continues into "exactly what `--init` does today", which included the skill unconditionally. The implementation adds a dated note, not a rewrite, saying that with `--config` the bootstrap follows the recipe for the skill (ADR-0026). PR.md asks that records of past states stay unchanged, and a dated note keeps the record as it was while pointing to the change, as ADR-0023 Decision 7 did for ADR-0010.
- **ADR-0020.** The implementation adds a dated note under "A state without a recipe" that answers its open question about #673 with Decision 5 of this ADR.

These need no change, and the implementation leaves them as they are:

- **ADR-0017.** Its decisions already cover a project without the base skill: "A footprint item that is already gone counts as removed", and files without a record are listed as edited and removed only after approval. Its Consequences already anticipate this change: "If it stops doing so, the skill row in Decision 2 applies only to projects bootstrapped before that change".
- **`docs/ai-module-contract.md`.** Its statement that the base skill is never stale, "whether `--init` or a recipe installed it", stays true.
- **`packages/cli/src/bootstrap/calavera/SKILL.md`.** It describes how to use the skill once installed, not when it is installed.
- **Records of past states**, such as `docs/bootstrap-readiness-record.md` and the changelogs.

### 9. Tests

The implementation writes these tests first and sees each fail on its assertion. Each runs the real CLI, as the release's exit condition asks:

- `--init --config`, `agent-init --config`, and `bootstrap --config` with a recipe that does not select `skill-calavera` write no `.agents/skills/calavera`, no `.coderabbit.yaml`, and no `.calavera/state.json`, and list the skill as a `skip` with the reason of Decision 4. The same commands with a recipe that selects it by ID, and with one that selects it through a legacy entry, install and record it.
- `--init` without `--config`, in a project whose `calavera.config.json` does not select `skill-calavera`, installs the skill, which proves that the rule reads the flag, not the file.
- `--init --config calavera.config.json`, whose value equals the default, follows the recipe.
- `--init --config` with a missing, malformed, and invalid recipe stops with exit code 1, names the path, and writes nothing, including in a dry run.
- `--init --config` with a recipe that does not select the skill, in a project that already holds a recorded copy and one that holds an unrecorded folder, leaves both folders and the state byte for byte unchanged.
- `--new --config` with a recipe that does not select the skill installs none, and its `--dry-run` confirmation names the outcome. With a recipe that selects it, the skill is installed. When the bootstrap fails after the scaffold, the remedy it prints includes `--config calavera.config.json`.
- `--init --config` with a recipe saved outside `calavera.config.json` prints next steps that name that recipe and pass `--config <path>`.
- `--init --config` with a recipe that does not select the skill still stops, and writes nothing, when `.agents`, `.agents/skills`, `.agents/skills/calavera`, or `.calavera` is a symbolic link. This guards Decision 5, because the obvious implementation passes the filtered recipe to the link check and drops the skill's folder from it.
- `apply`, after a bootstrap that installed the skill, with a recipe that does not select it: the dry run lists the `skip`, the files and the record stay, and nothing else about the skill changes. When the folder is gone, the record stays and no `skip` is listed (#674).
- `apply` with a recipe that selects `skill-calavera` over an unedited bootstrap copy records the package's hash and a lock entry; over an edited copy, and over an unrecorded folder, it stops before any write (#674).

Two existing tests change, and each names this ADR. In `packages/cli/scripts/new-flag.test.mjs`, "--new --config copies the recipe byte for byte after the managed check and names it" uses a recipe without an `ai` list, so the scaffold it lists no longer holds `.coderabbit.yaml` or `.calavera`. "--new --config --dry-run validates the recipe and names the planned copy" also asserts the new confirmation line. The C8 safety-property tests need no change, and the implementation must not modify them.

### 10. How C8 holds

The project brief's safety invariants (C8, `docs/evolution-brief.md`) hold:

- **Only the CLI writes into projects.** The bootstrap is CLI code, and this ADR adds no MCP tool and no other writer. The change removes writes; it adds none.
- **`dry_run_apply` is the approval boundary.** The bootstrap is not part of applying a recipe, and its `--dry-run`, like the `--new` confirmation, names whether the skill is installed before anything is written (Decision 4). `apply`'s dry run, which `dry_run_apply` returns, reports the kept skill and any replacement of the bootstrap copy before `apply` writes (Decision 7).
- **Local edits are preserved.** The bootstrap never removes or overwrites a skill the recipe does not select. `apply` keeps an unselected skill, and refuses to overwrite a selected one with local edits or without a record. `clean` keeps the base skill, and `eject` removes it only after the person approves a list that marks it as edited (ADR-0017).
- **Artifacts are not recorded in `package.json`.** The bootstrap does not touch `package.json`, and the skill's record stays in `.calavera/state.json`.
- **Conflicts surface as a hard stop.** A recipe the bootstrap cannot read stops the run before any write, and `apply` stops on an edited or unrecorded copy, as it does today.

## Litmus test

Not a Vite+ concern. Vite+ does not install agent skills for Calavera, and this ADR takes nothing from `vp create` or any other Vite+ command.

## Consequences

A person who composes a recipe without the Calavera skill and starts the project with `--new --config`, or bootstraps it with `--init --config`, gets no `.agents/skills/calavera`, no `.coderabbit.yaml`, and no `.calavera/state.json` from the bootstrap. Their agent then drives the MCP tools from the guidance and the next prompt alone. The owner's reason for keeping the skill without `--config` does not apply here: the agent-first flow needs the skill to compose a recipe through the MCP tools, but with `--config` the recipe already exists, so the agent only previews and applies it, which the guidance covers. If they want the skill, they check it in the Composer, or run the bootstrap again without `--config`.

A person who runs `--init` without `--config` in a project whose recipe leaves out the skill still gets the skill, which is the owner's ruling. The recipe does not govern the bootstrap unless the person names it.

A project bootstrapped with a recipe that selects `skill-calavera` holds the bundled copy until `apply` installs the versioned package over it. When the two copies match, the dry run reports the skill as `unchanged`; when they differ, as a `write`. That is today's behavior for a recipe that selects the skill after a bare `--init`.

`--init --config` with a broken recipe now stops where today it ignores the flag and succeeds. This affects only runs that pass `--config` to the bootstrap, which had no effect before, so the implementation's changeset names it. The kickoff expects a minor bump for the release, and this change fits it, because a bare `--init` and `--new` behave as before.

## Owner decisions

The owner chose option 2 on 2026-11-30 (https://github.com/schalkneethling/create-project-calavera/issues/673#issuecomment-7291996837): with `--config`, `--new` and `--init` install `.agents/skills/calavera` only when the recipe selects `skill-calavera`; without `--config`, the bootstrap installs it as today, because the agent-first flow needs it to drive the MCP tools. The reason: a recipe is an explicit choice, and the Composer leaves `skill-calavera` unchecked by default, so installing it anyway surprises the person who composed the recipe. Decisions 1 and 2 apply this.

The following points are this ADR's inferences from that ruling and from earlier decisions, not part of the owner's answer. Each is open to change in the review of this ADR:

1. **`agent-init` and `bootstrap` follow the rule for `--init`** (Decision 2), because they are the same command.
2. **The flag, not its value, decides** (Decision 1), because a person who types `--config calavera.config.json` named a recipe as deliberately as one who names another path.
3. **A recipe the bootstrap cannot read stops the run** (Decision 3), following C8's rule that conflicts surface as a hard stop and the stop `--new --config` already makes.
4. **`--init --config` reads the recipe and does not copy it** (Decision 3), because `apply --config` copies it when the person applies it.
5. **The bootstrap reports the skill it does not install, and `--new` says so in its confirmation** (Decision 4), so that nothing changes silently.
6. **The `--new` failure remedy and the `--init --config` next steps name the recipe** (Decision 4), so that the command the person runs next follows the same recipe.
7. **No state file without a skill** (Decision 5), because the state would hold nothing and would make the phase read as `incomplete`.
8. **The folder checks stay whatever the recipe selects** (Decision 5). For `.calavera`, this applies the owner's ruling on #1258. For `.agents/skills/calavera`, it extends #1231 to a run that does not write there.
9. **`apply` keeps the unselected skill and reports it** (Decision 7), following ADR-0017 Decision 2, #829, and #1007.
10. **The Composer explains when the bootstrap installs the skill, from catalog metadata** (Decision 8). The owner rejected option 1, which explained the old behavior instead of changing it. This note explains the new rule, which differs with and without `--config`.

## Alternatives considered

- **Option 1: keep the current behavior and explain it.** Rejected by the owner: explaining the surprise in the Composer and the confirmation leaves it in place, and the person who composed the recipe has already made the choice.
- **Option 3: always install the skill, and have `apply` adopt or remove it.** Rejected: adoption silently overrides the recipe, the same surprise one step later, and removal by `apply` contradicts ADR-0017 Decision 2 and #1007, which keep the base skill until `eject`. It would also add a removal path to `apply`, which today never deletes an artifact's installed output.
- **Option 4: ask during the bootstrap.** Rejected: `--yes`, `--json`, and runs without a terminal cannot ask, and would fall back to the recipe's choice anyway, so the prompt adds a question whose answer the recipe already gives.
- **Follow `calavera.config.json` whenever it exists, without `--config`.** Rejected by the owner's ruling: the bootstrap without `--config` installs the skill as today, and a project file the person did not name would otherwise change what a bare `--init` writes.
