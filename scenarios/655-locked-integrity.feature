# Issue #655: a locked artifact version that the CLI resolves again without advancing it must
# arrive with the integrity the lock records. Issue #1369 extends this to `artifacts update --all`
# when the tag the command resolves, the one `--tag` names or `latest`, still names an artifact's
# locked version. Following C8, a mismatch is a hard stop (owner decision on the trust-fixes
# kickoff, #1359). These scenarios are the manual QA guide. The
# automated part lives in packages/cli/scripts/artifact-locked-integrity.test.mjs.

Feature: Calavera refuses changed bytes for an already-locked artifact version

  Background:
    Given a project whose recipe selects "skill-project-goal"
    And ".calavera/artifacts.lock.json" locks it at version 0.1.0 with its integrity

  Scenario: The registry serves the locked version with the locked integrity
    When the person runs "artifacts install"
    Then the command finishes
    And the lock still records the same version and integrity

  Scenario: A mirror serves the locked version with other bytes
    Given the project ".npmrc" points at a mirror that serves 0.1.0 with another integrity
    When the person runs "artifacts install", or "artifacts install --dry-run"
    Then the command stops before it downloads the tarball
    And the error names "@schalkneethling/calavera-skill-project-goal@0.1.0", both integrity values, and the mirror's origin
    And the error never shows the mirror's path, query, or tarball URL
    And the error names the "artifacts update skill-project-goal" command, with "--tag next" for an artifact on next
    And the lock, the installed files, and ".calavera/packages" are unchanged

  Scenario: An update that names another artifact stages this one again
    Given the recipe also selects "skill-code-review"
    And the mirror serves "skill-project-goal" 0.1.0 with another integrity
    When the person runs "artifacts update skill-code-review"
    Then the command stops with the same error for "skill-project-goal"
    And the lock, the installed files, and ".calavera/packages" are unchanged

  Scenario: An update of every artifact keeps this one at its locked version (#1369)
    Given the recipe also selects "skill-code-review", and its latest tag now names 0.2.0
    And the latest tag of "skill-project-goal" still names 0.1.0
    And the mirror serves "skill-project-goal" 0.1.0 with another integrity
    When the person runs "artifacts update --all", or "artifacts update --all --dry-run"
    Then the command stops with the same error for "skill-project-goal" before it downloads any tarball
    And "skill-code-review" is not advanced
    And the lock, the installed files, and ".calavera/packages" are unchanged

  Scenario: An update of every artifact keeps a version that arrives with the locked bytes (#1369)
    Given the recipe also selects "skill-code-review", and its latest tag now names 0.2.0
    And the mirror serves "skill-project-goal" 0.1.0 with the locked integrity
    When the person runs "artifacts update --all"
    Then the command finishes
    And the lock records "skill-code-review" at 0.2.0 and "skill-project-goal" at 0.1.0 with the same integrity

  Scenario: The person updates the artifact on purpose
    Given the mirror serves "skill-project-goal" 0.1.0 with another integrity
    When the person runs "artifacts update skill-project-goal"
    Then the command finishes
    And the lock records the integrity the mirror served
