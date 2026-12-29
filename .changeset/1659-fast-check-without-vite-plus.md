---
"create-project-calavera": minor
"@schalkneethling/calavera-skill-frontend-testing": patch
---

Offer the `fast-check` integration in projects that Vite+ does not manage (ADR-0037, Decision 1). Apply installs `fast-check` with `vp add -D` where it delegates to Vite+, and with the project's package manager elsewhere. It still stops at a workspace root.

The property-based testing reference of `skill-frontend-testing` follows fast-check 5: it imports fast-check as a namespace, because there is no default export, awaits every `fc.assert`, because it returns a promise, and shows a starter property for Vitest without Vite+.
