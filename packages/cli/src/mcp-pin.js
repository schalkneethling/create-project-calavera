// @ts-check
// ADR-0025, Decision 9: `--init` pins the Calavera MCP server to the release that wrote the
// configuration, so an agent whose configuration still pins an earlier release calls that
// release's `apply_recipe`, which can undo what this release does, such as keeping the package.json
// scripts the person changed. No release can stop an earlier one from writing, so the dry run, the
// apply summary, and `doctor` warn once, naming the pinned version and the file that pins it.
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import { dirname } from "node:path";

import { parse as parseJsonc } from "jsonc-parser";
import semver from "semver";
import { parse as parseToml } from "smol-toml";

import { firstLinkedFolder } from "./artifact-lifecycle.js";
import { isPathInside } from "./utils/fs.js";
import { isPlainObject } from "./utils/guards.js";
import { withoutBom } from "./utils/json-edit.js";
import { repeatedKeyProblem } from "./utils/json-rewrite.js";
import {
  calaveraMcpEntries,
  codexEntryUpdatable,
  isCalaveraMcpEntry,
  isOpenCodeServerContainer,
  openCodeEntriesIn,
  openCodeMcpLocations,
  projectMcpConfigPath,
} from "./utils/mcp-config.js";

/**
 * @typedef {import("./utils/mcp-config.js").McpLaunchCommand} McpLaunchCommand
 * @typedef {"claude-code" | "cursor" | "opencode" | "codex"} PinnedHarness
 * @typedef {{ path: string, harness: PinnedHarness, version: string, calaveraWritten: boolean }} EarlierMcpPin
 *   `calaveraWritten` is true when the entry is one a Calavera release wrote, in a file `--init`
 *   rewrites, so `--init --mcp-harness <harness>` updates its pin.
 * @typedef {{ path: string, reason: string }} UnreadableMcpConfig A file that exists but could
 *   not be read, with why: an error code, or that it is larger than the cap.
 */

/** The harnesses whose project MCP configuration `--init` writes, in the order `eject` reads them. */
const HARNESSES = /** @type {const} */ (["claude-code", "cursor", "opencode", "codex"]);
const PIN = /^create-project-calavera@(.+)$/;
// Far above any configuration --init writes, so a large or endless file is not read whole.
const MAX_CONFIG_BYTES = 1024 * 1024;

const LARGER_THAN_CAP = "larger than 1 MiB";

/**
 * The code of a file system error, such as `EACCES`, which names the failure without any text from
 * the file.
 *
 * @param {unknown} error
 */
function errorCode(error) {
  const code =
    isPlainObject(error) || error instanceof Error ? Reflect.get(error, "code") : undefined;
  return typeof code === "string" && /^E[A-Z0-9]+$/.test(code) ? code : "an unexpected error";
}

/**
 * The text of the regular file at `path`, read only when it stays inside the project, as
 * `--init` writes only there (review of PR #1446). A missing file and a link that leads nowhere or
 * out of the project are skipped without being opened. The resolved path is opened without
 * following a link and without blocking, and the opened file itself is checked, so nothing can
 * replace it between a check and the read: anything that is not a regular file, such as a folder,
 * a named pipe, or a device, and a link put in its place since the path was resolved, are skipped
 * without being read. A regular file is read up to `MAX_CONFIG_BYTES`, a cap that holds while it
 * reads, so a file that grows cannot be read whole. A file that cannot be read, or is larger than
 * the cap, is `unreadable`.
 *
 * `throughLinkedFolder` is true when a folder on the way to the file is a symbolic link, through
 * which `--init` does not write (#1193), so the warning names the edit by hand.
 *
 * @param {string} path
 * @param {string} projectRoot The project directory, with every link resolved.
 * @returns {Promise<{ text: string, throughLinkedFolder: boolean } | { unreadable: string } | undefined>}
 */
async function readConfigText(path, projectRoot) {
  let real;
  try {
    real = await realpath(path);
  } catch (error) {
    const code = errorCode(error);
    return code === "ENOENT" || code === "ENOTDIR" ? undefined : { unreadable: code };
  }
  if (!isPathInside(projectRoot, real)) return undefined;

  /** @type {import("node:fs/promises").FileHandle | undefined} */
  let handle;
  try {
    try {
      handle = await open(
        real,
        constants.O_RDONLY | (constants.O_NONBLOCK ?? 0) | (constants.O_NOFOLLOW ?? 0),
      );
    } catch (error) {
      // ELOOP: a link was put in its place after realpath, which a link is never followed past.
      const code = errorCode(error);
      if (code === "ELOOP" || code === "ENOENT") return undefined;
      throw error;
    }
    const opened = await handle.stat();
    if (!opened.isFile()) return undefined;
    if (opened.size > MAX_CONFIG_BYTES) return { unreadable: LARGER_THAN_CAP };
    const buffer = Buffer.alloc(MAX_CONFIG_BYTES + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    return length > MAX_CONFIG_BYTES
      ? { unreadable: LARGER_THAN_CAP }
      : {
          text: buffer.toString("utf8", 0, length),
          // A link at the file itself, to a file inside the project, is one --init writes through.
          // Each folder is checked with lstat, as --init checks it, so a folder whose name differs
          // only in capitals on a file system that ignores them is not taken for a link.
          throughLinkedFolder: (await firstLinkedFolder([dirname(path)])) !== null,
        };
  } catch (error) {
    return { unreadable: errorCode(error) };
  } finally {
    await handle?.close();
  }
}

/**
 * The `calavera` entries a harness file holds, each with whether a Calavera release wrote it, read
 * as `--init` reads the file: `.mcp.json` and `.cursor/mcp.json` as JSON under `mcpServers`,
 * `opencode.json` as JSON or, as OpenCode allows, with comments, under `mcp.servers` or, as 6.2.1
 * and earlier wrote it, directly under `mcp`, and `.codex/config.toml` as TOML under
 * `mcp_servers`. A file that does not parse holds none. An entry counts as one `--init` updates
 * only where `--init` would rewrite it: not in a JSON file with a repeated key, not in an
 * `opencode.json` with comments, a repeated key, an edited `calavera` entry beside it, or an
 * `mcp.servers` that is not an object of servers, and in `.codex/config.toml` only when its table
 * holds exactly the lines a release wrote and `--init` can replace them (`codexEntryUpdatable`).
 *
 * @param {PinnedHarness} harness
 * @param {string} text
 * @param {McpLaunchCommand[]} launches
 * @returns {{ entry: unknown, calaveraWritten: boolean }[]}
 */
function calaveraEntries(harness, text, launches) {
  /** @param {unknown} holder @param {unknown[]} written */
  const entryIn = (holder, written) =>
    isPlainObject(holder) && Object.hasOwn(holder, "calavera")
      ? [{ entry: holder.calavera, calaveraWritten: isCalaveraMcpEntry(holder.calavera, written) }]
      : [];
  try {
    if (harness === "codex") {
      const entries = calaveraMcpEntries(harness, launches);
      // Any launch command tells whether --init can replace the table: they differ only in values.
      const [launch] = launches;
      return entryIn(parseToml(text).mcp_servers, entries).map(({ entry, calaveraWritten }) => ({
        entry,
        calaveraWritten:
          calaveraWritten && launch !== undefined && codexEntryUpdatable(text, entries, launch),
      }));
    }
    if (harness !== "opencode") {
      const config = JSON.parse(withoutBom(text));
      const repeated = repeatedKeyProblem(withoutBom(text)) !== undefined;
      return isPlainObject(config)
        ? entryIn(config.mcpServers, calaveraMcpEntries(harness, launches)).map(
            ({ entry, calaveraWritten }) => ({
              entry,
              calaveraWritten: calaveraWritten && !repeated,
            }),
          )
        : [];
    }
  } catch {
    return [];
  }
  /** @type {import("jsonc-parser").ParseError[]} */
  const errors = [];
  const config = parseJsonc(withoutBom(text), errors, {
    allowTrailingComma: true,
    allowEmptyContent: false,
  });
  if (errors.length > 0) return [];
  let commented = false;
  try {
    JSON.parse(withoutBom(text));
  } catch {
    commented = true;
  }
  const found = openCodeEntriesIn(config, openCodeMcpLocations(launches)).map(
    ({ location, entry }) => ({ entry, written: isCalaveraMcpEntry(entry, location.entries) }),
  );
  const rewrites =
    !commented &&
    repeatedKeyProblem(withoutBom(text)) === undefined &&
    found.every(({ written }) => written) &&
    !(
      isPlainObject(config) &&
      isPlainObject(config.mcp) &&
      Object.hasOwn(config.mcp, "servers") &&
      !isOpenCodeServerContainer(config.mcp.servers)
    );
  return found.map(({ entry }) => ({ entry, calaveraWritten: rewrites }));
}

/**
 * The version an entry's launch command pins in a `create-project-calavera@<version>` argument:
 * its `command` and `args`, or OpenCode's `command` list. Only a valid version without build
 * metadata counts, which npm never publishes, so nothing else from the person's file is printed.
 *
 * @param {unknown} entry
 * @returns {string[]}
 */
function pinnedVersions(entry) {
  if (!isPlainObject(entry)) return [];
  return [entry.command, entry.args]
    .flatMap((value) => (Array.isArray(value) ? value : [value]))
    .flatMap((value) => {
      const version = typeof value === "string" ? PIN.exec(value)?.[1] : undefined;
      return version !== undefined && semver.valid(version) === version ? [version] : [];
    });
}

/**
 * The project MCP configuration files that pin the Calavera MCP server to a release earlier than
 * `version`, each with the earliest version it pins, and the files that exist but could not be
 * read. A file that is missing, is not a regular file, lies outside the project, does not parse,
 * or cannot be evaluated, such as one nested too deep, pins nothing here, so no file can stop a
 * run; `--init` and `eject` report such files.
 *
 * @param {string} version The release running now.
 * @param {McpLaunchCommand[]} launches The launch command for each supported package manager.
 * @returns {Promise<{ pins: EarlierMcpPin[], unreadable: UnreadableMcpConfig[] }>}
 */
export async function earlierMcpPins(version, launches) {
  /** @type {EarlierMcpPin[]} */
  const pins = [];
  /** @type {UnreadableMcpConfig[]} */
  const unreadable = [];
  const projectRoot = await realpath(".");
  for (const harness of HARNESSES) {
    const path = /** @type {string} */ (projectMcpConfigPath(harness));
    const read = await readConfigText(path, projectRoot);
    if (read === undefined) continue;
    if ("unreadable" in read) {
      unreadable.push({ path, reason: read.unreadable });
      continue;
    }
    try {
      const [earliest] = calaveraEntries(harness, read.text, launches)
        .flatMap(({ entry, calaveraWritten }) =>
          pinnedVersions(entry).map((pinned) => ({ pinned, calaveraWritten })),
        )
        .filter(({ pinned }) => semver.lt(pinned, version))
        .sort((a, b) => semver.compare(a.pinned, b.pinned));
      if (earliest !== undefined) {
        pins.push({
          path,
          harness,
          version: earliest.pinned,
          calaveraWritten: earliest.calaveraWritten && !read.throughLinkedFolder,
        });
      }
    } catch {
      // A file that cannot be evaluated, such as one nested deeper than a parser can walk, is
      // skipped like one that does not parse (review of PR #1446).
    }
  }
  return { pins, unreadable };
}

/**
 * The warning for a file that pins an earlier release, with the remedy: the `--init` command for
 * an entry it updates, or else the edit to make by hand.
 *
 * @param {EarlierMcpPin} pin
 * @param {string} version The release running now.
 * @param {string} initCommand `--init --mcp-harness <harness>` for the pin's harness, as it runs
 *   from where the person ran the command.
 * @param {string} shownPath The file's path from where the person ran the command.
 */
export function earlierMcpPinMessage(pin, version, initCommand, shownPath) {
  const remedy = pin.calaveraWritten
    ? `To update the pin to ${version}, run: ${initCommand}`
    : `Change create-project-calavera@${pin.version} in that entry to create-project-calavera@${version}.`;
  return `${shownPath} pins the Calavera MCP server to create-project-calavera@${pin.version}, earlier than this release, ${version}. An agent that applies a recipe through that server runs ${pin.version}, which can undo what this release does, such as keeping the package.json scripts you changed. ${remedy}`;
}

/**
 * The warning for a file that could not be read, without any of its text.
 *
 * @param {UnreadableMcpConfig} file
 * @param {string} shownPath The file's path from where the person ran the command.
 */
export function unreadableMcpConfigMessage(file, shownPath) {
  return `Calavera could not read ${shownPath} (${file.reason}), so it cannot tell whether that file pins the Calavera MCP server to a release earlier than this one.`;
}
