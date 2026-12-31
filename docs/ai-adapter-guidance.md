# AI Adapter Guidance

Calavera installs AI artifacts into a canonical project layout under
`.agents/`. Vendor tools may need extra configuration before they consume those
files. Keep that adapter step separate from the files Calavera writes. In a
project that Calavera manages, `apply`, `doctor`, `update`, and `clean` can then
keep tracking the files they own. In a project that it does not manage, which is
the default, the files under `.agents/` are yours once `apply` is done, and
Calavera tracks none of them (ADR-0035).

## Canonical Layout

```text
.agents/
  skills/
    <skill-name>/
  hooks/
    <target>/
      <hook-name>.mjs
  agents/
    <target>/
      <agent-name>.md
```

Skills are written directly under `.agents/skills/` because they are intended to
be portable source artifacts. Hooks and agents include a `target` directory
because their runtime shape is usually vendor-specific. Preserved Toolkit hooks
and agents default to `claude-code`.

A skill whose manifest declares wiring is the one exception (ADR-0015). For
`skill-protected-branch-guard`, apply adds the guard's hook groups to the committed
`.claude/settings.json` and a marked block to `.vite-hooks/pre-commit`,
`.vite-hooks/prepare-commit-msg`, and `.vite-hooks/pre-push`. The dry run shows each
group and each line first. Apply keeps every other key, group, and line, replaces only
what it recorded writing, and stops with a conflict when you have edited its part. When a
hook script already holds the guard's line outside a Calavera block, apply adds no block
there, and the line stays yours. It never writes `.claude/settings.local.json`. In a
project that Calavera does not manage, apply removes the marker lines at its end,
and the hook lines and hook groups stay.

In a managed project, when the recipe no longer selects the skill, apply removes the blocks and groups it
recorded, and the dry run lists each removal first. An edited block or group is a
conflict that names the file, and apply writes nothing until you remove or restore
it. `doctor` reports a recorded block or group that is missing or edited, and a
block whose script no longer exists, which makes Git refuse every commit or push.

Otherwise, Calavera does not write `.claude/`, `.codex/`, editor settings, global
agent directories, symlinks, or machine-local configuration. If a tool needs one
of those locations, wire it up explicitly after reviewing the generated files.
Point a symbolic link from the tool's folder to the folder under `.agents/`, not
the other way around: Calavera refuses to install or update artifacts through a
linked `.agents/`, `.codex/`, or `.calavera/` folder, or through a link on the
path to any file it installs.

## Claude Code

The bundled hook scripts are Claude Code hooks. They install to
`.agents/hooks/claude-code/` by default and are paired with source
`settings-fragment.json` files in the Calavera package.

After `apply`, review each fragment before merging it into
`.claude/settings.json`. The checked-in fragments currently point at the default
target paths:

```json
{
  "hooks": {
    "PreToolUse": [
      {
        "matcher": "Bash",
        "hooks": [
          {
            "type": "command",
            "command": "node .agents/hooks/claude-code/block-dangerous-commands.mjs"
          }
        ]
      }
    ]
  }
}
```

If a recipe sets a different hook `target`, update the command path in the
Claude settings you merge. The hook payload and event names are still Claude
Code-specific; changing `target` only changes where Calavera writes the script.

Preserved Toolkit agents install under `.agents/agents/claude-code/` by default
in their original Markdown/frontmatter format. Treat those files as source
material for Claude-style agent workflows rather than as a generic agent schema.

## Codex

Codex supports repository skills under `.agents/skills/`, so Calavera-installed
skills are already in the project-scoped location Codex scans when launched from
the repository. Keep those files checked in when the workflow should travel with
the project. Use a personal skill location only when a skill should apply across
repositories instead of living with this project.

For bundled agent artifacts, set `target` to `codex` when you want Calavera to
write a Codex custom-agent TOML file:

```json
{
  "type": "agent",
  "src": "agents/technical-devils-advocate.md",
  "target": "codex"
}
```

That installs `.codex/agents/technical-devils-advocate.toml`. The adapter carries
over the source name, description, and body instructions as Codex `name`,
`description`, and `developer_instructions`. It omits the Claude-specific source
`model` field because Codex custom agents use Codex model IDs and can inherit the
active model configuration when no model is set.

Hook scripts are also not Codex hooks. The current bundled hooks read Claude
Code hook payloads from stdin and expect Claude Code event names.

## Other Agent Tools

For other tools, treat `.agents/` as the stable handoff boundary:

- Use `.agents/skills/` when the tool can consume skill-style directories or
  when you want project-local source that can be copied into the tool's own
  skill location.
- Use `.agents/hooks/<target>/` only after confirming the hook runtime payload,
  event names, command format, and timeout behavior match the target tool.
- Use `.agents/agents/<target>/` as source material unless the target tool
  explicitly supports the preserved Markdown/frontmatter schema.

Prefer a new `target` value when experimenting with a different tool, for
example `target: "codex"` or `target: "custom-agent-runner"`. That keeps vendor
experiments reviewable without implying Calavera has a working adapter for that
runtime.

## Ownership Rules

Calavera writes AI artifacts under `.agents/`, except for Codex-adapted agent
TOML files under `.codex/agents/`. In a project that Calavera manages, the paths
are tracked in `.calavera/state.json`. In any other project, no record is left
after `apply`, and every file is user-owned. Manual copies, symlinks, merged settings files, and
other vendor runtime directories are user-owned unless a future adapter
explicitly adds managed support for them.

When in doubt in a managed project, re-run `create-project-calavera apply --dry-run` or
`create-project-calavera doctor` to inspect Calavera-owned state before changing
the vendor-specific wiring.
