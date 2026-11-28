---
"create-project-calavera": patch
---

The generated `scripts/repository-controls.mjs` no longer triggers type-aware lint warnings in a Vite+ project that sets `lint.options.typeAware: true`. Every `.sort()` call now passes one shared comparison by UTF-16 code unit, which clears the six `typescript(require-array-sort-compare)` warnings and keeps the order the default sort gave, so the drift check reports the same results as before. The apply summary no longer reads its headings from an array of mixed values, which clears the `typescript(restrict-template-expressions)` warning. The printed summary is unchanged.
