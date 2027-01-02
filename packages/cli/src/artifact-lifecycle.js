// @ts-check
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, readlinkSync, rmSync, rmdirSync } from "node:fs";
import {
  access,
  constants,
  cp,
  link,
  lstat,
  mkdir,
  mkdtemp,
  open,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  writeFile,
} from "node:fs/promises";
import nodePath, { basename, dirname, join, relative, resolve, sep } from "node:path";
import { hostname, tmpdir } from "node:os";
import { performance } from "node:perf_hooks";

import { artifactForId, artifactForLegacyPath } from "@schalkneethling/calavera-artifact-core";
import {
  extractArtifactPackage,
  hashArtifactPayload,
  resolveArtifactPackage,
} from "@schalkneethling/calavera-artifact-core/registry";
import packageJson from "../package.json" with { type: "json" };
import { onExit } from "signal-exit";

import {
  AI_ARTIFACT_OUTPUT_FOLDERS,
  aiArtifactOutputPaths,
  buildAiApplyResult,
  CODE_RABBIT_CONFIG_PATH,
  resolveAiArtifacts,
} from "./ai/artifacts.js";
import { assertFirstSelection } from "./ai/recipe-items.js";
import { GITIGNORE_PATH, planGitignoreBlocks } from "./ignore-lines.js";
import { OverwriteRefusal, OverwriteStop, OverwritesDeclined, errorOfType } from "./overwrites.js";
import { formatterFailure } from "./phase-managed-files.js";
import {
  LEFTOVER_LOCK_REMEDY,
  notManagedError,
  reportedMode,
  unknownModeError,
  legacyEntryRefusalHere,
  readRecipeText,
} from "./mode-stops.js";
import { phaseLine, unrecordedFileEntries } from "./phase-lines.js";
import { findProjectMode } from "./project-mode.js";
import { deriveProjectPhase } from "./project-phase.js";
import {
  missingRequiredIntegrations,
  resolveRecipeIntegrations,
  validateRecipe,
} from "./recipe.js";
import { LOCK_PATH, STATE_PATH, TRANSACTION_PATH } from "./record-paths.js";
import { artifactReleaseNotesUrl, isArtifactHealthy } from "./artifact-status-report.js";
import {
  artifactCommand,
  artifactTagFlags,
  artifactUpdateCommand,
  calaveraCommand,
} from "./project-local-commands.js";
import {
  createEmptyState,
  mergeInstalledAiArtifacts,
  normalizeState,
  withCodeRabbitFilters,
  withManaged,
} from "./state.js";
import {
  cleanupFailures,
  createTemporaryFolder,
  errorAfterCleanups,
  errorWithLeftovers,
  makeFoldersRemovable,
  removeTemporaryFolder,
  runCleanups,
  temporaryFolderLeftovers,
} from "./utils/cleanup.js";
import {
  fileExists,
  isPathBelow,
  isPathInside,
  parseJSON,
  readJSON,
  refuseDanglingLink,
  writeAtomicText,
} from "./utils/fs.js";
import { FormatterFailure } from "./utils/formatter-failure.js";
import { formatGeneratedText, generatedJSONFormatter } from "./utils/generated-text.js";
import { rewriteLossProblem } from "./utils/json-rewrite.js";
import { withDeadline } from "./utils/deadline.js";
import { logger } from "./utils/logger.js";
import { projectFormatterLoader } from "./utils/project-formatter.js";
import {
  checkedCopyFiles,
  formatPackageCopy,
  packageCopyHash,
  uncheckedCopyFiles,
} from "./package-copies.js";

export { LOCK_PATH, STATE_PATH, TRANSACTION_PATH };
/** The mode every `artifacts` command that writes the state records (ADR-0035, Decision 1). */
const MANAGED = true;
export const CACHE_ROOT = ".calavera/cache";
export const CACHE_PATH = `${CACHE_ROOT}/npm`;
export const PACKAGE_PATH = ".calavera/packages";
export const TRANSACTION_ROOT = ".calavera/.transactions";
/**
 * The lock a command holds while it recovers, stages, and commits artifact transactions (#611).
 * It names the process that holds it, so another command can tell a live transaction from one an
 * ended command left behind.
 */
export const TRANSACTION_LOCK_PATH = ".calavera/artifact-transaction.lock";
/**
 * The `.gitignore` lines that keep a lock an ended command left, and the files taking it writes
 * beside it, out of Git: a committed lock names a process on one computer, so every other computer
 * would stop at it (#611). They go into the artifact cache block, which already keeps local files
 * of the artifact commands out of Git.
 */
const TRANSACTION_LOCK_IGNORE_LINES = [
  TRANSACTION_LOCK_PATH,
  `${TRANSACTION_LOCK_PATH}.*.tmp`,
  `${TRANSACTION_LOCK_PATH}.*.takeover`,
];

// #841: the npm cache that artifact packages resolve through is not committed (owner decision,
// 2026-11-14). Apply keeps it out of Git with its own marked `.gitignore` block (ADR-0016,
// Amendment 1). The owner id is not an integration id; a catalog test keeps it that way. #960:
// `artifacts install`, `artifacts update`, and `artifacts status --check-updates` create the cache
// too, so they write and record the same block (owner decision, 2026-11-17).
export const ARTIFACT_CACHE_BLOCK = "artifact-cache";

/** The two halves of why the cache is ignored; the apply summary drops the file name between them. */
export const ARTIFACT_CACHE_IGNORED =
  "Calavera ignores .calavera/cache/ and the artifact transaction lock through its artifact-cache block";
export const ARTIFACT_CACHE_REASON =
  "because the folder is a local npm download cache and the lock names a command running on this computer, so neither belongs in Git. Commit .calavera/artifacts.lock.json and .calavera/packages/, which hold the exact artifact versions and payloads the project uses.";

/** Why the artifact cache is ignored (#841), as `pointers` carries it. */
export const ARTIFACT_CACHE_POINTER = `${ARTIFACT_CACHE_IGNORED} in .gitignore, ${ARTIFACT_CACHE_REASON}`;

/**
 * The `.gitignore` block that keeps the artifact cache and the transaction lock out of Git. It is planned while the recipe
 * selects an artifact package, because apply and the `artifacts` commands then resolve packages
 * through the cache, while the command resolves packages for another reason, such as
 * `artifacts status --check-updates` checking lock entries the recipe no longer selects, and while
 * the cache folder exists, because a recipe that drops its artifacts leaves the cache behind.
 *
 * @param {{ ai?: unknown }} recipe
 * @param {{ resolvesPackages?: boolean }} [options]
 * @returns {Promise<import("./ignore-lines.js").IgnoreLines[]>}
 */
export async function artifactCacheIgnoreLines(recipe, { resolvesPackages = false } = {}) {
  const needed =
    resolvesPackages ||
    normalizePackageSelections(recipe.ai).length > 0 ||
    (await fileExists(CACHE_ROOT));
  // The apply plan needs no line here: its folder ignores itself (ADR-0030, Decision 9).
  return needed
    ? [
        {
          integration: ARTIFACT_CACHE_BLOCK,
          lines: [`${CACHE_ROOT}/`, ...TRANSACTION_LOCK_IGNORE_LINES],
        },
      ]
    : [];
}

/**
 * The pointer that says why the cache is ignored, when `changes` add or replace its block. A block
 * that is already in place, or that is removed, needs no explanation, and neither does one that
 * leaves a line out, because the person's own lines then keep some of those files out of Git.
 *
 * @param {import("./ignore-lines.js").IgnoreChange[]} changes
 * @returns {string[]}
 */
export function artifactCachePointers(changes) {
  const adds = changes.some(
    ({ integration, type, removedLines, skippedLines }) =>
      integration === ARTIFACT_CACHE_BLOCK &&
      type !== "unchanged" &&
      removedLines === undefined &&
      skippedLines === undefined,
  );
  return adds ? [ARTIFACT_CACHE_POINTER] : [];
}

/**
 * Plans the artifact cache block for an `artifacts` command (#960), through the planner apply uses,
 * so an edited block stops the command, dry runs included, before anything is resolved or written
 * (ADR-0016). Only the cache block is planned: the integrations' blocks belong to apply, so their
 * records pass through unchanged, and the command never removes the cache block, because it only
 * plans one while it needs the block.
 *
 * @param {{ gitignoreBlocks: import("./ignore-lines.js").IgnoreLines[] }} state
 * @param {import("./ignore-lines.js").IgnoreLines[]} declared The cache block's lines, from `artifactCacheIgnoreLines`.
 * @param {string} command The command a conflict tells the person to run again.
 * @returns {Promise<ArtifactCacheBlockPlan>}
 */
async function planArtifactCacheBlock(state, declared, command) {
  if (declared.length === 0) {
    return {
      contents: undefined,
      writesGitignore: false,
      writesState: false,
      changes: [],
      gitignoreBlocks: state.gitignoreBlocks,
    };
  }
  const isCacheRecord = (/** @type {{ integration: string }} */ { integration }) =>
    integration === ARTIFACT_CACHE_BLOCK;
  const plan = planGitignoreBlocks({
    contents: (await fileExists(GITIGNORE_PATH))
      ? await readFile(GITIGNORE_PATH, "utf8")
      : undefined,
    declared,
    records: state.gitignoreBlocks.filter(isCacheRecord),
    command,
  });
  // The cache record keeps its place among the records, or follows them when it is new, as it
  // follows the integrations' blocks when apply records it.
  const gitignoreBlocks = state.gitignoreBlocks.some(isCacheRecord)
    ? state.gitignoreBlocks.flatMap((record) => (isCacheRecord(record) ? plan.records : [record]))
    : [...state.gitignoreBlocks, ...plan.records];
  const writesGitignore = plan.type === "write" || plan.type === "update";
  return {
    contents: plan.contents,
    writesGitignore,
    // A block already in the file with the declared lines but no record is unchanged in the file,
    // and only gains its record.
    writesState:
      writesGitignore || JSON.stringify(gitignoreBlocks) !== JSON.stringify(state.gitignoreBlocks),
    changes: plan.changes,
    gitignoreBlocks,
  };
}

/**
 * @typedef {{ config: string, dryRun: boolean, artifactAction?: string, artifactId?: string, artifactTag?: "latest" | "next", artifactAll?: boolean, checkUpdates?: boolean }} ArtifactOptions
 * @typedef {{ id: string, type: "skill" | "hook" | "agent", package: string, version: string, resolved: string, integrity: string, tag: "latest" | "next", manifestVersion: number, destination: string, payloadHash: string, target?: string }} ArtifactLockEntry
 * @typedef {{ resolve?: typeof resolveArtifactPackage, extract?: typeof extractArtifactPackage, loadFormatter?: () => Promise<ProjectFormatter>, updateCheckDeadlineMs?: number }} ArtifactServices
 *   `loadFormatter` loads the formatter for the state and lock an install writes, and for the
 *   recipe a migration writes; without it, the project's own formatter in the working directory.
 *   `updateCheckDeadlineMs` holds each registry lookup of an update check to that deadline instead
 *   of UPDATE_CHECK_DEADLINE_MS, so a test can use a short one.
 * @typedef {{ resolve: typeof resolveArtifactPackage, extract: typeof extractArtifactPackage }} ArtifactRegistry
 * @typedef {{ id: string, target?: string }} ArtifactSelection
 * @typedef {{ byId: Map<string, ArtifactLockEntry>, namedIds: Set<string>, updateCommand: (id: string, tag: string) => string }} LockedSelections
 *   The lock entries of the selections an install stages again, the IDs the person named in an
 *   `artifacts update <id>`, which may lock new bytes for their locked version, and the command
 *   that updates one of them on purpose, which the refusal of a changed integrity names (#655,
 *   #1369).
 * @typedef {import("./ai/artifacts.js").AiChange} AiChange
 * @typedef {import("./utils/project-formatter.js").ProjectFormatter} ProjectFormatter
 * @typedef {{ contents: string | undefined, writesGitignore: boolean, writesState: boolean, changes: import("./ignore-lines.js").IgnoreChange[], gitignoreBlocks: import("./ignore-lines.js").IgnoreLines[] }} ArtifactCacheBlockPlan
 *   The artifact cache block an `artifacts` command writes (#960): `.gitignore` as it would be,
 *   whether `.gitignore` and the state record change, the changes to report, and the state's
 *   records after it.
 * @typedef {{ origin: string, source: string }} ArtifactRegistryReport The registry (protocol, host, and port) an artifact resolves from, and the npm configuration it came from.
 * @typedef {{ registries: ArtifactRegistryReport[], warnings: string[] }} ArtifactRegistryNotes
 */

/**
 * How long one registry lookup of an update check may take, in milliseconds, before status reports
 * it for that artifact and moves on (#1138). npm's own timeout is five minutes, which leaves a
 * registry that accepts the connection and never answers holding the report that long.
 */
const UPDATE_CHECK_DEADLINE_MS = 15_000;

/**
 * @param {ArtifactServices} services
 * @returns {() => Promise<ProjectFormatter>}
 */
function artifactFormatterLoader(services) {
  return services.loadFormatter ?? projectFormatterLoader(process.cwd());
}

/** @param {ArtifactServices} services @returns {ArtifactRegistry} */
export function artifactRegistry(services) {
  return {
    resolve: services.resolve ?? resolveArtifactPackage,
    extract: services.extract ?? extractArtifactPackage,
  };
}

/**
 * Collects the registry and npm configuration warnings the resolutions report, without repeats.
 * A resolver that reports none, such as a test stand-in, adds nothing.
 * @returns {{ add: (resolution: { registry?: ArtifactRegistryReport, warnings?: string[] }) => void, notes: () => ArtifactRegistryNotes }}
 */
function registryNotes() {
  /** @type {Map<string, ArtifactRegistryReport>} */
  const registries = new Map();
  /** @type {Set<string>} */
  const warnings = new Set();
  return {
    add({ registry, warnings: resolutionWarnings = [] }) {
      // artifact-core's registry also names its `setting`, for messages only (ADR-0021), so the
      // reported registry keeps only the origin and the source.
      if (registry) {
        registries.set(`${registry.origin} ${registry.source}`, {
          origin: registry.origin,
          source: registry.source,
        });
      }
      for (const warning of resolutionWarnings) warnings.add(warning);
    },
    notes: () => ({ registries: [...registries.values()], warnings: [...warnings] }),
  };
}

/**
 * What each `artifacts` action runs, in the order the error for an unknown action lists them.
 * Each action's result names it `artifacts <action>`, so an error result for that action names it
 * the same way (#1227). The list of actions comes from this table, so an action cannot run without
 * also being named.
 *
 * @type {Readonly<Record<string, (options: ArtifactOptions, registry: ReturnType<typeof artifactRegistry>, loadFormatter: ReturnType<typeof artifactFormatterLoader>, services: ArtifactServices) => Promise<object>>>}
 */
const ARTIFACT_ACTION_RUNNERS = Object.freeze({
  install: (options, registry, loadFormatter) =>
    installArtifacts(options, false, registry, loadFormatter),
  status: (options, registry, loadFormatter, services) =>
    artifactStatus(options, registry, loadFormatter, {
      updateCheckDeadlineMs: services.updateCheckDeadlineMs,
    }),
  doctor: (options, registry, loadFormatter, services) =>
    artifactStatus(options, registry, loadFormatter, {
      updateCheckDeadlineMs: services.updateCheckDeadlineMs,
    }),
  migrate: (options, _registry, loadFormatter) => migrateRecipe(options, loadFormatter),
  update: (options, registry, loadFormatter) =>
    installArtifacts(options, true, registry, loadFormatter),
});

/** The actions `artifacts` runs. */
export const ARTIFACT_ACTIONS = Object.freeze(Object.keys(ARTIFACT_ACTION_RUNNERS));

/**
 * @param {ArtifactOptions} options
 * @param {ArtifactServices} [services]
 */
export async function runArtifactCommand(options, services = {}) {
  const action = options.artifactAction ?? "";
  // Object.hasOwn, so a name such as "constructor" is not an action.
  const run = Object.hasOwn(ARTIFACT_ACTION_RUNNERS, action)
    ? ARTIFACT_ACTION_RUNNERS[action]
    : undefined;
  if (!run) {
    throw new Error(
      `Artifacts command must be ${new Intl.ListFormat("en", { type: "disjunction" }).format(ARTIFACT_ACTIONS)}.`,
    );
  }
  const runAction = () =>
    run(options, artifactRegistry(services), artifactFormatterLoader(services), services);
  // #611: a dry run, and a report without --check-updates, which records no cache block, write
  // nothing of their own, so only their recovery takes the lock, and a report does not stop at a
  // linked `.calavera` (#1209). Every other run holds the lock from the recovery through the last
  // write, so another command can neither roll back its transaction nor remove its staging folder,
  // nor commit a state between this run's reading and writing it.
  const writesNothing =
    options.dryRun || ((action === "status" || action === "doctor") && !options.checkUpdates);
  // ADR-0020, owner decision 20: artifacts doctor reports a pending transaction instead of
  // recovering it, because the recovery writes files; every other action recovers it first.
  if (action === "doctor")
    return writesNothing ? runAction() : withArtifactTransactionLock(runAction);
  // #612: the result names what the recovery rolled back, and so does an error after it.
  const recoverThenRun = async () => {
    const rolledBack = await recoverArtifactTransaction();
    if (rolledBack === null) return runAction();
    try {
      return { ...(await runAction()), rolledBackTransaction: rolledBack };
    } catch (error) {
      throw new Error(
        `Calavera first ${rolledBackTransactionClause(rolledBack)}. ${messageOf(error)}`,
        {
          cause: error,
        },
      );
    }
  };
  return writesNothing ? recoverThenRun() : withArtifactTransactionLock(recoverThenRun);
}

/**
 * The `artifacts status` report, read without writing anything into the project, for the read-only
 * `artifact_status` MCP tool (#1052, ADR-0018 Decision 3). It runs the same core function as
 * `artifacts status`, with three differences that ADR-0020, Decision 1 sets for the tool. It never
 * recovers a pending artifact transaction: it returns the `pending-transaction` report instead,
 * before it reads any record or resolves any package. With `checkUpdates`, it plans and records no
 * artifact cache block and resolves through a temporary cache that it removes afterward, as a dry
 * run does, so `ignoreChanges` and `pointers` are empty. And it never loads the project's
 * formatter, because it formats nothing.
 *
 * @param {{ config: string, checkUpdates?: boolean }} options
 * @param {ArtifactServices} [services] Only `resolve` and `updateCheckDeadlineMs` are read; the
 *   formatter is never loaded.
 */
export async function readArtifactStatus(options, services = {}) {
  return artifactStatus(
    {
      config: options.config,
      dryRun: false,
      artifactAction: "status",
      checkUpdates: options.checkUpdates,
    },
    artifactRegistry(services),
    async () => {
      throw new Error("The read-only artifact status report never loads the formatter.");
    },
    { readOnly: true, updateCheckDeadlineMs: services.updateCheckDeadlineMs },
  );
}

/**
 * The read-only report while an artifact transaction is pending (ADR-0020, owner decisions 20 and
 * 23; owner decision of 2026-11-22 on #1052). It is a result, not an error, so the phase function
 * the report reads now only adds fields. It carries the fields every status report carries,
 * with no artifacts and `ok: false`, because the records cannot be read yet, and three more:
 * `phase`; `rollbackFiles`, which lists the project paths the rollback would restore from their
 * backups or remove, read from the journal without writing, or is null when the journal cannot be
 * read; and `remedy`, which tells the person to save edits to those files before running
 * `artifacts status`, which rolls the transaction back. The remedy is fixed text plus a command
 * built from the recipe's package manager, which only selects a runner from a fixed list, so no
 * text from the recipe or the journal reaches it; the journal's paths stay in `rollbackFiles`. A
 * recipe it cannot read only makes the command use the npm runner.
 *
 * `artifacts doctor` returns the same report under its own command name (owner decision 20), and
 * both carry the phase line, an error.
 *
 * @param {string} config
 * @param {"artifacts status" | "artifacts doctor"} commandName
 * @param {import("./project-phase.js").ProjectPhaseResult} phase Its `rollbackFiles` are read from
 *   the journal, and its `runningCommand` from the transaction lock.
 */
async function pendingTransactionReport(config, commandName, phase) {
  const { rollbackFiles } = phase;
  const { remedy, phaseLineMessage } = await pendingTransactionRemedy(config, commandName, phase);
  return {
    command: commandName,
    dryRun: false,
    managed: null,
    offline: true,
    updateAllCommand: null,
    checkUpdatesCommand: null,
    updateAllBlockedBy: [],
    ok: false,
    artifacts: [],
    ignoreChanges: [],
    pointers: [],
    phase: "pending-transaction",
    rollbackFiles,
    remedy,
    // The text output lists the files under this line, and the JSON carries rollbackFiles, so the
    // line names the files by what the rollback does with them rather than by either.
    phaseLine: { level: "error", message: phaseLineMessage },
    formatterFailures: [],
    managedFilePlanProblem: null,
    cacheBlockProblem: null,
  };
}

/**
 * What a report says about a pending transaction (ADR-0020, owner decisions 20 and 23): the
 * `remedy` the JSON carries, which names `rollbackFiles` beside it, and the phase line, which the
 * text output prints above the list of files, so it names the files by what the rollback does with
 * them. `doctor` and `artifacts doctor` say "this doctor", the read-only report "this read-only
 * report". The command is built from the recipe's package manager, which only selects a runner
 * from a fixed list; a recipe it cannot read only makes the command use the npm runner.
 *
 * @param {string} config
 * @param {"artifacts status" | "artifacts doctor" | "doctor"} commandName
 * @param {Pick<import("./project-phase.js").ProjectPhaseResult, "rollbackFiles" | "runningCommand">} phase
 */
export async function pendingTransactionRemedy(
  config,
  commandName,
  { rollbackFiles, runningCommand },
) {
  const reader = commandName === "artifacts status" ? "read-only report" : "doctor";
  // #1425: a running command finishes or rolls back its own transaction, so there is nothing to
  // save and nothing to run, only to wait.
  if (runningCommand !== null) {
    const note = runningCommandNote(
      runningCommand,
      `this ${reader} does not read the artifact records, because an artifact transaction is in progress`,
    );
    return { remedy: note, phaseLineMessage: note };
  }
  let recipe = {};
  try {
    recipe = await readJson(config);
  } catch {
    // A missing or unreadable recipe only changes the runner the command names.
  }
  const command = artifactCommand(recipe, config, ["status"]);
  let files;
  if (rollbackFiles === null) {
    files = `Calavera cannot read the journal, ${TRANSACTION_PATH}, or the journal fails the rollback's checks, so it cannot list the files the rollback would restore or remove. Save any edits to the files the stopped operation was changing, then run`;
  } else if (rollbackFiles.length === 0) {
    files = "The rollback restores or removes no file, so run";
  } else {
    files = "Save any edits to the files in rollbackFiles first, then run";
  }
  const lineFiles =
    rollbackFiles !== null && rollbackFiles.length > 0
      ? "Save any edits to the files the rollback restores or removes first, then run"
      : files;
  /** @param {string} filesText */
  const sentence = (filesText) =>
    `An artifact operation stopped before its rollback ran, so this ${reader} does not read the artifact records, because the rollback may still change them. ${filesText}: ${command}. It rolls the transaction back and reports the artifact status.`;
  return { remedy: sentence(files), phaseLineMessage: sentence(lineFiles) };
}

/**
 * The project paths of the files the pending transaction's rollback would restore from their
 * backups or remove, as `recoverArtifactTransaction` decides it, read without writing, or null
 * when the journal cannot be read or fails its checks. The read-only status report and the phase
 * function (ADR-0020, Decision 1) both list them.
 *
 * @returns {Promise<string[] | null>}
 */
export async function pendingRollbackFiles() {
  let operations;
  try {
    ({ operations } = await readTransactionJournal(resolve(".")));
  } catch {
    return null;
  }
  // The journal check refuses a target that is the project root or that another target equals
  // (#1193), so every target has its own, non-empty project path.
  const replaced = [];
  for (const operation of operations) {
    if ((await pathExists(operation.backup)) || !operation.hadTarget) {
      replaced.push(relative(resolve("."), operation.target));
    }
  }
  return replaced;
}

/**
 * Returns the payload source of every artifact a recipe selects, keyed by artifact ID, for apply.
 * Selections without a lock entry are installed first, as `artifacts install` would: only those
 * selections gain lock entries and outputs, and selections already locked keep their exact locked
 * version. A dry run stages the install in temporary storage and writes nothing to the project.
 * Otherwise the install commits through the artifact transaction, and only after `preflight`
 * accepts the sources of every selection, so a conflict anywhere in the recipe's artifacts stops
 * apply before the install commits. When the install stops, the artifact lock, the artifact
 * outputs, and the Calavera state are left as they were. A locked payload that is missing from
 * `.calavera/packages/` is rebuilt outside the project; call `restore` after apply's last planning
 * step, to copy it into place (#988). Call `dispose` once the sources are no longer needed.
 *
 * @param {{ ai?: unknown }} recipe
 * @param {boolean} dryRun
 * @param {ArtifactServices | undefined} services
 * @param {((sources: Map<string, string>) => Promise<unknown>) | undefined} preflight Checks the complete set of sources before the install commits.
 * @param {{ managed: boolean, entries?: ArtifactLockEntry[], copies?: Map<string, string>, dryRunCommand?: string, afterCommit?: () => Promise<void>, wrote?: WroteText, checkRecords?: () => Promise<void>, overwrites?: import("./overwrites.js").AiOverwritePolicy }} approval
 *   `managed` is the mode the state records (ADR-0035, Decision 1).
 *   `entries` are the artifacts a dry run reported; an unlocked selection listed there installs at
 *   exactly that version and tag, with that integrity, instead of resolving its tag again.
 *   `copies` maps `<id>@<version>` to the hash of each package copy the dry run computed; a copy
 *   apply would write with another hash, or one the dry run did not compute, stops apply before
 *   anything is written (ADR-0029, Decision 6). Without it, nothing is compared.
 *   `dryRunCommand` is the dry run a refusal of an approved version tells the person to run again.
 *   `afterCommit` runs right after the install's artifact transaction commits, before anything
 *   else, so apply can delete the plan it installed from (ADR-0024, Decision 4). `wrote` receives
 *   each shared or Calavera-owned file the install wrote (ADR-0035, Decision 5). `overwrites`
 *   decides what happens to an output of an unlocked selection that differs from its package
 *   (ADR-0031); the install only stages it, and `preflight` checks it before the commit.
 * @returns {Promise<{ sources: Map<string, string>, installed: ArtifactLockEntry[], changes: AiChange[], copies: PackageCopyPlan, restore: RestoreCopies, dispose: () => Promise<void> } & ArtifactRegistryNotes>}
 *   `restore` returns the failures to remove its staging folders, which apply reports.
 */
export async function prepareArtifactSources(recipe, dryRun, services = {}, preflight, approval) {
  await recoverArtifactTransaction({ readOnly: dryRun });
  const selections = normalizePackageSelections(recipe.ai);
  // #1209: apply rebuilds a missing locked package into `.calavera/packages` (`restore`) and writes
  // the outputs of every selection itself, without an artifact transaction, so a linked folder on
  // any of those paths stops apply and its dry run before anything is rebuilt, installed, or
  // written. The install of the unlocked selections checks only its own folders. A recipe without
  // AI items writes no artifact, so its artifact folders are not checked here. Apply refuses a
  // linked `.calavera`, where it writes its state file, for every recipe before it calls this
  // (#1258).
  if (resolveAiArtifacts(recipe).length > 0) {
    await refuseLinkedArtifactFolders(artifactInstallFolders(recipe, selections));
  }
  const lock = await readLock();
  const lockedIds = new Set(lock.artifacts.map(({ id }) => id));
  const unlocked = selections.filter(({ id }) => !lockedIds.has(id));
  if (unlocked.length === 0) {
    const locked = await lockedArtifactSources(recipe, dryRun, services, {
      managed: approval.managed,
    });
    try {
      assertApprovedCopies(locked.copies.writes, approval.copies, approval.dryRunCommand);
    } catch (error) {
      throw await errorAfterCleanups(error, [locked.dispose]);
    }
    return {
      sources: locked.sources,
      installed: [],
      changes: [],
      copies: locked.copies,
      restore: locked.restore,
      dispose: locked.dispose,
      registries: [],
      warnings: [],
    };
  }

  // Stage the locked selections first, so a missing locked payload that cannot be rebuilt stops
  // apply before the install of the unlocked selections commits.
  const locked = await lockedArtifactSources(
    { ai: selections.filter(({ id }) => lockedIds.has(id)) },
    dryRun,
    services,
    { managed: approval.managed },
  );
  /** @type {Awaited<ReturnType<typeof installUnlockedArtifacts>> | undefined} */
  let staged;
  try {
    // ADR-0029, Decision 6: the locked copies are checked before the install commits anything.
    assertApprovedCopies(locked.copies.writes, approval.copies, approval.dryRunCommand);
    staged = await installUnlockedArtifacts(
      unlocked,
      lock,
      dryRun,
      artifactRegistry(services),
      preflight && ((stagedSources) => preflight(new Map([...locked.sources, ...stagedSources]))),
      {
        managed: approval.managed,
        byId: new Map((approval.entries ?? []).map((entry) => [entry.id, entry])),
        copies: approval.copies,
        dryRunCommand: approval.dryRunCommand,
        afterCommit: approval.afterCommit,
        wrote: approval.wrote,
        checkRecords: approval.checkRecords,
        overwrites: approval.overwrites,
      },
      artifactFormatterLoader(services),
    );
    // A dry run leaves the lock untouched, so the staged install supplies the unlocked sources.
    // Apply reads them from the packages the install just committed. It does not check those
    // copies' shape again: the install wrote the formatter's output, which the dry run computed
    // and the approval covers, so a rewrite here would write a copy no dry run showed (ADR-0029,
    // Decision 6).
    const installed = dryRun
      ? undefined
      : await lockedArtifactSources({ ai: unlocked }, false, services, { shapeCheck: false });
    if (installed !== undefined && installed.copies.writes.length > 0) {
      await installed.dispose();
      throw new Error(
        `Calavera planned to rewrite ${installed.copies.writes.map(({ path }) => path).join(", ")} right after installing it, which no dry run showed, so it stopped before writing it. This is a bug in Calavera; run the dry run again and report it.`,
      );
    }
    const stagedInstall = staged;
    // The copies and their records are the ones the install wrote.
    const installCopies = stagedInstall.copies;
    return {
      sources: new Map([...locked.sources, ...(installed?.sources ?? stagedInstall.sourcePaths)]),
      installed: stagedInstall.entries,
      changes: stagedInstall.changes,
      copies: {
        writes: [...locked.copies.writes, ...stagedInstall.copies.writes],
        records: [...locked.copies.records, ...installCopies.records],
        formatterInputs: locked.copies.formatterInputs ?? installCopies.formatterInputs,
        unchecked: [...locked.copies.unchecked, ...stagedInstall.copies.unchecked],
      },
      restore: (wrote) => locked.restore(wrote),
      // Each folder is removed even when removing another fails (#988).
      dispose: () =>
        runCleanups([
          stagedInstall.dispose,
          locked.dispose,
          ...(installed ? [installed.dispose] : []),
        ]),
      registries: stagedInstall.registries,
      warnings: stagedInstall.warnings,
    };
  } catch (error) {
    throw await errorAfterCleanups(error, [...(staged ? [staged.dispose] : []), locked.dispose]);
  }
}

/**
 * Installs selections that have no lock entry, keeping every existing lock entry. On failure, rolls
 * back a started transaction, removes a `.calavera/cache/npm` this attempt created and each folder it
 * created that is empty by then, and reports the underlying cause. Any other file stays, because
 * someone else wrote it, and nothing is removed through a symbolic link (#1629). Registry cache
 * entries written to an existing `.calavera/cache/npm` remain.
 *
 * @param {ArtifactSelection[]} unlocked
 * @param {{ artifacts: ArtifactLockEntry[] }} lock
 * @param {boolean} dryRun
 * @param {ArtifactRegistry} registry
 * @param {((sources: Map<string, string>) => Promise<unknown>) | undefined} preflight
 * @param {{ managed: boolean, byId: Map<string, ArtifactLockEntry>, copies?: Map<string, string>, dryRunCommand?: string, afterCommit?: () => Promise<void>, wrote?: WroteText, checkRecords?: () => Promise<void>, overwrites?: import("./overwrites.js").AiOverwritePolicy }} approval
 *   Selections to install at an approved version, the hashes of the copies the approving dry run
 *   computed, the dry run a refusal of one of them names, and what runs right after the install
 *   commits.
 * @param {() => Promise<ProjectFormatter>} loadFormatter Formats the state and lock the install writes.
 */
async function installUnlockedArtifacts(
  unlocked,
  lock,
  dryRun,
  registry,
  preflight,
  approval,
  loadFormatter,
) {
  // The transaction creates the parent directories of the outputs it moves into place, and a
  // rollback restores files only, so remove the parents this attempt created, deepest first. The
  // staging folder in `.calavera/.transactions` is not listed, because the install and the rollback
  // each remove their own.
  const createdFolders = new Set([dirname(CACHE_ROOT), CACHE_ROOT]);
  for (const artifact of resolveAiArtifacts({ ai: unlocked })) {
    for (const path of aiArtifactOutputPaths(artifact)) {
      for (let parent = dirname(path); parent !== "." && parent !== dirname(parent);) {
        createdFolders.add(parent);
        parent = dirname(parent);
      }
    }
  }
  const existedBefore = new Set();
  for (const path of [CACHE_PATH, ...createdFolders]) {
    // `lstat`, not `fileExists`, so a symbolic link whose target is missing counts as existing,
    // and the cleanup below never removes a link the person made (#1193).
    try {
      await lstat(path);
      // This includes a `.calavera` that holds only the transaction lock (#611). Releasing the lock
      // removes that folder once it is empty, when taking the lock created it.
      existedBefore.add(path);
    } catch {
      // Missing, so this attempt may create it and the cleanup may remove it.
    }
  }
  let preflightFailed = false;

  try {
    return await stageArtifactInstall(
      { ai: unlocked },
      unlocked,
      {
        approvedById: approval.byId,
        approvedCopies: approval.copies,
        dryRunCommand: approval.dryRunCommand,
        afterCommit: approval.afterCommit,
        wrote: approval.wrote,
        checkRecords: approval.checkRecords,
        overwrites: approval.overwrites,
        advanceIds: new Set(),
        dryRun,
        managed: approval.managed,
        keptEntries: lock.artifacts,
        loadFormatter,
        preflight:
          preflight &&
          (async (sources) => {
            try {
              await preflight(sources);
            } catch (error) {
              preflightFailed = true;
              throw error;
            }
          }),
      },
      registry,
    );
  } catch (error) {
    const ids = unlocked.map(({ id }) => id).join(", ");
    const reason = error instanceof Error ? error.message : String(error);
    const stopped = preflightFailed
      ? // A stop for an approval says nothing about the artifacts.
        `Apply stopped before installing the unlocked artifacts this recipe selects (${ids})${errorOfType(error, OverwriteStop) ? "" : " because the recipe's artifacts cannot be applied"}`
      : `Could not ${dryRun ? "preview installing" : "install"} the unlocked artifacts this recipe selects (${ids})`;
    // Not "were not changed": under create-here, apply has already recorded the package.json it
    // created in the state before this step (#1085).
    // ADR-0024, Decision 4: `artifacts install --dry-run` resolves the tag again, so it cannot show
    // what was approved; a refused approved version names the dry run that approves it instead.
    // ADR-0031, Decision 6: a stop about an overwrite `--force` was given for names its own remedy,
    // because `artifacts install` has no `--force`.
    const remedy =
      errorOfType(error, OverwriteStop) && !errorOfType(error, OverwriteRefusal)
        ? ""
        : refusesApprovedVersion(error)
          ? `Check that the registry is the one you expect, then run ${approval.dryRunCommand ?? "the dry run"} again and review the versions it shows before you apply.`
          : approval.managed
            ? "Review the install with create-project-calavera artifacts install --dry-run."
            : `Review the install with ${approval.dryRunCommand ?? "the dry run"}.`;
    const message = `${stopped}, so this step did not change the artifact lock, artifact outputs, or Calavera state. ${reason}${remedy === "" ? "" : ` ${remedy}`}`;
    // #611: a journal this install did not create, and the staging folders beside it, belong to
    // another transaction, so the install leaves them, and the folders around them, as they are.
    if (!dryRun && !stoppedAtForeignJournal(error)) {
      try {
        if (await fileExists(TRANSACTION_PATH)) await recoverArtifactTransaction();
      } catch (recoveryError) {
        // The journal stays in place, so the next Calavera command retries the rollback.
        const recoveryReason =
          recoveryError instanceof Error ? recoveryError.message : String(recoveryError);
        throw new AggregateError(
          [error, recoveryError],
          `Could not install the unlocked artifacts this recipe selects (${ids}), and rolling back the partly committed install also failed, so the project may be partly changed. ${reason} Rollback failure: ${recoveryReason} Run create-project-calavera apply or any create-project-calavera artifacts command to retry the rollback.`,
          { cause: error },
        );
      }
      /** @type {unknown[]} */
      const cleanupErrors = [];
      const created = [CACHE_PATH, ...createdFolders].filter((path) => !existedBefore.has(path));
      for (const path of created.sort((a, b) => b.length - a.length)) {
        try {
          // A link that appeared meanwhile is not this install's, and can lead out of the project.
          if ((await firstLinkedFolder([path])) !== null) continue;
          // Only npm writes in its cache, so all of it goes. `rmdir` removes only an empty folder, so
          // nothing written by anyone else is lost.
          if (path === CACHE_PATH) await rm(path, { recursive: true, force: true });
          else await rmdir(path);
        } catch (cleanupError) {
          const code = /** @type {NodeJS.ErrnoException} */ (cleanupError).code ?? "";
          // A cache that is not empty after its removal is a failure, unlike a folder that stays.
          const isKept = KEPT_FOLDER_CODES.has(code) && (path !== CACHE_PATH || code === "ENOTDIR");
          if (!isKept) cleanupErrors.push(cleanupError);
        }
      }
      if (cleanupErrors.length > 0) {
        const cleanupReasons = cleanupErrors
          .map((cleanupError) =>
            cleanupError instanceof Error ? cleanupError.message : String(cleanupError),
          )
          .join(" ");
        throw new AggregateError(
          [error, ...cleanupErrors],
          `${message} Removing the directories this install created also failed, so empty directories may remain: ${cleanupReasons}`,
          { cause: error },
        );
      }
    }
    // A person who declined is not told that an install failed.
    if (errorOfType(error, OverwritesDeclined)) throw error;
    throw new Error(message, { cause: error });
  }
}

/**
 * @typedef {(run?: { wrote?: WroteText, checkRecords?: () => Promise<void> }) => Promise<unknown[]>} RestoreCopies
 *   Commits the package copies that were planned, and gives the failures to remove what it staged.
 */

/**
 * @typedef {(path: string, text: string, original?: string) => void} WroteText Receives a file a
 *   command wrote. `original` is the text it merged its own into, when the file was there.
 */

/**
 * A package copy a command writes (ADR-0029). `hash` covers the whole copy as written (Decision 6),
 * and `payloadHash` is the payload hash the lock records for it after the command (Decision 2).
 * `previousPayloadHash` is the hash the lock recorded before, present only when it differs
 * (Decision 4). `reason` says why the copy is written: `install` stages the package from the
 * registry, `rebuild` copies a locked package that is missing or changed from the artifact cache,
 * and `reformat` rewrites the files of a copy that the project's formatter would change
 * (Decision 5).
 *
 * @typedef {{ id: string, version: string, path: string, hash: string, reason: "install" | "rebuild" | "reformat", payloadHash: string, previousPayloadHash?: string }} PackageCopyWrite
 *
 * What a command decided about the artifact package copies: the copies it writes, the state's
 * record of every copy it checked or wrote, with the fingerprint of the formatter's inputs, and
 * each file of a written copy that Oxfmt formats but Calavera keeps byte-exact, because it cannot
 * check the formatter's output for its type (Decision 1). `formatterInputs` is undefined outside
 * a Vite+ project, where copies are not formatted.
 *
 * @typedef {{ writes: PackageCopyWrite[], records: import("./state.js").PackageCopyRecord[], formatterInputs: string | undefined, unchecked: string[] }} PackageCopyPlan
 */

/**
 * The path of a package copy relative to the project root, as the formatter reads it.
 *
 * @param {string} id
 * @param {string} version
 */
function packageCopyTarget(id, version) {
  return `${PACKAGE_PATH}/${id}/${version}`;
}

/**
 * @param {PackageCopyWrite["reason"]} reason
 * @param {{ id: string, version: string, payloadHash?: string }} locked The lock entry the copy
 *   replaces, or the selection it installs.
 * @param {string} payloadHash
 * @param {string} hash
 * @returns {PackageCopyWrite}
 */
function packageCopyWrite(reason, locked, payloadHash, hash) {
  return {
    id: locked.id,
    version: locked.version,
    path: packageCopyTarget(locked.id, locked.version),
    hash,
    reason,
    payloadHash,
    ...(locked.payloadHash !== undefined && locked.payloadHash !== payloadHash
      ? { previousPayloadHash: locked.payloadHash }
      : {}),
  };
}

/**
 * Refuses a package copy whose bytes differ from the ones the approving dry run computed, before
 * anything is written (ADR-0029, Decision 6). `approved` maps `<id>@<version>` to the copy's hash;
 * without it, as for an apply without a plan, nothing is compared.
 *
 * @param {PackageCopyWrite[]} writes
 * @param {Map<string, string> | undefined} approved
 * @param {string | undefined} dryRunCommand
 */
function assertApprovedCopies(writes, approved, dryRunCommand) {
  if (approved === undefined) return;
  for (const write of writes) {
    if (approved.get(`${write.id}@${write.version}`) === write.hash) continue;
    throw new ApprovedVersionRefusal(
      `The dry run that approved this apply computed ${approved.has(`${write.id}@${write.version}`) ? "other bytes for" : "no write of"} ${write.path} than apply would write, so Calavera stopped before writing anything, because what apply writes must be what the dry run showed. The project's vite.config.ts, its .editorconfig, the installed vite-plus, or the copy itself may have changed since the dry run. Run ${dryRunCommand ?? "the dry run"} again and review what it shows.`,
    );
  }
}

/**
 * Finds the payload of each locked selection in `recipe`, and plans the package copies the
 * command writes (ADR-0029). A payload that is missing from `.calavera/packages/`, or that no
 * longer matches its lock entry, is rebuilt from the lock through the offline cache into a
 * temporary folder outside the project, and formatted with the project's formatter (#988,
 * Decision 4). In a Vite+ project, a copy that matches its lock is checked against the formatter
 * when the formatter's inputs or the copy changed since the state's record, and a copy with a file
 * out of shape is formatted into a temporary folder too (Decision 5). The returned sources point
 * at the temporary folders, so a caller can plan against them before it writes anything. Unless
 * this is a dry run, call `restore` after the command's last planning step: it commits the copies
 * and the lock's new payload hashes in one artifact transaction. Call `dispose` to remove the
 * temporary folders.
 *
 * @param {{ ai?: unknown }} recipe
 * @param {boolean} [dryRun]
 * @param {ArtifactServices} [services]
 * @param {{ shapeCheck?: boolean, managed?: boolean }} [options] Without `shapeCheck`, copies that
 *   match their lock are not checked against the formatter (Decision 5), as for copies an install just
 *   wrote. `managed` is false in a project that Calavera does not manage, for the remedies.
 * @returns {Promise<{ sources: Map<string, string>, copies: PackageCopyPlan, restore: RestoreCopies, dispose: () => Promise<void> }>}
 *   `restore` returns the failures to remove its staging folder, which the caller reports.
 */
export async function lockedArtifactSources(
  recipe,
  dryRun = false,
  services = {},
  { shapeCheck = true, managed = true } = {},
) {
  await recoverArtifactTransaction({ readOnly: dryRun });
  const registry = artifactRegistry(services);
  const loadFormatter = artifactFormatterLoader(services);
  /** @type {Map<string, string>} */
  const sources = new Map();
  /** @type {(PackageCopyWrite & { stage: string })[]} */
  const writes = [];
  /** @type {PackageCopyPlan} */
  const copies = { writes: [], records: [], formatterInputs: undefined, unchecked: [] };
  /** @type {string[]} */
  const temporaryRoots = [];
  const dispose = () =>
    runCleanups(temporaryRoots.map((root) => () => removeTemporaryFolder(root)));
  /** @type {RestoreCopies} */
  const restore = async (run) =>
    !dryRun && writes.length > 0 ? commitPackageCopies(writes, loadFormatter, run) : [];
  const packageSelections = Array.isArray(recipe.ai)
    ? recipe.ai.filter(
        (/** @type {unknown} */ item) =>
          item &&
          typeof item === "object" &&
          !Array.isArray(item) &&
          ("id" in item || "src" in item),
      )
    : [];
  if (packageSelections.length === 0) return { sources, copies, restore, dispose };

  const selections = normalizeSelections(packageSelections);
  const lock = await readLock();
  const lockedById = new Map(lock.artifacts.map((entry) => [entry.id, entry]));
  /** @type {{ entry: ArtifactLockEntry, root: string, target: string, payload: string }[]} */
  const kept = [];
  /** @param {string} prefix */
  const temporaryFolder = async (prefix) => {
    const root = await createTemporaryFolder(prefix);
    temporaryRoots.push(root);
    return root;
  };

  try {
    const formatter = await loadFormatter();
    for (const selection of selections) {
      const entry = lockedById.get(selection.id);
      if (!entry) {
        throw new Error(
          `Artifact ${selection.id} is not locked. Run create-project-calavera artifacts install.`,
        );
      }
      const artifact = artifactForId(selection.id);
      if (!artifact) throw new Error(`Unknown Calavera artifact: ${selection.id}.`);
      const target = packageCopyTarget(selection.id, entry.version);
      const root = resolve(target);
      const payloadPath = resolve(root, artifact.payload);
      const validLocalPayload =
        (await fileExists(payloadPath)) &&
        (await hashArtifactPayload(payloadPath)) === entry.payloadHash;
      if (validLocalPayload) {
        sources.set(selection.id, payloadPath);
        kept.push({ entry, root, target, payload: artifact.payload });
        continue;
      }

      const { stage, extracted } = await rebuildLockedPackage(
        entry,
        await temporaryFolder("calavera-locked-artifact-"),
        dryRun,
        registry,
        managed,
      );
      // Decision 4: the rebuilt bytes are the locked tarball's, so a formatted payload whose hash
      // differs from the lock's means that something other than the package changed, such as the
      // formatter's settings, and its hash is recorded.
      const formatted = await formatPackageCopy(stage, target, formatter);
      copies.unchecked.push(...formatted.unchecked);
      const payloadHash = formatted.changed
        ? await hashArtifactPayload(extracted.payloadPath)
        : extracted.payloadHash;
      writes.push({
        ...packageCopyWrite("rebuild", entry, payloadHash, await packageCopyHash(stage)),
        stage,
      });
      sources.set(selection.id, extracted.payloadPath);
    }

    if (formatter.copies !== undefined && shapeCheck) {
      copies.formatterInputs = await formatter.copies.inputs();
      const recorded = (await readState()).packageCopies;
      const recordedHashes = new Map(
        (recorded?.copies ?? []).map(({ id, version, hash }) => [`${id}@${version}`, hash]),
      );
      /** @type {Map<string, string>} */
      const keptHashes = new Map();
      for (const { entry, root } of kept) {
        keptHashes.set(entry.id, await packageCopyHash(root));
      }
      // Decision 5, step 1: nothing can have moved a copy out of the formatter's shape while the
      // formatter's inputs and every copy are as the state records them.
      const unchanged =
        recorded?.formatterInputs === copies.formatterInputs &&
        kept.every(
          ({ entry }) =>
            recordedHashes.get(`${entry.id}@${entry.version}`) === keptHashes.get(entry.id),
        );
      if (!unchanged && kept.length > 0) {
        // Step 2: one vp fmt run over the copies at their real paths lists the files out of shape,
        // and only those go through a stdin run and its output check.
        /** @type {string[]} */
        const checked = [];
        for (const { root, target } of kept)
          checked.push(...(await checkedCopyFiles(root, target)));
        const outOfShape = new Set(await formatter.copies.outOfShape(checked));
        for (const { entry, root, target, payload } of kept) {
          const files = (await checkedCopyFiles(root, target))
            .filter((path) => outOfShape.has(path))
            .map((path) => path.slice(target.length + 1));
          if (files.length === 0) continue;
          const stage = join(await temporaryFolder("calavera-package-copy-"), "package");
          await cp(root, stage, { recursive: true });
          // A file that vp fmt lists in place but whose stdin output is its current bytes is left
          // alone, so the copy is not reported as rewritten with the bytes it already holds. This
          // also keeps the check after an install from writing a copy the dry run did not plan.
          const { changed } = await formatPackageCopy(stage, target, formatter, { only: files });
          if (!changed) continue;
          copies.unchecked.push(...(await uncheckedCopyFiles(stage, target)));
          const payloadPath = resolve(stage, payload);
          writes.push({
            ...packageCopyWrite(
              "reformat",
              entry,
              await hashArtifactPayload(payloadPath),
              await packageCopyHash(stage),
            ),
            stage,
          });
          sources.set(entry.id, payloadPath);
          keptHashes.delete(entry.id);
        }
      }
      // The record of every copy, in the recipe's order, with its hash as this command leaves it.
      for (const selection of selections) {
        const write = writes.find(({ id }) => id === selection.id);
        const entry = /** @type {ArtifactLockEntry} */ (lockedById.get(selection.id));
        const hash = write?.hash ?? keptHashes.get(selection.id);
        if (hash !== undefined) copies.records.push({ id: entry.id, version: entry.version, hash });
      }
    }
    // The lock's new hashes are formatted in the dry run as well, so it stops where apply would.
    if (writes.some(({ previousPayloadHash }) => previousPayloadHash !== undefined)) {
      await formatRecordText(LOCK_PATH, lockWithPayloadHashes(lock, writes), loadFormatter);
    }
  } catch (error) {
    throw await errorAfterCleanups(error, [dispose]);
  }
  copies.writes = writes.map(({ stage: _stage, ...write }) => write);
  return { sources, copies, restore, dispose };
}

/**
 * `lock` with the payload hash of each copy in `writes` that changes it.
 *
 * @param {{ artifacts: ArtifactLockEntry[] }} lock
 * @param {PackageCopyWrite[]} writes
 */
function lockWithPayloadHashes(lock, writes) {
  const changed = new Map(
    writes
      .filter(({ previousPayloadHash }) => previousPayloadHash !== undefined)
      .map(({ id, version, payloadHash }) => [`${id}@${version}`, payloadHash]),
  );
  return {
    ...lock,
    artifacts: lock.artifacts.map((entry) => {
      const payloadHash = changed.get(`${entry.id}@${entry.version}`);
      return payloadHash === undefined ? entry : { ...entry, payloadHash };
    }),
  };
}

/**
 * Commits the package copies in `writes` and the lock's new payload hashes in one artifact
 * transaction, so an interruption leaves either the old copies with the old hashes or the new
 * copies with the new hashes (ADR-0029, Decision 4). The lock is read again here, because an
 * install earlier in the same apply can have changed it since the copies were planned.
 *
 * @param {(PackageCopyWrite & { stage: string })[]} writes
 * @param {() => Promise<ProjectFormatter>} loadFormatter
 * @param {{ wrote?: WroteText, checkRecords?: () => Promise<void> }} [run] `wrote` receives the lock's
 *   text when the commit replaced it, and `checkRecords` stops the commit before its first move.
 * @returns {Promise<unknown[]>} The failures to remove the staging folder after the commit.
 */
async function commitPackageCopies(writes, loadFormatter, { wrote, checkRecords } = {}) {
  /** @type {string | undefined} */
  let lockText;
  const stagingRoot = resolve(TRANSACTION_ROOT, `${Date.now()}-${process.pid}-copies`);
  let commitStarted = false;
  try {
    await mkdir(join(stagingRoot, "packages"), { recursive: true });
    /** @type {{ staged: string, target: string }[]} */
    const operations = [];
    for (const write of writes) {
      const staged = join(stagingRoot, "packages", write.id);
      await cp(write.stage, staged, { recursive: true });
      operations.push({ staged, target: resolve(write.path) });
    }
    if (writes.some(({ previousPayloadHash }) => previousPayloadHash !== undefined)) {
      lockText = await formatRecordText(
        LOCK_PATH,
        lockWithPayloadHashes(await readLock(), writes),
        loadFormatter,
      );
      const stagedLock = join(stagingRoot, "records", "artifacts.lock.json");
      await mkdir(dirname(stagedLock), { recursive: true });
      await writeFile(stagedLock, lockText, { flag: "wx" });
      operations.push({ staged: stagedLock, target: resolve(LOCK_PATH) });
    }
    commitStarted = true;
    await commitArtifactTransaction(stagingRoot, operations, checkRecords);
    commitStarted = false;
    if (lockText !== undefined) wrote?.(LOCK_PATH, lockText);
  } catch (error) {
    // A commit that failed part way leaves its journal and staging for recovery.
    if (commitStarted && !stoppedAtForeignJournal(error) && (await fileExists(TRANSACTION_PATH))) {
      throw error;
    }
    throw errorWithLeftovers(
      error,
      await cleanupFailures([() => removeStagingFolder(stagingRoot)]),
    );
  }
  // The copies are in place, so a staging folder that stays is reported, not an error (#1033).
  return cleanupFailures([() => removeStagingFolder(stagingRoot)]);
}

/**
 * Why a dry run could not copy the artifact cache it resolves through. The dry run cannot tell what
 * apply would do then, so it stops, and `code` and `cause` keep the file-system error (#1336). The
 * message names the file or folder the error names, never text from the configuration: for a full
 * disk the copy it was writing, which is in the system's temporary folder, and otherwise the entry
 * it was reading.
 */
export class CacheCopyError extends Error {
  /** @param {unknown} cause A Node.js file-system error, which always carries a code. */
  constructor(cause) {
    const { code, path, dest } = /** @type {NodeJS.ErrnoException & { dest?: unknown }} */ (cause);
    const named = code === "ENOSPC" && typeof dest === "string" ? dest : path;
    const remedy =
      code === "ENOSPC"
        ? "Free space in the system's temporary folder"
        : "Fix what the error code names";
    super(
      `Calavera could not copy the artifact cache ${CACHE_PATH} into the system's temporary folder (${code}${typeof named === "string" ? ` at ${named}` : ""}). A dry run resolves through this copy so that it never changes the cache. ${remedy}, then run the dry run again.`,
      { cause },
    );
    this.name = "CacheCopyError";
    this.code = code;
  }
}

/**
 * The error codes for which the dry run's cache copy leaves an entry out: a link that leads nowhere
 * or into a loop, and an entry the process cannot reach or read. A lookup through the real cache
 * could not read such an entry either.
 */
const CACHE_COPY_LEFT_OUT = new Set([
  "ENOENT",
  "ELOOP",
  "EACCES",
  "EPERM",
  "ENAMETOOLONG",
  "ENOTDIR",
]);

/**
 * Whether the dry run's cache copy leaves out the entry whose `stat` or `access` threw `error`.
 *
 * @param {unknown} error
 */
export function cacheCopyLeavesOut(error) {
  return CACHE_COPY_LEFT_OUT.has(String(/** @type {NodeJS.ErrnoException} */ (error)?.code));
}

/**
 * The identity of a file-system entry, which is the same for every path that leads to it. The
 * numbers are bigints, because an inode number can exceed what a JavaScript number holds exactly.
 *
 * @param {import("node:fs").BigIntStats} stats
 */
const identityOf = (stats) => `${stats.dev}:${stats.ino}`;

/**
 * Copies the artifact cache `source` into `destination`, which must not exist, for a dry run to
 * resolve through, so the lookup never changes the project's cache or the folder a link in it
 * points to (#1336). Links are followed, so the copy holds files, not links that lead outside it,
 * and it keeps the modes of what it copies, so a lookup that cannot write to the real cache cannot
 * write to the copy either.
 *
 * The copy leaves out what a lookup through the real cache, as apply makes it, never reads, so
 * that the dry run decides as apply does. npm reads only the cache entries of the package it looks
 * up, so an entry it cannot read elsewhere in the cache never stops apply, but it would stop the
 * copy. The copy therefore leaves out:
 *
 * - a link that leads nowhere or into a loop of links;
 * - anything that is neither a file nor a folder, such as a FIFO or a socket;
 * - a file the process cannot read, and a folder it cannot list or enter;
 * - a folder that a link leads back into while the copy is inside it, which ends a loop of folder
 *   links;
 * - the copy itself, which a link to a folder that holds the system's temporary folder reaches.
 *
 * What is left fails only for a reason such as a full disk, too many open files, or a cache that
 * another program changes during the copy. Four cases still differ from apply. A folder link on the
 * lookup's own path that leads back to one of its ancestors, such as `index-v5 -> .`, is left out
 * as a loop, although npm reads through it. A folder the process can enter but not list
 * is left out, although npm opens the files inside it by name. The copy belongs to the current
 * user, so a lookup can write to the copy of a cache folder that another user owns. And when the
 * system's temporary folder is inside the cache itself, Node.js refuses the copy
 * (ERR_FS_CP_EINVAL), so the dry run stops.
 *
 * @param {string} source An absolute path.
 * @param {string} destination
 * @returns {Promise<void>}
 */
async function copyCacheForDryRun(source, destination) {
  // Each folder the copy has entered, by the path it reached it through, mapped to the folder's
  // identity. `cp` asks the filter about a folder before anything inside it, so every folder on
  // the path to an entry is already here.
  /** @type {Map<string, string>} */
  const entered = new Map();
  // `cp` makes `destination` after the filter accepts `source`, so it is read on a later call.
  /** @type {string | undefined} */
  let destinationIdentity;
  try {
    await cp(source, destination, {
      recursive: true,
      dereference: true,
      filter: async (path) => {
        let stats;
        try {
          stats = await stat(path, { bigint: true });
          await access(
            path,
            stats.isDirectory() ? constants.R_OK | constants.X_OK : constants.R_OK,
          );
        } catch (error) {
          // A link that leads nowhere or into a loop, or an entry the process cannot read, is left
          // out. Any other error stops the copy, so a passing problem such as too many open files
          // is reported with its own code instead of as a package missing from the cache.
          if (cacheCopyLeavesOut(error)) return false;
          throw error;
        }
        if (!stats.isDirectory()) return stats.isFile();
        const identity = identityOf(stats);
        destinationIdentity ??= await stat(destination, { bigint: true }).then(
          identityOf,
          () => undefined,
        );
        if (identity === destinationIdentity) return false;
        for (let parent = dirname(path); entered.has(parent); parent = dirname(parent)) {
          if (entered.get(parent) === identity) return false;
        }
        entered.set(path, identity);
        return true;
      },
    });
  } catch (error) {
    throw new CacheCopyError(error);
  }
}

/**
 * Rebuilds the package `entry` locks, offline from the project's artifact cache, into
 * `temporaryRoot/package`, with the tarball's bytes. The resolved integrity must equal the lock's,
 * and pacote verifies the cached tarball against it, so the bytes are the locked package's. The
 * payload is not compared with the lock's `payloadHash`: that hash covers the payload as Calavera
 * wrote it into the project, which the project's formatter can change (ADR-0029, Decision 4), so
 * the caller formats the rebuilt copy and records its hash. A dry run resolves through a copy of
 * the cache in `temporaryRoot`, so it leaves the project's cache, and the folder a linked cache
 * points to, unchanged. The caller owns `temporaryRoot` and removes it.
 *
 * @param {ArtifactLockEntry} entry
 * @param {string} temporaryRoot An empty folder outside the project.
 * @param {boolean} dryRun
 * @param {ArtifactRegistry} registry
 * @param {boolean} [managed] False in a project that Calavera does not manage, for the remedies.
 */
export async function rebuildLockedPackage(entry, temporaryRoot, dryRun, registry, managed = true) {
  const stage = join(temporaryRoot, "package");
  const cache = dryRun ? join(temporaryRoot, "cache") : resolve(CACHE_PATH);
  try {
    if (dryRun && (await fileExists(CACHE_PATH))) {
      await copyCacheForDryRun(resolve(CACHE_PATH), cache);
    }
    await mkdir(stage, { recursive: true });
    const resolution = await registry.resolve({
      id: entry.id,
      tag: entry.tag,
      version: entry.version,
      cache,
      offline: true,
    });
    // #1364: the integrity covers every file of the tarball, so it is compared before the
    // package is extracted, as `assertLockedIntegrity` compares it for `artifacts install`, and
    // pacote then verifies the cached bytes against it (ADR-0029, Decision 3).
    if (resolution.integrity !== entry.integrity) {
      // The rebuild has no recipe path, so the remedy names the update command's flags in words.
      throw Object.assign(
        new Error(
          `${integrityMismatch(resolution, entry, "the artifact lock records")}, so Calavera stopped before it rebuilt the locked package ${entry.id}, which is missing from, or changed in, ${PACKAGE_PATH}. A published version does not change, so the project's artifact cache in ${CACHE_PATH}, the registry, or the npm configuration that selects it may have changed. Check that the registry is the one you expect. ${managed ? `To lock what it serves on purpose, run create-project-calavera artifacts update ${[entry.id, ...artifactTagFlags(entry.tag)].join(" ")}, with --config when the recipe is not calavera.config.json, which resolves the artifact again and locks what the registry serves.` : LEFTOVER_LOCK_REMEDY}`,
        ),
        { code: INTEGRITY_MISMATCH },
      );
    }
    const extracted = await registry
      .extract(resolution, stage, packageJson.version)
      .catch((/** @type {unknown} */ error) => {
        if (/** @type {{ code?: unknown }} */ (error)?.code !== "EINTEGRITY") throw error;
        // #1561: the cache holds other bytes under the lock's integrity. A dry run reads a copy
        // of the cache, so the message names the project's cache, not the copy. The remedy leads with
        // the command that downloads the locked versions again, which the offline rebuild never
        // does; that download replaces the failing entry and keeps the rest of the cache.
        throw Object.assign(
          new Error(
            `The project's artifact cache in ${CACHE_PATH} holds other bytes for ${entry.id} ${entry.version} than its lock entry's integrity allows, so Calavera stopped before it rebuilt the locked package. The cache may have been changed or damaged, and it keeps the bytes so you can inspect them. ${managed ? `Run create-project-calavera artifacts install, with --config when the recipe is not calavera.config.json, which downloads the locked versions again, checks them against the lock, and replaces the cache entry that fails. Only if that does not recover the package, remove ${CACHE_PATH} and run it again.` : LEFTOVER_LOCK_REMEDY}`,
            { cause: error },
          ),
          { code: "EINTEGRITY" },
        );
      });
    return { stage, extracted };
  } finally {
    // The copy keeps the modes of the cache's folders, so a read-only folder would stop the
    // caller's removal of `temporaryRoot`. Nothing reads the copy after the lookup, so its folders
    // are made writable now, before any removal starts (#1336). When that fails, the removal
    // reports the folder it leaves, so the failure never replaces the lookup's outcome.
    if (dryRun) await makeFoldersRemovable(cache).catch(() => {});
  }
}

/**
 * Stops a command that changes Calavera's records in a project that Calavera does not manage, or whose
 * mode it cannot tell (ADR-0035, Decision 4). It comes after the checks of the command's own input.
 *
 * @param {string} command
 * @param {unknown} recipe
 * @param {string} config
 */
async function requireManagedProject(command, recipe, config) {
  const mode = await findProjectMode();
  if (mode.mode === "unknown") throw unknownModeError(mode, { again: `run ${command} again` });
  if (mode.mode === "not-managed") throw notManagedError(command, { recipe, config });
}

/**
 * @param {ArtifactOptions} options
 * @param {() => Promise<ProjectFormatter>} loadFormatter Formats the recipe the migration writes.
 */
async function migrateRecipe(options, loadFormatter) {
  const text = await readRecipeText(options.config);
  const recipe = /** @type {Record<string, unknown>} */ (parseJSON(text, options.config));
  const items = Array.isArray(recipe.ai) ? recipe.ai : undefined;
  let migrated = 0;
  const ai = items?.map((/** @type {unknown} */ item) => {
    if (!item || typeof item !== "object" || Array.isArray(item) || !("src" in item)) return item;
    // #1024: recipe validation trims a legacy src, so the migration trims it too.
    const src = String(item.src).trim();
    const artifact = artifactForLegacyPath(src);
    if (!artifact) throw new Error(`Unknown legacy artifact path: ${src}.`);
    migrated += 1;
    const target = "target" in item ? item.target : undefined;
    return { id: artifact.id, ...(target ? { target } : {}) };
  });
  await requireManagedProject("artifacts migrate", recipe, options.config);
  if (ai === undefined) return { command: "artifacts migrate", migrated: 0 };
  if (migrated > 0) {
    const path = relative(process.cwd(), resolve(options.config));
    // #1078: the recipe is written back from its parsed value, so a hand-edited recipe can lose a
    // repeated key or a number's spelling. The migration stops before writing, in a dry run too.
    // The problem names a line rather than a value, because the recipe records input values. The
    // check asks the formatter the write below uses, so it judges the spelling that is written.
    const loss = await rewriteLossProblem(
      text,
      path,
      await generatedJSONFormatter(path, loadFormatter),
      {
        withoutValues: true,
      },
    );
    if (loss !== undefined) {
      throw new Error(
        `${path} ${loss}. artifacts migrate rewrites the whole recipe to replace each legacy entry, so it stops instead of changing that silently. Edit that line, then run artifacts migrate again.`,
      );
    }
    // #987: formatted as apply formats the recipe (#669), so the Vite+ pre-commit hook leaves it
    // as written. A dry run formats it too, so it stops where the migration would.
    const recipeText = await formatRecordText(path, { ...recipe, ai }, loadFormatter);
    if (!options.dryRun) await writeAtomicText(options.config, recipeText);
  }
  return {
    command: "artifacts migrate",
    dryRun: options.dryRun,
    migrated,
    recipe: { ...recipe, ai },
  };
}

/**
 * @param {ArtifactOptions} options
 * @param {ArtifactRegistry} registry Resolves update checks and, offline, the cached packages the
 *   phase function compares unrecorded outputs with.
 * @param {() => Promise<ProjectFormatter>} loadFormatter Formats the state when the cache block is recorded.
 * @param {{ readOnly?: boolean, updateCheckDeadlineMs?: number }} [mode] With `readOnly`, as
 *   `readArtifactStatus` runs it, the report plans no cache block and resolves through a temporary
 *   cache, so it writes nothing. `updateCheckDeadlineMs` bounds each registry lookup (#1138).
 */
async function artifactStatus(
  options,
  registry,
  loadFormatter,
  { readOnly = false, updateCheckDeadlineMs = UPDATE_CHECK_DEADLINE_MS } = {},
) {
  const commandName = /** @type {"artifacts status" | "artifacts doctor"} */ (
    `artifacts ${options.artifactAction ?? "status"}`
  );
  // ADR-0020, Decision 1: the phase function classifies the project first, and writes nothing. The
  // read-only report runs no project code, so the project's formatter never loads for it (owner
  // decision 24); the commands load it as apply does.
  const phase = await deriveProjectPhase({
    config: options.config,
    runsProjectCode: !readOnly,
    registry,
  });
  if (phase.phase === "pending-transaction") {
    // Only artifacts doctor and the read-only report get here: artifacts status recovers the
    // transaction before it reports (owner decision 20). Nothing is planned, written, or resolved.
    return pendingTransactionReport(options.config, commandName, phase);
  }
  const recipeFound = phase.records?.recipe === true;
  const recipe = recipeFound ? await readJson(options.config) : {};
  const selections = normalizePackageSelections(recipe.ai);
  const selectedIds = new Set(selections.map(({ id }) => id));
  /** @param {string[]} positionals @param {string[]} [flags] */
  const command = (positionals, flags) =>
    artifactCommand(recipe, options.config, positionals, flags);
  // The writing `artifacts` commands work only in a project that Calavera manages, so the report names
  // them only there (ADR-0035, Decision 4). While the mode is unknown apply stops too, so it names no
  // command, and the phase line says what settles the mode.
  const namesWriters = phase.mode?.mode === "managed";
  const isModeUnknown = phase.mode?.mode === "unknown";
  const install = namesWriters
    ? command(["install"])
    : isModeUnknown
      ? null
      : calaveraCommand(recipe, options.config, ["apply"], ["--dry-run"]);
  const state = await readState();
  const lockEntries = phase.artifacts.filter(({ lockEntry }) => lockEntry !== null);
  // #960: checking for updates resolves every lock entry and unlocked selection through the cache.
  const resolvesPackages = Boolean(options.checkUpdates && phase.artifacts.length > 0);
  // ADR-0020, Decision 1: the cache block belongs to a project whose records it joins, so it is
  // planned and the project's cache used only with a state file, in composed, applied, or drifted.
  // In any other phase, such as once the state is gone, the report resolves through a temporary
  // cache, as a dry run does, and writes nothing. A read-only report (#1052) never plans it.
  const joinsRecords =
    !readOnly &&
    phase.records?.state === true &&
    ["composed", "applied", "drifted"].includes(phase.phase);
  // #1209: the update check fills the registry cache in `.calavera/cache` even when the cache block
  // is already recorded and `commitArtifactCacheBlock` writes nothing, so a linked `.calavera` stops
  // the report and its dry run here, as it stops an install.
  if (resolvesPackages && joinsRecords) await refuseLinkedArtifactFolders([dirname(CACHE_ROOT)]);
  // ADR-0035, Decision 4: only a project that Calavera manages gets the block and the cache.
  const writesCache = joinsRecords && phase.mode?.mode === "managed";
  const cacheBlock =
    resolvesPackages && writesCache
      ? await planArtifactCacheBlock(
          state,
          await artifactCacheIgnoreLines(recipe, { resolvesPackages }),
          `artifacts ${options.artifactAction} --check-updates`,
        )
      : undefined;
  // Owner decision of 2026-11-25 on #1112: when the formatter cannot format the state that
  // records the block, the report writes no block, resolves through a temporary cache, and says
  // so: a note in artifacts status, which exits 0, and an error in artifacts doctor, which names
  // the cache block and says it is not a finding about the phase or an artifact (Decision 5).
  /** @type {string | null} */
  let cacheBlockProblem = null;
  /** @type {typeof cacheBlock} */
  let recordedBlock = cacheBlock;
  if (cacheBlock) {
    // The status report has no field for a folder left behind (#1172), so a staging folder that
    // stays still stops the report, now with the folder and its remedy (#1136).
    /** @type {Awaited<ReturnType<typeof commitArtifactCacheBlock>>} */
    let leftoverFailures = [];
    try {
      leftoverFailures = await commitArtifactCacheBlock(
        cacheBlock,
        state,
        loadFormatter,
        options.dryRun,
        MANAGED,
        { reportsFormatFailure: true },
      );
    } catch (error) {
      if (!(error instanceof CacheBlockFormatFailure)) throw error;
      recordedBlock = undefined;
      // The formatter failure's own reason names its kind and remedy, so the line stands alone
      // even when the managed-file check did not run the formatter.
      cacheBlockProblem = `Calavera did not record the artifact cache block in ${GITIGNORE_PATH}, because the project's formatter could not format ${STATE_PATH}, so this report resolved packages through a temporary cache and wrote nothing. This is not a finding about the project's phase or an artifact. ${formatterFailure(STATE_PATH, error.formatterFailure, undefined).reason}`;
    }
    if (leftoverFailures.length > 0) {
      throw errorWithLeftovers(
        new Error("Calavera could not remove the staging folder of the artifact cache block."),
        leftoverFailures,
      );
    }
  }
  const temporaryCache =
    resolvesPackages && (options.dryRun || !writesCache || cacheBlockProblem !== null)
      ? await mkdtemp(join(tmpdir(), "calavera-artifact-status-"))
      : undefined;
  const cache = temporaryCache ?? resolve(CACHE_PATH);
  // A failed update check names this command, so a person can retry the same report (#993).
  const retryCommand = command([options.artifactAction ?? "status"], ["--check-updates"]);
  // The URLs of the registries that missed a lookup's deadline in this report. The lookups after
  // that one to the same registry are skipped instead of each waiting (#1138). The URL, path
  // included, is the key, so two registries on one host are told apart.
  /** @type {Set<string>} */
  const silentRegistries = new Set();
  try {
    const artifacts = [];
    for (const classified of phase.artifacts) {
      const { lockEntry: entry, outputs, condition, selected } = classified;
      if (entry === null) continue;
      const { latest, updateCheckFailure } = await checkForUpdate(
        options.checkUpdates,
        (signal, beforeLookup) =>
          registry.resolve({ id: entry.id, tag: entry.tag, cache, signal, beforeLookup }),
        {
          packageName: entry.package,
          tag: entry.tag,
          // `artifacts update` refuses an artifact the recipe does not select.
          followLatestCommand:
            namesWriters && entry.tag === "next" && selectedIds.has(entry.id)
              ? artifactUpdateCommand(recipe, options.config, entry.id, "latest")
              : null,
          retryCommand,
          deadlineMs: updateCheckDeadlineMs,
          silentRegistries,
        },
      );
      const updateAvailable = Boolean(latest && latest.version !== entry.version);
      artifacts.push({
        ...entry,
        installed: outputs.every(({ installed }) => installed),
        managed: outputs.every(({ managed }) => managed),
        locallyEdited: outputs.some(({ locallyEdited }) => locallyEdited),
        latestVersion: latest?.version ?? null,
        updateAvailable,
        releaseNotesUrl:
          latest && updateAvailable
            ? artifactReleaseNotesUrl(
                "repository" in latest ? latest.repository : undefined,
                latest.version,
              )
            : null,
        // `artifacts update` refuses an artifact the recipe does not select.
        updateCommand:
          namesWriters && updateAvailable && selectedIds.has(entry.id)
            ? artifactUpdateCommand(recipe, options.config, entry.id, entry.tag)
            : null,
        // #1111: `artifacts install` drops a leftover lock entry, so it is the entry's remedy.
        installCommand:
          namesWriters && selected === false && condition.name === "missing" ? install : null,
        // #992: without a recipe, status cannot say which lock entries an install would drop.
        selected,
        updateCheckFailure,
        condition,
        // A lock entry's output without a record is its unrecorded condition, with no note.
        unrecordedFiles: [],
      });
    }
    for (const { id, lockEntry, condition, outputs, unrecordedFiles } of phase.artifacts) {
      if (lockEntry !== null) continue;
      const selection = /** @type {{ id: string, target?: string }} */ (
        selections.find((candidate) => candidate.id === id)
      );
      const artifact = artifactForId(id);
      if (!artifact) throw new Error(`Unknown Calavera artifact: ${id}.`);
      const resolvedArtifact = resolveAiArtifacts({ ai: [selection] })[0];
      if (!resolvedArtifact) throw new Error(`Could not resolve artifact ${id}.`);
      const { latest, updateCheckFailure } = await checkForUpdate(
        options.checkUpdates,
        (signal, beforeLookup) =>
          registry.resolve({ id, tag: "latest", cache, signal, beforeLookup }),
        {
          packageName: artifact.packageName,
          tag: "latest",
          followLatestCommand: null,
          retryCommand,
          deadlineMs: updateCheckDeadlineMs,
          silentRegistries,
        },
      );
      artifacts.push({
        id,
        type: artifact.type,
        package: artifact.packageName,
        version: null,
        resolved: null,
        integrity: null,
        tag: "latest",
        manifestVersion: null,
        ...(selection.target ? { target: selection.target } : {}),
        destination: resolvedArtifact.path,
        payloadHash: null,
        // From the files, as for a lock entry, so the fields agree with the condition: a
        // selection whose recorded files were edited is installed, managed, and edited.
        installed: outputs.every(({ installed }) => installed),
        managed: outputs.every(({ managed }) => managed),
        locallyEdited: outputs.some(({ locallyEdited }) => locallyEdited),
        latestVersion: latest?.version ?? null,
        updateAvailable: false,
        releaseNotesUrl: null,
        updateCommand: null,
        installCommand: install,
        selected: true,
        updateCheckFailure,
        condition,
        unrecordedFiles: unrecordedFileEntries(id, unrecordedFiles, {
          recipe,
          config: options.config,
          isModeUnknown,
        }),
      });
    }
    // `--all` moves every selected artifact to the one channel `--tag` names, so it is offered only
    // while every locked selection follows the same channel.
    const selectedChannels = new Set(
      lockEntries
        .map(({ lockEntry }) => /** @type {ArtifactLockEntry} */ (lockEntry))
        .filter(({ id }) => selectedIds.has(id))
        .map(({ tag }) => tag),
    );
    // Only a selected artifact has an update command, so an offered `--all` has one channel.
    const [channel] = selectedChannels;
    const offersUpdateAll =
      selections.length > 1 &&
      selectedChannels.size === 1 &&
      artifacts.some(({ updateCommand }) => updateCommand !== null);
    // #993: `--all` resolves every selected artifact on the channel and stops at the first lookup
    // that fails, so it is withheld while a selected artifact's check failed, and status names them.
    const updateAllBlockedBy = offersUpdateAll
      ? artifacts
          .filter(({ id, updateCheckFailure }) => updateCheckFailure && selectedIds.has(id))
          .map(({ id }) => id)
      : [];
    const updateAll = offersUpdateAll && updateAllBlockedBy.length === 0;
    return {
      command: `artifacts ${options.artifactAction}`,
      dryRun: options.dryRun,
      ...reportedMode(
        /** @type {import("./project-mode.js").ProjectMode} */ (phase.mode),
        await realpath(process.cwd()),
      ),
      offline: !options.checkUpdates,
      updateAllCommand: updateAll
        ? command(["update"], ["--all", ...artifactTagFlags(channel)])
        : null,
      checkUpdatesCommand: options.checkUpdates ? null : command(["status"], ["--check-updates"]),
      updateAllBlockedBy,
      // ADR-0020, Decisions 4 and 5: artifacts doctor's verdict, which artifacts status reports
      // too: each artifact's condition, the phase line at the doctors' level, and the managed-file
      // check's formatter failures and plan problem, which apply stops on (owner decisions 15, 16,
      // and of 2026-11-25).
      ok:
        artifacts.every(isArtifactHealthy) &&
        phaseLine(phase, { command: "artifacts doctor", recipe, config: options.config }).level !==
          "error" &&
        phase.formatterFailures.length === 0 &&
        phase.managedFilePlanProblem === null &&
        cacheBlockProblem === null,
      artifacts,
      ignoreChanges: recordedBlock?.changes ?? [],
      pointers: artifactCachePointers(recordedBlock?.changes ?? []),
      phase: phase.phase,
      phaseLine: phaseLine(phase, {
        command: commandName,
        recipe,
        config: options.config,
        readOnly,
      }),
      formatterFailures: phase.formatterFailures,
      managedFilePlanProblem: phase.managedFilePlanProblem,
      cacheBlockProblem,
    };
  } finally {
    if (temporaryCache) await rm(temporaryCache, { recursive: true, force: true });
  }
}

/**
 * The project's formatter could not format the state that records the artifact cache block, so
 * the block was not written. Nothing was written when this is thrown. It keeps the formatter
 * failure as its cause, whose kind words the report; the report never quotes the failure's
 * message, which can quote a setting from the person's `.editorconfig`.
 */
class CacheBlockFormatFailure extends Error {
  /** @param {FormatterFailure} cause */
  constructor(cause) {
    super(
      "The project's formatter could not format the state that records the artifact cache block.",
      { cause },
    );
    this.name = "CacheBlockFormatFailure";
    this.formatterFailure = cause;
  }
}

/**
 * A registry lookup that missed its deadline (#1138). Status creates it, so the report can tell it
 * apart from a registry error that merely carries the same code.
 */
class UpdateCheckTimeout extends Error {
  /** @param {number} deadlineMs */
  constructor(deadlineMs) {
    super(`The registry did not answer within ${deadlineMs} ms.`);
    this.name = "UpdateCheckTimeout";
    this.code = "ELOOKUPTIMEOUT";
    this.deadlineMs = deadlineMs;
  }
}

/**
 * A lookup that status did not send, because an earlier lookup to the same registry missed its
 * deadline in this report (#1138).
 */
class UpdateCheckSkipped extends Error {
  /** @param {string} registryOrigin @param {number} deadlineMs */
  constructor(registryOrigin, deadlineMs) {
    super(
      `The registry ${registryOrigin} did not answer an earlier lookup within ${deadlineMs} ms.`,
    );
    this.name = "UpdateCheckSkipped";
    this.code = "ELOOKUPSKIPPED";
    this.registryOrigin = registryOrigin;
    this.deadlineMs = deadlineMs;
  }
}

/**
 * The npm configuration notes of a lookup that missed its deadline. Artifact-core attaches them
 * to the error the aborted request ends with, which usually arrives within the same turn of the
 * event loop as the abort. The lookup gets until the next turn, so a lookup that ignores the
 * abort cannot hold the report; it then has no notes.
 *
 * @param {Promise<unknown>} pending
 */
async function abortedLookupNotes(pending) {
  const late = await Promise.race([
    pending.then(
      () => undefined,
      (/** @type {unknown} */ error) => error,
    ),
    new Promise((done) => setImmediate(() => done(undefined))),
  ]);
  const fields = /** @type {{ npmDiagnostics?: unknown, unsetVariables?: unknown }} */ (late ?? {});
  return {
    npmDiagnostics: notesList(fields.npmDiagnostics),
    unsetVariables: notesList(fields.unsetVariables),
  };
}

/**
 * Asks the registry for the release on an artifact's channel when update checks are on. A failed
 * registry lookup is reported for that artifact alone, so the others still get a status (#993).
 * Each lookup is held to `context.deadlineMs` with the version notice's deadline and abort
 * (ADR-0019 Decision 2): at the deadline the lookup's signal is aborted, which ends pacote's
 * request, and the artifact is reported as ELOOKUPTIMEOUT, even if the lookup ignores the abort.
 * The lookup names its registry through `beforeLookup` before it sends a request. Once a lookup to
 * a registry times out, the registry's URL joins `context.silentRegistries`, and each later lookup
 * to that URL is stopped there and reported as ELOOKUPSKIPPED, with the same remedy, so the report
 * waits for one deadline per silent registry instead of one per artifact. The URL includes the
 * path, so a registry on the same host under another path is still checked. A lookup that never
 * names its registry, such as a test stand-in, is never skipped.
 * Only an error whose `code` names a registry, network, timeout, or TLS failure is reported this
 * way (see REGISTRY_LOOKUP_CODE). Every other error stops the report as before: Calavera's own,
 * which carry no code and say what to fix (an invalid npm configuration, a package whose identity
 * or integrity does not match, a lock entry with an unknown id or tag), and local file system or
 * Node errors, such as a cache folder Calavera cannot write. The report keeps a registry
 * error's `code`, `statusCode`, and the npm configuration notes Calavera adds, but never the
 * registry's message, because that is raw registry text, which can hold the request URL and
 * response details.
 *
 * @template {{ version: string }} T
 * @param {boolean | undefined} checkUpdates
 * @param {(signal: AbortSignal, beforeLookup: (registry: { origin: string, url: string }) => void) => Promise<T>} lookup
 * @param {{ packageName: string, tag: string, followLatestCommand: string | null, retryCommand: string, deadlineMs: number, silentRegistries: Set<string> }} context
 * @returns {Promise<{ latest: T | null, updateCheckFailure: import("./artifact-status-report.js").UpdateCheckFailure | null }>}
 */
async function checkForUpdate(checkUpdates, lookup, context) {
  if (!checkUpdates) return { latest: null, updateCheckFailure: null };
  /** @type {Promise<T> | undefined} */
  let pending;
  /** @type {{ origin: string, url: string } | undefined} */
  let lookupRegistry;
  /** @param {{ origin: string, url: string }} registry */
  const beforeLookup = (registry) => {
    lookupRegistry = registry;
    if (context.silentRegistries.has(registry.url)) {
      throw new UpdateCheckSkipped(registry.origin, context.deadlineMs);
    }
  };
  try {
    const latest = await withDeadline(
      context.deadlineMs,
      () => new UpdateCheckTimeout(context.deadlineMs),
      (signal) => (pending = lookup(signal, beforeLookup)),
    );
    return { latest, updateCheckFailure: null };
  } catch (error) {
    if (error instanceof UpdateCheckSkipped) {
      return { latest: null, updateCheckFailure: lookupSkippedFailure(error, context) };
    }
    if (error instanceof UpdateCheckTimeout) {
      if (lookupRegistry) context.silentRegistries.add(lookupRegistry.url);
      // withDeadline calls the lookup before its deadline can pass, so `pending` is set.
      const notes = await abortedLookupNotes(/** @type {Promise<T>} */ (pending));
      return { latest: null, updateCheckFailure: lookupTimeoutFailure(error, notes, context) };
    }
    const failure = updateCheckFailure(error, context);
    if (!failure) throw error;
    return { latest: null, updateCheckFailure: failure };
  }
}

// The codes of a failed registry lookup: an HTTP answer (npm-registry-fetch sets `E<status>`, or
// EOTP and EAUTHIP for some 401s), a missing version (ETARGET), a package document artifact-core
// could not read (EBADPACKUMENT), a redirect artifact-core refused to follow (EINSECUREREDIRECT,
// #1207), a fetch failure or abort
// (minipass-fetch), a proxy or timeout failure (@npmcli/agent), and DNS, socket, and TLS failures
// from Node. A local file system code, such as EACCES or ENOSPC from the cache, is not one.
const REGISTRY_LOOKUP_CODE = new RegExp(
  [
    "^E\\d{3}$",
    "^(EOTP|EAUTHIP|ETARGET|EBADPACKUMENT|EINSECUREREDIRECT|FETCH_ERROR|FETCH_ABORTED|EINVALIDPROXY)$",
    "^E(CONNECTION|IDLE|RESPONSE|TRANSFER)TIMEOUT$",
    "^(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|EHOSTUNREACH|ENETUNREACH)$",
    "^(CERT_|UNABLE_TO_|SELF_SIGNED_|DEPTH_ZERO_SELF_SIGNED_|ERR_TLS_|ERR_SSL_)",
  ].join("|"),
);

// minipass-fetch keeps FETCH_ERROR as the code and names the kind of failure, such as
// request-timeout or invalid-json, in `type`. Only a short identifier is kept.
const FETCH_ERROR_TYPE = /^[a-z-]{1,32}$/;

/**
 * Artifact-core's registry errors carry these notes as string arrays; any other error has none.
 *
 * @param {unknown} value
 * @returns {string[]}
 */
function notesList(value) {
  return Array.isArray(value) ? value : [];
}

/**
 * An origin (protocol, host, and port) as artifact-core reports it, or null for anything else.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function originField(value) {
  return typeof value === "string" && URL.canParse(value) && new URL(value).origin === value
    ? value
    : null;
}

/**
 * The origin of an http or https URL, or null; the path and query, which can carry a token, are
 * dropped.
 *
 * @param {unknown} value
 * @returns {string | null}
 */
function uriOrigin(value) {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  return /^https?:$/.test(url.protocol) ? url.origin : null;
}

/**
 * The report of a lookup that missed its deadline (#1138). It has no HTTP status or origin,
 * because the registry never answered.
 *
 * @param {UpdateCheckTimeout} timeout
 * @param {{ npmDiagnostics: string[], unsetVariables: string[] }} notes
 * @param {{ packageName: string, retryCommand: string }} context
 * @returns {import("./artifact-status-report.js").UpdateCheckFailure}
 */
function lookupTimeoutFailure(timeout, notes, { packageName, retryCommand }) {
  return {
    code: timeout.code,
    statusCode: null,
    reason: `the registry did not answer the lookup for ${packageName} within ${timeout.deadlineMs} ms`,
    remedy: `Check the network connection and the npm registry settings, then run: ${retryCommand}`,
    type: null,
    origin: null,
    ...notes,
  };
}

/**
 * The report of a lookup that status skipped after an earlier lookup to the same registry missed
 * its deadline (#1138). It has the timeout's remedy, and no npm configuration notes, because the
 * timed-out artifact already reports them.
 *
 * @param {UpdateCheckSkipped} skipped
 * @param {{ packageName: string, retryCommand: string }} context
 * @returns {import("./artifact-status-report.js").UpdateCheckFailure}
 */
function lookupSkippedFailure(skipped, { packageName, retryCommand }) {
  return {
    code: skipped.code,
    statusCode: null,
    reason: `Calavera did not look up ${packageName}, because the registry ${skipped.registryOrigin} did not answer an earlier lookup within ${skipped.deadlineMs} ms`,
    remedy: `Check the network connection and the npm registry settings, then run: ${retryCommand}`,
    type: null,
    origin: null,
    npmDiagnostics: [],
    unsetVariables: [],
  };
}

/**
 * The report of a failed registry lookup, or undefined for an error that is not one.
 *
 * @param {unknown} error
 * @param {{ packageName: string, tag: string, followLatestCommand: string | null, retryCommand: string }} context
 * @returns {import("./artifact-status-report.js").UpdateCheckFailure | undefined}
 */
function updateCheckFailure(error, { packageName, tag, followLatestCommand, retryCommand }) {
  const fields =
    /** @type {{ code?: unknown, statusCode?: unknown, npmDiagnostics?: unknown, unsetVariables?: unknown, distTags?: unknown, type?: unknown, origin?: unknown, setting?: unknown, layer?: unknown, registryOrigin?: unknown, uri?: unknown, cause?: { distTags?: unknown, uri?: unknown } }} */ (
      error ?? {}
    );
  if (typeof fields.code !== "string" || !REGISTRY_LOOKUP_CODE.test(fields.code)) return undefined;
  const code = fields.code;
  const statusCode = typeof fields.statusCode === "number" ? fields.statusCode : null;
  const type =
    typeof fields.type === "string" && FETCH_ERROR_TYPE.test(fields.type) ? fields.type : null;
  // ADR-0021: the origin that answered an HTTP failure, or null for a failure without one.
  // artifact-core sets `origin` on a 401 or 403; npm-registry-fetch sets `uri` on every HTTP
  // error, kept on the cause when the loader's notes wrap it. Only its origin is kept.
  const origin =
    statusCode === null
      ? null
      : (originField(fields.origin) ?? uriOrigin(fields.uri) ?? uriOrigin(fields.cause?.uri));
  const notes = {
    type,
    origin,
    npmDiagnostics: notesList(fields.npmDiagnostics),
    unsetVariables: notesList(fields.unsetVariables),
  };
  // npm-pick-manifest throws ETARGET when no version matches the spec, and status always asks for
  // a dist-tag. It also throws ETARGET when the tag names a version the package document does not
  // list yet, so the package's tags tell the two apart. The npm configuration notes wrap the error
  // and keep the tags on its cause.
  if (code === "ETARGET") {
    const distTags = fields.distTags ?? fields.cause?.distTags;
    const hasTag = Object.hasOwn(Object(distTags), tag);
    return hasTag
      ? {
          code,
          statusCode,
          reason: `npm's ${tag} tag for ${packageName} names a version the registry does not list yet`,
          remedy: `Wait a few minutes for the registry to list it, then run: ${retryCommand}`,
          ...notes,
        }
      : {
          code,
          statusCode,
          reason: `npm has no ${tag} tag for ${packageName}, so Calavera could not check for an update on that channel`,
          remedy: followLatestCommand
            ? `To follow latest instead, run: ${followLatestCommand}`
            : null,
          ...notes,
        };
  }
  if (code === "EINSECUREREDIRECT") {
    return { code, statusCode, ...refusedRedirect(error, packageName, retryCommand), ...notes };
  }
  const kind = type === null ? code : `${code} ${type}`;
  const details = statusCode === null ? kind : `${kind}, HTTP ${statusCode}`;
  // npm-registry-fetch sets `statusCode` on every HTTP error, while its `code` is EOTP or EAUTHIP
  // for some 401 answers, so the status picks the remedy. Calavera sends no credentials
  // (ADR-0021), so a 401 or 403 says so and points at the setting that chose the registry.
  if (statusCode === 401 || statusCode === 403) {
    const registryOrigin = originField(fields.registryOrigin);
    let reason = `the registry lookup for ${packageName} failed (${details}), and Calavera sends no credentials to any registry`;
    if (origin !== null && (registryOrigin === null || origin === registryOrigin)) {
      reason = `the registry ${origin} answered ${statusCode} (${code}), and Calavera sends no credentials to any registry`;
    } else if (origin !== null) {
      reason = `the host ${origin} answered ${statusCode} (${code}) for a lookup that started at the registry ${registryOrigin}, and Calavera sends no credentials to any registry or host`;
    }
    const setting =
      typeof fields.setting === "string" && typeof fields.layer === "string"
        ? `${fields.setting} in the ${fields.layer}`
        : "the registry setting";
    return {
      code,
      statusCode,
      reason,
      remedy: `If this registry requires authentication, point ${setting} at a registry that serves Calavera's packages without authentication, then run: ${retryCommand}`,
      ...notes,
    };
  }
  let check = "the network connection and the npm registry settings";
  if (statusCode === 404) {
    check = `that the npm registry settings point at a registry that publishes ${packageName}`;
  }
  return {
    code,
    statusCode,
    reason: `the registry lookup for ${packageName} failed (${details})`,
    remedy: `Check ${check}, then run: ${retryCommand}`,
    ...notes,
  };
}

/**
 * The reason and remedy for a redirect artifact-core refused (#1207). artifact-core sets
 * `protocol` and `otherHost` on its refusal, or on the cause when its npm configuration notes
 * wrap it. Only the exact values artifact-core writes are read, so no other text, such as a URL,
 * reaches the report.
 *
 * @param {unknown} error
 * @param {string} packageName
 * @param {string} retryCommand
 */
function refusedRedirect(error, packageName, retryCommand) {
  const fields =
    /** @type {{ protocol?: unknown, otherHost?: unknown, cause?: { protocol?: unknown, otherHost?: unknown } }} */ (
      error ?? {}
    );
  const refusal = fields.otherHost === undefined && fields.cause ? fields.cause : fields;
  const https =
    "Point the npm registry settings at a registry that serves Calavera's packages over https without redirecting to plain http";
  let redirected = "was redirected to plain http on a host that is not loopback";
  let remedy = https;
  if (refusal.otherHost === true) {
    redirected = "was redirected over plain http to a host other than the registry's own";
    // Only the person's own user configuration or environment may name a plain-http registry
    // (#1185, #1186).
    remedy =
      "Point the npm registry settings at an https registry, or at a plain-http registry in your own user configuration or environment that does not redirect lookups to another host";
  } else if (refusal.protocol === "https:") {
    redirected = "was redirected from https to plain http on a host that is not loopback";
  }
  return {
    reason: `the registry lookup for ${packageName} ${redirected}, which Calavera does not follow`,
    remedy: `${remedy}, then run: ${retryCommand}`,
  };
}

/**
 * Commits the artifact cache block and its state record through the artifact transaction, so an
 * interrupted write leaves both as they were (#960). The commands commit it before they resolve
 * anything, so a cache the registry fills is ignored even when the command fails afterwards, and
 * `.gitignore` is written right after it was read. Writes nothing when neither file changes. A dry
 * run formats the state it would record and writes nothing, so it stops where the command would
 * when the project's formatter cannot load or rejects the text (#838).
 *
 * @param {ArtifactCacheBlockPlan} cacheBlock
 * @param {ReturnType<typeof createEmptyState>} state
 * @param {() => Promise<ProjectFormatter>} loadFormatter
 * @param {boolean} dryRun
 * @param {boolean} managed The mode the state records (ADR-0035, Decision 1).
 * @param {{ reportsFormatFailure?: boolean, keepsTransactionRoot?: boolean }} [options] With
 *   `reportsFormatFailure`, as the status report passes it, a formatter that cannot format the
 *   state stops with a `CacheBlockFormatFailure`, so the report can name it and go on (owner
 *   decision of 2026-11-25). With `keepsTransactionRoot`, as the install passes it, a block that
 *   commits leaves the empty `.calavera/.transactions` for the install's own transaction, whose
 *   cleanup removes it; a block that fails removes it, because the install then does not run
 *   (#606).
 * @returns {Promise<unknown[]>} Each failure to remove the transaction's staging folder after the
 *   block committed, for `temporaryFolderLeftovers`.
 */
async function commitArtifactCacheBlock(
  cacheBlock,
  state,
  loadFormatter,
  dryRun,
  managed,
  { reportsFormatFailure = false, keepsTransactionRoot = false } = {},
) {
  if (!cacheBlock.writesState) return [];
  let stateText;
  try {
    stateText = await formatRecordText(
      STATE_PATH,
      withManaged({ ...state, gitignoreBlocks: cacheBlock.gitignoreBlocks }, managed),
      loadFormatter,
    );
  } catch (error) {
    // Nothing is written yet, so a report can name the failure instead of stopping on it. The
    // commands that change artifacts stop with the formatter's own error, as apply does (#838).
    // Only a formatter failure is reported; any other error still stops the report, so its
    // cause stays diagnosable.
    throw reportsFormatFailure && error instanceof FormatterFailure
      ? new CacheBlockFormatFailure(error)
      : error;
  }
  if (dryRun) return [];
  // #1193: the state, the journal, and the staging folder all lie in `.calavera`.
  await refuseLinkedArtifactFolders([TRANSACTION_ROOT]);
  const stagingRoot = resolve(TRANSACTION_ROOT, `${Date.now()}-${process.pid}`);
  const stagedState = join(stagingRoot, "records", "state.json");
  const stagedGitignore = join(stagingRoot, "records", "gitignore");
  const removeStaging = () =>
    keepsTransactionRoot ? removeTemporaryFolder(stagingRoot) : removeStagingFolder(stagingRoot);
  let commitStarted = false;
  try {
    await mkdir(dirname(stagedState), { recursive: true });
    await writeFile(stagedState, stateText, { flag: "wx" });
    if (cacheBlock.writesGitignore) {
      await writeFile(stagedGitignore, /** @type {string} */ (cacheBlock.contents), { flag: "wx" });
    }
    commitStarted = true;
    await commitArtifactTransaction(stagingRoot, [
      ...(cacheBlock.writesGitignore
        ? [{ staged: stagedGitignore, target: resolve(GITIGNORE_PATH) }]
        : []),
      { staged: stagedState, target: resolve(STATE_PATH) },
    ]);
  } catch (error) {
    // A commit that failed part way leaves its journal and staging for recovery. Otherwise the
    // staging folder is removed, and a folder that stays is named after the failure that stopped
    // the command, with its remedy (#1136).
    if (!commitStarted || stoppedAtForeignJournal(error) || !(await fileExists(TRANSACTION_PATH))) {
      // #606: a failure stops the command, so no later transaction removes the empty
      // `.calavera/.transactions` for it, even when the caller asked to keep it on success.
      throw errorWithLeftovers(
        error,
        await cleanupFailures([() => removeStagingFolder(stagingRoot)]),
      );
    }
    throw error;
  }
  // #1136: the block has committed, so a staging folder that stays is reported, not an error.
  return cleanupFailures([removeStaging]);
}

/**
 * @param {ArtifactOptions} options
 * @param {boolean} updating
 * @param {ArtifactRegistry} registry
 * @param {() => Promise<ProjectFormatter>} loadFormatter
 */
async function installArtifacts(options, updating, registry, loadFormatter) {
  const recipe = /** @type {any} */ (
    parseJSON(await readRecipeText(options.config), options.config)
  );
  // #1137: validated first, as apply validates it, so the command refuses every recipe apply
  // refuses, with apply's message, before anything is written or resolved. That includes an
  // unknown id or legacy src, which the message names by its position, and a legacy entry that
  // selects an artifact needing wiring or inputs (#1125).
  validateRecipe(recipe, { artifactsOnly: true });
  const command = updating ? "artifacts update" : "artifacts install";
  const legacyRefusal = await legacyEntryRefusalHere(
    recipe.ai,
    "Calavera stopped before writing anything",
  );
  if (legacyRefusal !== undefined) throw new Error(legacyRefusal);
  const selections = normalizeSelections(recipe.ai);
  const currentLock = await readLock();
  const lockedById = new Map(currentLock.artifacts.map((entry) => [entry.id, entry]));
  const requestedIds = updating
    ? options.artifactAll
      ? new Set(selections.map(({ id }) => id))
      : new Set(options.artifactId ? [options.artifactId] : [])
    : new Set(selections.map(({ id }) => id));
  if (updating && requestedIds.size === 0) {
    throw new Error("artifacts update requires an artifact ID or --all.");
  }
  const selectedIds = new Set(selections.map(({ id }) => id));
  for (const id of requestedIds) {
    if (!selectedIds.has(id)) throw new Error(`Artifact ${id} is not selected by the recipe.`);
  }

  // #991: a targeted update installs and locks only the artifact it names. Every other selection
  // with a lock entry is staged again at its locked version, and a selection without one is left
  // for `artifacts install` or `artifacts update --all`, which request every selection.
  // `normalizeSelections` maps the recipe's `ai` items one to one, so an index marks both.
  const staged = selections.map(({ id }) => requestedIds.has(id) || lockedById.has(id));
  const stagedRecipe = Array.isArray(recipe.ai)
    ? {
        ...recipe,
        ai: recipe.ai.filter(
          (/** @type {unknown} */ _item, /** @type {number} */ index) => staged[index],
        ),
      }
    : recipe;
  const stagedSelections = selections.filter((_selection, index) => staged[index]);
  // #1193: a linked folder stops the command before the cache block below writes anything.
  await refuseLinkedArtifactFolders(artifactInstallFolders(stagedRecipe, stagedSelections));
  await refuseDanglingLink(STATE_PATH);
  await requireManagedProject(command, recipe, options.config);
  // #960: the cache block is planned and committed before anything resolves, so an edited block
  // stops the command before the registry fills the cache, and a cache the registry fills is
  // ignored even when the install fails afterwards. The install then reads the recorded block
  // back from the state.
  const state = await readState();
  const cacheBlock = await planArtifactCacheBlock(
    state,
    await artifactCacheIgnoreLines(recipe),
    command,
  );
  const leftoverFailures = await commitArtifactCacheBlock(
    cacheBlock,
    state,
    loadFormatter,
    options.dryRun,
    MANAGED,
    { keepsTransactionRoot: true },
  );
  const result = await stageArtifactInstall(
    stagedRecipe,
    stagedSelections,
    {
      locked: {
        byId: lockedById,
        // #1369: `--all` names no artifact, so every locked version it keeps is checked.
        namedIds: updating && !options.artifactAll ? requestedIds : new Set(),
        updateCommand: (id, tag) => artifactUpdateCommand(recipe, options.config, id, tag),
      },
      advanceIds: updating ? requestedIds : new Set(),
      artifactTag: options.artifactTag,
      dryRun: options.dryRun,
      managed: MANAGED,
      keptEntries: [],
      loadFormatter,
    },
    registry,
  ).catch((error) => {
    // #1136: a staging folder the cache block left is named after the failure, with its remedy.
    throw errorWithLeftovers(error, leftoverFailures);
  });
  // #1136: the install has committed, or the dry run has finished, here, so a staging folder the
  // command cannot remove is reported with its remedy, as apply reports it (#1033), and the
  // command still finishes.
  leftoverFailures.push(...(await cleanupFailures([result.dispose])));
  const leftoverFolders = temporaryFolderLeftovers(leftoverFailures);
  return {
    command,
    dryRun: options.dryRun,
    artifacts: result.entries,
    // #992: the lock written above holds only staged selections, so it no longer holds the entries
    // of artifacts the recipe does not select.
    removedLockEntries: currentLock.artifacts
      .filter(({ id }) => !selectedIds.has(id))
      .map(({ id, version, tag }) => ({ id, version, tag })),
    changes: result.changes,
    ignoreChanges: cacheBlock.changes,
    pointers: artifactCachePointers(cacheBlock.changes),
    registries: result.registries,
    warnings: [
      ...result.warnings,
      ...requiredIntegrationWarnings(recipe, options.config, [...requestedIds], state.integrations),
    ],
    temporaryFolderLeftovers: leftoverFolders,
  };
}

/**
 * ADR-0036, Decision 6: `artifacts install` and `artifacts update` install an artifact whose
 * required integration is missing, and say how to add it. It is missing until apply has added it to
 * the project, which the state records, and until the recipe selects it, because apply refuses the
 * recipe without it.
 *
 * @param {any} recipe
 * @param {string} config
 * @param {string[]} artifactIds The artifacts this run was asked to install.
 * @param {string[]} applied The integrations the state records.
 */
function requiredIntegrationWarnings(recipe, config, artifactIds, applied) {
  const ids = (/** @type {string[]} */ integrations) =>
    new Set(resolveRecipeIntegrations({ integrations }).map(({ id }) => id));
  const inProject = ids(applied);
  const inRecipe = ids(recipe.integrations);

  return missingRequiredIntegrations([], artifactIds).flatMap(({ artifactId, integrationId }) => {
    const selected = inRecipe.has(integrationId);
    if (selected && inProject.has(integrationId)) return [];
    const command = calaveraCommand(
      recipe,
      config,
      ["apply"],
      selected ? [] : ["--tool", integrationId],
    );
    const problem = inProject.has(integrationId)
      ? "which this project has and the recipe does not select, so apply refuses the recipe. To add it to the recipe"
      : "which this project does not have yet. To add it";
    return [`${artifactId} needs the ${integrationId} integration, ${problem}, run: ${command}`];
  });
}

/**
 * Resolves, verifies, and stages `selections` and the outputs `recipe` installs from them. Unless
 * this is a dry run, runs `preflight` with the staged sources and then commits the packages,
 * outputs, state, and a lock holding `keptEntries` plus the staged entries in one artifact
 * transaction. A selection keeps its locked version unless its ID is in `advanceIds`. A locked
 * version that stays, because the selection keeps it or because the tag it resolves names it
 * again, must arrive with the integrity its lock entry records, unless the person named the
 * selection (#655, #1369). Every selection is resolved and checked before any is downloaded, so a
 * refusal downloads and stages nothing. A selection without a lock entry that `approvedById` lists
 * installs at that approved version and tag. Call `dispose` to remove the staging directory once
 * its sources are no longer needed.
 *
 * @param {{ ai?: unknown }} recipe
 * @param {ArtifactSelection[]} selections
 * @param {{ locked?: LockedSelections, approvedById?: Map<string, ArtifactLockEntry>, approvedCopies?: Map<string, string>, dryRunCommand?: string, afterCommit?: () => Promise<void>, wrote?: WroteText, checkRecords?: () => Promise<void>, overwrites?: import("./overwrites.js").AiOverwritePolicy, advanceIds: Set<string>, artifactTag?: "latest" | "next", dryRun: boolean, managed: boolean, keptEntries: ArtifactLockEntry[], loadFormatter: () => Promise<ProjectFormatter>, preflight?: (sources: Map<string, string>) => Promise<void> }} plan
 *   `loadFormatter` formats the state and the lock the transaction commits (#838), and, in a Vite+
 *   project, the package copies, whose payload hash the lock records as formatted (ADR-0029).
 *   `approvedCopies` holds the hash of each copy the approving dry run computed, which each staged
 *   copy must match before anything is committed (Decision 6). `afterCommit` runs right after the
 *   commit, before anything else, and only apply's install passes it. `managed` is the mode the state
 *   records (ADR-0035, Decision 1).
 * @param {ArtifactRegistry} registry
 * @returns {Promise<{ entries: ArtifactLockEntry[], changes: AiChange[], sourcePaths: Map<string, string>, copies: PackageCopyPlan, dispose: () => Promise<void> } & ArtifactRegistryNotes>}
 */
async function stageArtifactInstall(recipe, selections, plan, registry) {
  const { locked: lockedPlan, approvedById, advanceIds, artifactTag, dryRun, loadFormatter } = plan;
  // A project whose formatter cannot load, or that links a folder the install writes into
  // (#1193), stops the dry run and the install alike, before anything is resolved or staged.
  const formatter = await loadFormatter();
  await refuseLinkedArtifactFolders(artifactInstallFolders(recipe, selections));
  const stagingRoot = dryRun
    ? await createTemporaryFolder("calavera-artifact-stage-")
    : resolve(TRANSACTION_ROOT, `${Date.now()}-${process.pid}`);
  const dispose = () =>
    dryRun ? removeTemporaryFolder(stagingRoot) : removeStagingFolder(stagingRoot);
  /** @type {Map<string, string>} */
  const sourcePaths = new Map();
  /** @type {ArtifactLockEntry[]} */
  const nextEntries = [];
  /** @type {PackageCopyPlan} */
  const copies = {
    writes: [],
    records: [],
    formatterInputs: formatter.copies === undefined ? undefined : await formatter.copies.inputs(),
    unchecked: [],
  };
  const collected = registryNotes();
  let commitStarted = false;

  await rm(stagingRoot, { recursive: true, force: true });
  await mkdir(stagingRoot, { recursive: true });
  // A dry run keeps its registry cache inside the staging directory, so `dispose` removes both.
  const cache = dryRun ? join(stagingRoot, "cache") : resolve(CACHE_PATH);

  try {
    const resolutions = [];
    for (const selection of selections) {
      const locked = lockedPlan?.byId.get(selection.id);
      const approved = locked ? undefined : approvedById?.get(selection.id);
      const pinned = locked ?? approved;
      const shouldAdvance = advanceIds.has(selection.id);
      const request = {
        id: selection.id,
        tag: shouldAdvance ? (artifactTag ?? "latest") : (pinned?.tag ?? artifactTag ?? "latest"),
        version: shouldAdvance ? undefined : pinned?.version,
        cache,
      };
      const resolution = approved
        ? await registry.resolve(request).catch((/** @type {unknown} */ error) => {
            // ADR-0024, Decision 3: the version the dry run approved is named, with the cause.
            const reason = error instanceof Error ? error.message : String(error);
            throw new ApprovedVersionRefusal(
              `Could not resolve ${selection.id} ${approved.version}, the version the dry run approved: ${reason}`,
              { cause: error },
            );
          })
        : await registry.resolve(request);
      collected.add(resolution);
      // #1364: an approved version must arrive with the integrity the dry run reported, checked
      // here, before anything is downloaded, as a locked version is checked below.
      if (approved && resolution.integrity !== approved.integrity) {
        throw Object.assign(
          new ApprovedVersionRefusal(
            `${integrityMismatch(resolution, approved, "the dry run that approved it reported")}, so Calavera stopped before it downloaded the package. A published version does not change, so the registry, or the npm configuration that selects it, may have changed since the dry run.`,
          ),
          { code: INTEGRITY_MISMATCH },
        );
      }
      // #1369: an advancing selection whose tag resolves to the locked version keeps that version,
      // so it is checked as well, unless the person named it in `artifacts update <id>`.
      const keepsLockedVersion = !shouldAdvance || resolution.version === locked?.version;
      if (lockedPlan && locked && keepsLockedVersion && !lockedPlan.namedIds.has(selection.id)) {
        assertLockedIntegrity(locked, resolution, lockedPlan.updateCommand);
      }
      resolutions.push({ selection, resolution });
    }

    // After every check, so changed bytes are never downloaded or staged, and a refusal downloads
    // no other selection either.
    for (const { selection, resolution } of resolutions) {
      const stage = join(stagingRoot, "packages", selection.id);
      const extracted = await registry.extract(resolution, stage, packageJson.version);
      // ADR-0029, Decisions 1 and 2: in a Vite+ project the copy is written in the formatter's
      // shape, and the lock records the hash of the payload as written. Unformatted bytes are the
      // tarball's, whose hash the extraction already computed.
      const formatted = await formatPackageCopy(
        stage,
        packageCopyTarget(selection.id, resolution.version),
        formatter,
      );
      copies.unchecked.push(...formatted.unchecked);
      const payloadHash = formatted.changed
        ? await hashArtifactPayload(extracted.payloadPath)
        : extracted.payloadHash;
      const locked = lockedPlan?.byId.get(selection.id);
      const write = packageCopyWrite(
        "install",
        {
          id: selection.id,
          version: resolution.version,
          ...(locked?.version === resolution.version ? { payloadHash: locked.payloadHash } : {}),
        },
        payloadHash,
        await packageCopyHash(stage),
      );
      copies.writes.push(write);
      copies.records.push({ id: write.id, version: write.version, hash: write.hash });
      sourcePaths.set(selection.id, extracted.payloadPath);
      const resolvedArtifact = resolveAiArtifacts({ ai: [selection] }, sourcePaths)[0];
      if (!resolvedArtifact) throw new Error(`Could not resolve artifact ${selection.id}.`);
      nextEntries.push({
        id: selection.id,
        type: /** @type {ArtifactLockEntry["type"]} */ (resolution.artifact.type),
        package: resolution.packageName,
        version: resolution.version,
        resolved: resolution.resolved,
        integrity: resolution.integrity,
        tag: /** @type {ArtifactLockEntry["tag"]} */ (resolution.tag),
        manifestVersion: 1,
        ...(selection.target ? { target: selection.target } : {}),
        destination: resolvedArtifact.path,
        payloadHash,
      });
    }
    // ADR-0029, Decision 6: a copy whose bytes differ from what the approving dry run computed
    // stops the install before anything is committed.
    assertApprovedCopies(copies.writes, plan.approvedCopies, plan.dryRunCommand);

    const state = await readState();
    const outputRoot = join(stagingRoot, "outputs");
    const applied = await buildAiApplyResult(
      recipe,
      { dryRun, outputRoot, overwrites: plan.overwrites },
      state,
      sourcePaths,
    );
    // #838: formatted in the dry run as well, so the dry run stops where the install would.
    const stateText = await formatRecordText(
      STATE_PATH,
      withCodeRabbitFilters(
        {
          ...withManaged(state, plan.managed),
          // #1139: the order apply writes, so a run that changes nothing leaves the state unchanged.
          aiArtifacts: mergeInstalledAiArtifacts(state.aiArtifacts, applied.artifacts),
        },
        // #1408: the filters the install added to .coderabbit.yaml.
        applied.codeRabbitFilters,
      ),
      loadFormatter,
    );
    const lockText = await formatRecordText(
      LOCK_PATH,
      { schemaVersion: 1, artifacts: [...plan.keptEntries, ...nextEntries] },
      loadFormatter,
    );
    if (!dryRun) {
      const stagedState = join(stagingRoot, "records", "state.json");
      const stagedLock = join(stagingRoot, "records", "artifacts.lock.json");
      await mkdir(dirname(stagedState), { recursive: true });
      await writeFile(stagedState, stateText, { flag: "wx" });
      await writeFile(stagedLock, lockText, { flag: "wx" });

      const operations = selections.map((selection) => {
        const entry = nextEntries.find(({ id }) => id === selection.id);
        if (!entry) throw new Error(`Missing lock entry for ${selection.id}.`);
        return {
          staged: join(stagingRoot, "packages", selection.id),
          target: resolve(PACKAGE_PATH, selection.id, entry.version),
        };
      });
      const changedPaths = new Set(
        applied.changes.filter(({ type }) => type !== "unchanged").map(({ path }) => path),
      );
      for (const artifact of resolveAiArtifacts(recipe, sourcePaths)) {
        const outputPaths = aiArtifactOutputPaths(artifact);
        if (!outputPaths.some((path) => changedPaths.has(path))) continue;
        for (const path of outputPaths) {
          operations.push({ staged: resolve(outputRoot, path), target: resolve(path) });
        }
      }
      if (changedPaths.has(CODE_RABBIT_CONFIG_PATH)) {
        operations.push({
          staged: resolve(outputRoot, CODE_RABBIT_CONFIG_PATH),
          target: resolve(CODE_RABBIT_CONFIG_PATH),
        });
      }
      operations.push(
        { staged: stagedState, target: resolve(STATE_PATH) },
        { staged: stagedLock, target: resolve(LOCK_PATH) },
      );
      // Last before the commit, because it checks each item the commit replaces (ADR-0031).
      if (plan.preflight) await plan.preflight(sourcePaths);
      commitStarted = true;
      await commitArtifactTransaction(stagingRoot, operations, plan.checkRecords);
      commitStarted = false;
      plan.wrote?.(STATE_PATH, stateText);
      plan.wrote?.(LOCK_PATH, lockText);
      if (applied.codeRabbitWrite !== undefined) {
        const { text, original } = applied.codeRabbitWrite;
        plan.wrote?.(CODE_RABBIT_CONFIG_PATH, text, original);
      }
      // ADR-0024, Decision 4: apply deletes its plan here, so no later step can fail between the
      // commit and the deletion. It reports a plan it cannot delete instead of throwing.
      await plan.afterCommit?.();
    }
    return {
      entries: nextEntries,
      changes: applied.changes,
      sourcePaths,
      copies,
      dispose,
      ...collected.notes(),
    };
  } catch (error) {
    // A commit that failed part way leaves its journal and staging for recovery.
    if (!commitStarted || stoppedAtForeignJournal(error) || !(await fileExists(TRANSACTION_PATH))) {
      // #1136: a folder that stays is named after the failure, with its remedy, as apply does.
      throw errorWithLeftovers(error, await cleanupFailures([dispose]));
    }
    throw error;
  }
}

/**
 * Refuses a locked version that the registry serves again with an integrity other than the one its
 * lock entry records (#655). A version published to the public registry never changes, but a
 * mirror, or a changed project `.npmrc`, can serve other bytes for it, and accepting them would
 * rewrite the lock silently. Following C8, the conflict is a hard stop. The message names only the
 * registry's origin, because its path or query, and the tarball URL, can hold a token. The remedy
 * names the tag this run resolved, which is the locked tag unless `artifacts update --all` asked for
 * another one (#1369), so it does on purpose what the refused command would have done.
 *
 * @param {ArtifactLockEntry} locked
 * @param {{ integrity: string, tag: string, registry: { origin: string } }} resolution
 * @param {LockedSelections["updateCommand"]} updateCommand
 */
function assertLockedIntegrity(locked, resolution, updateCommand) {
  if (resolution.integrity === locked.integrity) return;
  throw new Error(
    `${integrityMismatch(resolution, locked, "the artifact lock records")}, so Calavera stopped before it changed the lock or the installed artifact ${locked.id}. A published version does not change, so the registry, or the npm configuration that selects it, may have changed. To update the artifact on purpose, check that the registry is the one you expect, then run ${updateCommand(locked.id, resolution.tag)}, which resolves the ${resolution.tag} tag and locks what the registry serves.`,
  );
}

/**
 * The first half of every integrity refusal: which registry served which package version with
 * which integrity, and what `expected` records. Only the registry's origin is named, because its
 * path or query, and the tarball URL, can hold a token.
 *
 * @param {{ integrity: string, registry: { origin: string } }} resolution
 * @param {{ package: string, version: string, integrity: string }} expected
 * @param {string} source Who recorded the expected integrity, such as "the artifact lock records".
 */
function integrityMismatch(resolution, expected, source) {
  return `The registry ${resolution.registry.origin} served ${expected.package}@${expected.version} with integrity ${resolution.integrity}, but ${source} ${expected.integrity} for that version`;
}

/**
 * A refusal of an approved artifact version: the registry serves it with an integrity other than
 * the one the dry run reported (#1364), or no longer serves it. Its remedy is a new dry run, so the
 * install step names the dry-run command instead of `artifacts install --dry-run`, which resolves
 * the tag again (ADR-0024, Decision 4).
 */
class ApprovedVersionRefusal extends Error {}

/**
 * The error code of an integrity refusal, so a caller that reports only an error's code, such as
 * the staging-leftover check, still says why (#1364).
 */
const INTEGRITY_MISMATCH = "EINTEGRITY";

/**
 * Whether `error`, or an error it wraps, refuses an approved version. A refusal can arrive wrapped,
 * for example in the AggregateError that also names a staging folder the install could not remove.
 *
 * @param {unknown} error
 */
function refusesApprovedVersion(error) {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current instanceof ApprovedVersionRefusal) return true;
  }
  return false;
}

/**
 * The catalog selections of a recipe's `ai` items, in order: an item selected by its legacy type
 * and src is named by its catalog ID, as its lock entry is.
 *
 * @param {unknown} ai
 */
export function normalizePackageSelections(ai) {
  if (!Array.isArray(ai)) return [];
  return normalizeSelections(
    ai.filter(
      (item) =>
        item && typeof item === "object" && !Array.isArray(item) && ("id" in item || "src" in item),
    ),
  );
}

/** @param {unknown} ai */
function normalizeSelections(ai) {
  if (!Array.isArray(ai)) return [];
  /** @type {Map<string, number>} */
  const firstIndexById = new Map();
  return ai.map((item, index) => {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Artifact selections must be objects.");
    }
    const artifact =
      "id" in item
        ? artifactForId(String(item.id))
        : "src" in item
          ? // #1024: recipe validation trims a legacy src, so a selection trims it too.
            artifactForLegacyPath(String(item.src).trim())
          : undefined;
    if (!artifact) throw new Error("Unknown artifact selection.");
    assertFirstSelection(firstIndexById, artifact.id, index);
    const target = "target" in item ? String(item.target).trim() : artifact.defaultTarget;
    return { id: artifact.id, ...(target ? { target } : {}) };
  });
}

/** @returns {Promise<{ schemaVersion: number, artifacts: ArtifactLockEntry[] }>} */
/** @param {string} [root] The project folder. */
export async function readLock(root = ".") {
  const path = join(root, LOCK_PATH);
  if (!(await fileExists(path))) return { schemaVersion: 1, artifacts: [] };
  const lock = await readJson(path);
  if (!Array.isArray(lock.artifacts)) throw new Error("Invalid artifact lockfile.");
  return /** @type {{ schemaVersion: number, artifacts: ArtifactLockEntry[] }} */ (lock);
}

/** @param {string} [root] The project folder. */
export async function readState(root = ".") {
  const path = join(root, STATE_PATH);
  return (await fileExists(path)) ? normalizeState(await readJson(path)) : createEmptyState();
}

/** @param {string} path @returns {Promise<Record<string, unknown>>} */
async function readJson(path) {
  return /** @type {Record<string, unknown>} */ (await readJSON(path));
}

/**
 * The text an artifact command writes as the JSON file at `path`, such as the state and lock the
 * artifact transaction commits (#838) or the recipe `artifacts migrate` rewrites (#987): `value` as
 * JSON, formatted by the project's formatter, so the Vite+ pre-commit hook leaves the committed file
 * as written.
 *
 * @param {string} path The project path of the file, which picks the formatter's settings.
 * @param {unknown} value
 * @param {() => Promise<ProjectFormatter>} loadFormatter
 * @returns {Promise<string>}
 */
async function formatRecordText(path, value, loadFormatter) {
  return formatGeneratedText(path, `${JSON.stringify(value, null, 2)}\n`, loadFormatter);
}

/**
 * The project files an artifact transaction may target (#1193). The two callers of
 * `commitArtifactTransaction` write them: `commitArtifactCacheBlock` targets `.gitignore` and the
 * state, and `stageArtifactInstall` the state, the lock, and `.coderabbit.yaml`.
 */
const TRANSACTION_TARGET_FILES = Object.freeze([
  GITIGNORE_PATH,
  STATE_PATH,
  LOCK_PATH,
  CODE_RABBIT_CONFIG_PATH,
]);

/**
 * The project folders an artifact transaction may target paths strictly below, never the folder
 * itself (#1193): `stageArtifactInstall` targets package folders and AI artifact outputs.
 */
const TRANSACTION_TARGET_FOLDERS = Object.freeze([PACKAGE_PATH, ...AI_ARTIFACT_OUTPUT_FOLDERS]);

/**
 * Whether an artifact transaction may target the absolute path `target` in the project at
 * `projectRoot`: one of `TRANSACTION_TARGET_FILES`, or a path strictly below one of
 * `TRANSACTION_TARGET_FOLDERS`. The project root, its parent folders, and the target folders
 * themselves are never targets, and neither is a path with a segment that ends in a space or a
 * dot. Paths are compared with `relative`, as `isPathInside` does, so a path that differs only in
 * letter case on Windows counts as the same path.
 *
 * @param {string} projectRoot
 * @param {string} target
 * @param {Pick<typeof nodePath, "join" | "relative" | "isAbsolute" | "sep">} [pathRules] The
 *   platform's path rules; tests pass `path.win32`.
 */
export function isTransactionTarget(projectRoot, target, pathRules = nodePath) {
  const samePath = (/** @type {string} */ path) => pathRules.relative(path, target) === "";
  // Windows strips a trailing space or dot from each path segment, so such a segment would name
  // another path there; it is refused on every platform, so a journal is read the same way
  // everywhere. No catalog path ends a segment that way.
  const segments = pathRules.relative(projectRoot, target).split(pathRules.sep);
  if (segments.some((segment) => segment.endsWith(" ") || segment.endsWith("."))) return false;
  return (
    TRANSACTION_TARGET_FILES.some((file) => samePath(pathRules.join(projectRoot, file))) ||
    TRANSACTION_TARGET_FOLDERS.some((folder) =>
      isPathBelow(pathRules.join(projectRoot, folder), target, pathRules),
    )
  );
}

/**
 * Ends each message that refuses a journal, because `apply`, every `artifacts` command, and
 * `eject` recover the journal first and stay blocked until it is gone.
 */
const JOURNAL_REFUSAL_REMEDY = `Calavera does not roll this journal back. Restore the files it names by hand if needed, using the backups in ${TRANSACTION_ROOT}, then remove ${TRANSACTION_PATH}.`;

/**
 * Moves each staged path to its target through a journal that
 * `recoverArtifactTransaction` rolls back. Refuses, before anything moves, a
 * transaction root outside `.calavera/.transactions`, and an operation whose
 * staged path is outside the transaction root or missing, whose target is
 * outside the project or not a path a transaction may target, or whose target
 * an earlier operation already names, each with its own message.
 *
 * @param {string} transactionRoot
 * @param {{ staged: string, target: string }[]} operations
 * @param {() => Promise<void>} [beforeMoves] Runs right before the first move, because writing the
 *   staged files to the disk takes time. When it throws, the commit stops and nothing has moved.
 */
export async function commitArtifactTransaction(transactionRoot, operations, beforeMoves) {
  return withArtifactTransactionLock(() =>
    commitLockedTransaction(transactionRoot, operations, beforeMoves),
  );
}

/**
 * The error with which a commit stops, before it changes anything, at a journal it did not create
 * (#611). Under the lock, that journal belongs to a command that ended, or to one still running
 * after its lock was removed, so whoever catches this neither rolls the journal back nor removes
 * the staging folders beside it.
 */
class ForeignJournalError extends Error {}

/**
 * Whether `error`, or an error it wraps, stopped a commit at a journal the commit did not create.
 *
 * @param {unknown} error
 * @returns {boolean}
 */
function stoppedAtForeignJournal(error) {
  if (error instanceof ForeignJournalError) return true;
  return (
    error instanceof Error && error.cause !== undefined && stoppedAtForeignJournal(error.cause)
  );
}

/**
 * `commitArtifactTransaction`, run while this call holds the transaction lock.
 *
 * @param {string} transactionRoot
 * @param {{ staged: string, target: string }[]} operations
 * @param {() => Promise<void>} [beforeMoves]
 */
async function commitLockedTransaction(transactionRoot, operations, beforeMoves) {
  const projectRoot = resolve(".");
  const normalizedRoot = resolve(transactionRoot);
  if (!isPathInside(resolve(TRANSACTION_ROOT), normalizedRoot)) {
    throw new Error(
      `The artifact transaction root ${normalizedRoot} is outside ${resolve(TRANSACTION_ROOT)}.`,
    );
  }
  // #612: the rollback removes the transaction root, so it is a folder of its own inside
  // `.calavera/.transactions`, never that folder, which holds other transactions' staging.
  if (!isPathBelow(resolve(TRANSACTION_ROOT), normalizedRoot)) {
    throw new Error(
      `The artifact transaction root ${normalizedRoot} is ${resolve(TRANSACTION_ROOT)} itself, not a folder inside it.`,
    );
  }
  /** @type {Map<string, number>} */
  const seenTargets = new Map();
  const journalOperations = [];
  for (const [index, operation] of operations.entries()) {
    const staged = resolve(operation.staged);
    const target = resolve(operation.target);
    if (!isPathInside(normalizedRoot, staged)) {
      throw new Error(
        `Artifact transaction operation ${index} stages ${staged}, which is outside the transaction root ${normalizedRoot}.`,
      );
    }
    if (!isPathInside(projectRoot, target)) {
      throw new Error(
        `Artifact transaction operation ${index} targets ${target}, which is outside the project ${projectRoot}.`,
      );
    }
    if (!isTransactionTarget(projectRoot, target)) {
      throw new Error(
        `Artifact transaction operation ${index} targets ${target}, which is not a path an artifact transaction writes.`,
      );
    }
    const earlier = seenTargets.get(target);
    if (earlier !== undefined) {
      throw new Error(
        `Artifact transaction operations ${earlier} and ${index} both target ${target}.`,
      );
    }
    // Recovery refuses nested targets, and targets that differ only in letter case or Unicode
    // normalization, so a commit that wrote them could never be rolled back.
    for (const [other, otherIndex] of seenTargets) {
      if (pathsOverlap(other, target)) {
        throw new Error(
          `Artifact transaction operations ${otherIndex} and ${index} target ${other} and ${target}, the same path or one inside the other.`,
        );
      }
    }
    if (!(await fileExists(staged))) {
      throw new Error(
        `Artifact transaction operation ${index} stages ${staged}, which does not exist.`,
      );
    }
    seenTargets.set(target, index);
    journalOperations.push({
      staged,
      target,
      backup: join(normalizedRoot, "backups", String(index)),
      // `pathExists`, not `fileExists`, so a symbolic link whose destination does not resolve is
      // backed up as the link it is (review of PR #1464).
      hadTarget: await pathExists(target),
    });
  }

  const linked = await linkedJournalPath(projectRoot, normalizedRoot, journalOperations);
  if (linked?.error) throw linked.error;
  if (linked?.link) throw new Error(linkedFolderRefusal(linked.link));
  // #1174: what each move puts at its target, so the rollback can tell an edit made since. It is
  // read after the link check, so it never reads through a refused link.
  for (const operation of journalOperations) {
    Object.assign(operation, { writtenHash: await writtenFingerprint(operation.staged) });
  }
  const createdFolders = await missingTargetFolders(projectRoot, journalOperations);

  // #612: what the moves put in place reaches the disk before the journal that names it, so after
  // a power loss the journal never names a staged file that lost its bytes.
  for (const operation of journalOperations) await flushTree(operation.staged);
  // #611: created exclusively, so a commit never replaces a journal it did not create. Under the
  // lock, such a journal is one an ended command left, which recovery rolls back first.
  const journal = {
    schemaVersion: 1,
    transactionRoot: normalizedRoot,
    operations: journalOperations,
    createdFolders,
  };
  if (
    !(await createFileExclusively(TRANSACTION_PATH, `${JSON.stringify(journal, null, 2)}\n`, {
      flush: true,
    }))
  ) {
    throw new ForeignJournalError(
      `Calavera did not start the artifact transaction, because ${TRANSACTION_PATH} already records one that this command did not create. If another Calavera command is running in this project, wait for it to finish. Then run this command again, which rolls that transaction back before it starts its own.`,
    );
  }
  // #612: the journal's bytes reached the disk before its name did. Its entry in its folder, and the
  // folder that receives the backups, each with every folder above it up to and including the
  // project root, reach the disk before the first move. So a power loss can never keep a move and
  // lose the journal that undoes it, leave an empty journal that no command can read, or keep a
  // target's move into its backup and lose the backup's name, which would leave the rollback
  // nothing to restore. This command may have created `.calavera` itself, so the project root,
  // which holds its entry, is flushed too.
  const backupFolders = [
    ...new Set(
      journalOperations.filter(({ hadTarget }) => hadTarget).map(({ backup }) => dirname(backup)),
    ),
  ];
  for (const folder of backupFolders) await mkdir(folder, { recursive: true });
  for (const folder of foldersUpToRoot(projectRoot, [
    dirname(resolve(TRANSACTION_PATH)),
    ...backupFolders,
  ])) {
    await flushFolder(folder);
  }
  try {
    await beforeMoves?.();
  } catch (error) {
    // Nothing has moved, so there is nothing to roll back, and a rollback would refuse a target that
    // arrived since the journal was written.
    await rm(TRANSACTION_PATH, { force: true });
    throw error;
  }
  for (const operation of journalOperations) {
    await mkdir(dirname(operation.target), { recursive: true });
    if (operation.hadTarget) {
      await mkdir(dirname(operation.backup), { recursive: true });
      await rename(operation.target, operation.backup);
    }
    await rename(operation.staged, operation.target);
  }
  // #612: every move reaches the disk before the journal's removal does, and the removal reaches
  // it before the caller removes the backups, so a power loss never leaves a half-moved project
  // without its journal, or a journal whose backups are gone.
  await flushFolders(movedFolders(journalOperations, createdFolders));
  await rm(TRANSACTION_PATH, { force: true });
  await flushFolder(dirname(resolve(TRANSACTION_PATH)));
}

/**
 * The folders between the project root and each target that do not exist yet, so the commit
 * creates them, deepest first. The journal records them, so a rollback after an interrupted
 * commit removes them again when they are still empty (#612).
 *
 * @param {string} projectRoot
 * @param {{ target: string }[]} operations
 */
async function missingTargetFolders(projectRoot, operations) {
  /** @type {Set<string>} */
  const missing = new Set();
  for (const { target } of operations) {
    for (let folder = dirname(target); isPathBelow(projectRoot, folder); folder = dirname(folder)) {
      if (await pathExists(folder)) break;
      missing.add(folder);
    }
  }
  return [...missing].sort((a, b) => b.length - a.length || a.localeCompare(b));
}

/**
 * Each folder of `folders`, all inside `projectRoot`, and every folder above it up to and including
 * `projectRoot`, each once, so a commit flushes a folder that two of them share only once.
 *
 * @param {string} projectRoot
 * @param {string[]} folders
 */
function foldersUpToRoot(projectRoot, folders) {
  /** @type {Set<string>} */
  const chain = new Set();
  for (const folder of folders) {
    for (let current = folder; !chain.has(current); current = dirname(current)) {
      chain.add(current);
      if (!isPathBelow(projectRoot, current)) break;
    }
  }
  return [...chain];
}

/**
 * The folders whose entries the moves of `operations` changed: each target's, backup's, and staged
 * path's folder, and the folder that holds each folder the commit created.
 *
 * @param {{ staged: string, target: string, backup: string, hadTarget: boolean }[]} operations
 * @param {string[]} createdFolders
 */
function movedFolders(operations, createdFolders) {
  return [
    ...new Set([
      ...operations.flatMap(({ staged, target, backup, hadTarget }) => [
        dirname(staged),
        dirname(target),
        ...(hadTarget ? [dirname(backup)] : []),
      ]),
      ...createdFolders.map((folder) => dirname(folder)),
    ]),
  ].sort();
}

/**
 * Error codes with which a file system refuses to flush a folder because it does not support it.
 * The folder's entries are then as durable as that file system makes them.
 */
const UNFLUSHABLE_FOLDER_CODES = new Set(["EINVAL", "ENOTSUP", "EOPNOTSUPP"]);

/**
 * Flushes the file at `path` to the disk (fsync). On macOS, fsync hands the data to the drive but
 * does not empty the drive's own cache, which only `F_FULLFSYNC` does and Node.js does not offer,
 * so there the flush orders the writes without forcing them past that cache. Windows flushes only a file opened for writing,
 * and refuses to open a read-only file that way, so such a file is not flushed there.
 *
 * @param {string} path
 */
async function flushFile(path) {
  let handle;
  try {
    handle = await open(path, process.platform === "win32" ? "r+" : "r");
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    if (process.platform === "win32" && (code === "EPERM" || code === "EACCES")) return;
    throw error;
  }
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Flushes the entries of the folder at `path` to the disk (fsync), so a file created, moved, or
 * removed there stays that way after a power loss. Windows cannot open a folder, and NTFS records
 * those changes in its own journal, so nothing is flushed there.
 *
 * @param {string} path
 */
async function flushFolder(path) {
  if (process.platform === "win32") return;
  const handle = await open(path, "r");
  try {
    await handle.sync();
  } catch (error) {
    if (!UNFLUSHABLE_FOLDER_CODES.has(/** @type {NodeJS.ErrnoException} */ (error).code ?? "")) {
      throw error;
    }
  } finally {
    await handle.close();
  }
}

/**
 * Flushes each folder of `folders` that still exists.
 *
 * @param {string[]} folders
 */
async function flushFolders(folders) {
  for (const folder of folders) {
    if (await pathExists(folder)) await flushFolder(folder);
  }
}

/**
 * Flushes every file and folder at and below `path`, without following a symbolic link, whose own
 * entry the flush of the folder that holds it covers.
 *
 * @param {string} path
 */
async function flushTree(path) {
  const stats = await lstat(path);
  if (stats.isDirectory()) {
    for (const child of await readdir(path)) await flushTree(join(path, child));
    await flushFolder(path);
  } else if (stats.isFile()) {
    await flushFile(path);
  }
}

/**
 * @typedef {{ restored: string[], removed: string[] }} RolledBackTransaction What the rollback of
 *   an interrupted artifact transaction changed, as project paths in the journal's order: each
 *   target it restored from its backup, and each target it removed because it did not exist before
 *   the transaction (#612).
 */

/**
 * What the rollback in `rolledBack` did, as a clause that follows "first" or "Calavera first", such
 * as "rolled back an interrupted artifact transaction, which restored .gitignore and removed
 * .agents/skills/review", so apply, the artifacts commands, and their errors say it the same way
 * (#612).
 *
 * @param {RolledBackTransaction} rolledBack
 */
export function rolledBackTransactionClause({ restored, removed }) {
  const list = (/** @type {string[]} */ paths) =>
    new Intl.ListFormat("en", { type: "conjunction" }).format(paths);
  const changes = [
    ...(restored.length > 0 ? [`restored ${list(restored)}`] : []),
    ...(removed.length > 0 ? [`removed ${list(removed)}`] : []),
  ];
  return `rolled back an interrupted artifact transaction, which ${changes.length > 0 ? changes.join(", and ") : "changed no project file"}`;
}

/**
 * Rolls back an artifact transaction that an interrupted command left pending, and removes its
 * journal. With `readOnly`, as in a dry run, it throws instead, because the rollback writes files.
 * Returns what the rollback changed, or null when no transaction was pending.
 *
 * @param {{ readOnly?: boolean, root?: string }} [options] `root` is the project folder.
 * @returns {Promise<RolledBackTransaction | null>}
 */
export async function recoverArtifactTransaction({ readOnly = false, root = "." } = {}) {
  const projectRoot = resolve(root);
  const journalPath = join(projectRoot, TRANSACTION_PATH);
  if (!(await fileExists(journalPath))) return null;
  if (readOnly) {
    // #611: a journal that a running command is committing needs no recovery, only time.
    const holder = await transactionLockHolder(resolve(root, TRANSACTION_LOCK_PATH));
    if (holder?.running) throw new Error(runningLockRefusal(holder));
    throw new Error("A pending artifact transaction requires recovery before a dry run.");
  }
  // #611: only the command that holds the lock rolls a journal back, so a journal that another
  // running command is committing is never rolled back underneath it.
  return withArtifactTransactionLock(async () => {
    // Another command may have finished its commit, and removed the journal, between this
    // command's check for the journal above and its taking the lock.
    if (!(await fileExists(journalPath))) return null;
    const { transactionRoot, operations, createdFolders } =
      await readTransactionJournal(projectRoot);
    await refuseEditedRollbackTargets(projectRoot, operations);
    const rolledBack = await rollBackArtifactOperations(projectRoot, operations);
    rolledBack.removed.push(
      ...(await removeEmptyCreatedFolders(projectRoot, createdFolders, transactionRoot)),
    );
    // #612: the rollback reaches the disk before the journal's removal does, and the removal
    // before the backups' removal, so a power loss never leaves a half-restored project without
    // its journal, or a journal whose backups are gone.
    await flushFolders(movedFolders(operations, createdFolders));
    await rm(journalPath, { force: true });
    await flushFolder(dirname(journalPath));
    // The rollback is complete once the journal is gone, so a transaction folder that stays is
    // reported, not an error, and the report of what the rollback changed is never lost.
    try {
      await rm(transactionRoot, { recursive: true, force: true });
    } catch (error) {
      logger.warn(
        `Calavera rolled back the interrupted artifact transaction but could not remove its folder ${relative(projectRoot, transactionRoot)}: ${messageOf(error)} The folder holds no state that Calavera reads, so you can remove it.`,
      );
    }
    // #606: the folder that held the transaction goes too once it is empty.
    await removeEmptyTransactionRoot(projectRoot);
    return rolledBack;
  }, root);
}

/**
 * Removes each folder an interrupted commit created for its targets, deepest first, when it is
 * empty after the rollback (#612). `rmdir` removes only an empty folder, and never a symbolic link,
 * so a file anyone put there since keeps the folder, and its parents, in place. Returns the project
 * paths of the folders it removed, and of each one an earlier rollback that stopped removed.
 *
 * Before it removes a folder that is there, it leaves an empty file at that folder's
 * `removedFolderMarker`, whose name reaches the disk first. So a folder that is gone counts as
 * removed only when a rollback found it, never when the stopped commit had not created it yet.
 *
 * @param {string} projectRoot
 * @param {string[]} folders
 * @param {string} transactionRoot
 */
async function removeEmptyCreatedFolders(projectRoot, folders, transactionRoot) {
  const removed = [];
  for (const [index, folder] of folders.entries()) {
    const marker = removedFolderMarker(transactionRoot, index);
    // Outside the `try` below, whose codes mean that the folder stays: a marker that cannot be
    // written stops the rollback, with its journal in place, instead of keeping the folder silently.
    if (await pathExists(folder)) {
      // A markers folder created here gets its own entry in the transaction root flushed too.
      if ((await mkdir(dirname(marker), { recursive: true })) !== undefined) {
        await flushFolder(transactionRoot);
      }
      await writeFile(marker, "");
      await flushFolder(dirname(marker));
    }
    try {
      await rmdir(folder);
      removed.push(relative(projectRoot, folder));
    } catch (error) {
      const code = /** @type {NodeJS.ErrnoException} */ (error).code ?? "";
      if (!KEPT_FOLDER_CODES.has(code)) throw error;
      if (code === "ENOENT") {
        if (await pathExists(marker)) removed.push(relative(projectRoot, folder));
      } else if (await pathExists(marker)) {
        // The folder stays, so its marker goes: a folder the person removes before a stopped
        // rollback resumes is then not reported as one the rollback removed.
        await rm(marker, { force: true });
        await flushFolder(dirname(marker));
      }
    }
  }
  return removed;
}

/**
 * The folder in the transaction root that holds a rollback's sign for each created folder it
 * removes. `readTransactionJournal` refuses a journal whose backups overlap it.
 *
 * @param {string} transactionRoot
 */
function removedFoldersPath(transactionRoot) {
  return join(transactionRoot, "removed-folders");
}

/**
 * Where the rollback leaves an empty file before it removes the created folder at `index` of the
 * journal's created folders, so a rollback that resumes after it stopped can tell that folder was
 * removed, not never created (#612 review).
 *
 * @param {string} transactionRoot
 * @param {number} index
 */
function removedFolderMarker(transactionRoot, index) {
  return join(removedFoldersPath(transactionRoot), String(index));
}

/**
 * The codes with which `rmdir` refuses a folder that is gone, holds something, or is not a folder,
 * such as a symbolic link: each means the folder stays, which is what the rollback wants.
 */
const KEPT_FOLDER_CODES = new Set(["ENOENT", "ENOTEMPTY", "EEXIST", "ENOTDIR"]);

/**
 * Removes the staging folder `stagingRoot` of a transaction inside `.calavera/.transactions`, and
 * then that folder when nothing else is left in it, so a command leaves no empty folder of
 * Calavera's in the project (#606). A staging folder that cannot be removed throws a
 * `TemporaryFolderError`, which the callers report as a leftover with its remedy.
 *
 * @param {string} stagingRoot
 */
async function removeStagingFolder(stagingRoot) {
  await removeTemporaryFolder(stagingRoot);
  await removeEmptyTransactionRoot();
}

/**
 * Removes `.calavera/.transactions` when it is empty (#606). `rmdir` removes only an empty folder,
 * so the staging folder of another transaction, a pending journal's backups, or anything else put
 * there keeps it in place. A symbolic link there is left alone, because `rmdir` removes a link to a
 * folder on Windows. A folder that cannot be removed for another reason is named in a warning, not
 * as a leftover: a pending journal can keep its backups in it, so the leftover's remedy, to remove
 * the folder, would not be safe (review of #606).
 *
 * @param {string} [projectRoot]
 */
async function removeEmptyTransactionRoot(projectRoot = ".") {
  const path = join(projectRoot, TRANSACTION_ROOT);
  try {
    if ((await lstat(path)).isSymbolicLink()) return;
    await rmdir(path);
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code ?? "";
    if (KEPT_FOLDER_CODES.has(code)) return;
    logger.warn(
      `Calavera could not remove ${TRANSACTION_ROOT}${code === "" ? "" : ` (${code})`}. Remove it once it is empty and ${TRANSACTION_PATH} is gone.`,
    );
  }
}

/**
 * The transaction locks that the current chain of calls took, by absolute path, each with whether
 * the call that took it has released it (#611). A call made inside a command that holds the lock,
 * such as the recovery and the commit inside `apply`, goes on without taking it again. A concurrent
 * call in the same process, such as a program that calls `apply_recipe` twice at once, runs in
 * another chain, so it finds the lock taken and stops, as another process does. The MCP server
 * itself runs one tool call at a time. A callback that a locked call scheduled, such as a timer,
 * belongs to the same chain but can run after the release, so it takes the lock again. A call that
 * started while the lock was held and goes on after the release is not stopped.
 *
 * @type {AsyncLocalStorage<ReadonlyMap<string, { released: boolean }>>}
 */
const heldTransactionLocks = new AsyncLocalStorage();

/**
 * Runs `run` while this chain of calls holds the project's artifact transaction lock,
 * `TRANSACTION_LOCK_PATH` (#611), and removes the lock afterward, or as the process exits, for
 * example when the person cancels a prompt. A lock that a running command holds stops this one
 * before `run` starts. A lock whose process has ended is taken over with a warning, so the
 * transaction that process left is still recovered.
 *
 * @template T
 * @param {() => Promise<T>} run
 * @param {string} [root] The project folder.
 * @returns {Promise<T>}
 */
export async function withArtifactTransactionLock(run, root = ".") {
  const lockPath = resolve(root, TRANSACTION_LOCK_PATH);
  const held = heldTransactionLocks.getStore() ?? new Map();
  if (held.get(lockPath)?.released === false) return run();
  const lock = await acquireTransactionLock(lockPath, resolve(root));
  const removeExitCallback = onExit(() => releaseTransactionLockSync(lock));
  const hold = { released: false };
  /** @type {T} */
  let result;
  try {
    result = await heldTransactionLocks.run(new Map([...held, [lockPath, hold]]), run);
  } catch (error) {
    hold.released = true;
    try {
      await releaseTransactionLock(lock);
    } catch (releaseError) {
      throw new AggregateError(
        [error, releaseError],
        `${messageOf(error)} Removing ${TRANSACTION_LOCK_PATH} also failed: ${messageOf(releaseError)} ${STALE_LOCK_NOTE}`,
        { cause: error },
      );
    } finally {
      removeExitCallback();
    }
    throw error;
  }
  hold.released = true;
  try {
    await releaseTransactionLock(lock);
  } catch (releaseError) {
    // The command finished, so a lock that stays is reported, not an error.
    logger.warn(
      `Calavera could not remove ${TRANSACTION_LOCK_PATH}: ${messageOf(releaseError)} ${STALE_LOCK_NOTE}`,
    );
  } finally {
    removeExitCallback();
  }
  return result;
}

/** Ends each message about a lock that stays after its command. */
const STALE_LOCK_NOTE =
  "The next Calavera command in this project takes it over once this command has ended.";

/** @param {unknown} error */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * @typedef {{ lockPath: string, text: string, createdFolder: boolean }} TransactionLock
 *   A lock this process holds: its text, and whether taking it created `.calavera`.
 */

/**
 * Takes the transaction lock at `lockPath` for this process: creates it exclusively, naming this
 * process, or takes over a lock whose process has ended. Throws, and leaves the project as it was,
 * when a running command holds the lock or the lock does not name one.
 *
 * @param {string} lockPath
 * @param {string} projectRoot
 * @returns {Promise<TransactionLock>}
 */
async function acquireTransactionLock(lockPath, projectRoot) {
  const folder = dirname(lockPath);
  // #1193: the lock is never written through a linked `.calavera`. apply has refused one already
  // (#1258), but the artifacts commands take the lock before they check the folders they write.
  await refuseLinkedArtifactFolders([folder], projectRoot);
  const createdFolder = !(await pathExists(folder));
  const text = `${JSON.stringify({ pid: process.pid, ...processPlace(), startedAt: new Date().toISOString() })}\n`;
  /** @type {TransactionLockHolder | null} */
  let ended = null;
  // The ended holder whose lock had a claim beside it on consecutive tries, and how many.
  /** @type {TransactionLockHolder | undefined} */
  let claimedBy;
  let claimedTries = 0;
  try {
    // Three tries: a lock removed, or taken over by another command, between this command's
    // tries is read again, and a lock that keeps changing stops this command.
    for (let attempt = 0; attempt < 3; attempt += 1) {
      // Again on each try, because another command that ends removes a `.calavera` it created.
      await mkdir(folder, { recursive: true });
      /** @type {boolean} */
      let created;
      try {
        created = await createFileExclusively(lockPath, text);
      } catch (error) {
        // Another command that ended removed the `.calavera` it created between this command's
        // `mkdir` and its write, so this command tries again.
        if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") continue;
        throw error;
      }
      if (created) {
        if (ended) {
          logger.warn(
            `Process ${ended.pid}, which started a Calavera command at ${ended.startedAt}, is no longer running, so this command took over ${TRANSACTION_LOCK_PATH}. If that command left an artifact transaction in ${TRANSACTION_PATH}, this command rolls it back or says how to.`,
          );
        }
        return { lockPath, text, createdFolder };
      }
      const holder = await transactionLockHolder(lockPath);
      if (holder === null) continue;
      if (holder.running) throw new Error(runningLockRefusal(holder));
      if (await takeOverEndedLock(lockPath, holder)) {
        ended = holder;
        claimedBy = undefined;
      } else if (await pathExists(takeoverClaimPath(lockPath, holder.text))) {
        claimedTries = claimedBy?.text === holder.text ? claimedTries + 1 : 1;
        claimedBy = holder;
      } else {
        claimedBy = undefined;
        claimedTries = 0;
      }
    }
    // Every try found the same ended lock with a claim beside it: a command that ended while it
    // took over that lock left the claim, and no command is taking the lock now. The message names
    // the ended process and both files, because removing only the lock would leave the claim.
    if (claimedBy !== undefined && claimedTries === 3) {
      const claim = takeoverClaimPath(TRANSACTION_LOCK_PATH, claimedBy.text);
      throw new Error(
        `Calavera could not take ${TRANSACTION_LOCK_PATH}, because process ${claimedBy.pid}, which started a Calavera command at ${claimedBy.startedAt}, is no longer running, and a takeover of its lock did not finish and left ${claim}. This command stopped before changing anything. If no Calavera command is running in this project, remove ${TRANSACTION_LOCK_PATH} and ${claim}, and the next Calavera command that changes the project rolls back any artifact transaction left in ${TRANSACTION_PATH}.`,
      );
    }
    // A command that ended while it took over a lock leaves its claim, which keeps every later
    // command from taking over that lock, so this message names the removal remedy too.
    throw new Error(
      `Calavera could not take ${TRANSACTION_LOCK_PATH}, because other Calavera commands kept taking it, so this command stopped before changing anything. Wait for the other Calavera commands in this project to finish, then run this command again. ${LOCK_REMOVAL_REMEDY}`,
    );
  } catch (error) {
    if (createdFolder) {
      try {
        await removeEmptyFolder(folder);
      } catch (cleanupError) {
        // The reason this command stopped comes first, and both failures stay on the error.
        throw new AggregateError(
          [error, cleanupError],
          `${messageOf(error)} Removing the ${dirname(TRANSACTION_LOCK_PATH)} folder that this command created also failed: ${messageOf(cleanupError)}`,
          { cause: error },
        );
      }
    }
    throw error;
  }
}

/**
 * Removes the lock this command wrote, unless another command has replaced it, and the
 * `.calavera` folder when the lock created it and nothing else is in it.
 *
 * @param {TransactionLock} lock
 */
async function releaseTransactionLock({ lockPath, text, createdFolder }) {
  let current;
  try {
    current = await readFile(lockPath, "utf8");
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") throw error;
  }
  if (current === text) await rm(lockPath, { force: true });
  if (createdFolder) await removeEmptyFolder(dirname(lockPath));
}

/**
 * `releaseTransactionLock` as the process exits, which allows only synchronous work. A lock or
 * folder that cannot be removed stays, and the next command takes the lock over.
 *
 * @param {TransactionLock} lock
 */
function releaseTransactionLockSync({ lockPath, text, createdFolder }) {
  try {
    if (readFileSync(lockPath, "utf8") === text) rmSync(lockPath, { force: true });
    if (createdFolder) rmdirSync(dirname(lockPath));
  } catch {
    // Left for the next command, which takes over the lock of an ended process.
  }
}

/** @param {string} folder */
async function removeEmptyFolder(folder) {
  try {
    // rmdir removes only an empty folder, so nothing written by anyone else is lost.
    await rmdir(folder);
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code ?? "";
    if (!KEPT_FOLDER_CODES.has(code)) throw error;
  }
}

/**
 * The codes with which `link` fails on a file system without hard links, such as FAT32, exFAT, or
 * some shared folders of virtual machines. Windows reports such a file system's
 * ERROR_INVALID_FUNCTION as EISDIR.
 */
const NO_HARD_LINK_CODES = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EISDIR"]);

/**
 * Creates the file at `path` holding `text`, only when nothing is there, and returns false when
 * something is. The text is written to a temporary file first and then linked to `path`, which
 * fails when `path` exists, so another process never reads a partly written file. On a file system
 * without hard links, the file is created with the exclusive flag instead, which still never
 * replaces a file, but another process can then read it before its text is complete. With
 * `flush`, the text reaches the disk before the file gets its name (#612); without hard links, the
 * file has its name from the start, so a power loss before the flush can leave it empty.
 *
 * @param {string} path
 * @param {string} text
 * @param {{ flush?: boolean }} [options]
 */
async function createFileExclusively(path, text, { flush = false } = {}) {
  const temporary = `${resolve(path)}.${process.pid}.${randomUUID()}.tmp`;
  await writeFile(temporary, text, { flag: "wx" });
  if (flush) {
    try {
      await flushFile(temporary);
    } catch (error) {
      await removeTemporaryFile(temporary);
      throw error;
    }
  }
  /** @type {unknown} */
  let linkError;
  let linked = false;
  try {
    await link(temporary, path);
    linked = true;
  } catch (error) {
    linkError = error;
  }
  await removeTemporaryFile(temporary);
  if (linked) return true;
  if (/** @type {NodeJS.ErrnoException} */ (linkError).code === "EEXIST") return false;
  if (!NO_HARD_LINK_CODES.has(/** @type {NodeJS.ErrnoException} */ (linkError).code ?? "")) {
    throw linkError;
  }
  try {
    await writeFile(path, text, { flag: "wx" });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "EEXIST") return false;
    throw error;
  }
  if (flush) await flushFile(path);
  return true;
}

/**
 * Removes the temporary file that `createFileExclusively` wrote. A file that cannot be removed
 * stays and is reported, but does not fail the call: the file was linked, or the link failed on
 * its own, and failing here would leave a lock that names this process with no command to release
 * it.
 *
 * @param {string} temporary
 */
async function removeTemporaryFile(temporary) {
  try {
    await rm(temporary, { force: true });
  } catch (error) {
    logger.warn(
      `Calavera could not remove its temporary file ${relative(resolve("."), temporary)}: ${messageOf(error)} The file holds no state that Calavera reads, so you can remove it.`,
    );
  }
}

/**
 * @typedef {{ text: string, pid: number, hostname: string, startedAt: string, elsewhere: boolean, running: boolean }} TransactionLockHolder
 *   The command a transaction lock names. `elsewhere` when the lock was taken on another computer,
 *   in another container, or in another operating system, whose processes this one cannot see, so
 *   it counts as running.
 */

/**
 * The command that holds the lock at `lockPath`, or null when there is no lock. Throws when the
 * lock does not name a process this command can check, so the caller stops.
 *
 * @param {string} lockPath
 * @returns {Promise<TransactionLockHolder | null>}
 */
async function transactionLockHolder(lockPath) {
  let text;
  try {
    text = await readFile(lockPath, "utf8");
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
    throw error;
  }
  /** @type {unknown} */
  let lock;
  try {
    lock = parseJSON(text, TRANSACTION_LOCK_PATH);
  } catch (error) {
    throw new Error(unreadableLockRefusal(), { cause: error });
  }
  if (
    !lock ||
    typeof lock !== "object" ||
    !("pid" in lock) ||
    !("hostname" in lock) ||
    !("platform" in lock) ||
    !("pidNamespace" in lock) ||
    !("startedAt" in lock) ||
    // Process 0 and negative IDs signal process groups, not one process.
    !Number.isSafeInteger(lock.pid) ||
    /** @type {number} */ (lock.pid) <= 0 ||
    typeof lock.hostname !== "string" ||
    typeof lock.platform !== "string" ||
    (typeof lock.pidNamespace !== "string" && lock.pidNamespace !== null) ||
    typeof lock.startedAt !== "string" ||
    Number.isNaN(Date.parse(lock.startedAt))
  ) {
    throw new Error(unreadableLockRefusal());
  }
  const pid = /** @type {number} */ (lock.pid);
  const startedAt = Date.parse(lock.startedAt);
  const here = processPlace();
  // Two processes compare process IDs only when they see the same list of processes: on the same
  // host name, in the same operating system, and, on Linux, in the same process ID namespace. A
  // container or sandbox that shares the host name, such as one run with the host's network, or
  // WSL beside Windows, has another namespace or operating system, so its lock counts as live.
  const elsewhere =
    lock.hostname !== here.hostname ||
    lock.platform !== here.platform ||
    lock.pidNamespace !== here.pidNamespace;
  return {
    text,
    pid,
    hostname: /** @type {string} */ (lock.hostname),
    // Printed as the date it parses to, so a message never quotes the lock's own text.
    startedAt: new Date(startedAt).toISOString(),
    elsewhere,
    running:
      elsewhere ||
      // A lock that names this process but was taken before it started is an ended process's,
      // whose ID this process now has, as in a container where every command runs as process 1.
      // The lock names this process's namespace, so it is not another container's process 1.
      (processIsRunning(pid) && !(pid === process.pid && startedAt < performance.timeOrigin)),
  };
}

/**
 * The command that holds the transaction lock of the project at `root` while it runs, or null when
 * there is no lock, when its process has ended, or when this chain of calls holds the lock itself.
 * Throws when the lock does not name a process this command can check.
 *
 * @param {string} [root] The project folder.
 * @returns {Promise<TransactionLockHolder | null>}
 */
export async function runningLockHolder(root = ".") {
  const lockPath = resolve(root, TRANSACTION_LOCK_PATH);
  if (heldTransactionLocks.getStore()?.get(lockPath)?.released === false) return null;
  const holder = await transactionLockHolder(lockPath);
  return holder?.running ? holder : null;
}

/**
 * Stops a command that takes no lock of its own, such as `eject`, while a running command holds
 * the lock of the project at `root` (#1425).
 *
 * @param {string} [root] The project folder.
 */
export async function refuseRunningCommand(root = ".") {
  const holder = await runningLockHolder(root);
  if (holder !== null) throw new Error(runningLockRefusal(holder));
}

/**
 * Where this process runs, as far as its process IDs are concerned: the host name, the operating
 * system, and, on Linux, the process ID namespace, such as `pid:[4026531836]`, which differs in
 * each container. It is null where the system has no namespaces or does not show them.
 */
function processPlace() {
  /** @type {string | null} */
  let pidNamespace = null;
  try {
    pidNamespace = readlinkSync("/proc/self/ns/pid");
  } catch {
    // Not Linux, or `/proc` is not mounted.
  }
  return { hostname: hostname(), platform: process.platform, pidNamespace };
}

/**
 * Whether process `pid` exists on this computer. `process.kill` with signal 0 sends nothing and
 * fails with ESRCH only when no such process exists, on Windows as well, where it also fails with
 * ESRCH for a process that has exited. Any other failure, such as EPERM for another user's
 * process, means the process exists. A process ID the system reused after the holder ended counts
 * as running, so the person removes the lock instead of Calavera guessing.
 *
 * @param {number} pid
 */
function processIsRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code !== "ESRCH";
  }
}

/**
 * Removes the lock of a command whose process has ended, and returns whether it did. Several
 * commands can find the same ended lock, so each first creates a claim named after a digest of the
 * lock's text, exclusively, and only the command that creates it goes on. That command removes the
 * lock only while its text is still the text it judged, because a lock with other text belongs to a
 * command that took the lock after this one read it. Another command can only remove a lock it
 * claimed and only create a lock where there is none, so the text cannot change between this read
 * and the removal. A command that ends while it holds a claim leaves it, and later commands stop
 * with the remedy to remove the lock.
 *
 * @param {string} lockPath
 * @param {Pick<TransactionLockHolder, "text">} holder
 */
export async function takeOverEndedLock(lockPath, holder) {
  const claim = takeoverClaimPath(lockPath, holder.text);
  try {
    await writeFile(claim, `${process.pid}\n`, { flag: "wx" });
  } catch (error) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code;
    // EEXIST: another command is taking over this lock. ENOENT: the folder, and the lock, are gone.
    if (code === "EEXIST" || code === "ENOENT") return false;
    throw error;
  }
  try {
    let current;
    try {
      current = await readFile(lockPath, "utf8");
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return false;
      throw error;
    }
    if (current !== holder.text) return false;
    await rm(lockPath, { force: true });
    return true;
  } finally {
    try {
      await rm(claim, { force: true });
    } catch {
      // A claim that stays names a lock this command removed, or one it found changed, so it
      // stops no one; when the lock removal failed too, the remedy names the lock.
    }
  }
}

/**
 * The claim that a takeover of the lock at `lockPath`, whose text is `text`, creates.
 *
 * @param {string} lockPath
 * @param {string} text
 */
function takeoverClaimPath(lockPath, text) {
  return `${lockPath}.${createHash("sha256").update(text).digest("hex")}.takeover`;
}

/**
 * Whether `name`, an entry of `.calavera/`, is the temporary file that `writeAtomicText` leaves when the
 * process is killed while it replaces the state.
 *
 * @param {string} name
 */
export function isTemporaryStateFile(name) {
  const prefix = `${basename(STATE_PATH)}.`;
  return name.startsWith(prefix) && /^\d+\.[0-9a-f-]{36}\.tmp$/.test(name.slice(prefix.length));
}

/** The names that `createFileExclusively` and `takeoverClaimPath` give the files beside the lock. */
const LOCK_COMPANION = /^(?:\d+\.[0-9a-f-]{36}\.tmp|[0-9a-f]{64}\.takeover)$/;

/**
 * Whether `name`, an entry of `.calavera/`, is the transaction lock or a temporary file that taking
 * it leaves when the command stops (ADR-0033, Decision 7).
 *
 * @param {string} name
 */
export function isTransactionLockFile(name) {
  const lock = basename(TRANSACTION_LOCK_PATH);
  return (
    name === lock ||
    (name.startsWith(`${lock}.`) && LOCK_COMPANION.test(name.slice(lock.length + 1)))
  );
}

/**
 * The message that stops a command while another running command holds the lock.
 *
 * @param {TransactionLockHolder} holder
 */
function runningLockRefusal(holder) {
  const found = lockHolderClause(holder);
  if (isThisProcess(holder)) {
    return `${found}, so this call stopped before changing anything. Only that call may commit or roll back the artifact transaction that ${TRANSACTION_PATH} records while it runs. Wait for that call to finish, then try again. ${LOCK_REMOVAL_REMEDY}`;
  }
  return `${found}, so this command stopped before changing anything. Only that command may commit or roll back the artifact transaction that ${TRANSACTION_PATH} records while it runs. Wait for that command to finish, then run this command again. ${LOCK_REMOVAL_REMEDY}`;
}

/** @param {TransactionLockHolder} holder */
const isThisProcess = ({ pid, elsewhere }) => !elsewhere && pid === process.pid;

/**
 * Who holds the lock and since when, as the clause that starts a message.
 *
 * @param {TransactionLockHolder} holder
 */
function lockHolderClause(holder) {
  const { pid, hostname: lockHostname, startedAt, elsewhere } = holder;
  // Quoted as JSON, so a host name in the lock cannot break the message across lines.
  const where = elsewhere
    ? ` on another computer, container, or operating system, with the host name ${JSON.stringify(lockHostname)}`
    : "";
  const who = isThisProcess(holder)
    ? `Another call in this Calavera process, process ${pid}`
    : `Another Calavera command, process ${pid}${where}`;
  return `${who}, has held ${TRANSACTION_LOCK_PATH} since ${startedAt}`;
}

/**
 * What a report says while another command holds the lock (#1425): who holds it, what the report
 * cannot tell for that reason, and the remedy.
 *
 * @param {TransactionLockHolder} holder
 * @param {string} effect What follows from it for this report, after "so".
 */
export function runningCommandNote(holder, effect) {
  return `${lockHolderClause(holder)}, so ${effect}. Wait for that ${isThisProcess(holder) ? "call" : "command"} to finish, then run this report again. ${LOCK_REMOVAL_REMEDY}`;
}

/** The message that stops a command when the lock does not name the command that holds it. */
function unreadableLockRefusal() {
  return `${TRANSACTION_LOCK_PATH} does not name the Calavera command that holds it, so this command stopped before changing anything. ${LOCK_REMOVAL_REMEDY}`;
}

/** Ends each message that stops a command at the lock. */
const LOCK_REMOVAL_REMEDY = `If no Calavera command is running in this project, remove ${TRANSACTION_LOCK_PATH}, and the next Calavera command that changes the project rolls back any artifact transaction left in ${TRANSACTION_PATH}.`;

/** A SHA-256 digest as `writtenFingerprint` writes it: 64 lowercase hexadecimal digits. */
const SHA256_DIGEST = /^[0-9a-f]{64}$/;

/**
 * A SHA-256 digest of everything at `path`, which it never follows when it is a symbolic link:
 * the kind of each entry, its path below `path`, the mode bits of a file or folder, a file's bytes,
 * and a link's target, so an edited, added, removed, retyped, or re-permissioned entry, even an
 * empty folder, gives another digest. The commit records it for each staged path, and the move
 * keeps all of it, so an unchanged target still matches (#1174).
 *
 * The mode bits are `mode & 0o7777`: on POSIX the permission bits and the setuid, setgid, and
 * sticky bits. On Windows, Node reports `0o666`, or `0o444` when the read-only attribute is set,
 * and no execute bit, so there the digest catches a change to the read-only attribute. A link's
 * own mode is left out, because Linux cannot change it and the rollback never reads through it.
 *
 * @param {string} path
 */
export async function writtenFingerprint(path) {
  const hash = createHash("sha256");
  // One JSON line per entry, so each entry's path alone places it in the tree.
  const record = (/** @type {(string | number)[]} */ entry) =>
    hash.update(`${JSON.stringify(entry)}\n`);
  /** @param {string} current @param {string} name */
  const add = async (current, name) => {
    const stats = await lstat(current);
    if (stats.isSymbolicLink()) {
      record(["link", name, await readlink(current)]);
    } else if (stats.isDirectory()) {
      record(["folder", name, stats.mode & 0o7777]);
      for (const child of (await readdir(current)).sort()) {
        await add(join(current, child), name === "" ? child : `${name}/${child}`);
      }
    } else if (stats.isFile()) {
      const bytes = createHash("sha256")
        .update(await readFile(current))
        .digest("hex");
      record(["file", name, stats.mode & 0o7777, bytes]);
    } else {
      record(["other", name]);
    }
  };
  await add(path, "");
  return hash.digest("hex");
}

/**
 * The remedy that ends the message of a rollback that refuses to replace or remove edited paths.
 * Moving a path out of the project keeps its edits, and the rollback then has nothing there to
 * replace or remove, so it can run; deleting the path discards the edits the same way.
 */
const EDITED_ROLLBACK_REMEDY =
  "To keep the edits, move each of these paths out of the project, then run the Calavera command again: the rollback then restores or removes the rest, and you can copy the edits back. To discard the edits, delete each of these paths instead, then run the Calavera command again.";

/**
 * Refuses, before the rollback changes anything, when it would replace or remove a target that is
 * not exactly what the stopped operation wrote there (#1174; brief C8: local edits are preserved).
 * The rollback replaces or removes a target that has a backup or did not exist before; such a
 * target that is gone is fine, and one that exists must match the operation's `writtenHash`. A
 * journal from a Calavera version that did not record `writtenHash` cannot show that a target is
 * unchanged, so every such target that exists stops the rollback, named apart from the edited ones.
 * A target the check cannot read stops it too, with the error code, and the error is the cause.
 * The message names project paths only, never text from a file. A process that edits a target
 * between this check and the rollback's step is not detected.
 *
 * @param {string} projectRoot
 * @param {{ target: string, backup: string, hadTarget: boolean, writtenHash?: string }[]} operations
 */
async function refuseEditedRollbackTargets(projectRoot, operations) {
  const changed = [];
  const unrecorded = [];
  /** @type {{ path: string, error: unknown }[]} */
  const unreadable = [];
  for (const operation of operations) {
    // The same test the rollback's step makes before it replaces or removes the target.
    if (operation.hadTarget && !(await pathExists(operation.backup))) continue;
    const path = relative(projectRoot, operation.target);
    try {
      if (!(await pathExists(operation.target))) continue;
      if (operation.writtenHash === undefined) {
        unrecorded.push(path);
      } else if ((await writtenFingerprint(operation.target)) !== operation.writtenHash) {
        changed.push(path);
      }
    } catch (error) {
      unreadable.push({ path, error });
    }
  }
  const reasons = [];
  if (changed.length > 0) {
    reasons.push(
      `it would replace or remove paths that changed after the stopped operation wrote them: ${changed.join(", ")}`,
    );
  }
  if (unrecorded.length > 0) {
    reasons.push(
      `the journal does not record what the stopped operation wrote, so Calavera cannot tell whether these paths changed since: ${unrecorded.join(", ")}`,
    );
  }
  for (const { path, error } of unreadable) {
    const code = /** @type {NodeJS.ErrnoException} */ (error).code ?? "an error";
    reasons.push(
      `reading ${path} to compare it with what the stopped operation wrote failed with ${code}`,
    );
  }
  if (reasons.length === 0) return;
  const errors = unreadable.map(({ error }) => error);
  throw new Error(
    `The artifact transaction rollback stopped before changing anything, because ${reasons.join(", and ")}. ${EDITED_ROLLBACK_REMEDY}`,
    errors.length === 0
      ? undefined
      : { cause: errors.length === 1 ? errors[0] : new AggregateError(errors) },
  );
}

/**
 * Whether anything, a symbolic link included, is at `path`. Unlike `fileExists`, a link whose
 * target is missing counts, because the rollback would remove it.
 *
 * @param {string} path
 */
async function pathExists(path) {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return false;
    throw error;
  }
}

/**
 * Rolls back the operations of a journal that `readTransactionJournal` accepted, last first: each
 * target with a backup gets its backup back, and each target that did not exist before is
 * removed. Before each step, it stops when a folder above the target is a symbolic link, with a
 * message that says which operations it already rolled back (#1193). Returns the targets it
 * restored and removed, in the journal's order; a target the stopped commit never reached is in
 * neither (#612).
 *
 * @param {string} projectRoot
 * @param {{ target: string, backup: string, hadTarget: boolean }[]} operations
 * @returns {Promise<RolledBackTransaction>}
 */
export async function rollBackArtifactOperations(projectRoot, operations) {
  /** @type {RolledBackTransaction} */
  const rolledBack = { restored: [], removed: [] };
  for (const [index, operation] of [...operations.entries()].reverse()) {
    // An earlier step may have moved a backup that is a symbolic link into place, for example on
    // a file system that treats two spellings the journal checks cannot tell apart as one name,
    // so the folders are checked again before each step.
    let link;
    try {
      link = await linkedFolder(projectRoot, dirname(operation.target));
    } catch (error) {
      throw new Error(
        rollbackStoppedMessage(
          index,
          operations.length,
          uncheckedFolders(projectRoot, operation.target, error),
        ),
        { cause: error },
      );
    }
    if (link !== null) {
      throw new Error(
        rollbackStoppedMessage(
          index,
          operations.length,
          `${relative(projectRoot, operation.target)} lies below the symbolic link ${relative(projectRoot, link)}`,
        ),
      );
    }
    // A step that fails throws its own error unchanged: callers report it as the rollback failure
    // and tell the person to retry the rollback.
    const path = relative(projectRoot, operation.target);
    const discarded = discardedPath(operation.backup);
    // A backup that is a symbolic link no longer resolves from the backups folder when its
    // destination is relative, so it is tested without following it (review of PR #1464).
    const restores = await pathExists(operation.backup);
    if (!restores && operation.hadTarget) {
      // An earlier rollback that stopped after it restored this target left the target it moved
      // aside, or the empty file that stands for a target that was missing, so the report still
      // names the restore.
      if (await pathExists(discarded)) rolledBack.restored.unshift(path);
      continue;
    }
    // #612: the target moves aside into the transaction folder in one rename, never removed in
    // place, so a rollback that stops here leaves the whole target or none of it, and the next
    // rollback goes on instead of refusing a half-removed folder as an edit. The transaction
    // folder, and the discarded target with it, goes once the journal is gone.
    const existed = await pathExists(operation.target);
    if (existed) {
      await rm(discarded, { recursive: true, force: true });
      await mkdir(dirname(discarded), { recursive: true });
      await rename(operation.target, discarded);
    }
    if (restores) {
      // #612 review: a commit that stopped between moving the target into its backup and moving
      // the staged path into place left no target to move aside. An empty file takes the discarded
      // target's place, and its name reaches the disk before the restore does, so a rollback that
      // stops after the restore still leaves the next one the sign that it restored this target.
      if (operation.hadTarget && !existed && !(await pathExists(discarded))) {
        await writeFile(discarded, "");
        await flushFolder(dirname(discarded));
      }
      await mkdir(dirname(operation.target), { recursive: true });
      await rename(operation.backup, operation.target);
      rolledBack.restored.unshift(path);
    } else if (existed || (await pathExists(discarded))) {
      // A target that is gone but moved aside was removed by an earlier rollback that stopped.
      rolledBack.removed.unshift(path);
    }
  }
  return rolledBack;
}

/**
 * Where the rollback moves the target of the operation whose backup is at `backup` before it
 * restores the backup or leaves the target removed: beside the backup, in the transaction folder.
 * `readTransactionJournal` refuses a journal in which this path overlaps another backup.
 *
 * @param {string} backup
 */
function discardedPath(backup) {
  return `${backup}.discarded`;
}

/**
 * The message for a rollback that stopped before operation `index` of `count`, last first, so
 * operations after `index` were rolled back and operations up to `index` were not.
 *
 * @param {number} index
 * @param {number} count
 * @param {string} reason
 */
function rollbackStoppedMessage(index, count, reason) {
  const last = count - 1;
  let done = "It rolled back no operation yet.";
  if (index === last - 1) done = `It already rolled back operation ${last}.`;
  if (index < last - 1) done = `It already rolled back operations ${index + 1} to ${last}.`;
  return `The artifact transaction rollback stopped before operation ${index}, because ${reason}. ${done} Calavera does not roll the rest of this journal back. A symbolic link on the way may be one the rollback moved into place from a backup, so replace every link on the paths of the targets of operations 0 to ${index} with a real folder before you restore those files by hand from the backups in ${TRANSACTION_ROOT}, then remove ${TRANSACTION_PATH}.`;
}

/**
 * Reads the pending artifact transaction's journal without writing, and checks every path it
 * names: staged files and backups stay in the transaction root, and each target is a path a
 * transaction may target (`isTransactionTarget`), so never the project root, a parent folder of
 * it, or a file outside the paths a transaction writes (#1193). No folder between the project root
 * and the transaction root, a backup, or a target may be a symbolic link, because the rollback
 * would then remove or move files outside the project, and no target may equal or lie inside
 * another. Throws on a journal that fails a check; a message names operations by their index and
 * paths by their project path, and quotes nothing else from the journal. The checks run before the
 * rollback moves anything, and `rollBackArtifactOperations` checks for a symbolic link again before
 * each step; a process that replaces a folder with a link between that check and the step's `rm`
 * or `rename` is not detected.
 *
 * @param {string} projectRoot
 */
async function readTransactionJournal(projectRoot) {
  const journal = await readJson(join(projectRoot, TRANSACTION_PATH));
  if (
    journal.schemaVersion !== 1 ||
    typeof journal.transactionRoot !== "string" ||
    !Array.isArray(journal.operations)
  ) {
    throw new Error("Invalid artifact transaction journal.");
  }
  const transactionRoot = resolve(journal.transactionRoot);
  if (!isPathBelow(join(projectRoot, TRANSACTION_ROOT), transactionRoot)) {
    throw new Error("Invalid artifact transaction root.");
  }
  const operations = journal.operations.map((operation, index) => {
    if (
      !operation ||
      typeof operation !== "object" ||
      typeof operation.staged !== "string" ||
      typeof operation.target !== "string" ||
      typeof operation.backup !== "string" ||
      typeof operation.hadTarget !== "boolean" ||
      ("writtenHash" in operation &&
        (typeof operation.writtenHash !== "string" || !SHA256_DIGEST.test(operation.writtenHash)))
    ) {
      throw new Error("Invalid artifact transaction journal operation.");
    }
    const staged = resolve(operation.staged);
    const target = resolve(operation.target);
    const backup = resolve(operation.backup);
    if (
      !isPathBelow(transactionRoot, staged) ||
      !isPathBelow(transactionRoot, backup) ||
      !isPathInside(projectRoot, target)
    ) {
      throw new Error("Artifact transaction journal path escapes its workspace.");
    }
    if (!isTransactionTarget(projectRoot, target)) {
      const path = relative(projectRoot, target);
      throw new Error(
        `Artifact transaction journal operation ${index} targets ${path === "" ? "the project root" : path}, which is not a path an artifact transaction writes. ${JOURNAL_REFUSAL_REMEDY}`,
      );
    }
    /** @type {string | undefined} */
    const writtenHash = operation.writtenHash;
    return { staged, target, backup, hadTarget: operation.hadTarget, writtenHash };
  });
  // #612: a journal from a Calavera version before #612 records no created folders. Each one must
  // be a folder strictly inside the project above one of the targets, so the rollback never
  // removes any other folder, even an empty one.
  const recordedFolders = journal.createdFolders ?? [];
  if (
    !Array.isArray(recordedFolders) ||
    recordedFolders.some((folder) => typeof folder !== "string")
  ) {
    throw new Error("Invalid artifact transaction journal created folders.");
  }
  const createdFolders = recordedFolders.map((/** @type {string} */ folder, index) => {
    const path = resolve(folder);
    if (
      !isPathBelow(projectRoot, path) ||
      !operations.some(({ target }) => isPathBelow(path, target))
    ) {
      throw new Error(
        `Artifact transaction journal created folder ${index} is not a folder above one of its targets. ${JOURNAL_REFUSAL_REMEDY}`,
      );
    }
    return path;
  });
  // A target equal to or inside another one is refused: the rollback could otherwise move a
  // backup, which may be a symbolic link, into a folder that a later step removes files through.
  for (const [index, { target }] of operations.entries()) {
    for (const [earlier, other] of operations.slice(0, index).entries()) {
      if (pathsOverlap(other.target, target)) {
        throw new Error(
          `Artifact transaction journal operations ${earlier} and ${index} target ${relative(projectRoot, other.target)} and ${relative(projectRoot, target)}, the same path or one inside the other. ${JOURNAL_REFUSAL_REMEDY}`,
        );
      }
    }
  }
  // #612: the rollback moves each target aside beside its backup, so no backup may equal, hold, or
  // lie inside another backup or the place where another target moves aside.
  for (const [index, { backup }] of operations.entries()) {
    for (const [earlier, other] of operations.slice(0, index).entries()) {
      if (
        pathsOverlap(other.backup, backup) ||
        pathsOverlap(discardedPath(other.backup), backup) ||
        pathsOverlap(other.backup, discardedPath(backup))
      ) {
        throw new Error(
          `Artifact transaction journal operations ${earlier} and ${index} keep their backups at ${relative(projectRoot, other.backup)} and ${relative(projectRoot, backup)}, which overlap. ${JOURNAL_REFUSAL_REMEDY}`,
        );
      }
    }
  }
  // #612 review: the rollback leaves a sign in this folder for each created folder it removes, so a
  // backup there could be taken for a sign, or a sign for a backup that a later rollback restores.
  const removedFolders = removedFoldersPath(transactionRoot);
  for (const [index, { backup }] of operations.entries()) {
    if (
      pathsOverlap(backup, removedFolders) ||
      pathsOverlap(discardedPath(backup), removedFolders)
    ) {
      throw new Error(
        `Artifact transaction journal operation ${index} keeps its backup at ${relative(projectRoot, backup)}, which overlaps ${relative(projectRoot, removedFolders)}, where the rollback records the folders it removes. ${JOURNAL_REFUSAL_REMEDY}`,
      );
    }
  }
  const linked = await linkedJournalPath(projectRoot, transactionRoot, operations);
  if (linked?.error) {
    const subject =
      linked.index === null
        ? "the artifact transaction root"
        : `artifact transaction journal operation ${linked.index}`;
    throw new Error(
      `Calavera cannot check ${subject}, because ${uncheckedFolders(projectRoot, linked.path, linked.error)}. ${JOURNAL_REFUSAL_REMEDY}`,
      { cause: linked.error },
    );
  }
  if (linked?.link) {
    throw new Error(journalLinkRefusal(projectRoot, linked.path, linked.link));
  }
  return { transactionRoot, operations, createdFolders };
}

/**
 * Why the folders above `path` could not be checked for a symbolic link, naming the error code
 * only, so no text from the file system or the journal beyond the path reaches the message.
 *
 * @param {string} projectRoot
 * @param {string} path
 * @param {unknown} error
 */
function uncheckedFolders(projectRoot, path, error) {
  const code = /** @type {NodeJS.ErrnoException} */ (error).code ?? "an error";
  return `checking the folders above ${relative(projectRoot, path)} for a symbolic link failed with ${code}`;
}

/**
 * The message that refuses a journal whose `path` lies below the symbolic link `link`.
 *
 * @param {string} projectRoot
 * @param {string} path
 * @param {string} link
 */
function journalLinkRefusal(projectRoot, path, link) {
  return `Artifact transaction journal path ${relative(projectRoot, path)} lies below the symbolic link ${relative(projectRoot, link)}. ${JOURNAL_REFUSAL_REMEDY}`;
}

/**
 * Whether `a` and `b` are the same path or one lies inside the other on a file system that
 * ignores letter case and Unicode normalization, such as the default APFS on macOS. Both paths
 * are compared folded on every platform, so a journal is refused the same way wherever it is
 * read (#1193): decomposed, lower-cased, upper-cased, and lower-cased again, then composed. That
 * merges the case pairs APFS merges and lower-casing alone misses, such as `ß`, `ẞ`, and `ss`,
 * final and other sigma, and ligatures. It also merges dotless `ı` with `i`, which APFS keeps
 * apart, so such a pair is refused although it would be safe. A fold can still miss aliases, such
 * as Windows short names, so the rollback also checks for a symbolic link before each step.
 *
 * @param {string} a
 * @param {string} b
 */
function pathsOverlap(a, b) {
  const fold = (/** @type {string} */ path) =>
    path.normalize("NFD").toLowerCase().toUpperCase().toLowerCase().normalize("NFC");
  const foldedA = fold(a);
  const foldedB = fold(b);
  return isPathInside(foldedA, foldedB) || isPathInside(foldedB, foldedA);
}

/**
 * The first path of an artifact transaction that lies below a symbolic link, with that link, or
 * whose folders cannot be checked, with that error, together with the index of its operation
 * (null for the transaction root), or null when every path is fine. The paths are the transaction root, each target, and each backup; the path
 * itself is not checked, because removing or replacing a symbolic link changes only the link. The
 * commit and the rollback both call it, so the commit never writes a journal the rollback refuses
 * (#1193, owner decision of 2026-11-23).
 *
 * @param {string} projectRoot
 * @param {string} transactionRoot
 * @param {{ target: string, backup: string }[]} operations
 * @returns {Promise<{ path: string, index: number | null, link: string | null, error: unknown } | null>}
 */
async function linkedJournalPath(projectRoot, transactionRoot, operations) {
  for (const { path, index } of [
    { path: transactionRoot, index: null },
    ...operations.flatMap(({ target, backup }, index) => [
      { path: target, index },
      { path: backup, index },
    ]),
  ]) {
    let link;
    try {
      link = await linkedFolder(projectRoot, dirname(path));
    } catch (error) {
      return { path, index, link: null, error };
    }
    if (link !== null) return { path, index, link, error: null };
  }
  return null;
}

/**
 * The message that refuses to write artifacts through the symbolic link at the absolute path
 * `link` (#1193, owner decision of 2026-11-23).
 *
 * @param {string} link
 * @param {string} [projectRoot]
 */
function linkedFolderRefusal(link, projectRoot = resolve(".")) {
  const path = relative(projectRoot, link);
  return `Calavera does not write artifacts through the symbolic link ${path}. Replace ${path} with a real folder, then run the command again.`;
}

/**
 * Refuses, before an install, an update, a cache block, or the agent bootstrap writes anything, when
 * a folder that the command writes into is a symbolic link or lies below one. For an install or an
 * update, those are the folders an artifact transaction stages into or targets below;
 * `commitArtifactTransaction` refuses the same links again before it moves anything, so this check
 * only makes the command stop before it writes the cache block, the registry cache, or the staging
 * folder. The registry cache folder itself is not checked, because no transaction targets it. A
 * targeted update checks the outputs of every selection it stages again, including those whose
 * files do not change. The agent bootstrap has no transaction, so this check is the only one that
 * stops it (#1231). Apply, update, and clean write the state file without a transaction too, so
 * this check is the only one that stops them from writing it through a linked `.calavera` (#1258).
 *
 * @param {string[]} folders Project paths of the folders the command writes into.
 * @param {string} [root] The project folder.
 */
export async function refuseLinkedArtifactFolders(folders, root = ".") {
  const link = await firstLinkedFolder(folders, root);
  if (link !== null) throw new Error(linkedFolderRefusal(link, resolve(root)));
}

/**
 * The first symbolic link on the path of any of `folders`, from the project folder down, or null
 * when every folder on those paths is a real folder or does not exist yet. A folder whose name
 * differs only in capitals on a file system that ignores them is not a link.
 *
 * @param {string[]} folders Project paths of the folders the command writes into.
 * @param {string} [root] The project folder.
 * @returns {Promise<string | null>}
 */
export async function firstLinkedFolder(folders, root = ".") {
  const projectRoot = resolve(root);
  for (const folder of folders) {
    const link = await linkedFolder(projectRoot, resolve(projectRoot, folder));
    if (link !== null) return link;
  }
  return null;
}

/**
 * The project folders an artifact transaction that installs the AI items of `recipe` stages into or
 * targets below: the transaction folder, each selection's package folder, and the folder of each
 * AI artifact output.
 *
 * @param {{ ai?: unknown }} recipe
 * @param {{ id: string }[]} selections
 */
function artifactInstallFolders(recipe, selections) {
  return [
    TRANSACTION_ROOT,
    ...selections.map(({ id }) => join(PACKAGE_PATH, id)),
    ...resolveAiArtifacts(recipe).flatMap((artifact) =>
      aiArtifactOutputPaths(artifact).map(dirname),
    ),
  ];
}

/**
 * The first folder from below `projectRoot` down to `folder`, both included, that is a symbolic
 * link, or null when none is. Stops at the first folder that does not exist, because nothing below
 * it exists either. Throws when it cannot check a folder, for example because a file stands where
 * a folder would be or a folder cannot be read, so the caller stops before it changes anything.
 *
 * @param {string} projectRoot
 * @param {string} folder An absolute path inside `projectRoot`.
 * @returns {Promise<string | null>}
 */
async function linkedFolder(projectRoot, folder) {
  let current = projectRoot;
  for (const name of relative(projectRoot, folder).split(sep).filter(Boolean)) {
    current = join(current, name);
    let stats;
    try {
      stats = await lstat(current);
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
      throw error;
    }
    if (stats.isSymbolicLink()) return current;
  }
  return null;
}
