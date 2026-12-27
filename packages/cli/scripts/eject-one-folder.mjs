// @ts-check
// `eject` for a project of one folder, the working directory, so a test of the list or of the removal
// does not repeat how the parts fit together. `ejectProject` puts the same parts together for every
// folder of a workspace; `eject-command.test.mjs` and `eject-workspace.test.mjs` cover that.
import assert from "node:assert/strict";
import { realpath } from "node:fs/promises";

import {
  assertUnchanged,
  EJECT_WORDS,
  planEject as planFolders,
  recoverPendingTransactions,
  refuseProblems,
  removeItems,
} from "../src/eject.js";

/**
 * @param {{ guidance: import("../src/eject.js").AgentGuidanceTexts & { mcpLaunchCommands: { command: string, args: string[] }[] }, loadFormatter: () => Promise<import("../src/utils/project-formatter.js").ProjectFormatter>, dryRun: boolean, recipe?: string }} options
 *   Unless `dryRun`, a pending artifact transaction is recovered first.
 */
export async function planEject({ guidance, loadFormatter, dryRun, recipe }) {
  const root = await realpath(process.cwd());
  const recovered = dryRun ? new Map() : await recoverPendingTransactions([root]);
  const [plan] = await planFolders([root], {
    words: EJECT_WORDS,
    sources: {
      mcpLaunchCommands: guidance.mcpLaunchCommands,
      guidanceTexts: async () => guidance,
      loadFormatter,
    },
    ...(recipe === undefined ? {} : { recipe: { root, path: recipe } }),
  });
  if (plan === undefined) throw new Error("planEject returns one plan for each folder");
  refuseProblems([plan]);
  const rolledBackTransaction = recovered.get(root);
  return { ...plan, ...(rolledBackTransaction ? { rolledBackTransaction } : {}) };
}

/** @param {import("../src/eject.js").EjectItem[]} items */
export async function executeEject(items) {
  const root = await realpath(process.cwd());
  await assertUnchanged([{ root, items, reported: [], kept: [], keptRecords: [], problems: [] }]);
  return removeItems({ root, items }, EJECT_WORDS);
}

/**
 * The folder an `eject` result reports, for a project of one folder: an empty one when there was
 * nothing to report, because the result leaves such folders out (ADR-0033, Decision 9).
 *
 * @param {import("../src/index.js").EjectResult} result
 * @returns {import("../src/index.js").EjectFolderResult}
 */
export function onlyFolder({ folders }) {
  assert.deepEqual(
    folders.map(({ directory }) => directory).filter((directory) => directory !== "."),
    [],
    "the project is one folder",
  );
  return (
    folders[0] ?? {
      directory: ".",
      items: [],
      reported: [],
      kept: [],
      packageJson: { scripts: [] },
    }
  );
}
