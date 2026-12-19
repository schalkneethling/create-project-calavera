# @schalkneethling/calavera-hook-auto-approve-safe-commands

## 0.2.3

### Patch Changes

- 1f8f7e2: The published hook packages no longer carry `hook.mts`, the TypeScript twin of `hook.mjs` that Calavera never installs. In a Vite+ project, `vp check` type-checks the package copy under `.calavera/packages/`, and `hook.mts` failed that check because the project's `tsconfig.json` does not include `.calavera/`, so Node.js types were missing. The `vp staged` pre-commit hook then refused the commit after `apply`. A project that already locked an earlier version keeps failing until it runs `artifacts update` for both hooks and then deletes the earlier version folders, such as `.calavera/packages/hook-block-dangerous-commands/0.2.2/`, because `artifacts update` writes the new version beside the old one and does not remove it. The behavior of both hooks is unchanged.

## 0.2.2

### Patch Changes

- c0f1e91: The installed `hook.mjs` now ships in the form Oxfmt produces, so the Vite+ pre-commit hook (`vp staged`, which runs `vp check --fix`) no longer rewrites it in a project, and the next apply no longer refuses it as a local edit. A hook that `vp staged` already reformatted matches the new version exactly, so the next apply accepts it again. The behavior of both hooks is unchanged.

## 0.2.1

### Patch Changes

- fba4a61: Drop the upper bound from the Calavera compatibility range so the artifact installs on create-project-calavera 3.0.0 and later. Every artifact declared `<3`, and the 3.0.0 CLI rejected all of them at install time while the hosted Composer hid them as waiting for a newer CLI. The lower bound stays: it is what keeps Composer from offering an artifact before a CLI that can install it is published. A change to the manifest contract itself is signaled by `schemaVersion`, not by a CLI major. The artifact catalog in `@schalkneethling/calavera-artifact-core` carries the same ranges and changes with them.

## 0.2.0

### Minor Changes

- dd70f1e: Extract every maintained Calavera skill, hook, and agent into an independently versioned package backed by a validated artifact manifest and shared catalog.

### Patch Changes

- 76d85ef: Retry the prerelease cohort after correcting the package artifact upload destination.
- e3e46a7: Verify the complete prerelease cohort through npm trusted publishing without a token fallback.
- 71d46d1: Retry the complete prerelease cohort with npm-compatible provenance metadata.

## 0.2.0-next.3

### Patch Changes

- e3e46a7: Verify the complete prerelease cohort through npm trusted publishing without a token fallback.

## 0.2.0-next.2

### Patch Changes

- 71d46d1: Retry the complete prerelease cohort with npm-compatible provenance metadata.

## 0.2.0-next.1

### Patch Changes

- 76d85ef: Retry the prerelease cohort after correcting the package artifact upload destination.

## 0.2.0-next.0

### Minor Changes

- dd70f1e: Extract every maintained Calavera skill, hook, and agent into an independently versioned package backed by a validated artifact manifest and shared catalog.
