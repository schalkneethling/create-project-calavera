// @ts-check
import { LOCK_PATH, PACKAGE_PATH, runningCommandNote, STATE_PATH } from "./artifact-lifecycle.js";
import { BASE_SKILL_PATH } from "./ai/artifacts.js";
import { unknownModeReason } from "./mode-stops.js";
import { calaveraCommand } from "./project-local-commands.js";

/**
 * @typedef {import("./project-phase.js").ProjectPhaseResult} ProjectPhaseResult
 * @typedef {"info" | "warn" | "error"} PhaseLineLevel
 * @typedef {{ level: PhaseLineLevel, message: string }} PhaseLine
 */

/**
 * The level of the phase line in each doctor (ADR-0020, Decision 4). `artifacts status` prints the
 * same line as a note, whatever the phase.
 *
 * @type {Record<import("./project-phase.js").ProjectPhase, PhaseLineLevel>}
 */
const DOCTOR_LEVELS = {
  "pending-transaction": "error",
  unmanaged: "error",
  bootstrapped: "warn",
  composed: "warn",
  applied: "info",
  drifted: "info",
  incomplete: "error",
};

const LIST = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * The line every artifact command's report starts with, which names the project's phase and what
 * resolves it (ADR-0020, Decision 4). Its level is the doctors' level, except in
 * `artifacts status`, where every phase line is a note. It names paths, IDs, and commands only.
 *
 * @param {ProjectPhaseResult} result
 * @param {object} options
 * @param {"artifacts status" | "artifacts doctor"} options.command
 * @param {unknown} options.recipe The parsed recipe, or undefined, for the runner commands name.
 * @param {string} options.config
 * @param {boolean} [options.readOnly] The read-only status tool, which never runs the formatter.
 * @param {boolean} [options.forDoctor] For `doctor`, which lists each drifted item under its own
 *   heading, so its drifted line does not point elsewhere (ADR-0020, Decision 4 and Amendment 2).
 * @returns {PhaseLine}
 */
export function phaseLine(
  result,
  { command, recipe, config, readOnly = false, forDoctor = false },
) {
  const level = command === "artifacts doctor" ? DOCTOR_LEVELS[result.phase] : "info";
  /** @param {...string} positionals */
  const run = (...positionals) => calaveraCommand(recipe, config, positionals);
  const elsewhere = "pass --config <path> when the recipe is saved elsewhere";
  /** @type {Record<import("./project-phase.js").ProjectPhase, () => string>} */
  const messages = {
    // The pending-transaction report gives its own line, with the files and the remedy.
    "pending-transaction": () => "An artifact operation stopped before its rollback ran.",
    unmanaged: () => unmanagedMessage(result, run, elsewhere),
    bootstrapped: () =>
      `The project is bootstrapped and has no recipe yet, so run ${run("init")}, or ${elsewhere}. If an eject stopped partway, run ${run("eject")} again.`,
    composed: () => `The recipe in ${config} is not applied yet, so run ${run("apply")}.`,
    applied: () => "The phase is applied.",
    drifted: () => `The phase is drifted.${forDoctor ? "" : driftedElsewhere(result)}`,
    incomplete: () => incompleteMessage(result, run, config),
  };
  const notChecked =
    readOnly && result.managedFiles.some(({ condition }) => condition.name === "not-checked")
      ? " This read-only report does not run the project's formatter, so run doctor for the condition of the managed files that need it."
      : "";
  // The state records `false` only while a run is not finished (ADR-0035, Decision 1).
  const isUnfinishedRun = result.mode?.mode === "not-managed" && result.mode.reason === "recorded";
  const message = isUnfinishedRun
    ? unfinishedRunMessage(result, run, calaveraCommand(recipe, config, ["apply"], ["--dry-run"]))
    : result.mode?.mode === "unknown" && result.phase !== "unmanaged"
      ? // Every command that the phase's own line names would stop.
        `The phase is ${result.phase}. ${unknownModeReason(result.mode, "run this command again")}`
      : messages[result.phase]();
  // #1425: a running command can change what this report has just read.
  const running = result.runningCommand
    ? ` ${runningCommandNote(result.runningCommand, "this report can describe a project that is still changing")}`
    : "";
  return { level, message: `${message}${notChecked}${running}` };
}

/**
 * The line of a folder without records, which is what a finished apply or `eject` leaves in a project
 * that Calavera does not manage (ADR-0035, Decision 4).
 *
 * @param {ProjectPhaseResult} result
 * @param {(...positionals: string[]) => string} run
 * @param {string} elsewhere
 */
function unmanagedMessage({ mode }, run, elsewhere) {
  const found = "No recipe, state, or lock exists here";
  if (mode?.mode === "unknown") {
    return `${found}. ${unknownModeReason(mode, "run this command again")}`;
  }
  if (mode?.mode === "managed") {
    return `${found}, but Calavera manages ${mode.directory} in the same workspace. Run this command there, or run ${run("init")} to add tooling to this folder.`;
  }
  return `${found}, so Calavera does not manage this project. That is expected after an apply or an eject. If the recipe is saved elsewhere, ${elsewhere.replace(/ when .*$/, "")}. Only --managed --new creates a project that Calavera manages.`;
}

/**
 * The line of a run in a project that Calavera does not manage which stopped before it removed the
 * records (ADR-0035, Decision 7).
 *
 * @param {ProjectPhaseResult} result
 * @param {(...positionals: string[]) => string} run
 * @param {string} dryRun
 */
function unfinishedRunMessage({ records }, run, dryRun) {
  const found =
    "Calavera does not manage this project, and an apply did not finish here, so some of Calavera's own files remain.";
  return records?.recipe
    ? `${found} Run ${dryRun} and then apply to finish it, or run ${run("eject")} to remove those files.`
    : `${found} Run ${run("eject")} to remove them.`;
}

/**
 * When no selected artifact drifted, what did: a managed file or a selected artifact's wiring,
 * which `doctor` reports (ADR-0020, Decision 4).
 *
 * @param {ProjectPhaseResult} result
 */
function driftedElsewhere(result) {
  const artifactDrifted = result.artifacts.some(
    ({ selected, condition }) =>
      selected === true &&
      ["missing", "unreadable", "edited", "unrecorded"].includes(condition.name),
  );
  if (artifactDrifted) return "";
  const files = result.managedFiles
    .filter(
      ({ recorded, condition }) =>
        recorded && ["missing", "unreadable", "edited"].includes(condition.name),
    )
    .map(({ path }) => path);
  const wiring = [
    ...new Set(
      result.wiringFindings.filter(({ selected }) => selected).map(({ artifact }) => artifact),
    ),
  ];
  const parts = [
    ...(files.length > 0
      ? [`the managed ${files.length === 1 ? "file" : "files"} ${LIST.format(files)}`]
      : []),
    ...(wiring.length > 0 ? [`the wiring of ${LIST.format(wiring)}`] : []),
  ];
  return parts.length === 0
    ? ""
    : ` No artifact changed: ${LIST.format(parts)} did, which doctor reports.`;
}

/**
 * The `incomplete` line, which names the records that remain and the ones that are missing, and
 * the remedies that fit (ADR-0020, Decision 4, owner decisions 9 and 18).
 *
 * @param {ProjectPhaseResult} result
 * @param {(...positionals: string[]) => string} run
 * @param {string} config
 */
function incompleteMessage(result, run, config) {
  const records = /** @type {NonNullable<ProjectPhaseResult["records"]>} */ (result.records);
  const remain = [
    ...(records.recipe ? [`the recipe ${config}`] : []),
    ...(records.state ? [STATE_PATH] : []),
    ...(records.lockEntries > 0 ? [LOCK_PATH] : []),
    ...(records.packagesPresent ? [PACKAGE_PATH] : []),
    ...(records.baseSkillPresent ? [BASE_SKILL_PATH] : []),
  ];
  const missing = [
    ...(records.recipe ? [] : [`the recipe ${config}`]),
    ...(records.state ? [] : [STATE_PATH]),
    ...(records.baseSkillRecorded && !records.baseSkillPresent ? [BASE_SKILL_PATH] : []),
  ];
  const remainText =
    remain.length > 0 ? `${LIST.format(remain)} ${remain.length === 1 ? "remains" : "remain"}` : "";
  const missingText =
    missing.length > 0
      ? `${LIST.format(missing)} ${missing.length === 1 ? "is" : "are"} missing`
      : "";
  const found = [remainText, missingText].filter(Boolean).join(", but ");
  return `Some of Calavera's records are gone: ${found}. If the recipe is saved elsewhere, pass --config <path>; otherwise restore the missing record from version control, or run ${run("eject")} to finish removing Calavera's footprint.`;
}

/**
 * The note both doctors print for an output of an artifact without a lock entry that already
 * exists without a state record (ADR-0020, Decision 3), as `message`, which names the artifact,
 * and `detail`, which does not, for a report that prints the note under the artifact's line. The
 * remedies keep the person's file and do not offer `--force`, which would replace it
 * (ADR-0031). A match with the cached package is still a note, because `apply` resolves
 * the current version online, and the dry run runs `apply`'s own check without writing. While the
 * mode is unknown that dry run stops too, so the note does not name it.
 *
 * @param {string} id
 * @param {import("./phase-unrecorded-files.js").UnrecordedFile} file
 * @param {{ recipe: unknown, config: string, isModeUnknown: boolean }} options
 * @returns {{ message: string, detail: string }}
 */
export function unrecordedFileNote(
  id,
  { path, comparedVersion, matches, notCompared },
  { recipe, config, isModeUnknown },
) {
  const dryRun = calaveraCommand(recipe, config, ["apply"], ["--dry-run"]);
  /** @param {string | undefined} name */
  const words = (name) => {
    const artifact = name ? `the ${name} package` : "the package";
    const keep = `To keep your file, rename or move it, deselect ${name ?? "the artifact"}, or move its contents into a file of your own.`;
    const check = isModeUnknown
      ? ""
      : ` Run ${dryRun} to see whether apply accepts it, without writing to the project.`;
    if (comparedVersion === null) {
      return `${path} already exists without a state record, and apply stops on it unless it matches ${artifact}. Calavera could not compare it offline, because ${notCompared}. ${keep}${check}`;
    }
    if (matches === null) {
      return `${path} already exists without a state record, and Calavera could not compare it with version ${comparedVersion} of ${artifact} in the artifact cache, because ${notCompared}. apply stops on it too, so make it a readable file, or ${keep.charAt(0).toLowerCase()}${keep.slice(1)}${check}`;
    }
    if (matches) {
      return `${path} already exists without a state record and matches version ${comparedVersion} of ${artifact} in the artifact cache. apply resolves the current version online and accepts the file only if that version matches too.${check}`;
    }
    return `${path} already exists without a state record and differs from version ${comparedVersion} of ${artifact} in the artifact cache, so apply stops on it unless the version it resolves online matches the file. ${keep}${check}`;
  };
  return { message: words(id), detail: words(undefined) };
}

/**
 * The `unrecordedFiles` of an artifact entry in a report's JSON: the phase function's comparison
 * with each note's words, without the artifact's ID, because the entry names it.
 *
 * @param {string} id
 * @param {import("./phase-unrecorded-files.js").UnrecordedFile[]} files
 * @param {{ recipe: unknown, config: string, isModeUnknown: boolean }} options
 */
export function unrecordedFileEntries(id, files, options) {
  return files.map((file) => ({
    ...file,
    reason: unrecordedFileNote(id, file, options).detail,
  }));
}
