---
"create-project-calavera": patch
---

In a Vite+ project whose recipe selects the editorconfig integration, the first `apply` now records the fingerprint of the formatter's inputs with the `.editorconfig` it writes. Before, it recorded the fingerprint from before that write, so the second `apply` found the fingerprint changed, checked the package copies again, and rewrote `.calavera/state.json` even though nothing else had changed.
