# Bombadil specifications

[Bombadil](https://antithesishq.github.io/bombadil/) explores a running UI with random clicks, typing, scrolling, and navigation, and checks properties on every state it reaches. This folder holds the specifications for the repository's UI apps (#1486).

| File                        | Checks                                                                                                                                         |
| --------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `shared.ts`                 | No dangling ARIA or `label[for]` ID references; every tab controls a tab panel, and tablists select one tab and show its panel                 |
| `composer.spec.ts`          | Summary chip and sticky bar counts match the checked integrations; the recipe preview never goes blank                                         |
| `baseline-explorer.spec.ts` | The dataset header shows the bundled feature count and web-features version within five seconds of every state; exactly one control mode shows |

Both app specifications also run Bombadil's default properties: no uncaught exceptions, no unhandled promise rejections, no console errors, and no HTTP 4xx or 5xx responses.

## Run

```bash
pnpm test:explore:composer
```

```bash
pnpm test:explore:baseline-explorer --time-limit 5m
```

The script builds the app, serves the build with `vite preview` on a free port, and runs Bombadil headless until the time limit (default two minutes) or the first violation. It exits with `0` when no property failed, `2` on a violation, and `1` on any other error, including invalid arguments. Ctrl+C or SIGTERM stops the build, the preview server, Bombadil, and Bombadil's Chrome, and the script exits only after they have exited. The exploration is random, so these commands are not part of `pnpm quality`.

`pnpm test:explore:shutdown` checks that shutdown on both signals. It builds and explores Baseline Explorer with Chrome, so it is not part of `pnpm quality` either.

Bombadil's npm package ships binaries for macOS on Apple silicon and Linux on x64 and arm64, and drives the Chrome installed on the machine. It has no binary for macOS on Intel. The Composer fetches the latest CLI version from the npm registry on every load, so the explored state depends on the registry being reachable.

## Inspect a violation

Each run writes its trace, with screenshots, to `bombadil/traces/<app>.bin`, which Git ignores.

```bash
pnpm exec bombadil browser inspect bombadil/traces/composer.bin
```

Bombadil prints a `--reproduce` command at the end of a run. It names the port of that run's preview server, so serve the same app's build on that port first. Use the `preview` script of the app the run explored, which binds to `127.0.0.1` as the reproduce URL expects:

```bash
pnpm --filter @calavera/composer preview --port <port>
```

```bash
pnpm --filter @calavera/baseline-explorer preview --port <port>
```

## Writing a specification

A specification must export at least one action generator, or Bombadil refuses to start. Re-export `defaultActions` from `@antithesishq/bombadil/browser/defaults`, or export a `weighted` mix of it and your own actions, as `composer.spec.ts` does.
