// @ts-check
// The human-readable summary of `apply --dry-run` and `apply` (#617): labeled groups separated by
// blank lines, as the bootstrap summary prints them (#601), and each fact once. The package
// manager and the Vite+ report sit under Project; each integration is one line, with the packages
// it installs in parentheses only where their names differ from the integration's (owner decision
// of 2026-11-14); each file is one line under Files, with the ignore lines apply writes into it;
// the scripts sit under Scripts; each artifact is one line with its version and destination, with
// its inputs and Vite+ hook blocks under it, and .claude/settings.json is one line after the
// artifacts, with every artifact's hook groups under it (#1145). The `--json` and MCP results
// keep their shape and text; where a note there repeats what the summary already names, the
// summary prints a shorter form of it.
import { relative } from "node:path";

import { summaryWiringWarning } from "./ai/artifact-wiring.js";
import {
  aiArtifactOutputPaths,
  leftOutFiltersSentence,
  resolveAiArtifacts,
  withoutBaseSkill,
} from "./ai/artifacts.js";
import {
  ARTIFACT_CACHE_BLOCK,
  ARTIFACT_CACHE_IGNORED,
  ARTIFACT_CACHE_POINTER,
  ARTIFACT_CACHE_REASON,
  rolledBackTransactionClause,
} from "./artifact-lifecycle.js";
import { ownItemLines } from "./eject-summary.js";
import { isUnfinished } from "./footprint-cleanup.js";
import { GITIGNORE_PATH } from "./ignore-lines.js";
import { resolveRecipeIntegrations } from "./recipe.js";
import { integrationDependencies } from "./stryker-options.js";
import { IGNORE_NAME, TRANSIENT_ROOT } from "./transient-folder.js";
import { hookGroupChangeLine, settingsLayoutLine } from "./hook-group-lines.js";
import { DETAIL, ITEM, info, pushGroup, tense, warn } from "./summary-lines.js";
import { temporaryFolderLeftoverLine } from "./utils/cleanup.js";
import { folderInSentence } from "./mode-stops.js";
import { OVERWRITE_FINDINGS, overwriteLines } from "./overwrites.js";
import { quoteScriptValue } from "./utils/text.js";
import { VARLOCK_POINTER, varlockSummaryPointer } from "./varlock.js";

/**
 * @typedef {import("./index.js").ApplyResult} ApplyResult
 * @typedef {import("./index.js").Change} Change
 * @typedef {import("./ai/artifact-wiring.js").WiringChange} WiringChange
 * @typedef {import("./ignore-lines.js").IgnoreChange} IgnoreChange
 * @typedef {import("./summary-lines.js").SummaryLine} SummaryLine
 */

/**
 * The start of the install note that names the exact command apply spawns: the running Node.js,
 * the project's vp bin, and the install arguments (ADR-0012, Decision 3).
 */
export const VP_RUNNER_NOTE_PREFIX =
  "Vite+ runs this with the package manager the project pins; apply runs it as: ";

// Inspection findings the Project group already states: the package manager line, and the
// ADR-0011 Vite+ report, which names the detection status, the signal, and any signal conflict.
const FINDINGS_IN_PROJECT_GROUP = new Set([
  "package-manager",
  "vite-plus-managed",
  "vite-plus-unmanaged",
  "vite-plus-signal-conflict",
  "vite-plus-detection-unknown",
]);

// Inspection findings a completed apply prints too (ADR-0025, Decisions 6 and 9), and the one that
// only the install can cause (ADR-0036, Decision 7).
const FINDINGS_IN_APPLY_SUMMARY = new Set([
  "project-owned-package-script",
  "mcp-server-pin-earlier",
  "mcp-server-config-unreadable",
  "unformatted-build-approval",
]);

/**
 * @typedef {object} ApplySummaryOptions
 * @property {boolean} [noInstall] The command ran with --no-install. A dry run still plans the
 * install command, so `--json` and MCP callers keep it, but the summary says apply will not run
 * it (#1022).
 */

/** The headline of an apply dry run that has changed no files, which `init --apply --dry-run` prints too. */
export const APPLY_DRY_RUN_HEADLINE = "Calavera apply dry run complete. No files were changed.";

/**
 * The headline of an apply dry run: what it wrote or deleted. The apply plan (ADR-0024, Decision 7,
 * and ADR-0031, Decision 5) is the only file it writes.
 *
 * @param {ApplyResult} result
 */
function dryRunHeadline(result) {
  const { planPath, removedPlanPath, overwrites, removals = [] } = result;
  const shown = (/** @type {string} */ path) => relative(process.cwd(), path);
  if (planPath !== undefined) {
    const uses = [
      ...(resolveAiArtifacts(installedRecipe(result)).length > 0
        ? ["install the artifact versions shown"]
        : []),
      ...(overwrites.length > 0 ? ["replace only the items under Overwrites"] : []),
      ...(removals.length > 0 ? ["remove only the items under Cleanup"] : []),
    ].join(" and to ");
    return `Calavera apply dry run complete. Calavera wrote only ${shown(planPath)}, which the next apply uses to ${uses}, and ${TRANSIENT_ROOT}/${IGNORE_NAME}, which keeps that folder out of Git.`;
  }
  return removedPlanPath === undefined
    ? APPLY_DRY_RUN_HEADLINE
    : `Calavera apply dry run complete. Calavera deleted ${shown(removedPlanPath)}, the plan an earlier dry run wrote, and changed no other file.`;
}

/**
 * The recipe with the artifacts that apply installed. The result holds the whole recipe, because that
 * is what the person passes to the next apply.
 *
 * @param {ApplyResult} result
 */
const installedRecipe = ({ recipe, managed }) =>
  managed === false ? withoutBaseSkill(recipe) : recipe;

/**
 * The headline of a completed apply. An unfinished cleanup is not a failed install (ADR-0035,
 * Decision 5), so it says both.
 *
 * @param {ApplyResult} result
 * @returns {SummaryLine}
 */
export function completedHeadline({ removals = [] }) {
  return isUnfinished(removals)
    ? warn(
        "Calavera applied the recipe, and the tooling is in place, but the cleanup is not finished. What stayed is under Cleanup, with the reason.",
      )
    : { level: "success", text: "Calavera apply complete." };
}

/**
 * The lines `apply --dry-run` and `apply` print for `result`, in order. The caller prints a line
 * with the logger method its level names.
 *
 * @param {ApplyResult} result
 * @param {ApplySummaryOptions} [options]
 * @returns {SummaryLine[]}
 */
export function applySummaryLines(result, options = {}) {
  return [
    result.dryRun ? info(dryRunHeadline(result)) : completedHeadline(result),
    ...applySummaryBody(result, options),
  ];
}

/**
 * The lines after the headline, so a command that runs the apply dry run as one of its steps, such
 * as `init --apply` (#1022), can say in its own headline what it has already written.
 *
 * @param {ApplyResult} result
 * @param {ApplySummaryOptions} [options]
 * @returns {SummaryLine[]}
 */
export function applySummaryBody(result, { noInstall = false } = {}) {
  const { dryRun } = result;
  /** @type {SummaryLine[]} */
  const lines = [];

  // #612: a rollback of an interrupted artifact transaction changed files before apply planned.
  if (result.rolledBackTransaction) {
    lines.push(
      warn(`Calavera first ${rolledBackTransactionClause(result.rolledBackTransaction)}.`),
    );
  }

  if (
    dryRun &&
    result.changes.length > 0 &&
    result.changes.every(({ type }) => type === "unchanged") &&
    result.autoInstalledArtifacts.length === 0 &&
    result.packageCopies.length === 0 &&
    (result.removals ?? []).length === 0
  ) {
    lines.push(info("Nothing to change: the project already matches this recipe."));
  }

  // A completed apply has nothing left to say about the project itself: the dry run showed it.
  // The exceptions are a script apply kept as the person's, which ADR-0025, Decision 6 names
  // once in the dry run and once in the summary, with the dry run that shows its replacement, and an MCP
  // configuration pinned to an earlier release, which would undo that (Decision 9).
  pushGroup(lines, "Project", dryRun ? projectLines(result) : completedApplyFindingLines(result));
  pushGroup(lines, "Overwrites", overwriteLines(result.overwrites, !dryRun));
  pushGroup(lines, "Integrations", integrationLines(result, noInstall));
  const files = fileLines(result);
  pushGroup(lines, "Files", files.lines);
  pushGroup(lines, "Scripts", scriptLines(result));
  pushGroup(lines, "Artifacts", artifactLines(result));
  pushGroup(lines, "Cleanup", cleanupLines(result));
  pushGroup(lines, "Notes", [
    ...result.pointers.map((pointer) => info(`${ITEM}${summaryPointer(pointer, files.listed)}`)),
    ...result.inputWarnings.map((warning) => warn(`${ITEM}${warning}`)),
    // ADR-0024, Decision 7: the plan apply deleted, which is not one of the recipe's changes.
    // A dry run's headline names the plan it deleted.
    ...[result.consumedPlanPath, dryRun ? undefined : result.removedPlanPath]
      .filter((path) => path !== undefined)
      .map((path) =>
        info(
          `${ITEM}Removed ${relative(process.cwd(), path)}, the plan ${result.consumedPlanPath === undefined ? "an earlier" : "the"} dry run wrote.`,
        ),
      ),
    // #1033: a temporary folder the command could not remove; it finished all the same.
    ...result.temporaryFolderLeftovers.map((leftover) =>
      warn(`${ITEM}${temporaryFolderLeftoverLine(leftover)}`),
    ),
  ]);
  pushGroup(lines, "Next", laterInstallLines(result));

  return lines;
}

/**
 * The command for the packages that a run with `--no-install` left out. A summary ends with it,
 * because after the cleanup nothing in the project names the packages (ADR-0035, Decision 5).
 *
 * @param {ApplyResult} result
 * @returns {SummaryLine[]}
 */
export function laterInstallLines({ managed, laterInstallCommand }) {
  if (managed !== false || laterInstallCommand === undefined) return [];
  return [info(`${ITEM}Install the development dependencies with: ${laterInstallCommand}`)];
}

/**
 * Calavera's own files that a run in a project it does not manage removes at its end (ADR-0035).
 *
 * @param {ApplyResult} result
 * @returns {SummaryLine[]}
 */
export function cleanupLines({ dryRun, managed, removals = [], footprintNotes = [] }) {
  if (managed !== false) return [];
  // A cleanup that kept everything can have found that Calavera manages the project by now.
  const keptAll =
    !dryRun && removals.length > 0 && removals.every(({ outcome }) => outcome !== "removed");
  return [
    keptAll
      ? warn(`${ITEM}apply kept its own files, for the reasons below.`)
      : info(
          `${ITEM}Calavera does not manage this project, so apply ${tense(dryRun, "removes its own files at its end, those it writes in this run included", "removed its own files")}.`,
        ),
    ...removalLines(removals),
    ...footprintNotes.map(({ path, reason }) => info(`${ITEM}Left for you: ${path}. ${reason}`)),
  ];
}

/**
 * One entry for each removal: the item as `eject` shows it before the person approves it, and once the
 * run is done its path, with the reason when it stayed.
 *
 * @param {NonNullable<ApplyResult["removals"]>} removals
 * @returns {SummaryLine[]}
 */
export function removalLines(removals) {
  const removed = removals.filter(({ outcome }) => outcome === "removed");
  const isEdit = (/** @type {(typeof removals)[number]} */ item) =>
    "action" in item && item.action === "edit";
  const whole = removed.filter((item) => !isEdit(item)).map(({ path }) => path);
  const edited = removed.filter(isEdit).map(({ path }) => path);
  return [
    ...removals.flatMap((item) => {
      if (item.outcome === "removed") return [];
      if ("action" in item && item.outcome === "planned") return ownItemLines(item, [], "apply");
      const stays = item.outcome === "failed" ? "Could not remove" : "Kept";
      return [warn(`${ITEM}${stays} ${item.path}: ${item.reason}`)];
    }),
    ...(whole.length > 0 ? [info(`${ITEM}Removed ${whole.join(", ")}`)] : []),
    ...(edited.length > 0
      ? [info(`${ITEM}Removed only Calavera's text from ${edited.join(", ")}`)]
      : []),
  ];
}

/**
 * ADR-0035, Decision 2: one managed folder decides for the whole workspace, so the line names it.
 *
 * @param {string | undefined} managedBy
 */
function managedLine(managedBy) {
  if (managedBy === undefined) return "Calavera manages this project.";
  return `Calavera manages this project, because it manages ${folderInSentence(relative(process.cwd(), managedBy))}, and one workspace has one mode.`;
}

/** @param {ApplyResult} result @returns {SummaryLine[]} */
function projectLines(result) {
  return [
    info(`${ITEM}Package manager: ${result.packageManager}`),
    // For a project that Calavera does not manage, the Cleanup group says so.
    ...(result.managed === false ? [] : [info(`${ITEM}${managedLine(result.managedBy)}`)]),
    ...result.vitePlus.lines.map((line) => info(`${ITEM}${line}`)),
    ...findingLines(
      result.projectInspection.findings.filter(
        ({ kind }) =>
          (!FINDINGS_IN_PROJECT_GROUP.has(kind) && !OVERWRITE_FINDINGS.has(kind)) ||
          // A package manager given to apply that differs from the detected one stays visible.
          (kind === "package-manager" &&
            result.projectInspection.packageManager !== result.packageManager),
      ),
    ),
  ];
}

/**
 * The inspection findings a completed apply prints, although the dry run already showed them: the
 * line that names each script apply kept as the person's, with the dry run that shows its replacement
 * (ADR-0025, Decision 6), and the warning that the MCP configuration pins an earlier release
 * (Decision 9), or that one cannot be read. The apply summary and `init --apply` both print them.
 *
 * @param {ApplyResult} result
 * @returns {SummaryLine[]}
 */
export function completedApplyFindingLines(result) {
  return findingLines(
    result.projectInspection.findings.filter(({ kind }) => FINDINGS_IN_APPLY_SUMMARY.has(kind)),
  );
}

/**
 * @param {ApplyResult["projectInspection"]["findings"]} findings
 * @returns {SummaryLine[]}
 */
function findingLines(findings) {
  return findings.map(({ severity, message }) => info(`${ITEM}Inspection ${severity}: ${message}`));
}

/**
 * One line per integration, with the packages it installs in parentheses where their names differ
 * from the integration's, then its inputs, then how the packages are installed. A package two
 * integrations install is named under the first.
 *
 * @param {ApplyResult} result
 * @param {boolean} noInstall
 * @returns {SummaryLine[]}
 */
function integrationLines(result, noInstall) {
  /** @type {Set<string>} */
  const named = new Set();
  /** @type {SummaryLine[]} */
  const lines = [];

  for (const integration of resolveRecipeIntegrations(result.recipe)) {
    const installs = integrationDependencies(integration, result.recipe.integrationOptions);
    const others = installs.filter((name) => name !== integration.id && !named.has(name));
    for (const name of installs) named.add(name);
    const prefix = installs.includes(integration.id) ? "also " : "";
    lines.push(
      info(
        `${ITEM}${integration.id}${others.length > 0 ? ` (${prefix}${others.join(", ")})` : ""}`,
      ),
    );

    for (const { name, ...input } of result.integrationInputs.filter(
      ({ integration: id }) => id === integration.id,
    )) {
      lines.push(info(`${DETAIL}${name} = ${formatInputValue(input)}`));
    }
  }

  if (result.dependencies.length > 0) {
    if (result.installCommand === null) {
      lines.push(info(`${ITEM}Not installed, because apply ran with --no-install.`));
      // In a project Calavera does not manage, this is the last line of the summary.
      if (result.laterInstallCommand !== undefined && result.managed !== false) {
        lines.push(info(`${ITEM}Install them later with: ${result.laterInstallCommand}`));
      }
    } else if (noInstall) {
      // Only a dry run plans the command under --no-install. The install notes say how apply
      // runs it, which it will not do, so they are left out, as apply itself leaves them out.
      lines.push(
        info(`${ITEM}Not installed, because apply runs with --no-install.`),
        info(`${ITEM}Install them later with: ${result.installCommand}`),
      );
    } else if (result.dryRun) {
      lines.push(info(`${ITEM}Install command: ${result.installCommand}`));
      lines.push(
        ...result.installNotes.map((note) => info(`${ITEM}${summaryInstallNote(note, result)}`)),
      );
    } else {
      lines.push(info(`${ITEM}Installed with: ${result.installCommand}`));
    }
  }

  return lines;
}

/**
 * Each file apply writes, merges, or leaves unchanged, with the ignore lines it writes into it.
 * The package.json scripts sit under Scripts, and the artifacts' outputs and wiring files under
 * Artifacts, so neither is listed here. `listed` holds the path of each file named, so a note can
 * point to Files instead of naming the file again (#1023).
 *
 * @param {ApplyResult} result
 */
function fileLines(result) {
  const { dryRun, managed } = result;
  /** @type {Set<string>} */
  const listed = new Set();
  const wiringPaths = new Set(result.wiringChanges.map(({ path }) => path));
  /** @type {Map<string, IgnoreChange[]>} */
  const ignoreChangesByPath = new Map();
  for (const change of result.ignoreChanges) {
    ignoreChangesByPath.set(change.path, [...(ignoreChangesByPath.get(change.path) ?? []), change]);
  }
  /** @type {SummaryLine[]} */
  const lines = [];
  const detail = (/** @type {string} */ text) => info(`${DETAIL}${text}`);

  for (const change of result.changes) {
    if (change.category === "ai" || wiringPaths.has(change.path)) continue;
    const line = fileChangeLine(change, dryRun, managed !== false);
    if (line === undefined) continue;
    lines.push(info(`${ITEM}${line}`));
    listed.add(change.path);
    // #1085: apply formats a package.json Calavera wrote, which can reorder its keys. The detail
    // says "it", so the file is named once.
    if (change.formatting !== undefined) {
      lines.push(info(`${DETAIL}${change.formatting}`));
    }
    // #1408: the .coderabbit.yaml filters apply leaves out, because the project removed them.
    if (change.leftOutFilters !== undefined) {
      lines.push(info(`${DETAIL}${leftOutFiltersSentence(change.leftOutFilters, dryRun)}`));
    }
    for (const ignoreChange of ignoreChangesByPath.get(change.path) ?? []) {
      lines.push(...ignoreChangeLines(ignoreChange, dryRun).map(detail));
    }
    ignoreChangesByPath.delete(change.path);
  }

  // #1034: each entry of .calavera/.staging/, which apply removes when it is an old copy of a
  // locked package and keeps otherwise.
  for (const { path, action, reason } of result.stagingLeftovers) {
    lines.push(
      action === "remove"
        ? info(`${ITEM}${tense(dryRun, "Would remove", "Removed")} ${path}: ${reason}`)
        : warn(`${ITEM}${tense(dryRun, "Would keep", "Kept")} ${path}: ${reason}`),
    );
  }

  // An ignore file apply plans lines for without a change of its own, such as an unchanged
  // .gitignore that Varlock owns, is still named once, with its lines under it.
  for (const [path, changes] of ignoreChangesByPath) {
    lines.push(info(`${ITEM}${path}`));
    listed.add(path);
    for (const ignoreChange of changes) {
      lines.push(...ignoreChangeLines(ignoreChange, dryRun).map(detail));
    }
  }

  return { lines, listed };
}

/**
 * @param {Change} change
 * @param {boolean} dryRun
 * @param {boolean} managed Calavera owns no file in a project that it does not manage.
 * @returns {string | undefined}
 */
function fileChangeLine(change, dryRun, managed) {
  const { path } = change;
  if (change.type === "unchanged") return `Unchanged ${path}`;
  // #1566: `apply --tool` adds integrations to the recipe.
  if (change.addedIntegrations !== undefined) {
    const noun = change.addedIntegrations.length === 1 ? "integration" : "integrations";
    return `${tense(dryRun, "Would add", "Added")} ${noun} ${change.addedIntegrations.join(", ")} to ${path}`;
  }
  if (change.type === "update") return `${tense(dryRun, "Would update", "Updated")} ${path}`;
  // #1599: a plan file an earlier release wrote.
  if (change.type === "delete") {
    return `${tense(dryRun, "Would remove", "Removed")} ${path}: ${change.reason}`;
  }
  if (change.type !== "write") return undefined;
  if (change.ownership === "calavera" && managed) {
    return dryRun ? `Would write and own ${path}` : `Wrote ${path}, which Calavera owns`;
  }
  if (change.action === "scaffold")
    return `${tense(dryRun, "Would scaffold", "Scaffolded")} ${path}`;
  if (change.action === "merge") return `${tense(dryRun, "Would merge", "Merged")} ${path}`;
  // #603: a recipe from outside the project is copied in as calavera.config.json.
  if (change.from !== undefined) {
    return `${tense(dryRun, "Would copy", "Copied")} ${change.from} to ${path}`;
  }
  return `${tense(dryRun, "Would write", "Wrote")} ${path}`;
}

/** @param {string[]} values */
const quoted = (values) => values.map(quoteScriptValue).join(", ");

/**
 * One integration's part of an ignore file. Apply prints it under the file's own line, so the path
 * is not named again. A summary without that file line, such as the `artifacts` dry run, passes
 * `namePath` so the line names the file itself, in the same words otherwise (#1135).
 *
 * @param {IgnoreChange} change
 * @param {boolean} dryRun
 * @param {{ namePath?: boolean }} [options]
 */
function ignoreChangeLine(
  { path, integration, type, lines, previousLines, removedLines, skippedLines },
  dryRun,
  { namePath = false } = {},
) {
  const inPath = (/** @type {string} */ preposition) => (namePath ? ` ${preposition} ${path}` : "");
  if (removedLines !== undefined) {
    if (integration === undefined) {
      return `${tense(dryRun, "Would remove", "Removed")} lines no selected integration declares${inPath("from")}: ${quoted(removedLines)}`;
    }
    // The file holds every line of the block elsewhere, as the lines below this one say.
    if (skippedLines !== undefined) {
      const block = `${tense(dryRun, "Would remove", "Removed")} the ${removedLines.length === 0 ? "empty " : ""}${integration} block${inPath("from")}`;
      return removedLines.length === 0 ? block : `${block}: ${quoted(removedLines)}`;
    }
    const because =
      integration === ARTIFACT_CACHE_BLOCK
        ? "the recipe selects no artifacts and .calavera/cache/ does not exist"
        : `${integration} no longer adds lines to it`;
    return `${tense(dryRun, "Would remove", "Removed")} the ${integration} block${inPath("from")}, because ${because}: ${quoted(removedLines)}`;
  }
  const what = path === GITIGNORE_PATH ? `the ${integration} block` : `the ${integration} lines`;
  if (type === "unchanged") {
    return `${namePath ? `${path} already holds` : "Already holds"} ${what}: ${quoted(lines ?? [])}`;
  }
  if (previousLines !== undefined) {
    return `${tense(dryRun, "Would replace", "Replaced")} ${what}${inPath("in")}: ${quoted(previousLines)} with ${quoted(lines ?? [])}`;
  }
  return `${tense(dryRun, "Would add", "Added")} ${what}${inPath("to")}: ${quoted(lines ?? [])}`;
}

/**
 * The lines that say what happens to one owner's part of an ignore file, and which of its lines the
 * file already holds outside Calavera's blocks (ADR-0033, Decision 6). A line that a later one
 * negates gets a line of its own, because Git then does not ignore that path. Takes what
 * `ignoreChangeLine` takes.
 *
 * @param {IgnoreChange} change
 * @param {boolean} dryRun
 * @param {{ namePath?: boolean }} [options]
 * @returns {string[]}
 */
export function ignoreChangeLines(change, dryRun, { namePath = false } = {}) {
  const { path, integration, type, lines = [], skippedLines = [] } = change;
  // With every line skipped and no block to drop, the skipped lines say all there is to say.
  const own =
    type === "unchanged" && lines.length === 0 && skippedLines.length > 0
      ? []
      : [ignoreChangeLine(change, dryRun, { namePath })];
  const there = `${namePath ? `Already in ${path}` : "Already there"}, so ${lines.length === 0 ? `it needs no ${integration} block` : `the ${integration} block leaves it out`}`;
  const plain = skippedLines.filter(({ negatedBy }) => negatedBy === undefined);
  return [
    ...own,
    ...(plain.length > 0 ? [`${there}: ${quoted(plain.map(({ line }) => line))}`] : []),
    ...skippedLines.flatMap(({ line, negatedBy }) =>
      negatedBy === undefined
        ? []
        : [
            `${there}, but the later line ${quoteScriptValue(negatedBy)} negates it: ${quoted([line])}`,
          ],
    ),
  ];
}

/**
 * The package.json scripts apply adds, changes, renames, removes, or leaves out, with the value
 * each gets, so the approval boundary shows the command.
 *
 * @param {ApplyResult} result
 * @returns {SummaryLine[]}
 */
function scriptLines(result) {
  const { dryRun } = result;
  const change = result.changes.find(({ scripts }) => scripts !== undefined);
  if (change === undefined) return [];
  /** @type {string[]} */
  const lines = [];

  for (const { script, value, previous, renamedFrom } of result.scriptChanges) {
    if (renamedFrom !== undefined) {
      lines.push(
        `${tense(dryRun, "Would rename", "Renamed")} script ${renamedFrom} to ${script}: ${quoteScriptValue(value)}`,
      );
    } else if (previous === undefined) {
      lines.push(
        `${tense(dryRun, "Would add", "Added")} script ${script}: ${quoteScriptValue(value)}`,
      );
    } else {
      lines.push(
        `${tense(dryRun, "Would change", "Changed")} script ${script} from ${quoteScriptValue(previous)} to ${quoteScriptValue(value)}`,
      );
    }
  }

  const changedScripts = new Set(result.scriptChanges.map(({ script }) => script));
  const unchangedScripts = (change.scripts ?? []).filter((script) => !changedScripts.has(script));
  if (unchangedScripts.length > 0) {
    lines.push(`Scripts already set: ${unchangedScripts.join(", ")}`);
  }

  if (change.removedDefaultTestScript) {
    lines.push(
      `${tense(dryRun, "Would remove", "Removed")} the default npm test placeholder script`,
    );
  }

  if (change.removedQualityScript !== undefined) {
    lines.push(
      `${tense(dryRun, "Would remove", "Removed")} script quality: ${quoteScriptValue(change.removedQualityScript)}`,
    );
  }

  for (const { script, reason } of change.omittedScripts ?? []) {
    lines.push(`${tense(dryRun, "Would omit", "Omitted")} script ${script}: ${reason}`);
  }

  for (const { step, reason } of change.omittedQualitySteps ?? []) {
    lines.push(`${tense(dryRun, "Would omit", "Omitted")} ${step} from script quality: ${reason}`);
  }

  return lines.map((line) => info(`${ITEM}${line}`));
}

/**
 * One line per artifact with anything to report: the version apply locks and the destination it
 * writes, or that the files already in the project match, with or without a lock (#749, #956).
 * Its inputs and Vite+ hook blocks sit under it. An artifact the recipe no longer selects is named
 * for the wiring apply removes. The settings file follows the artifacts, once, with each artifact's
 * hook groups under it (#1145).
 *
 * @param {ApplyResult} result
 * @returns {SummaryLine[]}
 */
function artifactLines(result) {
  const { dryRun } = result;
  const aiPaths = (/** @type {string} */ changeType) =>
    new Set(
      result.changes
        .filter(({ category, type }) => category === "ai" && type === changeType)
        .map(({ path }) => path),
    );
  const writtenPaths = aiPaths("write");
  const unchangedPaths = aiPaths("unchanged");
  /** @type {SummaryLine[]} */
  const lines = [];
  /** @type {Set<string>} */
  const named = new Set();
  // The settings file is one line after the artifacts, with every artifact's groups under it, so
  // an artifact's own lines hold only its Vite+ hook blocks (#1145).
  const viteHookLines = (/** @type {WiringChange[]} */ changes) =>
    changes
      .filter(({ kind }) => kind === "vite-hook")
      .flatMap((change) => hookBlockLines(change, dryRun));

  // An artifact's catalog ID names it in the lock entries, inputs, and wiring, also for an item the
  // recipe selects by its legacy type and src (#1119).
  for (const artifact of resolveAiArtifacts(installedRecipe(result))) {
    const { id } = artifact;
    named.add(id);
    const outputs = aiArtifactOutputPaths(artifact);
    const written = outputs.filter((path) => writtenPaths.has(path));
    const unchanged = outputs.filter((path) => unchangedPaths.has(path));
    const locked = result.autoInstalledArtifacts.find((entry) => entry.id === id);
    const inputs = result.artifactInputs.filter(({ artifact: owner }) => owner === id);
    const wiring = result.wiringChanges.filter(({ artifact: owner }) => owner === id);
    const headline = artifactHeadline(id, locked, written, unchanged, dryRun);
    if (headline === undefined && inputs.length === 0 && wiring.length === 0) continue;

    lines.push(info(`${ITEM}${headline ?? id}`));
    // The headline names a single output; several sit under it, and an output that already
    // matches beside one apply writes is named as unchanged.
    const listed = written.length > 0 ? written : unchanged;
    if (listed.length > 1) {
      lines.push(...listed.map((path) => info(`${DETAIL}${path}`)));
    }
    if (written.length > 0) {
      lines.push(...unchanged.map((path) => info(`${DETAIL}Unchanged ${path}`)));
    }
    // ADR-0029, Decision 6: the package copy the install writes, and the payload hash it replaces
    // when the lock held the same version with another hash.
    for (const copy of result.packageCopies) {
      if (copy.id !== id || copy.reason !== "install") continue;
      lines.push(
        info(`${DETAIL}${tense(dryRun, "Would write", "Wrote")} its package copy ${copy.path}`),
      );
      const recorded = payloadHashLine(copy, dryRun);
      if (recorded) lines.push(recorded);
    }
    for (const { name, ...input } of inputs) {
      lines.push(info(`${DETAIL}${name} = ${formatInputValue(input)}`));
    }
    lines.push(...viteHookLines(wiring));
  }

  const deselected = [
    ...new Set(result.wiringChanges.map(({ artifact }) => artifact).filter((id) => !named.has(id))),
  ];
  for (const id of deselected) {
    lines.push(info(`${ITEM}${id}, which the recipe no longer selects`));
    lines.push(...viteHookLines(result.wiringChanges.filter(({ artifact }) => artifact === id)));
  }
  lines.push(...settingsFileLines(result.wiringChanges, dryRun));

  return [
    ...(lines.length > 0
      ? [
          ...result.artifactRegistries.map((registry) =>
            info(`${ITEM}Registry: ${formatArtifactRegistry(registry)}`),
          ),
          ...lines,
        ]
      : []),
    ...packageCopyLines(result),
    ...result.artifactWarnings.map((warning) => warn(`${ITEM}${warning}`)),
    ...result.wiringWarnings.map((warning) =>
      warn(`${ITEM}${summaryWiringWarning(warning, result.recipe)}`),
    ),
  ];
}

/**
 * The artifact package copies apply restores or rewrites, and each payload hash it records in the
 * lock with the one that hash replaces, so the approval boundary shows every copy and every lock
 * change (ADR-0029, Decisions 4 and 6). A copy an install writes is named under its artifact.
 * Then each file of a written copy that `vp check` may report, because Calavera keeps it
 * byte-exact (Decision 1). The text names the first 12 characters of each hash; the result holds
 * them whole.
 *
 * @param {ApplyResult} result
 * @returns {SummaryLine[]}
 */
function packageCopyLines({ dryRun, packageCopies, uncheckedPackageFiles }) {
  /** @type {SummaryLine[]} */
  const lines = [];
  for (const copy of packageCopies) {
    if (copy.reason === "rebuild") {
      lines.push(
        info(
          `${ITEM}${tense(dryRun, "Would restore", "Restored")} ${copy.path} from the artifact cache`,
        ),
      );
    } else if (copy.reason === "reformat") {
      lines.push(
        info(
          `${ITEM}${tense(dryRun, "Would rewrite", "Rewrote")} ${copy.path} in the shape vp fmt gives it`,
        ),
      );
    } else {
      continue;
    }
    const recorded = payloadHashLine(copy, dryRun);
    if (recorded) lines.push(recorded);
  }
  for (const path of uncheckedPackageFiles) {
    lines.push(
      warn(
        `${ITEM}vp check may report ${path}: Calavera keeps it byte-exact, because it cannot check what vp fmt prints for its type.`,
      ),
    );
  }
  return lines;
}

/**
 * The detail line for the payload hash apply records for `copy` in the lock, with the hash it
 * replaces, or none when the lock keeps its hash. It names the first 12 characters of each hash.
 *
 * @param {ApplyResult["packageCopies"][number]} copy
 * @param {boolean} dryRun
 * @returns {SummaryLine | undefined}
 */
function payloadHashLine(copy, dryRun) {
  if (copy.previousPayloadHash === undefined) return undefined;
  return info(
    `${DETAIL}${tense(dryRun, "Would record", "Recorded")} payload hash ${copy.payloadHash.slice(0, 12)} for ${copy.id} in .calavera/artifacts.lock.json, in place of ${copy.previousPayloadHash.slice(0, 12)}`,
  );
}

/**
 * A pointer without the files the summary names once, under Files: the cache pointer without the
 * ignore file that holds the block, and the Varlock note without the schema and the ignore file
 * where Files lists them (#1023).
 *
 * @param {string} pointer
 * @param {ReadonlySet<string>} listed The paths the summary names under Files.
 */
function summaryPointer(pointer, listed) {
  if (pointer === ARTIFACT_CACHE_POINTER)
    return `${ARTIFACT_CACHE_IGNORED}, ${ARTIFACT_CACHE_REASON}`;
  if (pointer === VARLOCK_POINTER) return varlockSummaryPointer(listed);
  return pointer;
}

/**
 * The runner note without the install arguments, which the Install command line just above
 * names; the note in `installNotes` keeps the exact command (ADR-0012).
 *
 * @param {string} note
 * @param {ApplyResult} result
 */
function summaryInstallNote(note, result) {
  const command = result.installCommand ?? "";
  if (!note.startsWith(VP_RUNNER_NOTE_PREFIX) || !command.startsWith("vp ")) return note;
  const argumentsText = ` ${command.slice("vp ".length)}`;
  if (!note.endsWith(argumentsText)) return note;
  const runner = note.slice(VP_RUNNER_NOTE_PREFIX.length, note.length - argumentsText.length);
  return `Vite+ runs this with the package manager the project pins; apply runs it with: ${runner}`;
}

/**
 * @param {string} id
 * @param {import("./index.js").AutoInstalledArtifact | undefined} locked The entry apply locks, for an artifact without a lock entry; its `filesAlreadyMatch` decides the headline, so the summary and the JSON result agree (#1021).
 * @param {string[]} written The outputs apply writes.
 * @param {string[]} unchanged The outputs that already match (#956).
 * @param {boolean} dryRun
 * @returns {string | undefined}
 */
function artifactHeadline(id, locked, written, unchanged, dryRun) {
  const destination = written.length === 1 ? ` ${written[0]}` : ":";
  if (locked !== undefined) {
    const lock = `${tense(dryRun, "Would lock", "Locked")} ${id} ${locked.version}`;
    if (locked.filesAlreadyMatch) {
      const matching =
        unchanged.length === 0 ? "" : unchanged.length === 1 ? `: ${unchanged[0]}` : ":";
      return `${lock}; ${tense(dryRun, "its files in the project already match", "its files in the project already matched")}${matching}`;
    }
    return `${lock} and ${tense(dryRun, "write", "wrote")}${destination}`;
  }
  if (written.length === 0) {
    if (unchanged.length === 0) return undefined;
    return unchanged.length === 1 ? `Unchanged ${id} at ${unchanged[0]}` : `Unchanged ${id}:`;
  }
  return written.length === 1
    ? `${tense(dryRun, "Would write", "Wrote")} ${id} to ${written[0]}`
    : `${tense(dryRun, "Would write", "Wrote")} ${id}:`;
}

/**
 * The lines for one artifact's block in a Vite+ hook, under the artifact's own line, so the
 * artifact is not named again; the approval covers the exact text.
 *
 * @param {WiringChange} change
 * @param {boolean} dryRun
 * @returns {SummaryLine[]}
 */
function hookBlockLines({ path, type, block, removedBlock, skippedLines, deselected }, dryRun) {
  const detail = (/** @type {string} */ text) => info(`${DETAIL}${text}`);
  // ADR-0033, Decision 6: the script holds the line as the person's own, so a recorded block goes.
  if (skippedLines !== undefined) {
    const removed = tense(dryRun, "Would remove", "Removed");
    const dropped =
      removedBlock === undefined
        ? []
        : removedBlock === ""
          ? [detail(`${removed} its empty block from ${path}`)]
          : [detail(`${removed} its block from ${path}: ${quoteScriptValue(removedBlock)}`)];
    return [
      ...dropped,
      detail(
        `${path} already holds its line outside a Calavera block, so it needs no block: ${quoted(skippedLines.map(({ line }) => line))}`,
      ),
    ];
  }
  if (removedBlock !== undefined) {
    const because = deselected
      ? "because the recipe no longer selects it"
      : "because it no longer wires that hook";
    return [
      detail(
        `${tense(dryRun, "Would remove", "Removed")} its block from ${path}, ${because}: ${quoteScriptValue(removedBlock)}`,
      ),
    ];
  }
  if (type === "unchanged") {
    return [detail(`${path} already holds its block: ${quoteScriptValue(block)}`)];
  }
  const action =
    type === "write"
      ? tense(dryRun, "Would write", "Wrote")
      : tense(dryRun, "Would update", "Updated");
  return [detail(`${action} its block in ${path}: ${quoteScriptValue(block)}`)];
}

/**
 * Each settings file the artifacts change once, with every artifact's hook groups under its line
 * and each group line naming its artifact, as the clean summary prints a wiring file (owner
 * decision on #1145). The groups follow the artifacts' order above. The file is written when the
 * first artifact writes it, even though each later artifact plans against that new text and so
 * reports an update. Rewriting the file once can only change its layout once, so the layout note
 * is printed once, after the groups.
 *
 * @param {WiringChange[]} wiringChanges
 * @param {boolean} dryRun
 * @returns {SummaryLine[]}
 */
function settingsFileLines(wiringChanges, dryRun) {
  const changes = wiringChanges.filter(({ kind }) => kind === "claude-settings");
  const paths = [...new Set(changes.map(({ path }) => path))];
  return paths.flatMap((path) => {
    const own = changes.filter((change) => change.path === path);
    const types = new Set(own.map(({ type }) => type));
    const file = types.has("write")
      ? `${tense(dryRun, "Would write", "Wrote")} ${path}`
      : types.has("update")
        ? `${tense(dryRun, "Would update", "Updated")} ${path}`
        : `Unchanged ${path}`;
    return [
      info(`${ITEM}${file}`),
      ...own
        .flatMap(({ artifact, type, groupChanges, deselected }) =>
          type === "unchanged"
            ? [`Already holds the hook groups for ${artifact}`]
            : (groupChanges ?? []).map((change) =>
                hookGroupChangeLine(change, { artifact, dryRun, deselected }),
              ),
        )
        .concat(own.some(({ reformatted }) => reformatted) ? [settingsLayoutLine(dryRun)] : [])
        .map((text) => info(`${DETAIL}${text}`)),
    ];
  });
}

/**
 * The value and where it came from. A default names what Git showed, so the person can tell
 * whether it is the branch they mean before they approve it (#846).
 *
 * @param {import("./ai/artifact-inputs.js").InputValue} input
 */
function formatInputValue({ value, source, defaultSource }) {
  const origin = {
    recorded: "recorded in the recipe",
    prompt: "your answer",
    default: `the default${defaultSource ? ` (${defaultSource.detail})` : ""}, because the recipe records no value; apply needs it recorded in the recipe`,
  }[source];
  return `${value} (${origin})`;
}

/** @param {import("./index.js").ArtifactRegistryReport} registry */
export function formatArtifactRegistry({ origin, source }) {
  return source === "default" ? origin : `${origin} (from the ${source})`;
}
