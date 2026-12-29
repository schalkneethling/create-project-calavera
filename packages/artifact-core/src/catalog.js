// @ts-check

export const DEFAULT_ARTIFACT_TARGET = "claude-code";

/** The name each target tool uses for itself, keyed by the target ID that recipes and manifests use. */
export const ARTIFACT_TARGET_LABELS = Object.freeze({
  "claude-code": "Claude Code",
  codex: "Codex",
  cursor: "Cursor",
  opencode: "OpenCode",
});

const ARTIFACT_SCHEMA =
  "https://calavera.schalkneethling.com/schemas/calavera-artifact.schema.json";
const DEFAULT_COMPATIBILITY = ">=2.2.0";
const ARTIFACT_TARGETS = Object.freeze(Object.keys(ARTIFACT_TARGET_LABELS));

/**
 * The optional manifest members a definition can carry. The artifact schema allows `inputs` and
 * `wiring` on skills only; see `calavera-artifact.schema.json`. `requiresIntegrations` names the
 * integrations a recipe must select along with the artifact (ADR-0036, Decision 6).
 *
 * @typedef {{ prompt: string, default?: "repository-default-branch", check: "branch-name" }} ArtifactInput
 * @typedef {{ viteHooks?: Partial<Record<"pre-commit" | "prepare-commit-msg" | "pre-push", string>>, claudeCode?: string }} ArtifactWiring
 * @typedef {{ inputs?: Record<string, ArtifactInput>, wiring?: ArtifactWiring, requiresIntegrations?: readonly string[] }} ArtifactExtensions
 */

/** @type {readonly (readonly [string, string, string?, ArtifactExtensions?])[]} */
const definitions = Object.freeze([
  ["skill-calavera", "Calavera"],
  ["skill-code-review", "Code review"],
  ["skill-css-tokens", "CSS tokens"],
  ["skill-frontend-engineering", "Frontend engineering"],
  ["skill-frontend-security", "Frontend security"],
  ["skill-frontend-testing", "Frontend testing"],
  ["skill-github-goal-issue-triage", "GitHub goal issue triage"],
  ["skill-more-secure-dependabot-config", "More secure Dependabot config"],
  ["skill-npm-publishing-best-practices", "npm publishing best practices"],
  ["skill-npm-trusted-publishing-github-workflow", "npm trusted publishing GitHub workflow"],
  ["skill-project-goal", "Project goal"],
  [
    "skill-protected-branch-guard",
    "Protected branch guard",
    ">=5.0.1",
    {
      inputs: {
        protectedBranch: {
          prompt: "Which branch should the guard protect from direct commits and pushes?",
          default: "repository-default-branch",
          check: "branch-name",
        },
      },
      wiring: {
        viteHooks: {
          "pre-commit":
            "node .agents/skills/protected-branch-guard/scripts/guard.mjs commit {{protectedBranch}}",
          "prepare-commit-msg":
            "node .agents/skills/protected-branch-guard/scripts/guard.mjs commit {{protectedBranch}}",
          "pre-push":
            "node .agents/skills/protected-branch-guard/scripts/guard.mjs pre-push {{protectedBranch}}",
        },
        claudeCode: "hooks/claude-code.settings.json",
      },
    },
  ],
  ["skill-refined-plan-mode", "Refined plan mode"],
  ["skill-release-with-confidence", "Release with confidence", ">=2.4.0-next.0"],
  [
    "skill-typescript-types",
    "TypeScript types",
    ">=8.1.0-next.0",
    { requiresIntegrations: ["typescript-types-rules"] },
  ],
  ["hook-auto-approve-safe-commands", "Auto-approve safe commands"],
  ["hook-block-dangerous-commands", "Block dangerous commands"],
  ["agent-technical-devils-advocate", "Technical devil's advocate"],
]);

export const artifactCatalog = Object.freeze(definitions.map(createArtifact));

/** @param {readonly [string, string, string?, ArtifactExtensions?]} definition */
function createArtifact([id, displayName, calavera = DEFAULT_COMPATIBILITY, extensions = {}]) {
  const separator = id.indexOf("-");
  const type = id.slice(0, separator);
  const slug = id.slice(separator + 1);
  const isAgent = type === "agent";
  const usesTargetAdapter = type !== "skill";

  return Object.freeze({
    $schema: ARTIFACT_SCHEMA,
    schemaVersion: 1,
    id,
    type,
    displayName,
    payload: `payload/${slug}${isAgent ? ".md" : ""}`,
    ...(usesTargetAdapter ? { targets: ARTIFACT_TARGETS } : {}),
    compatibility: { calavera },
    ...(extensions.inputs ? { inputs: extensions.inputs } : {}),
    ...(extensions.wiring ? { wiring: extensions.wiring } : {}),
    ...(extensions.requiresIntegrations
      ? { requiresIntegrations: extensions.requiresIntegrations }
      : {}),
    packageName: `@schalkneethling/calavera-${id}`,
    legacyPath: `${type}s/${slug}${isAgent ? ".md" : ""}`,
    group: type === "skill" ? "Skills" : type === "hook" ? "Hooks" : "Agents",
    defaultTarget: usesTargetAdapter ? DEFAULT_ARTIFACT_TARGET : undefined,
  });
}

/** @param {string} id */
export function artifactForId(id) {
  return artifactCatalog.find((artifact) => artifact.id === id);
}

/** @param {string} path */
export function artifactForLegacyPath(path) {
  return artifactCatalog.find((artifact) => artifact.legacyPath === path);
}
