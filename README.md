# create-project-calavera

[![skills.sh](https://skills.sh/b/schalkneethling/create-project-calavera)](https://skills.sh/schalkneethling/create-project-calavera)

[Project Calavera](https://github.com/schalkneethling/create-project-calavera/)
is an open-source CLI tool that scaffolds linters, formatters, AI tooling such
as agent skills, hooks, and subagents, and other common
project infrastructure for web projects. It works standalone for vanilla
JavaScript, TypeScript, and library projects, and it works as a complement to
framework scaffolding tools like Vite+ and `vp create`, giving any project a
consistent, repeatable setup through a single recipe file.

See [`docs/vite-plus.md`](docs/vite-plus.md) for the litmus test and a full
statement of what Calavera adds to a `vp create` project and what it leaves to
Vite+.

## What Stays In Your Project

By default, Calavera does not stay. `apply` installs the tooling your recipe
selects and then removes Calavera's own files: the recipe, `.calavera/`,
`CALAVERA.md`, the section in `AGENTS.md` that points to it, the Calavera skill,
the MCP registration, a `.coderabbit.yaml` that Calavera created, and the marker
comments. The tooling is yours from then on.

A project that Calavera manages keeps those files, so later commands can update
the tooling and notice your edits. Only a new project can start that way, with
`--managed` before `--new`:

```bash
npm create project-calavera -- --managed --new
```

|                          | Not managed (the default)                                      | Managed                                                    |
| ------------------------ | -------------------------------------------------------------- | ---------------------------------------------------------- |
| How it starts            | `--new`, or any project that already exists                    | `--managed --new`                                          |
| After `apply`            | Your tooling, and nothing of Calavera's                        | Your tooling, the recipe, and `.calavera/`                 |
| To add tooling later     | Compose a recipe for the new tools and apply it                | Edit the recipe, or use `apply --tool`, and apply it again |
| `update` and `artifacts` | `update` and `artifacts install`, `update`, and `migrate` stop | All commands work                                          |
| To leave                 | Nothing to do                                                  | [`eject`](#stop-calavera-managing-a-project)               |

`apply --dry-run` says which of the two applies, and in a project that Calavera
does not manage, it lists each file that apply removes. Apply asks before it
removes anything that was there before the run, unless a dry run listed it.
Without a terminal, or with `--json`, it needs that dry run or `--yes`, which
also approves the removal of the recipe. If you want to keep the recipe, save a
copy outside the project, or pass one that lies outside with `--config`, which
apply never removes.

When something cannot be removed, or changed while apply was working, the
tooling is installed, apply names what is left, and it exits with status 1. Do
what its message says, which is to run `eject` in most cases.

A project that an earlier Calavera release applied stays managed, as long as its
records are there: `.calavera/state.json` with a profile or installed tooling, or
`.calavera/artifacts.lock.json` with an entry. Commit both files. In a clone
without them, Calavera cannot know, and the next apply removes the recipe. No
command brings an existing project under management. A workspace is managed or
not as a whole, so one managed folder in it makes every folder managed. When
Calavera cannot tell, for example because a state file cannot be read, the
commands that change something stop and name the file. The decision records are
[ADR-0030](docs/adr/0030-a-project-is-managed-by-calavera-or-not.md) and
[ADR-0035](docs/adr/0035-not-managed-is-the-default.md).

## MCP-First Agent Flow

Use Calavera after a project already exists, whether it came from `vp create`,
Vite, another scaffold tool, or a manually maintained repository. To start a new
Vite+ project and bootstrap it in one command, run
`npm create project-calavera -- --new` from the parent folder instead of steps 1
and 2. Vite+ asks its own questions and writes the scaffold; see
[`--new`](docs/agent-first-calavera-workflow.md#start-a-new-vite-project-with---new)
for details.

After `--new` or `--init`, Calavera prints the next steps, then the agent
prompt. `--new` cannot change your shell's directory, so its first step is the
`cd` into the new project. The project needs a recipe before Calavera changes
anything, so the block offers the agent prompt or the hosted Composer, and it
shows the commands that preview and apply a recipe only after the step that
saves one. After `--new`, from the parent folder, it reads:

```text
Next steps:
First, change into the new project:
  cd /home/me/code/my-app
Your project needs a recipe before Calavera changes anything.
  Either: open /home/me/code/my-app in your agent and use the prompt below.
  Or: compose one at https://calavera.schalkneethling.com/ and save
      calavera.config.json into /home/me/code/my-app, then:
        npm create project-calavera apply -- --dry-run
        npm create project-calavera apply
```

`--init` runs inside the project, so it prints the same block without the `cd`
step; `--init --json` returns it, without the heading, as a `nextSteps` array.

The first apply then removes Calavera's own files, because Calavera does not
manage a project that `--new` starts. To have Calavera manage it, put `--managed`
before `--new`: `npm create project-calavera -- --managed --new`. A workspace has
one mode, so in a workspace that Calavera manages, `--new` starts a managed
project too, and in one that it does not manage, `--managed --new` stops after
`vp create` and names what to do.

If you composed a recipe first, pass it with `--config` before `--new`:
`npm create project-calavera -- --config ~/Downloads/calavera.config.json --new`.
Calavera validates the recipe before `vp create` runs, copies it into the
scaffolded project as `calavera.config.json`, and prints the preview and apply
commands for it. It does not apply the recipe. The bootstrap that follows
installs the base Calavera skill only when the recipe selects `skill-calavera`;
otherwise it installs no skill and writes no `.coderabbit.yaml` and no
`.calavera/state.json`, and its summary lists the skill as skipped. The
`--dry-run` confirmation says which applies.

1. Open the project directory.
2. Run `npm create project-calavera -- --init`.
3. Choose exactly one project-local MCP host when prompted: Claude Code, Codex,
   Cursor, OpenCode, or skip/manual.
4. Restart or reload the agent session if your MCP host does not discover new tools dynamically.
5. Confirm the Calavera MCP tools are exposed: `inspect_project`, `artifact_status`, `list_profiles`, `list_integrations`, `describe_integration`, `list_ai_artifacts`, `list_baseline_targets`, `describe_baseline_target`, `search_baseline_features`, `recommend_baseline_target`, `compose_recipe`, `validate_recipe`, `explain_recipe`, `dry_run_apply`, and `apply_recipe`.
6. Start the agent from the project root.
7. Agent prompt: `Use Calavera for this project. First verify that the Calavera MCP tools are available. If they are not available, stop and help me configure the MCP server before composing or applying anything. Once the tools are available, inspect the current project for existing tooling and possible config conflicts, list the available profiles, integrations, and AI artifacts, compose a recipe, validate and explain it, show me the dry-run result, and apply it only after I approve.`

Find the equivalent commands for your package manager in the
[agent-first command table](#agent-first-command-table).

### Agent-First Command Table

| Package manager | Bootstrap agent guidance                  | Preview apply                                      | Apply recipe                             |
| --------------- | ----------------------------------------- | -------------------------------------------------- | ---------------------------------------- |
| npm             | `npm create project-calavera -- --init`   | `npm create project-calavera apply -- --dry-run`   | `npm create project-calavera apply`      |
| pnpm            | `pnpm dlx create-project-calavera --init` | `pnpm dlx create-project-calavera apply --dry-run` | `pnpm dlx create-project-calavera apply` |
| Yarn            | `yarn dlx create-project-calavera --init` | `yarn dlx create-project-calavera apply --dry-run` | `yarn dlx create-project-calavera apply` |
| Bun             | `bunx create-project-calavera --init`     | `bunx create-project-calavera apply --dry-run`     | `bunx create-project-calavera apply`     |

In a project that Calavera does not manage, the apply command also removes
Calavera's own files at its end. The preview lists them. See
[What stays in your project](#what-stays-in-your-project).

To apply a recipe saved outside the project, such as one downloaded from the
[Web Composer](#web-composer), run these commands from the project root and pass
the recipe with `--config <path>`:

| Package manager | Preview a downloaded recipe                                                                  | Apply a downloaded recipe                                                          |
| --------------- | -------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- |
| npm             | `npm create project-calavera apply -- --config ~/Downloads/calavera.config.json --dry-run`   | `npm create project-calavera apply -- --config ~/Downloads/calavera.config.json`   |
| pnpm            | `pnpm dlx create-project-calavera apply --config ~/Downloads/calavera.config.json --dry-run` | `pnpm dlx create-project-calavera apply --config ~/Downloads/calavera.config.json` |
| Yarn            | `yarn dlx create-project-calavera apply --config ~/Downloads/calavera.config.json --dry-run` | `yarn dlx create-project-calavera apply --config ~/Downloads/calavera.config.json` |
| Bun             | `bunx create-project-calavera apply --config ~/Downloads/calavera.config.json --dry-run`     | `bunx create-project-calavera apply --config ~/Downloads/calavera.config.json`     |

In a project that Calavera does not manage, apply reads the recipe where it is.
It neither copies nor removes it. In a project that Calavera manages, apply
copies the recipe, byte for byte, into the project root as
`calavera.config.json`, so later commands such as `apply`, `update`, `doctor`,
and `clean` find it without `--config`. The dry run lists the copy and does not
make it; when the recipe selects an artifact, it writes only
`.calavera/tmp/apply-plan.json` and that folder's `.gitignore`, as every dry run of such a recipe does. In every project, the project root is the current directory, and it must contain a
`package.json`: without one, apply refuses and names the directory instead of
offering to create `package.json`. When a managed project already has a different
`calavera.config.json`, apply stops without writing anything, because it never
replaces a project's recipe.
When apply asks for a value that the recipe does not record, in a managed project it writes the
recipe with that value to `calavera.config.json` instead of an exact copy, and
leaves the downloaded file unchanged. A `--config` path inside the project, such
as `recipes/team.json`, is used where it is and is not copied. In a project that Calavera does not
manage, apply removes that file at its end, like a `calavera.config.json`.
`update --config <path>`, which works only in a managed project, treats a recipe saved outside the project the same
way: it copies the recipe into the project root, with the same checks, before it
applies it.

`npm create` needs the `--` separator before Calavera flags such as `--init`
and `--dry-run`. Do not use `npm create project-calavera --init`; npm treats
`--init` as its own option and Calavera falls back to the recipe CLI.
Calavera requires Yarn 2 or later. Under Yarn 1, Calavera stops and names the
commands to use instead.

Direct binary launchers such as `npx --package` do not need an extra `--` before
Calavera flags: use
`npx --package create-project-calavera create-project-calavera --help`, not
`npx --package create-project-calavera create-project-calavera -- --help`.
MCP server registrations launch `create-project-calavera-mcp` directly and
should not add `--help`.

Yarn 4.18.1 does not install a package version until the version is older than
its [`npmMinimalAgeGate`](https://yarnpkg.com/configuration/yarnrc#npmMinimalAgeGate)
setting, which defaults to one day. Until a new Calavera release is that old,
`yarn dlx create-project-calavera` runs the previous release, and a command that
names the new release, such as
`yarn dlx --package create-project-calavera@<version> create-project-calavera-mcp`,
stops with `All versions satisfying "<version>" are quarantined`. The gate also
applies to Vite+ when `--new` runs `yarn dlx create-vite-plus@latest`. To get a
new release during that time, turn the gate off for one command, for example
`YARN_NPM_MINIMAL_AGE_GATE=0 yarn dlx create-project-calavera --init` in Bash or
Zsh. Yarn reads a setting from an environment variable named `YARN_` followed by
the setting name in snake case, and the variable replaces the global
`npmMinimalAgeGate` value from `.yarnrc.yml` for that command only. The
`--no-time-gate` flag exists only on `yarn add` and `yarn up`, not on
`yarn dlx`.

The MCP server registration that `--init` writes names the Calavera release that
ran, and your agent starts it without that variable. If you turned the gate off
for `--init`, the server therefore fails to start until the release is one day
old. To avoid this, exempt Calavera from the gate instead by adding it to
[`npmPreapprovedPackages`](https://yarnpkg.com/configuration/yarnrc#npmPreapprovedPackages)
in your `.yarnrc.yml`:

```yaml
npmPreapprovedPackages:
  - create-project-calavera
```

Agents should treat `dry_run_apply` as the approval boundary. They should show
the package manager, integrations, dependency packages and their install
command, inspection findings,
omitted script explanations, ownership notes, file changes, and AI artifact
changes before calling `apply_recipe`. When `managed` in the dry run is `false`,
they should also show each entry in `removals`, the files of Calavera's that
`apply_recipe` removes, and say that the MCP registration goes with them.
If MCP tools are not exposed, agents should configure or repair MCP setup first;
they should not inspect npm cache internals or import Calavera source files from
package cache paths as a substitute for MCP setup.

If the agent finds likely conflicts, it should pause and list whether each one
is a hard stop or a migration decision the user can still approve. A dry run is
the best next step when adoption is still possible and the user wants to see the
impact.

When the recipe selects an artifact, `--force` would replace something of
yours, or apply would remove something of Calavera's, the dry run (`apply --dry-run`,
`update --dry-run`, or `dry_run_apply`) writes the apply plan,
`.calavera/tmp/apply-plan.json`, with a `.gitignore` that keeps that folder out
of Git, and nothing else. The plan records the artifact
versions, the replacements, and the removals the dry run showed, so the apply that follows
installs exactly those versions and replaces and removes only those items. When `apply_recipe` stops on the plan, because the recipe, the
artifact lock, or an item to replace or remove changed since the dry run, the agent runs `dry_run_apply` again
and asks the user to approve the new result before it retries. Any other
dry run writes nothing, and deletes a plan an earlier dry run left. See
[Versioned artifacts](#versioned-artifacts) for how the plan works.

Compose the recipe yourself with the interactive CLI:

```bash
npm create project-calavera init
npm create project-calavera apply -- --dry-run
npm create project-calavera apply
```

`init` composes `calavera.config.json`; `-- --init` bootstraps agent guidance.

Use the web UI when you prefer browser composition. Save or download
`calavera.config.json`, then run the displayed package-manager command from the
project folder that contains the saved file.

See
[`docs/agent-first-calavera-workflow.md`](docs/agent-first-calavera-workflow.md)
for agent, CLI, web UI, MCP/WebMCP, Vite+, other scaffold, and existing-project
examples.

### Bun-managed projects and npm `devEngines`

Some starters declare Bun in `devEngines.packageManager`. npm 11 fails before
Calavera can run when `npm create` is used from one of those projects:

```text
Invalid devEngines.packageManager
Invalid name "bun" does not match "npm" for "packageManager"
```

Use the package manager declared by the project instead:

```bash
bunx create-project-calavera apply
```

The same rule applies to manual MCP server registration. Use
`bunx --package create-project-calavera@<version> create-project-calavera-mcp`
instead of `npx --package create-project-calavera@<version> create-project-calavera-mcp`
when the agent harness launches Calavera from a Bun-managed project root. The
explicit version avoids Bun dropping the non-default `create-project-calavera-mcp`
bin during ad-hoc `--package` resolution and keeps every persistent MCP
registration from floating to a later package release.

If `bunx` reports `error: bun is unable to write files to tempdir:
PermissionDenied` in a restricted agent or MCP sandbox, configure the MCP host to
set `TMPDIR` to an absolute writable directory. If Bun's package cache is also
blocked, set `BUN_INSTALL_CACHE_DIR` to an absolute writable cache directory for
that server registration.

If you intentionally want to launch through npm anyway, npm requires `--force`
to bypass its own `devEngines` preflight:

```bash
npm --force create project-calavera apply
```

## What Calavera Installs

- Linting and formatting tools
- Stylelint and CSS quality plugins
- AI skills, hooks, and agents under `.agents/`
- `package.json` scripts
- A repeatable `calavera.config.json` recipe, which stays only in a project that
  Calavera manages

Editor extensions, global apps, shell setup, and machine-level configuration are
out of scope. Install the matching editor integrations for your development
environment of choice. Calavera does not scaffold a TypeScript configuration or
a type-check script; JavaScript and TypeScript type checking comes from
`vp check` in a `vp`-managed project.

## Profiles

- **Default** (`default`): EditorConfig and Stylelint. In a `vp`-managed
  project, JavaScript and TypeScript linting comes from `vp lint`, formatting
  from `vp fmt`, and type checking from `vp check`; Calavera does not scaffold a
  linter, formatter, or TypeScript configuration for that language pair. The
  optional [TypeScript type rules](#typescript-type-rules-and-the-typescript-types-skill)
  are the one exception.
- **Minimal** (`minimal`): EditorConfig only

The Modern and Classic profiles were removed once their defaults became
identical ([ADR-0011](docs/adr/0011-collapse-profiles-to-minimal-and-default.md)).
A `calavera.config.json` that names `modern` or `classic` fails validation with
a message naming `default` as the replacement.

`explain_recipe`, `compose_recipe`, and `dry_run_apply` report whether the
project is managed by Vite+. For a `vp`-managed project they state that
JavaScript and TypeScript linting, formatting, type-checking, and testing are
provided by Vite+, not by Calavera.

## Integration Catalog

Calavera includes curated integration packs grouped by outcome:

- React Doctor
- Unused files, dependencies, and exports
- HTML validation
- CSS Baseline
- CSS property ordering
- CSS property type validation
- Environment variable schema and validation with [Varlock](https://varlock.dev)
- GitHub repository governance, security settings, and drift checks
- Mutation testing with [Stryker](https://stryker-mutator.io), for projects that Vite+ manages
- Property-based UI testing with [Bombadil](https://github.com/antithesishq/bombadil), with or without
  Vite+ (experimental)
- Property-based testing with [fast-check](https://fast-check.dev), with or without Vite+
- TypeScript type rules that check what the `typescript-types` skill teaches, with or without Vite+

React Doctor is a deterministic scanner for React codebases that complements
`vp lint` with security, performance, correctness, accessibility, bundle-size,
and architecture diagnostics. The curated JavaScript and TypeScript rule packs
that once accompanied it are gone; a Vite+ project enables Oxlint plugins in the
`lint` block of `vite.config.ts`.

The optional Knip integration adds unused-file, dependency, and export analysis
to the generated `quality` script. Calavera writes a minimal `knip.json` that
keeps Knip's default project discovery and ignores `.agents/**` and
`.calavera/**`, because project code does not import the agent files and the
extracted artifact packages that Calavera installs there. When those defaults do not fit a
project, add targeted `entry`, `project`, or `workspaces` configuration as
described in the [Knip configuration guide](https://knip.dev/overview/configuration).
Calavera treats those changes as local edits and will refuse to overwrite or
remove them automatically on a later apply or clean.

The optional HTML Validate integration adds `html-validate`, writes
`.htmlvalidate.json` with the `html-validate:recommended` and
`html-validate:document` presets, and ignores `node_modules/`, `dist/`,
`coverage/`, and `.claude/worktrees/` through `.htmlvalidateignore`. It also
adds `lint:html` to the generated `quality` script. The recommended preset already includes HTML
Validate's accessibility rules, so Calavera does not add a redundant separate
accessibility integration.

`lint:html` runs `node scripts/lint-html.mjs "**/*.html"`, a Calavera-managed
wrapper around `html-validate`. `html-validate` exits with an error when no file
matches and has no option to allow empty input, so the wrapper passes when no
HTML file matches, and otherwise runs `html-validate` with the same patterns and
exit code. With an option, such as `--stdin` or `--ext`, it runs
`html-validate` directly. A real validation error still fails `lint:html`. In the same way,
`lint:styles` and `lint:styles:fix` pass `--allow-empty-input` to Stylelint, so
`quality` passes in a project without CSS files.

Both ignore files also list `.claude/worktrees/`, where agent worktrees keep full
checkouts of other branches. Their files belong to those branches, so a lint run
that names a path there, such as `html-validate ".claude/worktrees/**/*.html"`,
does not report their errors as yours. The Stylelint integration lists
`.claude/worktrees/**` in the `ignoreFiles` of `.stylelintrc.json`.

A project without static HTML files, such as one whose HTML a server or a
Worker renders, can leave `lint:html` out of `quality` with the `quality`
option. Calavera still generates `lint:html`, and a later apply keeps the
choice, because it lives in the recipe:

```json
{
  "integrations": ["html-validate"],
  "integrationOptions": {
    "html-validate": { "quality": false }
  }
}
```

When `lint:html` is the only script `quality` would run, Calavera does not
generate `quality`. Apply removes an existing `quality` script only when
`.calavera/state.json` records that Calavera wrote that exact value, and keeps
any other value as your own, even `npm run lint:html`, which an earlier release
wrote. The dry run shows which one applies. In a project Vite+ does not manage,
Calavera also does not generate `quality` when one other script is left,
because `quality` would only repeat it; see
[Vite+ And Delta Workflows](#vite-and-delta-workflows) for what happens to an
existing `quality` then.

Validate the rendered HTML in your tests instead, with the `HtmlValidate` class
from the [HTML Validate API](https://html-validate.org/dev/using-api.html), and
assert that the report is valid. `validateString` does not read
`.htmlvalidate.json`, so pass the configuration to the constructor:

```js
import { readFile } from "node:fs/promises";
import { HtmlValidate } from "html-validate";

const config = JSON.parse(await readFile(".htmlvalidate.json", "utf8"));
const report = await new HtmlValidate(config).validateString(renderedHtml);
```

HTML Validate follows HTML semantics and Calavera deliberately leaves its
doctype and void-element style rules at their honest defaults. Oxfmt, the
formatter `vp fmt` is built on, cannot currently be configured to preserve an
uppercase `<!DOCTYPE html>` or omit the slash it adds to void elements such as
`<meta />`. Calavera does not blanket-exclude HTML from `vp fmt` or weaken HTML
Validate to hide this conflict.
Projects selecting both tools should review the formatter/validator interaction
until [Oxc issue #24645](https://github.com/oxc-project/oxc/issues/24645) is
resolved. See the [HTML Validate preset documentation](https://html-validate.org/rules/presets.html)
for the rules included by each preset.

The CSS catalog includes `stylelint-plugin-logical-css` for logical CSS
property, value, and unit checks, plus
`@schalkneethling/stylelint-plugin-css-property-type-validator` as a curated
experimental integration.

Adding a new integration should be a catalog-first change. For example, a
Stylelint plugin entry can declare its package dependency, parent `stylelint`
integration, plugin name, and default rules in `packages/cli/src/catalog.js`; the CLI then
uses that metadata when generating `.stylelintrc.json`.

See
[`docs/contributing-calavera-integration-varlock.md`](docs/contributing-calavera-integration-varlock.md)
for a contributor walkthrough based on Theo Ephraim's Varlock integration.

### Stryker mutation testing

The optional `stryker` integration sets up [Stryker](https://stryker-mutator.io) mutation testing.
Stryker makes small changes to the source code, called mutants, runs the project's tests against
each one, and reports the mutants that no test detected. It installs `@stryker-mutator/core` and
the Stryker runner plugin for the project's test runner with `vp add -D`, writes a managed
`stryker.config.json`, and adds a `test:mutation` script that runs `stryker run`. Run it with
`vp run test:mutation`. Stryker drives Vitest by default; a project that tests with `node:test`
selects the tap runner instead (see
[Projects that test with `node:test`](#projects-that-test-with-nodetest)).

`test:mutation` is not part of `quality`, and Calavera adds no CI job for it (ADR-0014, Decision 3).
A mutation run takes minutes on a real project, and Stryker exits with code 0 whatever the score,
because the config sets no `thresholds.break`. Choosing a score that fails the run is your decision;
add `thresholds` to the config when you want one. Calavera treats that as a local edit, so a later
apply stops instead of overwriting `stryker.config.json`.

The integration needs a project that Vite+ manages, because Calavera provides no JavaScript or
TypeScript test tooling to a project that has not adopted Vite+ (ADR-0009), and Stryker's Vitest runner
runs the Vitest that vite-plus installs. A dry run or apply that selects `stryker` in any other project stops before
it writes anything, and tells you to run `vp create` or `vp migrate` first. It also stops at the
root of a workspace, because the root has no tests of its own for Stryker to run: apply it in each
workspace member that has tests instead. When no file matches Vitest's default test pattern,
`**/*.{test,spec}.?(c|m)[jt]s?(x)`, the dry run warns that Stryker has no tests to run, but it does
not stop, because the Vite config can set `test.include` to other files. The dry run also names the
test runner and the settings it writes into `stryker.config.json`.

With the default Vitest runner, the managed config is:

```json
{
  "$schema": "./node_modules/@stryker-mutator/core/schema/stryker-schema.json",
  "testRunner": "vitest",
  "plugins": ["@stryker-mutator/vitest-runner"],
  "tsconfigFile": "stryker-skips-tsconfig-preprocessing.json",
  "reporters": ["clear-text", "html"]
}
```

- `testRunner` names the Vitest runner, because Stryker's default command runner can report every
  mutant of a slow test suite as a timeout, and Stryker counts timeouts as detected.
- `plugins` lists the runner, because under pnpm Stryker's default plugin lookup does not find it.
- `tsconfigFile` names a file that does not exist. This is a workaround: Stryker 10.1.1 rewrites
  the tsconfig file with a TypeScript function that TypeScript 7 removed, and `vp create` projects
  use TypeScript 7, so the run crashes with `ts.parseConfigFileTextToJson is not a function`
  ([stryker-mutator/stryker-js#6111](https://github.com/stryker-mutator/stryker-js/issues/6111)).
  A missing file makes Stryker skip that step. JSON cannot hold the `WORKAROUND` comment that marks
  workarounds in code, so this paragraph records it, and
  [#737](https://github.com/schalkneethling/create-project-calavera/issues/737) tracks its removal.

#### Projects that test with `node:test`

A project that Vite+ manages and that tests with `node:test` instead of Vitest selects Stryker's tap
runner in the recipe. The option exists only for such projects: Calavera still stops on a project
that has not adopted Vite+, whichever runner the recipe names.

You can choose the runner without editing the recipe by hand:

- In the Composer, selecting Stryker shows a test runner control. Vitest is preselected and records
  nothing in the recipe; choosing `node:test` records `integrationOptions.stryker.testRunner`.
- In an interactive `create-project-calavera apply`, Calavera asks which runner the project uses
  once, when the choice is new: the recipe selects `stryker`, records no `testRunner`, and Calavera
  does not yet manage a `stryker.config.json` in the project. A recipe that records a runner, `"vitest"`
  included, is never asked, and neither is a project where Calavera already manages
  `stryker.config.json`; then apply keeps the runner the recipe selects, Vitest when it records none.
  The interactive `init` wizard asks whenever the recipe it composes selects `stryker`, because the
  recipe it writes is where the answer is recorded. Vitest is preselected, so pressing Enter keeps the
  default. After you choose `node:test`, Calavera asks for the paths that the project's test script
  passes to `node --test`; an empty answer keeps the files that `node --test` runs by default and
  records no `testFiles`. Both commands record your answers in `calavera.config.json`. A run with
  `--yes` or `--json`, without a terminal, or, for `init`, with the `CI` environment variable set,
  never asks and keeps Vitest.
- The Calavera skill tells an agent to confirm the runner with you before the dry run.

```json
{
  "integrations": ["stryker"],
  "integrationOptions": {
    "stryker": { "testRunner": "node:test" }
  }
}
```

Apply then installs `@stryker-mutator/core` and `@stryker-mutator/tap-runner` instead of the Vitest
runner, and writes this `stryker.config.json`:

```json
{
  "$schema": "./node_modules/@stryker-mutator/core/schema/stryker-schema.json",
  "testRunner": "tap",
  "plugins": ["@stryker-mutator/tap-runner"],
  "tap": {
    "testFiles": [
      "**/{*.test,*-test,*_test,test-*,test}.{cjs,mjs,js,cts,mts,ts}",
      "**/test/**/*.{cjs,mjs,js,cts,mts,ts}"
    ],
    "nodeArgs": ["--test-reporter=tap", "-r", "{{hookFile}}", "{{testFile}}"],
    "forceBail": false
  },
  "tsconfigFile": "stryker-skips-tsconfig-preprocessing.json",
  "reporters": ["clear-text", "html"]
}
```

- `tap.testFiles` lists the files that `node --test` runs when it is given no paths, in Node.js 24
  and 26, including TypeScript files, because both strip types by default. If the project's `test`
  script passes other paths to `node --test`, record those globs in
  `integrationOptions.stryker.testFiles`, and apply writes them instead. Each glob must match test
  files, not folders, because the tap runner runs `node` on every match: write `tests/**/*.test.ts`,
  not `tests/` or `tests/**`. The dry run warns when a glob matches a folder. Each glob must also
  stay inside the project, so recipe validation rejects a glob that starts with `/` or a drive
  letter or that contains a `..` segment. `testFiles` is accepted only with
  `"testRunner": "node:test"`, because Stryker's Vitest runner reads the test files from the Vite
  config.
- The tap runner starts each test file with the `node` on the project's `PATH`. The default
  patterns include TypeScript files, which `node` runs only when it strips types by default, as
  Node.js 24 and 26 do.
- `tap.nodeArgs` starts with `--test-reporter=tap`, because the tap runner reads each test file's
  results as TAP output. Stryker then loads its coverage hook (`-r {{hookFile}}`) and runs the test
  file (`{{testFile}}`). These are the runner's defaults in 10.1.1; the config states them so that
  the dry run shows what runs.
- `tap.forceBail` is `false`, so each test file runs to its end instead of being stopped at its
  first failure. With the runner's default, `true`, Stryker stops the test process (on systems
  other than Windows, and unless `disableBail` is set), and Stryker's
  coverage hook then writes its result file into the folder the process is in at that moment. When
  a test has changed into another folder, such as a temporary project, Stryker cannot find the file
  and reports the mutant as a runtime error instead of killed. The cost is time: a test file that
  kills a mutant runs its remaining tests. Stryker still stops at the first test file that fails.
- `testRunner`, `plugins`, and `tsconfigFile` are set for the same reasons as with Vitest.

When no file matches `tap.testFiles`, the dry run warns that Stryker has no tests to run, and
`stryker run` stops with "No tests were executed" until it finds one.

The tap runner has a coverage limit. It runs each test file in a process of its own and measures
coverage only inside that process. Code that a test reaches only through a child process, such as a
test that runs the project's command-line entry point with `execFile`, does not count as covered by
that test file, even when the test checks the output. Stryker runs only the test files that cover a
mutant, which has two effects:

- A mutant in code that only such tests reach is reported as "no coverage", and Stryker does not
  test it.
- A mutant that another test file covers runs only against that file. If that file does not kill
  it, Stryker reports it as survived, although the test file that reaches it through a child
  process might have killed it.

Check those mutants by hand. Running with `--coverageAnalysis off` did not change the result with
Stryker 10.1.1. The dry run repeats this limit when the recipe selects `node:test`.

Switching a recipe from one runner to the other rewrites `stryker.config.json` and installs the
other runner plugin. Apply does not uninstall the plugin it installed before, and Knip, when the
recipe selects it, reports that plugin as unused. Remove it with
`vp remove @stryker-mutator/vitest-runner`, or `vp remove @stryker-mutator/tap-runner` after
a switch back to Vitest.

Stryker writes its sandboxes to `.stryker-tmp/`, which a failed run leaves behind, and its HTML
report to `reports/mutation/`. Apply lists both in a marked block in `.gitignore`, apart from a line
your `.gitignore` already holds, so `vp check` does not format them, and lists `reports/mutation/` in `.htmlvalidateignore` when the recipe also
selects HTML Validate (ADR-0016).

The hosted Composer offers `stryker` only when the published CLI is 6.2.0 or later. It lists the
Vite+ requirement, the `test:mutation` script, and the workspace-member scope under the Mutation
testing heading. The `notes` of `list_integrations` and `describe_integration`, and the
`explain_recipe` reason, in the MCP server carry the same three conditions.

When the recipe also selects `github-repository-controls`, the managed `.github/dependabot.yml`
gets a Dependabot group named `stryker` for `@stryker-mutator/*` in its `npm` entry. Each runner
plugin, `@stryker-mutator/vitest-runner` or `@stryker-mutator/tap-runner`, requires the exact core
version as a peer dependency, so the group lets version updates move core and the runner plugin in
one pull request (ADR-0014). Dependabot security updates are not grouped. Because
`stryker` applies in a workspace member and `github-repository-controls` at the repository root,
a monorepo does not get the group
([#889](https://github.com/schalkneethling/create-project-calavera/issues/889) tracks that gap).

### Bombadil property-based UI testing

The experimental `bombadil` integration sets up [Bombadil](https://github.com/antithesishq/bombadil),
which explores a running app in Chrome with random clicks, typing, scrolling, and navigation, and
reports any state that breaks a property. Without a specification of your own, Bombadil checks its
four default properties: no uncaught exceptions, no unhandled promise rejections, no console errors,
and no HTTP 4xx or 5xx responses. Apply installs `@antithesishq/bombadil`, with `vp add -D` in a
project that Vite+ manages and with the project's package manager elsewhere, writes the managed
runner `scripts/explore-ui.mjs`, and adds a `test:explore` script that runs it. Run it with
`vp run test:explore`, and pass a time limit with `--time-limit`, such as
`vp run test:explore --time-limit 5m`. Without Vite+, run the script with your package manager, such
as `npm run test:explore -- --time-limit 5m`. The time limit is a whole number with `s`, `m`, `h`, or
`d`, and defaults to `2m`.

The runner needs to know how to build and serve the app. In a project that Vite+ manages, it uses
`vp build` and `vp preview`, unless the recipe records other commands. In any other project, record
the commands in the recipe, because Calavera does not guess them from the framework (ADR-0037):

```json
{
  "integrations": ["bombadil"],
  "integrationOptions": {
    "bombadil": {
      "build": ["next", "build"],
      "serve": ["next", "start", "--hostname", "127.0.0.1", "--port", "{port}"],
      "path": "/"
    }
  }
}
```

- `serve` is required. It is a list of one command and its arguments, and starts a server that
  answers over HTTP on `127.0.0.1`. The runner replaces `{port}` with a free port, so two worktrees
  do not share a server. For a server that reads its port from the environment, use `env`, as in
  `["env", "PORT={port}", "node", "server.js"]`. The command must stay in the foreground until the
  runner stops it. The runner cannot stop a server that the command detaches, so that server keeps
  running.
- `build` is optional and has the same form. Leave it out when the server needs no build. `next build`
  also checks types, so a type error stops the exploration.
- `path` is optional and defaults to `/`. Set it for an app served under a base path. It starts with
  a single `/`.

The runner starts the commands without a shell, so each argument arrives as you wrote it, and nothing
in it is expanded. The `test:explore` script puts the binaries of the project's dependencies on the
`PATH`. The runner requests the URL until the server answers, and an error status counts as an
answer, because Bombadil reports it. When the server exits, or does not answer within 60 seconds, the
runner stops with code 1 and prints the server's output. The dry run shows the recorded commands.
Neither the dry run nor apply runs them.

With recorded commands, the runner uses them in a project that Vite+ manages too, so a project that
adopts Vite+ later keeps its commands until you remove them from the recipe.

Without recorded commands, the runner builds the app with `vp build`, serves the build with
`vp preview --host 127.0.0.1 --port 0` on a port the operating system picks, and runs
`bombadil browser test --headless --exit-on-violation` against the whole URL that `vp preview`
prints, so a `base` in the Vite config is kept. It calls `vp build`, not the project's `build`
script, because the script that `vp create` writes runs `tsc` first, and `vp check` already reports
type errors. A `preview.open` setting in the Vite config also opens a browser window, and the runner
leaves it as you set it.

When Bombadil exits, and on Ctrl+C or SIGTERM, the runner stops the server and Bombadil's Chrome. It
exits with Bombadil's code: 0 when the time limit passes with no violation, 2 on a violation, and 1
on any other error, including a failed build, a server that fails, or a preview that prints no URL
within 30 seconds. Bombadil also ends with 1 and `no actions available` when a page offers nothing to
do inside the app, such as a page whose links all leave it. Ctrl+C exits with 130 and SIGTERM with 143.

Each run writes its trace to `bombadil/traces/explore.bin`, replacing the previous one, and prints
the command that inspects it and the command that reproduces the run. Apply lists
`bombadil/traces/` in a marked block in `.gitignore`, unless the file already holds that line
(ADR-0016).

Calavera writes no specification. To check properties of your own, create `bombadil/spec.ts`, and
the runner passes it to Bombadil. Calavera never writes or records that file. The runner looks for
`bombadil/spec.ts` alone, so a `spec.js` is not passed. To keep the default properties next to your
own, start the file with this line:

```ts
export * from "@antithesishq/bombadil/browser/defaults";
```

`scripts/explore-ui.mjs` is a managed file: after a local edit, apply stops instead of overwriting
it. To replace your version with Calavera's, run `apply --dry-run --force`, review what it lists, and
then run `apply --force`.

`test:explore` is not part of `quality`, and Calavera adds no CI job for it (ADR-0027, Decision 3).
An exploration takes minutes and is random: a run that passes says only that this run found
nothing, so a pull request gate would pass or fail by chance.

In a project that Vite+ does not manage, a dry run or apply that selects `bombadil` without a `serve`
command stops before it writes anything, and shows an example to record. It also stops at the root of
a workspace, which serves no app of its own: apply it in each app member instead. When the runner uses
`vp build` and `vp preview` and the project has no `index.html` at its root, the dry run warns that
Bombadil may have no page to explore, but it does not stop, because a Vite config can name another
entry.

Bombadil runs on macOS on Apple silicon and on Linux on x64 and arm64, and drives the Chrome
installed on the machine. The dry run says so before apply. It does not stop on another platform,
because a recipe applied there can still run on a Linux CI machine or a colleague's Mac. On any
other platform, such as Windows or macOS on Intel, `test:explore` stops with
"bombadil: unsupported platform" before it builds anything.

The integration is `experimental`, because Bombadil is before 1.0 and its specification API may
change between minor versions (ADR-0027, Decision 6).

The hosted Composer offers `bombadil` only when the published CLI is 7.2.0 or later. It marks it
Experimental and lists what the runner needs, the `test:explore` script, the platforms, and the
workspace-member scope under the Property-based UI testing heading. The Composer has no fields for
the commands, which need CLI 8.2.0 or later, so add them to the recipe that you download. The
`notes` of `list_integrations` and `describe_integration` and the `explain_recipe` reason in the MCP server
build the same conditions from the catalog entry. The Calavera skill tells an agent to show them,
and a test keeps its Bombadil guidance in step with the catalog entry.

### fast-check property-based testing

The optional `fast-check` integration installs [fast-check](https://fast-check.dev) as a development
dependency, so the project's own tests can state a rule that must hold for every input and let
fast-check generate the inputs. When a rule fails, fast-check shrinks the input to a minimal one
that still fails and prints the seed that replays the run. Write each property inside an ordinary
`async` test with `await fc.assert(fc.property(...))`: Vitest properties run in `vp test` or `vitest
run`, and `node:test` properties run in `node --test`. The same package serves both runners, because
fast-check imports no test runner (ADR-0028, Decision 3).

Apply writes nothing else: no script, no configuration, no `.gitignore` line, and no starter test.
Properties are tests, so they run wherever the project's tests already run, and `quality` gains no
step for them (ADR-0028, Decision 4). To change how many inputs a property checks, pass
`numRuns` to that property's `fc.assert`. The frontend testing skill's
`references/property-based-testing.md` shows how to write a first property that can fail.

The integration works with or without Vite+ (ADR-0037, Decision 1). In a project that Vite+
manages, apply installs `fast-check` with `vp add -D`. In any other project, it uses the project's
own package manager. It stops at the root of a workspace, which has no tests of its own: apply it in
each workspace member instead.

Import fast-check as a namespace, with `import * as fc from "fast-check"`, because fast-check 5 has
no default export. fast-check 5 also needs Node.js 22.12 or later.

In a project that Vite+ manages, `apply` with `fast-check` was run under Yarn 4 through `vp add`
([#1502](https://github.com/schalkneethling/create-project-calavera/issues/1502)), and
`vp add -D fast-check` under pnpm, npm, and Bun (ADR-0028). In a project without Vite+, it was run
with npm, pnpm, Yarn 4, and Bun
([#1659](https://github.com/schalkneethling/create-project-calavera/issues/1659)).

The hosted Composer offers `fast-check` only when the published CLI is 7.2.0 or later. It marks it
Optional, lists the workspace-member scope under the Property-based testing heading, adds the Vite+
requirement while the published CLI is older than 8.2.0, and offers no test runner choice. The MCP
server builds the same `notes` from the catalog entry, and `list_integrations` and
`describe_integration` list no `testRunners` for it. The Calavera skill tells an agent when to
suggest it and not to ask which runner the project uses. A test fails if the Composer, the MCP
descriptions, or the skill name a package that the catalog does not list as a scoped name, in an npm
package URL, or in an install or run command, such as `vp add` or `vpx`. It does not read `exec`
commands, such as `vp exec`, which run a binary the project already has.

### TypeScript type rules and the typescript-types skill

The `typescript-types` skill (`skill-typescript-types`) guides an agent while it writes TypeScript:
literal unions and branded IDs instead of plain strings, discriminated unions, exhaustive switches,
and `unknown` plus validation for data from outside the program. The optional
`typescript-types-rules` integration checks the result. Its static rules flag code that the compiler
accepts and a reviewer would question, for you as much as for an agent, locally and in CI.

A recipe that selects the skill must also select the rules, or Calavera refuses it.
`artifacts install` installs no integrations, so it installs the skill and reports that the rules
are missing. You can use the rules without the skill.

#### What apply adds

Apply installs `@ast-grep/cli` as a development dependency, writes the rules to `static-rules/` and
the runner to `scripts/lint-types.mjs`, and adds a `lint:types` script. When the recipe requests
`quality`, that script runs `lint:types` under the same conditions as every other check in it.
Calavera writes no CI workflow, so run one of the two in your own.

The script checks the folder it runs in. To check only some files or folders, pass their paths, as
in `npm run lint:types -- src` or `vp run lint:types src`. It takes no options.

pnpm 11 blocks an install script that nobody approved, and the install, and every later frozen
install, then exits with an error. So where pnpm installs `@ast-grep/cli`, the install command
carries `--allow-build=@ast-grep/cli`, and the dry run shows it. pnpm records the approval in
`pnpm-workspace.yaml` or, for some versions of pnpm 10, in `package.json`. When Vite+ manages the
folder of a `pnpm-workspace.yaml` that gained the approval, Calavera formats the file, unless it was
not formatted that way before.

The command leaves the flag out for a pnpm older than 10.4.0, when the project allows every build,
and when the project has already recorded a decision for the package. Of the decisions for a single
version, only a refusal under pnpm 10 counts. With pnpm 10, the flag is also left out when settings
such as `neverBuiltDependencies` conflict with it.

#### What checks what

| Rule                             | Flags                                                                | Project that Vite+ manages           | Any other project |
| -------------------------------- | -------------------------------------------------------------------- | ------------------------------------ | ----------------- |
| `no-explicit-any`                | `any`                                                                | Linter, `no-explicit-any`            | ast-grep          |
| `no-non-null-assertion`          | `value!`                                                             | Linter, `no-non-null-assertion`      | ast-grep          |
| `no-inferrable-annotation`       | A type annotation that repeats what a literal already says           | Linter, `no-inferrable-types`        | ast-grep          |
| `no-ts-ignore`                   | `@ts-ignore` and `@ts-nocheck`                                       | Linter, `ban-ts-comment`             | ast-grep          |
| `ts-expect-error-needs-reason`   | `@ts-expect-error` without a reason                                  | Linter, `ban-ts-comment`             | ast-grep          |
| `no-type-assertion`              | A type assertion other than `as const`                               | Linter, `consistent-type-assertions` | ast-grep          |
| `no-unvalidated-json-parse`      | A `JSON.parse` result given a type that nothing checked              | ast-grep                             | ast-grep          |
| `switch-default-hides-new-cases` | A `default` branch that accepts future cases (a warning, not a fail) | ast-grep                             | ast-grep          |
| `suppression-needs-reason`       | A comment that silences a finding without a rule and a reason        | ast-grep                             | ast-grep          |

In a project that Vite+ manages, `lint:types` runs `vp lint` with `static-rules/oxlint.json` in
place of your own lint settings, so those settings neither add findings to `lint:types` nor silence
one. If your own settings enable one of these linter rules, `vp check` reports the same finding
again.

When a project adopts Vite+ after you added the rules, apply again. In a project that Calavera does
not manage, apply keeps your existing `lint:types` script and says so. Add `--vite-plus` to the end of
that script yourself.

#### Silence one finding

Fix the code where you can. When a finding has to stay, the comment depends on the tool that reported
it. Write it on the line before the finding, and give a reason after `--`.

For a finding from the linter, name the rule with its `typescript/` prefix:

```ts
// oxlint-disable-next-line typescript/no-explicit-any -- the library ships no types
let client: any;
```

For a finding from ast-grep, name the rule as the finding shows it:

```ts
// ast-grep-ignore: no-unvalidated-json-parse -- the test wrote this file itself
const fixture: Fixture = JSON.parse(text);
```

In a `.tsx` file, the name that ast-grep shows ends in `-tsx`, such as
`no-unvalidated-json-parse-tsx`.

`suppression-needs-reason` fails `lint:types` when a comment that silences a finding names no rule or
gives no reason. It reads `ast-grep-ignore`, `oxlint-disable`, and `eslint-disable` comments, including
the `-line` and `-next-line` forms of the last two, whichever linter rule they name. It accepts
`oxlint-enable` and `eslint-enable` comments as they are, because they turn checks back on.

The rule cannot catch a bare `ast-grep-ignore` comment that also silences the rule itself. That happens
at the end of a line of code, and on the first line of a file when a blank line follows.

Generated TypeScript files often start with a bare `/* eslint-disable */`, which the rule flags. Have
the generator write `// ast-grep-ignore: suppression-needs-reason -- generated file` on the line above
it. In a `.tsx` file, name the rule `suppression-needs-reason-tsx`.

If your project sets `reportUnusedDisableDirectives: "error"` and leaves the rule off in its own lint
settings, `vp check` calls such an `oxlint-disable` comment unused, and `vp lint --fix` deletes it.
Enable the rule in your own settings too.

#### Add the rules to an existing project

`lint:types` checks the code you already have, so it, and `quality` with it, fails as soon as that
code breaks a rule. The dry run says so when the project has TypeScript files. Calavera writes no
baseline file and has no mode for changed lines only, so plan the findings as part of the change:

1. Preview the recipe with `apply --dry-run`, then apply it.
2. Run `lint:types` with your package manager, or `vp run lint:types`.
3. Fix each finding, or silence it with a reason.
4. Merge the new files and the fixes in one pull request, so your main branch does not fail the
   check.

#### What is not checked

`lint:types` checks `.ts`, `.mts`, `.cts`, and `.tsx` files. It does not check JavaScript files,
`.vue`, `.svelte`, or `.astro` files, declaration files (`.d.ts`, `.d.mts`, and `.d.cts`),
`node_modules`, or the hidden folders it finds. ast-grep reads `.gitignore` only inside a Git
repository.

The results published for the skill were measured with Claude Code only, and with all nine rules
checked by ast-grep. How other agents respond to the skill, and how an agent responds to the linter's
messages in a Vite+ project, is not known.
[ADR-0036](docs/adr/0036-typescript-types-skill-and-static-rules.md) records these decisions. The
hosted Composer offers the skill and the rules only when the published CLI is 8.1.0 or later.

### GitHub repository controls

The optional `github-repository-controls` integration generates a committed desired-state policy,
Dependabot configuration, a portable Node.js administration script, and setup documentation. A
recipe must identify the expected repository so the generated script can refuse to operate against
the wrong remote. The integration applies at the repository root, because GitHub reads `.github/`
only there: in a monorepo, a dry run or apply from a workspace member that selects it stops with a
hard stop that names the repository root, before any file is planned or written.

```json
{
  "integrations": ["github-repository-controls"],
  "integrationOptions": {
    "github-repository-controls": {
      "repository": "octocat/example",
      "requireCodeqlResults": true,
      "requiredChecks": [],
      "mergeMethods": ["squash"],
      "codeqlLanguages": ["actions", "javascript-typescript"]
    }
  }
}
```

`requireCodeqlResults` (default `true`) requires CodeQL results through the ruleset's code scanning
rule, not through a status check name, so you do not enter CodeQL in `requiredChecks`. Set it to
`false` so that Calavera does not manage the code scanning rule; a rule that already exists stays
until you delete it in the repository settings under Rules. `requiredChecks` (default `[]`) lists
additional status check names. A required check is the exact name that a check reports on a pull
request, usually the workflow job name, and a name that no check reports blocks every merge. Leave
the list empty for a new project and add names after your first CI run, then re-apply the recipe. A
check added by hand to the managed ruleset is reported as drift and removed on the next apply;
require it in a separate ruleset that Calavera does not manage instead. See GitHub's
[available rules for rulesets](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets).

`calavera apply` only writes local files and package scripts. Run `npm run repo:controls:check` for
a read-only GitHub drift report, then run `npm run repo:controls:apply` separately after reviewing
the plan. The apply command requires confirmation unless you pass `--yes` explicitly, for example
`npm run repo:controls:apply -- --yes`. GitHub features that are unavailable for the repository or
plan are reported as unsupported rather than ordinary drift.

Newly generated policies use the extended CodeQL query suite (override with
`codeqlQuerySuite: "default"` in the recipe). Policy languages are required coverage; remote apply
preserves additional configured CodeQL languages. The managed default-branch ruleset requires CodeQL
results and blocks errors/warnings and medium-or-higher security alerts. The committed policy's
`mainRuleset.codeScanning` object exposes `alertsThreshold` and `securityAlertsThreshold` using
[GitHub's threshold values](https://docs.github.com/en/rest/repos/rules). Set it to `null` to leave
scanning rules unmanaged; older policies without the field retain that behavior. Regenerating the
policy with `calavera apply` restores the generated thresholds.

The drift check also verifies branch targeting, active enforcement, no exclusions, and an explicitly
empty bypass list. Remote apply repairs those shared protections while preserving unrelated rule
types and other scanners. Code-scanning merge protection requires GitHub support and scan results
for both the commit and target reference; enabling default setup alone does not guarantee a PR can merge.

The drift check reports a policy CodeQL language that GitHub does not detect as blocked, with the
reason. While default setup is not configured, it uses the languages GitHub reports for default
setup. When a configured setup gains a language, it reads the
[repository languages API](https://docs.github.com/en/rest/repos/repos#list-repository-languages)
or, for `actions`, which that API does not report, the `.github/workflows` directory on the default
branch. Remote apply runs the `main` ruleset first and CodeQL default setup last. A failed or
blocked change does not stop the others; only a change that requires a failed change is skipped.
An apply that does not fully succeed ends with a summary of the changes applied, failed (with the
error), and not attempted, with what to do about each, and exits with a non-zero code. Until CodeQL
default setup reports results, the generated ruleset blocks merges.

## CLI

The CLI and the MCP server support Node.js `^24.15.0 || >=26.0.0`. Vite+ 1.0.0
also supports Node.js 22.18 and later, but Calavera does not. Vite+ also
supports Node.js 24.11 to 24.14, but Calavera's dependencies, such as pacote 22,
require 24.15 or later on the Node.js 24 line. On any other Node.js version,
both print the required range and exit with a non-zero code.

Create a recipe:

```bash
npm create project-calavera init
```

The interactive recipe composer lets you choose a profile, package manager,
integration packs, and bundled AI artifacts. By default it only writes
`calavera.config.json`.

When `calavera.config.json` already exists, `init` leaves it alone if it holds
the recipe `init` composed. If it differs, `init` replaces it only after you
confirm in a terminal, so a recipe you edited by hand is not lost. A run that
cannot ask, including one with `--yes` or `--json`, stops before it writes
anything: move or remove the file, or pass `--config` with another path.
`init --dry-run` asks nothing and says when `init` would replace the file.

Run `init` without selection flags for guided prompts that present the available
options. Use selection flags only for scripted or CI flows:

```bash
npm create project-calavera init -- --profile default --package-manager pnpm --tool stylelint-order
```

Wrap labels that contain spaces in quotes, for example
`--tool "CSS property ordering"`. Prefer ids such as `stylelint-order` in
scripts and CI so commands stay copy-pastable.

Apply a recipe:

```bash
npm create project-calavera apply
```

### Add integrations to an existing project

How you add an integration, such as `bombadil` or `fast-check`, depends on
whether Calavera manages the project.

In a project that Calavera does not manage, compose a recipe with `init`, preview
it, and apply it:

```bash
npm create project-calavera init -- --profile minimal --tool bombadil --tool fast-check
npm create project-calavera apply -- --dry-run
npm create project-calavera apply
```

In a project that Vite+ does not manage, `bombadil` also needs the command that serves the app.
After `init`, and before the dry run, add `integrationOptions.bombadil` with `serve` to the
`calavera.config.json` that `init` wrote. See
[Bombadil property-based UI testing](#bombadil-property-based-ui-testing) for an example. Without it,
the dry run stops.

Do the same each time you want to add something. The recipe needs to name only the
new tools, because apply removed the earlier recipe and its records. What the
earlier apply installed is yours now: apply stops on a file of yours that differs
from the one it would write, and keeps a `package.json` script of yours that has
another value, such as `quality`.

A project that Calavera manages keeps its recipe. `apply --tool`, which you
can repeat, adds each id to the recipe's `integrations` and then applies as
usual:

```bash
npm create project-calavera apply -- --tool bombadil --tool fast-check --dry-run
npm create project-calavera apply -- --tool bombadil --tool fast-check
```

The dry run changes no file, apart from the apply plan, and its folder's `.gitignore`, that a recipe selecting
artifacts, or a run that would replace or remove something, gets in `.calavera/tmp/`, and lists the recipe change along with every other write. Apply
then adds the ids after the recipe's last integration, in the catalog's order,
and leaves the rest of the recipe's text as you wrote it. When apply asks you
for a value, such as the test runner Stryker drives, it records the answer in
the recipe's `integrationOptions` or `ai` member and changes nothing else. An id
the recipe already selects, directly or through another integration that
includes it, changes nothing. An unknown id, or one the project cannot use,
such as `stryker` in a project that Vite+ does not manage,
stops before anything is written. An integration that needs options of its
own, such as `github-repository-controls`, or `bombadil` in a project that
Vite+ does not manage, stops until you add those options to
the recipe's `integrationOptions`. When the recipe selects artifacts, the apply
must name the same `--tool` ids as its dry run, or it stops and asks you to run
the dry run and apply with the same `--tool` flags. If you save an edit
to the recipe while apply runs, apply stops before writing the recipe and keeps
your edit. In a managed project, `--tool` works with the project's own recipe only: to apply a recipe
from outside the project with `--config`, apply it first, then run
`apply --tool`. Under `--manifest-choice apply-at-ancestor`, which writes
nothing in the folder you ran it in, `--tool` stops and names the commands to
run instead. `update` ignores `--tool`, and `init` still composes a new
recipe, which would replace the integrations the existing one selects.

Inspect the current project:

```bash
npm create project-calavera doctor
```

`doctor` starts with a line that names the project's phase, such as `composed`
before the first `apply` or `applied` after it, and what resolves it (ADR-0020).
It then lists what it found under headings: the project, the recipe, each managed
file, and each artifact, with the problems in the wiring Calavera recorded for an
artifact under that artifact's line. It reports a managed file
that `apply` wrote and someone deleted, or that cannot be read, as an error, and
an edited file that the next `apply` would stop on as a note. It reports each
artifact at the same level as `artifacts doctor`, and the two never disagree
about an artifact or the phase. A project with no recipe, state, or lock fails,
and so does one whose records are only partly there. A project that Calavera does
not manage has none of the three after an apply, so `doctor` is a check for
managed projects.

`doctor` exits with status 1 when it reports an error, with or without `--json`,
so a CI step that runs it fails. Warnings and notes do not change the exit status.
A recipe or `.calavera/state.json` that `doctor` cannot read, parse, or resolve
stops it before it classifies, so its `--json` result has no `phase`, except during a pending
artifact transaction: then such a recipe is an error finding, and `doctor` still reports the
phase as `pending-transaction`, as `artifacts doctor` does. While another Calavera command runs in the
project, both doctors name its process and say to run the report again once it has finished. A wiring
file Calavera recorded that it cannot read is reported as an error, and `doctor`
goes on. `doctor --json` always prints a result for the step to parse: `phase`,
`phaseLine`, an `issues` list whose entries each name their `check`, and the
`artifacts` and `managedFiles` it classified.

Update managed tooling from the recipe. `update` stops in a project that Calavera
does not manage:

```bash
npm create project-calavera update
```

Remove stale managed files, and the hook blocks and Claude Code settings groups of
artifacts the recipe no longer selects. `clean` also removes `.calavera/tmp/apply-plan.json`,
the plan a dry run left that no apply used, with or without `.calavera/state.json`,
reports it in `removedPlanPath`, and removes `.calavera/tmp/` when nothing else is in it.
A package folder that an interrupted `eject` left there goes too, after `clean` asks (`--yes` skips the question), and
is listed in `changes`. A plan an earlier release left at `.calavera/apply-plan.json` goes too, and is listed in `changes`.
In a project that Calavera does not manage, `clean` removes only such plans and temporary files. It stops, and changes nothing, while another Calavera command that changes the project runs there. Run it with `--dry-run` first to see each removal:

```bash
npm create project-calavera clean
```

Inspect machine-readable output for agent workflows:

```bash
npm create project-calavera doctor --json
npm create project-calavera apply -- --dry-run --json
```

Bootstrap an existing project for agent-first Calavera usage without
scaffolding app code:

```bash
npm create project-calavera -- --init
```

`npm create` needs the `--` separator before Calavera flags. Do not use
`npm create project-calavera --init`; npm treats `--init` as its own option and
Calavera falls back to the recipe CLI. With other package managers, use
`pnpm dlx create-project-calavera --init`,
`yarn dlx create-project-calavera --init`, or
`bunx create-project-calavera --init`.
Calavera requires Yarn 2 or later. Under Yarn 1, Calavera stops and names the
commands to use instead.

The `--init` bootstrap installs the base Calavera skill, adds concise project
guidance, optionally writes one project-local MCP config, and prints a
recommended first prompt for the user to give their agent. It does not make
Calavera manage the project: in a project that Calavera does not manage, the next
apply removes everything the bootstrap wrote. Without `--config`,
it always installs the skill, even when the project's `calavera.config.json`
leaves it out. With `--config <path>`, which `agent-init` and `bootstrap`
accept as well, it reads that recipe and installs the skill only when the
recipe selects `skill-calavera`
([ADR-0026](docs/adr/0026-bootstrap-skill-follows-the-recipe.md)). A recipe
that does not select it gets no skill, no `.coderabbit.yaml`, and no
`.calavera/state.json` from the bootstrap, and a skill an earlier run installed
stays as it is. A recipe that cannot be read, is not JSON, or is not a valid
recipe stops the bootstrap before it writes anything, and so does another Calavera
command that is changing the project. The bootstrap only reads
the recipe, and its next steps name it: the preview and apply commands pass
`--config <path>` when `apply` can use that path, and otherwise say why `apply`
would stop. In a managed project, a later `apply` with a recipe that does not select the skill keeps
the skill and its record, and says so under "Notes"; only `eject` removes it. It writes MCP setup
notes only when the user chooses skip/manual or project-local MCP config cannot
be written.

The guidance for agents is in `CALAVERA.md`. In `AGENTS.md`, the bootstrap adds
one marked section that points to it, `When you work with Calavera, read this
file: @CALAVERA.md`, and changes nothing else there. It creates `AGENTS.md` with
only that section when the project has none, and asks nothing about either file.
`CALAVERA.md`, `.agents/calavera/mcp.md`, and the `SKILL.md` of the Calavera skill
each hold a comment that says not to edit them by hand, because Calavera replaces
or removes them.
A `CALAVERA.md` whose text no Calavera release wrote is left as it is, so remove
or rename it to get the current guidance. A section you edited is left as well,
and so is an `AGENTS.md` that is not UTF-8 text. The bootstrap stops before it
writes anything when `AGENTS.md` and `CALAVERA.md` are the same file.
The decision record is
[ADR-0034](docs/adr/0034-move-agent-guidance-into-calavera-md.md).

Guidance that an earlier Calavera release wrote moves to this shape. An
`AGENTS.md` that a release wrote whole becomes the section, an older section is
replaced with the current one, and `AGENTS.calavera.md` is removed unless
`AGENTS.md` or `CLAUDE.md` links to it or names it. An older
`.agents/calavera/mcp.md` is updated. An unedited `AGENTS.md` or section stays
while `CALAVERA.md` does not hold the current guidance. Calavera changes or
removes such text only when it is the text a published release wrote, or today's
guidance as your project's formatter writes it, except that Windows line endings
count as Unix ones, and the dry run lists each change. The version that
`.agents/calavera/mcp.md` pins in its launch command may be any published
version. Any other text counts as your edit, so Calavera keeps it and reports
it. An `AGENTS.md` that you edited, or merged the old guidance into, gets the
section at its end, and you can then remove the old text.

### Stop Calavera managing a project

Use `eject` in a project that Calavera manages, or to finish an apply that could
not remove all of Calavera's files. In any other project, apply has already done
what `eject` does.

`eject` removes the files and the text Calavera keeps in a project to manage it,
and keeps every tool it installed. It is final: it removes everything on its
list, including files you edited, so save what you want to keep first. It removes
the state, the recipe, the artifact lock and package copies, the artifact cache
and its `.gitignore` block, the apply plan a dry run left and its
`.calavera/tmp/` folder with all it holds, what an interrupted command left, the
bootstrap guidance (`CALAVERA.md` and the section in `AGENTS.md`), the MCP setup
notes and the `calavera` MCP entry, a `.coderabbit.yaml` that Calavera created,
and the base Calavera skill. It keeps every managed file, every `package.json`
script and dependency, and every other AI artifact and its wiring, so `vp check`
and the generated scripts still run. In `.gitignore` and the scripts in
`.vite-hooks/`, it removes only the `# calavera:<id>:start` and
`# calavera:<id>:end` marker lines, and the lines between them stay. The decision
records are [ADR-0017](docs/adr/0017-eject-removes-calavera-management-footprint.md)
and [ADR-0033](docs/adr/0033-make-eject-final-for-the-whole-workspace.md).

Run the dry run first. It lists every deletion and every edit, with the exact
text each edit removes and the text the file holds afterward, and changes
nothing. For an MCP configuration file, such as `.mcp.json`, it shows only the
lines around Calavera's entry, with their values hidden, so the tokens of your
other servers never reach a terminal log or the `--json` output:

```bash
npm create project-calavera eject -- --dry-run
```

Then run `eject` in a terminal. It shows the same list, marks each item as
edited, unedited, or "edits cannot be detected", and removes nothing until you
approve the whole list:

```bash
npm create project-calavera eject
```

Without a terminal, or with `--json`, `eject` refuses unless you pass `--yes`.
With `--yes`, it removes the same items without asking, edited ones included.

In a workspace, `eject` covers every folder, whichever one you run it in: the
workspace root and each member that lies below it, in the same Git repository,
and that no symbolic link leads to. The list and the `--json` result group the
items by folder. A submodule, another nested repository, and a linked member are
only named, so you can run `eject` there too. A `package.json` or
`pnpm-workspace.yaml` that `eject` needs and cannot read stops it before it
removes anything. When it cannot read another folder of the workspace, it removes
the rest and names that folder with the reason. The exception is a member with a
`package.json` whose `.calavera/` cannot be read: `eject` then removes nothing.

`eject` stops, and removes nothing, while another Calavera command that changes the
project runs in any of these folders. Wait for that command to finish, then run `eject` again.

`eject` reads every item again after you approve, and removes nothing in any
folder when one of them changed since the list. Only the contents of the cache are
not compared. When an item it deletes is a symbolic link, it deletes the link and
not what it leads to. When a file it edits, such as `.gitignore`, is a link to
another file in the project, it edits that file.
It never removes a folder that holds another Git repository. When it cannot read
all of an item, it leaves that item and removes the rest.

The skills, subagents, and hooks you installed stay, edited or not, with their
wiring. The only skill `eject` removes is Calavera's own, in
`.agents/skills/calavera/`.

In each folder, `eject` deletes its last record, the state, else the lock, else
the recipe, only once everything else there is gone. When a removal fails, that
record stays, `eject` says why and exits with status 1, and running `eject`
again finishes. Afterward, `doctor`, `artifacts status`, and `artifacts doctor`
report the project as `unmanaged`, and the project cannot become managed again. If an earlier release left a block named
`ejected` in your `.gitignore`, no command reads it, so you can delete it. Keep
any lines you added inside it. The decision record is
[ADR-0032](docs/adr/0032-remove-the-ejected-marker-and-phase.md).

`eject` never changes `package.json`. It reports each script that runs
Calavera, and the `create-project-calavera` development dependency with the
command that removes it for your package manager, or `vp remove` in a project
that Vite+ manages. It also keeps and reports text it cannot tell apart from your
own, such as old guidance in `AGENTS.md` without section markers, an MCP entry
that differs from the one Calavera writes, or a block with a broken marker. It
removes `AGENTS.md` itself only when the bootstrap created it and nothing but
blank lines is left, and a `.gitignore` that holds nothing else once Calavera's
text is gone. `eject` is a CLI command only, not an MCP tool, because it removes
the Calavera MCP registration. Once nothing is left, `eject` reports that it has
nothing to do.

## MCP Server

Calavera also ships a standard MCP server for agent-native recipe composition:

```bash
npx --package create-project-calavera@<version> create-project-calavera-mcp
```

During `--init`, Calavera can write one project-local MCP config for Claude
Code, Codex, Cursor, or OpenCode. It never writes global/user MCP config. It
writes `.agents/calavera/mcp.md` only when you choose `skip` or the selected
local config cannot be written.

Project-local config targets:

- Claude Code: `.mcp.json`
- Codex: `.codex/config.toml`
- Cursor: `.cursor/mcp.json`
- OpenCode: `opencode.json`

In a project that Calavera does not manage, the next apply removes the
registration with Calavera's other files. Run `--init` again when you want the
tools back.

The config pins the MCP server to the release that wrote it. When you update
the CLI, update that pin too, for example with `--init --mcp-harness <host>`,
which updates a pin Calavera wrote. An agent whose MCP server is pinned to an
earlier release applies recipes with that release, which can undo what a later
release does: a release from before Calavera recorded who owns each generated
script replaces the `package.json` scripts a later release keeps as your own
and drops their record. A 7.x release also drops the record that Calavera manages
the project when it writes `.calavera/state.json`. `apply --dry-run`, the
apply summary, and `doctor` warn when a project MCP config pins a release
earlier than the CLI that runs them, naming the file, the version, and how to
update it. The remedy is the `--init --mcp-harness <host> --config <recipe>`
command, which installs no skill the recipe does not select, when `--init` can
update the pin. Otherwise it is the pin to change by hand: for an entry Calavera
did not write, or that `--init` cannot rewrite without changing other settings;
when the folder of that file, `.agents`, `.calavera`, or a folder below them that
`--init` writes into is a symbolic link, which `--init` does not write through;
without a recipe file `--init --config` can read, unless the apply writes one;
and in a dry run
under `apply-at-ancestor`, where `--init` in the ancestor would stop that apply. They read only a regular file of at most 1 MiB inside the project,
and never follow a link out of it. When such a file exists but cannot be read,
they say so with the reason, such as `EACCES`, and print none of its text.

Use the package manager declared by the target project's `package.json`.
When configuring MCP manually, choose the matching command and put the first
word in the MCP `command` field and the remaining words in `args`:

- npm: `npx --package create-project-calavera@<version> create-project-calavera-mcp`
- pnpm: `pnpm dlx --package create-project-calavera@<version> create-project-calavera-mcp`
- Yarn: `yarn dlx --package create-project-calavera@<version> create-project-calavera-mcp`
- Bun: `bunx --package create-project-calavera@<version> create-project-calavera-mcp`

Claude Code (`.mcp.json`) uses this shape:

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
it yourself. `--init` never rewrites an `opencode.json` with comments or
trailing commas: move or update its `calavera` entry yourself to match the
example above. When the `opencode` on your `PATH` reports a version older than 2,
`--init` warns before it writes, but it writes the OpenCode 2 layout either way.
To skip that check, set `CALAVERA_NO_OPENCODE_VERSION_CHECK` to `1` or `true`.

When `--init` adds, updates, or moves the `calavera` entry in `.mcp.json`,
`.cursor/mcp.json`, or `opencode.json`, it changes only that entry, and in
`opencode.json` also adds `"$schema": "https://opencode.ai/config.json"` after the
last top-level key when the file has no `$schema` string, or replaces a `$schema`
that is not a string. The rest of the file keeps its indentation, line endings,
byte order mark, and key order. The one exception is a Vite+ project whose file
already passes `vp fmt`: there the file is formatted again after the edit, so
`vp check` still passes, and `vp fmt` can rewrap a line around the entry, such as
an object that no longer fits on one line. A file that `vp fmt` would change keeps your formatting, with only the
entry edited, because formatting it would also rewrite your own lines.

Project-local MCP servers run from the project root. Matching the project
package manager prevents package-manager preflight failures before Calavera can
start, such as npm 11 rejecting a Bun-managed project through
`devEngines.packageManager`.

When a restricted MCP host launches the Bun command, Bun may fail before
Calavera starts with `error: bun is unable to write files to tempdir:
PermissionDenied`. Configure that MCP server environment with `TMPDIR` set to an
absolute writable directory, such as an absolute path to a project-local
`.calavera/bun-tmp` directory.
If the package cache is also restricted, set `BUN_INSTALL_CACHE_DIR` to an
absolute writable directory such as an absolute path to
`.calavera/bun-install-cache`. Keep these as Bun-only recovery settings rather
than default MCP config.

Agent guidance should tell the harness to use Calavera when a user wants to
inspect available project tooling, compose `calavera.config.json`, preview a
Calavera apply run, or apply an approved recipe. An MCP client can use the tools
in this order:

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

`dry_run_apply` returns structured JSON with the package manager, integrations,
dependency packages, the command that installs them, the Vite+ detection
report, project inspection findings,
omitted script explanations,
file ownership/action notes, the lines each integration adds to or removes from
`.gitignore` and `.htmlvalidateignore` (`ignoreChanges`, whose `skippedLines` name each
line your `.gitignore` already holds, with `negatedBy` when a later line negates
it), each entry of
`.calavera/.staging/` with whether apply removes it (`stagingLeftovers`), each temporary
folder Calavera could not remove once it no longer needed it (`temporaryFolderLeftovers`), each artifact and
integration input value with where it came from (`artifactInputs` and
`integrationInputs`, such as the guard's `protectedBranch` and
`github-repository-controls.defaultBranch`), warnings when those values disagree
(`inputWarnings`), and AI artifact changes that would be made. `managed` says
whether Calavera manages the project, with `managedBy` when another folder of the
workspace decides it. When `managed` is `false`, `removals` lists each of
Calavera's own files in the project now that `apply_recipe` removes at its end. On a
managed project where the recipe was already applied and nothing has changed since,
every change has `type: "unchanged"`. When the recipe selects an artifact, or apply would replace or remove something,
`dry_run_apply` writes `.calavera/tmp/apply-plan.json`, with that folder's
`.gitignore`, the only files it writes, and returns the plan's path in `planPath`; `apply_recipe` installs the artifact versions
that plan records and replaces and removes only the items it lists, deletes it, and returns its path in `consumedPlanPath`. Its own `removals` say what
happened to each of Calavera's files, and `configWritten` is `null` once the recipe is removed. Agents
should present that dry-run summary to the user first. `apply_recipe` is
intentionally the approval boundary: call it only after the user explicitly
approves the proposed recipe and dry-run result.

## Common Flags

- `--config calavera.config.json`
- `--profile default|minimal`; `init --yes` without it uses `default`
- `--package-manager npm|pnpm|yarn|bun`; in a Vite+-managed project it does not
  change the dev dependency install command, `vp add -D`
- `--integration <id-or-label>` or `--tool <id-or-label>` for scripted
  composition with `init`, or, with `apply`, to add integrations to the
  project's recipe; quote labels with spaces, or use ids/slugs in scripts and CI
- `--ai-artifact <id-or-label-or-source>`; use `<artifact>@<target>` for hook
  and agent targets, or omit this flag to select from the interactive option list
- `--mcp-harness claude-code|codex|cursor|opencode|skip` with `--init` to
  script project-local MCP auto-config
- `--managed` before `--new` to start a project that Calavera manages. It works in
  no other place: after `--new`, or without it, Calavera stops before anything runs
- `--apply` with `init` to preview and then confirm applying the composed recipe;
  without a terminal, with `CI` set, or with `--json`, add `--yes` to apply without
  the confirmation
- `--dry-run`
- `--no-install`
- `--yes`; `init` without a terminal, with `CI` set, or with `--json`, refuses the
  profile, package manager, AI artifact, and apply confirmation prompts, as `--new`
  refuses its confirmation, and names `--yes` and the flag that answers each prompt;
  `--yes` never approves replacing a `calavera.config.json` that differs from the
  composed recipe, so `init --yes` stops there and names the remedy;
  with `apply` in a project that Calavera does not manage, `--yes` approves the removal of
  Calavera's own files, the recipe included;
  with `eject`, `--yes` removes everything `eject --dry-run` lists, edited files included, in
  every folder of the workspace
- `--json`; when the arguments themselves are invalid, such as an unknown flag, a flag
  missing its value, or an unknown command, or when the command stops with an error while it
  runs, the run prints `{ command, ok: false, issues }` and exits 1, with the error as an issue
  with the level `error`, in the same redacted text the run prints without `--json`; `command`
  is the name the command's success result uses, such as `apply` for `update`, `agent-init` for
  `bootstrap`, and `artifacts status` for `artifacts status`, or `null` for `help` and when
  Calavera has no such command or `artifacts` action; because an error result shares its
  command's name and some success results, such as `init`'s, have no `ok` field, check for
  `ok: false` to tell an error result apart; a `--json` after `--new` belongs to `vp create` and
  does not count

## Debugging Errors

When Calavera stops with an error, it prints the error and each cause under it, with secrets
redacted. To also see the stack frames of each error in the chain, set the `CALAVERA_DEBUG`
environment variable to `1` or `true`. The CLI, and the MCP server when it fails to start, then
print the frames after each error, and the MCP server adds a `stack` field to each error in a tool's
error result. The frames are redacted with the same rules as the messages. An error that carries no
frames prints no stack. Whether a file system error from Node.js carries frames depends on the
Node.js version and the function that raised it. These results come from an `ENOENT` error on
Node.js 24.22.3 and 26.13.1: `readFile`, `writeFile`, and `appendFile` from `node:fs/promises` carry frames on
Node.js 24 but none on Node.js 26. Other `node:fs/promises` functions, such as `stat`, `open`, and
`readdir`, carry frames on both, except `rm` and `opendir`, which carry none on either. An error from a
synchronous `node:fs` call carries frames on both, and an error passed to a `node:fs` callback
carries none on either.

```bash
CALAVERA_DEBUG=1 npx create-project-calavera@<version> apply
```

The switch is an environment variable, not a flag, so that it can also reach the MCP server that an
agent client starts. A client does not always pass the variables of your shell to the server, so set
`CALAVERA_DEBUG` in the `env` field of the server's entry in the client's MCP configuration.
With the switch on, a cause whose text repeats an earlier message is kept with an empty message, so
that its stack is still shown. Without the switch, an MCP tool's error result still keeps such a
cause, with an empty message, when it carries a `code`, such as `EBUSY`, an `errno`, a `syscall`,
such as `rename` or `open`, or a name other than `Error`, so that two failures with the same message
stay distinguishable. The CLI does not print it.

## The Version Notice

A package manager can run an older copy of Calavera that it installed earlier: `npm create
project-calavera` reuses a cached copy without saying so. To tell you when that happens, each run
asks the npm registry which version the `latest` dist-tag names. When the running version is older,
Calavera prints a notice on standard error after the command's own output, whether the command
succeeded or failed. The notice names both versions and repeats your command pinned to the `latest`
version, so you can run it as printed. When Calavera runs from your project's own dependencies, the
notice adds that the dependency is unchanged and gives the command that updates it. The notice only
informs: the command runs to the end with the installed version, and the exit code is unchanged.

The check asks the registry that your user and project `.npmrc` files and `npm_config_*` variables
name, without credentials, through the `proxy` or `https-proxy` that your user `.npmrc` or your
own `npm_config_*` variables set, and skips the proxy for the hosts in `noproxy`; under Bun, which does not
support these `.npmrc` settings, they do not apply. A proxy in a project
`.npmrc` or `.yarnrc.yml` is ignored with a warning. That
includes a proxy that npm passes on from the project `.npmrc` it read, such as the workspace root's
file when you run `npx` from a workspace member. A user `.npmrc` that a project `.npmrc` chose with
`userconfig` counts as a project file too, unless it is your own `~/.npmrc`. A registry or proxy
variable that a project's Yarn 4 `.env.yarn` sets from a variable, such as `${CI_TOKEN}`, is ignored
with a warning when Yarn loaded that file for the run (or, on macOS and Windows, where Calavera
cannot see which `.env.yarn` Yarn read, when Yarn could have read it), and so is one that a project's `.env` file
sets that way when Bun runs Calavera; a value those files set without a variable applies, and so
does a variable you set that no such file sets. Calavera reads and sends no registry credential, so
a registry that requires authentication cannot answer the check, and the notice stays quiet. Under Yarn 2 or later, it asks the registry and proxy that your
`.yarnrc.yml` files and `YARN_*` variables name, and under Bun, the registry that your `.npmrc` files, `bunfig.toml`, or a Bun registry variable
such as `BUN_CONFIG_REGISTRY` names. When no proxy is configured, it follows the
proxy environment variables in either letter case: `HTTPS_PROXY` for an `https:` registry,
`HTTPS_PROXY`, `HTTP_PROXY`, or `PROXY` for an `http:` registry, and `NO_PROXY` for hosts that skip
the proxy. The check waits at most 1.5 seconds and writes no file.
A check that fails or runs out of time prints nothing; set `CALAVERA_DEBUG` to `1` or `true` to see
why.

These runs skip the check:

- any command with `--json`
- `--help`
- `artifacts status` and `artifacts doctor` without `--check-updates`, which contact no registry
- the MCP server

To turn the check off, set the `CALAVERA_NO_VERSION_CHECK` environment variable to `1` or `true`.
Calavera then makes no request and prints no notice.

```bash
CALAVERA_NO_VERSION_CHECK=1 npx create-project-calavera@<version> apply
```

## Vite+ And Delta Workflows

Calavera keeps generated package scripts as ordinary tool commands. It can add
tooling, configuration, dependencies, and package scripts, but delta execution
belongs to tool-native options, project-specific scripts, Vite+/`vp`, or CI
workflow logic rather than a Calavera changed-file wrapper.

In a project Vite+ manages, `apply` installs the recipe's development
dependencies with `vp add -D <packages>`, using the project's own vite-plus, so
Vite+ runs the package manager version the project pins. There,
`--package-manager` and the MCP `packageManager` input do not change the
install command. Other projects keep their package manager's command, such as
`pnpm add --save-dev`. `apply --dry-run` names the command and how apply runs
it. See [`docs/vite-plus.md`](docs/vite-plus.md) and
[ADR-0012](docs/adr/0012-vp-add-installs-dev-dependencies-in-managed-projects.md).

In a project Vite+ manages, the generated `quality` script runs `vp check` and
`vp test --passWithNoTests` before Calavera's own scripts, for example
`vp check && vp test --passWithNoTests && pnpm lint:styles && pnpm knip`. At a
workspace root, the test step is `vp run -r test`, which runs each member's
`test` script, and leaves the step out when no package defines `test`. Other
projects keep a `quality` script without `vp` when it runs two or more of
Calavera's scripts. With only one, such as `npm run knip`, Calavera does not
generate `quality`, because it would only repeat that script. Apply records
each script it writes, `quality` included, in the `packageScripts` record of
`.calavera/state.json`, with the value it wrote. When it writes no `quality`,
it keeps a record that still equals the project's value, and records the
script as your own when you changed it. A state file from 7.0.0 to 7.0.1 holds
`qualityScript` instead, which apply converts once. When it does not generate
`quality`, it removes the existing `quality` if that record holds exactly the
same value, because then Calavera wrote it. It keeps any other value, including one an earlier release wrote
before 7.0.0 started recording it, and the dry run says so; when the state
file is from a release before 7.0.0, which has neither `packageScripts` nor
`qualityScript`, and the value matches what an earlier release wrote for the recipe,
the dry run names the match, so you can remove it. A recipe that sets
`scripts.quality` to `false` leaves `quality` alone: apply neither writes nor
removes it, and keeps a record that holds the project's value, so a later apply
that omits a requested `quality` can still remove the value Calavera wrote.
Calavera writes no script that repeats a `vp` command on its own, and does not
add Playwright or other test suites to `quality`. The Stylelint scripts are `lint:styles` and
`lint:styles:fix`. In a project that has `.calavera/state.json` from an earlier
apply, a later apply renames a `lint` or `lint:fix` script whose value is
exactly one Calavera wrote with Stylelint; it keeps any other value as your own,
and never overwrites a `lint:styles` of your own. Without that state file,
`lint` and `lint:fix` are not renamed. See
[ADR-0013](docs/adr/0013-quality-runs-vite-plus-checks.md).

A script under a name Calavera generates is yours when its value is not one
Calavera can show it wrote, for example a `knip` you changed to
`knip --production`, or a `lint:html` that was in `package.json` before the
first apply. Apply keeps such a script, records it as yours in the
`packageScripts` record of `.calavera/state.json`, and names it once in the
dry run and once in the summary, with your value, Calavera's value, and the
dry run that shows what replaces it:
`npm create project-calavera apply -- --dry-run --force`. After an apply in a
project that Calavera does not manage, the records and the recipe are gone, so the
summary names Calavera's value for you to set by hand, unless the recipe lies
outside the project. The
command runs as printed from the folder where you ran apply. A dry run's
command names the recipe you passed with `--config`, even one outside the
project, and keeps `--tool`, `--package-manager`, and `--manifest-choice`. After a completed apply, it names the
recipe apply wrote, and after apply-at-ancestor it first changes into the
ancestor folder. The command `dry_run_apply` gives runs once `apply_recipe` has
written the recipe. It names the script again only when Calavera's value for it
changes. A script you
delete is written again. The `--json` and MCP
results list each kept script in `keptScripts`. See
[ADR-0025](docs/adr/0025-edited-generated-scripts-stay-project-owned.md).

### Replace your version with Calavera's

Apply stops on a managed file or an AI artifact that you edited, or that was
there before Calavera, and it keeps a script of your own. `--force`, for
`apply`, `update`, and `init --apply`, replaces all of them with Calavera's
versions. Your versions are lost unless you save a copy first, and there is no
choice per file: to keep one, move or rename it, or deselect the tool that
writes it.

Review the list first:

```bash
npm create project-calavera apply -- --dry-run --force
npm create project-calavera apply -- --force
```

The dry run shows each item with your version and Calavera's, and records a
digest of yours in the apply plan. Apply then replaces only those items. When
one of them changed since the dry run, or another one appeared, apply stops
before it writes anything and asks for a new dry run. `--force` and the plan
must agree: a plan from a dry run with `--force` stops an apply without it, and
the other way around.

Without a plan, `apply --force` shows the same list and asks once, and no is the
default. With `--json`, or without a terminal, it stops and names each item.
`--yes` replaces them without a question. `init --apply --force` shows the list
in its own dry run, before it asks whether to apply.

The MCP tools `inspect_project`, `dry_run_apply`, and `apply_recipe` take
`force: true`. `apply_recipe` replaces nothing unless `dry_run_apply` listed it.
The `--json` and MCP results list the items in `overwrites`, with both versions
in a dry run.

`--force` never replaces a file or a script through a symbolic link that leads
outside the project,
never replaces a folder with a file or a file with a folder, and leaves the
marked blocks in shared files, hook groups in settings files, and blocked script
renames alone. See
[ADR-0031](docs/adr/0031-force-replaces-the-reown-options.md).

See [`docs/vite-plus-and-delta-mode.md`](docs/vite-plus-and-delta-mode.md) for
the Vite+ design boundary and delta workflow guidance.

## Template And Agent Composition

A future `@schalkneethling/create` package may collapse Vite+ scaffolding,
Calavera recipe composition, Calavera apply, and project startup into a single
creation path. It should remain separate from Calavera's tooling-composition
responsibilities.

Calavera exposes agent-native recipe composition through the standard MCP server
and browser-safe recipe composition through WebMCP, so coding agents can compose
recipes directly instead of driving the human web UI.

See
[`docs/create-template-and-agent-composition.md`](docs/create-template-and-agent-composition.md)
for the current boundary, research questions, and phase-two handoff plan.

## Recipe Schema

Generated recipes reference the public draft 2020-12 schema at
[`https://calavera.schalkneethling.com/calavera.config.schema.json`](https://calavera.schalkneethling.com/calavera.config.schema.json).
The maintained schema lives at `apps/composer/public/calavera.config.schema.json` so it is
published with the web composer.

## AI Artifacts

Calavera can install bundled AI skills, hooks, and agents from the optional
`ai` section in `calavera.config.json`. The `ai` key is a composed list of AI
artifacts, whether it was written by hand or generated by the CLI, Web UI, or an
agent workflow.

Define the exact artifact items to include:

```json
{
  "ai": [
    { "type": "skill", "src": "skills/frontend-engineering" },
    {
      "type": "hook",
      "src": "hooks/block-dangerous-commands",
      "target": "claude-code"
    }
  ]
}
```

Skills install into `.agents/skills/`. Hook and agent items can set `target` to
choose their `.agents/hooks/<target>/` or `.agents/agents/<target>/` directory.
The current bundled hooks and agents come from `claude-toolkit` and default to
`claude-code`.

The `skill-typescript-types` artifact needs the `typescript-types-rules` integration in the same
recipe. See [TypeScript type rules and the typescript-types
skill](#typescript-type-rules-and-the-typescript-types-skill).

`.agents/`, the folders under it, `.codex/`, and `.calavera/` must be real
folders, not symbolic links. `artifacts install` and `artifacts update` stop
before they write anything, and `apply` stops before it installs, rebuilds, or
writes any artifact, when one of these folders, or another folder on the path of
an artifact output they write, is a symbolic link, because Calavera cannot roll
an interrupted install back through a link. `apply` checks every artifact its
recipe selects, including artifacts that are already locked. A targeted update
checks every artifact it stages again, including artifacts whose files do not
change. `artifacts status --check-updates` stops when `.calavera` is a symbolic
link, because the update check fills the registry cache in `.calavera/cache`.
`apply`, `update`, and `clean`, with or without `--dry-run`, and the MCP tools
`dry_run_apply` and `apply_recipe`, stop before they write anything when
`.calavera` is a symbolic link, whatever the recipe selects, because they write
the Calavera state file into it. A run that ends at the `package.json` choice,
such as one with `--manifest-choice abandon`, writes nothing and ends before
this check.
They also stop, as `--init` does, when `.calavera/state.json` is a symbolic link
that leads outside the project, or a link to a missing file outside the project
that writing would create. A `.calavera/state.json` link whose target is inside
the project is not refused.
`--init`, `agent-init`, and `bootstrap` stop before they write anything, with or
without `--dry-run`, when `.agents`, `.agents/skills`, `.agents/skills/calavera`,
`.agents/calavera`, or `.calavera` is a symbolic link, because those are the
folders the bootstrap writes the base skill, the MCP setup notes, and its state
into. The checks apply whatever the recipe given with `--config` selects, so a
run that installs no skill still stops on a linked `.agents/skills/calavera`. They also stop when the folder of the chosen harness's MCP config is a
symbolic link: `.codex` for the `codex` harness and `.cursor` for `cursor`. A
harness named by `--mcp-harness` is checked before any prompt, and a harness
picked at the prompt is checked right after it, still before anything is
written. The message names the link; replace it with a real folder and run the
command again. A link that points from another tool's folder to a folder under
`.agents/`, such as `.claude/skills` to `.agents/skills`, is fine. The exception
is a linked `.codex` or `.cursor` itself when the bootstrap writes that harness's
MCP config.

The files the bootstrap writes may be symbolic links to other files in the
project, such as `AGENTS.md` linked to `CLAUDE.md`: the bootstrap follows the
link and writes the file it leads to, or creates that file when it is missing
and its folder exists. `--init`, `agent-init`, and `bootstrap` stop before they
write anything, with or without `--dry-run`, when one of those files is a link
that leads outside the project, or a link to a missing file outside the project
that writing would create. The bootstrap follows each `..` in a link's target
the way the file system does, so `sub/../AGENTS.md`, where `sub` is a link to a
folder outside the project, leads outside the project too. They also stop when
the link loops, leads into a folder that does not exist, or leads to a folder
instead of a file, because the write would then fail partway through, and when a
name on the way is not valid UTF-8, because Calavera cannot then check where it
leads.
The files are `.agents/calavera/mcp.md`, `.calavera/state.json`, and the chosen
harness's MCP config (`.mcp.json`, `.codex/config.toml`, `.cursor/mcp.json`, or
`opencode.json`), which are always checked, and `AGENTS.md`, `CALAVERA.md`, and
`.coderabbit.yaml`, which are checked only when the run would change them. So an
`AGENTS.md` linked to guidance outside the project still works when the linked
file already holds the Calavera section, unless its chain leads to or through a
file that the run writes. The message names the link and where it leads; replace
the link with a real file, or point it at a file inside the project, and run the
command again.

The bootstrap's own writes change the project as the run goes: it replaces
`.agents/skills/calavera` with a fresh copy of the skill, and it writes
`.coderabbit.yaml` before the guidance. So that a dry run reports what the run
writes, the bootstrap also stops before it writes anything when a symbolic link
is inside `.agents/skills/calavera` and the run would copy the skill again,
when a link among the files above leads to or through another file that the run
writes, into `.agents/skills/calavera`, or to a folder that the run creates, such
as `.agents` or `.calavera`, and when one of the files above is a folder. It also stops
when it cannot search a folder on the way to one of those files, and names the
file. Each write is checked again just
before it happens, so a link that appears partway through the run cannot lead
one out of the project either; that refusal also names the files the run had
already written.

When a recipe installs a skill, Calavera also creates or updates
`.coderabbit.yaml` so CodeRabbit excludes `.claude/skills/**`,
`.agents/skills/**`, and `pnpm-lock.yaml`. This avoids spending downstream
review tokens on vendored skill documentation whose findings belong upstream.
Existing CodeRabbit settings and path filters are preserved.

In a project that Calavera does not manage, `apply` removes the file at its end
when Calavera created it, also when you have edited it since. The dry run lists
a file that is already there, and says when it holds edits. A `.coderabbit.yaml`
that Calavera did not create stays, with the filters that Calavera added.

In a project that Calavera manages, the file stays, and `clean` does not remove
it. Calavera records in `.calavera/state.json` each filter it adds to a
`.coderabbit.yaml` that the project already had. When you remove one of those
filters, later runs do not add it back: the next dry run and summary name it
once, and the file stays as you left it. A filter Calavera never added is still
added when the file lacks it.

Set an agent item's `target` to `codex` when you want Calavera to generate a
Codex custom-agent TOML file under `.codex/agents/` instead of preserving the
source Markdown under `.agents/agents/<target>/`.

In a project that Calavera manages, it owns the managed AI files it writes, including canonical `.agents/`
artifacts and Codex-adapted `.codex/agents/` files. In any other project, they are yours after the apply. Other vendor tools may need
their own settings, symlinks, or import step before they consume those files. See
[`docs/ai-adapter-guidance.md`](docs/ai-adapter-guidance.md) for Claude Code,
Codex, and other agent-tool guidance.

### skills.sh Discovery

Calavera's bundled skills are grouped for discovery on
[`skills.sh`](https://skills.sh/schalkneethling/create-project-calavera). Use
the directory page, badge, or `skills` CLI listing flow to inspect available
skills before choosing what belongs in a project.

For Calavera-managed projects, prefer selecting bundled skills through
`calavera.config.json`, the interactive AI artifact prompt, or scripted
`--ai-artifact` flags. That keeps installed skills tracked in
`.calavera/state.json`, covered by dry runs, and protected by Calavera's
overwrite checks.

Direct installs with `npx skills add schalkneethling/create-project-calavera`
can be useful for one-off discovery or non-Calavera workflows, but those files
are managed by the `skills` CLI rather than Calavera. Do not mix direct installs
and Calavera-managed installs for the same destination unless you intentionally
want Calavera to treat the existing files as local, unmanaged content.

The skills of the Claude Code plugins below are not listed there, because they
work only inside their plugin.

### Claude Code Plugins

This repository is also a Claude Code plugin marketplace named `calavera`. The
plugins are in [`plugins/`](plugins/). Add the marketplace once, then install a
plugin from it:

```sh
claude plugin marketplace add schalkneethling/create-project-calavera
claude plugin install dependency-review@calavera
```

| Plugin              | What it does                                                                                                                                          |
| ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `dependency-review` | Reviews Dependabot updates for what matters to the current project, with a dependency usage map and a `WORKAROUND` marker convention for workarounds. |

Calavera does not version the plugins. Claude Code uses the latest commit of
this repository as the version of every plugin, so any commit to the repository
counts as an update, even one that does not change the plugin. Claude Code turns
auto-update off by default for this marketplace. To take an update, run
`claude plugin marketplace update calavera`, then
`claude plugin update <plugin>@calavera`, and restart Claude Code. You can also
turn on auto-update for the `calavera` marketplace under `/plugin`,
**Marketplaces**.
Adding the marketplace clones this whole repository into Claude Code's plugin
folder.

Calavera writes nothing into your project for plugins. `calavera apply` does not
install or enable them.

## Web Composer

The recipe composer runs as a small Vite app:

The hosted Composer reads the version currently published under the npm
`latest` tag and only offers integrations supported by that CLI release. New
integrations can therefore land and deploy without producing recipes that the
published CLI cannot apply. If the npm registry is unavailable, the Composer
falls back to the last known-safe v2.2 integration catalog.

When a selected artifact requires an integration that is not selected, the page
says so on the artifact and above the recipe, offers a button that adds the
integration, and does not save or download the recipe until you add it or clear
the artifact.

```bash
npm run web:dev
```

> **Note**: You can also access the UI via [https://calavera.schalkneethling.com](https://calavera.schalkneethling.com)

Open the printed local URL, choose your packs, then either:

- save `calavera.config.json` directly with the browser file picker, or
- download `calavera.config.json`.

Both options are shown by default so users can choose the flow they are most
comfortable with. After saving the file, run the displayed next commands from
the project folder that contains `calavera.config.json`. The optional bootstrap
command prepares agent guidance; the dry-run command previews local changes; the
apply command writes approved changes and, in a project that Calavera does not
manage, then removes Calavera's own files, including the recipe. The page also
shows the command that starts a new project that Calavera manages. Save the recipe
in a folder without a `package.json`, and run the command there:
`npm create project-calavera -- --managed --config calavera.config.json --new`. It
shows that command, and what apply removes, once CLI 8.0.0 is published, because
an earlier CLI refuses `--managed`.

When the recipe was saved outside the project, for example in your downloads
folder, run the commands from the project root and pass the recipe with
`--config <path>`: preview with
`npm create project-calavera apply -- --config ~/Downloads/calavera.config.json --dry-run`,
then apply with
`npm create project-calavera apply -- --config ~/Downloads/calavera.config.json`.
In a project that Calavera manages, apply copies the recipe into the project root
as `calavera.config.json`; in any other project, it leaves the recipe where it is. The
[agent-first command table](#agent-first-command-table) lists the commands for
each package manager.

When the browser exposes WebMCP through `document.modelContext`, the composer
registers a browser parity surface for the MCP recipe composition workflow:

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

WebMCP uses the same shared recipe composition model as the standard MCP server,
but it cannot inspect, dry-run, or apply files in a local project workspace from
the browser. Use `download_recipe` to save `calavera.config.json`, then apply it
with the CLI or standard MCP server from the project root.

Build the composer with:

```bash
npm run web:build
```

## Baseline targets

The independently deployable Baseline Target Explorer explains Widely, Newly, and fixed-year targets, shows the matching Chrome, Edge, Firefox, and Safari versions, and recommends the earliest fixed target for selected CSS features.

Recipes keep integrations as string IDs and carry optional integration-specific settings separately:

```json
{
  "integrations": ["stylelint-baseline"],
  "integrationOptions": {
    "stylelint-baseline": {
      "available": 2025,
      "severity": "warning"
    }
  }
}
```

`available` accepts `"widely"`, `"newly"`, or a supported fixed year. `severity` accepts `"warning"` or `"error"`. Options are rejected unless their integration is selected, and existing recipes without `integrationOptions` retain their previous Stylelint behavior.

Build the Explorer independently with:

```bash
pnpm --filter @calavera/baseline-explorer build
```

## Versioned artifacts

In a project that Calavera does not manage, `apply` installs the artifacts and removes the lock, the package copies, and the cache at its end, so the artifacts are ordinary files of yours. There, `artifacts install`, `artifacts update`, and `artifacts migrate` stop before they write anything and name `apply`, and a later apply of a recipe with an artifact installs the version that is current then. For an old entry in a recipe, the error of `apply` prints the ID entry to put in its place. The rest of this section describes a project that Calavera manages.

New recipes select package-backed skills, hooks, and agents by stable ID:

```json
{
  "ai": [
    { "id": "skill-project-goal" },
    { "id": "agent-technical-devils-advocate", "target": "codex" }
  ]
}
```

Legacy `{ "type", "src", "target" }` entries remain readable during the compatibility window. A legacy entry cannot record inputs, so `apply`, `update`, their dry runs, and the MCP `dry_run_apply` and `apply_recipe` tools refuse, before writing anything, a legacy entry that selects an artifact that needs wiring or inputs, such as `{ "type": "skill", "src": "skills/protected-branch-guard" }`. The error names the entry; run `artifacts migrate`, which rewrites each legacy entry as an ID entry, then apply the recipe again, recording the inputs the artifact needs. `artifacts migrate` rewrites the whole recipe, so when the recipe holds a key twice in one object, or a number that Calavera would write in another spelling, such as `1.50`, the migration and its dry run stop before writing and name the file and the line to edit. Migrate and manage exact versions with:

```bash
create-project-calavera artifacts migrate
create-project-calavera artifacts install
create-project-calavera artifacts status
create-project-calavera artifacts status --check-updates
create-project-calavera artifacts doctor
create-project-calavera artifacts update skill-project-goal
create-project-calavera artifacts update --all --tag next
```

Installation resolves npm packages into `.calavera/packages` and a verified npm cache without changing consumer `package.json` or `node_modules`. The independently versioned artifact packages are not runtime dependencies of the CLI or artifact core, so they do not enter a consumer dependency graph or lockfile through Calavera itself. `.calavera/artifacts.lock.json` records exact versions, integrity, destinations, and payload hashes; `apply` and `apply_recipe` reuse those exact locked versions. When the recipe selects an artifact that has no lock entry, apply installs it first, as `artifacts install` would: `apply --dry-run`, `update --dry-run`, and `dry_run_apply` report each artifact they would resolve and lock, with its version; `apply`, `update`, and `apply_recipe` lock and install only those artifacts, then apply the rest of the recipe.

When the recipe selects any artifact, locked or not, the dry run writes the apply plan, `.calavera/tmp/apply-plan.json`, and the `.gitignore` of that folder, which holds the single line `*`; a dry run writes nothing else. A dry run with `--force` that would replace something of yours writes the plan too, for any recipe, and records in it that `--force` was given and a digest of each version it would replace. The plan records a hash of the recipe the dry run planned, with every input filled in, a digest of `.calavera/artifacts.lock.json`, and the version, tag, and integrity of each artifact without a lock entry that the dry run would install. The next `apply`, `update`, or `apply_recipe` reads the plan and installs exactly those versions, even when a tag has moved since, and refuses a version the registry now serves with another integrity. It stops, keeps the plan, and names the dry run to run again when the plan cannot be used, when the recipe changed since the dry run (for example, it was edited, a terminal prompt was answered differently, or another `--config` or MCP recipe was given), or when the lock changed (for example, `artifacts install` or `artifacts update` ran, or `git pull` changed it). Apply deletes the plan right after its artifact transaction commits, and reports it in `consumedPlanPath`; any stop before that keeps the plan, so a retry meets the same checks. An apply without a dry run resolves each tag, as before. A dry run with no artifact and nothing to replace writes no plan, deletes a plan an earlier dry run left, and reports it in `removedPlanPath`. A dry run that stops keeps the earlier plan, except that one without `--force` deletes a plan that a dry run with `--force` wrote, and its error says so. An apply without `--force` of a recipe that selects no artifact ignores a plan written without `--force` and deletes it. `init --apply` passes its approval in memory and neither writes nor removes a plan in `.calavera/tmp/`; like `apply`, it deletes a plan an earlier release left. `clean` and `eject` remove a plan nobody applied. The dry run writes the plan through a temporary file named `.calavera/tmp/apply-plan.json.*.tmp`; an interrupted dry run can leave one, which the next dry run, apply, `clean`, and `eject` remove.

When apply rebuilds a locked package that is missing from, or changed in, `.calavera/packages`, or installs a version an approved dry run reported, and the registry or the project's artifact cache reports another integrity for it, apply stops before it downloads the package or changes the lock or the installed artifact. The error names the package, the version, both integrity values, and the registry's origin. Before that install commits, apply checks every selected artifact against the project. If an artifact output would overwrite a local edit or a file Calavera does not manage and the run has no `--force`, or the install fails for any other reason, apply stops with an error that names `artifacts install`. When the install stops before its transaction commits, or a partly committed transaction rolls back, the artifact lock, artifact outputs, and Calavera state stay as they were. If the rollback itself fails, the error reports both failures, the project may be partly changed, and the next `apply`, `apply_recipe`, or `artifacts` command other than `artifacts doctor` retries the rollback; a dry run refuses to run until it has. Two Calavera commands never change the same project's artifacts at once. `apply`, `apply_recipe`, `artifacts install`, `artifacts update`, `artifacts migrate`, and `artifacts status` and `artifacts doctor` with `--check-updates` hold `.calavera/artifact-transaction.lock` from their rollback check to their last write, and the lock names their process. A dry run writes no artifact, lock entry, or state, only the apply plan when it has something to record, which it renames into place in one step, and `artifacts status` without `--check-updates` writes nothing of its own, so they hold the lock only while they roll back a pending transaction. A command that needs the lock while another running command holds it stops before it changes anything, names the lock and the transaction journal, `.calavera/artifact-transaction.json`, and tells you to wait for the other command to finish, or, when no Calavera command is running, to remove the lock. A lock whose process has ended is taken over with a warning, and the command then rolls back any transaction the ended command left. A lock taken on another computer, in another container, or in another operating system that shares the computer's name, such as WSL beside Windows, counts as running, because Calavera cannot see that process; when no Calavera command is running there, remove the lock. `artifacts doctor` does not roll it back, because the rollback writes files: it lists the files the rollback would restore or remove, tells you to save any edits to them and then run `artifacts status`, and exits 1. Before a rollback replaces or removes anything, it checks each file and folder it would replace or remove against what the stopped transaction wrote there: the path and kind of each entry, the permissions of each file and folder, the bytes of each file, and the target of each symbolic link. On Windows, the permissions Node.js reports reflect only the read-only attribute. When you have edited one since, or a transaction journal from an earlier Calavera version does not record what it wrote, the rollback changes nothing, names each such path, and tells you to move the path out of the project to keep your edits, or delete it to discard them, before you run the command again. A command that rolls back a transaction, `eject` included, says so and names each path the rollback restored or removed, in its output, in its JSON result as `rolledBackTransaction`, and in any error that follows. The rollback also removes the folders the stopped transaction created for its files while they are still empty, and names them in `removed`. A transaction flushes its files and its journal to the disk before it moves anything, so a power loss cannot keep a move and lose the journal that undoes it. Registry cache entries can remain in an existing `.calavera/cache/npm`. Only `artifacts update` advances a version. When `artifacts install`, an `artifacts update` that names another artifact, or `artifacts update --all` when the tag it resolves (the one `--tag` names, or `latest`) still names an artifact's locked version, resolves a locked version again and the registry reports another integrity for it, the command and its dry run stop before they download any artifact or change the lock, and the error names the package, the version, both integrity values, the registry's origin, and the `artifacts update <id>` command that updates the artifact on purpose. Status is offline unless `--check-updates` is explicit. Run `artifacts doctor` to verify installed outputs, managed state, and local edits without checking the registry. Both `artifacts status` and `artifacts doctor` start with a line that names the project's phase, such as `composed` before the first `apply` or `applied` after it, and what resolves it (ADR-0020). When a selected artifact's files are missing, cannot be read, are not managed by Calavera, or carry a local edit, `artifacts doctor` exits with status 1 and sets `ok` to `false`, with or without `--json`; a healthy project exits 0. It also fails when the project is `unmanaged`, `ejected`, or `incomplete`, when the project's formatter cannot load or refuses a managed file, and when the recipe's managed files cannot be planned, because `apply` stops on the same things. With `--check-updates`, when the formatter cannot format the state that records the artifact cache block, both commands write no block, resolve packages through a temporary cache, and say why: `artifacts status` as a note, exiting 0, and `artifacts doctor` as an error, exiting 1. A selected artifact whose files are present and match the state but that has no lock entry is named as installed, with the `artifacts install` command that records it in the lock. A project whose recipe is not applied yet gets a warning that does not fail it. In text output only, a closing verdict line names each failed check and each artifact with a problem, or says that doctor found none. A selected artifact that is not installed yet, the normal state between `init` and `apply`, is not a problem: text output names it in a note with the command that installs it, and it does not change `ok` or the exit status. When a file of such an artifact already exists without a state record, which `apply` stops on unless the file matches the package, `artifacts status`, `artifacts doctor`, and `doctor` each print a note under the artifact. The note says whether the file matches the version in the project's artifact cache and how to keep the file. The comparison reads a temporary copy of `.calavera/cache/npm` offline, so it contacts no registry and changes nothing in the project, and the `--json` result lists each such file in the artifact's `unrecordedFiles`. A lock entry the recipe no longer selects, whose files were deleted, edited, or are not recorded, is not a problem either, because the entry is a leftover record: `artifacts status` and `artifacts doctor` print it as a warning, which does not change `ok` or the exit status. For an entry whose files were deleted, the warning names the `artifacts install` command. That command drops the entry when it can also install what the recipe selects; otherwise, it stops and names the problem. A selected artifact whose files were deleted still fails. `artifacts status` reports the same problems and still exits 0 when it reports them. With `--check-updates`, `artifacts doctor` checks the registry as `artifacts status --check-updates` does, and writes the cache block as status does. To classify managed files, both commands load the project's formatter as `apply` does. The existing managed-state hashes continue to block overwriting local edits.

`artifacts status` lists each artifact with its locked version and channel, and contacts no registry. With `--check-updates`, it also resolves each artifact on its channel, `latest` or `next`, and for each available update prints the installed and latest versions, a link to the release notes, and the command that applies that update:

```text
skill-project-goal  0.2.0 → 0.2.1 (latest)
  Release notes: https://github.com/schalkneethling/create-project-calavera/blob/HEAD/packages/artifacts/skill-project-goal/CHANGELOG.md#021
  Update: npm create project-calavera artifacts update skill-project-goal
skill-code-review  0.4.0, up to date (latest)
Update every artifact: npm create project-calavera artifacts update -- --all
```

The commands use the runner for the recipe's package manager, add `--tag next` for an artifact on the `next` channel, and add `--config` when the recipe is not `calavera.config.json`. The all-artifacts command appears only when an update is available, the recipe selects more than one artifact, every locked selection follows the same channel, and the update check succeeded for every selected artifact, because `--all` moves every artifact to the channel that `--tag` names. A targeted `artifacts update <id>` advances only the artifact it names. The other locked selections stay at their locked versions, and their outputs and local edits are checked as on every update. A selection that has no lock entry yet stays as it is until `artifacts install` installs it, or until `artifacts update --all` installs it on the channel that `--tag` names, or `latest` without `--tag`. When an update is available and the recipe has such selections, status says so after the update commands. The recipe is the source of truth for which artifacts stay locked: `artifacts install` and `artifacts update` remove the lock entry of an artifact the recipe no longer selects, and leave its installed files in place. Status marks such an artifact as not selected and says that the next install or update removes its lock entry; when the recipe selects no artifacts at all, it names only install, because `artifacts update` then refuses to run. The install or update, its dry run included, names each lock entry it removes or would remove. The release-notes link points at the `CHANGELOG.md` in the directory that the package's published `repository` metadata names on GitHub. When that metadata is missing, names a host other than GitHub, or names no package directory or one outside the repository, status still reports the update and its command, and says that there is no link. When the registry lookup for one artifact fails, for example because the artifact is locked on `next` and npm has no `next` tag for its package, status reports that artifact as "update check failed" and reports every other artifact as usual. It names the cause, the npm configuration Calavera ignored that may explain it, and, where one applies, what to do: follow `latest` instead for a missing `next` tag, wait for the registry to list the version a tag names, point the registry setting at a registry that serves Calavera's packages without authentication when the registry answers 401 or 403, because Calavera sends no credentials, or check the registry settings or the network, then run the check again. Each lookup has a deadline of 15 seconds, so a registry that accepts the connection and never answers does not hold the command: status ends that request, reports the artifact with the code `ELOOKUPTIMEOUT` and a remedy, and checks the next artifact. After a lookup to a registry times out, status sends no further lookups to that registry URL in the same run; a registry on the same host under another path is still checked. It reports each remaining artifact on that registry as "update not checked", with the code `ELOOKUPSKIPPED`, a reason that names the registry, and the same remedy, and it still checks artifacts on other registries. A run therefore waits for at most one deadline per registry that does not answer. A fetch failure also names its kind, such as `request-timeout` or `invalid-json`, and a package document that the registry returns but Calavera cannot read, such as `null`, is reported with the code `EBADPACKUMENT`. A lookup is reported with the code `EINSECUREREDIRECT` when Calavera refuses its redirect: from `https` to plain `http` on a host that is not loopback, or from a plain-`http` registry to plain `http` on another host that is not loopback. The reason and remedy name no URL. An error from the local file system, such as a cache folder Calavera cannot write, still stops the command. The cause names the missing tag, or the registry error code and HTTP status, but never the registry's own message, which is raw registry text that can hold the request URL and response details. An error that Calavera raises itself, such as an invalid `.npmrc` registry or a package whose identity or integrity does not match, still stops the command with its own message. A failed check does not count as a problem for `artifacts doctor`, so it does not change `ok` or the exit status; doctor's closing lines name the artifacts whose check failed. Status does not say that every artifact is up to date while a check has failed. When every artifact is current, status says so. `--json` returns the same information: each artifact's `latestVersion`, `updateAvailable`, `releaseNotesUrl`, `updateCommand`, and `installCommand`, for a selection without a lock entry or a lock entry the recipe no longer selects whose files were deleted, and `updateCheckFailure`, which is null unless the lookup failed and then holds the error's `code`, `statusCode`, `origin` (the origin that answered an HTTP failure, or null), `reason`, `remedy` (null when there is nothing to do), `type` (the kind of a fetch failure, or null), `npmDiagnostics`, and `unsetVariables`, plus `updateAllCommand`, `updateAllBlockedBy`, which names the selected artifacts whose failed check withholds the all-artifacts command, and, without `--check-updates`, `checkUpdatesCommand`. The `--json` results of status and doctor also carry `phase`, `phaseLine`, `formatterFailures`, `managedFilePlanProblem`, and `cacheBlockProblem`, and each artifact has a `condition` with its reason. Each artifact also has `selected`, which is false for a lock entry the recipe no longer selects and null when the recipe file does not exist, and the `--json` result of `artifacts install` and `artifacts update` lists those entries in `removedLockEntries`. The `--json` results of install, update, and status also carry `ignoreChanges`, the artifact cache block the command writes or would write in `.gitignore`, and `pointers`, which explains the block when the command adds it. When install or update cannot remove one of its staging folders after it commits the artifact cache block or the install, the command still finishes and keeps what it committed: it prints a warning that names each folder with the error code and asks you to remove it, and its `--json` result lists the folders in `temporaryFolderLeftovers`, as apply does.

The MCP server's `artifact_status` tool returns the same report as `artifacts status --json`, so an agent can see which artifacts have updates, local edits, or missing files without leaving the MCP tool sequence. Its optional `checkUpdates` input works like `--check-updates`, and its optional `config` input works like `--config`. The tool writes nothing into the project and runs no project code, so it differs from the command in three ways. With `checkUpdates`, it resolves packages through a new temporary cache that it removes afterward, and it writes no artifact cache block, so its `ignoreChanges` and `pointers` are always empty. Because the command reuses a package document that `.calavera/cache/npm` holds for as long as the registry allows, which is a few minutes on the npm registry, the tool can report a release that the command does not report yet. The tool never loads the project's formatter. While an artifact transaction is pending, it does not roll the transaction back as `artifacts status` does. It returns a result with `phase` set to `pending-transaction`, no artifacts, `ok` set to `false`, `rollbackFiles`, which lists the files the rollback would restore from their backups or remove (or is `null` when Calavera cannot read the transaction journal, or the journal fails the checks the rollback runs before it changes anything), and `remedy`, which tells you to save any edits to those files and then run `artifacts status`, which rolls the transaction back. Every other result carries the project's `phase` and its phase line too, and each artifact's `condition`. Because the tool runs no project code, a managed file that needs the project's formatter to classify is `not-checked`, and the phase line then says to run `doctor`. Installing, updating, and migrating artifacts stay CLI commands.

Commit `calavera.config.json`, `.calavera/state.json`, `.calavera/artifacts.lock.json`, and `.calavera/packages/`, but not `.calavera/cache/` or `.calavera/tmp/`. The cache is a local npm download cache, and `.calavera/tmp/` holds Calavera's transient files, such as the record of your last dry run, so neither belongs in Git. `.calavera/tmp/` ignores itself with its own `.gitignore`, so your project's `.gitignore` needs no line for it, and a dry run you never apply shows nothing in `git status`. Apply removes the folder after it removes the plan, when nothing else is in it, and so does `clean`; both keep it while `TMPDIR` points into it, as earlier Bun recovery advice had it. `eject` removes it too, with all it holds, and its list names each file there that Calavera did not write. While the recipe selects an artifact, or while the cache folder exists, `apply` keeps the cache out of Git with a marked block in `.gitignore`, between `# calavera:artifact-cache:start` and `# calavera:artifact-cache:end`, which lists `.calavera/cache/`, and says so when it adds the block. The block also keeps `.calavera/artifact-transaction.lock`, and the temporary and claim files written beside it, out of Git, because a lock that an interrupted command left names a process on your computer and would stop Calavera commands on every other computer. A project that an earlier release applied has a block that also lists the plan at its old path; the next apply updates an unedited block, and its dry run lists that change. That apply, and `clean` and `eject`, also delete a plan the earlier release left at `.calavera/apply-plan.json`, and their dry runs list the deletion. If you already committed it, commit the deletion. The dry run lists the block like the integrations' `.gitignore` blocks. Apply does not repeat a line that your `.gitignore` already holds outside Calavera's blocks: the block holds only the missing lines, and with none missing there is no block. This applies to every `.gitignore` block and to the hook lines in `.vite-hooks/`. The line must be exactly the same, apart from the line ending. The dry run and the summary list each skipped line as already there, and when a later line in `.gitignore` is `!` and the same pattern, they name it, because Git then does not ignore that path. `artifacts install`, `artifacts update`, and `artifacts status --check-updates` write and record the same block before they resolve any package. `--check-updates` does so only when `.calavera/state.json` exists and the project is `composed`, `applied`, or `drifted`; in any other phase, such as once the state is gone, it resolves through a temporary cache and writes nothing into the project. A command that writes the block writes it first, so the cache stays out of Git even when the registry fails part way, and their dry runs list it. An edited block stops these commands before they write anything, as it stops `apply`. A `.gitignore` line does not untrack files Git already tracks, so if a project committed the cache before this block existed, run `git rm -r --cached .calavera/cache` once and commit the result.

In a project that Vite+ manages, Calavera writes each file of a package copy in `.calavera/packages/` as the project's `vp fmt` prints it, so `vp check` and the staged `vp check --fix` hook leave the copies unchanged (ADR-0029). It formats only the types whose formatter output it can check: JSON, Markdown, YAML, JavaScript, TypeScript, and CSS. A file of another type stays as the package shipped it, and the dry run names it, because `vp check` may report it. The lock's payload hash is the hash of the payload as written, and the tarball's integrity still decides which package bytes Calavera accepts. When a copy is not in the shape `vp fmt` gives it, for example after you change the formatter settings in `vite.config.ts`, the next apply rewrites it and records the new payload hash; the dry run lists each rewrite and each hash it replaces. Apply checks the copies only when `vite.config.ts`, `.editorconfig`, the installed vite-plus, or a copy changed since the last apply, which `.calavera/state.json` records under `packageCopies`. In a workspace member whose `fmt` settings differ from the workspace root's, the staged hook, which runs from the root, formats the copies with the root's settings, and apply formats them with the member's, so the two undo each other's changes (#1182). A project that Vite+ does not manage keeps the copies as the packages shipped them.

## macOS update companion

The optional Calavera menu-bar app monitors only project directories that you explicitly register. It is for projects that Calavera manages, because in any other project no recipe, lock, or state is left to read. It reads recipes, artifact locks, and state without changing them; checks npm and GitHub on launch, every six hours, or when you select **Check now**; and deduplicates notifications by component and target version.

For project updates, the app always copies the exact command and never executes it. Opening a terminal is opt-in: save your preferred terminal application's macOS name in the app to open it at the registered directory, or leave the preference blank for copy-only behavior. App updates open a stable GitHub release, and self-updating is intentionally outside v1.

Local development requires Node.js, pnpm, Rust through rustup, and Xcode:

```bash
pnpm --filter @calavera/menu-bar dev
```

Tags matching `menu-bar-v*` run the independent macOS release workflow, which builds a universal signed, notarized, and stapled DMG through the protected `publish` environment.

## Publishing

Calavera publishes to npm from GitHub releases with npm trusted publishing. The
repository workflow is `.github/workflows/publish.yml`, and npm should be
configured with that workflow as a trusted publisher for
`create-project-calavera` and each public workspace package, including
`@schalkneethling/calavera-baseline-core`.

The complete independent-package, static-app, artifact-channel, recovery, and macOS rehearsal is documented in [`docs/release-and-update-journey.md`](docs/release-and-update-journey.md). For the concrete, step-by-step commands to run once a Changesets version PR is open and ready to release, see [`docs/release-runbook.md`](docs/release-runbook.md).

Before the first trusted publish:

- enable 2FA on npm and GitHub;
- remove any `NPM_TOKEN` repository secret;
- create a GitHub environment named `publish` and restrict it to `main`;
- configure npm trusted publishing for this repository, workflow, and
  environment.

To validate the package locally, first install
[`uv`](https://docs.astral.sh/uv/getting-started/installation/). It provisions
the locked Python environment used by SkillSpector and the workflow audit.
`pnpm workflow:check` runs `uvx zizmor@1.25.2 --offline`, so prime that exact
version in uv's cache once while online before using the offline check. The
`pnpm check` quality gate includes the repository's own Knip analysis.

```bash
uv sync --frozen
uvx zizmor@1.25.2 --version
pnpm browsers:install
pnpm check
pnpm web:build
pnpm publish:check
pnpm pack --dry-run
pnpm workflow:check
```

For the 2.0.0 release, create tag `v2.0.0` from `main`, draft a GitHub release
for that tag, and use [`CHANGELOG.md`](CHANGELOG.md) as the starting release
notes. Publishing the GitHub release triggers the trusted-publishing workflow.

The publish workflow checks the project, builds the web composer, packs the
package, audits the workflow with [zizmor](https://zizmor.sh), then publishes
the packed tarball with npm provenance.
