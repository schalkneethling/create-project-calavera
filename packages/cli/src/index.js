// @ts-check
import { existsSync, realpathSync } from "node:fs";
import {
  glob,
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, dirname, join, posix, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import {
  isDeepStrictEqual,
  parseArgs as parseNodeArgs,
  stripVTControlCharacters,
  styleText,
} from "node:util";

import {
  cancel,
  confirm,
  groupMultiselect,
  intro,
  isCancel,
  note,
  outro,
  select,
  spinner,
  text,
} from "@clack/prompts";
import {
  resolvePackageDistTag,
  unsupportedYarnVersion,
} from "@schalkneethling/calavera-artifact-core/registry";
import { execa } from "execa";
import { parse as parseYAML } from "yaml";
import packageJson from "../package.json" with { type: "json" };
import {
  ARTIFACT_ACTIONS,
  TRANSACTION_PATH as EJECT_TRANSACTION_PATH,
  artifactCacheIgnoreLines,
  artifactCachePointers,
  artifactRegistry,
  LOCK_PATH,
  normalizePackageSelections,
  pendingTransactionRemedy,
  prepareArtifactSources,
  readLock,
  recoverArtifactTransaction,
  TRANSACTION_LOCK_PATH,
  firstLinkedFolder,
  refuseLinkedArtifactFolders,
  rolledBackTransactionClause,
  runArtifactCommand,
  withArtifactTransactionLock,
} from "./artifact-lifecycle.js";
import {
  APPLY_PLAN_PATH,
  deleteApplyPlan,
  isForcePlan,
  isNotManagedPlan,
  otherModeProblem,
  oldPlanPaths,
  removeOldPlanFiles,
  lockHash,
  APPLY_PLAN_SCHEMA_VERSION,
  plannedArtifacts,
  planLeftover,
  readPlanOnDisk,
  recipeHash,
  writeApplyPlan,
} from "./apply-plan.js";
import {
  TRANSIENT_ROOT,
  hasTransientFolder,
  ejectHolderPaths,
  namesUnder,
} from "./transient-folder.js";
import { doctorReportLines, phaseIssues } from "./doctor-report.js";
import { unrecordedFileEntries } from "./phase-lines.js";
import { deriveProjectPhase } from "./project-phase.js";
import { integrationCatalog, removedToolchainIntegrations } from "./catalog.js";
import {
  applySummaryLines,
  formatArtifactRegistry,
  ignoreChangeLines,
  removalLines,
  VP_RUNNER_NOTE_PREFIX,
} from "./apply-summary.js";
import {
  AFTER_INSTALL,
  BEFORE_WRITES,
  cleanUpFootprint,
  footprintNotes,
  listedRemovals,
  plannedRemovals,
  reasonRecordsArrived,
  reasonRecordsChanged,
  recordWrite,
  isUnfinished,
  removeCalaveraFolder,
  seenRecords,
} from "./footprint-cleanup.js";
import {
  cleanHeadline,
  cleanEjectHolderLine,
  cleanOldPlanLine,
  cleanPlanLine,
  cleanSummaryLines,
} from "./clean-summary.js";
import {
  assertEjectConfig,
  assertSameList,
  assertUnchanged,
  checkedRecipePath,
  foldersWithPendingTransaction,
  footprintIn,
  holdsRecord,
  EJECT_WORDS,
  planEject,
  RecipePathRefusal,
  recoverPendingTransactions,
  refuseRunningCommands,
  recoveredClauses,
  recoveredPrefix,
  refuseProblems,
  removeItems,
  scriptRunsCalavera,
  visibleItem,
} from "./eject.js";
import { ejectSummaryLines } from "./eject-summary.js";
import {
  findProjectFolders,
  memberPatternsIn,
  workspaceMemberManifests,
} from "./workspace-folders.js";
import {
  initApplyDryRunLines,
  initDefaultInputLines,
  initRecipeSummary,
  initSummaryLines,
} from "./init-summary.js";
import {
  artifactDoctorVerdict,
  formatArtifactStatus,
  formatPhaseReport,
  formatRemovedLockEntries,
  formatTemporaryFolderLeftovers,
} from "./artifact-status-report.js";
import {
  AGENT_BOOTSTRAP_CALAVERA_FILE,
  AGENT_BOOTSTRAP_FALLBACK_GUIDANCE_FILE,
  AGENT_BOOTSTRAP_GUIDANCE_FILE,
  AGENT_BOOTSTRAP_MARKER,
  AGENT_BOOTSTRAP_MCP_FILE,
  AGENT_BOOTSTRAP_SECTION_BLOCK,
} from "./agent-bootstrap-files.js";
import {
  AGENT_BOOTSTRAP_NEXT_PROMPT,
  createAgentBootstrapGuidance,
  createAgentBootstrapGuidanceSection,
  createEarlierAgentBootstrapGuidanceSection,
  createAgentBootstrapMcpInstructions,
} from "./agent-guidance.js";
import {
  GITHUB_REPOSITORY_CONTROLS_ID,
  normalizeGithubRepositoryControlsOptions,
  REPOSITORY_CONTROLS_SCRIPT_PATH,
} from "./github-repository-controls.js";
import {
  assertGitHookArtifactsAtRepositoryRoot,
  assertRootOnlyIntegrationsAtRepositoryRoot,
  findRepositoryRoot,
  gitHookArtifactRefusal,
  rootOnlyIntegrationRefusal,
} from "./repository-root.js";
import { resolveArtifactInputs } from "./ai/artifact-inputs.js";
import { defaultBranchWarnings, resolveIntegrationInputs } from "./integration-inputs.js";
import {
  artifactWiringWarnings,
  gitHookArtifactIds,
  artifactWiringFindings,
  installedSkillDirectory,
  planArtifactWiring,
  wiringFilesThatMention,
  writeArtifactWiring,
} from "./ai/artifact-wiring.js";
import {
  declaredIgnoreLines,
  GITIGNORE_PATH,
  HTML_VALIDATE_IGNORE_PATH,
  planGitignoreBlocks,
  planHtmlValidateIgnoreChanges,
} from "./ignore-lines.js";
import {
  cleanupFailures,
  errorAfterCleanups,
  errorWithLeftovers,
  temporaryFolderLeftovers,
} from "./utils/cleanup.js";
import { unique } from "./utils/unique.js";
import {
  createStrykerConfig,
  formatManagedFilePlans,
  managedFileDifference,
  managedFileFormatterLoader,
  plannedManagedFiles,
} from "./managed-file-plans.js";
import { findEarlierGuidance } from "./utils/earlier-guidance.js";
import { formatGeneratedText, generatedJSONFormatter } from "./utils/generated-text.js";
import { withDeadline } from "./utils/deadline.js";
import { projectFormatterLoader } from "./utils/project-formatter.js";
import {
  delegatesToVitePlus,
  detectVitePlus,
  formatterVitePlusStatus,
  vitePlusInstallDirectory,
} from "./vite-plus-detection.js";
import {
  VERSION_CHECK_DEADLINE_MS,
  checkForNewerVersion,
  versionCheckApplies,
  versionNoticeText,
} from "./version-notice.js";
import {
  ancestorAlreadyManagedError,
  initApplyManifestChoiceError,
  manifestChoiceNotApplicableError,
  manifestChoiceRequiredError,
  manifestChoices,
  manifestDecision,
  manifestDecisionLines,
  manifestDecisionQuestion,
  pathAtAncestor,
  recipePathOutsideAncestorError,
} from "./manifest-decision.js";
import { assertRecipeWriteTarget } from "./recipe-write-target.js";
import { containedProjectWriter } from "./contained-project-writer.js";
import {
  refuseFileLinksOutsideProject,
  refuseLinksInsideReplacedFolder,
} from "./project-file-links.js";
import { ProjectWriteRefusal } from "./utils/project-writer.js";
import {
  integrationDependencies,
  resolveStrykerTestRunner,
  selectedTestRunner,
  STRYKER_ID,
} from "./stryker-options.js";
import { bombadilFindings, serveCommandRequiredFinding } from "./bombadil.js";
import { BOMBADIL_ID, recordedBombadilCommands } from "./bombadil-options.js";
import { formatApprovalRecords, readApprovalRecords } from "./approval-record.js";
import { planBuildApprovals, PNPM_WORKSPACE_FILE } from "./build-approval.js";

import {
  aiArtifactOutputPaths,
  BASE_SKILL_PATH,
  buildAiApplyResult,
  CODE_RABBIT_CONFIG_PATH,
  hashAiInstall,
  keptBaseSkillNotes,
  leftOutFiltersSentence,
  recipeSelectsBootstrapSkill,
  withoutBaseSkill,
  resolveAiArtifacts,
} from "./ai/artifacts.js";
import { BOOTSTRAP_SKILL_ID } from "./ai/catalog.js";
import { runnerCommand } from "./project-local-commands.js";
import {
  folderInSentence,
  notManagedError,
  reportedMode,
  unknownModeError,
  unknownModeReason,
  legacyEntryRefusalHere,
  readRecipeText,
} from "./mode-stops.js";
import { findProjectMode } from "./project-mode.js";
import {
  createEmptyState,
  managedFileStateForPath,
  managedFilesFromState,
  mergeInstalledAiArtifacts,
  normalizeState,
  optionalStringArray,
  stateShowsEarlierApply,
  withCodeRabbitFilters,
  withCreatedAgentsFile,
  withManaged,
  withPackageCopies,
} from "./state.js";
import { findMarkedBlock } from "./utils/marked-block.js";
import { isUtf8Text } from "./utils/utf8-text.js";
import { planStagingLeftovers, removeStagingLeftovers } from "./staging-leftovers.js";
import {
  classifyPackageScripts,
  nextPackageScriptRecords,
  projectOwnedScriptFinding,
} from "./package-script-ownership.js";
import {
  DEFAULT_OVERWRITE_COMMANDS,
  OverwriteStop,
  OverwritesDeclined,
  assertOverwriteKind,
  completedOverwrites,
  createOverwriteGate,
  errorOfType,
  fileOverwrite,
  overwriteFinding,
  overwriteLines,
  overwriteRefusal,
  refuseOverwriteOutsideProject,
  scriptOverwrite,
} from "./overwrites.js";
import { earlierMcpPinMessage, earlierMcpPins, unreadableMcpConfigMessage } from "./mcp-pin.js";
import {
  EXPLORE_UI_RUNNER_PATH,
  HTML_VALIDATE_WRAPPER_PATH,
  integrationConfigFiles,
  packageManagerLockfiles,
  projectInspectionFiles,
  STRYKER_CONFIG_PATH,
} from "./project-inspection.js";
import { calaveraCommand } from "./project-local-commands.js";
import {
  hasTypeScriptFiles,
  LINT_TYPES_SCRIPT,
  LINT_TYPES_WRAPPER_PATH,
  TYPESCRIPT_TYPES_RULES_ID,
} from "./typescript-types-options.js";
import {
  assertKnownProfile,
  composeRecipe,
  CONFIG_FILE,
  explainRecipeResponse,
  listAiArtifactOptions,
  listIntegrationOptions,
  normalizeIntegrationInputs,
  packageManagerIdsForRecipe,
  projectLocalCommandCatalog,
  profileIdsForRecipe,
  profileDefaults,
  removedProfileReplacements,
  resolveRecipeIntegrations,
  validateRecipe,
  validateRecipeResponse,
} from "./recipe.js";
import { assertKnownValue } from "./utils/assertions.js";
import { formatShellCommand, quoteShellToken } from "./utils/shell.js";
import {
  FAILURE_OUTPUT_LINES,
  fallbackErrorText,
  formatErrorChain,
  truncateFailureLine,
  UNDISPLAYABLE_ERROR_TEXT,
} from "./utils/error-chain.js";
import {
  assertWorkspacePath,
  fileExists,
  isPathBelow,
  isPathInside,
  JSONParseError,
  parseJSON,
  readJSON,
  refuseDanglingLink,
  replaceText,
  writeJSON,
} from "./utils/fs.js";
import { isNotEmptyString, isPlainObject } from "./utils/guards.js";
import { textHash } from "./utils/hash.js";
import { appendJsonArray, editJson, withoutBom } from "./utils/json-edit.js";
import { logger } from "./utils/logger.js";
import { redactSecrets } from "./utils/redact.js";
import {
  createCursorMcpEntry,
  openCodeMcpLocations,
  projectMcpConfigPath,
  calaveraMcpEntries,
  writeCodexMcpConfig,
  writeMcpServersJsonConfig,
  writeOpenCodeMcpConfig,
} from "./utils/mcp-config.js";
import { checkOpenCodeVersion, openCodeVersionWarning } from "./utils/opencode-version.js";
import { artifactTargetPromptOptions, groupedPromptOptions } from "./utils/prompt-options.js";
import { pluralizeCount, quoteScriptValue, titleCase } from "./utils/text.js";
import { VARLOCK_POINTER, VARLOCK_SCHEMA_PATH } from "./varlock.js";

/**
 * @typedef {"npm" | "pnpm" | "yarn" | "bun"} PackageManager
 * @typedef {"claude-code" | "codex" | "cursor" | "opencode" | "skip"} McpHarness
 * @typedef {import("./ai/artifacts.js").AiArtifactState} AiArtifactState
 * @typedef {import("./utils/project-writer.js").ProjectWriter} ProjectWriter
 * @typedef {import("./state.js").CalaveraState} CalaveraState
 * @typedef {import("./state.js").ManagedFileState} ManagedFileState
 * @typedef {import("./vite-plus-detection.js").VitePlusDetection} VitePlusDetection
 * @typedef {import("./manifest-decision.js").ManifestChoice} ManifestChoice
 * @typedef {import("./manifest-decision.js").ManifestDecision} ManifestDecision
 *
 * @typedef {object} CliOptions
 * @property {string} command
 * @property {string} config
 * @property {boolean} dryRun
 * @property {boolean} json
 * @property {boolean} noInstall
 * @property {boolean} assumeYes
 * @property {boolean} apply
 * @property {boolean} [writeConfig]
 * @property {import("./stryker-options.js").AskForTestRunner} [askForTestRunner] Replaces the terminal prompts for the Stryker test runner, so tests can answer them (#890). It is used only where apply could prompt.
 * @property {ManifestChoice} [manifestChoice] The person's choice when the directory has no package.json of its own but a manifest above it was found (#430). Apply never makes this choice itself.
 * @property {InitPrompts} [initPrompts] Replaces the terminal prompts that `init` itself asks, so tests can answer them in-process (#1092). The input and test runner prompts that apply also asks are not part of it.
 * @property {import("./manifest-decision.js").AskForManifestChoice} [askForManifestChoice] Replaces the terminal prompt for the manifest choice, so tests can answer it (#430). It is used only where apply could prompt, and never in a dry run.
 * @property {ArtifactLockEntry[]} [approvedArtifacts] Artifacts a dry run reported it would lock; apply installs them at exactly those versions, and refuses one the registry serves with another integrity (#1364).
 * @property {PackageCopyWrite[]} [approvedPackageCopies] The package copies a dry run reported it would write, as `init --apply` passes them in memory instead of through a plan (ADR-0024, Decision 2); apply stops before writing anything when a copy it would write has another hash (ADR-0029, Decision 6).
 * @property {string} [approvalDryRun] The dry-run command that a refusal of an approved artifact version, or of the apply plan, tells the person to run again.
 * @property {boolean} [applyPlan] Turns the apply plan on (ADR-0024): a dry run of a recipe that selects an artifact, or one with overwrites (ADR-0031), writes `.calavera/tmp/apply-plan.json`, and an apply reads, checks, installs from, and deletes it. Only `apply`, `update`, `dry_run_apply`, and `apply_recipe` pass it, and the apply-at-ancestor branch passes it on.
 * @property {PackageManager} [packageManager]
 * @property {McpHarness} [mcpHarness]
 * @property {string} [profile]
 * @property {string[]} integrations
 * @property {{ id: string, target?: string }[]} aiArtifacts
 * @property {boolean} [force] Replace the managed files, artifact outputs, and package.json scripts that apply would otherwise stop on or keep as the person's (ADR-0031).
 * @property {import("./overwrites.js").OverwriteCommands} [overwriteCommands] The commands a stop about an overwrite, or about the plan's `force`, tells the person to run.
 * @property {boolean} [overwritesNeedDryRun] Only a dry run can approve an overwrite. `apply_recipe` passes it, because its `assumeYes` does not come from the person (ADR-0031, Decision 2).
 * @property {import("./overwrites.js").PlannedOverwrite[]} [approvedOverwrites] The overwrites a dry run showed, as `init --apply` passes them in memory. An empty list approves none (ADR-0031, Decision 7).
 * @property {boolean} [approvedManaged] The mode a dry run showed, passed in memory as `approvedOverwrites` is. Apply stops when the mode is another one now (ADR-0035, Decision 6).
 * @property {import("./apply-plan.js").PlannedRemoval[]} [approvedRemovals] The removals a dry run of a project that is not managed showed, passed in memory as `approvedOverwrites` is (ADR-0035, Decision 6).
 * @property {(overwrites: import("./overwrites.js").Overwrite[], removals: import("./footprint-cleanup.js").ListedRemoval[]) => Promise<boolean>} [confirmOverwrites] Replaces the terminal question about the overwrites and the removals, so tests can answer it. It is used only where apply could prompt.
 * @property {{ directory: string, config: string, manifestChoice?: ManifestChoice }} [commandOrigin] Where the person ran the command, as absolute paths: the directory and the recipe file they named, and their manifest choice, when apply runs in another directory under apply-at-ancestor or reads a recipe it copies from outside the project (ADR-0025, Decision 6). `forceDryRunFor` builds each printed command from it.
 * @property {string} [artifactAction]
 * @property {string} [artifactId]
 * @property {"latest" | "next"} [artifactTag]
 * @property {boolean} [artifactAll]
 * @property {boolean} [checkUpdates]
 * @property {boolean} [init]
 * @property {string[]} [newArgs] Tokens after `--new`, forwarded verbatim to `vp create`.
 * @property {boolean} [managed] Whether `--managed` came before `--new`, so Calavera manages the new project (ADR-0035, Decision 3).
 * @property {string} [newConfig] Recipe path given with `--config` before `--new`, copied into the scaffold.
 * @property {boolean} [configGiven] Whether `--config` was on the command line, whatever its value, before `--new` when `--new` is given. With it, the agent bootstrap follows the recipe for the base skill (ADR-0026, Decision 1).
 * @property {BootstrapRecipe} [bootstrapRecipe] The recipe `--new` validated before `vp create` ran, so the bootstrap in the scaffold follows it without reading a file again (ADR-0026, Decision 3).
 * @property {RecipeCopy} [recipeCopy] The recipe `apply --config` or `update --config` copies from outside the project into the project root (#603, #1025).
 * @property {RecipeEdit} [recipeEdit] The integration ids `apply --tool` adds to the project's recipe, and the recipe's text with them (#1566).
 * @property {{ path: string, text: string }} [recipeRead] The recipe's absolute path and the text apply read, which it must still hold when apply writes it (#1568).
 *
 * @typedef {object} RecipeEdit
 * @property {string} path Absolute path of the recipe.
 * @property {string} text The recipe's text with the ids added, every other byte as the person wrote it.
 * @property {string[]} added The ids the recipe did not select yet, in catalog order.
 *
 * @typedef {object} BootstrapRecipe
 * @property {string} name The recipe path the bootstrap names in its report: the `--config` value, or calavera.config.json for the copy `--new` makes.
 * @property {Recipe} recipe
 * @property {string} [source] Absolute path of the recipe `--init --config` read, for the next steps.
 * @property {Buffer} [bytes] The bytes read, which the next steps compare with calavera.config.json.
 *
 * @typedef {object} RecipeCopy
 * @property {string} source Absolute path of the recipe given with `--config`.
 * @property {Buffer} bytes The bytes read and validated, which apply copies unchanged.
 * @property {boolean} unchanged The project's calavera.config.json already holds these bytes.
 *
 * @typedef {object} PackageManagerCommands
 * @property {[string, string[]]} init
 * @property {(dependencies: string[]) => [string, string[]]} installDev
 * @property {(dependencies: string[]) => [string, string[]]} remove Removes the packages from every
 *   dependency field of `package.json`, `devDependencies` included, as each package manager's
 *   documentation says: npm uninstall, pnpm remove, yarn remove, and bun remove.
 * @property {(script: string) => string} run
 *
 * @typedef {object} PackageJSON
 * @property {Record<string, unknown>} [scripts] Values come from the project's package.json, so any JSON value is possible.
 * @property {string} [packageManager]
 * @property {{ packageManager?: { name?: string, version?: string } | Array<{ name?: string, version?: string }> }} [devEngines]
 * @property {unknown[] | { packages?: unknown }} [workspaces]
 * @property {unknown} [devDependencies] Read only to say which planned packages the project already lists (#617).
 *
 * @typedef {object} Integration
 * @property {string} id
 * @property {string} [label]
 * @property {string} [group]
 * @property {string} [platform]
 * @property {string} [plugin]
 * @property {string} [status]
 * @property {string[]} [dependencies]
 * @property {string[]} [includes]
 * @property {{ extends?: string[], rules?: Record<string, unknown> }} [htmlValidate]
 * @property {{ extends?: string[], plugins?: string[], rules?: Record<string, unknown> }} [stylelint]
 * @property {{ gitignore?: string[], htmlValidateIgnore?: string[] }} [ignore] The lines the integration needs in .gitignore and .htmlvalidateignore (ADR-0016).
 * @property {import("./github-repository-controls.js").DependabotGroups} [dependabotGroups] The Dependabot groups the integration needs in the managed .github/dependabot.yml when the recipe also selects github-repository-controls (#880).
 * @property {string} [appliesAt] "repository-root" for an integration that applies only at the repository root, "package" for one that applies in a single-package project or a workspace member but not at a workspace root.
 * @property {string} [standaloneScript] The package.json script the integration adds that `quality` does not run, named in the Composer and the MCP descriptions (ADR-0014 Decision 3).
 * @property {string} [existingCodeScript] The package.json script the integration adds that also checks code the project already has, so the notes say that it may fail at first (ADR-0036 Decision 8).
 * @property {string[]} [allowBuilds] The dependencies whose install script the install command approves where pnpm installs them (ADR-0036 Decision 7).
 * @property {boolean} [requiresVitePlus] The integration needs a project that apply delegates to Vite+, so the dry run and apply stop before writing anything anywhere else (ADR-0009, ADR-0014 Decision 2).
 * @property {boolean} [requiresVitePlusOrServeCommand] The integration needs a running app, so the dry run and apply stop before writing anything where apply does not delegate to Vite+ and `integrationOptions[id].serve` records no command that serves it (ADR-0037 Decision 2).
 * @property {string} [withoutVitePlusMinimumCliVersion] The first CLI version that offers the integration without Vite+. The hosted Composer says that it needs Vite+ while the published CLI is older.
 * @property {boolean} [runsProjectTests] The integration runs the project's own tests, so the dry run warns when no file matches the test files of the selected runner (ADR-0014).
 * @property {string[]} [platforms] The Node.js `platform-arch` pairs the integration's tool runs on, which the dry run names; on any other the tool stops at run time (ADR-0027 Decision 5).
 * @property {import("./stryker-options.js").TestRunner[]} [testRunners] The test runners the integration can drive, chosen with `integrationOptions[id].testRunner`; the first is the default (#736).
 *
 * @typedef {object} Recipe
 * @property {string} [$schema]
 * @property {number} [version]
 * @property {string} [profile]
 * @property {PackageManager} [packageManager]
 * @property {string[]} [integrations]
 * @property {Record<string, unknown> & { "html-validate"?: { quality: boolean } }} [integrationOptions]
 * @property {Record<string, boolean>} [scripts]
 * @property {unknown} [ai]
 *
 * @typedef {{ script: string, reason: string }} ScriptOmission
 * @typedef {{ step: string, reason: string }} QualityStepOmission
 * @typedef {{ severity: "info" | "warning" | "error", kind: string, message: string, path?: string, script?: string }} ProjectInspectionFinding
 * @typedef {{ managed: boolean | null, managedBy?: string, packageManager?: PackageManager, files: string[], findings: ProjectInspectionFinding[], vitePlus: VitePlusDetection }} ProjectInspection `managed` is null when Calavera cannot tell whether it manages the project, and `managedBy` names the other folder of the workspace that decided it (ADR-0035, Decision 4).
 * @typedef {{ status: VitePlusDetection["status"], signalConflict: boolean, lines: string[] }} VitePlusReport
 * @typedef {{ projectMode?: import("./project-mode.js").ProjectMode, removedPaths?: string[], force?: boolean, completed?: boolean, managedFilePlans?: { path: string, contents: string }[], packageTestFindings?: ProjectInspectionFinding[], packageScriptPlan?: PackageScriptPlan, mcpPinRemedy?: McpPinRemedy }} ProjectInspectionOptions `projectMode` is the mode apply found, and `removedPaths` names Calavera's own files that apply removes at its end, about which inspection does not warn (ADR-0035, Decision 4). `force` reports what `--force` replaces as warnings, and `completed` puts them in the past tense, for the result of a completed apply. `managedFilePlans` holds the managed files with the text apply would write, formatted by the project's formatter; without it, inspection compares the unformatted text, so it never runs the formatter. `packageTestFindings` holds the findings apply already planned with the package manager it resolved, so inspection reports them instead of planning them again. `packageScriptPlan` holds the scripts apply classified, so inspection reports their findings instead of planning scripts of its own (ADR-0025, Decision 6). `mcpPinRemedy` says where the person ran apply and with which recipe, so the paths and commands in the MCP pin findings work from there (Decision 9); without it, they work from the working directory with the default recipe path.
 * @typedef {{ scripts: Record<string, string>, omittedScripts: ScriptOmission[], omittedQualitySteps: QualityStepOmission[], earlierQualityValues: string[] }} ScriptPlan earlierQualityValues are the values a release before #230 wrote for a recipe whose quality the plan now omits, which the dry run names when the project's value matches one and the state file predates the quality record (#230, #937, ADR-0025)
 * @typedef {{ type: string, path: string, action?: "write" | "update" | "scaffold" | "merge", ownership?: "calavera" | "project", from?: string, addedIntegrations?: string[], category?: "ai", aiType?: string, name?: string, reason?: string, skipReasons?: CleanSkipReason[], scripts?: string[], omittedScripts?: ScriptOmission[], removedDefaultTestScript?: boolean, removedQualityScript?: string, renamedScripts?: ScriptRename[], omittedQualitySteps?: QualityStepOmission[], formatting?: string, warning?: string, leftOutFilters?: string[] }} Change
 * @typedef {{ script: string, value: string, previous?: unknown, renamedFrom?: string }} ScriptChange A package.json script apply adds, changes from `previous`, or renames from `renamedFrom`, whose value was `previous`.
 * @typedef {{ from: string, to: string }} ScriptRename
 *
 * @typedef {object} ApplyResult
 * @property {"apply"} command
 * @property {boolean} dryRun
 * @property {PackageManager} packageManager
 * @property {string[]} dependencies
 * @property {string | null} installCommand The command that installs `dependencies`, `vp add -D` in a Vite+-managed project (ADR-0012); null when the recipe has none, or when apply skips the install.
 * @property {string[]} installNotes How apply runs the install command, and what stops it, for the approval boundary.
 * @property {string} [laterInstallCommand] The command that installs `dependencies`, to run later, present only when an apply that is not a dry run skipped the install under --no-install, where `installCommand` is null (#1022).
 * @property {string[]} integrations
 * @property {ProjectInspection} projectInspection
 * @property {VitePlusReport} vitePlus
 * @property {Change[]} changes
 * @property {ScriptChange[]} scriptChanges Each package.json script apply adds or changes, with the value it writes, so the approval boundary shows the command; a script that already has that value is not listed. Kept out of the package.json change, which a dry run reports the same before and after apply.
 * @property {import("./package-script-ownership.js").KeptScript[]} keptScripts Each package.json script this run names as kept, because its value is the person's, with that value and Calavera's (ADR-0025, Decision 6). A later run lists it again only when Calavera's value changes; the `packageScripts` record in .calavera/state.json keeps every kept script.
 * @property {import("./overwrites.js").ReportedOverwrite[]} overwrites Each item of the person's that `--force` replaces, with both versions in a dry run (ADR-0031, Decision 4). A completed apply lists the items without their contents.
 * @property {string[]} pointers
 * @property {AutoInstalledArtifact[]} autoInstalledArtifacts Selected artifacts that had no lock entry, which apply installs and locks first; a dry run reports the versions it would lock, and whether the files in the project already match each one.
 * @property {ArtifactRegistryReport[]} artifactRegistries The registry (protocol, host, and port, such as https://registry.npmjs.org) the auto-installed artifacts resolve from, and the npm configuration it comes from, such as the project .npmrc; empty when nothing resolves.
 * @property {string[]} artifactWarnings Notes on npm configuration Calavera ignored while resolving the auto-installed artifacts. They never contain a value.
 * @property {ResolvedInput[]} artifactInputs Each input a selected artifact declares, with the value apply uses and where it came from.
 * @property {ResolvedIntegrationInput[]} integrationInputs Each integration option Calavera suggests a value for, such as github-repository-controls.defaultBranch, with the value apply uses and where it came from.
 * @property {string[]} inputWarnings Input values that disagree, such as a protected branch that is not the default branch github-repository-controls describes. They never stop apply.
 * @property {WiringChange[]} wiringChanges Each hook block and settings group apply writes into the project for a selected artifact, so the approval boundary shows the exact text.
 * @property {string[]} wiringWarnings Why written wiring would not act yet, such as Git hooks that no dispatcher runs, with the remedy. They never stop apply.
 * @property {IgnoreChange[]} ignoreChanges The lines each integration adds to or removes from .gitignore and .htmlvalidateignore (ADR-0016), and the block that keeps the artifact cache out of Git (#841), so the approval boundary shows the exact lines.
 * @property {StagingLeftover[]} stagingLeftovers Each entry of `.calavera/.staging/` (#1034): an old copy of a locked package that apply removes, or anything else, which apply keeps and reports.
 * @property {PackageCopyWrite[]} packageCopies Each artifact package copy under `.calavera/packages/` that apply writes (ADR-0029): an install, a locked package rebuilt from the artifact cache, or a copy rewritten in the project's formatter's shape, with the hash of the whole copy and the payload hash the lock records for it, and the one it replaces.
 * @property {string[]} uncheckedPackageFiles Each file of a copy apply writes that Oxfmt formats but Calavera keeps byte-exact, because it cannot check the formatter's output for that type, so `vp check` may report it (ADR-0029, Decision 1).
 * @property {TemporaryFolderLeftover[]} temporaryFolderLeftovers Each temporary folder the command could not remove once it no longer needed it (#1033), with the error's code and the remedy. The command still finishes.
 * @property {Recipe} recipe The recipe apply used, with every artifact input filled in. After a dry run, pass this recipe to apply, so the values cannot change between approval and apply.
 * @property {boolean} [managed] Whether Calavera manages the project (ADR-0035, Decision 4). Absent when a manifest decision left nothing planned.
 * @property {string} [managedBy] The other folder of the workspace that makes Calavera manage this one.
 * @property {(import("./footprint-cleanup.js").ListedRemoval | import("./footprint-cleanup.js").FootprintRemoval)[]} [removals] Present when `managed` is false: Calavera's own files that apply removes at its end. A dry run lists the ones already in the project, and a completed apply says what happened to each; `kept` and `failed` leave the cleanup unfinished.
 * @property {import("./footprint-cleanup.js").FootprintNote[]} [footprintNotes] Present when `managed` is false: what apply leaves of Calavera's on purpose, with what the person can do.
 * @property {RolledBackTransaction} [rolledBackTransaction] Present when apply first rolled back an artifact transaction that an interrupted command left (#612): the project paths the rollback restored from their backups, and those it removed because they did not exist before that transaction.
 * @property {ManifestDecision} [manifestDecision] Present when the directory has no package.json of its own but a manifest above it was found (#430): the choices, and `choice` once the person made one. Without a choice, or with abandon, nothing is planned and `changes` is empty.
 * @property {string} [planPath] The absolute path of the apply plan a dry run wrote (ADR-0024), which records the artifact versions the next apply installs; present only when the dry run wrote one.
 * @property {string} [consumedPlanPath] The absolute path of the apply plan this apply installed from and deleted (ADR-0024).
 * @property {string} [removedPlanPath] The absolute path of an apply plan this apply deleted without installing from it, because its recipe selects no artifact (ADR-0024).
 *
 * @typedef {import("./ai/artifact-inputs.js").ResolvedInput} ResolvedInput
 * @typedef {import("./integration-inputs.js").ResolvedIntegrationInput} ResolvedIntegrationInput
 * @typedef {import("./ai/artifact-wiring.js").WiringChange} WiringChange
 * @typedef {import("./ignore-lines.js").IgnoreChange} IgnoreChange
 * @typedef {import("./staging-leftovers.js").StagingLeftover} StagingLeftover
 * @typedef {import("./utils/cleanup.js").TemporaryFolderLeftover} TemporaryFolderLeftover
 *
 * @typedef {"local-edits" | "legacy-state" | "still-mentioned" | "unfollowable-link" | "unreadable"} CleanSkipReason Why clean kept a stale item, so a JSON reader can tell the reasons apart; `reason` says the same in words, with what to do.
 *
 * @typedef {object} CleanResult
 * @property {"clean"} command
 * @property {boolean} [dryRun]
 * @property {Change[]} changes
 * @property {WiringChange[]} wiringChanges Each hook block and settings group clean removes because the recipe no longer selects the artifact that wired it, so the dry run shows the exact text.
 * @property {string} message
 * @property {string} [note] Why clean left what the state lists, and what to run instead, in a project that Calavera does not manage. `message` holds it too.
 * @property {string} [removedPlanPath] The absolute path of the apply plan an earlier dry run left, which clean removed or, in a dry run, would remove (ADR-0024). It is not an entry in `changes`.
 * @property {TemporaryFolderLeftover[]} [temporaryFolderLeftovers] The apply plan, or a temporary plan file, that clean could not remove, with the error's code and the remedy. Clean still finished (ADR-0024).
 *
 * @typedef {import("./doctor-report.js").DoctorIssue} DoctorIssue
 *
 * @typedef {object} DoctorResult
 * @property {"doctor"} command
 * @property {boolean} ok False when any issue, item, or the phase line is an error.
 * @property {DoctorIssue[]} issues The phase line first, then each finding, each with its check.
 * @property {string} [phase] The project phase (ADR-0020). Absent when a record doctor cannot read
 *   stopped it before it classified (Amendment 1).
 * @property {{ level: DoctorIssue["level"], message: string }} [phaseLine]
 * @property {{ id: string, selected: boolean | null, condition: { name: string, reason: string }, unrecordedFiles: { path: string, comparedVersion: string | null, matches: boolean | null, notCompared: string | null, reason: string }[] }[]} [artifacts]
 *   Each artifact the phase function classifies, as artifacts doctor reports it.
 * @property {{ path: string, integration: string, selected: boolean, condition: { name: string, reason: string } }[]} [managedFiles]
 *   Each managed file the recipe declares.
 * @property {string[] | null} [rollbackFiles] During a pending transaction, the files its rollback
 *   would restore or remove, or null when the journal cannot be read.
 *
 * @typedef {object} InitResult
 * @property {"init"} command
 * @property {string} config
 * @property {boolean} dryRun
 * @property {Recipe} recipe
 * @property {{ ok: boolean, recipe?: Recipe, errors?: string[] }} validation
 * @property {{ integrations: unknown[], dependencies: string[], aiArtifacts: unknown[] }} explanation
 * @property {ResolvedInput[]} artifactInputs Each input a selected artifact declares, with the value the recipe records and where it came from. A value from the default was recorded without anyone choosing it.
 * @property {ResolvedIntegrationInput[]} integrationInputs Each integration option Calavera suggests a value for, with the value the recipe records and where it came from.
 * @property {ExistingRecipe} existingRecipe What the recipe path held before init wrote. init
 *   leaves an identical recipe alone and replaces a differing one only after the person confirms
 *   in a terminal (#1247); a dry run reports what the real run would find.
 * @property {ApplyResult} [applyDryRun]
 * @property {ApplyResult} [applyResult]
 *
 * @typedef {object} AgentInitResult
 * @property {"agent-init"} command
 * @property {boolean} dryRun
 * @property {PackageManager} packageManager
 * @property {Change[]} changes
 * @property {string[]} pointers
 * @property {string} nextPrompt
 * @property {string[]} nextSteps
 * @property {{ harness: McpHarness, action: "manual" | "write" | "update" | "skip", path?: string, reason?: string }} mcp
 *
 * @typedef {object} NewResult
 * @property {"new"} command
 * @property {boolean} dryRun
 * @property {boolean} confirmed
 * @property {string[]} confirmation
 * @property {string} [target]
 * @property {AgentInitResult} [bootstrap]
 * @property {{ source: string, path: string }} [recipe] The recipe `--config` copied into the scaffold.
 *
 * @typedef {{ command: `artifacts ${string}`, [key: string]: unknown }} ArtifactCommandResult
 * @typedef {import("./artifact-lifecycle.js").ArtifactLockEntry} ArtifactLockEntry
 * @typedef {import("./artifact-lifecycle.js").PackageCopyWrite} PackageCopyWrite
 * @typedef {ArtifactLockEntry & { filesAlreadyMatch: boolean }} AutoInstalledArtifact An artifact apply locks; `filesAlreadyMatch` is true when the files in the project already match its payload, so apply writes none of its outputs (#1021).
 * @typedef {import("./artifact-lifecycle.js").ArtifactRegistryReport} ArtifactRegistryReport
 * @typedef {import("./artifact-lifecycle.js").ArtifactServices} ArtifactServices
 * @typedef {ApplyResult | CleanResult | DoctorResult | InitResult | AgentInitResult | NewResult | EjectResult | ArtifactCommandResult} CommandResult
 *
 * @typedef {Omit<import("./eject.js").EjectItem, "seen"> & { outcome: "planned" | "removed" | "failed" | "skipped", error?: string }} EjectResultItem
 *   One footprint item and what this run did with it: `planned` in a dry run, a refused run, or a
 *   cancelled one. `error` holds
 *   the cause of a failed removal, or why a skipped item was kept. The check
 *   values the plan records stay internal.
 *
 * @typedef {object} EjectFolderResult What `eject` found in one folder of the project, and did there.
 * @property {string} directory The folder, relative to the root of the project; `.` is the root.
 * @property {EjectResultItem[]} items
 * @property {import("./eject.js").EjectReport[]} reported
 * @property {string[]} kept
 * @property {{ scripts: { name: string, value: string }[], devDependency?: { name: string, removeCommand: string }, problem?: string }} packageJson
 *   What `eject` reports in `package.json` and never changes (ADR-0017, Decision 4).
 * @property {RolledBackTransaction} [rolledBackTransaction] Present when eject first rolled back an
 *   artifact transaction that an interrupted command left (#612), as apply reports it.
 *
 * @typedef {object} EjectResult
 * @property {"eject"} command
 * @property {boolean} dryRun
 * @property {"nothing-to-do" | "dry-run" | "refused" | "cancelled" | "ejected" | "failed"} status
 *   `refused` is a run that cannot ask and has no `--yes`; `failed` is a run in which a removal
 *   failed or was skipped, or that kept a record, with every other item removed.
 * @property {string} message
 * @property {EjectFolderResult[]} folders The folders of the project with anything to report, in the
 *   order `eject` works through them, the root last (ADR-0033, Decision 9).
 * @property {{ directory: string, reason: string, paths: string[] }[]} elsewhere A footprint in a
 *   folder that is not part of the project, relative to the root of the project, and why it is not,
 *   which `eject` names and does not remove.
 * @property {{ directory: string, reason: string }[]} keptFolders The folders that the search for the
 *   project met and could not read, relative to the root of the project, each with the reason. `eject`
 *   leaves what they hold.
 *
 * @typedef {object} EjectRuntime
 * @property {boolean} [interactive] Whether eject can ask for approval; `canPrompt` by default.
 * @property {(message: string) => Promise<boolean>} [confirm] Asks for approval.
 * @property {(lines: SummaryLine[]) => void} [show] Prints the list the approval covers.
 * @typedef {import("./summary-lines.js").SummaryLine} SummaryLine
 */

const COMPOSER_URL = "https://calavera.schalkneethling.com/";
const STATE_FILE = ".calavera/state.json";
const EJECT_HOLDER_REASON = "a package folder an interrupted eject moved out of the project";
/** Why apply and `clean` delete a plan file at the path an earlier release used. */
const OLD_PLAN_REASON = "a plan file an earlier release wrote, which Calavera no longer reads";
// #1020: a manual MCP setup always writes, updates, or skips AGENT_BOOTSTRAP_MCP_FILE, so the Changes
// group already names it. The note points there instead of naming the file a second time.
const AGENT_BOOTSTRAP_MANUAL_MCP_SETUP =
  "Follow the MCP setup notes listed under Changes for manual setup.";
// ADR-0030: guidance moves into CALAVERA.md, so it is taken from where it is only once that file
// holds it.
const AGENT_BOOTSTRAP_NO_DESTINATION = "Left, until the current guidance is in a file of its own.";
export const AGENT_BOOTSTRAP_SKILL_RECIPE = {
  ai: [{ type: "skill", src: "skills/calavera" }],
};
const AGENT_BOOTSTRAP_SKILL_PATH = fileURLToPath(new URL("./bootstrap/calavera/", import.meta.url));

/**
 * The source of the bootstrap skill, by artifact ID: the copy bundled in this package unless a test
 * passes the same files from elsewhere, such as a packed install in a Yarn zip (#939).
 *
 * @param {string} [skillPath]
 */
export function agentBootstrapSkillSources(skillPath = AGENT_BOOTSTRAP_SKILL_PATH) {
  return new Map([[BOOTSTRAP_SKILL_ID, skillPath]]);
}
const VARLOCK_SCHEMA = `# @defaultSensitive=false
# @defaultRequired=infer

# Application environment
# @type=enum(development, staging, production)
# @required
APP_ENV=development
`;
const VARLOCK_GITIGNORE_HEADING = "# Varlock";
const VARLOCK_GITIGNORE_COMMENTS = [
  "# Varlock recommends committing non-local .env.* files.",
  "# Review broader existing ignore rules before opting into that convention.",
];
const VARLOCK_GITIGNORE_LINES = [`!${VARLOCK_SCHEMA_PATH}`, ".env.local", ".env.*.local"];

/** @type {Record<PackageManager, PackageManagerCommands>} */
const packageManagerCommands = {
  npm: {
    init: ["npm", ["init", "-y"]],
    installDev: (dependencies) => ["npm", ["install", "--save-dev", ...dependencies]],
    remove: (dependencies) => ["npm", ["uninstall", ...dependencies]],
    run: (script) => `npm run ${script}`,
  },
  pnpm: {
    init: ["pnpm", ["init"]],
    installDev: (dependencies) => ["pnpm", ["add", "--save-dev", ...dependencies]],
    remove: (dependencies) => ["pnpm", ["remove", ...dependencies]],
    run: (script) => `pnpm ${script}`,
  },
  yarn: {
    init: ["yarn", ["init", "-y"]],
    installDev: (dependencies) => ["yarn", ["add", "--dev", ...dependencies]],
    remove: (dependencies) => ["yarn", ["remove", ...dependencies]],
    run: (script) => `yarn ${script}`,
  },
  bun: {
    init: ["bun", ["init", "-y"]],
    installDev: (dependencies) => ["bun", ["add", "--dev", ...dependencies]],
    remove: (dependencies) => ["bun", ["remove", ...dependencies]],
    run: (script) => `bun run ${script}`,
  },
};

/**
 * The member globs of the workspace whose root is `directory`, as the package
 * manager in use reads them, or nothing when `directory` is not a workspace
 * root. pnpm reads only `packages` in `pnpm-workspace.yaml`, and warns that it
 * does not support the `package.json` field. npm, Yarn, and Bun read
 * `workspaces` in `package.json`, as an array or as an object whose `packages`
 * is an array. An empty list does not make a workspace root, nor does a
 * `pnpm-workspace.yaml` that only holds catalogs, as `vp create vite:library`
 * writes. A missing or unparseable `pnpm-workspace.yaml` counts as absent, as
 * a missing file does in Vite+ detection (ADR-0013, Decision 4).
 *
 * @param {string} directory
 * @param {PackageJSON | undefined} packageJSON
 * @param {PackageManager} packageManager
 * @returns {Promise<string[] | undefined>}
 */
async function workspacePackagePatterns(directory, packageJSON, packageManager) {
  /** @type {unknown} */
  let listed;

  if (packageManager === "pnpm") {
    try {
      listed = parseYAML(await readFile(join(directory, "pnpm-workspace.yaml"), "utf8"))?.packages;
    } catch {
      return undefined;
    }
  } else {
    const workspaces = packageJSON?.workspaces;
    listed = Array.isArray(workspaces) ? workspaces : workspaces?.packages;
  }

  return memberPatternsIn(listed);
}

/**
 * Whether the workspace root or any member defines a `test` script, which is
 * what `vp run -r test` needs: it selects every package, including the root,
 * runs each one's `test` script, and fails with `Task "test" not found` when
 * none has one. `workspaceMemberManifests` finds the members.
 *
 * @param {string} directory
 * @param {PackageJSON | undefined} packageJSON
 * @param {string[]} patterns
 */
async function workspaceDefinesTestScript(directory, packageJSON, patterns) {
  if (typeof packageJSON?.scripts?.test === "string") {
    return true;
  }

  for await (const manifestPath of workspaceMemberManifests(directory, patterns)) {
    try {
      const manifest = JSON.parse(await readFile(join(directory, manifestPath), "utf8"));
      if (typeof manifest?.scripts?.test === "string") {
        return true;
      }
    } catch {
      // An unreadable member manifest defines no script vp run can run.
    }
  }

  return false;
}

/**
 * The Vite+ commands the generated `quality` script runs before Calavera's
 * own scripts when apply delegates to Vite+, `vp check` and then the tests,
 * with any Vite+ step left out and why. A workspace root runs every package's
 * `test` script with `vp run -r test`, the form the `vp create vite:monorepo`
 * template uses, and leaves the step out when no package defines `test`; any
 * other project runs `vp test --passWithNoTests`, so a project without test
 * files passes. A project apply does not delegate to Vite+ gets none
 * (ADR-0013).
 *
 * @param {VitePlusDetection} detection
 * @param {string} directory
 * @param {PackageJSON | undefined} packageJSON
 * @param {PackageManager} packageManager
 * @returns {Promise<{ steps: string[], omittedSteps: QualityStepOmission[] }>}
 */
async function vitePlusQualitySteps(detection, directory, packageJSON, packageManager) {
  if (!delegatesToVitePlus(detection)) {
    return { steps: [], omittedSteps: [] };
  }

  const patterns = await workspacePackagePatterns(directory, packageJSON, packageManager);

  if (!patterns) {
    return { steps: ["vp check", "vp test --passWithNoTests"], omittedSteps: [] };
  }

  if (await workspaceDefinesTestScript(directory, packageJSON, patterns)) {
    return { steps: ["vp check", "vp run -r test"], omittedSteps: [] };
  }

  return {
    steps: ["vp check"],
    omittedSteps: [
      {
        step: "vp run -r test",
        reason:
          'neither the workspace root nor any workspace member defines a test script, so vp run -r test would fail with Task "test" not found.',
      },
    ],
  };
}

/**
 * Whether a file in `directory` matches one of `patterns`, and, with `findFolder`, the first
 * folder that matches. Stryker's tap runner runs node on every match, folders included, so a
 * folder match makes its run fail. Like Vitest and node --test, the search skips `node_modules`;
 * like Vitest, it also skips `.git`.
 *
 * @param {string} directory
 * @param {string[]} patterns
 * @param {{ findFolder: boolean }} options
 * @returns {Promise<{ hasFile: boolean, folder?: string }>}
 */
async function matchTestFiles(directory, patterns, { findFolder }) {
  let hasFile = false;
  /** @type {string | undefined} */
  let folder;
  for await (const entry of glob(patterns, {
    cwd: directory,
    exclude: ["**/node_modules/**", "**/.git/**"],
    withFileTypes: true,
  })) {
    if (entry.isDirectory()) {
      if (findFolder) {
        folder ??= relative(directory, resolve(directory, entry.parentPath, entry.name));
      }
    } else {
      hasFile = true;
    }
    if (hasFile && (!findFolder || folder !== undefined)) {
      break;
    }
  }
  return { hasFile, folder };
}

/** @param {string[]} values */
const quotedList = (values) => values.map((value) => JSON.stringify(value)).join(", ");

/**
 * Why an integration needs a project that Vite+ manages, as the clause after "because" in the
 * stop's message. An integration that runs the project's tests with Vitest reads the Vitest that
 * vite-plus installs.
 * Every other integration falls under ADR-0009, which gives no JavaScript or TypeScript test tooling
 * to a project that has not adopted Vite+.
 *
 * @param {Integration} integration
 * @param {import("./stryker-options.js").SelectedTestRunner | undefined} runner
 */
function vitePlusReason({ runsProjectTests }, runner) {
  return runsProjectTests && (runner === undefined || runner.id === "vitest")
    ? "it runs the project's tests with the Vitest that vite-plus installs"
    : "Calavera provides no JavaScript or TypeScript test tooling to a project that has not adopted Vite+";
}

/**
 * What the dry run says about the runner an integration drives and the config it writes for it,
 * so the approval covers the runner and every setting of the config (#736).
 *
 * @param {string} id
 * @param {import("./stryker-options.js").SelectedTestRunner} runner
 */
function testRunnerNote(id, runner) {
  const plugin = runner.dependencies.join(", ");
  const config = `${STRYKER_CONFIG_PATH} will hold ${JSON.stringify(createStrykerConfig(runner))}`;
  if (runner.id === "vitest") {
    return `${id} runs the project's Vitest tests through ${plugin}, so ${config}. For a project that tests with node:test, set integrationOptions.${id}.testRunner to "node:test".`;
  }
  return `${id} runs the project's ${runner.label} tests through ${plugin}, so ${config}. The tap runner measures coverage inside each test file's own process, so code that a test reaches only through a child process does not count as covered by that test: Stryker reports a mutant there as not covered, or as survived when another test file covers it, although that test might kill it. Check those mutants by hand.`;
}

/**
 * The warning for a project where no file matches the test files the runner reads.
 *
 * @param {string} id
 * @param {import("./stryker-options.js").SelectedTestRunner} runner
 * @returns {ProjectInspectionFinding}
 */
function noTestFilesFinding(id, runner) {
  if (runner.id === "vitest") {
    return {
      severity: "warning",
      kind: "no-vitest-test-files",
      message: `No file in this project matches Vitest's default test pattern, "${runner.testFiles.join('", "')}", so ${id} has no tests to run, and its run stops with an error until the project has Vitest tests. A project whose Vite config sets test.include to other files can ignore this warning.`,
    };
  }
  const outcome = `so ${id} has no tests to run, and its run stops with an error until the project has ${runner.label} tests that match them.`;
  return {
    severity: "warning",
    kind: "no-node-test-files",
    message:
      runner.testFilesSource === "recipe"
        ? `No file in this project matches integrationOptions.${id}.testFiles, ${quotedList(runner.testFiles)}, ${outcome} Record the paths that the project's test script passes to node --test in integrationOptions.${id}.testFiles.`
        : `No file in this project matches the files node --test runs by default, ${quotedList(runner.testFiles)}, ${outcome} If the project's test script passes other paths to node --test, record those paths in integrationOptions.${id}.testFiles.`,
  };
}

/**
 * The warning for a test-file glob that matches a folder, which the tap runner would run with
 * node, so its run would fail.
 *
 * @param {string} id
 * @param {import("./stryker-options.js").SelectedTestRunner} runner
 * @param {string} folder
 * @returns {ProjectInspectionFinding}
 */
function testFilesFolderFinding(id, runner, folder) {
  const outcome = `match the folder ${JSON.stringify(folder)}, and Stryker's tap runner runs node on every match, so its run stops with an error.`;
  const example = JSON.stringify(`${folder}/**/*.test.*`);
  return {
    severity: "warning",
    kind: "node-test-files-folder",
    message:
      runner.testFilesSource === "recipe"
        ? `The globs in integrationOptions.${id}.testFiles ${outcome} Change the globs so that they match only test files, such as ${example}.`
        : `The files node --test runs by default ${outcome} Rename the folder, or record globs that match only test files in integrationOptions.${id}.testFiles, such as ${example}.`,
  };
}

/**
 * The findings for selected integrations that need Vite+ (catalog `requiresVitePlus`, ADR-0014
 * Decision 2), that need Vite+ or a recorded serve command (catalog
 * `requiresVitePlusOrServeCommand`, ADR-0037 Decision 2), that run the project's tests (catalog
 * `runsProjectTests`), or that apply only in a package (catalog `appliesAt: "package"`, the owner's
 * decision of 2026-11-09 on #734). An error means the dry run and apply stop before anything is
 * written: where apply does not delegate to Vite+ (ADR-0009), and at a workspace root. A warning,
 * which does not stop, says that no file matches the test files of the runner the recipe selects;
 * for Vitest, a `test.include` in the Vite config can name other files, so that alone is no reason
 * to stop. An info finding names the runner and the config apply writes for it (#736). For
 * bombadil, an info finding names the platforms it runs on, another shows the commands the recipe
 * records, and a warning says when the runner uses vp and the project has no index.html (ADR-0027,
 * Decisions 2 and 5, and ADR-0037, Decision 4). Whether `directory` is a workspace root is read
 * from the files on disk for every package manager, so the stop does not depend on which package
 * manager apply resolves. `packageManager` only names the command in the message.
 *
 * @param {Integration[]} integrations
 * @param {Record<string, unknown> | undefined} integrationOptions
 * @param {VitePlusDetection} detection
 * @param {string} directory
 * @param {PackageJSON | undefined} packageJSON
 * @param {PackageManager} packageManager
 * @returns {Promise<ProjectInspectionFinding[]>}
 */
async function packageTestFindings(
  integrations,
  integrationOptions,
  detection,
  directory,
  packageJSON,
  packageManager,
) {
  /** @type {ProjectInspectionFinding[]} */
  const findings = [];
  /** @type {boolean | undefined} */
  let workspaceRoot;

  for (const integration of integrations) {
    const { id, requiresVitePlus, requiresVitePlusOrServeCommand, runsProjectTests, appliesAt } =
      integration;
    const runner = selectedTestRunner(integration, integrationOptions);
    if (requiresVitePlus && !delegatesToVitePlus(detection)) {
      findings.push({
        severity: "error",
        kind: "vite-plus-required",
        message: `${id} needs a project that Vite+ manages, because ${vitePlusReason(integration, runner)}, and Vite+ does not manage this project. The dry run and apply stop before writing anything. Run vp create or vp migrate to adopt Vite+, then apply again, or remove ${id} from this recipe.`,
      });
      continue;
    }

    if (
      requiresVitePlusOrServeCommand &&
      !delegatesToVitePlus(detection) &&
      !recordedBombadilCommands(integrationOptions)
    ) {
      findings.push(serveCommandRequiredFinding(id));
      continue;
    }

    if (
      appliesAt === "package" &&
      (workspaceRoot ??= await isWorkspaceRoot(directory, packageJSON))
    ) {
      const reason = runsProjectTests
        ? ", because it runs the tests of the project it is applied to and a workspace root has none of its own"
        : "";
      const members = runsProjectTests && runner ? ` that has ${runner.label} tests` : "";
      findings.push({
        severity: "error",
        kind: "workspace-root",
        message: `${id} applies in each workspace member, not at the workspace root${reason}. The dry run and apply stop before writing anything. Apply a recipe that selects ${id} from each workspace member${members} (cd <member> && ${projectLocalCommandCatalog[packageManager].applyDryRun}), and remove ${id} from this recipe.`,
      });
      continue;
    }

    if (runsProjectTests && runner) {
      findings.push({ severity: "info", kind: "test-runner", message: testRunnerNote(id, runner) });
      // Only the tap runner runs node on every match; Vitest finds its own test files.
      const { hasFile, folder } = await matchTestFiles(directory, runner.testFiles, {
        findFolder: runner.strykerTestRunner === "tap",
      });
      if (folder !== undefined) {
        findings.push(testFilesFolderFinding(id, runner, folder));
      }
      if (!hasFile) {
        findings.push(noTestFilesFinding(id, runner));
      }
    }

    if (id === BOMBADIL_ID) {
      findings.push(...(await bombadilFindings(integration, integrationOptions, directory)));
    }
  }

  return findings;
}

/**
 * Whether `directory` is the root of a workspace for any package manager: `pnpm-workspace.yaml`
 * lists member patterns, as pnpm reads it, or `package.json` does in `workspaces`, as npm, Yarn,
 * and Bun read it.
 *
 * @param {string} directory
 * @param {PackageJSON | undefined} packageJSON
 */
async function isWorkspaceRoot(directory, packageJSON) {
  return (
    (await workspacePackagePatterns(directory, packageJSON, "pnpm")) !== undefined ||
    (await workspacePackagePatterns(directory, packageJSON, "npm")) !== undefined
  );
}

/**
 * Stops the dry run and apply, before anything is written, on the error findings of
 * `packageTestFindings`.
 *
 * @param {ProjectInspectionFinding[]} findings
 */
function assertNoPackageTestErrors(findings) {
  const errors = findings.filter(({ severity }) => severity === "error");
  if (errors.length > 0) {
    throw new Error(errors.map(({ message }) => message).join("\n"));
  }
}

/**
 * The commands Calavera put in the Stylelint scripts before 3.0.0, when the
 * recipe could also select Oxlint (removed in 48fb31e, CAL-012) and ESLint
 * (removed in d0a69be, CAL-015). Parts were joined with ` && ` in this order.
 * Releases 1.0.1 to 2.0.6 wrapped each part in the run-if-files helper, which
 * dd40dc3 stopped generating; 2.1.0 to 2.6.0 wrote the parts bare. The current
 * value, Stylelint alone, is the one `buildScripts` plans.
 */
const historicalLintParts = {
  lint: ["oxlint .", "eslint .", 'stylelint "**/*.{css,scss}"'],
  "lint:fix": ["oxlint --fix .", "eslint --fix .", 'stylelint "**/*.{css,scss}" --fix'],
};
const historicalLintPartLabels = ["JavaScript/TypeScript", "JavaScript/TypeScript", "CSS"];
const historicalLintPartExtensions = ["js,jsx,ts,tsx,mjs,cjs", "js,jsx,ts,tsx,mjs,cjs", "css,scss"];
const stylelintPartIndex = 2;

/**
 * The values an earlier release wrote for `script` that apply may rename:
 * each ordered selection of the historical parts that includes the Stylelint
 * part, bare and wrapped in run-if-files. A selection without Stylelint, such
 * as `eslint .`, is not renamed even though a release could have written it,
 * because a user's own script can hold the same value, and renaming it would
 * replace that script with Stylelint (ADR-0013, Decision 6).
 *
 * @param {"lint" | "lint:fix"} script
 */
function historicalLintValues(script) {
  const parts = historicalLintParts[script];
  /** @type {Set<string>} */
  const values = new Set();

  for (let selection = 1; selection < 2 ** parts.length; selection += 1) {
    const indexes = parts.map((_, index) => index).filter((index) => selection & (1 << index));
    if (!indexes.includes(stylelintPartIndex)) {
      continue;
    }
    values.add(indexes.map((index) => parts[index]).join(" && "));
    values.add(
      indexes
        .map(
          (index) =>
            `node .calavera/run-if-files.mjs "${historicalLintPartLabels[index]}" "${historicalLintPartExtensions[index]}" -- ${parts[index]}`,
        )
        .join(" && "),
    );
  }

  return values;
}

/**
 * The `lint:html` value every release from 2.3.0 to 4.1.0 wrote whenever html-validate was
 * selected; 5.0.0 and later write the wrapper value instead. It is the one value an earlier release
 * wrote that the state can prove Calavera wrote (ADR-0025, Decision 3).
 */
const EARLIER_LINT_HTML = 'html-validate "**/*.html"';

/**
 * The state keys whose presence shows that a release from 6.0.0 on, or one with the quality or
 * package script record, wrote the state: `aiWiring` from 6.0.0, `qualityScript` from 7.0.0, and
 * `packageScripts` from ADR-0025 (Decision 3, fact 4).
 */
const LATER_STATE_KEYS = ["aiWiring", "qualityScript", "packageScripts"];

/**
 * Whether the state proves that a release from 2.3.0 to 4.1.0 made the last apply that selected
 * html-validate, so a `lint:html` of `EARLIER_LINT_HTML` is Calavera's (ADR-0025, Decision 3). All
 * four facts must hold:
 *
 * 1. The state shows an earlier apply, and its integrations hold html-validate.
 * 2. The state does not record `scripts/lint-html.mjs`, and the file is absent, because every
 *    release from 5.0.0 on plans and records that wrapper with html-validate.
 * 3. The state records `.htmlvalidate.json`, which every release from 2.3.0 on records with
 *    html-validate.
 * 4. The state file has none of `LATER_STATE_KEYS`. `normalizeState` sets `aiWiring` on every
 *    state, so the file's own keys are read.
 *
 * A fact this misses can only keep a script Calavera wrote, never overwrite the person's.
 *
 * @param {CalaveraState} state
 * @returns {Promise<boolean>}
 */
async function stateProvesEarlierLintHtml(state) {
  if (!stateShowsEarlierApply(state) || !state.integrations.includes("html-validate")) {
    return false;
  }
  if (
    managedFileStateForPath(state, HTML_VALIDATE_WRAPPER_PATH) !== undefined ||
    (await projectFileExists(HTML_VALIDATE_WRAPPER_PATH)) ||
    managedFileStateForPath(state, ".htmlvalidate.json") === undefined
  ) {
    return false;
  }
  const raw = await readJSON(STATE_FILE);
  return isPlainObject(raw) && !LATER_STATE_KEYS.some((key) => Object.hasOwn(raw, key));
}

/**
 * Generated scripts whose name changed. Before ADR-0013, Calavera wrote the
 * Stylelint scripts as `lint` and `lint:fix`, and the recipe flags that
 * request them still carry those names. `inQuality` marks the script the old
 * `quality` script ran.
 *
 * @type {ReadonlyArray<ScriptRename & { from: "lint" | "lint:fix", inQuality: boolean }>}
 */
const renamedPackageScripts = Object.freeze([
  { from: "lint", to: "lint:styles", inQuality: true },
  { from: "lint:fix", to: "lint:styles:fix", inQuality: false },
]);

/**
 * How apply treats scripts under a name Calavera no longer uses, in a project
 * it applied to before. An old script is Calavera's when its value is exactly
 * the value planned under the new name or one an earlier release wrote
 * (`historicalLintValues`). Calavera's script is renamed, keeping its position,
 * unless the new name already holds a different value, which is the user's:
 * then nothing is renamed or overwritten (`blocked`). Any other old value is
 * the user's and is kept (`kept`). Only names the plan writes are considered
 * (ADR-0013, Decision 6).
 *
 * @param {Record<string, unknown>} packageScripts
 * @param {Record<string, string>} plannedScripts
 */
function planScriptRenames(packageScripts, plannedScripts) {
  /** @type {ScriptRename[]} */
  const renamed = [];
  /** @type {Array<ScriptRename & { inQuality: boolean }>} */
  const kept = [];
  /** @type {ScriptRename[]} */
  const blocked = [];

  for (const { from, to, inQuality } of renamedPackageScripts) {
    const value = packageScripts[from];

    if (typeof plannedScripts[to] !== "string" || typeof value !== "string") {
      continue;
    }

    if (value !== plannedScripts[to] && !historicalLintValues(from).has(value)) {
      kept.push({ from, to, inQuality });
    } else if (Object.hasOwn(packageScripts, to) && packageScripts[to] !== plannedScripts[to]) {
      // Settled 2026-12-01 on #624: any value of the person's under the new name blocks the rename,
      // whatever its type, so a `lint:styles` of 42 or null is never overwritten.
      blocked.push({ from, to });
    } else {
      renamed.push({ from, to });
    }
  }

  return { renamed, kept, blocked };
}

/**
 * Whether `directory` is the root of a pnpm workspace: its
 * `pnpm-workspace.yaml` lists member packages. The file is read whichever
 * package manager Calavera resolved, because in a project Vite+ manages, Vite+
 * runs the package manager the project pins (ADR-0012).
 *
 * @param {string} directory
 */
async function isPnpmWorkspaceRoot(directory) {
  return (await workspacePackagePatterns(directory, undefined, "pnpm")) !== undefined;
}

/**
 * The command that installs a recipe's development dependencies. When Vite+
 * manages the project, Vite+ installs them with `vp add -D`, so they are
 * installed with the package manager and version the project pins, and the
 * package manager Calavera resolved plays no part; every other project keeps
 * its package manager's own command (ADR-0012).
 *
 * At the root of a pnpm workspace, pnpm refuses to add a dependency unless
 * `-w` (`--workspace-root`) is given (`ERR_PNPM_ADDING_TO_ROOT`), so both
 * `vp add`, which runs pnpm there, and pnpm's own command get `-w` (#731).
 * pnpm raises that error only when more than one package pattern is listed,
 * but it accepts `-w` at any workspace root, so `-w` is passed for a single
 * pattern too. `-w` is the flag `vp add` documents for the workspace root, so
 * Calavera does not translate it per package manager. npm, Yarn, and Bun
 * commands are unchanged.
 *
 * `allowBuilds` names the packages whose install script the command approves (ADR-0036, Decision 7).
 * The caller takes it from `planBuildApprovals`, because only some versions of pnpm accept the option.
 *
 * @param {PackageManager} packageManager
 * @param {VitePlusDetection} detection
 * @param {string[]} dependencies
 * @param {{ pnpmWorkspaceRoot?: boolean, allowBuilds?: string[] }} [options]
 * @returns {[string, string[]]}
 */
export function devDependencyInstallCommand(
  packageManager,
  detection,
  dependencies,
  { pnpmWorkspaceRoot = false, allowBuilds = [] } = {},
) {
  const pnpmOptions = [
    ...(pnpmWorkspaceRoot ? ["-w"] : []),
    ...allowBuilds.map((name) => `--allow-build=${name}`),
  ];

  if (delegatesToVitePlus(detection)) {
    return ["vp", ["add", "-D", ...pnpmOptions, ...dependencies]];
  }

  return packageManager === "pnpm"
    ? packageManagerCommands.pnpm.installDev([...pnpmOptions, ...dependencies])
    : packageManagerCommands[packageManager].installDev(dependencies);
}

/**
 * The command that removes development dependencies, which `eject` reports for the
 * `create-project-calavera` dependency and never runs (ADR-0017, Decision 4). It follows
 * `devDependencyInstallCommand`: `vp remove` when Vite+ manages the project, and the package
 * manager's own command otherwise. npm, pnpm, Bun, and Yarn 2 or later need no flag at the root of
 * a workspace, and Calavera does not support Yarn 1, the one that does (ADR-0023).
 *
 * @param {PackageManager} packageManager
 * @param {VitePlusDetection} detection
 * @param {string[]} dependencies
 * @returns {[string, string[]]}
 */
export function devDependencyRemoveCommand(packageManager, detection, dependencies) {
  return delegatesToVitePlus(detection)
    ? ["vp", ["remove", ...dependencies]]
    : packageManagerCommands[packageManager].remove(dependencies);
}

/**
 * A command as it can be pasted into a shell. On POSIX shells each argument
 * goes through `quoteShellToken`, which single-quotes anything zsh or bash
 * would split or expand, including a backslash and a leading `=` (#1037,
 * #1026). On Windows an argument that is not a plain word is quoted in
 * cmd-style double quotes, and a backslash counts as a plain word character
 * because it is a path separator, so a Node.js path under `Program Files`
 * stays one argument (ADR-0012, Open questions).
 *
 * @param {[string, string[]]} command
 * @param {NodeJS.Platform} [platform]
 */
export function formatCommand([command, commandArgs], platform = process.platform) {
  const parts = [command, ...commandArgs];
  if (platform !== "win32") {
    return parts.map(quoteShellToken).join(" ");
  }

  return parts
    .map((part) => (/^[\w@%+=:,./\\-]+$/.test(part) ? part : `"${part.replaceAll('"', '\\"')}"`))
    .join(" ");
}

/**
 * How a spawned command failed, so a Calavera error is diagnosable without
 * its `cause`: the exit code, the signal, or why it could not start, and the
 * last lines of the standard output Calavera captured, at most
 * FAILURE_OUTPUT_LINES lines of at most FAILURE_OUTPUT_LINE_LENGTH characters
 * each. Standard error is inherited, so the terminal already shows it. The
 * CLI and the MCP server redact the output when they display the error.
 *
 * @param {unknown} error
 */
export function describeCommandFailure(error) {
  const failure = isPlainObject(error) ? error : {};
  let outcome;

  if (typeof failure.exitCode === "number") {
    outcome = `It exited with code ${failure.exitCode}.`;
  } else if (typeof failure.signal === "string") {
    outcome = `It was terminated by signal ${failure.signal}.`;
  } else {
    const reason = isNotEmptyString(failure.code)
      ? failure.code
      : error instanceof Error
        ? error.message
        : String(error);
    outcome = `It could not start: ${reason}.`;
  }

  const output =
    typeof failure.stdout === "string"
      ? stripVTControlCharacters(failure.stdout)
          .trim()
          .split("\n")
          .slice(-FAILURE_OUTPUT_LINES)
          .map(truncateFailureLine)
          .join("\n")
      : "";

  return output ? `${outcome}\nIts last output:\n${output}` : outcome;
}

/**
 * Locates the `vp` bin of the vite-plus package the project itself resolves,
 * the way Node.js resolves any dependency: from the project directory's own
 * `node_modules`, then each ancestor's, so a workspace member finds a
 * vite-plus installed at the workspace root. The bin is started with the
 * running Node.js, so neither `PATH` nor a Windows `.cmd` shim is involved,
 * and a globally installed `vp` of another version is never used
 * (ADR-0012, Decision 2). Each way this can fail has its own message.
 *
 * @param {string} projectDirectory
 * @returns {Promise<string>}
 */
async function resolveProjectVpBin(projectDirectory) {
  let manifestPath;

  try {
    manifestPath = createRequire(join(projectDirectory, "package.json")).resolve(
      "vite-plus/package.json",
    );
  } catch (error) {
    const code = isPlainObject(error) ? error.code : undefined;

    if (code === "MODULE_NOT_FOUND") {
      throw new Error(
        `vite-plus is not installed: no node_modules/vite-plus was found in ${projectDirectory} or any ancestor directory`,
        { cause: error },
      );
    }

    if (code === "ERR_PACKAGE_PATH_NOT_EXPORTED") {
      throw new Error(
        "the installed vite-plus does not export ./package.json, so its vp bin cannot be located",
        { cause: error },
      );
    }

    throw new Error(
      `vite-plus could not be resolved from ${projectDirectory} (${error instanceof Error ? error.message : String(error)})`,
      { cause: error },
    );
  }

  let manifest;

  try {
    manifest = await readJSON(manifestPath);
  } catch (error) {
    throw new Error(`${manifestPath} could not be read`, { cause: error });
  }

  const bins = isPlainObject(manifest) ? manifest.bin : undefined;
  const bin = isPlainObject(bins) ? bins.vp : undefined;

  if (!isNotEmptyString(bin)) {
    throw new Error(`${manifestPath} does not declare a vp bin in its bin field`);
  }

  const packageDirectory = dirname(manifestPath);
  const binPath = resolve(packageDirectory, bin);
  if (!isPathBelow(packageDirectory, binPath)) {
    throw new Error(`${manifestPath} declares a vp bin outside the vite-plus package: ${bin}`);
  }

  if (!(await fileExists(binPath))) {
    throw new Error(
      `${manifestPath} declares the vp bin ${bin}, but ${binPath} does not exist, so the vite-plus installation is incomplete`,
    );
  }

  return binPath;
}

/**
 * The version of the pnpm that runs in the project, which can be another one than package.json pins.
 * Nothing when pnpm does not say, and the install then shows why.
 *
 * @param {string} projectDirectory
 * @returns {Promise<string | undefined>}
 */
async function installedPnpmVersion(projectDirectory) {
  try {
    const { stdout } = await execa("pnpm", ["--version"], {
      cwd: projectDirectory,
      env: withCorepackAutoPinOff(process.env),
      extendEnv: false,
      stdin: "ignore",
    });
    return stdout.trim();
  } catch {
    return undefined;
  }
}

/**
 * The install apply runs, decided once from one detection made before
 * anything is written, so a dry run and the apply that follows it always name
 * the same command. `spawn` is what apply starts: for `vp`, the project's own
 * vp bin started with the running Node.js; for any other command, that
 * command from `PATH`, as before. When the project's vite-plus cannot be
 * located, `spawn` is undefined and `problem` says why.
 *
 * @param {PackageManager} packageManager
 * @param {VitePlusDetection} detection
 * @param {string[]} dependencies
 * @param {string} projectDirectory
 * @param {{ explicitPackageManager: boolean, allowBuilds: string[] }} options `allowBuilds` names
 *   the dependencies whose install script the catalog says has to run.
 */
async function planDevDependencyInstall(
  packageManager,
  detection,
  dependencies,
  projectDirectory,
  { explicitPackageManager, allowBuilds },
) {
  const approvals = await planBuildApprovals({
    packages: allowBuilds,
    directory: projectDirectory,
    vitePlus: delegatesToVitePlus(detection),
    packageManager,
    pnpmVersion: () => installedPnpmVersion(projectDirectory),
  });
  const command = devDependencyInstallCommand(packageManager, detection, dependencies, {
    pnpmWorkspaceRoot: await isPnpmWorkspaceRoot(projectDirectory),
    allowBuilds: approvals,
  });
  /** @type {string[]} */
  const notes = [];
  if (approvals.length > 0) {
    notes.push(
      `pnpm records in its settings, ${PNPM_WORKSPACE_FILE} or package.json, that the install script of ${approvals.join(", ")} may run.${
        delegatesToVitePlus(detection)
          ? ` Calavera then formats a ${PNPM_WORKSPACE_FILE} that this changes, if Vite+ manages the folder it is in and the file was in the formatter's shape before.`
          : ""
      }`,
    );
  }

  if (command[0] !== "vp") {
    return { command, spawn: command, problem: undefined, notes, approvals };
  }

  if (explicitPackageManager) {
    notes.push(
      `The package manager given to Calavera (${packageManager}) does not change this command: Vite+ installs with the package manager the project pins.`,
    );
  }

  if (detection.status === "unknown") {
    notes.push(
      `This directory has no package.json; apply creates one with ${formatCommand(packageManagerCommands[packageManager].init)}.`,
    );
  }

  try {
    const vpBin = await resolveProjectVpBin(projectDirectory);
    /** @type {[string, string[]]} */
    const spawn = [process.execPath, [vpBin, ...command[1]]];
    notes.push(`${VP_RUNNER_NOTE_PREFIX}${formatCommand(spawn)}`);
    return { command, spawn, problem: undefined, notes, approvals };
  } catch (error) {
    // --no-install does not get around this: apply formats the files it writes with the same vp
    // (#669), so the project's dependencies must be installed either way.
    const problem = new Error(
      `Vite+ manages this project, so Calavera installs development dependencies with the project's own vp add, but ${error instanceof Error ? error.message : String(error)}. Install the project's dependencies, then run apply again. Calavera stopped before writing anything.`,
      { cause: error },
    );
    notes.push(`Apply with the install stops before writing anything: ${problem.message}`);
    return { command, spawn: undefined, problem, notes, approvals };
  }
}

/**
 * Says which packages of the install command the project already lists in devDependencies, so a
 * dry run that changes no file still explains why apply runs the install, and what it can change
 * (#749, #617). Apply does not skip them: the package manager decides whether to move them.
 *
 * @param {string[]} dependencies
 * @param {PackageJSON} packageJSON
 * @returns {string[]}
 */
function declaredDevDependencyNotes(dependencies, packageJSON) {
  const devDependencies = isPlainObject(packageJSON.devDependencies)
    ? packageJSON.devDependencies
    : {};
  const declared = dependencies.filter((name) => Object.hasOwn(devDependencies, name));
  if (declared.length === 0) return [];
  if (declared.length === dependencies.length) {
    return [
      "Every package in this command is already a dev dependency of the project; apply still runs the command, which can update their versions and the lockfile.",
    ];
  }
  return [
    declared.length === 1
      ? `${declared[0]} is already a dev dependency of the project; apply still installs it with the others, which can update its version and the lockfile.`
      : `${declared.join(", ")} are already dev dependencies of the project; apply still installs them with the others, which can update their versions and the lockfile.`,
  ];
}

/** @type {PackageManager[]} */
const supportedPackageManagers = /** @type {PackageManager[]} */ (
  Object.keys(packageManagerCommands)
);
/** @type {McpHarness[]} */
const supportedMcpHarnesses = ["claude-code", "codex", "cursor", "opencode", "skip"];
const supportedProfiles = profileIdsForRecipe();
// The profile that --yes takes when --profile is not given.
const defaultProfile = "default";
const recipePackageManagers = packageManagerIdsForRecipe();
const args = process.argv.slice(2);
/** @type {import("node:util").ParseArgsOptionsConfig} */
const cliParseOptions = {
  config: { type: "string" },
  apply: { type: "boolean" },
  "dry-run": { type: "boolean" },
  help: { type: "boolean", short: "h" },
  init: { type: "boolean" },
  json: { type: "boolean" },
  "mcp-harness": { type: "string" },
  "no-install": { type: "boolean" },
  yes: { type: "boolean" },
  "package-manager": { type: "string" },
  profile: { type: "string" },
  integration: { type: "string", multiple: true, default: [] },
  integrations: { type: "string", multiple: true, default: [] },
  tool: { type: "string", multiple: true, default: [] },
  tools: { type: "string", multiple: true, default: [] },
  "ai-artifact": { type: "string", multiple: true, default: [] },
  "ai-artifacts": { type: "string", multiple: true, default: [] },
  force: { type: "boolean" },
  tag: { type: "string", default: "latest" },
  all: { type: "boolean" },
  "check-updates": { type: "boolean" },
  "manifest-choice": { type: "string" },
  managed: { type: "boolean" },
};

/**
 * @param {string | undefined} value
 * @returns {string[]}
 */
function listFlagValues(value) {
  return (value ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * @param {unknown[]} values
 * @returns {string[]}
 */
function collectListValues(...values) {
  return values.flatMap((value) =>
    Array.isArray(value)
      ? value.flatMap((item) => (typeof item === "string" ? listFlagValues(item) : []))
      : typeof value === "string"
        ? listFlagValues(value)
        : [],
  );
}

/**
 * @param {unknown} value
 * @returns {string | undefined}
 */
function optionalStringValue(value) {
  return typeof value === "string" ? value : undefined;
}

/**
 * @param {string} value
 * @returns {{ id: string, target?: string }}
 */
function parseAiArtifactFlag(value) {
  const separatorIndex = value.indexOf("@");

  if (separatorIndex <= 0 || separatorIndex === value.length - 1) {
    return { id: value };
  }

  return {
    id: value.slice(0, separatorIndex),
    target: value.slice(separatorIndex + 1),
  };
}

/**
 * @param {string | undefined} packageManager
 * @returns {PackageManager}
 */
function assertSupportedPackageManager(packageManager) {
  if (
    !packageManager ||
    !supportedPackageManagers.includes(/** @type {PackageManager} */ (packageManager))
  ) {
    throw new Error(
      `Invalid package manager: ${packageManager ?? "<missing>"}. Allowed values: ${supportedPackageManagers.join(", ")}.`,
    );
  }

  return /** @type {PackageManager} */ (packageManager);
}

/**
 * @param {string | undefined} harness
 * @returns {McpHarness}
 */
function assertSupportedMcpHarness(harness) {
  if (!harness || !supportedMcpHarnesses.includes(/** @type {McpHarness} */ (harness))) {
    throw new Error(
      `Invalid MCP harness: ${harness ?? "<missing>"}. Allowed values: ${supportedMcpHarnesses.join(", ")}.`,
    );
  }

  return /** @type {McpHarness} */ (harness);
}

/**
 * Calavera's own arguments, without the `--` tokens, and the index of `--new` in `rawArgs`, or
 * -1. `--new` ends Calavera's own arguments (ADR-0010). The split happens before `--` tokens are
 * removed, so a `--` meant for `vp create` survives.
 *
 * @param {string[]} rawArgs
 */
function calaveraArgs(rawArgs) {
  const newIndex = rawArgs.findIndex((arg) => arg.trim() === "--new");
  const ownArgs = newIndex === -1 ? rawArgs : rawArgs.slice(0, newIndex);
  return { newIndex, args: ownArgs.filter((arg) => arg.trim() !== "--") };
}

/**
 * The command parsed arguments name: `--help`, then `--new`, then `--init`, then the first
 * positional, and `init` when there is none.
 *
 * @param {Record<string, unknown>} values
 * @param {string[]} positionals
 * @param {number} newIndex
 * @returns {string}
 */
function commandFor(values, positionals, newIndex) {
  return values.help
    ? "help"
    : newIndex !== -1
      ? "new"
      : values.init
        ? "agent-init"
        : (positionals[0] ?? "init");
}

/**
 * @param {string[]} rawArgs
 * @returns {CliOptions}
 */
export function parseArgs(rawArgs) {
  const { newIndex, args } = calaveraArgs(rawArgs);
  const { values, positionals } = parseNodeArgs({
    args,
    options: cliParseOptions,
    allowPositionals: true,
  });
  const profile = optionalStringValue(values.profile);
  const packageManager = optionalStringValue(values["package-manager"]);
  const mcpHarness = optionalStringValue(values["mcp-harness"]);
  const artifactTag = optionalStringValue(values.tag) ?? "latest";
  assertKnownValue("tag", artifactTag, ["latest", "next"]);
  const manifestChoice = optionalStringValue(values["manifest-choice"]);
  /** @type {CliOptions} */
  const parsed = {
    command: commandFor(values, positionals, newIndex),
    config: optionalStringValue(values.config) ?? CONFIG_FILE,
    dryRun: values["dry-run"] === true,
    json: values.json === true,
    noInstall: values["no-install"] === true,
    assumeYes: values.yes === true,
    apply: values.apply === true,
    integrations: collectListValues(
      values.integration,
      values.integrations,
      values.tool,
      values.tools,
    ),
    aiArtifacts: collectListValues(values["ai-artifact"], values["ai-artifacts"]).map(
      parseAiArtifactFlag,
    ),
    force: values.force === true,
    artifactAction: positionals[1],
    artifactId: positionals[2],
    artifactTag: /** @type {"latest" | "next"} */ (artifactTag),
    artifactAll: values.all === true,
    checkUpdates: values["check-updates"] === true,
    init: values.init === true,
    // ADR-0026: the flag, not its value, decides. For --new, only a flag before --new counts,
    // because calaveraArgs leaves every later token to vp create.
    configGiven: values.config !== undefined,
  };

  // ADR-0035, Decision 3: an ignored --managed would leave the person with a project that the first
  // apply takes Calavera's files out of.
  if (values.managed === true && newIndex === -1) {
    throw new Error(
      "--managed works only before --new, because only --managed --new creates a project that Calavera manages. Remove --managed.",
    );
  }

  if (newIndex !== -1) {
    parsed.newArgs = rawArgs.slice(newIndex + 1);
    parsed.managed = values.managed === true;
    const separator = parsed.newArgs.indexOf("--");
    const own = separator === -1 ? parsed.newArgs : parsed.newArgs.slice(0, separator);
    if (own.includes("--managed")) {
      const forwarded = [
        ...own.filter((arg) => arg !== "--managed"),
        ...parsed.newArgs.slice(own.length),
      ];
      const before = args.filter((arg) => arg !== "--managed");
      const launcher = launchingPackageManager(process.env.npm_config_user_agent) ?? "npm";
      const command = runnerCommand(
        projectLocalCommandCatalog[launcher],
        [],
        [...before, "--managed", "--new", ...forwarded],
      );
      throw new Error(
        `--managed goes before --new, because Vite+ gets everything after --new. Nothing ran. Run: ${command}`,
      );
    }

    const newConfig = optionalStringValue(values.config);

    if (newConfig !== undefined) {
      parsed.newConfig = newConfig;
    }
  }

  if (profile !== undefined) {
    assertKnownProfile(profile);
    parsed.profile = profile;
  }

  if (packageManager !== undefined) {
    parsed.packageManager = assertSupportedPackageManager(packageManager);
  }

  if (mcpHarness !== undefined) {
    parsed.mcpHarness = assertSupportedMcpHarness(mcpHarness);
  }

  const appliesRecipe =
    ["apply", "update"].includes(parsed.command) || (parsed.command === "init" && parsed.apply);

  // An ignored --force misleads: `clean --force` reads as if it deleted edited files (ADR-0031).
  if (parsed.force && !appliesRecipe) {
    throw new Error(
      "--force works only with apply, update, and init --apply, the commands that apply a recipe.",
    );
  }

  if (manifestChoice !== undefined) {
    assertKnownValue("manifest-choice", manifestChoice, [...manifestChoices]);
    // A flag that would be ignored is refused, because ignoring abandon could apply a recipe.
    if (!appliesRecipe) {
      throw new Error(
        "--manifest-choice works only with apply, update, and init --apply, the commands that apply a recipe.",
      );
    }
    parsed.manifestChoice = /** @type {ManifestChoice} */ (manifestChoice);
  }

  return parsed;
}

/**
 * @returns {Promise<PackageJSON>}
 */
async function readPackageJSONIfPresent() {
  const packageJSONPath = resolve("package.json");

  if (await fileExists(packageJSONPath)) {
    return /** @type {Promise<PackageJSON>} */ (readJSON(packageJSONPath));
  }

  return {};
}

/**
 * @param {string} path
 * @returns {Promise<Recipe>}
 */
async function readRecipe(path) {
  return recipeFromJSON(await readJSON(path), path);
}

/**
 * @param {unknown} recipe The parsed contents of `path`.
 * @param {string} path
 * @returns {Recipe}
 */
function recipeFromJSON(recipe, path) {
  if (!isPlainObject(recipe)) {
    throw new Error(`${path} must contain a JSON object.`);
  }

  optionalStringArray(recipe.integrations, `${path} integrations`);

  if (Object.hasOwn(recipe, "packageManager") && !isNotEmptyString(recipe.packageManager)) {
    throw new Error(`${path} packageManager must be a non-empty string.`);
  }

  if (Object.hasOwn(recipe, "scripts") && !isPlainObject(recipe.scripts)) {
    throw new Error(`${path} scripts must be an object.`);
  }

  return /** @type {Recipe} */ (recipe);
}

/**
 * @returns {Promise<CalaveraState>}
 */
async function readStateIfPresent() {
  if (!(await fileExists(STATE_FILE))) {
    return createEmptyState();
  }

  return normalizeState(await readJSON(STATE_FILE));
}

/**
 * The text Calavera writes as `.calavera/state.json`, formatted by the project's formatter like
 * the JSON files it generates (#669). The Vite+ pre-commit hook formats the staged files, so state
 * in any other shape would be rewritten in the next commit (#838). Nothing is written, so a dry run
 * formats the same text and stops where apply would.
 *
 * @param {CalaveraState} state
 * @param {boolean | undefined} managed The mode of this run, or undefined to keep what `state` says
 *   (ADR-0035, Decision 1).
 * @param {() => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
 * @returns {Promise<string>}
 */
async function formatStateText(state, managed, loadFormatter) {
  return formatGeneratedText(
    STATE_FILE,
    `${JSON.stringify(withManaged(state, managed), null, 2)}\n`,
    loadFormatter,
  );
}

/**
 * Whether Calavera manages the project, for a command that stops when it cannot tell (ADR-0035,
 * Decision 4).
 *
 * @param {string} again What the person does once the cause is settled, such as "run clean again".
 */
async function isManagedProject(again) {
  // What `--init` and `init --apply` write makes a folder without a `package.json` a member of its
  // workspace.
  const mode = await findProjectMode(".", { createsManifest: true });
  if (mode.mode === "unknown") throw unknownModeError(mode, { again });
  return mode.mode === "managed";
}

/**
 * @param {PackageJSON} [packageJSON]
 * @param {string} [directory] Where to look for lockfiles; the current directory by default.
 * @returns {PackageManager | undefined}
 */
function detectPackageManager(packageJSON = {}, directory = ".") {
  /** @param {string} path */
  const lockfileExists = (path) => existsSync(resolve(directory, path));

  if (packageJSON.packageManager?.startsWith("npm")) {
    return "npm";
  }

  if (packageJSON.packageManager?.startsWith("pnpm")) {
    return "pnpm";
  }

  if (packageJSON.packageManager?.startsWith("yarn")) {
    return "yarn";
  }

  if (packageJSON.packageManager?.startsWith("bun")) {
    return "bun";
  }

  const devPackageManagers = [packageJSON.devEngines?.packageManager]
    .flat()
    .flatMap((packageManager) =>
      packageManager && typeof packageManager.name === "string" ? [packageManager.name] : [],
    );
  const devPackageManager = devPackageManagers.find((packageManager) =>
    supportedPackageManagers.includes(/** @type {PackageManager} */ (packageManager)),
  );

  if (devPackageManager) {
    return /** @type {PackageManager} */ (devPackageManager);
  }

  if (packageManagerLockfiles.pnpm.some(lockfileExists)) {
    return "pnpm";
  }

  if (packageManagerLockfiles.yarn.some(lockfileExists)) {
    return "yarn";
  }

  if (packageManagerLockfiles.bun.some(lockfileExists)) {
    return "bun";
  }

  if (packageManagerLockfiles.npm.some(lockfileExists)) {
    return "npm";
  }

  return undefined;
}

/**
 * @param {Recipe} recipe
 * @param {Partial<CliOptions>} applyOptions
 * @param {PackageJSON} packageJSON
 * @returns {PackageManager}
 */
function resolveApplyPackageManager(recipe, applyOptions, packageJSON) {
  const packageManager =
    applyOptions.packageManager ?? detectPackageManager(packageJSON) ?? recipe.packageManager;

  if (packageManager) {
    return assertSupportedPackageManager(packageManager);
  }

  return "npm";
}

/**
 * @param {PackageJSON} packageJSON
 * @returns {boolean}
 */
function removeDefaultTestScript(packageJSON) {
  const defaultNpmTestScript = 'echo "Error: no test specified" && exit 1';

  if (packageJSON.scripts?.test === defaultNpmTestScript) {
    delete packageJSON.scripts.test;
    return true;
  }

  return false;
}

/**
 * Removes a `quality` script the plan omits when the state shows that
 * Calavera wrote its value (`calaveraWroteQuality`), so it no longer runs what
 * the recipe leaves out. Any other value is kept, and the quality omission says
 * so, because Calavera cannot show that it wrote that value. A kept value that
 * matches one of `earlierValues` is named as such, so the user can remove it.
 *
 * @param {PackageJSON} packageJSON
 * @param {boolean} calaveraWroteQuality
 * @param {ScriptOmission[]} omittedScripts
 * @param {string[]} earlierValues the values a release before #230 wrote for this recipe, when the state file predates the quality record, or none (#230, ADR-0025)
 * @returns {string | undefined} the removed value
 */
function removeStaleQualityScript(
  packageJSON,
  calaveraWroteQuality,
  omittedScripts,
  earlierValues,
) {
  const quality = packageJSON.scripts?.quality;

  if (typeof quality !== "string") {
    return undefined;
  }

  if (calaveraWroteQuality) {
    delete packageJSON.scripts?.quality;
    return quality;
  }

  const omission = omittedScripts.find(({ script }) => script === "quality");
  if (omission) {
    omission.reason += ` package.json keeps its quality script, ${quoteScriptValue(quality)}, because Calavera cannot show that it wrote that value.`;
    if (earlierValues.includes(quality)) {
      omission.reason +=
        " It matches a value an earlier release wrote for this recipe, so remove it if you did not write it yourself.";
    }
  }
  return undefined;
}

/**
 * @param {PackageManager} packageManager
 * @param {boolean} dryRun
 * @param {boolean} assumeYes
 * @param {boolean} json
 * @param {() => Promise<void>} beforeCreate Runs once the person has agreed, before the first write.
 * @returns {Promise<PackageJSON>}
 */
async function ensurePackageJSON(packageManager, dryRun, assumeYes, json, beforeCreate) {
  const supportedPackageManager = assertSupportedPackageManager(packageManager);
  const packageJSONPath = resolve("package.json");

  if (await fileExists(packageJSONPath)) {
    return /** @type {Promise<PackageJSON>} */ (readJSON(packageJSONPath));
  }

  if (!assumeYes) {
    const createPackageJSON = await confirm({
      message:
        "No package.json found. Calavera needs one to manage tooling. Create a default package.json?",
    });

    if (!createPackageJSON || isCancel(createPackageJSON)) {
      cancel("Setup cancelled");
      process.exit(0);
    }
  }

  if (!dryRun) {
    await beforeCreate();
    const [command, commandArgs] = packageManagerCommands[supportedPackageManager].init;
    const spin = json ? null : spinner();
    spin?.start("Creating package.json...");

    try {
      // #1244: Corepack would otherwise pin a package.json above the one this creates.
      await execa(command, commandArgs, {
        stderr: "inherit",
        env: withCorepackAutoPinOff(process.env),
        extendEnv: false,
      });
    } catch (error) {
      // A spinner left running keeps its timer alive, and the process never exits.
      spin?.error("Could not create package.json");
      throw new Error(
        `Calavera could not create package.json with ${formatCommand([command, commandArgs])}, so it stopped before applying the recipe. ${describeCommandFailure(error)}`,
        { cause: error },
      );
    }

    spin?.stop("Created package.json");
  }

  return dryRun ? { scripts: {} } : /** @type {Promise<PackageJSON>} */ (readJSON(packageJSONPath));
}

/**
 * @param {Recipe} recipe
 * @param {Integration[]} integrations
 * @param {PackageManager} packageManager
 * @param {{ steps: string[], omittedSteps: QualityStepOmission[] }} vitePlusQuality the Vite+ commands `quality` runs first, and those left out, from `vitePlusQualitySteps`
 * @param {boolean} vitePlus whether apply delegates to Vite+
 * @returns {ScriptPlan}
 */
function buildScripts(recipe, integrations, packageManager, vitePlusQuality, vitePlus) {
  const supportedPackageManager = assertSupportedPackageManager(packageManager);
  /** @param {string} id */
  const has = (id) => integrations.some((integration) => integration.id === id);
  const usesStylelint = has("stylelint");
  const usesReactDoctor = has("react-doctor");
  const usesKnip = has("knip");
  const usesHtmlValidate = has("html-validate");
  const usesVarlock = has("varlock");
  const usesStryker = has("stryker");
  const usesBombadil = has(BOMBADIL_ID);
  const usesGithubRepositoryControls = has(GITHUB_REPOSITORY_CONTROLS_ID);

  // --allow-empty-input keeps a project without CSS files passing (#644).
  const lintParts = [
    usesStylelint ? 'stylelint "**/*.{css,scss}" --allow-empty-input' : null,
  ].filter(Boolean);

  const lintFixParts = [
    usesStylelint ? 'stylelint "**/*.{css,scss}" --allow-empty-input --fix' : null,
  ].filter(Boolean);

  /** @type {Record<string, string>} */
  const scripts = {};
  /** @type {ScriptOmission[]} */
  const omittedScripts = [];
  /** @type {QualityStepOmission[]} */
  const omittedQualitySteps = [];
  /** @type {string[]} */
  const earlierQualityValues = [];

  if (recipe.scripts?.lint && lintParts.length > 0) {
    scripts["lint:styles"] = lintParts.join(" && ");
  } else if (recipe.scripts?.lint) {
    omittedScripts.push({
      script: "lint:styles",
      reason:
        "lint:styles was requested by the recipe's lint flag, but no CSS linting integration is selected.",
    });
  }

  if (recipe.scripts?.["lint:fix"] && lintFixParts.length > 0) {
    scripts["lint:styles:fix"] = lintFixParts.join(" && ");
  } else if (recipe.scripts?.["lint:fix"]) {
    omittedScripts.push({
      script: "lint:styles:fix",
      reason:
        "lint:styles:fix was requested by the recipe's lint:fix flag, but no fix-capable CSS linting integration is selected.",
    });
  }

  if (usesReactDoctor) {
    scripts["react:doctor"] = "react-doctor --offline";
    scripts["react:doctor:diff"] = "react-doctor --offline --diff";
  }

  if (usesKnip) {
    scripts.knip = "knip";
  }

  if (usesHtmlValidate) {
    scripts["lint:html"] = `node ${HTML_VALIDATE_WRAPPER_PATH} "**/*.html"`;
  }

  // ADR-0036 Decision 2: with Vite+, its linter checks the rules it has an equivalent for.
  if (has(TYPESCRIPT_TYPES_RULES_ID)) {
    scripts[LINT_TYPES_SCRIPT] = `node ${LINT_TYPES_WRAPPER_PATH}${vitePlus ? " --vite-plus" : ""}`;
  }

  if (usesVarlock) {
    scripts["env:load"] = "varlock load";
  }

  // ADR-0014 Decision 3: a mutation run takes minutes and its score is not pass or fail, so
  // test:mutation runs only on demand and quality never runs it.
  if (usesStryker) {
    scripts["test:mutation"] = "stryker run";
  }

  // ADR-0027 Decision 3: an exploration takes minutes and passes or fails by chance, so
  // test:explore runs only on demand and quality never runs it.
  if (usesBombadil) {
    scripts["test:explore"] = `node ${EXPLORE_UI_RUNNER_PATH}`;
  }

  if (usesGithubRepositoryControls) {
    scripts["repo:controls:check"] = `node ${REPOSITORY_CONTROLS_SCRIPT_PATH}`;
    scripts["repo:controls:apply"] = `node ${REPOSITORY_CONTROLS_SCRIPT_PATH} --apply`;
  }

  if (recipe.scripts?.quality) {
    const htmlInQuality = recipe.integrationOptions?.["html-validate"]?.quality !== false;
    // Every generated script quality can run, before the html-validate quality option applies.
    const qualityCandidates = [
      "lint:styles",
      usesHtmlValidate ? "lint:html" : null,
      LINT_TYPES_SCRIPT,
      usesKnip ? "knip" : null,
      usesReactDoctor ? "react:doctor" : null,
      usesVarlock ? "env:load" : null,
    ]
      .filter(isNotEmptyString)
      .filter((script) => Boolean(scripts[script]));
    const qualityScripts = qualityCandidates.filter(
      (script) => htmlInQuality || script !== "lint:html",
    );

    const run = packageManagerCommands[supportedPackageManager].run;
    const htmlLeftOut = usesHtmlValidate && !htmlInQuality;

    const qualitySteps = [...vitePlusQuality.steps, ...qualityScripts.map(run)];

    // Without a Calavera script to aggregate, quality would only repeat Vite+
    // commands, so it is omitted as before (ADR-0013). With a single step,
    // quality would only be an alias of that one script, so it is omitted too
    // (#230).
    if (qualityScripts.length > 0 && qualitySteps.length === 1) {
      const [alias] = qualitySteps;
      omittedScripts.push({
        script: "quality",
        reason: `quality was requested, but it would only run ${quoteScriptValue(alias)}, so Calavera does not generate quality as an alias of that script.`,
      });
      // The values a release before #230 wrote for this recipe: the alias, the
      // value with lint:html before the html-validate quality option, and each
      // of those with lint, the Stylelint script's name before ADR-0013. They
      // prove nothing about who wrote the project's value, so apply does not
      // remove them for matching; the dry run names a match when the state file
      // predates the quality record, so the user can remove it.
      /** @param {string[]} names */
      const withEarlierLintName = (names) =>
        names.map((name) => (name === "lint:styles" ? "lint" : name));
      const earlierLists = htmlLeftOut ? [qualityScripts, qualityCandidates] : [qualityScripts];
      earlierQualityValues.push(
        ...new Set(
          earlierLists
            .flatMap((names) => [names, withEarlierLintName(names)])
            .map((names) => names.map(run).join(" && ")),
        ),
      );
    } else if (qualityScripts.length > 0) {
      scripts.quality = qualitySteps.join(" && ");
      omittedQualitySteps.push(...vitePlusQuality.omittedSteps);
    } else if (htmlLeftOut) {
      omittedScripts.push({
        script: "quality",
        reason:
          'quality was requested, but integrationOptions["html-validate"].quality leaves out lint:html, the only generated script quality would run, so Calavera does not generate quality.',
      });
      // The values a release before #644 wrote when lint:html was the only
      // Calavera script in quality: without Vite+ steps, as before ADR-0013
      // and in an unmanaged project, and with the Vite+ steps planned now.
      // Like the single-script aliases above, they prove nothing about who
      // wrote the project's value, so apply keeps them and the dry run names a
      // match (#937).
      earlierQualityValues.push(
        ...new Set([run("lint:html"), [...vitePlusQuality.steps, run("lint:html")].join(" && ")]),
      );
    } else {
      omittedScripts.push({
        script: "quality",
        reason: "quality was requested but no generated scripts are available to aggregate.",
      });
    }

    if (htmlLeftOut) {
      omittedQualitySteps.push({
        step: "lint:html",
        reason:
          'the recipe sets integrationOptions["html-validate"].quality to false, so quality does not validate HTML files.',
      });
    }
  }

  return { scripts, omittedScripts, omittedQualitySteps, earlierQualityValues };
}

/**
 * The `packageScripts` record apply reads (ADR-0025, Decisions 2 and 3). A state file from a
 * release before ADR-0025 has none, so its `qualityScript` is converted: a string becomes the
 * `calavera` entry of `quality`, and null, or no record, makes no entry.
 *
 * @param {CalaveraState} state
 * @returns {Record<string, import("./state.js").PackageScriptRecord>}
 */
function packageScriptRecords(state) {
  if (state.packageScripts !== undefined) {
    return state.packageScripts;
  }

  return typeof state.qualityScript === "string"
    ? { quality: { owner: "calavera", calaveraValue: state.qualityScript } }
    : {};
}

/**
 * Whether the record shows that Calavera wrote the project's `quality` value (#230): its `calavera`
 * entry holds exactly this value. A state file from a release before #230, or rewritten by one,
 * has no record and shows nothing: those releases did not write quality when the recipe turned it
 * off, and the state does not record the recipe's script flags, so the value may be the project's
 * own.
 *
 * @param {Record<string, import("./state.js").PackageScriptRecord>} records
 * @param {unknown} quality the project's `quality` value
 * @returns {quality is string}
 */
function recordShowsCalaveraWroteQuality(records, quality) {
  const record = Object.hasOwn(records, "quality") ? records.quality : undefined;
  return (
    typeof quality === "string" && record?.owner === "calavera" && record.calaveraValue === quality
  );
}

/**
 * Runs one bin of a package through the package manager's runner. The runner
 * names both the package and the bin, because a runner given only the name of
 * a package with several bins cannot tell which one to run.
 *
 * @param {PackageManager} packageManager
 * @param {string} packageSpecifier
 * @param {string} bin
 * @returns {{ command: string, args: string[] }}
 */
function createPackageRunnerCommand(packageManager, packageSpecifier, bin) {
  switch (packageManager) {
    case "pnpm":
      return { command: "pnpm", args: ["dlx", "--package", packageSpecifier, bin] };
    case "yarn":
      return { command: "yarn", args: ["dlx", "--package", packageSpecifier, bin] };
    case "bun":
      return { command: "bunx", args: ["--package", packageSpecifier, bin] };
    default:
      return { command: "npx", args: ["--package", packageSpecifier, bin] };
  }
}

/**
 * @param {PackageManager} packageManager
 * @returns {{ command: string, args: string[] }}
 */
function createMcpLaunchCommand(packageManager) {
  return createPackageRunnerCommand(
    packageManager,
    `create-project-calavera@${packageJson.version}`,
    "create-project-calavera-mcp",
  );
}

/**
 * The MCP launch command for each supported package manager, in the order of
 * `supportedPackageManagers`. `--init` checks an existing `calavera` entry against them, and
 * `eject` reads them through `agentBootstrapTexts` (#1205).
 *
 * @returns {{ command: string, args: string[] }[]}
 */
function mcpLaunchCommands() {
  return supportedPackageManagers.map(createMcpLaunchCommand);
}

/**
 * What the MCP setup notes need to name each launch command, which this module owns.
 *
 * @type {import("./agent-guidance.js").McpLaunchCommands}
 */
const mcpSetupLaunchCommands = Object.freeze({
  packageManagers: supportedPackageManagers,
  launchCommandFor: createMcpLaunchCommand,
});

/**
 * The command `--new` spawns, per ADR-0010 Decision 1 and its amendments:
 * every runner starts Vite+'s `create-vite-plus` entry point.
 *
 * @param {PackageManager} packageManager
 * @param {string[]} forwardedArgs
 * @returns {{ command: string, args: string[] }}
 */
export function createVpCreateCommand(packageManager, forwardedArgs) {
  switch (packageManager) {
    case "pnpm":
    case "yarn":
      // dlx with the package name, not create, as #740 decided.
      return {
        command: packageManager,
        args: ["dlx", "create-vite-plus@latest", ...forwardedArgs],
      };
    case "bun":
      // Not bun create: it prefers a local .bun-create template of the same name.
      return { command: "bunx", args: ["create-vite-plus@latest", ...forwardedArgs] };
    default:
      // npm create consumes the first --, so a forwarded -- still reaches Vite+.
      return { command: "npm", args: ["create", "vite-plus@latest", "--", ...forwardedArgs] };
  }
}

/**
 * The message that stops a run Yarn 1 started (ADR-0023, Decision 1): one command for each
 * supported package manager, each of which runs as printed. The CLI's commands are the short
 * runner forms; npm's is `npx --package`, because `npm create` needs a `--` before flags. The MCP
 * server's are the forms an MCP host's configuration needs, because its bin is not the package's
 * name.
 *
 * @param {string} bin `create-project-calavera` or `create-project-calavera-mcp`.
 * @param {string} version
 */
export function unsupportedYarnMessage(bin, version) {
  /** @param {PackageManager} packageManager */
  const command = (packageManager) =>
    bin === packageJson.name && packageManager !== "npm"
      ? projectLocalCommandCatalog[packageManager].runCalavera
      : formatShellCommand(createPackageRunnerCommand(packageManager, packageJson.name, bin));
  return `${bin} does not support Yarn ${version}. Use Yarn 2 or later (${command("yarn")}), npm (${command("npm")}), pnpm (${command("pnpm")}), or Bun (${command("bun")}).`;
}

/**
 * @param {string} existing
 * @returns {string | undefined}
 */
function mergeVarlockGitignore(existing) {
  const existingLines = new Set(existing.split("\n").map((line) => line.trim()));
  const missingLines = VARLOCK_GITIGNORE_LINES.filter((line) => !existingLines.has(line));

  if (missingLines.length === 0) {
    return undefined;
  }

  const section = [
    existingLines.has(VARLOCK_GITIGNORE_HEADING) ? null : VARLOCK_GITIGNORE_HEADING,
    ...VARLOCK_GITIGNORE_COMMENTS.filter((line) => !existingLines.has(line)),
    ...missingLines,
  ].filter(isNotEmptyString);
  const prefix = existing.trimEnd();
  return `${prefix ? `${prefix}\n\n` : ""}${section.join("\n")}\n`;
}

/**
 * @param {string} existingGitignore The .gitignore text after the integrations' blocks are planned
 *   (ADR-0016, Decision 6), or "" when there is no .gitignore.
 * @returns {Promise<Array<{ type: "write" | "update", path: string, action: "scaffold" | "merge", contents: string }>>}
 */
async function planVarlockProjectFiles(existingGitignore) {
  const plans = [];

  if (!(await fileExists(VARLOCK_SCHEMA_PATH))) {
    plans.push({
      type: /** @type {const} */ ("write"),
      path: VARLOCK_SCHEMA_PATH,
      action: /** @type {const} */ ("scaffold"),
      contents: VARLOCK_SCHEMA,
    });
  }

  const gitignore = mergeVarlockGitignore(existingGitignore);
  if (gitignore !== undefined) {
    plans.push({
      type: /** @type {const} */ ("update"),
      path: ".gitignore",
      action: /** @type {const} */ ("merge"),
      contents: gitignore,
    });
  }

  return plans;
}

/**
 * @param {Array<{ type: "write" | "update", path: string, action: "scaffold" | "merge", contents: string }>} plans
 * @param {boolean} dryRun
 * @param {Change[]} changes
 * @param {(path: string) => Promise<void>} assertUnchanged Stops before a file edited since it was planned.
 */
async function applyVarlockProjectFiles(plans, dryRun, changes, assertUnchanged) {
  for (const plan of plans) {
    if (!dryRun) await assertUnchanged(plan.path);
    changes.push({
      type: plan.type,
      path: plan.path,
      action: plan.action,
      ownership: "project",
    });
    if (!dryRun) await writeFile(plan.path, plan.contents);
  }
}

/**
 * What apply would overwrite at the path of `filePlan`, or undefined when it may write there: the
 * file is missing, or `managedFileDifference` accepts it. Without `force`, such a file stops apply.
 *
 * @param {{ path: string, contents: string }} filePlan
 * @param {CalaveraState} previousState
 * @param {{ force: boolean, commands: import("./overwrites.js").OverwriteCommands }} policy
 * @returns {Promise<import("./overwrites.js").Overwrite | undefined>}
 */
async function managedFileOverwrite({ path, contents }, previousState, { force, commands }) {
  if (!(await fileExists(path))) {
    return undefined;
  }

  await assertOverwriteKind(path, "file");
  const installedContents = await readFile(path, "utf8");
  const stateFile = managedFileStateForPath(previousState, path);
  const difference = managedFileDifference(path, installedContents, contents, stateFile);

  if (difference === "accepted") {
    return undefined;
  }

  if (!force) {
    const reason = stateFile
      ? `It appears to have local edits (installed=${textHash(installedContents)}, state=${stateFile.hash}).`
      : "It is not recorded as Calavera-managed.";
    throw overwriteRefusal(
      `Refusing to overwrite existing managed file: ${path}. ${reason}`,
      commands,
    );
  }

  return fileOverwrite({ kind: "managed-file", path, reason: difference, replacement: contents });
}

/**
 * A managed file is unchanged when its contents on disk are exactly the
 * planned contents and Calavera state records that same hash for it.
 *
 * @param {string} path
 * @param {string} contents
 * @param {CalaveraState} previousState
 * @returns {Promise<boolean>}
 */
async function managedFileUnchanged(path, contents, previousState) {
  if (!(await fileExists(path))) {
    return false;
  }

  const installedHash = textHash(await readFile(path, "utf8"));

  return (
    installedHash === textHash(contents) &&
    managedFileStateForPath(previousState, path)?.hash === installedHash
  );
}

/**
 * @param {string} path
 * @param {string} contents
 * @param {boolean} dryRun
 * @param {Change[]} changes
 * @param {CalaveraState} previousState
 * @param {() => Promise<void>} checkOverwrite Stops apply when the file holds something of the
 *   person's that was not approved, right before the write.
 */
async function writeManagedFile(path, contents, dryRun, changes, previousState, checkOverwrite) {
  if (!dryRun) await checkOverwrite();
  const unchanged = await managedFileUnchanged(path, contents, previousState);
  const change = {
    type: unchanged ? "unchanged" : "write",
    path,
    action: /** @type {const} */ ("write"),
    ownership: /** @type {const} */ ("calavera"),
  };

  if (!dryRun && !unchanged) {
    const directory = dirname(path);
    if (directory !== ".") {
      await mkdir(directory, { recursive: true });
    }

    await writeFile(path, contents);
  }

  changes.push(change);
}

/**
 * @param {string} path
 * @returns {Promise<boolean>}
 */
async function projectFileExists(path) {
  return fileExists(resolve(path));
}

/**
 * Whether Calavera state records `path` with the hash of its contents on
 * disk, which makes it Calavera's own file rather than an existing config.
 *
 * @param {string} path
 * @param {CalaveraState} previousState
 * @returns {Promise<boolean>}
 */
async function managedFileMatchesState(path, previousState) {
  const stateFile = managedFileStateForPath(previousState, path);

  return stateFile !== undefined && stateFile.hash === textHash(await readFile(path, "utf8"));
}

/**
 * @param {{ path: string, contents: string }} filePlan
 * @param {CalaveraState} previousState
 * @param {{ force?: boolean, completed?: boolean }} options
 * @returns {Promise<ProjectInspectionFinding | undefined>}
 */
async function inspectManagedFilePlan(filePlan, previousState, { force = false, completed }) {
  try {
    const overwrite = await managedFileOverwrite(filePlan, previousState, {
      force,
      commands: DEFAULT_OVERWRITE_COMMANDS,
    });
    return overwrite && overwriteFinding(overwrite, completed === true);
  } catch (error) {
    if (!(error instanceof OverwriteStop)) throw error;
    return {
      severity: "error",
      kind: "managed-file-conflict",
      path: filePlan.path,
      message: force
        ? error.message
        : `${filePlan.path} already exists and is not a matching Calavera-managed file; review, remove, or migrate it before applying this recipe.`,
    };
  }
}

/**
 * Builds the `inspect_project` findings for a Vite+ detection result, per
 * ADR-0001's "What inspect_project reports" section.
 *
 * @param {VitePlusDetection} detection
 * @returns {ProjectInspectionFinding[]}
 */
function vitePlusFindings(detection) {
  if (detection.status === "managed") {
    const corroborationSuffix =
      detection.corroborating.length > 0
        ? ` Corroborating signals: ${detection.corroborating.join(", ")}.`
        : "";

    return [
      {
        severity: "info",
        kind: "vite-plus-managed",
        path: detection.manifestPath,
        message: `This project is managed by Vite+, matched via the ${detection.signal} signal at ${detection.manifestPath}.${corroborationSuffix}`,
      },
    ];
  }

  if (detection.status === "unmanaged") {
    /** @type {ProjectInspectionFinding[]} */
    const findings = [
      {
        severity: "info",
        kind: "vite-plus-unmanaged",
        message:
          "This project is not managed by Vite+; no vite-plus dependency was found in this manifest or any ancestor manifest.",
      },
    ];

    if (detection.corroborating.length > 0) {
      findings.push({
        severity: "warning",
        kind: "vite-plus-signal-conflict",
        message: `The project is unmanaged by Vite+, but the following corroborating signals were found: ${detection.corroborating.join(", ")}; confirm whether the vite-plus dependency was removed intentionally.`,
      });
    }

    return findings;
  }

  const ancestorSuffix = detection.ancestor
    ? ` The nearest ancestor manifest, ${detection.ancestor.manifestPath}, is ${detection.ancestor.status}.`
    : "";

  return [
    {
      severity: "warning",
      kind: "vite-plus-detection-unknown",
      path: "package.json",
      message: `package.json could not be read, so Vite+ management could not be determined.${ancestorSuffix}`,
    },
  ];
}

const VITE_PLUS_PROVIDES_STATEMENT =
  "JavaScript and TypeScript linting, formatting, type-checking, and testing are provided by Vite+, not by Calavera.";
const VITE_PLUS_UNMANAGED_STATEMENT =
  "Calavera provides no JavaScript or TypeScript toolchain; run vp create or vp migrate to adopt Vite+.";

/**
 * Builds the Vite+ report that `explain_recipe`, `compose_recipe`, and
 * `dry_run_apply` carry, per ADR-0011. The first line states the ADR-0001
 * detection status; a managed project also gets the statement of what Vite+
 * provides instead of Calavera.
 *
 * @param {VitePlusDetection} detection
 * @returns {VitePlusReport}
 */
export function vitePlusReport(detection) {
  const signalConflict = detection.status === "unmanaged" && detection.corroborating.length > 0;

  if (detection.status === "managed") {
    return {
      status: detection.status,
      signalConflict,
      lines: [
        `Vite+ detection: managed. This project is vp-managed (${detection.signal} signal at ${detection.manifestPath}).`,
        VITE_PLUS_PROVIDES_STATEMENT,
      ],
    };
  }

  if (detection.status === "unmanaged") {
    return {
      status: detection.status,
      signalConflict,
      lines: [
        "Vite+ detection: unmanaged. No vite-plus dependency was found in this manifest or any ancestor manifest.",
        ...(signalConflict
          ? [
              `Vite+ signal conflict: found ${detection.corroborating.join(", ")} without a vite-plus dependency; confirm whether the vite-plus dependency was removed intentionally.`,
            ]
          : []),
        VITE_PLUS_UNMANAGED_STATEMENT,
      ],
    };
  }

  const ancestorSuffix = detection.ancestor
    ? ` The nearest ancestor manifest, ${detection.ancestor.manifestPath}, is ${detection.ancestor.status}.`
    : "";

  return {
    status: detection.status,
    signalConflict,
    lines: [
      `Vite+ detection: unknown. package.json could not be read, so Vite+ management could not be determined.${ancestorSuffix}`,
    ],
  };
}

/**
 * Detects Vite+ management for the current working directory and returns the
 * ADR-0011 report.
 *
 * @returns {Promise<VitePlusReport>}
 */
export async function reportVitePlus() {
  return vitePlusReport(await detectVitePlus(process.cwd()));
}

/**
 * @param {string} reason What is wrong with package.json, completing "package.json …".
 * @returns {ProjectInspectionFinding}
 */
function invalidManifestFinding(reason) {
  return {
    severity: "error",
    kind: "package-json-invalid",
    path: "package.json",
    message: `package.json ${reason}. Findings that depend on its contents are omitted until it is fixed.`,
  };
}

/**
 * @typedef {object} PackageScriptPlan
 * @property {ScriptPlan} scriptPlan The scripts the recipe plans, less the new name of a blocked
 *   rename, whose omission it adds.
 * @property {{ renamed: ScriptRename[], kept: Array<ScriptRename & { inQuality: boolean }>, blocked: ScriptRename[] }} renames
 *   The ADR-0013 renames, planned only after an earlier apply.
 * @property {import("./package-script-ownership.js").ScriptClassification} classification Who owns
 *   each script the plan writes (ADR-0025).
 * @property {ProjectInspectionFinding[]} findings The findings about the scripts.
 */

/**
 * Plans the package.json scripts once, for apply and its inspection: the scripts the recipe
 * generates, the ADR-0013 renames, and who owns each script (ADR-0025, Decision 6). The rename
 * runs first and decides from `historicalLintValues` alone; ownership then applies to the names
 * the plan writes after it, so a blocked rename's new name is not classified (Decision 1).
 *
 * @param {object} input
 * @param {Recipe} input.recipe
 * @param {Integration[]} input.integrations
 * @param {PackageManager} input.packageManager
 * @param {{ steps: string[], omittedSteps: QualityStepOmission[] }} input.vitePlusQuality
 * @param {boolean} input.vitePlus Whether apply delegates to Vite+.
 * @param {Record<string, unknown>} input.packageScripts The project's scripts before apply.
 * @param {CalaveraState} input.previousState
 * @param {boolean} input.force Whether the run replaces the scripts it would otherwise keep.
 * @param {boolean} [input.completed] Whether the findings describe a completed apply.
 * @param {string | undefined} input.forceDryRun The dry run with `--force`, which a kept script's
 *   finding names, or undefined when no recipe is there for it to read.
 * @returns {Promise<PackageScriptPlan>}
 */
async function planPackageScripts({
  recipe,
  integrations,
  packageManager,
  vitePlusQuality,
  vitePlus,
  packageScripts,
  previousState,
  force,
  completed = false,
  forceDryRun,
}) {
  const scriptPlan = buildScripts(recipe, integrations, packageManager, vitePlusQuality, vitePlus);
  const { scripts, omittedScripts } = scriptPlan;
  // ADR-0013, Decision 6: only after an earlier apply is a script under its old name Calavera's to
  // rename. A rename that would overwrite the user's script under the new name does not happen,
  // and that script is not written.
  const renames = stateShowsEarlierApply(previousState)
    ? planScriptRenames(packageScripts, scripts)
    : { renamed: [], kept: [], blocked: [] };
  for (const { to } of renames.blocked) {
    delete scripts[to];
  }
  const definesLint = Object.hasOwn(packageScripts, "lint");
  const renamesLint = renames.renamed.some(({ from }) => from === "lint");
  // The proof reads the disk, so it runs only for the one value it can prove.
  const lintHtmlProven =
    scripts["lint:html"] !== undefined &&
    packageScripts["lint:html"] === EARLIER_LINT_HTML &&
    (await stateProvesEarlierLintHtml(previousState));
  const classification = classifyPackageScripts({
    planned: scripts,
    current: packageScripts,
    records: packageScriptRecords(previousState),
    force,
    provenEarlierValue: (script, value) =>
      lintHtmlProven && script === "lint:html" && value === EARLIER_LINT_HTML,
    lintCommands: new Set(
      supportedPackageManagers.map((manager) => packageManagerCommands[manager].run("lint")),
    ),
    planDefinesLint: definesLint && !renamesLint,
    removesLint: definesLint && renamesLint,
  });
  // ADR-0025, Decision 6: the messages describe what "the generated quality script" runs only when
  // this run writes quality, not when it keeps the person's.
  const writesQuality = Object.hasOwn(classification.written, "quality");
  for (const { from, to } of renames.blocked) {
    omittedScripts.push({
      script: to,
      reason: `package.json defines ${to} with a value of your own, and ${from} still has the value Calavera wrote, so Calavera keeps both instead of renaming ${from}${
        writesQuality ? `; the generated quality script runs your ${to}` : ""
      }.`,
    });
  }

  /** @type {ProjectInspectionFinding[]} */
  const findings = [
    ...classification.overwritten.map((script) =>
      overwriteFinding(scriptOverwrite(script), completed),
    ),
    ...classification.named.map((kept) =>
      projectOwnedScriptFinding(kept, classification.runsMissingLint.has(kept.script), forceDryRun),
    ),
  ];
  // ADR-0013, Decision 6: a script under a name Calavera no longer uses.
  for (const { from, to, inQuality } of renames.kept) {
    findings.push({
      severity: "warning",
      kind: "legacy-package-script",
      path: "package.json",
      message: `package.json defines "${from}", the name Calavera used for this recipe's Stylelint script before it became "${to}". Its value matches no value Calavera wrote for "${from}", so Calavera keeps "${from}" as your own script and writes "${to}" beside it.${
        inQuality && writesQuality
          ? ` The generated quality script now runs "${to}" instead of "${from}", so your "${from}" no longer runs as part of quality.`
          : ""
      }`,
    });
  }
  for (const { from, to } of renames.blocked) {
    findings.push({
      severity: "warning",
      kind: "legacy-package-script-conflict",
      path: "package.json",
      message: `package.json defines "${from}" with a value Calavera wrote, and "${to}" with a value of your own. Calavera does not rename "${from}" to "${to}", because that would overwrite your "${to}"; it keeps both scripts as they are.${
        writesQuality ? ` Until then, the generated quality script runs your "${to}".` : ""
      } Rename or remove your "${to}" and apply again to complete the rename.`,
    });
  }
  const lintTypes = classification.written[LINT_TYPES_SCRIPT];
  if (
    lintTypes !== undefined &&
    packageScripts[LINT_TYPES_SCRIPT] !== lintTypes &&
    (await hasTypeScriptFiles(process.cwd()))
  ) {
    const command = packageManagerCommands[packageManager].run(LINT_TYPES_SCRIPT);
    const inQuality = classification.written.quality?.split(" && ").includes(command);
    findings.push({
      severity: "warning",
      kind: "existing-typescript-files",
      path: "package.json",
      script: LINT_TYPES_SCRIPT,
      message: `This project has TypeScript files. ${LINT_TYPES_SCRIPT} checks all of them, so ${
        inQuality ? `${LINT_TYPES_SCRIPT}, and quality with it, may fail` : "it may fail"
      } until existing findings are addressed. After apply, run \`${command}\` to list them.`,
    });
  }

  return { scriptPlan, renames, classification, findings };
}

/**
 * Where the `--init` remedy of an MCP pin warning runs from: `directory`, where the person ran the
 * command; `config`, the absolute path of the recipe file they named, which the remedy passes so
 * `--init` follows the recipe for the base skill (ADR-0026, Decision 1); and `byHand`, when running
 * `--init` now would stop the apply the person is previewing, so the warning names the edit to make
 * instead.
 *
 * @typedef {{ directory: string, config: string, byHand: boolean, recipeWritten?: boolean }} McpPinRemedy
 *   `recipeWritten` is true when the apply writes the recipe at `config`, so `--init --config`
 *   finds it once the apply has run, as the `--force` dry run in a kept script's finding assumes (`forceDryRunFor`).
 */

/**
 * The folders `--init` writes into whatever the harness, which must be real folders (#1231): the
 * base skill's folder, the folder of the manual MCP setup notes, and the folder of the state file.
 * The bootstrap refuses a link on the path of any of them, and the MCP pin warning names the edit
 * by hand for the same links.
 *
 * @param {ReturnType<typeof agentBootstrapSkillSources>} [skillSources]
 */
function agentBootstrapFolders(skillSources = agentBootstrapSkillSources()) {
  return [
    ...resolveAiArtifacts(AGENT_BOOTSTRAP_SKILL_RECIPE, skillSources).flatMap(
      aiArtifactOutputPaths,
    ),
    dirname(AGENT_BOOTSTRAP_MCP_FILE),
    dirname(STATE_FILE),
  ];
}

/**
 * A warning for each project MCP configuration that pins the Calavera MCP server to a release
 * earlier than this one, whose `apply_recipe` replaces the scripts this release keeps as the
 * person's, and for each one that exists but cannot be read, so that check cannot run (ADR-0025,
 * Decision 9). Each path, and each `--init` command, is written as it works from
 * `remedy.directory`; under apply-at-ancestor, the files lie in the ancestor, the working directory
 * now.
 *
 * @param {unknown} recipe The recipe, whose package manager runs the `--init` command.
 * @param {McpPinRemedy} remedy
 * @returns {Promise<ProjectInspectionFinding[]>}
 */
async function earlierMcpPinFindings(recipe, remedy) {
  const { pins, unreadable } = await earlierMcpPins(packageJson.version, mcpLaunchCommands());
  // `--init --config` stops on a recipe it cannot read, parse, or validate, and on a link on the
  // path of a folder it writes into, so in either case the warning names the edit by hand
  // (reviews of PR #1446). A recipe the apply writes is usable once the apply has run.
  const byHand =
    remedy.byHand ||
    (pins.length > 0 &&
      ((await firstLinkedFolder(agentBootstrapFolders())) !== null ||
        (!remedy.recipeWritten &&
          (await readConfigRecipe(remedy.config, "--init", "").then(
            () => false,
            () => true,
          )))));
  /** @param {string} path */
  const shown = (path) => relative(remedy.directory, resolve(path));
  const cd =
    remedy.directory === process.cwd()
      ? ""
      : `cd ${quoteShellToken(relative(remedy.directory, process.cwd()))} && `;
  return [
    ...pins.map((pin) => ({
      severity: /** @type {const} */ ("warning"),
      kind: "mcp-server-pin-earlier",
      path: pin.path,
      message: earlierMcpPinMessage(
        byHand ? { ...pin, calaveraWritten: false } : pin,
        packageJson.version,
        // --init writes the MCP configuration only for the harness it is given or asked for, and
        // keeps --config whatever its value, as ADR-0026, Decision 4, does.
        `${cd}${calaveraCommand(recipe, CONFIG_FILE, [], ["--init", "--mcp-harness", pin.harness, "--config", relative(process.cwd(), remedy.config)])}`,
        shown(pin.path),
      ),
    })),
    ...unreadable.map((file) => ({
      severity: /** @type {const} */ ("warning"),
      kind: "mcp-server-config-unreadable",
      path: file.path,
      message: unreadableMcpConfigMessage(file, shown(file.path)),
    })),
  ];
}

/**
 * The `--init` remedy of a run in the working directory, with the recipe at `config`.
 *
 * @param {string | undefined} config
 * @returns {McpPinRemedy}
 */
function mcpPinRemedyHere(config) {
  return { directory: process.cwd(), config: resolve(config ?? CONFIG_FILE), byHand: false };
}

/**
 * Whether the file at `path` holds `recipe`.
 *
 * @param {string} path
 * @param {Recipe} recipe
 */
async function holdsRecipe(path, recipe) {
  const found = await readRecipe(path).catch(() => undefined);
  return found !== undefined && recipeHash(found) === recipeHash(recipe);
}

/**
 * Whether the recipe that `forceDryRunFor` names is there to read. In a project that Calavera does not
 * manage, apply removes the recipe in the project at its end, so after it only a recipe elsewhere is
 * left, such as the one in the directory where the person ran an apply at the ancestor, and before it
 * the caller of an MCP tool may never have saved one (ADR-0035, Decision 4).
 *
 * @param {Recipe} recipe
 * @param {Partial<CliOptions>} applyOptions
 * @param {string} [writtenRecipe]
 */
async function keepsRecipeForCommand(recipe, applyOptions, writtenRecipe) {
  const named = applyOptions.commandOrigin?.config ?? resolve(applyOptions.config ?? CONFIG_FILE);
  if (applyOptions.dryRun === false) {
    if (writtenRecipe !== undefined) return false;
    const applied = resolve(applyOptions.config ?? CONFIG_FILE);
    const isRemoved = named === applied && (await isInWorkingDirectory(named));
    return !isRemoved && holdsRecipe(named, recipe);
  }
  // The dry run of `--tool` names the ids that its recipe on disk does not hold yet.
  return applyOptions.recipeEdit !== undefined || holdsRecipe(named, recipe);
}

/**
 * The dry run with `--force`, which shows what replaces a kept script, as the person would run it:
 * through the recipe's package manager, with the recipe path when it is not the default, and with
 * the run's package manager override, because without it that run would plan another quality
 * (ADR-0025, Decision 6, and ADR-0031, Decision 8). It names the dry run, because `--force` replaces
 * more than the one script. A dry run's command keeps the integrations its `--tool` flags add,
 * which the recipe does not select until an apply writes them.
 * Every command runs as printed from the directory where the person ran this one.
 *
 * A dry run's command replaces the apply it previews, so it runs where the person ran the dry run,
 * with the recipe file they named and their manifest choice. The command of a completed apply runs
 * in the project apply wrote, with the recipe file apply wrote or else the one it read, and without
 * the manifest choice: a completed apply-at-ancestor has recorded a state in an ancestor that Calavera
 * manages, where apply-at-ancestor stops, and a completed create-here has written package.json, so no choice
 * applies. A dry run that writes the recipe on the apply it approves, as `dry_run_apply` does by
 * default, gives the command of that completed apply, because its recipe exists only once
 * `apply_recipe` has written it.
 *
 * @param {Recipe} recipe
 * @param {Partial<CliOptions>} applyOptions
 * @param {string} [writtenRecipe] The absolute path of the recipe file the apply writes, if it
 *   writes one.
 * @returns {string}
 */
function forceDryRunFor(recipe, applyOptions, writtenRecipe) {
  /** @type {NonNullable<CliOptions["commandOrigin"]>} */
  const origin = applyOptions.commandOrigin ?? {
    directory: process.cwd(),
    config: resolve(applyOptions.config ?? CONFIG_FILE),
    manifestChoice: applyOptions.manifestChoice,
  };
  const afterApply = !applyOptions.dryRun || applyOptions.writeConfig === true;
  const runIn = afterApply ? process.cwd() : origin.directory;
  const config = afterApply ? (writtenRecipe ?? origin.config) : origin.config;
  const manifestChoice = afterApply ? undefined : origin.manifestChoice;
  const tools = afterApply ? [] : (applyOptions.recipeEdit?.added ?? []);
  const flags = [
    ...tools.flatMap((id) => ["--tool", id]),
    ...(applyOptions.packageManager ? ["--package-manager", applyOptions.packageManager] : []),
    ...(manifestChoice ? ["--manifest-choice", manifestChoice] : []),
  ];
  const cd =
    runIn === origin.directory
      ? ""
      : `cd ${quoteShellToken(relative(origin.directory, runIn))} && `;
  return `${cd}${calaveraCommand(recipe, relative(runIn, config), ["apply"], ["--dry-run", "--force", ...flags])}`;
}

/**
 * @param {Recipe} [recipe]
 * @param {ProjectInspectionOptions} [options]
 * @returns {Promise<ProjectInspection>}
 */
export async function inspectProject(recipe, options = {}) {
  /** @type {PackageJSON} */
  let packageJSON = {};
  /** @type {ProjectInspectionFinding | undefined} */
  let manifestFinding;

  // Inspection is read-only, so a broken manifest becomes a finding. Apply
  // still stops on it. What is wrong, and where, stays in the message for diagnosis.
  try {
    packageJSON = await readPackageJSONIfPresent();

    // `null`, arrays, and other primitives are valid JSON but not a manifest.
    if (!isPlainObject(packageJSON)) {
      manifestFinding = invalidManifestFinding("does not contain a JSON object");
      packageJSON = {};
    }
  } catch (error) {
    if (!(error instanceof JSONParseError)) {
      throw error;
    }

    // #1157: the problem and its position, never JSON.parse's message, which quotes the file.
    manifestFinding = invalidManifestFinding(`could not be parsed: ${error.problem}`);
  }

  const previousState = await readStateIfPresent();
  const root = await realpath(process.cwd());
  const projectMode =
    options.projectMode ??
    (await findProjectMode(root, { createsManifest: !(await fileExists("package.json")) }));
  const packageManager = manifestFinding ? undefined : detectPackageManager(packageJSON);
  const integrations = recipe ? resolveRecipeIntegrations(recipe) : [];
  const integrationIds = new Set(integrations.map((integration) => integration.id));
  /** @type {string[]} */
  const files = [];
  /** @type {ProjectInspectionFinding[]} */
  const findings = manifestFinding ? [manifestFinding] : [];
  if (projectMode.mode === "unknown") {
    findings.push({
      severity: "warning",
      kind: "project-mode-unknown",
      message: `${unknownModeReason(projectMode, "inspect the project again")}${
        // apply rolls back an operation that stopped in its own folder.
        projectMode.reason === "pending-transaction" && projectMode.directory === root
          ? ""
          : " Until then, apply stops before it writes anything."
      }`,
    });
  }

  for (const path of projectInspectionFiles) {
    if (await projectFileExists(path)) {
      files.push(path);
    }
  }

  if (packageManager) {
    findings.push({
      severity: "info",
      kind: "package-manager",
      message: `Detected ${packageManager} as the project package manager.`,
    });
  }

  const vitePlus = await detectVitePlus(process.cwd());
  findings.push(...vitePlusFindings(vitePlus));
  if (options.packageTestFindings) {
    findings.push(...options.packageTestFindings);
  } else if (recipe && !manifestFinding) {
    findings.push(
      ...(await packageTestFindings(
        integrations,
        recipe.integrationOptions,
        vitePlus,
        process.cwd(),
        packageJSON,
        resolveApplyPackageManager(recipe, {}, packageJSON),
      )),
    );
  }

  const presentLockfiles = Object.values(packageManagerLockfiles)
    .flat()
    .filter((path) => files.includes(path));

  if (presentLockfiles.length > 1) {
    findings.push({
      severity: "warning",
      kind: "multiple-lockfiles",
      message: `Multiple package-manager lockfiles are present: ${presentLockfiles.join(", ")}. Confirm which package manager owns installs before applying.`,
    });
  }

  if (recipe?.packageManager && packageManager && recipe.packageManager !== packageManager) {
    findings.push({
      severity: "warning",
      kind: "package-manager-mismatch",
      path: "package.json",
      message: `The recipe uses ${recipe.packageManager}, but project inspection detected ${packageManager}; this is a migration decision that should be approved before applying.`,
    });
  }

  // ADR-0025, Decision 6: the scripts apply classified, or, outside apply, the same classification
  // from inspection's own plan, with the package manager and Vite+ verdict of an apply without an
  // override. A classification needs a plan on the first apply too.
  const packageScriptPlan =
    options.packageScriptPlan ??
    (recipe && !manifestFinding
      ? await (async () => {
          const plannedPackageManager = resolveApplyPackageManager(recipe, {}, packageJSON);
          return planPackageScripts({
            recipe,
            integrations,
            packageManager: plannedPackageManager,
            vitePlusQuality: await vitePlusQualitySteps(
              vitePlus,
              process.cwd(),
              packageJSON,
              plannedPackageManager,
            ),
            vitePlus: delegatesToVitePlus(vitePlus),
            packageScripts: isPlainObject(packageJSON.scripts) ? packageJSON.scripts : {},
            previousState,
            force: options.force === true,
            // inspect_project takes the recipe as an object, so the command names the default path.
            forceDryRun:
              projectMode.mode === "managed" || (await keepsRecipeForCommand(recipe, {}))
                ? forceDryRunFor(recipe, {})
                : undefined,
          });
        })()
      : undefined);
  findings.push(...(packageScriptPlan?.findings ?? []));
  const removedPaths = options.removedPaths ?? [];
  const pinFindings = await earlierMcpPinFindings(
    recipe,
    options.mcpPinRemedy ?? mcpPinRemedyHere(undefined),
  );
  findings.push(...pinFindings.filter(({ path }) => !removedPaths.includes(path ?? "")));

  // Inspection is read-only and does not resolve inputs, so a recipe that does not record
  // defaultBranch yet (#844) cannot plan the repository-controls files; say so instead of stopping.
  const repositoryControls = /** @type {{ defaultBranch?: unknown } | undefined} */ (
    recipe?.integrationOptions?.[GITHUB_REPOSITORY_CONTROLS_ID]
  );
  const unplannedRepositoryControls =
    !options.managedFilePlans &&
    integrationIds.has(GITHUB_REPOSITORY_CONTROLS_ID) &&
    repositoryControls?.defaultBranch === undefined;
  if (unplannedRepositoryControls) {
    findings.push({
      severity: "info",
      kind: "unresolved-input",
      message: `The recipe records no integrationOptions.${GITHUB_REPOSITORY_CONTROLS_ID}.defaultBranch, so inspection does not compare the ${GITHUB_REPOSITORY_CONTROLS_ID} files. The dry run fills it from the repository's default branch and reports where the value came from.`,
    });
  }

  for (const filePlan of options.managedFilePlans ??
    plannedManagedFiles(
      unplannedRepositoryControls
        ? integrations.filter(({ id }) => id !== GITHUB_REPOSITORY_CONTROLS_ID)
        : integrations,
      recipe?.integrationOptions,
    )) {
    const finding = await inspectManagedFilePlan(filePlan, previousState, options);

    if (finding) {
      findings.push(finding);
    }
  }

  for (const [integrationId, paths] of Object.entries(integrationConfigFiles)) {
    if (!integrationIds.has(integrationId)) {
      continue;
    }

    for (const path of paths) {
      if (files.includes(path) && !(await managedFileMatchesState(path, previousState))) {
        findings.push({
          severity: "warning",
          kind: "existing-config",
          path,
          message: `${path} already exists; adopting the ${integrationId} integration may be a migration decision rather than a clean scaffold.`,
        });
      }
    }
  }

  return {
    ...reportedMode(projectMode, root),
    packageManager,
    files,
    findings,
    vitePlus,
  };
}

/**
 * @param {CliOptions} options
 * @returns {Promise<ApplyResult>}
 */
export async function applyRecipe(options) {
  const configPath = resolve(options.config);
  // #1566 (owner decision of 2026-12-17): only apply reads --tool, which adds integrations to the
  // recipe; update still ignores it. A call without a command is apply, as the remedies below say.
  const command = options.command ?? "apply";
  const tools = command === "apply" ? (options.integrations ?? []) : [];
  const toolFlags = tools.flatMap((tool) => ["--tool", tool]);
  // The manifest choice decides which folder's plan the dry run writes, so the remedy keeps it.
  const manifestChoiceFlags =
    options.manifestChoice === undefined ? [] : ["--manifest-choice", options.manifestChoice];

  // ADR-0024, Decision 2: apply and update both read and write the apply plan, and a refusal of
  // it names the dry run of the command the person ran, with the recipe path they gave.
  // The dry run that approves this apply adds the same ids (#1566), and the package manager
  // decides the scripts it plans.
  const keptFlags = [
    ...toolFlags,
    ...(options.packageManager ? ["--package-manager", options.packageManager] : []),
    ...manifestChoiceFlags,
  ];
  /** @param {Recipe} recipe */
  const remedies = (recipe) => {
    const overwriteCommands = overwriteCommandsFor(recipe, options, command, keptFlags);
    return {
      overwriteCommands,
      approvalDryRun: options.force ? overwriteCommands.forceDryRun : overwriteCommands.plainDryRun,
    };
  };

  if (
    (options.command === "apply" || options.command === "update") &&
    !(await isInWorkingDirectory(configPath))
  ) {
    // ADR-0035, Decision 5: a project that Calavera does not manage keeps no recipe, so apply copies
    // none there, and only the copy needs the two stops below. `update` stops there anyway.
    const copies = options.command === "update" || (await findProjectMode()).mode !== "not-managed";
    const recipeCopy = await planRecipeCopy(configPath, options.command, copies);
    const recipe = recipeFromJSON(
      parseJSON(recipeCopy.bytes.toString("utf8"), configPath),
      configPath,
    );
    if (tools.length > 0 && copies) {
      throw new Error(
        `apply refused: --tool adds the ${integrationNoun(tools)} ${tools.join(", ")} to the project's own recipe, but ${configPath}, given with --config, is outside the project, and apply copies it into the project byte for byte. Calavera stopped before writing anything. Copy and apply it first with ${calaveraCommand(recipe, options.config, ["apply"], manifestChoiceFlags)}, then add the ${integrationNoun(tools)} with ${calaveraCommand(recipe, CONFIG_FILE, ["apply"], [...toolFlags, ...manifestChoiceFlags])}.`,
      );
    }
    const added = integrationsToAdd(
      resolveRecipeIntegrations(recipe).map(({ id }) => id),
      tools,
    );
    return applyRecipeObject(withIntegrations(recipe, added), {
      ...options,
      config: CONFIG_FILE,
      recipeCopy,
      // ADR-0025, Decision 6: a dry run copies nothing, so its commands name the recipe outside.
      commandOrigin: { directory: process.cwd(), config: configPath },
      applyPlan: true,
      ...remedies(recipe),
    });
  }

  const text = await readRecipeText(configPath);
  const recipe = recipeFromJSON(parseJSON(text, configPath), configPath);
  const added = integrationsToAdd(
    resolveRecipeIntegrations(recipe).map(({ id }) => id),
    tools,
  );
  return applyRecipeObject(
    // The recipe as it reads once the ids are added, so the dry run's apply plan records them, and
    // an apply that adds other ids stops on the plan (ADR-0024). An unknown id, or one the catalog
    // refuses here, stops as it would if the person had added it by hand.
    withIntegrations(recipe, added),
    {
      ...options,
      applyPlan: true,
      ...remedies(recipe),
      // #1568: apply compares the recipe with these bytes right before it writes it.
      recipeRead: { path: configPath, text },
      ...(added.length === 0
        ? {}
        : {
            recipeEdit: {
              path: configPath,
              text: appendJsonArray(text, ["integrations"], added),
              added,
            },
          }),
    },
  );
}

/**
 * @param {Recipe} recipe
 * @param {string[]} added
 * @returns {Recipe}
 */
function withIntegrations(recipe, added) {
  return added.length === 0
    ? recipe
    : { ...recipe, integrations: [...(recipe.integrations ?? []), ...added] };
}

/**
 * The commands a stop about an overwrite names, as the person would run each one.
 *
 * @param {Recipe} recipe
 * @param {{ config: string, noInstall?: boolean }} options
 * @param {string} command
 * @param {string[]} flags The flags of this run that decide what it plans.
 * @returns {import("./overwrites.js").OverwriteCommands}
 */
function overwriteCommandsFor(recipe, { config, noInstall }, command, flags) {
  // A dry run installs nothing, so only the commands that apply keep --no-install.
  const install = noInstall ? ["--no-install"] : [];
  /** @param {string[]} own */
  const run = (...own) => calaveraCommand(recipe, config, [command], [...own, ...flags]);
  return {
    forceDryRun: run("--dry-run", "--force"),
    plainDryRun: run("--dry-run"),
    forceApply: run("--force", ...install),
    plainApply: run(...install),
  };
}

/**
 * The integration ids `apply --tool` adds (#1566): each id or label in `tools` that the recipe does
 * not select yet, directly or through another integration's `includes`, once, in catalog order, so
 * the same ids give the same recipe whatever order the flags name them in. A value that names no
 * integration stays as given, after the known ids, for the recipe's validation to refuse.
 *
 * @param {string[]} selected The integrations the recipe selects, those it includes among them.
 * @param {string[]} tools The `--tool` values.
 */
function integrationsToAdd(selected, tools) {
  const order = integrationCatalog.map(({ id }) => id);
  const rank = (/** @type {string} */ id) =>
    order.includes(id) ? order.indexOf(id) : order.length;
  return unique(normalizeIntegrationInputs(tools))
    .filter((id) => !selected.includes(id))
    .sort((left, right) => rank(left) - rank(right));
}

/**
 * `text`, the recipe `apply --tool` edited, with the members that a value the person typed changed
 * set to their values in `recipe`: the integration options and the AI artifacts, which hold every
 * value apply asks for. Every other byte stays as the person wrote it (#1566).
 *
 * @param {string} text
 * @param {Recipe} recipe
 */
function withRecordedValues(text, recipe) {
  const written = /** @type {Record<string, unknown>} */ (JSON.parse(withoutBom(text)));
  return editJson(
    text,
    /** @type {const} */ (["integrationOptions", "ai"])
      .filter((key) => !isDeepStrictEqual(written[key], recipe[key]))
      .map((key) => ({ path: [key], value: recipe[key] })),
  );
}

/**
 * "integration" for one id and "integrations" for more.
 *
 * @param {string[]} ids
 */
function integrationNoun(ids) {
  return ids.length === 1 ? "integration" : "integrations";
}

/**
 * The recipe's text, or the error code in parentheses, such as `(ENOENT)`, which no recipe holds.
 *
 * @param {string} path
 */
const recipeTextNow = (path) =>
  readFile(path, "utf8").catch(
    (/** @type {NodeJS.ErrnoException} */ error) => `(${error.code ?? "unreadable"})`,
  );

/**
 * #1568: stops before apply writes the recipe at `path` when its bytes are no longer the bytes
 * apply read, such as after an edit saved while apply waited at a prompt or installed packages, so
 * the edit is kept. Apply may already have written other files, so the stop says so and names the
 * dry run that shows what is left.
 *
 * @param {string} path Absolute path of the recipe apply is about to write.
 * @param {Partial<CliOptions>} applyOptions
 */
async function assertRecipeUnchangedSinceRead(path, applyOptions) {
  const read = applyOptions.recipeRead;
  if (read === undefined || read.path !== path) return;
  if ((await recipeTextNow(path)) === read.text) return;
  throw new Error(
    `Calavera stopped before writing ${relative(process.cwd(), path)}, because the file changed after apply read it, and apply does not write over an edit. Your edit is kept. Apply may already have written other files in this run: run ${applyOptions.approvalDryRun ?? "the dry run"} to see what is left, then apply again.`,
  );
}

/**
 * Whether the file at `path` is in the working directory or below it. Directory links are
 * resolved, so a path that reaches the project through a link counts as inside. A link to the file
 * itself is not followed, so a link inside the project counts as inside wherever it points.
 *
 * @param {string} path Absolute path.
 * @returns {Promise<boolean>}
 */
async function isInWorkingDirectory(path) {
  let directory = dirname(path);
  try {
    directory = await realpath(directory);
  } catch {
    // A directory that does not exist is compared as given; reading the recipe reports it.
  }
  return isPathInside(await realpath(process.cwd()), join(directory, basename(path)));
}

/**
 * #603 and the owner decision of 2026-11-14: `apply --config <path>` with a recipe outside the
 * project copies it, byte for byte, into the project root as calavera.config.json. `update`
 * applies the recipe as apply does, so it copies by the same rule (#1025), and `command` names
 * the command the person ran in each refusal. The checks run before anything is planned, in the
 * dry run as well, and `checkRecipeCopy` holds them.
 *
 * @param {string} source Absolute recipe path.
 * @param {"apply" | "update"} command
 * @param {boolean} copies False when apply reads the recipe without copying it, so what is at
 *   calavera.config.json does not matter.
 * @returns {Promise<RecipeCopy>}
 */
async function planRecipeCopy(source, command, copies) {
  const check = await checkRecipeCopy(source, () => readFile(source), command, copies);

  if (check.refusal) {
    throw new Error(
      `${command} refused: ${check.refusal.reason} ${check.refusal.remedy} Calavera stopped before writing anything.`,
    );
  }

  return check.copy;
}

/**
 * Whether `command --config <source>` can copy the recipe into the project root, which is the
 * working directory. It must contain a package.json; neither `apply` nor `update` offers to create
 * one there, because a missing package.json more likely means the wrong directory. A different
 * calavera.config.json already in the project is a refusal, because neither command replaces a
 * local recipe. `planRecipeCopy` stops on a refusal, and the next steps after `--init --config`
 * (ADR-0026, Decision 4) print it instead of a command that would stop. The checks only read.
 *
 * @param {string} source Absolute recipe path.
 * @param {() => Promise<Buffer>} readSource Reads the recipe, after the package.json check.
 * @param {string} command The command the reason and the remedy name.
 * @param {boolean} copies False when nothing is copied, so what is at calavera.config.json is not read.
 * @returns {Promise<{ copy: RecipeCopy, refusal?: undefined } | { refusal: { kind: "no-project-root" | "not-a-file" | "differs", reason: string, remedy: string }, copy?: undefined }>}
 */
async function checkRecipeCopy(source, readSource, command, copies) {
  const directory = process.cwd();

  if (!(await fileExists(join(directory, "package.json")))) {
    return {
      refusal: {
        kind: "no-project-root",
        reason: `${directory} has no package.json, so it is not a project root. ${command} --config copies a recipe from outside the project into the project root, which is the current directory and must contain a package.json.`,
        remedy: `Change to the project folder that contains package.json, then run ${command} again.`,
      },
    };
  }

  const bytes = await readSource();
  if (!copies) return { copy: { source, bytes, unchanged: false } };
  const target = join(directory, CONFIG_FILE);
  // lstat does not follow links. A link of any kind, dangling or not, would make the copy, or a
  // later rewrite of the recipe, land wherever it points, possibly outside the project, and a
  // directory cannot be copied over, so only a regular file or nothing may be there.
  const targetStats = await lstat(target).catch(() => undefined);

  if (targetStats !== undefined && !targetStats.isFile()) {
    return {
      refusal: {
        kind: "not-a-file",
        reason: `${target} is ${targetStats.isSymbolicLink() ? "a symbolic link" : "a directory or other entry"}, not a regular file, so ${command} cannot copy ${source} there without writing somewhere else.`,
        remedy: `Replace it with the recipe file itself, or remove it, then run ${command} again.`,
      },
    };
  }

  const existing = targetStats === undefined ? undefined : await readFile(target);

  if (existing !== undefined && !existing.equals(bytes)) {
    return {
      refusal: {
        kind: "differs",
        reason: `${target} already exists and differs from ${source}, given with --config, and ${command} never replaces a project's recipe.`,
        remedy: `To apply ${source}, replace ${target} with it yourself, then run ${command} without --config. To keep the project's recipe, run ${command} without --config.`,
      },
    };
  }

  return { copy: { source, bytes, unchanged: existing !== undefined } };
}

/**
 * #430 and ADR-0001: when the working directory has no package.json of its own but the Vite+
 * detection walk found a manifest above it, apply acts only on the person's choice. A dry run
 * reports the choices and never asks; an apply that can prompt asks once; any other apply stops.
 * create-here returns the decision for apply to carry on with in this directory. abandon, and a
 * dry run without a choice, return a result that plans nothing. apply-at-ancestor applies in the
 * ancestor's directory, which inspects it again, and returns that result. A choice given where
 * there is no decision stops, because ignoring abandon would apply the recipe.
 *
 * @param {Recipe} recipe
 * @param {Partial<CliOptions> & { dryRun: boolean, json: boolean, assumeYes: boolean }} applyOptions
 * @param {ArtifactServices} artifactServices
 * @returns {Promise<{ result?: ApplyResult, decision?: ManifestDecision }>}
 */
async function resolveManifestChoice(recipe, applyOptions, artifactServices) {
  const directory = process.cwd();
  const detection = await detectVitePlus(directory);
  const decision = manifestDecision(directory, detection);

  if (applyOptions.manifestChoice !== undefined) {
    assertKnownValue("manifestChoice", applyOptions.manifestChoice, [...manifestChoices]);
  }

  if (!decision) {
    if (applyOptions.manifestChoice !== undefined) {
      throw manifestChoiceNotApplicableError(directory, detection);
    }
    return {};
  }

  const choice =
    applyOptions.manifestChoice ??
    (!applyOptions.dryRun && canPrompt(applyOptions)
      ? await (applyOptions.askForManifestChoice ?? askForManifestChoice)(decision)
      : undefined);

  if (choice === undefined) {
    if (!applyOptions.dryRun) {
      throw manifestChoiceRequiredError(decision);
    }
    return { result: await manifestDecisionResult(recipe, applyOptions, decision) };
  }

  /** @type {ManifestDecision} */
  const chosen = { ...decision, choice };

  if (choice === "abandon") {
    return { result: await manifestDecisionResult(recipe, applyOptions, chosen) };
  }

  if (choice === "apply-at-ancestor") {
    const ancestorDirectory = dirname(decision.ancestor.manifestPath);
    // #1566: --tool edits the recipe here, which apply-at-ancestor promises not to write, so it
    // stops before anything else, in the dry run as well.
    if (applyOptions.recipeEdit !== undefined) {
      const { path, added } = applyOptions.recipeEdit;
      const toolFlags = added.flatMap((id) => ["--tool", id]);
      const config = applyOptions.config ?? CONFIG_FILE;
      throw new Error(
        `apply refused: --tool adds the ${integrationNoun(added)} ${added.join(", ")} to ${relative(directory, path)}, but apply-at-ancestor applies the recipe in ${ancestorDirectory} and writes nothing in ${directory}. Calavera stopped before writing anything. To apply at ${ancestorDirectory}, add ${added.join(", ")} to the recipe's integrations yourself, then run ${calaveraCommand(recipe, config, ["apply"], ["--manifest-choice", "apply-at-ancestor"])}. To apply here instead, run ${calaveraCommand(recipe, config, ["apply"], [...toolFlags, "--manifest-choice", "create-here"])}.`,
      );
    }
    // A recipe path given relative to this directory moves with the apply, so nothing is written
    // here.
    const config = pathAtAncestor(chosen, applyOptions.config ?? CONFIG_FILE);

    // Another project's recipe or state is a hard stop, not something to replace. The ancestor's
    // default recipe counts even when the recipe path given here is a custom one, because apply
    // would otherwise record state for this recipe next to it. The recipe
    // paths come first, so a directory with both a recipe and state names its recipe (#1038). A
    // path listed twice is checked twice, which is harmless because the first hit stops.
    const ancestorRecipe = join(ancestorDirectory, CONFIG_FILE);
    for (const [existing, kind] of /** @type {const} */ ([
      [config, "recipe"],
      [ancestorRecipe, "recipe"],
      [join(ancestorDirectory, STATE_FILE), "state"],
    ])) {
      if (await fileExists(existing)) {
        if (await isFromUnfinishedApply(ancestorDirectory, existing, kind, recipe)) continue;
        // A given recipe path still stops apply wherever it points, because apply would replace
        // the file. When the file, with every link resolved, is outside the ancestor's directory,
        // it is named as such rather than as the ancestor's recipe (#1142). The ancestor's own
        // calavera.config.json, by any path that resolves to it, is the recipe Calavera reads there,
        // so it keeps that message.
        if (existing === config) {
          let outside;
          try {
            const real = await realpath(existing);
            const ancestorRecipeReal = await realpath(ancestorRecipe).catch(() => undefined);
            if (
              real !== ancestorRecipeReal &&
              !isPathInside(await realpath(ancestorDirectory), real)
            ) {
              const isLink = (await lstat(existing)).isSymbolicLink();
              outside = recipePathOutsideAncestorError(chosen, existing, real, isLink);
            }
          } catch {
            // The path changed after it was found, so the plain refusal below still stops apply.
          }
          if (outside) {
            throw outside;
          }
        }
        throw ancestorAlreadyManagedError(chosen, existing, kind);
      }
    }

    process.chdir(ancestorDirectory);
    try {
      const result = await applyRecipeObject(
        recipe,
        {
          ...applyOptions,
          config,
          manifestChoice: undefined,
          // ADR-0025, Decision 6: the person ran the command here, with this choice and the recipe
          // they named, which a recipe copied from outside the project already records.
          commandOrigin: {
            directory,
            config:
              applyOptions.commandOrigin?.config ??
              resolve(directory, applyOptions.config ?? CONFIG_FILE),
            manifestChoice: "apply-at-ancestor",
          },
        },
        artifactServices,
      );
      return { result: { ...result, manifestDecision: chosen } };
    } finally {
      process.chdir(directory);
    }
  }

  return { decision: chosen };
}

/**
 * Whether a record at the ancestor is what an apply there left when it stopped partway in a project
 * that Calavera does not manage (ADR-0035, Decision 7), so that the same apply can run again. The state
 * says so itself. A recipe passes only beside such a state, and only when it is the one being applied.
 *
 * @param {string} ancestorDirectory
 * @param {string} existing
 * @param {"recipe" | "state"} kind
 * @param {Recipe} recipe
 */
async function isFromUnfinishedApply(ancestorDirectory, existing, kind, recipe) {
  const { mode, reason } = await findProjectMode(ancestorDirectory);
  if (mode !== "not-managed" || reason !== "recorded") return false;
  return kind === "state" || holdsRecipe(existing, recipe);
}

/**
 * Each artifact apply locks, with `filesAlreadyMatch`: true when apply writes none of its outputs,
 * because the files in the project already match the payload it locks (#749, #1021). The apply
 * summary reads the field for its headline, so the two agree. The lock is not affected, because
 * the install builds each lock entry field by field and takes only the version and tag of an
 * approved entry.
 *
 * @param {ArtifactLockEntry[]} installed
 * @param {Recipe} recipe
 * @param {Change[]} changes
 * @returns {AutoInstalledArtifact[]}
 */
function withMatchingFiles(installed, recipe, changes) {
  const writtenPaths = new Set(
    changes
      .filter(({ category, type }) => category === "ai" && type === "write")
      .map(({ path }) => path),
  );
  const outputsById = new Map(
    resolveAiArtifacts(recipe).map((artifact) => [artifact.id, aiArtifactOutputPaths(artifact)]),
  );
  return installed.map((entry) => {
    const outputs = outputsById.get(entry.id);
    if (outputs === undefined) {
      throw new Error(`No recipe selection for the artifact apply locks: ${entry.id}.`);
    }
    return { ...entry, filesAlreadyMatch: !outputs.some((path) => writtenPaths.has(path)) };
  });
}

/**
 * The apply result for a manifest decision that plans nothing: no choice yet, or abandon. The
 * inspection is read-only, so the findings still say why there is a decision.
 *
 * @param {Recipe} recipe
 * @param {Partial<CliOptions> & { dryRun: boolean }} applyOptions
 * @param {ManifestDecision} decision
 * @returns {Promise<ApplyResult>}
 */
async function manifestDecisionResult(recipe, applyOptions, decision) {
  const projectInspection = await inspectProject(recipe);

  return {
    command: "apply",
    dryRun: applyOptions.dryRun,
    packageManager: resolveApplyPackageManager(recipe, applyOptions, {}),
    dependencies: [],
    installCommand: null,
    installNotes: [],
    integrations: [],
    projectInspection,
    vitePlus: vitePlusReport(projectInspection.vitePlus),
    changes: [],
    scriptChanges: [],
    keptScripts: [],
    overwrites: [],
    pointers: [],
    autoInstalledArtifacts: [],
    artifactRegistries: [],
    artifactWarnings: [],
    artifactInputs: [],
    integrationInputs: [],
    inputWarnings: [],
    wiringChanges: [],
    wiringWarnings: [],
    ignoreChanges: [],
    stagingLeftovers: [],
    packageCopies: [],
    uncheckedPackageFiles: [],
    temporaryFolderLeftovers: [],
    recipe,
    manifestDecision: decision,
  };
}

/**
 * @param {Recipe} recipeInput
 * @param {Partial<CliOptions>} options
 * @param {ArtifactServices} [artifactServices] Registry access for artifacts that are not yet locked.
 * @returns {Promise<ApplyResult>}
 */
export async function applyRecipeObject(recipeInput, options = {}, artifactServices = {}) {
  // #1033: the temporary folders apply could not remove once it no longer needed them. Apply goes
  // on after such a failure, so a later step that fails names them with its own error.
  /** @type {unknown[]} */
  const leftoverFailures = [];
  /** @type {ApplyRollback} */
  const rollback = { report: null };
  try {
    return await planAndApplyRecipe(
      recipeInput,
      options,
      artifactServices,
      leftoverFailures,
      rollback,
    );
  } catch (error) {
    const reported = rollback.report
      ? errorAfterRollback(error, rollback.report, rollback.createdPackageJSON === true)
      : error;
    throw errorWithLeftovers(reported, leftoverFailures);
  }
}

/**
 * @typedef {{ report: RolledBackTransaction | null, createdPackageJSON?: boolean }} ApplyRollback
 *   What the rollback of an interrupted artifact transaction changed once apply has run it, or
 *   null while it has not run one (#612), and whether apply created package.json under
 *   create-here after it (ADR-0024, Decision 3).
 * @typedef {import("./artifact-lifecycle.js").RolledBackTransaction} RolledBackTransaction
 */

/**
 * ADR-0024, Decision 3: apply rolls back an interrupted artifact transaction before its refusals,
 * so a refusal that follows can no longer say that Calavera wrote nothing. The error says first
 * what the rollback restored and removed (#612), and, under create-here, that apply then created
 * package.json, and the refusal's own "stopped before writing anything" becomes "anything else".
 * The refusal stays the cause, with its code and any errors it aggregates, for diagnostics; its
 * message is rewritten the same way, so the error chain does not repeat the claim it replaces.
 *
 * @param {unknown} error
 * @param {RolledBackTransaction} report What the rollback changed.
 * @param {boolean} createdPackageJSON Whether apply created package.json after the rollback.
 */
function errorAfterRollback(error, report, createdPackageJSON) {
  /** @param {string} text */
  const rewrite = (text) =>
    text
      .replaceAll("stopped before writing anything", "then stopped before writing anything else")
      .replaceAll("stop before writing anything", "stop before writing anything else")
      .replaceAll(" Nothing was changed.", "");
  const created = createdPackageJSON ? ", and then created package.json" : "";
  const prefix = `Apply first ${rolledBackTransactionClause(report)}${created}.`;
  if (!(error instanceof Error)) return new Error(`${prefix} ${rewrite(String(error))}`);
  error.message = rewrite(error.message);
  return new Error(`${prefix} ${error.message}`, { cause: error });
}

/**
 * @param {Recipe} recipeInput
 * @param {Partial<CliOptions>} options
 * @param {ArtifactServices} artifactServices
 * @param {unknown[]} leftoverFailures Receives each failure to remove a temporary folder after the
 *   last planning step.
 * @param {ApplyRollback} rollback Receives what apply rolled back, once it has.
 * @returns {Promise<ApplyResult>}
 */
async function planAndApplyRecipe(
  recipeInput,
  options,
  artifactServices,
  leftoverFailures,
  rollback,
) {
  // Read before validation, which drops a recorded default runner from the recipe (#890).
  const recordedStrykerOptions = recipeInput?.integrationOptions?.[STRYKER_ID];
  const recordsTestRunner =
    isPlainObject(recordedStrykerOptions) && Object.hasOwn(recordedStrykerOptions, "testRunner");
  validateRecipe(recipeInput);
  // #1125: before the manifest choice and every other step, so nothing is written or asked first.
  const legacyRefusal = await legacyEntryRefusalHere(
    recipeInput.ai,
    "Calavera stopped before writing anything",
  );
  if (legacyRefusal !== undefined) throw new Error(legacyRefusal);

  const applyOptions = {
    dryRun: false,
    json: false,
    noInstall: false,
    assumeYes: false,
    force: false,
    ...options,
  };
  // #430: the manifest choice comes first, because apply-at-ancestor runs every check below in
  // another directory, and the choices without a plan write nothing.
  const manifestOutcome = await resolveManifestChoice(recipeInput, applyOptions, artifactServices);
  if (manifestOutcome.result) {
    return manifestOutcome.result;
  }
  // #1258 (owner decision of 2026-11-30, extending #1193): apply writes its state file into
  // `.calavera` whatever the recipe selects, so a symbolic link there stops every run, a dry run as
  // well, before apply reads the state through it or writes anything. It comes after the manifest
  // choice, because apply-at-ancestor runs this function again in the ancestor's directory, and
  // before the artifact transaction lock below, which lies in `.calavera` too (#611).
  await refuseLinkedCalaveraFolders();
  // #1434 (follows from #1239 and #1193): apply writes the state file through a link there, so a
  // link that leads outside the project stops every run, a dry run as well, with the bootstrap's
  // check and message. A link to a file inside the project is followed.
  await refuseStateLink();
  const applyHere = () =>
    applyRecipeHere(
      recipeInput,
      recordsTestRunner,
      applyOptions,
      manifestOutcome.decision,
      artifactServices,
      leftoverFailures,
      rollback,
    );
  // #611: a real run holds the artifact transaction lock from its first check to its last write,
  // so another Calavera command can neither roll back nor interleave with its artifact step. The
  // lock is taken here, after the manifest choice, because apply-at-ancestor applies, and takes
  // the lock, in another directory. A dry run writes no artifact, lock, or state, so it does not
  // take the lock. What it writes, the apply plan (ADR-0024), is renamed into place in one step, and
  // an apply that runs meanwhile deletes the plan only while it holds the bytes the apply read.
  if (!applyOptions.dryRun) {
    const result = await withArtifactTransactionLock(applyHere);
    // ADR-0035, Decision 5, step 10: the folder can go only once the lock in it is released.
    if (result.managed === false) {
      const left = await removeCalaveraFolder();
      if (left !== undefined) {
        const others = (result.removals ?? []).filter(({ path }) => path !== left.path);
        return { ...result, removals: [...others, left] };
      }
    }
    return result;
  }
  // Read first, because the dry run deletes only the plan that was there when it started.
  const earlierPlan =
    applyOptions.applyPlan && !applyOptions.force
      ? await readPlanOnDisk().catch(() => undefined)
      : undefined;
  try {
    return await applyHere();
  } catch (error) {
    if (earlierPlan === undefined || !isForcePlan(earlierPlan)) throw error;
    throw await errorAfterForcePlanDeletion(
      error,
      earlierPlan,
      applyOptions.approvalDryRun ?? "the dry run",
    );
  }
}

/**
 * ADR-0031, Decision 5: a dry run without `--force` that stops deletes the plan an earlier dry run
 * with `--force` wrote, because the person has dropped that choice, and says so in its error.
 *
 * @param {unknown} error
 * @param {import("./apply-plan.js").PlanOnDisk} earlierPlan
 * @param {string} dryRunCommand
 */
async function errorAfterForcePlanDeletion(error, earlierPlan, dryRunCommand) {
  const { removedPath, leftovers } = await deleteApplyPlan(earlierPlan);
  const outcome =
    removedPath !== undefined
      ? `Calavera also deleted ${APPLY_PLAN_PATH}, the plan an earlier dry run with --force wrote, so once this is fixed, run ${dryRunCommand} again before you apply.`
      : leftovers.length > 0
        ? `Calavera also tried to delete ${APPLY_PLAN_PATH}, the plan an earlier dry run with --force wrote. ${leftovers.map(({ path, reason }) => `${path}: ${reason}`).join(" ")}`
        : undefined;
  if (outcome === undefined) return error;
  if (!(error instanceof Error)) return new Error(`${String(error)} ${outcome}`);
  // `writeApplyPlan` says that an earlier plan is unchanged, which this deletion makes false.
  error.message = `${error.message.replace(" An earlier plan there, if any, is unchanged.", "")} ${outcome}`;
  return error;
}

/**
 * Plans and applies the recipe in the working directory, once the manifest choice has settled
 * that apply runs here.
 *
 * @param {Recipe} recipeInput
 * @param {boolean} recordsTestRunner Whether the recipe recorded a Stryker test runner before validation.
 * @param {Partial<CliOptions> & { dryRun: boolean, json: boolean, noInstall: boolean, assumeYes: boolean, force: boolean }} applyOptions
 * @param {ManifestDecision | undefined} manifestDecision
 * @param {ArtifactServices} artifactServices
 * @param {unknown[]} leftoverFailures
 * @param {ApplyRollback} rollback
 * @returns {Promise<ApplyResult>}
 */
async function applyRecipeHere(
  recipeInput,
  recordsTestRunner,
  applyOptions,
  manifestDecision,
  artifactServices,
  leftoverFailures,
  rollback,
) {
  // ADR-0024, Decision 3: an interrupted artifact transaction is rolled back here, for every
  // recipe, before every refusal below, before the state is read, because the rollback restores
  // the state, and before the plan check, because it restores the lock the plan records. A dry run
  // still refuses a pending transaction instead, when it prepares the artifact sources.
  if (!applyOptions.dryRun) {
    rollback.report = await recoverArtifactTransaction();
    // #1434: the rollback can put a symbolic link back at the state file, such as one a cloned
    // repository's journal names as a backup, after planAndApplyRecipe checked it, so the state
    // file is checked again before anything reads or writes it. A link that is already there is
    // refused by the first check, in a dry run and a real run alike; this one matters only when
    // the rollback put a link back, and it alone would also refuse an existing link in a real run.
    await refuseStateLink();
  }
  const root = await realpath(process.cwd());
  const projectMode = await findProjectMode(root, {
    createsManifest: !(await fileExists("package.json")),
  });
  if (projectMode.mode === "unknown") {
    // A dry run rolls nothing back, and names a pending transaction of this folder in its own words.
    if (applyOptions.dryRun) await recoverArtifactTransaction({ readOnly: true });
    throw unknownModeError(projectMode, {
      again: applyOptions.dryRun
        ? "make the dry run again"
        : applyOptions.command === "update"
          ? "run update again"
          : "apply again",
    });
  }
  const managed = projectMode.mode === "managed";
  const { managedBy } = reportedMode(projectMode, root);
  if (!managed && applyOptions.recipeCopy !== undefined) {
    applyOptions = { ...applyOptions, recipeCopy: undefined, writeConfig: false };
  }
  if (applyOptions.command === "update" && !managed) {
    throw notManagedError("update", {
      recipe: recipeInput,
      config: applyOptions.commandOrigin?.config ?? applyOptions.config ?? CONFIG_FILE,
    });
  }
  if (applyOptions.approvedManaged !== undefined && applyOptions.approvedManaged !== managed) {
    throw new Error(
      `The dry run was made when Calavera ${otherModeProblem(managed, managedBy)}. Calavera stopped before writing anything. Run ${applyOptions.approvalDryRun ?? "the dry run"} again, and review what it shows.`,
    );
  }
  // A recipe that cannot apply in this directory stops before anyone is asked for an input value.
  // These checks read only the selections and the package manager, which inputs do not change.
  const integrations = resolveRecipeIntegrations(recipeInput);
  const detectedPackageJSON = await readPackageJSONIfPresent();
  const packageManager = resolveApplyPackageManager(recipeInput, applyOptions, detectedPackageJSON);
  assertRootOnlyIntegrationsAtRepositoryRoot(integrations, process.cwd(), packageManager);
  assertGitHookArtifactsAtRepositoryRoot(
    gitHookArtifactIds(recipeInput),
    process.cwd(),
    packageManager,
  );
  // The install, the quality script, and the integrations that need Vite+ are planned before
  // anything is written, including package.json, from one detection, so the dry run and the apply
  // that follows it name the same command and write the same script, and a project whose
  // vite-plus cannot be located stops here.
  const vitePlusDetection = await detectVitePlus(process.cwd());
  const preflightTestInspection = await packageTestFindings(
    integrations,
    recipeInput.integrationOptions,
    vitePlusDetection,
    process.cwd(),
    detectedPackageJSON,
    packageManager,
  );
  assertNoPackageTestErrors(preflightTestInspection);
  const interactive = canPrompt(applyOptions);
  // Before the state is read, so that a change right after it still counts as one.
  const recordsRead = await seenRecords(root);
  const previousState = await readStateIfPresent();
  // #890: an interactive run asks which test runner Stryker drives, once, when the choice is new,
  // after the stop above and before the findings that name the runner. It does not ask when the
  // recipe records a runner, or when Calavera already manages stryker.config.json here, because
  // the person chose then; the recipe's runner, Vitest when it records none, stays in force. Any
  // run that cannot prompt keeps the recipe, and so Vitest.
  const choiceIsNew =
    !recordsTestRunner && managedFileStateForPath(previousState, STRYKER_CONFIG_PATH) === undefined;
  const { recipe: recipeWithTestRunner, answered: testRunnerAnswered } =
    await resolveStrykerTestRunner(recipeInput, integrations, {
      ask:
        interactive && choiceIsNew
          ? (applyOptions.askForTestRunner ?? askForTestRunner)
          : undefined,
    });
  const packageTestInspection = testRunnerAnswered
    ? await packageTestFindings(
        integrations,
        recipeWithTestRunner.integrationOptions,
        vitePlusDetection,
        process.cwd(),
        detectedPackageJSON,
        packageManager,
      )
    : preflightTestInspection;
  // ADR-0015, Decision 6: every input a selected artifact declares, and every integration option
  // Calavera suggests a value for (#844), has a value before anything is planned. An interactive
  // run asks; any other run uses the default and reports it.
  const { recipe: recipeWithArtifactInputs, inputs: artifactInputs } = await resolveArtifactInputs(
    recipeWithTestRunner,
    { ask: interactive ? promptForArtifactInput : undefined },
  );
  const { recipe, inputs: integrationInputs } = await resolveIntegrationInputs(
    recipeWithArtifactInputs,
    { ask: interactive ? promptForIntegrationInput : undefined },
  );
  // Owner rulings of 2026-10-31 and 2026-11-08 (#846), stricter than Decision 6: a value nobody
  // chose is shown by the dry run, and apply writes only a value the recipe records or the person
  // typed, so the value cannot change between the approval and the apply.
  const unrecordedArtifactInputs = artifactInputs.filter(({ source }) => source === "default");
  const unrecordedIntegrationInputs = integrationInputs.filter(
    ({ source }) => source === "default",
  );
  if (
    !applyOptions.dryRun &&
    unrecordedArtifactInputs.length + unrecordedIntegrationInputs.length > 0
  ) {
    const kinds = [
      unrecordedArtifactInputs.length > 0 ? "artifact" : undefined,
      unrecordedIntegrationInputs.length > 0 ? "integration" : undefined,
    ].filter(Boolean);
    throw new Error(
      [
        `Calavera stopped before writing anything, because the recipe records no value for these ${kinds.join(" and ")} inputs, and apply only writes a value that was approved:`,
        ...unrecordedArtifactInputs.map(
          ({ artifact, index, name, value }) =>
            `- ${artifact} needs ${name}; the dry run would use ${value}. Record it as ai[${index}].inputs.${name}.`,
        ),
        ...unrecordedIntegrationInputs.map(
          ({ integration, name, path, value }) =>
            `- ${integration} needs ${name}; the dry run would use ${value}. Record it as ${path}.`,
        ),
        "Run the dry run and apply the recipe it returns, which records each value, or run apply in a terminal without --yes or --json, where Calavera asks for each value.",
      ].join("\n"),
    );
  }
  // ADR-0024, Decision 3: the plan is read and checked once the recipe has every input, and before
  // apply writes anything, the package.json that create-here creates included. Only an apply
  // that can use a plan checks it; any other reads it only to delete it at the end.
  // The base skill explains how to work in a managed project, so any other gets the rest of `ai`.
  const aiRecipe = managed ? recipe : withoutBaseSkill(recipe);
  const plan = applyOptions.applyPlan
    ? await readApplyPlanForRecipe(recipe, aiRecipe, { ...applyOptions, managed, managedBy })
    : undefined;
  // Only a project Calavera already applied to can have a config or scripts
  // that are unchanged; on a first apply the whole plan is new. Other commands
  // write the state file too, so its profile, not its existence, shows an
  // earlier apply.
  const previouslyApplied = stateShowsEarlierApply(previousState);
  const force = applyOptions.force === true;
  const commands = applyOptions.overwriteCommands ?? DEFAULT_OVERWRITE_COMMANDS;
  const dependencyList = unique(
    integrations.flatMap((integration) =>
      integrationDependencies(integration, recipe.integrationOptions),
    ),
  );
  const vitePlusQuality = await vitePlusQualitySteps(
    vitePlusDetection,
    process.cwd(),
    detectedPackageJSON,
    packageManager,
  );
  // ADR-0025, Decision 6: the scripts are planned and classified once, from the plan apply writes,
  // and inspection reports that classification. Init writes no
  // script under a name Calavera generates, so the scripts read here are the ones apply writes over.
  // package.json is read again, after the prompts above, so a script the person edited while a
  // prompt waited is classified as it is now.
  //
  // With --force, apply can wait at a question about the person's files, so it writes each shared
  // file only while the file still has the text it had here, before apply read it to plan the
  // write (ADR-0031, Decision 6).
  /** @type {Map<string, string | undefined>} */
  const checkedTexts = new Map();
  if (force) {
    for (const path of [
      "package.json",
      GITIGNORE_PATH,
      VARLOCK_SCHEMA_PATH,
      CODE_RABBIT_CONFIG_PATH,
    ]) {
      checkedTexts.set(path, await textIfPresent(path));
    }
  }
  const { scripts: scriptsToClassify } = await readPackageJSONIfPresent();
  // A value the person typed is recorded in the recipe, so a later apply does not ask again.
  // Only an explicit writeConfig: false skips that.
  const answered =
    testRunnerAnswered ||
    [...artifactInputs, ...integrationInputs].some(({ source }) => source === "prompt");
  const configPath = resolve(applyOptions.config ?? CONFIG_FILE);
  const writesRecipe = Boolean(
    applyOptions.writeConfig || (answered && applyOptions.writeConfig !== false),
  );
  // A recipe that came as an object, as from `apply_recipe`, was not read from the file it replaces,
  // so what the file holds now, before a download or a question, is what the write compares.
  if (writesRecipe && applyOptions.recipeRead?.path !== configPath) {
    applyOptions = {
      ...applyOptions,
      recipeRead: { path: configPath, text: await recipeTextNow(configPath) },
    };
  }
  // A recipe copied from outside the project lands at the default path (#603).
  const writtenRecipe = writesRecipe
    ? configPath
    : applyOptions.recipeCopy
      ? resolve(CONFIG_FILE)
      : undefined;
  const packageScriptPlan = await planPackageScripts({
    recipe,
    integrations,
    packageManager,
    vitePlusQuality,
    vitePlus: delegatesToVitePlus(vitePlusDetection),
    packageScripts: isPlainObject(scriptsToClassify) ? scriptsToClassify : {},
    previousState,
    force,
    completed: !applyOptions.dryRun,
    forceDryRun:
      managed || (await keepsRecipeForCommand(recipe, applyOptions, writtenRecipe))
        ? forceDryRunFor(
            recipe,
            // Before a not-managed apply, the command reads the recipe that is there now.
            managed || !applyOptions.dryRun
              ? applyOptions
              : { ...applyOptions, writeConfig: undefined },
            writtenRecipe,
          )
        : undefined,
  });
  // Planned under --no-install too, so the summary can give the command to run later (#1022).
  const installPlan =
    dependencyList.length > 0
      ? await planDevDependencyInstall(
          packageManager,
          vitePlusDetection,
          dependencyList,
          process.cwd(),
          {
            explicitPackageManager: applyOptions.packageManager !== undefined,
            allowBuilds: integrations.flatMap((integration) => integration.allowBuilds ?? []),
          },
        )
      : undefined;

  // A real apply skips the install under --no-install, so it neither runs nor reports the plan.
  const skipsInstall = applyOptions.noInstall && !applyOptions.dryRun;
  const runPlan = skipsInstall ? undefined : installPlan;

  if (runPlan?.problem && !applyOptions.dryRun) {
    throw runPlan.problem;
  }

  // #669 and ADR-0015, Decision 5: the text of every file Calavera generates comes from the
  // project's formatter, before anything is written, so the dry run shows the bytes apply writes
  // and the project's own vp check accepts them. The formatter loads only when a file needs it.
  // When apply also writes Calavera's .editorconfig, formatting stops if that file would change the
  // settings the formatter uses, because the formatter can only read the settings on disk.
  // Under create-here the formatter follows the parent's verdict, as the install and the quality
  // script do (#961), so the parent's vp check accepts the files apply writes.
  const loadFormatter = managedFileFormatterLoader(process.cwd(), vitePlusDetection, integrations);
  const managedFilePlans = await formatManagedFilePlans(
    plannedManagedFiles(integrations, recipe.integrationOptions),
    loadFormatter,
  );
  // #838: the state apply writes last is formatted too, so a project whose formatter cannot load
  // stops here, with nothing written, even when no other file needs the formatter.
  await loadFormatter();
  // ADR-0016: the integrations' .gitignore blocks, and the block that keeps the artifact cache out
  // of Git (#841), are planned before anything is written, so an edited block stops the dry run and
  // apply alike. The person's lines are never rewritten.
  const originalGitignore = await textIfPresent(GITIGNORE_PATH);
  const gitignorePlan = planGitignoreBlocks({
    contents: originalGitignore,
    declared: [
      ...declaredIgnoreLines(integrations, "gitignore"),
      ...(await artifactCacheIgnoreLines(aiRecipe)),
    ],
    records: previousState.gitignoreBlocks,
  });
  const ignoreChanges = [
    ...gitignorePlan.changes,
    ...(managedFilePlans.some(({ path }) => path === HTML_VALIDATE_IGNORE_PATH)
      ? planHtmlValidateIgnoreChanges(
          integrations,
          (await fileExists(HTML_VALIDATE_IGNORE_PATH))
            ? await readFile(HTML_VALIDATE_IGNORE_PATH, "utf8")
            : undefined,
        )
      : []),
  ];
  // #1566: after `apply --tool`, a recorded value changes only its own member of the recipe's text,
  // so the person's layout stays; otherwise apply writes the whole recipe in its own format.
  const configText = writesRecipe
    ? applyOptions.recipeEdit !== undefined
      ? withRecordedValues(applyOptions.recipeEdit.text, recipe)
      : await formatGeneratedText(
          relative(process.cwd(), configPath),
          `${JSON.stringify(recipe, null, 2)}\n`,
          loadFormatter,
        )
    : undefined;
  const configUnchanged =
    configText !== undefined &&
    previouslyApplied &&
    (await fileExists(configPath)) &&
    (await readFile(configPath, "utf8")) === configText;
  // #1208: a link at the recipe path, or a missing folder, stops apply here, in the dry run as
  // well, before package.json or anything else is written.
  if (configText !== undefined && !configUnchanged) {
    await assertRecipeWriteTarget(configPath, process.cwd());
  }
  // #1566: the recipe `apply --tool` adds ids to is checked the same way.
  if (configText === undefined && applyOptions.recipeEdit !== undefined) {
    await assertRecipeWriteTarget(applyOptions.recipeEdit.path, process.cwd());
  }

  // #1085: the package manager's init command writes package.json in its own key order, so a
  // package.json apply creates is written through the formatter as well, and so is one an earlier
  // apply created and did not finish, while the file still has the text that apply wrote, which
  // the state records as a hash. A package.json the person had, or put in place, keeps its key
  // order, because the dry run does not show that file's text.
  const createsPackageJSON = !(await fileExists("package.json"));

  // ADR-0031, Decision 6: what apply would replace, compared with what was approved, before apply
  // writes anything. `written` names what this run has written when a later check stops it.
  /** @type {Change[]} */
  const changes = [];
  /** @type {Set<string>} */
  const writtenArtifacts = new Set();
  const footprint = managed
    ? undefined
    : await projectFootprint({ applyOptions, previousState, recordsRead, loadFormatter });
  if (!managed && writesRecipe) await assertRecipeTarget(configPath);
  /** @param {string} text */
  const writeState = async (text) => {
    await footprint?.checkRecords();
    await replaceText(STATE_FILE, text);
    footprint?.wrote(STATE_FILE, text);
  };
  /**
   * Records the hash of the `package.json` text apply just wrote for a file it created (#1085).
   *
   * @param {CalaveraState} state @param {string} text
   */
  const recordCreatedPackageJSON = async (state, text) =>
    writeState(await formatStateText(withCreatedPackageJSON(state, text), managed, loadFormatter));
  const { approvedOverwrites, approvedRemovals } = plan?.approvedOverwrites ? plan : applyOptions;
  const askAboutLosses = applyOptions.confirmOverwrites ?? confirmOverwrites;
  const gate = createOverwriteGate({
    approved:
      approvedOverwrites === undefined && approvedRemovals === undefined
        ? undefined
        : [...(approvedOverwrites ?? []), ...(approvedRemovals ?? [])],
    commands,
    force,
    assumeYes: applyOptions.assumeYes,
    needsDryRun: applyOptions.overwritesNeedDryRun === true,
    ask: interactive
      ? (overwrites) => askAboutLosses(overwrites, listedRemovals(footprint?.items() ?? []))
      : undefined,
    written: () => [
      ...(footprint?.isModeRecorded() ? [STATE_FILE] : []),
      ...(rollback.createdPackageJSON ? ["package.json"] : []),
      ...writtenArtifacts,
      ...changes
        .filter(({ type, path }) => type !== "unchanged" && path !== "package.json")
        .map(({ path }) => path),
    ],
  });
  const unlockedIds = new Set(
    normalizePackageSelections(aiRecipe.ai).length > 0 ? await unlockedSelectionIds(aiRecipe) : [],
  );
  /**
   * @param {import("./overwrites.js").AiOverwritePolicy["visit"]} visit
   * @returns {import("./overwrites.js").AiOverwritePolicy}
   */
  const aiOverwrites = (visit) => ({
    force,
    commands,
    replacesLink: (id) => unlockedIds.has(id),
    visit,
  });
  /** @type {import("./overwrites.js").Overwrite[]} */
  let overwrites = [];
  /**
   * Every item apply would replace, as it is now.
   *
   * @param {Map<string, string>} [sources] The sources of the selected artifacts, when it has any.
   */
  const listOverwrites = async (sources) => {
    for (const path of checkedTexts.keys()) await assertUnchanged(path);
    /** @type {import("./overwrites.js").Overwrite[]} */
    const found = [];
    for (const filePlan of managedFilePlans) {
      const overwrite = await managedFileOverwrite(filePlan, previousState, { force, commands });
      if (overwrite) found.push(overwrite);
    }
    if (sources) {
      await buildAiApplyResult(
        aiRecipe,
        {
          dryRun: true,
          overwrites: aiOverwrites((_path, overwrite) => {
            if (overwrite) found.push(overwrite);
          }),
        },
        previousState,
        sources,
      );
    }
    const { overwritten } = packageScriptPlan.classification;
    if (overwritten.length > 0) await refuseOverwriteOutsideProject("package.json");
    found.push(...overwritten.map(scriptOverwrite));
    overwrites = found;
    return found;
  };
  /**
   * Everything the person has to approve: what apply would replace, and what it would remove at its
   * end. The removals come last, so nobody is asked about one in a run that stops anyway.
   *
   * @param {Map<string, string>} [sources]
   */
  const listLosses = async (sources) => [
    ...(await listOverwrites(sources)),
    ...(footprint?.listRemovals() ?? []),
  ];
  // An edit to a shared file after apply read it is kept, whichever part of the file it changes,
  // because apply writes the whole file.
  /** @param {string} path */
  const assertUnchanged = async (path) => {
    if (checkedTexts.has(path) && (await textIfPresent(path)) !== checkedTexts.get(path)) {
      throw gate.changedSinceCheck(path);
    }
  };
  if (!applyOptions.dryRun && createsPackageJSON) {
    // Creating package.json is a write, so the comparison comes before it. An artifact's own text
    // is needed only when something is already at one of its outputs.
    const outputs = resolveAiArtifacts(aiRecipe).flatMap(aiArtifactOutputPaths);
    const occupied = (await Promise.all(outputs.map((path) => fileExists(path)))).includes(true);
    if (occupied) {
      const preview = await prepareArtifactSources(
        aiRecipe,
        true,
        { ...artifactServices, loadFormatter },
        undefined,
        {
          managed,
          entries: plan?.approved ?? applyOptions.approvedArtifacts,
          copies: approvedCopyHashes(plan?.approvedCopies ?? applyOptions.approvedPackageCopies),
          dryRunCommand: applyOptions.approvalDryRun,
          overwrites: aiOverwrites(() => {}),
        },
      );
      try {
        await gate.settle(() => listLosses(preview.sources));
      } catch (error) {
        throw await errorAfterCleanups(error, [preview.dispose]);
      }
      leftoverFailures.push(...(await cleanupFailures([preview.dispose])));
    } else {
      await gate.settle(() => listLosses());
    }
  }
  // The bytes of package.json on disk once this run's init and first format are done, so the dry
  // run reports the file as unchanged only when apply writes nothing.
  /** @type {string | undefined} */
  let packageJSONTextOnDisk = createsPackageJSON
    ? undefined
    : await readFile("package.json", "utf8");
  const formatsPackageJSON =
    createsPackageJSON ||
    (previousState.createdPackageJSON !== undefined &&
      textHash(/** @type {string} */ (packageJSONTextOnDisk)) ===
        previousState.createdPackageJSON.hash);
  const packageJSON = await ensurePackageJSON(
    packageManager,
    applyOptions.dryRun,
    // Choosing create-here is the approval to create package.json (#430).
    applyOptions.assumeYes || manifestDecision?.choice === "create-here",
    applyOptions.json,
    async () => footprint?.recordMode(),
  );
  // A check later in this run can stop apply, and the next run then finds a package.json that
  // already exists. So the state records the text init wrote as soon as init has written it, which
  // covers a format that fails, and then the formatted text.
  if (createsPackageJSON && !applyOptions.dryRun) {
    // A refusal after a rollback names this write too (ADR-0024, Decision 3).
    rollback.createdPackageJSON = true;
    await mkdir(".calavera", { recursive: true });
    await recordCreatedPackageJSON(previousState, await readFile("package.json", "utf8"));
    const formatted = await formatGeneratedText(
      "package.json",
      `${JSON.stringify(packageJSON)}\n`,
      loadFormatter,
    );
    await writeFile("package.json", formatted);
    await recordCreatedPackageJSON(previousState, formatted);
    packageJSONTextOnDisk = formatted;
    // The package manager's init command can write other files too, such as a .gitignore.
    for (const path of checkedTexts.keys()) checkedTexts.set(path, await textIfPresent(path));
  }
  const pinRemedyConfig =
    applyOptions.commandOrigin?.config ?? resolve(applyOptions.config ?? CONFIG_FILE);
  const projectInspection = await inspectProject(recipe, {
    projectMode,
    // An item that Calavera cannot read stays.
    removedPaths: (footprint?.items() ?? [])
      .filter(({ unreadable }) => unreadable === undefined)
      .map(({ path }) => path),
    force,
    completed: !applyOptions.dryRun,
    managedFilePlans,
    packageTestFindings: packageTestInspection,
    packageScriptPlan,
    mcpPinRemedy: {
      directory: applyOptions.commandOrigin?.directory ?? process.cwd(),
      config: pinRemedyConfig,
      // As in forceDryRunFor, the command of a completed apply, or of a dry run that writes
      // the recipe on the apply it approves, runs after that apply.
      recipeWritten:
        (!applyOptions.dryRun || applyOptions.writeConfig === true) &&
        writtenRecipe === pinRemedyConfig,
      // Before an apply-at-ancestor, --init in the ancestor would make it a managed project, where
      // apply-at-ancestor stops.
      byHand:
        applyOptions.dryRun === true &&
        applyOptions.commandOrigin?.manifestChoice === "apply-at-ancestor",
    },
  });
  // A managed file apply refuses stops it before any artifact is resolved.
  await listOverwrites();
  const { scriptPlan, renames, classification } = packageScriptPlan;
  const { omittedScripts, omittedQualitySteps, earlierQualityValues } = scriptPlan;
  // ADR-0025: the scripts apply writes, which leaves out each script it keeps as the person's.
  const scripts = classification.written;
  const removedDefaultTestScript = removeDefaultTestScript(packageJSON);
  // #230: when the plan omits a requested quality, a value the state records that apply wrote
  // is Calavera's, whatever recipe it was written for, so apply removes it. Only a state file
  // without the record, from an earlier release, leaves a value that matches what such a
  // release wrote for this recipe unproven; the dry run names that match.
  const qualityOmitted = omittedScripts.some(({ script }) => script === "quality");
  const previousScriptRecords = packageScriptRecords(previousState);
  const removedQualityScript = removeStaleQualityScript(
    packageJSON,
    qualityOmitted &&
      recordShowsCalaveraWroteQuality(previousScriptRecords, packageJSON.scripts?.quality),
    omittedScripts,
    // ADR-0025, Decision 3: the #230 note, for a state file with neither record.
    previouslyApplied &&
      previousState.packageScripts === undefined &&
      previousState.qualityScript === undefined
      ? earlierQualityValues
      : [],
  );
  const usesVarlock = integrations.some(({ id }) => id === "varlock");
  const varlockFilePlans = usesVarlock
    ? await planVarlockProjectFiles(gitignorePlan.contents ?? "")
    : [];
  // When Varlock merges its lines, its .gitignore text already holds the blocks, so one change
  // reports and writes both.
  const varlockWritesGitignore = varlockFilePlans.some(({ path }) => path === GITIGNORE_PATH);

  // ADR-0015, Decision 5: the wiring of every selected skill is planned before anything is
  // written. Wiring that rewrites a JSON file uses the same formatter as the managed files.
  /** @param {Map<string, string>} sources @param {string} [stopped] */
  const planWiring = (sources, stopped) =>
    planArtifactWiring({
      managed,
      stopped,
      recipe: aiRecipe,
      artifacts: resolveAiArtifacts(aiRecipe, sources)
        .filter(({ type }) => type === "skill")
        .map(({ id, index, path, sourcePath }) => ({
          id,
          index,
          skillDirectory: path,
          payloadDirectory: sourcePath,
        })),
      previousRecords: previousState.aiWiring,
      skillDirectoryFor: (id) => installedSkillDirectory(id, previousState.aiArtifacts),
      loadFormatter,
    });

  // Before an auto-install commits, check every selected artifact and its wiring against the
  // project, so a conflict stops apply before the install changes anything.
  const artifactPlan = await prepareArtifactSources(
    aiRecipe,
    applyOptions.dryRun,
    { ...artifactServices, loadFormatter },
    async (sources) => {
      await planWiring(sources);
      await gate.settle(() => listLosses(sources));
      // Again, because an edit made while the question waited can conflict with the wiring.
      await planWiring(sources);
      await footprint?.recordMode();
    },
    {
      managed,
      checkRecords: footprint?.checkRecords,
      entries: plan?.approved ?? applyOptions.approvedArtifacts,
      // ADR-0029, Decision 6: the copies the approving dry run computed, from the plan or, for
      // init --apply, from its dry run in memory.
      copies: approvedCopyHashes(plan?.approvedCopies ?? applyOptions.approvedPackageCopies),
      dryRunCommand: applyOptions.approvalDryRun,
      afterCommit: plan?.consume,
      wrote: footprint?.wrote,
      overwrites: aiOverwrites(() => {}),
    },
  );
  // Before an install commits, its preflight above settles the overwrites. Any other run settles
  // them here, before its first write.
  const installs = !applyOptions.dryRun && artifactPlan.installed.length > 0;
  try {
    if (applyOptions.dryRun) await listLosses(artifactPlan.sources);
    else if (!installs) await gate.settle(() => listLosses(artifactPlan.sources));
  } catch (error) {
    throw await errorAfterCleanups(error, [artifactPlan.dispose]);
  }
  projectInspection.findings.push(
    ...overwrites
      .filter(({ kind }) => kind === "ai-artifact")
      .map((overwrite) => overwriteFinding(overwrite, !applyOptions.dryRun)),
  );
  if (installs) {
    const installed = resolveAiArtifacts(aiRecipe)
      .filter(({ id }) => unlockedIds.has(id))
      .flatMap(aiArtifactOutputPaths);
    gate.replaced(installed);
    for (const { path, type } of artifactPlan.changes) {
      if (type !== "unchanged") writtenArtifacts.add(path);
    }
    writtenArtifacts.add(LOCK_PATH).add(STATE_FILE);
  }
  // Planned again from the sources apply installs from, and still before any skill is written.
  const wiringPlan = await planWiring(
    artifactPlan.sources,
    installs ? "after installing the artifacts" : undefined,
  ).catch(async (error) => {
    throw await errorAfterCleanups(error, [artifactPlan.dispose]);
  });
  const changedWiring = wiringPlan.files.filter(({ type }) => type !== "unchanged");
  if (force) {
    for (const { path, original } of changedWiring) checkedTexts.set(path, original);
  }
  // #1408: an auto-install that committed has already written .coderabbit.yaml and the state with
  // its record of the filters it added, so apply plans the file from that record. The state read
  // before the install lacks it, and apply would write that state over the install's record.
  const aiPreviousState =
    !applyOptions.dryRun && artifactPlan.installed.length > 0
      ? withCodeRabbitFilters(
          previousState,
          (
            await readStateIfPresent().catch(async (error) => {
              throw await errorAfterCleanups(error, [artifactPlan.dispose]);
            })
          ).codeRabbitFilters ?? { added: [], removed: [] },
        )
      : previousState;
  // #838: the AI result is planned without writing, so the state, which records it, is formatted
  // before any artifact output is copied. The outputs are copied after that, below.
  const aiResult = await buildAiApplyResult(
    aiRecipe,
    { dryRun: true, overwrites: aiOverwrites(() => {}) },
    aiPreviousState,
    artifactPlan.sources,
  ).catch(async (error) => {
    throw await errorAfterCleanups(error, [artifactPlan.dispose]);
  });
  // ADR-0026, Decision 7: the base skill a recipe does not select stays with its record, as every
  // unselected artifact's record does (#829), and apply says so.
  const baseSkillNotes = managed
    ? await keptBaseSkillNotes(recipe, previousState)
    : aiRecipe === recipe
      ? []
      : [SKIPPED_BASE_SKILL_NOTE];
  // #1034: an old `.calavera/.staging/<id>` folder is removed only when it matches the package the
  // lock records; every other entry there is reported. Planned in the dry run too, so the dry run
  // lists what apply removes. In a real run, prepareArtifactSources above has already committed
  // the auto-install and written its entries to the lock, which the dry run has not, so the plan
  // leaves out the ids the run installs: both decide against the lock as it was before the run.
  // Planned before apply writes any project file or artifact output, and it never stops apply: a
  // folder it cannot read is reported and kept. A dry run that cannot copy the artifact cache to
  // compare a folder stops, because it cannot tell what apply would do (#1336).
  // In a project that is not managed, the whole folder goes with the footprint (ADR-0035, Decision 5).
  /** @type {Awaited<ReturnType<typeof planStagingLeftovers>>} */
  const stagingPlan = managed
    ? await planStagingLeftovers({
        dryRun: applyOptions.dryRun,
        services: artifactServices,
        installedIds: new Set(artifactPlan.installed.map(({ id }) => id)),
      }).catch(async (error) => {
        throw await errorAfterCleanups(error, [artifactPlan.dispose]);
      })
    : { items: [], expected: new Map(), cleanupFailures: [] };
  // A temporary folder the plan could not remove is reported with the others (#1033).
  leftoverFailures.push(...stagingPlan.cleanupFailures);
  let stagingLeftovers = stagingPlan.items;
  // ADR-0030, Decision 9: a plan an earlier release left is never read, only deleted, and the dry
  // run lists what apply deletes.
  let oldPlans = {
    removed: await oldPlanPaths(),
    leftovers: /** @type {TemporaryFolderLeftover[]} */ ([]),
  };
  // #838: the state is formatted after the last planning step and before apply writes any project
  // file or artifact output. Two writes come earlier: the auto-install transaction, which formats
  // and commits its own records atomically, and, when init has just created package.json, the
  // state record of that file (#1085). The state is formatted in the dry run as well, so the
  // dry run stops where apply would and a formatter that fails leaves the project unchanged. A
  // managed file's record is its path and the hash of the text apply writes, as writeManagedFile
  // writes it below. The quality script is final here, because no script rename targets it.
  // planPackageScripts planned the ADR-0013 renames.
  const renamedScripts = renames.renamed;
  // The values apply writes, against the scripts as they are now. A renamed
  // script is compared with the value under its old name.
  const renamedFrom = new Map(renamedScripts.map(({ from, to }) => [to, from]));
  /** @type {ScriptChange[]} */
  const scriptChanges = [];
  for (const [script, value] of Object.entries(scripts)) {
    const from = renamedFrom.get(script);
    if (from !== undefined) {
      scriptChanges.push({
        script,
        value,
        previous: packageJSON.scripts?.[from],
        renamedFrom: from,
      });
    } else if (!Object.hasOwn(packageJSON.scripts ?? {}, script)) {
      scriptChanges.push({ script, value });
    } else if (packageJSON.scripts?.[script] !== value) {
      scriptChanges.push({ script, value, previous: packageJSON.scripts?.[script] });
    }
  }
  if (renamedScripts.length > 0) {
    // The renamed script keeps the position the old name had.
    const newNames = new Map(renamedScripts.map(({ from, to }) => [from, to]));
    packageJSON.scripts = Object.fromEntries(
      Object.entries(packageJSON.scripts ?? {}).map(([name, value]) => {
        const newName = newNames.get(name);
        // A rename writes only Calavera's value under the new name, never the old name's value, so
        // a name apply does not write keeps what it holds (ADR-0025, C8).
        return newName !== undefined && Object.hasOwn(scripts, newName)
          ? [newName, scripts[newName]]
          : [name, value];
      }),
    );
  }
  const packageJSONUnchanged =
    previouslyApplied &&
    !removedDefaultTestScript &&
    removedQualityScript === undefined &&
    renamedScripts.length === 0 &&
    Object.entries(scripts).every(([name, script]) => packageJSON.scripts?.[name] === script);
  packageJSON.scripts = {
    ...packageJSON.scripts,
    ...scripts,
  };
  /** @type {CalaveraState} */
  let nextState;
  let stateText;
  /** @type {string} */
  let finalStateText;
  /** @type {string | undefined} */
  let createdPackageJSONText;
  // C8: what the dry run says about formatting an existing package.json, when apply changes more
  // than its scripts (#1085).
  /** @type {string | undefined} */
  let packageJSONFormatting;
  /** @type {string | undefined} */
  let formattedPackageJSONText;
  try {
    // #1085: formatted again with the scripts apply adds, because an init that writes no scripts
    // key leaves apply to add it last, where Oxfmt would not keep it. Formatted with the state,
    // before apply writes anything below, and inside this block, so a format that fails still
    // disposes of the artifact sources.
    // The dry run formats an existing package.json too, so the approval boundary can say what
    // apply changes. A dry run of create-here has no package.json text to format yet.
    formattedPackageJSONText =
      formatsPackageJSON && !(applyOptions.dryRun && createsPackageJSON)
        ? await formatGeneratedText(
            "package.json",
            `${JSON.stringify(packageJSON)}\n`,
            loadFormatter,
          )
        : undefined;
    createdPackageJSONText = applyOptions.dryRun ? undefined : formattedPackageJSONText;
    packageJSONFormatting =
      formattedPackageJSONText === undefined || createsPackageJSON
        ? undefined
        : await describePackageJSONFormatting(
            packageJSON,
            formattedPackageJSONText,
            /** @type {string} */ (packageJSONTextOnDisk),
            packageJSONUnchanged,
            applyOptions.dryRun,
            loadFormatter,
          );
    nextState = withCodeRabbitFilters(
      mergeRecipeIntoState(
        previousState,
        recipe.profile,
        integrations.map((integration) => integration.id),
        managedFilePlans.map(({ path, contents }) => ({ path, hash: textHash(contents) })),
        aiResult.artifacts,
        wiringPlan.records,
        gitignorePlan.records,
        nextPackageScriptRecords(
          previousScriptRecords,
          classification.records,
          packageJSON.scripts ?? {},
        ),
      ),
      // #1408: the filters apply added to .coderabbit.yaml, recorded where apply plans the file.
      aiResult.codeRabbitFilters,
    );
    // ADR-0029, Decision 5: what the next apply compares the copies with, in a Vite+ project. The
    // fingerprint describes the formatter's inputs as this apply leaves them: apply writes each
    // managed file's planned text or stops before writing, so a planned .editorconfig counts in
    // place of the file on disk, which apply has not written yet (#1572).
    const plannedEditorConfig = managedFilePlans.find(
      ({ path }) => path === ".editorconfig",
    )?.contents;
    const formatterInputs =
      plannedEditorConfig === undefined || artifactPlan.copies.formatterInputs === undefined
        ? artifactPlan.copies.formatterInputs
        : await (await loadFormatter()).copies?.inputs({ editorConfig: plannedEditorConfig });
    nextState = withPackageCopies(
      nextState,
      formatterInputs === undefined
        ? undefined
        : { formatterInputs, copies: artifactPlan.copies.records },
    );
    stateText = await formatStateText(
      withCreatedPackageJSON(nextState, undefined),
      managed,
      loadFormatter,
    );
    // #1085: the install that follows can change package.json, so the record that Calavera
    // created it stays, with the hash of the text apply writes, until the install has finished
    // and apply has formatted the file again. An apply that skips the install keeps it for the
    // apply that runs the install. Any other apply drops it, including one that finds a
    // package.json whose text is no longer Calavera's.
    finalStateText =
      createdPackageJSONText !== undefined && installPlan?.spawn !== undefined
        ? await formatStateText(
            withCreatedPackageJSON(nextState, createdPackageJSONText),
            managed,
            loadFormatter,
          )
        : stateText;
    if (!applyOptions.dryRun) {
      // #988: a locked package that is missing from .calavera/packages/ was rebuilt outside the
      // project during planning, and is copied into place only now, after the last planning step,
      // as the first write apply makes after the auto-install.
      await footprint?.recordMode();
      leftoverFailures.push(...(await artifactPlan.restore(footprint)));
      for (const { path } of artifactPlan.copies.writes) writtenArtifacts.add(path);
      const { codeRabbitWrite } = await buildAiApplyResult(
        aiRecipe,
        {
          dryRun: false,
          overwrites: {
            ...aiOverwrites((path, overwrite) => gate.verify("ai-artifact", path, overwrite)),
            written: (paths) => paths.forEach((path) => writtenArtifacts.add(path)),
            beforeSharedWrite: assertUnchanged,
          },
        },
        aiPreviousState,
        artifactPlan.sources,
      );
      if (codeRabbitWrite !== undefined) {
        const { text, original } = codeRabbitWrite;
        footprint?.wrote(CODE_RABBIT_CONFIG_PATH, text, original);
      }
    }
  } catch (error) {
    // #988: a failed cleanup is reported with the failure that stopped apply, not in its place.
    throw await errorAfterCleanups(error, [artifactPlan.dispose]);
  }
  // #1033 (owner decision of 2026-11-18): the AI outputs may already be written here, so a temporary
  // folder apply cannot remove is reported, not an error, and apply goes on to write the config,
  // the scripts, and the state.
  leftoverFailures.push(...(await cleanupFailures([artifactPlan.dispose])));
  const leftoverFolders = temporaryFolderLeftovers(leftoverFailures);
  // A dry run plans the auto-installed outputs in both results; apply writes them during the
  // install, so only the install reports them.
  const autoInstalledPaths = new Set(artifactPlan.changes.map(({ path }) => path));
  const aiChanges = [
    ...artifactPlan.changes,
    ...aiResult.changes.filter(({ path }) => !autoInstalledPaths.has(path)),
    ...wiringPlan.files.map(({ path, type }) => ({
      type,
      path,
      action: type === "write" ? /** @type {const} */ ("write") : /** @type {const} */ ("update"),
      ownership: /** @type {const} */ ("project"),
    })),
  ];
  // Decided from the planned AI changes, before the state, package.json, and managed files are
  // written. In a real apply the auto-install and the AI outputs are already written by now, so a
  // locked artifact this cannot match to a selection fails loudly rather than being misreported.
  const autoInstalledArtifacts = withMatchingFiles(artifactPlan.installed, aiRecipe, aiChanges);
  const wiringWarnings = await artifactWiringWarnings({
    recipe: aiRecipe,
    vitePlusStatus: vitePlusDetection.status,
  });

  // #603: a value the person typed is recorded in the project's recipe, so configText, when set,
  // is written instead of the copied bytes, and the change is a write, not a copy.
  if (configText === undefined && applyOptions.recipeCopy !== undefined) {
    const { source, bytes, unchanged } = applyOptions.recipeCopy;
    changes.push({
      type: unchanged ? "unchanged" : "write",
      path: CONFIG_FILE,
      action: "write",
      ownership: "project",
      from: source,
    });
    if (!applyOptions.dryRun && !unchanged) {
      // planRecipeCopy found no file here, so an exclusive create fails, instead of following it,
      // if a file or link appeared since.
      await writeFile(CONFIG_FILE, bytes, { flag: "wx" });
      await footprint?.wroteRecipe(CONFIG_FILE, bytes.toString("utf8"));
    }
  }

  // #1566: the ids `apply --tool` adds go into the recipe's own text. When configText is set, it
  // already holds them, along with the values the person typed.
  if (configText === undefined && applyOptions.recipeEdit !== undefined) {
    const { path, text, added } = applyOptions.recipeEdit;
    changes.push({
      type: "update",
      path: relative(process.cwd(), path),
      action: "update",
      ownership: "project",
      addedIntegrations: added,
    });
    if (!applyOptions.dryRun) {
      await assertRecipeUnchangedSinceRead(path, applyOptions);
      const original = await textIfPresent(path);
      await writeFile(path, text);
      await footprint?.wroteRecipe(path, text, original);
    }
  }

  if (configText !== undefined) {
    changes.push({
      path: relative(process.cwd(), configPath),
      ownership: "project",
      // #1566: the ids `apply --tool` added are part of this write.
      ...(applyOptions.recipeEdit === undefined
        ? { type: configUnchanged ? "unchanged" : "write", action: "write" }
        : { type: "update", action: "update", addedIntegrations: applyOptions.recipeEdit.added }),
    });
    if (!applyOptions.dryRun && !configUnchanged) {
      await assertRecipeUnchangedSinceRead(configPath, applyOptions);
      const original = await textIfPresent(configPath);
      await writeFile(configPath, configText);
      await footprint?.wroteRecipe(configPath, configText, original);
    }
  }

  // A package.json apply formats is unchanged only when the formatted text is the file's bytes.
  const packageJSONWrites =
    formattedPackageJSONText !== undefined && packageJSONTextOnDisk !== undefined
      ? formattedPackageJSONText !== packageJSONTextOnDisk
      : !packageJSONUnchanged;
  changes.push({
    type: packageJSONWrites ? "update" : "unchanged",
    path: "package.json",
    action: "update",
    ownership: "project",
    scripts: Object.keys(scripts),
    omittedScripts,
    removedDefaultTestScript,
    ...(removedQualityScript !== undefined ? { removedQualityScript } : {}),
    ...(renamedScripts.length > 0 ? { renamedScripts } : {}),
    ...(omittedQualitySteps.length > 0 ? { omittedQualitySteps } : {}),
    ...(packageJSONFormatting === undefined ? {} : { formatting: packageJSONFormatting }),
  });

  // managedFileDeclarations in project-inspection.js sets which managed files apply writes, in order.
  for (const plan of managedFilePlans) {
    await writeManagedFile(
      plan.path,
      plan.contents,
      applyOptions.dryRun,
      changes,
      previousState,
      async () =>
        gate.verify(
          "managed-file",
          plan.path,
          await managedFileOverwrite(plan, previousState, { force, commands }),
        ),
    );
  }

  if (gitignorePlan.type !== undefined && !varlockWritesGitignore) {
    const writesGitignore = !applyOptions.dryRun && gitignorePlan.type !== "unchanged";
    // Before the change is recorded, so a stop does not name a file it kept as written.
    if (writesGitignore) await assertUnchanged(GITIGNORE_PATH);
    changes.push({
      type: gitignorePlan.type,
      path: GITIGNORE_PATH,
      action: "merge",
      ownership: "project",
    });
    if (writesGitignore) {
      await writeFile(GITIGNORE_PATH, /** @type {string} */ (gitignorePlan.contents));
      footprint?.wrote(
        GITIGNORE_PATH,
        /** @type {string} */ (gitignorePlan.contents),
        originalGitignore,
      );
    }
  }

  await applyVarlockProjectFiles(varlockFilePlans, applyOptions.dryRun, changes, assertUnchanged);
  for (const { path, contents } of varlockFilePlans) {
    if (path === GITIGNORE_PATH) footprint?.wrote(path, contents, originalGitignore);
  }

  if (!applyOptions.dryRun) {
    // The wiring is written before the state record. If a write fails part way, the next apply
    // still plans correctly: a block or group that already holds what apply would write is
    // unchanged whatever the record says, and the old record still names a block to remove.
    // Writing the record first would instead record text the files never received.
    for (const file of changedWiring) {
      await assertUnchanged(file.path);
      await writeArtifactWiring([file]);
      writtenArtifacts.add(file.path);
      footprint?.wrote(file.path, file.contents);
    }
    if (packageJSONWrites || !packageJSONUnchanged) await assertUnchanged("package.json");
    // #1085: package.json is written right before the state, whose record of a package.json
    // Calavera created holds the hash of this text, so no other write can fail between the two.
    // That file is written when its formatted text differs from its bytes, even when its scripts
    // are unchanged, so it has the recorded text.
    if (createdPackageJSONText !== undefined) {
      if (packageJSONWrites) await writeFile("package.json", createdPackageJSONText);
    } else if (!packageJSONUnchanged) {
      await writeJSON("package.json", packageJSON, false);
    }
    await mkdir(".calavera", { recursive: true });
    await writeState(finalStateText);
    // Independent of every other write: a folder apply cannot remove is reported, not an error.
    if (managed) stagingLeftovers = await removeStagingLeftovers(stagingPlan);
    oldPlans = await removeOldPlanFiles(oldPlans.removed);
  }

  if (runPlan?.spawn && !applyOptions.dryRun) {
    const [command, commandArgs] = runPlan.spawn;
    const { approvals } = runPlan;
    // Only a project that Vite+ manages has a formatter that Calavera runs.
    const approvalRecords =
      approvals.length > 0 && delegatesToVitePlus(vitePlusDetection)
        ? await readApprovalRecords(process.cwd())
        : [];
    /** Formats what the install recorded, lists it as written, and returns what went wrong. */
    const formatApprovals = async () => {
      const results = await formatApprovalRecords(approvalRecords, approvals, (directory) =>
        // The file of a workspace root follows the root's settings, not those of the member.
        directory === process.cwd() ? loadFormatter() : projectFormatterLoader(directory)(),
      );
      for (const { directory, problem } of results) {
        if (problem !== undefined) continue;
        changes.push({
          type: "update",
          path: relative(process.cwd(), join(directory, PNPM_WORKSPACE_FILE)),
          ownership: "project",
        });
      }
      return results.flatMap(approvalRecordFinding);
    };
    const spin = applyOptions.json ? null : spinner();
    spin?.start("Installing development dependencies...");

    try {
      // #1244: Corepack would otherwise pin a package.json above the project. The project's own
      // vp add gets the same environment, so the package manager Vite+ starts receives it too.
      await execa(command, commandArgs, {
        stderr: "inherit",
        env: withCorepackAutoPinOff(process.env),
        extendEnv: false,
      });
    } catch (error) {
      // A spinner left running keeps its timer alive, and the process never exits.
      spin?.error("Could not install development dependencies");
      // pnpm records the approval before it runs the script, and the next apply finds it recorded,
      // so nothing would format the file later.
      const approvalFindings = await formatApprovals();
      // #1085: the install may have changed a package.json Calavera created, so the record takes
      // the file's text now, and the apply that runs the install again formats it.
      const recordProblem =
        createdPackageJSONText === undefined
          ? undefined
          : await readFile("package.json", "utf8")
              .then((text) => recordCreatedPackageJSON(nextState, text))
              .then(
                () => undefined,
                (/** @type {unknown} */ recordError) => recordError,
              );
      const written = unique([
        ...[...changes, ...aiChanges]
          .filter(({ type }) => type !== "unchanged")
          .map(({ path }) => path),
        // Written even when its scripts are unchanged (#1085).
        ...(createdPackageJSONText === undefined ? [] : ["package.json"]),
        STATE_FILE,
      ]);
      throw new Error(
        [
          "Calavera applied the recipe's files, package.json scripts, configuration, and state, but could not install the recipe's development dependencies, so the tools those scripts run are not installed yet.",
          `Already written: ${written.join(", ")}.`,
          `Install command: ${formatCommand(runPlan.spawn)}`,
          describeCommandFailure(error),
          // #1085: an install run by hand changes the text the state records for a package.json
          // Calavera created, so apply would then leave the file unformatted.
          ...(managed
            ? []
            : [
                "Calavera has not removed its own files yet. A new dry run and apply does that, and so does eject once you have run the install command yourself.",
              ]),
          createdPackageJSONText === undefined
            ? `To finish the install, run the install command in ${process.cwd()}.`
            : `To finish the install, run apply again, which installs and formats package.json, or run the install command in ${process.cwd()}.`,
          ...approvalFindings.map(({ message }) => message),
          ...(recordProblem === undefined
            ? []
            : [
                "Calavera also could not record the text of package.json in .calavera/state.json, so the next apply may leave package.json unformatted.",
              ]),
        ].join("\n"),
        {
          cause:
            recordProblem === undefined
              ? error
              : new AggregateError(
                  [error, recordProblem],
                  "The install failed, and recording package.json in .calavera/state.json failed too.",
                ),
        },
      );
    }

    spin?.stop("Dependencies installed");

    projectInspection.findings.push(...(await formatApprovals()));

    // #1085: vp add appends devDependencies as the last key of package.json, where Oxfmt would not
    // keep it, so a package.json Calavera created is formatted again, and the record dropped. The
    // record takes the installed text first, as after init, so a format that fails leaves a file
    // the next apply formats.
    if (createdPackageJSONText !== undefined) {
      const installed = await readFile("package.json", "utf8");
      await recordCreatedPackageJSON(nextState, installed);
      let formatted;
      try {
        // Parsed first, because a parser's own error quotes the file's text (#1157).
        parseJSON(installed, "package.json");
        formatted = await formatGeneratedText("package.json", installed, loadFormatter);
      } catch (error) {
        throw new Error(
          "Calavera installed the recipe's development dependencies, but could not format package.json after the install. Fix the cause below, then run apply again, which formats package.json.",
          { cause: error },
        );
      }
      await writeFile("package.json", formatted);
      await writeState(stateText);
    }
  }

  // ADR-0024, Decisions 2 and 4: a dry run writes the plan last, so a result never reports a plan
  // that was not written. An apply whose transaction did not delete the plan deletes it after its
  // last write. Neither runs when apply stopped earlier, which keeps an earlier plan.
  /** @type {PlanReport} */
  const planReport = plan
    ? applyOptions.dryRun
      ? await plan.write(
          autoInstalledArtifacts,
          artifactPlan.copies.writes,
          overwrites,
          plannedRemovals(footprint?.items() ?? []),
          loadFormatter,
        )
      : await plan.finish()
    : {};
  // ADR-0035, Decision 5, step 9: the last thing the run does, once nothing needs the records.
  const cleanup =
    footprint === undefined
      ? {}
      : {
          ...(applyOptions.dryRun
            ? footprint.dryRunReport()
            : await footprint.cleanUp({
                packageCopies: artifactPlan.copies.writes,
                usesCache: normalizePackageSelections(aiRecipe.ai).length > 0,
                dryRunCommand: commands.plainDryRun,
              })),
        };
  /** @type {ApplyResult} */
  const result = {
    command: "apply",
    dryRun: applyOptions.dryRun,
    packageManager,
    dependencies: dependencyList,
    installCommand: runPlan ? formatCommand(runPlan.command) : null,
    installNotes: runPlan
      ? [...runPlan.notes, ...declaredDevDependencyNotes(dependencyList, detectedPackageJSON)]
      : [],
    // installCommand stays null when apply skips the install, so the command to run later has
    // its own field (#1022).
    ...(skipsInstall && installPlan
      ? { laterInstallCommand: formatCommand(installPlan.command) }
      : {}),
    integrations: integrations.map((integration) => integration.id),
    projectInspection,
    vitePlus: vitePlusReport(projectInspection.vitePlus),
    changes: [
      ...changes,
      ...aiChanges,
      ...oldPlans.removed.map((path) => ({
        type: "delete",
        path,
        ownership: /** @type {const} */ ("calavera"),
        reason: OLD_PLAN_REASON,
      })),
    ],
    scriptChanges,
    keptScripts: classification.named,
    overwrites: applyOptions.dryRun ? overwrites : completedOverwrites(overwrites),
    pointers: [
      ...aiResult.pointers,
      // ADR-0026, Decision 7: a note, not a change, so a second dry run still reports no change.
      ...baseSkillNotes,
      ...(usesVarlock ? [VARLOCK_POINTER] : []),
      // The cache sits next to files the project commits, so apply says why it is ignored when it
      // adds the block, and not again on every apply after that.
      ...(managed ? artifactCachePointers(gitignorePlan.changes) : []),
    ],
    autoInstalledArtifacts,
    artifactRegistries: artifactPlan.registries,
    artifactWarnings: artifactPlan.warnings,
    artifactInputs,
    integrationInputs,
    inputWarnings: defaultBranchWarnings(recipe),
    wiringChanges: wiringPlan.changes,
    wiringWarnings,
    ignoreChanges,
    stagingLeftovers,
    packageCopies: artifactPlan.copies.writes,
    uncheckedPackageFiles: artifactPlan.copies.unchecked,
    temporaryFolderLeftovers: [
      ...leftoverFolders,
      ...oldPlans.leftovers,
      ...(planReport.leftovers ?? []),
    ],
    recipe,
    ...(manifestDecision ? { manifestDecision } : {}),
    ...(planReport.planPath === undefined ? {} : { planPath: planReport.planPath }),
    ...(planReport.consumedPlanPath === undefined
      ? {}
      : { consumedPlanPath: planReport.consumedPlanPath }),
    ...(planReport.removedPlanPath === undefined
      ? {}
      : { removedPlanPath: planReport.removedPlanPath }),
    ...(rollback.report ? { rolledBackTransaction: rollback.report } : {}),
    managed,
    ...(managedBy === undefined ? {} : { managedBy }),
    ...cleanup,
  };
  return result;
}

/**
 * @param {{ directory: string, problem?: string }} result
 * @returns {ProjectInspectionFinding[]}
 */
function approvalRecordFinding({ directory, problem }) {
  if (problem === undefined) return [];
  const path = relative(process.cwd(), join(directory, PNPM_WORKSPACE_FILE));
  return [
    {
      severity: "warning",
      kind: "unformatted-build-approval",
      path,
      message: `The install recorded a build approval in ${path}, and Calavera could not format that file, so vp check may report it. Run vp fmt ${PNPM_WORKSPACE_FILE} in ${directory}. The reason: ${problem}`,
    },
  ];
}

/** What apply says about a selected base skill in a project that Calavera does not manage. */
const SKIPPED_BASE_SKILL_NOTE = `Skipped ${BOOTSTRAP_SKILL_ID}: it explains how to work in a project that Calavera manages, and Calavera does not manage this one.`;

/**
 * Calavera's own files in the working directory, for an apply in a project that Calavera does not
 * manage (ADR-0035, Decision 5): what the person approves before the first write, the mode in the
 * state, what the run itself writes, and the cleanup at its end.
 *
 * @param {{ applyOptions: Partial<CliOptions>, previousState: CalaveraState, recordsRead: string[], loadFormatter: () => Promise<import("./utils/project-formatter.js").ProjectFormatter> }} input
 */
async function projectFootprint({ applyOptions, previousState, recordsRead, loadFormatter }) {
  const root = await realpath(process.cwd());
  /** @type {import("./footprint-cleanup.js").FootprintNote[]} */
  let elsewhere = [];
  let modeRecorded = false;
  /** @type {Map<string, import("./footprint-cleanup.js").RunText>} */
  const texts = new Map();

  /** @param {import("./eject.js").CommandWords} words */
  const list = async (words) => {
    const { recipePath, note } = await footprintRecipe(root, applyOptions);
    elsewhere = await footprintElsewhere(root);
    const [plan] = await planEject([root], {
      words,
      sources: {
        mcpLaunchCommands: mcpLaunchCommands(),
        guidanceTexts: () => agentBootstrapTexts(loadFormatter),
        loadFormatter,
      },
      ...(recipePath === undefined ? {} : { recipe: { root, path: recipePath } }),
    });
    if (plan === undefined) throw new Error("planEject returns one plan for each folder");
    return {
      ...plan,
      // This run holds the lock, and releases it after the cleanup. A dry run shows a leftover one.
      items: plan.items.filter(({ path }) => applyOptions.dryRun || path !== TRANSACTION_LOCK_PATH),
      reported: [...plan.reported, ...(note === undefined ? [] : [note])],
    };
  };
  /** @type {import("./artifact-lifecycle.js").WroteText} */
  const wrote = (path, text, original) =>
    recordWrite(texts, listed?.items ?? [], { path, text, original });

  /** Stops the run before it writes over a record that arrived since its first write. */
  const checkRecords = async () => {
    const changed = await reasonRecordsChanged(root, recordsRead, texts);
    if (changed === undefined) return;
    throw new OverwriteStop(
      `Calavera stopped, because ${changed}. What it wrote so far stays, and so do the records. Run ${applyOptions.approvalDryRun ?? "the dry run"} to see what an apply does now, and then apply.`,
    );
  };

  // Made once, before the install stages anything in `.calavera/`. What the person changes afterward
  // is found by the comparison in the cleanup. A stop waits for `listRemovals`, so a run that stops
  // for another reason still says that one.
  /** @type {import("./eject.js").EjectPlan | undefined} */
  let listed;
  /** @type {unknown} */
  let listError;
  try {
    listed = await list(BEFORE_WRITES);
  } catch (error) {
    listError = error;
  }

  return {
    wrote,
    /**
     * The list names the default recipe by its own path, and another one by its real path.
     *
     * @param {string} path @param {string} text
     * @param {string} [original] The text that was there. One that the person did not approve stays.
     */
    wroteRecipe: async (path, text, original) => {
      for (const written of [resolve(root, path), await realpath(path)])
        wrote(relative(root, written).split(sep).join("/"), text, original);
    },
    items: () => listed?.items ?? [],
    isModeRecorded: () => modeRecorded,
    checkRecords,
    /** The removals the person has to approve. Throws when the list could not be made. */
    listRemovals: () => {
      if (listed === undefined) throw listError;
      return plannedRemovals(listed.items);
    },
    /**
     * Writes the mode right before the first write of the run, so that whatever fails afterward, no
     * command takes the project for a managed one.
     */
    recordMode: async () => {
      if (modeRecorded) return checkRecords();
      const notRecorded = (/** @type {unknown} */ error) =>
        new OverwriteStop(
          `Calavera stopped before writing anything, because it could not record in ${STATE_FILE} that it does not manage this project. ${error instanceof Error ? error.message : String(error)} Fix the cause, then run apply again.`,
          { cause: error },
        );
      let text;
      try {
        text = await formatStateText(previousState, false, loadFormatter);
        await mkdir(dirname(STATE_FILE), { recursive: true });
      } catch (error) {
        throw notRecorded(error);
      }
      // The cleanup reads the mode that this writes, so it would not see that the project is managed.
      // The check comes last, because formatting the state takes time.
      const arrived = await reasonRecordsArrived(root, recordsRead);
      if (arrived !== undefined) {
        throw new OverwriteStop(
          `Calavera stopped before writing anything, because ${arrived}. Run ${applyOptions.approvalDryRun ?? "the dry run"} to see what an apply does now, and then apply.`,
        );
      }
      try {
        await replaceText(STATE_FILE, text);
      } catch (error) {
        throw notRecorded(error);
      }
      wrote(STATE_FILE, text);
      modeRecorded = true;
    },
    dryRunReport: () => ({
      removals: listedRemovals(listed?.items ?? []),
      footprintNotes: [...(listed === undefined ? [] : footprintNotes(listed)), ...elsewhere],
    }),
    /** @param {{ packageCopies: PackageCopyWrite[], usesCache: boolean, dryRunCommand: string }} run */
    cleanUp: async ({ packageCopies, usesCache, dryRunCommand }) => {
      const { removals, notes } = await cleanUpFootprint(root, {
        list: () => list(AFTER_INSTALL),
        approved: plannedRemovals(listed?.items ?? []),
        writes: {
          texts,
          packages: new Map(packageCopies.map(({ path, hash }) => [path, hash])),
          cache: usesCache,
        },
        dryRunCommand,
      });
      return {
        // eject finds the default recipe by itself, and any other one only with --config.
        removals: removals.map((item) =>
          item.kind === "recipe" && item.outcome !== "removed" && item.path !== CONFIG_FILE
            ? {
                ...item,
                reason: `${item.reason} To have eject remove it, run ${calaveraCommand(undefined, item.path, ["eject"])}.`,
              }
            : item,
        ),
        footprintNotes: [...notes, ...elsewhere],
      };
    },
  };
}

/**
 * The recipe that `--config` names, when it lies in the project and has another name than the default,
 * which the list of the footprint has anyway. A recipe outside stays the person's (ADR-0035, Decision
 * 5). Under `apply-at-ancestor`, `config` already names the ancestor's own recipe, so the one in the
 * directory where the person ran the command stays too.
 *
 * @param {string} root
 * @param {Partial<CliOptions>} applyOptions
 * @returns {Promise<{ recipePath?: string, note?: import("./footprint-cleanup.js").FootprintNote }>}
 */
async function footprintRecipe(root, { config }) {
  if (config === undefined || !(await isInWorkingDirectory(resolve(root, config)))) {
    return {};
  }
  const { folders } = await findProjectFolders(root);
  try {
    // `eject` checks the name first, before it does anything else.
    assertEjectConfig(config);
    return { recipePath: await checkedRecipePath(root, config, { folders, readRecipe }) };
  } catch (error) {
    if (!(error instanceof RecipePathRefusal)) throw error;
    const reason = `apply does not remove this recipe, because its path ${error.why}. Remove it yourself if nothing else uses it.`;
    const path = resolve(root, config);
    // As the list names it, so that a recipe the person approved is found again.
    const real = join(await realpath(dirname(path)).catch(() => dirname(path)), basename(path));
    return { note: { path: relative(root, real).split(sep).join("/"), reason } };
  }
}

/**
 * Stops a run that would write its recipe over a file that is not a recipe, in a project that Calavera
 * does not manage. The cleanup removes the recipe that the run wrote, so the person's file would be gone,
 * and the list the person approves could not name it, because it is no recipe yet (ADR-0035, Decision 5).
 *
 * @param {string} configPath
 */
async function assertRecipeTarget(configPath) {
  if (configPath === resolve(CONFIG_FILE) || !(await fileExists(configPath))) return;
  const recipe = await readRecipe(configPath).catch(() => undefined);
  if (recipe !== undefined && ["integrations", "ai"].some((key) => Object.hasOwn(recipe, key)))
    return;
  const path = relative(process.cwd(), configPath);
  throw new OverwriteStop(
    `Calavera stopped before writing anything, because apply would write the recipe to ${path}, and then remove it, but ${path} is there and is not a Calavera recipe. Pass another path as config, or writeConfig: false to write no recipe.`,
  );
}

/**
 * Calavera's files in the other folders of the workspace and at the root of the Git repository. Apply
 * works in one folder, so it only names them.
 *
 * @param {string} root
 * @returns {Promise<import("./footprint-cleanup.js").FootprintNote[]>}
 */
async function footprintElsewhere(root) {
  const project = await findProjectFolders(root);
  const elsewhere = await ejectFootprintElsewhere({
    ...project,
    root,
    folders: [root],
    outside: [
      ...project.folders
        .filter((folder) => folder !== root)
        .map((directory) => ({ directory, reason: "it is another folder of this workspace" })),
      ...project.outside,
    ],
  });
  /** @type {import("./footprint-cleanup.js").FootprintNote[]} */
  const notes = [];
  for (const { directory, paths } of elsewhere) {
    // The root of the repository can be a project of its own, whose records must stay.
    if ((await findProjectMode(resolve(root, directory))).mode !== "not-managed") continue;
    const path = folderInSentence(directory);
    notes.push({
      path,
      reason: `Calavera's files are here too: ${paths.join(", ")}. apply removes only those of the folder it runs in, so run eject in ${path} to remove them.`,
    });
  }
  return notes;
}

/**
 * ADR-0024 and ADR-0031: reads the apply plan in the project apply applies to, and, for an apply
 * that can use one, checks it against the run, `recipe`, and the artifact lock, and returns the
 * planned artifacts to install, and the overwrites and removals the person approved. An apply can use
 * a plan when its recipe selects an artifact, it runs with `--force`, or the plan was written with it,
 * and when Calavera does not manage the project, or did not when the plan was written (ADR-0035). The
 * returned functions finish the plan's lifecycle: `consume` runs right after the install's artifact
 * transaction commits, `finish` after apply's last write when no transaction ran it, and `write`,
 * in a dry run, writes the plan for this recipe, or deletes an earlier one when there is nothing
 * to plan. Any other apply never stops on a plan, and deletes one at the end.
 *
 * @typedef {{ planPath?: string, consumedPlanPath?: string, removedPlanPath?: string, leftovers?: TemporaryFolderLeftover[] }} PlanReport
 *   What the plan's lifecycle did in this run, for the result.
 *
 * @param {Recipe} recipe The recipe with every input filled in, as the result reports it.
 * @param {Recipe} aiRecipe The recipe with the artifacts that apply installs in this project.
 * @param {{ dryRun: boolean, managed: boolean, managedBy?: string, force: boolean, approvalDryRun?: string, overwriteCommands?: import("./overwrites.js").OverwriteCommands }} applyOptions
 */
async function readApplyPlanForRecipe(recipe, aiRecipe, applyOptions) {
  const force = applyOptions.force === true;
  const { managed } = applyOptions;
  const selectsArtifact = normalizePackageSelections(aiRecipe.ai).length > 0;
  const expected = {
    recipeHash: recipeHash(recipe),
    // The digest of the lock as this run read it.
    lockHash: await lockHash(LOCK_PATH),
  };
  /** @type {TemporaryFolderLeftover[]} */
  const readProblems = [];
  /** @type {import("./apply-plan.js").PlanOnDisk} */
  let onDisk;
  try {
    onDisk = await readPlanOnDisk();
  } catch (error) {
    // An apply that can use no plan never stops on one (ADR-0024, Decision 3), and a dry run
    // replaces it, so a plan it cannot read is reported as a leftover and kept.
    if (!applyOptions.dryRun && (selectsArtifact || force || !managed)) throw error;
    onDisk = { kind: "missing" };
    const code = /** @type {{ code?: unknown }} */ (error)?.code;
    readProblems.push({
      path: resolve(APPLY_PLAN_PATH),
      reason: `Calavera could not read the plan an earlier dry run wrote${typeof code === "string" ? ` (${code})` : ""}, so it left it in place. Nothing uses it once apply has run, so remove it yourself.`,
    });
  }

  if (applyOptions.dryRun) {
    return {
      approved: undefined,
      approvedCopies: undefined,
      approvedOverwrites: undefined,
      approvedRemovals: undefined,
      consume: undefined,
      /** @returns {Promise<PlanReport>} */
      finish: async () => ({}),
      /**
       * @param {ArtifactLockEntry[]} artifacts The dry run's auto-installed artifacts.
       * @param {PackageCopyWrite[]} copies The package copies the dry run computed (ADR-0029).
       * @param {import("./overwrites.js").Overwrite[]} overwrites What `--force` would replace.
       * @param {import("./apply-plan.js").PlannedRemoval[]} removals
       * @param {() => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
       * @returns {Promise<PlanReport>}
       */
      write: async (artifacts, copies, overwrites, removals, loadFormatter) => {
        if (!selectsArtifact && overwrites.length === 0 && removals.length === 0) {
          if (onDisk.kind === "missing") return { leftovers: readProblems };
          const { removedPath, leftovers } = await deleteApplyPlan(onDisk);
          return {
            ...(removedPath === undefined ? {} : { removedPlanPath: removedPath }),
            leftovers,
          };
        }
        const { path, leftovers } = await writeApplyPlan(
          {
            schemaVersion: APPLY_PLAN_SCHEMA_VERSION,
            ...expected,
            managed,
            force,
            overwrites: overwrites.map(({ kind, path: itemPath, script, digest }) => ({
              kind,
              path: itemPath,
              ...(script === undefined ? {} : { script }),
              digest,
            })),
            removals,
            artifacts: artifacts.map(({ id, version, tag, integrity }) => ({
              id,
              version,
              tag,
              integrity,
            })),
            packageCopies: copies.map(({ id, version, hash }) => ({ id, version, hash })),
          },
          loadFormatter,
        );
        return { planPath: path, leftovers };
      },
    };
  }

  const usesPlan =
    selectsArtifact || force || isForcePlan(onDisk) || !managed || isNotManagedPlan(onDisk);
  /** @type {PlanReport | undefined} */
  let consumed;
  const planned = usesPlan
    ? plannedArtifacts(onDisk, {
        ...expected,
        unlockedIds: selectsArtifact ? await unlockedSelectionIds(aiRecipe) : [],
        dryRunCommand: applyOptions.approvalDryRun ?? "the dry run",
        managed,
        managedBy: applyOptions.managedBy,
        force,
        commands: applyOptions.overwriteCommands ?? DEFAULT_OVERWRITE_COMMANDS,
      })
    : undefined;
  /** @returns {Promise<PlanReport>} */
  const remove = async () => {
    const { removedPath, leftovers } = await deleteApplyPlan(onDisk);
    // A plan apply used is consumed; one it ignored is removed.
    const field = usesPlan ? "consumedPlanPath" : "removedPlanPath";
    return {
      ...(removedPath === undefined ? {} : { [field]: removedPath }),
      leftovers: [...readProblems, ...leftovers],
    };
  };
  return {
    approved: /** @type {ArtifactLockEntry[] | undefined} */ (planned?.artifacts),
    approvedCopies: planned?.packageCopies,
    approvedOverwrites: planned?.overwrites,
    approvedRemovals: planned?.removals,
    consume: async () => {
      consumed = await remove();
    },
    finish: async () => consumed ?? (await remove()),
    /** @returns {Promise<PlanReport>} */
    write: async () => ({}),
  };
}

/**
 * The hash of each package copy an approval lists, keyed `<id>@<version>`, or undefined without
 * an approval, so apply without a plan compares nothing (ADR-0029, Decision 6).
 *
 * @param {{ id: string, version: string, hash: string }[] | undefined} copies
 * @returns {Map<string, string> | undefined}
 */
function approvedCopyHashes(copies) {
  return copies && new Map(copies.map(({ id, version, hash }) => [`${id}@${version}`, hash]));
}

/**
 * The IDs of the artifacts `recipe` selects that have no lock entry, in the recipe's order, which
 * are the artifacts a dry run plans to install.
 *
 * @param {Recipe} recipe
 */
async function unlockedSelectionIds(recipe) {
  const lockedIds = new Set((await readLock()).artifacts.map(({ id }) => id));
  return normalizePackageSelections(recipe.ai)
    .map(({ id }) => id)
    .filter((id) => !lockedIds.has(id));
}

/**
 * Says how formatting changes an existing package.json beyond the scripts apply writes, for the
 * dry run and the apply summary (#1085), or returns undefined when the formatted text is the
 * file's bytes, so apply writes nothing, or when apply changes only its scripts. Apply formats such a file only while it has the text
 * Calavera or its install wrote.
 *
 * @param {PackageJSON} packageJSON The package.json apply writes, scripts included.
 * @param {string} formatted That package.json as the formatter returns it.
 * @param {string} current The bytes of package.json on disk now.
 * @param {boolean} scriptsUnchanged Whether apply leaves the scripts as they are.
 * @param {boolean} dryRun
 * @param {() => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
 * @returns {Promise<string | undefined>}
 */
async function describePackageJSONFormatting(
  packageJSON,
  formatted,
  current,
  scriptsUnchanged,
  dryRun,
  loadFormatter,
) {
  // Apply writes nothing then.
  if (formatted === current) return undefined;
  const plain = `${JSON.stringify(packageJSON, null, 2)}\n`;
  // The formatter keeps the values, so text that differs only in layout keeps the key order.
  const reorders = `${JSON.stringify(JSON.parse(formatted), null, 2)}\n` !== plain;
  // Only the scripts change, which the Scripts heading lists.
  if (!reorders && formatted === plain && !scriptsUnchanged) return undefined;
  const { description } = await loadFormatter();
  // "it" is package.json: the summary prints this under the line that names the file, so the file
  // is named once, and --json keeps it on the package.json change.
  return dryRun
    ? `Would format it with ${description}, which ${reorders ? "reorders its keys" : "changes its layout"}; Calavera or its install wrote its current text`
    : `Formatted it with ${description}, which ${reorders ? "reordered its keys" : "changed its layout"}; Calavera or its install wrote the text it had before`;
}

/**
 * Returns `state` with the record that Calavera created package.json and has not finished the
 * apply that created it (#1085), holding the hash of `text`, the package.json text Calavera last
 * wrote, or without that record when `text` is undefined.
 *
 * @param {CalaveraState} state
 * @param {string | undefined} text
 * @returns {CalaveraState}
 */
function withCreatedPackageJSON(state, text) {
  const { createdPackageJSON: _recorded, ...rest } = state;
  return text === undefined ? rest : { ...rest, createdPackageJSON: { hash: textHash(text) } };
}

/**
 * @param {CalaveraState} previousState
 * @param {string | undefined} profile
 * @param {string[]} integrations
 * @param {ManagedFileState[]} managedFiles
 * @param {AiArtifactState[]} aiArtifacts The selected artifacts as apply installed them. The previous records of every other artifact are kept for clean.
 * @param {import("./ai/artifact-wiring.js").WiringRecord[]} aiWiring The wiring in the project after apply. It replaces the previous records, because apply removes the wiring of every artifact the recipe no longer selects, and a record of removed wiring would describe text the files no longer hold.
 * @param {import("./ignore-lines.js").IgnoreLines[]} gitignoreBlocks The integrations' .gitignore blocks, and the artifact cache block (#841), after apply. They replace the previous records for the same reason as `aiWiring`.
 * @param {Record<string, import("./state.js").PackageScriptRecord>} packageScripts Who owns each generated script after apply, and Calavera's value for it (ADR-0025, Decision 2). It takes over the job of `qualityScript`, which the state apply writes no longer holds.
 * @returns {CalaveraState}
 */
function mergeRecipeIntoState(
  previousState,
  profile,
  integrations,
  managedFiles,
  aiArtifacts,
  aiWiring,
  gitignoreBlocks,
  packageScripts,
) {
  // ADR-0025, Decision 2: the previous state is spread below, so its qualityScript, which
  // packageScripts replaces, is removed explicitly.
  const { qualityScript: _convertedQualityScript, ...previous } = previousState;
  const managedFilesByPath = new Map(
    managedFilesFromState(previousState).map((file) => [file.path, file]),
  );

  for (const managedFile of managedFiles) {
    managedFilesByPath.set(managedFile.path, managedFile);
  }

  const nextManagedFiles = [...managedFilesByPath.values()];
  const preservesToolingRecipe = managedFiles.length === 0 && aiArtifacts.length > 0;

  return {
    ...previous,
    version: 1,
    // An apply that installs only artifacts keeps the profile an earlier apply recorded, and records
    // its own when there is none, because the profile is what shows a later apply that it ran.
    profile: preservesToolingRecipe ? (previousState.profile ?? profile) : profile,
    integrations: preservesToolingRecipe ? previousState.integrations : integrations,
    files: nextManagedFiles.map((file) => file.path),
    managedFiles: nextManagedFiles,
    // #829: an artifact the recipe no longer selects keeps the record of what apply installed, as a
    // stale managed file does, so clean can tell its output from the person's own files.
    aiArtifacts: mergeInstalledAiArtifacts(previousState.aiArtifacts, aiArtifacts),
    aiWiring,
    gitignoreBlocks,
    packageScripts,
  };
}

/**
 * @param {CalaveraState} previousState
 * @param {AiArtifactState[]} aiArtifacts
 * @returns {CalaveraState}
 */
function mergeAiArtifactsIntoState(previousState, aiArtifacts) {
  const artifactsByPath = new Map(
    previousState.aiArtifacts.map((artifact) => [artifact.path, artifact]),
  );

  for (const artifact of aiArtifacts) {
    artifactsByPath.set(artifact.path, artifact);
  }

  return {
    ...previousState,
    version: 1,
    aiArtifacts: [...artifactsByPath.values()],
  };
}

/**
 * The reason a guidance file is replaced: its text is what an earlier release wrote, so the
 * difference comes from Calavera's own template and not from the person (#830).
 *
 * @param {{ description: string }} earlier
 * @returns {string}
 */
function earlierGuidanceUpdateReason(earlier) {
  return `Updated because the file holds the text of an earlier Calavera release (${earlier.description}), not a local edit.`;
}

/**
 * Writes a bootstrap file that Calavera owns when it is absent. An existing file is left alone,
 * unless `earlierKind` is given and the file holds exactly the text an earlier release wrote
 * (#830); any other text is a local edit and is kept, reported with `conflictReason`.
 *
 * @param {string} path
 * @param {string} contents
 * @param {boolean} dryRun
 * @param {ProjectWriter} writer Writes the file when `dryRun` is false.
 * @param {Change[]} changes
 * @param {string} conflictReason
 * @param {import("./utils/earlier-guidance.js").EarlierGuidanceKind} [earlierKind]
 * @returns {Promise<boolean>}
 */
async function writeBootstrapTextFile(
  path,
  contents,
  dryRun,
  writer,
  changes,
  conflictReason,
  earlierKind,
) {
  const targetPath = path.trim();

  if (!targetPath) {
    throw new Error("Bootstrap file path must be a non-empty string.");
  }

  if (await fileExists(targetPath)) {
    const currentContents = await readBootstrapText(targetPath);

    if (currentContents.replaceAll("\r\n", "\n") === contents.replaceAll("\r\n", "\n")) {
      changes.push({ type: "skip", path: targetPath, reason: "Already up to date." });
      return true;
    }

    const earlier = earlierKind ? findEarlierGuidance(earlierKind, currentContents) : undefined;

    if (earlier) {
      changes.push({
        type: "update",
        path: targetPath,
        reason: earlierGuidanceUpdateReason(earlier),
      });

      if (!dryRun) {
        await writer.writeFile(targetPath, contents);
      }

      return true;
    }

    changes.push({ type: "skip", path: targetPath, reason: conflictReason });
    return false;
  }

  changes.push({ type: "write", path: targetPath });

  if (!dryRun) {
    await writer.writeFile(targetPath, contents);
  }

  return true;
}

/**
 * The text of `path`, a file the bootstrap reads before it writes it, such as AGENTS.md. A read
 * that fails, for example because the path is a folder or a link to one, names the file and keeps
 * the file system's error as the cause, so the person knows which file to fix.
 *
 * @param {string} path
 */
async function readBootstrapText(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code ?? "unknown error";
    throw new Error(`Cannot read ${path} (${code}).`, { cause: error });
  }
}

/**
 * @param {string} path
 */
async function assertBootstrapDirectoryAvailable(path) {
  if (!(await fileExists(path))) {
    return;
  }

  const pathStats = await stat(path);

  if (!pathStats.isDirectory()) {
    // ADR-0026, Decision 5: a run whose recipe leaves the skill out writes no state, so the message
    // names the folder and the reason without promising a write.
    throw new Error(
      `The Calavera bootstrap stopped because ${path} exists and is not a folder. Calavera keeps its state in a ${path} folder, so rename or remove that file, then run the command again.`,
    );
  }
}

/**
 * @param {CliOptions} options
 * @param {AskForAgentBootstrap} ask
 * @returns {Promise<McpHarness>}
 */
async function resolveAgentBootstrapMcpHarness(options, ask) {
  if (options.mcpHarness) {
    return options.mcpHarness;
  }

  if (!canPrompt(options)) {
    return "skip";
  }

  return ask.mcpHarness();
}

/**
 * @typedef {object} AskForAgentBootstrap
 * @property {() => Promise<McpHarness>} mcpHarness The agent harness whose project MCP config `agent-init` writes, or `skip`.
 */

/**
 * The terminal prompt of `agent-init`. A cancel ends the run through `exitIfCancel`, so
 * `agentBootstrap` asks before it writes anything (#1039).
 *
 * @type {AskForAgentBootstrap}
 */
const askForAgentBootstrap = {
  async mcpHarness() {
    const selected = await select({
      message: "Configure the Calavera MCP server for which agent harness?",
      options: [
        {
          value: "claude-code",
          label: "Claude Code",
          hint: "Write project .mcp.json",
        },
        {
          value: "codex",
          label: "Codex",
          hint: "Write project .codex/config.toml",
        },
        {
          value: "cursor",
          label: "Cursor",
          hint: "Write project .cursor/mcp.json",
        },
        {
          value: "opencode",
          label: "OpenCode",
          hint: "Write project opencode.json",
        },
        {
          value: "skip",
          label: "Skip auto-config",
          hint: `Use ${AGENT_BOOTSTRAP_MCP_FILE} for manual setup`,
        },
      ],
    });

    exitIfCancel(selected);

    return assertSupportedMcpHarness(typeof selected === "string" ? selected : "skip");
  },
};

/**
 * The project MCP config that `harness` writes, such as `.mcp.json` or `.codex/config.toml`, or
 * none when no harness is chosen yet or the harness writes no config. Its folder, such as `.codex`
 * or `.cursor`, must be a real folder (#1238), and the file itself must not link out of the project
 * (#1239). Both checks take it from `projectMcpConfigPath`, so a new harness is checked without a
 * change here. A config at the project root has the folder `.`, which holds no link to check.
 *
 * @param {McpHarness | undefined} harness
 * @returns {string[]}
 */
function agentBootstrapMcpConfigFiles(harness) {
  // A harness that is not chosen yet writes no config, as `skip` does.
  const path = projectMcpConfigPath(harness ?? "skip");
  return path === undefined ? [] : [path];
}

/**
 * The paths among `paths` that `changes`, a plan made without writing, writes or updates.
 *
 * @param {{ type: string, path: string }[]} changes
 * @param {string[]} paths
 */
function writtenPaths(changes, paths) {
  return changes
    .filter(({ type, path }) => (type === "write" || type === "update") && paths.includes(path))
    .map(({ path }) => path);
}

/**
 * Refuses, before anything is written, a link on the way to `harness`'s project MCP config or at
 * the config itself, as `agentBootstrap` refuses them for its other files.
 *
 * @param {McpHarness | undefined} harness
 */
async function refuseLinkedAgentBootstrapMcpConfig(harness) {
  const files = agentBootstrapMcpConfigFiles(harness);
  await refuseLinkedArtifactFolders(files.map(dirname));
  await refuseFileLinksOutsideProject(files);
}

/**
 * Review of #1432: the checks of #1239 resolve each link as the project is before the first write,
 * but the bootstrap's own writes change the project as the run goes. The skill copy replaces
 * `.agents/skills/calavera`, which turns a folder link inside it into a real folder, and
 * `.coderabbit.yaml`, written before the guidance, can make a dangling AGENTS.md link lead to a
 * file, so the run would add to it rather than create it. So that a dry run reports what the run writes,
 * and a refusal still comes before anything is written, this refuses, before the first write:
 *
 * - a symbolic link inside a skill folder that the copy replaces;
 * - a link among the files the run writes whose chain leads to or through another file the run
 *   writes, to where another one of them leads, or into a replaced skill folder;
 *
 * A guidance file that the run only reads, such as AGENTS.md linked to a monorepo's root guidance
 * that already holds the section, may still lead outside the project, but not to or through a path
 * the run writes, because its text decides what the run writes.
 * `containedProjectWriter` checks each write again as it happens.
 *
 * @param {Change[]} changes The plan of the skill copy and `.coderabbit.yaml`.
 * @param {Change[]} guidancePlan The plan of the guidance files.
 * @param {McpHarness} mcpHarness
 */
async function refuseAgentBootstrapRunOrderLinks(changes, guidancePlan, mcpHarness) {
  const replacedFolders = changes
    .filter((change) => change.category === "ai" && change.type === "write")
    .map(({ path }) => path);
  for (const folder of replacedFolders) await refuseLinksInsideReplacedFolder(folder);

  const guidanceFiles = [AGENT_BOOTSTRAP_GUIDANCE_FILE, AGENT_BOOTSTRAP_CALAVERA_FILE];
  const guidance = writtenPaths(guidancePlan, guidanceFiles);
  await refuseFileLinksOutsideProject(
    [
      AGENT_BOOTSTRAP_MCP_FILE,
      STATE_FILE,
      ...agentBootstrapMcpConfigFiles(mcpHarness),
      ...writtenPaths(changes, [CODE_RABBIT_CONFIG_PATH]),
      ...guidance,
    ],
    {
      replacedFolders,
      readFiles: guidanceFiles.filter((file) => !guidance.includes(file)),
    },
  );
}

/**
 * @param {McpHarness} harness
 * @param {{ command: string, args: string[] }} launchCommand
 * @param {boolean} dryRun
 * @param {Change[]} changes
 * @param {() => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
 * @param {ProjectWriter} writer Writes the config when `dryRun` is false.
 * @returns {Promise<{ harness: McpHarness, action: "manual" | "write" | "update" | "skip", path?: string, reason?: string, versionCheck?: import("./utils/opencode-version.js").OpenCodeVersionCheck }>}
 */
async function writeAgentBootstrapMcpConfig(
  harness,
  launchCommand,
  dryRun,
  changes,
  loadFormatter,
  writer,
) {
  const path = projectMcpConfigPath(harness);

  if (!path) {
    return {
      harness,
      action: "manual",
      reason: `Skipped project MCP auto-config. ${AGENT_BOOTSTRAP_MANUAL_MCP_SETUP}`,
    };
  }

  /** @type {"write" | "update" | "skip"} */
  let action;
  const initialChangeCount = changes.length;
  // An existing `calavera` entry is updated only when a release wrote it, for any package manager;
  // any other entry is a local edit and is kept (#1205).
  const launches = mcpLaunchCommands();
  // ADR-0022, Decision 6: the OpenCode on PATH is checked once, before the write, only to warn.
  const openCode = harness === "opencode" ? await checkOpenCodeVersion() : undefined;
  const warning =
    openCode?.versionCheck === "older"
      ? openCodeVersionWarning(/** @type {string} */ (openCode.version))
      : undefined;
  const versionCheck = openCode === undefined ? {} : { versionCheck: openCode.versionCheck };

  try {
    switch (harness) {
      case "claude-code":
      case "cursor":
        action = await writeMcpServersJsonConfig(
          path,
          harness === "cursor" ? createCursorMcpEntry(launchCommand) : launchCommand,
          calaveraMcpEntries(harness, launches),
          dryRun,
          changes,
          loadFormatter,
          writer,
        );
        break;
      case "codex":
        action = await writeCodexMcpConfig(
          path,
          launchCommand,
          calaveraMcpEntries(harness, launches),
          dryRun,
          changes,
          writer,
        );
        break;
      case "opencode":
        action = await writeOpenCodeMcpConfig(
          path,
          launchCommand,
          openCodeMcpLocations(launches),
          dryRun,
          changes,
          loadFormatter,
          writer,
        );
        break;
      default:
        action = "skip";
    }
  } catch (error) {
    // A write that the writer refused partway through the run stops the run, because the manual
    // setup notes it would fall back to are written the same way (review of #1432).
    if (error instanceof ProjectWriteRefusal) throw error;
    changes.splice(initialChangeCount);
    return {
      harness,
      action: "manual",
      // The error's own trailing period is dropped so the sentence ends once. Without a change for
      // the file, the warning goes on this one line that names it (ADR-0022, Decision 6).
      reason: `Could not write project MCP config at ${path}: ${(error instanceof Error
        ? error.message
        : String(error)
      ).replace(
        /\.$/,
        "",
      )}. ${AGENT_BOOTSTRAP_MANUAL_MCP_SETUP}${warning === undefined ? "" : ` Warning: ${warning}`}`,
      ...versionCheck,
    };
  }

  if (warning !== undefined) {
    // The writer lists the file exactly once, as written, updated, or kept.
    const change = changes.slice(initialChangeCount).find((each) => each.path === path);
    if (change !== undefined) change.warning = warning;
  }

  return { harness, action, path, ...versionCheck };
}

/**
 * @typedef {{ file: string, section: string, earlierSection: string }} AgentBootstrapGuidanceText
 *   The text of CALAVERA.md, of the marked section in AGENTS.md, and of the section that releases
 *   before ADR-0034 appended there, each formatted by the project's formatter.
 */

/**
 * Formats the forms of the agent guidance before anything is written, so a project whose
 * formatter cannot run stops with nothing written (#669). The section is formatted on its own,
 * because the rest of an existing AGENTS.md belongs to the person who wrote it.
 *
 * @param {() => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
 * @returns {Promise<AgentBootstrapGuidanceText>}
 */
async function formatAgentBootstrapGuidance(loadFormatter) {
  const [file, section, earlierSection] = await Promise.all([
    formatGeneratedText(
      AGENT_BOOTSTRAP_CALAVERA_FILE,
      createAgentBootstrapGuidance(),
      loadFormatter,
    ),
    formatGeneratedText(
      AGENT_BOOTSTRAP_GUIDANCE_FILE,
      createAgentBootstrapGuidanceSection(),
      loadFormatter,
    ),
    formatGeneratedText(
      AGENT_BOOTSTRAP_GUIDANCE_FILE,
      createEarlierAgentBootstrapGuidanceSection(),
      loadFormatter,
    ),
  ]);
  return { file, section, earlierSection };
}

/**
 * The texts the bootstrap writes now, formatted by the project's formatter as it formats them: the
 * guidance in each of its forms, and the MCP setup notes for each supported package manager. It
 * also gives the MCP launch command for each supported package manager, in the order of
 * `supportedPackageManagers`. `eject` compares a project's guidance files and MCP entries with
 * them, because Calavera keeps no record of what it wrote there (ADR-0017, Decision 2).
 *
 * @param {() => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
 * @returns {Promise<AgentBootstrapGuidanceText & { mcp: string[], mcpLaunchCommands: { command: string, args: string[] }[] }>}
 */
export async function agentBootstrapTexts(loadFormatter) {
  const [guidance, mcp] = await Promise.all([
    formatAgentBootstrapGuidance(loadFormatter),
    Promise.all(
      supportedPackageManagers.map((packageManager) =>
        formatGeneratedText(
          AGENT_BOOTSTRAP_MCP_FILE,
          createAgentBootstrapMcpInstructions(packageManager, mcpSetupLaunchCommands),
          loadFormatter,
        ),
      ),
    ),
  ]);
  return {
    ...guidance,
    mcp,
    mcpLaunchCommands: mcpLaunchCommands(),
  };
}

/**
 * @typedef {object} AgentsSectionPlan What the bootstrap does with AGENTS.md.
 * @property {"write" | "update" | "skip"} type
 * @property {string} [reason]
 * @property {string} [contents] The file's new text, unless the run leaves it.
 * @property {boolean} [created] True when AGENTS.md is Calavera's own from now on, false when the
 *   run adds to a file that was there, and undefined when the run changes neither.
 */

/**
 * Plans the one marked section that points to CALAVERA.md (ADR-0034, Decision 2). Every byte of
 * AGENTS.md outside a text that a release wrote stays.
 *
 * @param {string | undefined} current The text of AGENTS.md, undefined when there is none.
 * @param {AgentBootstrapGuidanceText} guidanceText
 * @param {boolean} guidanceWritten Whether CALAVERA.md holds the current guidance after this run.
 * @returns {AgentsSectionPlan}
 */
function planAgentsSection(current, guidanceText, guidanceWritten) {
  const section = guidanceText.section.replaceAll("\r\n", "\n");
  if (current === undefined) {
    // The formatter's line endings stay; a file that exists gets its own.
    return { type: "write", contents: guidanceText.section, created: true };
  }

  const found = findMarkedBlock(
    AGENT_BOOTSTRAP_GUIDANCE_FILE,
    current,
    AGENT_BOOTSTRAP_SECTION_BLOCK,
    "run --init again",
  );
  if ("reason" in found) return { type: "skip", reason: found.reason };

  if (found.startIndex === -1) {
    const eol = `${found.cr}\n`;
    const added = section.replaceAll("\n", eol);
    // A whole file that an earlier release wrote, which nobody edited, is Calavera's own.
    const earlier = findEarlierGuidance("guidance", current);
    if (
      earlier ||
      current.replaceAll("\r\n", "\n") === guidanceText.file.replaceAll("\r\n", "\n")
    ) {
      if (!guidanceWritten) return { type: "skip", reason: AGENT_BOOTSTRAP_NO_DESTINATION };
      return {
        type: "update",
        reason: earlier
          ? earlierGuidanceUpdateReason(earlier)
          : "Replaced the guidance with the marked Calavera section.",
        contents: added,
        created: true,
      };
    }
    // One blank line goes before the section, which `eject` removes with it. A file without a
    // final line break gets none after the section either, and no blank line, which is how `eject`
    // knows to take the line break before the section with it.
    const open = current !== "" && !current.endsWith("\n");
    // A formatter may write no final line break, and then there is none to take off.
    const unterminated = added.endsWith(eol) ? added.slice(0, -eol.length) : added;
    return {
      type: "update",
      reason: "Added the marked Calavera section.",
      contents: open
        ? `${current}${eol}${unterminated}`
        : `${current}${current === "" ? "" : eol}${added}`,
      created: false,
    };
  }

  const { lines, startIndex, endIndex } = found;
  const held = lines
    .slice(startIndex, endIndex + 1)
    .map((line) => line.replace(/\r$/, ""))
    .join("\n");
  if (held === section.trimEnd()) {
    return { type: "skip", reason: "Calavera guidance section already up to date." };
  }

  const earlier = findEarlierGuidance("section", held);
  const formatted = held === guidanceText.earlierSection.replaceAll("\r\n", "\n").trimEnd();
  if (!earlier && !formatted) {
    return {
      type: "skip",
      reason:
        "The Calavera guidance section was edited or reformatted, so it was left. To get the current section, remove it, both markers included, and run --init again.",
    };
  }

  if (!guidanceWritten) return { type: "skip", reason: AGENT_BOOTSTRAP_NO_DESTINATION };

  // The section keeps its own line endings, which may differ from the rest of the file. `eject`
  // reads them to tell the line break the bootstrap added from a carriage return the person wrote.
  const sectionCr = lines[startIndex]?.endsWith("\r") ? "\r" : "";
  const replacement = section
    .trimEnd()
    .split("\n")
    .map((line) => `${line}${sectionCr}`);
  // The end marker keeps its own line ending, or none at the end of the file.
  replacement[replacement.length - 1] = `${replacement.at(-1)?.replace(/\r$/, "")}${
    lines[endIndex]?.endsWith("\r") ? "\r" : ""
  }`;
  return {
    type: "update",
    reason: earlier
      ? earlierGuidanceUpdateReason(earlier)
      : "Replaced an earlier Calavera section with the current one.",
    contents: [...lines.slice(0, startIndex), ...replacement, ...lines.slice(endIndex + 1)].join(
      "\n",
    ),
  };
}

/**
 * Whether two paths lead to one file, through a symbolic link or a hard link.
 *
 * @param {string} path
 * @param {string} other
 */
async function sameFile(path, other) {
  const [first, second] = await Promise.all(
    [path, other].map((each) => stat(each, { bigint: true }).catch(() => undefined)),
  );
  return (
    first !== undefined &&
    second !== undefined &&
    first.dev === second.dev &&
    first.ino === second.ino
  );
}

/**
 * Says why AGENTS.calavera.md stays for the sake of another file: one links to it or names it, or
 * one that may do so cannot be read. Only the files Calavera and Claude Code read are searched.
 *
 * @returns {Promise<string | undefined>}
 */
async function fallbackPointerReason() {
  for (const path of [
    AGENT_BOOTSTRAP_GUIDANCE_FILE,
    AGENT_BOOTSTRAP_CALAVERA_FILE,
    "CLAUDE.md",
    ".claude/CLAUDE.md",
  ]) {
    const pointedTo =
      "Left, because another file points to it. Change that reference, then remove it.";
    if (await sameFile(path, AGENT_BOOTSTRAP_FALLBACK_GUIDANCE_FILE)) return pointedTo;
    const text = await readFile(path, "utf8").catch((error) =>
      // There is no file to name it. Any other failure leaves that unknown.
      ["ENOENT", "ENOTDIR", "EISDIR"].includes(error.code) ? "" : undefined,
    );
    if (text === undefined)
      return `Left, because ${path} cannot be read, so it may point to this file.`;
    if (text.includes(AGENT_BOOTSTRAP_FALLBACK_GUIDANCE_FILE)) return pointedTo;
  }
  return undefined;
}

/**
 * Removes the AGENTS.calavera.md that an earlier release wrote, once CALAVERA.md holds the
 * guidance. One that was edited, is a link, or that another file points to stays.
 *
 * @param {boolean} dryRun
 * @param {boolean} guidanceWritten Whether CALAVERA.md holds the current guidance after the run.
 * @param {AgentBootstrapGuidanceText} guidanceText
 * @param {Change[]} changes
 */
async function removeFallbackGuidance(dryRun, guidanceWritten, guidanceText, changes) {
  const path = AGENT_BOOTSTRAP_FALLBACK_GUIDANCE_FILE;
  const stats = await lstat(path).catch((error) => {
    if (error.code === "ENOENT") return undefined;
    throw new Error(`Cannot check ${path}.`, { cause: error });
  });
  if (stats === undefined) return;

  const keep = (/** @type {string} */ reason) => {
    changes.push({ type: "skip", path, reason });
  };
  // Searched first, so the text is read just before the removal that depends on it.
  const pointerReason = await fallbackPointerReason();
  const text = stats.isFile() ? await readBootstrapText(path) : undefined;
  if (
    text === undefined ||
    (findEarlierGuidance("guidance", text) === undefined &&
      text.replaceAll("\r\n", "\n") !== guidanceText.file.replaceAll("\r\n", "\n"))
  ) {
    keep(
      "Left, because it was edited or is linked. Calavera no longer writes it; move what you need from it, then remove it.",
    );
  } else if (!guidanceWritten) {
    keep(AGENT_BOOTSTRAP_NO_DESTINATION);
  } else if (pointerReason !== undefined) {
    keep(pointerReason);
  } else {
    changes.push({ type: "remove", path, reason: "Its guidance has a file of its own now." });
    if (!dryRun) await rm(path);
  }
}

/**
 * Writes CALAVERA.md before the reference to it, then clears what an earlier release left.
 *
 * @param {boolean} dryRun
 * @param {ProjectWriter} writer Writes the files when `dryRun` is false.
 * @param {Change[]} changes
 * @param {AgentBootstrapGuidanceText} guidanceText
 * @returns {Promise<{ created: boolean | undefined, note: string | undefined }>}
 */
async function writeAgentBootstrapGuidance(dryRun, writer, changes, guidanceText) {
  if (await sameFile(AGENT_BOOTSTRAP_GUIDANCE_FILE, AGENT_BOOTSTRAP_CALAVERA_FILE)) {
    throw new Error(
      `${AGENT_BOOTSTRAP_GUIDANCE_FILE} and ${AGENT_BOOTSTRAP_CALAVERA_FILE} are the same file, so the reference would overwrite the guidance it points to. Make them two separate files, then run the command again.`,
    );
  }
  const written = await writeBootstrapTextFile(
    AGENT_BOOTSTRAP_CALAVERA_FILE,
    guidanceText.file,
    dryRun,
    writer,
    changes,
    "The file differs from the guidance Calavera writes and was left unchanged. Remove or rename it and run --init again to get the current guidance.",
    "guidance",
  );

  const bytes = (await fileExists(AGENT_BOOTSTRAP_GUIDANCE_FILE))
    ? await readFile(AGENT_BOOTSTRAP_GUIDANCE_FILE).catch(() => undefined)
    : undefined;
  // A read that fails is reported by `readBootstrapText`, which names the file.
  const current = (await fileExists(AGENT_BOOTSTRAP_GUIDANCE_FILE))
    ? await readBootstrapText(AGENT_BOOTSTRAP_GUIDANCE_FILE)
    : undefined;
  // Rewriting text that is not UTF-8 would replace the bytes it cannot decode.
  const agents =
    bytes !== undefined && !isUtf8Text(bytes)
      ? {
          type: /** @type {const} */ ("skip"),
          reason:
            "The file is not UTF-8 text, so it was left. Save it as UTF-8 and run --init again.",
        }
      : planAgentsSection(current, guidanceText, written);
  changes.push({
    type: agents.type,
    path: AGENT_BOOTSTRAP_GUIDANCE_FILE,
    ...(agents.reason === undefined ? {} : { reason: agents.reason }),
  });
  if (!dryRun && agents.contents !== undefined) {
    await writer.writeFile(AGENT_BOOTSTRAP_GUIDANCE_FILE, agents.contents);
  }

  await removeFallbackGuidance(dryRun, written, guidanceText, changes);
  // Guidance that only waits for its destination is reported above, and it is not edited.
  const leftover =
    agents.reason !== AGENT_BOOTSTRAP_NO_DESTINATION &&
    (agents.contents ?? current)?.includes(AGENT_BOOTSTRAP_MARKER);
  return {
    created: agents.created,
    // Neither file is named, because the Changes group already lists both (#601).
    note: leftover
      ? "The file with the section still holds Calavera guidance that was edited or merged by hand. Calavera keeps its guidance in a file of its own now, so you can remove the old text."
      : undefined,
  };
}

/**
 * @param {Partial<CliOptions>} [options]
 * @param {{ ask?: AskForAgentBootstrap }} [runtime] `ask` replaces the terminal prompts, so tests
 *   can answer or cancel them (#1039). It is used only where `agent-init` could prompt.
 * @returns {Promise<AgentInitResult>}
 */
export async function agentBootstrap(options = {}, { ask = askForAgentBootstrap } = {}) {
  const bootstrapHere = () => bootstrapProject(options, ask);
  if (options.dryRun) return bootstrapHere();
  // #1425: a real run holds the artifact transaction lock from its first read of the state to its
  // last write, so no other command changes the state in between. The lock is in `.calavera`, so a
  // link or a file there stops the run first, with the message of the check.
  await refuseLinkedArtifactFolders([dirname(STATE_FILE)]);
  await assertBootstrapDirectoryAvailable(dirname(STATE_FILE));
  // A link to `.calavera` leads to a missing folder until the lock creates it, so it is checked here.
  await refuseFileLinksOutsideProject([STATE_FILE], {
    replacedFolders: [],
    readFiles: [
      AGENT_BOOTSTRAP_GUIDANCE_FILE,
      AGENT_BOOTSTRAP_CALAVERA_FILE,
      CODE_RABBIT_CONFIG_PATH,
    ],
  });
  return withArtifactTransactionLock(bootstrapHere);
}

/**
 * The bootstrap in the working directory, while it holds the lock unless this is a dry run.
 *
 * @param {Partial<CliOptions>} options
 * @param {AskForAgentBootstrap} ask
 * @returns {Promise<AgentInitResult>}
 */
async function bootstrapProject(options, ask) {
  /** @type {CliOptions} */
  const bootstrapOptions = {
    command: "agent-init",
    config: CONFIG_FILE,
    dryRun: false,
    json: false,
    noInstall: false,
    assumeYes: false,
    apply: false,
    integrations: [],
    aiArtifacts: [],
    ...options,
  };
  // ADR-0026: with --config, the recipe decides whether the bootstrap installs the base skill. It
  // is read before anything else, so a recipe that cannot be read stops the run with nothing written.
  const bootstrapRecipe =
    bootstrapOptions.bootstrapRecipe ?? (await readBootstrapRecipe(bootstrapOptions));
  const installsSkill =
    bootstrapRecipe === undefined || recipeSelectsBootstrapSkill(bootstrapRecipe.recipe);
  const skillRecipe = installsSkill ? AGENT_BOOTSTRAP_SKILL_RECIPE : { ai: [] };
  const detectedPackageJSON = await readPackageJSONIfPresent();
  const packageManager = assertSupportedPackageManager(
    bootstrapOptions.packageManager ?? detectPackageManager(detectedPackageJSON) ?? "npm",
  );
  const launchCommand = createMcpLaunchCommand(packageManager);
  const skillSources = agentBootstrapSkillSources();

  // #1231 (owner decision of 2026-11-23 on #1193): the folders the bootstrap writes into must be
  // real folders, so a symbolic link on the path of any of them stops every run, a dry run as well,
  // before anything is written. They are the base skill's folder, which the copy writes into; the
  // folder of the manual MCP setup notes, which every harness falls back to when its MCP config
  // cannot be written; and the folder of the state file. AGENTS.md, CALAVERA.md, and
  // .coderabbit.yaml are in the project folder itself. The folder of the MCP config is checked
  // below, with the config itself, when --mcp-harness names the harness, and again once a prompt
  // has picked it (#1238). The base skill's folders are checked whatever the recipe selects
  // (ADR-0026, Decision 5).
  await refuseLinkedArtifactFolders(agentBootstrapFolders(skillSources));
  await assertBootstrapDirectoryAvailable(dirname(STATE_FILE));
  // #1239 (owner decision of 2026-11-30): each file the bootstrap writes outside the skill folder
  // may be a link that is followed while it leads to a file inside the project, such as AGENTS.md
  // linked to CLAUDE.md, but a link that leads outside the project stops every run, a dry run as
  // well, before anything is written. The skill folder is removed and copied again, so a link
  // inside it is refused once the plan below shows that the copy runs. The state file is checked on
  // every run, as the folders above are, although a run whose recipe given with --config leaves
  // the skill out does not write it (ADR-0026, Decision 5). The manual MCP setup notes and the harness's MCP config are checked whether or not
  // this run changes them, because whether the notes are written is known only once the MCP config
  // has been written, and the config's writers decide what they change only as they write. The
  // other files are checked once their plans below show that this run writes them, so a link to a
  // file that is only read, such as AGENTS.md linked to a monorepo's root guidance, keeps working.
  // These first checks come before the prompts, so a run that cannot go ahead asks nothing; all of
  // them run again before the first write, with the checks that need the whole plan. Only the check
  // for a state link that leads to no file (ADR-0035, Decision 1) runs again with the state's write.
  await refuseFileLinksOutsideProject([AGENT_BOOTSTRAP_MCP_FILE]);
  await refuseStateLink();
  await refuseLinkedAgentBootstrapMcpConfig(bootstrapOptions.mcpHarness);

  // #669: the Markdown Calavera writes is formatted by the project's formatter before anything is
  // written, so a Vite+ project's vp check accepts it, and a project whose formatter cannot load
  // stops with nothing written. The MCP JSON is formatted when it is planned, after the skill files
  // are copied and the guidance is written; the formatter has already run by then, but a failure there leaves AGENTS.md in
  // place and is reported as a manual MCP setup.
  const loadFormatter = projectFormatterLoader(process.cwd());
  const [guidanceText, mcpInstructions] = await Promise.all([
    formatAgentBootstrapGuidance(loadFormatter),
    formatGeneratedText(
      AGENT_BOOTSTRAP_MCP_FILE,
      createAgentBootstrapMcpInstructions(packageManager, mcpSetupLaunchCommands),
      loadFormatter,
    ),
  ]);

  const previousState = await readStateIfPresent();
  const managed = await isManagedProject("run --init again");
  // #986: the skill records are planned without writing, as apply plans them (#838), so the state
  // that records them is formatted before any skill file is copied.
  const aiResult = await buildAiApplyResult(
    skillRecipe,
    { dryRun: true },
    previousState,
    skillSources,
  );
  // #956: an output that already matches is reported as skipped, as the bootstrap reports its
  // other files that it leaves unchanged.
  /** @type {Change[]} */
  const changes = aiResult.changes.map((change) =>
    change.type === "unchanged"
      ? { ...change, type: "skip", reason: "Already up to date." }
      : change,
  );
  await refuseFileLinksOutsideProject(writtenPaths(changes, [CODE_RABBIT_CONFIG_PATH]));
  if (!installsSkill) {
    // ADR-0026, Decision 4: the skill the recipe leaves out is named, so its absence never looks
    // like a failure. Its folder, if any, is neither read nor written.
    changes.push({
      type: "skip",
      path: BASE_SKILL_PATH,
      reason: `${bootstrapRecipe?.name} does not select ${BOOTSTRAP_SKILL_ID}.`,
    });
  }
  // #1039: the prompt comes before the first write, because a cancel ends the run through
  // exitIfCancel's process.exit(0), and a file written before it would stay unrecorded.
  const mcpHarness = await resolveAgentBootstrapMcpHarness(bootstrapOptions, ask);
  // #1238, #1239: a harness picked at the prompt is known only now, so its MCP config and the
  // config's folder are checked here, still before the first write. For a harness named by
  // --mcp-harness, this repeats the check above.
  await refuseLinkedAgentBootstrapMcpConfig(mcpHarness);
  // Review of #1432: every write of this run goes through `writer`, which checks its target again
  // just before it writes, so no order of the run's own writes can lead one out of the project.
  const writer = containedProjectWriter();
  // #1239: the guidance files the run writes depend on their text, so the guidance is planned here,
  // without writing, and those files are checked before the first write.
  /** @type {Change[]} */
  const guidancePlan = [];
  const { created } = await writeAgentBootstrapGuidance(true, writer, guidancePlan, guidanceText);
  await refuseAgentBootstrapRunOrderLinks(changes, guidancePlan, mcpHarness);

  // #838: formatted in the dry run as well, and before agent-init writes any file, so a project
  // whose formatter cannot format the state is left unchanged. ADR-0026, Decision 5: without the
  // skill there is nothing to record, so the bootstrap leaves the state as it is and creates none.
  const stateText = installsSkill
    ? await formatStateText(
        withCodeRabbitFilters(
          withCreatedAgentsFile(
            mergeAiArtifactsIntoState(previousState, aiResult.artifacts),
            created,
          ),
          aiResult.codeRabbitFilters,
        ),
        // ADR-0035, Decision 1: the bootstrap never makes a project managed.
        managed ? true : undefined,
        loadFormatter,
      )
    : undefined;

  if (!bootstrapOptions.dryRun) {
    await buildAiApplyResult(skillRecipe, { dryRun: false, writer }, previousState, skillSources);
  }

  const { note: guidanceNote } = await writeAgentBootstrapGuidance(
    bootstrapOptions.dryRun,
    writer,
    changes,
    guidanceText,
  );
  // #957: the state file is listed like the skill files: once when the bootstrap writes or changes
  // it, and not at all when it already holds this text. A change in layout alone is an update too.
  const currentStateText = (await fileExists(STATE_FILE))
    ? await readBootstrapText(STATE_FILE)
    : undefined;
  // Written right after the guidance, so a later step that fails does not lose the record of
  // whether this run created AGENTS.md (ADR-0034, Decision 3).
  if (!bootstrapOptions.dryRun && stateText !== undefined) {
    await writer.replaceFile(STATE_FILE, stateText);
  }
  const mcp = await writeAgentBootstrapMcpConfig(
    mcpHarness,
    launchCommand,
    bootstrapOptions.dryRun,
    changes,
    loadFormatter,
    writer,
  );

  if (mcp.action === "manual") {
    await writeBootstrapTextFile(
      AGENT_BOOTSTRAP_MCP_FILE,
      mcpInstructions,
      bootstrapOptions.dryRun,
      writer,
      changes,
      "Existing Calavera MCP setup notes differ and were left unchanged.",
      "mcp",
    );
  }

  if (stateText === undefined) {
    // No state to write (ADR-0026, Decision 5).
  } else if (currentStateText === undefined) {
    changes.push({ type: "write", path: STATE_FILE });
  } else if (currentStateText !== stateText) {
    changes.push({
      type: "update",
      path: STATE_FILE,
      reason: "Brought up to date.",
    });
  }

  // #601: the pointers carry only what the list of changes does not already say, so the summary
  // names each file once. A file that was written, updated, or skipped is in `changes`.

  return {
    command: "agent-init",
    dryRun: bootstrapOptions.dryRun,
    changes,
    pointers: [
      ...aiResult.pointers,
      ...(guidanceNote ? [guidanceNote] : []),
      // Only a manual MCP setup carries a reason.
      ...(mcp.reason ? [mcp.reason] : []),
    ],
    nextPrompt: AGENT_BOOTSTRAP_NEXT_PROMPT,
    nextSteps:
      bootstrapRecipe?.source === undefined
        ? recipeNextSteps(process.cwd(), packageManager, { changeDirectory: false })
        : await configRecipeNextSteps(
            { ...bootstrapRecipe, source: bootstrapRecipe.source },
            packageManager,
          ),
    packageManager,
    mcp,
  };
}

/**
 * The action block printed after the bootstrap, ahead of the agent prompt. A
 * project needs a recipe before Calavera changes anything, so it names both
 * ways to get one, and the commands that preview and apply a recipe come only
 * after the step that saves one. When the project already has a recipe, it
 * names that file and those commands instead. `changeDirectory` makes `cd`
 * the first step for `--new`, because a child process cannot change its
 * parent shell's directory and the user is still in the parent (#602).
 *
 * @param {string} target Absolute project directory.
 * @param {PackageManager} packageManager
 * @param {{ changeDirectory: boolean }} options
 * @returns {string[]}
 */
function recipeNextSteps(target, packageManager, { changeDirectory }) {
  const commands = projectLocalCommandCatalog[packageManager];
  const run = [commands.applyDryRun, commands.applyRecipe];
  const recipePath = join(target, CONFIG_FILE);
  const changeDirectoryStep = changeDirectory
    ? ["First, change into the new project:", `  cd ${quoteShellToken(target)}`]
    : [];

  if (existsSync(recipePath)) {
    return [
      ...changeDirectoryStep,
      `Your project has a recipe at ${recipePath}. Calavera has not applied it.`,
      "  Preview it, then apply it after you approve the preview:",
      ...run.map((line) => `    ${line}`),
    ];
  }

  return [
    ...changeDirectoryStep,
    "Your project needs a recipe before Calavera changes anything.",
    `  Either: open ${target} in your agent and use the prompt below.`,
    `  Or: compose one at ${COMPOSER_URL} and save`,
    `      ${CONFIG_FILE} into ${target}, then:`,
    ...run.map((line) => `        ${line}`),
  ];
}

/**
 * ADR-0026, Decisions 1 and 3: the recipe `--init`, `agent-init`, or `bootstrap` follows for the
 * base skill, read from the `--config` path when the flag was given, and undefined otherwise. The
 * path resolves from the working folder, as apply resolves it. The bootstrap only reads it.
 *
 * @param {CliOptions} options
 * @returns {Promise<BootstrapRecipe | undefined>}
 */
async function readBootstrapRecipe(options) {
  if (!options.configGiven) return undefined;

  const command = options.init ? "--init" : options.command;
  const source = resolve(options.config);
  const { bytes, recipe } = await readConfigRecipe(
    source,
    command,
    `Fix the recipe, or run ${command} without --config. No files were changed.`,
  );
  return { name: options.config, recipe, source, bytes };
}

/**
 * ADR-0026, Decision 4: the next steps after a bootstrap with `--config`, which name the recipe the
 * person gave. The project's own calavera.config.json gets the steps for a project with a recipe,
 * which apply reads by default. Another path inside the working folder, and an outside path that
 * apply can copy in, get apply commands that pass `--config`. An outside path that apply would
 * refuse gets apply's reason, from the checks `planRecipeCopy` makes, instead of a command that
 * stops. The commands use the bootstrap's package manager, and keep `--config` whatever its value.
 *
 * @param {BootstrapRecipe & { source: string }} bootstrapRecipe
 * @param {PackageManager} packageManager
 * @returns {Promise<string[]>}
 */
async function configRecipeNextSteps({ name, source, bytes }, packageManager) {
  const directory = process.cwd();

  // The folders are compared through links, so another path to the project's own recipe still
  // counts as it. A link at the file itself is not followed, as isInWorkingDirectory does not.
  const sourceFolder = await realpath(dirname(source)).catch(() => dirname(source));
  if (
    basename(source) === CONFIG_FILE &&
    sourceFolder === (await realpath(directory).catch(() => directory))
  ) {
    return recipeNextSteps(directory, packageManager, { changeDirectory: false });
  }

  const commands = projectLocalCommandCatalog[packageManager];
  const heading = `Your recipe is at ${source}. Calavera has not applied it.`;
  const previewThenApply = (/** @type {string[]} */ flags) =>
    [
      runnerCommand(commands, ["apply"], ["--dry-run", ...flags]),
      runnerCommand(commands, ["apply"], flags),
    ].map((line) => `    ${line}`);

  if (await isInWorkingDirectory(source)) {
    return [
      heading,
      "  Preview it, then apply it after you approve the preview:",
      ...previewThenApply(["--config", name]),
    ];
  }

  // ADR-0035, Decision 5: only a project that Calavera manages gets a copy.
  const copies = (await findProjectMode()).mode === "managed";
  const check = await checkRecipeCopy(
    source,
    async () => bytes ?? (await readFile(source)),
    "apply",
    copies,
  );

  if (check.refusal === undefined) {
    return [
      heading,
      `  Preview it, then apply it after you approve the preview${copies ? `. apply copies it into ${join(directory, CONFIG_FILE)}` : ""}:`,
      ...previewThenApply(["--config", name]),
    ];
  }

  const target = join(directory, CONFIG_FILE);
  return [
    heading,
    `  Applying it with --config would stop: ${check.refusal.reason}`,
    ...(check.refusal.kind === "differs"
      ? [
          `  To apply ${source}, replace ${target} with it. To keep the project's recipe, leave ${target} as it is. Either way, preview and apply without --config:`,
          ...previewThenApply([]),
        ]
      : check.refusal.kind === "not-a-file"
        ? [
            `  Replace ${target} with the recipe file itself, or remove it, then preview and apply ${source} with --config.`,
          ]
        : [
            `  Change to the project folder that contains package.json, then preview and apply ${source} with --config from there.`,
          ]),
  ];
}

const INIT_IS_NOT_MANAGED =
  "--init sets the project up without management; only --managed --new creates a project that Calavera manages.";

const NEW_HARD_STOP_SUFFIX =
  "Calavera wrote nothing further, removed nothing, and did not run the --init bootstrap.";

// The runner inherits stdio, so Calavera cannot read the npm error. It picks
// a hint from the exit code alone, and each hint states its own condition.
export const NPM_STALE_CACHE_HINT =
  'This applies only if the npm output above shows "npm error code ERESOLVE" and names a vite-plus version: an older create-vite-plus or vite-plus in the npx cache can cause that. To fix it, run "npm cache npx ls", find the rows that show create-vite-plus or vite-plus, run "npm cache npx rm <key>" with the key from each row, then run this command again. If the npm output shows a different error, this does not apply; read the npm or Vite+ output above.';

/**
 * Corepack's auto-pin: when no `package.json` from the working directory up
 * sets `packageManager`, Corepack writes that field into the outermost
 * `package.json` it found, before it runs the package manager. Corepack 0.32.0
 * and earlier pin unless COREPACK_ENABLE_AUTO_PIN is "0"; Corepack 0.33.0 and
 * later pin only when it is "1". So "0" is the one value that turns auto-pin
 * off in every version, and from Node.js 25 on, users install whichever
 * Corepack they choose from npm. `vp create` (#1080), apply's package.json
 * creation, and its development dependency install (#1244) are not approval
 * to change a `package.json` outside the project, and no dry run names one,
 * so `withCorepackAutoPinOff` sets the variable to "0" for each.
 */
const NO_COREPACK_AUTO_PIN = { COREPACK_ENABLE_AUTO_PIN: "0" };

/**
 * `env` with Corepack's auto-pin off, as NO_COREPACK_AUTO_PIN explains, even
 * when the user set "1". A user's own value is removed in any letter case, as
 * Windows reads it, so only the "0" remains. Every other variable passes
 * through unchanged. A spawn given this environment needs `extendEnv: false`,
 * so execa does not merge a removed variable back from `process.env`.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {Record<string, string | undefined>}
 */
function withCorepackAutoPinOff(env) {
  return {
    ...Object.fromEntries(
      Object.entries(env).filter(([key]) => !/^COREPACK_ENABLE_AUTO_PIN$/i.test(key)),
    ),
    ...NO_COREPACK_AUTO_PIN,
  };
}

/**
 * The environment `vp create` receives (#689, #1109): Calavera's own, without
 * the settings that describe how Calavera was launched. `npx --package`
 * sets `npm_config_package` and `npx -c` sets `npm_config_call` for the
 * process they start, and an npm command Calavera's child starts would read
 * them too. With `npm_config_package`, `npm create vite-plus@latest` and the
 * `npx` that Vite+ starts for the template looked for their command inside
 * create-project-calavera and exited 127 (#670). With `npm_config_call`,
 * `npm create vite-plus@latest` ran Calavera's own command line again instead
 * of create-vite-plus (libnpmexec runs `call` before its arguments). npm reads the
 * `npm_config_` prefix in any case, so the match ignores case.
 *
 * `npm_config_user_agent` names the launcher too (#1109). Vite+ picks the
 * package manager of a new project from it, and `npm create` and `bunx` pass
 * an inherited value on instead of setting their own. Without its removal,
 * Vite+ would follow the package manager that launched Calavera, not the
 * runner Calavera chose and its confirmation names, whenever Calavera falls
 * back to npm (under an unrecognized launcher) and with
 * `--package-manager npm` or `bun` before `--new` under another launcher. npm reads a `-` for the
 * `_` inside a setting's name as well (`loadEnv` in `@npmcli/config`), so the
 * match accepts both.
 *
 * COREPACK_ENABLE_AUTO_PIN is "0" (#1080), as `withCorepackAutoPinOff`
 * explains, even when the user set "1": Corepack runs `pnpm dlx` and
 * `yarn dlx`, and would otherwise pin a `package.json` above the new project,
 * whether the run succeeds or fails. Every other variable passes through
 * unchanged.
 *
 * @param {Record<string, string | undefined>} env
 * @returns {Record<string, string | undefined>}
 */
export function vpCreateEnvironment(env) {
  return withCorepackAutoPinOff(
    Object.fromEntries(
      Object.entries(env).filter(
        ([key]) => !/^npm_config_(package|call|user[-_]agent)$/i.test(key),
      ),
    ),
  );
}

/**
 * @typedef {{ command: string, args: string[], cwd: string, env: Record<string, string | undefined> }} RunnerInvocation
 * @typedef {{ exitCode: number | null, signal: string | null }} RunnerExit
 * @typedef {object} NewProjectRuntime
 * @property {(invocation: RunnerInvocation) => Promise<RunnerExit>} [spawnRunner]
 * @property {Record<string, string | undefined>} [env] Where `npm_config_user_agent` is read, and the base of the environment `vp create` receives; `process.env` by default.
 */

/**
 * Spawns the runner with inherited stdio, so Vite+ asks its own questions.
 *
 * @param {RunnerInvocation} invocation
 * @returns {Promise<RunnerExit>}
 */
async function spawnInheritedRunner({ command, args, cwd, env }) {
  // extendEnv: false, so the settings vpCreateEnvironment removed are not merged back from process.env.
  const result = await execa(command, args, {
    cwd,
    env,
    extendEnv: false,
    stdio: "inherit",
    reject: false,
  });

  if (result.exitCode === undefined && result.signal === undefined) {
    throw new Error(
      `--new could not start ${command}: ${result.shortMessage ?? result.code ?? "unknown error"}. Calavera wrote nothing.`,
      { cause: result.cause ?? result },
    );
  }

  return { exitCode: result.exitCode ?? null, signal: result.signal ?? null };
}

/**
 * The `--directory` value `vp create` receives, if any. Tokens after a `--`
 * belong to the template and are not read.
 *
 * @param {string[]} forwardedArgs
 * @returns {string | undefined}
 */
function forwardedDirectory(forwardedArgs) {
  const separatorIndex = forwardedArgs.indexOf("--");
  const vpCreateArgs =
    separatorIndex === -1 ? forwardedArgs : forwardedArgs.slice(0, separatorIndex);

  for (const [index, arg] of vpCreateArgs.entries()) {
    if (arg === "--directory") {
      return vpCreateArgs[index + 1];
    }

    if (arg.startsWith("--directory=")) {
      return arg.slice("--directory=".length);
    }
  }

  return undefined;
}

/**
 * @param {string} path
 * @returns {Promise<string | undefined>}
 */
async function readFileIfPresent(path) {
  try {
    return await readFile(path, "utf8");
  } catch {
    return undefined;
  }
}

/**
 * Records the `package.json` of a directory and of each of its top-level
 * directories: its contents, or `undefined` when absent or unreadable.
 *
 * @param {string} cwd
 * @returns {Promise<Map<string, string | undefined>>}
 */
async function snapshotManifests(cwd) {
  const entries = await readdir(cwd, { withFileTypes: true });
  const directories = [
    cwd,
    ...entries.filter((entry) => entry.isDirectory()).map((entry) => join(cwd, entry.name)),
  ];
  /** @type {Map<string, string | undefined>} */
  const snapshot = new Map();

  for (const directory of directories) {
    snapshot.set(directory, await readFileIfPresent(join(directory, "package.json")));
  }

  return snapshot;
}

/**
 * Locates the directory `vp create` scaffolded, per ADR-0010 Decision 3.
 *
 * @param {string} cwd
 * @param {Map<string, string | undefined>} before
 * @returns {Promise<string[]>}
 */
async function scaffoldCandidates(cwd, before) {
  const after = await snapshotManifests(cwd);

  if (before.get(cwd) === undefined && after.get(cwd) !== undefined) {
    return [cwd];
  }

  return [...after]
    .filter(
      ([directory, contents]) =>
        directory !== cwd && contents !== undefined && contents !== before.get(directory),
    )
    .map(([directory]) => directory);
}

/**
 * @param {RunnerExit} exit
 * @returns {string}
 */
function describeRunnerExit(exit) {
  return exit.exitCode === null
    ? `was terminated by signal ${exit.signal ?? "unknown"}`
    : `exited with code ${exit.exitCode}`;
}

/**
 * Reads and validates the recipe given with `--config` before `--new`, so a
 * bad recipe is refused before `vp create` runs. The bytes read are the bytes
 * later copied, so the copy matches what was validated.
 *
 * @param {string} source Absolute recipe path.
 * @returns {Promise<{ source: string, bytes: Buffer, recipe: Recipe }>}
 */
function readNewProjectRecipe(source) {
  return readConfigRecipe(source, "--new", "Nothing was run and no files were changed.");
}

/**
 * Reads, parses, and validates the recipe given with `--config`, and stops with a message that
 * starts with `command`, names `source` and the problem, and ends with `outcome`. A recipe that
 * cannot be read and one that is not valid keep the underlying error as the cause, so the two stay
 * distinguishable. A JSON parse error has no cause, because JSON.parse's message quotes the file
 * (#1157).
 *
 * @param {string} source Absolute recipe path.
 * @param {string} command The command the person typed, such as `--new` or `--init`.
 * @param {string} outcome The last sentence of each refusal.
 * @returns {Promise<{ source: string, bytes: Buffer, recipe: Recipe }>}
 */
async function readConfigRecipe(source, command, outcome) {
  let bytes;

  try {
    bytes = await readFile(source);
  } catch (error) {
    throw new Error(
      `${command} refused: the recipe given with --config, ${source}, could not be read: ${
        error instanceof Error ? error.message : String(error)
      }. ${outcome}`,
      { cause: error },
    );
  }

  let recipe;

  try {
    recipe = parseJSON(bytes.toString("utf8"), source);
  } catch (error) {
    if (!(error instanceof JSONParseError)) throw error;
    // #1157: what is wrong, and where, with no cause, because JSON.parse's message quotes the file.
    throw new Error(
      `${command} refused: ${source}, given with --config, cannot be parsed as JSON: ${error.problem}. ${outcome}`,
    );
  }

  try {
    validateRecipe(recipe);
  } catch (error) {
    throw new Error(
      `${command} refused: ${source}, given with --config, is not a valid recipe: ${(error instanceof
      Error
        ? error.message
        : String(error)
      ).replace(/\.$/, "")}. ${outcome}`,
      { cause: error },
    );
  }

  return { source, bytes, recipe: /** @type {Recipe} */ (recipe) };
}

/**
 * The package manager that launched Calavera, when it has a runner for
 * `vp create`, per the ADR-0010 amendment "The Launching Package Manager
 * Chooses the Runner" (#909). Its name is the text of `npm_config_user_agent`
 * before the first `/`, as Vite+ reads it for the same decision. Yarn counts
 * only at major version 2 or later. Calavera stops when Yarn 1 starts it
 * (ADR-0023), but a `yarn/1` user agent still reaches this function under npm,
 * whose project `.npmrc` `user-agent` sets the variable while npm_execpath names
 * npm, so the runner is then npm, which did start Calavera. Yarn sets its own
 * version in the user agent, so a value without one did not come from Yarn and
 * counts as an unrecognized launcher.
 *
 * @param {string | undefined} userAgent For example `yarn/4.18.1 npm/? node/v24.22.0 darwin arm64`.
 * @returns {PackageManager | undefined} `undefined` when the caller falls back to npm.
 */
export function launchingPackageManager(userAgent) {
  const [name, version = ""] = (userAgent ?? "").split("/", 2);

  switch (name) {
    case "npm":
    case "pnpm":
    case "bun":
      return name;
    case "yarn":
      // No leading major version gives Number(undefined), NaN, which is not >= 2.
      return Number(/^(\d+)\./.exec(version)?.[1]) >= 2 ? "yarn" : undefined;
    default:
      return undefined;
  }
}

/**
 * @param {string} runner
 * @param {PackageManager} runnerPackageManager The package manager Vite+ uses outside an existing project, and inside one where it detects none, unless one is forwarded or VP_PACKAGE_MANAGER is set.
 * @param {string} cwd
 * @param {VitePlusDetection} cwdDetection
 * @param {boolean} managed Whether `--managed` was given.
 * @param {{ source: string, recipe: Recipe }} [newRecipe] The recipe `--config` copies, and its absolute path.
 * @returns {string[]}
 */
function newProjectConfirmation(
  runner,
  runnerPackageManager,
  cwd,
  cwdDetection,
  managed,
  newRecipe,
) {
  return [
    "Calavera will run Vite+ to scaffold a new project:",
    `  Command: ${runner}`,
    `  Working directory: ${cwd}`,
    "- The runner may download Vite+ before it starts.",
    "- Vite+ asks its own questions (template, target directory, and the rest) unless the forwarded flags answer them. Calavera does not answer them.",
    `- Outside an existing project, Vite+ uses ${runnerPackageManager} as the project's package manager unless --package-manager is forwarded after --new.`,
    `- Inside an existing project, Vite+ uses the package manager it detects there unless --package-manager is forwarded. When that project's package.json has no packageManager or devEngines.packageManager field and its folder has no lockfile or package-manager configuration file that Vite+ reads (an .npmrc does not count), Vite+ detects none and uses ${runnerPackageManager}. Inside a monorepo, Vite+ uses the package manager it detects for the monorepo even when --package-manager is forwarded. A VP_PACKAGE_MANAGER environment variable overrides all of these.`,
    "- Vite+ installs the project's dependencies. This needs network access, can take minutes, and cannot be skipped.",
    "- If the target directory Vite+ is given is not empty, Vite+ may offer to remove its contents. That choice is Vite+'s.",
    "- Calavera's dry run does not preview what Vite+ writes, and Calavera does not undo it if the scaffold fails.",
    ...(cwdDetection.ancestor
      ? [
          `- The new project will sit inside another project: ${cwdDetection.ancestor.manifestPath} is ${cwdDetection.ancestor.status}.`,
        ]
      : []),
    ...(newRecipe === undefined
      ? []
      : [
          `- After Vite+ detection reports the scaffold as managed, Calavera copies ${newRecipe.source} into it as ${CONFIG_FILE}. Calavera does not apply the recipe.`,
        ]),
    "- After a successful scaffold, Calavera runs the --init agent bootstrap in the new directory.",
    managed
      ? "- Calavera keeps its recipe and its records in the project and manages its tooling."
      : "- The first apply installs the tooling and then removes Calavera's own files, including the recipe. To have Calavera manage the project, put --managed before --new. In a workspace that Calavera manages, apply keeps them.",
    // ADR-0026, Decision 4: the bootstrap follows the copied recipe for the Calavera skill.
    ...(newRecipe === undefined
      ? []
      : [
          recipeSelectsBootstrapSkill(newRecipe.recipe)
            ? `- The bootstrap installs the Calavera skill, because the recipe selects ${BOOTSTRAP_SKILL_ID}.`
            : `- The bootstrap does not install the Calavera skill, because the recipe does not select ${BOOTSTRAP_SKILL_ID}.`,
        ]),
  ];
}

/**
 * #1079: the one rule `init` and `--new` share for when Calavera cannot show a prompt. A set `CI`
 * counts, as it does for Vite+, because a CI job with a pseudo-terminal would otherwise wait on the
 * prompt forever.
 *
 * @returns {string[]} Each reason, empty when Calavera can ask.
 */
function cannotPromptReasons() {
  return [
    ...(process.stdin.isTTY ? [] : ["stdin is not a terminal"]),
    ...(process.env.CI ? ["CI is set"] : []),
  ];
}

/**
 * @param {CliOptions} options
 * @returns {string[]}
 */
function nonInteractiveReasons(options) {
  return [
    ...cannotPromptReasons(),
    ...((options.newArgs ?? []).includes("--no-interactive")
      ? ["--no-interactive was forwarded to vp create"]
      : []),
  ];
}

/** @param {string} statePath */
const stateInTheWay = (statePath) =>
  `${statePath} already exists, so the folder is not new to Calavera, and Calavera does not replace its records. Choose another folder.`;

/**
 * Finds the mode of the workspace a scaffold is in, and records that Calavera manages the project when
 * it does or when `--managed` was given (ADR-0035, Decision 3). It does not run the project's formatter,
 * because that may be what fails, and the next command that writes the state formats it.
 *
 * @param {string} target The scaffold.
 * @param {boolean} wantsManaged
 * @returns {Promise<boolean>} Whether Calavera manages the project.
 */
async function recordNewProjectMode(target, wantsManaged) {
  const kept = `Vite+ scaffolded ${target}, but Calavera stopped before it copied a recipe or ran the --init bootstrap`;
  const again = `remove ${target} and run ${wantsManaged ? "--managed --new" : "--new"} again`;
  const { mode, ...found } = await findProjectMode(target);
  if (mode === "unknown") {
    throw unknownModeError({ mode, ...found }, { stopped: kept, again });
  }
  if (mode === "not-managed") {
    if (!wantsManaged) return false;
    // A new monorepo is its own root. Any other root is a project that was there before.
    const { root } = await findProjectFolders(target);
    if (root !== (await realpath(target))) {
      throw new Error(
        `${kept}, because the scaffold belongs to the workspace ${root}, which Calavera does not manage, and one workspace has one mode. To set the project up without management, run --init in ${target}. For a project that Calavera manages, remove ${target}, and run --managed --new outside the workspace.`,
      );
    }
  }
  const statePath = join(target, STATE_FILE);
  try {
    await mkdir(dirname(statePath), { recursive: true });
    // `wx` creates the file and never replaces one.
    await writeFile(statePath, `${JSON.stringify({ version: 1, managed: true }, null, 2)}\n`, {
      flag: "wx",
    });
  } catch (error) {
    // A file at `.calavera` gives the same code, with that path.
    const { code, path } = /** @type {NodeJS.ErrnoException} */ (error);
    const isInTheWay = code === "EEXIST" && path === statePath;
    throw new Error(
      isInTheWay
        ? `${kept}: ${stateInTheWay(statePath)}`
        : `${kept}, because it could not record in ${statePath} that it manages the project: ${error instanceof Error ? error.message : String(error)}. Fix the cause, and then ${again}, because no other command records it.`,
      { cause: error },
    );
  }
  return true;
}

/**
 * `--new`: confirms, spawns `vp create` through the runner of the package
 * manager given before `--new`, else of the one that launched Calavera, else
 * npm, verifies that the scaffold is managed by Vite+, and runs the `--init`
 * bootstrap in it, as decided by ADR-0010.
 *
 * @param {CliOptions} options
 * @param {NewProjectRuntime} [runtime]
 * @returns {Promise<NewResult>}
 */
export async function newProject(options, runtime = {}) {
  const cwd = process.cwd();
  const forwardedArgs = options.newArgs ?? [];

  if (existsSync(join(cwd, "package.json"))) {
    throw new Error(
      [
        `--new refused: ${join(cwd, "package.json")} exists, so a project already exists here. --new only starts a project that does not exist yet. Run the agent bootstrap in this directory instead:`,
        ...supportedPackageManagers.map(
          (packageManager) => `  ${projectLocalCommandCatalog[packageManager].agentBootstrap}`,
        ),
        ...(options.managed ? [INIT_IS_NOT_MANAGED] : []),
      ].join("\n"),
    );
  }

  if (options.init) {
    throw new Error(
      "--new and --init cannot be combined: --new already runs the --init bootstrap after Vite+ scaffolds the project. Remove --init.",
    );
  }

  if (options.json) {
    throw new Error(
      "--new cannot be combined with --json: Vite+ writes its prompts and progress to the same output, which would corrupt the JSON result. Remove --json.",
    );
  }

  const directory = forwardedDirectory(forwardedArgs);
  const forwardedTarget = directory === undefined ? undefined : resolve(cwd, directory);
  if (options.managed && forwardedTarget !== undefined) {
    const statePath = join(forwardedTarget, STATE_FILE);
    if (await fileExists(statePath)) throw new Error(`--new refused: ${stateInTheWay(statePath)}`);
  }

  const env = runtime.env ?? process.env;
  const runnerPackageManager =
    options.packageManager ?? launchingPackageManager(env.npm_config_user_agent) ?? "npm";
  const vpCreateCommand = createVpCreateCommand(runnerPackageManager, forwardedArgs);
  const runner = formatShellCommand(vpCreateCommand);
  const recipe =
    options.newConfig === undefined
      ? undefined
      : await readNewProjectRecipe(resolve(cwd, options.newConfig));
  const confirmation = newProjectConfirmation(
    runner,
    runnerPackageManager,
    cwd,
    await detectVitePlus(cwd),
    options.managed === true,
    recipe,
  );

  if (options.dryRun) {
    return { command: "new", dryRun: true, confirmed: false, confirmation };
  }

  if (!options.assumeYes) {
    const reasons = nonInteractiveReasons(options);

    if (reasons.length > 0) {
      throw new Error(
        `--new refused: Calavera cannot ask for confirmation because ${reasons.join(", ")}. Preview the command with --dry-run, then confirm it by passing --yes before --new.`,
      );
    }

    note(confirmation.join("\n"), "Before Calavera runs vp create");
    const confirmed = await confirm({ message: "Run vp create now?", initialValue: false });

    exitIfCancel(confirmed);

    if (confirmed !== true) {
      return { command: "new", dryRun: false, confirmed: false, confirmation };
    }
  } else {
    for (const line of confirmation) {
      logger.info(line);
    }
  }

  // A forwarded --directory names the target, but it is still verified the
  // same way: its package.json must be new or changed by the spawn, so a
  // canceled scaffold cannot hand the bootstrap a project Vite+ never touched.
  const forwardedManifestBefore =
    forwardedTarget === undefined
      ? undefined
      : await readFileIfPresent(join(forwardedTarget, "package.json"));
  const before = forwardedTarget === undefined ? await snapshotManifests(cwd) : new Map();
  let exit;
  try {
    exit = await (runtime.spawnRunner ?? spawnInheritedRunner)({
      ...vpCreateCommand,
      cwd,
      env: vpCreateEnvironment(env),
    });
  } catch (error) {
    if (options.packageManager !== undefined) {
      throw error;
    }

    // The runner was not chosen by the user, so name how it was chosen and how to choose another (#909).
    throw new Error(
      `${error instanceof Error ? error.message : String(error)} No --package-manager came before --new, so Calavera chose ${runnerPackageManager}: the package manager that started Calavera, or npm when Calavera does not recognize that package manager. Pass --package-manager with npm, pnpm, yarn, or bun before --new to choose another runner.`,
      { cause: error },
    );
  }

  if (exit.exitCode !== 0) {
    throw new Error(
      `vp create through ${vpCreateCommand.command} ${describeRunnerExit(exit)} (run in ${cwd}). ${NEW_HARD_STOP_SUFFIX} ${cwd} may hold a partial scaffold that belongs to Vite+.${
        // Exit 127 means a shell did not find a command, which no cache change fixes.
        vpCreateCommand.command !== "npm" || exit.exitCode === 127 ? "" : ` ${NPM_STALE_CACHE_HINT}`
      }`,
    );
  }

  let candidates;
  if (forwardedTarget === undefined) {
    candidates = await scaffoldCandidates(cwd, before);
  } else {
    const manifestAfter = await readFileIfPresent(join(forwardedTarget, "package.json"));
    candidates =
      manifestAfter !== undefined && manifestAfter !== forwardedManifestBefore
        ? [forwardedTarget]
        : [];
  }
  const [target] = candidates;

  if (target === undefined) {
    const searched =
      forwardedTarget === undefined
        ? `${cwd} or its top-level directories`
        : `the forwarded --directory ${forwardedTarget}`;
    throw new Error(
      `vp create exited with code 0, but no new or changed package.json was found in ${searched}, so the scaffold was canceled or wrote no project. ${NEW_HARD_STOP_SUFFIX}`,
    );
  }

  if (candidates.length > 1) {
    throw new Error(
      `vp create exited with code 0, but more than one directory gained a new or changed package.json: ${candidates.join(", ")}. Calavera cannot tell which one Vite+ scaffolded. ${NEW_HARD_STOP_SUFFIX} Run the --init bootstrap in the scaffolded directory.${
        options.managed
          ? ` ${INIT_IS_NOT_MANAGED} For one, remove the scaffold and run --managed --new again.`
          : ""
      }`,
    );
  }

  const detection = await detectVitePlus(target);

  if (detection.status !== "managed") {
    const findings = vitePlusFindings(detection)
      .map((finding) => `${finding.kind}: ${finding.message}`)
      .join(" ");

    throw new Error(
      `vp create exited with code 0, but Vite+ detection on ${target} reports status ${detection.status}. ${findings} ${NEW_HARD_STOP_SUFFIX} ${target} may hold a partial scaffold that belongs to Vite+.`,
    );
  }

  // Before the recipe and the bootstrap, so a failure of either leaves a project that is managed.
  const managed = await recordNewProjectMode(target, options.managed === true);
  const recipePath = join(target, CONFIG_FILE);

  if (recipe) {
    try {
      // `wx` refuses to replace a recipe that is already in the target.
      await writeFile(recipePath, recipe.bytes, { flag: "wx" });
    } catch (error) {
      throw new Error(
        `Vite+ scaffolded ${target}${managed ? ", and Calavera recorded that it manages the project" : ""}, but Calavera could not copy ${recipe.source} to ${recipePath}: ${
          error instanceof Error && "code" in error && error.code === "EEXIST"
            ? `${recipePath} already exists`
            : error instanceof Error
              ? error.message
              : String(error)
        }. ${
          managed
            ? `It did not run the --init bootstrap. Save the recipe as ${recipePath}, and then run --init --config ${CONFIG_FILE} in ${target}.`
            : NEW_HARD_STOP_SUFFIX
        }`,
        { cause: error },
      );
    }
  }

  process.chdir(target);

  try {
    // The runner's package manager only fetched vite-plus; the bootstrap
    // detects the project's package manager from the scaffolded manifest.
    const bootstrap = await agentBootstrap({
      ...options,
      command: "agent-init",
      packageManager: undefined,
      // ADR-0026, Decision 3: the bootstrap follows the recipe validated before vp create ran. The
      // --config value may be relative to the folder --new started in, not to the scaffold.
      ...(recipe ? { bootstrapRecipe: { name: CONFIG_FILE, recipe: recipe.recipe } } : {}),
    });
    const nextSteps = recipeNextSteps(target, bootstrap.packageManager, { changeDirectory: true });

    return {
      command: "new",
      dryRun: false,
      confirmed: true,
      confirmation,
      target,
      bootstrap: { ...bootstrap, nextSteps },
      ...(recipe ? { recipe: { source: recipe.source, path: recipePath } } : {}),
    };
  } catch (error) {
    const packageManager =
      (await readPackageJSONIfPresent().then(detectPackageManager, () => undefined)) ?? "npm";

    throw new Error(
      `Vite+ scaffolded ${target}, but the Calavera agent bootstrap failed: ${
        error instanceof Error ? error.message : String(error)
      }. The scaffold is left in place${
        recipe ? `, and the recipe was copied to ${recipePath} and not applied` : ""
      }. Run the bootstrap in that directory: cd ${quoteShellToken(target)} && ${
        // ADR-0026, Decision 4: with a recipe, the retried bootstrap follows the copy. calaveraCommand
        // would drop --config for calavera.config.json, so the command is built with runnerCommand.
        recipe
          ? runnerCommand(
              projectLocalCommandCatalog[packageManager],
              [],
              ["--init", "--config", CONFIG_FILE],
            )
          : projectLocalCommandCatalog[packageManager].agentBootstrap
      }`,
      { cause: error },
    );
  } finally {
    process.chdir(cwd);
  }
}

/**
 * @param {unknown} value
 * @returns {never | void}
 */
function exitIfCancel(value) {
  if (isCancel(value)) {
    cancel("Setup cancelled");
    process.exit(0);
  }
}

/**
 * Prints what apply would replace, and what it would remove at its end, as the dry run does, and asks
 * once about all of it (ADR-0031, Decision 7, and ADR-0035, Decision 6). A cancel is a no. It does not
 * exit, because apply still has staged packages to remove.
 *
 * @param {import("./overwrites.js").Overwrite[]} overwrites
 * @param {import("./footprint-cleanup.js").ListedRemoval[]} removals
 */
async function confirmOverwrites(overwrites, removals) {
  if (overwrites.length > 0) {
    logger.warn("--force would replace these with Calavera's versions:");
    printSummaryLines(overwriteLines(overwrites, false));
  }
  if (removals.length > 0) {
    logger.warn(
      "Calavera does not manage this project, so once the tooling is installed, apply would remove its own files:",
    );
    printSummaryLines(removalLines(removals));
  }
  const planned = removals.filter(({ outcome }) => outcome === "planned").length;
  /** @param {string} verb @param {number} count */
  const all = (verb, count) => `${verb} ${count === 1 ? "it" : `all ${count}`}`;
  const answer = await confirm({
    message:
      overwrites.length > 0 && planned > 0
        ? `Replace ${overwrites.length} and remove ${planned}?`
        : `${overwrites.length > 0 ? all("Replace", overwrites.length) : all("Remove", planned)}?`,
    initialValue: false,
  });
  return answer === true;
}

/**
 * The text of the file at `path`, or undefined when there is none.
 *
 * @param {string} path
 */
async function textIfPresent(path) {
  return (await fileExists(path)) ? readFile(path, "utf8") : undefined;
}

/**
 * @param {{ json?: boolean, assumeYes?: boolean }} options
 * @returns {boolean}
 */
function canPrompt(options) {
  return !options.json && !options.assumeYes && Boolean(process.stdin.isTTY);
}

/** @type {import("./ai/artifact-inputs.js").AskForInput} */
function promptForArtifactInput({ artifact, name, ...request }) {
  return promptForInputValue(request, `${artifact}, ${name}`);
}

/**
 * Asks which manifest choice to act on (#430). Cancelling the prompt abandons, which writes
 * nothing.
 *
 * @type {import("./manifest-decision.js").AskForManifestChoice}
 */
async function askForManifestChoice(decision) {
  const choice = await select({
    message: manifestDecisionQuestion(decision),
    options: decision.options.map(({ choice: value, description }) => ({
      value,
      label: value,
      hint: description,
    })),
  });
  return isCancel(choice) ? "abandon" : /** @type {ManifestChoice} */ (choice);
}

/** @type {import("./stryker-options.js").AskForTestRunner} */
const askForTestRunner = {
  async testRunner({ runners, defaultId }) {
    const choice = await select({
      message: "Which test runner does the project use? Stryker runs the project's tests with it.",
      initialValue: defaultId,
      options: runners.map(({ id, label }) => ({
        value: id,
        label,
        hint: id === defaultId ? "default" : undefined,
      })),
    });
    exitIfCancel(choice);
    return typeof choice === "string" ? choice : defaultId;
  },
  async testFiles({ defaultTestFiles, validate }) {
    const answer = await text({
      message: `Which files does the project's test script pass to node --test? Separate the paths with spaces, and write each relative to the folder that holds package.json. Press Enter to use the files node --test runs by default, shown here.`,
      placeholder: defaultTestFiles.join(" "),
      validate: (value) => validate(testFilePaths(value ?? "")),
    });
    exitIfCancel(answer);
    return testFilePaths(typeof answer === "string" ? answer : "");
  },
};

/**
 * The paths in an answer to the test files prompt, separated by white space as node --test takes
 * them, and drops the quotes a shell script puts around a glob. Commas do not separate paths,
 * because a glob can hold them, as in `{test,spec}`.
 *
 * @param {string} answer
 */
function testFilePaths(answer) {
  return answer
    .split(/\s+/)
    .filter(Boolean)
    .map((path) => path.replace(/^(["'])(.*)\1$/, "$2"));
}

/** @type {import("./integration-inputs.js").AskForIntegrationInput} */
function promptForIntegrationInput({ integration, name, ...request }) {
  return promptForInputValue(request, `${integration}, ${name}`);
}

/**
 * Asks for one input value. With no default, nothing is suggested (#846).
 *
 * @param {{ prompt: string, defaultValue: string | undefined, error: string | undefined }} request
 * @param {string} label Who declares the input, such as "skill-protected-branch-guard, protectedBranch".
 * @returns {Promise<string>}
 */
async function promptForInputValue({ prompt, defaultValue, error }, label) {
  if (error) logger.warn(error);
  const answer = await text({
    message: `${prompt} (${label})`,
    ...(defaultValue ? { defaultValue, placeholder: defaultValue } : {}),
  });
  exitIfCancel(answer);
  return typeof answer === "string" ? answer : "";
}

/**
 * #998: init refuses a prompt it cannot show, as --new does, instead of letting the prompt end
 * when standard input closes, which exited 0 without a recipe, or print into --json output.
 *
 * @param {CliOptions} options
 * @param {string} question The prompt's message.
 * @param {string} remedy The sentence that names the flags that answer the prompt without asking it.
 * @param {string[]} [refusals] Reasons of the caller's own why the prompt cannot be asked, such as
 *   a flag that answers other prompts but not this one.
 */
function assertInitCanAsk(options, question, remedy, refusals = []) {
  const reasons = [
    ...(options.json ? ["--json was given, so the prompt would corrupt the JSON output"] : []),
    ...refusals,
    ...cannotPromptReasons(),
  ];
  if (reasons.length > 0) {
    throw new Error(
      `init refused: Calavera cannot ask "${question}" because ${reasons.join(", and ")}. ${remedy}`,
    );
  }
}

/**
 * The prompts `init` asks for its recipe and its apply confirmation, which `CliOptions.initPrompts`
 * replaces in tests (#1092).
 *
 * @typedef {{ select: typeof select, groupMultiselect: typeof groupMultiselect, confirm: typeof confirm }} InitPrompts
 */

const terminalInitPrompts = { select, groupMultiselect, confirm };

/**
 * @param {CliOptions} options
 * @returns {Promise<string>}
 */
async function promptForProfile(options) {
  // #940: --yes takes the default profile, as the package manager and integration prompts take
  // their defaults. Asking anyway left a run without a terminal to exit 0 with no recipe written.
  if (options.profile === undefined && options.assumeYes) {
    return defaultProfile;
  }

  if (options.profile === undefined) {
    assertInitCanAsk(
      options,
      "Choose a tooling profile",
      "Pass --yes to use the defaults, or answer it with --profile.",
    );
  }

  const selected =
    options.profile ??
    (await (options.initPrompts ?? terminalInitPrompts).select({
      message: "Choose a tooling profile",
      options: supportedProfiles.map((id) => ({
        value: id,
        label: titleCase(id),
        hint: `${profileDefaults[id]?.length ?? 0} default integrations`,
      })),
    }));

  exitIfCancel(selected);
  return typeof selected === "string" ? selected : defaultProfile;
}

/**
 * @param {CliOptions} options
 * @param {PackageManager} detectedPackageManager
 * @returns {Promise<PackageManager>}
 */
async function promptForPackageManager(options, detectedPackageManager) {
  if (options.packageManager === undefined && !options.assumeYes) {
    assertInitCanAsk(
      options,
      "Choose a package manager",
      "Pass --yes to use the defaults, or answer it with --package-manager.",
    );
  }

  const selected =
    options.packageManager ??
    (options.assumeYes
      ? detectedPackageManager
      : await (options.initPrompts ?? terminalInitPrompts).select({
          message: "Choose a package manager",
          initialValue: detectedPackageManager,
          options: recipePackageManagers.map((id) => ({
            value: id,
            label: id,
            hint: id === detectedPackageManager ? "detected" : undefined,
          })),
        }));

  exitIfCancel(selected);

  return assertSupportedPackageManager(
    typeof selected === "string" ? selected : detectedPackageManager,
  );
}

/**
 * @param {CliOptions} options
 * @param {string} profile
 * @returns {Promise<string[]>}
 */
async function promptForIntegrations(options, profile) {
  const defaults = profileDefaults[profile] ?? profileDefaults[defaultProfile] ?? [];

  if (options.integrations.length > 0) {
    return options.integrations;
  }

  if (options.assumeYes || options.profile) {
    return defaults;
  }

  const selected = await (options.initPrompts ?? terminalInitPrompts).groupMultiselect({
    message: "Choose integration packs",
    options: groupedPromptOptions(listIntegrationOptions(profile)),
    initialValues: defaults,
    required: true,
  });

  exitIfCancel(selected);

  if (
    !Array.isArray(selected) ||
    !selected.every((integration) => typeof integration === "string")
  ) {
    throw new Error("Selected integration values must be strings.");
  }

  return selected;
}

/**
 * @param {CliOptions} options
 * @returns {Promise<{ id: string, target?: string }[]>}
 */
async function promptForAiArtifacts(options) {
  if (options.aiArtifacts.length > 0 || options.assumeYes) {
    return options.aiArtifacts;
  }

  assertInitCanAsk(
    options,
    "Choose AI artifacts",
    "Pass --yes to use the defaults, or answer it with --ai-artifact.",
  );
  const artifactOptions = listAiArtifactOptions();
  const selected = await (options.initPrompts ?? terminalInitPrompts).groupMultiselect({
    message: "Choose AI artifacts",
    options: groupedPromptOptions(artifactOptions),
    initialValues: [],
    required: false,
  });

  exitIfCancel(selected);

  if (!Array.isArray(selected) || !selected.every((artifact) => typeof artifact === "string")) {
    throw new Error("Selected AI artifact values must be strings.");
  }

  /** @type {{ id: string, target?: string }[]} */
  const aiArtifacts = [];

  for (const id of selected) {
    const artifact = artifactOptions.find((option) => option.id === id);

    if (!artifact?.defaultTarget) {
      aiArtifacts.push({ id });
      continue;
    }

    // #990: recipe validation accepts only the artifact's target IDs, so the prompt offers those.
    const target = await (options.initPrompts ?? terminalInitPrompts).select({
      message: `Target for ${artifact.label}`,
      options: artifactTargetPromptOptions(artifact),
      initialValue: artifact.defaultTarget,
    });

    exitIfCancel(target);
    aiArtifacts.push({ id, target: typeof target === "string" ? target : artifact.defaultTarget });
  }

  return aiArtifacts;
}

/**
 * The question `init --apply` asks after its dry run, and names when it refuses to ask it.
 */
const APPLY_NOW_QUESTION = "Apply these Calavera-managed changes now?";

/**
 * What the recipe path holds before init writes: no file, the text init composed, or other text.
 *
 * @typedef {"none" | "identical" | "differs"} ExistingRecipe
 */

/**
 * Compares the file at the recipe path with the text init composed. Only a missing file counts as
 * none, so a recipe init cannot read stops init instead of being replaced unseen. A leading byte
 * order mark (BOM) and Windows line endings (`\r\n`) do not count as a difference, so a recipe
 * that Git for Windows checked out with CRLF line endings is left alone, as eject's `sameText`
 * counts them.
 *
 * @param {string} path The resolved recipe path.
 * @param {string} config The recipe path as the person gave it.
 * @param {string} configText
 * @returns {Promise<{ state: ExistingRecipe, text?: string }>} The state, and the text init
 *   compared when there is a file.
 */
async function existingRecipeState(path, config, configText) {
  let existing;
  try {
    existing = await readFile(path, "utf8");
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") {
      return { state: "none" };
    }
    throw new Error(
      `init could not read ${config} to compare it with the recipe it composed: ${
        error instanceof Error ? error.message : String(error)
      }. Calavera stopped before writing anything.`,
      { cause: error },
    );
  }
  const normalized = (/** @type {string} */ text) => withoutBom(text).replaceAll("\r\n", "\n");
  return {
    state: normalized(existing) === normalized(configText) ? "identical" : "differs",
    text: existing,
  };
}

/**
 * Writes init's recipe. Where init found no file, the write refuses one that appeared since, as
 * --new and apply's recipe copy do, so a recipe nobody compared is never replaced.
 *
 * @param {string} config The recipe path as the person gave it.
 * @param {string} configText
 * @param {ExistingRecipe} existingRecipe
 */
async function writeRecipeFile(config, configText, existingRecipe) {
  try {
    await writeFile(config, configText, existingRecipe === "none" ? { flag: "wx" } : {});
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
    throw new Error(
      `${config} appeared while init ran. init wrote nothing. Run init again to compare the recipe as it is now.`,
      { cause: error },
    );
  }
}

/**
 * #1247: C8 preserves local edits, so init replaces a recipe that differs from the one it composed
 * only after the person confirms in a terminal. A run that cannot ask stops before it writes, and
 * --yes does not answer this question, as --new never replaces a recipe. Declining keeps the file
 * and ends init without writing or applying anything.
 *
 * @param {CliOptions} options
 */
async function confirmRecipeReplacement(options) {
  const question = `${options.config} differs from the recipe init composed. Replace it and discard what it holds now?`;
  assertInitCanAsk(
    options,
    question,
    `Move or remove ${options.config}, or pass --config with another path.`,
    options.assumeYes ? ["--yes does not approve replacing a recipe"] : [],
  );
  const replace = await (options.initPrompts ?? terminalInitPrompts).confirm({
    message: question,
    initialValue: false,
  });
  if (replace !== true) {
    cancel(
      `Kept ${options.config}. init wrote nothing. To keep both recipes, run init again with --config and another path.`,
    );
    process.exit(0);
  }
}

/**
 * @param {CliOptions} options
 * @returns {Promise<InitResult>}
 */
export async function initRecipe(options) {
  const detection = await detectVitePlus(process.cwd());
  // #430: init writes the recipe before it applies, so a manifest choice that would not apply here
  // stops before anything is asked or written. That includes a choice where there is no decision,
  // because ignoring abandon would write and apply the recipe.
  if (options.apply) {
    const decision = manifestDecision(process.cwd(), detection);
    if (!decision && options.manifestChoice !== undefined) {
      throw manifestChoiceNotApplicableError(process.cwd(), detection);
    }
    if (decision && options.manifestChoice !== "create-here") {
      throw initApplyManifestChoiceError(decision);
    }
  }
  // #669: the recipe is formatted as apply formats it, so a Vite+ project's vp check accepts it. A
  // directory without a package.json of its own follows the parent's verdict, as apply does under
  // create-here (#961), whether or not init also applies (#1086).
  const configPath = relative(process.cwd(), resolve(options.config));
  const loadFormatter = projectFormatterLoader(process.cwd(), formatterVitePlusStatus(detection), {
    installDirectory: vitePlusInstallDirectory(detection),
  });
  // A formatter that cannot load, such as a parent whose vite-plus is not installed, stops init
  // here, before the wizard asks anything, but after the manifest-choice checks above, so a choice
  // init --apply refuses gets that refusal, not the vp install remedy (#1086).
  await generatedJSONFormatter(configPath, loadFormatter);

  if (!options.json) {
    console.clear();
    intro("Compose your Calavera tooling recipe");
  }

  const detectedPackageJSON = await readPackageJSONIfPresent();
  const detectedPackageManager = assertSupportedPackageManager(
    detectPackageManager(detectedPackageJSON) ?? "npm",
  );
  const profile = await promptForProfile(options);
  const packageManager = await promptForPackageManager(options, detectedPackageManager);
  const integrations = await promptForIntegrations(options, profile);
  const aiArtifacts = await promptForAiArtifacts(options);
  // The apply confirmation comes after the recipe is written, so refuse it before writing.
  if (options.apply && !options.assumeYes) {
    assertInitCanAsk(
      options,
      APPLY_NOW_QUESTION,
      "Pass --yes to apply after the dry run without asking, or remove --apply to only write the recipe.",
    );
  }
  // The recipe written below records every input, so apply neither asks again nor refuses it.
  // canPrompt ignores CI, so the wizard adds the #1079 rule. apply, eject, and
  // --init still use canPrompt alone, which is a known gap outside #1079.
  const interactive = canPrompt(options) && cannotPromptReasons().length === 0;
  const { recipe: recipeWithArtifactInputs, inputs: artifactInputs } = await resolveArtifactInputs(
    composeRecipe({
      profile,
      packageManager,
      tools: integrations,
      aiArtifacts,
    }),
    { ask: interactive ? promptForArtifactInput : undefined },
  );
  const { recipe: recipeWithIntegrationInputs, inputs: integrationInputs } =
    await resolveIntegrationInputs(recipeWithArtifactInputs, {
      ask: interactive ? promptForIntegrationInput : undefined,
    });
  // #890: the wizard hands its recipe to apply without a prompt, so it asks for the runner here.
  const { recipe } = await resolveStrykerTestRunner(
    recipeWithIntegrationInputs,
    resolveRecipeIntegrations(recipeWithIntegrationInputs),
    { ask: interactive ? askForTestRunner : undefined },
  );
  const validation = validateRecipeResponse(recipe);
  // explainRecipeResponse validates and throws, so a recipe that fails validation stops here,
  // before the write below (#1077).
  const explanation = explainRecipeResponse(recipe);

  // The text is the recipe init composed, never a recipe file read from disk, so a person's own
  // file is never reformatted.
  const configText = await formatGeneratedText(
    configPath,
    `${JSON.stringify(recipe, null, 2)}\n`,
    loadFormatter,
  );
  // #1220: the same check apply runs before its recipe write (#1208), so a link at the recipe path
  // never leads init's write outside the project. It runs in the dry run as well, as in apply, and
  // before init --apply reaches apply, so nothing is written. Init stopped before it wrote the
  // recipe, so each remedy tells the person to run init again, not apply.
  const recipePath = resolve(options.config);
  await assertRecipeWriteTarget(recipePath, process.cwd(), "init");
  // #1247: an identical recipe is left alone, and a differing one is replaced only with the
  // person's confirmation. The dry run asks nothing; its summary says init would replace the file.
  const { state: existingRecipe, text: comparedText } = await existingRecipeState(
    recipePath,
    options.config,
    configText,
  );
  if (existingRecipe === "differs" && !options.dryRun) {
    await confirmRecipeReplacement(options);
    // The prompt can wait while the person edits the file. The answer approved replacing the text
    // init compared, so a newer edit stops init instead of being discarded.
    const { text: currentText } = await existingRecipeState(recipePath, options.config, configText);
    if (currentText !== comparedText) {
      throw new Error(
        `${options.config} changed while init waited for an answer. init wrote nothing. Run init again to compare the recipe as it is now.`,
      );
    }
  }
  // ADR-0035, Decision 4: the recipe is written before apply runs, so an unknown mode stops init here.
  if (options.apply) await isManagedProject("run init --apply again");
  if (existingRecipe !== "identical" && !options.dryRun) {
    await writeRecipeFile(options.config, configText, existingRecipe);
  }

  if (!options.json) {
    note(initRecipeSummary(recipe, explanation, options.apply), "Recipe summary");
    printSummaryLines(
      initDefaultInputLines(artifactInputs, integrationInputs, options.config, options.apply),
    );
  }

  /** @type {ApplyResult | undefined} */
  let applyDryRun;
  /** @type {ApplyResult | undefined} */
  let applyResult;

  if (options.apply) {
    // ADR-0024, Decision 4: init has written the recipe by now, so the remedy for a refused
    // approval is apply's dry run, with the same --config. A dry run of init wrote no recipe, so
    // its stops name no command.
    const overwriteCommands = overwriteCommandsFor(
      recipe,
      options,
      "apply",
      options.manifestChoice === undefined ? [] : ["--manifest-choice", options.manifestChoice],
    );
    applyDryRun = await applyRecipeObject(recipe, {
      ...options,
      dryRun: true,
      assumeYes: true,
      packageManager,
      ...(options.dryRun ? {} : { overwriteCommands }),
    });

    if (!options.json) {
      printSummaryLines(initApplyDryRunLines(applyDryRun, { ...options, existingRecipe }));
    }

    const shouldApply =
      options.assumeYes ||
      (await (options.initPrompts ?? terminalInitPrompts).confirm({
        message: APPLY_NOW_QUESTION,
        initialValue: false,
      }));

    exitIfCancel(shouldApply);

    if (shouldApply && !options.dryRun) {
      // Install the artifact versions the approved dry run showed, not whatever the tag
      // resolves to now.
      applyResult = await applyRecipeObject(recipe, {
        ...options,
        dryRun: false,
        assumeYes: true,
        packageManager,
        approvedArtifacts: applyDryRun.autoInstalledArtifacts,
        // ADR-0029, Decision 6: the package copies the approved dry run computed.
        approvedPackageCopies: applyDryRun.packageCopies,
        // ADR-0031, Decision 7: an empty list approves no overwrite, although assumeYes is set.
        approvedOverwrites: applyDryRun.overwrites.map(({ kind, path, script, digest }) => ({
          kind,
          path,
          script,
          digest: String(digest),
        })),
        // ADR-0035, Decision 6: the mode and the removals the approved dry run showed.
        approvedManaged: applyDryRun.managed,
        approvedRemovals: approvedRemovalsOf(applyDryRun),
        overwriteCommands,
        approvalDryRun: options.force
          ? overwriteCommands.forceDryRun
          : overwriteCommands.plainDryRun,
      });
    }
  }

  if (!options.json) {
    outro(
      applyResult
        ? "Calavera recipe composed and applied."
        : `Calavera recipe ${initRecipeOutcome(options.dryRun, existingRecipe)}.`,
    );
  }

  return {
    command: "init",
    config: options.config,
    dryRun: options.dryRun,
    recipe,
    validation,
    explanation,
    artifactInputs,
    integrationInputs,
    existingRecipe,
    applyDryRun,
    applyResult,
  };
}

/**
 * The removals that a person approves with a dry run, as its plan would record them.
 *
 * @param {ApplyResult} dryRun
 * @returns {import("./apply-plan.js").PlannedRemoval[]}
 */
function approvedRemovalsOf({ removals = [] }) {
  return removals.flatMap((item) =>
    "digest" in item && item.digest !== undefined
      ? [{ kind: item.kind, path: item.path, digest: item.digest }]
      : [],
  );
}

/**
 * The word init's outro uses for what happened to the recipe file.
 *
 * @param {boolean} dryRun
 * @param {ExistingRecipe} existingRecipe
 */
function initRecipeOutcome(dryRun, existingRecipe) {
  if (dryRun) {
    return "previewed";
  }
  return existingRecipe === "identical" ? "unchanged" : "written";
}

/**
 * The removed toolchain integrations a recipe selects that the #431 warning covers: none unless
 * Vite+ manages the project. `removedToolchainWarnings` and `unknownIntegrationWarnings` both read
 * this, so a removed id gets exactly one of the two warnings.
 *
 * @param {Recipe} recipe
 * @param {VitePlusDetection} detection
 */
function vitePlusRemovedToolchainSelections(recipe, detection) {
  if (detection.status !== "managed") {
    return [];
  }

  const selected = new Set(recipe.integrations ?? []);
  return removedToolchainIntegrations.filter(({ id }) => selected.has(id));
}

/**
 * One warning for each JavaScript or TypeScript toolchain integration a recipe still selects in a
 * project Vite+ manages (#431). The removals (ADR-0002 to ADR-0006) made these ids unknown, so
 * apply refuses the recipe while `resolveRecipeIntegrations` drops them silently. Detection is the
 * same ADR-0001 function `inspect_project` reads; any status other than `managed` yields nothing.
 *
 * @param {Recipe} recipe
 * @param {VitePlusDetection} detection
 * @param {string} configPath
 * @returns {{ level: "warning", message: string }[]}
 */
export function removedToolchainWarnings(recipe, detection, configPath) {
  return vitePlusRemovedToolchainSelections(recipe, detection).map(({ id, provides }) => ({
    level: "warning",
    message: `${configPath} selects ${id}, a JavaScript and TypeScript ${provides} integration that Calavera removed. Vite+ manages this project (${detection.signal} signal at ${detection.manifestPath}) and provides ${provides}, so remove ${id} from ${configPath}; apply refuses the recipe until you do.`,
  }));
}

/**
 * One warning when a recipe names a profile that ADR-0011 removed (#1082), because apply's recipe
 * validation refuses it. The warning names the profile by its fixed key in
 * `removedProfileReplacements`, never by the recipe's text.
 *
 * @param {Recipe} recipe
 * @param {string} configPath
 * @returns {{ level: "warning", message: string }[]}
 */
export function removedProfileWarnings(recipe, configPath) {
  const removed = Object.entries(removedProfileReplacements).find(
    ([profile]) => profile === recipe.profile,
  );
  if (removed === undefined) {
    return [];
  }

  const [profile, replacement] = removed;
  return [
    {
      level: "warning",
      message: `${configPath} names the ${profile} profile, which Calavera removed (ADR-0011), so change profile to ${replacement} in ${configPath}; apply refuses the recipe until you do.`,
    },
  ];
}

/**
 * One warning for each integration id a recipe selects that the catalog does not hold, in any
 * project (#1082): apply's recipe validation refuses such a recipe whatever the Vite+ status. A
 * removed toolchain id that the #431 warning already covers gets no second warning. A removed id
 * is named by its catalog entry, with the ADR that removed it and ADR-0009's advice for a project
 * without Vite+; any other id is text from the person's file, so the warning names its position in
 * `integrations` instead of echoing it.
 *
 * @param {Recipe} recipe
 * @param {VitePlusDetection} detection
 * @param {string} configPath
 * @returns {{ level: "warning", message: string }[]}
 */
export function unknownIntegrationWarnings(recipe, detection, configPath) {
  const covered = new Set(
    vitePlusRemovedToolchainSelections(recipe, detection).map(({ id }) => id),
  );
  const known = new Set(integrationCatalog.map(({ id }) => id));
  /** @type {Set<string>} */
  const seen = new Set();
  /** @type {{ level: "warning", message: string }[]} */
  const warnings = [];

  for (const [index, id] of (recipe.integrations ?? []).entries()) {
    if (known.has(id) || covered.has(id) || seen.has(id)) {
      continue;
    }
    seen.add(id);

    const removed = removedToolchainIntegrations.find((integration) => integration.id === id);
    warnings.push({
      level: "warning",
      message: removed
        ? `${configPath} selects ${removed.id}, a JavaScript and TypeScript ${removed.provides} integration that Calavera removed (${removed.adr}). Vite+ provides ${removed.provides}, and a project without Vite+ runs vp create or vp migrate first (ADR-0009). Remove ${removed.id} from ${configPath}; apply refuses the recipe until you do.`
        : `${configPath} integrations[${index}] is not an integration Calavera knows, so remove it from ${configPath}; apply refuses the recipe until you do.`,
    });
  }

  return warnings;
}

/**
 * Checks the project in the current directory against the recipe at `options.config`. It writes
 * nothing and prompts for nothing, so tests call it in-process (#1148); the CLI prints the result
 * and sets the exit code. It reads the project phase from `deriveProjectPhase`, as artifacts doctor
 * does, so the two doctors agree about every artifact and about the phase (ADR-0020, Decision 5).
 * Classifying the managed files loads the project's formatter as apply does, which runs the
 * project's `vp fmt` in a Vite+ project without writing anything.
 *
 * Only a record the phase function or doctor cannot read, parse, or resolve stops doctor before it
 * classifies (ADR-0020, Decision 7 and Amendment 1): the result then has no `phase`. Every other
 * problem, such as a `package.json` that cannot be parsed in a workspace member, is a finding, and
 * doctor goes on.
 *
 * @param {Pick<CliOptions, "config" | "packageManager">} options
 * @param {import("./artifact-lifecycle.js").ArtifactServices} [services] The registry client the
 *   phase function reads the artifact cache with, offline; tests pass a stand-in.
 * @returns {Promise<DoctorResult>}
 */
export async function doctor(options, services = {}) {
  const hasConfig = await fileExists(options.config);
  const hasPackageJSON = await fileExists("package.json");
  /** @type {DoctorIssue[]} */
  const issues = [];
  /** @type {DoctorIssue[]} */
  const recipeIssues = [];
  /** @type {DoctorIssue[]} */
  const laterIssues = [];
  /** @param {unknown} error @returns {DoctorResult} */
  const stop = (error) => {
    // #1141 and #1206: a recipe or record doctor cannot read, parse, or resolve is an error issue
    // that stops doctor before it classifies, so `doctor --json` still prints a result for a CI
    // step to parse (ADR-0020 Amendment 1). The issue keeps the issues found before it and the
    // error's causes; a JSONParseError names the file and position without quoting it (#1157).
    issues.push(...recipeIssues, ...laterIssues, {
      level: "error",
      message: errorText(error),
      check: "records",
    });
    return { command: "doctor", ok: false, issues };
  };

  if (!hasPackageJSON) {
    issues.push({
      level: "warning",
      check: "project",
      message:
        "Missing package.json. apply creates one; when a manifest above this directory exists, apply asks whether to create one here, apply there, or stop.",
    });
  }

  // The phase function checks for a pending transaction first and then reads no record, so doctor
  // reads the state only without one.
  const pending = await fileExists(EJECT_TRANSACTION_PATH);

  /** @type {Recipe | undefined} */
  let recipe;
  /** @type {string | undefined} */
  let rootForRemedy;
  if (hasConfig) {
    const projectDirectory = process.cwd();
    try {
      // Doctor reads and resolves the recipe with its own readers before the phase function does,
      // so an unreadable recipe stops it with the error it has always given (ADR-0020, Decision 7).
      recipe = await readRecipe(options.config);
      const detection = await detectVitePlus(projectDirectory);
      /** @param {DoctorIssue["check"]} check @returns {(issue: { level: "error" | "warning", message: string }) => DoctorIssue} */
      const withCheck = (check) => (issue) => ({ ...issue, check });
      recipeIssues.push(
        // apply's validation checks the profile before the integrations, so doctor lists it first.
        ...removedProfileWarnings(recipe, options.config).map(withCheck("recipe")),
        ...removedToolchainWarnings(recipe, detection, options.config).map(withCheck("recipe")),
        ...unknownIntegrationWarnings(recipe, detection, options.config).map(withCheck("recipe")),
      );
      // #1140: right after validating the recipe, apply refuses a legacy entry that selects an
      // artifact with wiring or inputs (#1125), so doctor reports that refusal, with apply's
      // entries and its `artifacts migrate` remedy, before the findings whose remedy is to run
      // apply.
      const legacyRefusal = await legacyEntryRefusalHere(
        recipe.ai,
        "apply stops before writing anything",
      );
      if (legacyRefusal !== undefined) {
        recipeIssues.push({ level: "error", message: legacyRefusal, check: "recipe" });
      }
      const integrations = resolveRecipeIntegrations(recipe);
      const aiArtifacts = resolveAiArtifacts(recipe);
      // A root-only integration (catalog `appliesAt: "repository-root"`) and an artifact that
      // writes Git hooks apply at the repository root, so doctor run from a workspace member
      // reports apply's refusals (#925, #997, #1031). The phase function classifies the root-only
      // integration's files at the repository root.
      const rootOnly = integrations.some(({ appliesAt }) => appliesAt === "repository-root");
      const gitHookIds = gitHookArtifactIds(recipe);
      const repositoryRoot =
        rootOnly || gitHookIds.length > 0
          ? (findRepositoryRoot(projectDirectory) ?? projectDirectory)
          : projectDirectory;
      if (repositoryRoot !== projectDirectory) {
        rootForRemedy = repositoryRoot;
        // package.json is read only here. One that cannot be parsed is a finding, not a stop,
        // because it is not one of the records Decision 7 names (the 2026-11-24 drift item on
        // #1112), so doctor goes on to classify. resolveApplyPackageManager refuses a recipe
        // packageManager that Calavera does not support, as apply does, and that still stops.
        let packageJSON;
        try {
          packageJSON = await readPackageJSONIfPresent();
        } catch (error) {
          recipeIssues.push({
            level: "error",
            check: "repository-root",
            message:
              error instanceof JSONParseError
                ? `${error.message} doctor needs it to tell which package manager apply names for a root-only integration or an artifact that writes Git hooks.`
                : `package.json cannot be read (${/** @type {NodeJS.ErrnoException} */ (error).code ?? "an error without a code"}), so doctor cannot tell which package manager apply names for a root-only integration or an artifact that writes Git hooks.`,
          });
        }
        if (packageJSON !== undefined) {
          const packageManager = resolveApplyPackageManager(recipe, options, packageJSON);
          // apply stops at the first refusal; doctor reports both, so one run names every change
          // the recipe needs.
          for (const refusal of [
            rootOnlyIntegrationRefusal(integrations, projectDirectory, packageManager),
            gitHookArtifactRefusal(gitHookIds, projectDirectory, packageManager),
          ]) {
            if (refusal !== undefined) {
              recipeIssues.push({ level: "error", message: refusal, check: "repository-root" });
            }
          }
        }
      }

      // While a transaction is pending, doctor reads no record, file, or wiring, because the
      // rollback may still change them (owner decision 20).
      if (!pending) {
        if (
          integrations.some((integration) => integration.id === "varlock") &&
          !(await fileExists(VARLOCK_SCHEMA_PATH))
        ) {
          laterIssues.push({
            level: "warning",
            check: "managed-file",
            message: `Missing Varlock schema: ${VARLOCK_SCHEMA_PATH}. Run create-project-calavera apply to scaffold it.`,
          });
        }

        // ADR-0015, Decision 5: the hook blocks and Claude Code groups apply recorded, in the
        // words doctor has always used, remedies included (ADR-0020, Decision 4). An unreadable
        // state stops doctor here with its own error, before the phase function reads the state.
        // Each record is checked on its own, so each finding names the artifact it prints under.
        const selectedAiIds = new Set(aiArtifacts.map(({ id }) => id));
        const state = await readStateIfPresent().catch((error) => {
          throw new Error(`doctor cannot use ${STATE_FILE}.`, { cause: error });
        });
        for (const record of state.aiWiring) {
          for (const { level, message, detail } of await artifactWiringFindings({
            records: [record],
            selected: selectedAiIds,
            skillDirectoryFor: (id) => installedSkillDirectory(id, state.aiArtifacts),
          })) {
            laterIssues.push({
              level,
              message,
              check: "wiring",
              artifact: record.artifact,
              detail,
            });
          }
        }
      }
    } catch (error) {
      // ADR-0020, Decisions 1 and 5: a pending transaction wins over every other finding,
      // including a recipe doctor cannot read, parse, or resolve, so that recipe is then a finding
      // and both doctors report the phase pending-transaction.
      if (!pending) return stop(error);
      recipeIssues.push({ level: "error", message: errorText(error), check: "recipe" });
    }
  }

  // ADR-0025, Decision 9: an MCP configuration pinned to an earlier release, whose apply_recipe
  // can undo what this release does. Doctor reads no file while an eject transaction is pending,
  // because its rollback may still be changing these files.
  if (!pending) {
    for (const { message } of await earlierMcpPinFindings(
      recipe,
      mcpPinRemedyHere(options.config),
    )) {
      issues.push({ level: "warning", check: "project", message });
    }
  }

  let phase;
  try {
    phase = await deriveProjectPhase({
      config: options.config,
      registry: artifactRegistry(services),
    });
  } catch (error) {
    return stop(error);
  }

  const pendingMessage = pending
    ? (await pendingTransactionRemedy(options.config, "doctor", phase)).phaseLineMessage
    : undefined;
  const { phaseLine, issues: fromPhase } = phaseIssues(phase, {
    recipe,
    config: options.config,
    pendingMessage,
    repositoryRoot: rootForRemedy,
  });
  const [phaseIssue, ...items] = fromPhase;
  const allIssues = [
    /** @type {DoctorIssue} */ (phaseIssue),
    ...issues,
    ...recipeIssues,
    ...items,
    ...laterIssues,
  ];
  return {
    command: "doctor",
    ok: allIssues.every(({ level }) => level !== "error"),
    phase: phase.phase,
    phaseLine,
    issues: allIssues,
    artifacts: phase.artifacts.map(({ id, selected, condition, unrecordedFiles }) => ({
      id,
      selected,
      condition,
      unrecordedFiles: unrecordedFileEntries(id, unrecordedFiles, {
        recipe,
        config: options.config,
        isModeUnknown: phase.mode?.mode === "unknown",
      }),
    })),
    managedFiles: phase.managedFiles.map(({ path, integration, condition }) => ({
      path,
      integration,
      selected: true,
      condition,
    })),
    ...(pending ? { rollbackFiles: phase.rollbackFiles } : {}),
  };
}

/**
 * The managed files the recipe still selects, for clean. The integration options are validated
 * before the planner runs, so a recipe the person has to fix (#877) stays distinguishable from a
 * planner failure that the recipe did not cause, such as a missing packaged template. Both stop
 * clean and keep the underlying error as the cause.
 * @param {Integration[]} integrations
 * @param {Record<string, unknown> | undefined} integrationOptions
 * @param {string} configPath
 * @param {typeof plannedManagedFiles} [planner]
 */
export function planCleanManagedFiles(
  integrations,
  integrationOptions,
  configPath,
  planner = plannedManagedFiles,
) {
  try {
    if (
      integrationOptions !== undefined &&
      (typeof integrationOptions !== "object" ||
        integrationOptions === null ||
        Array.isArray(integrationOptions))
    ) {
      throw new TypeError("integrationOptions must be an object.");
    }
    if (integrations.some(({ id }) => id === GITHUB_REPOSITORY_CONTROLS_ID)) {
      const controls = normalizeGithubRepositoryControlsOptions(
        integrationOptions?.[GITHUB_REPOSITORY_CONTROLS_ID],
      );
      // Apply fills an omitted defaultBranch, but clean never does, so the recipe has to record it.
      if (controls.defaultBranch === undefined) {
        throw new Error(
          "integrationOptions.github-repository-controls.defaultBranch has no value. Record the repository's default branch there.",
        );
      }
    }
  } catch (error) {
    // Apply refuses the same recipe; clean keeps the cause and says where the recipe came from.
    throw new Error(
      `clean could not tell which managed files the recipe in ${configPath} still selects, so it removed nothing. Fix the recipe, then run clean again.`,
      { cause: error },
    );
  }

  try {
    return planner(integrations, integrationOptions);
  } catch (error) {
    throw new Error(
      `clean could not plan the managed files for the recipe in ${configPath}, so it removed nothing. The recipe passed clean's checks, so the cause is most likely in the Calavera installation, such as a missing or unreadable packaged template: read the cause below, then run clean again. If it persists, reinstall create-project-calavera or report the cause in a Calavera issue.`,
      { cause: error },
    );
  }
}

/**
 * Refuses a symbolic link at `.calavera`, where the state is written, or at `.calavera/tmp`, where
 * the apply plan is (#1258, #1599). A file where `.calavera` belongs holds no folder to check.
 */
async function refuseLinkedCalaveraFolders() {
  const root = dirname(STATE_FILE);
  await refuseLinkedArtifactFolders([root]);
  const stats = await stat(root).catch(() => undefined);
  if (stats?.isDirectory()) await refuseLinkedArtifactFolders([TRANSIENT_ROOT]);
}

/**
 * Stops a command that writes the state when a link there leads outside the project (#1434), or to no
 * file at all (ADR-0035, Decision 1).
 */
async function refuseStateLink() {
  await refuseFileLinksOutsideProject([STATE_FILE]);
  await refuseDanglingLink(STATE_FILE);
}

/**
 * Cleans the stale managed items, and then removes the apply plan an earlier dry run left, with
 * leftover temporary plan files, whatever the plan holds and whether or not the state exists
 * (ADR-0024, Decision 4). It also removes a plan an earlier release left, which it lists in
 * `changes`, and `.calavera/tmp/` when nothing else is in it (ADR-0030, Decision 9). A cancelled
 * clean keeps the plan, and `clean --dry-run` only reports it.
 *
 * @param {CliOptions} options
 * @returns {Promise<CleanResult>}
 */
async function clean(options) {
  const after = { removesFolder: false };
  const cleanHere = () => cleanProject(options, after);
  // A dry run writes nothing, so it takes no lock, as apply's does.
  if (options.dryRun) return cleanHere();
  // #1425: clean holds the artifact transaction lock from its first read of the state to its last
  // write, so no other command changes the state in between. The two checks of `cleanProject` also
  // come first here, because the lock is in the folder that they check.
  await refuseLinkedCalaveraFolders();
  await refuseStateLink();
  // Without a `.calavera` folder there is nothing to clean and no state to lose, so clean creates
  // no folder for a lock.
  const folder = await stat(dirname(STATE_FILE)).catch(() => undefined);
  if (!folder?.isDirectory()) return cleanHere();
  const result = await withArtifactTransactionLock(cleanHere);
  // The folder can go only once the lock in it is released.
  const leftover = after.removesFolder ? await removeEmptyCalaveraFolder() : undefined;
  if (leftover === undefined) return result;
  return {
    ...result,
    temporaryFolderLeftovers: [...(result.temporaryFolderLeftovers ?? []), leftover],
  };
}

/**
 * Removes `.calavera/` when nothing is in it, and returns what to report when that fails. rmdir
 * removes only an empty folder, so a folder that still holds something, or is already gone, stays as
 * it is.
 *
 * @returns {Promise<TemporaryFolderLeftover | undefined>}
 */
async function removeEmptyCalaveraFolder() {
  const folder = dirname(STATE_FILE);
  try {
    await rmdir(folder);
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (code !== "ENOTEMPTY" && code !== "EEXIST" && code !== "ENOENT") {
      return planLeftover(resolve(folder), "the .calavera folder the plan left empty", error);
    }
  }
  return undefined;
}

/**
 * What `clean` does in the working directory, while it holds the lock unless this is a dry run.
 *
 * @param {CliOptions} options
 * @param {{ removesFolder: boolean }} after Set when `clean` removes `.calavera/` if it is empty.
 * @returns {Promise<CleanResult>}
 */
async function cleanProject(options, after) {
  // #1258: clean rewrites the state file, so a linked `.calavera` stops every run, a dry run as
  // well, before clean reads the state through the link or removes the plan there.
  await refuseLinkedCalaveraFolders();
  // #1434: clean rewrites the state file through a link there, so a link that leads outside the
  // project stops every run before clean reads the state through it, as apply's check does.
  await refuseStateLink();
  /** @type {{ cancelled?: boolean }} */
  const outcome = {};
  // Read before the approval, so clean deletes only the folders its prompt names, as they were.
  let holders = await ejectHolderPaths();
  const listed = new Map(
    await Promise.all(
      holders.map(
        async (holder) => /** @type {const} */ ([holder, JSON.stringify(await namesUnder(holder))]),
      ),
    ),
  );
  const result = await cleanManagedItems(options, outcome, holders);
  if (outcome.cancelled) return result;

  // ADR-0024, Decision 4: like apply, clean reports what it cannot read or remove and still
  // finishes, because it has already removed the stale items and written the state by now.
  /** @type {TemporaryFolderLeftover[]} */
  let leftovers = [];
  /** @type {import("./apply-plan.js").PlanOnDisk} */
  let onDisk;
  try {
    onDisk = await readPlanOnDisk();
  } catch (error) {
    onDisk = { kind: "missing" };
    if (!options.dryRun) {
      leftovers.push(
        planLeftover(resolve(APPLY_PLAN_PATH), "the plan an earlier dry run wrote", error),
      );
    }
  }
  // A file or a link is the plan, which clean removes; anything else at its path stays.
  const removable = onDisk.kind === "file" || onDisk.kind === "link";
  /** @type {string | undefined} */
  let removedPlanPath;
  let oldPlans = await oldPlanPaths();
  let keptChangedHolder = false;
  if (options.dryRun) {
    if (removable) removedPlanPath = resolve(APPLY_PLAN_PATH);
  } else {
    const hadTransientFolder = await hasTransientFolder();
    // What an interrupted eject staged goes with the folder that holds it.
    /** @type {string[]} */
    const removedHolders = [];
    // A folder that changed while the prompt waited is not the one that was approved.
    const stillHolders = new Set(await ejectHolderPaths());
    for (const holder of holders) {
      try {
        const unchanged =
          stillHolders.has(holder) &&
          JSON.stringify(await namesUnder(holder)) === listed.get(holder);
        if (!unchanged) {
          if (await fileExists(holder)) {
            keptChangedHolder = true;
            leftovers.push({
              path: resolve(holder),
              reason:
                "It changed while the prompt waited, so clean kept it. Run clean again to see whether it still lists it.",
            });
          }
          continue;
        }
        await rm(holder, { recursive: true, force: true });
        removedHolders.push(holder);
      } catch (error) {
        leftovers.push(planLeftover(resolve(holder), "what an eject staged", error));
      }
    }
    holders = removedHolders;
    const removal = await deleteApplyPlan(onDisk);
    removedPlanPath = removal.removedPath;
    const oldRemoval = await removeOldPlanFiles(oldPlans);
    oldPlans = oldRemoval.removed;
    leftovers = [...leftovers, ...removal.leftovers, ...oldRemoval.leftovers];
    // A first dry run can have created `.calavera/` only to hold the plan (#606).
    after.removesFolder =
      removedPlanPath !== undefined || hadTransientFolder || oldPlans.length > 0;
  }
  const withLeftovers =
    leftovers.length > 0 ? { ...result, temporaryFolderLeftovers: leftovers } : result;
  if (removedPlanPath === undefined && oldPlans.length === 0 && holders.length === 0) {
    // A folder clean kept is not nothing to clean.
    return keptChangedHolder && result.message === NO_STATE_MESSAGE
      ? { ...withLeftovers, message: "No Calavera state found." }
      : withLeftovers;
  }

  const lines = [
    ...(removedPlanPath === undefined ? [] : [cleanPlanLine(options.dryRun)]),
    ...(oldPlans.length === 0 ? [] : [cleanOldPlanLine(options.dryRun, oldPlans)]),
    ...(holders.length === 0 ? [] : [cleanEjectHolderLine(options.dryRun, holders)]),
  ];
  return {
    ...withLeftovers,
    changes: [
      ...withLeftovers.changes,
      ...oldPlans.map((path) => ({ type: "delete", path, reason: OLD_PLAN_REASON })),
      ...holders.map((path) => ({ type: "delete", path, reason: EJECT_HOLDER_REASON })),
    ],
    ...(removedPlanPath === undefined ? {} : { removedPlanPath }),
    message: [
      result.message === NO_STATE_MESSAGE ? "No Calavera state found." : result.message,
      ...lines,
    ].join(" "),
  };
}

const NO_STATE_MESSAGE = "No Calavera state found. Nothing to clean.";

/**
 * @param {CliOptions} options
 * @param {{ cancelled?: boolean }} outcome Set to cancelled when the person declines.
 * @param {string[]} holders What an interrupted eject left, which clean asks about with the rest.
 * @returns {Promise<CleanResult>}
 */
async function cleanManagedItems(options, outcome, holders) {
  const hasState = await fileExists(STATE_FILE);
  const holderRemoval =
    holders.length > 0 ? `what an interrupted eject left in ${holders.join(", ")}` : "";
  const asks = !options.assumeYes && !options.dryRun;
  /**
   * Asks before clean removes `removals`, and records a refusal.
   *
   * @param {string[]} removals
   * @returns {Promise<CleanResult | undefined>} The result of a cancelled clean.
   */
  const refused = async (removals) => {
    const shouldClean = await confirm({ message: `Remove ${removals.join(" and ")}?` });
    if (shouldClean && !isCancel(shouldClean)) return undefined;
    outcome.cancelled = true;
    return { command: "clean", changes: [], wiringChanges: [], message: "Clean cancelled." };
  };

  const state = await readStateIfPresent();
  const managed = await isManagedProject("run clean again");
  // ADR-0035, Decision 4: a state in a project that Calavera does not manage lists tooling that belongs
  // to the person, so clean leaves all of it alone.
  if (!hasState || !managed) {
    const cancelled = asks && holderRemoval ? await refused([holderRemoval]) : undefined;
    if (cancelled) return cancelled;
    const note = `Calavera does not manage this project, so clean removes nothing that the state lists. To remove Calavera's own files and keep the tooling, run ${calaveraCommand(undefined, CONFIG_FILE, ["eject"])}.`;
    return {
      command: "clean",
      changes: [],
      wiringChanges: [],
      ...(hasState ? { message: note, note } : { message: NO_STATE_MESSAGE }),
    };
  }

  const recipe = (await fileExists(options.config))
    ? await readRecipe(options.config)
    : { integrations: [] };
  const integrations = resolveRecipeIntegrations(recipe);
  const selectedAiArtifacts = resolveAiArtifacts(recipe);
  // #1007: the base skill in `.agents/skills/calavera` is never stale, whether `--init` or a recipe
  // installed it, because it is Calavera's own artifact whatever the recipe selects (ADR-0017,
  // Decision 2). Only `eject` removes it.
  const expectedAiPaths = new Set(
    [...selectedAiArtifacts, ...resolveAiArtifacts(AGENT_BOOTSTRAP_SKILL_RECIPE)].flatMap(
      aiArtifactOutputPaths,
    ),
  );
  // #1119: by catalog ID, as apply records wiring, so a legacy entry that still selects a wired
  // artifact keeps that artifact's wiring and its state record, as doctor reads them (#1101).
  const selectedAiIds = new Set(selectedAiArtifacts.map(({ id }) => id));
  // #795: the files apply writes for this recipe, from apply's own planner, so a file that an
  // integration the recipe still selects writes is never stale. A separate list of file names
  // missed the github-repository-controls files, so clean would have deleted them.
  const plannedFiles = planCleanManagedFiles(
    integrations,
    recipe.integrationOptions,
    options.config,
  );
  const expectedFiles = new Set(plannedFiles.map(({ path }) => path));
  const staleFiles = managedFilesFromState(state).filter((file) => !expectedFiles.has(file.path));
  const staleAiArtifacts = state.aiArtifacts.filter(
    (artifact) => !expectedAiPaths.has(artifact.path),
  );
  /** @type {ManagedFileState[]} */
  const staleFilesSafeToRemove = [];
  /** @type {Array<ManagedFileState & { reason: string, skipReasons: CleanSkipReason[] }>} */
  const staleFilesWithLocalEdits = [];
  /** @type {AiArtifactState[]} */
  const staleAiArtifactsSafeToRemove = [];
  /** @type {Array<AiArtifactState & { reason: string, skipReasons: CleanSkipReason[] }>} */
  const staleAiArtifactsWithLocalEdits = [];

  for (const file of staleFiles) {
    if (!(await fileExists(file.path))) {
      staleFilesSafeToRemove.push(file);
      continue;
    }

    if (!file.hash) {
      staleFilesWithLocalEdits.push({
        ...file,
        reason:
          "Managed file has a record from an older Calavera without a hash, so clean cannot tell whether you edited it. Run create-project-calavera apply, then run clean again.",
        skipReasons: ["legacy-state"],
      });
      continue;
    }

    const installedHash = textHash(await readFile(file.path, "utf8"));

    if (installedHash === file.hash) {
      staleFilesSafeToRemove.push(file);
    } else {
      staleFilesWithLocalEdits.push({
        ...file,
        reason: `Managed file has local edits (installed=${installedHash}, state=${file.hash}). ${KEEP_YOUR_VERSION}`,
        skipReasons: ["local-edits"],
      });
    }
  }

  // #829 (owner decision of 2026-11-07): clean removes the wiring of an artifact the recipe no
  // longer selects under the same rules as apply, with the same planner. Only blocks and groups
  // that match the record are removed, and an edited one throws a conflict here, before anything
  // is listed or written, so clean never deletes a skill directory that recorded wiring still runs.
  // #838: clean formats its state and wiring before it removes anything, so when it removes
  // Calavera's .editorconfig, formatting stops if the removal would change the settings vp fmt uses.
  const loadFormatter = projectFormatterLoader(process.cwd(), undefined, {
    removesEditorConfig:
      staleFilesSafeToRemove.some(({ path }) => path === ".editorconfig") &&
      (await fileExists(".editorconfig")),
  });
  const wiringPlan = await planArtifactWiring({
    recipe,
    artifacts: [],
    previousRecords: state.aiWiring.filter(({ artifact }) => !selectedAiIds.has(artifact)),
    skillDirectoryFor: (id) => installedSkillDirectory(id, state.aiArtifacts),
    loadFormatter,
  });
  const changedWiringFiles = wiringPlan.files.filter(({ type }) => type !== "unchanged");

  for (const artifact of staleAiArtifacts) {
    if (!(await fileExists(artifact.path))) {
      staleAiArtifactsSafeToRemove.push(artifact);
      continue;
    }

    const installedHash = await hashAiInstall(artifact.type, artifact.path, artifact.target);

    if (installedHash !== artifact.hash) {
      staleAiArtifactsWithLocalEdits.push({
        ...artifact,
        reason: `AI artifact has local edits (installed=${installedHash}, state=${artifact.hash}). ${KEEP_YOUR_VERSION}`,
        skipReasons: ["local-edits"],
      });
      continue;
    }

    // A hook script or settings group that runs the artifact's scripts without a record, such as a
    // block whose markers the person deleted to keep it, would fail once the files are gone.
    // A link that cannot be followed, or a file Calavera cannot read, keeps the artifact for the
    // same reason: what it would run is unknown.
    const scan = await wiringFilesThatMention(artifact.path, wiringPlan.files);
    const kept = keptBecauseOfWiring(artifact.path, scan);
    if (kept.skipReasons.length > 0) {
      staleAiArtifactsWithLocalEdits.push({ ...artifact, ...kept });
      continue;
    }

    staleAiArtifactsSafeToRemove.push(artifact);
  }

  // #331: one builder for both returns below, so a kept artifact carries its category, type, and
  // name whether or not clean also removes something.
  const { files: keptFiles, artifacts: keptArtifacts } = cleanSkipChanges(
    staleFilesWithLocalEdits,
    staleAiArtifactsWithLocalEdits,
  );

  if (
    staleFilesSafeToRemove.length === 0 &&
    staleAiArtifactsSafeToRemove.length === 0 &&
    changedWiringFiles.length === 0
  ) {
    const cancelled = asks && holderRemoval ? await refused([holderRemoval]) : undefined;
    if (cancelled) return cancelled;
    return {
      command: "clean",
      wiringChanges: [],
      changes: [...keptFiles, ...keptArtifacts],
      message: [
        cleanHeadline({
          dryRun: options.dryRun,
          removed: 0,
          wiringFiles: 0,
          kept: staleFilesWithLocalEdits.length + staleAiArtifactsWithLocalEdits.length,
        }),
        keptSummary([...staleFilesWithLocalEdits, ...staleAiArtifactsWithLocalEdits]),
      ]
        .filter(isNotEmptyString)
        .join(" "),
    };
  }

  // A skipped item keeps its record, so the next clean still reports it, or removes it once the
  // person restores it.
  const keptFilePaths = new Set(staleFilesWithLocalEdits.map(({ path }) => path));
  const keptManagedFiles = managedFilesFromState(state).filter(
    (file) => expectedFiles.has(file.path) || keptFilePaths.has(file.path),
  );
  const keptAiPaths = new Set(staleAiArtifactsWithLocalEdits.map(({ path }) => path));
  // #838: formatted before clean asks for approval or removes anything, in the dry run as well, so
  // a formatter that cannot run, or a removal that would change its settings, stops clean first.
  const stateText = await formatStateText(
    {
      ...state,
      files: keptManagedFiles.map((file) => file.path),
      managedFiles: keptManagedFiles,
      aiArtifacts: state.aiArtifacts.filter(
        (artifact) => expectedAiPaths.has(artifact.path) || keptAiPaths.has(artifact.path),
      ),
      // The records of removed wiring describe text the files no longer hold.
      aiWiring: state.aiWiring.filter(({ artifact }) => selectedAiIds.has(artifact)),
    },
    true,
    loadFormatter,
  );

  if (asks) {
    const staleCount = staleFilesSafeToRemove.length + staleAiArtifactsSafeToRemove.length;
    const removals = [
      staleCount > 0 ? `${staleCount} stale Calavera-managed item(s)` : "",
      changedWiringFiles.length > 0
        ? `the wiring of artifacts the recipe no longer selects from ${changedWiringFiles.length} file(s)`
        : "",
      holderRemoval,
    ].filter(isNotEmptyString);
    const cancelled = await refused(removals);
    if (cancelled) return cancelled;
  }

  /** @type {Change[]} */
  const changes = [
    ...changedWiringFiles.map(({ path, type }) => ({
      type,
      path,
      action: /** @type {const} */ ("update"),
      ownership: /** @type {const} */ ("project"),
    })),
    ...staleFilesSafeToRemove.map((file) => ({ type: "delete", path: file.path })),
    ...keptFiles,
    ...staleAiArtifactsSafeToRemove.map((artifact) => ({
      type: "delete",
      path: artifact.path,
      category: "ai",
      aiType: artifact.type,
      name: artifact.name,
    })),
    ...keptArtifacts,
  ];
  const kept = keptSummary([...staleFilesWithLocalEdits, ...staleAiArtifactsWithLocalEdits]);

  if (!options.dryRun) {
    // The wiring goes first, so a failure part way never leaves a hook that runs a deleted script.
    await writeArtifactWiring(wiringPlan.files);

    for (const file of staleFilesSafeToRemove) {
      if (await fileExists(file.path)) {
        await unlink(await assertWorkspacePath(file.path, process.cwd(), "Managed file path"));
      }
    }

    for (const artifact of staleAiArtifactsSafeToRemove) {
      await rm(await assertWorkspacePath(artifact.path, process.cwd(), "AI artifact path"), {
        force: true,
        recursive: true,
      });
    }

    await replaceText(STATE_FILE, stateText);
  }

  return {
    command: "clean",
    dryRun: options.dryRun,
    changes,
    wiringChanges: wiringPlan.changes,
    message: [
      cleanHeadline({
        dryRun: options.dryRun,
        removed: staleFilesSafeToRemove.length + staleAiArtifactsSafeToRemove.length,
        wiringFiles: changedWiringFiles.length,
        kept: staleFilesWithLocalEdits.length + staleAiArtifactsWithLocalEdits.length,
      }),
      kept,
    ]
      .filter(isNotEmptyString)
      .join(" "),
  };
}

/**
 * `eject` (#678, ADR-0017, ADR-0033): removes Calavera's footprint from every folder of the project
 * and keeps the tooling it installed. The list, the check before removal, and the removal are in
 * `eject.js`; this function finds the folders and chooses how the person approves the list. A dry run
 * lists and changes nothing. An interactive run shows the list, with each item marked edited,
 * unedited, or "edits cannot be detected", and removes nothing until the person approves all of it. A
 * run that cannot ask refuses unless `--yes` is given. An approved run and `--yes` remove the same
 * items: every one on the list.
 * Every run also reports what it keeps for the person: footprint text it does not remove, the
 * `package.json` scripts and development dependency that call Calavera, a footprint in a folder that
 * is not part of the project, and each folder it could not read.
 *
 * @param {CliOptions} options
 * @param {EjectRuntime} [runtime]
 * @returns {Promise<EjectResult>}
 */
export async function ejectProject(options, runtime = {}) {
  const interactive = runtime.interactive ?? canPrompt(options);
  const refuse = !options.dryRun && !options.assumeYes && !interactive;
  assertEjectConfig(options.config);
  const start = await realpath(process.cwd());
  /** The folders that this run covers, and the recipe that `--config` adds. */
  const findCovered = async () => {
    const workspace = await findProjectFolders(start);
    const [cause] = workspace.unreadable;
    if (cause !== undefined) {
      // Without that file, `eject` cannot know which folders belong to the project.
      throw new Error(
        `${EJECT_WORDS.stopped}. ${cause.message.replace(/\.$/, "")}. Repair the file, then ${EJECT_WORDS.again}.`,
        { cause },
      );
    }
    const recipePath = await checkedRecipePath(start, options.config, {
      folders: workspace.folders,
      readRecipe,
    });
    // ADR-0033, Decision 2: a workspace without a record of Calavera's is ignored.
    const hasFootprint =
      recipePath !== undefined || (await holdsRecord(workspace.folders, EJECT_WORDS));
    const covered = hasFootprint
      ? workspace
      : { ...workspace, root: start, folders: [start], outside: [] };
    return { workspace, recipePath, ...covered };
  };
  const { workspace, recipePath, root, folders, outside } = await findCovered();
  // Read before anything is removed, so no failure here can hide what the run removed.
  const elsewhere = await ejectFootprintElsewhere({ ...workspace, root, outside });

  /** @param {string} folder */
  const nameOf = (folder) => relative(root, folder).split(sep).join("/") || ".";
  /** @type {import("./eject.js").Recovered} */
  let recovered = new Map();
  /** @type {import("./eject.js").EjectPlan[]} */
  let plans = [];
  /** @param {EjectResult["status"]} status @param {string} message @param {Map<import("./eject.js").EjectPlan, EjectResultItem[]>} [items] The items of each folder; as planned without it. */
  const result = async (status, message, items) => ({
    command: /** @type {const} */ ("eject"),
    dryRun: options.dryRun,
    status,
    message,
    folders: (
      await Promise.all(
        folders.map(async (folder) => {
          const plan = plans.find((candidate) => candidate.root === folder);
          const rolledBack = recovered.get(folder);
          return {
            directory: nameOf(folder),
            items:
              plan === undefined
                ? []
                : (items?.get(plan) ?? plan.items.map((item) => ejectResultItem(item, "planned"))),
            reported: plan?.reported ?? [],
            kept: plan?.kept ?? [],
            packageJson: await ejectPackageJsonReport(folder, root),
            ...(rolledBack === undefined ? {} : { rolledBackTransaction: rolledBack }),
          };
        }),
      )
    ).filter(hasEjectReport),
    elsewhere,
    keptFolders: workspace.unreadableFolders.map(({ directory, reason }) => ({
      directory: nameOf(directory),
      reason,
    })),
  });

  // ADR-0033, Amendment 1: a running command may still write what the list would name.
  await refuseRunningCommands(folders);
  // A dry run and a refused run write nothing, so they cannot recover a pending artifact
  // transaction, and without that recovery they cannot list the footprint (ADR-0017, Decision 7).
  const pending = (await foldersWithPendingTransaction(folders)).map((folder) =>
    posix.join(nameOf(folder), EJECT_TRANSACTION_PATH),
  );
  if (pending.length > 0 && options.dryRun) {
    throw new Error(
      `eject --dry-run stopped, because ${pending.join(" and ")} ${pending.length === 1 ? "records" : "each record"} a pending artifact transaction, and recovering it writes files. Run eject without --dry-run, in a terminal or with --yes, or any artifacts command in that folder, to recover it first, then run eject --dry-run again.`,
    );
  }
  if (pending.length > 0 && refuse) {
    return result(
      "refused",
      `${ejectRefusal(options)} ${pending.join(" and ")} also ${pending.length === 1 ? "records" : "each record"} a pending artifact transaction, which eject recovers before it lists anything; a run in a terminal or with --yes recovers it first.`,
    );
  }
  // Not even for a journal that arrived since the search above.
  if (!options.dryRun && !refuse) recovered = await recoverPendingTransactions(folders);
  const prefix = recoveredPrefix(folders, recovered);
  const list = () =>
    planEject(folders, {
      words: EJECT_WORDS,
      sources: {
        mcpLaunchCommands: mcpLaunchCommands(),
        guidanceTexts: (folder) => agentBootstrapTexts(projectFormatterLoader(folder)),
        loadFormatter: (folder) => projectFormatterLoader(folder)(),
      },
      ...(recipePath === undefined ? {} : { recipe: { root: start, path: recipePath } }),
    });
  /**
   * #612: what a rollback restored and removed is reported before the error that stops the run after
   * it, because the rollback already changed files.
   *
   * @param {() => Promise<void>} step
   */
  const afterRollback = async (step) => {
    try {
      await step();
    } catch (error) {
      if (prefix === "") throw error;
      throw new Error(`${prefix}${error instanceof Error ? error.message : String(error)}`, {
        cause: error,
      });
    }
  };
  let coveredAtList = folders;
  await afterRollback(async () => {
    // The rollback can put something else where the recipe was, and it removes a journal, which can be
    // all that made a folder a member. That folder stays on the list.
    if (recovered.size > 0) coveredAtList = (await findCovered()).folders;
    plans = await list();
    refuseProblems(plans);
  });

  const all = plans.flatMap(({ items }) => items);
  const count = all.filter(({ unreadable }) => unreadable === undefined).length;
  const unreadable = all.length - count;
  const listed = plans.filter(({ items }) => items.length > 0).length;
  const inFolders = folders.length > 1 ? ` in ${pluralizeCount(listed, "folder")}` : "";
  const scope =
    folders.length > 1
      ? ` The list covers the ${folders.length} folders of the workspace at ${root}${start === root ? "" : `, although you ran eject in ${nameOf(start)}`}.`
      : "";
  const keptRecords = plans.flatMap((plan) =>
    plan.keptRecords.map((path) => posix.join(nameOf(plan.root), path)),
  );
  const stillManaged =
    keptRecords.length > 0
      ? ` eject keeps ${keptRecords.join(" and ")}, for the reason below, so a part of Calavera stays in the project. Fix that, then run eject again.`
      : "";

  if (all.length === 0 && keptRecords.length === 0) {
    return result("nothing-to-do", `${prefix}eject found no Calavera footprint to remove here.`);
  }
  const left =
    unreadable > 0
      ? ` It cannot read ${pluralizeCount(unreadable, "item")}, and leaves ${unreadable === 1 ? "it" : "them"}.`
      : "";
  const summary = `eject would remove ${pluralizeCount(count, "item")}${inFolders}.${left}${scope}${stillManaged}`;
  if (options.dryRun) {
    return result("dry-run", `Dry run complete. Nothing was changed. ${summary}`);
  }
  if (refuse) return result("refused", `${ejectRefusal(options)}${scope}`);

  if (!options.assumeYes && count > 0) {
    const show =
      runtime.show ??
      ((lines) => {
        for (const { text } of lines) logger.info(text);
      });
    // The same list the dry run prints, so the approval covers exactly what it names. A rollback
    // has already changed files, so the list says so before the question (#612).
    show(ejectSummaryLines(await result("dry-run", `${prefix}${summary}`)));
    const ask =
      runtime.confirm ??
      (async (message) => {
        const answer = await confirm({ message });
        return answer === true && !isCancel(answer);
      });
    const approved = await ask(
      `Remove the ${pluralizeCount(count, "item")} listed above${inFolders}, including any marked edited?`,
    );
    if (!approved) {
      return result(
        "cancelled",
        prefix === ""
          ? "eject cancelled. Nothing was changed."
          : `eject cancelled. It first ${recoveredClauses(folders, recovered).join(", and ")}, and changed nothing else.`,
      );
    }
  }

  // These checks cover every folder before anything goes in any of them.
  await afterRollback(async () => {
    // Before the comparison, because what that command changed is not the reason to name.
    await refuseRunningCommands(folders);
    await assertUnchanged(plans);
    if (!isDeepStrictEqual((await findCovered()).folders, coveredAtList)) {
      throw new Error(
        `${EJECT_WORDS.stopped}, because the folders of the workspace changed since eject listed what it would remove. Run eject again to see the new list.`,
      );
    }
    const again = await list();
    refuseProblems(again);
    assertSameList(plans, again);
    // Once more, because the second list runs the project's formatter, which takes time. An edit made
    // meanwhile must stop the run too, and so must a command that started meanwhile.
    await refuseRunningCommands(folders);
    await assertUnchanged(plans);
  });
  /** @type {Map<import("./eject.js").EjectPlan, EjectResultItem[]>} */
  const done = new Map();
  for (const plan of plans)
    done.set(plan, ejectOutcomeItems(plan, await removeItems(plan, EJECT_WORDS)));

  // Counted from the list, so the message never counts what the person cannot see.
  const outcomes = [...done.values()].flat().map(({ outcome }) => outcome);
  const removed = outcomes.filter((outcome) => outcome === "removed").length;
  const notRemoved = outcomes.length - removed;
  // A run in a folder always covers that folder, also when the workspace holds no record anymore.
  const failedIn = plans
    .filter((plan) => done.get(plan)?.some(({ outcome }) => outcome !== "removed"))
    .map(({ root: folder }) => (folder === root ? "the workspace root" : nameOf(folder)));
  const headline = `${prefix}Removed ${pluralizeCount(removed, "item")}${inFolders}.`;
  if (notRemoved > 0 || keptRecords.length > 0) {
    const failures =
      notRemoved > 0
        ? ` ${pluralizeCount(notRemoved, "item")} could not be removed; each one says why below. Fix the cause, then run eject again${folders.length > 1 ? ` in ${failedIn.join(" and ")}` : ""}.`
        : "";
    return result("failed", `${headline}${failures}${stillManaged}`, done);
  }
  return result("ejected", headline, done);
}

/**
 * @param {import("./eject.js").EjectItem} item
 * @param {EjectResultItem["outcome"]} outcome
 * @param {string} [error]
 * @returns {EjectResultItem}
 */
function ejectResultItem(item, outcome, error) {
  return { ...visibleItem(item), outcome, ...(error === undefined ? {} : { error }) };
}

/**
 * The items of one folder with what the run did to each, in the order of the list. What the run
 * created, such as `.calavera/tmp/` for staging, is in no list, but a failure to remove it is shown.
 *
 * @param {import("./eject.js").EjectPlan} plan
 * @param {import("./eject.js").EjectOutcome} outcome
 * @returns {EjectResultItem[]}
 */
function ejectOutcomeItems(plan, { removed, failed, skipped }) {
  /** @type {Map<import("./eject.js").EjectItem, EjectResultItem>} */
  const done = new Map([
    ...removed.map((item) => /** @type {const} */ ([item, ejectResultItem(item, "removed")])),
    ...failed.map(
      ({ item, error }) =>
        /** @type {const} */ ([item, ejectResultItem(item, "failed", error.message)]),
    ),
    ...skipped.map(
      ({ item, reason }) => /** @type {const} */ ([item, ejectResultItem(item, "skipped", reason)]),
    ),
  ]);
  const listed = plan.items.flatMap((item) => done.get(item) ?? []);
  const unlisted = failed.filter(({ item }) => !plan.items.includes(item));
  return [...listed, ...unlisted.flatMap(({ item }) => done.get(item) ?? [])];
}

/**
 * Whether a folder has anything to say. The others are left out of the result.
 *
 * @param {EjectFolderResult} folder
 */
function hasEjectReport({ items, reported, kept, packageJson: manifest, rolledBackTransaction }) {
  return (
    items.length > 0 ||
    reported.length > 0 ||
    kept.length > 0 ||
    manifest.scripts.length > 0 ||
    manifest.devDependency !== undefined ||
    manifest.problem !== undefined ||
    rolledBackTransaction !== undefined
  );
}

/**
 * The `package.json` of a folder, which `eject` only reads for its reports. A file that cannot be
 * read stops nothing here, because `eject` never writes it; the report says why it is missing. The
 * search for the folders of the project has already stopped when it needed the file.
 *
 * @param {string} directory
 * @returns {Promise<{ manifest: PackageJSON, problem?: string }>}
 */
async function readEjectPackageJSON(directory) {
  try {
    const manifest = await readJSON(join(directory, "package.json"));
    return isPlainObject(manifest)
      ? { manifest }
      : { manifest: {}, problem: "package.json does not hold a JSON object" };
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return { manifest: {} };
    return {
      manifest: {},
      problem: `package.json could not be read (${error instanceof Error ? error.message : String(error)})`,
    };
  }
}

/**
 * Why `eject` refuses a run that cannot ask, and how to go on.
 *
 * @param {CliOptions} options
 */
function ejectRefusal(options) {
  const reasons = [
    ...(options.json ? ["--json is set"] : []),
    ...(process.stdin.isTTY ? [] : ["stdin is not a terminal"]),
  ];
  return `eject cannot ask for confirmation because ${reasons.length > 0 ? reasons.join(" and ") : "it is not running interactively"}, so it changed nothing. Run eject in a terminal to review and approve the list, or pass --yes to remove everything on the list, including files you edited.`;
}

/**
 * The scripts in `package.json` that run Calavera, and the `create-project-calavera` development
 * dependency with the command that removes it for the project's package manager, or `vp remove`
 * when Vite+ manages the project. `eject` reports them and never writes `package.json` (ADR-0017,
 * Decision 4).
 *
 * @param {string} directory A folder of the project.
 * @param {string} root The root of the project, whose package manager a member uses.
 * @returns {Promise<EjectFolderResult["packageJson"]>}
 */
async function ejectPackageJsonReport(directory, root) {
  const { manifest: packageJSON, problem } = await readEjectPackageJSON(directory);
  if (problem !== undefined) {
    return {
      scripts: [],
      problem: `${problem}, so eject cannot report the scripts or the development dependency that call Calavera. eject never changes package.json; fix it and run eject again to see them.`,
    };
  }
  const scripts = Object.entries(packageJSON.scripts ?? {}).flatMap(([name, value]) =>
    typeof value === "string" && scriptRunsCalavera(value) ? [{ name, value }] : [],
  );
  const devDependencies = isPlainObject(packageJSON.devDependencies)
    ? packageJSON.devDependencies
    : {};
  const name = packageJson.name;
  if (!Object.hasOwn(devDependencies, name)) {
    return { scripts };
  }
  const packageManager =
    detectPackageManager(packageJSON, directory) ??
    detectPackageManager((await readEjectPackageJSON(root)).manifest, root) ??
    "npm";
  const command = devDependencyRemoveCommand(packageManager, await detectVitePlus(directory), [
    name,
  ]);
  return { scripts, devDependency: { name, removeCommand: formatCommand(command) } };
}

/**
 * The footprint in folders that are not part of the project, which `eject` names so the person can
 * run it there too: a folder that a workspace root lists but that `findProjectFolders` left out, and
 * the root of the Git repository (ADR-0033, Decision 2).
 *
 * @param {import("./workspace-folders.js").ProjectFolders} project
 * @returns {Promise<EjectResult["elsewhere"]>}
 */
async function ejectFootprintElsewhere({ root, folders, outside }) {
  const repositoryRoot = findRepositoryRoot(root);
  const locations = [...outside];
  if (
    repositoryRoot !== undefined &&
    ![...folders, ...outside.map(({ directory }) => directory)].includes(repositoryRoot)
  ) {
    locations.unshift({
      directory: repositoryRoot,
      reason: "it is the root of the Git repository, and its workspace does not list this project",
    });
  }
  /** @type {EjectResult["elsewhere"]} */
  const elsewhere = [];
  for (const { directory, reason } of locations) {
    const paths = await footprintIn(directory);
    if (paths.length > 0) {
      elsewhere.push({ directory: relative(root, directory).split(sep).join("/"), reason, paths });
    }
  }
  return elsewhere;
}

/**
 * The skip changes for the stale managed files and artifacts clean keeps, each with its reason.
 *
 * @param {Array<{ path: string, reason: string, skipReasons: CleanSkipReason[] }>} files
 * @param {Array<AiArtifactState & { reason: string, skipReasons: CleanSkipReason[] }>} artifacts
 * @returns {{ files: Change[], artifacts: Change[] }}
 */
function cleanSkipChanges(files, artifacts) {
  return {
    files: files.map(({ path, reason, skipReasons }) => ({
      type: "skip",
      path,
      reason,
      skipReasons,
    })),
    artifacts: artifacts.map(({ path, type, name, reason, skipReasons }) => ({
      type: "skip",
      path,
      category: "ai",
      aiType: type,
      name,
      reason,
      skipReasons,
    })),
  };
}

// What to do about a stale item clean keeps because it was edited.
const KEEP_YOUR_VERSION =
  "Clean keeps your version. To have clean remove it, restore the content Calavera wrote, or delete it yourself.";

/**
 * For each reason clean keeps a stale item, the words for the summary: why, for one item and for
 * several, then what to do. `several` is left out where the words for one item fit several too.
 * Each kept item's own `reason` names the exact file, link, or hash.
 *
 * @type {Record<CleanSkipReason, { one: string, several?: string, action: string }>}
 */
const KEPT_SUMMARY = {
  "local-edits": {
    one: "it has local edits",
    several: "each has local edits",
    action:
      "Clean keeps your version. To have clean remove an item, restore the content Calavera wrote, or delete the item yourself.",
  },
  "legacy-state": {
    one: "its record, from an older Calavera, has no hash",
    several: "each record, from an older Calavera, has no hash",
    action: "Run create-project-calavera apply, then run clean again.",
  },
  "still-mentioned": {
    one: "a hook script or Claude Code settings file still mentions it",
    several: "a hook script or Claude Code settings file still mentions each of them",
    action:
      "Remove the lines or groups that run them from the files each item's reason names, then run clean again.",
  },
  "unfollowable-link": {
    one: "a hook is a symbolic link that Calavera cannot follow",
    action: "Repair or remove the links each item's reason names, then run clean again.",
  },
  unreadable: {
    one: "Calavera cannot read a hook script or settings file that may run it",
    several: "Calavera cannot read a hook script or settings file that may run them",
    action: "Make the files each item's reason names readable, then run clean again.",
  },
};

/**
 * One sentence for each reason clean kept stale items: which items, why, and what to do. Empty
 * when clean kept nothing.
 *
 * @param {{ path: string, skipReasons: CleanSkipReason[] }[]} keptItems
 */
function keptSummary(keptItems) {
  return Object.entries(KEPT_SUMMARY)
    .map(([code, { one, several, action }]) => {
      const paths = keptItems
        .filter(({ skipReasons }) => skipReasons.includes(/** @type {CleanSkipReason} */ (code)))
        .map(({ path }) => path);
      if (paths.length === 0) return "";
      return `Kept ${paths.join(", ")}, because ${paths.length === 1 ? one : (several ?? one)}. ${action}`;
    })
    .filter(isNotEmptyString)
    .join(" ");
}

/**
 * Why clean keeps an unedited stale artifact that its scan of the hook scripts and settings files
 * cannot rule out as still running, with what to do for each reason. No reasons when nothing
 * mentions the artifact.
 *
 * @param {string} artifactPath
 * @param {Awaited<ReturnType<typeof wiringFilesThatMention>>} scan
 * @returns {{ reason: string, skipReasons: CleanSkipReason[] }}
 */
function keptBecauseOfWiring(artifactPath, { mentions, unresolved, unreadable }) {
  /** @type {CleanSkipReason[]} */
  const skipReasons = [];
  /** @type {string[]} */
  const sentences = [];
  if (mentions.length > 0) {
    skipReasons.push("still-mentioned");
    sentences.push(
      `${mentions.join(" and ")} still mention${mentions.length === 1 ? "s" : ""} ${artifactPath} after clean, so deleting it would break what runs there. Remove those lines or groups, then run clean again.`,
    );
  }
  if (unresolved.length > 0) {
    const one = unresolved.length === 1;
    skipReasons.push("unfollowable-link");
    sentences.push(
      `${unresolved.join(" and ")} ${one ? "is a symbolic link" : "are symbolic links"} that Calavera cannot follow, so it cannot tell whether ${one ? "it runs" : "they run"} ${artifactPath}. Repair or remove ${one ? "that link" : "those links"}, then run clean again.`,
    );
  }
  if (unreadable.length > 0) {
    const one = unreadable.length === 1;
    skipReasons.push("unreadable");
    sentences.push(
      `Calavera cannot read ${unreadable.map(({ path, code }) => `${path} (${code})`).join(" and ")}, so it cannot tell whether ${one ? "it runs" : "they run"} ${artifactPath}. Make ${one ? "that file" : "those files"} readable, then run clean again.`,
    );
  }
  return { reason: sentences.join(" "), skipReasons };
}

export function formatHelp() {
  return `create-project-calavera ${packageJson.version}

Usage:
  create-project-calavera [command] [options]

Commands:
  init                 Compose calavera.config.json interactively or from flags
  agent-init           Bootstrap agent guidance, MCP notes, and the Calavera skill
                       (with --config, only when the recipe selects skill-calavera)
  bootstrap            Alias for agent-init
  apply                Apply the recipe in calavera.config.json. In a project that
                       Calavera does not manage, apply then removes Calavera's
                       own files, the recipe included
  doctor               Check whether Calavera-managed files are present
  update               Re-apply the recipe in calavera.config.json (managed projects only)
  clean                Remove stale Calavera-managed files and wiring when safe
  eject                Remove Calavera's own files and keep the tooling it installed
  artifacts install    Install exact package-backed artifact selections
  artifacts status     Inspect locked artifacts offline by default
  artifacts doctor     Check installed artifacts and local edits
  artifacts migrate    Convert legacy recipe paths to stable artifact IDs
  artifacts update     Update one artifact ID, or every artifact with --all
                       (install, migrate, and update work only in managed projects)
  help                 Show this help

Options:
  --init               Bootstrap agent guidance, MCP notes, and the Calavera skill
                       (with --config, only when the recipe selects skill-calavera)
  --new [args]         Scaffold a new project with vp create, then run --init there
                       Every token after --new goes to vp create unchanged
  --managed            Before --new: Calavera keeps its recipe and records in the new
                       project and manages its tooling. Nothing else creates a
                       managed project
  --dry-run            Preview writes. For apply and update, a recipe that selects
                       an artifact, or a run that would replace something with
                       --force or remove something, writes only in
                       .calavera/tmp/, the plan the next apply uses; any other
                       dry run only deletes an earlier plan
  --apply              Preview and optionally apply after composing a recipe
  --config <path>      Recipe path, defaults to calavera.config.json
                       Before --new: copy this recipe into the new project
                       With apply or update in a managed project: copy a recipe
                       from outside the project into it
                       With --init, agent-init, or bootstrap: install the Calavera skill
                       only when this recipe selects skill-calavera
  --package-manager    npm, pnpm, yarn, or bun
  --profile            default or minimal; --yes without it uses default
  --tool <id>          Add an integration by id or label; repeatable
                       With apply: add it to the recipe's integrations, then apply
  --ai-artifact <id>   Add a bundled AI artifact; repeatable
  --tag <channel>      Artifact release channel: latest (default) or next
  --all                Update every selected artifact
  --check-updates      Allow artifacts status to query the registry
  --mcp-harness <host> claude-code, codex, cursor, opencode, or skip
  --json               Print JSON output
  --yes                Use defaults and skip prompts; eject --yes removes
                       everything eject --dry-run lists, edited files
                       included, in every folder of the workspace; init --yes
                       never replaces a calavera.config.json that differs
  --no-install         Write files without installing dependencies during apply
  --force              With apply, update, or init --apply: replace the managed
                       files, AI artifacts, and package.json scripts that apply
                       would otherwise stop on or keep as your own. Your version
                       is lost unless you save a copy first; --dry-run --force
                       lists each one
  --manifest-choice <choice>
                      Without a package.json here but with one above: create-here,
                      apply-at-ancestor, or abandon
  -h, --help           Show this help

Agent-first setup:
  npm create project-calavera -- --init
  pnpm dlx create-project-calavera --init
  yarn dlx create-project-calavera --init
  bunx create-project-calavera --init

MCP-first workflow:
  1. Run the agent bootstrap command above from the project root.
  2. Choose exactly one project-local MCP host when prompted, or skip for manual setup.
  3. Reload or restart the agent session if required by your MCP host.
  4. Confirm these tools are visible before composing a recipe:
     inspect_project, artifact_status, list_profiles, list_integrations,
     describe_integration, list_ai_artifacts, list_baseline_targets,
     describe_baseline_target, search_baseline_features,
     recommend_baseline_target, compose_recipe, validate_recipe,
     explain_recipe, dry_run_apply, apply_recipe.

Package-runner syntax:
  npm create needs -- before Calavera flags, for example:
    npm create project-calavera -- --init
    npm create project-calavera apply -- --dry-run

  Direct binary launchers do not need an extra -- before Calavera flags:
    npx --package create-project-calavera@${packageJson.version} create-project-calavera --help
    npx --package create-project-calavera@${packageJson.version} create-project-calavera --init

  MCP launch commands run create-project-calavera-mcp directly; do not add --help
  or inspect npm cache internals as a substitute for MCP setup.

  Calavera only writes project-local MCP config. Global host config is manual.`;
}

function printHelp() {
  console.info(formatHelp());
}

/**
 * Logs each summary line with the logger method its level names.
 *
 * @param {import("./summary-lines.js").SummaryLine[]} lines
 */
function printSummaryLines(lines) {
  for (const { level, text } of lines) {
    logger[level](text);
  }
}

/**
 * @param {CommandResult} result
 * @param {boolean} [asJSON]
 * @param {{ dryRun?: boolean, noInstall?: boolean }} [command] The options the command ran with,
 * where its result does not record them.
 */
function printResult(result, asJSON = false, { dryRun: commandDryRun = false, noInstall } = {}) {
  if (asJSON) {
    console.info(JSON.stringify(result, null, 2));
    return;
  }

  if (result.command === "doctor") {
    for (const { level, message } of doctorReportLines(result)) {
      logger[level](message);
    }
    return;
  }

  if (result.command === "clean") {
    for (const { text } of cleanSummaryLines(result, result.dryRun ?? commandDryRun)) {
      logger.info(text);
    }
    return;
  }

  if (result.command === "eject") {
    for (const { text } of ejectSummaryLines(result)) {
      logger.info(text);
    }
    return;
  }

  if (result.command === "new") {
    if (result.dryRun) {
      logger.info("Calavera --new dry run. Nothing was run and no files were changed.");

      for (const line of result.confirmation) {
        logger.info(line);
      }
      return;
    }

    if (!result.bootstrap) {
      logger.info("Canceled. vp create was not run and no files were changed.");
      return;
    }

    logger.success(`Vite+ scaffolded ${result.target}. Vite+ detection: managed.`);

    if (result.recipe) {
      logger.success(`Copied ${result.recipe.source} to ${result.recipe.path}.`);
    }

    logger.info("");
    printResult(result.bootstrap);
    return;
  }

  if (result.command === "agent-init") {
    if (result.dryRun) {
      logger.info("Calavera agent bootstrap dry run complete. No files were changed.");
    } else {
      logger.success("Calavera agent bootstrap complete.");
    }

    // #601: labeled groups separated by blank lines. Each file appears once, under Changes; the
    // prompt stands alone between blank lines, without a prefix or indent, so it copies whole.
    const changeLines = result.changes.flatMap((change) => {
      const line = formatAgentBootstrapChange(change, result.dryRun);
      return line ? [`  ${line}`] : [];
    });

    if (changeLines.length > 0) {
      logger.info("");
      logger.info("Changes:");
      for (const line of changeLines) logger.info(line);
    }

    if (result.pointers.length > 0) {
      logger.info("");
      logger.info("Notes:");
      for (const pointer of result.pointers) logger.info(`  ${pointer}`);
    }

    // #602: the steps come first, so `cd` is read before the prompt that is used inside the project.
    logger.info("");
    logger.info("Next steps:");

    for (const line of result.nextSteps) {
      logger.info(line);
    }

    logger.info("");
    logger.info("Next prompt. Copy all of it into your agent as one message:");
    logger.info("");
    logger.info(result.nextPrompt);
    // The prompt is the last group, so this blank line keeps it apart from what the launcher prints next.
    logger.info("");
    return;
  }

  if (result.command === "init") {
    printSummaryLines(initSummaryLines(result));
    return;
  }

  if (result.command === "apply" && result.manifestDecision) {
    const decision = result.manifestDecision;

    if (decision.choice === undefined) {
      for (const line of manifestDecisionLines(decision)) {
        logger.info(line);
      }
      logger.info("Run apply again with --manifest-choice <choice>. No files were changed.");
      return;
    }

    if (decision.choice === "abandon") {
      logger.info("Abandoned. No files were changed.");
      return;
    }

    logger.info(
      decision.choice === "apply-at-ancestor"
        ? `Manifest choice: apply-at-ancestor. ${result.dryRun ? "Planned" : "Applied"} at ${dirname(decision.ancestor.manifestPath)}, not in ${decision.directory}.`
        : `Manifest choice: create-here. ${result.dryRun ? "Apply would create" : "Created"} package.json in ${decision.directory}.`,
    );
  }

  if (result.command === "apply") {
    printSummaryLines(applySummaryLines(result, { noInstall }));
    return;
  }

  // #612: an artifacts command that rolled back an interrupted transaction says so first.
  const rolledBack = /** @type {RolledBackTransaction | undefined} */ (
    result.command.startsWith("artifacts ") ? result.rolledBackTransaction : undefined
  );
  if (rolledBack) logger.warn(`Calavera first ${rolledBackTransactionClause(rolledBack)}.`);

  if (result.command === "artifacts status" || result.command === "artifacts doctor") {
    const report = /** @type {import("./artifact-status-report.js").ArtifactStatusReport} */ (
      /** @type {unknown} */ (result)
    );
    for (const { level, message } of [
      ...formatPhaseReport(report),
      ...formatArtifactStatus(report),
    ]) {
      logger[level](message);
    }
    printArtifactCacheBlock(result);
    if (result.command === "artifacts doctor") {
      for (const { level, message } of artifactDoctorVerdict(report)) {
        logger[level](message);
      }
    }
    return;
  }

  logger.success(`Calavera ${result.command} complete.`);

  if (result.command === "artifacts install" || result.command === "artifacts update") {
    printArtifactCacheBlock(result);
  }

  if (result.command === "artifacts install" || result.command === "artifacts update") {
    for (const registry of /** @type {ArtifactRegistryReport[]} */ (result.registries)) {
      logger.info(`Artifact registry: ${formatArtifactRegistry(registry)}`);
    }

    for (const warning of /** @type {string[]} */ (result.warnings)) {
      logger.warn(warning);
    }

    for (const warning of formatRemovedLockEntries(
      /** @type {Parameters<typeof formatRemovedLockEntries>[0]} */ (
        /** @type {unknown} */ (result)
      ),
    )) {
      logger.warn(warning);
    }

    for (const warning of formatTemporaryFolderLeftovers(
      /** @type {Parameters<typeof formatTemporaryFolderLeftovers>[0]} */ (
        /** @type {unknown} */ (result)
      ),
    )) {
      logger.warn(warning);
    }
  }
}

/**
 * The artifact cache block an `artifacts` command adds to `.gitignore` (#960): in a dry run, the
 * exact lines it would write, so the approval covers them, and in either case why the cache is
 * ignored, when the command adds the block.
 *
 * @param {ArtifactCommandResult} result
 */
function printArtifactCacheBlock(result) {
  if (result.dryRun) {
    for (const change of /** @type {IgnoreChange[]} */ (result.ignoreChanges ?? [])) {
      // No file line above it, so the line names the file (#1135). A block that is in place needs
      // no line, but the lines Calavera leaves to the person do (ADR-0033, Decision 6).
      if (change.type !== "unchanged" || change.skippedLines !== undefined) {
        for (const line of ignoreChangeLines(change, true, { namePath: true })) logger.info(line);
      }
    }
  }
  for (const pointer of /** @type {string[]} */ (result.pointers ?? [])) {
    logger.info(pointer);
  }
}

/**
 * One line of the bootstrap summary's Changes group, or `undefined` for a change type the
 * bootstrap does not produce.
 *
 * @param {Change} change
 * @param {boolean} dryRun
 * @returns {string | undefined}
 */
function formatAgentBootstrapChange(change, dryRun) {
  const line = formatAgentBootstrapChangeLine(change, dryRun);
  if (line === undefined) return undefined;
  // #1408: the filters of .coderabbit.yaml the run leaves out, because the project removed them.
  const leftOut =
    change.leftOutFilters === undefined
      ? ""
      : ` ${leftOutFiltersSentence(change.leftOutFilters, dryRun)}`;
  const warning = change.warning === undefined ? "" : ` Warning: ${change.warning}`;
  return `${line}${leftOut}${warning}`;
}

/**
 * @param {Change} change
 * @param {boolean} dryRun
 * @returns {string | undefined}
 */
function formatAgentBootstrapChangeLine(change, dryRun) {
  switch (change.type) {
    case "write":
      return dryRun ? `Would write ${change.path}` : `Wrote ${change.path}`;
    case "update": {
      // An update without a reason, such as the filters added to .coderabbit.yaml, has no colon.
      const reason = change.reason === undefined ? "" : `: ${change.reason}`;
      return `${dryRun ? "Would update" : "Updated"} ${change.path}${reason}`;
    }
    case "remove":
      return `${dryRun ? "Would remove" : "Removed"} ${change.path}: ${change.reason}`;
    case "skip":
      return dryRun
        ? `Would skip ${change.path}: ${change.reason}`
        : `Skipped ${change.path}: ${change.reason}`;
    default:
      return undefined;
  }
}

/**
 * `--init`, `agent-init`, and `bootstrap` run the same bootstrap.
 *
 * @param {CliOptions} options
 */
async function runAgentBootstrap(options) {
  printResult(await agentBootstrap(options), options.json);
}

/**
 * What each command runs, and the `command` its result names, keyed by the command name `parseArgs`
 * returns. A name missing here is an unknown command. The map has no prototype, so a name such as
 * `toString` or `__proto__` cannot reach an inherited property and run it as a command.
 *
 * `result` is the name the command's success result uses, so an error result names the command the
 * same way (#1227): `update` applies the recipe as apply does (#1025), `bootstrap` runs the
 * agent-init bootstrap, and each artifacts action names its result `artifacts <action>`. `help`
 * prints no result. A test runs a success and a failure of each command and requires the same name.
 *
 * @typedef {{ result: string | null | ((artifactAction: string | undefined) => string | null), run: (options: CliOptions) => Promise<void> }} CommandRunner
 * @type {Record<string, CommandRunner>}
 */
const commandRunners = Object.assign(
  Object.create(null),
  /** @type {Record<string, CommandRunner>} */ ({
    help: {
      result: null,
      run: async () => {
        printHelp();
      },
    },
    init: {
      result: "init",
      run: async (options) => {
        const result = await initRecipe(options);
        printResult(result, options.json);
        failUnfinishedCleanup(result.applyResult);
      },
    },
    "agent-init": { result: "agent-init", run: runAgentBootstrap },
    bootstrap: { result: "agent-init", run: runAgentBootstrap },
    new: {
      result: "new",
      run: async (options) => {
        printResult(await newProject(options));
      },
    },
    apply: {
      result: "apply",
      run: async (options) => {
        const result = await applyRecipe(options);
        printResult(result, options.json, { noInstall: options.noInstall });
        failUnfinishedCleanup(result);
      },
    },
    doctor: {
      result: "doctor",
      run: async (options) => {
        const result = await doctor(options);
        printResult(result, options.json);
        // #1030: `ok` is false only when an issue has the level "error", so warnings stay advisory
        // and a CI step that runs doctor fails only on an error.
        if (!result.ok) {
          process.exitCode = 1;
        }
      },
    },
    update: {
      result: "apply",
      run: async (options) => {
        printResult(await applyRecipe(options), options.json, { noInstall: options.noInstall });
      },
    },
    clean: {
      result: "clean",
      run: async (options) => {
        printResult(await clean(options), options.json, { dryRun: options.dryRun });
      },
    },
    eject: {
      result: "eject",
      run: async (options) => {
        const result = await ejectProject(options);
        printResult(result, options.json);
        // A refused run changed nothing, and a failed one left items, so neither succeeded.
        if (result.status === "refused" || result.status === "failed") {
          process.exitCode = 1;
        }
      },
    },
    artifacts: {
      // An action Calavera does not have has no result to match, so it names no command, as an
      // unknown command does.
      result: (artifactAction) =>
        ARTIFACT_ACTIONS.includes(artifactAction ?? "") ? `artifacts ${artifactAction}` : null,
      run: async (options) => {
        const result = /** @type {ArtifactCommandResult} */ (await runArtifactCommand(options));
        printResult(result, options.json);
        // #994 and ADR-0020, Decision 4: doctor fails the run when a selected artifact's files
        // are missing, cannot be read, are not managed, or carry a local edit, when the phase line
        // is an error, when the managed-file check's formatter failed or could not plan, and when
        // --check-updates could not record the artifact cache block (cacheBlockProblem), as
        // `doctor` does for an error (#1030). A selection that is not installed yet does not fail
        // it, and neither does a lock entry the recipe no longer selects (#1111, owner decision
        // 6). `artifacts status` reports the same problems and stays informational.
        if (options.artifactAction === "doctor" && result.ok !== true) {
          process.exitCode = 1;
        }
      },
    },
  }),
);

/**
 * ADR-0035, Decision 5: an apply that left some of Calavera's own files behind exits with status 1, as
 * `eject` does.
 *
 * @param {ApplyResult | undefined} result
 */
function failUnfinishedCleanup(result) {
  if (result?.dryRun === false && isUnfinished(result.removals ?? [])) process.exitCode = 1;
}

/**
 * @param {string} command
 */
function isKnownCommand(command) {
  return Object.hasOwn(commandRunners, command);
}

/**
 * The `command` an error result names for a run of `command`: the name its success result uses,
 * or `null` when Calavera has no such command or action.
 *
 * @param {string} command
 * @param {string | undefined} artifactAction
 * @returns {string | null}
 */
function resultCommandFor(command, artifactAction) {
  const result = commandRunnerFor(command)?.result ?? null;
  return typeof result === "function" ? result(artifactAction) : result;
}

/**
 * @param {string} command
 * @returns {CommandRunner | undefined}
 */
function commandRunnerFor(command) {
  return isKnownCommand(command) ? commandRunners[command] : undefined;
}

/**
 * @param {CliOptions} options
 */
async function main(options) {
  const run = commandRunnerFor(options.command)?.run;

  if (run === undefined) {
    printStop(options.json, null, `Unknown command: ${options.command}`);
    process.exitCode = 1;
    return;
  }

  await run(options);
}

/**
 * Prints the error that stopped a run before its command produced a result, whether its arguments
 * were invalid (#1218) or its command threw while it ran (#1227): as plain text on standard error,
 * or, with `--json`, as `{ command, ok: false, issues }` on standard output (ADR-0020
 * Amendment 1), because `--json` always prints JSON.
 *
 * @param {boolean} asJSON
 * @param {string | null} command
 * @param {string} message
 */
function printStop(asJSON, command, message) {
  if (asJSON) {
    console.info(
      JSON.stringify({ command, ok: false, issues: [{ level: "error", message }] }, null, 2),
    );
    return;
  }

  logger.error(message);
}

/**
 * The `command` an error result names for a run whose arguments `parseArgs` refused: the name
 * the success result of the command its arguments name uses, read leniently, or `null` when it
 * is not a command or artifacts action Calavera has. A lenient reading can take an option's
 * value for a positional, and that value can be a secret the error never prints, so only a name
 * from the command map is returned.
 *
 * @param {string[]} rawArgs
 * @returns {string | null}
 */
function resultCommandNamedIn(rawArgs) {
  const { newIndex, args } = calaveraArgs(rawArgs);
  const { values, positionals } = parseNodeArgs({
    args,
    options: cliParseOptions,
    allowPositionals: true,
    strict: false,
  });
  return resultCommandFor(commandFor(values, positionals, newIndex), positionals[1]);
}

/**
 * The error and its causes as text, redacted, as the CLI prints an error that stops a command.
 *
 * @param {unknown} error
 * @param {Record<string, string | undefined>} [env] The environment whose secret values are
 *   redacted; tests pass their own.
 * @returns {string}
 */
export function errorText(error, env = process.env) {
  try {
    return formatErrorChain(error, env);
  } catch {
    // A failure to format the error must not hide the error itself. The error's own message loses
    // its terminal control sequences and is redacted, as the formatted chain is (#1292).
    try {
      return redactSecrets(stripVTControlCharacters(fallbackErrorText(error)), env);
    } catch {
      return UNDISPLAYABLE_ERROR_TEXT;
    }
  }
}

/**
 * Runs the CLI with the process arguments. `bin/create-project-calavera.js`
 * calls it once the Node.js version check passes.
 */
export async function runCli() {
  /** @type {Promise<string | undefined> | undefined} */
  let versionNotice;
  /** @type {CliOptions} */
  let options;
  try {
    options = parseArgs(args);
  } catch (error) {
    // `--json` is read from the arguments themselves, because their parse failed (#1218). A
    // `--json` that Node's parser took as another option's missing value, as in
    // `doctor --config --json`, which it refuses as ambiguous, still counts on purpose: the person
    // typed `--json`, so the error they get back is JSON.
    const asJSON = calaveraArgs(args).args.includes("--json");
    printStop(asJSON, asJSON ? resultCommandNamedIn(args) : null, errorText(error));
    process.exitCode = 1;
    return;
  }

  // Before the version check and every command, so the stop is the run's only output (ADR-0023).
  const unsupportedYarn = await unsupportedYarnVersion();
  if (unsupportedYarn !== undefined) {
    printStop(
      options.json,
      resultCommandFor(options.command, options.artifactAction),
      unsupportedYarnMessage(packageJson.name, unsupportedYarn),
    );
    process.exitCode = 1;
    return;
  }

  try {
    versionNotice = startVersionCheck(options, args);
    await main(options);
  } catch (error) {
    // ADR-0031, Decision 7: answering no is not a failure. The question is only asked in a terminal,
    // so there is no JSON result to print.
    if (errorOfType(error, OverwritesDeclined)) {
      logger.info(error instanceof Error ? error.message : String(error));
      return;
    }
    // A command that throws while it runs prints the same redacted text as plain output, or, with
    // `--json`, as a JSON result, because `--json` always prints JSON (#1227).
    printStop(
      options.json,
      resultCommandFor(options.command, options.artifactAction),
      errorText(error),
    );
    process.exitCode = 1;
  }

  // After the command's own output, and after an error too (ADR-0019 Decision 4).
  if (versionNotice) {
    await printVersionNotice(versionNotice);
  }
}

export const cliPackageRoot = fileURLToPath(new URL("..", import.meta.url));

/**
 * Starts the check for a newer version in parallel with the command (ADR-0019 Decision 2), or
 * returns `undefined` for a run that skips it. The request is aborted at the deadline, counted from
 * its start, and the returned promise settles by then even if the abort does not end the request,
 * so the check never keeps the process waiting longer. It never rejects.
 *
 * @param {CliOptions} options
 * @param {string[]} runArgs The arguments of this run, as the person gave them.
 * @returns {Promise<string | undefined> | undefined} The text to print on standard error, if any.
 */
function startVersionCheck(options, runArgs) {
  // Captured now, because `--new` changes the working directory while the request is open.
  const env = { ...process.env };
  const cwd = process.cwd();

  if (!versionCheckApplies(options, env)) {
    return undefined;
  }

  const launcher = launchingPackageManager(env.npm_config_user_agent) ?? "npm";

  // checkForNewerVersion catches the resolver's failures, so a rejection here is almost always
  // the deadline. Any rejection is a failed check.
  return withDeadline(
    VERSION_CHECK_DEADLINE_MS,
    () => new Error(`The registry did not answer within ${VERSION_CHECK_DEADLINE_MS} ms.`),
    (signal) =>
      checkForNewerVersion({
        version: packageJson.version,
        options,
        cwd,
        env,
        packageRoot: cliPackageRoot,
        packageName: packageJson.name,
        resolveLatest: (context) =>
          resolvePackageDistTag({
            packageName: packageJson.name,
            tag: "latest",
            ...context,
            signal,
          }),
        runCommand: (latest) => {
          const runner = createPackageRunnerCommand(
            launcher,
            `${packageJson.name}@${latest}`,
            "create-project-calavera",
          );
          return formatShellCommand({
            command: runner.command,
            args: [...runner.args, ...runArgs],
          });
        },
        updateCommand: (latest) => projectDependencyUpdateCommand(cwd, latest),
      }),
  )
    .catch((error) => /** @type {const} */ ({ status: "failed", error }))
    .then((result) => versionNoticeText(result, env))
    .catch(() => undefined);
}

/**
 * The command that updates the project's own create-project-calavera dependency to `latest`: the
 * command apply installs with (ADR-0012), so `vp add -D` when Vite+ manages the project.
 *
 * @param {string} cwd
 * @param {string} latest
 */
export async function projectDependencyUpdateCommand(cwd, latest) {
  const packageJSON = /** @type {PackageJSON} */ (await readJSON(join(cwd, "package.json")));
  const command = devDependencyInstallCommand(
    detectPackageManager(packageJSON, cwd) ?? "npm",
    await detectVitePlus(cwd),
    [`${packageJson.name}@${latest}`],
    { pnpmWorkspaceRoot: await isPnpmWorkspaceRoot(cwd) },
  );
  return formatCommand(command);
}

/**
 * Prints the version notice on standard error. It informs, so it uses the informational color,
 * styled for standard error, so a redirected notice carries no escape codes. Printing it never
 * changes the run's exit code.
 *
 * @param {Promise<string | undefined>} versionNotice
 */
async function printVersionNotice(versionNotice) {
  try {
    const text = await versionNotice;
    if (text !== undefined) {
      process.stderr.write(`${styleText("cyan", text, { stream: process.stderr })}\n`);
    }
  } catch {
    // The notice is never worth a failure of its own.
  }
}

// Running this module directly, as the tests and local development do, skips
// the bin's Node.js version check.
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
  await runCli();
}
