---
"create-project-calavera": patch
"@schalkneethling/calavera-skill-calavera": patch
---

The Calavera skill tells an agent to select `skill-typescript-types` together with the `typescript-types-rules` integration, to say that existing code may fail the rules, and to run `lint:types` before it finishes TypeScript work (#1645).

The stop for an integration that needs Vite+ now says that Calavera provides no JavaScript or TypeScript test tooling without it, because the TypeScript type rules apply in any project.
