# Agent-First Calavera Workflow

Calavera starts after a project folder exists. Create the app with Vite, Vite+,
another scaffold, or no scaffold at all, then use Calavera to compose, review,
and apply project tooling through a recipe. To start a new Vite+ project, `--new`
hands scaffolding to `vp create` and then bootstraps the result; see
[Start A New Vite+ Project With `--new`](#start-a-new-vite-project-with---new).

Calavera deliberately does not own application scaffolding. It owns
`calavera.config.json`, generated tooling config, package scripts, AI artifacts,
managed state, `doctor`, `update`, `clean`, and apply dry-run output. Vite+ and
other starters own routes, components, framework files, starter dependencies,
and project-specific app commands.

By default, Calavera does not stay in the project. Apply installs the tooling and
then removes Calavera's own files: the recipe, `.calavera/`, the guidance, the
Calavera skill, the MCP registration, a `.coderabbit.yaml` that Calavera
created, and the marker comments. Only a project that starts with
`--managed --new`, or one that an earlier release applied and whose records are
still there, keeps them. See
[What stays in your project](../README.md#what-stays-in-your-project).

## Recommended MCP-First Agent Flow

From the project root:

```bash
npm create project-calavera -- --init
```

`npm create` needs the `--` separator before Calavera flags such as `--init`.
Do not use `npm create project-calavera --init`; npm treats `--init` as its own
option and Calavera falls back to the recipe CLI.
The other package-manager launchers run the Calavera binary directly, so their
bootstrap commands are `pnpm dlx create-project-calavera --init`,
`yarn dlx create-project-calavera --init`, and
`bunx create-project-calavera --init`.
See [Package-Manager Commands](#package-manager-commands) below for the full
command table.

The bootstrap writes Calavera guidance for agents, the base Calavera skill, and
optionally one project-local MCP config. With `--config <path>`, the bootstrap
reads that recipe and installs the base skill only when the recipe selects
`skill-calavera`; without `--config`, it always installs the skill
([ADR-0026](adr/0026-bootstrap-skill-follows-the-recipe.md)). It writes MCP setup notes only when the
user chooses skip/manual or project-local MCP config cannot be written. It does
not scaffold app code, and it does not make Calavera manage the project. In a
project that Calavera does not manage, the next apply removes what the bootstrap
wrote; run `--init` again when you want the MCP tools back.

The guidance is in `CALAVERA.md`. In `AGENTS.md`, the bootstrap adds one marked
section that points to it and leaves every other line as it was, and it creates
`AGENTS.md` with only that section when there is none. It asks nothing about
either file
([ADR-0034](adr/0034-move-agent-guidance-into-calavera-md.md)).

Guidance that an earlier Calavera release wrote (a whole-file `AGENTS.md`, its
older section, `AGENTS.calavera.md`, or `.agents/calavera/mcp.md`) is moved to
the current shape or updated. An unedited `AGENTS.md` or section stays while
`CALAVERA.md` does not hold the current guidance. `AGENTS.calavera.md` is
removed, unless `CALAVERA.md` does not hold the current guidance or `AGENTS.md`,
`CALAVERA.md`, or a `CLAUDE.md` links to it or names it. Calavera does not record
these files, so it can only tell them apart from your edits by comparing their
text with the text of every published release, and with today's guidance as your
project's formatter writes it, except that Windows line endings count as Unix
ones. The version that `.agents/calavera/mcp.md` pins in its launch command may
be any published version. Any other text is treated as your edit and kept.

Interactive runs ask which project-local MCP host to configure. Choose exactly
one of Claude Code, Codex, Cursor, OpenCode, or skip/manual. Calavera never
writes global/user MCP config.

Project-local config targets:

- Claude Code: `.mcp.json`
- Codex: `.codex/config.toml`
- Cursor: `.cursor/mcp.json`
- OpenCode: `opencode.json`

If you choose skip/manual, or Calavera cannot write the selected local config,
use the generated `.agents/calavera/mcp.md` notes. JSON-based MCP hosts use this
shape:

```json
{
  "mcpServers": {
    "calavera": {
      "command": "npx",
      "args": ["--package", "create-project-calavera@<version>", "create-project-calavera-mcp"]
    }
  }
}
```

Cursor lists `type` as required for a local server, so `.cursor/mcp.json` adds
`"type": "stdio"` to the entry:

```json
{
  "mcpServers": {
    "calavera": {
      "type": "stdio",
      "command": "npx",
      "args": ["--package", "create-project-calavera@<version>", "create-project-calavera-mcp"]
    }
  }
}
```

Codex uses TOML:

```toml
[mcp_servers.calavera]
command = "npx"
args = ["--package", "create-project-calavera@<version>", "create-project-calavera-mcp"]
```

Calavera requires OpenCode 2, which stores local MCP servers under
`mcp.servers` and connects each one unless it sets `"disabled": true`:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "mcp": {
    "servers": {
      "calavera": {
        "type": "local",
        "command": [
          "npx",
          "--package",
          "create-project-calavera@<version>",
          "create-project-calavera-mcp"
        ]
      }
    }
  }
}
```

OpenCode's migration guide says not to point OpenCode 1.x at files in the
`mcp.servers` layout. When `opencode.json` holds the `calavera` entry that an
earlier Calavera release wrote directly under `mcp`, `--init` moves it to
`mcp.servers`; an entry you edited stays as it is, and `--init` says how to move
it yourself. When the `opencode` on your `PATH` reports a version older than 2,
`--init` warns before it writes, but it writes the OpenCode 2 layout either way.
To skip that check, set `CALAVERA_NO_OPENCODE_VERSION_CHECK` to `1` or `true`.

Use the package manager declared by the target project's `package.json` when
creating the MCP registration. The generated notes choose the matching command,
such as `npx` for npm-managed projects, `pnpm dlx` for pnpm, `yarn dlx` for
Yarn, or `bunx` for Bun. Project-local MCP servers run from the project root, so
matching the package manager avoids preflight failures before Calavera can
start.

For manual MCP setup, choose the matching command and split it into the harness
configuration fields:

- npm: `npx --package create-project-calavera@<version> create-project-calavera-mcp`
- pnpm: `pnpm dlx --package create-project-calavera@<version> create-project-calavera-mcp`
- Yarn: `yarn dlx --package create-project-calavera@<version> create-project-calavera-mcp`
- Bun: `bunx --package create-project-calavera@<version> create-project-calavera-mcp`

In JSON-based MCP configs, the first word becomes `command` and the remaining
words become `args`.
Keep an explicit package version specifier so package-manager launchers resolve
the `create-project-calavera-mcp` bin reliably without making the persistent MCP
registration float to a later package release.

After registration, restart or reload the agent session if the MCP host does not
discover new tools dynamically. Before composing a recipe, confirm these
Calavera MCP tools are exposed: `inspect_project`, `artifact_status`,
`list_profiles`, `list_integrations`, `describe_integration`, `list_ai_artifacts`,
`list_baseline_targets`, `describe_baseline_target`, `search_baseline_features`,
`recommend_baseline_target`, `compose_recipe`, `validate_recipe`,
`explain_recipe`, `dry_run_apply`, and `apply_recipe`.

The `inspect_project` response includes an optional `vitePlus` field reporting
whether the project is managed by Vite+, with a `status` of `managed`,
`unmanaged`, or `unknown`, the primary signal that matched, and any
corroborating signals found alongside it. Agents composing or explaining a
recipe should read `status` only and leave the matched signal and
corroboration for a human reviewing the output.

Agents should not work around missing MCP tools by reading npm cache internals
or importing Calavera source files from package cache paths. Configure or repair
the MCP registration first. If MCP cannot be registered, use the Web UI fallback
below to compose a recipe, then run the local dry-run command before applying.

### Package-Runner Syntax

`npm create` needs `--` before Calavera flags:

```bash
npm create project-calavera -- --init
npm create project-calavera apply -- --dry-run
```

Direct binary launchers such as `npx --package` do not need an extra `--` before
Calavera flags:

```bash
npx --package create-project-calavera create-project-calavera --help
npx --package create-project-calavera create-project-calavera --init
```

Avoid `npx --package create-project-calavera create-project-calavera -- --help`;
that command shape is a package-runner probing mistake, not the recommended
Calavera workflow. MCP registrations launch `create-project-calavera-mcp`
directly and should not add `--help`.

Then ask the agent to inspect the project before composing a recipe:

```text
Use Calavera for this project. First verify that the Calavera MCP tools are available. If they are not available, stop and help me configure the MCP server before composing or applying anything. Once the tools are available, inspect the current project for existing tooling and possible config conflicts, list the available profiles, integrations, and AI artifacts, compose a recipe, validate and explain it, show me the dry-run result, and apply it only after I approve.
```

The approval boundary is the dry run. Agents should call `dry_run_apply`, show
the proposed file changes, package scripts, dependencies, and AI artifacts, then
call `apply_recipe` only after explicit approval. The result reports in `managed`
whether Calavera manages the project. When it is `false`, `removals` lists each of
Calavera's own files that `apply_recipe` removes at its end. Agents should show
each entry before approval, say that the MCP tools and the recipe are gone
afterward, and show each entry that `apply_recipe` returns as `kept` or `failed`.
If the MCP transport closes or reports `-32000` during or immediately after
`apply_recipe`, agents should treat the apply outcome as unknown instead of
failed. Inspect `calavera.config.json`, `.calavera/state.json`, generated files,
and package metadata before retrying the apply. In a project that Calavera does
not manage, a finished apply has removed the first two. A
`.calavera/state.json` that is still there can also mean that the tooling is
installed and only the removal of Calavera's files is not finished.
Agents should not hand-write or edit the files that `dry_run_apply` lists;
`apply_recipe` or `create-project-calavera apply`
creates them after approval.
Each entry of `result.autoInstalledArtifacts` names an artifact that apply
locks before it applies the recipe. Its `filesAlreadyMatch` field is `true`
when the files in the project already match the version apply locks, for
example after a bootstrap installed the skill before the project had a lock.
Apply then writes none of that artifact's files, and `changes` lists each of
them with `type: "unchanged"`. In a managed project, apply still locks the
version, stores the package under `.calavera/packages/`, and records the artifact
in `.calavera/state.json`. The
`apply --dry-run --json` output carries the same field.

If inspection finds likely conflicts, the agent should pause before applying
changes and list each conflict as either a hard stop or a migration decision the
user can still approve. When adoption still looks possible, use `dry_run_apply`
to show the concrete impact before asking whether to continue.

## Start A New Vite+ Project With `--new`

When the project does not exist yet, `--new` runs `vp create` and then runs the
`--init` bootstrap in the directory Vite+ scaffolded. Run it from the parent
folder:

```bash
npm create project-calavera -- --new
```

Vite+ owns every question and every file the scaffold writes. Calavera starts
`vp create` with the terminal attached, so Vite+ asks its own questions
(template, target directory, and the rest), and Calavera does not answer them.
Vite+ uses the package manager of the runner Calavera starts, unless
`--package-manager` is forwarded after `--new`. When `--new` runs inside an
existing project, Vite+ uses the package manager it detects there unless
`--package-manager` is forwarded. When that project's `package.json` has no
`packageManager` or `devEngines.packageManager` field and its folder has no
lockfile or package-manager configuration file that Vite+ reads (an `.npmrc`
does not count), Vite+ detects none and uses the runner's package manager, as it
does outside a project. Inside a
monorepo, Vite+ uses the package manager it detects for the monorepo even when
`--package-manager` is forwarded. A `VP_PACKAGE_MANAGER` environment variable
overrides all of these. Vite+ asks for the package manager only when none of
these decides it: no `VP_PACKAGE_MANAGER`, no forwarded `--package-manager`, no
package manager detected, and no runner that Vite+ recognizes
(`npm_config_user_agent` is unset, or the name before its first `/` is not
`npm`, `pnpm`, `yarn`, or `bun`). The prompt preselects pnpm. When Vite+ does
not ask, because `--no-interactive` is forwarded or, unless `--interactive` is
forwarded, `CI` is set or stdin is not a terminal, it uses pnpm without asking.
This order was checked against Vite+ 1.6.0 and 1.7.0. Under `--new`, Vite+
recognizes the runner, because Calavera removes the inherited
`npm_config_user_agent` and each of its runners then sets its own value, which
names the runner's package manager. The exception is a
`user-agent` setting in an `.npmrc` file, which the npm runner uses instead.
Vite+ also installs the project's dependencies; that step needs network access
and cannot be skipped.

`--new` ends Calavera's own flags. Every token after it goes to `vp create`
unchanged, including a `--` that introduces template options, so Calavera flags
such as `--yes`, `--dry-run`, `--package-manager`, and
`--mcp-harness` go before `--new`. `npm create` still needs its `--` separator
before Calavera flags:

```bash
npm create project-calavera -- --new vite:library --no-interactive --package-manager pnpm
```

The pnpm, Yarn, and Bun launchers take `--new` directly, for example
`pnpm dlx create-project-calavera --new vite:library`.

`--new` starts a project that Calavera does not manage, so its first apply removes
Calavera's own files. To start a project that Calavera manages, put `--managed`
before `--new`:

```bash
npm create project-calavera -- --managed --new vite:library
```

Calavera records the choice in `.calavera/state.json` right after `vp create`,
before it copies a recipe or runs the bootstrap. After `--new`, `--managed` would
go to Vite+, so Calavera stops before anything runs and prints the command in the
right order. In a workspace, the new project takes the mode of the workspace:
`--new` starts a managed project in a managed workspace, and `--managed --new`
stops after `vp create` in a workspace that Calavera does not manage.

Before it starts `vp create`, Calavera shows the exact command and working
directory, states what Vite+ may do, and asks for confirmation. The answer
defaults to no. When Calavera cannot ask, because stdin is not a terminal, `CI`
is set, or `--no-interactive` is forwarded to `vp create` as in the example
above, it refuses to start `vp create` until you confirm with `--yes` before
`--new`:

```bash
npm create project-calavera -- --yes --new vite:library --no-interactive --package-manager pnpm
```

`--dry-run` before `--new` prints the confirmation text and the command, and
runs nothing. Calavera's dry run cannot preview what Vite+ writes.

Calavera runs `vp create` through the package manager given with
`--package-manager` before `--new`. When none is given, it uses the package
manager that started Calavera: when pnpm started Calavera, `vp create` runs
through pnpm. Calavera reads that package manager's name from the
`npm_config_user_agent` environment variable, as Vite+ does. Calavera requires
Yarn 2 or later. Under Yarn 1, Calavera stops and names the commands to use
instead. Calavera falls back to npm when the variable is unset or empty, names
another program, or names a Yarn whose version it cannot read, and when a
project's `.npmrc` makes it name Yarn 1 while npm started Calavera. The runners are
`npm create vite-plus@latest --`, `pnpm dlx create-vite-plus@latest`,
`yarn dlx create-vite-plus@latest` (Yarn 2 or later), and
`bunx create-vite-plus@latest`. Each one runs `create-vite-plus`, the entry
point Vite+ provides for starting a project. Outside an existing project, the
runner's package manager becomes the project's package manager, unless you
forward `--package-manager` after `--new`, which Vite+ then uses instead. The
confirmation and `--dry-run` output describe how Vite+ chooses the package
manager.
Vite+ 1.0.0
requires Node.js `^22.18.0 || ^24.11.0 || >=26.0.0`. Whichever runner it
uses, Calavera removes `npm_config_package` and `npm_config_call` from the
environment it gives `vp create`. npm sets them when Calavera itself was started
with `npx --package`, `npm exec --package`, or `npx -c`. Passed on,
`npm_config_package` makes npm look inside create-project-calavera for the
command it should start, either `create-vite-plus` or the `create-vite` that
Vite+ starts for the template, and `npm_config_call` makes
`npm create vite-plus@latest` run Calavera's own command line again. Calavera
also removes `npm_config_user_agent`, because Vite+ reads it to choose the
project's package manager, and `npm create` and `bunx` pass an inherited value
on. The runner then sets its own value, so Vite+ follows the runner Calavera
chose, also when Calavera falls back to npm, for example under an unrecognized
launcher, and when
`--package-manager npm` or `bun` before `--new` names another package manager
than the one that started Calavera. Every other variable passes through
unchanged.

Calavera continues into the bootstrap only when `vp create` exits with code 0
and Vite+ detection reports `managed` for the scaffolded directory. That
directory is the forwarded `--directory`, or otherwise the one directory whose
`package.json` is new or changed. Any other outcome, including a canceled
scaffold, stops with the exit code, the directory, and the detection finding.
After a stop, Calavera writes nothing more and removes nothing; the directory may
hold a partial scaffold that belongs to Vite+.

After the bootstrap, Calavera prints a summary in labeled groups separated by
blank lines. "Changes" lists each file the bootstrap wrote, updated, or skipped,
once, including `.calavera/state.json`, Calavera's record of the files it
manages. A file that is already up to date, such as the Calavera skill or
`.coderabbit.yaml` on a second run, is listed as skipped; only
`.calavera/state.json` is left out when it is already up to date. When the
recipe given with `--config` does not select `skill-calavera`, "Changes" lists
`.agents/skills/calavera` as skipped with the reason
`<recipe> does not select skill-calavera.`, and the bootstrap writes no
`.coderabbit.yaml` and no `.calavera/state.json`, so neither appears. "Notes" says where installed skills live and what you still need to do by
hand, such as removing old guidance from `AGENTS.md` or setting up MCP from the setup
notes, each of which "Changes" lists. "Next steps" follows, and "Next prompt" comes last:
the agent prompt alone on one line between blank lines, so you can copy all of
it into your agent as one message.

`--new` runs in the parent folder, and Calavera cannot change your shell's
directory, so the first next step is the `cd` into the new project. The agent
prompt is used once that directory is open in your agent, so it comes after
that step. A new project has no recipe yet, and Calavera changes nothing until
it has one, so the next-steps block names both ways to get one: the agent
prompt printed below it, or the hosted Composer. The commands that preview and
apply a recipe appear only after the step that saves one. For a project
scaffolded into `/home/me/code/my-lib` whose `package.json` names pnpm, the
block reads:

```text
Next steps:
First, change into the new project:
  cd /home/me/code/my-lib
Your project needs a recipe before Calavera changes anything.
  Either: open /home/me/code/my-lib in your agent and use the prompt below.
  Or: compose one at https://calavera.schalkneethling.com/ and save
      calavera.config.json into /home/me/code/my-lib, then:
        pnpm dlx create-project-calavera apply --dry-run
        pnpm dlx create-project-calavera apply
```

The commands match the scaffolded project's package manager. `--init` runs
inside the project, so it prints the same block without the `cd` step, and
`--init --json` returns the same lines, without the heading, as a `nextSteps`
array. When the project already has `calavera.config.json`, the block names that
file and the preview and apply commands instead. The `--new` dry run and every
stop print no block.

When you composed a recipe before the project existed, hand it to `--new` with
`--config` before `--new`, like `--yes` and `--dry-run`:

```bash
npm create project-calavera -- --config ~/Downloads/calavera.config.json --new vite:library
```

Calavera reads and validates the recipe before it starts `vp create`. A missing
file or an invalid recipe is refused, and nothing runs or is written. After
`vp create` exits with code 0 and Vite+ detection reports `managed`, Calavera
copies the file byte for byte to `calavera.config.json` in the scaffolded
directory, runs the bootstrap, and prints `Copied <source> to <target>/calavera.config.json.`
The bootstrap follows that recipe: it installs the base Calavera skill only when
the recipe selects `skill-calavera`, and otherwise writes no skill, no
`.coderabbit.yaml`, and no `.calavera/state.json`. The `--dry-run` confirmation
says which of the two applies. If the bootstrap fails after the scaffold, the
command it tells you to run again passes `--config calavera.config.json`, so
the retry follows the same recipe.
The next-steps block then names the copied file:

```text
Next steps:
First, change into the new project:
  cd /home/me/code/my-lib
Your project has a recipe at /home/me/code/my-lib/calavera.config.json. Calavera has not applied it.
  Preview it, then apply it after you approve the preview:
    pnpm dlx create-project-calavera apply --dry-run
    pnpm dlx create-project-calavera apply
```

Calavera copies the recipe; it never applies it. A canceled, failed, or
unmanaged scaffold copies nothing. Calavera does not replace a
`calavera.config.json` that is already in the scaffolded directory; it stops
instead. `--dry-run` validates the recipe and names the planned copy in the
confirmation text.

`--new` refuses to run where a `package.json` already exists, because a project
already exists there; use `--init` instead. It also refuses `--init` and `--json`
alongside it.

The separate flow stays available for other scaffolds and existing projects:
run `vp create` or any other scaffold yourself, change into the project, and run
`npm create project-calavera -- --init`.

## Rich CLI Flow

Use the interactive CLI when you want to choose the profile, integrations,
package manager, and bundled AI artifacts yourself:

```bash
npm create project-calavera init
```

That writes `calavera.config.json`. Review the file, then preview and apply from
the same project root:

```bash
npm create project-calavera apply -- --dry-run
npm create project-calavera apply
```

For scripted composition, pass ids or labels:

```bash
npm create project-calavera init -- --profile default --package-manager pnpm --tool stylelint-order
```

`init` is the recipe composer. `--init` is the agent bootstrap flag. The names
are close because npm create treats `init` as the package command and requires
`-- --init` when forwarding a flag to the package.

In a project that Calavera does not manage, apply removes
`calavera.config.json` at its end. Run `init` again to add tooling later.

## Web UI Flow

Use the hosted composer or local Vite app when you prefer a browser surface:

- Hosted: [https://calavera.schalkneethling.com](https://calavera.schalkneethling.com)
- Local: `npm run web:dev`

Choose a profile, package manager, integrations, and AI artifacts. Save or
download `calavera.config.json`, move it into the project root if needed, then
run the displayed package-manager command from that project folder.

The browser can compose and download recipes. It cannot inspect your local
project, dry-run filesystem changes, install dependencies, or apply the recipe.
Use the CLI or standard MCP server for those project-local steps.

## Package-Manager Commands

Use the package manager you selected for the recipe:

| Package manager | Optional agent bootstrap                  | Preview saved recipe                               | Apply approved recipe                    |
| --------------- | ----------------------------------------- | -------------------------------------------------- | ---------------------------------------- |
| npm             | `npm create project-calavera -- --init`   | `npm create project-calavera apply -- --dry-run`   | `npm create project-calavera apply`      |
| pnpm            | `pnpm dlx create-project-calavera --init` | `pnpm dlx create-project-calavera apply --dry-run` | `pnpm dlx create-project-calavera apply` |
| Yarn            | `yarn dlx create-project-calavera --init` | `yarn dlx create-project-calavera apply --dry-run` | `yarn dlx create-project-calavera apply` |
| Bun             | `bunx create-project-calavera --init`     | `bunx create-project-calavera apply --dry-run`     | `bunx create-project-calavera apply`     |

Run these commands from the folder that contains `calavera.config.json`.
Bootstrap is optional and useful for agent-led work. The dry run is the review
step. Apply is the step that writes files, may install dependencies, and removes
Calavera's own files from a project that Calavera does not manage. The
extra `--` appears only in npm commands because npm create needs it before
forwarded flags; the `dlx` and `bunx` commands do not.

## MCP And WebMCP

The standard MCP server is the agent-native project workflow. It exposes
project inspection, Baseline lookup, recipe composition, and project-local
apply tools:

1. `inspect_project`
2. `artifact_status`
3. `list_profiles`
4. `list_integrations`
5. `describe_integration`
6. `list_ai_artifacts`
7. `list_baseline_targets`
8. `describe_baseline_target`
9. `search_baseline_features`
10. `recommend_baseline_target`
11. `compose_recipe`
12. `validate_recipe`
13. `explain_recipe`
14. `dry_run_apply`
15. `apply_recipe`

WebMCP, which the Composer registers through
`document.modelContext.registerTool`, exposes the browser-safe subset:
Baseline lookup, recipe composition, and recipe download, but not project
inspection or apply:

1. `list_profiles`
2. `list_integrations`
3. `describe_integration`
4. `list_ai_artifacts`
5. `list_baseline_targets`
6. `describe_baseline_target`
7. `search_baseline_features`
8. `recommend_baseline_target`
9. `compose_recipe`
10. `validate_recipe`
11. `explain_recipe`
12. `download_recipe`

Use standard MCP when the agent can run from the project root. Use WebMCP when
the agent is helping compose a recipe in the browser and the user will download
the file before applying it locally.

## Examples

New Vite project:

```bash
npm create vite@latest my-app
cd my-app
npm create project-calavera -- --init
```

New Vite+ project in one command, from the parent folder:

```bash
npm create project-calavera -- --new
```

New Vite+ project in two steps:

```bash
vp create
cd <created-project>
npm create project-calavera -- --init
```

See [`docs/vite-plus.md`](./vite-plus.md) for the `--new` command that starts
this same pair of steps in one confirmation, and for what Calavera adds to a
`vp create` project.

Other scaffold or existing project:

```bash
cd <project-root>
npm create project-calavera -- --init
```

In every case, compose the recipe through an agent, the rich CLI, or the web UI;
review the dry-run output; then apply the approved recipe from the project root.

## Related Docs

- [README](../README.md)
- [AI adapter guidance](./ai-adapter-guidance.md)
- [Vite+ awareness and delta workflows](./vite-plus-and-delta-mode.md)
- [Template and agent composition path](./create-template-and-agent-composition.md)
