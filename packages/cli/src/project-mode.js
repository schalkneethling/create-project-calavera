// @ts-check
// Whether Calavera manages a project (ADR-0035, Decision 2). Every command asks this module, and none
// reads `managed` in the state on its own, because a wrong "not managed" deletes a project's records.
import { realpath } from "node:fs/promises";
import { join } from "node:path";

import { BASE_SKILL_PATH } from "./ai/artifacts.js";
import { LOCK_PATH, STATE_PATH, TRANSACTION_PATH } from "./artifact-lifecycle.js";
import { entryKind } from "./eject-location.js";
import { normalizeState, stateShowsEarlierApply } from "./state.js";
import { readJSON } from "./utils/fs.js";
import { isPlainObject } from "./utils/guards.js";
import { findProjectFolders } from "./workspace-folders.js";

/**
 * @typedef {object} ProjectMode
 * @property {"managed" | "not-managed" | "unknown"} mode
 * @property {string} directory The folder that decided the mode, as a real, absolute path.
 * @property {"recorded" | "profile" | "tooling" | "lock-entry" | "no-record" | "pending-transaction" | "unreadable"} reason
 *   `recorded`: the state says it. `profile`, `tooling`, and `lock-entry`: an earlier release, which
 *   recorded no mode, managed the folder. `no-record`: nothing says that Calavera manages it. The last
 *   two leave the mode unknown.
 * @property {unknown} [cause] For `unreadable`, why the state, the lock, or a workspace file cannot be
 *   read.
 */

/** @param {import("./state.js").CalaveraState} state */
function recordsInstalledTooling(state) {
  return (
    state.integrations.length > 0 ||
    state.managedFiles.length > 0 ||
    // `--init` records the base skill in a project it does not make managed, on Windows with backslashes.
    state.aiArtifacts.some(({ path }) => path.replaceAll("\\", "/") !== BASE_SKILL_PATH)
  );
}

/** @param {string} path */
async function lockHasEntry(path) {
  const lock = await readJSON(path);
  if (!isPlainObject(lock) || !Array.isArray(lock.artifacts)) {
    throw new Error(`${path} is not a valid artifact lock.`);
  }
  return lock.artifacts.length > 0;
}

/**
 * The mode of one folder, without the rest of its workspace. `entryKind` and not `fileExists` finds the
 * records, because `fileExists` also says no for a dangling link and for a file it may not read.
 *
 * @param {string} directory A real, absolute path.
 * @returns {Promise<ProjectMode>}
 */
async function folderMode(directory) {
  try {
    // Calavera reads nothing through a link at `.calavera`.
    if ((await entryKind(join(directory, ".calavera"))) === "link") {
      throw new Error(`${join(directory, ".calavera")} is a symbolic link.`);
    }
    if ((await entryKind(join(directory, TRANSACTION_PATH))) !== undefined) {
      return { mode: "unknown", directory, reason: "pending-transaction" };
    }
    const statePath = join(directory, STATE_PATH);
    if ((await entryKind(statePath)) !== undefined) {
      const state = normalizeState(await readJSON(statePath));
      if (state.managed !== undefined) {
        return { mode: state.managed ? "managed" : "not-managed", directory, reason: "recorded" };
      }
      if (stateShowsEarlierApply(state)) return { mode: "managed", directory, reason: "profile" };
      if (recordsInstalledTooling(state)) return { mode: "managed", directory, reason: "tooling" };
    }
    const lockPath = join(directory, LOCK_PATH);
    if ((await entryKind(lockPath)) !== undefined && (await lockHasEntry(lockPath))) {
      return { mode: "managed", directory, reason: "lock-entry" };
    }
    return { mode: "not-managed", directory, reason: "no-record" };
  } catch (cause) {
    return { mode: "unknown", directory, reason: "unreadable", cause };
  }
}

/**
 * The mode of the workspace that `directory` belongs to: managed when any of its folders is, otherwise
 * unknown when one of them, a file that lists them, or a folder that can hold them cannot be read.
 *
 * @param {string} [directory]
 * @param {{ createsManifest?: boolean }} [options] As in `findProjectFolders`.
 * @returns {Promise<ProjectMode>}
 */
export async function findProjectMode(directory = ".", options) {
  const start = await realpath(directory);
  const own = await folderMode(start);
  // No other folder can change this answer.
  if (own.mode === "managed") return own;

  const workspace = await findProjectFolders(start, options).catch((cause) => {
    // For example a `.git` that is a link into a folder that this process may not enter.
    if (cause.code !== "EACCES") throw cause;
    return { folders: [start], unreadable: [cause], unreadableFolders: [] };
  });
  const { folders, unreadable, unreadableFolders } = workspace;
  const others = await Promise.all(folders.filter((folder) => folder !== start).map(folderMode));
  const modes = [own, ...others];
  /** @type {ProjectMode[]} */
  const unread = [...unreadable, ...unreadableFolders].map((cause) => ({
    mode: "unknown",
    directory: start,
    reason: "unreadable",
    cause,
  }));
  return (
    modes.find(({ mode }) => mode === "managed") ??
    [...modes, ...unread].find(({ mode }) => mode === "unknown") ??
    own
  );
}
