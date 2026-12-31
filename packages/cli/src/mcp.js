// @ts-check
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import packageJson from "../package.json" with { type: "json" };
import * as z from "zod";
import {
  baselineMetadata,
  describeBaselineTarget,
  listBaselineTargets,
  recommendBaselineTarget,
  searchBaselineFeatures,
} from "@schalkneethling/calavera-baseline-core";
import { unsupportedYarnVersion } from "@schalkneethling/calavera-artifact-core/registry";

import { readArtifactStatus } from "./artifact-lifecycle.js";
import {
  applyRecipeObject,
  inspectProject,
  reportVitePlus,
  unsupportedYarnMessage,
} from "./index.js";
import {
  CONFIG_FILE,
  composeRecipeResponse,
  describeIntegrationResponse,
  explainRecipeResponse,
  listAiArtifactsResponse,
  listIntegrationsResponse,
  listProfilesResponse,
  mcpComposeRecipeDescription,
  recipeToolDescriptions,
  recipeToolInputDescriptions,
  validateRecipe,
  validateRecipeResponse,
} from "./recipe.js";
import {
  mcpOnlyToolSchemas,
  packageManagerSchema,
  recipeSchema,
  sharedToolSchemas,
} from "./tool-schemas.js";
import { describeArtifactInputs } from "./ai/artifact-inputs.js";
import { isUnfinished } from "./footprint-cleanup.js";
import { describeIntegrationInputs } from "./integration-inputs.js";
import { manifestChoices, pathAtAncestor } from "./manifest-decision.js";
import { IGNORE_NAME, TRANSIENT_ROOT } from "./transient-folder.js";
import { assertKnownValue, assertPlainObject, assertStringArray } from "./utils/assertions.js";
import { errorChain, fallbackErrorText, formatErrorChain } from "./utils/error-chain.js";
import { redactSecrets } from "./utils/redact.js";
import { assertWorkspacePath, fileExists } from "./utils/fs.js";

/**
 * @typedef {import("./index.js").PackageManager} PackageManager
 * @typedef {import("./index.js").Recipe} Recipe
 * @typedef {import("./artifact-lifecycle.js").ArtifactServices} ArtifactServices
 * @typedef {import("./manifest-decision.js").ManifestChoice} ManifestChoice
 */

const SERVER_NAME = "create-project-calavera";
const SERVER_VERSION = packageJson.version;
const SERVER_INSTRUCTIONS =
  "Compose Calavera recipes for the current project. inspect_project and dry_run_apply report in managed whether Calavera manages the project. When it does not, apply_recipe installs the tooling and then removes Calavera's own files, including the recipe and this server's registration, so tell the user that before they approve; only create-project-calavera --managed --new, which the user runs, creates a project that Calavera manages. Start with inspect_project, list_profiles, list_integrations, describe_integration when details are needed, and list_ai_artifacts to discover valid IDs, then call compose_recipe, validate_recipe, explain_recipe, and dry_run_apply. Call artifact_status to see whether the project's agent artifacts are installed, edited, or have updates. Present the dry-run summary to the user and call apply_recipe only after explicit approval.";

const packageManagerOverrideSchema = packageManagerSchema
  .optional()
  .describe(recipeToolInputDescriptions.packageManagerOverride);
const manifestChoiceSchema = z
  .enum(manifestChoices)
  .optional()
  .describe(recipeToolInputDescriptions.manifestChoice);
const forceSchema = z.boolean().default(false).describe(recipeToolInputDescriptions.force);

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

/** The dry run a refusal of the apply plan, or of a planned artifact version, names (ADR-0024). */
const DRY_RUN_TOOL = "dry_run_apply";

/** What a stop about an overwrite tells the agent to call (ADR-0031, Decision 6). */
const overwriteTools = {
  forceDryRun: `${DRY_RUN_TOOL} with force: true`,
  plainDryRun: `${DRY_RUN_TOOL} without force`,
  forceApply: "apply_recipe with force: true",
  plainApply: "apply_recipe without force",
};

const toolAnnotations = {
  read: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
  // ADR-0024, Decision 6 (owner decision of 2026-12-01 on #613): the dry run writes the apply
  // plan, and its folder's .gitignore, when the recipe selects an artifact or force would replace
  // something (ADR-0031), and replaces or deletes an earlier plan, so it is not read-only and not
  // idempotent, but it destroys nothing. It resolves unlocked artifacts from the registry.
  dryRun: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: false,
    openWorldHint: true,
  },
  // #1052: reads the project like `read`, but a call with `checkUpdates` contacts the npm registry
  // (ADR-0018 Decision 3).
  readRegistry: {
    readOnlyHint: true,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: true,
  },
  apply: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: false,
    openWorldHint: true,
  },
};

/**
 * @typedef {{
 *   description: string,
 *   inputSchema: z.ZodObject,
 *   outputSchema?: z.ZodObject,
 *   annotations: typeof toolAnnotations.read | typeof toolAnnotations.dryRun | typeof toolAnnotations.readRegistry | typeof toolAnnotations.apply,
 * }} ToolConfig
 */

/** @type {Record<string, ToolConfig>} */
const toolConfigs = {
  list_profiles: {
    description: recipeToolDescriptions.list_profiles,
    inputSchema: sharedToolSchemas.list_profiles.input,
    annotations: toolAnnotations.read,
  },
  inspect_project: {
    description: recipeToolDescriptions.inspect_project,
    inputSchema: z.strictObject({
      recipe: recipeSchema.optional().describe(recipeToolInputDescriptions.recipe),
      force: forceSchema,
    }),
    annotations: toolAnnotations.read,
  },
  list_integrations: {
    description: recipeToolDescriptions.list_integrations,
    inputSchema: sharedToolSchemas.list_integrations.input,
    outputSchema: sharedToolSchemas.list_integrations.output,
    annotations: toolAnnotations.read,
  },
  describe_integration: {
    description: recipeToolDescriptions.describe_integration,
    inputSchema: sharedToolSchemas.describe_integration.input,
    outputSchema: sharedToolSchemas.describe_integration.output,
    annotations: toolAnnotations.read,
  },
  list_ai_artifacts: {
    description: recipeToolDescriptions.list_ai_artifacts,
    inputSchema: sharedToolSchemas.list_ai_artifacts.input,
    annotations: toolAnnotations.read,
  },
  list_baseline_targets: {
    description: recipeToolDescriptions.list_baseline_targets,
    inputSchema: sharedToolSchemas.list_baseline_targets.input,
    annotations: toolAnnotations.read,
  },
  describe_baseline_target: {
    description: recipeToolDescriptions.describe_baseline_target,
    inputSchema: sharedToolSchemas.describe_baseline_target.input,
    annotations: toolAnnotations.read,
  },
  search_baseline_features: {
    description: recipeToolDescriptions.search_baseline_features,
    inputSchema: sharedToolSchemas.search_baseline_features.input,
    annotations: toolAnnotations.read,
  },
  recommend_baseline_target: {
    description: recipeToolDescriptions.recommend_baseline_target,
    inputSchema: sharedToolSchemas.recommend_baseline_target.input,
    annotations: toolAnnotations.read,
  },
  compose_recipe: {
    description: mcpComposeRecipeDescription,
    inputSchema: sharedToolSchemas.compose_recipe.input,
    annotations: toolAnnotations.read,
  },
  validate_recipe: {
    description: recipeToolDescriptions.validate_recipe,
    inputSchema: sharedToolSchemas.validate_recipe.input,
    annotations: toolAnnotations.read,
  },
  explain_recipe: {
    description: recipeToolDescriptions.explain_recipe,
    inputSchema: sharedToolSchemas.explain_recipe.input,
    annotations: toolAnnotations.read,
  },
  dry_run_apply: {
    description: recipeToolDescriptions.dry_run_apply,
    inputSchema: z.strictObject({
      recipe: recipeSchema,
      packageManager: packageManagerOverrideSchema,
      config: z.string().default(CONFIG_FILE).describe(recipeToolInputDescriptions.config),
      writeConfig: z.boolean().default(true).describe(recipeToolInputDescriptions.writeConfig),
      force: forceSchema,
      manifestChoice: manifestChoiceSchema,
    }),
    // Loose, as the integration output schema in tool-schemas.js is: the result carries more than
    // this declares, and a strict object is advertised with additionalProperties: false.
    outputSchema: z.object({
      approvalBoundary: z.string(),
      result: z.looseObject({
        autoInstalledArtifacts: z
          .array(
            z.looseObject({
              id: z.string().describe("The catalog ID of the artifact."),
              version: z.string().describe("The version apply locks."),
              filesAlreadyMatch: z
                .boolean()
                .describe(
                  'True when the files in the project already match the payload apply locks, so apply writes none of the artifact\'s outputs. Apply still locks the version, stores the package under .calavera/packages, and records the artifact in .calavera/state.json. The `changes` entries with `type: "unchanged"` name those files.',
                ),
            }),
          )
          .describe(
            "Selected artifacts without a lock entry, which apply installs and locks before it applies the recipe.",
          ),
        wiringChanges: z
          .array(
            z.looseObject({
              skippedLines: z
                .array(z.looseObject({ line: z.string() }))
                .optional()
                .describe(
                  "The hook line, when the script already holds it outside Calavera's blocks. Apply leaves it to the user and writes no block for it.",
                ),
            }),
          )
          .describe("Each hook line and Claude Code hook group apply writes, keeps, or removes."),
        ignoreChanges: z
          .array(
            z.looseObject({
              skippedLines: z
                .array(
                  z.looseObject({
                    line: z.string(),
                    negatedBy: z
                      .string()
                      .optional()
                      .describe(
                        "The later line, ! and the same pattern, that negates this one, so Git does not ignore the path.",
                      ),
                  }),
                )
                .optional()
                .describe(
                  "The lines .gitignore already holds outside Calavera's blocks. Apply does not add them again.",
                ),
            }),
          )
          .describe(
            "The lines each integration, and the artifact cache, adds to or removes from .gitignore and .htmlvalidateignore.",
          ),
        planPath: z
          .string()
          .optional()
          .describe(
            "The absolute path of .calavera/tmp/apply-plan.json, the plan the dry run wrote, which records the artifact versions apply_recipe installs, the items force replaces, and the items it removes; present only when the recipe selects an artifact, or `overwrites` or `removals` is not empty.",
          ),
        managed: z
          .boolean()
          .optional()
          .describe(
            "Whether Calavera manages the project. When false, apply_recipe installs the tooling and then removes Calavera's own files, those it writes itself included. Absent when manifestDecision leaves nothing planned.",
          ),
        managedBy: z
          .string()
          .optional()
          .describe("The other folder of the workspace that makes Calavera manage this one."),
        removals: z
          .array(
            z.looseObject({
              kind: z.string(),
              path: z.string(),
              outcome: z
                .string()
                .describe(
                  "planned for an item apply_recipe removes, or kept, with a reason, for one that Calavera cannot read.",
                ),
              reason: z.string().optional(),
            }),
          )
          .optional()
          .describe(
            "Present when managed is false: each of Calavera's own files that is in the project now and that apply_recipe removes once the tooling is installed.",
          ),
      }),
    }),
    annotations: toolAnnotations.dryRun,
  },
  artifact_status: {
    description: recipeToolDescriptions.artifact_status,
    inputSchema: mcpOnlyToolSchemas.artifact_status.input,
    outputSchema: mcpOnlyToolSchemas.artifact_status.output,
    annotations: toolAnnotations.readRegistry,
  },
  apply_recipe: {
    description: recipeToolDescriptions.apply_recipe,
    inputSchema: z.strictObject({
      recipe: recipeSchema,
      packageManager: packageManagerOverrideSchema,
      config: z.string().default(CONFIG_FILE).describe(recipeToolInputDescriptions.config),
      writeConfig: z.boolean().default(true).describe(recipeToolInputDescriptions.writeConfig),
      noInstall: z.boolean().default(false).describe(recipeToolInputDescriptions.noInstall),
      force: forceSchema,
      manifestChoice: manifestChoiceSchema,
    }),
    annotations: toolAnnotations.apply,
  },
};

/**
 * @param {unknown} input
 * @param {string} toolName
 * @returns {Record<string, unknown>}
 */
function assertToolInput(input, toolName) {
  assertPlainObject(`${toolName} input`, input);
  return input;
}

/**
 * @param {unknown} value
 * @returns {Recipe}
 */
function assertRecipeInput(value) {
  validateRecipe(value);
  return /** @type {Recipe} */ (value);
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
function optionalForce(value) {
  if (value !== undefined && typeof value !== "boolean") {
    throw new Error("force must be a boolean.");
  }

  return value === true;
}

/**
 * Refuses an input a strict tool does not declare, as the server's schema check does, so a call
 * never succeeds while ignoring what it asked for (ADR-0031, Decision 2).
 *
 * @param {Record<string, unknown>} args
 * @param {string} toolName
 */
function assertDeclaredInputs(args, toolName) {
  const declared = toolConfigs[toolName]?.inputSchema.shape ?? {};
  const unknown = Object.keys(args).filter((name) => !Object.hasOwn(declared, name));
  if (unknown.length > 0) {
    throw new Error(
      `${toolName} has no input named ${unknown.map((name) => JSON.stringify(name)).join(", ")}. Its inputs are: ${Object.keys(declared).join(", ")}.`,
    );
  }
}

/**
 * @param {unknown} value
 * @returns {ManifestChoice | undefined}
 */
function optionalManifestChoice(value) {
  if (value === undefined) {
    return undefined;
  }

  assertKnownValue("manifestChoice", value, [...manifestChoices]);
  return /** @type {ManifestChoice} */ (value);
}

/**
 * @param {unknown} requestedPath
 */
async function projectConfigPath(requestedPath) {
  return assertWorkspacePath(
    typeof requestedPath === "string" ? requestedPath : CONFIG_FILE,
    process.cwd(),
    "apply_recipe config path",
  );
}

function listProfilesTool() {
  return listProfilesResponse();
}

/**
 * @param {Record<string, unknown>} args
 */
async function inspectProjectTool(args) {
  const recipe = args.recipe === undefined ? undefined : assertRecipeInput(args.recipe);
  return inspectProject(recipe, { force: optionalForce(args.force) });
}

/**
 * @param {Record<string, unknown>} args
 */
function listIntegrationsTool(args) {
  return listIntegrationsResponse({ profile: /** @type {string | undefined} */ (args.profile) });
}

/**
 * @param {Record<string, unknown>} args
 */
function describeIntegrationTool(args) {
  return describeIntegrationResponse(args.id);
}

function listAiArtifactsTool() {
  return listAiArtifactsResponse();
}

function listBaselineTargetsTool() {
  return { metadata: baselineMetadata, targets: listBaselineTargets() };
}

/** @param {Record<string, unknown>} args */
function describeBaselineTargetTool(args) {
  return describeBaselineTarget(args.target);
}

/** @param {Record<string, unknown>} args */
function searchBaselineFeaturesTool(args) {
  const limit = typeof args.limit === "number" ? args.limit : undefined;
  return {
    metadata: baselineMetadata,
    features: searchBaselineFeatures(args.query, { limit }),
  };
}

/** @param {Record<string, unknown>} args */
function recommendBaselineTargetTool(args) {
  assertStringArray("features", args.features);
  return recommendBaselineTarget(args.features);
}

/**
 * @param {Record<string, unknown>} args
 */
async function composeRecipeTool(args) {
  const response = composeRecipeResponse(args);
  return {
    ...response,
    // ADR-0015, Decision 6: the agent confirms each value with the user before dry_run_apply.
    artifactInputs: await describeArtifactInputs(response.recipe),
    integrationInputs: await describeIntegrationInputs(response.recipe),
    vitePlus: await reportVitePlus(),
  };
}

/**
 * @param {unknown} recipe
 */
function validateRecipeTool(recipe) {
  return validateRecipeResponse(recipe);
}

/**
 * @param {Record<string, unknown>} args
 */
async function explainRecipeTool(args) {
  const explanation = explainRecipeResponse(args.recipe);
  return { ...explanation, vitePlus: await reportVitePlus() };
}

/**
 * @param {Record<string, unknown>} args
 * @param {ArtifactServices} artifactServices
 */
async function dryRunApplyTool(args, artifactServices) {
  const recipe = assertRecipeInput(args.recipe);
  const writeConfig = args.writeConfig !== false;
  const force = optionalForce(args.force);
  const result = await applyRecipeObject(
    recipe,
    {
      dryRun: true,
      json: true,
      noInstall: true,
      assumeYes: true,
      packageManager: /** @type {PackageManager | undefined} */ (args.packageManager),
      force,
      overwriteCommands: overwriteTools,
      manifestChoice: optionalManifestChoice(args.manifestChoice),
      config: await projectConfigPath(args.config),
      writeConfig,
      applyPlan: true,
      approvalDryRun: force ? overwriteTools.forceDryRun : DRY_RUN_TOOL,
    },
    artifactServices,
  );

  return {
    // ADR-0024, Decision 6: the plan records the last dry run, not necessarily the one the user
    // reviewed, so the text says which versions apply_recipe installs.
    approvalBoundary: dryRunBoundary(result),
    result,
  };
}

/**
 * What the dry run wrote or deleted, and what `apply_recipe` will hold it to.
 *
 * @param {import("./index.js").ApplyResult} result
 */
function dryRunBoundary({ planPath, removedPlanPath, overwrites, managed, removals = [] }) {
  const removes =
    managed === false
      ? ` Calavera does not manage this project, so apply_recipe installs the tooling and then removes Calavera's own files, those it writes itself included.${removals.length === 0 ? "" : " Show the user every entry in removals: approving this dry run approves removing them. apply_recipe stops when one of them changed or another appeared."}`
      : "";
  const review = `Review this dry-run result with the user before calling apply_recipe.${removes}`;
  const records = [
    "the artifact versions it resolved",
    ...(overwrites.length === 0 ? [] : ["the items force replaces"]),
    ...(removals.length === 0 ? [] : ["the items apply_recipe removes"]),
  ];
  const replaces =
    overwrites.length === 0
      ? ""
      : " Show the user every entry in overwrites, with both versions, and call apply_recipe with force: true only after they agree to lose each one. apply_recipe replaces only those items, and stops when one of them changed or another appeared.";
  if (planPath !== undefined) {
    return `${review} The dry run wrote only ${planPath}, which records ${LIST.format(records)}, and ${TRANSIENT_ROOT}/${IGNORE_NAME}, which keeps that folder out of Git. apply_recipe installs exactly the artifact versions the last dry run recorded, which are this result's unless a later dry run replaced the plan, or stops and asks for a new dry run when the recipe or the artifact lock changed since then.${replaces}`;
  }
  return removedPlanPath === undefined
    ? `${review} No files were changed.`
    : `${review} The dry run deleted ${removedPlanPath}, the plan an earlier dry run wrote, and changed no other file.`;
}

/**
 * The artifact status report, read without writing (#1052). The recipe path must stay inside the
 * project, and the report receives it as the caller wrote it, as `artifacts status --config` does,
 * so the commands it names carry the same `--config` value.
 *
 * @param {Record<string, unknown>} args
 * @param {ArtifactServices} artifactServices
 */
async function artifactStatusTool(args, artifactServices) {
  const config = typeof args.config === "string" ? args.config : CONFIG_FILE;
  await assertWorkspacePath(config, process.cwd(), "artifact_status config path");
  return readArtifactStatus({ config, checkUpdates: args.checkUpdates === true }, artifactServices);
}

/**
 * @param {Record<string, unknown>} args
 * @param {ArtifactServices} artifactServices
 * @returns {Promise<Record<string, unknown>>}
 */
async function applyRecipeTool(args, artifactServices) {
  const recipe = assertRecipeInput(args.recipe);
  const config = await projectConfigPath(args.config);
  const writeConfig = args.writeConfig !== false;
  const force = optionalForce(args.force);

  const result = await applyRecipeObject(
    recipe,
    {
      dryRun: false,
      // assumeYes keeps apply from asking; it is not the user's approval to replace anything.
      overwritesNeedDryRun: true,
      json: true,
      noInstall: Boolean(args.noInstall),
      assumeYes: true,
      packageManager: /** @type {PackageManager | undefined} */ (args.packageManager),
      force,
      overwriteCommands: overwriteTools,
      manifestChoice: optionalManifestChoice(args.manifestChoice),
      config,
      writeConfig,
      applyPlan: true,
      approvalDryRun: force ? overwriteTools.forceDryRun : DRY_RUN_TOOL,
    },
    artifactServices,
  );
  // #430: abandon writes nothing, and apply-at-ancestor writes the recipe in the ancestor's
  // directory.
  const decision = result.manifestDecision;
  const configPath =
    !writeConfig || decision?.choice === "abandon"
      ? null
      : decision?.choice === "apply-at-ancestor"
        ? pathAtAncestor(decision, config)
        : config;
  // ADR-0035, Decision 4: in a project that Calavera does not manage, a finished cleanup has removed it.
  const configWritten =
    configPath !== null && result.managed === false && !(await fileExists(configPath))
      ? null
      : configPath;

  return {
    approvalBoundary: `apply_recipe is intended for use only after explicit user approval of dry_run_apply output.${
      isUnfinished(result.removals ?? [])
        ? " The tooling is installed, but the cleanup is not finished: show the user each entry in removals that is kept or failed, with its reason. Unless a reason names another step, create-project-calavera eject, which the user runs, finishes it."
        : ""
    }`,
    configWritten,
    result,
  };
}

/**
 * @param {Record<string, unknown>} payload
 */
function toolResult(payload) {
  return {
    content: [
      {
        type: /** @type {"text"} */ ("text"),
        text: JSON.stringify(payload, null, 2),
      },
    ],
    structuredContent: payload,
  };
}

/**
 * The result of a tool call that threw: the error and its causes, redacted
 * and each shown once, as JSON text in `content`, as a successful result
 * carries its payload. The result has no `structuredContent`, because a client
 * validates `structuredContent` against a tool's declared output schema even
 * when `isError` is set.
 *
 * @param {unknown} error
 * @param {Record<string, string | undefined>} [env] The environment whose secret values are redacted.
 */
export function toolErrorResult(error, env = process.env) {
  const [first, ...causes] = errorChain(error, env);

  return {
    content: [
      {
        type: /** @type {"text"} */ ("text"),
        text: JSON.stringify({ error: { ...first, causes } }, null, 2),
      },
    ],
    isError: true,
  };
}

/**
 * @param {string} name
 * @param {Record<string, unknown>} [input]
 * @param {ArtifactServices} [artifactServices] Registry access for artifacts that are not yet locked.
 * @returns {Promise<Record<string, unknown>>}
 */
export async function callMcpTool(name, input = {}, artifactServices = {}) {
  const args = assertToolInput(input, name);

  switch (name) {
    case "list_profiles":
      return listProfilesTool();
    case "inspect_project":
      assertDeclaredInputs(args, name);
      return inspectProjectTool(args);
    case "list_integrations":
      return listIntegrationsTool(args);
    case "describe_integration":
      return describeIntegrationTool(args);
    case "list_ai_artifacts":
      return listAiArtifactsTool();
    case "list_baseline_targets":
      return listBaselineTargetsTool();
    case "describe_baseline_target":
      return describeBaselineTargetTool(args);
    case "search_baseline_features":
      return searchBaselineFeaturesTool(args);
    case "recommend_baseline_target":
      return recommendBaselineTargetTool(args);
    case "compose_recipe":
      return composeRecipeTool(args);
    case "validate_recipe":
      return validateRecipeTool(args.recipe);
    case "explain_recipe":
      return explainRecipeTool(args);
    case "dry_run_apply":
      assertDeclaredInputs(args, name);
      return dryRunApplyTool(args, artifactServices);
    case "artifact_status":
      return artifactStatusTool(args, artifactServices);
    case "apply_recipe":
      assertDeclaredInputs(args, name);
      return applyRecipeTool(args, artifactServices);
    default:
      throw new Error(`Unknown tool: ${name}.`);
  }
}

/**
 * @param {ArtifactServices} [artifactServices] Registry access for artifacts that are not yet locked,
 *   as `callMcpTool` takes it, so tests can run tools through the server without the network
 *   (#1147). No MCP tool input, CLI flag, or environment variable reaches it: `startMcpServer`
 *   never passes it.
 */
export function createMcpServer(artifactServices = {}) {
  const server = new McpServer(
    {
      name: SERVER_NAME,
      version: SERVER_VERSION,
    },
    {
      instructions: SERVER_INSTRUCTIONS,
    },
  );

  // Tools read the project from the working directory, and apply-at-ancestor changes it while it
  // runs (#430), so this server runs one tool call at a time: a call made in parallel would
  // otherwise inspect or apply in the wrong directory.
  /** @type {Promise<unknown>} */
  let previousCall = Promise.resolve();

  for (const [name, config] of Object.entries(toolConfigs)) {
    server.registerTool(name, config, (input) => {
      const call = previousCall.then(async () => {
        try {
          return toolResult(await callMcpTool(name, input, artifactServices));
        } catch (error) {
          return toolErrorResult(error);
        }
      });
      previousCall = call;
      return call;
    });
  }

  return server;
}

export async function startMcpServer(transport = new StdioServerTransport()) {
  const server = createMcpServer();
  await server.connect(transport);
}

/**
 * @param {{
 *   cwd?: string,
 *   env?: Record<string, string | undefined>,
 *   startServer?: () => Promise<void>,
 *   stderr?: Pick<NodeJS.WriteStream, "write">,
 *   setExitCode?: (code: number) => void,
 * }} [options]
 */
export async function runMcpEntrypoint(options = {}) {
  const cwd = options.cwd ?? process.cwd();
  const env = options.env ?? process.env;
  const startServer = options.startServer ?? (() => startMcpServer());
  const stderr = options.stderr ?? process.stderr;
  const setExitCode =
    options.setExitCode ??
    ((code) => {
      process.exitCode = code;
    });

  // Before the start line and the server, so the host's log shows only this line (ADR-0023).
  const unsupportedYarn = await unsupportedYarnVersion({ env, cwd });
  if (unsupportedYarn !== undefined) {
    stderr.write(`${unsupportedYarnMessage("create-project-calavera-mcp", unsupportedYarn)}\n`);
    setExitCode(1);
    return;
  }

  stderr.write(
    `[${SERVER_NAME}] starting MCP server v${SERVER_VERSION} (mode=stdio, cwd=${cwd})\n`,
  );

  try {
    await startServer();
  } catch (error) {
    // The error chain, redacted, as the CLI prints it: each cause on its own
    // line, and the stack frames of each error when CALAVERA_DEBUG is on.
    let text;
    try {
      text = formatErrorChain(error, env);
    } catch {
      text = redactSecrets(fallbackErrorText(error), env);
    }
    stderr.write(`[${SERVER_NAME}] failed to start MCP server\n${text}\n`);
    setExitCode(1);
  }
}

// Running this module directly, as local development does, skips the bin's
// Node.js version check. Package-manager bins are symlinks, so compare realpaths.
function isDirectEntryPoint() {
  if (!process.argv[1]) {
    return false;
  }

  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectEntryPoint()) {
  await runMcpEntrypoint();
}
