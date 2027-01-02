# AI Module Contract

This document records the phase-one contract for merging
`schalkneethling/claude-toolkit` into Calavera.

## Ownership

Calavera owns the bundled AI artifact catalog after the merge. The standalone
`claude-toolkit` package remains only as a historical/deprecation path once a
Calavera release can replace its core behavior.

## Recipe Key

The recipe key is `ai`.

Calavera's primary recipe shape is a direct list of AI artifact items:

```json
{
  "ai": [
    { "type": "skill", "src": "skills/frontend-engineering" },
    {
      "type": "hook",
      "src": "hooks/block-dangerous-commands",
      "target": "claude-code"
    }
  ]
}
```

This matters because Calavera composes AI configuration dynamically through the
CLI, Web UI, and future WebMCP surfaces. Unlike Toolkit, users are not choosing
from a static root `config.json` collection. The recipe's `ai` key is the
complete AI artifact selection. Hook and agent items may set `target` to choose
their `.agents/` target directory. When omitted, Calavera defaults preserved
Toolkit hook and agent items to `claude-code`.

## Bundled Catalog

The Toolkit assets are maintained as independently versioned packages under `packages/artifacts/`:

- `packages/artifacts/skill-*/payload/`
- `packages/artifacts/hook-*/payload/`
- `packages/artifacts/agent-*/payload/`

Toolkit's static root `config.json` collections are not carried forward as
default Calavera presets. Users and configuration surfaces choose the exact
skills, hooks, and agents to include.

Phase one preserves Toolkit artifact contents. Renames, content edits, and
vendor-neutral rewrites are follow-up work.

## Output Layout

Calavera writes canonical AI artifacts to `.agents/`:

```text
.agents/
  skills/
  hooks/
    <target>/
  agents/
    <target>/
```

Skills are vendor-neutral and install directly under `.agents/skills/`.
Toolkit's current hooks are Claude Code-specific, so they default to the
`claude-code` target directory. Toolkit's current agent files are preserved in
their original Markdown/frontmatter format by default. When an agent item sets
`target` to `codex`, Calavera adapts the source Markdown into a Codex
custom-agent TOML file under `.codex/agents/`.

Vendor-specific consumption guidance lives in
[`docs/ai-adapter-guidance.md`](ai-adapter-guidance.md). That guidance is about
using the canonical `.agents/` output with specific tools; it does not expand
Calavera ownership to vendor runtime directories or settings files.

## Source Resolution

Legacy AI item `src` values resolve through the shared artifact catalog and must exactly match one of these maintained path shapes:

- `skill`: `skills/<name>`
- `hook`: `hooks/<name>`
- `agent`: `agents/<name>.md`

A legacy item cannot record inputs. `apply`, `update`, their dry runs, and the MCP `dry_run_apply` and `apply_recipe` tools refuse, before writing anything, a legacy item that selects an artifact that declares wiring or inputs. In a managed project, the error names `artifacts migrate`, which rewrites each legacy item as an ID item. That command stops in any other project, so there the error prints the ID item to put in its place.

## Managed State And Write Safety

This section describes a project that Calavera manages. In a project that it does
not manage, which is the default, `apply` uses the same checks while it runs and
then removes `.calavera/`, so no record is left, the installed files are the
user's, and `clean` removes none of them (ADR-0035).

Calavera's managed state lives in `.calavera/state.json`. Generated files are
tracked under `managedFiles` with their destination path and content hash. AI
artifacts use the same safety model and are tracked under `aiArtifacts`, with
the artifact type, name, recipe source, target, destination path, and source
hash. The lines apply writes in each integration's `.gitignore` block are
tracked under `gitignoreBlocks`, so a later apply can tell its own block from
one the user edited (ADR-0016). A line that `.gitignore` already holds outside
Calavera's blocks is not written again and not recorded (ADR-0033, Decision 6).

The source hashing follows Toolkit's current behavior:

- hooks hash `hook.mjs`
- skills hash every file in the skill directory
- agents hash the Markdown source file

For both generated files and AI artifacts, Calavera refuses to overwrite an
existing destination when that destination is not recorded as Calavera-managed,
or when the installed content no longer matches the recorded state hash. `clean`
uses the same hashes and skips stale managed items that have local edits. The hash of a skill
covers only its files, so `clean` also looks for symbolic links and empty folders that the
person added to a stale skill. It skips a skill that holds one, names each in the `reason`, and
reports it as `local-edits`. Apply keeps
the record of an artifact the recipe no longer selects, so `clean` can remove its
unedited output later. The base Calavera skill in `.agents/skills/calavera` is the
exception: it is never stale, whether `--init` or a recipe installed it, so
`clean` keeps it and only `eject` removes it. Before `clean` deletes a skill, it removes the hook blocks
and settings groups that skill's wiring added, but only text that matches the
record; an edited block or group stops `clean` with a conflict.

`clean` also keeps an unedited artifact that a hook script, `.claude/settings.json`,
or `.claude/settings.local.json` still mentions, or that a hook it cannot follow or
read may run. Each item `clean` keeps is a `skip` change whose `reason` says why and
what to do, and whose `skipReasons` lists the reasons as codes: `local-edits`,
`legacy-state`, `still-mentioned`, `unfollowable-link`, and `unreadable`. The
summary message names the kept items for each reason, with the action.

## Post-Install Pointers

`apply` returns post-install pointers in both human-readable output and JSON
output. This is a general Calavera mechanism for concise follow-up guidance;
AI artifacts can contribute pointers such as:

- installed skills being available under `.agents/skills/`
- Claude Code hook settings fragments needing manual review

## Documentation Rule

Implementation and documentation move together. Each AI module behavior change
should update the relevant README, migration, contract, or schema documentation
in the same PR whenever practical. Issue #145 remains the final documentation
sweep, not the only documentation step.

## Bundled Skill Interface Metadata

Every bundled skill directory must include `agents/openai.yaml`. Keep its
`interface.display_name`, `interface.short_description`, and
`interface.default_prompt` synchronized with the skill; generate or regenerate
the file with the skill-creation tooling when a skill is added or materially
revised. Repository tests enforce this contract.
