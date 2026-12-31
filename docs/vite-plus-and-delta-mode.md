# Vite+ Awareness And Delta Workflows

Calavera remains a tooling composer, not an application scaffold. Vite+ awareness
should therefore live in catalog metadata and doctor guidance rather than in
generated scripts that assume a specific app starter or task runner.

## Vite+ Awareness

The authoritative answer to whether a project is managed by Vite+ comes from
one pure function, and `inspect_project` reports its result as the optional
`vitePlus` field and four stable finding kinds. The primary signal is a
`vite-plus` key under `dependencies` or `devDependencies` in the inspected
project's own `package.json` or the nearest ancestor manifest that declares
it, matched exactly as Vite+ matches it for its own self-check; see
[ADR-0001](./adr/0001-vite-plus-detection-signal.md) for the full signal set,
the corroborating signals, and the fixture table. Catalog metadata still
describes the project shapes an integration suits, and the Vite+ warnings
`doctor` reports stay advisory, so they do not change its exit status:

- Catalog metadata should describe framework-specific integrations, including
  whether an integration is useful for Vite, Vite+, React, Vue, Svelte, or another
  project shape.
- `doctor` can surface advisory messages when a recipe and detected project files
  appear mismatched. In a project Vite+ manages, it reads the same detection
  function as `inspect_project` and warns about each JavaScript or TypeScript
  toolchain integration the recipe still selects, such as `oxlint` or
  `typescript`. Those integrations were removed from the catalog
  (ADR-0002 to ADR-0006), so `apply` refuses the recipe until they are
  removed. The warning names the integration and the matched detection signal,
  and `doctor` still writes nothing.
- `doctor` also warns, in any project and whatever the Vite+ status, about
  two kinds of recipe value that `apply` refuses: an integration ID the catalog does
  not hold, and a profile that ADR-0011 removed, such as `modern`. Outside a
  project Vite+ manages, a removed toolchain integration is named with the
  ADR that removed it and ADR-0009's advice to run `vp create` or
  `vp migrate` first. Any other unknown ID is named by its position in
  `integrations`, so `doctor` does not repeat text from the recipe.

Generated package scripts should stay ordinary package-manager scripts. Calavera
should not replace them with `vp` commands or assume that a Vite+ project wants a
different lint, format, or typecheck command. The one exception is the
aggregate `quality` script: in a Vite+-managed project it runs `vp check` and
the Vite+ test step before Calavera's own scripts
([ADR-0013](adr/0013-quality-runs-vite-plus-checks.md)). The `lint:types` script
of the TypeScript type rules is the one other script that calls `vp`: it runs the
linter with rules that `vp check` does not run
([ADR-0036](adr/0036-typescript-types-skill-and-static-rules.md)). If
Vite+-specific behavior becomes useful later, it should be modeled as an
explicit catalog integration so the CLI and composer can expose it
consistently.

## Delta Workflows

Full-project lint, format, typecheck, and quality scripts remain the default.
Calavera should not generate changed-file runners or package scripts such as
`lint:changed`, `format:check:changed`, or `quality:changed`.

Calavera can install tools, write configuration, add dependencies, and add
ordinary package scripts that call those tools. From there, execution should be
delegated to the tool or project workflow itself. Delta execution belongs in:

- tool-native changed-file or cache-aware options;
- project-specific package scripts;
- Vite+/`vp` commands when a project explicitly adopts them;
- CI workflow logic that already knows the pull request base and changed paths.

Future support should only be added when a tool exposes a stable native delta
command that Calavera can call directly as that tool's documented interface.
Calavera should not filter file lists itself and pass them through as a
man-in-the-middle.

The one exception, a wrapper around a tool, is `scripts/lint-html.mjs`, which
`lint:html` runs (issue #644). It is not a delta runner and does not filter file lists:
`html-validate` exits with an error when no file matches and has no option to
allow empty input, so a project without static HTML files would fail
`lint:html`. The wrapper asks HTML Validate's own file expansion whether any
file matches. When none does, it exits successfully without running
`html-validate`. Otherwise, it runs `html-validate` with the same arguments and
exit code, and with any option, such as `--stdin` or `--ext`, it runs
`html-validate` directly. The reasons Calavera stopped generating
`.calavera/run-if-files.mjs` (issue #241) do not apply, because the wrapper
passes no file list of its own. Remove the wrapper, and generate
`html-validate` directly in `lint:html`, when `html-validate` gains an option
that allows empty input, as Stylelint's `--allow-empty-input` does.
