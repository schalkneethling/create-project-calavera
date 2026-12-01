// @ts-check
// ADR-0025, Decision 9: `--init` pins the Calavera MCP server to the release that wrote the
// configuration, so an agent whose configuration still pins an earlier release calls that
// release's `apply_recipe`, which can undo what this release does, such as keeping the package.json
// scripts the person changed. No release can stop an earlier one from writing, so the dry run, the
// apply summary, and `doctor` warn once, naming the pinned version and the file that pins it.
import { constants } from "node:fs";
import { open } from "node:fs/promises";

import { parse as parseJsonc } from "jsonc-parser";
import semver from "semver";
import { parse as parseToml } from "smol-toml";

import { isPlainObject } from "./utils/guards.js";
import { withoutBom } from "./utils/json-edit.js";
import {
  calaveraMcpEntries,
  isCalaveraMcpEntry,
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
 */

/** The harnesses whose project MCP configuration `--init` writes, in the order `eject` reads them. */
const HARNESSES = /** @type {const} */ (["claude-code", "cursor", "opencode", "codex"]);
const PIN = /^create-project-calavera@(.+)$/;
// Far above any configuration --init writes, so a large or endless file is not read whole.
const MAX_CONFIG_BYTES = 1024 * 1024;

/**
 * The text of a regular file of at most `MAX_CONFIG_BYTES`, or undefined. The file is opened
 * without blocking and checked before it is read, so a named pipe or a device in its place cannot
 * hang the dry run or `doctor`, as `eject` checks before it reads these files.
 *
 * @param {string} path
 * @returns {Promise<string | undefined>}
 */
async function readConfigText(path) {
  /** @type {import("node:fs/promises").FileHandle} */
  let handle;
  try {
    handle = await open(path, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch {
    return undefined;
  }
  try {
    const stats = await handle.stat();
    return stats.isFile() && stats.size <= MAX_CONFIG_BYTES
      ? await handle.readFile("utf8")
      : undefined;
  } catch {
    return undefined;
  } finally {
    await handle.close();
  }
}

/**
 * The `calavera` entries a harness file holds, each with whether a Calavera release wrote it, read
 * as `--init` reads the file: `.mcp.json` and `.cursor/mcp.json` as JSON under `mcpServers`,
 * `opencode.json` as JSON or, as OpenCode allows, with comments, under `mcp.servers` or, as 6.2.1
 * and earlier wrote it, directly under `mcp`, and `.codex/config.toml` as TOML under
 * `mcp_servers`. A file that does not parse holds none. `--init` does not rewrite an
 * `opencode.json` with comments, so no entry there counts as one it updates.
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
      return entryIn(parseToml(text).mcp_servers, calaveraMcpEntries(harness, launches));
    }
    if (harness !== "opencode") {
      const config = JSON.parse(withoutBom(text));
      return isPlainObject(config)
        ? entryIn(config.mcpServers, calaveraMcpEntries(harness, launches))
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
  return openCodeEntriesIn(config, openCodeMcpLocations(launches)).map(({ location, entry }) => ({
    entry,
    calaveraWritten: !commented && isCalaveraMcpEntry(entry, location.entries),
  }));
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
 * `version`, each with the earliest version it pins. A file that is missing, is not a regular file,
 * cannot be read, or does not parse pins nothing here; `--init` and `eject` report such files.
 *
 * @param {string} version The release running now.
 * @param {McpLaunchCommand[]} launches The launch command for each supported package manager.
 * @returns {Promise<EarlierMcpPin[]>}
 */
export async function earlierMcpPins(version, launches) {
  /** @type {EarlierMcpPin[]} */
  const pins = [];
  for (const harness of HARNESSES) {
    const path = /** @type {string} */ (projectMcpConfigPath(harness));
    const text = await readConfigText(path);
    if (text === undefined) continue;
    const [earliest] = calaveraEntries(harness, text, launches)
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
        calaveraWritten: earliest.calaveraWritten,
      });
    }
  }
  return pins;
}

/**
 * The warning for a file that pins an earlier release, with the remedy: the `--init` command for
 * an entry it updates, or else the edit to make by hand.
 *
 * @param {EarlierMcpPin} pin
 * @param {string} version The release running now.
 * @param {string} initCommand `--init --mcp-harness <harness>` for the pin's harness.
 */
export function earlierMcpPinMessage(pin, version, initCommand) {
  const remedy = pin.calaveraWritten
    ? `To update the pin to ${version}, run: ${initCommand}`
    : `Change create-project-calavera@${pin.version} in that entry to create-project-calavera@${version}.`;
  return `${pin.path} pins the Calavera MCP server to create-project-calavera@${pin.version}, earlier than this release, ${version}. An agent that applies a recipe through that server runs ${pin.version}, which can undo what this release does, such as keeping the package.json scripts you changed. ${remedy}`;
}
