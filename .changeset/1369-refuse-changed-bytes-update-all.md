---
"create-project-calavera": patch
---

`artifacts update --all` and its dry run now stop when the tag the command resolves, the one `--tag` names or `latest`, still names an artifact's locked version and the registry serves that version with an integrity other than the one `.calavera/artifacts.lock.json` records. Before, the command advanced the other artifacts and rewrote the lock with the new integrity without saying so. The error is the one `artifacts install` gives for the same case, and it names the `artifacts update <id>` command that accepts the new bytes on purpose, on the channel the refused command resolved. The command now checks every artifact before it downloads any, so a refusal also leaves the artifacts that would have advanced unchanged. `artifacts install`, `artifacts update <id>`, and apply's install of unlocked artifacts likewise resolve every artifact before they download any, so a failed lookup or a refusal now comes before any tarball is downloaded (#1369).
