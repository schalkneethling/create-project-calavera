# ADR-0036: The typescript-types Skill Ships With the Rules That Check It, Split With the Linter in Vite+

- **Status:** Accepted (2026-12-29, Schalk Neethling)
- **Date:** 2026-12-29
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1642
- **Decides:** the terms on which Calavera offers the `typescript-types` skill and its nine static rules (#1595): which tool checks each rule, what a project without Vite+ gets, how the rule files are kept current, and what ties the skill to the rules. It makes one exception to [ADR-0009](./0009-no-js-ts-toolchain-for-any-project.md) and one to [ADR-0013](./0013-quality-runs-vite-plus-checks.md), Decision 1, and leaves the rest of both in force.

## Context

[skills-autoresearch-typescript](https://github.com/schalkneethling/skills-autoresearch-typescript) (MIT licensed, by the owner of this project) holds a skill that guides how an agent models types, and nine [ast-grep](https://ast-grep.github.io/) rules that flag code the compiler accepts and a reviewer would question, such as `any` or `value as T`. The skill covers what a syntax rule cannot see. The rules check the result in the same way for an agent and in continuous integration. Every measured result in the source repository used both.

ADR-0009 says that Calavera scaffolds no JavaScript or TypeScript linter for any project. A set of static rules is close to a linter, so this ADR has to say why the rules may ship, and must not repeat what the linter in Vite+ already does.

## Evidence

The measurements were made on 2026-12-29 on macOS on Apple silicon, with vite-plus 1.12.0 (Oxlint 1.99.0), `@ast-grep/cli` 0.51.4, and pnpm 11.28.10.

**The overlap.** Each snippet in the source repository's rule tests, plus edge cases, became a file of its own: 219 files, with `.ts` and `.tsx` counted separately. Both tools ran on every file. The linter rules were enabled with command-line flags and without options.

| ast-grep rule                    | Linter rule (`typescript/`)   | Both flag | Only ast-grep | Only the linter |
| -------------------------------- | ----------------------------- | --------- | ------------- | --------------- |
| `no-explicit-any`                | `no-explicit-any`             | 14        | 0             | 0               |
| `no-non-null-assertion`          | `no-non-null-assertion`       | 6         | 0             | 0               |
| `no-inferrable-annotation`       | `no-inferrable-types`         | 10        | 0             | 14              |
| `no-ts-ignore`                   | `ban-ts-comment`              | 14        | 2             | 2               |
| `ts-expect-error-needs-reason`   | `ban-ts-comment`              | 10        | 6             | 4               |
| `no-type-assertion`              | `no-unsafe-type-assertion`    | 11        | 6             | 0               |
| `no-unvalidated-json-parse`      | `no-unsafe-assignment`        | 8         | 0             | 6               |
| `switch-default-hides-new-cases` | `switch-exhaustiveness-check` | 4         | 4             | 6               |
| `suppression-needs-reason`       | None                          | 0         | 10            | 0               |

The row for `no-type-assertion` also had `consistent-type-assertions` enabled. The last three linter rules in the table need `--type-aware`.

- `no-inferrable-types` also flags parameters and class properties, such as `retries: number = 3`, and literals that ast-grep does not know, such as `-5`, `1n`, and `null`. The source repository's tests list the parameter form as valid. The options `ignoreParameters` and `ignoreProperties` turn both forms off.
- For the two comment rules, ast-grep alone flags `/* @ts-nocheck */`, a multiline block with the directive on a middle line, and a description that is only punctuation. TypeScript ignores the first two. The linter alone flags `/// @ts-ignore`, which TypeScript honors, and a description shorter than three characters.
- `no-unsafe-type-assertion` misses assertions that widen, such as `data as unknown`. With its option `assertionStyle: "never"`, `consistent-type-assertions` flags every assertion, widening ones included, and accepts `as const` and `satisfies`. A flag cannot set an option.
- `no-unsafe-assignment` flags every assignment of an `any` value, not only an annotated `JSON.parse`.
- `switch-exhaustiveness-check` asks for every case even when `default` throws, and it accepts a `default` that returns a value once all cases are listed. It is a different rule.

**The rules are off by default, and flags do not isolate them.** `vp lint` with an empty configuration reports none of the nine. Flags such as `-A all -D <rule>` run beside the project's own configuration, so other settings still act:

- `lint.overrides`, `lint.plugins`, and `lint.ignorePatterns` can each silence a rule without a message.
- `options.typeCheck`, which the monorepo template of Vite+ sets, reports compiler errors as well.
- `reportUnusedDisableDirectives` reports a comment that the project's own rules need.

**A configuration of its own does isolate them.** `vp lint -c <file>` replaces the project's lint configuration. In a project with all of the settings above, it reported each of the rules in that file, and nothing else.

**The install script.** `@ast-grep/cli` has a `postinstall` script that puts the platform's binary in place.

- pnpm 11 blocks it, and `pnpm add` and `vp add` exit with 1 although the package is added. Every later `pnpm install --frozen-lockfile` exits with 1 as well, so the project's CI would fail.
- With `--allow-build=@ast-grep/cli`, `pnpm add` and `vp add` exit with 0. pnpm records the approval in `pnpm-workspace.yaml`, and the frozen install then passes.
- pnpm 9.15.9 does not know the flag and stops, and pnpm 10.34.10 accepts it. When the project has recorded a refusal for the package, pnpm 11 stops at the flag.
- npm 11.21.3 exits with 0 and prints a notice. #1643 checks Yarn 4 and Bun before the integration ships.
- When the script does not run, the command still works and prints a warning on every run.

**Files the scan reaches.** `ast-grep scan` honors `.gitignore` only inside a Git repository, does not skip `node_modules` by name, and reads `.d.ts` files. The option `--globs` can exclude both.

## Decision

### 1. The rules may ship, because they verify one skill

The nine rules named in the table above exist to check the guidance of one skill. They are the whole exception to ADR-0009. A tenth rule, or rules for another skill, need an ADR of their own. Calavera still scaffolds no linter, formatter, TypeScript configuration, or test runner.

### 2. One tool reports each rule

| The project is    | The linter checks                                                                                                 | ast-grep checks                                                                           |
| ----------------- | ----------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Managed by Vite+  | `no-explicit-any`, `no-non-null-assertion`, `no-inferrable-types`, `ban-ts-comment`, `consistent-type-assertions` | `no-unvalidated-json-parse`, `switch-default-hides-new-cases`, `suppression-needs-reason` |
| Not managed by it | Nothing                                                                                                           | All nine                                                                                  |

The owner chose the split on 2026-12-29, over running all nine ast-grep rules everywhere and over shipping no ast-grep rules. The five linter rules replace six ast-grep rules. A rule goes to the linter only when it misses nothing that matters in the measurement above. "Managed by Vite+" is what `delegatesToVitePlus` answers, as for the install command (ADR-0012) and `quality` (ADR-0013).

The integration also applies without Vite+, unlike Stryker and fast-check (ADR-0014, ADR-0028). Those two extend a toolchain that ADR-0009 leaves to Vite+. These rules check a skill, and a skill installs in any project. Without them, the skill could not be offered there at all (Decision 6).

### 3. One script, run by a managed file

The integration `typescript-types-rules` adds the script `lint:types`. It runs `node scripts/lint-types.mjs`, with `--vite-plus` where Vite+ manages the project. The managed file `scripts/lint-types.mjs` follows the precedent of `scripts/lint-html.mjs`, for three reasons:

- It runs both tools even when the first one finds something, and fails when either fails. A script that joins two commands with `&&` would hide the second tool's findings.
- It leaves out `node_modules` and `.d.ts` files for both tools, and passes when no file is left to check.
- It works the same on Windows, where quoting a glob or a regular expression in a package script does not.

With no argument it checks the folder it runs in, so at a workspace root it covers every member. Paths given to it replace that default.

The linter runs as `vp lint -c static-rules/oxlint.json`. That managed file holds the five rules with their options and nothing else, so the project's own lint settings neither add findings nor silence one. A project that enables one of the five rules itself sees such a finding twice, once from `vp check` and once here.

ADR-0013, Decision 1, says that no generated script except `quality` calls `vp`. This script is the one exception. It does not repeat a Vite+ command under another name; it runs rules that `vp check` does not run.

When the recipe requests `quality`, that script runs `lint:types` under the conditions that apply to every other check in it. Calavera writes no CI workflow for it.

### 4. The rule files are the same in every project

Calavera writes all nine rules, their `.tsx` copies, `sgconfig.yml`, and `oxlint.json` to `static-rules/`, as managed files. In a Vite+ project the script selects three rules with `--filter`. When a managed project adopts Vite+ later, the next apply changes one script, and no file has to be removed. In a project that Calavera does not manage, no record shows that Calavera wrote the script, so apply keeps it and names it (ADR-0025). All nine ast-grep rules then keep running until the person adds `--vite-plus` to the script or applies with `--force`. The rule tests and the generator stay in the source repository. `sgconfig.yml` is therefore written without its `testConfigs`, and without the comment that names the generator.

### 5. Calavera owns a pinned copy

The files are copied from commit `172b99962f9036bbfcc0a16550ea745f37f5f539`. The copy records that commit and a hash of every source file, and a test compares them. Changing a rule happens in the source repository, followed by a new pin here.

> **Note (2027-01-01, #1699):** The pin moved to commit `c06e87f0b3307c369593c75406a849ac1ae6a0ec`. Of the files copied here, only `suppression-needs-reason` and its `.tsx` copy changed.

Fetching the files at apply time was not chosen: apply would need the network for them, and the dry run would show content that is not part of the release a person reviewed.

In a project that Calavera manages, `doctor` already reports a managed file that is missing or changed. A `.tsx` copy that no longer matches its source is such a file, so no separate check is added. In a project that Calavera does not manage, which is the default (ADR-0035), no record is kept and `doctor` reports nothing. The files then belong to the project, and a later apply with a newer pin stops at them as it does at any other existing file, unless it runs with `--force`.

`clean` and `eject` treat the files as they treat every managed file, and this ADR adds no rule for them.

### 6. The skill requires the rules

`skill-typescript-types` is an artifact whose catalog entry names the integration it requires. A recipe that selects the skill without the rules is rejected, with an error that names the integration to add. Allowing the combination later breaks no recipe, while rejecting it later would.

`artifacts install` installs no integrations, so it does not reject such a recipe. It installs the skill, and reports that the rules are missing and how to add them. The rules without the skill are accepted, because the check is useful by itself.

The payload is the source `SKILL.md`, unchanged. Its self-check already tells an agent to run the project's static rules and to give a reason for a suppression. The script is in `package.json`, and the first lines of `sgconfig.yml` name it for an agent that looks for the configuration. The Calavera skill names it too, where that skill is installed. An agent that runs `ast-grep scan --config static-rules/sgconfig.yml` directly gets all nine rules, which is stricter and hides nothing. The package says that the results were measured with Claude Code only.

### 7. The install command approves the build where pnpm asks for it

The catalog entry declares that the install script of `@ast-grep/cli` may run. Where pnpm installs the dependency, directly or through `vp add`, the command carries `--allow-build=@ast-grep/cli`. It does not when pnpm is too old to know the flag, because that pnpm runs install scripts without asking. It also does not when the project has already recorded a decision for the package, because that decision stands. A decision for one version does not count under pnpm 11, because pnpm keeps it beside the approval, and without the flag any other version would stop the install. Under pnpm 10 a refusal for one version does count, because that pnpm would run the refused script. With pnpm 10, it also does not when the project already sets `neverBuiltDependencies`, `ignoredBuiltDependencies`, or `onlyBuiltDependencies`, because an approval can conflict with them and stop every later install. pnpm 11 ignores `neverBuiltDependencies` and needs the flag. A project that allows every build needs no flag. The dry run prints that command, so the approval is part of what a person approves, and pnpm records it, in `pnpm-workspace.yaml` or, for some versions of pnpm 10, in `package.json`. pnpm 11 writes the entry in single quotes, which `vp check` rejects. Calavera therefore compares `pnpm-workspace.yaml` before and after the install. It formats the file when the approval was added to it, and it was absent or already in the formatter's shape before. Running the script adds little risk, because the script belongs to the same package whose program the project runs anyway.

Recording a refusal was not chosen. It would also make the install pass, but Calavera would have to edit `pnpm-workspace.yaml` itself, and every run would print a warning.

### 8. An existing project is told before it applies

`lint:types`, and `quality` where it runs it, fails as soon as existing code breaks a rule, which is intended (#1595). The dry run says so when the project has TypeScript files, and names the command that lists the findings. There is no baseline file and no mode for changed lines only.

### 9. Status

The integration is `optional`.

## What this does not guarantee

- **In a Vite+ project, a rule that the linter owns can be silenced without a reason.** `suppression-needs-reason` reads only `ast-grep-ignore` comments. Extending it to `oxlint-disable` and `eslint-disable` comments belongs in the source repository, and a new pin brings it here.

  > **Note (2027-01-01, #1699):** This no longer applies. `suppression-needs-reason` now also reads `oxlint-disable` and `eslint-disable` comments.

- **The split was not measured with an agent.** The published results come from all nine ast-grep rules with their own messages. An agent in a Vite+ project reads the linter's messages for six of them.
- **Only TypeScript files are checked.** ast-grep does not read `.vue`, `.svelte`, or `.astro` files. The linter does, and the script leaves them out, so that both kinds of project check the same files.
- **`switch-default-hides-new-cases` is a warning,** so it is printed and does not fail the script.

## Consequences

- The package scripts depend on Vite+ detection for the first time outside `quality`, so `buildScripts` receives the detection result.
- The catalog can declare which dependencies may run an install script, and an artifact can name an integration that it requires. Both are metadata that a later entry can use.
- `static-rules/oxlint.json` is a configuration for one script. It does not bring back the `oxlint` integration that ADR-0002 removed.

## Alternatives considered

**All nine ast-grep rules everywhere.** This is the measured setup, with one set of messages. It was the recommendation, and the owner did not choose it, because it repeats six checks that the linter in Vite+ makes.

**Only the skill, with the linter rules.** It keeps ADR-0009 without an exception, and drops the three checks that the linter cannot make.

**Edit `vite.config.ts` to enable the rules.** Calavera never edits that file (#1413).

**Enable the rules with flags.** The project's own lint settings then add findings and can silence the rules, as measured above.
