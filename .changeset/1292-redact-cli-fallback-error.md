---
"create-project-calavera": patch
---

When the CLI cannot format an error and its causes, it now removes terminal control sequences from the error's own message and redacts it before it prints it, as it already does for the formatted error, so a token in that message is no longer shown. If the redaction itself fails, the CLI prints "Calavera stopped with an error it could not display." instead.
