// @ts-check
import artifactSchema from "../schemas/calavera-artifact.schema.json" with { type: "json" };
import { isNotEmptyString, isPlainObject, isStringArray } from "./utils/guards.js";
import { assertSafeRelativePath } from "./utils/fs.js";

// The hooks a manifest may wire. A recorded hook name becomes a path under .vite-hooks/, so a
// name from a damaged or hand-edited state file must not reach a file outside it.
// A recorded integration id is printed in the dry run, so a damaged or hand-edited state file must
// not carry control characters into the approval boundary. Catalog ids are lowercase kebab case.
const INTEGRATION_ID = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VITE_HOOK_NAMES = new Set(
  artifactSchema.properties.wiring.properties.viteHooks.propertyNames.enum,
);

/**
 * @typedef {import("./ai/artifacts.js").AiArtifactState} AiArtifactState
 * @typedef {import("./ai/artifact-wiring.js").WiringRecord} WiringRecord
 * @typedef {import("./ignore-lines.js").IgnoreLines} IgnoreLines
 *
 * @typedef {object} ManagedFileState
 * @property {string} path
 * @property {string} [hash]
 *
 * @typedef {object} CalaveraState
 * @property {number} version
 * @property {boolean} [managed] Whether Calavera manages the project (ADR-0035, Decision 1). Only
 *   `findProjectMode` reads it. Absent in a state from an earlier release, and in one the bootstrap wrote
 *   in a project that is not managed.
 * @property {string} [profile]
 * @property {string[]} integrations
 * @property {string[]} files
 * @property {ManagedFileState[]} managedFiles
 * @property {AiArtifactState[]} aiArtifacts
 * @property {WiringRecord[]} aiWiring The hook lines and settings groups apply wrote for each artifact (ADR-0015, Decision 5).
 * @property {IgnoreLines[]} gitignoreBlocks The lines apply wrote in each integration's .gitignore block, and in the block that keeps the artifact cache out of Git (ADR-0016).
 * @property {true} [createdAgentsFile] The bootstrap created `AGENTS.md`, so `eject` removes it
 *   once nothing but blank lines is left (ADR-0034, Decision 3).
 * @property {{ hash: string }} [createdPackageJSON] Present while an apply that created package.json with the package manager's init command has not finished its install (#1085): the hash of the package.json text Calavera last wrote. While package.json still has that text, apply formats it with the project's formatter, so a run that stopped after init leaves a file the next run formats. A file with other text is the person's, and keeps its key order. The apply that runs the install drops the record.
 * @property {Record<string, PackageScriptRecord>} [packageScripts] Who owns each package.json script under a name Calavera generates that apply has classified, and Calavera's value for it (ADR-0025, Decision 2). A state file from a release before ADR-0025 does not have it, and apply reads that absence (Decision 3).
 * @property {PackageCopiesRecord} [packageCopies] In a project Vite+ manages, what apply last checked the artifact package copies against (ADR-0029, Decision 5). Apply skips the check while the record still holds. A state file without it, such as one from a release before ADR-0029, makes apply check every copy once.
 * @property {CodeRabbitFilterRecord} [codeRabbitFilters] The path filters apply, `artifacts install`, and the bootstrap added to a `.coderabbit.yaml` the project owns, so a filter the project removes is not added again (#1408). A state file without it records none, and a record with an empty `added` list is not written.
 * @property {string | null} [qualityScript] Written by releases 7.0.0 to 7.0.1: the value apply last wrote to the package.json `quality` script, or null. Apply reads it once, to convert it into a `quality` entry of `packageScripts`, and no longer writes it (ADR-0025, Decisions 2 and 3).
 *
 * @typedef {object} PackageCopiesRecord
 * @property {string} formatterInputs The fingerprint of the formatter's inputs as apply leaves them: the vite-plus version and the bytes of the Vite config and `.editorconfig`, counting an `.editorconfig` that apply writes in the same run (#1572).
 * @property {PackageCopyRecord[]} copies Each copy apply checked or wrote, with the hash of the whole copy as apply left it.
 *
 * @typedef {object} PackageCopyRecord
 * @property {string} id
 * @property {string} version
 * @property {string} hash
 *
 * @typedef {object} CodeRabbitFilterRecord
 * @property {string[]} added Each filter Calavera added to the file, in the order it added them.
 * @property {string[]} removed Each filter in `added` that the file no longer held on the last run, so the project removed it. Apply leaves these out and named each on the run that first found it removed.
 *
 * @typedef {object} PackageScriptRecord
 * @property {"calavera" | "project"} owner `calavera`: apply last wrote `calaveraValue`, and the script held it after that apply. `project`: the script is the person's.
 * @property {string} [calaveraValue] For a `calavera` entry, the value apply last wrote; an entry without one counts as edited. For a `project` entry, the value Calavera would have written on the run that last named the script, absent when that run did not plan it.
 */

/**
 * Whether apply wrote `state` before. Only after an earlier apply are the project's config and
 * scripts Calavera's to compare and rename (ADR-0013, Decision 6). The state file alone does not
 * show that, because `artifacts install`, `artifacts update`, `artifacts status --check-updates`,
 * and the bootstrap write it too (#960). The profile does: no other command sets it, and apply
 * records it on every run. Releases before this one skipped it only for an apply that installed
 * nothing but artifacts into a project without a profile, which wrote no script to rename.
 *
 * @param {CalaveraState} state
 * @returns {boolean}
 */
export function stateShowsEarlierApply(state) {
  return state.profile !== undefined;
}

/**
 * @returns {CalaveraState}
 */
export function createEmptyState() {
  return {
    version: 1,
    // Present though unset, in the place normalizeState gives them, so a state file keeps one key
    // order whether apply records them on the first run or a later one.
    managed: undefined,
    profile: undefined,
    integrations: [],
    files: [],
    managedFiles: [],
    aiArtifacts: [],
    aiWiring: [],
    gitignoreBlocks: [],
    packageScripts: {},
  };
}

/**
 * @param {unknown} value
 * @param {string} label
 * @returns {string[]}
 */
export function optionalStringArray(value, label) {
  if (value === undefined) {
    return [];
  }

  if (!isStringArray(value)) {
    throw new Error(`${label} must be an array of strings.`);
  }

  return value;
}

/**
 * @param {unknown} value
 * @returns {ManagedFileState[]}
 */
function normalizeManagedFiles(value) {
  if (value === undefined) {
    return [];
  }

  if (
    !Array.isArray(value) ||
    !value.every(
      (file) =>
        isPlainObject(file) &&
        isNotEmptyString(file.path) &&
        (file.hash === undefined || isNotEmptyString(file.hash)),
    )
  ) {
    throw new Error("Calavera state contains invalid managedFiles entries.");
  }

  return /** @type {ManagedFileState[]} */ (value).map((file) => ({
    ...file,
    path: assertSafeRelativePath(file.path, "Managed file path"),
  }));
}

/**
 * @param {unknown} value
 * @returns {AiArtifactState[]}
 */
function normalizeAiArtifacts(value) {
  if (value === undefined) {
    return [];
  }

  if (
    !Array.isArray(value) ||
    !value.every(
      (artifact) =>
        isPlainObject(artifact) &&
        (artifact.type === "skill" || artifact.type === "hook" || artifact.type === "agent") &&
        isNotEmptyString(artifact.name) &&
        isNotEmptyString(artifact.source) &&
        isNotEmptyString(artifact.path) &&
        isNotEmptyString(artifact.hash) &&
        (artifact.target === undefined || isNotEmptyString(artifact.target)),
    )
  ) {
    throw new Error("Calavera state contains invalid aiArtifacts entries.");
  }

  return /** @type {AiArtifactState[]} */ (value).map((artifact) => ({
    ...artifact,
    path: assertSafeRelativePath(artifact.path, "AI artifact path"),
  }));
}

/**
 * Checks the shape of the wiring records. The planners check the groups inside a record again when
 * they use them, and name the artifact whose record is damaged.
 *
 * @param {unknown} value
 * @returns {WiringRecord[]}
 */
function normalizeAiWiring(value) {
  if (value === undefined) {
    return [];
  }

  if (
    !Array.isArray(value) ||
    !value.every(
      (record) =>
        isPlainObject(record) &&
        isNotEmptyString(record.artifact) &&
        (record.viteHooks === undefined ||
          (isPlainObject(record.viteHooks) &&
            Object.entries(record.viteHooks).every(
              ([hook, line]) => VITE_HOOK_NAMES.has(hook) && isNotEmptyString(line),
            ))) &&
        (record.claudeCode === undefined || isPlainObject(record.claudeCode)),
    )
  ) {
    throw new Error("Calavera state contains invalid aiWiring entries.");
  }

  return /** @type {WiringRecord[]} */ (value);
}

/**
 * Checks the shape of the .gitignore block records. A recorded line is only compared with the
 * file, never written, so a damaged record can at worst make apply report a conflict.
 *
 * @param {unknown} value
 * @returns {IgnoreLines[]}
 */
function normalizeGitignoreBlocks(value) {
  if (value === undefined) {
    return [];
  }

  if (
    !Array.isArray(value) ||
    !value.every(
      (record) =>
        isPlainObject(record) &&
        typeof record.integration === "string" &&
        INTEGRATION_ID.test(record.integration) &&
        isStringArray(record.lines),
    )
  ) {
    throw new Error("Calavera state contains invalid gitignoreBlocks entries.");
  }

  return /** @type {IgnoreLines[]} */ (value);
}

/**
 * Normalize persisted state once at the boundary. Legacy state files with only
 * `files` are migrated to the current `managedFiles` shape in memory.
 *
 * @param {unknown} rawState
 * @returns {CalaveraState}
 */
export function normalizeState(rawState) {
  if (rawState === undefined) {
    return createEmptyState();
  }

  if (!isPlainObject(rawState)) {
    throw new Error("Calavera state file must contain a JSON object.");
  }

  const legacyFiles = optionalStringArray(rawState.files, "Calavera state files");
  const managedFiles =
    rawState.managedFiles === undefined
      ? legacyFiles.map((path) => ({ path }))
      : normalizeManagedFiles(rawState.managedFiles);

  return {
    version: typeof rawState.version === "number" ? rawState.version : 1,
    managed: normalizeManaged(rawState.managed),
    profile: typeof rawState.profile === "string" ? rawState.profile : undefined,
    integrations: optionalStringArray(rawState.integrations, "Calavera state integrations"),
    files: managedFiles.map((file) => file.path),
    managedFiles,
    aiArtifacts: normalizeAiArtifacts(rawState.aiArtifacts),
    aiWiring: normalizeAiWiring(rawState.aiWiring),
    gitignoreBlocks: normalizeGitignoreBlocks(rawState.gitignoreBlocks),
    ...(rawState.createdPackageJSON === undefined
      ? {}
      : { createdPackageJSON: normalizeCreatedPackageJSON(rawState.createdPackageJSON) }),
    // Absent stays absent: it marks a state file from a release before ADR-0025 (Decision 3).
    ...(rawState.packageScripts === undefined
      ? {}
      : { packageScripts: normalizePackageScripts(rawState.packageScripts) }),
    // Absent stays absent: it marks a state file from a release before #230.
    ...(rawState.qualityScript === undefined
      ? {}
      : { qualityScript: normalizeQualityScript(rawState.qualityScript) }),
    ...(rawState.packageCopies === undefined
      ? {}
      : { packageCopies: normalizePackageCopies(rawState.packageCopies) }),
    ...(rawState.createdAgentsFile === true
      ? { createdAgentsFile: /** @type {const} */ (true) }
      : {}),
    // Last, where `withCodeRabbitFilters` writes it, so a run that changes nothing keeps the order.
    ...(rawState.codeRabbitFilters === undefined
      ? {}
      : { codeRabbitFilters: normalizeCodeRabbitFilters(rawState.codeRabbitFilters) }),
  };
}

/**
 * An invalid value is an error, because reading it as absent could turn a managed project into one
 * whose records apply deletes (ADR-0035, Decision 1).
 *
 * @param {unknown} value
 * @returns {boolean | undefined}
 */
function normalizeManaged(value) {
  if (value !== undefined && typeof value !== "boolean") {
    throw new Error(
      "managed in .calavera/state.json must be true or false. Restore the file from version control, or set managed to true or false, then run the command again.",
    );
  }
  return value;
}

/**
 * `state` with the mode of the run that writes it, so no write takes the mode from an earlier copy of
 * the state (ADR-0035, Decision 1).
 *
 * @param {CalaveraState} state
 * @param {boolean | undefined} managed Undefined keeps what the state says.
 * @returns {CalaveraState}
 */
export function withManaged(state, managed) {
  return managed === undefined ? state : { ...state, managed };
}

/**
 * Checks the shape of the `packageCopies` record (ADR-0029, Decision 5). Its values are only
 * compared with values apply computes, never written into a file or printed.
 *
 * @param {unknown} value
 * @returns {PackageCopiesRecord}
 */
function normalizePackageCopies(value) {
  if (
    !isPlainObject(value) ||
    !isNotEmptyString(value.formatterInputs) ||
    !Array.isArray(value.copies) ||
    !value.copies.every(
      (/** @type {unknown} */ copy) =>
        isPlainObject(copy) &&
        isNotEmptyString(copy.id) &&
        isNotEmptyString(copy.version) &&
        isNotEmptyString(copy.hash),
    )
  ) {
    throw new Error(
      "Calavera state packageCopies must be an object with a formatterInputs string and a copies array of objects with id, version, and hash strings.",
    );
  }
  return {
    formatterInputs: value.formatterInputs,
    copies: value.copies.map((/** @type {PackageCopyRecord} */ { id, version, hash }) => ({
      id,
      version,
      hash,
    })),
  };
}

/**
 * `state` with `record` as its `packageCopies` record, in the place `normalizeState` reads it,
 * before `codeRabbitFilters`, so a run that changes nothing keeps the key order. An undefined
 * record keeps the earlier one.
 *
 * @template {CalaveraState} State
 * @param {State} state
 * @param {PackageCopiesRecord | undefined} record
 * @returns {State}
 */
export function withPackageCopies(state, record) {
  if (record === undefined) return state;
  const { packageCopies: _previous, codeRabbitFilters, ...rest } = state;
  return /** @type {State} */ ({
    ...rest,
    packageCopies: record,
    ...(codeRabbitFilters === undefined ? {} : { codeRabbitFilters }),
  });
}

/**
 * Checks the shape of the `codeRabbitFilters` record (#1408). A recorded filter is only compared
 * with the filters in `.coderabbit.yaml` and printed as JSON, never written into the file.
 *
 * @param {unknown} value
 * @returns {CodeRabbitFilterRecord}
 */
function normalizeCodeRabbitFilters(value) {
  if (
    !isPlainObject(value) ||
    !isStringArray(value.added) ||
    !isStringArray(value.removed) ||
    !value.removed.every((filter) => /** @type {string[]} */ (value.added).includes(filter)) ||
    new Set(value.added).size !== value.added.length ||
    new Set(value.removed).size !== value.removed.length
  ) {
    throw new Error(
      "Calavera state codeRabbitFilters must be an object with an added and a removed array of distinct strings, and removed may hold only filters in added.",
    );
  }

  return { added: value.added, removed: value.removed };
}

/**
 * The state with the record of whether the bootstrap created `AGENTS.md` set or dropped
 * (ADR-0034, Decision 3), before `codeRabbitFilters`, where `normalizeState` puts it.
 *
 * @param {CalaveraState} state
 * @param {boolean | undefined} created Undefined keeps the record as it is.
 * @returns {CalaveraState}
 */
export function withCreatedAgentsFile(state, created) {
  if (created === undefined) return state;
  const { createdAgentsFile: _previous, codeRabbitFilters, ...rest } = state;
  return {
    ...rest,
    ...(created ? { createdAgentsFile: /** @type {const} */ (true) } : {}),
    ...(codeRabbitFilters === undefined ? {} : { codeRabbitFilters }),
  };
}

/**
 * `state` with the record of the filters Calavera added to `.coderabbit.yaml` after a run (#1408),
 * written last, where `normalizeState` reads it, so a run that changes nothing keeps the key order.
 * An undefined record means the run planned no `.coderabbit.yaml`, so the earlier record stays as
 * it is, moved last; a record with nothing added is left out.
 *
 * @template {CalaveraState} State
 * @param {State} state
 * @param {CodeRabbitFilterRecord | undefined} record
 * @returns {State}
 */
export function withCodeRabbitFilters(state, record) {
  const { codeRabbitFilters: previous, ...rest } = state;
  const next = record ?? previous;
  if (next === undefined) return state;
  return /** @type {State} */ (
    next.added.length === 0 ? rest : { ...rest, codeRabbitFilters: next }
  );
}

/**
 * @param {unknown} value
 * @returns {{ hash: string }}
 */
function normalizeCreatedPackageJSON(value) {
  if (!isPlainObject(value) || !isNotEmptyString(value.hash)) {
    throw new Error("Calavera state createdPackageJSON must be an object with a hash string.");
  }

  return { hash: value.hash };
}

/**
 * Checks the shape of the `packageScripts` record (ADR-0025, Decision 2). A recorded value is only
 * compared with the project's script and printed through `quoteScriptValue`, never run.
 *
 * @param {unknown} value
 * @returns {Record<string, PackageScriptRecord>}
 */
function normalizePackageScripts(value) {
  if (
    !isPlainObject(value) ||
    !Object.values(value).every(
      (record) =>
        isPlainObject(record) &&
        (record.owner === "calavera" || record.owner === "project") &&
        (record.calaveraValue === undefined || typeof record.calaveraValue === "string"),
    )
  ) {
    throw new Error(
      'Calavera state packageScripts must map each script name to an object with an owner of "calavera" or "project" and, when present, a string calaveraValue.',
    );
  }

  return Object.fromEntries(
    Object.entries(/** @type {Record<string, PackageScriptRecord>} */ (value)).map(
      ([script, { owner, calaveraValue }]) => [
        script,
        calaveraValue === undefined ? { owner } : { owner, calaveraValue },
      ],
    ),
  );
}

/**
 * @param {unknown} value
 * @returns {string | null}
 */
function normalizeQualityScript(value) {
  if (value !== null && typeof value !== "string") {
    throw new Error("Calavera state qualityScript must be a string or null.");
  }

  return value;
}

/**
 * @param {CalaveraState} state
 * @param {string} path
 * @returns {ManagedFileState | undefined}
 */
export function managedFileStateForPath(state, path) {
  return managedFilesFromState(state).find((file) => file.path === path);
}

/**
 * @param {CalaveraState} state
 * @returns {ManagedFileState[]}
 */
export function managedFilesFromState(state) {
  if (!state || !Array.isArray(state.managedFiles)) {
    throw new Error("Expected normalized Calavera state with managedFiles.");
  }

  return state.managedFiles;
}

/**
 * The `aiArtifacts` records after a command installs `installed`: the installed records first, in
 * the order the command installed them, then every earlier record of another path, in its earlier
 * order. #829: a deselected artifact keeps the record of what was installed, so clean can remove
 * its unedited output and report an edited one. Apply and `artifacts install` and `update` share
 * this order, so a run that installs the same records again writes the same state (#1139).
 *
 * @param {AiArtifactState[]} previous
 * @param {AiArtifactState[]} installed
 * @returns {AiArtifactState[]}
 */
export function mergeInstalledAiArtifacts(previous, installed) {
  const installedPaths = new Set(installed.map(({ path }) => path));
  return [...installed, ...previous.filter(({ path }) => !installedPaths.has(path))];
}
