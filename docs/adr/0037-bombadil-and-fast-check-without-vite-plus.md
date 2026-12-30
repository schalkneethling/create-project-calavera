# ADR-0037: Bombadil and fast-check Are Offered With or Without Vite+

- **Status:** Accepted (2026-12-30, Schalk Neethling, with the instruction to merge it)
- **Date:** 2026-12-30
- **Issue:** https://github.com/schalkneethling/create-project-calavera/issues/1658
- **Decides:** that Calavera offers Bombadil and fast-check to a project that Vite+ does not manage, and on what terms. fast-check loses its Vite+ requirement. Bombadil needs either Vite+ or commands that the recipe records. This replaces the "only where apply delegates to Vite+" part of Decision 2 in [ADR-0027](./0027-bombadil-property-based-ui-testing.md) and in [ADR-0028](./0028-fast-check-property-based-testing.md), and limits three terms of those records to where Vite+ is used: the installs with `vp add -D` (ADR-0027, Decision 6, and ADR-0028, Decision 3), the `index.html` warning (ADR-0027, Decision 2), and the runner's `vp build` and `vp preview` (ADR-0027, Decision 4). The rest of both stays in force. ADR-0009 and Stryker (ADR-0014) do not change.

## Context

On 2026-12-30 a coding agent could not add Bombadil through Calavera to an existing Next.js project, because the project does not use Vite+. The owner asked for both integrations to work there.

Neither tool needs Vite+. fast-check is a library that tests import, and ADR-0028 says that the reason for its requirement "is not technical". Bombadil needs the URL of a running app. Only the runner that Calavera writes, `scripts/explore-ui.mjs`, needs Vite+, because it calls `vp build` and `vp preview`.

ADR-0009 keeps Calavera from supplying a linter, formatter, TypeScript configuration, or test runner. ADR-0027 and ADR-0028 both decide that these tools are none of those.

## Evidence

The runs were made on 2026-12-30 on macOS on Apple silicon, with Node.js 26.15.1, npm 11.21.3, Next.js 16.5.3, `@antithesishq/bombadil` 0.8.1, Vitest 5.1.2, and fast-check 5.0.1. The project came from `create-next-app` and has no Vite+. A prototype of the runner in Decision 2 ran `next build`, then `next start --hostname 127.0.0.1 --port <port>`, and requested the URL until it answered.

| Run                                                       | Result                                                                 | Exit code |
| --------------------------------------------------------- | ---------------------------------------------------------------------- | --------- |
| Two pages with links and a button, 30 seconds             | Ended at the time limit                                                | 0         |
| An uncaught error planted at the third click              | `noUncaughtExceptions was violated`, naming the error                  | 2         |
| `next start` with an unknown flag                         | Stopped, with the output of Next.js: `unknown option '--no-such-flag'` | 1         |
| The unchanged starter page, whose links all leave the app | Bombadil stopped with `no actions available`                           | 1         |
| A true fast-check property, awaited, in `vitest run`      | Passed                                                                 | 0         |
| A false fast-check property, awaited, in `vitest run`     | `Property failed after 1 tests`, with a counterexample                 | 1         |

After the runs, no server process was left. Three findings affect the terms:

- **`next build` runs the type checker**, so a type error in a test file stopped the first exploration. ADR-0027 avoided this by calling `vp build`. Here the person chooses the command.
- **A page with nothing to do inside the app ends the run with code 1.** This comes from Bombadil, not from the framework.
- **fast-check 5 changed its API.** The install brought fast-check 5.0.1, and the evidence in ADR-0028 used 4.11.0. Version 5 has no default export, so `import fc from "fast-check"` fails the type check and `import * as fc from "fast-check"` passes. `fc.assert` now returns a promise, so a test that does not await it can pass without checking anything. The guidance in `skill-frontend-testing` follows version 4 on both points, and has to change.

Only npm was run. pnpm, Yarn 4, and Bun were not run.

## Decision

### 1. fast-check no longer requires Vite+

The entry drops `requiresVitePlus`. Apply installs `fast-check` as it installs every other development dependency: with `vp add -D` where it delegates to Vite+, and with the project's package manager elsewhere. `appliesAt: "package"` stays. The guidance shows imports for a project without Vite+ as well.

### 2. Bombadil needs Vite+ or recorded commands

The recipe can record how to build and serve the app:

```json
{
  "integrationOptions": {
    "bombadil": {
      "build": ["next", "build"],
      "serve": ["next", "start", "--hostname", "127.0.0.1", "--port", "{port}"],
      "path": "/"
    }
  }
}
```

- **`serve`** is required when any option is present. It is a list of one command and its arguments. At least one argument contains `{port}`, which the runner replaces with a free port, so two worktrees do not share a server.
- **`build`** is optional, because some servers need no build.
- **`path`** is optional and defaults to `/`. It is for an app served under a base path. It starts with a single `/`, so it cannot name another host.

The commands are lists, not strings, and the runner starts them without a shell. Quoting then works the same everywhere, and nothing in the recipe is expanded. The `test:explore` script puts the project's own binaries on the `PATH`.

Recorded commands are used in every project, with or without Vite+. Without them, a project that Vite+ manages keeps `vp build` and `vp preview`, as today. A project that adopts Vite+ later therefore keeps its commands until the person removes them, and nothing changes without being asked for.

A project that has neither Vite+ nor recorded commands still stops the dry run and apply before anything is written. The message says to record `serve`, shows an example, and does not tell the person to adopt Vite+. Calavera does not guess the commands from the installed framework. The Calavera skill tells the agent to propose commands from the project's own scripts and to confirm them with the person.

### 3. How the runner uses the commands

1. It runs `build` when it is recorded, and stops with code 1 when the build fails.
2. It asks the operating system for a free port on `127.0.0.1` and starts `serve`.
3. It requests the URL until it gets any HTTP response. An error status counts, because Bombadil reports it. If the server exits first, or does not answer within 60 seconds, the runner stops with code 1 and prints the server's output.
4. The rest is unchanged: the time limit, the specification, the exit codes, and stopping every process.

Another process could take the port between the check and the server's start. A server that then exits is reported like any other failure, also when the other process has already answered, because the exit ends the run with code 1. A server that moves to another port instead of exiting is not detected, so the recorded command should fail when its port is taken, as `next start` does.

### 4. The dry run

The dry run shows the recorded commands, because apply writes a script that runs them. The warning about a missing `index.html` appears only when the runner uses `vp`, because an app such as a Next.js app has no such file.

## Consequences

`requiresVitePlus` no longer describes the Bombadil entry. The catalog has to say "needs Vite+ or recorded commands" as metadata, so the stop, the notes, the Composer, and the MCP descriptions agree. Stryker is the only entry that keeps the flag.

The runner depends on commands that Calavera does not control. ADR-0027 rejected the project's own scripts for that reason, but compared them with `vp`, which these projects do not have.

The C8 safety properties do not change. The runner stays a managed file, and Calavera runs none of the recorded commands during a dry run or apply.

Both changes are additions, so they fit a minor release, 8.2.0.

## Alternatives considered

**Detect the framework and choose the commands.** It needs a list of frameworks that Calavera would have to keep current.

**Name `package.json` scripts instead of commands.** How a script takes extra arguments, such as the port, differs between package managers, and each server names its port option differently.

**Pass the URL of a server that is already running.** ADR-0027 rejected it, because a second worktree could reach the wrong server. That still holds.
