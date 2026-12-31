# Issue #1599 (ADR-0030, Decision 9): the apply plan lives in `.calavera/tmp/`, a temporary folder
# of Calavera's own that ignores itself. The automated part lives in
# packages/cli/scripts/apply-plan-tmp.test.mjs, and the existing apply-plan tests cover the checks of
# ADR-0024 at the new path.

Feature: The apply plan lives in Calavera's own temporary folder

  Background:
    Given a Git repository whose recipe selects an AI artifact

  Rule: A dry run writes the plan and keeps the folder out of Git

    Scenario: A dry run writes exactly two files
      When a dry run of the recipe runs
      Then the only files written are .calavera/tmp/apply-plan.json and .calavera/tmp/.gitignore
      And .calavera/tmp/.gitignore holds the single line "*"
      And "git status" shows neither file

    Scenario Outline: A linked folder is refused and nothing is written through it
      Given <folder> is a symbolic link to a folder outside the project
      When the dry run, apply, or clean runs
      Then it stops and names the link
      And nothing is written through the link

      Examples:
        | folder        |
        | .calavera     |
        | .calavera/tmp |

    Scenario: eject does not stage a package folder through a linked .calavera/tmp
      Given .calavera/tmp is a symbolic link to a folder outside the project
      When eject removes the package folders
      Then nothing is written through the link
      And the package folders it could not remove are reported

  Rule: The folder goes when its work is done

    Scenario: Apply removes the folder after it removes the plan
      When a dry run and then apply run
      Then .calavera/tmp/ is gone

    Scenario: Apply keeps a folder that holds more than its .gitignore
      Given .calavera/tmp/ holds a file apply did not write
      When a dry run and then apply run
      Then the plan is gone and that file and the .gitignore stay

    Scenario: clean and eject remove the folder
      Given a dry run left a plan
      When "clean" or "eject" runs
      Then .calavera/tmp/ is gone

    Scenario: eject stages the package folders it removes in .calavera/tmp/
      Given the project holds a package folder
      When eject removes it
      Then it moves the folder into .calavera/tmp/ before it deletes it
      And .calavera/tmp/ is gone afterwards

  Rule: A plan at the old path is deleted and never read

    Scenario Outline: The dry run lists the deletion, and the run deletes it
      Given .calavera/apply-plan.json and a temporary file of an earlier release exist
      When <command> runs as a dry run
      Then it lists the deletion of both and writes nothing to them
      When <command> runs
      Then both are gone

      Examples:
        | command |
        | apply   |
        | clean   |
        | eject   |

    Scenario: A damaged plan at the old path does not stop apply
      Given .calavera/apply-plan.json holds text that is not a plan
      When apply runs
      Then apply finishes and deletes it

  Rule: The artifact-cache block no longer lists the plan

    Scenario: A block an earlier release wrote is rewritten without the plan's lines
      Given the state records the block with the two plan lines
      When apply runs
      Then the block holds no apply-plan line

  Rule: Eject deletes only what its list showed

    Scenario: Something at the folder's path is not Calavera's folder
      Given .calavera/tmp is a file, or .calavera is a link to a folder inside the project
      When "eject --yes" runs
      Then what is at .calavera/tmp stays

    Scenario: The folder changes while the approval prompt waits
      Given eject has listed what it removes
      When a file arrives in .calavera/tmp/, or anywhere under a folder in it
      Then eject removes nothing

  Rule: Clean asks before it deletes what an interrupted eject left

    Scenario: The person declines
      Given .calavera/tmp/ holds a folder an interrupted eject left
      When "clean" runs without --yes and the person answers no
      Then the prompt named the folder and it stays

    Scenario: The folder changes while the prompt waits
      Given clean asks about a folder an interrupted eject left
      When a file arrives under that folder and the person answers yes
      Then the folder stays
