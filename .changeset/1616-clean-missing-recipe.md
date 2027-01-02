---
"create-project-calavera": patch
---

`clean` now stops and removes nothing when the recipe does not exist, in a project that Calavera manages. Before, it treated a missing recipe as an empty one, so a typing error in the `--config` path, or a missing `calavera.config.json`, deleted every managed file, skill, and hook that you had not edited. The message names the path and says what to do: correct the `--config` path, restore `calavera.config.json`, or run `eject` to stop using Calavera. `clean` also stops with this message when the path names a folder (#1616).

A script that runs `clean --yes` in a managed project without a recipe now exits with status 1.
