# Issue #1644 (ADR-0036, Decisions 5 and 6): the typescript-types skill ships with a requirement for
# the integration whose rules check it. The automated part lives in
# packages/cli/scripts/typescript-types-skill.test.mjs.

Feature: A recipe cannot select the typescript-types skill without the rules that check it

  Scenario: The package ships the pinned skill
    Given the package "@schalkneethling/calavera-skill-typescript-types"
    Then its SKILL.md is byte for byte the file at commit c06e87f of skills-autoresearch-typescript
    And SOURCE.md beside it names the source, the commit, and the license
    And it says that the results were measured with Claude Code only

  Scenario Outline: The skill without the rules
    Given a recipe that selects "skill-typescript-types" and not "typescript-types-rules"
    When <action>
    Then it is rejected, and the error says to add "typescript-types-rules"
    And nothing in the project changes

    Examples:
      | action                              |
      | "apply --dry-run" runs              |
      | "apply" runs                        |
      | an agent calls dry_run_apply        |
      | an agent calls validate_recipe      |
      | an agent calls explain_recipe       |

  Scenario: Composing the skill without the rules
    When compose_recipe selects "skill-typescript-types" without "typescript-types-rules"
    Then it composes no recipe, and the error says to add "typescript-types-rules"

  Scenario: Only the rules
    Given a recipe that selects "typescript-types-rules" and no AI artifact
    When the recipe is validated
    Then it is accepted

  Scenario: Installing the skill on its own
    Given a managed project without the rules
    When "artifacts install" runs for a recipe that selects only the skill
    Then the skill is installed
    And the output, with or without "--json", says that the rules are missing
    And it names "apply --tool typescript-types-rules"

  Scenario: The recipe selects the rules, and apply has not run yet
    Given a managed project without the rules
    When "artifacts install" runs for a recipe that selects both
    Then the output says that the rules are missing and names "apply"

  Scenario: The project has the rules
    Given a managed project where apply added "typescript-types-rules"
    When "artifacts install" runs for a recipe that selects both
    Then it says nothing about the rules

  Scenario: The project has the rules, and the recipe does not select them
    Given a managed project where apply added "typescript-types-rules"
    When "artifacts install" runs for a recipe that selects only the skill
    Then the output says that the recipe must select the rules

  Scenario: A published CLI that does not know the requirement
    Given the published CLI 8.0.0
    Then it cannot install "skill-typescript-types", and the Composer hides the skill
