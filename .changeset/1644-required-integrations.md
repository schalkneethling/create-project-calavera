---
"create-project-calavera": minor
"@schalkneethling/calavera-artifact-core": minor
---

Add the `skill-typescript-types` artifact (ADR-0036). The artifact catalog can name integrations that an artifact requires, in `requiresIntegrations`. A recipe that selects such an artifact without them is rejected, and the error names the integration to add. `artifacts install` and `artifacts update` still install the artifact, and warn when the project does not have the integration yet.
