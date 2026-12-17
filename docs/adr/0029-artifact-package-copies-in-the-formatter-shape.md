# ADR-0029: Artifact Package Copies Are Written in the Shape the Project's Formatter Produces

- **Status:** Accepted (2026-12-17, Schalk Neethling, on #1356)
- **Date:** 2026-12-16
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1356; extended by https://github.com/schalkneethling/create-project-calavera/issues/1413
- **Code references:** Line numbers refer to `main` at commit e639fce.
- **Decides:** what a package copy under `.calavera/packages/<id>/<version>/` is. In a project that Vite+ manages, Calavera writes each file of a copy as the project's `vp fmt` prints it for that path, and the lock's `payloadHash` is the hash of the payload as written. The registry comparison stays on the tarball's integrity. These three points are the owner's decision of 2026-12-16. This ADR derives the rest from them and from the code: a rebuilt copy whose formatted payload hash differs from the lock is written and its new hash recorded, instead of stopping with "Locked payload hash mismatch", because the integrity already covers every byte of the tarball; Calavera formats a file type only when it can check the formatter's output for that type; a copy that is not in the formatter's shape is rewritten on the next apply that finds the formatter's inputs or the copy changed; and the apply plan (ADR-0024) records a hash of each whole copy the dry run computed. A project that Vite+ does not manage keeps byte-exact copies and the hashes it has today. Calavera's entry in `.mcp.json` is written in the formatter's shape when formatting the edited file changes nothing outside that entry, and #1413 applies the rule to every other file Calavera vendors in a Vite+ project. Calavera still never edits `vite.config.ts`. Two tests change how they reach their outcome, and the owner approves both before #1356 starts (see "Owner decisions").

## Context

#1356 found that in `schalkneethling/rangegroup`, a Vite+ project, the first `vp check` after `apply` failed its format step on 12 files that Calavera wrote: the `package.json` of each of 11 package copies, which ends without a newline, and `.mcp.json`. The generated `quality` script starts with `vp check`, so the project failed its own check. #1413 found the same in decision-machines-3000 and proposed a dry-run note and a `doctor` check for a Vite+ configuration that does not ignore the vendored folders. Three of the owner's projects (rangegroup, canimcp-probe, and jev-3000) now carry the workaround: `.calavera/**` and `.agents/**` in `fmt.ignorePatterns`.

The apply summary tells the person to commit `.calavera/packages/` (`packages/cli/src/artifact-lifecycle.js:111`). The `staged` hook that `vp create` writes runs `vp check --fix` on every staged file. A byte-exact copy therefore either fails `vp check` or gets rewritten by the hook on its first commit.

The owner chose to write the copies in the formatter's shape rather than keep them byte-exact and ask the project to ignore them. The kickoff (#1546) requires an ADR before code that changes what a managed file is, so this ADR records the rule and checks its consequences against the code before #1356's implementation starts.

In this ADR, Oxfmt is the formatter that `vp fmt` and `vp check` run, and C8 is the set of safety properties in the evolution brief (`docs/evolution-brief.md`) that AGENTS.md lists.

## Evidence

The evidence comes from the code at e639fce, from the copies and artifact caches in the owner's projects, and from runs of `vp` 1.8.0 (vite-plus 1.8.0) on 2026-12-16.

### The missing newline comes from `pnpm pack`, not from how Calavera writes the copies

Calavera writes a copy with `pacote.extract` (`packages/artifact-core/src/registry.js:135`), which writes each file of the tarball as it is. In canimcp-probe, the `package.json` in each of the 13 tarballs in `.calavera/cache/npm` ends with `}` and no newline, and each copy equals its tarball's file byte for byte. Every `package.json` under `packages/artifacts/` in this repository ends with a newline.

The publish workflow packs the artifacts with `pnpm --filter "./packages/artifacts/*" --recursive pack` (`.github/workflows/publish.yml`, the "Pack package" step) and publishes those tarballs with `npm publish <tarball>`. Packing `agent-technical-devils-advocate` locally shows the difference: `pnpm pack` (pnpm 11.28.10) writes a `package.json` without the final newline, and `npm pack` (npm 11.21.3) keeps it. pnpm rewrites the manifest when it packs, and the published tarballs carry that rewrite.

Some copies in other projects do end with a newline, for the same versions. Those projects ran the staged hook, which added it.

### What the formatter changes in a copy

canimcp-probe holds 13 copies with 96 files. With Oxfmt's default settings, `vp fmt --check .calavera/packages` on those copies, run in a scratch folder without an ignore pattern, visited 83 files and reported only the 13 `package.json` files. The 13 `LICENSE` files have no extension, so the formatter does not visit them. The payloads already pass, because this repository formats them with Oxfmt's default settings.

With `fmt: { semi: false, singleQuote: true }` in `vite.config.ts`, the same run reported 49 files, including `SKILL.md`, `agents/openai.yaml`, and `scripts/*.mjs` inside payloads. A project whose settings differ from this repository's reformats payload files, not only `package.json`.

`vp fmt --stdin-filepath=<path>`, which Calavera's formatter runs (`packages/cli/src/utils/project-formatter.js:108`), prints the text unchanged for a path that `fmt.ignorePatterns` covers. For a type Oxfmt does not format, such as `.sh`, it exits with code 1 and "Unsupported file type for stdin-filepath". One run takes about half a second, because it loads `vite.config.ts`. One `vp fmt --check` run over all 83 files took 0.17 seconds, but it reads files at their paths, so it can check only files that already exist where the settings for that path apply.

The formatter returns what `vp fmt` prints, unchecked (`project-formatter.js:131`). Anything `vite.config.ts` prints while it loads arrives in the same output. Calavera checks for such output only in the two types it formats today: JSON, which must parse and keep its values (`packages/cli/src/utils/json-rewrite.js`), and Markdown, which it brackets with a first line and an end marker (`generated-text.js:52-100`, #1272). Payloads also hold YAML, JavaScript, TypeScript, and CSS files, for which no such check exists.

### What the lock's `payloadHash` covers

`hashArtifactPayload` hashes the payload only: the payload file of an agent, or every file name and file in the payload folder of a skill or hook (`packages/artifact-core/src/registry.js:386-400`). The copy's `package.json`, `calavera-artifact.json`, and `LICENSE` are outside it. The integrity, which the lock also records, is the registry's `sha512` of the whole tarball (`registry.js:74`).

So the 11 `package.json` files that #1356 lists are covered by no hash. When the staged hook adds the newline, Calavera notices nothing. The rebuild loop described below happens only for payload files.

### How apply uses the hash today

`lockedArtifactSources` (`artifact-lifecycle.js:805-874`) walks the recipe's selections. It treats a local payload as valid when its hash equals the lock's `payloadHash` (`artifact-lifecycle.js:849-851`), and reads the artifact outputs from it. Otherwise it rebuilds the package from the artifact cache, offline, into a temporary folder, and `restore` later removes the copy and copies the rebuilt one into its place (`artifact-lifecycle.js:816-822`). This happens outside an artifact transaction (#1209), and it never writes the lock.

`rebuildLockedPackage` (`artifact-lifecycle.js:1022-1061`) makes three checks:

1. The resolved integrity must equal the lock's (#1364).
2. `pacote.extract` receives that integrity (`registry.js:143`), and pacote reads the tarball from the cache by that digest and through an integrity stream, which fails with `EINTEGRITY` when the bytes differ (`pacote/lib/fetcher.js:193-221`).
3. The extracted payload's hash must equal the lock's `payloadHash`, or it stops with "Locked payload hash mismatch" (`artifact-lifecycle.js:1050-1052`).

Check 3 therefore repeats, for the payload, what check 2 already proves for the whole tarball. An install records `extracted.payloadHash`, the hash of the tarball's payload bytes (`artifact-lifecycle.js:2051`).

Two other places read through this path. The staging-leftover check (`packages/cli/src/staging-leftovers.js:166-200`) rebuilds the locked package with `rebuildLockedPackage` and removes a leftover `.calavera/.staging/<id>` folder only when it equals the rebuilt package byte for byte; when the rebuild throws, it keeps the folder. `eject` calls a copy "unedited" only when its payload hash equals the lock's (`packages/cli/src/eject.js:1643-1650`).

In a project whose formatter settings differ from this repository's, the current code produces a loop. The hook reformats a payload file, the payload no longer matches the lock, the next apply rebuilds the copy from the cache with the tarball's bytes, and `vp check` fails on it again.

### `.mcp.json` today

#1221 is implemented by `editedProjectJsonText` (`packages/cli/src/utils/mcp-config.js:108-115`). When the harness file already passes the formatter, Calavera formats the whole edited file. When it does not, Calavera edits only its entry and leaves every other byte, and the entry is not formatted either. That second branch is why rangegroup's `.mcp.json`, which a 5.0.0 release wrote, stayed out of shape after 7.0.0's `--init`: only Calavera's entry, with its `args` array one item per line, was out of the formatter's shape. The C8 test "a .mcp.json the formatter would change keeps the person's bytes, with only the entry edited" (`packages/cli/scripts/mcp-config-formatting.test.mjs:99`) asserts the second branch for a file with 4-space indentation and CRLF line endings: the entry follows the person's layout.

### Without Vite+

`loadProjectFormatter` returns a formatter that gives every text back unchanged when the project's Vite+ status is not `managed` (`project-formatter.js:49-52` and `:70`).

## Decision

### 1. The rule

In a project that Vite+ manages, every file Calavera writes into `.calavera/packages/<id>/<version>/` is written as `vp fmt --stdin-filepath=<that path>` prints it. Formatting happens in memory, in the dry run as well as in apply, as Calavera already formats the state, the lock, and the recipe (#669, #838). The rule covers `package.json`, `calavera-artifact.json`, and the payload. A file the formatter does not visit stays byte-exact: a file without an extension, a type Oxfmt does not format, and a path the project's `fmt.ignorePatterns` covers. So a project that keeps `.calavera/**` in its ignore patterns keeps byte-exact copies, and its lock does not change.

The implementation decides how it finds the files the formatter visits, and it must tell a type Oxfmt does not format apart from a formatter that fails, because both exit with code 1 from `--stdin-filepath`. A formatter failure stops apply with the remedy that formatter failures carry today.

Calavera formats a file type only when it can check, for that type, that the output holds the formatted file and nothing that `vite.config.ts` printed. Otherwise a printed line would land in the copy, and Decision 4 would record it in the lock as a formatter change. JSON and Markdown have that check today (Evidence). #1356 adds one for each other type the payloads hold (YAML, JavaScript, TypeScript, and CSS), for example the first-line and end-marker bracket that Markdown uses, written in that type's comment syntax. A type without a check stays byte-exact, and the dry run names each such file as one that `vp check` may report.

### 2. The payload hash

The lock's `payloadHash` is the hash of the payload as Calavera wrote it into this project: after formatting in a Vite+ project, and the tarball's bytes otherwise. Its scope does not change: it covers the payload only, and the lock's schema (`packages/cli/schemas/artifacts-lock.schema.json`) does not change. Widening the hash to the whole copy is not part of this decision.

### 3. The registry comparison stays on the integrity

Before a copy is written, its tarball's integrity must equal the lock's, as `rebuildLockedPackage`, `assertLockedIntegrity`, and the apply plan's integrity check (ADR-0024) require today, and pacote must verify the bytes against it. Nothing compares a formatted copy with the registry's bytes.

### 4. A rebuilt copy whose formatted hash differs from the lock is recorded, not refused

`rebuildLockedPackage` keeps returning the tarball's bytes, unformatted, and drops check 3. Its caller formats the rebuilt copy. Checks 1 and 2 still guarantee that the rebuilt bytes are the locked tarball's, so when the formatted payload hash differs from the lock's, something other than the package changed. That can be the formatter's settings, the Oxfmt version, the first apply after this release, a lock copied from another project, a merge that kept one side's hash, or the project adopting or leaving Vite+. In each case the caller writes the formatted copy and records its hash in the lock. "Locked payload hash mismatch" is removed, and so is the comment above the integrity check that says the payload hash "catches a changed payload" (`artifact-lifecycle.js:1037-1039`), which is no longer true.

The dry run reports each copy it would rewrite and each lock change, and the apply summary reports every payload hash apply records, with the one it replaced. The rewritten copies and the lock change commit together, so an interruption leaves either the old copy with the old hash or the new copy with the new hash. Today `restore` replaces copies outside an artifact transaction and never writes the lock, so this is the main piece of new work in #1356.

### 5. A copy not in the formatter's shape is rewritten on the next apply

In a Vite+ project, Calavera records in `.calavera/state.json` a fingerprint of the formatter's inputs: the hashes of `vite.config.ts` and of `.editorconfig`, and the installed vite-plus version. Beside it, the state records a hash of each whole copy as Calavera last wrote it, computed as the plan's hash is (Decision 6). An apply, and its dry run, check the copy of each artifact the recipe selects as follows:

1. When the fingerprint and every whole-copy hash are unchanged, nothing can have moved a copy out of the formatter's shape, so the check is skipped.
2. Otherwise, one `vp fmt --check` run over the existing copies at their real paths lists the files that are out of shape. Only those files go through `vp fmt --stdin-filepath` and the output check of Decision 1.

A copy with a file out of shape is rewritten as Decision 4 describes. This check needs only the local copies and the formatter, not the cache. A payload that does not match its lock is a different case. It is rebuilt from the cache first, as today, and every file of the rebuilt copy goes through the stdin run, because the rebuilt copy is not yet at its real path.

The fingerprint catches the inputs it names. It does not catch a setting that `vite.config.ts` reads from somewhere else, such as an environment variable or an imported file. Such a change reaches the copies when the person reformats them, through Decision 4, or when one of the named inputs changes.

### 6. The apply plan records a hash of each whole copy

A dry run in a Vite+ project now decides bytes that depend on `vite.config.ts`, `.editorconfig`, and the installed vite-plus. Any of them can change between the dry run and apply. So the apply plan (ADR-0024, Decision 1) also records, for each copy the dry run would write or rewrite, a hash of the whole copy it computed: every file name and file, including `package.json` and `calavera-artifact.json`, not only the payload. Apply stops and asks for a new dry run when its own hash for a copy differs, as it does today when the recipe or the lock changed. The field belongs to the plan's schema, not the lock's. `init --apply` passes its approval in memory instead of through a plan (ADR-0024, Decision 2), and that approval carries the same hashes. #1356 adds a dated note to ADR-0024 for this field.

### 7. `.mcp.json`

When `--init` edits Calavera's entry in a Vite+ project, it formats the whole edited file and compares the result with the edited text. When every changed byte lies inside Calavera's entry, it writes the formatted text. Otherwise it keeps today's behavior: the person's bytes stay, and only the entry is edited. This changes the second branch of `editedProjectJsonText`, which today never formats. It fixes rangegroup, where only the entry was out of shape, and it leaves the C8 test "a .mcp.json the formatter would change keeps the person's bytes, with only the entry edited" unchanged, because in that test the formatter would also change the person's lines. A file in that second case can still fail `vp check`, as it does today; #1221 accepted that, because the alternative rewrites the person's lines.

### 8. The other vendored files

#1413 applies the rule of Decision 1 to every other file Calavera vendors in a Vite+ project, such as the artifact outputs under `.agents/`. That includes the outputs Calavera generates instead of copying, such as the TOML file of a Codex agent (`packages/cli/src/ai/artifacts.js:493`). Until #1413 lands, the outputs Calavera copies from a payload hold the formatted copy's bytes. The dry-run note and the `doctor` check that #1413 proposed are dropped, because no ignore pattern is needed once the files pass the formatter. Calavera never edits `vite.config.ts`.

### 9. The tests that change

Two tests change how they reach their outcome. Both need the owner's approval before #1356 changes them (see "Owner decisions"), and each names this ADR.

**The rebuild refusal.** In `packages/cli/scripts/vp-project-flow.test.mjs`, "vp create library: Given a registry stand-in that serves a payload whose hash differs from the lock, when apply runs, then it refuses and writes nothing" replaces the hash that `registry.extract` returns, and expects "Locked payload hash mismatch". After Decision 4, Calavera no longer reads that hash, and the message no longer exists. The property the test guards, that changed bytes under a matching integrity are refused and nothing is written, now rests on pacote's check. The test therefore changes the content of the tarball in the project's artifact cache while keeping the integrity the cache records, runs the real pacote, and asserts that apply stops with `EINTEGRITY` and writes nothing. It still fails if the integrity verification is removed. This is a different test from "refuses to rebuild a locked package that the cache serves with other bytes than the lock records (#1364)" in `approved-artifact-integrity.test.mjs`, which changes the integrity itself.

> **Note (2026-12-17, #1561):** As #1356 implemented this test, pacote 22 reported `ENOTCACHED`, not `EINTEGRITY`: it removed the cached content that failed the integrity and then tried an offline download. The owner accepted that on #1356, and the test asserted `ENOTCACHED` with `.calavera/cache/` left out of its snapshot. #1561 makes the offline extraction in artifact-core read the cached content against the integrity before pacote runs, so apply stops with `EINTEGRITY` and keeps the cache as it was. The test now asserts `EINTEGRITY`, and its snapshot covers the whole project, the cache included (owner approval on #1561). The test does not fail when pacote's `integrity` option is removed, because cacache checks the content against the digest its index records; the artifact-core tests in `packages/artifact-core/test/registry.test.mjs` guard that option.

**The staging leftover.** In `packages/cli/scripts/staging-leftovers.test.mjs`, "apply keeps an old staging folder when the package it rebuilds does not match the lock's payload hash" edits the lock's `payloadHash` so that the rebuild throws, and expects the folder to be kept. After Decision 4, the rebuild does not read `payloadHash`, so the folder, which equals the locked package byte for byte, is removed. The proof that the folder is Calavera's becomes its byte-for-byte equality with a package whose bytes pacote verified against the lock's integrity. A leftover that differs anywhere is still kept, and a leftover from an earlier release, which holds the tarball's bytes, still matches, because `rebuildLockedPackage` keeps returning them. The test changes to assert removal in that case.

These assertions stay true without a change, but only because their fixtures are not Vite+ projects, so the formatter returns every text unchanged:

- `artifact-auto-install.test.mjs:207-211`, where `inProject` writes a `package.json` without vite-plus.
- `release-integration.test.mjs:113-137`, whose fixture writes no manifest.

No other test that names C8 asserts the bytes of a copy or the lock's `payloadHash`, and the `.mcp.json` test in `mcp-config-formatting.test.mjs` keeps its assertion (Decision 7). Some tests use a registry stand-in whose `extract` returns a made-up `payloadHash`, such as "artifact install locks exact versions and targeted update preserves other artifacts" in `check-config-schema.test.mjs`. Once Calavera hashes the payload it writes instead of taking the hash from `extract`, the lock values those tests expect change. These are changes to stand-ins, not to what a safety test asserts, and #1356 lists each one.

#1356 adds the tests its acceptance criteria name. In a Vite+ fixture, `vp check` passes on every file under `.calavera/` and on `.mcp.json` after `--init` and `apply`, and a commit through `vp check --fix` leaves every copy unchanged. It also adds a release-integration case in a Vite+ fixture with settings other than Oxfmt's defaults, which runs the real CLI, and one test for each case in Decisions 1, 4, 5, 6, and 7, including a formatter that prints a line from `vite.config.ts` while formatting a YAML or JavaScript payload file, a project that ignores `.calavera/**` and a project without Vite+.

## How C8 holds

- **Only the CLI writes into projects.** The CLI and its MCP server write the copies and the lock, as they do today.
- **`dry_run_apply` is the approval boundary.** The dry run formats the copies as apply will, lists each rewrite and each lock change, and records a hash of each whole copy in the plan, so apply cannot write bytes the dry run did not compute (Decisions 4 and 6). One case has no dry run behind it. ADR-0024 lets apply run without a plan, as after `clean`. When a merge or a hand edit has changed a lock's `payloadHash`, apply stops today; after this ADR, an apply without a plan rewrites that hash without any dry run showing it. The integrity still decides which package bytes are written, so only the recorded hash changes, and the apply summary names it (Decision 4).
- **Local edits are preserved.** A package copy is Calavera's own file, which it rebuilds today when its payload changes, so this rule does not take a file from the person. A person who wants a copy to stay byte-exact adds its path to `fmt.ignorePatterns`.
- **Artifacts are not written to `package.json`.** Unchanged.
- **Conflicts surface as a hard stop or a migration decision.** Package bytes that differ from the lock still stop apply before anything is written, through the integrity check and pacote's verification. A dry run whose payload hashes no longer hold stops apply too (Decision 6).

## Litmus test

Vite+ owns formatting, and this decision defers to it: Calavera runs the project's own `vp fmt` and writes what it prints, instead of keeping its own idea of a file's shape. Calavera fights nothing that Vite+ does.

## Consequences

**The one-time rewrite.** In a Vite+ project that does not ignore `.calavera/**`, the first apply after this release rewrites the copies once, through Decision 5. Their payloads still match the lock, so the rebuild path would not touch them, and their `package.json` files are outside the hash. With Oxfmt's default settings, the rewrite adds the final newline to each `package.json`. With other settings, it also rewrites payload files and records their new hashes in the lock, and the outputs copied from those payloads change too, with their hashes in `.calavera/state.json`. The dry run lists every rewrite, and the changeset says so. The rewrite needs no cache, so a fresh clone without `.calavera/cache/` gets it too.

**When the formatter's settings change later.** A change to the `fmt` settings, to `.editorconfig`, or to the Oxfmt version that vite-plus brings can leave copies out of shape. `vp check` then reports them until the next apply rewrites them (Decision 5). If the staged hook or the person reformats them first, the payload no longer matches the lock, and the next apply rebuilds the copy from the cache, formats it into the same bytes the person has, and records the new hash (Decision 4). That rebuild needs the artifact cache, which is not committed. Without it, apply stops, as it does today for a changed copy, so a fresh clone or a CI run that meets a copy reformatted outside Calavera stops until someone runs apply where the cache exists, or runs `artifacts install`. Until then, `eject` calls such a copy "edited" and keeps it.

**In a project without Vite+.** Nothing changes. Copies stay byte-exact, the recorded hashes equal the ones earlier releases wrote, and no apply rewrites anything. A project that leaves Vite+ keeps its formatted copies, because they match the lock. A copy that is rebuilt there gets the tarball's bytes, and its new hash is recorded (Decision 4).

**The lock depends on the project.** Two projects that lock the same version can record different payload hashes. A lock copied between projects with different formatter settings gets rewritten on its first apply. Inside one project, two teammates whose installed vite-plus versions differ, for example before one of them runs `vp install` after a version bump, can format the copies differently, so their applies flip the copies and the lock back and forth until both install the same version. The integrity, and with it the registry comparison, does not differ.

**Comparisons with the cached package.** The unrecorded-files phase compares an artifact's outputs that the state does not record with the package in the cache (`packages/cli/src/phase-unrecorded-files.js:34-105` and `:162-169`). Once outputs hold formatted bytes, outputs that Calavera wrote would no longer match there. The phase has to format the cached payload with the project's formatter before it compares. This belongs to #1413, which formats the outputs.

**Line endings.** With Git's `core.autocrlf` on Windows, copies are checked out with CRLF line endings. They then fail the payload hash on every apply, as byte-exact copies do today. This ADR does not change that.

**Cost.** One stdin run per file costs about half a second, which would be about 45 seconds for the 91 files of rangegroup's copies, on every apply and every dry run. Decision 5 avoids that. An apply whose fingerprint and copies are unchanged runs no formatter for the copies. Otherwise one `vp fmt --check` run, about 0.2 seconds for 83 files, finds the files that need a stdin run. Stdin runs per file remain for a new or rebuilt copy, which is not at its real path yet, and for the files the check reports. The first apply after this release pays them once for the files out of shape: in a project with Oxfmt's default settings, one `package.json` per copy.

**The source of the newline stays.** The published tarballs still lack the final newline. Packing with `npm pack` would fix new releases, but not the versions already published or projects that already locked them, and it would not help a project whose settings differ from Oxfmt's defaults. Changing the pack step is left to a backlog issue.

## Owner decisions

The project owner decided on 2026-12-16, on #1356 and on the kickoff #1546:

1. Calavera writes the artifact package copies in the shape the project's formatter produces (Decision 1).
2. The lock's payload hash covers those formatted bytes (Decision 2).
3. The comparison with the registry stays on the tarball's integrity (Decision 3).
4. The `.mcp.json` entry is written in the formatter's shape (Decision 7, which keeps #1221's rule when the formatter would also change the person's lines), and #1413 extends the rule to the other vendored files and drops its dry-run note and `doctor` check (Decision 8).

This ADR derives the rest. These follow from the owner's points and the code, and the owner confirms them when accepting this ADR:

5. "Locked payload hash mismatch" is removed, and a rebuilt copy whose formatted hash differs from the lock is recorded (Decision 4). It follows from point 3: after the integrity check and pacote's verification, the mismatch can no longer mean changed package bytes.
6. The two test changes in Decision 9. AGENTS.md forbids changing a safety test to make a change pass, so they wait for the owner's approval.
7. Calavera formats only the file types whose formatter output it can check (Decision 1).
8. The state records a fingerprint of the formatter's inputs and a hash of each whole copy, and the check of Decision 5 runs only when one of them changed.
9. The apply plan, and the in-memory approval of `init --apply`, record a hash of each whole copy (Decision 6).
10. An apply without a plan can rewrite a `payloadHash` that a merge or a hand edit changed, and the apply summary reports every hash it records ("How C8 holds").

## Alternatives considered

**Keep the copies byte-exact and ask the project to ignore them.** #1413 proposed this, as a dry-run note and a `doctor` check. Not chosen (owner decision, 2026-12-16). Every Vite+ project would need a line in `vite.config.ts` that Calavera may not write, and a project that does not add it fails its own check.

**Format only the copy's `package.json`.** Not chosen. It fixes the 11 files #1356 found, with no change to any hash, but the rebuild loop over payload files stays for a project whose settings differ from Oxfmt's defaults.

**Keep "Locked payload hash mismatch" as a hard stop and ask the person to run a command.** Not chosen. After the integrity check, the mismatch can come only from something other than the package's bytes, so the stop would ask the person to approve a change to Calavera's own files that the dry run already shows.

**Record two hashes, the tarball's payload and the written payload.** Not chosen. It changes the lock's schema, and the integrity already covers the tarball's bytes.

**Check the copies only when Calavera writes them.** Not chosen. It saves the check of Decision 5, but a later change to the formatter's settings would reach the copies only after the person reformats them, and existing projects would not get the one-time rewrite.

**Check every copy with a stdin run on every apply.** Not chosen. It catches every change, including settings that the fingerprint does not name, but it costs about 45 seconds per apply and per dry run in rangegroup.

**Splice a formatted entry into a `.mcp.json` the formatter would otherwise change.** Not chosen. `vp fmt` formats whole files, so the entry would come out with the formatter's indentation and line endings inside a file that uses the person's, which still fails `vp check` and breaks the person's layout. It would also change what the C8 test in `mcp-config-formatting.test.mjs` asserts.

## Open questions

- **Workspace members.** The formatter runs with the project folder as its working directory (`project-formatter.js:108-115`), while Git runs the staged hook from the repository root. #1356 checks which `fmt` settings `vp check --fix` applies to a member's copies when the root and the member configure different ones, and records the answer on #1356. If they differ, the hook and apply would undo each other's changes.
