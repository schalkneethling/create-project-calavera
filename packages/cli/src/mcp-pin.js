// @ts-check
// ADR-0025, Decision 9: `--init` pins the Calavera MCP server to the release that wrote the
// configuration, so an agent whose configuration still pins an earlier release calls that
// release's `apply_recipe`, which replaces the package.json scripts this release keeps as the
// person's and drops their record. No release can stop an earlier one from writing, so the dry run,
// the apply summary, and `doctor` warn once, naming the pinned version and the file that pins it.
import { readFile } from "node:fs/promises";

import { parse as parseJsonc } from "jsonc-parser";
import semver from "semver";
import { parse as parseToml } from "smol-toml";

import { projectMcpConfigPath } from "./utils/mcp-config.js";
import { isPlainObject } from "./utils/guards.js";

/** The harnesses whose project MCP configuration `--init` writes, in the order `eject` reads them. */
const HARNESSES = /** @type {const} */ (["claude-code", "cursor", "opencode", "codex"]);
const PIN = /^create-project-calavera@(.+)$/;

/**
 * The `calavera` entries a parsed harness file holds: under `mcpServers` in `.mcp.json` and
 * `.cursor/mcp.json`, under `mcp.servers` or, as 6.2.1 and earlier wrote it, directly under `mcp`
 * in `opencode.json`, and under `mcp_servers` in `.codex/config.toml`.
 *
 * @param {(typeof HARNESSES)[number]} harness
 * @param {unknown} config
 * @returns {unknown[]}
 */
function calaveraEntries(harness, config) {
  if (!isPlainObject(config)) return [];
  /** @param {unknown} holder */
  const entryIn = (holder) =>
    isPlainObject(holder) && Object.hasOwn(holder, "calavera") ? [holder.calavera] : [];
  switch (harness) {
    case "codex":
      return entryIn(config.mcp_servers);
    case "opencode":
      return isPlainObject(config.mcp)
        ? [...entryIn(config.mcp.servers), ...entryIn(config.mcp)]
        : [];
    default:
      return entryIn(config.mcpServers);
  }
}

/**
 * Each version an entry pins in a `create-project-calavera@<version>` argument, wherever the
 * harness keeps the launch command. Only a valid version counts, so the text printed is never
 * anything else from the person's file.
 *
 * @param {unknown} value
 * @returns {string[]}
 */
function pinnedVersions(value) {
  if (typeof value === "string") {
    const version = PIN.exec(value)?.[1];
    return version !== undefined && semver.valid(version) === version ? [version] : [];
  }
  if (Array.isArray(value)) return value.flatMap(pinnedVersions);
  if (isPlainObject(value)) return Object.values(value).flatMap(pinnedVersions);
  return [];
}

/**
 * The project MCP configuration files that pin the Calavera MCP server to a release earlier than
 * `version`, each with the earliest version it pins. A file that is missing, cannot be read, or
 * does not parse pins nothing here; `--init` and `eject` report such files.
 *
 * @param {string} version The release running now.
 * @returns {Promise<{ path: string, version: string }[]>}
 */
export async function earlierMcpPins(version) {
  /** @type {{ path: string, version: string }[]} */
  const pins = [];
  for (const harness of HARNESSES) {
    const path = /** @type {string} */ (projectMcpConfigPath(harness));
    /** @type {unknown} */
    let config;
    try {
      const text = await readFile(path, "utf8");
      config = harness === "codex" ? parseToml(text) : parseJsonc(text);
    } catch {
      continue;
    }
    const [earliest] = calaveraEntries(harness, config)
      .flatMap(pinnedVersions)
      .filter((pinned) => semver.lt(pinned, version))
      .sort(semver.compare);
    if (earliest !== undefined) {
      pins.push({ path, version: earliest });
    }
  }
  return pins;
}

/**
 * The warning for a file that pins an earlier release.
 *
 * @param {{ path: string, version: string }} pin
 * @param {string} version The release running now.
 * @param {string} initCommand The `--init` command, which updates a pin Calavera wrote.
 */
export function earlierMcpPinMessage(pin, version, initCommand) {
  return `${pin.path} pins the Calavera MCP server to create-project-calavera@${pin.version}, earlier than this release, ${version}. An agent that applies a recipe through that server runs ${pin.version}, which replaces the package.json scripts this release keeps as your own and drops their record. Update the pinned version to ${version}; ${initCommand} updates a pin Calavera wrote.`;
}
