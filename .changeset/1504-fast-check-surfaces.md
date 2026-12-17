---
"create-project-calavera": patch
---

The Calavera skill that `--init` installs tells an agent when to suggest the `fast-check` integration, and not to ask which test runner the project uses, because `fast-check` lists no `testRunners` (#1504). The Composer and the MCP server already describe `fast-check` from its catalog entry: the Composer offers it once the published CLI is 7.2.0 or later, marked Optional, with no runner choice.
