---
"@schalkneethling/calavera-hook-auto-approve-safe-commands": patch
"@schalkneethling/calavera-hook-block-dangerous-commands": patch
---

The published hook packages no longer carry `hook.mts`, the TypeScript twin of `hook.mjs` that Calavera never installs. In a Vite+ project, `vp check` type-checks the package copy under `.calavera/packages/`, and `hook.mts` failed that check because the project's `tsconfig.json` does not include `.calavera/`, so Node.js types were missing. The `vp staged` pre-commit hook then refused the commit after `apply`. A project that already locked an earlier version keeps that copy until `artifacts update` installs this one. The behavior of both hooks is unchanged.
