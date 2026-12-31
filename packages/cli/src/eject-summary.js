// @ts-check
// The human-readable summary of `eject --dry-run`, the list `eject` shows before it asks for
// approval, and what `eject` reports when it is done (#678, ADR-0017 Decisions 4 and 8; ADR-0033,
// Decision 4). It follows the layout `clean` uses (#331): a headline, then labeled groups, with each
// item listed once. A workspace gets the groups once for each folder, named in each heading. An item's details sit under it: why it is edited or unknown, what the change does besides
// removing Calavera's text, and, for an edit, the exact lines it removes and the text the file
// holds afterward. Quoted values are the exact text, as `clean` and apply quote a script's command.
// The `--json` result carries the same items without these lines.
import { posix } from "node:path";

import { withoutOwnPath } from "./clean-summary.js";
import { DETAIL, ITEM, info, pushGroup } from "./summary-lines.js";
import { quoteScriptValue } from "./utils/text.js";

/**
 * @typedef {import("./index.js").EjectResult} EjectResult
 * @typedef {import("./index.js").EjectFolderResult} EjectFolderResult
 * @typedef {import("./index.js").EjectResultItem} EjectResultItem
 * @typedef {import("./summary-lines.js").SummaryLine} SummaryLine
 */

/** The lines under an edit that show text: each one quoted, one level deeper than the label. */
const TEXT = `${DETAIL}  `;

/**
 * The lines `eject` prints for `result`, in order.
 *
 * @param {EjectResult} result
 * @returns {SummaryLine[]}
 */
export function ejectSummaryLines(result) {
  /** @type {SummaryLine[]} */
  const lines = [info(result.message)];
  const several = result.folders.length > 1;
  for (const folder of result.folders)
    pushFolder(lines, folder, several || folder.directory !== ".");
  pushGroup(
    lines,
    "Elsewhere in the workspace",
    result.elsewhere.map(({ directory, reason, paths }) =>
      info(
        `${ITEM}${directory} also holds Calavera's footprint: ${paths.map((path) => posix.join(directory, path)).join(", ")}. eject leaves it, because ${reason}. Run eject there too if you want Calavera gone from it.`,
      ),
    ),
  );
  pushGroup(
    lines,
    "Kept, because eject cannot read it",
    result.keptFolders.map(({ directory, reason }) =>
      info(
        `${ITEM}${directory === "." ? "The workspace root" : directory}: Calavera's files can still be in it or below it, because ${reason}. Fix that, then run eject again.`,
      ),
    ),
  );
  return lines;
}

/**
 * Adds the groups of one folder of the project. With `named`, each heading names the folder, because
 * the same path can be in several of them.
 *
 * @param {SummaryLine[]} lines
 * @param {EjectFolderResult} folder
 * @param {boolean} named
 */
function pushFolder(lines, folder, named) {
  const where = named
    ? ` in ${folder.directory === "." ? "the workspace root" : folder.directory}`
    : "";
  /** @param {EjectResultItem["outcome"]} outcome */
  const withOutcome = (outcome) => folder.items.filter((item) => item.outcome === outcome);
  // A report about a path that is also an item, such as a hand-merged marker in an AGENTS.md whose
  // section eject removes, goes under that item, so each path is printed once.
  const itemPaths = new Set(folder.items.map(({ path }) => path));
  /** @param {EjectResultItem} item */
  const reportsFor = (item) =>
    folder.reported.filter(({ path }) => path === item.path).map(({ reason }) => reason);
  /** @param {EjectResultItem} item */
  const itemLines = (item) => ownItemLines(item, reportsFor(item));
  /** @param {EjectResultItem} item */
  const samePathReports = (item) =>
    reportsFor(item).map((reason) => info(`${DETAIL}${withoutOwnPath(reason, item.path)}`));

  pushGroup(lines, `Would remove${where}`, withOutcome("planned").flatMap(itemLines));
  pushGroup(lines, `Removed${where}`, withOutcome("removed").flatMap(itemLines));
  pushGroup(
    lines,
    `Failed${where}`,
    withOutcome("failed").flatMap((item) => [
      info(`${ITEM}${item.path}: ${withoutOwnPath(item.error ?? "", item.path)}`),
      ...samePathReports(item),
      info(`${DETAIL}Fix the cause, then run eject again.`),
    ]),
  );
  pushGroup(
    lines,
    `Skipped${where}`,
    withOutcome("skipped").flatMap((item) => [
      info(`${ITEM}${item.path}: ${withoutOwnPath(item.error ?? "", item.path)}`),
      ...samePathReports(item),
    ]),
  );
  pushGroup(
    lines,
    `Kept${where}`,
    folder.kept.map((path) =>
      info(`${ITEM}${path}: eject does not name it, so it keeps it and the folder that holds it.`),
    ),
  );
  pushGroup(
    lines,
    `Left for you${where}`,
    reportedLines(folder.reported.filter(({ path }) => !itemPaths.has(path))),
  );
  pushGroup(lines, `Left in package.json${where}`, packageJsonLines(folder.packageJson));
}

/**
 * What an item's check found, in words.
 *
 * @param {Pick<EjectResultItem, "kind" | "edits">} item
 */
function editsLabel({ kind, edits }) {
  if (edits === "cannot-detect") return "edits cannot be detected";
  if (edits !== "not-checked") return edits;
  if (kind === "state" || kind === "lock") return "Calavera's own record";
  return kind === "empty-folder"
    ? "an empty folder"
    : "Calavera's own files; edits cannot be detected";
}

/**
 * @param {Omit<import("./eject.js").EjectItem, "seen"> & { outcome: string }} item
 * @param {string[]} [reports] What `eject` reports about the same path, such as a hand-merged marker
 *   in the `AGENTS.md` whose section it removes, printed with the item's own reason.
 * @param {string} [command] The command that removes the item.
 * @returns {SummaryLine[]}
 */
export function ownItemLines(item, reports = [], command = "eject") {
  /** @type {SummaryLine[]} */
  const lines = [info(`${ITEM}${item.path} (${editsLabel(item)})`)];
  if (item.action === "edit") {
    lines.push(
      info(`${DETAIL}${command} removes only Calavera's text from this file and keeps the file.`),
    );
  }
  if (item.reason) lines.push(info(`${DETAIL}${withoutOwnPath(item.reason, item.path)}`));
  if (item.note) lines.push(info(`${DETAIL}${withoutOwnPath(item.note, item.path)}`));
  for (const report of reports) lines.push(info(`${DETAIL}${withoutOwnPath(report, item.path)}`));
  // The text an edit removes, and what the file holds afterward, belong to the list a person
  // approves or still has to approve; a removal that is done does not print them again. Failed
  // and skipped items have lines of their own.
  if (item.outcome === "removed") {
    return lines;
  }
  if (item.removedLines) {
    lines.push(
      info(`${DETAIL}Removes${item.around ? `, from line ${item.around.line}` : ""}:`),
      ...item.removedLines.map(quoted),
    );
  }
  if (item.around && (item.around.before !== undefined || item.around.after !== undefined)) {
    lines.push(info(`${DETAIL}Around it, with values hidden:`));
    if (item.around.before !== undefined) {
      lines.push(info(`${TEXT}Before: ${quoteScriptValue(item.around.before)}`));
    }
    if (item.around.after !== undefined) {
      lines.push(info(`${TEXT}After: ${quoteScriptValue(item.around.after)}`));
    }
  }
  if (item.contents !== undefined) {
    const text = item.contents.endsWith("\n") ? item.contents.slice(0, -1) : item.contents;
    lines.push(info(`${DETAIL}Afterward:`), ...text.split("\n").map(quoted));
  }
  return lines;
}

/** @param {string} line */
const quoted = (line) => info(`${TEXT}${quoteScriptValue(line)}`);

/**
 * Each reported path once, with every reason `eject` reports for it under it.
 *
 * @param {EjectFolderResult["reported"]} reported
 * @returns {SummaryLine[]}
 */
function reportedLines(reported) {
  /** @type {Map<string, string[]>} */
  const byPath = new Map();
  for (const { path, reason } of reported) {
    byPath.set(path, [...(byPath.get(path) ?? []), reason]);
  }
  return [...byPath].flatMap(([path, reasons]) => [
    info(`${ITEM}${path}`),
    ...reasons.map((reason) => info(`${DETAIL}${withoutOwnPath(reason, path)}`)),
  ]);
}

/**
 * @param {EjectFolderResult["packageJson"]} packageJson
 * @returns {SummaryLine[]}
 */
function packageJsonLines({ scripts, devDependency, problem }) {
  return [
    ...(problem === undefined ? [] : [info(`${ITEM}${problem}`)]),
    ...scripts.map(({ name, value }) =>
      info(
        `${ITEM}The script ${quoteScriptValue(name)} runs Calavera: ${quoteScriptValue(value)}. It stops working once Calavera is gone, so change or remove it yourself.`,
      ),
    ),
    ...(devDependency
      ? [
          info(`${ITEM}The development dependency ${devDependency.name} stays. To remove it, run:`),
          info(`${DETAIL}${devDependency.removeCommand}`),
        ]
      : []),
  ];
}
