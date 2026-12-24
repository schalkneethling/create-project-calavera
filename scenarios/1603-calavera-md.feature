# Issue #1603 (ADR-0030, item 5; ADR-0034): the agent guidance lives in CALAVERA.md, and AGENTS.md
# holds only a marked reference to it. The automated part lives in
# packages/cli/scripts/calavera-guidance.test.mjs.

Feature: Calavera writes its guidance into CALAVERA.md

  Rule: One shape, and no question

    Scenario Outline: The bootstrap writes the same file and section
      Given a project <with> an AGENTS.md
      When "--init" runs in a terminal
      Then CALAVERA.md holds the guidance
      And AGENTS.md holds one marked section that reads "When you work with Calavera, read this file: @CALAVERA.md"
      And the person is asked nothing about guidance
      And AGENTS.calavera.md does not exist

      Examples:
        | with    |
        | without |
        | with    |

    Scenario: The removed option is refused
      When "--init --agents-md append" runs
      Then it stops as an unknown option and writes nothing
      And "--help" does not name --agents-md

  Rule: The person's lines in AGENTS.md do not change

    Scenario Outline: The bootstrap and eject keep every byte
      Given an AGENTS.md of the person's that <shape>
      When "--init" runs
      Then AGENTS.md starts with exactly the bytes it held
      When eject removes what it lists
      Then AGENTS.md holds exactly the bytes it held before "--init"

      Examples:
        | shape                             |
        | ends with one line break          |
        | ends with blank lines             |
        | ends a line with two spaces       |
        | uses Windows line endings         |
        | is empty                          |
        | ends without a line break         |
        | ends with a lone carriage return  |
        | ends in a line holding only a CR  |

  Rule: Unedited guidance from every earlier release moves to the new shape

    Scenario: A whole-file AGENTS.md
      Given the AGENTS.md that a release wrote
      When "--init" runs
      Then AGENTS.md holds only the reference section
      And the state records that Calavera created AGENTS.md

    Scenario: A section
      Given the section that a release appended, between lines of the person's
      When "--init" runs
      Then only the section changes

    Scenario: AGENTS.calavera.md
      Given the AGENTS.calavera.md that a release wrote
      When "--init --dry-run" runs
      Then it says it would remove AGENTS.calavera.md and removes nothing
      When "--init" runs
      Then CALAVERA.md holds the guidance and AGENTS.calavera.md is gone

  Rule: Edited guidance stays and is reported

    Scenario Outline: An edited file
      Given an edited <guidance> from an earlier release
      When "--init" runs
      Then its bytes stay and the run reports them

      Examples:
        | guidance           |
        | whole AGENTS.md    |
        | section            |
        | AGENTS.calavera.md |

    Scenario: A CALAVERA.md that Calavera did not write
      Given a CALAVERA.md of the person's
      When "--init" runs
      Then it keeps every byte and the run reports it

    Scenario: A broken section marker
      Given an AGENTS.md with a start marker and no end marker
      When "--init" runs
      Then AGENTS.md is unchanged and the run says what to fix
      And CALAVERA.md is written

  Rule: eject removes what the bootstrap wrote

    Scenario: AGENTS.md that Calavera created
      Given a project that had no AGENTS.md before "--init"
      When eject removes what it lists
      Then CALAVERA.md and AGENTS.md are gone

    Scenario: AGENTS.md that was there before
      Given a project with an empty AGENTS.md before "--init"
      When eject removes what it lists
      Then AGENTS.md is still there and empty

    Scenario: A recipe without the base skill
      Given "--init --config" with a recipe that does not select skill-calavera, in a project without AGENTS.md
      Then no state is written
      And eject leaves an empty AGENTS.md

    Scenario: An earlier release's section that no bootstrap has moved
      Given the section that a release appended
      When eject removes what it lists
      Then the section is gone

    Scenario: A workspace member
      Given a folder that holds only CALAVERA.md
      Then eject names it as part of the footprint

  Scenario: An AGENTS.md that is not UTF-8 text is left as it is
    Given an AGENTS.md saved as Latin-1 or UTF-16
    When the person runs "--init"
    Then the file holds the same bytes
    And the run reports that it is not UTF-8

  Scenario: AGENTS.md and CALAVERA.md are one file
    Given AGENTS.md and CALAVERA.md lead to the same file
    When the person runs "--init", with or without "--dry-run"
    Then the run stops before it writes anything

  Scenario: An AGENTS.calavera.md that another file points to stays
    Given an unedited AGENTS.calavera.md that CLAUDE.md links to or imports
    When the person runs "--init"
    Then the file stays and the run says why

  Scenario: Guidance as the project's formatter wrote it moves
    Given an earlier release's guidance in the shape the project's formatter gives it
    When the person runs "--init"
    Then it moves to CALAVERA.md and the section

  Scenario Outline: Guidance stays while it has nowhere to move
    Given an unedited <guidance> from an earlier release
    And a CALAVERA.md of the person's
    When the person runs "--init"
    Then AGENTS.md keeps every byte and the run says why

    Examples:
      | guidance        |
      | whole AGENTS.md |
      | section         |

  Scenario: A current CALAVERA.md with Windows line endings
    Given the current guidance in CALAVERA.md with Windows line endings
    When the person runs "--init"
    Then the file keeps its bytes and is up to date

