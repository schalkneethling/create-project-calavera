// @ts-check
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";

import { execa } from "execa";

import { detectVitePlus } from "../vite-plus-detection.js";
import {
  editorConfigFormattingChange,
  editorConfigRemovalChange,
  renderEditorConfig,
} from "./editorconfig.js";
import { FormatterFailure } from "./formatter-failure.js";

// A file Calavera writes into a Vite+ project must already be in the shape `vp check` expects, or
// the project fails its own check right after apply (#669). Formatting it after the write would
// change bytes the dry run never showed, so Calavera formats in memory, before the dry run: it
// passes the text through the project's own `vp fmt --stdin-filepath`, which prints the formatted
// text and writes nothing. Vite+ then applies what `vp check` applies: the project's Oxfmt version,
// the `fmt` settings in vite.config.ts, .editorconfig, and the ignore patterns. Oxfmt's `format`
// function, which `vite-plus/fmt` exports, reads none of those settings.

/**
 * @typedef {object} ProjectFormatter
 * @property {string} description Names the formatter for diagnostics, such as "vp fmt from vite-plus 1.4.0".
 * @property {(path: string, text: string) => Promise<string>} format Formats `text` as the file at
 *   `path`, relative to the project root. The path decides the language and which settings and
 *   ignore patterns apply, so one formatter handles JSON and Markdown alike; a file type Oxfmt
 *   does not support is an error. It never writes the file.
 * @property {PackageCopyFormatting} [copies] Present only in a project Vite+ manages, where the
 *   artifact package copies are written in the formatter's shape (ADR-0029). A formatter without
 *   it leaves the copies byte-exact.
 */

/**
 * @typedef {object} PackageCopyFormatting
 * @property {(planned?: PlannedFormatterInputs) => Promise<string>} inputs A fingerprint of the
 *   formatter's inputs: the installed vite-plus version and the bytes of the project's Vite config
 *   and `.editorconfig` (ADR-0029, Decision 5). It changes when one of them changes. `planned`
 *   names the bytes a run will leave in place of the ones on disk, so the fingerprint it records
 *   describes the project after the run (#1572).
 * @property {(paths: string[]) => Promise<string[]>} outOfShape The files among `paths`, which are
 *   relative to the project root and exist there, that `vp fmt` would change, from one
 *   `vp fmt --list-different` run that reads each file at its path.
 */

/**
 * @typedef {object} PlannedFormatterInputs
 * @property {string} [editorConfig] The text of the project root's `.editorconfig` after the run,
 *   when the run writes that file.
 */

/**
 * @typedef {object} FormatterOptions
 * @property {import("./editorconfig.js").EditorConfigSettings} [editorConfig] The `.editorconfig`
 *   the same run writes at the project root; formatting a file stops when that file would change
 *   the settings Oxfmt formats it with.
 * @property {boolean} [removesEditorConfig] Whether the same run removes the project root's
 *   `.editorconfig`, as clean does when the recipe drops editorconfig; formatting a file stops when
 *   the removal would change the settings Oxfmt formats it with (#838).
 * @property {string} [installDirectory] The directory the remedy for a missing vite-plus tells the
 *   person to run `vp install` in, when that is not the project directory. Under
 *   `--manifest-choice create-here`, the project has no package.json yet and follows the Vite+
 *   verdict of the manifest above it, so the remedy names the directory of the manifest that
 *   declares vite-plus (#1084).
 */

/** @type {ProjectFormatter} */
const unformatted = {
  description: "no formatter, because the project does not use Vite+",
  format: async (_path, text) => text,
};

/**
 * Loads the formatter for the files Calavera writes into a project. A Vite+ project gets the `vp`
 * its own `vite-plus` dependency provides, and loading stops with a remedy when that dependency is
 * not installed. Any other project gets its text back unchanged, because no Oxfmt check runs there.
 *
 * @param {string} projectDirectory
 * @param {"managed" | "unmanaged" | "unknown"} vitePlusStatus From detectVitePlus. Only "managed" counts as a Vite+ project.
 * @param {FormatterOptions & { timeout?: number }} [options]
 *   `timeout` is how long one vp fmt run may take, in milliseconds.
 * @returns {Promise<ProjectFormatter>}
 */
export async function loadProjectFormatter(
  projectDirectory,
  vitePlusStatus,
  { timeout = 60_000, editorConfig, removesEditorConfig = false, installDirectory } = {},
) {
  if (vitePlusStatus !== "managed") return unformatted;

  // vite-plus is the project's dependency, never the CLI's, so knip.json ignores it.
  const require = createRequire(join(projectDirectory, "package.json"));
  let manifestPath;
  try {
    manifestPath = require.resolve("vite-plus/package.json");
  } catch (error) {
    const install = installDirectory ? `vp install in ${installDirectory}` : "vp install";
    throw new FormatterFailure(
      "not-installed",
      `${projectDirectory} uses Vite+, but Calavera cannot find its vite-plus package, so it cannot format the files it writes the way vp check expects. Run ${install}, then run Calavera again.`,
      { cause: error },
    );
  }

  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  const name = `vite-plus ${manifest.version}`;
  const bin = typeof manifest.bin === "string" ? manifest.bin : manifest.bin?.vp;
  if (typeof bin !== "string") {
    throw new FormatterFailure(
      "no-vp-command",
      `${name} in ${dirname(manifestPath)} has no vp command, so Calavera cannot format the files it writes the way vp check expects. Run vp install, then run Calavera again.`,
    );
  }
  const vp = join(dirname(manifestPath), bin);

  const description = `vp fmt from ${name}`;
  return {
    description,
    async format(path, text) {
      if (editorConfig) {
        await assertEditorConfigKeepsSettings(projectDirectory, path, editorConfig);
      }
      if (removesEditorConfig) {
        await assertEditorConfigRemovalKeepsSettings(projectDirectory, path);
      }
      // vp is a Node script; Calavera's own Node runs it, so no shell or PATH lookup is involved.
      const result = await execa(process.execPath, [vp, "fmt", `--stdin-filepath=${path}`], {
        cwd: projectDirectory,
        input: text,
        reject: false,
        stripFinalNewline: false,
        // vp fmt runs the project's vite.config.ts, which could wait on something that never
        // completes; without a limit the dry run would hang with no message.
        timeout,
      });
      // #1157: neither error quotes vp fmt's output or keeps the result as its cause, because
      // vp fmt quotes the text it cannot parse, and vite.config.ts can print anything.
      if (result.timedOut) {
        throw new FormatterFailure(
          "timeout",
          `${description} did not finish formatting ${path} within ${timeout / 1000} seconds, so Calavera stopped it. Check that vite.config.ts does not wait on anything when vp fmt loads it, then run Calavera again.`,
        );
      }
      if (result.exitCode !== 0 || result.failed) {
        throw new FormatterFailure(
          "failed",
          `${description} could not format ${path}: ${howItEnded(result)}. Calavera does not show vp fmt's output, because it can quote the file. Check that vite.config.ts loads without errors, which vp fmt --check in the project reports, then run Calavera again.`,
        );
      }
      return result.stdout;
    },
    copies: {
      inputs: (planned) => formatterInputs(projectDirectory, manifest.version, planned),
      async outOfShape(paths) {
        if (paths.length === 0) return [];
        // --list-different prints the path of each file vp fmt would change, one per line, as it
        // was given, and exits with 1 when there is one. --no-error-on-unmatched-pattern keeps a
        // run whose files the project's ignore patterns all cover from failing (vite-plus 1.8.0).
        const result = await execa(
          process.execPath,
          [vp, "fmt", "--list-different", "--no-error-on-unmatched-pattern", ...paths],
          { cwd: projectDirectory, reject: false, timeout },
        );
        if (result.timedOut) {
          throw new FormatterFailure(
            "timeout",
            `${description} did not finish checking the artifact package copies within ${timeout / 1000} seconds, so Calavera stopped it. Check that vite.config.ts does not wait on anything when vp fmt loads it, then run Calavera again.`,
          );
        }
        // Only a line that names one of the paths counts, so a line vite.config.ts prints can
        // never add a file, and a file it names by chance only costs a stdin run, whose output
        // Calavera checks.
        const requested = new Set(paths);
        // Oxfmt may name a path with the operating system's separator, as on Windows.
        const listed = result.stdout
          .split(/\r?\n/)
          .map((line) => line.trim().replaceAll("\\", "/"))
          .filter((line) => requested.has(line));
        if (result.exitCode === 0 || (result.exitCode === 1 && listed.length > 0)) {
          return [...new Set(listed)];
        }
        // #1157: vp fmt's output is not quoted, because vite.config.ts can print anything.
        throw new FormatterFailure(
          "failed",
          `${description} could not check the artifact package copies: ${howItEnded(result)}. Calavera does not show vp fmt's output. Check that vite.config.ts loads without errors, which vp fmt --check in the project reports, then run Calavera again.`,
        );
      },
    },
  };
}

/** The names Vite+ reads its configuration from, in the project root. */
const VITE_CONFIG_NAMES = [
  "vite.config.ts",
  "vite.config.mts",
  "vite.config.cts",
  "vite.config.js",
  "vite.config.mjs",
  "vite.config.cjs",
];

/**
 * The fingerprint of what decides how vp fmt formats a file in `projectDirectory`, as far as
 * Calavera can name it: the vite-plus version, which brings the Oxfmt version, the bytes of each
 * Vite config file in the project root, and the bytes of each `.editorconfig` from the project root
 * up to the file system's root, because an EditorConfig file in a parent folder applies too until
 * one sets `root = true`. A setting that the config reads from somewhere else, such as an
 * environment variable, is not in it (ADR-0029, Decision 5).
 *
 * @param {string} projectDirectory
 * @param {string} vitePlusVersion
 * @param {PlannedFormatterInputs} [planned] Bytes the run leaves in place of the ones on disk.
 */
async function formatterInputs(projectDirectory, vitePlusVersion, planned = {}) {
  const hash = createHash("sha256").update(`vite-plus ${vitePlusVersion}\0`);
  /** @param {string} path @param {string} label */
  const add = async (path, label) => {
    try {
      const bytes = await readFile(path);
      hash.update(`${label}\0`).update(bytes).update("\0");
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ENOENT") throw error;
    }
  };
  for (const name of VITE_CONFIG_NAMES) await add(join(projectDirectory, name), name);
  // Each folder's `.editorconfig` is labeled by how many folders above the project it is, so the
  // fingerprint does not change when the project moves.
  let folder = resolve(projectDirectory);
  for (let level = 0; ; level += 1) {
    const label = `${"../".repeat(level)}.editorconfig`;
    if (level === 0 && planned.editorConfig !== undefined) {
      hash.update(`${label}\0`).update(planned.editorConfig).update("\0");
    } else {
      await add(join(folder, ".editorconfig"), label);
    }
    const parent = dirname(folder);
    if (parent === folder) break;
    folder = parent;
  }
  return `sha256-${hash.digest("base64")}`;
}

/**
 * How a vp fmt run that did not succeed ended, from the fields of its execa result that hold no
 * output: whether its output outgrew the buffer, the signal, the exit code, or why it did not
 * start.
 *
 * @param {{ exitCode?: number, signal?: string, isMaxBuffer?: boolean, code?: string }} result
 */
export function howItEnded({ exitCode, signal, isMaxBuffer, code }) {
  // execa stops a process whose output outgrows the buffer itself, with SIGTERM.
  if (isMaxBuffer) return "its output outgrew the buffer, so Calavera stopped it";
  if (signal) return `it was stopped by the signal ${signal}`;
  if (exitCode !== undefined) return `it exited with code ${exitCode}`;
  return code ? `it did not start (${code})` : "it did not start";
}

/**
 * Returns a function that loads the formatter for the files Calavera writes in `directory` the
 * first time a file needs it, and the same formatter after that. Without `vitePlusStatus`, the
 * project is detected when the formatter loads.
 *
 * @param {string} directory
 * @param {"managed" | "unmanaged" | "unknown"} [vitePlusStatus]
 * @param {FormatterOptions} [options]
 * @returns {() => Promise<ProjectFormatter>}
 */
export function projectFormatterLoader(directory, vitePlusStatus, options = {}) {
  /** @type {Promise<ProjectFormatter> | undefined} */
  let formatter;
  return () =>
    (formatter ??= (async () =>
      loadProjectFormatter(
        directory,
        vitePlusStatus ?? (await detectVitePlus(directory)).status,
        options,
      ))());
}

/**
 * Stops when writing `editorConfig` would change the settings Oxfmt formats `path` with. The
 * formatted text would then fail `vp fmt --check` right after apply, and the next apply would
 * rewrite the file.
 *
 * @param {string} projectDirectory
 * @param {string} path
 * @param {import("./editorconfig.js").EditorConfigSettings} editorConfig
 */
async function assertEditorConfigKeepsSettings(projectDirectory, path, editorConfig) {
  const change = await editorConfigFormattingChange(projectDirectory, path, editorConfig);
  if (!change) return;
  const read =
    change.sources.length > 0
      ? `from ${change.sources.join(" and ")}`
      : "because no .editorconfig sets it";
  throw new FormatterFailure(
    "editorconfig-change",
    `Calavera's .editorconfig would change how vp fmt formats ${path}: ${change.property} is ${String(change.current)} now (${read}) and ${String(change.planned)} after apply. Calavera formats the files it writes before it writes any of them, so it cannot use settings that do not exist yet. Save this as .editorconfig in the project root, or leave editorconfig out of the recipe, then run Calavera again:\n\n${renderEditorConfig(editorConfig)}`,
  );
}

/**
 * Stops when removing the project root's `.editorconfig` would change the settings Oxfmt formats
 * `path` with. The formatted text would then fail `vp fmt --check` once the file is gone, and the
 * Vite+ pre-commit hook would rewrite it.
 *
 * @param {string} projectDirectory
 * @param {string} path
 */
async function assertEditorConfigRemovalKeepsSettings(projectDirectory, path) {
  const change = await editorConfigRemovalChange(projectDirectory, path);
  if (!change) return;
  const read =
    change.sources.length > 0
      ? `from ${change.sources.join(" and ")}`
      : "because no .editorconfig sets it";
  throw new FormatterFailure(
    "editorconfig-removal",
    `Removing Calavera's .editorconfig would change how vp fmt formats ${path}: ${change.property} is ${String(change.current)} now and ${String(change.planned)} after clean (${read}). Calavera formats the files it writes before it changes anything, so it cannot use settings that apply only after clean. Delete .editorconfig yourself, or keep editorconfig in the recipe, then run clean again.`,
  );
}
