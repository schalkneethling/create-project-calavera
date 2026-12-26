# Issue #1600 (ADR-0031): `--force`, and `force` in MCP, is the only way apply overwrites what it
# otherwise refuses to overwrite or keeps as the person's, and it overwrites only what the person
# approved. The automated part lives in packages/cli/scripts/force-option.test.mjs and
# packages/cli/scripts/package-script-ownership.test.mjs.

Feature: --force replaces your version with Calavera's, after it shows you both

  Background:
    Given a project with an edited managed file, an unrecorded AI artifact, and its own "knip" script

  Rule: Without --force, apply keeps your version

    Scenario: A refused file names both ways out
      When apply or its dry run runs without --force
      Then it stops, and says how to keep the file and how to replace it

    Scenario: A kept script names the dry run that shows its replacement
      When a dry run without --force plans the scripts
      Then it names the script, both values, and the dry run with --force

  Rule: The dry run with --force shows everything apply would replace

    Scenario: Both versions of every item are shown
      When a dry run with --force runs
      Then "overwrites" lists each file, artifact, and script with your version and Calavera's
      And the apply plan records a digest of each of your versions
      And only the plan and its .gitignore are written

    Scenario: A skill folder lists every file that changes or is deleted, and every link
      Given the skill folder holds a changed file, an added file, and a symbolic link
      When a dry run with --force runs
      Then the list names all three

  Rule: Apply replaces only what the dry run showed

    Scenario Outline: Apply stops before it writes anything
      Given a dry run with --force wrote the plan
      When <change> and apply runs with --force
      Then apply stops, names the item, and writes nothing

      Examples:
        | change                                             |
        | a listed file is edited again                      |
        | a listed file is deleted                           |
        | another file apply would replace appears           |
        | a file is added to a listed skill folder           |
        | a listed script gets another value                 |

    Scenario Outline: The plan and the run must agree on --force
      Given a dry run <planned> --force wrote the plan
      When apply runs <run> --force
      Then apply stops, and names both ways to continue

      Examples:
        | planned | run     |
        | with    | without |
        | without | with    |

    Scenario: An item changes while apply runs
      Given apply has started to write
      When a listed file changes before apply replaces it
      Then apply keeps that file, and names what this run already wrote

  Rule: A dry run leaves no plan that no longer holds

    Scenario: A dry run with nothing to plan deletes an earlier plan
    Scenario: A dry run without --force that stops deletes a plan written with --force
    Scenario: Any other dry run that stops keeps the earlier plan

  Rule: Without a plan, somebody has to agree

    Scenario Outline: How apply --force behaves without a plan
      When apply --force runs <where>
      Then it <result>

      Examples:
        | where                                  | result                                         |
        | in a terminal, and the answer is yes   | replaces the listed items                      |
        | in a terminal, and the answer is no    | changes nothing and exits with code 0          |
        | with --json or without a terminal      | stops and names each item                      |
        | with --yes                             | replaces the items and names each one afterward |
        | as apply_recipe                        | stops and asks for dry_run_apply with force    |

    Scenario: init --apply --force
      When init --apply --force runs
      Then its dry run shows the list, and its own question covers it

  Rule: --force never reaches further than the list

    Scenario: A link that leads outside the project stops the dry run and apply
    Scenario: A folder where a file belongs, or a file where a folder belongs, stops both
    Scenario: A blocked rename keeps both scripts
    Scenario: The artifacts commands still refuse an edited output
    Scenario: The old options and inputs are refused as unknown
    Scenario: --force is refused for a command that applies no recipe

  Rule: An edit made while apply waits or writes is kept, also in a file the list does not name

    Scenario Outline: A shared file is edited while the question waits
      Given apply with --force asks whether to replace .editorconfig
      When the person edits <file> before they answer yes
      Then apply stops before it writes anything and names <file>
      And the edit is still in <file>

      Examples:
        | file            |
        | package.json    |
        | .gitignore      |
        | .env.schema     |
        | .coderabbit.yaml |

    Scenario: A script behind a link that leads outside the project
      Given package.json is a symbolic link to a file outside the project
      And that file holds a knip script of the person's own
      When the dry run, or apply, runs with --force
      Then it stops, and the file outside the project does not change

    Scenario: A refusal without --force in a folder without package.json
      Given an .editorconfig that Calavera has no record of, and no package.json
      When apply runs without --force
      Then it refuses, and creates no package.json
