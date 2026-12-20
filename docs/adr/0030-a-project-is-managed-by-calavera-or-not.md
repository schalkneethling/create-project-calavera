# ADR-0030: A Project Is Managed by Calavera Only When Asked, and Leaving Is Final

- **Status:** Proposed (2026-12-20)
- **Date:** 2026-12-20
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1588
- **Code references:** Code is cited by file and symbol, not by line number.
- **Decides:** the ways a person can use Calavera, and the code paths that no longer fit. A project is either managed by Calavera or not, with no mix, not even across the folders of one workspace. Not managed is the default: `apply` installs the tooling a recipe selects and then removes everything Calavera needs only to manage it. A new `--managed` option on `apply`, and a matching input on the Model Context Protocol (MCP) apply tools, opts a project in. `eject` is final: approving its list removes all of Calavera's own files and text, including the markers around the blocks that stay, with or without `--yes`, and it leaves no marker of its own. Calavera never takes over files it did not record: an apply that meets such a file stops, and a new `--force` option, which replaces the four reown options, overwrites it. The agent guidance moves into a `CALAVERA.md` of Calavera's own, and `AGENTS.md` only points to it. The apply plan moves into a temporary folder of Calavera's own, `.calavera/tmp/`. The owner made these decisions on #1588 on 2026-12-19 and 2026-12-20; this ADR records them and derives the rest. This ADR sets the direction; each removal and each breaking change to a public surface still gets its own ADR and pull request (Decision 10).

## Context

The owner observed on 2026-12-19 that Calavera supports more lifecycle paths than its purpose needs, and that this is part of why the code has grown hard to follow. The research on #1588 found two kinds of gaps between the intended model and the code:

- **A path that was never built.** No option installs tooling without leaving Calavera's records. The nearest path is `apply` followed by `eject`, which takes two runs and two approvals.
- **Paths that were built the other way.** `eject` was designed so that a project can be managed again: it leaves a marker so the doctors can name the project's phase, `apply` removes that marker because "apply manages this project again," and `eject --yes` deliberately leaves records behind so that `apply` and the `artifacts` commands can still run.

The owner first set managed as the default with a `--not-managed` opt-out. Calavera cannot tell a new project from an existing one, because a freshly scaffolded folder and a year-old repository look alike to it, so the owner then made not managed the default and management an explicit opt-in, which is clear and predictable. This ADR turns that model into decisions.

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

Not managed is the default, and a person opts in with `--managed` (owner decision, 2026-12-20). How the recipe is put together does not change this: the Composer download, the MCP tools, WebMCP, and the CLI all end in a dry run and an apply.

| Way to use Calavera                                              | Not managed (the default)                      | Managed (`--managed`)                                        |
| ---------------------------------------------------------------- | ---------------------------------------------- | ------------------------------------------------------------ |
| Start a new project                                              | Calavera installs the tooling and steps away   | Calavera writes its footprint and keeps managing the project |
| Add a recipe, or one tool, to a project Calavera does not manage | Calavera installs the tooling and steps away   | Calavera manages the project from then on (see below)        |
| Add to a project Calavera manages                                | Managed, because the project is (Decision 4)   | Calavera manages the addition                                |
| Run in any folder of a workspace that has a managed folder       | Managed, because the workspace is (Decision 4) | Calavera manages the addition                                |
| Leave                                                            | Nothing to do                                  | `eject`, which is final (Decision 6)                         |

Adding one or two tools to an existing project is a not-managed run, and that is what the default gives (owner decision, 2026-12-20). Calavera cannot detect that a project is an existing one, so it does not refuse `--managed` there; the flag is the person's statement that they want Calavera to manage the project. What protects an existing project is Decision 5: a managed apply that would overwrite a file it has no record of stops, and only `--force` goes past it.

Calavera manages only what it records. A not-managed run leaves no record, so Calavera cannot see that a project already holds tooling it installed earlier. When a person installs Bombadil without `--managed` and later adds fast-check with `--managed`, Calavera manages fast-check and not Bombadil, which is the mix the owner wants never to happen. Calavera cannot prevent this case; see "Open questions."

Calavera never adopts tooling it did not record. Once a project was ejected or set up without `--managed`, Calavera has no record left of it, so the only way to bring it under management is to start over: a managed apply that overwrites the earlier files with `--force` (Decision 5).

### 2. A run that is not managed writes only what the adopted tooling needs

**What a run does.** A not-managed run installs and configures everything the recipe selects, exactly as a managed run does, and then removes the footprint, in the same run and under the same approval. The footprint is eject's list (ADR-0017, Decision 2, as Decision 6 changes it), and the run removes it with eject's removal code, so the two never disagree about what Calavera leaves behind. When the run finishes, the project holds no recipe at the `--config` path, no `.calavera/` folder, no base skill, no `CALAVERA.md` and no reference to it in `AGENTS.md` (Decision 7), no MCP setup notes, no `calavera` MCP entry that is Calavera's, and no `calavera:<id>` marker lines (Decision 8). A recipe given with `--config` from outside the project is read and left where it is, and is not copied into the project. Keeping the tooling up to date and configuring it further is the person's job from then on.

**The setup files of an MCP-driven run.** The agent needs the MCP registration and the bootstrap guidance while it composes the recipe, so they exist before the apply. They are part of the footprint, so the cleanup at the end of the run removes them when the tooling is installed and the setup is complete (owner decision, 2026-12-20). The dry run lists these removals with the rest of the plan, so the person approves them before anything happens. Many harnesses will also ask the person to approve the tool call, because it deletes files. The MCP server that `apply_recipe` runs in removes its own registration, and the running session keeps the server until the harness reloads.

**The dry run.** A not-managed dry run lists every install and write, as today, and then every removal of the cleanup.

**When the run fails.**

- **The install fails.** Apply reports what it wrote and stops. A retry may find files that the failed run wrote, which no record covers, and Decision 5 then stops it; `--force` goes past them.
- **The cleanup fails partway.** Each removal is independent, so a failed removal does not stop the others. Apply reports what it installed, what it removed, what it could not remove and why, and the remedy, which is to run `eject`. The tooling stays installed, because the install had already succeeded.

### 3. Where the choice is made

- **CLI.** `--managed` is an option of `apply` and of `init --apply`. It is not an option of `--new`, which passes every token after it to `vp create` and then runs the bootstrap; the apply that follows makes the choice, and a not-managed apply removes what the bootstrap wrote. `update` and the `artifacts` commands that write (`install`, `update`, and `migrate`) run only in a folder Calavera manages, because they keep a recipe, a state, or a lock that only a managed project has; elsewhere they stop before writing and name `apply --managed`. This ends the path where `artifacts install` locks artifacts before the first apply.
- **MCP.** `inspect_project`, `dry_run_apply`, and `apply_recipe` gain an optional boolean input, `managed`, so the inspection reports what the run would do, including whether the project or its workspace is already managed (Decision 4). The input's description tells the agent to ask the person and never to choose for them, as the description of `manifestChoice` does today (`packages/cli/src/recipe.js`). A recipe that `writeConfig` writes into the project in a not-managed run is part of the footprint, so the cleanup removes it and the dry run lists that removal. Changing what an apply does when the input is absent is a breaking change for every MCP client, so it gets its own ADR (Decision 10).
- **Composer and WebMCP.** The Composer page offers the choice, and its copied dry-run and apply commands carry `--managed` when the person picks it. No WebMCP tool changes, because none of them applies a recipe or returns a command; an agent in the browser gives the person the command to run, with the flag.
- **The apply plan.** When the dry run writes a plan (Decision 9), the plan records whether the run is managed, and apply stops and asks for a new dry run when its own choice differs, because the removals the person approved are part of the approval. A recipe that selects no artifact gets no plan, as today, so nothing ties the choice in the dry run to the apply for such a recipe, as nothing ties the rest of that dry run to it today.

### 4. No mix

**A folder Calavera manages stays managed.** A folder is managed when its phase is `applied`, `drifted`, or `incomplete`, or its lock holds an entry. Every apply there is managed, with or without `--managed`, until `eject`. A managed project therefore never gains tooling that Calavera installed and left. A folder in the `bootstrapped` or `composed` phase is not managed yet: its setup is in progress, and the first apply makes the choice. A `pending-transaction` folder is recovered first, as every apply does today.

**A workspace is one project.** The owner ruled that a workspace never mixes managed and unmanaged folders (owner decision, 2026-12-20). A workspace is managed when any of its folders is managed, and every run in any of its folders is then managed, with or without `--managed`. Today's workspaces already work this way where they are managed: an integration that applies in each member, and not at the root, is applied from each member folder, so a managed workspace can have records in its members and none at its root. Such a workspace stays managed and needs no change, and its root does not need tooling of its own before a member can opt in.

- **Finding the workspace.** A run walks up from its folder to the nearest folder that `isWorkspaceRoot` in `packages/cli/src/index.js` recognizes, and stops at the root of the Git repository, so a nested repository is a project of its own. It then reads the records of that root and of each member that `workspaceMemberManifests` finds. A folder in no workspace is a project of its own.
- **What it cannot see.** A not-managed run leaves no record, so a `--managed` run in a workspace with no managed folder proceeds, even when another folder got tooling from a not-managed run. This is the same limit as in a single project (Decision 1).

The phase of ADR-0020 still belongs to the folder it is read in; only the choice of mode reads the whole workspace. `eject` still runs in its own folder and reports a footprint in the workspace's other folders (ADR-0017, Decision 8).

### 5. Calavera never takes over files it did not record, and `--force` overwrites them

An apply that plans to write a file or an AI artifact that exists, differs from the planned contents, and has no record keeps stopping, as it does today. This is the safeguard for a project that was ejected, set up without `--managed`, or set up by hand: Calavera does not adopt the person's files. A file whose contents, or whose JSON values, already equal the planned ones is accepted, as today, because there is nothing to overwrite.

A new option, `--force`, lets apply overwrite every such file and artifact. `--force` replaces `--reown-managed-file`, `--reown-managed-files`, `--reown-package-script`, and `--reown-package-scripts` (owner decision, 2026-12-20). With `--force`, apply:

- overwrites an existing managed file or AI artifact that has no record (today, `assertSafeManagedFileWrite` and `assertSafeAiWrite` stop with no way past);
- overwrites a recorded managed file or AI artifact that the person edited, which `--reown-managed-file` does today for managed files;
- replaces each project-owned script under a name Calavera generates, which `--reown-package-script` does today.

`--force` does not change how apply treats marked blocks in `.gitignore`, `.vite-hooks/`, or other files Calavera shares with the person: an edited block still stops apply with the remedy to move the person's lines out of it (ADR-0016, Decision 2, for `.gitignore` blocks; ADR-0015, Decision 5, for wiring blocks). Without `--force`, a recorded file the person edited still stops apply, and a project-owned script still stays the person's (ADR-0025). The MCP tools `inspect_project`, `dry_run_apply`, and `apply_recipe` take one boolean input, `force`, in place of `reownManagedFiles` and `reownPackageScripts`.

`--force` is one choice for the whole apply, not one per path. The person loses the per-file choice that `--reown-managed-file` gave. In exchange, there is one way to say "overwrite," and it is the same after `eject`, after a not-managed run, and in a managed project. The dry run with `--force` lists every file, artifact, and script it would overwrite, with the person's contents or value and Calavera's, so the person sees exactly what the approval covers. When there is an apply plan, it records `--force`, and apply stops when its own choice differs.

### 6. `eject` is final

`eject` lists Calavera's whole footprint in its dry run, and approving that list removes all of it, interactively or with `--yes`, whether or not an item was edited (owner decision, 2026-12-20). After `eject`, nothing remains that lets `apply` or the `artifacts` commands resume, and the project can come back under management only by starting over with `--force` (Decision 5).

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
- **The approval covers what was shown.** `eject` reads each item's check again before it removes anything, and removes nothing when an item changed since the list (`executeEject` in `packages/cli/src/eject.js`), so it never removes what the approved list did not show.
- **What `eject` reports.** Scripts that run Calavera, a development dependency on Calavera, and a footprint in another folder of the workspace are reported, not changed (ADR-0017, Decisions 4 and 8).

**The marker goes.** `eject` no longer writes the `ejected` block. ADR-0020's `ejected` phase is removed: a project with no recipe, no state, and no lock entry reads as `unmanaged`, with or without an old marker. `apply` no longer removes the block. A block that an earlier release wrote stays in the person's `.gitignore` as inert text, which the person can delete; Calavera no longer reads or writes it. Without the marker, `eject` keeps the order of ADR-0017, Decision 7, which deletes `.calavera/state.json` last, or the last remaining record when there is no state, so a run that stops partway still leaves a record and the next run plans the rest.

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
- **A later run.** Without markers, a later run cannot recognize the lines an earlier run wrote. The `.gitignore` and hook planners therefore, in both modes, do not add a line that the file already holds outside Calavera's blocks, so adding fast-check a week after Bombadil does not repeat Bombadil's lines, adding the same tool twice does not wire it twice, and a managed run after a not-managed one does not duplicate its lines. The dry run lists what it adds and what it skips because it is already there. A line the person or an earlier version changed is not recognized: it stays as the person's, and the dry run shows the line Calavera adds beside it.

### 9. The apply plan lives in `.calavera/tmp/`

The apply plan moves from `.calavera/apply-plan.json` to `.calavera/tmp/apply-plan.json`, a temporary folder of Calavera's own inside the project, for managed and not-managed runs alike (owner decision, 2026-12-20). The folder exists to make the cleanup easy. Because it is inside the project, the dry run and the apply find it the same way, the operating system never clears it between them, and other users of the machine cannot write to it.

- **The dry run still writes the plan.** The folder changes where the plan goes, not whether a dry run writes it. Every check of ADR-0024 stays: the plan's contents, the stops when the recipe or the lock changed, the exclusive creation of the temporary file and the rename inside a real folder, and the refusal of a linked `.calavera` (#1258). The same refusal covers a linked `.calavera/tmp`. The plan gains the two choices of Decisions 3 and 5.
- **The folder keeps itself out of Git.** When Calavera creates `.calavera/tmp/`, it writes `.calavera/tmp/.gitignore` with the single line `*`, so Git ignores the folder and everything in it, as pytest and Ruff do for their cache folders. Calavera therefore writes no line into the project's `.gitignore` for the plan, and a dry run that is never applied leaves nothing that shows in `git status`. A dry run that writes a plan therefore writes two files, the plan and the folder's `.gitignore`, where ADR-0024 allowed one. The plan's two lines leave the `artifact-cache` block, and apply rewrites the recorded block without them, as it rewrites any recorded block whose declared lines changed (ADR-0016).
- **Who removes it.** Apply removes the plan after the artifact transaction commits, as today, and then removes `.calavera/tmp/` when nothing but its `.gitignore` is left in it. A new dry run replaces the plan. `clean` and `eject` remove the folder. A not-managed run removes it with the rest of the footprint.
- **A plan at the old path.** Apply, `clean`, and `eject` delete a leftover `.calavera/apply-plan.json` and its temporary files, and the dry run lists that deletion. No code reads them, so this is cleanup of Calavera's own files, not a second plan location.
- **What stays out of the folder.** The artifact transaction's staging and journal stay in `.calavera/.transactions`, because a commit that fails partway leaves them there for recovery, and a cleanup of `.calavera/tmp/` must never remove what a recovery needs. The artifact cache stays in `.calavera/cache/`, because a managed project keeps it between runs. `.calavera/.staging/` keeps its role for leftovers of releases before #988 (ADR-0017, Amendment 4). `eject`'s own use of `.calavera/.staging/` for the package folders it removes moves into `.calavera/tmp/`, so the folder is the one place for Calavera's transient files outside a transaction.

### 10. The implementation

Each item below is one issue and one pull request. Each removal follows the removal rule in AGENTS.md, as the owner's answers on #1588 recorded, and each breaking change to a public surface follows ADR-0018, Decision 6, so those items get their own ADR, which cites this one for the direction and records the specific change, its changeset, and its release note. Each pull request also adds a dated note to each earlier ADR it changes, as ADR-0024 did to ADR-0018, and updates the README, `docs/architecture/versioned-artifacts.md`, and the other documents that describe the behavior it changes.

| Item                                                                 | What it changes                                                                                                               | Own ADR                                                                                    | Notes added to                                   |
| -------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------ | ------------------------------------------------ |
| 1. Move the apply plan to `.calavera/tmp/` (Decision 9)              | Plan path, `.gitignore` lines, `eject`'s transient folder                                                                     | No; this ADR records it (Decision 9), and it removes no option and changes no tool's shape | ADR-0016, ADR-0017, ADR-0024                     |
| 2. Replace the four reown options with `--force` (Decision 5)        | CLI options, MCP inputs of three tools                                                                                        | Yes: a removal, and a breaking change to three MCP tools                                   | ADR-0018, ADR-0024, ADR-0025                     |
| 3. Remove the `ejected` marker and phase (Decision 6)                | `eject`, `apply`, `phaseFromRecords`, the phase that `artifact_status` returns                                                | Yes: a removal, and a narrowed output field                                                | ADR-0017, ADR-0020                               |
| 4. Make `eject` final, markers included (Decisions 6 and 8)          | `eject --yes`, the keep-and-report rules, the markers of kept blocks                                                          | Yes: a removal                                                                             | ADR-0015, ADR-0016, ADR-0017                     |
| 5. Move the guidance into `CALAVERA.md` (Decision 7)                 | The bootstrap, its prompt and `--agents-md`, `AGENTS.calavera.md`, the update of earlier guidance, `eject`                    | Yes: a removal                                                                             | ADR-0010, ADR-0017                               |
| 6. Make not managed the default, with `--managed` (Decisions 1 to 4) | `apply`, `init --apply`, `update`, the `artifacts` commands, `inspect_project`, `dry_run_apply`, `apply_recipe`, the Composer | Yes: a breaking change to the CLI's default and to two MCP tools, and a removed path       | ADR-0010, ADR-0017, ADR-0018, ADR-0020, ADR-0024 |

Items 1, 2, 3, and 5 are independent of each other. Item 4 is simpler after item 3. Item 6 depends on items 1, 4, and 5, because it reuses the plan's folder, eject's removal, and the guidance's shape. Item 6 is a major version bump.

## How C8 holds

- **Only the CLI writes into projects.** The not-managed cleanup, `--force`, and the final `eject` all run in the CLI or in the MCP server that calls the same application core (ADR-0018).
- **`dry_run_apply` is the approval boundary.** The not-managed dry run lists every removal of the cleanup, and the dry run with `--force` lists every overwrite with both contents. When there is a plan, it records both choices, so apply cannot run the other way (Decisions 3 and 5). A recipe that selects no artifact gets no plan, so for such a recipe the boundary is the dry run the person read, as it is for every other part of such a dry run today. `eject` removes only what its approved list named, and removes nothing when an item changed after the list (Decision 6).
- **Local edits are preserved.** Without `--force`, apply still stops on a file or artifact it did not record and on a recorded one the person edited, and it still keeps a project-owned script. `--force`, like the reown options it replaces, is the person's explicit consent, given after a dry run that shows each overwrite; it is broader, because one choice covers every overwrite in the run. This invariant is narrowed on purpose, by owner decision 9: `eject` and a not-managed run delete Calavera's own files and sections edited or not, so lines the person typed inside `CALAVERA.md`, inside Calavera's section of `AGENTS.md`, or inside a block of Calavera's own such as `artifact-cache` are deleted with them. The narrowing stops at Calavera's own text: lines outside Calavera's files, sections, and blocks are never touched, the lines between the markers of a block that stays are kept, an edited whole-file `AGENTS.md` from an earlier release is kept, and every MCP entry that is the person's is kept. Interactively, the list marks each edited item before the person approves it; with `--yes`, no person sees the marks, which the person who writes `--yes` accepts.
- **Artifacts are not written to `package.json`.** Unchanged. `eject` still writes nothing to `package.json`.
- **Conflicts surface as a hard stop or a migration decision.** An unrecorded file stops apply until the person chooses `--force`; a plan made for the other choice stops apply. A run in a managed project or workspace is managed whatever its flag says, so no run can add unmanaged tooling to it.

**The tests that change.** AGENTS.md forbids changing a safety test to make a change pass, so these changes take effect only when the owner accepts this ADR:

- Item 1: `assertOnlyApplyPlanWritten` in `packages/cli/scripts/project-snapshot.mjs` allows the plan at its new path and the folder's `.gitignore`, and asserts both contents. The `dry_run_apply` description in `packages/cli/src/recipe.js` names the new path.
- Item 2: the C8 test "apply can re-own approved managed file drift before writing recipe updates" in `packages/cli/scripts/check-config-schema.test.mjs` passes `--force` instead of `--reown-managed-file`, which also settles #1260. The tests in `packages/cli/scripts/reown-managed-file-wording.test.mjs`, `packages/cli/scripts/package-script-ownership.test.mjs`, and the ADR-0025 cases in `packages/cli/scripts/dry-run-unchanged.test.mjs` change the same way. The property they guard, that the person's edit is replaced only with the person's explicit consent, does not change.
- Item 4: the `eject` tests that assert `--yes` leaves edited or unchecked items, the test that an edited marked section in `AGENTS.md` is kept, and the tests that kept blocks keep their markers change, because Decisions 6 and 8 reverse those rules on the owner's decision. The test that an edited whole-file `AGENTS.md` is kept and reported, even after approval, does not change.
- Item 6: every C8 test that runs `apply` and expects Calavera's records afterward passes `--managed`. The property each guards does not change; only the way the test asks for a managed project does.

## Litmus test

Vite+ has no equivalent of any part of this decision. Each change removes or narrows a path in Calavera's own lifecycle, so Calavera fights nothing Vite+ does.

## Consequences

**Fewer paths.** The marker block, its phase, its write order, `apply`'s special case for it, the rules for what `eject --yes` keeps, the four reown options, the three ways of writing guidance, and `artifacts install` before the first apply all go. One footprint list serves `eject` and a not-managed run, so a new kind of file Calavera writes into projects is added in one place.

**A breaking default.** A person or a script that runs `apply` and expects Calavera to keep managing the project must add `--managed` from the release that ships item 6. A project Calavera already manages stays managed without the flag (Decision 4), so existing managed projects need no change. The release note says so.

**Leaving is final.** A person who ejects, or who did not choose `--managed`, and later wants Calavera to manage the project starts over: a managed apply stops on each file it would overwrite, and `--force` overwrites them all. Calavera does not compare the person's files with what it would write, beyond accepting a file that is already identical.

**`--force` is coarse.** In a managed project with one edited file and one project-owned script, `--force` replaces both. A person who wants to keep one of them saves it first, or leaves `--force` off and resolves the stop by hand. The dry run shows both before anything is written.

**Edited items go on approval.** An `eject --yes` in continuous integration (CI) removes an edited recipe or base skill without a person seeing the list. The person who writes `--yes` into a script accepts that. Likewise, an `apply --force` in a script overwrites without a person reading the dry run.

**Duplicates are checked by content after leaving.** A project Calavera left has no markers, so a later run recognizes its earlier lines only when they are unchanged. A line the person or an earlier version changed is not recognized and stays; in a hook script that runs every line, such a stale line keeps running, and the person removes it.

**A recipe given to `--new` is not kept by default.** `--new --config` copies the recipe into the new project, and the apply that follows removes it unless it runs with `--managed`. The release note says so.

**Old text can remain.** Projects ejected under an earlier release keep the `ejected` block in `.gitignore`; it ignores no path, and the doctors no longer read it. An edited whole-file `AGENTS.md` from an earlier release stays after `eject` and is reported.

## Owner decisions

The project owner decided on #1588 on 2026-12-19 and 2026-12-20:

1. A project is managed by Calavera or not, with no mix (Decisions 1 and 4).
2. A run that is not managed writes only what the adopted tooling needs, for a new project or an addition to an existing one, and the agent passes the choice through MCP and WebMCP (Decisions 2 and 3, which explain why the WebMCP path needs no tool change).
3. `eject` is final and complete, and Calavera does not take a project that was ejected or set up without management back under management (Decisions 1 and 6).
4. Apply keeps refusing to overwrite files it has no record of, and `--force` overwrites them (Decision 5).
5. The cleanup of an MCP-driven not-managed run happens when the tooling is installed and the setup is complete (Decision 2).
6. `--force` replaces the reown options (Decision 5).
7. Calavera manages only what it records, so earlier not-managed installs stay the person's (Decision 1).
8. The apply plan lives in Calavera's own temporary folder inside the project, for managed and not-managed runs alike (Decision 9).
9. Approving `eject`'s list removes the whole footprint, edited or not, with or without `--yes`; in a file shared with the person, only Calavera's text goes (Decision 6).
10. Not managed is the default, and `--managed` opts in, because Calavera cannot tell a new project from an existing one (Decision 1).
11. Adding one or two tools to an existing project is not managed, and a workspace never mixes managed and unmanaged folders (Decisions 1 and 4).
12. The guidance moves into `CALAVERA.md`, and `AGENTS.md` holds only a reference to it (Decision 7).

This ADR derives the rest. These follow from the owner's points, the code, earlier decisions, or consistency, and the owner confirms them when accepting this ADR:

13. `--managed` belongs to `apply`, `init --apply`, `inspect_project`, `dry_run_apply`, `apply_recipe`, and the Composer's copied commands, and not to `--new` or any WebMCP tool; the MCP input tells the agent to ask the person; `update` and the `artifacts` commands that write run only in a managed folder (Decision 3).
14. Calavera does not refuse `--managed` on a project it cannot tell is an existing one; Decision 5's stop on unrecorded files protects such a project (Decision 1). The owner confirms this on #1588 (see "Open questions").
15. A managed folder stays managed without the flag, a folder in setup is not managed yet, a workspace is managed when any of its folders is, and the workspace is found by walking up to the nearest workspace root inside the Git repository (Decision 4).
16. The not-managed cleanup reuses eject's footprint list and removal code, and the remedies for a failed install and a failed cleanup are those of Decision 2.
17. The plan records both choices, and apply stops when its own choice differs (Decisions 3 and 5).
18. `--force` is one choice for the whole apply, covers AI artifacts as well as managed files and scripts, leaves edited marked blocks as hard stops, and the MCP tools take one boolean `force` input (Decision 5).
19. Leaving removes the marker lines of the blocks that stay, keeps a changed marker and reports it, and a later run in either mode skips lines already present (Decision 8).
20. An edited whole-file `AGENTS.md` from an earlier release stays and is reported, because nothing separates the person's text from Calavera's in it (Decisions 6 and 7).
21. The `eject` list still marks edited items, and the rules for links, for re-reading before removal, for reporting, and for refusing without `--yes` when it cannot ask stay (Decision 6).
22. The `ejected` phase is removed, and an old block stays as inert text (Decision 6).
23. The temporary folder is `.calavera/tmp/`, it ignores itself with its own `.gitignore`, a leftover plan at the old path is deleted, `eject`'s transient use of `.calavera/.staging/` moves into it, and the transaction folder, the cache, and the handling of pre-#988 leftovers stay where they are (Decision 9).
24. The implementation items and which of them get their own ADR (Decision 10).
25. The test changes in "How C8 holds."

## Alternatives considered

**Managed by default, with a `--not-managed` opt-out.** Not chosen (owner decision 10). It was the first model the owner set. Because Calavera cannot tell a new project from an existing one, managed by default would take over an existing project whenever the person forgot the flag, which is the case the owner wants never to happen.

**Detect a freshly scaffolded project and manage only that.** Not chosen. Any test, such as a `vp create` layout with no other commits, is a guess that can misjudge both ways, and a wrong guess either manages an existing project or refuses a new one.

**Refuse `--managed` on an existing project.** Not chosen (derived decision 14). Calavera cannot detect one, and Decision 5 already stops a managed apply on every file it would overwrite.

**Not managed as `apply` followed by `eject`.** Not chosen. It works today, but it takes two runs and two approvals, and `eject` keeps and reports items that a not-managed run must remove. Decision 2 reuses eject's removal inside one run under one approval instead.

**Keep per-path reown options beside `--force`.** Not chosen (owner decision 6). Two ways to say "overwrite" are one more path to keep consistent, which is what this ADR sets out to remove.

**Keep the whole-file `AGENTS.md` and delete it after approval, edited or not.** Not chosen. It would delete the person's own guidance whenever they had added to the file. Decision 7 removes the cause instead: Calavera never again writes its guidance where the person's text can mix with it.

**Keep the markers on blocks that stay.** Not chosen (derived decision 19). They would leave Calavera text in a project Calavera has left, which the owner ruled out, and a later not-managed run can avoid duplicates by content instead.

**Write blocks without markers in a not-managed run.** Not chosen. The run installs exactly as a managed run does and then removes the footprint with eject's code, so the two paths never diverge; writing different blocks for each would be a second way to write them.

**The operating system's temporary folder for the plan.** Not chosen (owner decision 8). The dry run and the apply would have to compute the same location from the project's path, the operating system or a sandboxed harness could clear or separate the folder between the two runs, and on Linux `/tmp` is shared with other users, who could plant a plan.

**Keep the plan lines in the project's `.gitignore`.** Not chosen. A not-managed project should not gain Calavera lines for a transient file, and the folder's own `.gitignore` keeps it out of Git in both kinds of project.

**Keep the `ejected` marker for the doctors.** Not chosen. Its purpose was a phase for a project that could be managed again. Under Decision 6 an ejected project is simply not managed, which `unmanaged` already says.

**Let a member of a workspace choose for itself.** Not chosen (owner decision 11). Integrations that apply only at the repository root, such as Git hooks, make the root's choice affect every member, so a member's own choice would produce the mix this ADR rules out.

**Let every folder of a workspace follow the root.** Not chosen. Integrations that apply in each member are applied from member folders, so a managed workspace today can have records only in its members. Following the root would strand such workspaces, and would make a root take on tooling it does not need before a member could opt in.

**One ADR for every implementation item.** Not chosen. The owner's answers on #1588 kept the removal rule of AGENTS.md, and ADR-0018, Decision 6, requires an ADR for each breaking change to a public tool.

## Open questions

- **`--managed` on a project that already holds not-managed tooling.** The owner ruled that adding one or two tools to an existing project cannot be managed. With not managed as the default, that is what a run gives unless the person passes `--managed`. Calavera cannot tell an existing project from a new one, and a not-managed run leaves no record, so it cannot refuse `--managed` on a project that holds Bombadil from an earlier not-managed run; the result manages fast-check and not Bombadil (Decision 1). This ADR accepts that limit and treats `--managed` as the person's statement (derived decision 14). The alternative is to allow `--managed` only together with `--new`, the one case where Calavera knows the project is new, at the cost of the Composer and MCP flows into a folder the person scaffolded with `vp create` themselves. The owner decides on #1588 before item 6 starts.
