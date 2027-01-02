# Issue #1616: a recipe that does not exist is not an empty recipe. The automated parts live in
# packages/cli/scripts/clean-missing-recipe.test.mjs.

Feature: clean removes nothing when it cannot read the recipe

  Background:
    Given a project that Calavera manages, with an applied file and an applied skill

  Scenario Outline: The --config path is wrong
    Given "--config" names <path>
    When "clean" runs with "--yes", in a terminal, or with "--dry-run"
    Then it exits with status 1 and does not ask
    And nothing in the project changed
    And the message names the path and says to correct it or to leave "--config" out

    Examples:
      | path                     |
      | a path that is not there |
      | a link to nothing        |
      | a folder                 |

  Scenario: calavera.config.json is missing
    Given there is no calavera.config.json
    When "clean" runs without "--config"
    Then it exits with status 1 and nothing in the project changed
    And the message says to restore the recipe, or to run "eject" to stop using Calavera

  Scenario: The --config path is right
    Given "--config" names a recipe that no longer selects the skill
    When "clean --yes" runs
    Then it removes the skill and keeps the file
