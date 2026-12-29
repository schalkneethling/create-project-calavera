// @ts-check
// ADR-0036, Decision 7: pnpm records a build approval in the shape its own YAML writer gives the
// file. pnpm 11 quotes `'@ast-grep/cli'` in a way Oxfmt does not keep, so vp check, and quality with
// it, would fail right after apply in a project that passed before. Which file pnpm writes depends
// on its version, so Calavera compares the files instead of predicting it.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { parse as parseYAML } from "yaml";

import { nearestPnpmWorkspaceAbove, PNPM_WORKSPACE_FILE } from "./build-approval.js";
import { containedProjectWriter } from "./contained-project-writer.js";
import { isPlainObject } from "./utils/guards.js";
import { ProjectWriteRefusal } from "./utils/project-writer.js";

/** @typedef {{ directory: string, before: string | undefined }} ApprovalRecord */

/** @param {string} directory @returns {Promise<string | undefined>} Nothing when it cannot be read. */
const workspaceText = (directory) =>
  readFile(join(directory, PNPM_WORKSPACE_FILE), "utf8").catch(() => undefined);

/** @param {string} text @returns {unknown} The parser's own error quotes the text, so it is dropped. */
function parsedYAML(text) {
  try {
    return parseYAML(text);
  } catch {
    return undefined;
  }
}

/** @param {string | undefined} text @param {string} name */
function approves(text, name) {
  const settings = text === undefined ? undefined : parsedYAML(text);
  if (!isPlainObject(settings)) return false;
  const { allowBuilds, onlyBuiltDependencies } = settings;
  return (
    (isPlainObject(allowBuilds) && allowBuilds[name] === true) ||
    (Array.isArray(onlyBuiltDependencies) && onlyBuiltDependencies.includes(name))
  );
}

/**
 * Reads each pnpm-workspace.yaml in which pnpm can record an approval given in `directory`: the one
 * in that folder, and the nearest one above it.
 *
 * @param {string} directory
 * @returns {Promise<ApprovalRecord[]>}
 */
export async function readApprovalRecords(directory) {
  const above = nearestPnpmWorkspaceAbove(directory);
  return Promise.all(
    [directory, ...(above === undefined ? [] : [above])].map(async (folder) => ({
      directory: folder,
      before: await workspaceText(folder),
    })),
  );
}

/**
 * Formats, after the install, each file that gained an approval of one of `packages`, when it was
 * absent or in the formatter's shape before. It never throws, because the install is already done.
 *
 * @param {ApprovalRecord[]} records What `readApprovalRecords` returned before the install.
 * @param {string[]} packages
 * @param {(directory: string) => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
 * @returns {Promise<{ directory: string, problem?: string }[]>} Each file written, or why it was not.
 */
export async function formatApprovalRecords(records, packages, loadFormatter) {
  const results = [];
  for (const { directory, before } of records) {
    const installed = await workspaceText(directory);
    if (!packages.some((name) => approves(installed, name) && !approves(before, name))) continue;
    try {
      if (await formatRecord(directory, before, /** @type {string} */ (installed), loadFormatter)) {
        results.push({ directory });
      }
    } catch (error) {
      // The writer adds that Calavera stopped, which is not so here.
      const cause = error instanceof ProjectWriteRefusal ? error.cause : error;
      results.push({ directory, problem: cause instanceof Error ? cause.message : String(cause) });
    }
  }
  return results;
}

/**
 * @param {string} directory
 * @param {string | undefined} before
 * @param {string} installed
 * @param {(directory: string) => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
 * @returns {Promise<boolean>} Whether it wrote the file.
 */
async function formatRecord(directory, before, installed, loadFormatter) {
  const formatter = await loadFormatter(directory);
  if (before !== undefined && (await formatter.format(PNPM_WORKSPACE_FILE, before)) !== before) {
    return false;
  }
  const text = await formatter.format(PNPM_WORKSPACE_FILE, installed);
  if (text === installed) return false;
  if (!isDeepStrictEqual(parsedYAML(text), parsedYAML(installed))) {
    throw new Error("the formatter returned text that does not hold the settings of the file.");
  }
  if ((await workspaceText(directory)) !== installed) {
    throw new Error("the file changed while Calavera formatted it, so Calavera kept that change.");
  }
  await containedProjectWriter(directory).replaceFile(PNPM_WORKSPACE_FILE, text);
  return true;
}
