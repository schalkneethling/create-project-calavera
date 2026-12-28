// @ts-check
// What a command says when it stops for the mode of the project (ADR-0035, Decisions 4 and 8), and how
// a result reports the mode.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import { legacyEntryWiringRefusal } from "./ai/recipe-items.js";
import { CONFIG_FILE, artifactCommand, calaveraCommand } from "./project-local-commands.js";
import { findProjectMode } from "./project-mode.js";
import { LOCK_PATH } from "./record-paths.js";

/** @typedef {import("./project-mode.js").ProjectMode} ProjectMode */

/**
 * What settles a lock that does not fit, in a project that Calavera does not manage. Only an apply that
 * did not finish leaves one there, beside the state that records the mode, so nothing is lost with it.
 */
export const LEFTOVER_LOCK_REMEDY = `An earlier apply that did not finish left ${LOCK_PATH}. Delete that file, then run the dry run and apply again, which look up each artifact anew.`;

/** @param {unknown} error */
const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/**
 * Why Calavera cannot tell whether it manages the project, and what settles it.
 *
 * @param {ProjectMode} mode One that is `unknown`.
 * @param {string} again What the person does once that is settled, such as "run apply again".
 */
export function unknownModeReason({ directory, reason, cause }, again) {
  return reason === "pending-transaction"
    ? `Calavera cannot tell whether it manages this project, because an artifact operation stopped partway in ${directory}. Run ${artifactCommand(undefined, CONFIG_FILE, ["status"])} in that folder, which rolls it back, and then ${again}.`
    : `Calavera cannot tell whether it manages this project, because it cannot read a file or folder that says so, starting from ${directory}: ${messageOf(cause).replace(/\.$/, "")}. Fix that, or restore the file from version control, and then ${again}. Do not delete a state or a lock file instead, because Calavera then takes the folder for one that it does not manage.`;
}

/**
 * The stop of a command in a project whose mode is unknown.
 *
 * @param {ProjectMode} mode
 * @param {{ stopped?: string, again: string }} words
 */
export function unknownModeError(
  mode,
  { stopped = "Calavera stopped before writing anything", again },
) {
  return new Error(`${stopped}. ${unknownModeReason(mode, again)}`, { cause: mode.cause });
}

/**
 * The stop of a command that works only in a project that Calavera manages.
 *
 * @param {string} command
 * @param {{ recipe: unknown, config: string }} options For the `apply` command that the stop names.
 */
export function notManagedError(command, { recipe, config }) {
  return new Error(
    `${command} works only in a project that Calavera manages, and Calavera does not manage this one, so it stopped before writing anything. To add tooling here, run ${calaveraCommand(recipe, config, ["apply"], ["--dry-run"])}, and then apply. No command brings an existing project under management; to start a new project that Calavera manages, run Calavera with --managed --new.`,
  );
}

/**
 * The mode as a result reports it: `managedBy` names the folder that decided it, when that is another
 * folder of the workspace.
 *
 * @param {ProjectMode} mode
 * @param {string} root The project folder, as a real, absolute path.
 * @returns {{ managed: boolean | null, managedBy?: string }}
 */
export function reportedMode({ mode, directory }, root) {
  if (mode === "unknown") return { managed: null };
  return {
    managed: mode === "managed",
    ...(mode === "managed" && directory !== root ? { managedBy: directory } : {}),
  };
}

/**
 * The refusal of legacy entries (#1125) with the remedy that works in this project: `artifacts migrate`
 * stops where Calavera does not manage the project (ADR-0035, Decision 4).
 *
 * @param {unknown} ai
 * @param {string} outcome
 */
export async function legacyEntryRefusalHere(ai, outcome) {
  const refusal = legacyEntryWiringRefusal(ai, outcome);
  if (refusal === undefined) return undefined;
  const { mode } = await findProjectMode(".", { createsManifest: true });
  return mode === "not-managed" ? refusal.byHand : refusal.migrate;
}

/**
 * The text of the recipe at `path`. The error for a missing `calavera.config.json` says what apply did
 * with it, because the project of a finished not-managed apply has none, and a person runs apply there
 * again without options. A recipe in another place is one that the person named, so a mistyped path is
 * more likely, and its error stays.
 *
 * @param {string} path
 */
export async function readRecipeText(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    const isMissing = /** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT";
    if (!isMissing || resolve(path) !== resolve(CONFIG_FILE)) throw error;
    throw new Error(
      `There is no recipe at ${path}. In a project that Calavera does not manage, apply removes the recipe when it is done, and the tooling stays. To add tooling, compose a recipe with ${calaveraCommand(undefined, CONFIG_FILE, ["init"])}, or pass --config with the path of one.`,
      { cause: error },
    );
  }
}

/**
 * A relative folder for a sentence. One such as `..` is quoted, so that a period or a comma after it
 * does not read as part of the path.
 *
 * @param {string} folder
 */
export function folderInSentence(folder) {
  return folder.endsWith(".") ? `"${folder}"` : folder;
}
