# Issue #1602, ADR-0033: eject is final, for the whole workspace.
# These scenarios are the manual QA guide. The automated part lives in packages/cli/scripts/:
# eject-workspace.test.mjs, eject-config-folder.test.mjs, eject-keeps-artifacts.test.mjs,
# eject-parts.test.mjs, eject-markers.test.mjs, and workspace-folders.test.mjs.
# Run them in a temporary folder with a file beside the project, because eject deletes files.

Feature: eject removes everything its list shows, in every folder, and nothing else

  Rule: Approving the list and passing --yes do the same

    Scenario: An edited item goes, and the list marks it
      Given a project where the person edited CALAVERA.md and a file in .agents/skills/calavera/
      When the person runs "eject --dry-run"
      Then the list marks both items as edited, and nothing changes
      When one copy runs "eject --yes" and another runs eject and approves the list
      Then both copies hold the same files

    Scenario: A run that cannot ask changes nothing
      Given a project with a footprint
      When "eject --json" runs without --yes
      Then it prints the list and writes nothing

    Scenario: Installed artifacts stay
      Given a workspace member with an installed skill, subagent, and hook, each of them edited
      When "eject --yes" runs in that member
      Then every installed file and its wiring are the same byte for byte
      And only .agents/skills/calavera/ is gone from the skills

  Rule: eject covers the whole workspace

    Scenario Outline: The same result from every folder
      Given a workspace with a footprint in its root, a member, and a nested workspace
      When "eject --yes" runs in <folder>
      Then no folder of the workspace holds a footprint

      Examples:
        | folder               |
        | the root             |
        | the member           |
        | the nested workspace |

    Scenario: A submodule is only reported
      Given a workspace that lists a submodule with a footprint
      When "eject --yes" runs in the root
      Then the output names the submodule, and its files are unchanged

    Scenario: A parent workspace without anything of Calavera's is ignored
      Given a workspace where no folder holds a state, a lock, a recipe, or a pending transaction
      When eject runs in a member with a CALAVERA.md
      Then it lists only that member

  Rule: Nothing goes that the list did not show

    Scenario Outline: A change while the list is on screen stops the run
      Given eject shows its list and waits for the answer
      When <change>, and the person approves
      Then eject removes nothing in any folder and names what changed

      Examples:
        | change                                                    |
        | a listed file gets another text                           |
        | a file arrives in a package folder, outside its payload   |
        | a state arrives in another member                         |
        | a member that was not there arrives with a footprint      |
        | .mcp.json becomes a file that cannot be parsed            |

    Scenario: A link goes, and what it leads to stays
      Given a link at .calavera/cache that leads to a folder outside the project
      When "eject --yes" runs
      Then the link is gone, and the folder is unchanged

    Scenario Outline: --config accepts only a recipe
      When the person runs "eject --config <path>"
      Then eject stops before it lists anything, and nothing changes

      Examples:
        | path                      |
        | .                         |
        | ..                        |
        | src                       |
        | tsconfig.json             |
        | package.json              |
        | calavera.config.json/     |
        | link/../calavera.json     |

  Rule: An item that eject cannot read stays, and the rest goes

    Scenario: A folder without permission
      Given a member whose .agents/skills/calavera/ holds a folder with mode 000
      When "eject --yes" runs in the root
      Then that skill folder and the state of that member stay, and everything else goes
      And eject exits with status 1 and names the item, the remedy, and the member
      When the person restores the permission and runs eject in the root again
      Then nothing of the footprint is left

  Rule: The tooling keeps working

    Scenario: The marker lines go, and the lines between them stay
      Given blocks of integrations in .gitignore and in .vite-hooks/pre-commit
      When "eject --yes" runs
      Then neither file holds a marker line of an intact block
      And Git still ignores the paths, and the hook still runs its lines
      When apply runs later with the same integrations
      Then no line is there twice

  Rule: eject does not wait for another command

    Scenario: The lock of a running command
      Given .calavera/artifact-transaction.lock names a process that runs
      When "eject --yes" runs
      Then the lock is on the list and goes
