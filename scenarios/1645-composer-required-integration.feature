Feature: The Composer reports an artifact that misses an integration it requires

  A recipe with the typescript-types skill and without the TypeScript type rules is one that apply
  refuses (ADR-0036, Decision 6), so the Composer says so before the recipe leaves the page.

  Background:
    Given the published CLI is 8.1.0 or later

  Scenario: The skill is selected without the rules
    When I select the TypeScript types skill
    And the TypeScript type rules integration is not selected
    Then the skill's row and the recipe section say that the integration is missing
    And the row offers a button that adds it

  Scenario Outline: The recipe stays on the page
    Given I selected the TypeScript types skill without the rules
    When I activate "<button>"
    Then no recipe is saved or downloaded
    And focus moves to the skill's checkbox, with its group open

    Examples:
      | button                      |
      | Download JSON               |
      | Save calavera.config.json   |
      | Save recipe                 |

  Scenario: Adding the integration
    Given I selected the TypeScript types skill without the rules
    When I activate "Add TypeScript type rules"
    Then the integration is selected and the problem is gone
    And focus is on the skill's checkbox
    And the recipe can be downloaded

  Scenario: Clearing the skill
    Given I selected the TypeScript types skill without the rules
    When I clear the skill
    Then the problem is gone
