# ADR-0036: The typescript-types Skill Ships With the Rules That Check It, Split With the Linter in Vite+

- **Status:** Proposed
- **Date:** 2026-12-29
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1642
- **Decides:** the terms on which Calavera offers the `typescript-types` skill and its nine static rules (#1595): which tool checks each rule, what a project without Vite+ gets, how the rule files are kept current, and what ties the skill to the rules. It narrows [ADR-0009](./0009-no-js-ts-toolchain-for-any-project.md) for this one case and leaves the rest of it in force.

## Context

[skills-autoresearch-typescript](https://github.com/schalkneethling/skills-autoresearch-typescript) (MIT licensed, by the owner of this project) holds a skill that guides how an agent models types, and nine [ast-grep](https://ast-grep.github.io/) rules that flag code the compiler accepts and a reviewer would question, such as `any` or `value as T`. The skill covers what a syntax rule cannot see. The rules check the result in the same way for an agent and in continuous integration. Every measured result in the source repository used both.

ADR-0009 says that Calavera scaffolds no JavaScript or TypeScript linter for any project. A set of static rules is close to a linter, so this ADR has to say why the rules may ship, and must not repeat what the linter in Vite+ already does.

## Evidence

The measurements were made on 2026-12-29 on macOS on Apple silicon, with vite-plus 1.12.0 (Oxlint 1.99.0), `@ast-grep/cli` 0.51.4, and pnpm 11.28.10.

**The overlap.** Each snippet in the source repository's rule tests, plus edge cases, became a file of its own: 219 files, with `.ts` and `.tsx` counted separately. Both tools ran on every file. The linter rules were enabled only with command-line flags, because Calavera never edits `vite.config.ts`.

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

- `no-inferrable-types` also flags parameters and class properties, such as `retries: number = 3`. The source repository's tests list the parameter form as valid.
- For the two comment rules, ast-grep alone flags `/* @ts-nocheck */`, a multiline block with the directive on a middle line, and a description that is only punctuation. TypeScript ignores the first two. The linter alone flags `/// @ts-ignore`, which TypeScript honors, and a description shorter than three characters.
- `no-unsafe-type-assertion` misses assertions that widen, such as `data as unknown`. With its option `assertionStyle: "never"`, `consistent-type-assertions` flags every assertion, but an option cannot be set with a flag.
- `no-unsafe-assignment` flags every assignment of an `any` value, not only an annotated `JSON.parse`.
- `switch-exhaustiveness-check` asks for every case even when `default` throws, and it accepts a `default` that returns a value once all cases are listed. It is a different rule.

**The rules are off by default.** `vp lint` with an empty configuration reports none of the nine. `vp lint -A all -D <rule>` runs only the named rules, and a rule that the project sets to `off` in `lint.rules` still runs. Three things do silence a rule without a message: an entry in `lint.overrides`, an empty `lint.plugins`, and an `oxlint-disable` comment.

**The install script.** `@ast-grep/cli` has a `postinstall` script that puts the platform's binary in place.

- pnpm 11 blocks it, and `pnpm add` and `vp add` exit with 1 although the package is added. Every later `pnpm install --frozen-lockfile` exits with 1 as well, so the project's CI would fail.
- With `--allow-build=@ast-grep/cli`, `pnpm add` and `vp add` exit with 0. pnpm records the approval in `pnpm-workspace.yaml`, and the frozen install then passes.
- npm 11.21.3 exits with 0 and prints a notice.
- When the script does not run, the command still works and prints a warning on every run.

**Files the scan reaches.** `ast-grep scan` honors `.gitignore` only inside a Git repository, does not skip `node_modules` by name, and reads `.d.ts` files. The option `--globs` can exclude both.

## Decision

### 1. The rules may ship, because they verify one skill

The rules exist to check the guidance of one skill, and Calavera offers them only for that. This is the exception to ADR-0009. It does not extend to other lint rules: Calavera still scaffolds no linter, formatter, TypeScript configuration, or test runner, and a rule that the linter in Vite+ can replace is left to it.

### 2. One tool reports each rule

| The project is    | The linter checks                                                                   | ast-grep checks                                                                                                |
| ----------------- | ----------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Managed by Vite+  | `no-explicit-any`, `no-non-null-assertion`, `no-inferrable-types`, `ban-ts-comment` | `no-type-assertion`, `no-unvalidated-json-parse`, `switch-default-hides-new-cases`, `suppression-needs-reason` |
| Not managed by it | Nothing                                                                             | All nine                                                                                                       |

The owner chose the split on 2026-12-29, over running all nine ast-grep rules everywhere and over shipping no ast-grep rules. The four linter rules replace five ast-grep rules. A rule goes to the linter only when flags alone enable it and it misses nothing that matters in the measurement above. "Managed by Vite+" is what `delegatesToVitePlus` answers (ADR-0001).

In a project without Vite+ the integration still applies. The reason for Decision 1 does not depend on Vite+, and skills install in any project.

### 3. One script, run by a managed file

The integration `typescript-types-rules` adds the script `lint:types`. It runs `node scripts/lint-types.mjs`, with `--vite-plus` where Vite+ manages the project. The managed file `scripts/lint-types.mjs` follows the precedent of `scripts/lint-html.mjs`, for three reasons:

- It runs both tools even when the first one finds something, and fails when either fails. A script that joins two commands with `&&` would hide the second tool's findings.
- It leaves out `node_modules` and `.d.ts` files.
- It works the same on Windows, where quoting a glob or a regular expression in a package script does not.

With no argument it checks the whole project. Paths given to it replace that default.

The linter runs as `vp lint -A all` with the four rules denied, so the project's own rules are not reported a second time beside `vp check`.

`quality` runs `lint:types`, so a project whose CI runs `quality` needs no further step. Calavera writes no CI workflow for it.

### 4. The rule files are the same in every project

Calavera writes all nine rules, their `.tsx` copies, and `sgconfig.yml` to `static-rules/`, as managed files. In a Vite+ project the script selects four of them with `--filter`. A project that adopts Vite+ later then changes one script, and no file has to be removed. The rule tests and the generator stay in the source repository. `sgconfig.yml` is therefore written without its `testConfigs`, and without the comment that names the generator.

### 5. Calavera owns a pinned copy

The files are copied from commit `172b99962f9036bbfcc0a16550ea745f37f5f539`. The copy records that commit and a hash of every source file, and a test compares them. Changing a rule happens in the source repository, followed by a new pin here.

Fetching the files at apply time was not chosen: apply would need the network for them, and the dry run would show content that is not part of the release a person reviewed.

`doctor` already reports a managed file that is missing or changed. A `.tsx` copy that no longer matches its source is such a file, so no separate check is added.

### 6. The skill requires the rules

`skill-typescript-types` is an artifact whose catalog entry names the integration it requires. A recipe that selects the skill without the rules is rejected, with an error that names the integration to add. Allowing the combination later breaks no recipe, while rejecting it later would.

`artifacts install` works without a recipe, so there it reports that the rules are missing and how to add them. The rules without the skill are accepted, because the check is useful by itself.

The payload is the source `SKILL.md`, unchanged. Its self-check already tells an agent to run the project's static rules and to give a reason for a suppression. The Calavera skill names the script. The package says that the results were measured with Claude Code only.

### 7. The install command approves the build where pnpm asks for it

The catalog entry declares that the install script of `@ast-grep/cli` may run. Where pnpm installs the dependency, directly or through `vp add`, the command carries `--allow-build=@ast-grep/cli`. The dry run prints that command, so the approval is part of what a person approves, and pnpm records it. Running the script adds little risk, because the script belongs to the same package whose program the project runs anyway.

Recording a refusal was not chosen. It would also make the install pass, but Calavera would have to edit `pnpm-workspace.yaml` itself, and every run would print a warning.

### 8. An existing project is told before it applies

`quality` starts to fail as soon as existing code breaks a rule, which is intended (#1595). The dry run says so when the project has TypeScript files, and names the command that lists the findings. There is no baseline file and no mode for changed lines only.

### 9. Status

The integration is `optional`.

## What this does not guarantee

- **In a Vite+ project, a rule that the linter owns can be silenced without a reason.** `suppression-needs-reason` reads only `ast-grep-ignore` comments. Extending it to `oxlint-disable` and `eslint-disable` comments belongs in the source repository, and a new pin brings it here.
- **The split was not measured with an agent.** The published results come from all nine ast-grep rules with their own messages. An agent in a Vite+ project reads the linter's messages for four of them.
- **`switch-default-hides-new-cases` is a warning,** so it is printed and does not fail the script.

## Consequences

- The package scripts depend on Vite+ detection for the first time outside `quality`, so `buildScripts` receives the detection result.
- The catalog can declare which dependencies may run an install script, and an artifact can name an integration that it requires. Both are metadata that a later entry can use.
- When a Vite+ release lets a flag set a rule's option, `no-type-assertion` can move to the linter.

## Alternatives considered

**All nine ast-grep rules everywhere.** This is the measured setup, with one set of messages. It was the recommendation, and the owner did not choose it, because it repeats five checks that the linter in Vite+ makes.

**Only the skill, with the linter rules.** It keeps ADR-0009 without an exception, and drops the four checks that the linter cannot make.

**Edit `vite.config.ts` to enable the rules.** Calavera never edits that file (#1413).
