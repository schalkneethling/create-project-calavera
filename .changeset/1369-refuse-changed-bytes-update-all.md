---
"create-project-calavera": patch
---

`artifacts update --all` and its dry run now stop when an artifact's tag still names its locked version and the registry serves that version with an integrity other than the one `.calavera/artifacts.lock.json` records. Before, the command advanced the other artifacts and rewrote the lock with the new integrity without saying so. The error is the one `artifacts install` gives for the same case, and it names the `artifacts update <id>` command that accepts the new bytes on purpose, on the channel the refused command resolved. The command now checks every artifact before it downloads any, so a refusal also leaves the artifacts that would have advanced unchanged (#1369).
