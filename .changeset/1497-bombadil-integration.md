---
"create-project-calavera": minor
---

Add the experimental `bombadil` integration for apps that Vite+ manages (ADR-0027). Apply installs `@antithesishq/bombadil` with `vp add -D`, writes the managed runner `scripts/explore-ui.mjs`, adds a `test:explore` script that `quality` does not run, and lists `bombadil/traces/` in `.gitignore`. The runner builds the app with `vp build`, serves it with `vp preview` on a port the operating system picks, and runs Bombadil headless against the whole preview URL, `base` path included, passing `bombadil/spec.ts` when it exists. The dry run names the platforms Bombadil runs on and warns when the project has no `index.html`. A recipe that selects `bombadil` where apply does not delegate to Vite+, or at a workspace root, stops before writing anything.

The catalog gains two fields: `requiresVitePlus`, which now declares the stop where apply does not delegate to Vite+, with each integration's own reason, and `platforms`. Stryker declares `requiresVitePlus` and behaves as before.
