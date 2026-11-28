---
"create-project-calavera": patch
---

`apply` now runs the command that creates `package.json` (such as `pnpm init`) and the development dependency install (such as `pnpm add --save-dev`) with `COREPACK_ENABLE_AUTO_PIN=0`, as `--new` already does for `vp create`. Before, Corepack could add a `packageManager` field to a `package.json` above the project, a file that no dry run named. This could happen under `--manifest-choice create-here`, or in any project whose `package.json` sets no `packageManager`, when Corepack 0.32.0 or earlier runs the package manager, or a later Corepack runs it with `COREPACK_ENABLE_AUTO_PIN=1` set. A `COREPACK_ENABLE_AUTO_PIN` value set in your environment is overridden for these two commands only (#1244).
