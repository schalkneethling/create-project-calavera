---
"create-project-calavera": minor
---

Add the optional `fast-check` integration for projects that Vite+ manages (ADR-0028). Apply installs `fast-check` with `vp add -D` and writes nothing else: no script, no configuration, and no starter test, so the project's own Vitest or `node:test` tests import it. A recipe that selects `fast-check` where apply does not delegate to Vite+, or at a workspace root, stops before writing anything.
