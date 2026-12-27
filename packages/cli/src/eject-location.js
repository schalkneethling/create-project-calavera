// @ts-check
// What `eject` reads about an entry before it lists or removes it: where the entry really is, what
// kind of entry it is, whether another Git repository lies in it, and the value the check before
// removal compares (ADR-0033, Decisions 3 and 4). Every path is relative to a project folder,
// `root`, which is a real, absolute path.
import { createHash } from "node:crypto";
import { lstat, readFile, readdir, readlink, realpath, stat } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import { writtenFingerprint } from "./artifact-lifecycle.js";
import { findRepositoryRoot } from "./repository-root.js";
import { isPathInside } from "./utils/fs.js";

/** @typedef {"file" | "folder" | "link" | "other"} EntryKind */

/**
 * What is at `path`, a symbolic link never followed, or undefined when nothing is. A path below
 * something that is not a folder holds nothing.
 *
 * @param {string} path
 * @returns {Promise<EntryKind | undefined>}
 */
export async function entryKind(path) {
  try {
    const stats = await lstat(path);
    if (stats.isSymbolicLink()) return "link";
    return stats.isDirectory() ? "folder" : stats.isFile() ? "file" : "other";
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/**
 * Whether the folder that holds `path` has an entry of exactly this name. On a file system that
 * ignores case, a person's `calavera.md` also answers to `CALAVERA.md`, and it is not Calavera's.
 *
 * @param {string} path The path of an entry that exists.
 */
export async function hasExactName(path) {
  return (await readdir(dirname(path))).includes(basename(path));
}

/**
 * Whether `error` says that a permission kept Calavera from reading something.
 *
 * @param {unknown} error
 */
export function isAccessError(error) {
  const { code } = /** @type {NodeJS.ErrnoException} */ (error);
  return code === "EACCES" || code === "EPERM";
}

/** The errors that say that a path leads to nothing: a link can also lead back to itself. */
const LEADS_NOWHERE = new Set(["ENOENT", "ENOTDIR", "ELOOP"]);

/**
 * Whether `path` leads to a regular file, through any symbolic link. Throws when an error, such as a
 * missing permission, hides the answer.
 *
 * @param {string} path
 */
async function leadsToFile(path) {
  return stat(path).then(
    (stats) => stats.isFile(),
    (error) => {
      if (!LEADS_NOWHERE.has(error.code)) throw error;
      return false;
    },
  );
}

/**
 * What identifies the entry at `path`: its kind, the target of a link, and the real path it resolves
 * to, through every symbolic link on the way, whether the link is the entry itself, one further
 * along a chain, or a parent folder. A folder replaced by a link to the same content therefore gives
 * another value.
 *
 * @param {string} path
 */
async function entryIdentity(path) {
  const kind = await entryKind(path);
  // A chain of links that leads nowhere records null.
  const resolved = await realpath(path).catch(() => null);
  return [kind ?? "missing", kind === "link" ? await readlink(path) : null, resolved];
}

/** @param {Buffer} bytes */
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

/**
 * @typedef {object} TextEntry A file whose text decides what `eject` does with it.
 * @property {Buffer} bytes
 * @property {string} text
 * @property {string} seen The value of `seenAt` for these bytes, from the same read, so a change made
 *   while the list is put together cannot hide between the text and the value.
 * @property {boolean} linked Whether the path itself is a symbolic link.
 */

/**
 * Reads the file `path` leads to, or returns undefined when it leads to none.
 *
 * @param {string} root
 * @param {string} path
 * @returns {Promise<TextEntry | undefined>}
 */
export async function readTextEntry(root, path) {
  const absolute = resolve(root, path);
  if (!(await leadsToFile(absolute))) return undefined;
  const identity = await entryIdentity(absolute);
  const bytes = await readFile(absolute);
  return {
    bytes,
    text: bytes.toString("utf8"),
    seen: JSON.stringify([identity, digest(bytes)]),
    linked: identity[0] === "link",
  };
}

/**
 * What the check before removal compares for an entry: its identity and, unless `identityOnly`, the
 * bytes of the file it leads to, or everything below a folder. Throws when a part cannot be read.
 *
 * @param {string} root
 * @param {string} path
 * @param {{ identityOnly: boolean }} options `identityOnly` for the cache, which holds only copies
 *   that Calavera can fetch again, and for an empty folder, which `rmdir` checks itself.
 * @returns {Promise<string>}
 */
export async function seenAt(root, path, { identityOnly }) {
  const absolute = resolve(root, path);
  const identity = await entryIdentity(absolute);
  if (identityOnly) return JSON.stringify([identity]);
  if (await leadsToFile(absolute)) {
    return JSON.stringify([identity, digest(await readFile(absolute))]);
  }
  return JSON.stringify(
    identity[0] === "folder" ? [identity, await writtenFingerprint(absolute)] : [identity],
  );
}

/**
 * The part of a `seenAt` value that identifies the entry, without its contents.
 *
 * @param {string} seen
 * @returns {unknown}
 */
export const identityIn = (seen) => JSON.parse(seen)[0];

/**
 * Whether `seen`, the value `seenAt` read for a file, stands for exactly this text.
 *
 * @param {string} seen
 * @param {string} text
 */
export const holdsText = (seen, text) => JSON.parse(seen)[1] === digest(Buffer.from(text));

/**
 * Where a change to `path` happens: `real` is the real path of what it removes or writes, and
 * `inside` is whether that lies in the project folder and in the same Git repository. Removing a
 * link touches only the link, so its own target does not count; an edit writes through one, so there
 * the target must be inside too.
 *
 * @param {string} root
 * @param {string} path
 * @param {"delete" | "edit"} action
 * @returns {Promise<{ real: string, inside: boolean }>}
 */
export async function locationOf(root, path, action) {
  const absolute = resolve(root, path);
  const parent = await realpath(dirname(absolute));
  const real = action === "edit" ? await realpath(absolute) : join(parent, basename(absolute));
  const repository = findRepositoryRoot(root);
  const inside = [parent, dirname(real)].every(
    (folder) => isPathInside(root, folder) && findRepositoryRoot(folder) === repository,
  );
  return { real, inside };
}

/**
 * The path, relative to `root`, of the first `.git` at any depth below the folder at `path`, or
 * undefined when there is none. Links are not followed, because removing the folder does not follow
 * them either.
 *
 * @param {string} root
 * @param {string} path
 * @returns {Promise<string | undefined>}
 */
export async function repositoryBelow(root, path) {
  for (const entry of await readdir(resolve(root, path), { withFileTypes: true })) {
    const inside = `${path}/${entry.name}`;
    // A file system that ignores case lets Git find `.GIT` too.
    if (entry.name.toLowerCase() === ".git") return inside;
    if (!entry.isDirectory()) continue;
    const found = await repositoryBelow(root, inside);
    if (found !== undefined) return found;
  }
  return undefined;
}
