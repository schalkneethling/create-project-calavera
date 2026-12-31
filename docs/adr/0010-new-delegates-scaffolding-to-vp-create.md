# ADR-0010: `--new` Delegates Project Scaffolding to `vp create`

- **Status:** Accepted (2026-09-28, merged in #531); amendment to Decisions 1, 4, and 5 proposed 2026-10-21 (#688) and accepted 2026-10-23 (implementation issue #758); amendment to Decision 1 on how the runner is chosen, decided by the owner on 2026-11-13 (#676, implementation issue #909); pnpm and Yarn rows moved to `create-vite-plus` on 2026-11-15 after the probe the 2026-10-21 amendment requires (#740)
- **Date:** 2026-09-27
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/442; amendments https://github.com/schalkneethling/create-project-calavera/issues/688 and https://github.com/schalkneethling/create-project-calavera/issues/676
- **Decides:** how Calavera starts a project that does not exist yet. `--new` confirms, spawns `vp create` through a package-manager runner with inherited stdio, and continues into what `--init` does today only when the child exits zero and ADR-0001 detection reports `managed` on the scaffolded directory. Calavera writes no JavaScript or TypeScript scaffolding itself, and nothing in C8 changes.

> **Note (2026-12-29, #1604):** ADR-0035, Decision 3, adds `--managed` before `--new`. `--new` alone sets up a project that Calavera does not manage: the first apply installs the tooling and then removes Calavera's own files, including the recipe. `--managed --new` records `managed: true` in `.calavera/state.json` between the check that Vite+ manages the scaffold and the copy of the recipe. In a workspace, the new project takes the mode of the workspace. The word `managed` below means "managed by Vite+", which is a different fact.

## Context

Calavera starts after a project folder exists. `docs/agent-first-calavera-workflow.md` and `docs/vite-plus-template-research.md` both open the recommended flow with a separate `vp create` step, followed by `cd` into the generated project and `npm create project-calavera -- --init`. Increment 1 resolved CQ1 so that Calavera provides no JavaScript or TypeScript toolchain to any project, and a project that has not adopted Vite+ runs `vp create` or `vp migrate` first. That makes `vp create` the first step of every new Calavera project, and the hand-off between the two tools is where users and agents lose their place.

Issue #442 proposes `--new`: Calavera spawns `vp create` with inherited stdio so that Vite+ asks its own questions, waits for the child to exit, checks the result with `detectVitePlus`, and then proceeds. The issue asks one primary review question: when Calavera is started with `--new`, does it delegate all JavaScript and TypeScript scaffolding to `vp create` by spawning it, confirm before the spawn, and continue into the normal flow only when the spawned process exits zero and ADR-0001 detection reports `managed`?

The CAL-002 probe of vite-plus 0.3.1, recorded in #442, produced three findings the design has to handle. `vp create` re-invokes `vp` by bare command name and fails with `spawn vp ENOENT` when `vp` is not on `PATH`. `vp create` has no `--no-install` flag, so scaffolding always installs dependencies. Success therefore has to be established after the fact, because an exit code alone does not say what was written.

Today, `--init` is parsed in `packages/cli/src/index.js` as a boolean that selects the `agent-init` command (`values.init ? "agent-init" : ...`), and `agentBootstrap` writes the base Calavera skill, agent guidance in `AGENTS.md` or `AGENTS.calavera.md`, one project-local MCP configuration or `.agents/calavera/mcp.md` notes, and `.calavera/state.json`. It does not inspect, compose, dry-run, or apply a recipe; an agent does that afterward through the MCP tools. `parseArgs` removes every `--` token before handing the arguments to `node:util` `parseArgs`, whose strict mode rejects options Calavera does not declare. The CLI already accepts `--yes` ("Use defaults and skip prompts") and `--package-manager`, and its prompts already fall back to non-interactive defaults when `options.json || options.assumeYes || !process.stdin.isTTY`.

## Evidence

**Source of `vp create` behavior.** `vite-plus` is not a dependency of this repository and does not resolve from its `node_modules`. The flags and failures that #442 relies on come from the CAL-002 probe of vite-plus 0.3.1: `--no-interactive`, `--package-manager <pnpm|npm|yarn|bun>`, `--directory`, `--no-git`, and a positional template name. The research PoC on vp 0.2.1 in `docs/vite-plus-template-research.md` additionally used `--no-hooks`, `--no-agent`, and `--no-editor`. To confirm mechanisms rather than flags, this decision also read the source of a vite-plus 0.2.8 global install on the author's machine (`~/.vite-plus/0.2.8/node_modules/vite-plus`). Where that source is cited below, the version is named, because 0.2.8 is older than the 0.3.1 the probe used and the implementation issue re-verifies each point against the version it spawns.

**Vite+ 1.0.0.** Vite+ 1.0.0 was released on 2026-09-27, after the probes above. On 2026-09-28, `pnpm dlx --package vite-plus@1.0.0 vp create --help` ran from a directory with no project and printed the same options as 0.2.8 plus `--interactive`: `--directory`, `--agent`, `--no-agent`, `--editor`, `--no-editor`, `--git`, `--no-git`, `--hooks`, `--no-hooks`, `--package-manager <pnpm|npm|yarn|bun>`, `--approve-builds`, `--verbose`, `--interactive`, `--no-interactive`, `--list`, and `--help`, with `-- TEMPLATE_OPTIONS` passed to the template unchanged. That run is also the first evidence that the runner shape in Decision 1 starts the `vp` bin of the `vite-plus` package. The 1.0.0 release notes list three breaking changes, none of which touch `vp create`, the way a project declares vite-plus, or the package and bin names: the Node.js floor becomes `^22.18.0 || ^24.11.0 || >=26.0.0`, `vp test` moves to vitest 5, and task cache settings move under `cache`. Calavera declares no `engines` field of its own, so `--new` inherits that floor through the child.

**The bare `vp` re-invocation.** In vite-plus 0.2.8, the dependency install that `vp create` performs is a child process whose command is `process.env.VP_CLI_BIN ?? "vp"` with arguments `["install", ...]` (`dist/prompts-DYap08te.js`, `runViteInstall`). The formatter step (`runViteFmt`), the Bun gated-build check, and the build-approval step use the same expression. Nothing in the distributed JavaScript sets `VP_CLI_BIN`; it is read and never documented. When `vp create` is run from a location that is not on `PATH`, the bare `"vp"` fallback is what produces `spawn vp ENOENT`.

**One package, several bins.** The vite-plus 0.2.8 manifest declares four bins: `oxfmt`, `oxlint`, `vp`, and `vpr`. A runner invoked with only the package name cannot tell which one to run, so the runner has to name both the package and the bin. `createMcpLaunchCommand` in `packages/cli/src/index.js` already builds exactly this shape for Calavera's own MCP bin: `pnpm dlx --package <spec> <bin>`, `yarn dlx --package <spec> <bin>`, `bunx --package <spec> <bin>`, and `npx --package <spec> <bin>`.

**No install switch.** The 0.2.8 `vp create --help` output lists `--directory`, `--agent`, `--no-agent`, `--editor`, `--no-editor`, `--git`, `--no-git`, `--hooks`, `--no-hooks`, `--package-manager`, `--approve-builds`, `--verbose`, `--no-interactive`, `--list`, and `-h`/`--help`, with arguments after `--` passed to the template. There is no install switch. The `--no-install` strings in the 0.2.8 source are arguments `vp create` appends to third-party template commands (`@tanstack/cli`, `sv`), not an option of its own. This matches the 0.3.1 finding.

**Interactivity.** In 0.2.8, `vp create` defaults to interactive mode when `!process.env.CI && process.stdin.isTTY` (`defaultInteractive`), and `--no-interactive` forces the non-interactive path.

**Target directory.** In 0.2.8, `vp create` chooses the target directory itself: it prompts with "Target directory:" in interactive mode, derives a default from the package name otherwise, and accepts `--directory`, including `.`. A target is available when it does not exist or contains nothing but `.git`. When it is not available, the non-interactive path exits 1 with `Target directory "<path>" is not empty`, and the interactive path offers "Cancel operation" or "Remove existing files and continue", the second of which deletes everything in the target except `.git`.

**Cancellation exits zero.** In 0.2.8, `cancelAndExit` defaults its exit code to `0`, and every canceled prompt in `vp create` calls it. A user who presses Control+C at the template picker, or answers "Cancel operation", leaves a process that exited zero and wrote nothing.

## Decision

`--new` is a Calavera option, matching `--init`. It is the scaffold hand-off and nothing more: Vite+ owns every scaffolding question and every file it writes, and Calavera orchestrates the hand-off and then does what `--init` does today. The seven questions #442 leaves open are settled as follows.

### 1. How the spawn finds `vp`

Calavera always runs `vp create` through a package-manager runner that names the package and the bin, following the shape `createMcpLaunchCommand` already uses:

| Runner package manager | Spawned command                                      |
| ---------------------- | ---------------------------------------------------- |
| npm                    | `npx --package vite-plus vp create <forwarded>`      |
| pnpm                   | `pnpm dlx --package vite-plus vp create <forwarded>` |
| Yarn                   | `yarn dlx --package vite-plus vp create <forwarded>` |
| Bun                    | `bunx --package vite-plus vp create <forwarded>`     |

The npm and Bun rows are replaced by the 2026-10-21 amendment ("Amendment: `create-vite-plus` for the npm and Bun Runners" below). The pnpm and Yarn rows are replaced by the follow-up that amendment called for ("Probe and Change for the pnpm and Yarn Runners" below, #740).

The runner is chosen from Calavera's own `--package-manager` when it is given, and is npm otherwise, matching the `?? "npm"` fallback `agentBootstrap` already applies when no manifest names a package manager. There is nothing to detect in a directory that has no manifest yet. The runner only fetches and starts vite-plus; the project's package manager is a question Vite+ asks, or that a forwarded `vp create --package-manager` answers (from Vite+ 1.3.0, Vite+ uses the runner's package manager instead of asking; see the amendment), and the `--init` step that follows detects it from the scaffolded manifest as it does today.

The 2026-11-13 amendment ("Amendment: The Launching Package Manager Chooses the Runner" below) replaces the npm fallback in the paragraph above: without `--package-manager`, the package manager that launched Calavera chooses the runner, and npm is the fallback only when that cannot be read.

Note added on 2026-11-25 (#1151): the parenthesis in the paragraph above holds under `--new`, where Vite+ recognizes the runner's package manager and uses it unless a `VP_PACKAGE_MANAGER` override or a package manager detected in a surrounding project decides first, but it reads as if Vite+ never asks. Vite+ still asks for the package manager when nothing else decides it, as the note under the 2026-10-21 amendment's "Why Decision 1 is reopened" records.

The runner is chosen over putting a bin directory on `PATH` because the `PATH` alternative requires Calavera to install vite-plus somewhere first and then locate its bin directory, which is the job a runner exists to do. A runner that executes a package bin is expected to expose that package's bins to the process it starts, and that is what the bare `"vp"` re-invocation needs. Setting `VP_CLI_BIN` is rejected for the same reason ADR-0001 rejected the `vite-plus-core` pin as a primary signal: it is an internal name Vite+ has not promised to keep. A globally installed `vp` is not preferred even when one is on `PATH`, because its version is whatever the machine happens to hold, and the spawn has to behave the same on every machine.

The exposure of `vp` to the child is verified per runner, not assumed. The implementation issue proves, for each of the four runners, that `vp create` completes its install with no `vp` on the parent `PATH`. If a runner does not expose `vp`, the implementation stops and returns to this decision rather than falling back to `VP_CLI_BIN` or a hand-built `PATH`.

### 2. Dependency installation cannot be skipped

`vp create` always installs dependencies, and Calavera does not try to prevent it. The confirmation states it before the spawn: Vite+ will install the project's dependencies, which needs network access and can take minutes, and there is no option to skip it. Calavera's own `--no-install` governs Calavera's apply step only and is not forwarded or reinterpreted.

### 3. What counts as success

Success is both of these, checked in order after the child exits:

1. The exit code is `0`.
2. `detectVitePlus` on the scaffolded directory returns `status: "managed"`.

The scaffolded directory is located without re-modeling Vite+'s target question. When the forwarded arguments contain `--directory <path>`, that path, resolved against the working directory, is the target. Otherwise Calavera records, before the spawn, the `package.json` of the working directory and of each top-level directory (absent, or its contents), and after the spawn the target is the working directory when its `package.json` is new, or the single top-level directory whose `package.json` is new or whose contents changed during the spawn. That covers a directory Vite+ created, a pre-existing empty directory it scaffolded into, and a pre-existing non-empty directory whose files Vite+ replaced after the user accepted its offer to do so. No candidate, or more than one, is a hard stop that lists what was found.

Any other outcome is a hard stop. The message names the exit code (or the terminating signal, when the child was killed and the code is `null`), the directory that was inspected, and the detection result: the `status` and the finding `kind` ADR-0001 defines (`vite-plus-unmanaged`, `vite-plus-signal-conflict`, or `vite-plus-detection-unknown`), with the finding message. After a hard stop Calavera writes nothing, does not continue into `--init`, and does not remove what Vite+ wrote; the message says that the directory may hold a partial scaffold that belongs to Vite+. Both conditions are required because neither is sufficient alone: the 0.2.8 source shows that a canceled `vp create` exits zero having written nothing, and a template that is not a Vite+ template can exit zero having written a project Vite+ does not manage.

### 4. Where the confirmation sits

The confirmation comes before the spawn, and it is separate from, and prior to, the recipe dry run. The spawn is a third-party write that happens before any recipe exists, so no `dry_run_apply` can describe it and it cannot shelter behind one. The recipe dry run is untouched: it still gates everything Calavera writes into the project afterward, and `dry_run_apply` remains the approval boundary for recipes under C8.

The prompt defaults to "no" and shows:

- the exact command line Calavera will spawn, runner and forwarded arguments included, and the working directory it will run in;
- that the runner may download vite-plus;
- that Vite+ will ask its own questions (template, target directory, package manager, and the rest) unless forwarded flags answer them, and that Calavera does not answer them (the 2026-10-21 amendment changes this line for the package manager);
- that Vite+ installs dependencies and that this cannot be skipped;
- that when the target directory Vite+ is given is not empty, Vite+ may offer to remove its contents, and that this choice is Vite+'s;
- that Calavera's dry run does not preview what Vite+ writes, and that Calavera does not undo it if the scaffold fails;
- when detection at the working directory reports an `ancestor`, the ancestor manifest path and its verdict, because the new project will sit inside another one;
- that after a successful scaffold Calavera will run the `--init` bootstrap in the new directory.

### 5. Pass-through and automation

`--new` ends Calavera's own arguments. Every token after it is forwarded to `vp create` verbatim and in order, including a `--` that introduces template arguments (the 2026-10-21 amendment adds one `--` in front of them for the npm runner); Calavera parses only the tokens before `--new`. Calavera does not declare, validate, or rename any `vp create` flag, so a flag Vite+ adds or removes needs no Calavera change. This requires splitting the raw arguments at `--new` before `parseArgs` removes `--` tokens. The `npm create` separator rule from `docs/agent-first-calavera-workflow.md` still applies, so the npm form is `npm create project-calavera -- --new vite:library --no-interactive --package-manager pnpm`, while the pnpm, Yarn, and Bun launchers take `--new` directly.

Calavera reads two forwarded tokens and changes neither: `--directory`, to locate the target (Decision 3), and `--no-interactive`, to decide whether its own confirmation can be shown. Calavera's own confirmation is answered with the existing `--yes` flag, placed before `--new`. No new flag is introduced. When stdin is a TTY and `--yes` is absent, Calavera shows the confirmation. When `--no-interactive` is forwarded, or stdin is not a TTY, or `CI` is set, and `--yes` is absent, Calavera refuses before spawning and names `--yes` in the message. It never treats a non-interactive run as consent. `--yes` keeps its existing meaning for the `--init` step that follows, so a scripted run takes the same defaults `--init --yes` takes today, and `--agents-md` and `--mcp-harness` override them as they do today.

`--dry-run` before `--new` prints the confirmation text and the resolved command and spawns nothing, since `vp create` has no preview of its own. `--new` and `--init` together are refused as contradictory.

### 6. Refusals

When a `package.json` exists in the working directory, readable or not, `--new` refuses before prompting, spawns nothing, and points at the normal flow: `npm create project-calavera -- --init` and the matching pnpm, Yarn, and Bun commands. An existing manifest means a project already exists, and scaffolding over it is not what `--new` is for.

A non-empty working directory without a manifest is not refused. `vp create` scaffolds into a target directory of its choosing, by default a new subdirectory named from the package name, so running it from a non-empty parent folder is its ordinary use, and refusing that case would break it. Whether the target itself is usable is a check Vite+ already performs (Evidence, "Target directory"), and repeating it in Calavera would duplicate a check Vite+ owns. Issue #430 does not apply at this step. Its three-way choice governs applying a recipe to a directory with no manifest of its own; `--new` creates the manifest through Vite+, and detection then runs on the scaffolded directory, whose manifest gives it a verdict of its own. The ancestor, when there is one, is still shown in the confirmation (Decision 4).

### 7. Interaction with `--init`

After a successful scaffold, `--new` continues in the same process into exactly what `--init` does today, with the scaffolded directory as the project root, and ends with the same next prompt `--init` prints. The recipe flow that follows (`inspect_project`, `compose_recipe`, `dry_run_apply`, `apply_recipe`) remains the agent's work through the MCP tools, exactly as after `--init`.

> **Note (2026-12-01, #674):** With `--config`, the bootstrap that `--new` and `--init` run no longer installs the base Calavera skill unconditionally: it installs the skill only when the recipe selects `skill-calavera`, and `--new` follows the recipe it copied into the scaffold. Without `--config`, the bootstrap installs the skill as before. ADR-0026 records the rule.

Continuing in the same process is chosen because the hand-off between the two commands is the friction #442 exists to remove, and printing a second command to run would keep it. It adds no new write path: the bootstrap is the same CLI code under the same prompts, and its existing handling of an `AGENTS.md` that is already present covers the `AGENTS.md` or `CLAUDE.md` that `vp create --agent` can write. When the bootstrap fails after a successful scaffold, the scaffold stays, and the error names the `--init` command to run in the scaffolded directory.

> **Note (2026-12-23, #1603):** The bootstrap no longer chooses between forms of guidance. It writes `CALAVERA.md` and adds one marked section to `AGENTS.md` that points to it, whether the scaffold has an `AGENTS.md` or not, and it asks nothing about guidance. ADR-0034 records the rule.

`--new` is a CLI option only. It adds no MCP tool, and the MCP tool list in Section 2 of the brief is unchanged, because there is no project root for a project-local MCP server to run from before the scaffold exists, and because only the CLI writes into projects.

## Amendment: `create-vite-plus` for the npm and Bun Runners

**Status:** Accepted (proposed 2026-10-21 in #688, accepted by the project owner on 2026-10-23, implementation issue #758). It amends Decision 1 (the runner table and how `vp` reaches the child), Decision 4 (one confirmation line), and Decision 5 (one separator token that Calavera adds for npm). Decisions 2, 3, 6, and 7 are unchanged.

### Why Decision 1 is reopened

With the npm runner, `npx --package vite-plus` sets `npm_config_package=vite-plus` for `vp`. When npm is also the project's package manager, the `npx create-vite@latest` that `vp create` starts for the template inherits that setting, looks for its command inside vite-plus, and exits 127 (#670). Vite+ closed voidzero-dev/vite-plus#2970 without changing `vp create` and recommended the `create-vite-plus` package instead (voidzero-dev/vite-plus#3028).

Vite+ 1.3.0 made this failure the default. When `--package-manager` is not passed, `vp create` no longer asks which package manager to use; it picks the one that launched it. Through Calavera's default npm runner that is npm, so a plain `npm create project-calavera -- --new` now fails every time. The owner hit this twice while dogfooding on 2026-10-21.

Note added on 2026-11-25 (#1151): "no longer asks" is too broad, already for 1.3.0. #1029 found that Vite+ asks for the package manager when nothing else decides it: no `VP_PACKAGE_MANAGER` environment variable (which vite-plus 1.6.0 and 1.8.0 read, but 1.3.0 does not), no forwarded `--package-manager`, no package manager it detects in a surrounding project, and no launcher it recognizes in `npm_config_user_agent`. In `dist/create/bin.js` of the published vite-plus 1.3.0, the chosen package manager is the forwarded or detected one `?? launcherPackageManager ?? await selectPackageManager(...)`, and 1.6.0 and 1.8.0 put `packageManagerOverride?.name` first. The finding this paragraph rests on still holds under `--new`. This is derived from the #1109 probe and the source, not from an end-to-end run of each runner: Calavera removes the inherited `npm_config_user_agent`, each runner then sets its own value, and Vite+ reads the name before the first `/`, so it recognizes the runner's package manager and does not ask. A `VP_PACKAGE_MANAGER` override or a package manager detected in a surrounding project still decides before the runner's, and Vite+ does not ask in those cases either. A `user-agent` setting in an `.npmrc` file changes this for the npm runner, because npm uses that setting instead: when it names a package manager Vite+ supports, Vite+ uses that package manager without asking, and otherwise Vite+ asks. `docs/agent-first-calavera-workflow.md` describes the full order and what Vite+ does when it cannot ask.

### Evidence

`create-vite-plus` 1.3.0 is published and is npm's `latest`. Its manifest declares one bin, `create-vite-plus`, an `engines` range of `^22.18.0 || ^24.11.0 || >=26.0.0`, and one dependency, `"vite-plus": "1.3.0"`, an exact version. The bin inserts `create` into its arguments and imports `vite-plus/bin` in the same process, so nothing is launched with `--package`.

All runs below took place on 2026-10-21 on macOS, each from an empty directory, with Node.js 24.22.0, npm 11.19.1, pnpm 12.9.1, and Bun 1.3.9 on `PATH`. Yarn classic (1.22) is the only `yarn` installed, so Yarn 4.18.1 was started through Corepack as `corepack yarn@4.18.1`, where the table shows `yarn`. `PATH` held no `vp`, so a run could pass only if the runner exposed `vp` to the child. Unless a row says otherwise, every run forwarded `vite:application --directory app --no-agent --no-editor --git --hooks --no-interactive --verbose`, plus `--package-manager` when the project column names one. For the template step, Vite+ installed its own copy of the project's package manager: npm 12.2.0, pnpm 12.14.0, Yarn 4.18.1, or Bun 1.4.3.

A pass means exit 0, a lockfile for the project's package manager, a Git repository, and a `pre-commit` hook in `.vite-hooks`.

| Runner command                                                                           | Project package manager                            | Result                                                |
| ---------------------------------------------------------------------------------------- | -------------------------------------------------- | ----------------------------------------------------- |
| `npm create vite-plus@1.3.0 --` or `@latest --`                                          | npm, pnpm, Yarn, Bun, and not passed (npm chosen)  | Pass                                                  |
| `bun create vite-plus@1.3.0` or `@latest`                                                | Bun, npm, pnpm, Yarn, and not passed (Bun chosen)  | Pass                                                  |
| `pnpm create vite-plus@1.3.0`                                                            | pnpm, npm, and not passed                          | Exit 1, `spawn vp ENOENT` at the install step         |
| `yarn create vite-plus@1.3.0`                                                            | Yarn, npm, and not passed                          | Exit 1, `spawn vp ENOENT` at the install step         |
| `pnpm dlx --package vite-plus@1.3.0 vp create`                                           | pnpm, npm, Yarn, Bun, and not passed (pnpm chosen) | Pass                                                  |
| `yarn dlx --package vite-plus@1.3.0 vp create`                                           | Yarn, npm, pnpm, Bun, and not passed (Yarn chosen) | Pass                                                  |
| `bunx --package vite-plus@1.3.0 vp create`                                               | not passed (Bun chosen)                            | Pass                                                  |
| `npx --package vite-plus@1.3.0 vp create`                                                | not passed (npm chosen)                            | Exit 127, `sh: create-vite@latest: command not found` |
| `npm create vite-plus@1.3.0 --`, with `npm_config_package` set in the parent environment | npm                                                | Exit 127, the same failure; this is #689              |

Further checks:

- **Separators.** `npm create vite-plus@latest -- <flags> --package-manager npm -- --template vanilla-ts` and `bun create vite-plus@latest <flags> --package-manager bun -- --template vanilla-ts` both passed, and Vite+ ran the template as `create-vite@latest app --template vanilla-ts …`. npm consumed only the first `--`, and Bun consumed none.
- **Bun's own flags.** `bun create` has its own `--no-git` and `--no-install` options. Forwarding `--no-git --no-hooks` through `bun create vite-plus@latest` reached Vite+: the run passed with no Git repository and no hooks. `--no-install` was not tried.
- **How `vp` reaches the child.** After the npm runs, the npx cache directory for `create-vite-plus` holds `vp` and `vpr` in its `node_modules/.bin`, next to `create-vite-plus`. npm links the bins of every installed package, dependencies included, so `vp` is on the child's `PATH`. Bun passing with no `vp` on `PATH` shows the same exposure, but its cache was not inspected. The pnpm and Yarn `create` failures fit `dlx` linking only the bins of the package it was asked for. That is an inference from the error; the `dlx` directories were not inspected.
- **The version the project records.** `bunx --package vite-plus@1.2.0 vp create` with Bun, and `pnpm dlx --package vite-plus@1.2.0 vp create` with npm, both wrote `"vite-plus": "1.2.0"` while 1.3.0 was `latest`. The vite-plus that runs decides the version an npm or Bun project starts on. pnpm and Yarn projects record `catalog:` instead.

Three findings follow:

- `pnpm create vite-plus` and `yarn create vite-plus` do not expose `vp` to the install step, which is the case Decision 1 tells the implementation to stop on. A user with a global `vp` on `PATH` would not see it. This looks like a defect in the entry point Vite+ recommends, but the cause is inferred, not shown.
- In every shape, when `--package-manager` is not forwarded, Vite+ 1.3.0 makes the runner's package manager the project's package manager.
- Through `create-vite-plus`, the `create-vite-plus` version decides the exact vite-plus that runs, and therefore the vite-plus version an npm or Bun project starts on.

### Decision

The runner table in Decision 1 becomes:

| Runner package manager | Spawned command                                |
| ---------------------- | ---------------------------------------------- |
| npm                    | `npm create vite-plus@latest -- <forwarded>`   |
| pnpm                   | `pnpm dlx create-vite-plus@latest <forwarded>` |
| Yarn                   | `yarn dlx create-vite-plus@latest <forwarded>` |
| Bun                    | `bunx create-vite-plus@latest <forwarded>`     |

When this amendment was accepted, the pnpm and Yarn rows were `pnpm dlx --package vite-plus vp create <forwarded>` and `yarn dlx --package vite-plus vp create <forwarded>`, for the reason in the next paragraphs. #740 replaced them on 2026-11-15; "Probe and Change for the pnpm and Yarn Runners" below records the evidence.

How the runner is chosen does not change: Calavera's own `--package-manager` when it is given, and npm otherwise. Issue #676 still decides whether the launching package manager should choose it instead. (The 2026-11-13 amendment below records that decision.)

npm and Bun use `create-vite-plus` because it is Vite+'s own entry point and it passed with every project package manager. For npm it also removes the first cause of #670. pnpm and Yarn keep today's shape because `create-vite-plus` fails through `dlx` on a machine without a global `vp`, and Decision 1 forbids working around that with `VP_CLI_BIN` or a hand-built `PATH`. They move to `create-vite-plus` in their own issue once a Vite+ release fixes voidzero-dev/vite-plus#3177 and passes the same probe.

For npm and Bun, the runner no longer names the package and the bin, which was Decision 1's rule. `create-vite-plus` has one bin, so there is nothing for a runner to choose between, and `vp` reaches the child because npm and Bun link a dependency's bins next to the requested package's. That is runner behavior, not a promise from Vite+, so it is held to the same standard as before: the per-runner check that `vp create` completes with no `vp` on the parent `PATH` stays in force, and a runner that fails it returns here.

The spec is `@latest`, which keeps what Decision 1 does today: run the latest vite-plus. `@latest` is not a cache fix. A separate check on 2026-10-21 used `semver` as a stand-in package with an isolated npm cache and Bun cache. It placed 7.5.0 in the cache entries that `semver` and `semver@latest` use, while 7.8.5 was `latest`. npm 11.19.1 and Bun 1.3.9 both replaced the old copy and ran 7.8.5, with and without `@latest`. So naming `latest` neither causes nor prevents reuse in that case, and it does not address #645, an `ERESOLVE` raised while npm updates a cached tree, or #675, a stale copy of Calavera itself. `@latest` is kept because it is the form the Vite+ documentation uses, and because it states the intent in the command Calavera shows.

npm needs `--` between `vite-plus@latest` and the forwarded arguments, as the Vite+ documentation in #3028 states. Calavera adds that one token, which amends Decision 5's rule that Calavera adds nothing. The forwarded arguments themselves still reach Vite+ verbatim and in order, including a second `--` for template arguments, as the separator check above shows.

The Bun row was proposed as `bun create vite-plus@latest`. The implementation found that `bun create` runs a local template before the package, so the row became `bunx create-vite-plus@latest` when the owner accepted the amendment on 2026-10-23. "Implementation Evidence" below records the finding and the probe. Bun adds no separator, so the forwarded arguments reach Vite+ as they are.

Calavera does not add `--package-manager` to the forwarded arguments when the user did not pass it, because Decision 5 forbids rewriting them and Vite+'s default is reasonable. The Decision 4 line "Vite+ will ask its own questions (template, target directory, package manager, and the rest)" changes to match Vite+ 1.3.0: Vite+ asks its own questions, and it uses the runner's package manager for the project unless `--package-manager` is forwarded after `--new`. The `--dry-run` output shows the same text.

### Consequences of the amendment

- One implementation issue changes `createVpCreateCommand` (`packages/cli/src/index.js`) for npm and Bun, and the confirmation text. The hard-stop message already names `runnerCommand.command`, so it reads `through npm` and `through bun` without a change. Its tests cover:
  - the npm and Bun commands, including where `--` goes when the forwarded arguments also hold one;
  - the unchanged pnpm and Yarn commands;
  - forwarded arguments without `--package-manager` reaching the child unchanged, with no `--package-manager` added;
  - the confirmation text about the package-manager default.
- The implementation runs the npm row and the Bun row once against the published package, with npm and with no `--package-manager` forwarded, and records the versions. It also checks whether a forwarded `--no-install` reaches Vite+ through `bun create`.
- The `runnerCommand.command === "npx"` branch that attaches `NPX_STALE_CACHE_HINT` (`packages/cli/src/index.js`) no longer matches any runner. The implementation removes the hint or rewrites it for npm, and settles #719, which asks for a separate exit 127 hint, at the same time.
- In `docs/agent-first-calavera-workflow.md`, the implementation pull request:
  - narrows the known-issue section "`vp create` Exits With Code 127 Through npx" to the cause #689 tracks, Calavera itself started with `npx --package`, which this amendment does not fix;
  - removes the sentence "pick npm when Vite+ asks";
  - changes the sentence in "Start A New Vite+ Project With `--new`" that says Vite+ asks about the package manager.

  #671 removes the known-issue section when #689 is fixed.

- The `pnpm create` and `yarn create` failure was reported to Vite+ on 2026-10-21 as voidzero-dev/vite-plus#3177 (https://github.com/voidzero-dev/vite-plus/issues/3177), with the reproduction above.

### Implementation Evidence (2026-10-23, #758)

All runs took place on 2026-10-23 on macOS, each from an empty directory, with Node.js 24.22.1, npm 11.19.1, pnpm 11.3.0, and Bun 1.3.9. Vite+ 1.4.0 and `create-vite-plus` 1.4.0 were npm's `latest`, and `create-vite-plus` 1.4.0 declares `"vite-plus": "1.4.0"`. `PATH` held no `vp`. On the test machine, `node` is a Vite+ shim in `~/.vite-plus/bin`, so that directory was removed from `PATH` and replaced by a directory that links only the real Node.js, npm, and npx binaries. Unless a row says otherwise, every run forwarded `vite:application --directory app --no-agent --no-editor --no-interactive` and no `--package-manager`.

| Command                                                                                                                                | Further forwarded flags                                     | Result                                                                                                                                         |
| -------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `npx --package vite-plus@1.4.0 vp create`, the npm row before this amendment                                                           | `--no-git --no-hooks`                                       | Exit 127, `sh: create-vite@latest: command not found`. Vite+ 1.4.0 does not change the failure.                                                |
| `npm create vite-plus@latest --`                                                                                                       | `--git --hooks`                                             | Pass: exit 0, `package-lock.json`, a Git repository, and `.vite-hooks/pre-commit`; `vite-plus` 1.4.0                                           |
| `bun create vite-plus@latest`                                                                                                          | `--git --hooks`                                             | Pass: exit 0, `bun.lock`, a Git repository, and `.vite-hooks/pre-commit`; `vite-plus` 1.4.0                                                    |
| `bun create vite-plus@latest`, with `.bun-create/vite-plus@latest` in the working directory                                            | `--no-git --no-hooks --no-install -- --template vanilla-ts` | Exit 0, but Bun copied the local `.bun-create/vite-plus@latest` directory and never ran `create-vite-plus`                                     |
| `bunx create-vite-plus@latest`, with `.bun-create/vite-plus@latest` and `.bun-create/create-vite-plus@latest` in the working directory | `--no-git --no-hooks -- --template vanilla-ts`              | Pass: Vite+ ran `bun x create-vite@latest app --template vanilla-ts`, and the project has `bun.lock`, no Git repository, and `vite-plus` 1.4.0 |
| `bunx create-vite-plus@latest`                                                                                                         | `--no-git --no-hooks --no-install`                          | Exit 1: Vite+ rejected `--no-install` as an unknown `vp create` option                                                                         |
| `pnpm dlx --package vite-plus@1.4.0 vp create`, with `npm_config_package=create-project-calavera` set                                  | `--no-git --no-hooks`                                       | Pass: Vite+ chose pnpm and ran `pnpm dlx create-vite@latest`                                                                                   |

Further, Calavera itself, run from this branch as `create-project-calavera --yes --new vite:application --directory app --no-agent --no-editor --no-git --no-hooks --no-interactive`, spawned `npm create vite-plus@latest -- …`, and Vite+ chose npm. Detection reported the scaffold as managed, and the `--init` bootstrap completed.

Four findings follow:

- **`bun create` prefers a local template.** For `bun create <name>`, Bun looks for `./.bun-create/<name>` and `$HOME/.bun-create/<name>` before it runs `create-<name>` from the registry. A directory with that name in the working directory or the home directory therefore replaces `create-vite-plus`, and a local Bun template can declare its own install scripts. The command Calavera shows in its confirmation would then not be the code that runs. `bunx create-vite-plus@latest` names the package directly and does no local lookup, and it is the command that `bun create` runs when no local template matches. The Bun row therefore uses `bunx`.
- **Bun forwards Vite+'s flags.** Through `bunx create-vite-plus@latest`, `--no-git`, `--no-hooks`, and a template `--` reached Vite+. A forwarded `--no-install` also reached Vite+, which rejects it because `vp create` has no such option; Decision 2 already states that the install cannot be skipped.
- **The remaining exit 127 cause has a workaround.** The pnpm runner completed with `npm_config_package` inherited, because Vite+ then chose pnpm and did not start `npx`. This is the workaround the npm exit 127 hint names for #689.
- **pnpm can follow.** `pnpm create vite-plus@1.4.0` also passed with no `vp` on `PATH`, which is the first half of the #740 probe; Yarn was not run.

### Probe and Change for the pnpm and Yarn Runners (2026-11-15, #740)

Vite+ 1.4.0, published on 2026-10-23, is the first release that contains voidzero-dev/vite-plus#3181, the fix for voidzero-dev/vite-plus#3177. On 2026-11-15, npm's `latest` for `vite-plus` and `create-vite-plus` was 1.6.0, and `create-vite-plus` 1.6.0 declares `"vite-plus": "1.6.0"`. The `create-vite-plus` 1.6.0 README shows `pnpm create vite-plus`, `yarn create vite-plus`, and `bun create vite-plus` without a version, and `npm create vite-plus@latest`.

All runs took place on 2026-11-15 on macOS with Node.js 26.13.1 and npm 11.20.0. Corepack 0.36.0 set pnpm 12.21.0, Yarn 4.18.1, or Yarn 1.22.22 as the default for each run. Each run had its own new directory with an empty `HOME`, npm cache, Corepack home, pnpm store, Yarn cache, Yarn global folder, and XDG folders, all deleted afterward. `PATH` held only that run's Node.js, npm, npx, and Corepack shims, followed by `/usr/bin:/bin`, and `which vp` found nothing. Unless a row says otherwise, every run forwarded `vite:application --directory app --no-agent --no-editor --git --hooks --no-interactive`, plus `--package-manager` when the project column names one.

The Yarn version that ran is the one Yarn printed, which is not always the Corepack default. Every `yarn dlx` run printed Yarn 4.18.0, because Corepack runs its own built-in Yarn for `yarn dlx` (see "Corepack and `yarn dlx`" below). Every `yarn create` run under the Yarn 4.18.1 default printed Yarn 4.18.1, and that Yarn ran `dlx` inside its own process.

A pass means exit 0, a lockfile for the project's package manager, a Git repository, a `pre-commit` hook in `.vite-hooks`, and `inspect_project`, run from this branch in the scaffolded directory, reporting `managed`. Every pass below meets all five.

| Runner command                                                   | Yarn that ran | Project package manager                        | Result                                                                                        |
| ---------------------------------------------------------------- | ------------- | ---------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `pnpm create vite-plus@1.4.0` and `@latest` (1.6.0)              | none          | pnpm, npm, Yarn, and not passed (pnpm chosen)  | Pass                                                                                          |
| `pnpm dlx create-vite-plus@1.4.0`                                | none          | pnpm                                           | Pass                                                                                          |
| `pnpm dlx create-vite-plus@latest`                               | none          | pnpm, npm, Yarn, and not passed (pnpm chosen)  | Pass                                                                                          |
| `yarn create vite-plus@1.4.0` and `@latest`, Yarn 4.18.1 default | 4.18.1        | Yarn, npm, pnpm, and not passed (Yarn chosen)  | Pass                                                                                          |
| `yarn dlx create-vite-plus@1.4.0`, Yarn 4.18.1 default           | 4.18.0        | Yarn                                           | Pass                                                                                          |
| `yarn dlx create-vite-plus@latest`, Yarn 4.18.1 default          | 4.18.0        | Yarn, npm, pnpm, and not passed (Yarn chosen)  | Pass                                                                                          |
| `yarn create vite-plus@1.4.0`, Yarn 1.22.22 default              | 1.22.22       | not passed                                     | Exit 127 after `yarn global add create-vite-plus@1.4.0`: `create-vite-plus@1.4.0` not found   |
| `yarn create vite-plus@latest`, Yarn 1.22.22 default             | 1.22.22       | not passed, and Yarn                           | Exit 127 after `yarn global add create-vite-plus@latest`: `create-vite-plus@latest` not found |
| `yarn create vite-plus`, no version, Yarn 1.22.22 default        | 1.22.22       | not passed (Yarn 4.18.1 chosen), Yarn, and npm | Pass, after `yarn global add create-vite-plus` installed 1.6.0 into the global folder         |
| `yarn dlx create-vite-plus@latest`, Yarn 1.22.22 default         | 4.18.0        | not passed (Yarn 4.18.1 chosen)                | Pass, because Corepack ran Yarn 4.18.0 for `yarn dlx`                                         |

One further run on 2026-11-15 used Yarn 1.22.22 without Corepack: the `yarn` on `PATH` was the bin of the published `yarn@1.22.22` package, with its own empty `HOME` and Yarn cache. `yarn dlx create-vite-plus@latest vite:application --directory app --no-interactive` exited 1 with `Couldn't find a package.json file`, because Yarn 1 treats `dlx` as a script name, which matches the 2026-11-13 amendment. In the same setup, `yarn create vite-plus@latest` with the same arguments exited 127, as in the table.

Further checks:

- **Separators.** `pnpm dlx create-vite-plus@latest`, `pnpm create vite-plus@latest`, `yarn dlx create-vite-plus@latest`, and `yarn create vite-plus@latest` under the Yarn 4.18.1 default, each with `--no-git --no-hooks --verbose -- --template vanilla-ts`, passed, and Vite+ ran the template as `create-vite@latest app --template vanilla-ts`. Neither runner consumed the `--`, so pnpm and Yarn need no separator of their own, unlike npm.
- **Calavera end to end.** This branch's `create-project-calavera --yes --package-manager pnpm --new vite:application --directory app --no-agent --no-editor --git --hooks --no-interactive` spawned `pnpm dlx create-vite-plus@latest …`, and the same with `--package-manager yarn` under the Yarn 4.18.1 default spawned `yarn dlx create-vite-plus@latest …`, which ran Yarn 4.18.0. Both exited 0, ran the `--init` bootstrap, and left a project that `inspect_project` reports as `managed`, with `vite-plus` 1.6.0 in the lockfile.
- **What `yarn create` does.** Under Yarn 2 or later, `yarn create vite-plus@latest <args>` runs `yarn dlx create-vite-plus@latest <args>` (the `create` command in `@yarnpkg/cli-dist` 4.18.1), so the two forms are the same command. Under Yarn 1.22.22, `yarn create` runs `yarn global add` for the package, unless a package of that name is registered with `yarn link`, and then starts the bin named after the whole specifier from the global bin folder, through a shell. With a version, such as `vite-plus@latest`, no bin has that name, so it exits 127 after the global install. Without a version, it works, but it changes the user's global Yarn packages.
- **Corepack and `yarn dlx`.** Corepack 0.36.0 lists `yarn dlx` as a transparent command. When no `packageManager` field applies, it runs its built-in transparent default, Yarn 4.18.0, for `yarn dlx`, whatever the default Yarn is. Corepack looks for that field in the working directory and its ancestors, and `--new` allows an ancestor manifest, so a parent `package.json` with `"packageManager": "yarn@1.x"` makes Corepack run Yarn 1, which then fails the Yarn row. A Yarn 1 installed without Corepack, for example through Homebrew or `npm install --global yarn`, also fails it.

The pnpm and Yarn rows become `pnpm dlx create-vite-plus@latest <forwarded>` and `yarn dlx create-vite-plus@latest <forwarded>`. Three choices follow from the evidence:

- **`dlx` with the package name, not `create`.** The `create-vite-plus` README uses `pnpm create vite-plus` and `yarn create vite-plus`. Under Yarn 2 or later, `yarn create` and `yarn dlx` are the same command. Under Yarn 1, `yarn create` installs a global package before it fails, or, without a version, before it runs, while `yarn dlx` fails without changing anything, as it did before this change. The Yarn row therefore keeps the Yarn 1 behavior that #911 and #909 were written against. pnpm takes the same form so that the pnpm, Yarn, and Bun rows all name the package they run, which is the reason the Bun row is `bunx create-vite-plus@latest` and not `bun create`. That `pnpm create` and `pnpm dlx` are the same command was not verified from pnpm's source, because pnpm 12 ships as a native binary; both forms passed the probe.
- **`@latest`.** The npm and Bun rows carry `@latest`, so the pnpm and Yarn rows do too, and every runner asks for the latest `create-vite-plus`, and through its exact dependency the latest vite-plus. The probe passed on both 1.4.0, the first release with the fix, and 1.6.0, the `latest` that `@latest` resolved to; 1.5.0 was not probed. Whether `pnpm dlx` replaces a stale cached copy when a newer `latest` exists was not checked; the 2026-10-21 amendment checked that only for npm and Bun.
- **No separator.** pnpm and Yarn pass a forwarded `--` on to Vite+, so Calavera adds nothing to the forwarded arguments for them, as for Bun.

No `VP_CLI_BIN` or `PATH` change is added to the child environment. Decision 1's per-runner check stays in force: a release that fails it for any row returns here.

The Corepack finding affects the Yarn failure hint from #911, which this change leaves as it is. The hint runs `yarn --version` in the working directory and, under Yarn 1, says that Yarn has no `dlx` command. With a Corepack Yarn 1 default and no `packageManager` field, `yarn --version` prints 1.22.22 while `yarn dlx` runs Yarn 4.18.0, so if that run fails for another reason, such as the network or Vite+, the hint names Yarn 1 as the cause when it is not. This needs its own issue, because #911 is closed.

> **Note (2026-11-25, #1175):** ADR-0023 removed Yarn 1 support. The Yarn failure hint and its two `yarn` reads are gone, so the sentence "The Yarn row therefore keeps the Yarn 1 behavior that #911 and #909 were written against" above and this paragraph describe code that no longer exists. A failed `yarn dlx` now gets the same message as a failed `pnpm dlx`.

## Amendment: The Launching Package Manager Chooses the Runner

**Status:** Accepted (decided by the project owner on 2026-11-13 in #676, implementation issue #909). It amends Decision 1, the rule that chooses the runner when Calavera's own `--package-manager` is not given. The runner table, Decisions 2 to 7, and the 2026-10-21 amendment are unchanged.

### Why Decision 1 is reopened

Decision 1 chose npm whenever no `--package-manager` comes before `--new`. At the time, the runner only fetched and started vite-plus, and Vite+ asked for the project's package manager. Since Vite+ 1.3.0, the runner's package manager also becomes the project's package manager when `--package-manager` is not forwarded and no surrounding workspace names one (the 2026-10-21 amendment, second finding; Vite+ ranks a forwarded `--package-manager` first, then the package manager of a workspace it detects, then the launcher). So outside a workspace, `pnpm create project-calavera --new` produces an npm project, which is the opposite of what someone who started with pnpm expects. #676 observed this on 2026-10-09, before Vite+ 1.3.0 made the consequence permanent.

#676 weighed two options: keep npm and state it in the confirmation, or read the launching package manager from `npm_config_user_agent`. The second depends on an environment variable Calavera does not control, which the project principles ask to avoid. The first leaves the surprise in place and only explains it.

### Evidence

All runs took place on 2026-11-13 on macOS with Node.js 26.13.1, npm 11.20.0, pnpm 12.9.1, Yarn 1.22.22 (Yarn classic, the only Yarn installed), and Bun 1.3.9. A stand-in package printed `process.env.npm_config_user_agent` from a script and from its bin.

| How the stand-in was started               | `npm_config_user_agent`                                   |
| ------------------------------------------ | --------------------------------------------------------- |
| `npm run probe`                            | `npm/11.20.0 node/v26.13.1 darwin arm64 workspaces/false` |
| `npm exec --package <tarball> -- ua-probe` | `npm/11.20.0 node/v26.13.1 darwin arm64 workspaces/false` |
| `pnpm run probe`                           | `pnpm/12.9.1 npm/? node/? darwin arm64`                   |
| `pnpm dlx --package <tarball> ua-probe`    | `pnpm/12.9.1 npm/? node/? darwin arm64`                   |
| `yarn run probe`                           | `yarn/1.22.22 npm/? node/v26.13.1 darwin arm64`           |
| `bun run probe`                            | `bun/1.3.9 npm/? node/v24.3.0 darwin arm64`               |
| `bunx --package <tarball> ua-probe`        | `bun/1.3.9 npm/? node/v24.3.0 darwin arm64`               |
| `node probe.js`, with no package manager   | not set                                                   |

Further checks:

- **The `create` launchers were not probed.** The table assumes that `npm create`, `pnpm create`, and `bun create` set the same value as `npm exec`, `pnpm dlx`, and `bunx`, which they run Calavera through. No `create` command was run, so that is an assumption, not a measurement.
- **Yarn 2 or later was not probed.** Only Yarn 1 was installed, and fetching Yarn 4 for a probe was not permitted in this session. The rule below therefore assumes that Yarn 2 or later starts its value with `yarn/<version>`, as Yarn 1 does. #909 must confirm this with one run under Yarn 2 or later before it merges; if the value has another shape, the Yarn part of the rule returns here.
- **Yarn 1 has no `dlx`.** `yarn dlx --package <tarball> ua-probe` under Yarn 1.22.22 treated `dlx` as a script name and exited 1 with `Couldn't find a package.json file`. The Yarn row of the runner table therefore works only with Yarn 2 or later, which `docs/agent-first-calavera-workflow.md` already states.
- **Vite+ reads the same variable.** vite-plus 1.5.0 picks the package manager for a new project in `detectLauncherPackageManager` (`vite-plus/dist/create/bin.js`), which takes the text before the first `/` of `npm_config_user_agent` and keeps it only when it names a package manager Vite+ supports. The 2026-10-21 finding that Vite+ uses the runner's package manager is this function at work.

### Decision

When Calavera's own `--package-manager` is given before `--new`, it chooses the runner, as before. Otherwise the runner is the package manager named by `npm_config_user_agent`, read as the text before the first `/`, when that is `npm`, `pnpm`, or `bun`, or `yarn` with a major version of 2 or later. In every other case the runner is npm: when the variable is unset or empty, when it names another program, and when it names Yarn 1.

This follows the launcher because, outside a workspace, the runner's package manager is now the project's package manager, so a runner Calavera picks on its own decides the project for the user. The dependency on `npm_config_user_agent` is accepted for three reasons. First, npm, pnpm, Yarn 1, and Bun set it for the processes they start, as the table above shows, and Yarn 2 or later is expected to as well, pending the check in #909. Second, Vite+ already relies on the same variable for the same decision one process further down. Third, the npm fallback keeps the result defined when the variable is missing or unexpected, so Calavera never fails because of it.

Yarn 1 falls back to npm instead of failing, because the runner table has no command that works under Yarn 1. That user gets an npm project unless they forward `--package-manager` after `--new`, which is today's behavior for every launcher, and the confirmation states which package manager Vite+ will use.

> **Note (2026-11-25, #1175):** Yarn 1 no longer falls back to npm, because Calavera stops when Yarn 1 starts it (ADR-0023). A `yarn/1` user agent still reaches `launchingPackageManager` when npm started Calavera and a project `.npmrc` sets `user-agent`, and the runner is then npm, as this Decision states.

Calavera still does not add `--package-manager` to the forwarded arguments (Decision 5). The confirmation and the `--dry-run` output already name the runner command and the package manager Vite+ will use, so they need no new line; they now show the launcher's package manager instead of npm.

### Consequences of the amendment

- #909 changes `newProject` (`packages/cli/src/index.js`), which today chooses the runner with `options.packageManager ?? "npm"`. Its tests set `npm_config_user_agent` to each value in the table above, to a Yarn 2 or later value, to unset, to empty, and to an unrecognized name, and they check that an explicit `--package-manager` wins over the variable. No test needs a package manager or network access. The Yarn 2 or later test value is a stand-in until the one manual run under Yarn 2 or later that #909 records replaces it with a measured value.
- #909 updates the paragraph in `docs/agent-first-calavera-workflow.md` that says Calavera uses npm when no `--package-manager` is given.
- Starting Calavera with `npx --package create-project-calavera` reports npm, so the runner stays npm and #689 is unchanged. The known-issue advice to choose another runner with `--package-manager` before `--new` still applies.
- An explicit `--package-manager yarn` under Yarn 1 still fails at `yarn dlx`. This amendment does not change it.

  > **Note (2026-11-25, #1175):** This now applies to a Yarn 1 on the `PATH` when another package manager started Calavera, and the failure carries no Yarn hint (ADR-0023).

- Note added on 2026-11-21 (#1109): Vite+ reads `npm_config_user_agent` from its own environment, which the runner either sets or passes on from Calavera's. `npm create` and `bunx` pass an inherited value on, so under the Yarn 1 fallback to npm, under any other fallback to npm, and with `--package-manager npm` or `bun` before `--new` under another launcher, Vite+ followed the launcher while the confirmation named the runner's package manager (found by the #1028 spike). The owner decided to remove `npm_config_user_agent` from the `vp create` child's environment, which amends the #689 decision to remove only `npm_config_package` and `npm_config_call`. Each runner then sets its own value: npm 11.20.0, pnpm 12.9.1, and Bun 1.3.9 did so in a probe on 2026-11-21, and Yarn 2 or later always replaces the value (the probe is recorded on #1109). A `user-agent` setting in an `.npmrc` file still applies to the npm runner, because npm reads that setting from its configuration files when the environment does not set it. This amendment's rule for choosing the runner is unchanged, because Calavera still reads the variable from its own environment.
- Note added on 2026-11-21 (#1080): Corepack can pin a `packageManager` field into the outermost `package.json` above the new project when it runs `pnpm dlx` or `yarn dlx`. Corepack 0.32.0 pins unless `COREPACK_ENABLE_AUTO_PIN` is `0`, and Corepack 0.36.0 pins only when it is `1`. The owner decided that `vpCreateEnvironment` sets `COREPACK_ENABLE_AUTO_PIN` to `0` for every runner, replacing any value the person set, in any letter case, for this one run. This amends the #689 decision to pass every other variable through unchanged. The value also reaches the processes that `create-vite-plus` starts, which keeps its own install from pinning the parent.

## Consequences

The next step is one implementation issue, opened with `gh issue create --template cal.md` under the `calavera-evolution` label: **"Add `--new`: confirm, spawn `vp create` through the package-manager runner, verify `managed`, continue into `--init`"**. Its acceptance criteria, copied from #442:

- On an empty directory, `--new` refuses to spawn without confirmation.
- With confirmation it produces a directory where `inspect_project` reports `managed`.
- On a non-zero exit it writes nothing further and reports the cause.
- On an exit of zero with an `unmanaged` or `unknown` result it hard-stops naming the detection finding.
- A directory that already has a manifest is refused with a pointer to the normal flow.

The same issue carries the checks this decision adds: each of the four runners completes `vp create` with no `vp` on the parent `PATH`; a forwarded `--no-interactive` without `--yes` is refused before spawning; tokens after `--new` reach the child unchanged, including `--`; a canceled scaffold that exits zero is a hard stop; and after success the `--init` bootstrap runs in the scaffolded directory. Tests spawn a stub in place of the runner so that they need neither network access nor vite-plus, and one manual probe against a real vite-plus release records the version it used.

The C8 tests are unchanged and must still pass. Only the CLI writes into projects: the spawn is started by the CLI after an explicit confirmation, and the `--init` step is existing CLI code. `dry_run_apply` remains the recipe approval boundary. Local-edit preservation, the rule that artifacts are not recorded in `package.json`, and conflict surfacing are not touched, because nothing in `--new` goes through the apply pipeline.

Calavera now depends at runtime on a package-manager runner being able to fetch `vite-plus` for `--new`. Nothing else in Calavera gains that dependency, and a user who prefers to run `vp create` by hand keeps doing so and then runs `--init`.

The documentation that describes `vp create` as a separate first step, `docs/agent-first-calavera-workflow.md` and the help text in `formatHelp`, gains the `--new` form alongside it in the implementation pull request. The separate-step flow stays valid for other scaffolds and for existing projects.

## Alternatives considered

**Calavera as a `vp create` template.** Rejected in `docs/vite-plus-template-research.md`. The `createConfig.templates` surface copies static directories or runs a template command, then Vite+ performs its own setup afterward, and there is no template-declared post-scaffold hook in which Calavera could run. It would also make Calavera the center of a flow that has to keep working after any scaffold, not only Vite+'s.

**A `create` verb.** Rejected in #442, because `npm create project-calavera -- create` reads badly, and because `--init` is already an option rather than a verb; `--new` matches it.

**Asking Vite+'s questions again in Calavera.** Rejected by the litmus test. Re-asking the template, target directory, and package manager in Calavera and passing the answers as flags would reimplement a UI Vite+ already does well, and would drift each time Vite+ changes a question. Inherited stdio lets Vite+ ask them. For the same reason Calavera does not choose the target directory up front by always passing `--directory`.

**Putting a bin directory on the child's `PATH`, or setting `VP_CLI_BIN`.** Rejected under Decision 1: the first reimplements what a runner does, and the second depends on an undocumented internal name.

**An exit-code-only success check.** Rejected because a canceled `vp create` exits zero in 0.2.8, and because a non-Vite+ template can succeed without producing a `managed` project, which Calavera would then treat as one.

**Refusing any non-empty working directory.** Rejected under Decision 6: it breaks the ordinary use of `vp create` from a parent folder and duplicates the target check Vite+ owns.

**Instructing the user to run `--init` after the scaffold.** Rejected under Decision 7, because it keeps the hand-off `--new` exists to remove.

## Open questions

- **Runner exposure of `vp`.** That each runner puts the vite-plus bins on the child's `PATH` is the premise of Decision 1. The 2026-10-21 amendment's probe shows it for the four commands in the amended table on vite-plus 1.3.0, and shows that `pnpm create vite-plus` and `yarn create vite-plus` fail it. From vite-plus 1.4.0, `vp create` starts its child commands through its own resolved entry point instead of a bare `vp` (voidzero-dev/vite-plus#3181), and the #740 probe shows the pnpm and Yarn 2 or later `create-vite-plus` commands passing on 1.4.0 and 1.6.0. Each implementation repeats the check for the version it spawns; a runner that fails it sends this decision back for review.
- **Version drift between 0.2.8, 0.3.1, and 1.0.0.** The target-directory rules, the cancellation exit code, and the `VP_CLI_BIN` fallback were read from 0.2.8 source, the `ENOENT` finding comes from the 0.3.1 probe, and the option list was confirmed on 1.0.0. The implementation verifies the three 0.2.8 mechanisms against 1.0.0, the version the runner resolves today, and records the version it probed.
- **Node.js floor.** Vite+ 1.0.0 requires `^22.18.0 || ^24.11.0 || >=26.0.0` and Calavera declares no `engines` field. Whether the confirmation states the floor, or the hard stop explains a child that refused to start on an older Node.js, is left to the implementation.
- **Pinning vite-plus.** Decision 1 runs whatever version the runner resolves for `vite-plus`. Whether `--new` should pin a version, or accept one from the user, is not decided here. The 2026-10-21 amendment adds evidence: `create-vite-plus` depends on one exact vite-plus version, so pinning `create-vite-plus` would pin both the `vp create` that runs and the vite-plus version an npm or Bun project starts on.
- **`--json` with inherited stdio.** Vite+ writes its prompts and progress to the inherited stdout, which would corrupt a JSON result on the same stream. Whether `--new --json` is refused or routes the child's output elsewhere is left to the implementation issue, with the refusal as the default if it is not settled there.
- **`vp create --agent` and the bootstrap.** The bootstrap's existing `AGENTS.md` handling is expected to cover files Vite+ writes, but the combination has not been run. CAL-01y's bootstrap readiness check on a scratch `vp create` project is the evidence to read first.
