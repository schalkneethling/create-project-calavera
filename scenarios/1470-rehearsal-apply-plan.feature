# Issue #1470: the CLI experience rehearsal allows what ADR-0024 lets a dry run write.
# From the apply-safety release on, a dry run of a recipe that selects an artifact writes
# .calavera/tmp/apply-plan.json and the .gitignore of its folder, and nothing else (ADR-0024,
# Decision 1; ADR-0030, Decision 9). The rehearsal's apply dry-run
# checks allow those two files and check the plan's contents against the dry run's JSON report. The
# automated part lives in scripts/rehearse-cli-experience.test.mjs.

Feature: The release rehearsal checks an apply dry run against ADR-0024

  Background:
    Given the rehearsal's flow project, whose recipe selects two AI artifacts

  Rule: An apply dry run changes only its plan folder, and the plan holds what the dry run reported

    Scenario: The first dry run writes a plan for the unlocked artifacts
      When "apply --dry-run --json" and "apply --dry-run" run
      Then the only change in the project is .calavera/tmp/apply-plan.json and its folder's .gitignore
      And the plan's schemaVersion is 1
      And its recipeHash is the hash of the recipe the JSON report lists
      And its lockHash is null, because the project has no artifact lock yet
      And its artifacts are the report's autoInstalledArtifacts, by id, version, tag, and integrity

    Scenario: The second dry run, after apply, writes a plan for the locked artifacts
      Given apply installed and locked the artifacts and deleted the plan
      When "apply --dry-run" runs again
      Then the only change in the project is .calavera/tmp/apply-plan.json and its folder's .gitignore
      And its lockHash is the digest of .calavera/artifacts.lock.json
      And its artifacts list is empty

    Scenario: A dry run that changes another file fails and names every changed path
      When a dry run changes .calavera/state.json as well as writing the plan
      Then the check fails with the changed paths, .calavera/state.json among them

    Scenario: A dry run that writes no plan fails
      When a dry run changes nothing
      Then the check fails, saying there is no .calavera/tmp/apply-plan.json

    Scenario: A plan that differs from the report fails and shows both
      When the plan records version 1.1.0 and the report lists 1.2.0
      Then the check fails, naming the differing field, and shows the plan's text and the plan the report and the lock describe

    Scenario: A plan whose lock digest is stale fails
      Given the project has an artifact lock
      When the plan records no lock digest, or the digest of another lock
      Then the check fails, naming lockHash

    Scenario: A plan that was there before the dry run fails
      Given .calavera/tmp/apply-plan.json existed before the dry run
      Then the check fails, because it cannot tell whether the dry run wrote the plan

    Scenario: The --json and text dry runs write the same plan
      When "apply --dry-run --json" and then "apply --dry-run" run
      Then the plan the --json run wrote, read and removed before the text run, is byte for byte the plan the text run wrote

    Scenario: A text dry run that writes no plan fails
      Given the --json run wrote a plan, which the rehearsal read and removed
      When "apply --dry-run" exits 0 without writing a plan
      Then the check fails with "no .calavera/tmp/apply-plan.json"

  Rule: clean --dry-run still changes nothing

    Scenario: A clean dry run that writes an apply plan fails
      When "clean --dry-run" writes .calavera/tmp/apply-plan.json
      Then the check fails with "a dry run to leave the project unchanged"
