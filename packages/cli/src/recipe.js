import { AI_TARGET_LABELS, aiArtifactCatalog, DEFAULT_AI_TARGET } from "./ai/catalog.js";
import { assertSupportedTarget, normalizeAiItems } from "./ai/recipe-items.js";
import { BOMBADIL_ID, normalizeBombadilOptions } from "./bombadil-options.js";
import { integrationCatalog, integrationStatusLabels, platformSentence } from "./catalog.js";
import { normalizeBaselineTarget } from "@schalkneethling/calavera-baseline-core";
import {
  GITHUB_REPOSITORY_CONTROLS_ID,
  normalizeGithubRepositoryControlsOptions,
} from "./github-repository-controls-options.js";
import { integrationDependencies, normalizeStrykerOptions, STRYKER_ID } from "./stryker-options.js";
import {
  assertKnownValue,
  assertObjectArray,
  assertPlainObject,
  assertString,
  assertStringArray,
} from "./utils/assertions.js";
import { isPlainObject } from "./utils/guards.js";
import { projectLocalCommandCatalog, runnerCommand } from "./project-local-commands.js";

export { CONFIG_FILE, projectLocalCommandCatalog } from "./project-local-commands.js";

export const CONFIG_SCHEMA_URL = "https://calavera.schalkneethling.com/calavera.config.schema.json";

/**
 * @typedef {"npm" | "pnpm" | "yarn" | "bun"} PackageManager
 */

export const profileCatalog = [
  {
    id: "default",
    label: "default",
    description:
      "CSS linting defaults; Calavera does not configure JavaScript or TypeScript checks, which come from Vite+.",
    minimumCliVersion: "4.0.0",
  },
  {
    id: "minimal",
    label: "minimal",
    description: "Only basic editor consistency settings.",
    minimumCliVersion: "2.2.0",
  },
];

export const packageManagerCatalog = [
  {
    id: "npm",
    label: "npm",
    description: "npm, the default Node.js package manager.",
  },
  {
    id: "pnpm",
    label: "pnpm",
    description: "pnpm, a fast disk-efficient package manager.",
  },
  {
    id: "yarn",
    label: "yarn",
    description: "Yarn package manager.",
  },
  {
    id: "bun",
    label: "bun",
    description: "Bun package manager and runtime.",
  },
];

export const projectLocalCommandNotes = Object.freeze({
  projectDirectory:
    "Run these commands from the project folder where you saved calavera.config.json.",
  agentBootstrap:
    "Optional. Bootstrap Calavera guidance when you want an agent to inspect, compose, preview, and apply recipes with approval.",
  applyDryRun: "Preview the saved recipe before changing files or installing dependencies.",
  applyRecipe: "Apply the saved recipe after reviewing and approving the dry-run output.",
  managedNew:
    "Start a new project that Calavera manages, with the saved recipe. Run it in the folder that holds the recipe; it creates the project in a folder below.",
});

export const aiArtifactTypes = ["skill", "hook", "agent"];

/** The values integrationOptions.stylelint-baseline.severity accepts; the first is the default. */
export const STYLELINT_BASELINE_SEVERITIES = Object.freeze(["warning", "error"]);

export const recipeCompositionToolNames = Object.freeze([
  "list_profiles",
  "list_integrations",
  "describe_integration",
  "list_ai_artifacts",
  "list_baseline_targets",
  "describe_baseline_target",
  "search_baseline_features",
  "recommend_baseline_target",
  "compose_recipe",
  "validate_recipe",
  "explain_recipe",
]);

export const standardMcpToolNames = Object.freeze([
  "inspect_project",
  "artifact_status",
  ...recipeCompositionToolNames,
  "dry_run_apply",
  "apply_recipe",
]);

export const webMcpToolNames = Object.freeze([...recipeCompositionToolNames, "download_recipe"]);

export const recipeToolDescriptions = Object.freeze({
  inspect_project:
    "Inspect the current project for package-manager signals, existing tooling files, and likely Calavera adoption conflicts before composing or applying a recipe. Also reports whether the project is managed by Vite+ and which signal matched, and in managed whether Calavera manages the project, or null when it cannot tell, with managedBy when another folder of the workspace decides it.",
  artifact_status:
    "Report the agent artifacts the recipe selects and the artifact lock records, from the same core function as the artifacts status CLI command: each artifact's locked version and channel, whether its files are installed, managed, or locally edited, and, with checkUpdates, whether its channel has a newer release and the CLI command that applies it. Writes nothing into the project, so it never rolls back a pending artifact transaction: it then returns phase pending-transaction and no artifacts, with rollbackFiles, which lists the files the rollback would restore or remove, and remedy. Show rollbackFiles and remedy to the user, who must save any edits to those files before running artifacts status. While another Calavera command runs in the project, phaseLine names it, rollbackFiles is empty, and the user only waits for it to finish. Installing, updating, and migrating artifacts stay CLI commands.",
  list_profiles:
    "List Calavera profiles, package managers, and default integrations. Use this first when composing a recipe.",
  list_integrations:
    "List available Calavera integration options. Pass a profile to see only integrations valid for that profile. Each integration has a status and notes, both read from the catalog. When the status is experimental, tell the user before they select it. Show the user every note: the notes say where the integration applies, whether it needs a project that Vite+ manages or, without Vite+, a recorded command that serves the app, the script it adds that quality does not run, and the platforms its tool runs on.",
  describe_integration:
    "Describe one Calavera integration, including its profile availability, dependency packages, and included parent integrations.",
  list_ai_artifacts:
    "List bundled AI skills, hooks, and agents that can be included in a Calavera recipe.",
  list_baseline_targets:
    "List supported moving and fixed Baseline targets with their browser-version matrices.",
  describe_baseline_target:
    "Describe a Widely, Newly, or fixed-year Baseline target and its compatible browser versions.",
  search_baseline_features:
    "Search the CSS-focused WebDX Baseline catalog by feature ID, name, description, or group.",
  recommend_baseline_target:
    "Recommend the earliest fixed Baseline target compatible with selected CSS feature IDs.",
  compose_recipe:
    "Compose a schema-valid Calavera recipe from a profile, package manager, integration IDs or labels, and optional AI artifacts.",
  validate_recipe:
    "Validate a Calavera recipe object before previewing, applying, or downloading it. Returns validation status and errors instead of writing files.",
  explain_recipe:
    "Explain the integrations selected by a Calavera recipe, including profile defaults and automatically included parent integrations.",
  dry_run_apply:
    "Preview applying a Calavera recipe in the current project. It installs no packages. When the recipe selects an artifact, or apply would replace something with force or remove something, it writes only .calavera/tmp/apply-plan.json, which records the artifact versions apply_recipe will install and the items it will replace or remove, and .calavera/tmp/.gitignore, which keeps that folder out of Git, and returns the plan's path in result.planPath; otherwise it writes nothing, and deletes a plan an earlier dry run left, reported in result.removedPlanPath. A dry run without force that stops deletes a plan an earlier one with force wrote, and its error says so. Lists in changes, with type delete, each plan file an earlier release left in .calavera/, which apply removes. Show the preview to the user before apply_recipe. Reports in managed whether Calavera manages the project. When it does not, apply_recipe installs the tooling and then removes Calavera's own files, and removals lists each one that is in the project now; show each to the user. Reports whether the project is managed by Vite+ and, when it is, what Vite+ provides instead of Calavera. Lists in scriptChanges each package.json script apply would add, change, or rename, with the command it will run and, for a changed or renamed script, the command it replaces; show each command to the user. Lists in keptScripts each package.json script apply keeps as the user's own, because its value is not one Calavera wrote, with the user's value and Calavera's; show both to the user with the dry run that shows what replaces it, which the project-owned-package-script finding gives. With force: true, lists in overwrites each managed file, AI artifact, and script of the user's that apply_recipe would replace, with the user's version and Calavera's; show each to the user, and never pass force to apply_recipe before they agree to lose it. Lists in wiringChanges each hook line and Claude Code hook group apply would write for a selected artifact, with skippedLines for a hook line that the script already holds as the user's own, which apply leaves alone, and in wiringWarnings why written hooks would not run yet, with the remedy; show both to the user. Lists in ignoreChanges each line apply would add to or remove from .gitignore and .htmlvalidateignore, and in the skippedLines of an entry each line .gitignore already holds as the user's own, which apply does not add again, with negatedBy when a later line negates it, so Git does not ignore that path; show each to the user. Lists in packageCopies each artifact package copy under .calavera/packages/ that apply would write, restore, or rewrite, with the payload hash it would record in .calavera/artifacts.lock.json and the hash it replaces, and in uncheckedPackageFiles each file of a copy that Calavera keeps byte-exact because it cannot check what vp fmt prints for its type; show both to the user. Lists in stagingLeftovers each entry of .calavera/.staging/: an old copy of a locked package that apply would remove, or anything else, which apply keeps; show each to the user. Lists in temporaryFolderLeftovers each temporary folder the dry run could not remove, with the reason; show each to the user as a warning. Lists in integrationInputs each integration option Calavera filled in, such as github-repository-controls.defaultBranch, with where the value came from, and in inputWarnings input values that disagree, such as a protected branch that is not that default branch; show both to the user. Returns in result.recipe the recipe with every artifact input and integration input filled in; pass that recipe to apply_recipe after approval. When the current directory has no package.json of its own but a manifest above it was found, returns result.manifestDecision with the ancestor manifest and three choices, and plans nothing; show the choices to the user, never pick one, and pass the user's choice as manifestChoice to dry_run_apply and then apply_recipe.",
  apply_recipe:
    "Apply an approved Calavera recipe in the current project. Call only after presenting dry_run_apply output and receiving explicit user approval. Pass the recipe dry_run_apply returned in result.recipe: apply_recipe refuses an artifact input or an integration input, such as github-repository-controls.defaultBranch, that the recipe does not record. Pass force: true only when that dry run had it and the user agreed to lose each item in overwrites; it replaces only those items, and nothing without such a dry run. It installs the artifact versions the last dry_run_apply recorded in .calavera/tmp/apply-plan.json, and deletes that file, reported in result.consumedPlanPath. It stops, asking for a new dry run, when the recipe, force, an item to replace or remove, or the artifact lock changed since that dry run, or when a package copy it would write under .calavera/packages/ differs from the one the dry run computed; then call dry_run_apply again and ask the user to approve the new result before you retry. When managed is false, it removes Calavera's own files at its end, and removals says what happened to each; show the user each one that is kept or failed, with its reason. configWritten is null once the recipe is removed. Lists in temporaryFolderLeftovers each temporary folder Calavera could not remove after applying, with the reason; apply still finished, so show each to the user as a warning with its remedy.",
  download_recipe:
    "Download a Calavera recipe as calavera.config.json. Pass a recipe from compose_recipe, or omit recipe to download the current visible composer recipe.",
});

/**
 * The Node MCP server's compose_recipe description. Only that server reports artifactInputs and
 * integrationInputs, because a default such as the repository's default branch needs Git; the
 * Composer's browser tool uses recipeToolDescriptions.compose_recipe, which does not promise them.
 */
export const mcpComposeRecipeDescription = `${recipeToolDescriptions.compose_recipe} When a selected artifact declares inputs, the response lists them in artifactInputs with their defaults and where each default came from; confirm each value with the user and pass it as the artifact's inputs before dry_run_apply. integrationInputs lists the same for integration options Calavera suggests a value for, such as github-repository-controls.defaultBranch; pass a confirmed value in integrationOptions.`;

export const recipeToolInputDescriptions = Object.freeze({
  profile: "Base Calavera tooling profile.",
  profileFilter:
    "Optional profile filter. Omit it, or pass null or an empty string, to list every integration. A value that is not a profile ID lists no integrations.",
  packageManager: "Package manager used for dependency installation and generated scripts.",
  tools: "Integration IDs or labels. Omit to use the selected profile defaults from list_profiles.",
  integrationId: "Integration ID or label from list_integrations.",
  aiArtifactId: "AI artifact ID, source, or label from list_ai_artifacts.",
  aiArtifactTarget:
    "Optional target for hook and agent artifacts: the id of one of the artifact's targets from list_ai_artifacts.",
  aiArtifactInputs:
    'Values for the inputs the artifact declares, keyed by input name, such as { protectedBranch: "main" }. compose_recipe reports each declared input with its default; confirm the value with the user before dry_run_apply.',
  aiArtifacts: "Bundled AI skills, hooks, and agents to include in the recipe.",
  integrationOptions:
    "Options keyed by selected integration ID. Stylelint Baseline requires available, which is widely, newly, or a Baseline year, and accepts severity, warning by default or error; HTML Validate accepts quality, which is false to leave lint:html out of the generated quality script in a project without static HTML files; GitHub repository controls require repository identity and accept governance policy overrides; defaultBranch has no fixed default: record the repository's default branch, or let the apply dry run fill it in from the repository and report where the value came from; Stryker accepts testRunner, vitest by default or node:test for a project that tests with node:test, and, with node:test, testFiles, the globs the project's test script passes to node --test; Bombadil accepts serve, the command that serves the app, as a list of the command and its arguments with {port} where the port goes, which a project that Vite+ does not manage needs, and with it build, the command that builds the app, in the same form, and path, the path to explore, / by default: propose the commands from the project's own scripts and confirm them with the user, because the script Bombadil adds runs them.",
  artifactStatusConfig:
    "The recipe file path, relative to the project, as `artifacts status --config` names it.",
  checkUpdates:
    "Resolve each artifact on its channel in the npm registry to report available updates, as `artifacts status --check-updates` does. The lookup contacts the registry and writes nothing into the project.",
  baselineTarget: "Baseline target: widely, newly, or a supported fixed year.",
  baselineQuery:
    "Text used to search the CSS-focused Baseline feature catalog. Omit it, or pass null or an empty string, to list features without filtering.",
  baselineLimit:
    "Maximum number of Baseline feature search results, a positive integer. Any other value, such as null, uses the default of 20.",
  baselineFeatures: "One or more Baseline feature IDs used to calculate a recommendation.",
  recipe: "A Calavera recipe object.",
  packageManagerOverride:
    "Optional package manager override. In a Vite+-managed project it does not change the dev dependency install command, vp add -D, because Vite+ installs with the package manager the project pins.",
  config: "Recipe file path to write before applying.",
  writeConfig: "Write the approved recipe to the config path before applying.",
  noInstall: "Skip package manager dependency installation.",
  force:
    "Replace what apply otherwise stops on or keeps as the user's own: edited or unrecorded managed files and AI artifacts, and package.json scripts Calavera did not write. The user's version of each is lost unless they save a copy first. Pass it to dry_run_apply to get the whole list in overwrites, with both versions, and to apply_recipe only after the user has seen that list and agreed to lose each item on it. Never use it to keep an edit. inspect_project does not report AI artifacts, with or without it.",
  manifestChoice:
    "Only when the current directory has no package.json of its own but dry_run_apply returned manifestDecision: the choice the user made. create-here creates package.json here and applies with the ancestor's Vite+ verdict; apply-at-ancestor applies in the ancestor manifest's directory instead; abandon changes nothing. Never choose for the user. Omit it otherwise.",
  optionalDownloadRecipe:
    "Optional Calavera recipe object. When omitted, the current visible composer recipe is downloaded.",
});

/** @type {Record<string, string[]>} */
export const profileDefaults = {
  default: ["editorconfig", "stylelint", "stylelint-standard", "stylelint-baseline"],
  minimal: ["editorconfig"],
};

const profileIds = profileCatalog.map(({ id }) => id);
const packageManagerIds = packageManagerCatalog.map(({ id }) => id);

const profileSpecificIntegrations = {
  "react-doctor": ["default"],
};

/**
 * Profile ids removed by ADR-0011, kept only so that validation and `doctor` can name the
 * replacement. None of them is accepted anywhere.
 */
export const removedProfileReplacements = {
  modern: "default",
  classic: "default",
};

/**
 * @param {unknown} profile
 * @returns {asserts profile is string}
 */
export function assertKnownProfile(profile) {
  if (typeof profile === "string" && Object.hasOwn(removedProfileReplacements, profile)) {
    throw new Error(
      `Invalid profile: ${profile}. Allowed values: ${profileIds.join(", ")}. The ${profile} profile was removed; use ${removedProfileReplacements[profile]} instead.`,
    );
  }

  assertKnownValue("profile", profile, profileIds);
}

export const defaultScriptFlags = {
  lint: true,
  "lint:fix": true,
  quality: true,
};

function normalizedToken(value) {
  return value.trim().toLowerCase();
}

function integrationProfiles(id) {
  return profileSpecificIntegrations[id] ?? profileIds;
}

function integrationIdForInput(value, integrationOptions = integrationCatalog) {
  const token = normalizedToken(value);
  const match = integrationOptions.find(
    ({ id, label }) => normalizedToken(id) === token || normalizedToken(label) === token,
  );

  return match?.id;
}

function aiArtifactIdForInput(value) {
  const token = normalizedToken(value);
  const match = aiArtifactCatalog.find(
    ({ id, label, src }) =>
      normalizedToken(id) === token ||
      normalizedToken(label) === token ||
      normalizedToken(src) === token,
  );

  return match?.id;
}

export function normalizeAiTarget(target, index) {
  assertString(`aiArtifacts[${index}].target`, target);

  const normalizedTarget = target.trim();

  if (
    normalizedTarget === "." ||
    normalizedTarget === ".." ||
    normalizedTarget.includes("/") ||
    normalizedTarget.includes("\\")
  ) {
    throw new Error(
      `Invalid aiArtifacts[${index}].target: ${normalizedTarget}. Targets must be a single directory name without path separators or traversal.`,
    );
  }

  return normalizedTarget;
}

export function profileIdsForRecipe() {
  return [...profileIds];
}

export function packageManagerIdsForRecipe() {
  return [...packageManagerIds];
}

export function projectLocalCommandsForPackageManager(packageManager = "npm") {
  assertKnownValue("packageManager", packageManager, packageManagerIds);
  return projectLocalCommandCatalog[packageManager];
}

/**
 * A Calavera command as a person runs it in the project through `packageManager`'s runner, with
 * each token quoted for the shell.
 *
 * @param {string} packageManager
 * @param {string[]} positionals Command words and arguments, such as `["artifacts", "update", id]`.
 * @param {string[]} flags Options and their values, such as `["--tag", "next"]`.
 */
export function projectLocalCalaveraCommand(packageManager, positionals, flags) {
  return runnerCommand(projectLocalCommandsForPackageManager(packageManager), positionals, flags);
}

export function projectLocalCommandSteps(packageManager = "npm") {
  const commands = projectLocalCommandsForPackageManager(packageManager);

  return [
    {
      id: "agentBootstrap",
      label: "Optional agent bootstrap",
      command: commands.agentBootstrap,
      description: projectLocalCommandNotes.agentBootstrap,
    },
    {
      id: "applyDryRun",
      label: "Review recipe changes",
      command: commands.applyDryRun,
      description: projectLocalCommandNotes.applyDryRun,
    },
    {
      id: "applyRecipe",
      label: "Apply approved recipe",
      command: commands.applyRecipe,
      description: projectLocalCommandNotes.applyRecipe,
    },
    {
      id: "managedNew",
      label: "Create a new project that Calavera manages",
      command: commands.managedNew,
      description: projectLocalCommandNotes.managedNew,
    },
  ];
}

/**
 * The sentences the catalog description, `explain_recipe`, and the Composer add for an
 * integration, read from its catalog metadata: where it applies, whether it needs a project
 * that Vite+ manages, or a recorded serve command without one (ADR-0037 Decision 2), the script it
 * adds that `quality` does not run, and the platforms its tool runs on (ADR-0027 Decision 5).
 *
 * @param {{ id: string, appliesAt?: string, requiresVitePlus?: boolean, requiresVitePlusOrServeCommand?: boolean, standaloneScript?: string, existingCodeScript?: string, platforms?: string[] }} integration
 * @returns {string[]}
 */
function integrationNotes({
  id,
  appliesAt,
  requiresVitePlus,
  requiresVitePlusOrServeCommand,
  standaloneScript,
  existingCodeScript,
  platforms,
}) {
  return [
    appliesAt === "repository-root" && "Applies at the repository root.",
    requiresVitePlus && "Needs a project that Vite+ manages.",
    requiresVitePlusOrServeCommand &&
      `Needs a project that Vite+ manages, or the command that serves the app, recorded in integrationOptions.${id}.serve.`,
    standaloneScript && `Adds a ${standaloneScript} script, which quality does not run.`,
    existingCodeScript &&
      `Adds a ${existingCodeScript} script, which also checks existing files, so it, and quality with it, may fail until their findings are addressed.`,
    platforms?.length && `Its tool runs only on ${platformSentence(platforms)}.`,
    appliesAt === "package" &&
      "Applies in a single-package project or a workspace member, not at a workspace root.",
  ].filter((note) => typeof note === "string");
}

/** @param {Parameters<typeof integrationNotes>[0]} integration */
function integrationNoteSuffix(integration) {
  return integrationNotes(integration)
    .map((note) => ` ${note}`)
    .join("");
}

/**
 * A catalog entry with the texts that describe it to a person or an agent. The Composer also calls
 * it for an entry as an earlier CLI release had it.
 *
 * @param {(typeof integrationCatalog)[number]} integration
 */
export function describedIntegration(integration) {
  return {
    ...integration,
    statusLabel: integrationStatusLabels[integration.status],
    profiles: integrationProfiles(integration.id),
    notes: integrationNotes(integration),
    description: `${integration.summary} ${integration.label}. Category: ${integration.group}. Status: ${integration.status}.${integrationNoteSuffix(integration)}`,
  };
}

export function listIntegrationOptions(profile) {
  return integrationCatalog
    .map(describedIntegration)
    .filter((integration) => !profile || integration.profiles.includes(profile));
}

/**
 * The sentences the catalog description, `list_ai_artifacts`, and the Composer add for an AI
 * artifact, read from its catalog metadata: for the base Calavera skill, when the CLI's agent
 * bootstrap installs it (ADR-0026), and each integration an artifact requires (ADR-0036). Built the way `integrationNotes` is.
 *
 * @param {{ bootstrapRule?: { minimumCliVersion: string }, requiresIntegrations?: readonly string[] }} artifact
 * @returns {string[]}
 */
function aiArtifactNotes({ bootstrapRule, requiresIntegrations = [] }) {
  return [
    ...(bootstrapRule
      ? [
          "With --config, --new and --init install this skill only when the recipe selects it.",
          "Without --config, the agent bootstrap installs it.",
        ]
      : []),
    ...requiresIntegrations.map((id) => `Needs the ${id} integration in the same recipe.`),
  ];
}

export function listAiArtifactOptions() {
  return aiArtifactCatalog.map(
    ({
      id,
      type,
      src,
      group,
      label,
      status,
      targets = [],
      defaultTarget,
      packageName,
      compatibility,
      bootstrapRule,
      requiresIntegrations,
    }) => {
      const notes = aiArtifactNotes({ bootstrapRule, requiresIntegrations });
      return {
        id,
        type,
        src,
        label,
        group,
        status,
        targets: targets.map((target) => ({ id: target, label: AI_TARGET_LABELS[target] })),
        defaultTarget,
        packageName,
        compatibility,
        ...(bootstrapRule ? { bootstrapRule } : {}),
        ...(requiresIntegrations ? { requiresIntegrations } : {}),
        notes,
        description: `${label}. Type: ${type}. Package: ${packageName}, resolved only during explicit artifact installation and explicit artifact updates. Calavera compatibility: ${compatibility.calavera}. Legacy source: ${src}.${notes.map((note) => ` ${note}`).join("")}`,
      };
    },
  );
}

export function normalizeIntegrationInputs(integrationInputs, profile) {
  assertStringArray("tools", integrationInputs);

  const integrationOptions = profile ? listIntegrationOptions(profile) : integrationCatalog;

  return integrationInputs.map(
    (value) => integrationIdForInput(value, integrationOptions) ?? value,
  );
}

export function normalizeAiArtifactInputs(artifactInputs = []) {
  assertObjectArray("aiArtifacts", artifactInputs);

  /** @type {Map<string, number>} */
  const firstIndexById = new Map();

  return artifactInputs.map((item, index) => {
    assertString(`aiArtifacts[${index}].id`, item.id);

    const id = aiArtifactIdForInput(item.id) ?? item.id;
    const artifact = aiArtifactCatalog.find((candidate) => candidate.id === id);

    if (!artifact) {
      throw new Error(
        `Invalid aiArtifacts[${index}].id: ${item.id}. Use artifact IDs, labels, or sources from list_ai_artifacts.`,
      );
    }

    if (firstIndexById.has(id)) {
      throw new Error(
        `Invalid aiArtifacts[${index}].id: duplicate artifact id "${id}", already selected at aiArtifacts[${firstIndexById.get(id)}]. Select each artifact once.`,
      );
    }
    firstIndexById.set(id, index);

    let target;

    if (item.target !== undefined) {
      target = normalizeAiTarget(item.target, index);
    }

    if (artifact.type === "skill" && item.target !== undefined) {
      throw new Error(`Invalid aiArtifacts[${index}].target: skill artifacts do not use target.`);
    }

    // An empty target falls back to the default target below, so only a named one is checked.
    if (target) {
      assertSupportedTarget(artifact, target, index, id);
    }

    return {
      id,
      target: artifact.defaultTarget ? target || artifact.defaultTarget : undefined,
      ...(item.inputs !== undefined
        ? { inputs: normalizeAiArtifactInputValues(item.inputs, artifact, index) }
        : {}),
    };
  });
}

/**
 * Refuses artifact inputs that are not an object of values keyed by input name.
 *
 * @param {unknown} inputs
 * @param {number} index The artifact's position in aiArtifacts.
 */
function assertAiArtifactInputsObject(inputs, index) {
  if (!isPlainObject(inputs)) {
    throw new Error(
      `Invalid aiArtifacts[${index}].inputs: expected an object of input values keyed by input name.`,
    );
  }
}

/**
 * The refusal of a tool input part that only the Node.js MCP server can serve, such as the artifact
 * `inputs` of `compose_recipe` (ADR-0018, Decision 4). The Composer's WebMCP handlers give it,
 * because the browser cannot check those values.
 *
 * @param {string} path Where the input names the part, such as aiArtifacts[0].inputs.
 */
export function nodeOnlyInputMessage(path) {
  return `Invalid ${path}: only the Calavera MCP server accepts this field, because checking it needs Node.js. Leave it out of the Composer's tool call, or call the MCP server's tool of the same name.`;
}

/**
 * Checks the names and the shape of recorded input values. The value's own check, such as a valid
 * branch name, needs Git, so the CLI runs it before apply plans anything.
 */
function normalizeAiArtifactInputValues(inputs, artifact, index) {
  assertAiArtifactInputsObject(inputs, index);

  for (const [name, value] of Object.entries(inputs)) {
    if (!Object.hasOwn(artifact.inputs ?? {}, name)) {
      throw new Error(
        `Invalid aiArtifacts[${index}].inputs.${name}: ${artifact.id} declares no input with that name.`,
      );
    }
    assertString(`aiArtifacts[${index}].inputs.${name}`, value);
    if (value.trim() === "") {
      throw new Error(`Invalid aiArtifacts[${index}].inputs.${name}: the value is empty.`);
    }
  }

  return { ...inputs };
}

export function aiArtifactRecipeItems(artifactInputs = []) {
  return normalizeAiArtifactInputs(artifactInputs).map(({ id, target, inputs }) => {
    const artifact = aiArtifactCatalog.find((candidate) => candidate.id === id);
    const item = { id };

    if (artifact.defaultTarget) {
      item.target = target ?? artifact.defaultTarget;
    }

    if (inputs && Object.keys(inputs).length > 0) {
      item.inputs = inputs;
    }

    return item;
  });
}

export function validateRecipeCompositionInput({
  profile,
  packageManager = "npm",
  tools,
  aiArtifacts,
  integrationOptions,
} = {}) {
  assertKnownProfile(profile);
  assertKnownValue("packageManager", packageManager, packageManagerIds);

  const allowedIntegrationIds = listIntegrationOptions(profile).map(({ id }) => id);
  const integrationIds = tools
    ? normalizeIntegrationInputs(tools, profile)
    : [...profileDefaults[profile]];
  const invalidIntegrationIds = integrationIds.filter((id) => !allowedIntegrationIds.includes(id));

  if (invalidIntegrationIds.length > 0) {
    throw new Error(
      `Invalid tools for the ${profile} profile: ${invalidIntegrationIds.join(", ")}. Use tool IDs or labels from list_integrations. Allowed IDs: ${allowedIntegrationIds.join(", ")}.`,
    );
  }

  const normalizedOptions = normalizeIntegrationOptions(integrationOptions, integrationIds);
  const normalizedAiArtifacts = aiArtifacts ? normalizeAiArtifactInputs(aiArtifacts) : undefined;
  assertRequiredIntegrations(
    integrationIds,
    (normalizedAiArtifacts ?? []).map(({ id }) => id),
  );

  return {
    profile,
    packageManager,
    tools: integrationIds,
    aiArtifacts: normalizedAiArtifacts,
    integrationOptions: normalizedOptions,
  };
}

export function composeRecipe(configurationInput = {}) {
  const { profile, packageManager, tools, aiArtifacts, integrationOptions } =
    validateRecipeCompositionInput(configurationInput);

  return buildRecipe(
    profile,
    tools,
    packageManager,
    aiArtifacts ? aiArtifactRecipeItems(aiArtifacts) : [],
    integrationOptions,
  );
}

export function resolveRecipeIntegrations(recipe) {
  const selected = new Set(recipe.integrations ?? []);
  const queue = [...selected];

  for (let index = 0; index < queue.length; index += 1) {
    const integration = integrationCatalog.find(({ id }) => id === queue[index]);

    for (const includedId of integration?.includes ?? []) {
      if (!selected.has(includedId)) {
        selected.add(includedId);
        queue.push(includedId);
      }
    }
  }

  return integrationCatalog.filter((integration) => selected.has(integration.id));
}

/** The refusal for a recipe that selects the repository controls integration without its options. */
const REPOSITORY_CONTROLS_OPTIONS_REQUIRED =
  "integrationOptions.github-repository-controls is required when the github-repository-controls integration is selected.";

export function normalizeIntegrationOptions(integrationOptions, integrationIds) {
  const resolvedIds = new Set(
    resolveRecipeIntegrations({ integrations: integrationIds }).map(({ id }) => id),
  );
  if (integrationOptions === undefined) {
    if (resolvedIds.has(GITHUB_REPOSITORY_CONTROLS_ID)) {
      throw new Error(REPOSITORY_CONTROLS_OPTIONS_REQUIRED);
    }
    return undefined;
  }

  assertPlainObject("integrationOptions", integrationOptions);
  const supportedIds = [
    "stylelint-baseline",
    "html-validate",
    GITHUB_REPOSITORY_CONTROLS_ID,
    STRYKER_ID,
    BOMBADIL_ID,
  ];
  const unknownIds = Object.keys(integrationOptions).filter((id) => !supportedIds.includes(id));

  if (unknownIds.length > 0) {
    throw new Error(`Unknown integrationOptions: ${unknownIds.join(", ")}.`);
  }

  const normalized = {};

  if (Object.hasOwn(integrationOptions, "stylelint-baseline")) {
    if (!resolvedIds.has("stylelint-baseline")) {
      throw new Error(
        "integrationOptions.stylelint-baseline requires the stylelint-baseline integration.",
      );
    }

    const options = integrationOptions["stylelint-baseline"];
    assertPlainObject("integrationOptions.stylelint-baseline", options);
    const unknownFields = Object.keys(options).filter(
      (field) => field !== "available" && field !== "severity",
    );

    if (unknownFields.length > 0) {
      throw new Error(
        `Unknown integrationOptions.stylelint-baseline fields: ${unknownFields.join(", ")}.`,
      );
    }

    const available = normalizeBaselineTarget(options.available);
    const severity = options.severity ?? STYLELINT_BASELINE_SEVERITIES[0];

    if (!STYLELINT_BASELINE_SEVERITIES.includes(severity)) {
      throw new Error("Stylelint Baseline severity must be warning or error.");
    }

    normalized["stylelint-baseline"] = { available, severity };
  }

  if (Object.hasOwn(integrationOptions, "html-validate")) {
    if (!resolvedIds.has("html-validate")) {
      throw new Error("integrationOptions.html-validate requires the html-validate integration.");
    }

    const options = integrationOptions["html-validate"];
    assertPlainObject("integrationOptions.html-validate", options);
    const unknownFields = Object.keys(options).filter((field) => field !== "quality");

    if (unknownFields.length > 0) {
      throw new Error(
        `Unknown integrationOptions.html-validate fields: ${unknownFields.join(", ")}.`,
      );
    }

    const quality = options.quality ?? true;

    if (typeof quality !== "boolean") {
      throw new Error("integrationOptions.html-validate.quality must be a boolean.");
    }

    // Only the non-default choice is recorded, so a recipe that keeps lint:html
    // in quality stays valid for a CLI release that predates the option.
    if (!quality) {
      normalized["html-validate"] = { quality };
    }
  }

  if (Object.hasOwn(integrationOptions, GITHUB_REPOSITORY_CONTROLS_ID)) {
    if (!resolvedIds.has(GITHUB_REPOSITORY_CONTROLS_ID)) {
      throw new Error(
        "integrationOptions.github-repository-controls requires the github-repository-controls integration.",
      );
    }
    // The default is omitted from the recipe, so a recipe that keeps it still works with a
    // published CLI that does not know the option and rejects unknown fields.
    const { requireCodeqlResults, ...repositoryControls } =
      normalizeGithubRepositoryControlsOptions(integrationOptions[GITHUB_REPOSITORY_CONTROLS_ID]);
    normalized[GITHUB_REPOSITORY_CONTROLS_ID] = requireCodeqlResults
      ? repositoryControls
      : { ...repositoryControls, requireCodeqlResults };
  } else if (resolvedIds.has(GITHUB_REPOSITORY_CONTROLS_ID)) {
    throw new Error(REPOSITORY_CONTROLS_OPTIONS_REQUIRED);
  }

  if (Object.hasOwn(integrationOptions, STRYKER_ID)) {
    if (!resolvedIds.has(STRYKER_ID)) {
      throw new Error(`integrationOptions.${STRYKER_ID} requires the ${STRYKER_ID} integration.`);
    }
    const strykerOptions = normalizeStrykerOptions(integrationOptions[STRYKER_ID]);
    if (strykerOptions) {
      normalized[STRYKER_ID] = strykerOptions;
    }
  }

  if (Object.hasOwn(integrationOptions, BOMBADIL_ID)) {
    if (!resolvedIds.has(BOMBADIL_ID)) {
      throw new Error(`integrationOptions.${BOMBADIL_ID} requires the ${BOMBADIL_ID} integration.`);
    }
    normalized[BOMBADIL_ID] = normalizeBombadilOptions(integrationOptions[BOMBADIL_ID]);
  }

  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

/**
 * The integrations that the selected artifacts require and `integrationIds` does not select, read
 * from the artifact catalog. An integration that another one includes counts as selected.
 *
 * @param {readonly string[]} integrationIds
 * @param {readonly string[]} artifactIds Catalog artifact IDs.
 * @returns {{ artifactId: string, integrationId: string }[]}
 */
export function missingRequiredIntegrations(integrationIds, artifactIds) {
  const selected = new Set(
    resolveRecipeIntegrations({ integrations: integrationIds }).map(({ id }) => id),
  );

  return artifactIds.flatMap((artifactId) =>
    (aiArtifactCatalog.find(({ id }) => id === artifactId)?.requiresIntegrations ?? [])
      .filter((integrationId) => !selected.has(integrationId))
      .map((integrationId) => ({ artifactId, integrationId })),
  );
}

/**
 * @param {readonly string[]} integrationIds
 * @param {readonly string[]} artifactIds
 */
function assertRequiredIntegrations(integrationIds, artifactIds) {
  const problems = missingRequiredIntegrations(integrationIds, artifactIds).map(
    ({ artifactId, integrationId }) =>
      `${artifactId} needs the ${integrationId} integration, which is not selected. Add ${integrationId} to the integrations, or remove ${artifactId}.`,
  );

  if (problems.length > 0) {
    throw new Error(problems.join(" "));
  }
}

export function explainRecipeIntegrations(recipe) {
  const selected = new Set(recipe.integrations ?? []);
  const defaults = new Set(profileDefaults[recipe.profile] ?? []);
  const reasons = new Map();

  for (const id of selected) {
    reasons.set(
      id,
      defaults.has(id)
        ? `Included by the ${recipe.profile} profile defaults.`
        : "Explicitly selected in the recipe.",
    );
  }

  for (const integration of integrationCatalog) {
    if (!selected.has(integration.id)) {
      continue;
    }

    for (const includedId of integration.includes ?? []) {
      if (!reasons.has(includedId)) {
        reasons.set(includedId, `Included because ${integration.label} requires it.`);
      }
    }
  }

  return resolveRecipeIntegrations(recipe).map((integration) => ({
    id: integration.id,
    label: integration.label,
    summary: integration.summary,
    homepage: integration.homepage,
    group: integration.group,
    status: integration.status,
    reason: `${reasons.get(integration.id) ?? "Selected by the composed recipe."}${integrationNoteSuffix(integration)}`,
  }));
}

/**
 * @param {any} recipe Unchecked input, which this function is what checks.
 * @param {{ artifactsOnly?: boolean }} [scope] With `artifactsOnly`, as `artifacts install` and
 *   `artifacts update` check a recipe, an integration that an artifact requires may be missing,
 *   because those commands install no integrations and report it instead (ADR-0036, Decision 6).
 */
export function validateRecipe(recipe, { artifactsOnly = false } = {}) {
  if (recipe === null || typeof recipe !== "object" || Array.isArray(recipe)) {
    throw new TypeError("Recipe must be an object.");
  }

  const allowedKeys = new Set([
    "$schema",
    "version",
    "profile",
    "packageManager",
    "integrations",
    "integrationOptions",
    "scripts",
    "ai",
  ]);
  const unknownKeys = Object.keys(recipe).filter((key) => !allowedKeys.has(key));
  if (unknownKeys.length > 0) {
    throw new Error(`Unknown recipe properties: ${unknownKeys.join(", ")}.`);
  }
  if (recipe.version !== 1) {
    throw new Error("Recipe version must be 1.");
  }

  assertKnownProfile(recipe.profile);
  assertKnownValue("packageManager", recipe.packageManager, packageManagerIds);
  assertStringArray("integrations", recipe.integrations);
  if (!isPlainObject(recipe.scripts)) {
    throw new Error("Recipe scripts must be an object.");
  }
  for (const [name, enabled] of Object.entries(recipe.scripts)) {
    if (typeof enabled !== "boolean") {
      throw new Error(`Recipe script ${name} must be a boolean.`);
    }
  }

  const knownIntegrationIds = integrationCatalog.map(({ id }) => id);
  const unknownIntegrationIds = recipe.integrations.filter(
    (id) => !knownIntegrationIds.includes(id),
  );

  if (unknownIntegrationIds.length > 0) {
    throw new Error(`Unknown integrations: ${unknownIntegrationIds.join(", ")}.`);
  }

  const normalizedIntegrationOptions = normalizeIntegrationOptions(
    recipe.integrationOptions,
    recipe.integrations,
  );
  if (normalizedIntegrationOptions !== undefined) {
    recipe.integrationOptions = normalizedIntegrationOptions;
  } else if (Object.hasOwn(recipe, "integrationOptions")) {
    delete recipe.integrationOptions;
  }

  if (Object.hasOwn(recipe, "ai")) {
    assertObjectArray("ai", recipe.ai);
    const artifactIds = normalizeAiItems(recipe.ai).map(({ catalogId }) => catalogId);
    // Last, so that an unknown integration or AI item is reported as itself.
    if (!artifactsOnly) assertRequiredIntegrations(recipe.integrations, artifactIds);
  }

  return recipe;
}

export function recipeWorkflow({ browser = false } = {}) {
  return browser ? [...webMcpToolNames] : [...standardMcpToolNames];
}

export function listProfilesResponse(options = {}) {
  return {
    profiles: profileCatalog.map(({ id, label, description }) => ({
      id,
      label,
      description,
      defaultIntegrations: [...profileDefaults[id]],
    })),
    packageManagers: packageManagerCatalog,
    workflow: recipeWorkflow(options),
  };
}

export function listIntegrationsResponse({ profile } = {}) {
  // ADR-0011: a removed profile ID is refused with a message that names its replacement, instead of
  // being read as a filter that matches no integration.
  if (typeof profile === "string" && Object.hasOwn(removedProfileReplacements, profile)) {
    assertKnownProfile(profile);
  }
  return {
    // A falsy profile, such as "" or false, filters nothing, so the response reports no filter.
    profile: profile || null,
    integrations: listIntegrationOptions(profile),
  };
}

export function describeIntegrationResponse(id) {
  const token = normalizedToken(String(id));
  const integration = listIntegrationOptions().find(
    ({ id: candidateId, label }) =>
      normalizedToken(candidateId) === token || normalizedToken(label) === token,
  );

  if (!integration) {
    throw new Error(`Unknown integration: ${String(id)}.`);
  }

  return integration;
}

export function composeRecipeResponse(configurationInput = {}, options = {}) {
  return {
    recipe: composeRecipe(configurationInput),
    workflow: recipeWorkflow(options),
  };
}

export function validateRecipeResponse(recipe) {
  try {
    validateRecipe(recipe);
    return { ok: true, recipe };
  } catch (error) {
    return {
      ok: false,
      errors: [error instanceof Error ? error.message : String(error)],
    };
  }
}

export function dependencyListForRecipe(recipe) {
  return [
    ...new Set(
      resolveRecipeIntegrations(recipe).flatMap((integration) =>
        integrationDependencies(integration, recipe.integrationOptions),
      ),
    ),
  ];
}

export function explainRecipeResponse(recipeInput) {
  const recipe = validateRecipe(recipeInput);

  return {
    integrations: explainRecipeIntegrations(recipe),
    integrationOptions: recipe.integrationOptions ?? {},
    dependencies: dependencyListForRecipe(recipe),
    aiArtifacts: listAiArtifactOptions().filter((artifact) =>
      Array.isArray(recipe.ai)
        ? // #1024: validation trims a legacy type and src, so the comparison trims them too.
          recipe.ai.some(
            (item) => item.type?.trim() === artifact.type && item.src.trim() === artifact.src,
          ) || recipe.ai.some((item) => item.id === artifact.id)
        : false,
    ),
  };
}

export function catalogResponse(currentConfiguration) {
  return {
    profiles: profileCatalog.map(({ id, label, description }) => ({
      id,
      label,
      description,
      defaultIntegrations: profileDefaults[id],
    })),
    packageManagers: packageManagerCatalog,
    integrations: listIntegrationOptions(),
    aiArtifacts: listAiArtifactOptions(),
    toolInput: {
      accepts:
        "Use either an integration id or its label in the compose_recipe tools array. Matching is case-insensitive.",
      examples: ["editorconfig", "Stylelint", "JSX-A11y"],
    },
    defaults: profileDefaults,
    currentConfiguration,
  };
}

export function aiArtifactsResponse(currentConfiguration = []) {
  return {
    defaultTarget: DEFAULT_AI_TARGET,
    artifactTypes: aiArtifactTypes,
    artifacts: listAiArtifactOptions(),
    input: {
      accepts:
        "Use artifact IDs, labels, or sources in compose_recipe aiArtifacts. Add target, an id from the artifact's targets, for hook and agent artifacts when the default target is not correct.",
      examples: [
        { id: "skill-frontend-engineering" },
        { id: "hooks/block-dangerous-commands", target: "claude-code" },
        { id: "Technical devil's advocate", target: "claude-code" },
      ],
    },
    currentConfiguration,
  };
}

export function listAiArtifactsResponse(currentConfiguration = []) {
  return aiArtifactsResponse(currentConfiguration);
}

/**
 * @param {string} profile
 * @param {string[]} integrations
 * @param {PackageManager} [packageManager]
 * @param {{ type: string, src: string, target?: string }[]} [ai]
 * @param {Record<string, unknown>} [integrationOptions]
 */
export function buildRecipe(
  profile,
  integrations,
  packageManager = "npm",
  ai = [],
  integrationOptions,
) {
  const recipe = {
    $schema: CONFIG_SCHEMA_URL,
    version: 1,
    profile,
    packageManager,
    integrations,
    scripts: { ...defaultScriptFlags },
  };

  if (ai.length > 0) {
    recipe.ai = ai;
  }

  const normalizedOptions = normalizeIntegrationOptions(integrationOptions, integrations);
  if (normalizedOptions) {
    recipe.integrationOptions = normalizedOptions;
  }

  return recipe;
}
