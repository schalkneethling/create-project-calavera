---
"create-project-calavera": patch
---

`eject`, `clean`, and `agent-init` now stop, and change nothing, while another Calavera command that changes the project is running. Before, they ignored the lock that `apply` and the `artifacts` commands hold, so `eject --yes` could delete the files of a running install, and `clean` or `agent-init` could overwrite the state another command had just written. The message names the running process and says what to do (#1425, ADR-0033, Amendment 1).

`clean` and `agent-init` also hold that lock while they run, so `apply` and the `artifacts` commands stop instead of writing at the same time. `eject` checks for a running command in every folder of the workspace, before it lists anything and again before it removes anything. `eject --dry-run` stops too. `clean --dry-run` and `agent-init --dry-run` stop only at a pending transaction, as before.

While another command runs, `doctor`, `artifacts doctor`, `artifacts status`, and the MCP tool `artifact_status` name it and say to wait. Before, the doctors reported a transaction in progress as one that had stopped, with a remedy that could not work yet.
