// @ts-check
import { randomUUID } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";
import {
  access,
  chmod,
  constants,
  lstat,
  mkdir,
  realpath,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import nodePath, { dirname, resolve } from "node:path";

import { jsonSyntaxProblem } from "./parse-position.js";

const TEMPLATE_LIMIT = 256 * 1024;

/**
 * Whether `child` is `parent` itself or lies below it, compared by name: links are not resolved,
 * so a caller that must see through links resolves them first. `relative` normalizes its result,
 * so a path outside is `..`, starts with `..` and a separator, or stays absolute when it is on
 * another Windows drive. A name that only starts with `..`, such as `..recipe.json`, is inside
 * (owner decision on #1026).
 *
 * `packages/artifact-core/src/path-containment.js` holds a copy, because artifact-core cannot import
 * the CLI (#1301). Change both together; `scripts/path-containment.test.mjs` tests both.
 *
 * @param {string} parent
 * @param {string} child
 * @param {Pick<typeof nodePath, "relative" | "isAbsolute" | "sep">} [pathRules] The platform's
 *   path rules; tests pass `posix` or `win32`.
 */
export function isPathInside(parent, child, pathRules = nodePath) {
  const fromParent = pathRules.relative(parent, child);
  return (
    fromParent !== ".." &&
    !fromParent.startsWith(`..${pathRules.sep}`) &&
    !pathRules.isAbsolute(fromParent)
  );
}

/**
 * Whether `child` lies strictly below `parent`: inside it by `isPathInside`, and not `parent`
 * itself. Both are compared by name, as `isPathInside` compares them, so on Windows a `child`
 * that differs from `parent` only in letter case is `parent` itself.
 *
 * @param {string} parent
 * @param {string} child
 * @param {Pick<typeof nodePath, "relative" | "isAbsolute" | "sep">} [pathRules] The platform's
 *   path rules; tests pass `posix` or `win32`.
 */
export function isPathBelow(parent, child, pathRules = nodePath) {
  return pathRules.relative(parent, child) !== "" && isPathInside(parent, child, pathRules);
}

/**
 * Returns `path` when it names something below `root`: not absolute, with no `..` segment, not
 * `root` itself, and inside `root` once resolved, which on Windows also refuses a drive-relative
 * path such as `D:state.json`.
 *
 * @param {string} path
 * @param {string} [label]
 * @param {{ pathRules?: Pick<typeof nodePath, "relative" | "resolve" | "isAbsolute" | "sep">, root?: string }} [options]
 *   `pathRules` are the platform's path rules; tests pass `win32`. `root` defaults to the
 *   working directory.
 */
export function assertSafeRelativePath(
  path,
  label = "Path",
  { pathRules = nodePath, root = process.cwd() } = {},
) {
  const target = pathRules.resolve(root, path);
  if (
    pathRules.isAbsolute(path) ||
    path.split(/[\\/]/).includes("..") ||
    !isPathBelow(root, target, pathRules)
  ) {
    throw new Error(`${label} must stay inside the current project workspace.`);
  }
  return path;
}

/** @param {string} path @param {string} [root] @param {string} [label] */
export async function assertWorkspacePath(path, root = process.cwd(), label = "Path") {
  const canonicalRoot = await realpath(root);
  const target = resolve(root, path);
  let ancestor = target;
  while (!(await fileExists(ancestor))) {
    const parent = dirname(ancestor);
    if (parent === ancestor) break;
    ancestor = parent;
  }
  const canonicalAncestor = await realpath(ancestor);
  if (!isPathInside(canonicalRoot, canonicalAncestor)) {
    throw new Error(`${label} must stay inside the current project workspace.`);
  }
  return target;
}

/**
 * @param {string} path
 * @returns {Promise<boolean>}
 */
export async function fileExists(path) {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reads and parses the JSON file at `path`. A file that is missing or cannot be read rejects with
 * the error from `readFile`, which carries its code, such as `ENOENT` or `EISDIR`. A file that is
 * not valid JSON rejects with a `JSONParseError`, a `SyntaxError` that names the file and the
 * line and column of the error, and has no `cause`: `JSON.parse`'s own message quotes the text
 * around the error, which can hold a secret, so it never reaches a message, a cause, or a log
 * (#1157).
 *
 * @param {string} path
 * @returns {Promise<unknown>}
 */
export async function readJSON(path) {
  return parseJSON(await readFile(path, "utf8"), path);
}

/**
 * Parses `text`, read from the file at `path`, as `readJSON` does: text that is not valid JSON
 * throws a `JSONParseError`, never `JSON.parse`'s own error. For a caller that has already read
 * the file, such as one that keeps the exact bytes it validated.
 *
 * @param {string} text
 * @param {string} path Names the file in the error.
 * @returns {unknown}
 */
export function parseJSON(text, path) {
  try {
    return JSON.parse(text);
  } catch {
    throw new JSONParseError(path, jsonSyntaxProblem(text));
  }
}

/**
 * The error `readJSON` and `parseJSON` throw for a file that is not valid JSON. `problem` says
 * what is wrong and where, such as "InvalidSymbol at line 3, column 14", for a caller that names
 * the file itself.
 */
export class JSONParseError extends SyntaxError {
  /**
   * @param {string} path
   * @param {string} problem From `jsonSyntaxProblem`, so it holds no text from the file.
   */
  constructor(path, problem) {
    super(
      `${path} cannot be parsed as JSON: ${problem}. Correct the JSON there, then run the command again.`,
    );
    this.problem = problem;
  }
}

/**
 * @param {string} path
 * @param {unknown} value
 * @param {boolean} dryRun
 */
export async function writeJSON(path, value, dryRun) {
  if (dryRun) {
    return;
  }

  await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Writes `text` to `path` through a rename, so a run that is killed never leaves half a file. A link at
 * `path` is replaced.
 *
 * @param {string} path
 * @param {string | Uint8Array} text
 * @param {number} [mode] The permissions of the file. Without them, it gets those of a new file.
 */
export async function writeAtomicText(path, text, mode) {
  const absolute = resolve(path);
  await mkdir(dirname(absolute), { recursive: true });
  const temporary = `${absolute}.${process.pid}.${randomUUID()}.tmp`;
  try {
    // The mode here keeps the text private from the start. The umask can clear bits, so chmod sets all.
    await writeFile(temporary, text, { flag: "wx", mode });
    if (mode !== undefined) await chmod(temporary, mode);
    await rename(temporary, absolute);
  } catch (error) {
    // The first error says why the write failed, also when there is no file to remove.
    await rm(temporary).catch(() => {});
    throw error;
  }
}

/**
 * Stops when `path` is a symbolic link that leads to no file. A write through it would create the file
 * where the link says, and Calavera would have to work out that place on its own, because the file system
 * gives the real path only of a file that exists.
 *
 * @param {string} path
 */
export async function refuseDanglingLink(path) {
  if (!(await lstat(path).catch(() => undefined))?.isSymbolicLink()) return;
  try {
    await stat(path);
  } catch (cause) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (cause);
    if (code !== "ENOENT" && code !== "ENOTDIR" && code !== "ELOOP") throw cause;
    const link = nodePath.relative(resolve("."), resolve(path));
    throw Object.assign(
      new Error(
        `Calavera does not write through the symbolic link ${link}, because it leads to ${await readlink(path)}, and no file is there (${code}). Put that file back, or delete the link, then run the command again.`,
        { cause },
      ),
      { code },
    );
  }
}

/**
 * Replaces the file at `path` as a plain write would, but through a rename: a link at `path` to a file is
 * followed, the file keeps its permissions, and a file that this process may not write is an error. So is
 * a link that leads to no file. The caller has checked that a link does not lead outside the project.
 *
 * @param {string} path
 * @param {string | Uint8Array} text
 */
export async function replaceText(path, text) {
  await refuseDanglingLink(path);
  const target = await realpath(path).catch((error) => {
    if (error.code !== "ENOENT") throw error;
  });
  if (target === undefined) return writeAtomicText(path, text);
  await access(target, constants.W_OK);
  return writeAtomicText(target, text, (await stat(target)).mode & 0o777);
}

/**
 * Reads a template that ships with the CLI, refusing anything but a regular
 * file within the size limit.
 *
 * @param {URL} url
 * @param {string} label names the template in errors, such as "Repository-controls"
 */
export function readBoundedTemplate(url, label) {
  const before = lstatSync(url);
  if (!before.isFile()) throw new Error(`${label} template must be a regular file.`);
  if (before.size > TEMPLATE_LIMIT) {
    throw new Error(`${label} template exceeds ${TEMPLATE_LIMIT} bytes.`);
  }
  const contents = readFileSync(url);
  if (contents.byteLength > TEMPLATE_LIMIT) {
    throw new Error(`${label} template exceeded ${TEMPLATE_LIMIT} bytes while reading.`);
  }
  return contents.toString("utf8");
}
