---
"create-project-calavera": minor
---

The Composer and the MCP server describe the experimental `bombadil` integration from its catalog entry (#1498). An integration whose catalog entry lists `platforms` gains a note that names them: "Its tool runs only on macOS on Apple silicon, Linux on x64, and Linux on arm64." The note joins the others in the Composer, in the `notes` and `description` of `list_integrations` and `describe_integration`, and in the `explain_recipe` reason. The Composer offers `bombadil` once the published CLI is 7.2.0 or later, marked Experimental, with notes that name the `test:explore` script, which `quality` does not run. Each integration checkbox in the Composer now names its status, such as Experimental, in its accessible description, before its notes. The `list_integrations` tool description tells an agent to tell the user when an integration is experimental and to show every note. The Calavera skill that `--init` installs says the same.
