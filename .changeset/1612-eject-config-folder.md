---
"create-project-calavera": patch
---

`eject` no longer deletes a folder that `--config` names. In a terminal, `eject --config .` listed the project folder as the recipe, and approving the list deleted the whole folder, `.git` included. `eject` now stops before it changes anything when the recipe path names something that does not lead to a file, such as a folder or a link to one, and the message names the path and the fix.
