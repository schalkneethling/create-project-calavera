# @schalkneethling/calavera-skill-frontend-testing

## 0.3.0

### Minor Changes

- d882da8: The frontend testing skill gains `references/property-based-testing.md`, which teaches an agent to write a property-based test that can fail and to show that it does, with fast-check and Bombadil. It covers when a property adds to example tests, comparing with an oracle, generators that reach the case under test, breaking the code on purpose, reading and replaying a failure, starter properties for Vitest and `node:test`, where slow oracle properties go, and Bombadil specifications. `SKILL.md` links it from the implementation tests step (#1503).

## 0.2.2

### Patch Changes

- fba4a61: Drop the upper bound from the Calavera compatibility range so the artifact installs on create-project-calavera 3.0.0 and later. Every artifact declared `<3`, and the 3.0.0 CLI rejected all of them at install time while the hosted Composer hid them as waiting for a newer CLI. The lower bound stays: it is what keeps Composer from offering an artifact before a CLI that can install it is published. A change to the manifest contract itself is signaled by `schemaVersion`, not by a CLI major. The artifact catalog in `@schalkneethling/calavera-artifact-core` carries the same ranges and changes with them.

## 0.2.1

### Patch Changes

- ad107fd: Apply upstream review corrections to frontend, publishing, and agent artifacts, and exclude installed Calavera package and Claude agent payloads from downstream CodeRabbit reviews.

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
