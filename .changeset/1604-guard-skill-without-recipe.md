---
"@schalkneethling/calavera-skill-protected-branch-guard": patch
---

The skill reads the protected branch from the Git hook, and no longer expects `calavera.config.json`, which stays only in a project that Calavera manages (#1604, ADR-0035).
