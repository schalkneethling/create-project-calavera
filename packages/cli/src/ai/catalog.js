import {
  ARTIFACT_TARGET_LABELS,
  artifactCatalog,
  DEFAULT_ARTIFACT_TARGET,
} from "@schalkneethling/calavera-artifact-core";

export const DEFAULT_AI_TARGET = DEFAULT_ARTIFACT_TARGET;
export const AI_TARGET_LABELS = ARTIFACT_TARGET_LABELS;

/**
 * The artifact the agent bootstrap installs as the base Calavera skill, and the ID it looks for in
 * a recipe given with `--config` (ADR-0026). The catalog's `bootstrapRule` below is set from it, so
 * the bootstrap and the note that explains it cannot name different artifacts.
 */
export const BOOTSTRAP_SKILL_ID = "skill-calavera";

/**
 * The first CLI version whose bootstrap installs the base skill with `--config` only when the
 * recipe selects it (ADR-0026). The hosted Composer shows the rule's note only from this version.
 */
const BOOTSTRAP_RULE_MINIMUM_CLI_VERSION = "7.1.0";

export const aiArtifactCatalog = artifactCatalog.map((artifact) => ({
  id: artifact.id,
  type: artifact.type,
  src: artifact.legacyPath,
  packageName: artifact.packageName,
  compatibility: artifact.compatibility,
  payload: artifact.payload,
  targets: artifact.targets,
  label: artifact.displayName,
  group: artifact.group,
  status: "packaged",
  defaultTarget: artifact.defaultTarget,
  inputs: artifact.inputs,
  wiring: artifact.wiring,
  requiresIntegrations: artifact.requiresIntegrations,
  ...(artifact.id === BOOTSTRAP_SKILL_ID
    ? { bootstrapRule: { minimumCliVersion: BOOTSTRAP_RULE_MINIMUM_CLI_VERSION } }
    : {}),
}));
