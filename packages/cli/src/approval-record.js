// @ts-check
// ADR-0036, Decision 7: pnpm records a build approval in the shape its own YAML writer gives the
// file. pnpm 11 quotes `'@ast-grep/cli'` in a way Oxfmt does not keep, so vp check, and quality with
// it, would fail right after apply in a project that passed before.
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { parse as parseYAML } from "yaml";

import { containedProjectWriter } from "./contained-project-writer.js";
import { ProjectWriteRefusal } from "./utils/project-writer.js";

/** @param {string} path */
async function textIfPresent(path) {
  try {
    return await readFile(path, "utf8");
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return undefined;
    throw error;
  }
}

/**
 * Whether two YAML texts hold the same data. The parser's own error quotes the text, so it is dropped.
 *
 * @param {string} left
 * @param {string} right
 */
function holdSameData(left, right) {
  try {
    return isDeepStrictEqual(parseYAML(left), parseYAML(right));
  } catch {
    return false;
  }
}

/** @param {unknown} error */
function messageOf(error) {
  // The writer adds that Calavera stopped, which is not so here.
  const cause = error instanceof ProjectWriteRefusal ? error.cause : error;
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Looks at the file in which pnpm records the approval before the install, so that `format`, called
 * after it, formats the file only when the install is what took it out of the formatter's shape.
 *
 * @param {object} input
 * @param {string} input.directory The folder that holds the file, which can be above the project.
 * @param {string} input.file Its name.
 * @param {() => Promise<import("./utils/project-formatter.js").ProjectFormatter>} input.loadFormatter
 * @returns {Promise<{ format: () => Promise<string | undefined> }>} `format` returns why the file
 *   could not be formatted, or undefined. It never throws, because the install is already done.
 */
export async function watchApprovalRecord({ directory, file, loadFormatter }) {
  const path = join(directory, file);
  /** @param {string} text */
  const formatted = async (text) => (await loadFormatter()).format(file, text);

  /** @type {string | undefined} */
  let before;
  let inShape = true;
  /** @type {unknown} */
  let earlierProblem;
  try {
    before = await textIfPresent(path);
    if (before !== undefined) inShape = (await formatted(before)) === before;
  } catch (error) {
    earlierProblem = error;
  }

  return {
    async format() {
      try {
        const installed = await textIfPresent(path);
        if (installed === undefined || installed === before) return undefined;
        if (earlierProblem !== undefined) throw earlierProblem;
        if (!inShape) return undefined;

        const text = await formatted(installed);
        if (text === installed) return undefined;
        if (!holdSameData(text, installed)) {
          return "the formatter returned text that does not hold the settings of the file.";
        }
        if ((await textIfPresent(path)) !== installed) {
          return "the file changed while Calavera formatted it, so Calavera kept that change.";
        }
        await containedProjectWriter(directory).replaceFile(file, text);
        return undefined;
      } catch (error) {
        return messageOf(error);
      }
    },
  };
}
