# Issue #1604 (ADR-0035): a project is not managed unless "--managed --new" created it. The automated
# parts live in packages/cli/scripts: mode-in-commands.test.mjs, new-flag.test.mjs,
# footprint-cleanup.test.mjs, and project-mode.test.mjs.

Feature: Calavera leaves nothing of its own unless the person asks it to manage the project

  Rule: apply removes Calavera's own files from a project that it does not manage

    Scenario: A new project without options
      Given a project with the "--init" bootstrap and a recipe
      When "apply --dry-run" runs
      Then its Cleanup group lists the recipe, the state, CALAVERA.md, the reference in AGENTS.md, and the MCP registration
      And it writes nothing outside .calavera/tmp/
      When "apply" runs
      Then the tooling and its scripts are in the project
      And everything the Cleanup group listed is gone
      And the person's lines in AGENTS.md are as they were

    Scenario: A run that cannot ask
      Given a recipe and no dry run
      When "apply" runs without a terminal and without "--yes"
      Then it stops before it writes anything

    Scenario: Something cannot be removed
      Given a CALAVERA.md that cannot be read
      When "apply --yes" runs
      Then the tooling is installed
      And the run names what is left and exits with status 1

  Rule: Only "--managed --new" creates a project that Calavera manages

    Scenario: The new project
      When "--managed --new vite:library" runs
      Then .calavera/state.json records that Calavera manages the project
      And a later "apply" keeps the recipe and the records

    Scenario Outline: "--managed" anywhere else
      When "<command>" runs
      Then it stops before anything runs and says where "--managed" belongs

      Examples:
        | command                      |
        | apply --managed              |
        | --init --managed             |
        | --new vite:library --managed |

    Scenario: A scaffold inside a workspace
      Given a workspace that Calavera does not manage
      When "--managed --new" scaffolds a folder of that workspace
      Then it stops after the scaffold, because one workspace has one mode

  Rule: A command that needs the records stops where there are none

    Scenario Outline: In a project that Calavera does not manage
      When "<command>" runs
      Then it stops before it writes anything and names "apply" and "--managed --new"

      Examples:
        | command                |
        | update                 |
        | artifacts install      |
        | artifacts update --all |
        | artifacts migrate      |

    Scenario: Calavera cannot tell
      Given a workspace folder whose state cannot be read
      When "apply" runs in another folder of the workspace
      Then it stops before it writes anything and names the folder it cannot read

  Rule: A project that an earlier release applied stays managed

    Scenario: The first apply after the upgrade
      Given a state that records a profile and no mode
      When "apply" runs
      Then nothing of Calavera's is removed, and the state records that Calavera manages the project

    Scenario: A clone without the records
      Given a clone in which the state and the lock were never committed
      When "apply --dry-run" runs
      Then its Cleanup group shows that Calavera does not manage the project
