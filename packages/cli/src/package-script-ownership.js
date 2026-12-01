// @ts-check
// ADR-0025: who owns a package.json script under a name Calavera generates. Apply writes
// Calavera's value only into a script that belongs to Calavera, or into a name the project does
// not define, and keeps every value it cannot show it wrote, unless the person hands that script
// back with `--reown-package-script` (MCP: `reownPackageScripts`). Apply classifies the scripts
// once and hands the result to inspection, so the dry run's findings and apply's writes come from
// one plan (Decision 6).
import { quoteScriptValue } from "./utils/text.js";

/**
 * @typedef {import("./state.js").PackageScriptRecord} PackageScriptRecord
 * @typedef {{ script: string, value: unknown, calaveraValue: string }} KeptScript A script this
 *   run keeps as the person's: `value` is the project's value as it is, which may not be a string,
 *   and `calaveraValue` the value Calavera would write.
 *
 * @typedef {object} ScriptClassification
 * @property {Record<string, string>} written The scripts apply writes, in plan order: Calavera's,
 *   and those the person hands back.
 * @property {KeptScript[]} named The kept scripts this run names, in plan order (`keptScripts`).
 * @property {Set<string>} runsMissingLint The kept `quality` whose steps run a `lint` that the
 *   package.json this run plans no longer defines (Decision 6).
 * @property {KeptScript[]} handedBack The scripts this run would keep, which the person hands back.
 * @property {string[]} unknownHandBacks The names the person hands back that the plan does not write.
 * @property {Record<string, PackageScriptRecord>} records The entries of the names the plan writes.
 */

/**
 * Classifies each script the plan writes (ADR-0025, Decisions 3 to 5).
 *
 * - A name the project does not define, or whose value is the one this release writes, is
 *   Calavera's.
 * - With no record, the value is the person's, except a value that `provenEarlierValue` names: the
 *   one earlier value the state can prove Calavera wrote (Decision 3).
 * - With a `calavera` record, the value is Calavera's while it equals the recorded value, and the
 *   person's once they edit it.
 * - With a `project` record, the value stays the person's; it is named again only when Calavera's
 *   value changed since the record, or when a kept `quality` first runs a `lint` that this run
 *   removes.
 *
 * @param {object} input
 * @param {Record<string, string>} input.planned The scripts the plan writes, in plan order.
 * @param {Record<string, unknown>} input.current The project's scripts before apply.
 * @param {Record<string, PackageScriptRecord>} input.records
 * @param {Set<string>} input.handBacks The names the person hands back.
 * @param {(script: string, value: unknown) => boolean} input.provenEarlierValue Whether the state
 *   proves that Calavera wrote `value` under `script` (Decision 3).
 * @param {Set<string>} input.lintCommands The command each supported package manager runs `lint`
 *   with.
 * @param {boolean} input.planDefinesLint Whether package.json defines `lint` after this apply.
 * @param {boolean} input.removesLint Whether this run removes `lint`, which package.json defines now.
 * @returns {ScriptClassification}
 */
export function classifyPackageScripts({
  planned,
  current,
  records,
  handBacks,
  provenEarlierValue,
  lintCommands,
  planDefinesLint,
  removesLint,
}) {
  /** @type {ScriptClassification} */
  const classification = {
    written: {},
    named: [],
    runsMissingLint: new Set(),
    handedBack: [],
    unknownHandBacks: [...handBacks].filter((script) => !Object.hasOwn(planned, script)),
    records: {},
  };

  for (const [script, calaveraValue] of Object.entries(planned)) {
    const value = current[script];
    const record = Object.hasOwn(records, script) ? records[script] : undefined;
    // Decision 4: a value equal to Calavera's is Calavera's whatever the record says, and a
    // missing script is written again.
    let kept = Object.hasOwn(current, script) && value !== calaveraValue;
    let named = kept;
    if (kept && record === undefined) {
      kept = !provenEarlierValue(script, value);
      named = kept;
    } else if (kept && record?.owner === "calavera") {
      // The project defines the script, so an entry without calaveraValue never equals it and
      // counts as edited, which fails safe (Decision 2).
      kept = value !== record.calaveraValue;
      named = kept;
    } else if (kept) {
      named = record?.calaveraValue !== calaveraValue;
    }

    if (!kept) {
      classification.written[script] = calaveraValue;
      classification.records[script] = { owner: "calavera", calaveraValue };
      continue;
    }

    const keptScript = { script, value, calaveraValue };
    if (handBacks.has(script)) {
      classification.written[script] = calaveraValue;
      classification.records[script] = { owner: "calavera", calaveraValue };
      classification.handedBack.push(keptScript);
      continue;
    }

    classification.records[script] = { owner: "project", calaveraValue };
    if (script === "quality" && !planDefinesLint && runsAny(value, lintCommands)) {
      classification.runsMissingLint.add(script);
      named ||= removesLint;
    }
    if (named) {
      classification.named.push(keptScript);
    }
  }

  return classification;
}

/**
 * Whether one of the `&&` steps of `value` is one of `commands`.
 *
 * @param {unknown} value
 * @param {Set<string>} commands
 */
function runsAny(value, commands) {
  return typeof value === "string" && value.split("&&").some((step) => commands.has(step.trim()));
}

/**
 * The `packageScripts` record after apply (ADR-0025, Decisions 2 and 4): the entries of the names
 * the plan writes, then the earlier entries of every other name, updated. A `calavera` entry whose
 * value the project still holds is kept, so a later apply can still remove or update it (#968);
 * one whose value the person changed becomes the project's; a `project` entry is kept; and an entry
 * for a name the project no longer defines is dropped.
 *
 * @param {Record<string, PackageScriptRecord>} previous
 * @param {Record<string, PackageScriptRecord>} planned
 * @param {Record<string, unknown>} projectScripts The project's scripts after apply.
 * @returns {Record<string, PackageScriptRecord>}
 */
export function nextPackageScriptRecords(previous, planned, projectScripts) {
  // Built from entries, so a name such as __proto__ stays an entry, not the object's prototype.
  return Object.fromEntries([
    ...Object.entries(planned),
    ...Object.entries(previous).flatMap(([script, record]) =>
      Object.hasOwn(planned, script) || !Object.hasOwn(projectScripts, script)
        ? []
        : [
            [
              script,
              record.owner === "project" || record.calaveraValue === projectScripts[script]
                ? record
                : { owner: "project" },
            ],
          ],
    ),
  ]);
}

/**
 * The finding that names a script apply keeps as the person's, with the command that hands it
 * back (ADR-0025, Decision 6).
 *
 * @param {KeptScript} kept
 * @param {boolean} runsMissingLint
 * @param {string} handBackCommand
 * @returns {import("./index.js").ProjectInspectionFinding}
 */
export function projectOwnedScriptFinding(
  { script, value, calaveraValue },
  runsMissingLint,
  handBackCommand,
) {
  return {
    severity: "warning",
    kind: "project-owned-package-script",
    path: "package.json",
    script,
    message: `package.json script ${script} is ${quoteScriptValue(value)}, not Calavera's ${quoteScriptValue(calaveraValue)}, so Calavera keeps it as your own script.${
      runsMissingLint
        ? ' It runs "lint", which package.json no longer defines after this apply, so quality fails until you replace it.'
        : ""
    } To replace it with Calavera's value, run: ${handBackCommand}`,
  };
}

/**
 * The finding that names a script the person hands back, which apply would otherwise keep
 * (ADR-0025, Decision 5).
 *
 * @param {KeptScript} handedBack
 * @returns {import("./index.js").ProjectInspectionFinding}
 */
export function handedBackScriptFinding({ script, value, calaveraValue }) {
  return {
    severity: "warning",
    kind: "package-script-reown",
    path: "package.json",
    script,
    message: `package.json script ${script} is ${quoteScriptValue(value)}, not Calavera's ${quoteScriptValue(calaveraValue)}; apply will replace it with Calavera's value, so your value is lost unless you save a copy first.`,
  };
}

/**
 * The error for a name the person hands back that the plan does not write (ADR-0025, Decision 5).
 * A name that is the new name of a blocked rename says why, with the remedy
 * `legacy-package-script-conflict` gives.
 *
 * @param {string} script
 * @param {string[]} plannedNames
 * @param {import("./index.js").ScriptRename[]} blockedRenames
 * @returns {import("./index.js").ProjectInspectionFinding}
 */
export function unknownHandBackFinding(script, plannedNames, blockedRenames) {
  const blocked = blockedRenames.find(({ to }) => to === script);
  const reason = blocked
    ? `this recipe does not write ${script} while package.json defines "${blocked.from}" with a value Calavera wrote and "${script}" with a value of your own. Rename or remove your "${script}" and apply again to complete the rename.`
    : `this recipe does not write it. ${
        plannedNames.length > 0
          ? `The scripts it writes are: ${plannedNames.join(", ")}.`
          : "It writes no scripts."
      }`;
  return {
    severity: "error",
    kind: "package-script-reown-unknown",
    path: "package.json",
    script,
    message: `Calavera cannot hand back package.json script ${quoteScriptValue(script)}, because ${reason}`,
  };
}
