---
"create-project-calavera": patch
---

Keep a file that you save in `.calavera/` while `apply` installs an artifact, also when the install fails. A failed install deleted everything in a `.calavera/` folder that was new, and everything in a new `.calavera/cache/` or `.calavera/.transactions/`. It now removes only what it wrote itself, and the npm cache in `.calavera/cache/npm/` when it created that folder, with anything you saved in it (#1629).
