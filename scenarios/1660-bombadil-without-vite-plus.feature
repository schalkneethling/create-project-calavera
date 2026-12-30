# Issue #1660, ADR-0037 Decisions 2 to 4: Bombadil in a project that Vite+ does not manage, with the
# build and serve commands the recipe records. These scenarios are the manual QA guide. The
# automated part lives in packages/cli/scripts/bombadil-integration.test.mjs, which applies recipes
# to temporary projects, and in packages/cli/scripts/explore-ui-runner.test.mjs, which runs the
# generated runner with stand-ins for the server and Bombadil.

Feature: Bombadil explores an app that Vite+ does not build or serve

  Scenario: The dry run shows the recorded commands and runs none of them
    Given a Next.js project that Vite+ does not manage
    When the person runs "apply --dry-run" with a recipe that selects "bombadil" and records integrationOptions.bombadil.serve
    Then an info finding shows the recorded build and serve commands and the path
    And the dry run does not warn about a missing index.html
    And it lists the project's own package manager command that installs "@antithesishq/bombadil"
    And none of the recorded commands runs
    And nothing in the project changes on disk outside .calavera/tmp

  Scenario: Apply writes a runner that holds the recorded commands
    Given the same project
    When apply runs the recipe
    Then it installs "@antithesishq/bombadil" with the project's package manager
    And scripts/explore-ui.mjs holds the recorded build and serve commands
    And package.json has "test:explore": "node scripts/explore-ui.mjs"
    And none of the recorded commands runs

  Scenario: Without Vite+ and without recorded commands, nothing is written
    Given a project that Vite+ does not manage
    When the dry run or apply runs a recipe that selects "bombadil" and records no commands
    Then Calavera stops before writing anything
    And the message shows an example of integrationOptions.bombadil with "serve"
    And the message does not mention "vp create" or "vp migrate"

  Scenario: A project that Vite+ manages keeps vp build and vp preview
    Given a vp create application
    When apply runs a recipe that selects "bombadil" and records no commands
    Then scripts/explore-ui.mjs is the template, unchanged
    And the runner calls "vp build" and "vp preview"

  Scenario: A project that Vite+ manages uses recorded commands
    Given a vp create application
    When apply runs a recipe that selects "bombadil" and records "serve"
    Then the runner starts the recorded command and does not call "vp"

  Scenario Outline: Validation refuses options the runner could not use
    When a recipe records integrationOptions.bombadil as <options>
    Then validation refuses it and says what to record
    And the published JSON Schema refuses it too

    Examples:
      | options                                         |
      | {}                                              |
      | { "build": ["next", "build"] }                  |
      | { "serve": [] }                                 |
      | { "serve": "next start --port {port}" }         |
      | { "serve": ["next", 3000, "{port}"] }           |
      | { "serve": ["next", "start"] }                  |
      | { "serve": ["serve", "{port}"], "build": [] }   |
      | { "serve": ["serve", "{port}"], "path": "docs" } |
      | { "serve": ["serve", "{port}"], "path": "//x" } |
      | { "serve": ["serve", "{port}"], "port": 3000 }  |

  Scenario: The runner starts the commands without a shell
    Given a recorded command with the argument "a b; $HOME `id` * \"q\""
    When the person runs test:explore
    Then the command receives that argument unchanged

  Scenario: A server that fails stops the run
    Given a recorded "serve" command that exits, or that never answers
    When the person runs test:explore
    Then the runner stops with code 1 and prints the server's output
    And it waits at most 60 seconds for a server that never answers
    And no process it started is left

  Scenario: An error response counts as an answer
    Given a server that answers with status 500
    When the person runs test:explore
    Then the runner starts Bombadil, which reports the status

  Scenario: No process is left
    Given a run in a real Next.js project
    When the run reaches its time limit, finds an error, or receives Ctrl+C or SIGTERM
    Then it exits with 0, 2, 130, or 143
    And neither the server, Bombadil, nor Bombadil's Chrome is still running

  Scenario: The Calavera skill proposes commands
    Given a project that Vite+ does not manage
    When the user asks an agent for Bombadil
    Then the agent proposes build and serve commands from the project's own scripts
    And it records them only after the user confirms them
