# Issue #1661: the smoke test of `pnpm release:publish` goes out of date unnoticed, because it runs
# only after a publish. The automated part lives in scripts/release-smoke.test.mjs. The last
# scenario needs a real release, so check it by hand at the next one.

Feature: A release smoke test that every pull request runs

  Scenario: The smoke test installs an artifact with a CLI that refuses unmanaged projects
    Given a release that changes an artifact package
    When the release smoke test runs
    Then it creates a disposable project that Calavera manages
    And "artifacts install" locks the released version of the artifact

  Scenario: The wrong version is installed
    Given a release that changes an artifact package
    When "artifacts install" locks another version than the released one
    Then the smoke test fails and names both versions

  Scenario: A pull request changes what the smoke test needs
    Given a change that makes "artifacts install" refuse the project the smoke test creates
    When "pnpm quality" runs
    Then the release smoke test fails with the message of the CLI

  Scenario: The smoke test passes after a publish
    Given a published release that changed an artifact package
    When the owner runs "pnpm release:publish"
    Then the output names the artifact and version that the smoke test installed
