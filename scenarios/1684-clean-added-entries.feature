# Written from the acceptance criteria of #1684 (ADR-0038, Decision 4). The tests in
# packages/cli/scripts/clean-added-skill-entries.test.mjs cover them.
Feature: clean keeps a skill folder that holds something the person added

  Background:
    Given a project that Calavera manages
    And a skill that apply installed and the recipe no longer selects

  Scenario Outline: The person added something that the skill's hash does not cover
    Given the person added <entry> to the skill folder
    When the person runs clean --dry-run, and then clean --yes
    Then both name the added entry and say that Calavera did not install it
    And both say the same with --json, with the local-edits reason
    And nothing in the project changes

    Examples:
      | entry                                |
      | a symbolic link to a file            |
      | a symbolic link to a folder          |
      | a symbolic link that leads nowhere   |
      | an empty folder                      |

  Scenario: The person also edited a file of the skill
    Given the person edited SKILL.md and added an empty folder
    When the person runs clean --yes
    Then clean keeps the skill, and its reason names both

  Scenario: The person removes what they added
    Given clean kept the skill because of an added empty folder
    When the person deletes that folder and runs clean --yes
    Then clean removes the skill and its record
