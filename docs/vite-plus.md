# Calavera and Vite+

This page is for a reader who already knows Vite+ and wants to know what
Calavera adds on top of it, and what it deliberately leaves alone.

## The litmus test

Anywhere Calavera is fighting with or reimplementing something Vite or Vite+
already does well, Calavera steps aside, delegates to Vite+, and removes that
part of its own tooling. Removed means removed: no deprecated path, no
compatibility shim, no legacy profile. This is the same test css-console
applies to DevTools (`docs/evolution-brief.md` Section 3, C1; `AGENTS.md`).
Applied to the whole toolchain, the test resolves to one rule: Calavera
scaffolds no JavaScript or TypeScript linter, formatter, TypeScript
configuration, or test runner for any project, whether or not that project has
adopted Vite+ (ADR-0009, Decision). The static rules of the `typescript-types`
skill are the one exception (ADR-0036).

## What Vite+ provides and what Calavera adds

Vite+ provides the toolchain (`vp --help` and `vp create --help`, vite-plus
1.0.0):

- `vp create`: create a new project from a template.
- `vp migrate`: migrate an existing project to Vite+.
- `vp lint`, `vp fmt` (`vp format`), `vp check`: lint, format, and run format,
  lint, and type checks.
- `vp test`: run tests.
- `vp build` and `vp pack`: build for production, or build a library.

Calavera adds, on top of that toolchain:

- The integration catalog's eighteen entries: EditorConfig, Stylelint,
  Stylelint standard config, CSS property ordering, CSS Baseline, SCSS support,
  Stylelint stylistic rules, Logical CSS, CSS property type validation, Knip,
  HTML Validate, Varlock, GitHub repository controls, Stryker mutation testing,
  Bombadil, fast-check, TypeScript type rules, and React Doctor
  (`packages/cli/src/catalog.js`).
- Mutation testing with Stryker, which neither vite-plus nor Vitest provides.
  Stryker runs the project's Vitest tests with the Vitest that vite-plus
  installs, or, when the recipe sets `integrationOptions.stryker.testRunner` to
  `node:test`, the project's `node:test` tests through Stryker's tap runner.
  Calavera offers it only in a project that Vite+ manages, whichever runner the
  recipe names, and not at a workspace root (ADR-0009, ADR-0014). It adds a
  `test:mutation` script and stays out of `quality`.
- Property-based UI testing with Bombadil, which neither vite-plus nor Vite
  provides: Vite+ builds and serves the app, and Bombadil explores it. The
  managed runner, `scripts/explore-ui.mjs`, runs `vp build` and `vp preview`,
  so Vite+ keeps owning the build and the server, unless the recipe records
  other commands in `integrationOptions.bombadil`. A project that Vite+ does not
  manage records the command that serves its app there (ADR-0037). Calavera does
  not offer it at a workspace root (ADR-0027). It adds a
  `test:explore` script and stays out of `quality`. The catalog lists it as
  `experimental`.
- Property-based testing with fast-check, which neither vite-plus nor Vitest
  provides. The project's own tests import fast-check, so its properties run in
  `vp test` under Vitest, or under `node --test`. Calavera offers it with or
  without Vite+, and not at a workspace root (ADR-0028, ADR-0037). It adds
  no script of its own and no step to `quality`. The catalog lists it as
  `optional`.
- TypeScript type rules, which check what the `typescript-types` skill teaches.
  In a project that Vite+ manages, the `lint:types` script runs five rules of the
  linter in Vite+, from `static-rules/oxlint.json`, which cover six of the nine
  rules. ast-grep runs only the three rules the linter has no equivalent for, so
  each finding is reported once. In any other project, ast-grep checks all nine rules
  (ADR-0036). The catalog lists the integration as `optional`.
- AI artifacts: skills, hooks, and subagents under `.agents/`, versioned as npm
  packages and tracked for updates (`docs/evolution-brief.md` Section 3, C3).
- MCP registration: a project-local server for Claude Code, Codex, Cursor, or
  OpenCode, so an agent composes and applies a recipe without leaving the
  editor (`docs/evolution-brief.md` Section 3, C3).
- GitHub repository governance: a desired-state policy, Dependabot
  configuration, and drift checks (`github-repository-controls` in
  `packages/cli/src/catalog.js`).
- The apply pipeline's safety properties and release verification
  (`docs/evolution-brief.md` Section 3, C3).
- The Baseline engine and the CSS verification lane, kept until Oxlint's CSS
  language plugin ships (`docs/evolution-brief.md` Section 3, C3).

## How Calavera knows a project is managed by Vite+

Calavera decides `vp`-managed status with one primary signal: whether
`vite-plus` appears as a key of `dependencies` or `devDependencies` in the
project's own `package.json` or in the nearest ancestor manifest that
declares it, walking upward to the filesystem root (ADR-0001, "The signal set
and its precedence"). That single walk is the ancestor rule: a workspace
member with no local declaration still reads as managed when its workspace
root declares the dependency, because the walk keeps climbing past the
member's own manifest.

Detection returns one of three statuses. `managed` means the primary signal
matched. `unmanaged` means the walk completed with no match. `unknown` means
the inspected directory has no readable `package.json` of its own, so no
ancestor result can promote it to `managed` or `unmanaged` (ADR-0001, "The
pure-function contract"). See ADR-0001 for the full contract, including the
corroborating signals that are recorded but never decide the verdict.

## Start a new project

`--new` is the one command that starts a project with both tools: it
confirms, spawns `vp create` through a package-manager runner with inherited
stdio, and continues into the `--init` bootstrap only when the child exits
zero and detection reports `managed` on the scaffolded directory (ADR-0010,
Decides). The npm form needs the `--` separator before Calavera flags, and the
pnpm, Yarn, and Bun launchers take `--new` directly, matching how they already
take `--init` (ADR-0010, Decision 5; `docs/agent-first-calavera-workflow.md`):

```bash
npm create project-calavera -- --new vite:library --no-interactive --package-manager pnpm
pnpm dlx create-project-calavera --new vite:library --no-interactive --package-manager pnpm
yarn dlx create-project-calavera --new vite:library --no-interactive --package-manager pnpm
bunx create-project-calavera --new vite:library --no-interactive --package-manager pnpm
```

Everything after `--new` forwards to `vp create` verbatim, including a `--`
that introduces template arguments; Calavera declares, validates, or renames
none of it (ADR-0010, Decision 5). The confirmation, shown before the spawn,
states the exact command line and working directory, that the runner may
download vite-plus, that Vite+ asks its own questions and Calavera does not
answer them, that dependency installation cannot be skipped, that Vite+ may
offer to clear a non-empty target directory, that Calavera's dry run does not
preview what Vite+ writes, and that `--init` runs automatically afterward
(ADR-0010, Decision 4). Vite+ owns every question it asks and every file it
writes; Calavera only orchestrates the hand-off (ADR-0010, Decides).

If you composed a recipe first, pass it with `--config` before `--new`:
`npm create project-calavera -- --config ~/Downloads/calavera.config.json --new`.
Calavera validates the recipe before `vp create` runs, copies it into the
scaffolded project as `calavera.config.json`, and prints the preview and apply
commands for it. It does not apply the recipe.

Calavera does not manage a project that starts this way: the first apply installs
the tooling and then removes Calavera's own files, including the recipe. The
exception is a project in a workspace that Calavera already manages. To start a
project that Calavera manages, put `--managed` before `--new`, for example
`npm create project-calavera -- --managed --new` (ADR-0035).

## Add Calavera to an existing Vite+ project

Scaffold with `vp create`, then bootstrap Calavera from the new project root
(`docs/agent-first-calavera-workflow.md`, "New Vite+ project"):

```bash
vp create
cd <created-project>
npm create project-calavera -- --init
```

For a project that predates Vite+, run `vp migrate` first. For a monorepo, run
it at the workspace root, not inside a single workspace member: "Migrate
monorepos from the workspace root so shared manifests, catalogs, overrides,
and lockfiles remain consistent" (<https://www.viteplus.dev/guide/migrate>),
because migration updates the package-manager configuration, catalogs, and
lockfiles that every member shares (ADR-0009, Decision).

## What the dry run tells you

`explain_recipe`, `compose_recipe`, and `dry_run_apply` carry a Vite+ report
built from the detection result (ADR-0011, Decision). On a managed project:

> Vite+ detection: managed. This project is vp-managed (vite-plus-dependency
> signal at package.json).
>
> JavaScript and TypeScript linting, formatting, type-checking, and testing
> are provided by Vite+, not by Calavera.

On an unmanaged project:

> Vite+ detection: unmanaged. No vite-plus dependency was found in this
> manifest or any ancestor manifest.
>
> Calavera provides no JavaScript or TypeScript toolchain; adopting Vite+ with
> vp create or vp migrate is optional for the selected recipe.

(ADR-0011, Decision; `packages/cli/src/index.js`, `vitePlusReport`.) When the
verdict is unmanaged but a corroborating signal, such as a leftover `vp`
script, is still present, a conflict line naming those signals sits between
the two lines above; when the verdict is unknown because `package.json` could
not be read, the report names the nearest ancestor manifest and its verdict
when one exists (ADR-0011, Decision).

## How apply installs development dependencies

In a project detection reports as managed, `apply` installs the recipe's
development dependencies with Vite+, by running `vp add -D <packages>`. Vite+
then runs the package manager and the version the project pins, for example
in `devEngines.packageManager`, which is the one `vp create` installed
`node_modules` with. Calavera does not choose a package manager there, so
`--package-manager` and the MCP `packageManager` input do not change the
install command (ADR-0012, Decision 1). A directory without a `package.json`
of its own inside a Vite+ workspace, such as a new workspace member, also
installs through Vite+, although detection reports it as unknown.

Calavera runs the `vp` bin of the vite-plus package the project itself
resolves, found the way Node.js finds any dependency: in the project's own
`node_modules`, then in each ancestor's, so a workspace member uses the
vite-plus installed at the workspace root. It starts that bin with the running
Node.js, so it does not need `vp` on `PATH` and never runs a globally
installed `vp` of another version (ADR-0012, Decision 2). Calavera decides the
install command and locates the bin before `apply` writes anything, including
a new `package.json`. If the project's vite-plus is not installed, or cannot
be used, `apply` stops at that point; install the project's dependencies, then
run `apply` again. `apply --no-install` does not get around this, because
Calavera also formats the JSON and Markdown files it writes with the project's
own `vp fmt`, in memory and before the dry run, so the files pass `vp check` as
written. That includes `.calavera/state.json` and
`.calavera/artifacts.lock.json`, so the Vite+ pre-commit hook, which formats
the staged files, commits them as Calavera wrote them. In a project Vite+ does not manage, those files are written
unformatted.

Oxfmt also reads indentation, line endings, the final newline, line length,
and quote style from the nearest `.editorconfig` at or above the project root.
When the recipe includes `editorconfig`, apply writes Calavera's
`.editorconfig`, but the formatter can only read the settings already on
disk. So if a `.editorconfig` in the project root or a parent folder sets any
of those differently from Calavera's, the dry run and `apply` stop and name
the file and the setting. Save Calavera's `.editorconfig`, which the error
prints, in the project root, or leave `editorconfig` out of the recipe, then
run `apply` again.

`clean` makes the mirror decision. When the recipe no longer includes
`editorconfig`, `clean` removes Calavera's `.editorconfig`, and the settings
in a parent folder's `.editorconfig` apply again. If those differ from
Calavera's, `clean` and its dry run stop before changing anything, because
`clean` formats `.calavera/state.json` before it removes the file. Delete
`.editorconfig` yourself, or keep `editorconfig` in the recipe, then run
`clean` again.

The dry run makes the same decision. Under its Integrations heading,
`apply --dry-run` prints, for example, `Install command: vp add -D knip`,
followed by the Node.js and `vp` that apply runs it with, or by the reason
apply would stop. When the project already lists every package in
`devDependencies`, a note says that apply still runs the command, which can
update their versions and the lockfile. `dry_run_apply` and
`apply --dry-run --json` report these as `installCommand` and `installNotes`
(ADR-0012, Decision 3). With `--no-install`, the dry run says instead that
the packages will not be installed and gives the command to install them
later. An apply that skips the install says the same after it runs, and
`apply --no-install --json` and `apply_recipe` with `noInstall` report the
command as `laterInstallCommand`, because `installCommand` is `null` when
apply skips the install. A project detection reports as unmanaged, or as
unknown outside a Vite+ workspace, keeps its package manager's own command,
such as `pnpm add --save-dev knip`.

At the root of a pnpm workspace, whose `pnpm-workspace.yaml` lists the
member `packages`, pnpm refuses to add a dependency unless it is told to add
it to the workspace root (`ERR_PNPM_ADDING_TO_ROOT`). There, Calavera adds
`-w` (`--workspace-root`) to the install command: `vp add -D -w knip` in a
project Vite+ manages, and `pnpm add --save-dev -w knip` in a pnpm project
Vite+ does not manage. The dry run names the same command. A workspace
member, and a project whose `pnpm-workspace.yaml` holds only catalogs or
settings, keeps the command without `-w`.

If the install fails, `apply` has already written the recipe's files,
`package.json` scripts, configuration, and `.calavera/state.json`. The error
lists what was written, gives the exact install command, which runs without
`vp` on `PATH`, says how it failed, and shows the last lines of its output. To
finish the install, run that command in the project directory (ADR-0012,
Decision 4).

In a directory without a `package.json` of its own, but with a manifest above
it, `apply` does not choose what to do (#430, ADR-0001). The dry run names the
ancestor manifest and offers three choices: `create-here`, `apply-at-ancestor`,
and `abandon`. An `apply` in a terminal without `--yes` or `--json` asks once;
any other `apply` reports the choices and stops before writing anything. Give
the choice with `--manifest-choice`, or with the `manifestChoice` input of
`dry_run_apply` and `apply_recipe`. `apply-at-ancestor` applies in the ancestor
manifest's directory, which Calavera inspects again, so the verdict is that
directory's own; it stops when that directory already has a Calavera recipe or
state. `init --apply` runs in such a directory only with
`--manifest-choice create-here`, because it writes the recipe there first.

With `create-here`, `apply` creates `package.json` with the package manager's
`init` command, and the dry run names that command. A directory like this was
not scaffolded by `vp create`, which always writes a `package.json`, and `init`
writes only that file, without linking `node_modules`. The development
dependency install that follows still goes through `vp add -D` when the
ancestor is managed (ADR-0012, Decision 1). The files Calavera generates
follow the same verdict: when the ancestor is managed, `apply` formats them with
the ancestor's `vp fmt` before it writes them, and so does Calavera's own
`init` command for the recipe, with or without `--apply` (#961, #1086). When
the ancestor is not managed, Calavera writes them unformatted. The
`package.json` that the package manager's `init` creates follows the same
verdict (#1085). The package manager writes its keys in its own order, and a
real vite-plus 1.7.0 run showed that `vp fmt` sorts them, so the ancestor's
`vp check` failed on the file. When the ancestor is managed, `apply` formats
`package.json` with the ancestor's `vp fmt` three times: as soon as `init`
writes it, after adding its scripts, and after the development dependency
install, because `vp add -D` adds `devDependencies` as the last key. The dry
run cannot show that file's text, because the package manager writes it only
when `apply` runs.

Every `apply` that creates `package.json` with `init` keeps a record of it in
`.calavera/state.json`, whether or not the ancestor is managed. As soon as
`init` has written the file, and before formatting it, `apply` records
`createdPackageJSON` with the hash of the text it last wrote to
`package.json`, and it updates the hash each time it or its install writes the
file. If anything stops that `apply`, including a format or an install that
fails, the next `apply` formats `package.json` the same way, although the file
now exists, as long as the file still has the recorded text.

The dry run reports `package.json` as unchanged only when the formatted text is
the file's bytes, so `apply` writes nothing. When the format changes more than
the scripts, the dry run says so under the `package.json` line, for example
`Would format it with vp fmt from vite-plus 1.7.0, which reorders its keys;
Calavera or its install wrote its current text`, and `--json` reports the same
sentence as the `formatting` field of the `package.json` change.

A `package.json` with any other text is yours: it keeps the order you give its
keys, and `apply` drops the record. `apply --no-install` keeps the record, so
the `apply` that runs the development dependency install formats the file
afterward and drops the record. When an install fails, the error says to run
`apply` again, which installs and formats `package.json`. If you run the
install command yourself instead, it changes the text, so Calavera leaves the
file as the install wrote it, and `vp check --fix` in the ancestor formats it.
A stopped `apply` leaves `.calavera/state.json` next to the new
`package.json`.

In a project that Calavera does not manage, which is the default, a finished
`apply` removes `.calavera/state.json` and the record with it. `apply
--no-install` therefore keeps no record there, and its summary ends with the
install command. That command changes the text of `package.json`, so run
`vp check --fix` in the ancestor afterward.

Calavera runs that `vp fmt` in the new project's directory, not in the
ancestor's. Runs against vite-plus 1.7.0, under a single ancestor project and
under a workspace package, showed that `vp fmt` looks upward from its working
directory for the nearest `vite.config.*` file with a `fmt` block (#1087). So
it finds the ancestor's, applies its settings, and applies its `ignorePatterns`,
which are relative to the ancestor's directory. The output matched a run in the
ancestor's directory, and the ancestor's `vp check` accepted it.

The same runs found two cases where they disagree, which #1182 tracks:

- A `.editorconfig` in the new project's directory. Oxfmt reads `.editorconfig`
  only from its working directory upward, so Calavera's run uses that file and
  the ancestor's `vp check` does not, and the check can fail.
- A `vite.config.*` file with its own `fmt` block in a folder below the
  workspace root, such as a workspace package above the project. `vp fmt` uses
  that block, but `vp check` uses the workspace root's `fmt` block when one
  exists, so the check can fail. The Vite+ documentation recommends
  `fmt.overrides` in the root `vite.config.ts` instead of nested `fmt` blocks.

## What the quality script runs

In a project Calavera delegates to Vite+, the same projects whose development
dependencies `vp add -D` installs, the generated `quality` script runs the
Vite+ checks first and then Calavera's own scripts, each only when its
integration is selected, with the package manager's run command
(ADR-0013, Decision):

```text
vp check && vp test --passWithNoTests && pnpm lint:styles && pnpm lint:html && pnpm knip && pnpm react:doctor && pnpm env:load
```

`vp check` runs the format, lint, and type checks once. `vp test` runs the
tests once rather than in watch mode, and `--passWithNoTests` keeps a project
without test files, such as a new one, from failing `quality`. At a workspace
root, the test step is `vp run -r test` instead, the form the
`vp create vite:monorepo` template uses in its `ready` script: it runs the
`test` script of the root and of each member, with that member's
configuration. For pnpm, a workspace root is a directory whose
`pnpm-workspace.yaml` lists `packages`; for npm, Yarn, and Bun, it is one whose
`package.json` lists `workspaces`. When neither the root nor any member
defines a `test` script, `vp run -r test` would fail with
`Task "test" not found`, so `quality` leaves the step out, and the dry run
says so, for example
`Would omit vp run -r test from script quality: neither the workspace root nor any workspace member defines a test script, ...`.

A project Vite+ does not manage keeps a `quality` script without `vp`. No
other generated script calls `vp`, so Calavera writes no script that repeats a
`vp` command. Such a project gets `quality` only when it runs two or more
of Calavera's scripts. With only one, `quality` would only repeat that script,
for example `npm run knip`, so Calavera does not generate it, and the dry run
says so:
`Would omit script quality: quality was requested, but it would only run "npm run knip", so Calavera does not generate quality as an alias of that script.`
Apply records the value it writes to `quality` in the `packageScripts` record
of `.calavera/state.json`, as it records every script it writes (ADR-0025). A
state file from 7.0.0 to 7.0.1 holds the value as `qualityScript` instead,
which apply converts once. When apply writes no `quality`, it keeps a record
that still equals the project's value, and records the script as your own when
you changed it. When apply does not generate
`quality`, it removes the existing `quality` if that record holds exactly the
same value, whatever recipe Calavera wrote it for, because the record shows
that Calavera wrote it. A value the record does not hold is kept, so a
`quality` that apply kept as your own, or that you edited, is never removed by
a later apply of this release. A recipe that sets `scripts.quality` to `false`
leaves `quality` alone: apply neither writes nor removes it, and keeps a record
that holds the project's value, so a later apply that omits a requested
`quality` can still remove the value Calavera wrote. A state file from a
release before 7.0.0, which has neither `packageScripts` nor `qualityScript`,
does not show who wrote
`quality`: those releases wrote no `quality` when the recipe turned it off, and
the state file does not record that choice. Apply then keeps the value, even one an earlier release
wrote, such as `npm run knip`, or `npm run lint` from before the Stylelint
rename, and the dry run names the match:
`... package.json keeps its quality script, "npm run knip", because Calavera cannot show that it wrote that value. It matches a value an earlier release wrote for this recipe, so remove it if you did not write it yourself.`

When apply generates `quality` but the project's `quality` holds a value
Calavera cannot show it wrote, such as one you edited, apply keeps it as your
own and names it once, with the dry run that shows what replaces it,
`apply --dry-run --force` (ADR-0025 and ADR-0031). A kept `quality` does not get the
steps a later recipe or release adds, and one that still runs `lint`, which the
Stylelint rename removes, fails until you replace it.

Playwright and other test suites are not part of `quality`; add them to your
own scripts.

The Stylelint scripts are `lint:styles` and `lint:styles:fix`. A project Calavera
applied to before this change has them as `lint` and `lint:fix`. The next
apply renames each one whose value is exactly a value Calavera wrote for it
that runs Stylelint, in this release or an earlier one, and keeps its position
in `scripts`; the
dry run shows it, for example `Would rename script lint to lint:styles`. Any
other `lint` or `lint:fix` is kept as your own, Calavera writes `lint:styles`
beside it, and the dry run warns that your `lint` no longer runs as part of
`quality`. When you already have a `lint:styles` of your own, Calavera renames
nothing and overwrites nothing, the dry run warns about it, and `quality` runs
your `lint:styles`.

## Profiles

Calavera offers two profiles. `default` composes `editorconfig`, `stylelint`,
`stylelint-standard`, and `stylelint-baseline`; `minimal` composes only
`editorconfig` (`packages/cli/src/recipe.js`, `profileDefaults`). Neither
carries a JavaScript or TypeScript toolchain component, so the same profile
applies whether or not the project is Vite+-managed (ADR-0011, Decision).

The `modern` and `classic` profiles were removed once their defaults became
identical to each other. A recipe naming either one fails validation with a
message naming the replacement, for example: "Invalid profile: modern. Allowed
values: default, minimal. The modern profile was removed; use default
instead." (ADR-0011, Decision; `packages/cli/src/recipe.js`,
`assertKnownProfile`.)

`doctor` warns about a recipe that still names either one, with the same
replacement, because `apply` refuses that recipe (#1082). The warning is
advisory, so it does not change `doctor`'s exit status.

## Not yet

- [#433](https://github.com/schalkneethling/create-project-calavera/issues/433): regenerate the `vp` detection fixtures against a newer vite-plus release.
- [#430](https://github.com/schalkneethling/create-project-calavera/issues/430): offer create-here, apply-at-ancestor, or abandon when the inspected directory has no manifest of its own.
