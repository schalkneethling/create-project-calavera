# ADR-0034: The Agent Guidance Lives in `CALAVERA.md`, and `AGENTS.md` Only Points to It

- **Status:** Accepted (2026-12-24, Schalk Neethling, on #1603)
- **Date:** 2026-12-23
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1603
- **Code references:** Code is cited by file and symbol, not by line number.
- **Decides:** the specific change for item 5 of [ADR-0030](./0030-a-project-is-managed-by-calavera-or-not.md), Decision 10, which sets the direction in its Decision 7. The bootstrap writes `CALAVERA.md` and one marked reference to it in `AGENTS.md`. The whole-file `AGENTS.md`, `AGENTS.calavera.md`, the "Append guidance" or "Fallback only" prompt, and `--agents-md <mode>` are removed. This ADR settles the wording of the reference, what happens to guidance that earlier releases wrote, the record `eject` reads, the changeset bump, and the release note. ADR-0030 is not restated here.

## Context

The bootstrap (`--init`, which `--new` also runs) wrote the guidance in one of three shapes: a whole `AGENTS.md`, a marked section in an existing one, or `AGENTS.calavera.md` beside it. A whole-file `AGENTS.md` has no end marker, so once the person adds a line, nothing separates their text from Calavera's.

## Decision

### 1. The reference

The section the bootstrap writes into `AGENTS.md` is:

```md
<!-- calavera-agent-bootstrap:start -->

When you work with Calavera, read this file: @CALAVERA.md

<!-- calavera-agent-bootstrap:end -->
```

No punctuation follows the path. ADR-0030 sketches the sentence with a closing period, but the import pattern in Claude Code 2.1.355 takes every character after `@` up to the next white space, so a period would become part of the file name. The colon form reads as complete without one. The pattern was read from the installed program; no session was run to see the file imported.

`CALAVERA.md` holds the text that releases up to now wrote as a whole `AGENTS.md`, with `<!-- calavera-agent-bootstrap -->` on its first line.

### 2. What one bootstrap run does

`CALAVERA.md` is written when it is absent, replaced when it holds a text a Calavera release wrote, and otherwise left and reported. No prompt or option overwrites it: the person removes or renames the file and runs the command again.

| `AGENTS.md` before the run                                 | What the run does                                                                         |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| Absent                                                     | Creates it with only the section                                                          |
| No section markers, and not a whole file as written        | Appends the section; every byte already there stays                                       |
| A whole file that a release wrote, unedited                | Replaces it with the section, once `CALAVERA.md` holds the guidance                       |
| A section that a release wrote, unedited                   | Replaces that section, once `CALAVERA.md` holds the guidance; every byte outside it stays |
| A section that was edited                                  | Leaves the file and reports it                                                            |
| Broken or changed section markers                          | Leaves the file and reports what to fix                                                   |
| Not UTF-8 text                                             | Leaves the file and reports it, because rewriting it would replace bytes                  |
| The same file as `CALAVERA.md`, by a symbolic or hard link | Stops before writing anything                                                             |
| Links to a file outside the project                        | Writes nothing through it; a run that would have to write it stops, as under #1239        |

The guidance moves (ADR-0030, Decision 7), so it needs a destination. While `CALAVERA.md` does not hold the current guidance, because it is the person's own or was edited, an unedited whole file or section stays as it is and the run reports it.

The section is appended after one blank line. A file without a final line break gets the section on the next line, with no blank line and no line break after it, so `eject` can tell, and give back the file byte for byte.

An edited whole-file `AGENTS.md`, or guidance merged by hand from `AGENTS.calavera.md`, holds the marker and no section markers. It gets the section like any other `AGENTS.md`, and every run says that the earlier guidance is still in the file until the person removes it.

An `AGENTS.calavera.md` that holds a release's text is removed once `CALAVERA.md` is written, and `--dry-run` lists the removal. The run asks nothing, because every byte of the file is Calavera's own and the text moves to `CALAVERA.md`. It stays, and is reported, when it was edited, when it is a symbolic link, when `CALAVERA.md` does not hold the current guidance, or when `AGENTS.md`, `CALAVERA.md`, `CLAUDE.md`, or `.claude/CLAUDE.md` links to it or names it, or one of those four files cannot be read. Other files that point to it are not searched.

The earlier sections join the release table in `packages/cli/src/utils/earlier-guidance.js` as a third kind, `section`. As for the other kinds, only an exact match counts, apart from Windows line endings. Releases also ran the guidance through the project's formatter, whose output the table cannot know, so the bootstrap and `eject` also accept today's guidance, as a section or as a whole file, in the shape the project's formatter gives it. Text that a formatter changed in an older release, with other words, counts as edited.

### 3. The record of an `AGENTS.md` Calavera created

`eject` removes `AGENTS.md` only when Calavera created it and only blank lines remain (ADR-0030, Decision 7). The bootstrap records this as `createdAgentsFile: true` in `.calavera/state.json` when it creates the file or replaces an unedited whole file, and drops the record when it appends the section to a file that was already there. It writes the state right after the guidance, so a later step that fails does not lose the record.

A bootstrap whose recipe leaves the base skill out writes no state (ADR-0026, Decision 5), and this ADR does not change that, so such a run records nothing and leaves an earlier record as it is. In a project that never had a state, `eject` leaves an empty `AGENTS.md`, and the person deletes it. In a project that has the record, where the person replaced `AGENTS.md` with a blank file of their own, `eject` deletes that blank file.

### 4. `eject`

`eject` lists `CALAVERA.md` as it lists the other files only Calavera writes: removed when unedited, and listed as edited and removed after approval otherwise. It removes the section when it is the current one or an earlier release's unedited one, which it used to keep, and keeps and reports an edited one. ADR-0030, Decision 10, item 4 changes the rules for edited items; this item does not. `eject` still removes an unedited whole-file `AGENTS.md` and `AGENTS.calavera.md` that no bootstrap has moved. It keeps and reports a section in a file that is not UTF-8 text.

### 5. Removed

The whole-file `AGENTS.md`, `AGENTS.calavera.md`, the guidance prompt, the "merge the fallback guidance" note, and `--agents-md <mode>`. A command line that passes `--agents-md` stops with the unknown-option error before anything is written. No alias or deprecation period remains.

### 6. Changeset and release note

The bump is major, because a command line with `--agents-md` stops now. The release note:

> Calavera writes its agent guidance into `CALAVERA.md` and adds one marked section to `AGENTS.md` that points to it. `--agents-md`, the question it answered, and `AGENTS.calavera.md` are gone; remove `--agents-md` from scripts. Run `--init` again to move unedited guidance from an earlier release. Edited guidance stays where it is.

## Safety properties (C8)

- **Local edits are preserved.** The bootstrap never changes a byte of `AGENTS.md` outside a text a release wrote, and never overwrites an edited `CALAVERA.md`, section, or `AGENTS.calavera.md`.
- **Only the CLI writes into projects**, and no write goes through a link that leads outside the project.

ADR-0030, "The tests that change", names no C8 test for this item. Four tests of the removed shapes also asserted what happens to a person's file, so they changed, and they are listed for the owner to confirm:

- `check-config-schema.test.mjs`, the bootstrap with an existing `AGENTS.md`: asserted the unchanged file, and now asserts the same bytes followed by the section.
- `agent-bootstrap.test.mjs`, scripted handling of an existing `AGENTS.md`: the same change.
- `earlier-guidance.test.mjs`, edited whole files: asserted a skip, and now asserts that every byte stays and the section follows.
- `eject-guidance.test.mjs`, "an edited or older section is kept": an edited section is still kept; an unedited section of an earlier release is now removed.

## Litmus test

Vite+ has no equivalent, because this is Calavera's own lifecycle.

## Consequences

- A project whose `AGENTS.md` links to guidance outside it, such as a monorepo member that shares the root file, could run the bootstrap without `--agents-md append`, because the guidance went to `AGENTS.calavera.md`. It can now run it only when the linked file already holds the section, so the person bootstraps the root first or adds the section there.
- A project with an edited section from an earlier release keeps it and gets no reference until the person removes that section, although `CALAVERA.md` is written. Earlier releases replaced an edited section.
- Claude Code reads the reference only where it reads `AGENTS.md` (ADR-0030, Decision 7).

## Alternatives considered

**Keep the period after `@CALAVERA.md`.** Not chosen (Decision 1).

**Leave an edited whole-file `AGENTS.md` without a reference.** Not chosen. It would leave `CALAVERA.md` with nothing pointing to it, and appending the section changes no line of the person's.

**Ask before removing an unedited `AGENTS.calavera.md`.** Not chosen. Issue #1603 asks for no question about guidance, and the removal is one half of a move that loses no content.

**Write the state only to record `createdAgentsFile`.** Not chosen. ADR-0026, Decision 5 keeps a bootstrap that installs no skill from writing the state, because a state without a recipe or a base skill reads as `incomplete`.
