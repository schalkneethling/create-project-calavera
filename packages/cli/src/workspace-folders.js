// @ts-check
// Which folders form one project (ADR-0033, Decision 2): the folders connected by "a workspace root
// lists this folder as a member". The search follows that relation up and down, so it gives the same
// folders whichever of them it starts in.
import { access, constants, glob, readFile, realpath } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";

import { parse as parseYAML } from "yaml";

import { firstLinkedFolder } from "./artifact-lifecycle.js";
import { CONFIG_FILE } from "./project-local-commands.js";
import { LOCK_PATH, STATE_PATH, TRANSACTION_PATH } from "./record-paths.js";
import { findRepositoryRoot, isUnreachableGitEntry } from "./repository-root.js";
import { JSONParseError, isPathBelow, parseJSON } from "./utils/fs.js";
import { isPlainObject } from "./utils/guards.js";

const PNPM_WORKSPACE_FILE = "pnpm-workspace.yaml";
/**
 * The files whose presence means that a folder holds something of Calavera's (ADR-0033, Decision 2): the
 * state, the lock, the recipe, and a pending transaction, whose recovery can bring one of them back.
 */
export const RECORD_FILES = [STATE_PATH, LOCK_PATH, CONFIG_FILE, TRANSACTION_PATH];
/** A folder that a pattern matches is a member when it holds one of these. */
const MEMBER_FILES = ["package.json", ...RECORD_FILES];
/** The folder of the records, which can be all that makes a folder a member. */
const RECORDS_FOLDER = dirname(STATE_PATH);

/**
 * The folders that workspace patterns include and exclude, as glob patterns relative to the workspace
 * root.
 *
 * @param {string[]} patterns
 */
function folderGlobs(patterns) {
  /** @type {string[]} */
  const included = [];
  /** @type {string[]} */
  const excluded = ["**/node_modules/**"];

  for (const pattern of patterns) {
    const negation = pattern.match(/^!+/)?.[0] ?? "";
    const cleaned = pattern
      .slice(negation.length)
      .replace(/^\.?\/+/, "")
      .replace(/\/+$/, "");
    (negation.length % 2 === 1 ? excluded : included).push(cleaned);
  }
  return { included, excluded };
}

/**
 * The `package.json` of each workspace member, relative to the workspace root `directory`.
 * Members are found as npm's `@npmcli/map-workspaces` and pnpm find them: each pattern names
 * directories holding a `package.json`; a pattern starting with an odd number of `!` excludes
 * directories, and a leading `./` or `/` is ignored. `node_modules` is never searched. Unlike npm,
 * an exclusion applies whatever its position in the list.
 *
 * @param {string} directory
 * @param {string[]} patterns
 * @returns {AsyncGenerator<string>}
 */
export async function* workspaceMemberManifests(directory, patterns) {
  const { included, excluded } = folderGlobs(patterns);
  yield* glob(
    included.map((pattern) => `${pattern}/package.json`),
    { cwd: directory, exclude: excluded },
  );
}

/**
 * The folders that the patterns match, as absolute paths: each one that holds one of `MEMBER_FILES`,
 * and `created` when they match it.
 *
 * @param {string} directory
 * @param {string[]} patterns
 * @param {string | undefined} created A folder that gets its `package.json` later.
 * @returns {Promise<Set<string>>}
 */
async function workspaceMembers(directory, patterns, created) {
  const { included, excluded } = folderGlobs(patterns);
  const options = { cwd: directory, exclude: excluded };
  /** @type {Set<string>} */
  const members = new Set();
  const files = included.flatMap((pattern) => MEMBER_FILES.map((file) => `${pattern}/${file}`));
  for await (const path of glob(files, options)) {
    const absolute = resolve(directory, path);
    const file = MEMBER_FILES.find((name) => absolute.endsWith(join(sep, name)));
    if (file !== undefined) members.add(absolute.slice(0, -join(sep, file).length));
  }
  if (created !== undefined && isPathBelow(directory, created)) {
    for await (const path of glob(included, options)) {
      // The real path, because a file system that ignores case matches other spellings too.
      const match = resolve(directory, path);
      if ((await realpath(match).catch(() => undefined)) === created) members.add(match);
    }
  }
  return members;
}

/**
 * The patterns that a pattern with alternatives in braces stands for, so that each one can be split at
 * its slashes.
 *
 * @param {string} pattern
 * @returns {string[]}
 */
function expandBraces(pattern) {
  const [braces, list] = pattern.match(/\{([^{}]*,[^{}]*)\}/) ?? [];
  if (braces === undefined || list === undefined) return [pattern];
  return list.split(",").flatMap((option) => expandBraces(pattern.replace(braces, () => option)));
}

/** A folder that the search met and could not read. */
class UnreadableFolderError extends Error {
  /**
   * @param {string} directory
   * @param {Error} cause
   */
  constructor(directory, cause) {
    super(
      `Calavera cannot tell which folders belong to this workspace, because ${directory} cannot be read: ${cause.message}`,
      { cause },
    );
    this.directory = directory;
    /** Why, without the name of the folder, for a report that names it. */
    this.reason = `it cannot be read: ${cause.message}`;
  }
}

/**
 * An error for each folder that this process may not read, among the workspace root `directory`, the
 * folders that the patterns match, the `.calavera` in each, and those on the way to a match. `glob`
 * skips such a folder without an error, so a member in it goes unseen. A path that leads out of the root is left out, and so is a
 * folder below another one with an error. Nothing else is: an exception that is wrong once makes a
 * managed project read as not managed.
 *
 * @param {string} directory
 * @param {string[]} patterns
 * @returns {Promise<Map<string, UnreadableFolderError>>} The error of each folder, by its path.
 */
async function unreadableFolderErrors(directory, patterns) {
  const { included, excluded } = folderGlobs(patterns);
  const steps = included.flatMap(expandBraces).flatMap((pattern) => {
    const segments = [...pattern.split("/"), RECORDS_FOLDER];
    return segments.map((_, index) => segments.slice(0, index + 1).join("/"));
  });
  /** @type {Map<string, UnreadableFolderError>} */
  const errors = new Map();
  /** @param {string} path */
  const check = (path) =>
    access(path, constants.R_OK | constants.X_OK).catch((cause) => {
      errors.set(path, new UnreadableFolderError(path, cause));
    });
  await check(directory);
  const options = { cwd: directory, exclude: excluded, withFileTypes: /** @type {const} */ (true) };
  for await (const entry of glob([...new Set(steps)], options)) {
    if (!entry.isDirectory()) continue;
    const path = join(entry.parentPath, entry.name);
    // The path cannot be checked below a folder that can be listed but not entered.
    const reason = await outsidePathReason(directory, path).catch(() => undefined);
    if (reason === undefined) await check(path);
  }
  const paths = [...errors.keys()];
  return new Map([...errors].filter(([path]) => !paths.some((above) => isPathBelow(above, path))));
}

/**
 * The member patterns in a list a workspace file holds, or nothing when it lists none.
 *
 * @param {unknown} listed
 * @returns {string[] | undefined}
 */
export function memberPatternsIn(listed) {
  const patterns = Array.isArray(listed)
    ? listed.filter((pattern) => typeof pattern === "string" && pattern.trim() !== "")
    : [];
  return patterns.length > 0 ? patterns : undefined;
}

/** A workspace file that exists and cannot be read or parsed. */
class WorkspaceFileError extends Error {}

/**
 * The parsed text of a workspace file, or undefined when there is none. Throws a `WorkspaceFileError`
 * for a file that exists and cannot be read or parsed.
 *
 * @param {string} path
 * @param {(text: string) => unknown} parse
 * @returns {Promise<unknown>}
 */
async function readWorkspaceFile(path, parse) {
  try {
    return parse(await readFile(path, "utf8"));
  } catch (error) {
    const { code, message } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "ENOENT") return undefined;
    // The JSON error names the path again and ends with a remedy, which the caller gives.
    const problem = error instanceof JSONParseError ? error.problem : message;
    throw new WorkspaceFileError(
      `Calavera cannot tell which folders belong to this workspace, because ${path} cannot be read or parsed: ${problem}`,
      { cause: error },
    );
  }
}

/**
 * Parses a `pnpm-workspace.yaml`. The parser's own message quotes the lines around the error, so the
 * error names only its code and place.
 *
 * @param {string} text
 */
function parseWorkspaceYAML(text) {
  try {
    return parseYAML(text);
  } catch (error) {
    const { code, linePos } =
      /** @type {{ code?: string, linePos?: { line: number, col: number }[] }} */ (error);
    const [start] = linePos ?? [];
    throw new Error(
      `YAML error ${code ?? "of an unknown kind"}${start ? ` at line ${start.line}, column ${start.col}` : ""}.`,
    );
  }
}

/**
 * The member patterns of the workspace root `directory`, for any package manager, or nothing when it
 * is none: `packages` in `pnpm-workspace.yaml` first, then `workspaces` in `package.json`.
 *
 * @param {string} directory
 * @returns {Promise<string[] | undefined>}
 */
async function memberPatterns(directory) {
  const pnpm = await readWorkspaceFile(join(directory, PNPM_WORKSPACE_FILE), parseWorkspaceYAML);
  const patterns = memberPatternsIn(isPlainObject(pnpm) ? pnpm.packages : undefined);
  if (patterns) return patterns;
  const path = join(directory, "package.json");
  const manifest = await readWorkspaceFile(path, (text) => parseJSON(text, path));
  const workspaces = isPlainObject(manifest) ? manifest.workspaces : undefined;
  return memberPatternsIn(isPlainObject(workspaces) ? workspaces.packages : workspaces);
}

/**
 * Why the path of `member`, which the workspace root `root` lists, leads out of its project, or
 * undefined when it does not. This needs no permission for `member` itself.
 *
 * @param {string} root
 * @param {string} member
 * @returns {Promise<string | undefined>}
 */
async function outsidePathReason(root, member) {
  if (!isPathBelow(root, member)) return "it is not below the workspace root that lists it";
  const link = await firstLinkedFolder([relative(root, member)], root);
  if (link !== null) {
    return `the symbolic link ${relative(root, link).split(sep).join("/")} leads to it`;
  }
}

/**
 * Why `member`, which the workspace root `root` lists, is not part of its project, or undefined when
 * it is.
 *
 * @param {string} root
 * @param {string} member
 * @returns {Promise<string | undefined>}
 */
async function outsideReason(root, member) {
  const reason = await outsidePathReason(root, member);
  if (reason !== undefined) return reason;
  return findRepositoryRoot(member) === findRepositoryRoot(root)
    ? undefined
    : "it belongs to another Git repository, such as a submodule";
}

/**
 * @typedef {object} ProjectFolders The folders of one project, as real, absolute paths.
 * @property {string} root The folder that holds all the others.
 * @property {string[]} folders Every folder, in the order of their paths, with `root` last.
 * @property {{ directory: string, reason: string }[]} outside The folders a workspace root of the
 *   project lists that are not part of it, each with the reason.
 * @property {Error[]} unreadable The workspace files that exist and cannot be read or parsed, each with
 *   its path in the message. The folders they list are missing here, so the caller decides whether it
 *   can go on.
 * @property {UnreadableFolderError[]} unreadableFolders The folders that the search met and could not read, each with
 *   its path in the message: a workspace root, a folder that one lists, or one on the way there. They
 *   can hide members too, also when the root that lists them does not list `directory`.
 */

/**
 * Finds the folders of the project that `directory` belongs to. A folder is a member of a root only
 * when it lies below that root, no symbolic link leads to it, and both are in the same Git
 * repository, and when it holds a `package.json` or a record of Calavera's.
 *
 * @param {string} directory
 * @param {{ createsManifest?: boolean }} [options] `createsManifest` when the caller is about to create
 *   the `package.json` of `directory`, which can make it a member.
 * @returns {Promise<ProjectFolders>}
 */
export async function findProjectFolders(directory, { createsManifest = false } = {}) {
  const start = await realpath(directory);
  /** @type {Error[]} */
  const unreadable = [];
  /** @type {Map<string, UnreadableFolderError>} By path, because two roots can list the same folder. */
  const unreadableFolders = new Map();
  /** @type {Map<string, Promise<Set<string>>>} The members of each folder read so far. */
  const read = new Map();
  /** @type {Map<string, Map<string, string>>} For each root, the folders it lists that are outside. */
  const rejected = new Map();
  /** @param {string} root */
  const membersOf = (root) => {
    const known = read.get(root);
    if (known) return known;
    const members = (async () => {
      /** @type {Set<string>} */
      const found = new Set();
      const patterns = await memberPatterns(root).catch((error) => {
        if (!(error instanceof WorkspaceFileError)) throw error;
        unreadable.push(error);
      });
      if (!patterns) return found;
      for (const [path, error] of await unreadableFolderErrors(root, patterns)) {
        unreadableFolders.set(path, error);
      }
      /** @type {Map<string, string>} */
      const outside = new Map();
      rejected.set(root, outside);
      const created = createsManifest ? start : undefined;
      for (const member of await workspaceMembers(root, patterns, created)) {
        try {
          const real = await realpath(member);
          const reason = await outsideReason(root, member);
          if (reason === undefined) found.add(real);
          else outside.set(real, reason);
        } catch (error) {
          if (!isUnreachableGitEntry(error)) throw error;
          unreadableFolders.set(
            member,
            new UnreadableFolderError(member, /** @type {Error} */ (error)),
          );
        }
      }
      return found;
    })();
    read.set(root, members);
    return members;
  };

  const folders = new Set([start]);
  // A Set visits what is added while the loop runs, so this follows the relation to its end.
  for (const folder of folders) {
    for (const member of await membersOf(folder)) folders.add(member);
    const repository = findRepositoryRoot(folder);
    for (let above = dirname(folder); above !== dirname(above); above = dirname(above)) {
      if (findRepositoryRoot(above) !== repository) break;
      if ((await membersOf(above)).has(folder)) folders.add(above);
    }
  }

  // Each folder holds, or lies in, the folder it was found through, so one of them holds all.
  const root = [...folders].reduce((a, b) => (isPathBelow(b, a) ? b : a));
  const byPath = (/** @type {string} */ a, /** @type {string} */ b) => (a < b ? -1 : 1);
  const outside = new Map([...folders].flatMap((folder) => [...(rejected.get(folder) ?? [])]));
  return {
    root,
    folders: [...[...folders].filter((folder) => folder !== root).sort(byPath), root],
    // A workspace may list its own root, which is not below itself.
    outside: [...outside]
      .filter(([folder]) => !folders.has(folder))
      .sort(([a], [b]) => byPath(a, b))
      .map(([folder, reason]) => ({ directory: folder, reason })),
    unreadable,
    unreadableFolders: [...unreadableFolders.values()],
  };
}
