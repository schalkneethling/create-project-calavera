// @ts-check
import { copyFile, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { writeAtomicTextThroughLink } from "./fs.js";

/**
 * How a command writes into the project. Each method creates the folders the write needs. The agent
 * bootstrap passes `containedProjectWriter` (contained-project-writer.js), which checks each target
 * again just before it writes (#1239, review of #1432); `directProjectWriter` writes without
 * checking, for commands whose targets were checked another way, such as `apply`, whose artifact
 * transaction refuses linked folders before it moves anything.
 *
 * @typedef {object} ProjectWriter
 * @property {(path: string, data: string | Uint8Array) => Promise<void>} writeFile
 * @property {(path: string, data: string) => Promise<void>} replaceFile As `writeFile`, through a
 *   rename, for a file that must never be left half written.
 * @property {(source: string, path: string) => Promise<void>} copyFile
 * @property {(path: string) => Promise<void>} replaceFolder Removes the folder at `path`, with
 *   everything in it, and creates it again, empty.
 */

/** @type {ProjectWriter} */
export const directProjectWriter = {
  async writeFile(path, data) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, data);
  },
  replaceFile: writeAtomicTextThroughLink,
  async copyFile(source, path) {
    await mkdir(dirname(path), { recursive: true });
    await copyFile(source, path);
  },
  async replaceFolder(path) {
    await rm(path, { force: true, recursive: true });
    await mkdir(path, { recursive: true });
  },
};

/**
 * A write that `containedProjectWriter` refused partway through a run. The message says what the
 * run had already written, and `cause` is the refusal. Code that turns a failed write into a
 * fallback, such as a manual MCP setup, lets this error through, so the run stops.
 */
export class ProjectWriteRefusal extends Error {
  /**
   * @param {string} message
   * @param {Error & { code?: string }} cause
   */
  constructor(message, cause) {
    // The name stays "Error", so the CLI prints the message as it prints every other refusal.
    super(message, { cause });
    if (cause.code !== undefined) this.code = cause.code;
  }
}
