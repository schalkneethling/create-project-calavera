# ADR-0027: Bombadil Property-Based UI Testing as an Experimental Integration for Vite+-Managed Apps

- **Status:** Proposed (2026-12-07)
- **Date:** 2026-12-07
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1496; implementation https://github.com/schalkneethling/create-project-calavera/issues/1497 and https://github.com/schalkneethling/create-project-calavera/issues/1498
- **Code references:** Line numbers refer to `main` at commit f7914e3.
- **Decides:** whether Calavera may offer Bombadil as an optional integration, and on what terms. It decides that Bombadil passes the litmus test, that it is offered only where apply delegates to Vite+ and not at a workspace root, that it runs only through a `test:explore` script, outside `quality` and CI, that Calavera writes a managed runner script and no specification, that the dry run reports the platforms Bombadil runs on, and that the catalog lists it as `experimental`. It adds two catalog fields, `requiresVitePlus` and `platforms`, and amends where ADR-0014 declares Stryker's stop, without changing Stryker's behavior. The project owner settled the placement, the specification, and the default run on 2026-12-07, as "Owner decisions" records. None of the C8 safety properties (brief Section 3) changes.

## Context

Bombadil (`@antithesishq/bombadil`, from Antithesis) is a property-based testing tool for web user interfaces. A person writes properties, rules that must hold in every state the page reaches, and Bombadil drives Chrome with random clicks, typing, scrolling, and navigation to find a state that breaks one. Bombadil ships four default properties: no uncaught exceptions, no unhandled promise rejections, no console errors, and no HTTP 4xx or 5xx responses.

The spike in #1486 (pull request #1488) set Bombadil up for this repository's Composer and Baseline Explorer. Its runner, `scripts/bombadil.mjs`, builds an app, serves the build with `vite preview` on a port the operating system picks, runs Bombadil headless until a time limit or the first violation, and stops the server. With the default properties alone, the Composer runs found an uncaught error from Download with an invalid repository value (#1487), which the Composer's Playwright suite had not found. #1486 left one question for later: "An ADR is needed before Bombadil becomes a catalog option."

Pull request #1488 is open and not merged on 2026-12-07, so `main` has no Bombadil setup yet, and its files are cited from that pull request's branch, as ADR-0014 cited #725.

## Evidence

The evidence comes from the spike, from the installed package, and from scratch `vp create vite:application` projects made on 2026-12-07 with vp 1.2.0 (vite-plus 1.2.0), Node.js 26.14.0, and `@antithesishq/bombadil` 0.8.1, on macOS on Apple silicon. Each scratch project ran a prototype of the managed runner described in Decision 4.

**Vite+ provides no UI exploration.** `vp --help` lists `create`, `migrate`, `dev`, `check`, `lint`, `fmt`, `test`, `run`, `build`, `pack`, `preview`, and dependency commands. None explores a running page or checks properties over its states. `vp test` runs Vitest, which runs test files a person writes.

**Bombadil needs a URL, and starts no server.** `bombadil browser test --help` takes `<ORIGIN> [SPECIFICATION_FILE]`, and none of its options starts a server. Without a specification file, Bombadil runs its default properties and default actions. A runner therefore has to build the app, serve it, and pass the URL, as the spike's runner does.

**`vp preview` serves the build on a port the operating system picks.** In the scratch app, `vp preview --host 127.0.0.1 --port 0` printed Vite's `Local:   http://127.0.0.1:<port>/` line, which the runner reads, so two runs in different worktrees do not share a server. With `base: "/app/"` in the Vite config, the same command printed `Local:   http://127.0.0.1:<port>/app/`, so the line carries the base path, and the runner must keep it. The spike's pattern, `/Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/`, would cut the path off, which did not matter in the spike because neither app sets `base`.

**The runner works under pnpm, npm, Bun, and Yarn 4.** In one scratch app per package manager, the package manager installed `@antithesishq/bombadil`, and the runner ended each run at its time limit with code 0 and left no preview server running.

| Package manager | Install                         | Run                            | Exit code |
| --------------- | ------------------------------- | ------------------------------ | --------- |
| pnpm 12.26.0    | `vp add -D` passed              | `pnpm run test:explore`, 1 min | 0         |
| npm 11.21.3     | `vp add -D` passed              | `npm run test:explore`, 45 s   | 0         |
| Bun 1.4.5       | `vp add -D` passed              | `bun run test:explore`, 45 s   | 0         |
| Yarn 4.19.0     | `yarn add -D` passed, see below | `yarn run test:explore`, 30 s  | 0         |

The Yarn row took a second attempt. `vp create --package-manager yarn` wrote `"devEngines": { "packageManager": { "name": "yarn", "version": "4.19.0" } }` to `package.json`, but its install, and every later `vp install` and `vp add`, ran this machine's global Yarn 1.22.22, which cannot read `catalog:` versions and stopped with "Couldn't find any versions for "vite" that matches "catalog:"". Calavera does not support Yarn 1 (ADR-0023). The second attempt ran Yarn 4.19.0 itself, from the `@yarnpkg/cli-dist@4.19.0` package, in the app that `vp create` had written: `yarn add -D @antithesishq/bombadil@^0.8.1` read the `catalog:` versions from the app's `.yarnrc.yml` and installed the package, and `yarn run test:explore --time-limit 30s` ended at its time limit with code 0 and left no preview server running. The install did not go through `vp add`, so this shows that the runner works under Yarn 4, not that `vp add` picks Yarn 4 on a machine whose global Yarn is 1.

**A violation ends the run with code 2.** With an uncaught error planted in the scratch app's counter at its third click, a two-minute run under pnpm ended with code 2 and "noUncaughtExceptions was violated", naming the planted error. With `bombadil/spec.ts` exporting the defaults and one property that fails on purpose, a 30-second run ended with code 2 and named that property, which shows that the runner passes the file when it exists.

**The app's `build` script runs the type checker first.** The scratch app's `package.json` has `"build": "tsc && vp build"` and `"preview": "vp preview"`. The prototype runner called `vp build` directly, so a type error does not stop an exploration. `vp check` already reports type errors.

**Bombadil runs on three platforms.** The package's `bin/bombadil.js` maps `linux-x64`, `linux-arm64`, and `darwin-arm64` to the binaries in `binaries/`, and on any other platform it prints "bombadil: unsupported platform" and exits with code 1. Windows and macOS on Intel have no binary. Bombadil drives the Chrome installed on the machine (the spike's `bombadil/README.md`).

**Calavera's stops are metadata today.** The dry run stops an integration that needs Vite+ where apply does not delegate to it, but only for an integration with `runsProjectTests` (`packages/cli/src/index.js:911`), the flag that also makes the dry run warn when no test file matches. Two more places read that flag as "needs Vite+": the stop's message comes from `vitePlusReason` (`index.js:804-808`), which says the integration "runs the project's tests with the Vitest that vite-plus installs", and the integration notes print "Needs a project that Vite+ manages." only for that flag (`packages/cli/src/recipe.js:339`). Bombadil runs no project tests, so none of the three fits it. `appliesAt: "package"` already stops an integration at a workspace root (`index.js:920-923`).

**Calavera has no write-once file.** Every file apply manages is recorded by hash in `.calavera/state.json`, and apply stops with the managed-file conflict when a person has edited one. ADR-0025 lets an edited `package.json` script stay the project's own, but nothing does the same for a file. A managed runner script that a person does not edit fits these rules; `scripts/lint-html.mjs`, written from `packages/cli/src/templates/lint-html.mjs` (`packages/cli/src/managed-file-plans.js:32`), is one.

## Decision

### 1. Bombadil passes the litmus test

Vite+ provides no UI exploration and no property checks over a page's states, and nothing in its command list suggests it will. Bombadil explores the app that `vp build` builds and `vp preview` serves, so Vite+ keeps owning the build and the server, and Calavera adds a check next to them. This is the reading ADR-0014 Decision 1 adopted for Stryker: a tool that uses the project's toolchain and replaces none of it is not part of the toolchain that ADR-0009 excludes.

Bombadil complements the planned Playwright integration (brief C6, Phase 5) and does not replace it. Playwright checks scenarios a person scripts; Bombadil generates the scenarios and checks rules across them. This ADR does not open Phase 5 or answer CQ4. If Vite+ later ships UI exploration, the litmus test applies and the integration is removed, with an ADR, as C1 requires.

### 2. Offered only where apply delegates to Vite+, and not at a workspace root

The runner calls `vp build` and `vp preview`, so the integration is offered only where apply delegates to Vite+ (ADR-0014 Decision 2 describes that condition). A recipe that names `bombadil` anywhere else stops the dry run and apply before they write anything, with a finding that points to `vp create` or `vp migrate`.

The catalog expresses this as metadata, with a new flag, `requiresVitePlus: true`. The existing stop hangs off `runsProjectTests`, which would also add a test-file warning and a message about Vitest that do not apply (Evidence). #1497 therefore makes the three places that read `runsProjectTests` as "needs Vite+" read `requiresVitePlus` instead: the stop in `index.js:911`, with a message that gives each integration's own reason, and the note in `recipe.js:339`. Stryker's entry gets `requiresVitePlus: true` as well and keeps `runsProjectTests` for its test-file warning, so its behavior does not change. This amends the resolution in ADR-0014 that put Stryker's stop on the test-runner flag ("A managed project without Vitest tests"): the stop stays, and moves to the flag that names it.

The entry carries `appliesAt: "package"`. A workspace root serves no app of its own, so the dry run stops there and tells the person to apply Bombadil in each app member, as it does for Stryker.

A library has no page to explore. The dry run warns, and does not stop, when the project has no `index.html` at its root, because a Vite config can name another entry, so a stop based on the file alone would be unreliable. When the build or the preview fails at run time, the runner stops with the output Vite printed (Decision 4, step 3).

### 3. Bombadil runs only through `test:explore`, outside `quality` and CI

Apply adds a `test:explore` script and the catalog names it as the entry's `standaloneScript`. Bombadil is not part of `quality`, and Calavera adds no CI job.

Two reasons support this, as they did for Stryker (ADR-0014 Decision 3). A run takes minutes, and `quality` is the gate run after every change. And exploration is random: a run that passes says only that this run found nothing, so a pull request gate would pass or fail by chance, and a failure might be a bug the change did not cause. A scheduled workflow, or a run before each release, fits the tool better, and is a separate decision.

### 4. A managed runner script, and no specification

Apply writes `scripts/explore-ui.mjs` from a template in `packages/cli/src/templates/`, and `test:explore` runs it. The runner:

1. Checks its arguments before anything is built. It accepts `--time-limit`, a positive number with an `s`, `m`, `h`, or `d` suffix, and defaults to `2m`.
2. Runs `vp build`.
3. Starts `vp preview --host 127.0.0.1 --port 0` in its own process group and reads the whole URL from Vite's `Local:` line, path included, with color codes removed, so a `base` in the Vite config is kept (Evidence). It accepts `http` and `https`, because `preview.https` serves the build over HTTPS. If `vp preview` exits, or prints no URL within 30 seconds, the runner stops with code 1 and the output Vite printed. A `preview.open` setting in the Vite config also opens a browser window; the README says so, and the runner does not override the person's config.
4. Creates `bombadil/traces/`, because Bombadil requires the parent folder of `--output-path` to exist, and runs `bombadil browser test --headless --exit-on-violation --time-limit <limit> --output-path bombadil/traces/explore.bin --output-path-overwrite <url>`, adding `bombadil/spec.ts` when that file exists.
5. Stops the preview server when Bombadil exits, and on Ctrl+C and SIGTERM. After a run it exits with Bombadil's code: 0 when the time limit passes with no violation, 2 on a violation, and 1 on any other error. On Ctrl+C it exits with 130, and on SIGTERM with 143, after stopping both processes, as the spike's runner does.

Calavera writes no specification. A specification exists to be edited, and Calavera has no kind of file it writes once and then hands to the project (Evidence). Without one, Bombadil runs its default properties, which found #1487 on their own. A person who wants their own properties creates `bombadil/spec.ts`, which the runner then passes. Calavera never writes or records that file, and the runner only checks whether it exists. The runner looks for `bombadil/spec.ts` alone, so a `spec.js` is not passed; the README says so. The README shows the one line such a file needs to keep the defaults: `export * from "@antithesishq/bombadil/browser/defaults";`.

The runner is an ordinary managed file, so a person who edits it gets the managed-file conflict on the next apply, and `--reown-managed-file scripts/explore-ui.mjs` hands it back. The traces folder, `bombadil/traces/`, goes into `.gitignore` through the entry's `ignore` field (ADR-0016).

### 5. The dry run reports the platforms, and does not stop on them

The dry run adds an `info` finding that Bombadil runs on macOS on Apple silicon and on Linux on x64 and arm64, and needs Chrome. It does not stop on another platform, because a recipe applied on Windows can still be run on a Linux CI machine or a colleague's Mac. The catalog entry lists them in a new field, `platforms`, holding Node.js `platform-arch` pairs (`["darwin-arm64", "linux-x64", "linux-arm64"]`, the keys Bombadil's `bin/bombadil.js` uses), so the finding, the Composer, and the MCP descriptions read them from one place (#1498). The integration metadata schema in the interface contract (I7) freezes at Calavera Checkpoint 3, which has not been reached, and I7 records only the fields for `vp run` tasks and `staged` entries, so neither new field changes a frozen surface.

### 6. The catalog lists Bombadil as `experimental`

Bombadil is at version 0.8.1, before 1.0, and its specification API may change between minor versions. The entry has `status: "experimental"`. Apply installs it with `vp add -D` like every other dependency (ADR-0012), so the project records the version range its package manager writes.

### 7. Placement: backlog, after apply-safety

The current release, apply-safety (#1410), keeps its frozen issue list. #1496, #1497, and #1498 sit in the backlog. This ADR is written now because it changes no code; #1497 and #1498 start after apply-safety ships.

## Owner decisions

The project owner accepted these on 2026-12-07, from the plan at https://claude.ai/artifact/PntE5E2ZZLai6oHpxwq7No, and #1496 records them:

1. Placement: the issues go to the backlog, this ADR is written now, and implementation starts after apply-safety ships (Decision 7).
2. No starter specification: the runner passes `bombadil/spec.ts` when it exists, and otherwise Bombadil runs its default properties (Decision 4).
3. The default run: headless, two minutes, stop at the first violation, `--time-limit` passed through (Decision 4).

## Consequences

With this ADR accepted, #1497 is unblocked on scope, and #1498 follows it. #1497 commits a `vp create vite:application` fixture, because the committed fixtures today are a library and a monorepo. The monorepo's `apps/website` covers detecting a workspace member only: its `index.html` loads `/src/main.ts`, which the fixture omits, so it cannot be built and served as a working app. No committed fixture can therefore run the runner, and the new single-package fixture is the kind of project every scratch app in Evidence was.

The catalog gains a second integration that Calavera offers only where Vite+ manages the project, and `requiresVitePlus` (Decision 2) makes that condition its own piece of metadata rather than a side effect of `runsProjectTests`. Stryker's behavior does not change, and ADR-0014's resolution is amended only in where its stop is declared.

The integration's future depends on Vite+ in two ways. If Vite+ ships UI exploration, the litmus test removes the integration. If `vp preview` stops printing the `Local:` line in the form the runner reads, every project's runner fails at once; the runner's unit tests, which cover a URL with a `base` path and an `https` URL, and the fixture test in #1497 are where that would show.

A person on Windows or macOS on Intel can apply the recipe but cannot run `test:explore` on that machine, and the dry run says so before apply.

The C8 safety properties are unchanged. The runner is a managed file under the existing rules, and `bombadil/spec.ts` is never written by Calavera. #1497 must pass the managed-file conflict, dry-run parity, catalog, schema, and `vp-project-flow` tests unchanged.

## Alternatives considered

**Seed a starter specification that becomes the project's after the first write.** Not chosen (owner decision 2). It needs a new kind of file ownership, which touches the C8 rule that local edits are preserved, so it would need its own ADR. The default properties already find real bugs without one.

**Run the project's own `build` and `preview` scripts instead of `vp build` and `vp preview`.** Not chosen. The scratch app's `build` script runs `tsc` first, so a type error would stop the exploration, and a project can change either script in ways the runner cannot predict, such as a `preview` without `--port`. Calling `vp` directly keeps the served build and the port under the runner's control.

**Require the person to pass a running server's URL.** Not chosen. The person would have to start and stop the server by hand, and a second run in another worktree could reach the wrong server.

**Add Bombadil to `quality` or to CI.** Not chosen, for the reasons in Decision 3.

**Stop the dry run on an unsupported platform.** Not chosen, for the reason in Decision 5.

## Open questions

- **Frameworks that are not plain Vite apps.** `vp create` also offers templates such as `svelte` and `react-router`, whose builds and previews may differ. #1497 decides whether the `index.html` warning is enough for them or whether they need their own check.
- **A scheduled workflow.** Decision 3 leaves it for later, once the integration has users.

## Amendment: Offered Without Vite+

- **Date:** 2026-12-30
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1658

[ADR-0037](./0037-bombadil-and-fast-check-without-vite-plus.md) replaces the part of Decision 2 that limits the integration to projects apply delegates to Vite+. Bombadil also applies without Vite+, when the recipe records the command that serves the app.

Three other terms hold only where Vite+ is used. The warning about a missing `index.html` (Decision 2), and the runner's `vp build` and `vp preview` (Decision 4), apply only when the recipe records no commands. The install with `vp add -D` (Decision 6) applies only where apply delegates to Vite+; elsewhere the project's package manager installs Bombadil.
