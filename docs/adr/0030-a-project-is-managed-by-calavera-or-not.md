# ADR-0030: A Project Is Managed by Calavera or Not, and Leaving Is Final

- **Status:** Proposed (2026-12-20)
- **Date:** 2026-12-20
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1588
- **Code references:** Code is cited by file and symbol, not by line number.
- **Decides:** the ways a person can use Calavera, and the code paths that no longer fit. A project is either managed by Calavera or not, with no mix. Managed is the default. A new `--not-managed` option on `apply` and a matching input on the Model Context Protocol (MCP) apply tools install the tooling a recipe selects and then remove everything Calavera needs only to manage it. `eject` is final: approving its list removes all of Calavera's own files and text, with or without `--yes`, and it leaves no marker. Calavera never takes over files it did not record: an apply that meets such a file stops, and a new `--force` option, which replaces the four reown options, overwrites it. The apply plan moves into a temporary folder of Calavera's own, `.calavera/tmp/`, for managed and not-managed runs alike. The owner made these decisions on #1588 on 2026-12-19 and 2026-12-20; this ADR records them and derives the rest. This ADR sets the direction; each removal and each breaking change to a public tool still gets its own ADR and pull request (Decision 7).

## Context

The owner observed on 2026-12-19 that Calavera supports more lifecycle paths than its purpose needs, and that this is part of why the code has grown hard to follow. The research on #1588 found two kinds of gaps between the intended model and the code:

- **A path that was never built.** No option installs tooling without leaving Calavera's records. The nearest path is `apply` followed by `eject`, which takes two runs and two approvals.
- **Paths that were built the other way.** `eject` was designed so that a project can be managed again: it leaves a marker so the doctors can name the project's phase, `apply` removes that marker because "apply manages this project again," and `eject --yes` deliberately leaves records behind so that `apply` and the `artifacts` commands can still run.

The owner then set the usage model below, which this ADR turns into decisions.

## What exists today

### `eject` (ADR-0017)

- **What it removes.** Decision 2 lists the footprint: the recipe, `.calavera/state.json`, `.calavera/artifacts.lock.json`, `.calavera/packages/`, `.calavera/cache/` and its `artifact-cache` block in `.gitignore`, the bootstrap guidance, the MCP setup notes and registration, a `.coderabbit.yaml` that Calavera created, and the base skill in `.agents/skills/calavera`.
- **What it keeps and reports.** Decision 2 keeps an edited whole-file `AGENTS.md`, an edited marked section in an existing `AGENTS.md`, and an edited `calavera` MCP entry, and reports each of them. The owner chose on 2026-11-17 not to delete an edited whole-file `AGENTS.md`, because the file has no section markers and deleting it would delete the person's own guidance (ADR-0017, Alternatives considered). Amendment 6 makes an MCP entry Calavera's only when it launches a version published on npm, so an entry pinned to any other version is a local edit. Decision 3 keeps every integration and wiring block with its `calavera:<id>` markers.
- **What `--yes` removes.** Decision 5 limits `--yes` to items that match Calavera's records exactly. Anything edited, or anything no record covers, such as the recipe and every package folder, waits for an interactive approval. Amendments 1 and 2 add more such content and more records that `--yes` keeps while that content remains. ADR-0017's Consequences say that while the recipe and the lock remain, "`apply` and the `artifacts` commands can still run against them."
- **The marker.** Amendment 5 writes an `ejected` block into `.gitignore` so that ADR-0020 can give an ejected project its own phase. `apply` removes a complete block, with the reason "apply manages this project again" (the `planGitignoreBlocks` call in `apply` in `packages/cli/src/index.js`, and the `EJECTED_BLOCK` branch in `packages/cli/src/apply-summary.js`). ADR-0017's Consequences say that running `--init` and `apply` again "would start management over."
- **Workspaces.** Decision 8 has `eject` work in the folder it runs in and report a footprint it finds in another folder of the workspace.

### The project phase (ADR-0020)

`phaseFromRecords` in `packages/cli/src/project-phase.js` derives one of `pending-transaction`, `unmanaged`, `ejected`, `bootstrapped`, `composed`, `applied`, `drifted`, or `incomplete`. A project with no recipe, no state, and no lock entry reads as `ejected` when `.gitignore` holds the marker, and as `unmanaged` otherwise. A recipe with a state that has no `profile` reads as `composed`, even when `artifacts install` has already installed and locked artifacts. The MCP tool `artifact_status` returns the phase (`phase` in `packages/cli/src/tool-schemas.js`).

### Files Calavera did not record

Two checks refuse to overwrite an existing file that differs from what apply plans to write.

- **Managed files.** `assertSafeManagedFileWrite` in `packages/cli/src/index.js` accepts a file whose contents equal the planned contents, or whose JSON values are equal to them. For a file the state records, the refusal says the file appears to have local edits, and `--reown-managed-file <path>` or its list form `--reown-managed-files` lets apply replace it. For a file the state does not record, the refusal says "It is not recorded as Calavera-managed.", and no option gets past it, because `managedFileDifference` in `packages/cli/src/managed-file-plans.js` classifies such a file as `unrecorded`, not `edited`, and the reown check applies only to `edited`.
- **AI artifacts.** `assertSafeAiWrite` in `packages/cli/src/ai/artifacts.js` refuses to overwrite an installed skill, hook, or agent whose hash differs from the source, with "Refusing to overwrite existing AI artifact".

After `eject`, every managed file and every artifact `eject` kept is unrecorded, so an `apply` stops on each one.

ADR-0025 keeps a `package.json` script under a name Calavera generates as the person's when its value is not one Calavera wrote, records it as project-owned, and hands it back with `--reown-package-script <name>` or `--reown-package-scripts <names>`. The MCP tools `inspect_project`, `dry_run_apply`, and `apply_recipe` take the same choices as `reownManagedFiles` and `reownPackageScripts` (`toolConfigs` in `packages/cli/src/mcp.js`).

### The apply plan (ADR-0024)

When the recipe selects an artifact, the dry run of `apply` and `update`, and `dry_run_apply`, write `.calavera/apply-plan.json`. It is the one file a dry run writes. It carries the approved artifact versions from the dry run to the apply, which runs in a separate process or tool call, so that apply installs exactly what the person saw (#613). A recipe that selects no artifact gets no plan, so nothing else the dry run showed is carried to the apply. Apply deletes the plan after the artifact transaction commits. Its path and the pattern of its temporary files are lines in the `artifact-cache` block of `.gitignore`. `APPLY_PLAN_PATH` in `packages/cli/src/apply-plan.js` holds the path, and the C8 helper `assertOnlyApplyPlanWritten` in `packages/cli/scripts/project-snapshot.mjs` asserts that a dry run writes only that file.

The artifact transaction stages its work in `.calavera/.transactions` (`TRANSACTION_ROOT` in `packages/cli/src/artifact-lifecycle.js`), and a commit that fails partway leaves its journal and staging there for recovery. `.calavera/.staging/` is a different folder: releases before #988 left package copies in it, apply removes those leftovers when they match the lock, and `eject` uses it for the package folders it removes (`packages/cli/src/staging-leftovers.js`; ADR-0017, Amendment 4).

### Where the surfaces stand (ADR-0018)

The CLI is the reference surface for changing a project, and `eject` stays CLI-only. The MCP server keeps the two-step apply, `dry_run_apply` then `apply_recipe`. WebMCP, the set of tools the Composer page registers for an agent in the browser, discovers options, composes, validates, explains, and downloads recipes; none of its tools applies a recipe or returns a command. The Composer page itself shows "Copy the dry run command" and "Copy the apply command" steps (`apps/composer/script.js`). Decision 6 of ADR-0018 requires its own decision issue, ADR, and pull request for each breaking change to a public tool: removing or renaming a tool, narrowing its inputs, or removing or retyping an output field.

## Decision

### 1. The usage model

A project is either managed by Calavera or not managed by it. Calavera never manages part of a project's tooling and leaves the rest unmanaged.

How the recipe is put together does not change this: the Composer download, the MCP tools, WebMCP, and the CLI all end in a dry run and an apply.

| Way to use Calavera                                                        | Managed (the default)                                        | Not managed (`--not-managed`)                |
| -------------------------------------------------------------------------- | ------------------------------------------------------------ | -------------------------------------------- |
| Start a new project                                                        | Calavera writes its footprint and keeps managing the project | Calavera installs the tooling and steps away |
| Add a recipe, or one tool, to an existing project Calavera does not manage | Calavera manages what it installs from then on               | Calavera installs the tooling and steps away |
| Add to a project Calavera manages                                          | Calavera manages the addition                                | Refused (Decision 3)                         |
| Leave                                                                      | `eject`, which is final (Decision 5)                         | Nothing to do                                |

Calavera manages only what it records. A project that installed Bombadil with `--not-managed` and later adds fast-check as a managed addition gets fast-check managed. The Bombadil files are the person's, like any other file in the project, and Calavera does not take them over.

Calavera never adopts tooling it did not record. The only way back under management for a project that was ejected or set up with `--not-managed` is to start over: an apply that overwrites the earlier files with `--force` (Decision 4).

### 2. `--not-managed` writes only what the adopted tooling needs

**Where the choice is made.**

- **CLI.** `--not-managed` is an option of `apply` and of `init --apply`. It is not an option of `--new`, which passes every token after it to `vp create` and then runs the bootstrap; the not-managed apply that follows removes what the bootstrap wrote. It is not an option of `update`, which re-applies a recipe that a not-managed project no longer has, or of the `artifacts` commands, which only manage artifacts.
- **MCP.** `dry_run_apply` and `apply_recipe` gain an optional boolean input, `notManaged`. The agent sets it when the person asks for it. An optional input is not a breaking change (ADR-0018, Decision 6).
- **Composer and WebMCP.** The Composer page offers the choice, and its copied dry-run and apply commands carry `--not-managed` when the person picks it. No WebMCP tool changes, because none of them applies a recipe or returns a command; an agent in the browser gives the person the command to run, with the flag.

**What a run does.** A not-managed run installs and configures everything the recipe selects, exactly as a managed run does, and then removes the footprint, in the same run and under the same approval. The footprint is eject's list (ADR-0017, Decision 2, as Decision 5 changes it), and the run removes it with eject's removal code, so the two never disagree about what Calavera leaves behind. When the run finishes, the project holds no recipe at the `--config` path, no `.calavera/` folder, no base skill, no Calavera guidance in `AGENTS.md` or `AGENTS.calavera.md`, no MCP setup notes, and no `calavera` MCP entry that is Calavera's. A recipe given with `--config` from outside the project is read and left where it is, and is not copied into the project. The tooling's own files can still hold Calavera text, such as the `calavera:<id>` markers around integration blocks (see "Open questions"). Keeping the tooling up to date and configuring it further is the person's job from then on.

**The setup files of an MCP-driven run.** The agent needs the MCP registration and the bootstrap guidance while it composes the recipe, so they exist before the apply. They are part of the footprint, so the cleanup at the end of the run removes them when the tooling is installed and the setup is complete. The dry run lists these removals with the rest of the plan, so the person approves them before anything happens. Many harnesses will also ask the person to approve the tool call, because it deletes files. The MCP server that `apply_recipe` runs in removes its own registration, and the running session keeps the server until the harness reloads.

**The dry run.** `apply --dry-run --not-managed`, and `dry_run_apply` with `notManaged` set, list every install and write, as today, and then every removal of the cleanup. When the run writes an apply plan (Decision 6), the plan records whether the run is managed or not managed, and apply stops and asks for a new dry run when its own choice differs, because the removals the person approved are part of the approval. A recipe that selects no artifact gets no plan, as today, so nothing ties the choice in the dry run to the apply for such a recipe, as nothing ties the rest of that dry run to it today.

**When the run fails.**

- **The install fails.** Apply reports what it wrote and stops, as a managed apply does. A retry may find files that the failed run wrote, which the state does not record, and Decision 4 then stops it; `--not-managed --force` goes past them. When the failed run had already written a state with a profile, the project reads as managed and Decision 3 refuses `--not-managed`; the remedy is `eject` and then the not-managed apply with `--force`.
- **The cleanup fails partway.** Each removal is independent, so a failed removal does not stop the others. Apply reports what it installed, what it removed, what it could not remove and why, and the remedy, which is to run `eject`. The tooling stays installed, because the install had already succeeded.

### 3. No mix

`--not-managed` refuses, before anything is written, in a project Calavera manages: one whose phase is `applied`, `drifted`, or `incomplete`, or whose lock holds an entry. The lock entry covers a project in the `composed` phase where `artifacts install` has already installed artifacts that Calavera records. The refusal names what makes the project managed and the two ways forward: apply without `--not-managed`, or `eject` first. Otherwise, in the `unmanaged`, `bootstrapped`, and `composed` phases, it proceeds, because those are a project Calavera has never applied to, or one whose setup is still in progress. A `pending-transaction` project is recovered first, as every apply does today.

The phase belongs to the folder the command runs in (ADR-0020), so the rule applies per project folder, as `eject` does (ADR-0017, Decision 8). Whether one workspace may hold a managed root and a not-managed member is an open question.

### 4. Calavera never takes over files it did not record, and `--force` overwrites them

An apply that plans to write a file or an AI artifact that exists, differs from the planned contents, and has no record keeps stopping, as it does today. This is the safeguard for a project that was ejected, set up with `--not-managed`, or set up by hand: Calavera does not adopt the person's files. A file whose contents, or whose JSON values, already equal the planned ones is accepted, as today, because there is nothing to overwrite.

A new option, `--force`, lets apply overwrite every such file and artifact, and the project's tooling is then Calavera's from that apply on. `--force` replaces `--reown-managed-file`, `--reown-managed-files`, `--reown-package-script`, and `--reown-package-scripts` (owner decision, 2026-12-20). With `--force`, apply:

- overwrites an existing managed file or AI artifact that has no record (today, `assertSafeManagedFileWrite` and `assertSafeAiWrite` stop with no way past);
- overwrites a recorded managed file or AI artifact that the person edited, which `--reown-managed-file` does today for managed files;
- replaces each project-owned script under a name Calavera generates, which `--reown-package-script` does today.

`--force` does not change how apply treats marked blocks in `.gitignore`, `.vite-hooks/`, or other files Calavera shares with the person: an edited block still stops apply with the remedy to move the person's lines out of it (ADR-0016, Decision 2, for `.gitignore` blocks; ADR-0015, Decision 5, for wiring blocks). Without `--force`, a recorded file the person edited still stops apply, and a project-owned script still stays the person's (ADR-0025). The MCP tools `inspect_project`, `dry_run_apply`, and `apply_recipe` take one boolean input, `force`, in place of `reownManagedFiles` and `reownPackageScripts`.

`--force` is one choice for the whole apply, not one per path. The person loses the per-file choice that `--reown-managed-file` gave. In exchange, there is one way to say "overwrite," and it is the same after `eject`, after `--not-managed`, and in a managed project. The dry run with `--force` lists every file, artifact, and script it would overwrite, with the person's contents or value and Calavera's, so the person sees exactly what the approval covers. When there is an apply plan, it records `--force`, and apply stops when its own choice differs.

### 5. `eject` is final

`eject` lists Calavera's whole footprint in its dry run, and approving that list removes all of it, interactively or with `--yes`, whether or not an item was edited (owner decision, 2026-12-20). After `eject`, nothing remains that lets `apply` or the `artifacts` commands resume, and the project can come back under management only by starting over with `--force` (Decision 4).

The footprint is Calavera's own files and text. Applying the owner's two rules of 2026-12-20, "edited or not" and "in a file shared with the person, only Calavera's text goes," together with the owner's choice of 2026-11-17 about `AGENTS.md`:

| Item                                                                                                                                                              | Today                                                                           | After this ADR                                                                                                    |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| The recipe, the state, the lock, the package folders, the cache, the setup notes, `AGENTS.calavera.md`, a `.coderabbit.yaml` Calavera created, and the base skill | Removed when they match Calavera's records; otherwise interactive approval only | Removed after approval, edited or not, with or without `--yes`                                                    |
| A marked Calavera section in an `AGENTS.md` the person created                                                                                                    | Removed when unedited; kept and reported when edited                            | Removed after approval, edited or not; the rest of the file stays                                                 |
| An `AGENTS.md` Calavera created whole                                                                                                                             | Removed when unedited; kept and reported when edited                            | Unchanged: an edited file holds the person's guidance without markers to separate it, so it stays and is reported |
| Guidance that holds only Calavera's marker, such as a hand merge                                                                                                  | Kept and reported                                                               | Unchanged: the person merged the text, so it is theirs                                                            |
| A `calavera` MCP entry that is Calavera's under Amendment 6                                                                                                       | Removed                                                                         | Unchanged: removed; the rest of the harness file stays                                                            |
| An MCP entry pinned to a version Calavera never published                                                                                                         | Kept and reported                                                               | Unchanged: it is the person's entry (Amendment 6), not footprint                                                  |

This removes:

- the rule that `--yes` removes only items that match Calavera's records, and the content `--yes` leaves for an interactive run: the recipe, the package folders, a base skill that holds a symbolic link or an empty folder, and a linked cache (ADR-0017, Decision 5 and Amendments 1 and 2);
- the rules for which records `--yes` keeps while that content remains, including the state and the lock;
- the keep-and-report outcome for an edited marked section in `AGENTS.md`.

These rules stay:

- **The list is the consent.** `eject` deletes nothing until the person approves a list that names every deletion and edit. The list still marks an item as edited when a record shows the edit, so the person knows what they approve. The mark no longer changes what is removed.
- **A run that cannot ask needs `--yes`.** With `--json` or no terminal, `eject` refuses without `--yes`, writes nothing, and prints the list.
- **In a file shared with the person, only Calavera's text goes.** In an MCP harness file, `eject` removes only Calavera's `calavera` entry; in `.gitignore`, only Calavera's own blocks; in an `AGENTS.md` the person created, only Calavera's section.
- **Links are removed, never followed.** Where a footprint path is a symbolic link, `eject` removes the link and never the content it leads to.
- **The approval covers what was shown.** `eject` reads each item's check again before it removes anything, and removes nothing when an item changed since the list (`executeEject` in `packages/cli/src/eject.js`), so it never removes what the approved list did not show.
- **What `eject` reports.** Scripts that run Calavera, a development dependency on Calavera, and a footprint in another folder of the workspace are reported, not changed (ADR-0017, Decisions 4 and 8).

**The marker goes.** `eject` no longer writes the `ejected` block. ADR-0020's `ejected` phase is removed: a project with no recipe, no state, and no lock entry reads as `unmanaged`, with or without an old marker. `apply` no longer removes the block. A block that an earlier release wrote stays in the person's `.gitignore` as inert text, which the person can delete; Calavera no longer reads or writes it. Without the marker, `eject` keeps the order of ADR-0017, Decision 7, which deletes `.calavera/state.json` last, or the last remaining record when there is no state, so a run that stops partway still leaves a record and the next run plans the rest.

### 6. The apply plan lives in `.calavera/tmp/`

The apply plan moves from `.calavera/apply-plan.json` to `.calavera/tmp/apply-plan.json`, a temporary folder of Calavera's own inside the project, for managed and not-managed runs alike (owner decision, 2026-12-20). The folder exists to make the cleanup easy. Because it is inside the project, the dry run and the apply find it the same way, the operating system never clears it between them, and other users of the machine cannot write to it.

- **The dry run still writes the plan.** The folder changes where the plan goes, not whether a dry run writes it. Every check of ADR-0024 stays: the plan's contents, the stops when the recipe or the lock changed, the exclusive creation of the temporary file and the rename inside a real folder, and the refusal of a linked `.calavera` (#1258). The same refusal covers a linked `.calavera/tmp`. The plan gains the two choices of Decisions 2 and 4.
- **The folder keeps itself out of Git.** When Calavera creates `.calavera/tmp/`, it writes `.calavera/tmp/.gitignore` with the single line `*`, so Git ignores the folder and everything in it, as pytest and Ruff do for their cache folders. Calavera therefore writes no line into the project's `.gitignore` for the plan, and a dry run that is never applied leaves nothing that shows in `git status`. A dry run that writes a plan therefore writes two files, the plan and the folder's `.gitignore`, where ADR-0024 allowed one. The plan's two lines leave the `artifact-cache` block, and apply rewrites the recorded block without them, as it rewrites any recorded block whose declared lines changed (ADR-0016).
- **Who removes it.** Apply removes the plan after the artifact transaction commits, as today, and then removes `.calavera/tmp/` when nothing but its `.gitignore` is left in it. A new dry run replaces the plan. `clean` and `eject` remove the folder. A not-managed run removes it with the rest of the footprint.
- **A plan at the old path.** Apply, `clean`, and `eject` delete a leftover `.calavera/apply-plan.json` and its temporary files, and the dry run lists that deletion. No code reads them, so this is cleanup of Calavera's own files, not a second plan location.
- **What stays out of the folder.** The artifact transaction's staging and journal stay in `.calavera/.transactions`, because a commit that fails partway leaves them there for recovery, and a cleanup of `.calavera/tmp/` must never remove what a recovery needs. The artifact cache stays in `.calavera/cache/`, because a managed project keeps it between runs. `.calavera/.staging/` keeps its role for leftovers of releases before #988 (ADR-0017, Amendment 4). `eject`'s own use of `.calavera/.staging/` for the package folders it removes moves into `.calavera/tmp/`, so the folder is the one place for Calavera's transient files outside a transaction.

### 7. The implementation

Each item below is one issue and one pull request. Each removal follows the removal rule in AGENTS.md, as the owner's answers on #1588 recorded, and each breaking change to a public tool follows ADR-0018, Decision 6, so those items get their own ADR, which cites this one for the direction and records the specific change, its changeset, and its release note. Each pull request also adds a dated note to each earlier ADR it changes, as ADR-0024 did to ADR-0018, and updates the README, `docs/architecture/versioned-artifacts.md`, and the other documents that describe the behavior it changes.

| Item                                                          | What it changes                                                                | Own ADR                                                  | Notes added to               |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------- | ---------------------------- |
| 1. Move the apply plan to `.calavera/tmp/` (Decision 6)       | Plan path, `.gitignore` lines, `eject`'s transient folder                      | No; it removes no path and changes no tool's shape       | ADR-0016, ADR-0017, ADR-0024 |
| 2. Replace the four reown options with `--force` (Decision 4) | CLI options, MCP inputs of three tools                                         | Yes: a removal, and a breaking change to three MCP tools | ADR-0025, ADR-0018           |
| 3. Remove the `ejected` marker and phase (Decision 5)         | `eject`, `apply`, `phaseFromRecords`, the phase that `artifact_status` returns | Yes: a removal, and a narrowed output field              | ADR-0017, ADR-0020           |
| 4. Make `eject` final (Decision 5)                            | `eject --yes`, the keep-and-report rules                                       | Yes: a removal                                           | ADR-0017                     |
| 5. Add `--not-managed` (Decisions 2 and 3)                    | `apply`, `init --apply`, `dry_run_apply`, `apply_recipe`, the Composer         | No; an addition and an optional input                    | ADR-0017, ADR-0018           |

Items 1, 2, and 3 are independent of each other. Item 4 is simpler after item 3. Item 5 depends on items 1 and 4, because it reuses the plan's folder and eject's removal.

## How C8 holds

- **Only the CLI writes into projects.** The not-managed cleanup, `--force`, and the final `eject` all run in the CLI or in the MCP server that calls the same application core (ADR-0018).
- **`dry_run_apply` is the approval boundary.** The not-managed dry run lists every removal of the cleanup, and the dry run with `--force` lists every overwrite with both contents. When there is a plan, it records both choices, so apply cannot run the other way (Decisions 2 and 4). A recipe that selects no artifact gets no plan, so for such a recipe the boundary is the dry run the person read, as it is for every other part of such a dry run today. `eject` removes only what its approved list named, and removes nothing when an item changed after the list (Decision 5).
- **Local edits are preserved.** Without `--force`, apply still stops on a file or artifact it did not record and on a recorded one the person edited, and it still keeps a project-owned script. `--force`, like the reown options it replaces, is the person's explicit consent, given after a dry run that shows each overwrite; it is broader, because one choice covers every overwrite in the run. `eject` deletes edited items of Calavera's own only after an approval that marks them as edited, and it keeps an edited whole-file `AGENTS.md` and every MCP entry that is the person's.
- **Artifacts are not written to `package.json`.** Unchanged. `eject` still writes nothing to `package.json`.
- **Conflicts surface as a hard stop or a migration decision.** An unrecorded file stops apply until the person chooses `--force`; `--not-managed` in a managed project stops before any write; a plan made for the other choice stops apply.

**The tests that change.** AGENTS.md forbids changing a safety test to make a change pass, so these changes take effect only when the owner accepts this ADR:

- Item 1: `assertOnlyApplyPlanWritten` in `packages/cli/scripts/project-snapshot.mjs` allows the plan at its new path and the folder's `.gitignore`, and asserts both contents. The `dry_run_apply` description in `packages/cli/src/recipe.js` names the new path.
- Item 2: the C8 test "apply can re-own approved managed file drift before writing recipe updates" in `packages/cli/scripts/check-config-schema.test.mjs` passes `--force` instead of `--reown-managed-file`, which also settles #1260. The tests in `packages/cli/scripts/reown-managed-file-wording.test.mjs`, `packages/cli/scripts/package-script-ownership.test.mjs`, and the ADR-0025 cases in `packages/cli/scripts/dry-run-unchanged.test.mjs` change the same way. The property they guard, that the person's edit is replaced only with the person's explicit consent, does not change.
- Item 4: the `eject` tests that assert `--yes` leaves edited or unchecked items, and the test that an edited marked section in `AGENTS.md` is kept, change, because Decision 5 reverses those rules on the owner's decision. The test that an edited whole-file `AGENTS.md` is kept and reported, even after approval, does not change.

## Litmus test

Vite+ has no equivalent of any part of this decision. Each change removes or narrows a path in Calavera's own lifecycle, so Calavera fights nothing Vite+ does.

## Consequences

**Fewer paths.** The marker block, its phase, its write order, `apply`'s special case for it, the rules for what `eject --yes` keeps, and the four reown options all go. One footprint list serves `eject` and `--not-managed`, so a new kind of file Calavera writes into projects is added in one place.

**Leaving is final.** A person who ejects, or who chose `--not-managed`, and later wants Calavera to manage the project again starts over: an apply stops on each file it would overwrite, and `--force` overwrites them all. Calavera does not compare the person's files with what it would write, beyond accepting a file that is already identical.

**`--force` is coarse.** In a managed project with one edited file and one project-owned script, `--force` replaces both. A person who wants to keep one of them saves it first, or leaves `--force` off and resolves the stop by hand. The dry run shows both before anything is written.

**Edited items go on approval.** An `eject --yes` in continuous integration (CI) removes an edited recipe or base skill without a person seeing the list. The person who writes `--yes` into a script accepts that. Likewise, an `apply --force` in a script overwrites without a person reading the dry run.

**An old `ejected` block stays.** Projects ejected under an earlier release keep the block in `.gitignore`. It ignores no path, and the doctors no longer read it.

**Some Calavera text can remain.** An edited whole-file `AGENTS.md` stays after `eject`, and the `calavera:<id>` markers on integration and wiring blocks stay after `eject` and after a not-managed run (ADR-0017, Decision 3). See "Open questions."

## Owner decisions

The project owner decided on #1588 on 2026-12-19 and 2026-12-20:

1. A project is managed by Calavera or not, with no mix; managed is the default (Decisions 1 and 3).
2. `--not-managed`, for a new project or an addition to an existing one, writes only what the adopted tooling needs, and the agent passes the choice through MCP and WebMCP (Decision 2, which explains why the WebMCP path needs no tool change).
3. `eject` is final and complete, and Calavera does not take a project that was ejected or set up with `--not-managed` back under management (Decisions 1 and 5).
4. Apply keeps refusing to overwrite files it has no record of, and `--force` overwrites them (Decision 4).
5. The cleanup of an MCP-driven not-managed run happens when the tooling is installed and the setup is complete (Decision 2).
6. `--force` replaces the reown options (Decision 4).
7. Calavera manages only what it records, so earlier not-managed installs stay the person's (Decision 1).
8. The apply plan lives in Calavera's own temporary folder inside the project, for managed and not-managed runs alike (Decision 6).
9. Approving `eject`'s list removes the whole footprint, edited or not, with or without `--yes`; in a file shared with the person, only Calavera's text goes (Decision 5).

This ADR derives the rest. These follow from the owner's points, the code, earlier decisions, or consistency, and the owner confirms them when accepting this ADR:

10. `--not-managed` belongs to `apply`, `init --apply`, `dry_run_apply`, `apply_recipe`, and the Composer's copied commands, and not to `--new`, `update`, the `artifacts` commands, or any WebMCP tool (Decision 2).
11. The not-managed cleanup reuses eject's footprint list and removal code, and the remedies for a failed install and a failed cleanup are those of Decision 2.
12. A project counts as managed for the no-mix refusal when its phase is `applied`, `drifted`, or `incomplete`, or its lock holds an entry, and the rule applies per project folder (Decision 3).
13. The plan records both choices, and apply stops when its own choice differs (Decisions 2 and 4).
14. `--force` is one choice for the whole apply, covers AI artifacts as well as managed files and scripts, leaves edited marked blocks as hard stops, and the MCP tools take one boolean `force` input (Decision 4).
15. An edited whole-file `AGENTS.md` stays and is reported, because owner decision 9's second half and the owner's choice of 2026-11-17 both keep the person's text; an edited marked section goes, because its markers bound Calavera's text (Decision 5).
16. The `eject` list still marks edited items, and the rules for links, for re-reading before removal, for reporting, and for refusing without `--yes` when it cannot ask stay (Decision 5).
17. The `ejected` phase is removed, and an old block stays as inert text (Decision 5).
18. The temporary folder is `.calavera/tmp/`, it ignores itself with its own `.gitignore`, a leftover plan at the old path is deleted, `eject`'s transient use of `.calavera/.staging/` moves into it, and the transaction folder, the cache, and the handling of pre-#988 leftovers stay where they are (Decision 6).
19. The implementation items and which of them get their own ADR (Decision 7).
20. The test changes in "How C8 holds."

## Alternatives considered

**`--not-managed` as `apply` followed by `eject`.** Not chosen. It works today, but it takes two runs and two approvals, and `eject` keeps and reports items that a not-managed run must remove. Decision 2 reuses eject's removal inside one run under one approval instead.

**Keep per-path reown options beside `--force`.** Not chosen (owner decision 6). Two ways to say "overwrite" are one more path to keep consistent, which is what this ADR sets out to remove.

**Delete an edited whole-file `AGENTS.md` after approval.** Not chosen. It would follow the first half of owner decision 9, but it would delete the person's own guidance, which the second half and the owner's choice of 2026-11-17 rule out. The owner can choose it on #1588.

**The operating system's temporary folder for the plan.** Not chosen (owner decision 8). The dry run and the apply would have to compute the same location from the project's path, the operating system or a sandboxed harness could clear or separate the folder between the two runs, and on Linux `/tmp` is shared with other users, who could plant a plan.

**Keep the plan lines in the project's `.gitignore`.** Not chosen. A not-managed project should not gain Calavera lines for a transient file, and the folder's own `.gitignore` keeps it out of Git in both kinds of project.

**Keep the `ejected` marker for the doctors.** Not chosen. Its purpose was a phase for a project that could be managed again. Under Decision 5 an ejected project is simply not managed, which `unmanaged` already says.

**Let `--not-managed` add to a managed project.** Not chosen (owner decision 1). It would make one project hold tooling Calavera manages and tooling it installed and left, which is the mix this ADR rules out.

**One ADR for every implementation item.** Not chosen. The owner's answers on #1588 kept the removal rule of AGENTS.md, and ADR-0018, Decision 6, requires an ADR for each breaking change to a public tool.

## Open questions

- **The `calavera:<id>` markers on kept blocks.** The owner said that after `eject`, Calavera leaves the project entirely. ADR-0017, Decision 3, keeps these markers by an owner decision of 2026-11-17, and #1588 did not revisit it. A not-managed run raises the same question, because the integrations it installs write their blocks with markers. Removing the markers means editing blocks that stay; keeping them leaves a few lines of Calavera text. The owner decides on #1588 before item 4 or item 5 starts.
- **Workspaces.** Whether one workspace may hold a managed root and a not-managed member, or the reverse. Integrations that apply only at the repository root, such as Git hooks, make the root's choice affect every member. The owner decides on #1588 before item 5 starts.
