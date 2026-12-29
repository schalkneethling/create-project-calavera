// @ts-check
// ADR-0036, Decision 7: pnpm 11 fails an install that adds a package whose install script nobody
// approved, and so does every later frozen install. This module decides which packages the install
// command approves with --allow-build. npm, Yarn, and Bun have no such option, and vp add stops
// when it gets one that the package manager lacks, so the package manager and its version decide.
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, join, matchesGlob, relative, sep } from "node:path";

import semver from "semver";
import { parse as parseYAML } from "yaml";

import { memberPatternsIn } from "./workspace-folders.js";
import { isPlainObject } from "./utils/guards.js";

/** The first pnpm whose `pnpm add` takes `--allow-build`, as pnpm's changelog and vp add state. */
const ALLOW_BUILD_VERSIONS = ">=10.4.0";
const PNPM_WORKSPACE_FILE = "pnpm-workspace.yaml";

/**
 * The files that tell Vite+ 1.12.0 which package manager to use when neither package.json nor the
 * environment names one, in the order it looks for them (get_package_manager_from_workspace_files
 * in crates/vp_pm_cli/src/package_manager.rs).
 *
 * @type {[string, string][]}
 */
const PACKAGE_MANAGER_FILES = [
  [PNPM_WORKSPACE_FILE, "pnpm"],
  ["pnpm-lock.yaml", "pnpm"],
  ["yarn.lock", "yarn"],
  [".yarnrc.yml", "yarn"],
  ["package-lock.json", "npm"],
  ["bun.lock", "bun"],
  ["bun.lockb", "bun"],
  [".pnpmfile.cjs", "pnpm"],
  ["pnpmfile.cjs", "pnpm"],
  ["bunfig.toml", "bun"],
  ["yarn.config.cjs", "yarn"],
];
const SUPPORTED = new Set(["pnpm", "npm", "yarn", "bun"]);

/** @param {string} directory */
function* directoryAndAncestors(directory) {
  for (let current = directory; ; current = dirname(current)) {
    yield current;
    if (current === dirname(current)) return;
  }
}

/**
 * A file that is missing or cannot be parsed counts as empty, as it does in Vite+ detection.
 *
 * @param {string} path
 * @param {(text: string) => unknown} parse
 * @returns {Promise<Record<string, unknown>>}
 */
async function readObject(path, parse) {
  try {
    const value = parse(await readFile(path, "utf8"));
    return isPlainObject(value) ? value : {};
  } catch {
    return {};
  }
}

/** @param {string} directory */
const readManifest = (directory) => readObject(join(directory, "package.json"), JSON.parse);
/** @param {string} directory */
const readPnpmWorkspace = (directory) =>
  readObject(join(directory, PNPM_WORKSPACE_FILE), parseYAML);

/**
 * The folder whose files decide which package manager `vp add` runs in `directory`: the root of the
 * workspace that lists `directory` as a member, or `directory` itself (find_workspace_root in Vite+).
 *
 * @param {string} directory
 */
async function vitePlusRoot(directory) {
  if (existsSync(join(directory, PNPM_WORKSPACE_FILE))) return directory;
  if ((await readManifest(directory)).workspaces !== undefined) return directory;

  for (const above of directoryAndAncestors(dirname(directory))) {
    const { workspaces } = await readManifest(above);
    const listed = existsSync(join(above, PNPM_WORKSPACE_FILE))
      ? (await readPnpmWorkspace(above)).packages
      : isPlainObject(workspaces)
        ? workspaces.packages
        : workspaces;
    if (listsMember(memberPatternsIn(listed) ?? [], relative(above, directory))) return above;
  }
  return directory;
}

/**
 * @param {string[]} patterns
 * @param {string} member
 */
function listsMember(patterns, member) {
  const path = member.split(sep).join("/");
  /** @param {string} pattern */
  const matches = (pattern) => matchesGlob(path, pattern.replace(/^\.?\/+|\/+$/g, ""));
  return (
    patterns.some((pattern) => !pattern.startsWith("!") && matches(pattern)) &&
    !patterns.some((pattern) => pattern.startsWith("!") && matches(pattern.slice(1)))
  );
}

/** @param {unknown} value A `name@version` value, as `packageManager` holds. */
function parsePin(value) {
  const [, name, version] =
    (typeof value === "string" ? value : "").match(/^([a-z]+)@([^+]+)/) ?? [];
  return name !== undefined && SUPPORTED.has(name) ? { name, version } : undefined;
}

/**
 * The package manager that `vp add` runs in `directory`, with the version or range the project pins,
 * by the rules of Vite+ 1.12.0. It falls back to pnpm, as Vite+ does.
 *
 * @param {string} directory
 * @param {NodeJS.ProcessEnv} env
 * @returns {Promise<{ name: string, version?: string }>}
 */
export async function vitePlusPackageManager(directory, env) {
  const fromEnvironment = parsePin(env.VP_PACKAGE_MANAGER);
  if (fromEnvironment) return fromEnvironment;

  const root = await vitePlusRoot(directory);
  const { packageManager, devEngines } = await readManifest(root);
  const pinned = parsePin(packageManager);
  if (pinned) return pinned;

  const engines = isPlainObject(devEngines) ? [devEngines.packageManager].flat() : [];
  for (const engine of engines) {
    if (isPlainObject(engine) && SUPPORTED.has(String(engine.name))) {
      return {
        name: String(engine.name),
        ...(typeof engine.version === "string" ? { version: engine.version } : {}),
      };
    }
  }
  const [, name] = PACKAGE_MANAGER_FILES.find(([file]) => existsSync(join(root, file))) ?? [];
  return { name: name ?? "pnpm" };
}

/** @param {string | undefined} version A version, a range, or undefined when nobody knows it. */
function takesAllowBuild(version) {
  return version === undefined || semver.validRange(version) === null
    ? true
    : semver.intersects(version, ALLOW_BUILD_VERSIONS, { includePrerelease: true });
}

/**
 * Whether the project already decided about `dependency`, or its settings rule `--allow-build` out,
 * as measured with pnpm 10.34.10 and 11.28.10. pnpm 11 reads only `allowBuilds` and
 * `dangerouslyAllowAllBuilds`, only in pnpm-workspace.yaml, and an install fails without a decision,
 * so nothing else may drop the option there. pnpm 10 also reads older settings, in package.json too.
 * It stops when the option meets some of them, and it never needs the option to install.
 *
 * @param {string} dependency
 * @param {{ workspace: Record<string, unknown>, manifest: Record<string, unknown>, pnpm10: boolean }} settings
 */
function isDecided(dependency, { workspace, manifest, pnpm10 }) {
  /** @param {unknown} key */
  const names = (key) =>
    typeof key === "string" && (key === dependency || key.startsWith(`${dependency}@`));

  return (pnpm10 ? [workspace, manifest] : [workspace]).some(
    ({
      allowBuilds,
      dangerouslyAllowAllBuilds,
      neverBuiltDependencies,
      ignoredBuiltDependencies,
      onlyBuiltDependencies,
    }) =>
      dangerouslyAllowAllBuilds === true ||
      // pnpm 11 writes a text, not a decision, for a package it blocked.
      Object.entries(isPlainObject(allowBuilds) ? allowBuilds : {}).some(
        ([key, decision]) => typeof decision === "boolean" && names(key),
      ) ||
      (pnpm10 &&
        (neverBuiltDependencies !== undefined ||
          [ignoredBuiltDependencies, onlyBuiltDependencies].flat().some(names))),
  );
}

/** @param {string} directory The folder whose settings pnpm reads for `directory`. */
function pnpmSettingsRoot(directory) {
  return (
    [...directoryAndAncestors(directory)].find((path) =>
      existsSync(join(path, PNPM_WORKSPACE_FILE)),
    ) ?? directory
  );
}

/** @param {string | undefined} version Nobody knows it when it is undefined, and then it counts as current. */
function isPnpm10(version) {
  return (
    version !== undefined &&
    semver.validRange(version) !== null &&
    !semver.intersects(version, ">=11.0.0", { includePrerelease: true })
  );
}

/**
 * The file in which pnpm records an approval that the install command gives: pnpm-workspace.yaml, or
 * for pnpm 10 a package.json that already has a `pnpm` field.
 *
 * @param {string} directory
 * @param {string | undefined} version
 * @returns {Promise<{ directory: string, file: string }>}
 */
export async function approvalRecordFile(directory, version) {
  const root = pnpmSettingsRoot(directory);
  const inManifest = isPnpm10(version) && isPlainObject((await readManifest(root)).pnpm);
  return { directory: root, file: inManifest ? "package.json" : PNPM_WORKSPACE_FILE };
}

/**
 * The packages the install command approves with `--allow-build`, from those the catalog says need
 * their install script, and the file in which pnpm records the approval.
 *
 * @param {object} input
 * @param {string[]} input.packages
 * @param {string} input.directory
 * @param {boolean} input.vitePlus Whether `vp add` installs.
 * @param {string} input.packageManager The package manager that installs when Vite+ does not.
 * @param {() => Promise<string | undefined>} input.pnpmVersion The version of the pnpm that runs in
 *   the project, for a project whose install Vite+ does not run.
 * @param {NodeJS.ProcessEnv} [input.env]
 * @returns {Promise<{ packages: string[], record?: { directory: string, file: string } }>}
 */
export async function planBuildApprovals({
  packages,
  directory,
  vitePlus,
  packageManager,
  pnpmVersion,
  env = process.env,
}) {
  if (packages.length === 0) return { packages: [] };
  const installer = vitePlus
    ? await vitePlusPackageManager(directory, env)
    : { name: packageManager, version: undefined };
  if (installer.name !== "pnpm") return { packages: [] };
  const version = vitePlus ? installer.version : await pnpmVersion();
  if (!takesAllowBuild(version)) return { packages: [] };

  const root = pnpmSettingsRoot(directory);
  const { pnpm } = await readManifest(root);
  const settings = {
    workspace: await readPnpmWorkspace(root),
    manifest: isPlainObject(pnpm) ? pnpm : {},
    pnpm10: isPnpm10(version),
  };
  const approved = packages.filter((dependency) => !isDecided(dependency, settings));
  return approved.length === 0
    ? { packages: [] }
    : { packages: approved, record: await approvalRecordFile(directory, version) };
}
