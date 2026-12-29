---
"create-project-calavera": minor
---

Add the optional `typescript-types-rules` integration (#1643, ADR-0036). It adds the script `lint:types`, which reports weak types such as `any`, type assertions, and `JSON.parse` results that nobody checked. `quality` runs it when the recipe requests that script. In a project that Vite+ manages, its linter checks five rules and ast-grep checks the three it has no equivalent for, so each finding is reported once. The linter reads `static-rules/oxlint.json` instead of the project's own lint settings. In any other project, ast-grep checks all nine rules.

Apply installs `@ast-grep/cli` and writes the rules to `static-rules/` and the script to `scripts/lint-types.mjs`. pnpm 11 refuses a package whose install script nobody approved, so the install command carries `--allow-build=@ast-grep/cli` where pnpm installs the package. The dry run shows it. The command leaves it out for a pnpm older than 10.4.0, when the project has already recorded a decision about the package, and when pnpm 10 settings such as `neverBuiltDependencies` conflict with it. pnpm records the approval in `pnpm-workspace.yaml`, or pnpm 10 in a `package.json` that has a `pnpm` field, and the dry run names the file. In a project that Vite+ manages, apply then formats `pnpm-workspace.yaml`, so that `vp check` still passes, unless the file was not formatted that way before.

`lint:types` also checks the code you already have. When the project has TypeScript files, the dry run warns that `lint:types`, and `quality` with it, may fail until you address the existing findings, and names the command that lists them.
