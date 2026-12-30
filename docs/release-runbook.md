# Release runbook: from a Changesets PR to a published release

[`docs/release-and-update-journey.md`](./release-and-update-journey.md) describes Calavera's release
architecture and the full rehearsal checklist. This runbook is its concrete companion: the exact
commands to run once a Changesets "Version Packages" pull request (for example
[PR #387](https://github.com/schalkneethling/create-project-calavera/pull/387)) is open and ready to
release.

## Before you start

- A local clone with `origin` pointing at this repository, and the [`gh`](https://cli.github.com/) CLI
  authenticated against it.
- [`uv`](https://docs.astral.sh/uv/getting-started/installation/) available. `pnpm workflow:check` runs
  `uvx zizmor@1.25.2 --offline`, so prime that exact version once while online before relying on the
  offline check:
  ```bash
  uvx zizmor@1.25.2 --version
  ```
  After that, `uvx zizmor` is available offline for every subsequent `workflow:check` run. You do not
  need a separate `uv sync` step: the rehearsal's SkillSpector scan runs through `uv run --frozen`,
  which synchronizes its own environment from the locked dependencies automatically.
- For the cli-experience rehearsal gate in step 4: network access, Node.js and Bun at or above the
  versions in [`scripts/rehearsal-pins.json`](../scripts/rehearsal-pins.json) within the same major
  line (Node.js 26.13.1 or a later stable 26.x release, and Bun 1.4.5 or a later stable 1.x release, at
  the time of writing), and `git` and `tar` in a standard system directory or next to Node.js or Bun. The gate
  uses the Node.js that runs `pnpm release:prepare`, so run the whole release command with a Node.js
  that qualifies. The report records the exact versions a run used. The rehearsal gives Bun an empty HOME, so put the Bun binary itself
  on `PATH`, not a version-manager shim that needs your HOME. The rehearsal installs its own
  Corepack, pnpm, Yarn, and Vite+ at their pinned versions. It checks these prerequisites before it
  creates anything and names any that are missing.
- npm CLI 11.15.0+, logged in to npm with two-factor authentication enabled, only if the release
  includes a brand-new package name (see "New packages (minting)" below).
- You do not need a local npm token. Publishing happens inside the protected `publish` GitHub
  environment through npm trusted publishing, not from your machine.

## 1. Review the version PR

Open the "Version Packages" PR and confirm before merging:

- Only public packages you intended to release have version bumps. Composer, Baseline Explorer, and
  the menu-bar app are private and must never appear (see
  [contributor release boundaries](./release-and-update-journey.md#contributor-release-boundaries)).
- Each changelog entry under a package heading matches the actual change that shipped.
- CI on the PR is green, including the `CLI experience rehearsal (pinned)` status. That status is an
  early signal: the same rehearsal runs again as a gate in step 4, on the merged commit.

If a bump is wrong, do not hand-edit the generated `package.json` or `CHANGELOG.md` files in the PR.
Fix or remove the source Changeset on `main` instead and let the bot regenerate the PR.

## 2. Merge the version PR

Merge it using the repository's normal merge method. This updates versions and changelogs on `main`
but does not publish anything by itself — nothing reaches npm yet.

## 3. Sync your local `main`

```bash
git checkout main
git pull --ff-only origin main
git rev-parse HEAD
git rev-parse origin/main
```

The two `rev-parse` values must match. `release:prepare` (next step) refuses to run unless the current
branch is `main`, the worktree is clean, and the local ref equals `origin/main`.

## 4. Run the automated release gate

```bash
pnpm install --frozen-lockfile
pnpm release:prepare
```

This single command first plans the public workspace against the npm registry. If the version PR
introduces a package name that has never existed on npm, it stops immediately, before the Baseline
data check, the local rehearsals, or the workflow audit run, and prints the exact commands to mint it.
See "New packages (minting)" below instead of continuing to step 5.

Once every planned package already exists on npm, `release:prepare` runs the Baseline data check
(`baseline:check`), which fails on a stale snapshot cutoff or stale generated data and otherwise
prints one line with the cutoff and source versions. It then installs the Chromium build that each
workspace package's Playwright version needs (`browsers:install`). This takes about a second when
the build is already cached, and it means a Playwright upgrade cannot fail the rehearsal because a
browser is missing. If the install fails, the error says so and tells you how to recover. Next, it
runs the full local rehearsal (`release:rehearse`), the cli-experience exit rehearsal
(`release:rehearse:cli`), and the workflow audit (`workflow:check`), and confirms that Changesets has
no packages left to version. The rehearsal includes `release:fixture`, which packs every workspace artifact with
`pnpm pack` and installs each one through the real `artifacts install` path with the workspace CLI
version, so a manifest or compatibility range that would break consumers fails before anything is
published. The cli-experience exit rehearsal (#918) packs the CLI, its workspace dependencies, and every
artifact, serves them from a local registry, and runs every check of the release's exit condition in
pinned mode against them: `--new` through each launcher, the human output of `--init`, `apply`, and
`clean`, a commit through the Vite+ pre-commit hook, `eject` on that project, the version notice, and the drift tests. It
takes several minutes. Every run uses new temporary directories and empty package-manager homes and
caches, and deletes them afterwards. If any check fails, the gate stops and prints a table that names
each failing check, what was expected, what happened, the command that ran, and the issue that
delivers it. There is no option to skip it: fix the failing checks on `main` and rerun. A warning
that files below your HOME changed during the run does not fail the gate, because other tools on your
machine write to the same caches. The `harness-isolation` check fails instead when a command the
rehearsal started had a home, cache, store, or registry outside its temporary directories, or any
other variable that points into your HOME. It checks each command's environment, so it cannot see a
tool that finds your home directory without reading HOME. The "CLI experience rehearsal" workflow
also runs the pinned rehearsal on the Version Packages pull request and shows the result there as the
`CLI experience rehearsal (pinned)` status, so a failure is visible before you merge.

It then prints the plan. "Packages absent from npm" lists versions that are not on
npm yet; the package names themselves already exist, because the minting check ran first. For
example:

```text
Release candidate: b6f8d23...
Packages absent from npm:
- create-project-calavera@2.5.0 -> latest
- @schalkneethling/calavera-artifact-core@0.4.0 -> latest
Packages already published:
- @schalkneethling/calavera-agent-technical-devils-advocate@0.2.1
```

Compare the "absent from npm" list against the merged PR body before continuing.

## 5. Publish

```bash
pnpm release:publish
```

This reruns the gates from step 4, then creates (or reuses) a draft GitHub release targeting the exact
merged commit and pauses for a single manual checkpoint:

```text
Verified draft: https://github.com/schalkneethling/create-project-calavera/releases/tag/v2.5.0
Type "publish v2.5.0" to continue:
```

Typing the exact phrase is the one human approval in the whole flow. After that, the script:

1. flips the draft release to published, setting the prerelease flag from the version channel;
2. waits for the resulting `.github/workflows/publish.yml` run (triggered by `release: published`) and
   watches it to completion. That run publishes every package, then moves each stable package's
   `next` dist-tag to the new version (see [Move a stale `next` tag](#move-a-stale-next-tag)). If the
   run fails, the error names its log and how to recover;
3. verifies npm provenance and the correct dist-tag for every package in the plan. Each `npm view`
   lookup here retries a bounded number of times on an explicit "not found yet" response — npm's own
   publish output warns a fresh version "may take a few minutes to become available" — before failing;
   any other registry error still fails immediately;
4. smoke-tests the published CLI with `npx create-project-calavera@<version> --help`, and, when an
   artifact package changed, installs it into a disposable fixture project that Calavera manages.
   `pnpm quality` runs the same smoke test on every pull request, against the workspace CLI;
5. reports any public package whose `next` dist-tag resolves to a version lower than `latest`, and
   any stable package in this release that has no `next` tag, with the exact `npm dist-tag add`
   command for each, under an `ACTION REQUIRED` heading after the final success line. This report
   never fails a published release; if the lookup itself fails, it says so and tells you to run
   `npm view <pkg> dist-tags --json` by hand. See
   [Move a stale `next` tag](#move-a-stale-next-tag).

Use `--yes` only once you have already reviewed the draft yourself and want to skip the interactive
prompt (for example, scripted re-runs after a transient failure). A rerun reuses the published
release that already targets the candidate commit, even while npm is still propagating some of its
packages, so it cannot create a second release for that commit; `--yes` is therefore safe for a rerun
after a transient failure:

```bash
pnpm release:publish -- --yes
```

## 6. Confirm

`release:publish` exits non-zero if any check in step 5 fails — treat a non-zero exit as "not
released" even if some packages already reached npm. To double-check independently, look up every
public workspace, not just the CLI: the same public/private split used in step 4's plan is available
from pnpm directly.

```bash
pnpm list -r --depth -1 --json |
  node -e '
    let body = "";
    process.stdin.on("data", (chunk) => (body += chunk));
    process.stdin.on("end", () => {
      for (const pkg of JSON.parse(body)) {
        if (pkg.private === false) console.log(pkg.name);
      }
    });
  ' |
  while read -r name; do
    echo "== $name =="
    npm view "$name" dist-tags --json
  done
```

Compare each package's dist-tags against the channel the step 4 plan printed for it (`-> latest` or
`-> next`):

- for a stable (`latest`) release, `latest` and `next` should both resolve to the new version, unless
  `next` already pointed to a newer prerelease, which stays;
- for a `next` prerelease, `next` should resolve to the new version while `latest` stays on whatever it
  pointed to before.

Unrelated packages and channels should be unchanged either way.

## Move a stale `next` tag

After a stable release, `next` must not point at a version lower than `latest`. Otherwise
`npm install <package>@next` installs an older build than `npm install <package>`. So the publish
workflow moves `next` to each stable version it publishes (owner decision on
[#993](https://github.com/schalkneethling/create-project-calavera/issues/993)). It runs
`scripts/move-next-tag.mjs` once per package, which follows these rules:

| `next` before the release          | Result                                                     |
| ---------------------------------- | ---------------------------------------------------------- |
| Missing, or older than the version | `next` moves to the version                                |
| Already the version                | No change                                                  |
| A newer version                    | No change, because `next` never moves back                 |
| Any value, for a prerelease        | No change, because `npm publish --tag next` already set it |

For a version an earlier attempt already published, the script moves `next` only when `latest` is
that version, so a rerun never puts `next` behind `latest`.

The workflow changes dist-tags through npm trusted publishing, with no token. That needs two things,
as [Managing dist-tags with trusted publishing](https://docs.npmjs.com/trusted-publishers#managing-dist-tags-with-trusted-publishing)
describes:

- npm CLI 11.21.0 or later, or 12.2.0 or later on npm 12. The publish job installs an exact npm
  before it publishes and checks that it is the npm on `PATH`, because Node.js 24.8.0, which the job
  pins, bundles npm 11.6.0. `check-release-contracts.mjs` asserts the pin.
- **Allow npm dist-tag** enabled on each package's trusted publisher, under the package's
  **Settings** > **Trusted publishing** on npmjs.com. It is off by default and independent of the
  publish permission. Enable it once for every public package, and again for each package you mint,
  because `npm trust` (in npm 11.21.2) and Fledgling 1.3.1 have no option for it.

npm's documentation says that existing trusted publisher connections cannot be changed, and that
you delete a connection and create a new one to change it. It does not say whether that applies to
**Allow npm dist-tag**. If npmjs.com does not let you select it on an existing connection, recreate
the connection with the same repository, workflow (`publish.yml`), and environment (`publish`), with
both `npm publish` and **Allow npm dist-tag** allowed. A new connection expires unless it completes a
publish within 2 days, so recreate it no more than 2 days before the next release. See
"Trusted publisher configuration expiry" in [Trusted publishing](https://docs.npmjs.com/trusted-publishers).

When the workflow cannot move a tag, it still publishes every package, then fails the job. For each
affected package, it prints the command that failed, below npm's own error output. When the tag
change failed, that is the `npm dist-tag add` command, followed by the likely fix. When reading the
package's dist-tags failed, it is the `npm view` command, and the tag is left unchanged.
`release:publish` then stops with the run's log command. To recover:

1. Read the log with `gh run view <run-id> --repo schalkneethling/create-project-calavera --log-failed`.
2. Fix the cause it names, usually by enabling **Allow npm dist-tag** for that package.
3. Rerun the failed job with `gh run rerun <run-id> --repo schalkneethling/create-project-calavera --failed`.
   The job skips the packages that are already published and moves their `next` tags. If the
   `publish` environment requires approval, approve the rerun as you would a new run.
4. Rerun `pnpm release:publish -- --yes` to verify the release.

If step 5 of `release:publish` still reports a stale tag, run the command it prints from a terminal
where you are logged in to npm as a package owner, then check the result:

```bash
npm dist-tag add <package>@<latest> next
npm view <package> dist-tags --json
```

A `next` tag that is ahead of `latest` needs no action: it is a prerelease in flight, or a newer
stable version after a maintenance release.

## New packages (minting)

If step 4 stops because the version PR introduces a package name that has never been published,
`release:prepare` prints the package names and the exact Fledgling commands to run by hand, for
example:

```text
New package names must be minted on npm by hand before a release: @schalkneethling/calavera-new.
Review the Fledgling plan, then apply it (Fledgling requires npm 11.15.0 or newer):

  pnpm exec fledgling add @schalkneethling/calavera-new --dry-run --repo schalkneethling/create-project-calavera --workflow publish.yml --env publish --publish --placeholder-version 0.0.0
  pnpm exec fledgling add @schalkneethling/calavera-new --yes --repo schalkneethling/create-project-calavera --workflow publish.yml --env publish --publish --placeholder-version 0.0.0

The first release of each minted package must be a stable version so it replaces the 0.0.0 placeholder on latest.
On npmjs.com, enable Allow npm dist-tag on each minted package's trusted publisher, so the publish workflow can move its next tag (see "Move a stale next tag" in docs/release-runbook.md).
Then rerun pnpm release:prepare.
```

Run the `--dry-run` command first and review its plan. Only once you have reviewed it, run the `--yes`
form. This claims the package name on npm, publishes a `0.0.0` placeholder onto the default `latest`
dist-tag, and configures npm trusted publishing for it through the same GitHub workflow, repository,
environment, and publish permission every other package uses. There is no `bootstrap` tag left to
clean up afterward, because the placeholder is published straight to `latest`.

Confirm the trusted publisher by hand in a terminal, where npm can prompt for the one-time password
it requires:

```bash
npm trust list @schalkneethling/calavera-new --json
```

The response must contain a `github` entry for `publish.yml`, this repository, the `publish`
environment, and the `createPackage` permission. Rerun `pnpm release:prepare` once minting is done. Because the placeholder now sits on `latest`, the
version PR for a newly minted package must set a stable version, not a prerelease — `release:prepare`
refuses a prerelease version for a package whose `latest` dist-tag is still the `0.0.0` placeholder.
Once the plan accepts it, continue with step 5 as normal.

## If something fails

Do not re-run only the failed step. `release:prepare` and `release:publish` re-validate the candidate
commit every time they run, and treat any package already confirmed on npm as released, so retries are
idempotent — rerun the same command from the top rather than skipping ahead. For partial failures,
recovery, and the reasoning behind each gate, see
[`docs/release-and-update-journey.md`](./release-and-update-journey.md#local-edits-and-recovery) and
the more detailed
[`release-gates.md`](../packages/artifacts/skill-release-with-confidence/payload/release-with-confidence/references/release-gates.md)
reference.

## Prereleases (`next`)

To ship a `next` prerelease instead of a stable release, enter Changesets prerelease mode before
merging the version PR:

```bash
pnpm changeset pre enter next
pnpm release:version
```

Then follow steps 2 through 6 above unchanged; the orchestrator derives the `next` npm channel from
the prerelease version string automatically. Exit prerelease mode once the candidate is verified and
you are ready to promote to stable:

```bash
pnpm changeset pre exit
pnpm release:version
```

See
[Artifact authoring and package release](./release-and-update-journey.md#artifact-authoring-and-package-release)
for the full prerelease-to-stable promotion flow used for individual artifacts.
