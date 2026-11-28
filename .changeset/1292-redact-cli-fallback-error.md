---
"create-project-calavera": patch
---

When the CLI cannot format an error and its causes, it now redacts the error's own message before it prints it, as the MCP server already does, so a token in that message is no longer shown. If the redaction itself fails, the CLI prints "Calavera stopped with an error it could not display." instead.
