// @ts-check
import { lstat, readlink, realpath } from "node:fs/promises";
import { basename, dirname, join, relative, resolve } from "node:path";

import { isPathInside } from "./utils/fs.js";

// The most links a chain may hold, as Linux's MAXSYMLINKS; a longer chain counts as a loop.
const MAX_LINK_HOPS = 40;

/**
 * The entry at `path` without following a link there, or undefined when nothing is there: a
 * missing entry, or a file where a folder on the way should be, which a write cannot pass either,
 * so the checks of that folder decide.
 *
 * @param {string} path
 */
async function entryAt(path) {
  try {
    return await lstat(path);
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "ENOENT" || code === "ENOTDIR") return undefined;
    throw error;
  }
}

/**
 * Where a write to the link at `link` lands, found as the file system finds it: each link's target
 * is resolved against the real folder of that link, so a `..` in a target, or a folder on the way
 * that is a link, leads where the write would go. The chain is followed to the first entry that is
 * not a link, which the write changes, or to the first one that is missing in a folder that exists,
 * which the write creates. The write follows the link without creating folders, so a chain that
 * loops, or whose last entry is missing together with its folder, such as a target below a dangling
 * folder link, is unreachable: the write would fail with the code given.
 *
 * @param {string} link Absolute path of a symbolic link.
 * @returns {Promise<{ target: string, destination: string, exists: boolean } | { target: string, unreachable: string }>}
 *   `target` is the link's own target resolved against the real path of the link's folder, and
 *   `destination` is the real path where the chain ends.
 */
async function linkDestination(link) {
  const target = resolve(await realpath(dirname(link)), await readlink(link));
  let current = target;
  try {
    // `link` itself is the first link, so a chain of MAX_LINK_HOPS links ends at the entry that
    // the last of these iterations reaches.
    for (let hop = 1; hop <= MAX_LINK_HOPS; hop += 1) {
      /** @type {import("node:fs").Stats | undefined} */
      let stats;
      try {
        stats = await lstat(current);
      } catch (error) {
        if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") throw error;
      }
      // A missing folder, or a dangling link to one, makes this throw ENOENT.
      const folder = await realpath(dirname(current));
      if (!stats?.isSymbolicLink()) {
        return {
          target,
          destination: join(folder, basename(current)),
          exists: stats !== undefined,
        };
      }
      current = resolve(folder, await readlink(current));
    }
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "ELOOP" || code === "ENOENT" || code === "ENOTDIR") {
      return { target, unreachable: code };
    }
    throw error;
  }
  return { target, unreachable: "ELOOP" };
}

/**
 * #1239 (owner decision of 2026-11-30): stops before a command writes anything when one of the
 * files it writes is a symbolic link that leads outside the project, or a dangling link whose
 * missing target would be created outside it. A link that leads to a file inside the project, such
 * as AGENTS.md linked to CLAUDE.md, is followed, so the write changes or creates that file. A link
 * that the write could not follow, such as a loop or a link to a file in a missing folder, is
 * refused too, because the write would fail partway through the run. The folders on the way to each file must already have been checked by
 * `refuseLinkedArtifactFolders`, so only the file itself can be a link here. The project is the
 * working folder, and it is compared by its real path, so an alias of it, such as /var for
 * /private/var on macOS, is still the project. The messages name each link by its project path, as
 * the folder refusals of #1193, #1231, and #1238 do.
 *
 * @param {string[]} files Project paths of the files the command writes.
 */
export async function refuseFileLinksOutsideProject(files) {
  const projectRoot = await realpath(resolve("."));
  for (const file of files) {
    const path = resolve(file);
    if (!(await entryAt(path))?.isSymbolicLink()) continue;

    const link = relative(resolve("."), path);
    const resolved = await linkDestination(path);
    if ("unreachable" in resolved) {
      throw Object.assign(
        new Error(
          `Calavera does not write through the symbolic link ${link}, because its target ${resolved.target} does not lead to a file, or to a folder where Calavera could create one (${resolved.unreachable}). ${fileLinkRemedy(link)}`,
        ),
        { code: resolved.unreachable },
      );
    }
    if (!isPathInside(projectRoot, resolved.destination)) {
      throw new Error(fileLinkRefusal(link, resolved));
    }
  }
}

/**
 * The message that refuses to write through the file link `link`, whose chain ends outside the
 * project.
 *
 * @param {string} link
 * @param {{ target: string, destination: string, exists: boolean }} resolved
 */
function fileLinkRefusal(link, { target, destination, exists }) {
  const where = destination === target ? target : `${target}, which leads to ${destination},`;
  const why = exists
    ? "is outside the project"
    : `does not exist and is outside the project, so writing ${link} would create it there`;
  return `Calavera does not write through the symbolic link ${link}, because its target ${where} ${why}. ${fileLinkRemedy(link)}`;
}

/** @param {string} link */
function fileLinkRemedy(link) {
  return `Replace ${link} with a real file, or point it at a file inside the project, then run the command again.`;
}
