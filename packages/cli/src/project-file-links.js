// @ts-check
import { lstat, readlink, realpath, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { isPathInside } from "./utils/fs.js";

// The most links the check follows one at a time, so a loop ends. The file system has its own
// limit, which it applies to every link it meets for one write, folder links included: 40 on Linux
// and 32 on macOS. `linkDestination` asks the file system for its own answer first.
const MAX_LINK_HOPS = 40;

/**
 * `bytes`, a name the file system returned, decoded as UTF-8. Node.js would decode a name that is
 * not valid UTF-8 into a different name, so the check would follow a different chain than the
 * write; such a name is refused with EILSEQ, the file system's code for an illegal byte sequence.
 *
 * @param {Buffer} bytes
 */
function utf8Name(bytes) {
  const name = bytes.toString("utf8");
  if (!Buffer.from(name, "utf8").equals(bytes)) {
    throw Object.assign(
      new Error(`The name ${name} is not valid UTF-8, so Calavera cannot check where it leads.`),
      { code: "EILSEQ" },
    );
  }
  return name;
}

/** @param {string} path */
async function readlinkUtf8(path) {
  return utf8Name(await readlink(path, { encoding: "buffer" }));
}

/** @param {string} path */
async function realpathUtf8(path) {
  return utf8Name(await realpath(path, { encoding: "buffer" }));
}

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
 * `text`, a link's target as `readlink` returns it, joined onto `folder`, the real folder of that
 * link, without collapsing any `..`. The file system follows each folder link on the way before it
 * applies the `..` after it, so `sub/..`, where `sub` is a folder link, is the parent of the folder
 * that `sub` leads to, not the folder that holds `sub`. `path.resolve` and `path.join` would
 * collapse `sub/..` as text and name the wrong folder.
 *
 * @param {string} folder
 * @param {string} text
 */
function joinTarget(folder, text) {
  return isAbsolute(text) ? text : `${folder}${sep}${text}`;
}

/**
 * The entry that `path`, an absolute path whose `..` segments are not collapsed, names, and what is
 * there, without following a link at its last segment. The file system resolves `path` itself, so
 * a `..` after a folder link leaves the folder that the link leads to, and a `..` after a file
 * fails with ENOTDIR, as the write would. `realpath` then only names the folder that the file
 * system reached; it is not used to check the path, because on macOS it accepts a `..` after a
 * file. A last `.` or `..`, or a trailing separator, names a folder: `lstat` follows a link before
 * a trailing separator, and `join` applies a last `..` to a real folder, which is its real parent.
 *
 * @param {string} path
 * @returns {Promise<{ entry: string, stats: import("node:fs").Stats | undefined }>}
 *   `stats` is undefined when the last segment is missing from a folder that exists.
 */
async function physicalEntry(path) {
  const end = path.lastIndexOf(sep) + 1;
  /** @type {import("node:fs").Stats | undefined} */
  let stats;
  try {
    stats = await lstat(path);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") throw error;
  }
  // A missing folder, or a dangling link to one, makes this throw ENOENT. The folder part keeps its
  // trailing separator, so a target at the root resolves "/", not "".
  return { stats, entry: join(await realpathUtf8(path.slice(0, end)), path.slice(end)) };
}

/**
 * Where a write to the link at `link` lands, found as the file system finds it: each link's target
 * is joined onto the real folder of that link, and each folder on the way is resolved by the file
 * system, so a `..` in a target, or a folder on the way that is a link, leads where the write would
 * go. The chain is followed to the first entry that is not a link, which the write changes, or to
 * the first one that is missing in a folder that exists, which the write creates. The write
 * follows the link without creating folders, so a chain that loops, or whose last entry is missing
 * together with its folder, such as a target below a dangling folder link, is unreachable: the
 * write would fail with the code given, and `cause` is the file system's error, when there is one.
 * A name on the way that is not valid UTF-8 is unreachable too, with EILSEQ.
 *
 * @param {string} link Absolute path of a symbolic link.
 * @returns {Promise<{ target: string, destination: string, kind: "file" | "missing" | "other" } | { target: string, unreachable: string, cause?: unknown }>}
 *   `target` is the link's own target joined onto the real path of the link's folder, and
 *   `destination` is the real path where the chain ends. `kind` is what is there: a regular file,
 *   nothing, or something a file write cannot change, such as a folder.
 */
async function linkDestination(link) {
  // Shown when the link's own target cannot be read as UTF-8.
  let target = link;
  try {
    target = joinTarget(await realpathUtf8(dirname(link)), await readlinkUtf8(link));
    // The file system follows the whole chain for this call as it would for the write, so a chain
    // with more links than it follows fails here with ELOOP, although the walk below, which follows
    // one link at a time, could reach its end. A missing destination is the walk's to decide.
    await stat(link).catch((/** @type {NodeJS.ErrnoException} */ error) => {
      if (error.code !== "ENOENT") throw error;
    });
    let current = target;
    // `link` itself is the first link, so a chain of MAX_LINK_HOPS links ends at the entry that
    // the last of these iterations reaches.
    for (let hop = 1; hop <= MAX_LINK_HOPS; hop += 1) {
      const { entry, stats } = await physicalEntry(current);
      if (!stats?.isSymbolicLink()) {
        return {
          target,
          destination: entry,
          kind: stats === undefined ? "missing" : stats.isFile() ? "file" : "other",
        };
      }
      current = joinTarget(dirname(entry), await readlinkUtf8(entry));
    }
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "ELOOP" || code === "ENOENT" || code === "ENOTDIR" || code === "EILSEQ") {
      return { target, unreachable: code, cause: error };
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
 * refused too, because the write would fail partway through the run, and so is a link that leads
 * to a folder, or to anything else that is not a regular file. The folders on the way to each file
 * must already have been checked by `refuseLinkedArtifactFolders`, so only the file itself can be a
 * link here. The project is the working folder, and it is compared by its real path, so an alias
 * of it, such as /var for /private/var on macOS, is still the project. The messages name each link
 * by its project path, as the folder refusals of #1193, #1231, and #1238 do.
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
      const why =
        resolved.unreachable === "EILSEQ"
          ? "a name on the way to where it leads is not valid UTF-8, so Calavera cannot check that it stays inside the project"
          : `its target ${resolved.target} does not lead to a file, or to a folder where Calavera could create one (${resolved.unreachable})`;
      throw Object.assign(
        new Error(
          `Calavera does not write through the symbolic link ${link}, because ${why}. ${fileLinkRemedy(link)}`,
          { cause: resolved.cause },
        ),
        { code: resolved.unreachable },
      );
    }
    if (!isPathInside(projectRoot, resolved.destination)) {
      throw new Error(fileLinkRefusal(link, resolved));
    }
    // A write to a folder, or to anything else that is not a regular file, would fail partway
    // through the run, after other files had been written.
    if (resolved.kind === "other") {
      throw new Error(
        `Calavera does not write through the symbolic link ${link}, because its target ${targetPath(resolved)} is not a regular file. ${fileLinkRemedy(link)}`,
      );
    }
  }
}

/**
 * The link's target, and where its chain ends when that is somewhere else, for a refusal message.
 *
 * @param {{ target: string, destination: string }} resolved
 */
function targetPath({ target, destination }) {
  return destination === target ? target : `${target}, which leads to ${destination},`;
}

/**
 * The message that refuses to write through the file link `link`, whose chain ends outside the
 * project.
 *
 * @param {string} link
 * @param {{ target: string, destination: string, kind: string }} resolved
 */
function fileLinkRefusal(link, resolved) {
  const why =
    resolved.kind === "missing"
      ? `does not exist and is outside the project, so writing ${link} would create it there`
      : "is outside the project";
  return `Calavera does not write through the symbolic link ${link}, because its target ${targetPath(resolved)} ${why}. ${fileLinkRemedy(link)}`;
}

/** @param {string} link */
function fileLinkRemedy(link) {
  return `Replace ${link} with a real file, or point it at a file inside the project, then run the command again.`;
}
