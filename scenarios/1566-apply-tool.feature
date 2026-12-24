# Issue #1566 (owner decision of 2026-12-17): `apply --tool <id>`, repeatable, adds integration ids
# to the project's own recipe, then applies as usual. The automated part lives in
# packages/cli/scripts/apply-tool.test.mjs and packages/cli/scripts/json-edit.test.mjs.

Feature: Add integrations to a project that already uses Calavera

  Background:
    Given a project whose calavera.config.json selects editorconfig, in the person's own layout

  Rule: The dry run is the approval boundary

    Scenario: The dry run shows the recipe change and writes nothing else
      When "apply --tool html-validate --dry-run" runs
      Then no file in the project changes
      And the output says it would add integrations html-validate to calavera.config.json
      And the output lists every other write apply would make

    Scenario: The apply plan covers the added ids
      Given the recipe selects an AI artifact
      When "apply --tool knip --dry-run" runs
      Then the only files written are .calavera/tmp/apply-plan.json and its folder's .gitignore
      And its recipeHash is the hash of the recipe with knip added
      When "apply" runs without --tool, or with another --tool list
      Then apply stops, names different --tool flags among the possible causes, and names the dry run with this run's flags
      When "apply --tool knip" runs
      Then apply adds knip and deletes the plan

  Rule: Only the added ids change in the recipe

    Scenario: Apply adds the ids after the last one, in catalog order
      When "apply --tool html-validate --tool knip" runs
      Then calavera.config.json holds its old bytes with knip and html-validate added to integrations
      And the state records editorconfig, knip, and html-validate

    Scenario: A value typed during apply changes only its own member
      When "apply --tool stryker" runs in a terminal and the person chooses node:test
      Then calavera.config.json gains stryker and integrationOptions, and every other byte stays

    Scenario: An id the recipe already selects changes nothing
      When "apply --tool editorconfig" runs
      Then calavera.config.json is unchanged
      And an id that another selected integration includes, such as stylelint under stylelint-order, is unchanged too

  Rule: A refused id stops before anything is written

    Scenario Outline: The refusal is the one apply gives for the same recipe edited by hand
      When "apply --tool <id>" runs, with and without --dry-run
      Then apply stops with "<message>"
      And no file in the project changes

      Examples:
        | id         | message                                           |
        | nope       | Unknown integrations: nope.                       |
        | fast-check | fast-check needs a project that Vite+ manages     |

    Scenario: A recipe from outside the project is not edited
      When "apply --config ../recipe.json --tool knip" runs
      Then apply stops and names the two commands to run instead

    Scenario: apply-at-ancestor writes nothing here, so it does not take --tool
      Given the folder has no package.json and a project above it has one
      When "apply --tool knip --manifest-choice apply-at-ancestor" runs, with and without --dry-run
      Then apply stops, no file changes, and it names the commands to run instead

  Rule: An edit saved while apply runs is kept (#1568)

    Scenario Outline: Apply reads the recipe again before writing it
      When the person saves an edit to calavera.config.json while <step>
      Then apply stops before writing the recipe
      And the recipe holds the person's edit

      Examples:
        | step                                                 |
        | apply --tool installs artifacts                      |
        | apply waits at the Stryker test runner prompt        |
        | apply --tool waits at the Stryker test runner prompt |

  Rule: An existing project gains Bombadil and fast-check and keeps what it had

    Scenario: A vp create application adds both
      Given the application already applied editorconfig and html-validate
      When "apply --tool fast-check --tool bombadil" runs
      Then the recipe selects editorconfig, html-validate, bombadil, and fast-check
      And the files of editorconfig and html-validate stay
      And vp add -D installs @antithesishq/bombadil and fast-check
