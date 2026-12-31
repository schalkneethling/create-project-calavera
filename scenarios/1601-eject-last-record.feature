# Issue #1601, ADR-0032: eject leaves no marker, and its last record stays after a failed removal.
# These scenarios are the manual QA guide. The automated part lives in
# packages/cli/scripts/eject-last-record.test.mjs, which makes the removal of each kind of item
# fail, and packages/cli/scripts/earlier-ejected-block.test.mjs, which runs the CLI in projects
# that still hold the block an earlier release wrote.

Feature: eject finishes without a marker, and a partial eject can always be finished

  Scenario: A finished eject leaves no text of its own in .gitignore
    Given a project with a recipe, .calavera/state.json, and a .gitignore
    When the person runs eject and approves the list
    Then .gitignore holds no "ejected" block
    And doctor, artifacts doctor, and artifacts status report the phase "unmanaged"
    And a second eject has nothing to do

  Scenario: eject creates no .gitignore
    Given a project with a recipe and no .gitignore
    When the person runs eject and approves the list
    Then the project has no .gitignore

  Scenario Outline: The last record stays when the removal of any other item fails
    Given a project that holds <records> and one item of every kind eject removes
    And the removal of one item fails, such as an AGENTS.md that cannot be deleted
    When the person runs eject and approves the list
    Then <last record> stays, and eject lists it as skipped with the reason
    And every item that does not depend on the failed one is removed
    And eject exits with status 1
    When the person fixes the cause and runs eject again
    Then nothing of Calavera's footprint is left

    Examples:
      | records                         | last record                   |
      | a state, a lock, and a recipe   | .calavera/state.json          |
      | a lock and a recipe             | .calavera/artifacts.lock.json |
      | a recipe                        | calavera.config.json          |

  Scenario: The last record stays when only .calavera/tmp/ cannot be removed
    Given a project with .calavera/state.json and an installed package folder
    And .calavera/tmp/ cannot be removed after eject staged the package folder there
    When the person runs eject and approves the list
    Then eject lists .calavera/tmp as failed
    And .calavera/state.json stays

  Scenario: The last record stays in a --yes run too
    Given a project whose footprint matches Calavera's records
    And the removal of .agents/calavera/mcp.md fails
    When the person runs "eject --yes"
    Then .calavera/state.json stays

  Scenario Outline: A block from an earlier release is the person's text
    Given a .gitignore that holds <block>
    When the person runs doctor, init, apply, clean, or eject
    Then the block stays byte for byte
    And no output names it

    Examples:
      | block                                                |
      | the ejected block as the earlier release wrote it    |
      | an ejected block with the person's own lines inside  |
      | an ejected block without its end marker              |
