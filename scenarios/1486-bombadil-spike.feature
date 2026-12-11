# Issue #1486: the Bombadil spike. Bombadil explores a running UI at random, so these scenarios are
# a manual QA guide and are not part of `pnpm quality`. The specifications live in bombadil/ and
# the runner in scripts/bombadil.mjs.

Feature: Property-based UI exploration of the repository's UI apps with Bombadil

  Scenario: One command runs Bombadil against an app's preview build
    Given a checkout with dependencies installed and Chrome available
    When the person runs "pnpm test:explore:baseline-explorer --time-limit 1m"
    Then the app is built and served with "vite preview" on a port the operating system picks
    And Bombadil explores it headless until the time limit and exits with code 0
    And the preview server is stopped when Bombadil exits
    And the trace is written to "bombadil/traces/baseline-explorer.bin", which Git ignores

  Scenario: A property violation stops the run with a non-zero exit code
    Given the Composer still throws an uncaught error from Download with an invalid repository value (#1487)
    When the person runs "pnpm test:explore:composer --time-limit 2m"
    Then the run usually reaches the error within the time limit, as every spike run of 90 seconds or more did
    But exploration is random, so a run that never selects an invalid repository value and Download ends with code 0 instead
    And when it does, Bombadil reports "noUncaughtExceptions was violated" with the error and the actions that led to it
    And the run stops at the first violation and exits with code 2

  Scenario: An unknown app name is refused with the usage line
    When the person runs "node scripts/bombadil.mjs nope"
    Then the script prints the usage line that names "composer" and "baseline-explorer"
    And it exits with code 1 without building anything

  Scenario: Each specification adds app-specific invariants to the defaults
    Given the specifications in bombadil/
    Then each app specification exports Bombadil's default properties
    And "composer.spec.ts" checks that the summary chip and the sticky bar count the checked integrations, and that the recipe preview never goes blank
    And "baseline-explorer.spec.ts" checks that the dataset header loads within five seconds and that only one control mode shows at a time
    And both run the shared checks for dangling ID references and tablist selection
