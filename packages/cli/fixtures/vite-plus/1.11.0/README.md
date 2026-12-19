# Vite+ 1.11.0 `vp create` application fixture

Real `vp create` output with the Git hooks that `vp create` sets up by default. The cli-experience rehearsal (`pnpm release:rehearse:cli`) copies it for the `app-vp-check`, `app-hook-commit-unchanged`, and `app-hook-reaches-dot-folders` checks in `scripts/rehearsal-checks.mjs`: it installs the copy, applies a recipe that selects `bombadil`, `fast-check`, a skill, and an agent, runs `vp check`, and commits through the pre-commit hook (#1581). Never apply to these files in place.

## Which pnpm installs it

`package.json` keeps the `devEngines.packageManager` that `vp create` wrote: pnpm 12.30.1, with `onFail: "download"`. So in the copy, the rehearsal's own pnpm, 11.28.10 from `scripts/rehearsal-pins.json`, hands over to pnpm 12.30.1: in the pinned rehearsal on 2026-12-19, `pnpm --version` run in the copy after the install printed 12.30.1. Each run records that version in its versions table as "pnpm in the app fixture".

## How it was generated

- vite-plus: 1.11.0, the version `scripts/rehearsal-pins.json` pins
- Date: 2026-12-19
- Environment: Node.js 26.15.1, pnpm 12.30.1 (the version `vp create` wrote to `devEngines.packageManager`), macOS

Every flag below was checked against `pnpm dlx --package vite-plus@1.11.0 vp create --help`:

```sh
pnpm dlx --package vite-plus@1.11.0 vp create vite:application --no-interactive --package-manager pnpm --git --hooks --no-agent --no-editor --directory application
```

The command ran its dependency install. The output was then copied here without the files listed below.

## Files dropped

- `node_modules/`, which the rehearsal installs from the committed `pnpm-lock.yaml`.
- `.git/`, because a repository cannot hold another one. The rehearsal runs `git init` before the install, as `vp create` does, so the `prepare` script (`vp config`) can point Git at `.vite-hooks`.
- `.vite-hooks/_/`, which `vp config` writes on every install and which its own `.gitignore` excludes from Git.

## Differences from the 1.0.0 application

The 1.0.0 application in `../1.0.0/application` was generated with `--no-git --no-hooks`. With hooks, `vp create` also writes `.vite-hooks/pre-commit` (`vp staged`), a `staged` block in `vite.config.ts` that runs `vp check --fix` on every staged file, and a `prepare` script that runs `vp config`. Apart from the hooks, 1.11.0 adds `.env` lines to `.gitignore`, pins `vite` to `@voidzero-dev/vite-plus-core@8.4.4000` and drops `peerDependencyRules` in `pnpm-workspace.yaml`, and no longer writes `"include": ["src"]` in `tsconfig.json`.

The repository excludes all of `packages/cli/fixtures` from `tsc` (root `tsconfig.json`) and Knip (root `knip.json`), and root `.stylelintignore` excludes this application from Stylelint, because its `src/style.css` is the template's.
