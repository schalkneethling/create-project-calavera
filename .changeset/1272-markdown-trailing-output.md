---
"create-project-calavera": patch
---

In a Vite+ project, Calavera now stops when `vp fmt` returns a generated Markdown file, such as the agent guidance, with output after the formatted text, for example a line that `vite.config.ts` prints from a timer or an `exit` handler. Before, that output passed the check and was written into the file. The run stops before anything is written, with an error that names the file, quotes neither the output nor the file, and gives the remedy it already gave for output printed before the formatted text: make `vite.config.ts` print nothing when `vp fmt` loads it. Markdown that `vp fmt` only reformats, including to CRLF line endings from `.editorconfig`, is written as before.
