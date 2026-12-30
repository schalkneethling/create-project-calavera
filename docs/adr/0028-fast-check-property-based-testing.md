# ADR-0028: fast-check Property-Based Testing as an Optional Integration for Vite+-Managed Projects

- **Status:** Proposed (2026-12-07)
- **Date:** 2026-12-07
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1501; implementation https://github.com/schalkneethling/create-project-calavera/issues/1502, guidance https://github.com/schalkneethling/create-project-calavera/issues/1503, and surfaces https://github.com/schalkneethling/create-project-calavera/issues/1504
- **Code references:** Line numbers refer to `main` at commit f7914e3.
- **Decides:** whether Calavera may offer fast-check as an optional integration, and on what terms. It decides that fast-check passes the litmus test, that it is offered only where apply delegates to Vite+ and not at a workspace root, that apply installs the single package `fast-check` for every test runner, that Calavera adds no script, no CI job, and no starter file, and that the catalog lists it as `optional`. It changes one term the plan and #1501 proposed: the Vitest path installs `fast-check`, not `@fast-check/vitest`, so the entry has no `testRunners` list and no integration option (Decision 3). It depends on the `requiresVitePlus` flag that ADR-0027 adds. Four decisions were settled on #1501 on 2026-12-07 from the release rules, ADR-0009, ADR-0014, and the owner's decision on #1496, as "Settled decisions" records. None of the C8 safety properties (brief Section 3) changes.

## Context

fast-check is a property-based testing library for JavaScript and TypeScript. A test states a rule that must hold for every input, and fast-check generates the inputs, runs the rule on each, and, when one fails, shrinks it to a smallest failing input and prints the seed that replays the run. It runs inside an ordinary test: `fc.assert(fc.property(arbitrary, predicate))` throws when the predicate fails, so any test runner reports it as a failed test.

The spike in #1489 (pull request #1505) added fast-check to this repository and wrote properties for code that already had example-based tests. It asked whether properties find what the examples miss, and whether the answer justifies offering fast-check to other projects. Pull request #1505 was not merged when this ADR was written on 2026-12-07, so its files are cited from that pull request's branch, as ADR-0027 cited #1488. It merged on 2026-12-11.

ADR-0027 (pull request #1499, merged on 2026-12-11) decides the same question for Bombadil, a property-based testing tool for web user interfaces. The two tools share the idea and not the setup: Bombadil needs a built app, a server, and a browser, while fast-check is a library that a test imports.

## Evidence

The evidence comes from the spike, and from scratch projects made on 2026-12-07 with the vp 1.2.0 command, Node.js 26.14.0, and fast-check 4.11.0, on macOS on Apple silicon.

**Vite+ generates no test inputs.** `vp --help` lists `create`, `migrate`, `dev`, `check`, `lint`, `fmt`, `test`, `run`, `build`, `pack`, `preview`, and dependency commands. `vp test` runs Vitest, which runs the cases a person writes. Neither generates inputs, checks a rule across them, or shrinks a failure.

**The spike found a bug the examples did not.** A differential property compared Calavera's model of how the Bun runtime reads `.env` values (`packages/artifact-core/src/environment-files.js`) with Bun 1.4.5 itself. They disagreed on `"a\tb"`, on `"a\\nb"`, and on an unclosed `"` across lines. When a launcher variable such as `npm_config_user_agent` comes from the project's `.env` with one of those values, Calavera does not attribute it to the file. #1500 records the bug. Its impact is limited, because the files that could carry such a value are already treated as untrusted.

**Other comparisons agreed, which is also evidence.** Shell quoting (`quoteShellToken`, `packages/cli/src/utils/shell.js`) matched bash 3.2.57 and zsh 5.9 on generated tokens. `parseEnvironmentFile` matched dotenv 16.6.1 on 50,000 generated files. The repository-controls schemas accepted every input the core accepts across 20,000 generated inputs, which is the parity rule of ADR-0018 Decision 6 checked for every field at once rather than for chosen cases.

**Properties add to examples and do not replace them.** The spike's committed file, `packages/cli/scripts/github-repository-controls-properties.test.mjs`, has five properties for `normalizeGithubRepositoryControlsOptions`. Stryker mutation testing (ADR-0014) on `packages/cli/src/github-repository-controls-options.js` gave these results across 268 mutants:

| Tests                | Killed | Survived | Score  |
| -------------------- | ------ | -------- | ------ |
| Properties alone     | 148    | 93       | 56.06% |
| Example tests alone  | 211    | 57       | 78.73% |
| Properties, examples | 214    | 50       | 81.06% |

The properties alone also left 23 mutants without coverage and caused 4 errors, and both together caused the same 4 errors. Each error came from a mutant that empties a constant list, which makes `fc.constantFrom` throw when the test file loads. The properties killed seven mutants the examples missed: six of the CodeQL languages, and the field name in the empty-repository message. Those seven explain the small gain in the table: the 4 mutants that error in the combined run are mutants the examples kill on their own, so 211 − 4 + 7 = 214. Their larger value in the spike was the comparison with another program, which no list of examples gives.

**Properties are fast enough for the ordinary test run.** Under `node --test`, each of the spike's five properties, at fast-check's default 100 cases, took under 20 milliseconds, and the whole file under 200 milliseconds.

**A property can pass without testing anything, so each one has to be broken on purpose.** The first version of the slash property generated random text for each part, which nearly always held an empty part or a character outside the allowed set. That version caught a core that accepts `a/b/c` in 2 of 20 runs, because the extra slash was rarely the only thing wrong. Generating each part from the allowed characters fixed it. The lesson, that a generator has to reach the case it claims to test, belongs in the guidance (#1503).

**Plain `fast-check` runs under every package manager tested, under Vitest and under `node:test`.** In one scratch `vp create` library per package manager, `vp add -D fast-check` installed fast-check 4.11.0, and `vp test` ran a file that imports `test` and `expect` from `vite-plus/test` and calls `fc.assert`. It held one property that passes and one that fails on purpose. Each run reported 1 failed and 2 passed, counting the template's own test, and printed the counterexample `"   "` with its seed.

| Package manager | vite-plus | Vitest | Install            | `vp test`                       |
| --------------- | --------- | ------ | ------------------ | ------------------------------- |
| pnpm 12.26.0    | 1.2.0     | 5.0.4  | `vp add -D` passed | 1 failed, 2 passed, as expected |
| npm 12.2.3      | 1.9.0     | 5.1.2  | `vp add -D` passed | 1 failed, 2 passed, as expected |
| Bun 1.4.5       | 1.9.0     | 5.1.2  | `vp add -D` passed | 1 failed, 2 passed, as expected |
| Yarn 4          | none      | none   | not run, see below | not run                         |

The pnpm project resolved vite-plus 1.2.0 and Vitest 5.0.4, and the npm and Bun projects resolved vite-plus 1.9.0 and Vitest 5.1.2, from the same `vp create` template. This ADR did not investigate why the package managers resolved different releases; the results hold for both pairs.

In the pnpm library, `node --test` ran the same two properties written with `node:test` and `node:assert`, and reported 1 passed and 1 failed with the same counterexample and its seed. fast-check imports no test runner, so the runner a project uses does not change what apply installs.

**`@fast-check/vitest` fails under Bun.** `@fast-check/vitest` 0.6.1 wraps Vitest's `test` and `it` as `test.prop`, and declares Vitest as a peer dependency (`^4.1.0 || ^5.0.0`). Under pnpm and npm, `vp add -D @fast-check/vitest` resolved one Vitest, and `vp test` ran `test.prop` properties as expected. Under Bun 1.4.5, the install left two copies of Vitest, `node_modules/vitest` and `node_modules/vite-plus/node_modules/vitest`, and `vp test` failed with Vitest's "failed to find the current suite", because `@fast-check/vitest` registered its tests with the copy that was not running. The Bun scratch project for plain `fast-check` has the same two copies and passes, because fast-check does not import Vitest.

**Yarn 4 was not verified on 2026-12-07.** `vp create --package-manager yarn` scaffolded the project with Yarn 4.19.0 in `devEngines`, but `vp add -D fast-check` ran this machine's global Yarn 1.22.22, which stopped with "Couldn't find any versions for "vite-plus" that matches "catalog:"". Calavera does not support Yarn 1 (ADR-0023), and Corepack is not installed on this machine. ADR-0027 records the same limit for `vp add` under Yarn. fast-check's one dependency, `pure-rand`, runs no install script, so nothing suggests Yarn 4 differs, but this ADR does not claim it. The global Yarn 1 was removed on 2026-12-16, and since then Vite+'s `yarn` runs Yarn 4 in a project whose `packageManager` names it: #1497 ran `apply` through `vp add` under Yarn 4.19.0. #1502 runs fast-check the same way.

**Calavera's stops are metadata, and ADR-0027 makes "needs Vite+" its own flag.** On main at f7914e3, the dry run stops an integration that needs Vite+ only when the integration has `runsProjectTests` (`packages/cli/src/index.js:911`), which also adds a warning when no test file matches. ADR-0027 Decision 2 adds `requiresVitePlus` so an integration can need Vite+ without that warning. `appliesAt: "package"` stops an integration at a workspace root (`index.js:920-923`).

## Decision

### 1. fast-check passes the litmus test

Vite+ generates no test inputs and checks no rule across them, and nothing in its command list suggests it will. fast-check runs inside the tests that `vp test` already runs, so Vite+ keeps owning the test runner, and Calavera adds a library that the project's tests import. This is the reading ADR-0014 Decision 1 adopted for Stryker and ADR-0027 Decision 1 adopted for Bombadil: a tool that uses the project's toolchain and replaces none of it is not part of the toolchain that ADR-0009 excludes. If Vitest or Vite+ later ships property-based testing, the litmus test applies and the integration is removed, with an ADR, as C1 requires.

### 2. Offered only where apply delegates to Vite+, and not at a workspace root

The integration is offered only where apply delegates to Vite+ (ADR-0014 Decision 2 describes that condition). fast-check itself would run without Vite+, so the reason is not technical. Calavera points every project that has not adopted Vite+ to `vp create` or `vp migrate` first (ADR-0009), and the evidence for this ADR covers only projects Vite+ manages. A recipe that names `fast-check` anywhere else stops the dry run and apply before they write anything, with a finding that points to `vp create` or `vp migrate`. That finding gives the reason ADR-0009 gives, "Calavera provides no JavaScript or TypeScript tooling to a project that has not adopted Vite+", and not the stop message's Vitest reason, which `index.js:804-808` gives on main at f7914e3 for an integration with no selected runner. #1497 makes the reason per integration, with an optional catalog string that falls back to the ADR-0009 reason; the #1502 entry omits that string and relies on the fallback, and #1502 checks the message. The entry carries `requiresVitePlus: true`, the flag ADR-0027 Decision 2 adds, and not `runsProjectTests`, because fast-check has no runner of its own, so there is no set of test files for that warning to look for.

The entry carries `appliesAt: "package"`. A workspace root has no tests of its own, so the dry run stops there and tells the person to apply fast-check in each member, as it does for Stryker (owner decision of 2026-11-09 on #734).

### 3. One dependency, `fast-check`, for every test runner

Apply installs `fast-check` with `vp add -D`, like every other dependency (ADR-0012). The entry lists `dependencies: ["fast-check"]` and has no `testRunners` list and no `integrationOptions.fast-check` option.

The plan and #1501 proposed a `testRunners` list like Stryker's, with `@fast-check/vitest` for Vitest and `fast-check` for `node:test`. The evidence changes that. `@fast-check/vitest` fails under Bun, which Calavera supports, because it registers tests with whichever Vitest copy it resolves. Plain `fast-check` passes under pnpm, npm, and Bun, and under `node:test`, because it imports no test runner. One dependency also means one API in the guidance: `fc.assert` inside the runner's own `test`, which reads the same in Vitest and in `node:test`. A project that wants `test.prop` can add `@fast-check/vitest` itself, and the guidance names the Bun limit (#1503).

### 4. No script, no CI job, no change to `quality`

Apply adds no script, and the entry has no `standaloneScript`. Properties are tests, so they run wherever the project's tests run: Vitest properties in `vp test`, `node:test` properties in `node --test`, and both in the project's CI if it runs those commands.

fast-check does not cause a `quality` script to be written, because it adds no script for `quality` to aggregate (ADR-0013 Decision 3). Where another integration causes `quality` to be written, its Vite+ test step (`vp test --passWithNoTests` or `vp run -r test`, `index.js:733-745`) runs Vitest properties with the rest of the project's Vitest tests; `node:test` properties do not run through `vp test`, as no other `node:test` tests do. Properties are not a separate test suite in the sense of ADR-0013 Decision 7, which keeps Playwright out of `quality`: they live in the project's existing test files and run with its existing runner. Stryker and Bombadil run outside `quality` because a run takes minutes or passes by chance (ADR-0014 Decision 3, ADR-0027 Decision 3). A property runs fast-check's default 100 cases in milliseconds (Evidence). A failure prints the seed that replays it, so it is a bug to fix, not a chance result. Neither reason applies.

Apply writes no fast-check configuration. A global `fc.configureGlobal` setup would be a managed file that every test in the project reads, and the number of runs is a choice each property can make with `fc.assert(property, { numRuns })`.

### 5. No starter file

Calavera writes no example property test. A starter test exists to be edited, and Calavera has no kind of file it writes once and hands to the project, which is why the owner decided against a starter Bombadil specification on #1496 on 2026-12-07. Adding that kind of file touches the C8 rule that local edits are preserved and would need its own ADR. The guidance (#1503) shows how to write a first property instead.

### 6. The catalog lists fast-check as `optional`

fast-check 4.0.0 was released in March 2025, and 4.11.0 in November 2026, both well past 1.0, so the entry has `status: "optional"`, like Stryker, and not `experimental`, like Bombadil (ADR-0027 Decision 6).

### 7. Guidance in the frontend testing skill

How to write a property that can fail is the part of property-based testing that the spike found hardest: choosing generators that reach the case under test, comparing with another program, and breaking the code on purpose to check that a property notices. That guidance goes in `packages/artifacts/skill-frontend-testing/payload/frontend-testing/references/property-based-testing.md` and covers fast-check and Bombadil, because the same lessons came from #1486 and #1489 (#1503).

### 8. Placement: the property-testing release

The owner ruled on 2026-12-08 on #1501 that the implementation follows after apply-safety (#1410) ships. apply-safety shipped as 7.1.0 on 2026-12-05, and #1501 to #1504 are in the frozen issue list of the property-testing release (#1546).

## Settled decisions

These four were settled on #1501 on 2026-12-07, because each follows from a rule, an ADR, or an earlier owner decision (AGENTS.md, "Releases"). The comment on #1501 gives the reasoning, and the owner can override any of them there.

1. Timing: this ADR now, the implementation after apply-safety ships, which places it in the property-testing release (Decision 8).
2. Offered only where apply delegates to Vite+, as Stryker is (Decision 2). Its reasoning on #1501 also cited Stryker's two test runners, which Decision 3 no longer uses; "Open questions" records what remains of the reason.
3. No starter property test, from the owner's decision on #1496 (Decision 5).
4. Guidance in `packages/artifacts/skill-frontend-testing/payload/frontend-testing/references/property-based-testing.md`, covering fast-check and Bombadil (Decision 7).

## Consequences

With this ADR accepted, #1502 is small: one catalog entry, with the fields every entry has and `dependencies`, `requiresVitePlus`, `appliesAt`, and `status: "optional"`, and its tests. It depends on #1497, which adds `requiresVitePlus`.

The catalog gains a third integration that Calavera offers only where Vite+ manages the project. It is the first whose terms rest on the evidence that its package imports no test runner, so a later change to how Vite+ installs Vitest does not affect it.

Calavera's own value from the spike stays in this repository whether or not the integration ships: the properties from #1505, merged on 2026-12-11, and the bug in #1500.

The C8 safety properties are unchanged. The integration writes no managed file and adds no script, so the only change apply makes is the dependency. #1502 must pass the managed-file conflict, dry-run parity, catalog, schema, and `vp-project-flow` tests unchanged.

## Alternatives considered

**Install `@fast-check/vitest` for the Vitest runner.** Not chosen, for the Bun failure in Evidence. It also adds a second API, `test.prop`, which the `node:test` path would not have.

**A `testRunners` list, as Stryker has.** Not chosen. Stryker needs a different plugin for each runner; fast-check needs the same package for both, so the list would hold two entries with the same dependency and an option that changes nothing.

**Offer fast-check without requiring Vite+.** Not chosen here, because it was settled on #1501 (Decision 2). The evidence covers only projects Vite+ manages, and the guidance (#1503) will import `test` from `vite-plus/test`. See "Open questions".

**A managed setup file that calls `fc.configureGlobal`.** Not chosen, for the reason in Decision 4.

**A starter property test.** Not chosen, for the reason in Decision 5.

## Open questions

- **The reason for requiring Vite+ has narrowed.** Decision 2 was settled when the plan expected a Vitest-specific package. With one dependency that imports no runner, the remaining reasons are that the evidence covers only projects Vite+ manages and that Calavera points every other project to `vp create` or `vp migrate` (ADR-0009). Whether to drop the requirement is a separate decision issue, not a change in #1502.
- **Yarn 4.** #1502 runs `apply` under Yarn 4 through `vp add`, as the kickoff (#1546) requires, and posts the evidence on #1502.

## Amendment: Offered Without Vite+

- **Date:** 2026-12-30
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1658

[ADR-0037](./0037-bombadil-and-fast-check-without-vite-plus.md) replaces the part of Decision 2 that limits the integration to projects apply delegates to Vite+. fast-check also applies in a project that Vite+ does not manage. There, the project's package manager installs it, instead of `vp add -D` (Decision 3).
