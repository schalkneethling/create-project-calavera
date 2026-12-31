// @ts-check
// ADR-0024 (#613) and ADR-0031 (#1600): when the recipe selects an artifact, or `--force` would
// replace something of the person's, or the run would remove Calavera's footprint (ADR-0035, #1604),
// a dry run of `apply` or `update`, and the MCP tool `dry_run_apply`, write the apply plan in
// `.calavera/tmp/`, a folder that ignores itself (ADR-0030, Decision 9), and the apply that follows
// reads it, installs exactly the versions it records, replaces and removes only the items it lists,
// and deletes it after its artifact transaction commits.
// This module owns the file: its contents, how it is written, read, checked, and removed.
import { randomBytes } from "node:crypto";
import { lstat, readFile, readdir, readlink, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";

import { artifactForId } from "@schalkneethling/calavera-artifact-core";

import {
  TRANSIENT_ROOT,
  makeFolder,
  removeTransientFolderIfUnused,
  requireIgnoredTransientFiles,
  writeTransientIgnore,
} from "./transient-folder.js";
import { OVERWRITE_KINDS } from "./overwrites.js";
import { canonicalJSON, digest } from "./utils/digest.js";
import { formatGeneratedText } from "./utils/generated-text.js";

const CALAVERA_ROOT = ".calavera";
const PLAN_NAME = "apply-plan.json";

/**
 * The plan a dry run writes for the apply that follows it (ADR-0024, Decision 1), in Calavera's
 * own temporary folder (ADR-0030, Decision 9).
 */
export const APPLY_PLAN_PATH = `${TRANSIENT_ROOT}/${PLAN_NAME}`;
/**
 * The plan's schema version. Version 2 added `packageCopies` (ADR-0029, Decision 6), so a plan an
 * earlier release wrote, which does not record the copies, is refused with the remedy to run the
 * dry run again. Version 3 added `force` and `overwrites` (ADR-0031, Decision 5). Version 4 added
 * `managed` and `removals` (ADR-0035, Decision 6).
 */
export const APPLY_PLAN_SCHEMA_VERSION = 4;

/**
 * The kinds of footprint items a plan can list in `removals` (ADR-0035, Decision 6): every kind of
 * `eject`'s list except the plan itself and the transaction lock, which change between a dry run and
 * its apply without the person.
 *
 * @type {readonly import("./eject.js").EjectItemKind[]}
 */
export const REMOVAL_KINDS = Object.freeze([
  "state",
  "state-leftover",
  "calavera-link",
  "lock",
  "recipe",
  "cache",
  "transient",
  "package-folder",
  "empty-folder",
  "base-skill",
  "gitignore",
  "hook-script",
  "guidance-file",
  "guidance-section",
  "calavera-guidance",
  "fallback-guidance",
  "mcp-notes",
  "mcp-entry",
  "coderabbit-config",
]);

/**
 * @typedef {{ id: string, version: string, tag: string, integrity: string }} PlannedArtifact
 * @typedef {{ id: string, version: string, hash: string }} PlannedPackageCopy The hash of a whole
 *   artifact package copy the dry run computed, which apply must write exactly (ADR-0029,
 *   Decision 6).
 * @typedef {{ kind: import("./eject.js").EjectItemKind, path: string, digest: string }} PlannedRemoval
 *   A footprint item that was in the project before a not-managed run, which the run removes at its end.
 * @typedef {{ schemaVersion: 4, recipeHash: string, lockHash: string | null, managed: boolean, force: boolean, overwrites: import("./overwrites.js").PlannedOverwrite[], removals: PlannedRemoval[], artifacts: PlannedArtifact[], packageCopies: PlannedPackageCopy[] }} ApplyPlan
 * @typedef {{ kind: "missing" } | { kind: "file", bytes: Buffer } | { kind: "link", target: string } | { kind: "other" }} PlanOnDisk
 *   What apply found at the plan's path, kept so it deletes only what it read (Decision 4).
 * @typedef {import("./utils/cleanup.js").TemporaryFolderLeftover} Leftover
 */

/**
 * Whether `name`, a file name, matches `apply-plan.json.*.tmp`, as Git reads that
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
 * The paths of the plan an earlier release wrote to `.calavera/`, and of its temporary files. No
 * code reads them; apply, `clean`, and `eject` delete them (ADR-0030, Decision 9). A file or a link
 * at the plan's old path counts, and only regular files among the temporary ones. A linked
 * `.calavera` is not looked into.
 *
 * @param {string} [root] The project folder.
 * @returns {Promise<string[]>} Paths relative to `root`.
 */
export async function oldPlanPaths(root = ".") {
  /** @type {string[]} */
  const paths = [];
  try {
    if (!(await lstat(join(root, CALAVERA_ROOT))).isDirectory()) return paths;
    for (const name of await namesInCalaveraRoot(root)) {
      if (name !== PLAN_NAME && !isTemporaryPlanName(name)) continue;
      const path = `${CALAVERA_ROOT}/${name}`;
      const stats = await lstat(join(root, path));
      if (stats.isFile() || (name === PLAN_NAME && stats.isSymbolicLink())) paths.push(path);
    }
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") throw error;
  }
  return paths;
}

// A `.calavera/` that can be entered but not listed still lets the plan's own name be looked up.
/** @param {string} root */
async function namesInCalaveraRoot(root) {
  try {
    return (await readdir(join(root, CALAVERA_ROOT))).sort();
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "EACCES" || code === "EPERM") return [PLAN_NAME];
    throw error;
  }
}

/**
 * Deletes `paths`, from `oldPlanPaths`, each on its own, and returns the ones it could not delete
 * as leftovers.
 *
 * @param {string[]} paths
 * @returns {Promise<{ removed: string[], leftovers: Leftover[] }>}
 */
export async function removeOldPlanFiles(paths) {
  /** @type {string[]} */
  const removed = [];
  /** @type {Leftover[]} */
  const leftovers = [];
  for (const path of paths) {
    try {
      await rm(path, { force: true });
      removed.push(path);
    } catch (error) {
      leftovers.push(planLeftover(resolve(path), "a plan file an earlier release wrote", error));
    }
  }
  return { removed, leftovers };
}

/**
 * Removes every regular file in `.calavera/tmp/` whose name matches `apply-plan.json.*.tmp`, which an
 * interrupted dry run can leave. It never follows a link and leaves anything else, and each file it
 * cannot remove is returned as a leftover with the remedy.
 *
 * @returns {Promise<Leftover[]>}
 */
export async function removeTemporaryPlanFiles() {
  let names;
  try {
    names = await readdir(TRANSIENT_ROOT);
  } catch {
    return [];
  }
  /** @type {Leftover[]} */
  const leftovers = [];
  for (const name of names.filter(isTemporaryPlanName)) {
    const path = join(TRANSIENT_ROOT, name);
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
 * Writes `plan` to `.calavera/tmp/apply-plan.json`, formatted with the project's formatter, through a
 * temporary file created with the exclusive flag and renamed into place, so an interrupted write
 * never leaves a partial plan and a link at the plan's path is replaced, never followed. Removes
 * leftover temporary plan files first, and creates `.calavera/tmp/`, with the `.gitignore` that
 * keeps it out of Git, when it is missing. When the plan cannot be written, the error names the path
 * and the cause, an earlier plan stays, and the function removes its own temporary file and each
 * folder it created when nothing else is in it (Decision 2).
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
  let createdParent = false;
  let createdFolder = false;
  const temporary = join(
    TRANSIENT_ROOT,
    `${PLAN_NAME}.${process.pid}-${randomBytes(4).toString("hex")}.tmp`,
  );
  try {
    const leftovers = await retryWhileRemoved(async () => {
      createdParent = (await makeFolder(CALAVERA_ROOT)) || createdParent;
      createdFolder = (await makeFolder(TRANSIENT_ROOT)) || createdFolder;
      await writeTransientIgnore();
      await requireIgnoredTransientFiles();
      const remaining = await removeTemporaryPlanFiles();
      await writeFile(temporary, text, { flag: "wx" });
      await rename(temporary, APPLY_PLAN_PATH);
      return remaining;
    });
    return { path, leftovers };
  } catch (error) {
    /** @type {unknown[]} */
    const cleanupErrors = [];
    /** @param {() => Promise<unknown>} step */
    const attempt = async (step) => {
      try {
        await step();
      } catch (cleanupError) {
        const code = /** @type {NodeJS.ErrnoException} */ (cleanupError).code;
        if (code !== "ENOENT" && code !== "ENOTEMPTY") cleanupErrors.push(cleanupError);
      }
    };
    await attempt(() => rm(temporary, { force: true }));
    // rmdir removes only an empty folder, so nothing written by anyone else is lost.
    if (createdFolder) await attempt(() => removeTransientFolderIfUnused());
    if (createdParent) await attempt(() => rmdir(CALAVERA_ROOT));
    const written = failure(error);
    if (cleanupErrors.length === 0) throw written;
    const created = createdParent ? CALAVERA_ROOT : createdFolder ? TRANSIENT_ROOT : undefined;
    throw new AggregateError(
      [error, ...cleanupErrors],
      `${written.message} Removing its temporary file ${resolve(temporary)}${created ? ` or the ${created} folder it created` : ""} also failed: ${cleanupErrors.map(reasonOf).join(" ")}`,
      { cause: error },
    );
  }
}

/**
 * Runs `place`, and runs it again when a folder it uses is gone: an apply or a `clean` that runs
 * at the same time removes `.calavera/tmp/` once nothing is left in it.
 *
 * @template T
 * @param {() => Promise<T>} place
 * @returns {Promise<T>}
 */
async function retryWhileRemoved(place) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await place();
    } catch (error) {
      const { code } = /** @type {NodeJS.ErrnoException} */ (error);
      // macOS reports EINVAL for a file created in a folder that is being removed.
      if (attempt === 5 || (code !== "ENOENT" && code !== "EINVAL")) throw error;
    }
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
    // ENOTDIR: `.calavera` or `.calavera/tmp` is a file, so no plan can be there.
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "ENOENT" || code === "ENOTDIR") return { kind: "missing" };
    throw error;
  }
  if (stats.isSymbolicLink()) return { kind: "link", target: await readlink(APPLY_PLAN_PATH) };
  if (!stats.isFile()) return { kind: "other" };
  return { kind: "file", bytes: await readFile(APPLY_PLAN_PATH) };
}

/**
 * The plan apply or a dry run found, unchecked, or undefined when this release cannot read it.
 *
 * @param {PlanOnDisk} onDisk
 * @returns {Record<string, unknown> | undefined}
 */
function readablePlan(onDisk) {
  if (onDisk.kind !== "file") return undefined;
  try {
    const plan = JSON.parse(onDisk.bytes.toString("utf8"));
    return plan?.schemaVersion === APPLY_PLAN_SCHEMA_VERSION ? plan : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Whether the plan was written by a dry run with `--force`.
 *
 * @param {PlanOnDisk} onDisk
 */
export function isForcePlan(onDisk) {
  return readablePlan(onDisk)?.force === true;
}

/**
 * Whether the plan was written by the dry run of a project that Calavera does not manage.
 *
 * @param {PlanOnDisk} onDisk
 */
export function isNotManagedPlan(onDisk) {
  return readablePlan(onDisk)?.managed === false;
}

/**
 * What a plan for the other mode does not show, as the rest of a sentence that starts "when Calavera".
 *
 * @param {boolean} managed Whether Calavera manages the project now.
 * @param {string} [managedBy] The other folder of the workspace that decides it, if one does.
 */
export function otherModeProblem(managed, managedBy) {
  if (!managed) {
    return "managed this project, and it does not manage it now, so the plan does not show what apply would remove";
  }
  const now =
    managedBy === undefined
      ? "it manages it now"
      : `it manages it now, because it manages ${managedBy} in the same workspace`;
  return `did not manage this project, and ${now}, so apply would keep the files the plan lists as removed`;
}

/**
 * Checks the plan apply read against the run, the recipe, and the lock it applies, in the order
 * ADR-0024, Decision 3, ADR-0031, Decision 6, and ADR-0035, Decision 6, fix, so a changed recipe or
 * lock is reported as such and never as a damaged plan, and returns the artifacts to install at the
 * planned versions, with the package copies the dry run computed (ADR-0029, Decision 6), the items
 * it said `--force` would replace, and those a not-managed run would remove. Each check that fails throws an
 * error that names the file, the possible causes, and `dryRunCommand`, the dry run to run again.
 * A missing plan returns undefined: apply then resolves each tag, as before the plan existed.
 *
 * @param {PlanOnDisk} onDisk
 * @param {{ recipeHash: string, lockHash: string | null, unlockedIds: string[], dryRunCommand: string, managed: boolean, managedBy?: string, force: boolean, commands: import("./overwrites.js").OverwriteCommands }} expected
 * @returns {{ artifacts: (PlannedArtifact & { package: string })[], packageCopies: PlannedPackageCopy[], overwrites: import("./overwrites.js").PlannedOverwrite[], removals: PlannedRemoval[] } | undefined}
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
  if (plan.managed !== expected.managed) {
    throw new Error(
      `${APPLY_PLAN_PATH} was written when Calavera ${otherModeProblem(expected.managed, expected.managedBy)}. Calavera stopped before writing anything. ${remedy}`,
    );
  }
  if (plan.force !== expected.force) {
    const { forceDryRun, plainDryRun, forceApply, plainApply } = expected.commands;
    throw new Error(
      plan.force
        ? `${APPLY_PLAN_PATH} was written by a dry run with --force, and this apply runs without it, so Calavera stopped before writing anything. To apply what the dry run showed, run ${forceApply}. To apply without replacing anything of yours, run ${plainDryRun} first.`
        : `${APPLY_PLAN_PATH} was written by a dry run without --force, so it does not show what --force would replace, and Calavera stopped before writing anything. Run ${forceDryRun} and review what it lists, or run ${plainApply}.`,
    );
  }
  if (plan.recipeHash !== expected.recipeHash) {
    throw new Error(
      `${APPLY_PLAN_PATH} was written by a dry run of a different recipe than the one apply is applying, so Calavera stopped before writing anything, because what apply installs must be what the dry run showed. Possible causes: the recipe was edited after the dry run; apply was given different --tool flags than the dry run, so run the dry run and apply with the same --tool flags; in a terminal, the input prompts were answered differently in the dry run and in apply; or apply was given another recipe than the dry run, through a different --config or, in MCP, a recipe other than the dry run's result.recipe. ${remedy}`,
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
    overwrites: plan.overwrites,
    removals: plan.removals,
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
    typeof plan.force === "boolean" &&
    Array.isArray(plan.overwrites) &&
    (plan.force || plan.overwrites.length === 0) &&
    plan.overwrites.every(
      (/** @type {any} */ item) =>
        item !== null &&
        typeof item === "object" &&
        OVERWRITE_KINDS.includes(item.kind) &&
        text(item.path) &&
        text(item.digest) &&
        (item.kind === "package-script"
          ? typeof item.script === "string"
          : item.script === undefined),
    ) &&
    typeof plan.managed === "boolean" &&
    Array.isArray(plan.removals) &&
    (!plan.managed || plan.removals.length === 0) &&
    plan.removals.every(
      (/** @type {any} */ item) =>
        item !== null &&
        typeof item === "object" &&
        REMOVAL_KINDS.includes(item.kind) &&
        text(item.path) &&
        text(item.digest),
    ) &&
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
 * neither a file nor a link stays. Then it removes `.calavera/tmp/` when nothing but its
 * `.gitignore` is left (ADR-0030, Decision 9). A plan, temporary file, or folder that cannot be
 * removed is returned as a leftover, and never stops apply (Decision 4).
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
  try {
    await removeTransientFolderIfUnused();
  } catch (error) {
    leftovers.push(planLeftover(resolve(TRANSIENT_ROOT), "the temporary folder", error));
  }
  return { ...(removedPath === undefined ? {} : { removedPath }), leftovers };
}
