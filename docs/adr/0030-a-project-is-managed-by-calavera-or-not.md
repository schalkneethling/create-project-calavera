# ADR-0030: A Project Is Managed by Calavera Only When Asked, and Leaving Is Final

- **Status:** Accepted (2026-12-23, Schalk Neethling, on #1588)
- **Date:** 2026-12-20
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1588
- **Code references:** Code is cited by file and symbol, not by line number.
- **Decides:** the ways a person can use Calavera, and the code paths that no longer fit. A project is either managed by Calavera or not, with no mix, not even across the folders of one workspace. Not managed is the default: `apply` installs the tooling a recipe selects and then removes everything Calavera needs only to manage it. A project is managed only when Calavera creates it with `--managed --new`; no other command or tool can opt a project in, because only `--new` knows the project is new. `eject` is final and covers a whole workspace: approving its list removes all of Calavera's own files and text, including the markers around the blocks that stay, with or without `--yes`, and it leaves no marker of its own. Calavera never takes over files it did not record: an apply that meets such a file stops, and a new `--force` option, which replaces the four reown options, overwrites it. The agent guidance moves into a `CALAVERA.md` of Calavera's own, and `AGENTS.md` only points to it. The apply plan moves into a temporary folder of Calavera's own, `.calavera/tmp/`. The owner made these decisions on #1588 on 2026-12-19 and 2026-12-20; this ADR records them and derives the rest. This ADR sets the direction; each removal and each breaking change to a public surface still gets its own ADR and pull request (Decision 10).

## Context

The owner observed on 2026-12-19 that Calavera supports more lifecycle paths than its purpose needs, and that this is part of why the code has grown hard to follow. The research on #1588 found two kinds of gaps between the intended model and the code:

- **A path that was never built.** No option installs tooling without leaving Calavera's records. The nearest path is `apply` followed by `eject`, which takes two runs and two approvals.
- **Paths that were built the other way.** `eject` was designed so that a project can be managed again: it leaves a marker so the doctors can name the project's phase, `apply` removes that marker because "apply manages this project again," and `eject --yes` deliberately leaves records behind so that `apply` and the `artifacts` commands can still run.

The owner first set managed as the default with a `--not-managed` opt-out. Calavera cannot tell a new project from an existing one, because a freshly scaffolded folder and a year-old repository look alike to it, so the owner then made not managed the default and management an explicit opt-in, which is clear and predictable, and finally limited that opt-in to `--new`, the one command that knows the project is new. This ADR turns that model into decisions.

## What exists today

### `eject` (ADR-0017)

- **What it removes.** Decision 2 lists the footprint: the recipe, `.calavera/state.json`, `.calavera/artifacts.lock.json`, `.calavera/packages/`, `.calavera/cache/` and its `artifact-cache` block in `.gitignore`, the bootstrap guidance, the MCP setup notes and registration, a `.coderabbit.yaml` that Calavera created, and the base skill in `.agents/skills/calavera`.
- **What it keeps and reports.** Decision 2 keeps an edited whole-file `AGENTS.md`, an edited marked section in an existing `AGENTS.md`, and an edited `calavera` MCP entry, and reports each of them. The owner chose on 2026-11-17 not to delete an edited whole-file `AGENTS.md`, because the file has no section markers and deleting it would delete the person's own guidance (ADR-0017, Alternatives considered). Amendment 6 makes an MCP entry Calavera's only when it launches a version published on npm, so an entry pinned to any other version is a local edit.
- **What it keeps unchanged.** Decision 3 keeps every integration block in `.gitignore` and every wiring block in `.vite-hooks/`, with their `# calavera:<id>:start` and `# calavera:<id>:end` marker lines (`markers` in `packages/cli/src/utils/marked-block.js`), by an owner decision of 2026-11-17.
- **What `--yes` removes.** Decision 5 limits `--yes` to items that match Calavera's records exactly. Anything edited, or anything no record covers, such as the recipe and every package folder, waits for an interactive approval. Amendments 1 and 2 add more such content and more records that `--yes` keeps while that content remains. ADR-0017's Consequences say that while the recipe and the lock remain, "`apply` and the `artifacts` commands can still run against them."
- **The marker.** Amendment 5 writes an `ejected` block into `.gitignore` so that ADR-0020 can give an ejected project its own phase. `apply` removes a complete block, with the reason "apply manages this project again" (the `planGitignoreBlocks` call in `apply` in `packages/cli/src/index.js`, and the `EJECTED_BLOCK` branch in `packages/cli/src/apply-summary.js`). ADR-0017's Consequences say that running `--init` and `apply` again "would start management over."
- **Workspaces.** Decision 8 has `eject` work in the folder it runs in and report a footprint it finds in another folder of the workspace. An integration that applies in each member and not at the root is applied from each member folder (the `workspace-root` stop in `packages/cli/src/index.js`).

### The agent guidance

The bootstrap (`--init`, which `--new` also runs) writes the agent guidance in one of three ways (`packages/cli/src/agent-bootstrap-files.js` and `handleExistingAgentBootstrapGuidance` in `packages/cli/src/index.js`):

- **A whole `AGENTS.md`** when none exists, with the marker `<!-- calavera-agent-bootstrap -->` on its first line and no end marker.
- **A marked section** appended to an existing `AGENTS.md` between `<!-- calavera-agent-bootstrap:start -->` and `<!-- calavera-agent-bootstrap:end -->`, when the person picks "Append guidance."
- **`AGENTS.calavera.md`** beside an unchanged `AGENTS.md`, when the person picks "Fallback only," which waits for the person to merge it by hand.

The whole-file case is why an edited `AGENTS.md` causes trouble at `eject`: nothing separates the person's lines from Calavera's.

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

Not managed is the default. A project is managed only when Calavera creates it with `--managed --new` (owner decision, 2026-12-20). `--new` runs `vp create`, so it is the one case where Calavera knows the project is new; every other run, from the CLI, the Model Context Protocol (MCP) tools, or a command the Composer or WebMCP gave the person, goes into a folder Calavera cannot tell apart from a year-old repository. How the recipe is put together does not change this: a recipe from the Composer download, the MCP tools, WebMCP, or the CLI can be given to `--managed --new` with `--config`.

| Way to use Calavera                                              | Not managed (the default)                                  | Managed                                                                |
| ---------------------------------------------------------------- | ---------------------------------------------------------- | ---------------------------------------------------------------------- |
| Start a new project with `--new`                                 | The apply that follows installs the tooling and steps away | With `--managed`, Calavera keeps its footprint and manages the project |
| Add a recipe, or one tool, to a project Calavera does not manage | Calavera installs the tooling and steps away               | Not possible                                                           |
| Add to a project Calavera manages                                | Not possible                                               | Every run is managed (Decision 4)                                      |
| Run in any folder of a workspace that has a managed folder       | Not possible                                               | Every run is managed (Decision 4)                                      |
| Leave                                                            | Nothing to do                                              | `eject`, which is final (Decision 6)                                   |

Adding one or two tools to an existing project uses `apply`, not `--new`, so it is never managed (owner decision, 2026-12-20). This also closes the case the first version of this rule left open: a project that got Bombadil from a not-managed run cannot later have fast-check added as a managed addition, because no command can opt that project in.

Calavera manages only what it records, and a not-managed run leaves no record, so the tooling it installed is the person's, like any other file in the project.

Calavera never adopts tooling it did not record. No Calavera command brings a project that was ejected or set up without management back under it. The one exception is a person's own doing: a managed project added to a workspace by hand makes the whole workspace managed (Decision 4). A person who wants Calavera to manage again starts a new project with `--managed --new` and moves their work into it.

### 2. A run that is not managed writes only what the adopted tooling needs

**What a run does.** A not-managed run installs and configures everything the recipe selects, exactly as a managed run does, with one exception below, and then removes the footprint, in the same run and under the same approval. The footprint is eject's list (ADR-0017, Decision 2, as Decision 6 changes it), and the run removes it with eject's removal code, so the two never disagree about what Calavera leaves behind. When the run finishes, the project holds no recipe at the `--config` path, nothing of Calavera's under `.calavera/`, no base skill, no `CALAVERA.md` and no reference to it in `AGENTS.md` (Decision 7), no MCP setup notes, no `calavera` MCP entry that is Calavera's, and no `calavera:<id>` marker lines (Decision 8). A recipe given with `--config` from outside the project is read and left where it is, and is not copied into the project. The `.calavera/` folder itself goes when nothing is left in it; a file the person put there stays, and so does the folder, as with `eject` today (`removeIfEmpty` in `packages/cli/src/eject.js`). Apply holds its transaction lock, `.calavera/artifact-transaction.lock`, while it runs, so the run removes the empty folder after it releases the lock. Keeping the tooling up to date and configuring it further is the person's job from then on.

**A recipe that selects `skill-calavera`.** This artifact is the base skill, which teaches an agent to drive Calavera, and it installs to the same `.agents/skills/calavera` that the footprint lists. ADR-0017, Decision 2, already makes it footprint whatever the recipe selects (owner decision of 2026-11-17). A not-managed run therefore does not install it. The dry run and the summary name it as skipped, with the reason that it serves only a project Calavera manages, so the person never sees it installed and then silently removed.

**The setup files of an MCP-driven run.** The agent needs the MCP registration and the bootstrap guidance while it composes the recipe, so they exist before the apply. They are part of the footprint, so the cleanup at the end of the run removes them when the tooling is installed and the setup is complete (owner decision, 2026-12-20). The dry run lists these removals with the rest of the plan, so the person approves them before anything happens. Many harnesses will also ask the person to approve the tool call, because it deletes files. The MCP server that `apply_recipe` runs in removes its own registration, and the running session keeps the server until the harness reloads.

**The dry run and the approval.** A not-managed dry run lists every install and write, as today, and then every removal of the cleanup, with edited files marked. A removal of something that was in the project before the run, such as a recipe the person downloaded or the bootstrap's files, needs the person's approval of that list, as every deletion Calavera makes does. The apply plan carries that approval (Decision 3). Removing what the same run wrote needs none, because it was never the person's.

**When the run fails.**

- **The install fails.** Apply writes the state before it installs the dependencies, so a failed install leaves a state behind. A not-managed run records in the state that it is not managed before its first other write, so the folder stays not managed (Decision 4). A new dry run and apply finish the install and then the cleanup; the new dry run is needed because the failed run changed files that the first plan lists. A run that fails before it records the files it wrote leaves files that no record covers, and Decision 5 then stops the retry; `--force` goes past them.
- **The cleanup fails partway.** Each removal is independent, so a failed removal does not stop the others, except that the last record stays (Decision 6). It still says that the folder is not managed, and it lets the next run find what is left. Apply reports what it installed, what it removed, what it could not remove and why, and the remedy, which is to run `eject`. The tooling stays installed, because the install had already succeeded.

### 3. Where the choice is made

- **CLI.** `--managed` is an option of `--new` only, and it comes before `--new`, because every token after `--new` goes to `vp create` (ADR-0010; `calaveraArgs` in `packages/cli/src/index.js`). A `--managed` after `--new` would otherwise create a project that is silently not managed and can never become managed, so Calavera refuses it before it runs anything and prints the command in the right order. A `--managed` after a `--` still goes to the template. `--managed --new` runs `vp create` and the bootstrap as today, and the bootstrap records in the new project's state (`.calavera/state.json`) that the project is managed, so the first `apply` there keeps the footprint. The implementation (Decision 10, item 6) names the field. `--new` without `--managed` runs the same steps and records nothing, so the apply that follows is not managed and removes what the bootstrap wrote. `apply` and `init --apply` have no `--managed` option: they are managed exactly when the folder is (Decision 4). `update` and the `artifacts` commands that write (`install`, `update`, and `migrate`) run only in a folder Calavera manages, because they keep a recipe, a state, or a lock that only a managed project has; elsewhere they stop before writing and say that management starts only with `--managed --new`.
- **MCP.** No MCP tool gains an input, because the MCP tools apply into an existing folder and never create a project. `dry_run_apply` and `apply_recipe` are managed exactly when the folder is, and `inspect_project` and `dry_run_apply` report which it is, so the agent can tell the person before they approve. A recipe that `writeConfig` writes into the project in a not-managed run is part of the footprint, so the cleanup removes it and the dry run lists that removal. Changing what an apply does in a folder Calavera does not manage is a breaking change for every MCP client, so it gets its own ADR (Decision 10).
- **Composer and WebMCP.** The Composer page offers a managed start as a `--managed --config <recipe> --new` command beside its apply command. No WebMCP tool changes, because none of them applies a recipe or returns a command; an agent in the browser gives the person the command to run.
- **The apply plan.** The plan carries the person's approval from the dry run to the apply, so it must cover everything the person approved that cannot be undone.
  - **When it is written.** Today a dry run writes a plan only when the recipe selects an artifact, because without one there was nothing for the plan to protect (owner decision of 2026-12-01, ADR-0024, Decision 2). A cleanup and `--force` add something to protect. A dry run therefore also writes a plan when the apply has a guarded item. A guarded item is something already in the project that only `--force` lets apply overwrite, or that the cleanup of a not-managed run would remove. The plan and its folder are not guarded, and neither is a recorded, unedited file that a managed apply updates. A dry run of a recipe without artifacts that has no guarded item writes no plan, as today, but deletes an earlier one, because a plan from an earlier dry run would otherwise keep stopping an apply the person has just reviewed.
  - **What it adds.** The plan records whether the run is managed, whether it uses `--force`, and the path and a digest of the contents of each guarded item.
  - **What apply checks.** Apply stops before it writes anything, and asks for a new dry run, when the mode or `--force` differs, when it has a guarded item the plan does not list, or when a listed item's contents changed. This check covers a recipe without artifacts too, which ADR-0024, Decision 3, exempts today. A file that appears between the dry run and the apply is therefore never overwritten unseen.
  - **An apply without a plan.** A person can still run `apply` without a dry run. When that apply has a guarded item, it shows the list and asks. Where it cannot ask, with `--json` or no terminal, it stops unless `--yes` is given, as `eject` does, and `apply_recipe` stops and asks for `dry_run_apply` first. An apply with no guarded item asks nothing new. `init --apply` writes and reads no plan, as today (ADR-0024, Decision 2); it runs the dry run and the apply in one process and carries the same list in memory.

### 4. No mix

**A folder Calavera manages stays managed.** A folder whose state records a mode has that mode: managed, which `--managed --new` records, or not managed, which a not-managed run records while it works (Decision 2). A folder whose state records no mode, or that has no state, is managed when its state records a profile, which only an apply writes, or when its lock holds an entry. That second rule covers projects that earlier releases manage today, so they stay managed after the upgrade. Every managed run records the managed mode, so a folder that still says it is not managed, for example after a failed cleanup, cannot keep saying so once its workspace is managed. Every apply there is managed until `eject`. No Calavera command therefore leaves tooling in a managed project without recording it. Any other folder is not managed, whatever phase its setup is in. A `pending-transaction` folder is recovered first, as every apply does today.

**A workspace is one project.** The owner ruled that a workspace never mixes managed and unmanaged folders (owner decision, 2026-12-20). A workspace is managed when any of its folders is managed, and every run in any of its folders is then managed. No Calavera command gives a workspace that is not managed a managed folder (see below). A person can still add one by hand, for example by moving a managed project in. The workspace is then managed, and the dry run names the folder that makes it so. Today's workspaces already work this way where they are managed: an integration that applies in each member, and not at the root, is applied from each member folder, so a managed workspace can have records in its members and none at its root. Such a workspace stays managed and needs no change, and its root does not need tooling of its own for its members to be managed.

- **Finding the workspace.** A run walks up from its folder to the nearest folder that `isWorkspaceRoot` in `packages/cli/src/index.js` recognizes, and stops at the root of the Git repository, so a nested repository is a project of its own. When that root is itself a member of a workspace above it, the run continues up to that workspace's root, so nested workspaces are one project and every folder in them finds the same root. It then reads the records of that root and of each member that `workspaceMemberManifests` finds, and does the same for each member that is itself a workspace root. Neither search leaves the Git repository of the folder the run started in: a member with its own `.git`, such as a submodule, is skipped. A folder in no workspace is a project of its own, and so is a folder below a workspace root that is neither the root nor a member it lists.
- **A new project inside a workspace.** When `--new` scaffolds a project inside a workspace, the new project takes the workspace's mode: it is managed when the workspace is, with or without `--managed`. `--managed --new` inside a workspace Calavera does not manage stops after `vp create` and before the bootstrap, keeps the scaffold, and says that the workspace is not managed, because a managed member would mix the workspace.

The phase of ADR-0020 still belongs to the folder it is read in; only the choice of mode reads the whole workspace.

**A workspace leaves as one project.** `eject`, run in any folder of a workspace, lists and removes the footprint of every folder in it, grouped by folder, under one approval. Ejecting one member alone would break two rules at once: the workspace would hold a folder Calavera left beside folders it manages, and the next apply in the ejected member would be managed again, so `eject` would not be final. This replaces, with the owner's confirmation on 2026-12-23, the owner decision of 2026-11-17 that ADR-0017, Decision 8, records, under which `eject` removed only the footprint of the folder it ran in and named the others. The workspace is found as above, and a footprint outside it, such as in a nested repository, is still reported and not removed. When a removal fails in one folder, that folder keeps its last record (Decision 6), and running `eject` again from any folder of the workspace finishes the removal.

The cleanup of a not-managed run stays in the folder it runs in. It reports a footprint elsewhere in the workspace, such as the bootstrap's files at the root, with `eject` as the remedy.

### 5. Calavera never takes over files it did not record, and `--force` overwrites them

An apply that plans to write a file or an AI artifact that exists, differs from the planned contents, and has no record keeps stopping, as it does today. This is the safeguard for a project that was ejected, set up without management, or set up by hand: Calavera does not adopt the person's files. A file whose contents, or whose JSON values, already equal the planned ones is accepted, as today, because there is nothing to overwrite.

A new option, `--force`, lets apply overwrite every such file and artifact. `--force` replaces `--reown-managed-file`, `--reown-managed-files`, `--reown-package-script`, and `--reown-package-scripts` (owner decision, 2026-12-20). With `--force`, apply:

- overwrites an existing managed file or AI artifact that has no record (today, `assertSafeManagedFileWrite` and `assertSafeAiWrite` stop with no way past);
- overwrites a recorded managed file or AI artifact that the person edited, which `--reown-managed-file` does today for managed files;
- replaces each project-owned script under a name Calavera generates, which `--reown-package-script` does today.

`--force` does not change how apply treats marked blocks in `.gitignore`, `.vite-hooks/`, or other files Calavera shares with the person: an edited block still stops apply with the remedy to move the person's lines out of it (ADR-0016, Decision 2, for `.gitignore` blocks; ADR-0015, Decision 5, for wiring blocks). Without `--force`, a recorded file the person edited still stops apply, and a project-owned script still stays the person's (ADR-0025). The MCP tools `inspect_project`, `dry_run_apply`, and `apply_recipe` take one boolean input, `force`, in place of `reownManagedFiles` and `reownPackageScripts`.

`--force` is one choice for the whole apply, not one per path. The person loses the per-file choice that `--reown-managed-file` gave. In exchange, there is one way to say "overwrite," and it is the same in a not-managed run and in a managed project. The dry run with `--force` lists every file, artifact, and script it would overwrite, with the person's contents or value and Calavera's, so the person sees exactly what the approval covers. The plan records `--force` and each overwrite with a digest of the contents the person saw, so apply never overwrites a file, or a version of a file, that the dry run did not show (Decision 3).

### 6. `eject` is final

`eject` lists Calavera's whole footprint in its dry run, and approving that list removes all of it, interactively or with `--yes`, whether or not an item was edited (owner decision, 2026-12-20). After `eject`, nothing remains that lets `apply` or the `artifacts` commands resume, and no Calavera command brings the project back under management (Decision 1).

The footprint is Calavera's own files and text. Applying the owner's two rules of 2026-12-20, "edited or not" and "in a file shared with the person, only Calavera's text goes":

| Item                                                                                                                                                                             | Today                                                                           | After this ADR                                                                                      |
| -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| The recipe, the state, the lock, the package folders, the cache, the setup notes, `CALAVERA.md`, `AGENTS.calavera.md`, a `.coderabbit.yaml` Calavera created, and the base skill | Removed when they match Calavera's records; otherwise interactive approval only | Removed after approval, edited or not, with or without `--yes`                                      |
| Calavera's marked section in `AGENTS.md`, which after Decision 7 holds only the reference to `CALAVERA.md`                                                                       | Removed when unedited; kept and reported when edited                            | Removed after approval, edited or not; the rest of the file stays, and a file left empty is removed |
| The `calavera:<id>` marker lines around an integration or wiring block that stays                                                                                                | Kept                                                                            | Removed after approval; the lines between them stay (Decision 8)                                    |
| An `AGENTS.md` an earlier release created whole, which the person edited                                                                                                         | Kept and reported                                                               | Unchanged: nothing separates the person's guidance from Calavera's, so it stays and is reported     |
| Guidance that holds only Calavera's marker, such as a hand merge                                                                                                                 | Kept and reported                                                               | Unchanged: the person merged the text, so it is theirs                                              |
| A `calavera` MCP entry that is Calavera's under Amendment 6                                                                                                                      | Removed                                                                         | Unchanged: removed; the rest of the harness file stays                                              |
| An MCP entry pinned to a version Calavera never published                                                                                                                        | Kept and reported                                                               | Unchanged: it is the person's entry (Amendment 6), not footprint                                    |

This removes:

- the rule that `--yes` removes only items that match Calavera's records, and the content `--yes` leaves for an interactive run: the recipe, the package folders, a base skill that holds a symbolic link or an empty folder, and a linked cache (ADR-0017, Decision 5 and Amendments 1 and 2);
- the rules for which records `--yes` keeps while that content remains, including the state and the lock;
- the keep-and-report outcome for an edited marked section in `AGENTS.md`;
- the rule that kept blocks keep their markers (ADR-0017, Decision 3).

These rules stay:

- **The list is the consent.** `eject` deletes nothing until the person approves a list that names every deletion and edit. The list still marks an item as edited when a record shows the edit, so the person knows what they approve. The mark no longer changes what is removed.
- **A run that cannot ask needs `--yes`.** With `--json` or no terminal, `eject` refuses without `--yes`, writes nothing, and prints the list.
- **In a file shared with the person, only Calavera's text goes.** In an MCP harness file, `eject` removes only Calavera's `calavera` entry; in `.gitignore`, only Calavera's own blocks and the markers of the blocks that stay; in `AGENTS.md`, only Calavera's section.
- **Links are removed, never followed.** Where a footprint path is a symbolic link, `eject` removes the link and never the content it leads to.
- **The approval covers what was shown.** `eject` reads each item's check again before it removes anything, and removes nothing when an item changed since the list (`executeEject` in `packages/cli/src/eject.js`), so it never removes what the approved list did not show. Today that check reads the text of the guidance and the other shared files, but for the recipe, the state, the lock, and the apply plan it reads only the kind of entry and where it leads (`currentlySeen` and `entryIdentity`), so an edit made while the list is on screen goes unnoticed. Because edited items now go too, item 4 of Decision 10 makes the check read the text of those files as well. For a package folder, the check reads only the payload, or only the kind of entry when no lock entry names the folder. Because `--yes` now removes these folders too, item 4 makes the check cover the whole folder: the hash of every file that `packageCopyHash` in `packages/cli/src/package-copies.js` computes, and each symbolic link with its target. The list still says that edits made before it cannot be detected, because no record covers the whole folder; the check catches a change made after it. The cache keeps the check of the kind of entry, because it holds only copies that Calavera can fetch again. `.calavera/.staging/` and `.calavera/.transactions` are different. The first can hold leftovers of an earlier release that differ from the lock (`packages/cli/src/staging-leftovers.js`). The second can hold more: after a commit that failed partway, it can hold the only backup of a file of the person's (`JOURNAL_REFUSAL_REMEDY` in `packages/cli/src/artifact-lifecycle.js`). Item 4 therefore checks the contents of both, and the list says that `.calavera/.transactions` may hold backups. In a not-managed run, a file the run itself wrote is compared with the text the run wrote.
- **What `eject` reports.** Scripts that run Calavera and a development dependency on Calavera are reported, not changed (ADR-0017, Decision 4). A footprint outside the workspace is reported too (Decision 4 of this ADR).

**The marker goes.** `eject` no longer writes the `ejected` block. ADR-0020's `ejected` phase is removed: a project with no recipe, no state, and no lock entry reads as `unmanaged`, with or without an old marker. `apply` no longer removes the block. A block that an earlier release wrote stays in the person's `.gitignore` as inert text, which the person can delete; Calavera no longer reads or writes it.

**The last record stays when a removal fails.** `eject` deletes `.calavera/state.json` last, or the lock when there is no state, or the recipe when there is neither. Today `dependsOn` in `packages/cli/src/eject.js` keeps the state or the lock after some failed removals. After any other, such as a guidance file, the last record stays only because the `ejected` block was not written (`lastRecordOf` and `EJECTED_STEP`), so removing the block would also remove that protection. In its place, the last record stays whenever any other removal failed or was skipped, whatever the item. A run that stops partway therefore always leaves a record, and the next run plans the rest. The same rule holds for the cleanup of a not-managed run.

### 7. The guidance lives in `CALAVERA.md`, and `AGENTS.md` points to it

The bootstrap writes its guidance into `CALAVERA.md`, a whole file of Calavera's own at the project root, and adds to `AGENTS.md` only a marked section that points to it (owner decision, 2026-12-20):

```md
<!-- calavera-agent-bootstrap:start -->

When you work with Calavera, read @CALAVERA.md.

<!-- calavera-agent-bootstrap:end -->
```

When `AGENTS.md` does not exist, the bootstrap creates it with only that section. The final wording is settled in item 5 of Decision 10; the shape is a marked section and a single reference.

- **Why the reference works for every agent.** The AGENTS.md format is plain Markdown with no import syntax (https://agents.md/), so an agent that reads `AGENTS.md` sees the sentence and reads the file it names. Claude Code, which reads `AGENTS.md` when the project has no `CLAUDE.md`, expands `@path` imports inside it (https://code.claude.com/docs/en/memory), so it loads `CALAVERA.md` directly. Claude Code does not read `AGENTS.md` in a project that has a `CLAUDE.md`, unless that file imports it, so in such a project it does not see the reference. The guidance written today has the same limit, and this decision does not change it.
- **Why it makes cleanup easy.** Everything Calavera writes about itself is either a file that is wholly Calavera's or a section between markers. `eject` and a not-managed run remove `CALAVERA.md`, edited or not, and remove the section from `AGENTS.md`, including any lines the person added inside it. They remove `AGENTS.md` itself only when Calavera created it, as the state records or as the same not-managed run did, and nothing but blank lines is left. The person's lines outside the section are never touched, so no edit leaves Calavera's text and the person's text mixed without a boundary.
- **What goes.** The whole-file `AGENTS.md`, `AGENTS.calavera.md`, the "Append guidance" or "Fallback only" prompt, and the `--agents-md <mode>` option that answers it without a prompt go, because the reference section serves every case they served. The update path that replaces earlier guidance text (`packages/cli/src/utils/earlier-guidance.js`) moves an unedited whole-file `AGENTS.md`, an unedited section, or an unedited `AGENTS.calavera.md` written by an earlier release to the new shape. An edited one stays, and `eject` keeps an edited whole-file `AGENTS.md` and reports it, as the table in Decision 6 shows, because only an earlier release can have written one.

### 8. The markers around blocks that stay are removed on leaving

While Calavera manages a project, the `calavera:<id>` marker lines around integration blocks in `.gitignore` and wiring blocks in `.vite-hooks/` stay, because apply uses them to find, update, and protect its blocks (ADR-0015, Decision 5; ADR-0016). When Calavera leaves, through `eject` or at the end of a not-managed run, it removes each start and end marker line of a block that stays and keeps every line between them, so the tooling keeps working and no Calavera text remains. The marker lines are Calavera's own text, so this follows "in a file shared with the person, only Calavera's text goes," and it reverses the owner decision of 2026-11-17 that ADR-0017, Decision 3, records.

- **What it removes.** Only a line that is exactly a marker of a block Calavera found (`findBlock` and `markers` in `packages/cli/src/utils/marked-block.js`). A marker line the person changed, or a block with a missing marker, is not a block Calavera can bound, so it stays and is reported, as `findBlock` already reports such a block.
- **A later run.** Without markers, a later run cannot recognize the lines an earlier run wrote. The `.gitignore` and hook planners therefore, in a managed or a not-managed run, do not add a line that the file already holds outside Calavera's blocks, so adding fast-check a week after Bombadil does not repeat Bombadil's lines, adding the same tool twice does not wire it twice, and a later not-managed run does not duplicate the lines of an earlier one. The dry run lists what it adds and what it skips because it is already there. When a later line of `.gitignore` negates the one that is there, such as `!bombadil/traces/` after `bombadil/traces/`, Git does not ignore the path. The run still adds nothing, because the negation is the person's choice and a new line at the end would override it, but the dry run and the summary name the negation instead of calling the path ignored. A line the person or an earlier version changed is not recognized: it stays as the person's, and the dry run shows the line Calavera adds beside it.

### 9. The apply plan lives in `.calavera/tmp/`

The apply plan moves from `.calavera/apply-plan.json` to `.calavera/tmp/apply-plan.json`, a temporary folder of Calavera's own inside the project, for managed and not-managed runs alike (owner decision, 2026-12-20). The folder exists to make the cleanup easy. Because it is inside the project, the dry run and the apply find it the same way, the operating system never clears it between them, and other users of the machine cannot write to it.

- **The dry run still writes the plan.** The folder changes where the plan goes, not whether a dry run writes it. The checks of ADR-0024 stay, and Decision 3 widens them: the plan's contents, the stops when the recipe or the lock changed, the exclusive creation of the temporary file and the rename inside a real folder, and the refusal of a linked `.calavera` (#1258). The same refusal covers a linked `.calavera/tmp`. Decision 3 sets what the plan gains and when a dry run writes it.
- **The folder keeps itself out of Git.** When Calavera creates `.calavera/tmp/`, it writes `.calavera/tmp/.gitignore` with the single line `*`, so Git ignores the folder and everything in it, as pytest and Ruff do for their cache folders. Calavera therefore writes no line into the project's `.gitignore` for the plan, and a dry run that is never applied leaves nothing that shows in `git status`. A dry run that writes a plan therefore writes two files, the plan and the folder's `.gitignore`, where ADR-0024 allowed one. The plan's two lines leave the `artifact-cache` block, and apply rewrites the recorded block without them, as it rewrites any recorded block whose declared lines changed (ADR-0016).
- **Who removes it.** Apply removes the plan after the artifact transaction commits, as today, and then removes `.calavera/tmp/` when nothing but its `.gitignore` is left in it. A new dry run replaces the plan. `clean` and `eject` remove the folder. A not-managed run removes it with the rest of the footprint.
- **A plan at the old path.** Apply, `clean`, and `eject` delete a leftover `.calavera/apply-plan.json` and its temporary files, and the dry run lists that deletion. No code reads them, so this is cleanup of Calavera's own files, not a second plan location.
- **What stays out of the folder.** The artifact transaction's staging and journal stay in `.calavera/.transactions`, because a commit that fails partway leaves them there for recovery, and a cleanup of `.calavera/tmp/` must never remove what a recovery needs. The artifact cache stays in `.calavera/cache/`, because a managed project keeps it between runs. `.calavera/.staging/` keeps its role for leftovers of releases before #988 (ADR-0017, Amendment 4). `eject`'s own use of `.calavera/.staging/` for the package folders it removes moves into `.calavera/tmp/`, so the folder is the one place for Calavera's transient files outside a transaction.

### 10. The implementation

Each item below is one issue and one pull request. Each removal follows the removal rule in AGENTS.md, as the owner's answers on #1588 recorded, and each breaking change to a public surface follows ADR-0018, Decision 6, so those items get their own ADR, which cites this one for the direction and records the specific change, its changeset, and its release note. Each pull request also adds a dated note to each earlier ADR it changes, as ADR-0024 did to ADR-0018, and updates the README, `docs/architecture/versioned-artifacts.md`, and the other documents that describe the behavior it changes.

| Item                                                                       | What it changes                                                                                                                        | Own ADR                                                                                    | Notes added to                                   |
| -------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| 1. Move the apply plan to `.calavera/tmp/` (Decision 9)                    | Plan path, `.gitignore` lines, `eject`'s transient folder                                                                              | No; this ADR records it (Decision 9), and it removes no option and changes no tool's shape | ADR-0016, ADR-0017, ADR-0024                     |
| 2. Replace the four reown options with `--force` (Decision 5)              | CLI options, MCP inputs of three tools                                                                                                 | Yes: a removal, and a breaking change to three MCP tools                                   | ADR-0018, ADR-0024, ADR-0025                     |
| 3. Remove the `ejected` marker and phase (Decision 6)                      | `eject` and its last record, `apply`, `phaseFromRecords`, the phase that `artifact_status` returns                                     | Yes: a removal, and a narrowed output field                                                | ADR-0017, ADR-0020                               |
| 4. Make `eject` final, markers included (Decisions 6 and 8)                | `eject --yes`, the keep-and-report rules, the markers of kept blocks, the change check, `eject` across a workspace                     | Yes: a removal                                                                             | ADR-0015, ADR-0016, ADR-0017                     |
| 5. Move the guidance into `CALAVERA.md` (Decision 7)                       | The bootstrap, its prompt and `--agents-md`, `AGENTS.calavera.md`, the update of earlier guidance, `eject`                             | Yes: a removal                                                                             | ADR-0010, ADR-0017                               |
| 6. Make not managed the default, with `--managed --new` (Decisions 1 to 4) | `--new`, `apply`, `init --apply`, `update`, the `artifacts` commands, `inspect_project`, `dry_run_apply`, `apply_recipe`, the Composer | Yes: a breaking change to the CLI's default and to two MCP tools, and a removed path       | ADR-0010, ADR-0017, ADR-0018, ADR-0020, ADR-0024 |

Item 2 adds the overwrites to the plan and item 6 adds the mode and the removals (Decision 3). Item 3 replaces the protection of the last record in the same pull request that removes the `ejected` block, so no release lacks it. Items 1, 2, 3, and 5 are independent of each other. Item 4 is simpler after item 3. Item 6 depends on items 1, 2, 4, and 5, because it reuses the plan's folder, `--force` for its retry remedy, eject's removal, and the guidance's shape. Item 6 is a major version bump.

## How C8 holds

- **Only the CLI writes into projects.** The not-managed cleanup, `--force`, and the final `eject` all run in the CLI or in the MCP server that calls the same application core (ADR-0018).
- **`dry_run_apply` is the approval boundary.** The not-managed dry run lists every removal of the cleanup, and the dry run with `--force` lists every overwrite with both contents. Whenever an apply has a guarded item, the dry run writes a plan that lists each one with a digest of its contents, and apply stops when the mode, `--force`, an item, or its contents differ (Decision 3). Without a plan, such an apply asks first, or stops where it cannot ask. A recipe without artifacts or guarded items gets no plan, as today. `eject` removes only what its approved list named, and removes nothing when an item changed after the list (Decision 6).
- **Local edits are preserved.** Without `--force`, apply still stops on a file or artifact it did not record and on a recorded one the person edited, and it still keeps a project-owned script. `--force`, like the reown options it replaces, is the person's explicit consent, given after a dry run that shows each overwrite; it is broader, because one choice covers every overwrite in the run. This invariant is narrowed on purpose, by owner decision 9: `eject` and a not-managed run delete Calavera's own files and sections edited or not, so lines the person typed inside `CALAVERA.md`, inside Calavera's section of `AGENTS.md`, or inside a block of Calavera's own such as `artifact-cache` are deleted with them. The narrowing stops at Calavera's own text: lines outside Calavera's files, sections, and blocks are never touched, the lines between the markers of a block that stays are kept, an edited whole-file `AGENTS.md` from an earlier release is kept, and every MCP entry that is the person's is kept. Interactively, the list marks each edited item before the person approves it; with `--yes`, no person sees the marks, which the person who writes `--yes` accepts.
- **Artifacts are not written to `package.json`.** Unchanged. `eject` still writes nothing to `package.json`.
- **Conflicts surface as a hard stop or a migration decision.** An unrecorded file stops apply until the person chooses `--force`; a plan made for the other choice stops apply. A run in a managed project or workspace is always managed, because `apply` and the MCP tools take no option that could say otherwise, so no run can add unmanaged tooling to it.

**The tests that change.** AGENTS.md forbids changing a safety test to make a change pass, so these changes take effect only when the owner accepts this ADR:

- Item 1: `assertOnlyApplyPlanWritten` in `packages/cli/scripts/project-snapshot.mjs` allows the plan at its new path and the folder's `.gitignore`, and asserts both contents. The `dry_run_apply` description in `packages/cli/src/recipe.js` names the new path.
- Items 2 and 6: the tests that assert a dry run of a recipe without artifacts writes nothing stay for a dry run without a guarded item (Decision 3). New cases assert that a dry run with one writes only the plan and the folder's `.gitignore`.
- Item 2: the C8 test "apply can re-own approved managed file drift before writing recipe updates" in `packages/cli/scripts/check-config-schema.test.mjs` passes `--force` instead of `--reown-managed-file`, which also settles #1260. The tests in `packages/cli/scripts/reown-managed-file-wording.test.mjs`, `packages/cli/scripts/package-script-ownership.test.mjs`, and the ADR-0025 cases in `packages/cli/scripts/dry-run-unchanged.test.mjs` change the same way. The property they guard, that the person's edit is replaced only with the person's explicit consent, does not change.
- Item 4: the `eject` tests that assert `--yes` leaves edited or unchecked items, the test that an edited marked section in `AGENTS.md` is kept, and the tests that kept blocks keep their markers change, because Decisions 6 and 8 reverse those rules on the owner's decision. The tests that `eject` removes only the footprint of its own folder and names the others change as well, because Decision 4 makes a workspace leave as one project. The test that an edited whole-file `AGENTS.md` is kept and reported, even after approval, does not change.
- Item 6: every C8 test that runs `apply` and expects Calavera's records afterward starts from a project whose state records the managed choice, as `--managed --new` writes it. The property each guards does not change; only the way the test sets up a managed project does.

## Litmus test

Vite+ has no equivalent of any part of this decision. Each change removes or narrows a path in Calavera's own lifecycle, so Calavera fights nothing Vite+ does.

## Consequences

**Fewer paths.** The marker block, its phase, its write order, `apply`'s special case for it, the rules for what `eject --yes` keeps, the four reown options, the three ways of writing guidance, and the `artifacts` commands in a folder Calavera does not manage all go. One footprint list serves `eject` and a not-managed run, so a new kind of file Calavera writes into projects is added in one place.

**A breaking default.** From the release that ships item 6, `apply` in a folder Calavera does not manage leaves no footprint, and no option changes that; a person who wants a managed project starts it with `--managed --new`. A project Calavera already manages stays managed (Decision 4), so existing managed projects need no change. The release note says so.

**Leaving is final.** A person who ejects, or who set a project up without management, and later wants Calavera to manage it starts a new project with `--managed --new`. No Calavera command takes an existing project back under management.

**`--force` is coarse.** In a managed project with one edited file and one project-owned script, `--force` replaces both. A person who wants to keep one of them saves it first, or leaves `--force` off and resolves the stop by hand. The dry run shows both before anything is written.

**Edited items go on approval.** An `eject --yes` in continuous integration (CI) removes an edited recipe or base skill without a person seeing the list. The person who writes `--yes` into a script accepts that. Likewise, an `apply --force --yes` in a script overwrites without a person reading the dry run.

**More dry runs write a plan.** A dry run of a recipe without artifacts writes a plan when the apply has a guarded item (Decision 3), and the next apply stops when that item changed. The owner decided on 2026-12-01 to spare such recipes a hard stop that protected nothing; this one protects the person's files.

**A workspace cannot leave in parts.** A person who wants Calavera out of one member only ejects the whole workspace.

**Duplicates are checked by content after leaving.** A project Calavera left has no markers, so a later run recognizes its earlier lines only when they are unchanged. A line the person or an earlier version changed is not recognized and stays; in a hook script that runs every line, such a stale line keeps running, and the person removes it.

**A recipe given to `--new` is not kept by default.** `--config <recipe> --new` copies the recipe into the new project, and the apply that follows removes it unless the project was created with `--managed --new`. The release note says so.

**Old text can remain.** Projects ejected under an earlier release keep the `ejected` block in `.gitignore`; it ignores no path, and the doctors no longer read it. An edited whole-file `AGENTS.md` from an earlier release stays after `eject` and is reported.

## Owner decisions

The project owner decided on #1588 on 2026-12-19 and 2026-12-20:

1. A project is managed by Calavera or not, with no mix (Decisions 1 and 4).
2. A run that is not managed writes only what the adopted tooling needs, for a new project or an addition to an existing one; MCP and WebMCP carry no choice, because only `--managed --new` creates a managed project (Decisions 2 and 3).
3. `eject` is final and complete, and Calavera does not take a project that was ejected or set up without management back under management (Decisions 1 and 6).
4. Apply keeps refusing to overwrite files it has no record of, and `--force` overwrites them (Decision 5).
5. The cleanup of an MCP-driven not-managed run happens when the tooling is installed and the setup is complete (Decision 2).
6. `--force` replaces the reown options (Decision 5).
7. Calavera manages only what it records, so earlier not-managed installs stay the person's (Decision 1).
8. The apply plan lives in Calavera's own temporary folder inside the project, for managed and not-managed runs alike (Decision 9).
9. Approving `eject`'s list removes the whole footprint, edited or not, with or without `--yes`; in a file shared with the person, only Calavera's text goes (Decision 6).
10. Not managed is the default, and a project is managed only when Calavera creates it with `--managed --new`, because only `--new` knows the project is new. The owner first allowed `--managed` on any project and chose `--new` only later on 2026-12-20 (Decision 1).
11. Adding one or two tools to an existing project is not managed, and a workspace never mixes managed and unmanaged folders (Decisions 1 and 4).
12. The guidance moves into `CALAVERA.md`, and `AGENTS.md` holds only a reference to it (Decision 7).

This ADR derives the rest. These follow from the owner's points, the code, earlier decisions, or consistency, and the owner accepted them with this ADR on 2026-12-23. The owner confirmed 17 and 26 separately, because each replaces an earlier owner decision:

13. `--managed` is an option of `--new` only, given before it and refused after it; `apply`, `init --apply`, and the MCP tools take no such input and follow the folder's mode; the Composer offers a `--managed --new` command; `update` and the `artifacts` commands that write run only in a managed folder (Decision 3).
14. `--managed --new` records the choice in the new project's state before the first apply, a folder that earlier releases manage stays managed, and a project `--new` creates inside a workspace takes the workspace's mode (Decisions 3 and 4).
15. A managed folder stays managed, a folder without a recorded mode is managed when its state records a profile or its lock holds an entry, every other folder is not managed, a workspace is managed when any of its folders is, and the workspace is found by walking up to the nearest workspace root inside the Git repository, and on to a higher root there while the one found is a member of its workspace (Decision 4).
16. The not-managed cleanup reuses eject's footprint list and removal code, a not-managed run does not install a selected `skill-calavera` and says so, it records its mode before its other writes so that a failed run stays not managed, and the remedies for a failed install and a failed cleanup are those of Decision 2.
17. A dry run also writes a plan when the apply has a guarded item; the plan records the mode, `--force`, and each guarded item with a digest, and apply stops when one differs, or asks when there is no plan (Decision 3). This changes the owner decision of 2026-12-01 that a recipe without artifacts gets no plan and meets no new hard stop. The owner confirmed it on 2026-12-23.
18. `--force` is one choice for the whole apply, covers AI artifacts as well as managed files and scripts, leaves edited marked blocks as hard stops, and the MCP tools take one boolean `force` input (Decision 5).
19. Leaving removes the marker lines of the blocks that stay, keeps a changed marker and reports it, and a later run in either mode skips lines already present and names a negation that cancels one (Decision 8).
20. An edited whole-file `AGENTS.md` from an earlier release stays and is reported, because nothing separates the person's text from Calavera's in it (Decisions 6 and 7).
21. The `eject` list still marks edited items, and the rules for links, for re-reading before removal, for reporting, and for refusing without `--yes` when it cannot ask stay; the re-reading also covers the text of the recipe, the state, the lock, and the plan, and the whole of each package folder, of `.calavera/.staging/`, and of `.calavera/.transactions`, and the last record stays when any removal fails (Decision 6).
22. The `ejected` phase is removed, and an old block stays as inert text (Decision 6).
23. The temporary folder is `.calavera/tmp/`, it ignores itself with its own `.gitignore`, a leftover plan at the old path is deleted, `eject`'s transient use of `.calavera/.staging/` moves into it, and the transaction folder, the cache, and the handling of pre-#988 leftovers stay where they are (Decision 9).
24. The implementation items and which of them get their own ADR (Decision 10).
25. The test changes in "How C8 holds."
26. `eject` in any folder of a workspace removes the footprint of the whole workspace (Decision 4). This replaces the owner decision of 2026-11-17 in ADR-0017, Decision 8. The owner confirmed it on 2026-12-23.

## Alternatives considered

**Managed by default, with a `--not-managed` opt-out.** Not chosen (owner decision 10). It was the first model the owner set. Because Calavera cannot tell a new project from an existing one, managed by default would take over an existing project whenever the person forgot the flag, which is the case the owner wants never to happen.

**Detect a freshly scaffolded project and manage only that.** Not chosen. Any test, such as a `vp create` layout with no other commits, is a guess that can misjudge both ways, and a wrong guess either manages an existing project or refuses a new one.

**Let `--managed` work on any project.** Not chosen (owner decision 10). The owner chose it first on 2026-12-20 and then reversed it the same day. Calavera cannot tell an existing project from a new one, and a not-managed run leaves no record, so a `--managed` apply on a project that already held tooling from a not-managed run would manage the new tooling and not the old, which is the mix this ADR rules out. Its cost, which the owner accepted, is that a person who ran `vp create` themselves cannot opt that project in; they start with `--managed --config <recipe> --new` instead.

**Not managed as `apply` followed by `eject`.** Not chosen. It works today, but it takes two runs and two approvals, and `eject` keeps and reports items that a not-managed run must remove. Decision 2 reuses eject's removal inside one run under one approval instead.

**Keep per-path reown options beside `--force`.** Not chosen (owner decision 6). Two ways to say "overwrite" are one more path to keep consistent, which is what this ADR sets out to remove.

**Keep the whole-file `AGENTS.md` and delete it after approval, edited or not.** Not chosen. It would delete the person's own guidance whenever they had added to the file. Decision 7 removes the cause instead: Calavera never again writes its guidance where the person's text can mix with it.

**Keep the markers on blocks that stay.** Not chosen (derived decision 19). They would leave Calavera text in a project Calavera has left, which the owner ruled out, and a later not-managed run can avoid duplicates by content instead.

**Write blocks without markers in a not-managed run.** Not chosen. The run installs exactly as a managed run does and then removes the footprint with eject's code, so the two paths never diverge; writing different blocks for each would be a second way to write them.

**The operating system's temporary folder for the plan.** Not chosen (owner decision 8). The dry run and the apply would have to compute the same location from the project's path, the operating system or a sandboxed harness could clear or separate the folder between the two runs, and on Linux `/tmp` is shared with other users, who could plant a plan.

**Keep the plan lines in the project's `.gitignore`.** Not chosen. A not-managed project should not gain Calavera lines for a transient file, and the folder's own `.gitignore` keeps it out of Git in both kinds of project.

**Keep the `ejected` marker for the doctors.** Not chosen. Its purpose was a phase for a project that could be managed again. Under Decision 6 an ejected project is simply not managed, which `unmanaged` already says.

**Let a member of a workspace choose for itself.** Not chosen (owner decision 11). Integrations that apply only at the repository root, such as Git hooks, make the root's choice affect every member, so a member's own choice would produce the mix this ADR rules out.

**Let every folder of a workspace follow the root.** Not chosen. Integrations that apply in each member are applied from member folders, so a managed workspace today can have records only in its members. Following the root would strand such workspaces, and would make a root take on tooling it does not need before its members could be managed.

**Eject one member of a workspace.** Not chosen (derived decision 26). It would leave the mix that owner decision 11 rules out, and the ejected member would be managed again on its next apply.

**Install a selected `skill-calavera` in a not-managed run, or refuse the recipe.** Not chosen. Installing it would leave Calavera's own guidance in a project Calavera has left, and refusing would make a recipe that works in a managed project fail in any other for a file the person does not need there.

**One ADR for every implementation item.** Not chosen. The owner's answers on #1588 kept the removal rule of AGENTS.md, and ADR-0018, Decision 6, requires an ADR for each breaking change to a public tool.
