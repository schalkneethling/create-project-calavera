// @ts-check
// ADR-0030, Decision 9 (#1599): `.calavera/tmp/` holds Calavera's transient files outside an
// artifact transaction: the apply plan a dry run writes, and the package folders `eject` stages
// before it deletes them. The folder ignores itself, so none of them shows in `git status`.
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";

const CALAVERA_ROOT = ".calavera";
export const TRANSIENT_ROOT = `${CALAVERA_ROOT}/tmp`;
export const IGNORE_NAME = ".gitignore";
const IGNORE_TEXT = "*\n";
/** The prefix of the folder `eject` moves a package folder into before it deletes it. */
export const EJECT_HOLDER_PREFIX = "eject-";
// `mkdtemp` appends six characters to the prefix, and eject puts only `package` inside.
const HOLDER_NAME = new RegExp(`^${EJECT_HOLDER_PREFIX}[A-Za-z0-9]{6}$`);
const HOLDER_CONTENT = "package";

/**
 * Creates `path` unless something is already there.
 *
 * @param {string} path
 * @returns {Promise<boolean>} Whether this call created it.
 */
export async function makeFolder(path) {
  try {
    await mkdir(path);
    return true;
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "EEXIST") return false;
    throw error;
  }
}

/**
 * Writes `.calavera/tmp/.gitignore` with the single line `*`, unless something is already at that
 * path. The exclusive flag never follows a link there.
 *
 * @param {string} [root] The project folder.
 */
export async function writeTransientIgnore(root = ".") {
  try {
    await writeFile(join(root, TRANSIENT_ROOT, IGNORE_NAME), IGNORE_TEXT, { flag: "wx" });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EEXIST") throw error;
  }
}

/**
 * Whether `.calavera` and `.calavera/tmp` are both real folders, not links.
 *
 * @param {string} [root] The project folder.
 */
export async function hasTransientFolder(root = ".") {
  for (const path of [CALAVERA_ROOT, TRANSIENT_ROOT]) {
    try {
      if (!(await lstat(join(root, path))).isDirectory()) return false;
    } catch (error) {
      const { code } = /** @type {NodeJS.ErrnoException} */ (error);
      if (code === "ENOENT" || code === "ENOTDIR") return false;
      throw error;
    }
  }
  return true;
}

/**
 * The text of the folder's `.gitignore`, read through one handle: `undefined` when there is none,
 * and `null` when something else is there. A link is not followed, as Git reads no linked
 * `.gitignore`.
 *
 * @param {string} [root] The project folder.
 * @returns {Promise<string | null | undefined>}
 */
async function readIgnoreFile(root = ".") {
  let handle;
  try {
    handle = await open(
      join(root, TRANSIENT_ROOT, IGNORE_NAME),
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    );
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "ENOENT") return undefined;
    if (code === "ELOOP" || code === "EISDIR") return null;
    throw error;
  }
  try {
    return (await handle.stat()).isFile() ? await handle.readFile("utf8") : null;
  } finally {
    await handle.close();
  }
}

/**
 * Whether the folder's `.gitignore` is missing, or is the one Calavera writes.
 *
 * @param {string} [root] The project folder.
 */
export async function hasOwnIgnoreFile(root = ".") {
  const text = await readIgnoreFile(root);
  return text === undefined || text === IGNORE_TEXT;
}

/**
 * Stops when a `.gitignore` that was already in the folder lets Git see the plan: it needs a line
 * with only `*`, and no `!` pattern that could bring the plan back.
 */
export async function requireIgnoredTransientFiles() {
  const lines = ((await readIgnoreFile()) ?? "").split("\n").map((line) => line.trimEnd());
  // Git reads `\-` as `-`, so the escapes are removed before the pattern is checked.
  const bringsBack = lines.some(
    (line) => line.startsWith("!") && /[*?[]|apply-plan/.test(line.replaceAll("\\", "")),
  );
  if (lines.includes("*") && !bringsBack) return;
  const remedy = bringsBack ? "Remove the line that starts with !" : "Add a line with only * to it";
  throw new Error(
    `${TRANSIENT_ROOT}/${IGNORE_NAME} does not keep the apply plan out of Git. ${remedy}, or delete the file, and run the dry run again.`,
  );
}

// Releases before #1599 advised an MCP host under Bun to point `TMPDIR` at this folder, so it
// stays while the temporary directory is in it.
/** @param {string} root */
async function holdsTemporaryDirectory(root) {
  /** @param {string} path */
  const real = (path) => realpath(path).catch(() => resolve(path));
  const folder = await real(join(root, TRANSIENT_ROOT));
  const temporary = await real(tmpdir());
  return temporary === folder || temporary.startsWith(`${folder}${sep}`);
}

/**
 * Removes `.calavera/tmp/` when nothing but the `.gitignore` Calavera wrote is left in it. A linked
 * folder is left as it is.
 *
 * @param {string} [root] The project folder.
 * @param {{ evenAsTemporaryDirectory?: boolean }} [options] `evenAsTemporaryDirectory` when the folder
 *   goes for good, because Calavera leaves the project.
 */
export async function removeTransientFolderIfUnused(
  root = ".",
  { evenAsTemporaryDirectory = false } = {},
) {
  if (!(await hasTransientFolder(root))) return;
  const folder = join(root, TRANSIENT_ROOT);
  try {
    if ((await readdir(folder)).some((name) => name !== IGNORE_NAME)) return;
    if (!(await hasOwnIgnoreFile(root))) return;
    if (!evenAsTemporaryDirectory && (await holdsTemporaryDirectory(root))) return;
    await rm(join(folder, IGNORE_NAME), { force: true });
    await rmdir(folder);
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    // A dry run that ran at the same time wrote into the folder, so it keeps its `.gitignore`.
    if (code === "ENOTEMPTY" || code === "EEXIST") await writeTransientIgnore(root);
    else if (code !== "ENOENT") throw error;
  }
}

/**
 * The names of everything under `folder`, so a removal that follows an approval can tell whether
 * something arrived in between. A link is listed, never followed, and a folder under it that cannot
 * be listed is marked with the error code.
 *
 * @param {string} folder
 * @returns {Promise<string[]>}
 */
export async function namesUnder(folder) {
  const entries = await readdir(folder, { withFileTypes: true });
  const names = await Promise.all(
    entries.map(async (entry) => {
      if (!entry.isDirectory()) return [entry.name];
      const inside = await namesUnder(`${folder}/${entry.name}`).catch((error) => {
        const { code } = /** @type {NodeJS.ErrnoException} */ (error);
        if (code !== "ENOENT" && code !== "EACCES" && code !== "EPERM") throw error;
        return [code];
      });
      return [entry.name, ...inside.map((name) => `${entry.name}/${name}`)];
    }),
  );
  return names.flat().sort();
}

/**
 * The folders an interrupted `eject` left in `.calavera/tmp/`, and nothing that only looks like
 * one. A folder that cannot be listed counts as none.
 *
 * @param {string} [root] The project folder.
 * @returns {Promise<string[]>} Paths relative to `root`.
 */
export async function ejectHolderPaths(root = ".") {
  /** @type {string[]} */
  const paths = [];
  if (!(await hasTransientFolder(root))) return paths;
  try {
    for (const entry of await readdir(join(root, TRANSIENT_ROOT), { withFileTypes: true })) {
      if (!entry.isDirectory() || !HOLDER_NAME.test(entry.name)) continue;
      const path = `${TRANSIENT_ROOT}/${entry.name}`;
      if ((await readdir(join(root, path))).every((name) => name === HOLDER_CONTENT))
        paths.push(path);
    }
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code !== "ENOENT" && code !== "EACCES" && code !== "EPERM") throw error;
  }
  return paths.sort();
}
