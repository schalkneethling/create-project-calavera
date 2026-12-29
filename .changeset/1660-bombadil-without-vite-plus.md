---
"create-project-calavera": minor
---

Offer the experimental `bombadil` integration in projects that Vite+ does not manage (#1660, ADR-0037). The recipe records how to serve the app in `integrationOptions.bombadil`: `serve`, a list of the command and its arguments with `{port}` where the port goes, and optionally `build`, a command in the same form, and `path`, the path to explore. `test:explore` starts the commands without a shell, waits until the server answers, and stops with the server's output when the server exits or does not answer within 60 seconds.

The dry run shows the recorded commands, and neither the dry run nor apply runs them. In a project that Vite+ does not manage, a recipe that records no `serve` command stops before anything is written, and the message shows an example. A project that Vite+ manages keeps `vp build` and `vp preview` unless its recipe records commands.
