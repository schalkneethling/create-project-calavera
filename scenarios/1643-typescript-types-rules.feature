# Issues #1643 and #1699, and ADR-0036: the typescript-types-rules integration, which gives a project
# one command that checks its types. These scenarios are the manual QA guide. The automated part lives in
# packages/cli/scripts/typescript-types-rules.test.mjs, build-approval.test.mjs, and
# lint-types-wrapper.test.mjs. The check app-lint-types of "pnpm release:rehearse:cli" runs the real
# tools in a Vite+ project.

Feature: One command that checks the types, with one tool for each rule

  Scenario: An empty TypeScript project passes
    Given a TypeScript project without findings
    When apply runs a recipe that selects "typescript-types-rules"
    Then it installs "@ast-grep/cli"
    And it writes static-rules/ and scripts/lint-types.mjs as Calavera-managed files
    And package.json has the script "lint:types", which exits with 0

  Scenario Outline: Without Vite+, ast-grep reports every rule
    Given a project that Vite+ does not manage, where apply ran the recipe
    When the person adds "const a: any = 1" to <file> and runs lint:types
    Then it exits with 1 and names "<rule>" once

    Examples:
      | file      | rule                |
      | src/a.ts  | no-explicit-any     |
      | src/a.tsx | no-explicit-any-tsx |

  Scenario: With Vite+, each finding comes from one tool
    Given a project that Vite+ manages, where apply ran the recipe
    When the person adds "const a: any = 1" and "const b: { c: 1 } = JSON.parse(text)" and runs lint:types
    Then it exits with 1
    And the linter reports "typescript(no-explicit-any)" once
    And ast-grep reports "no-unvalidated-json-parse" once, in the same run

  Scenario Outline: A comment that silences a finding needs a rule and a reason
    Given a project where apply ran the recipe, with or without Vite+
    When the person adds the comment "<comment>" to src/a.ts and runs lint:types
    Then it exits with <status>, and names "suppression-needs-reason" when the status is 1

    Examples:
      | comment                                                                | status |
      | // oxlint-disable-next-line                                            | 1      |
      | // oxlint-disable-next-line typescript/no-explicit-any                 | 1      |
      | // oxlint-disable-next-line -- the library ships no types              | 1      |
      | // eslint-disable-next-line no-console                                 | 1      |
      | // ast-grep-ignore: no-unvalidated-json-parse                          | 1      |
      | // oxlint-disable-next-line typescript/no-explicit-any -- no types yet | 0      |
      | /* oxlint-enable */                                                    | 0      |

  Scenario: The project's own lint settings change nothing
    Given the same project
    And its vite.config.ts turns typescript/no-explicit-any off, ignores src/, sets plugins to "react", and turns no-debugger and type checking on
    When the person adds a "debugger" statement and runs lint:types
    Then it reports the same two findings and nothing about "debugger"

  Scenario: Paths replace the default
    Given a project where apply ran the recipe
    When the person runs lint:types with the path of one file
    Then it checks only that file
    When the person runs it with a path that does not exist
    Then it exits with 2 and names the path
    When the person runs it with a path outside the project
    Then it exits with 2 and says that the path is outside

  Scenario: The dry run shows the build approval, and pnpm accepts later installs
    Given a project that uses pnpm 11
    When the person runs "apply --dry-run"
    Then the install command contains "--allow-build=@ast-grep/cli"
    When apply runs
    Then it succeeds, and "pnpm install --frozen-lockfile" passes afterwards

  Scenario Outline: No approval where it does not belong
    Given a project that <condition>
    When the person runs "apply --dry-run"
    Then the install command does not contain "--allow-build"

    Examples:
      | condition                                                                                     |
      | uses npm, Yarn, or Bun                                                                        |
      | uses pnpm 9                                                                                   |
      | sets "@ast-grep/cli" to true or false in allowBuilds of its workspace                         |
      | uses pnpm 10 and sets one version of "@ast-grep/cli" to false in allowBuilds                  |
      | uses pnpm 10 and has neverBuiltDependencies in package.json or pnpm-workspace.yaml            |

  Scenario: vp check still passes after pnpm records the approval
    Given a project that Vite+ manages and that uses pnpm 11, where "vp check" passes
    When the person runs "apply --dry-run"
    Then it says that pnpm records the approval in pnpm-workspace.yaml or package.json
    When apply runs
    Then its summary lists pnpm-workspace.yaml as updated
    And pnpm-workspace.yaml holds the approval in the shape of the project's formatter
    And "vp check" passes

  Scenario: An existing project is told before it applies
    Given a project with TypeScript files
    When the person runs "apply --dry-run" with the recipe
    Then it warns that lint:types, and quality with it, may fail until existing findings are addressed
    And it names the command that lists them

  Scenario: doctor reports rule files that are missing or changed
    Given a project that Calavera manages, where apply ran the recipe
    When the person deletes static-rules/rules/no-explicit-any.yml and edits static-rules/rules-tsx/no-ts-ignore-tsx.yml
    Then doctor reports both files
