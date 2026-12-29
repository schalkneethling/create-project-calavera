# Issue #1659 and ADR-0037, Decision 1: fast-check no longer needs Vite+. These scenarios are the
# manual QA guide. The automated part lives in
# packages/cli/scripts/fast-check-integration.test.mjs, apply-tool.test.mjs, and
# integration-notes.test.mjs, and in apps/composer/test/composer-layout.spec.mjs.

Feature: fast-check in a project that Vite+ does not manage

  Scenario Outline: The dry run names the install command of the project's package manager
    Given a project that does not depend on vite-plus
    When the person runs "apply --dry-run" with a recipe for <package manager> that selects "fast-check"
    Then the install command is "<command>"
    And nothing in the project changes on disk

    Examples:
      | package manager | command                        |
      | npm             | npm install --save-dev fast-check |
      | pnpm            | pnpm add --save-dev fast-check    |
      | yarn            | yarn add --dev fast-check         |
      | bun             | bun add --dev fast-check          |

  Scenario: Apply installs fast-check with the project's package manager
    Given the same project
    When apply runs the recipe
    Then the package manager installs "fast-check" as a development dependency
    And Calavera adds no script, configuration, or ignore line

  Scenario: apply --tool adds fast-check to a project Calavera already manages
    Given a project that Calavera manages and that does not depend on vite-plus
    When the person runs "apply --tool fast-check"
    Then the recipe selects "fast-check"

  Scenario: A project that Vite+ manages still installs with vp
    Given a vp create library project
    When apply runs a recipe that selects "fast-check"
    Then the dry run and apply use "vp add -D fast-check"

  Scenario: A workspace root stops and writes nothing
    Given the root of a workspace, with or without Vite+
    When the dry run or apply runs a recipe that selects "fast-check"
    Then Calavera stops before writing anything
    And the message tells the person to apply fast-check in each workspace member

  Scenario: stryker still needs Vite+
    Given a project that does not depend on vite-plus
    When the dry run or apply runs a recipe that selects "stryker"
    Then Calavera stops before writing anything with the same message as before

  Scenario: The guidance imports fast-check in a way that type-checks everywhere
    Given the property-based testing reference of the frontend testing skill
    Then every fast-check import is a namespace import, because fast-check 5 has no default export
    And it shows a starter property for Vitest without Vite+
