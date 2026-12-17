// @ts-check
// ADR-0024 (#613): when the recipe selects an artifact, a dry run of `apply` or `update`, and the
// MCP tool `dry_run_apply`, write one file, the apply plan, and the apply that follows reads it,
// installs exactly the versions it records, and deletes it after its artifact transaction commits.
// This module owns the file: its contents, how it is written, read, checked, and removed.
import { createHash, randomBytes } from "node:crypto";
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  rmdir,
  writeFile,
} from "node:fs/promises";
import { dirname, join, resolve } from "node:path";

import { artifactForId } from "@schalkneethling/calavera-artifact-core";

import { formatGeneratedText } from "./utils/generated-text.js";

/** The plan a dry run writes for the apply that follows it (ADR-0024, Decision 1). */
export const APPLY_PLAN_PATH = ".calavera/apply-plan.json";

const PLAN_FOLDER = dirname(APPLY_PLAN_PATH);
const PLAN_NAME = "apply-plan.json";
/**
 * The plan's schema version. Version 2 added `packageCopies` (ADR-0029, Decision 6), so a plan an
 * earlier release wrote, which does not record the copies, is refused with the remedy to run the
 * dry run again.
 */
export const APPLY_PLAN_SCHEMA_VERSION = 2;

/**
 * The `.gitignore` pattern of the temporary files a dry run writes the plan through, which an
 * interrupted dry run can leave behind (ADR-0024, Decisions 2 and 5).
 */
export const APPLY_PLAN_TEMPORARY_PATTERN = `${APPLY_PLAN_PATH}.*.tmp`;

/**
 * @typedef {{ id: string, version: string, tag: string, integrity: string }} PlannedArtifact
 * @typedef {{ id: string, version: string, hash: string }} PlannedPackageCopy The hash of a whole
 *   artifact package copy the dry run computed, which apply must write exactly (ADR-0029,
 *   Decision 6).
 * @typedef {{ schemaVersion: 2, recipeHash: string, lockHash: string | null, artifacts: PlannedArtifact[], packageCopies: PlannedPackageCopy[] }} ApplyPlan
 * @typedef {{ kind: "missing" } | { kind: "file", bytes: Buffer } | { kind: "link", target: string } | { kind: "other" }} PlanOnDisk
 *   What apply found at the plan's path, kept so it deletes only what it read (Decision 4).
 * @typedef {import("./utils/cleanup.js").TemporaryFolderLeftover} Leftover
 */

/**
 * Whether `name`, a file name in `.calavera/`, matches `apply-plan.json.*.tmp`, as Git reads that
 * pattern: the `*` stands for any text, an empty one included.
 *
 * @param {string} name
 */
export function isTemporaryPlanName(name) {
  return (
    name.length >= `${PLAN_NAME}..tmp`.length &&
    name.startsWith(`${PLAN_NAME}.`) &&
    name.endsWith(".tmp")
  );
}

/**
 * `value` as JSON with the keys of every object sorted and no whitespace, so the same recipe gives
 * the same text whatever order its keys arrive in. Array order is kept, because it is part of the
 * recipe. Keys whose value is undefined are left out, as `JSON.stringify` leaves them out.
 *
 * @param {unknown} value
 * @returns {string}
 */
function canonicalJSON(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJSON(item))).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJSON(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * A SHA-256 digest in the form the lock's `integrity` values use: `sha256-` and the digest in
 * base64.
 *
 * @param {string | Buffer} bytes
 */
function digest(bytes) {
  return `sha256-${createHash("sha256").update(bytes).digest("base64")}`;
}

/**
 * The hash of the recipe a dry run planned, after Calavera filled in every input (Decision 1).
 *
 * @param {unknown} recipe
 */
export function recipeHash(recipe) {
  return digest(canonicalJSON(recipe));
}

/**
 * The digest of the bytes of the artifact lock at `lockPath`, or null when the project has none,
 * so any change to the file, a reformat included, counts as a change (Decision 1).
 *
 * @param {string} lockPath
 * @returns {Promise<string | null>}
 */
export async function lockHash(lockPath) {
  try {
    return digest(await readFile(lockPath));
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return null;
    throw error;
  }
}

/** @param {unknown} error */
function reasonOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Removes every regular file in `.calavera/` whose name matches `apply-plan.json.*.tmp`, which an
 * interrupted dry run can leave. It never follows a link and leaves anything else, and each file it
 * cannot remove is returned as a leftover with the remedy.
 *
 * @returns {Promise<Leftover[]>}
 */
export async function removeTemporaryPlanFiles() {
  let names;
  try {
    names = await readdir(PLAN_FOLDER);
  } catch {
    return [];
  }
  /** @type {Leftover[]} */
  const leftovers = [];
  for (const name of names.filter(isTemporaryPlanName)) {
    const path = join(PLAN_FOLDER, name);
    try {
      if (!(await lstat(path)).isFile()) continue;
      await rm(path, { force: true });
    } catch (error) {
      leftovers.push(
        planLeftover(resolve(path), "a temporary file an earlier dry run left", error),
      );
    }
  }
  return leftovers;
}

/**
 * @param {string} path
 * @param {string} what
 * @param {unknown} error
 * @returns {Leftover}
 */
export function planLeftover(path, what, error) {
  const code = /** @type {{ code?: unknown }} */ (error)?.code;
  return {
    path,
    reason: `Calavera could not remove ${what}${typeof code === "string" ? ` (${code})` : ""}. Nothing uses it once apply has run, so remove it yourself.`,
  };
}

/**
 * Writes `plan` to `.calavera/apply-plan.json`, formatted with the project's formatter, through a
 * temporary file created with the exclusive flag and renamed into place, so an interrupted write
 * never leaves a partial plan and a link at the plan's path is replaced, never followed. Removes
 * leftover temporary plan files first, and creates `.calavera/` when it is missing. When the plan
 * cannot be written, the error names the path and the cause, an earlier plan stays, and the
 * function removes its own temporary file and the `.calavera/` folder it created when that folder
 * is empty (Decision 2).
 *
 * @param {ApplyPlan} plan
 * @param {() => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
 * @returns {Promise<{ path: string, leftovers: Leftover[] }>} The plan's absolute path, and the
 *   leftover temporary plan files that could not be removed.
 */
export async function writeApplyPlan(plan, loadFormatter) {
  const path = resolve(APPLY_PLAN_PATH);
  const failure = (/** @type {unknown} */ error) =>
    new Error(
      `The dry run could not write ${path}, the plan the next apply installs from, so it did not finish: ${reasonOf(error)} An earlier plan there, if any, is unchanged. Fix the cause, then run the dry run again.`,
      { cause: error },
    );
  let text;
  try {
    text = await formatGeneratedText(
      APPLY_PLAN_PATH,
      `${JSON.stringify(plan, null, 2)}\n`,
      loadFormatter,
    );
  } catch (error) {
    throw failure(error);
  }
  let createdFolder = false;
  const temporary = join(
    PLAN_FOLDER,
    `${PLAN_NAME}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`,
  );
  try {
    try {
      await mkdir(PLAN_FOLDER);
      createdFolder = true;
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
    }
    const leftovers = await removeTemporaryPlanFiles();
    await writeFile(temporary, text, { flag: "wx" });
    await rename(temporary, APPLY_PLAN_PATH);
    return { path, leftovers };
  } catch (error) {
    /** @type {unknown[]} */
    const cleanupErrors = [];
    try {
      await rm(temporary, { force: true });
    } catch (cleanupError) {
      cleanupErrors.push(cleanupError);
    }
    if (createdFolder) {
      try {
        // rmdir removes only an empty folder, so nothing written by anyone else is lost.
        await rmdir(PLAN_FOLDER);
      } catch (cleanupError) {
        const code = /** @type {NodeJS.ErrnoException} */ (cleanupError).code;
        if (code !== "ENOENT" && code !== "ENOTEMPTY") cleanupErrors.push(cleanupError);
      }
    }
    const written = failure(error);
    if (cleanupErrors.length === 0) throw written;
    throw new AggregateError(
      [error, ...cleanupErrors],
      `${written.message} Removing its temporary file ${resolve(temporary)}${createdFolder ? ` or the ${PLAN_FOLDER} folder it created` : ""} also failed: ${cleanupErrors.map(reasonOf).join(" ")}`,
      { cause: error },
    );
  }
}

/**
 * What is at the plan's path now, without following a link.
 *
 * @returns {Promise<PlanOnDisk>}
 */
export async function readPlanOnDisk() {
  let stats;
  try {
    stats = await lstat(APPLY_PLAN_PATH);
  } catch (error) {
    // ENOTDIR: `.calavera` is a file, so no plan can be there.
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing" };
    throw error;
  }
  if (stats.isSymbolicLink()) return { kind: "link", target: await readlink(APPLY_PLAN_PATH) };
  if (!stats.isFile()) return { kind: "other" };
  return { kind: "file", bytes: await readFile(APPLY_PLAN_PATH) };
}

/**
 * Checks the plan apply read against the recipe and the lock it applies, in the order ADR-0024,
 * Decision 3, fixes, so a changed recipe or lock is reported as such and never as a damaged plan,
 * and returns the artifacts to install at the planned versions, with the package copies the dry
 * run computed (ADR-0029, Decision 6). Each check that fails throws an
 * error that names the file, the possible causes, and `dryRunCommand`, the dry run to run again.
 * A missing plan returns undefined: apply then resolves each tag, as before the plan existed.
 *
 * @param {PlanOnDisk} onDisk
 * @param {{ recipeHash: string, lockHash: string | null, unlockedIds: string[], dryRunCommand: string, explainRecipeHash?: (planHash: string) => string | undefined }} expected
 *   `explainRecipeHash` names the cause of a recipe hash that differs, when the caller can tell it.
 * @returns {{ artifacts: (PlannedArtifact & { package: string })[], packageCopies: PlannedPackageCopy[] } | undefined}
 */
export function plannedArtifacts(onDisk, expected) {
  if (onDisk.kind === "missing") return undefined;
  const remedy = `Run ${expected.dryRunCommand} again, which replaces it, and review what it shows, or delete ${APPLY_PLAN_PATH} to apply without it.`;
  /**
   * @param {string} problem
   * @param {unknown} [cause]
   */
  const unusable = (problem, cause) =>
    new Error(
      `${APPLY_PLAN_PATH} ${problem}, so apply cannot use it, and Calavera stopped before writing anything. ${remedy}`,
      cause === undefined ? undefined : { cause },
    );
  if (onDisk.kind === "link") {
    throw unusable(`is a symbolic link to ${onDisk.target}, not a regular file`);
  }
  if (onDisk.kind === "other") {
    // A dry run renames its plan into place, which cannot replace a folder (merge-gate review of
    // PR #1456), so the remedy deletes it first.
    throw new Error(
      `${APPLY_PLAN_PATH} is not a regular file, so apply cannot use it, and Calavera stopped before writing anything. A dry run cannot replace it either. Delete it, then run ${expected.dryRunCommand} again and review what it shows, or apply without a plan.`,
    );
  }

  let plan;
  try {
    plan = JSON.parse(onDisk.bytes.toString("utf8"));
  } catch (error) {
    throw unusable("is not valid JSON", error);
  }
  if (plan === null || typeof plan !== "object" || Array.isArray(plan)) {
    throw unusable("does not hold a plan object");
  }
  if (plan.schemaVersion !== APPLY_PLAN_SCHEMA_VERSION) {
    throw unusable(
      `has schemaVersion ${JSON.stringify(plan.schemaVersion)}, and this Calavera reads only schemaVersion ${APPLY_PLAN_SCHEMA_VERSION}`,
    );
  }
  if (!isPlanShape(plan)) {
    throw unusable("does not have the fields a plan holds");
  }
  if (plan.recipeHash !== expected.recipeHash) {
    // #1566: a caller that can tell the plan came from a dry run with other --tool ids names it.
    const cause = expected.explainRecipeHash?.(plan.recipeHash);
    if (cause !== undefined) {
      throw new Error(
        `${APPLY_PLAN_PATH} was written by a dry run that ${cause}. Calavera stopped before writing anything, because what apply installs must be what the dry run showed. Or run ${expected.dryRunCommand} again, which replaces the plan, and review what it shows.`,
      );
    }
    throw new Error(
      `${APPLY_PLAN_PATH} was written by a dry run of a different recipe than the one apply is applying, so Calavera stopped before writing anything, because what apply installs must be what the dry run showed. Possible causes: the recipe was edited after the dry run; in a terminal, the input prompts were answered differently in the dry run and in apply; or apply was given another recipe than the dry run, through a different --config or, in MCP, a recipe other than the dry run's result.recipe. ${remedy}`,
    );
  }
  if (plan.lockHash !== expected.lockHash) {
    throw new Error(
      `.calavera/artifacts.lock.json changed since the dry run that wrote ${APPLY_PLAN_PATH}, so Calavera stopped before writing anything, because what apply installs must be what the dry run showed. Possible causes: artifacts install or artifacts update ran; git pull or a hand edit changed the lock; init --apply installed artifacts; or an earlier apply installed this plan's artifacts and was stopped before it could delete the plan. ${remedy}`,
    );
  }
  const plannedIds = plan.artifacts.map(({ id }) => id);
  if (plannedIds.join("\n") !== expected.unlockedIds.join("\n")) {
    throw unusable(
      `lists the artifacts ${plannedIds.join(", ") || "none"}, but the artifacts this recipe selects without a lock entry are ${expected.unlockedIds.join(", ") || "none"}, so the file was edited or damaged`,
    );
  }
  return {
    artifacts: plan.artifacts.map((artifact) => ({
      ...artifact,
      package: /** @type {{ packageName: string }} */ (artifactForId(artifact.id)).packageName,
    })),
    packageCopies: plan.packageCopies,
  };
}

/**
 * @param {Record<string, unknown>} plan
 * @returns {plan is ApplyPlan}
 */
function isPlanShape(plan) {
  const text = (/** @type {unknown} */ value) => typeof value === "string" && value !== "";
  return (
    text(plan.recipeHash) &&
    (plan.lockHash === null || text(plan.lockHash)) &&
    Array.isArray(plan.artifacts) &&
    plan.artifacts.every(
      (/** @type {unknown} */ artifact) =>
        artifact !== null &&
        typeof artifact === "object" &&
        ["id", "version", "tag", "integrity"].every((key) =>
          text(/** @type {Record<string, unknown>} */ (artifact)[key]),
        ) &&
        artifactForId(String(/** @type {{ id: unknown }} */ (artifact).id)) !== undefined,
    ) &&
    Array.isArray(plan.packageCopies) &&
    plan.packageCopies.every(
      (/** @type {unknown} */ copy) =>
        copy !== null &&
        typeof copy === "object" &&
        ["id", "version", "hash"].every((key) =>
          text(/** @type {Record<string, unknown>} */ (copy)[key]),
        ),
    )
  );
}

/**
 * Deletes the plan when what is at its path is still what apply read in `onDisk`, so a plan that a
 * dry run running at the same time wrote since stays, and removes leftover temporary plan files
 * whether or not there was a plan. A link is removed itself, never followed, and anything that is
 * neither a file nor a link stays. A plan or temporary file that cannot be removed is returned as a
 * leftover, and never stops apply (Decision 4).
 *
 * @param {PlanOnDisk} onDisk
 * @returns {Promise<{ removedPath?: string, leftovers: Leftover[] }>}
 */
export async function deleteApplyPlan(onDisk) {
  /** @type {Leftover[]} */
  const leftovers = [];
  /** @type {string | undefined} */
  let removedPath;
  if (onDisk.kind === "file" || onDisk.kind === "link") {
    try {
      const now = await readPlanOnDisk();
      const unchanged =
        (now.kind === "file" && onDisk.kind === "file" && now.bytes.equals(onDisk.bytes)) ||
        (now.kind === "link" && onDisk.kind === "link" && now.target === onDisk.target);
      if (unchanged) {
        await rm(APPLY_PLAN_PATH);
        removedPath = resolve(APPLY_PLAN_PATH);
      }
    } catch (error) {
      leftovers.push(
        planLeftover(resolve(APPLY_PLAN_PATH), "the plan an earlier dry run wrote", error),
      );
    }
  }
  leftovers.push(...(await removeTemporaryPlanFiles()));
  return { ...(removedPath === undefined ? {} : { removedPath }), leftovers };
}
