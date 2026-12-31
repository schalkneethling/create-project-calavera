// @ts-check
import { lstat, readdir, readlink, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";

import { isPathInside } from "./utils/fs.js";

// The most links the walk follows for one write, folder links included, so a loop ends. The file
// system has its own limit, which it applies the same way: 40 on Linux and 32 on macOS.
// `linkDestination` asks the file system for its own answer first.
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
    if (code === "EACCES") {
      // A folder on the way cannot be searched, so nothing can tell where a write there would
      // land. The check stops before any write and says which file and what to do, keeping the
      // code and the error.
      const file = relative(resolve("."), path);
      throw Object.assign(
        new Error(
          `Calavera cannot check ${file} (EACCES), because it cannot search a folder on the way to it. Give your user permission to search that folder, or remove it, then run the command again.`,
          { cause: error },
        ),
        { code },
      );
    }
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
 * An error with a file system code, for a chain that `follow` cannot pass, as the write could not.
 *
 * @param {string} code
 * @param {string} path
 */
function unreachableAt(code, path) {
  return Object.assign(new Error(`${code}: cannot follow ${path}`), { code, path });
}

/**
 * Follows `path`, an absolute path whose `..` segments are not collapsed, the way the file system
 * does for a write: one name at a time from the root, following every link on the way and the
 * link at the last name too. A `..` therefore leaves the folder that the file system reached, so
 * after a folder link it leaves the folder that the link leads to. Every entry that the walk looks
 * at, each link included, is added to `visited`, so the
 * caller can tell which paths decide where the write lands (#1239, review of #1432). The walk
 * enters every folder on the way, so a path below a folder always comes after that folder. A missing
 * folder on the way, or a file used as a folder, stops the walk with ENOENT or ENOTDIR, as the
 * write would stop.
 *
 * @param {string} path
 * @param {string[]} visited
 * @param {{ hops: number }} budget The links followed so far, so a loop ends.
 * @returns {Promise<{ entry: string, stats: import("node:fs").Stats | undefined }>}
 *   `entry` is the path of the first entry that is not a link, with every folder on its way real,
 *   and `stats` is undefined when it is missing from a folder that exists.
 */
async function follow(path, visited, budget) {
  const names = path.split(sep);
  /** @type {string} A real folder: no link is on its path. */
  let folder = sep;
  for (const [index, name] of names.entries()) {
    const last = index === names.length - 1;
    // `folder` holds no link, so `join` applies a `..` the way the file system does: it names the
    // real parent, which the walk entered on its way to `folder`. An empty name, from a leading or
    // doubled separator, and `.` name `folder` itself.
    const entry = join(folder, name);
    visited.push(entry);
    /** @type {import("node:fs").Stats} */
    let stats;
    try {
      stats = await lstat(entry);
    } catch (error) {
      if (last && /** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") {
        return { entry, stats: undefined };
      }
      throw error;
    }
    if (stats.isSymbolicLink()) {
      budget.hops += 1;
      if (budget.hops > MAX_LINK_HOPS) throw unreachableAt("ELOOP", entry);
      const reached = await follow(joinTarget(folder, await readlinkUtf8(entry)), visited, budget);
      if (last) return reached;
      if (reached.stats === undefined) throw unreachableAt("ENOENT", reached.entry);
      if (!reached.stats.isDirectory()) throw unreachableAt("ENOTDIR", reached.entry);
      folder = reached.entry;
    } else if (last) {
      return { entry, stats };
    } else if (stats.isDirectory()) {
      folder = entry;
    } else {
      throw unreachableAt("ENOTDIR", entry);
    }
  }
  // Not reached: the last name returns above.
  throw unreachableAt("ENOENT", path);
}

/**
 * Where a write to the link at `link` lands, found as the file system finds it, with `follow`. The
 * chain is followed to the first entry that is not a link, which the write changes, or to the
 * first one that is missing in a folder that exists, which the write creates. The write follows
 * the link without creating folders, so a chain that loops, or whose last entry is missing together
 * with its folder, such as a target below a dangling folder link, is unreachable: the write would
 * fail with the code given, and `cause` is the error that stopped the walk. A name on the way that
 * is not valid UTF-8 is unreachable too, with EILSEQ.
 *
 * @param {string} link Absolute path of a symbolic link.
 * @returns {Promise<{ target: string, destination: string, kind: "file" | "missing" | "other", visited: string[] } | { target: string, unreachable: string, cause?: unknown }>}
 *   `target` is the link's own target joined onto the real path of the link's folder, and
 *   `destination` is the real path where the chain ends. `kind` is what is there: a regular file,
 *   nothing, or something a file write cannot change, such as a folder. `visited` holds every path
 *   the walk looked at, from the root.
 */
async function linkDestination(link) {
  // Shown when the link's own target cannot be read as UTF-8.
  let target = link;
  try {
    target = joinTarget(await realpathUtf8(dirname(link)), await readlinkUtf8(link));
    // The file system follows the whole chain for this call as it would for the write, so a chain
    // with more links than it follows fails here with ELOOP, although the walk below, which counts
    // the links it follows itself, could reach its end. A missing destination is the walk's to
    // decide.
    await stat(link).catch((/** @type {NodeJS.ErrnoException} */ error) => {
      if (error.code !== "ENOENT") throw error;
    });
    /** @type {string[]} */
    const visited = [];
    const { entry, stats } = await follow(link, visited, { hops: 0 });
    // The walk keeps each name as the targets spell it, so the folder is named by its real path,
    // which on a file system that ignores letter case is the spelling it holds.
    const folder = stats?.isDirectory() ? entry : dirname(entry);
    const real = await realpathUtf8(folder);
    return {
      target,
      destination: folder === entry ? real : join(real, basename(entry)),
      kind: stats === undefined ? "missing" : stats.isFile() ? "file" : "other",
      visited,
    };
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "ELOOP" || code === "ENOENT" || code === "ENOTDIR" || code === "EILSEQ") {
      return { target, unreachable: code, cause: error };
    }
    throw error;
  }
}

/**
 * A key that names the same path however the file system spells it: a file system that ignores
 * letter case, or Unicode normalization, as macOS does by default, finds the same entry under
 * several spellings. On a file system that tells them apart, this treats two paths that differ only
 * in letter case as one, which can only refuse more.
 *
 * @param {string} path
 */
function pathKey(path) {
  return path.normalize("NFC").toLowerCase();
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
 * A link is resolved as the project is now, so a run whose own writes change where a link leads
 * would write somewhere this check did not see (review of #1432). When `replacedFolders` is given,
 * `files` must be every file the run writes, and the check also refuses a link whose chain leads
 * to or through another of `files`, to where another one of them leads, or into one of
 * `replacedFolders`, which the run removes and creates again. Every other write leaves the paths
 * that the chain passes as they were. The same applies to a link among `readFiles`, files whose
 * text decides what the run writes, such as an AGENTS.md that already holds
 * the Calavera section, so a write cannot change that text partway through the run either. Such a link may
 * lead outside the project, because nothing is written through it.
 *
 * @param {string[]} files Project paths of the files the command writes.
 * @param {{ replacedFolders?: string[], readFiles?: string[], root?: string }} [options] `root` is
 *   the project folder when it is not the working folder.
 */
export async function refuseFileLinksOutsideProject(
  files,
  { replacedFolders, readFiles = [], root = "." } = {},
) {
  const projectRoot = await realpath(resolve(root));
  /** @type {{ link: string, visited: string[], destination: string }[]} */
  const followed = [];
  /**
   * The paths that the run's writes change, each with the file whose write changes it, or none for
   * a replaced folder. A chain into a replaced folder enters the folder itself first, so matching
   * the folder's own path is enough.
   *
   * @type {{ path: string, file?: string }[]}
   */
  const written = [];
  for (const file of files) {
    const path = resolve(root, file);
    written.push({ path: join(projectRoot, relative(resolve(root), path)), file });
    const entry = await entryAt(path);
    // In a check of the whole run, a folder where a file goes is refused too, because the write
    // would fail after earlier writes (review of #1432). A link is checked below.
    if (replacedFolders !== undefined && entry !== undefined && !entry.isSymbolicLink()) {
      if (!entry.isFile()) {
        throw new Error(
          `Calavera cannot write ${relative(resolve(root), path)}, because it is not a regular file. Move it away, then run the command again.`,
        );
      }
    }
    if (!entry?.isSymbolicLink()) continue;

    const link = relative(resolve(root), path);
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
    written.push({ path: resolved.destination, file });
    followed.push({ link: file, visited: resolved.visited, destination: resolved.destination });
  }
  if (replacedFolders === undefined) return;

  for (const file of readFiles) {
    const path = resolve(root, file);
    if (!(await entryAt(path))?.isSymbolicLink()) continue;
    const resolved = await linkDestination(path);
    // A read that cannot follow the link fails with a message that names the file.
    if ("visited" in resolved) {
      followed.push({ link: file, visited: resolved.visited, destination: resolved.destination });
    }
  }

  // The folders the run creates on the way to the files it writes, such as .agents or .calavera.
  // A link that leads to one of them leads to a folder once the run has created it, so its write,
  // or the read before it, would fail after earlier writes. Passing through one of them is
  // allowed: a real folder the run creates is the folder the chain would find.
  const createdFolders = new Set(
    [...files, ...replacedFolders].flatMap((file) => {
      const folders = [];
      for (let folder = dirname(relative(resolve(root), resolve(root, file))); folder !== ".";) {
        folders.push(pathKey(join(projectRoot, folder)));
        folder = dirname(folder);
      }
      return folders;
    }),
  );
  for (const { link, destination } of followed) {
    if (createdFolders.has(pathKey(destination))) {
      throw new Error(
        throughRefusal(
          relative(resolve(root), resolve(root, link)),
          relative(projectRoot, destination),
        ),
      );
    }
  }

  for (const folder of replacedFolders) written.push({ path: join(projectRoot, folder) });
  for (const { link, visited } of followed) {
    // A link's own path and where it leads are what its own write changes.
    const others = written.filter(({ file }) => file !== link);
    for (const key of visited.map(pathKey)) {
      const hit = others.find(({ path }) => key === pathKey(path));
      if (hit !== undefined) {
        throw new Error(
          throughRefusal(
            relative(resolve(root), resolve(root, link)),
            relative(projectRoot, hit.path),
          ),
        );
      }
    }
  }
}

/**
 * The message that refuses to write through the file link `link`, whose chain leads to or through
 * `through`, a project path that the run writes or replaces itself.
 *
 * @param {string} link
 * @param {string} through
 */
function throughRefusal(link, through) {
  return `Calavera does not write through the symbolic link ${link}, because it leads to or through ${through}, which this run writes or creates too, so the run's own writes could change where ${link} leads. Replace ${link} with a real file, or point it at a file that the run does not write, then run the command again.`;
}

/**
 * Review of #1432: stops before a run replaces `folder`, the project path of a folder that it
 * removes and creates again, such as the bootstrap's skill folder, when a symbolic link is inside
 * it. Removing the folder removes the link, and the folders the copy creates in its place are real,
 * so a path through the link would lead somewhere else partway through the run. A missing folder
 * holds no link.
 *
 * @param {string} folder
 */
export async function refuseLinksInsideReplacedFolder(folder) {
  /** @type {import("node:fs").Dirent[]} */
  let entries;
  try {
    entries = await readdir(folder, { withFileTypes: true, recursive: true });
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return;
    throw error;
  }
  const link = entries.find((entry) => entry.isSymbolicLink());
  if (link !== undefined) {
    const path = relative(resolve("."), join(link.parentPath, link.name));
    throw new Error(
      `Calavera does not replace ${folder} while it holds the symbolic link ${path}, because the copy removes that link, so a path through it would lead somewhere else partway through the run. Remove ${path}, then run the command again.`,
    );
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
