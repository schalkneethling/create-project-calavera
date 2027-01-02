// @ts-check

// ADR-0017 and ADR-0033: `eject` removes the files and the text Calavera keeps in a project to
// manage it, its footprint, and keeps the tooling Calavera installed. This module lists the footprint
// of each project folder, checks that nothing changed since the list, and removes one folder's items.
// The items are what Calavera records itself (the state, the recipe, the artifact lock, the extracted
// package folders, the cache, the transient folders, and the base Calavera skill), the bootstrap's
// guidance and MCP entries, a `.coderabbit.yaml` that Calavera created whole, and the marker lines in
// `.gitignore` and the Git hook scripts. Approving the list removes every item on it, edited or not.
// The CLI's `eject` command calls `ejectProject` in `index.js`, which finds the folders of the project
// and decides how the person approves the list (#678).
//
// The list looks for each item directly, not only through the state file, because a project whose
// state file is gone still holds the rest of the footprint (ADR-0017, Decision 2). Every function
// takes the project folder as an argument, `root`, which must be a real, absolute path, and an item's
// `path` is relative to it.

import {
  mkdtemp,
  readFile,
  readdir,
  readlink,
  realpath,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  createScanner,
  findNodeAtLocation,
  parse as parseJsonc,
  parseTree,
  printParseErrorCode,
} from "jsonc-parser";
import { parse as parseToml } from "smol-toml";

import { artifactForId } from "@schalkneethling/calavera-artifact-core";
import { hashArtifactPayload } from "@schalkneethling/calavera-artifact-core/registry";

import {
  AGENT_BOOTSTRAP_CALAVERA_FILE,
  AGENT_BOOTSTRAP_FALLBACK_GUIDANCE_FILE,
  AGENT_BOOTSTRAP_GUIDANCE_FILE,
  AGENT_BOOTSTRAP_MARKER,
  AGENT_BOOTSTRAP_MCP_FILE,
  AGENT_BOOTSTRAP_SECTION_BLOCK,
  AGENT_BOOTSTRAP_SECTION_START,
} from "./agent-bootstrap-files.js";
import {
  BASE_SKILL_PATH,
  CODE_RABBIT_CONFIG_FIRST_LINE,
  CODE_RABBIT_CONFIG_PATH,
  CODE_RABBIT_PACKAGES_FILTER,
  hashAiInstall,
} from "./ai/artifacts.js";
import {
  ARTIFACT_CACHE_BLOCK,
  CACHE_ROOT,
  LOCK_PATH,
  PACKAGE_PATH,
  STATE_PATH,
  TRANSACTION_LOCK_PATH,
  TRANSACTION_PATH,
  TRANSACTION_ROOT,
  isTemporaryStateFile,
  isTransactionLockFile,
  readLock,
  readState,
  recoverArtifactTransaction,
  refuseLinkedArtifactFolders,
  refuseRunningCommand,
  rolledBackTransactionClause,
} from "./artifact-lifecycle.js";
import {
  entryKind,
  hasExactName,
  identityIn,
  isAccessError,
  locationOf,
  readTextEntry,
  repositoryBelow,
  seenAt,
} from "./eject-location.js";
import { hookScriptPaths, markerIdsIn, planMarkers } from "./eject-markers.js";
import { GITIGNORE_PATH } from "./ignore-lines.js";
import { CONFIG_FILE } from "./project-local-commands.js";
import { isPathInside } from "./utils/fs.js";
import { isUtf8Text } from "./utils/utf8-text.js";
import { positionOf } from "./utils/parse-position.js";
import { isCodeRabbitTextCalaveraWrote } from "./utils/earlier-coderabbit.js";
import {
  findEarlierGuidance,
  normalizePinnedVersion,
  normalizePublishedPin,
} from "./utils/earlier-guidance.js";
import { isPlainObject } from "./utils/guards.js";
import { withoutBom } from "./utils/json-edit.js";
import { FormatterFailure } from "./utils/formatter-failure.js";
import { rewriteLossProblem, toJSONText, writeJSON } from "./utils/json-rewrite.js";
import { findMarkedBlock } from "./utils/marked-block.js";
import {
  OPENCODE_CONFIG_SCHEMA,
  calaveraMcpEntries,
  createCodexMcpTomlBlock,
  UNPUBLISHED_PIN,
  isCalaveraMcpEntry,
  openCodeEntriesIn,
  openCodeMcpLocations,
  pinsUnpublishedVersion,
  projectMcpConfigPath,
  tomlPosition,
  writtenVersion,
} from "./utils/mcp-config.js";
// `eject` moves a package folder into `TRANSIENT_ROOT` before it deletes it, so a delete that stops
// part way leaves the folder either whole in `.calavera/packages/` or there, never half removed
// (ADR-0017, Decision 7; ADR-0030, Decision 9). Releases before that change staged in
// `STAGING_ROOT`, whose contents stay transient, so `eject` still removes it (Amendment 4).
import { STAGING_ROOT } from "./staging-leftovers.js";
import { APPLY_PLAN_PATH, isTemporaryPlanName, oldPlanPaths } from "./apply-plan.js";
import {
  EJECT_HOLDER_PREFIX,
  IGNORE_NAME,
  TRANSIENT_ROOT,
  ejectHolderPaths,
  hasOwnIgnoreFile,
  makeFolder,
  removeTransientFolderIfUnused,
  namesUnder,
  writeTransientIgnore,
} from "./transient-folder.js";
import { RECORD_FILES } from "./workspace-folders.js";

const CALAVERA_ROOT = ".calavera";
// The folder that holds the MCP setup notes. `eject` removes it once removing the notes has left
// it empty (ADR-0017, Decision 2).
const MCP_NOTES_ROOT = dirname(AGENT_BOOTSTRAP_MCP_FILE);

/**
 * The entries of `.calavera/` that belong to the footprint; any other entry is the person's. The
 * plan files an earlier release wrote there belong to it too, as `oldPlanPaths` finds them.
 */
const CALAVERA_ENTRIES = new Set(
  [
    STATE_PATH,
    LOCK_PATH,
    CACHE_ROOT,
    PACKAGE_PATH,
    STAGING_ROOT,
    TRANSACTION_ROOT,
    TRANSACTION_PATH,
    TRANSIENT_ROOT,
  ].map((path) => path.slice(`${CALAVERA_ROOT}/`.length)),
);

const CANNOT_DETECT = "edits cannot be detected";

/**
 * @typedef {"state" | "lock" | "recipe" | "cache" | "transient" | "apply-plan" | "transaction-lock" | "state-leftover" | "calavera-link" | "empty-folder" | "base-skill" | "gitignore" | "hook-script" | "package-folder" | "guidance-file" | "guidance-section" | "calavera-guidance" | "fallback-guidance" | "mcp-notes" | "mcp-entry" | "coderabbit-config"} EjectItemKind
 *   `guidance-file` is `AGENTS.md` written as a whole file by an earlier release,
 *   `guidance-section` the marked section in `AGENTS.md`, or all of an `AGENTS.md` that Calavera
 *   created and that holds nothing else, `calavera-guidance` is `CALAVERA.md`, `fallback-guidance`
 *   is `AGENTS.calavera.md`, `mcp-notes` is
 *   `.agents/calavera/mcp.md`, `mcp-entry` is the `calavera` entry in an MCP harness file, and
 *   `coderabbit-config` is a `.coderabbit.yaml` that Calavera created whole. `apply-plan` is the
 *   plan a dry run wrote, `.calavera/tmp/apply-plan.json`, a temporary file it left (ADR-0024), or
 *   either of them at the path an earlier release used in `.calavera/`. `transaction-lock` is the
 *   artifact transaction lock, or a temporary file beside it, that a stopped command left.
 *   `state-leftover` is the temporary file of a command that was stopped while it replaced the state.
 *   `calavera-link` is a symbolic link at `.calavera`. `gitignore` and `hook-script` are the marker
 *   lines in `.gitignore`, with the `artifact-cache` block, and in a Git hook script.
 *
 * @typedef {object} EjectItem One footprint item `eject` removes.
 * @property {EjectItemKind} kind
 * @property {string} path The file or folder to delete, or the file to edit.
 * @property {string} [unreadable] Why the item stays, when Calavera cannot read all of it.
 * @property {true} [wholeFolder] That the item was listed as a folder, which goes with all it holds.
 * @property {"delete" | "edit"} action An edit removes only Calavera's text from a file that stays.
 * @property {"unedited" | "edited" | "cannot-detect" | "not-checked"} edits What the item's check
 *   found. `not-checked` is Calavera's own record, cache, or transient folder, which has no check.
 * @property {string} [reason] Why the item is edited, or why its edits cannot be detected.
 * @property {string} [note] What the change does besides removing Calavera's text, which the
 *   person approves with it: for an MCP entry in a JSON harness file, that the formatter also
 *   changes the layout of the rest of the file.
 * @property {{ path: string, edits: "unedited" | "edited" }} [payload] For a package folder that a
 *   lock entry names, the payload checked against the entry's `payloadHash`.
 * @property {string[]} [removedLines] For an edit, the lines it removes. For a guidance section, the
 *   lines between its markers, also when the whole file goes. For a
 *   JSON harness file, which eject rewrites whole, each removed member as JSON: the `calavera`
 *   entry, or the `mcpServers` or `mcp` object it empties, and the `$schema` it removes.
 * @property {string} [contents] For an edit, the file's text afterward. For an MCP entry or a hook
 *   script, it stays internal, because the file can hold tokens (ADR-0017, Amendment 3).
 * @property {{ line: number, before?: string, after?: string }} [around] For an MCP entry, where
 *   Calavera's text starts in the file, and the nearest line that is not blank before it and after
 *   it, with their values hidden, so the person's other servers and their `env` or `headers`
 *   tokens never reach a terminal log or `--json` (ADR-0017, Amendment 3).
 * @property {string} seen What `seenAt` read for the item when it was listed. `changedItems` reads it
 *   again, and nothing is removed in any folder when an item changed.
 *
 * @typedef {object} EjectOutcome What `removeItems` did with each item it was given.
 * @property {EjectItem[]} removed
 * @property {{ item: EjectItem, error: Error }[]} failed Items whose removal failed, with the cause.
 * @property {{ item: EjectItem, reason: string }[]} skipped Items left because another removal
 *   failed: the lock while a package folder it checks stays, the `.gitignore` block of a cache
 *   that could not be deleted, and the last record (`lastRecordOf`).
 *
 * @typedef {object} EjectReport Footprint text `eject` keeps, for the person to act on
 *   (ADR-0017, Decision 4). It does not count as work for `eject` (Decision 8).
 * @property {string} path
 * @property {string} reason What `eject` found, why it keeps it, and what the person can do.
 *
 * @typedef {object} EjectProblem A harness file that cannot be read or parsed, so nothing says whether
 *   it holds an entry of Calavera's. The list returns it, and the caller decides what it means:
 *   `eject` stops (`refuseProblems`).
 * @property {string} path
 * @property {string} reason What is wrong, as a sentence without its period.
 * @property {string} remedy What the person can do, as a sentence without its period.
 * @property {Error} cause An error without any text of the file, which can hold a token.
 *
 * @typedef {object} CommandWords How a message names the command that lists or removes, so a command
 *   other than `eject` speaks for itself.
 * @property {string} command Its name.
 * @property {string} stopped How a stop starts: that the command stopped, and before what.
 * @property {string} again The last step of a remedy, as an instruction that starts in lowercase.
 *
 * @typedef {object} PlannedPart What one planner found in a project folder.
 * @property {EjectItem[]} [items]
 * @property {EjectReport[]} [reported]
 * @property {EjectProblem[]} [problems]
 * @property {EjectReport[]} [away] Text of Calavera's that a path leading out of the folder reaches.
 *   It is reported unless another folder of the project lists the same file.
 *
 * @typedef {object} EjectPlan The footprint of one project folder.
 * @property {string} root The project folder, as a real, absolute path.
 * @property {EjectItem[]} items Every footprint item that exists, in no particular order.
 * @property {EjectReport[]} reported Footprint text that `eject` keeps and reports.
 * @property {string[]} kept Files in `.calavera/` and `.agents/calavera/` that `eject` does not
 *   name, so it keeps them and the folders that hold them.
 * @property {string[]} keptRecords The records among the reported paths: the state, the lock, or the
 *   recipe. While one stays, `eject` has not finished.
 * @property {EjectProblem[]} problems
 *
 * @typedef {object} AgentGuidanceTexts The texts the bootstrap writes now, formatted by the
 *   project's formatter, from `agentBootstrapTexts` in `index.js`.
 * @property {string} file `CALAVERA.md`.
 * @property {string} section The marked section in `AGENTS.md`.
 * @property {string} earlierSection The section that releases before ADR-0034 appended there.
 * @property {string[]} mcp `.agents/calavera/mcp.md`, one text for each package manager.
 *
 * @typedef {object} EjectSources What the items are checked against. The functions take a project
 *   folder, and are called only for a folder that needs them, because loading a project's formatter
 *   can fail.
 * @property {{ command: string, args: string[] }[]} mcpLaunchCommands The MCP launch command for
 *   each package manager, which the `calavera` entry in each harness file is checked against.
 * @property {(root: string) => Promise<AgentGuidanceTexts>} guidanceTexts
 * @property {(root: string) => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
 *   The formatter that writes a JSON harness file's text once its entry is removed.
 */

/**
 * An item as a result shows it, without the value the check before removal compares. The text an MCP
 * harness file or a hook script holds afterward can include tokens, so it stays internal too
 * (ADR-0017, Amendment 3).
 *
 * @param {EjectItem} item
 */
export function visibleItem(item) {
  const { seen: _seen, unreadable: _unreadable, wholeFolder: _wholeFolder, ...visible } = item;
  if (item.kind === "mcp-entry" || item.kind === "hook-script") delete visible.contents;
  // A file that goes whole with Calavera's own text loses no line of the person's.
  if (item.kind === "guidance-section" && item.action === "delete" && item.edits === "unedited") {
    delete visible.removedLines;
  }
  return visible;
}

/** The kinds whose path is a folder. A folder at the path of any other kind is not Calavera's. */
const FOLDER_KINDS = new Set(["cache", "transient", "base-skill", "package-folder"]);
/** The records whose presence means that Calavera's footprint is there (ADR-0033, Decision 2). */
const RECORD_KINDS = new Set(["state", "lock", "recipe"]);

/** @type {CommandWords} */
export const EJECT_WORDS = {
  command: "eject",
  stopped: "eject stopped before removing anything",
  again: "run eject again",
};

/** @param {unknown} error */
function codeOf(error) {
  return /** @type {NodeJS.ErrnoException} */ (error).code;
}

/**
 * Runs `read` again when an entry disappears while it is read, because another command deletes it, or
 * because `rm` failed and still finishes the deletes it started. Each time, there is less to read, so
 * a few times are enough.
 *
 * @template T
 * @param {() => Promise<T>} read
 * @returns {Promise<T>}
 */
async function whileEntriesDisappear(read) {
  for (let left = 20; ; left -= 1) {
    try {
      return await read();
    } catch (error) {
      if (codeOf(error) !== "ENOENT" || left === 0) throw error;
    }
  }
}

/** @param {unknown} error */
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The error for a path that a permission, or a symbolic link that leads back to itself, kept Calavera
 * from reading, with the remedy. Any other error comes back as it is.
 *
 * @param {unknown} error
 * @param {CommandWords} words
 */
function readFailure(error, { stopped, again }) {
  const loops = codeOf(error) === "ELOOP";
  if (!loops && !isAccessError(error)) return error;
  const why = loops
    ? "a symbolic link leads back to itself"
    : "it cannot read everything it would remove";
  const fix = loops ? "Repair or remove that link" : "Fix the permission";
  return Object.assign(
    new Error(`${stopped}, because ${why}: ${messageOf(error)}. ${fix}, then ${again}.`, {
      cause: error,
    }),
    { code: codeOf(error) },
  );
}

/**
 * The message of a recovery that failed, with one remedy. Some of these messages end with their own.
 *
 * @param {unknown} error
 */
function recoveryProblem(error) {
  const message = messageOf(error);
  if (message.endsWith(" again.")) return message;
  return `${message.replace(/\.$/, "")}. Once that is fixed, ${EJECT_WORDS.again}.`;
}

/** The value the check compares for an item that Calavera cannot read all of. */
const UNREADABLE = "unreadable";

/**
 * What the check before removal compares for an item (ADR-0033, Decision 4), with the error when a
 * permission kept Calavera from reading all of it. The value is then `UNREADABLE`, so an item that
 * could be read only at one of the two times counts as changed.
 *
 * @param {string} root
 * @param {EjectItemKind} kind
 * @param {string} path
 * @returns {Promise<{ seen: string, error?: NodeJS.ErrnoException }>}
 */
async function seenFor(root, kind, path) {
  try {
    const seen = await seenAt(root, path, {
      identityOnly: kind === "cache" || kind === "empty-folder",
    });
    // The contents of the cache are not compared, but `own` reads them for a repository.
    if (kind === "cache" && (await entryKind(resolve(root, path))) === "folder") {
      await repositoryBelow(root, path);
    }
    return { seen };
  } catch (error) {
    if (!isAccessError(error)) throw error;
    // Only the link goes, so it does not matter that what it leads to cannot be read.
    const isLink = (await entryKind(resolve(root, path)).catch(() => undefined)) === "link";
    if (isLink) return { seen: await seenAt(root, path, { identityOnly: true }) };
    return { seen: UNREADABLE, error: /** @type {NodeJS.ErrnoException} */ (error) };
  }
}

/**
 * The item for an entry that is Calavera's by its path and that Calavera cannot read all of. The list
 * names it, `removeItems` keeps it and removes the rest, and a second run finishes once it can be read
 * (ADR-0033, Decision 4).
 *
 * @param {EjectItemKind} kind
 * @param {string} path
 * @param {NodeJS.ErrnoException} error
 * @param {CommandWords} words
 * @returns {EjectItem}
 */
function unreadableItem(kind, path, error, { command }) {
  const problem = FOLDER_KINDS.has(kind)
    ? `Calavera could not list every entry of ${path} (${error.message}), so ${CANNOT_DETECT} for what it could not list.`
    : `Calavera could not read ${path} (${error.message}), so ${CANNOT_DETECT}.`;
  return {
    kind,
    path,
    action: "delete",
    edits: "cannot-detect",
    reason: problem,
    note: `${command} leaves it unless you make it readable first.`,
    seen: UNREADABLE,
    unreadable: `Calavera cannot read all of ${path} (${error.code}), so ${command} leaves it. Make it readable, with everything in it, or remove it yourself.`,
  };
}

/**
 * Whether two texts are the same, with a Windows line ending (`\r\n`) counting as the Unix one
 * (`\n`), as `findEarlierGuidance` counts it.
 *
 * @param {string} text
 * @param {string} written
 */
function sameText(text, written) {
  return text.replaceAll("\r\n", "\n") === written.replaceAll("\r\n", "\n");
}

/**
 * The artifact lock, with every entry an object that names an ID and a version, so the package
 * folders can be matched against it.
 *
 * @param {string} root
 */
async function readCheckedLock(root) {
  const lock = await readLock(root);
  const malformed = lock.artifacts.findIndex(
    (entry) =>
      entry === null ||
      typeof entry !== "object" ||
      typeof entry.id !== "string" ||
      typeof entry.version !== "string",
  );
  if (malformed !== -1) {
    throw new Error(`artifact entry ${malformed} does not name a string id and version`);
  }
  return lock;
}

/**
 * Reads a record a check needs. A record that cannot be read is treated as missing, so the items it
 * checks are listed as edited, as ADR-0017 Decision 2 treats a missing record, and the reason says
 * why.
 *
 * @template T
 * @param {string} path
 * @param {() => Promise<T>} read
 * @returns {Promise<{ value: T | undefined, problem?: string }>}
 */
async function readRecord(path, read) {
  try {
    return { value: await read() };
  } catch (error) {
    return {
      value: undefined,
      problem: `Calavera could not read ${path} (${messageOf(error)}), so the items it checks are listed as edited or as unknown.`,
    };
  }
}

/**
 * The entries of the base skill that its record's hash does not cover: `hashAiInstall` hashes only
 * regular files, so it skips symbolic links and empty folders.
 *
 * @param {string} root
 * @param {string} [path]
 * @returns {Promise<string[]>}
 */
async function uncoveredSkillEntries(root, path = BASE_SKILL_PATH) {
  /** @type {string[]} */
  const uncovered = [];
  for (const entry of await readdir(resolve(root, path), { withFileTypes: true })) {
    const entryPath = `${path}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      uncovered.push(entryPath);
    } else if (entry.isDirectory()) {
      const inside = await uncoveredSkillEntries(root, entryPath);
      if ((await readdir(resolve(root, entryPath))).length === 0) uncovered.push(entryPath);
      uncovered.push(...inside);
    }
  }
  return uncovered.sort();
}

/** @param {string} text */
const capitalized = (text) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/**
 * The payload's hash as apply computes it, or undefined when it cannot be computed, such as when
 * the payload is missing.
 *
 * @param {string} payloadPath
 */
async function payloadHashOf(payloadPath) {
  try {
    return await hashArtifactPayload(payloadPath);
  } catch {
    return undefined;
  }
}

/**
 * How the base skill compares with its record. What the record's hash does not cover is named, so the
 * list never calls it unedited (ADR-0017, Amendment 1).
 *
 * @param {string} root
 * @param {import("./state.js").CalaveraState | undefined} state
 * @param {string | undefined} stateProblem
 * @param {CommandWords} words
 * @returns {Promise<Pick<EjectItem, "edits" | "reason">>}
 */
async function baseSkillEdits(root, state, stateProblem, { command }) {
  const record = state?.aiArtifacts.find(({ path }) => path === BASE_SKILL_PATH);
  const folder = resolve(root, BASE_SKILL_PATH);
  /** @type {string} */
  let installed;
  /** @type {string[]} */
  let uncovered = [];
  if ((await entryKind(folder)) === "folder") {
    installed = await hashAiInstall("skill", folder);
    uncovered = await uncoveredSkillEntries(root);
  } else {
    installed = "unreadable: it is a file, not a folder";
  }
  const uncoveredNote =
    uncovered.length > 0
      ? `the record's hash does not cover symbolic links or empty folders, so ${CANNOT_DETECT} for: ${uncovered.join(", ")}.`
      : "";
  /** @param {string} reason */
  const withNote = (reason) =>
    uncoveredNote === "" ? reason : `${reason} ${capitalized(uncoveredNote)}`;
  if (!record) {
    return {
      edits: "edited",
      reason: withNote(
        stateProblem ??
          `${STATE_PATH} holds no record of the base Calavera skill, so ${command} cannot tell whether you edited it.`,
      ),
    };
  }
  if (installed !== record.hash) {
    return {
      edits: "edited",
      reason: withNote(
        `The base Calavera skill has local edits (installed=${installed}, state=${record.hash}).`,
      ),
    };
  }
  return uncoveredNote === ""
    ? { edits: "unedited" }
    : {
        edits: "cannot-detect",
        reason: `The base Calavera skill matches its record, but ${uncoveredNote}`,
      };
}

/**
 * Why the lines of the `artifact-cache` block count as edited, or undefined when they match their
 * record. The block goes whole either way (ADR-0033, Decision 1).
 *
 * @param {import("./state.js").CalaveraState | undefined} state
 * @param {string | undefined} stateProblem
 * @param {string} lines The lines between the markers.
 * @param {CommandWords} words
 */
function cacheBlockEdit(state, stateProblem, lines, { command }) {
  const record = state?.gitignoreBlocks.find(
    ({ integration }) => integration === ARTIFACT_CACHE_BLOCK,
  );
  if (record === undefined) {
    return (
      stateProblem ??
      `${STATE_PATH} holds no record of the ${ARTIFACT_CACHE_BLOCK} block, so ${command} cannot tell whether you edited it.`
    );
  }
  return record.lines.join("\n") === lines
    ? undefined
    : "The artifact-cache block was edited since Calavera wrote it.";
}

/**
 * Lists a file that `eject` deletes whole, checked against the texts Calavera wrote: a guidance file
 * or a `.coderabbit.yaml` that Calavera created. For a symbolic link in its place, only the link
 * goes.
 *
 * @param {"guidance-file" | "calavera-guidance" | "fallback-guidance" | "mcp-notes" | "coderabbit-config"} kind
 * @param {string} path
 * @param {Pick<import("./eject-location.js").TextEntry, "linked" | "seen">} entry
 * @param {boolean} written Whether the text is one Calavera wrote.
 * @param {CommandWords} words
 * @param {string} [editedReason] Why the text counts as edited; needed only when `written` is
 *   false.
 * @returns {EjectItem}
 */
function textFileItem(kind, path, { linked, seen }, written, words, editedReason) {
  /** @type {EjectItem} */
  const item = { kind, path, action: "delete", edits: written ? "unedited" : "edited", seen };
  if (linked) {
    return {
      ...item,
      edits: written ? "cannot-detect" : "edited",
      reason: written
        ? linkReason(path, words)
        : `${path} is a symbolic link. ${editedReason} ${onlyLink(words)}`,
    };
  }
  return written ? item : { ...item, reason: editedReason };
}

/** @param {CommandWords} words */
const onlyLink = ({ command }) => `${command} removes only the link, not what it leads to.`;

/** @param {string} path @param {CommandWords} words */
const linkReason = (path, words) =>
  `${path} is a symbolic link, which no record covers; ${CANNOT_DETECT}. ${onlyLink(words)}`;

/** @param {CommandWords} words */
const markerOnlyReason = ({ command }) =>
  `${AGENT_BOOTSTRAP_GUIDANCE_FILE} holds guidance marked ${AGENT_BOOTSTRAP_MARKER}, such as guidance an earlier release wrote that was edited or merged by hand. ${command} cannot tell where it ends, so it leaves it; remove it yourself if you no longer want it.`;

/**
 * Whether an edit of `path` would leave the project folder or reach into another Git repository.
 *
 * @param {string} root
 * @param {string} path
 */
async function leadsOut(root, path) {
  return !(await locationOf(root, path, "edit")).inside;
}

const LEADS_OUT = "leads outside the project folder or into another Git repository";

/**
 * The text once the lines from `startIndex` to `endIndex` are removed, with the blank line Calavera
 * added before them; every other line stays. The bootstrap appends both the guidance section and
 * the Codex table after one blank line.
 *
 * @param {string[]} lines The text split on `\n`, so a line may end with `\r`.
 * @param {number} startIndex
 * @param {number} endIndex
 */
function withoutLines(lines, startIndex, endIndex) {
  const before = lines.slice(0, startIndex);
  const after = lines.slice(endIndex + 1);
  // The bootstrap appends the text after one blank line (`planAgentsSection` in
  // index.js, `writeCodexMcpConfig` in mcp-config.js). That line goes only when a blank line or the
  // end of the file follows the text, so what the person wrote right after it stays separate.
  const blank = (/** @type {string | undefined} */ line) => line?.replace(/\r$/, "") === "";
  if (blank(before.at(-1)) && (after.length === 0 || blank(after[0]))) before.pop();
  // When the removed text ends the file without a line break, the line before it still owns the
  // line break that separated the two, so it keeps it. With no line before it, the pushed line
  // joins to the same empty text.
  if (after.length === 0) after.push("");
  return [...before, ...after].join("\n");
}

/**
 * The text of `AGENTS.md` once the guidance section is removed: the markers, the lines between
 * them, and the blank line Calavera added before the start marker go, and every other line stays.
 *
 * @param {import("./utils/marked-block.js").FoundBlock} found
 */
function withoutGuidanceSection(found) {
  const { lines, startIndex, endIndex } = found;
  // ADR-0034: the bootstrap puts the section right after the last line, with no blank line before
  // it and no line break after it, only when the file ended without a line break. The blank line it
  // otherwise adds ends the way the section's lines do, so any other line is the person's.
  const eol = lines[startIndex]?.endsWith("\r") ? "\r" : "";
  if (endIndex === lines.length - 1 && startIndex > 0 && lines[startIndex - 1] !== eol) {
    const before = lines.slice(0, startIndex).join("\n");
    // The `\r` of the line break the bootstrap added goes with it.
    return eol && before.endsWith("\r") ? before.slice(0, -1) : before;
  }
  return withoutLines(lines, startIndex, endIndex);
}

/**
 * Plans the guidance in `AGENTS.md` (ADR-0017, Decision 2; ADR-0034, Decision 4). A marked section is
 * removed with every line in it, and the file goes with it when Calavera created it and only blank
 * lines are left. Without section markers, a file that holds a text Calavera wrote as a whole file is
 * deleted, an edited one is kept and reported, and guidance that carries only the marker elsewhere in
 * the file, such as a hand merge, is reported. A broken or changed section marker is a hard stop
 * (ADR-0017, Decision 7).
 *
 * @param {string} root
 * @param {() => Promise<AgentGuidanceTexts>} guidanceTexts
 * @param {boolean} createdAgentsFile Whether the state records that Calavera created the file.
 * @param {CommandWords} words
 * @returns {Promise<PlannedPart>}
 */
async function planAgentsGuidance(root, guidanceTexts, createdAgentsFile, words) {
  const { command } = words;
  const path = AGENT_BOOTSTRAP_GUIDANCE_FILE;
  const entry = await readTextEntry(root, path);
  // `AGENTS.md` is the project's file, so anything there that is not a file holds no guidance.
  if (entry === undefined) return {};
  const { text, seen } = entry;
  // An earlier run removed the section and could not read the state that says who created the file.
  if (createdAgentsFile && !entry.linked && text.trim() === "") {
    return { items: [textFileItem("guidance-file", path, entry, true, words)] };
  }
  const hasSection = AGENT_BOOTSTRAP_SECTION_BLOCK.names.some((name) => text.includes(name));
  if (!hasSection && !text.includes(AGENT_BOOTSTRAP_MARKER)) return {};
  const removeByHand = "Remove it, both markers included, yourself if you no longer want it.";
  if (hasSection && (await leadsOut(root, path))) {
    return {
      away: [
        {
          path,
          reason: `${path} ${LEADS_OUT}, so ${command} leaves the Calavera guidance section there. ${removeByHand}`,
        },
      ],
    };
  }
  if (hasSection && !isUtf8Text(entry.bytes)) {
    // Rewriting the file would replace the bytes it cannot decode.
    return {
      reported: [
        {
          path,
          reason: `${path} is not UTF-8 text, so ${command} leaves the Calavera guidance section there. ${removeByHand}`,
        },
      ],
    };
  }
  const found = findMarkedBlock(path, text, AGENT_BOOTSTRAP_SECTION_BLOCK, words.again);
  if ("reason" in found) throw new Error(`${words.stopped}: ${found.reason}`);

  const guidance = await guidanceTexts();
  if (found.startIndex === -1) {
    if (sameText(text, guidance.file) || findEarlierGuidance("guidance", text) !== undefined) {
      return { items: [textFileItem("guidance-file", path, entry, true, words)] };
    }
    const wholeFile = text.split(/\r?\n/, 1)[0] === AGENT_BOOTSTRAP_MARKER;
    return {
      reported: [
        {
          path,
          reason: wholeFile
            ? `${path} holds Calavera's guidance with changes, and it has no section markers, so ${command} cannot separate Calavera's text from yours. ${command} leaves the file; remove Calavera's guidance from it yourself if you no longer want it.`
            : markerOnlyReason(words),
        },
      ],
    };
  }

  const bare = found.lines.map((line) => line.replace(/\r$/, ""));
  const section = bare.slice(found.startIndex, found.endIndex + 1).join("\n");
  const contents = withoutGuidanceSection(found);
  const unedited =
    section === guidance.section.replaceAll("\r\n", "\n").trimEnd() ||
    section === guidance.earlierSection.replaceAll("\r\n", "\n").trimEnd() ||
    findEarlierGuidance("section", section) !== undefined;
  // Calavera created the file, and nothing but blank lines is left, so the file goes too.
  const deletesFile = createdAgentsFile && !entry.linked && contents.trim() === "";
  return {
    items: [
      {
        kind: "guidance-section",
        path,
        action: deletesFile ? "delete" : "edit",
        edits: unedited ? "unedited" : "edited",
        ...(unedited
          ? {}
          : {
              reason: `The Calavera guidance section in ${path} differs from every section Calavera wrote, so it was edited or reformatted. ${command} removes every line between its markers, your edits included.`,
            }),
        // Also when the whole file goes, so that a caller can compare only the section.
        removedLines: found.current === "" ? [] : found.current.split("\n"),
        ...(deletesFile ? {} : { contents }),
        seen,
      },
    ],
    reported: contents.includes(AGENT_BOOTSTRAP_MARKER)
      ? [{ path, reason: markerOnlyReason(words) }]
      : [],
  };
}

/**
 * Plans a guidance file that only Calavera writes: `CALAVERA.md`, `.agents/calavera/mcp.md`, or an
 * `AGENTS.calavera.md` that an earlier release left. It goes by its name, edited or not, and its text
 * is checked against the current texts and the texts every release wrote only to mark an edit
 * (ADR-0033, Decision 1). Anything other than a file at its path is reported and left.
 *
 * @param {string} root
 * @param {"calavera-guidance" | "fallback-guidance" | "mcp-notes"} kind
 * @param {string} path
 * @param {(text: string) => Promise<boolean>} written Whether a text is one Calavera wrote.
 * @param {string} editedReason
 * @param {CommandWords} words
 * @returns {Promise<PlannedPart>}
 */
async function planCalaveraGuidanceFile(root, kind, path, written, editedReason, words) {
  const absolute = resolve(root, path);
  if ((await entryKind(absolute)) === undefined || !(await hasExactName(absolute))) return {};
  let entry;
  try {
    entry = await readTextEntry(root, path);
  } catch (error) {
    if (!isAccessError(error)) throw error;
    const { seen, error: cause } = await seenFor(root, kind, path);
    return {
      items: [
        cause === undefined
          ? textFileItem(kind, path, { linked: true, seen }, true, words)
          : unreadableItem(kind, path, cause, words),
      ],
    };
  }
  if (entry === undefined) {
    return {
      reported: [
        {
          path,
          reason: `${path} is not a file, so ${words.command} cannot check it against the text Calavera writes, and leaves it. Remove it yourself if Calavera's guidance is all it holds.`,
        },
      ],
    };
  }
  return {
    items: [textFileItem(kind, path, entry, await written(entry.text), words, editedReason)],
  };
}

/**
 * Plans every guidance item of the footprint (ADR-0017, Decision 2).
 *
 * @param {string} root
 * @param {() => Promise<AgentGuidanceTexts>} guidanceTexts
 * @param {boolean} createdAgentsFile Whether the state records that Calavera created `AGENTS.md`.
 * @param {CommandWords} words
 * @returns {Promise<PlannedPart[]>}
 */
async function planGuidance(root, guidanceTexts, createdAgentsFile, words) {
  const written = async (/** @type {string} */ text) =>
    sameText(text, (await guidanceTexts()).file) ||
    findEarlierGuidance("guidance", text) !== undefined;
  return [
    await planAgentsGuidance(root, guidanceTexts, createdAgentsFile, words),
    await planCalaveraGuidanceFile(
      root,
      "calavera-guidance",
      AGENT_BOOTSTRAP_CALAVERA_FILE,
      written,
      `${AGENT_BOOTSTRAP_CALAVERA_FILE} differs from the guidance every Calavera release wrote, so it holds edits or is a file of your own.`,
      words,
    ),
    await planCalaveraGuidanceFile(
      root,
      "fallback-guidance",
      AGENT_BOOTSTRAP_FALLBACK_GUIDANCE_FILE,
      written,
      `${AGENT_BOOTSTRAP_FALLBACK_GUIDANCE_FILE} differs from the guidance every Calavera release wrote, so it holds edits.`,
      words,
    ),
    await planCalaveraGuidanceFile(
      root,
      "mcp-notes",
      AGENT_BOOTSTRAP_MCP_FILE,
      async (text) =>
        (await guidanceTexts()).mcp.some((notes) => sameText(text, notes)) ||
        findEarlierGuidance("mcp", text) !== undefined,
      `${AGENT_BOOTSTRAP_MCP_FILE} differs from the MCP setup notes every Calavera release wrote, so it holds edits.`,
      words,
    ),
  ];
}

/**
 * Plans `.coderabbit.yaml` (ADR-0017, Decision 2). Calavera records nothing about the file, so
 * `eject` decides by its first line: Calavera writes it when it creates the file whole and never
 * when it adds its filters to an existing file (owner confirmation of 2026-11-17 on #678). A file
 * that starts with that line is Calavera's: it is unedited when its text is one a release wrote,
 * created or updated, and otherwise it is listed as edited and removed after approval (Decision
 * 6). Any other file existed before Calavera added its filters, so `eject` leaves it and reports
 * each line that holds the `!.calavera/packages/**` filter, for the person to remove (Decision 4).
 * Anything other than a file at the path is reported and left, because `eject` cannot read it.
 *
 * @param {string} root
 * @param {CommandWords} words
 * @returns {Promise<PlannedPart>}
 */
async function planCodeRabbitConfig(root, words) {
  const { command } = words;
  const path = CODE_RABBIT_CONFIG_PATH;
  const kind = await entryKind(resolve(root, path));
  if (kind === undefined) return {};
  const entry = await readTextEntry(root, path).catch((error) => {
    if (kind === "link" && isAccessError(error)) return undefined;
    throw error;
  });
  if (entry === undefined) {
    return {
      reported: [
        {
          path,
          reason: `${path} is not a file, so ${command} cannot tell whether Calavera created it, and leaves it.`,
        },
      ],
    };
  }
  const { text } = entry;
  const lines = text.split("\n");
  const [firstLine] = lines;
  // `split` always returns at least one line, even for an empty text.
  if (firstLine?.replace(/\r$/, "") === CODE_RABBIT_CONFIG_FIRST_LINE) {
    return {
      items: [
        textFileItem(
          "coderabbit-config",
          path,
          entry,
          isCodeRabbitTextCalaveraWrote(text),
          words,
          `${path} starts with the line Calavera writes when it creates the file, but its text differs from every text a Calavera release wrote, so it holds edits.`,
        ),
      ],
    };
  }
  const filterLines = lines.flatMap((line, index) =>
    line.includes(CODE_RABBIT_PACKAGES_FILTER) ? [index + 1] : [],
  );
  if (filterLines.length === 0) return {};
  const where =
    filterLines.length === 1
      ? `Line ${filterLines[0]} holds`
      : `Lines ${filterLines.slice(0, -1).join(", ")} and ${filterLines.at(-1)} hold`;
  return {
    reported: [
      {
        path,
        reason: `${path} existed before Calavera added its review filters, so ${command} leaves the file as it is. ${where} the "${CODE_RABBIT_PACKAGES_FILTER}" filter Calavera added; remove it yourself if you no longer want it.`,
      },
    ],
  };
}

/** The MCP harness files the bootstrap writes (ADR-0017, Decision 2). */
const MCP_HARNESSES = /** @type {const} */ (["claude-code", "cursor", "opencode", "codex"]);
const CODEX_TABLE_HEADER = "[mcp_servers.calavera]";

/**
 * The report for a harness file whose path leads out of the project folder: `eject` never changes
 * such a file, so it keeps the entry, as it keeps the guidance section in such an `AGENTS.md`.
 *
 * @param {string} path
 * @param {CommandWords} words
 * @returns {PlannedPart}
 */
function mcpEntryAway(path, { command }) {
  return {
    away: [
      {
        path,
        reason: `${path} ${LEADS_OUT}, so ${command} leaves any calavera MCP entry the file may hold. Remove the entry yourself if you no longer want it.`,
      },
    ],
  };
}

/**
 * @param {string} path
 * @param {string} reason
 * @returns {PlannedPart}
 */
function mcpEntryKept(path, reason) {
  return { reported: [{ path, reason }] };
}

/**
 * @param {string} path
 * @param {Omit<EjectProblem, "path">} problem
 * @returns {PlannedPart}
 */
function mcpProblem(path, problem) {
  return { problems: [{ path, ...problem }] };
}

/**
 * The report for a harness file that is not UTF-8 text, which `eject` never rewrites. Nothing when
 * the file does not name Calavera at all.
 *
 * @param {string} path
 * @param {string} text
 * @param {CommandWords} words
 * @returns {PlannedPart}
 */
function mcpEntryNotUtf8(path, text, { command }) {
  return text.includes(MCP_EXECUTABLE)
    ? mcpEntryKept(
        path,
        `${path} is not UTF-8 text, so ${command} does not rewrite it and leaves any calavera MCP entry there. Remove the entry yourself if you no longer want it.`,
      )
    : {};
}

/**
 * The `key` object of a parsed harness file when it holds a `calavera` entry, or undefined.
 *
 * @param {unknown} config
 * @param {string} key
 */
function serversWithEntry(config, key) {
  if (!isPlainObject(config)) return undefined;
  const servers = config[key];
  return isPlainObject(servers) && Object.hasOwn(servers, "calavera") ? servers : undefined;
}

/**
 * Where a JSON harness file can hold the `calavera` entry, as `openCodeMcpLocations` lists them for
 * `opencode.json`.
 *
 * @typedef {import("./utils/mcp-config.js").OpenCodeMcpLocation | { name: "mcpServers", keys: string[], entries: unknown[] }} JsonMcpLocation
 */

/**
 * The `calavera` entries a parsed JSON harness file holds, in the order of the file, each with its
 * location. In `opencode.json`, `mcp.servers` counts only when it is OpenCode 2's object of servers,
 * so a server named `servers` is never read as one (ADR-0022, Decision 3).
 *
 * @param {unknown} config
 * @param {JsonMcpLocation[]} locations
 * @returns {{ location: JsonMcpLocation, entry: unknown }[]}
 */
function jsonMcpEntriesIn(config, locations) {
  const [first] = locations;
  if (first?.name !== "mcpServers") {
    return openCodeEntriesIn(
      config,
      /** @type {import("./utils/mcp-config.js").OpenCodeMcpLocation[]} */ (locations),
    );
  }
  const servers = serversWithEntry(config, "mcpServers");
  return servers === undefined ? [] : [{ location: first, entry: servers.calavera }];
}

/**
 * Plans the `calavera` entry in a JSON harness file: `.mcp.json` and `.cursor/mcp.json` under
 * `mcpServers`, and `opencode.json` under `mcp.servers`, or directly under `mcp`, where 2.2.0
 * through 6.2.1 wrote it (ADR-0022, Decision 4). An entry is unedited when it equals an entry a
 * release wrote at its location for some package manager, with the pinned version normalized
 * (owner decision of 2026-11-17), and it pins a version published on npm (ADR-0017, Amendment 6).
 * Each entry is judged on its own: an unedited one is removed, and an edited one is kept and
 * reported, naming its location. Removing an entry can empty the object that holds it, which then
 * goes too, and so on up to the top of the file, and in `opencode.json` the `$schema` Calavera
 * writes goes once nothing else remains. The file stays, even when it is left empty. JSON has no
 * comments, and `eject` rewrites the whole file through the project's formatter, as the bootstrap
 * writes it, so the note says when that changes the layout of the rest of the file. A rewrite that
 * would lose what the person wrote, as `rewriteLossProblem` finds it, keeps every entry and reports
 * it.
 *
 * A file that is not plain JSON is read as JSON with comments (JSONC), which OpenCode documents
 * for `opencode.json`. Its `calavera` entries are kept and reported, because a rewrite would lose
 * the comments, so `eject` never rewrites such a file. Only a file that is neither JSON nor JSONC
 * is a hard stop (ADR-0017, Decision 7; owner decision of 2026-11-19 on #678).
 *
 * @param {string} root
 * @param {string} path
 * @param {JsonMcpLocation[]} locations
 * @param {() => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
 * @param {CommandWords} words
 * @param {string} [schema] The `$schema` Calavera writes into this file, if any.
 * @returns {Promise<PlannedPart>}
 */
async function planJsonMcpEntry(root, path, locations, loadFormatter, words, schema) {
  const { command } = words;
  const entry = await readTextEntry(root, path);
  if (entry === undefined) return {};
  const { text, seen } = entry;
  if (!isUtf8Text(entry.bytes)) return mcpEntryNotUtf8(path, text, words);
  // `--init` writes into a file that opens with a byte order mark (BOM), which neither JSON.parse
  // nor jsonc-parser reads, so both read the text without it (#1221). The rewrite through
  // `writeJSON` drops the BOM, so it counts as a change to text Calavera did not write.
  const body = withoutBom(text);
  const inside = !(await leadsOut(root, path));
  /**
   * The entries, named by location, and what to do about them.
   *
   * @param {{ location: JsonMcpLocation }[]} found
   */
  const named = (found) => {
    const names = found.map(({ location }) => location.name).join(" and ");
    const [entries, them] = found.length === 1 ? ["entry", "it"] : ["entries", "them"];
    return {
      entries: `the calavera MCP ${entries} under ${names}`,
      remedy: `Remove ${them} yourself if you no longer want ${them}.`,
    };
  };
  /** @type {unknown} */
  let config;
  try {
    config = JSON.parse(body);
  } catch {
    /** @type {import("jsonc-parser").ParseError[]} */
    const errors = [];
    // An empty or whitespace-only file holds no entry, as it did before JSONC was read, so it is
    // left untouched rather than a stop.
    const jsonc = parseJsonc(body, errors, { allowTrailingComma: true, allowEmptyContent: true });
    // eject never changes a file outside the project, so it has no need to read it.
    if (!inside) return mcpEntryAway(path, words);
    const [problem] = errors;
    if (problem !== undefined) {
      return mcpProblem(path, {
        reason: `${path} cannot be parsed as JSON, nor as JSON with comments (JSONC): ${printParseErrorCode(problem.error)} at offset ${problem.offset}`,
        remedy: "Correct the file, or remove the calavera MCP entry from it yourself",
        // Never JSON.parse's own error: its message quotes the text around the error, which can
        // hold a token. This cause says only what went wrong and where.
        cause: new Error(
          `JSON with comments (JSONC) parse error ${printParseErrorCode(problem.error)} at ${positionOf(body, problem.offset)}`,
        ),
      });
    }
    const found = jsonMcpEntriesIn(jsonc, locations);
    if (found.length === 0) return {};
    const { entries, remedy } = named(found);
    return mcpEntryKept(
      path,
      `${path} is JSON with comments (JSONC), not plain JSON. ${command} would rewrite the whole file to remove ${entries} and lose the comments, so it never rewrites this file. ${remedy}`,
    );
  }
  const found = jsonMcpEntriesIn(config, locations);
  if (found.length === 0) return {};
  if (!inside) return mcpEntryAway(path, words);
  const edited = found.filter(
    ({ location, entry: calavera }) => !isCalaveraMcpEntry(calavera, location.entries),
  );
  const unedited = found.filter((each) => !edited.includes(each));
  /** @type {EjectReport[]} */
  const reported = edited.map(({ location, entry: calavera }) => ({
    path,
    reason: `The calavera entry under ${location.name} in ${path} ${pinsUnpublishedVersion(calavera, location.entries) ? UNPUBLISHED_PIN : "differs from the launch command Calavera writes for every package manager"}, so ${command} treats it as edited and leaves it. Remove it yourself if you no longer want it.`,
  }));
  if (unedited.length === 0) return { reported };
  const formatter = await loadFormatter();
  // A harness file can hold tokens, so the problem names the line of a number, not the number.
  const loss = await rewriteLossProblem(body, path, formatter, { withoutValues: true });
  if (loss !== undefined) {
    const { entries, remedy } = named(unedited);
    // The edited entries it keeps anyway are still reported (ADR-0017, Decision 4).
    return {
      reported: [
        ...reported,
        {
          path,
          reason: `${path} ${loss}. ${command} rewrites the whole file to remove ${entries}, so it leaves the file as it is rather than change that. ${remedy}`,
        },
      ],
    };
  }

  // `jsonMcpEntriesIn` found an object in `config`, so `config` is an object too.
  const next = structuredClone(/** @type {Record<string, unknown>} */ (config));
  /** @param {unknown} root @param {string[]} keys @returns {unknown} */
  const valueAt = (root, keys) =>
    keys.reduce((value, key) => (isPlainObject(value) ? value[key] : undefined), root);
  /** @param {string[]} keys */
  const objectAt = (keys) => {
    const value = valueAt(next, keys);
    return isPlainObject(value) ? value : undefined;
  };
  for (const { location } of unedited) delete objectAt(location.keys)?.calavera;
  // The keys of each member that goes: the entry, or the outermost object its removal emptied. An
  // object already gone was emptied by the removal of another entry inside it.
  const removedPaths = unedited.map(({ location }) => {
    let removedKeys = [...location.keys, "calavera"];
    for (let keys = location.keys; keys.length > 0; keys = keys.slice(0, -1)) {
      const object = objectAt(keys);
      if (object !== undefined && Object.keys(object).length > 0) break;
      delete objectAt(keys.slice(0, -1))?.[/** @type {string} */ (keys.at(-1))];
      removedKeys = keys;
    }
    return removedKeys;
  });
  // Every entry is deleted before any object is checked for emptiness, so two entries whose
  // removal empties the same object both end at it, and it is listed once. The saved patch for
  // #1204 listed it once for each entry.
  const removed = [...new Map(removedPaths.map((keys) => [JSON.stringify(keys), keys])).values()];
  // Calavera keeps no record of adding `$schema`, so a `$schema` with the value it writes, in a
  // file that holds nothing else, counts as Calavera's (ADR-0017, Decision 2).
  if (schema !== undefined && Object.keys(next).length === 1 && next.$schema === schema) {
    delete next.$schema;
    removed.push(["$schema"]);
  }
  const contents = await writeJSON(next, path, formatter);
  const tree = /** @type {import("jsonc-parser").Node} */ (parseTree(body));
  // `JSON.parse` read the file, so the tree has every removed member. They are listed in the order
  // the file holds them.
  const members = removed
    .map((keys) => ({
      keys,
      node: /** @type {import("jsonc-parser").Node} */ (
        /** @type {import("jsonc-parser").Node} */ (findNodeAtLocation(tree, keys)).parent
      ),
    }))
    .toSorted((a, b) => a.node.offset - b.node.offset);
  const lineAt = (/** @type {number} */ offset) => body.slice(0, offset).split("\n").length - 1;
  const around = aroundLines(
    body.split("\n"),
    lineAt(Math.min(...members.map(({ node }) => node.offset))),
    lineAt(Math.max(...members.map(({ node }) => node.offset + node.length))),
    jsonValuesHidden,
  );
  /** @type {EjectItem} */
  const item = {
    kind: "mcp-entry",
    path,
    action: "edit",
    edits: "unedited",
    removedLines: members.flatMap(({ keys }) =>
      `${JSON.stringify(keys.at(-1))}: ${toJSONText(valueAt(config, keys))}`.split("\n"),
    ),
    contents,
    around,
    seen,
  };
  if ((await writeJSON(config, path, formatter)) !== text) {
    // The rewrite changes text Calavera did not write, so the list says it.
    item.note = `${command} rewrites the whole of ${path} through the project's formatter (${formatter.description}), which also changes the layout of the rest of the file. ${command} does not print the rest of the file, because it can hold other servers' settings and tokens; review it with git diff afterward.`;
  }
  return { items: [item], reported };
}

/**
 * Whether `contents`, the Codex file once Calavera's table is removed, holds exactly what `text`
 * holds without the `calavera` entry: the same settings, and nothing else gone. An explicit
 * `[mcp_servers]` header the person wrote may stay as an empty table.
 *
 * @param {string} text
 * @param {string} contents
 */
function removesOnlyTheEntry(text, contents) {
  /** @type {Record<string, unknown>} */
  let after;
  try {
    after = parseToml(contents);
  } catch {
    // The result can fail to parse: a key the person added after Calavera's lines moves into the
    // table above once those lines go, and that table may already hold the key. Removing the
    // lines would then break the file, so the entry is not Calavera's text alone.
    return false;
  }
  const expected = parseToml(text);
  delete (/** @type {Record<string, unknown>} */ (expected.mcp_servers).calavera);
  if (isDeepStrictEqual(after, expected)) return true;
  // Without an explicit `[mcp_servers]` header, the table goes once `calavera` is its only entry.
  // When it holds other servers, `after` still holds them, so this comparison fails as it should.
  delete expected.mcp_servers;
  return isDeepStrictEqual(after, expected);
}

/**
 * Plans the `[mcp_servers.calavera]` table in `.codex/config.toml`. The file is parsed as TOML with
 * `smol-toml`, and a file that is not TOML is a hard stop, with the line and column where the
 * parser stopped, and never its message, which quotes the file's lines, as the cause
 * (ADR-0017, Decision 7). The entry is unedited when the file holds the table Calavera writes
 * for some package manager, with the pinned version normalized (owner decision of 2026-11-17)
 * and published on npm (ADR-0017, Amendment 6), and removing that text removes the whole entry
 * and nothing else, which parsing the result shows. Any other entry is kept and reported as edited, such as one with another key, a
 * subtable, a comment inside the table, or another layout or header spelling: removing Calavera's
 * lines would then leave part of the entry behind, or the lines are not there to remove. Text that
 * only looks like the table, such as lines inside a multi-line string, is never removed either.
 *
 * `eject` removes the table's lines, and the blank line Calavera added before them, so every other
 * line, comments included, stays.
 *
 * @param {string} root
 * @param {string} path
 * @param {import("./utils/mcp-config.js").McpLaunchCommand[]} entries The launch command for
 *   each package manager, from `calaveraMcpEntries`.
 * @param {CommandWords} words
 * @returns {Promise<PlannedPart>}
 */
async function planCodexMcpEntry(root, path, entries, words) {
  const entry = await readTextEntry(root, path);
  if (entry === undefined) return {};
  const { text, seen } = entry;
  if (!isUtf8Text(entry.bytes)) return mcpEntryNotUtf8(path, text, words);
  const inside = !(await leadsOut(root, path));
  /** @type {Record<string, unknown>} */
  let config;
  try {
    config = parseToml(text);
  } catch (error) {
    // eject never changes a file outside the project, so it has no need to read it.
    if (!inside) return mcpEntryAway(path, words);
    return mcpProblem(path, {
      reason: `${path} cannot be parsed as TOML${tomlPosition(error, " at ")}`,
      remedy: "Correct the file",
      // Never smol-toml's own error: its message carries a code frame of the file's lines, which
      // can hold a token. This cause says only where the parser stopped.
      cause: new Error(`TOML parse error${tomlPosition(error, " at ")}`),
    });
  }
  const servers = serversWithEntry(config, "mcp_servers");
  if (servers === undefined) return {};
  if (!inside) return mcpEntryAway(path, words);
  const why = pinsUnpublishedVersion(servers.calavera, entries)
    ? UNPUBLISHED_PIN
    : "differs from the table Calavera writes for every package manager";
  const edited = mcpEntryKept(
    path,
    `The ${CODEX_TABLE_HEADER} table in ${path} ${why}, so ${words.command} treats it as edited and leaves it. Remove it yourself if you no longer want it.`,
  );
  const expected = entries.map(createCodexMcpTomlBlock);
  const writtenPin = writtenVersion(entries);
  const lines = text.split("\n");
  const bare = lines.map((line) => line.replace(/\r$/, ""));
  for (const start of bare.keys()) {
    for (const block of expected) {
      const written = block.trimEnd().split("\n");
      const end = start + written.length - 1;
      const table = bare.slice(start, end + 1);
      // A table that pins a version npm does not have, or holds the placeholder, normalizes to
      // undefined, which equals no written table (#1219).
      if (
        normalizePublishedPin(table.join("\n"), writtenPin) !==
        normalizePinnedVersion(written.join("\n"))?.normalized
      ) {
        continue;
      }
      const contents = withoutLines(lines, start, end);
      if (!removesOnlyTheEntry(text, contents)) continue;
      return {
        items: [
          {
            kind: "mcp-entry",
            path,
            action: "edit",
            edits: "unedited",
            removedLines: table,
            contents,
            around: aroundLines(bare, start, end, tomlNeighborHidden(bare)),
            seen,
          },
        ],
      };
    }
  }
  return edited;
}

/**
 * Where an MCP entry sits in its file, for the list a person approves: the first line of
 * Calavera's text, and the nearest line that is not blank before it and after it, each with its
 * values hidden by `hide`. The rest of the file is never shown, because it can hold the person's
 * other servers and the tokens in their `env` or `headers` (ADR-0017, Amendment 3).
 *
 * @param {string[]} lines The file's lines.
 * @param {number} start The index of the first line of Calavera's text.
 * @param {number} end The index of its last line.
 * @param {(line: string, index: number) => string} hide Hides a line, given its index.
 * @returns {{ line: number, before?: string, after?: string }}
 */
function aroundLines(lines, start, end, hide) {
  /** @param {number} from @param {number} step */
  const nearest = (from, step) => {
    for (let index = from; index >= 0 && index < lines.length; index += step) {
      const line = (lines[index] ?? "").replace(/\r$/, "").trim();
      if (line !== "") return hide(line, index);
    }
    return undefined;
  };
  const before = nearest(start - 1, -1);
  const after = nearest(end + 1, 1);
  return {
    line: start + 1,
    ...(before === undefined ? {} : { before }),
    ...(after === undefined ? {} : { after }),
  };
}

// The token kinds of `jsonc-parser`'s scanner. Its `SyntaxKind` is a TypeScript `const enum`,
// which does not exist at run time, so the values from its type declarations are written here.
const JSON_TOKEN = Object.freeze({
  openBrace: 1,
  closeBrace: 2,
  openBracket: 3,
  closeBracket: 4,
  comma: 5,
  colon: 6,
  string: 10,
  unknown: 16,
  end: 17,
});
/** @type {Map<number, string>} */
const JSON_PUNCTUATION = new Map([
  [JSON_TOKEN.openBrace, "{ "],
  [JSON_TOKEN.closeBrace, " }"],
  [JSON_TOKEN.openBracket, "["],
  [JSON_TOKEN.closeBracket, "]"],
  [JSON_TOKEN.comma, ", "],
  [JSON_TOKEN.colon, ": "],
]);

/**
 * A line of a JSON file with every value hidden: the scanner splits the line into tokens, a
 * string the next token's colon makes a key stays, punctuation stays, and every other string,
 * number, `true`, `false`, and `null` becomes `…`. A line the scanner cannot read is hidden whole.
 * eject edits only a file that parsed as plain JSON, so a line holds no comments.
 *
 * @param {string} line
 */
function jsonValuesHidden(line) {
  const scanner = createScanner(line, true);
  /** @type {{ kind: number, value: string }[]} */
  const tokens = [];
  for (let kind = scanner.scan(); kind !== JSON_TOKEN.end; kind = scanner.scan()) {
    if (kind === JSON_TOKEN.unknown || scanner.getTokenError() !== 0) return "…";
    tokens.push({ kind, value: scanner.getTokenValue() });
  }
  const text = tokens
    .map(({ kind, value }, index) => {
      const punctuation = JSON_PUNCTUATION.get(kind);
      if (punctuation !== undefined) return punctuation;
      const isKey = kind === JSON_TOKEN.string && tokens[index + 1]?.kind === JSON_TOKEN.colon;
      return isKey ? JSON.stringify(value) : "…";
    })
    .join("")
    // An empty object, where the closing brace follows the opening one, needs no double space.
    .replaceAll("{  }", "{}")
    .trim();
  return text === "" ? "…" : text;
}

// A complete TOML table header, `[table]` or `[[array.of.tables]]`, whose keys are bare, basic, or
// literal, followed by nothing or a comment. Group 1 is the header without the comment.
const TOML_KEY = String.raw`(?:[A-Za-z0-9_-]+|"(?:[^"\\\n]|\\.)*"|'[^'\n]*')`;
const TOML_HEADER = new RegExp(
  String.raw`^(\[\s*${TOML_KEY}(?:\s*\.\s*${TOML_KEY})*\s*\]|\[\[\s*${TOML_KEY}(?:\s*\.\s*${TOML_KEY})*\s*\]\])\s*(?:#.*)?$`,
);

/**
 * Hides a TOML line around Calavera's table, for the file whose lines are `lines`. Only a complete
 * table header prints, without its comment; every other line is hidden whole. A line that only
 * looks like a header, inside a multi-line string or array, is hidden too: the text before it
 * then does not parse as TOML on its own.
 *
 * @param {string[]} lines
 * @returns {(line: string, index: number) => string}
 */
function tomlNeighborHidden(lines) {
  return (line, index) => {
    const header = TOML_HEADER.exec(line)?.[1];
    if (header === undefined) return "…";
    try {
      parseToml(header);
      parseToml(lines.slice(0, index).join("\n"));
    } catch {
      return "…";
    }
    return header;
  };
}

/**
 * Plans the `calavera` entry in each MCP harness file (ADR-0017, Decision 2). A file that cannot be
 * read or parsed is returned as a problem.
 *
 * @param {string} root
 * @param {{ command: string, args: string[] }[]} launches The MCP launch command for each package
 *   manager.
 * @param {() => Promise<import("./utils/project-formatter.js").ProjectFormatter>} loadFormatter
 *   Called only when a JSON harness file holds an entry to remove.
 * @param {CommandWords} words
 * @returns {Promise<PlannedPart[]>}
 */
async function planMcpEntries(root, launches, loadFormatter, words) {
  /** @param {(typeof MCP_HARNESSES)[number]} harness @param {string} path */
  const plan = (harness, path) => {
    if (harness === "codex") {
      const entries = /** @type {import("./utils/mcp-config.js").McpLaunchCommand[]} */ (
        calaveraMcpEntries(harness, launches)
      );
      return planCodexMcpEntry(root, path, entries, words);
    }
    /** @type {JsonMcpLocation[]} */
    const locations =
      harness === "opencode"
        ? openCodeMcpLocations(launches)
        : [
            {
              name: "mcpServers",
              keys: ["mcpServers"],
              entries: calaveraMcpEntries(harness, launches),
            },
          ];
    const schema = harness === "opencode" ? OPENCODE_CONFIG_SCHEMA : undefined;
    return planJsonMcpEntry(root, path, locations, loadFormatter, words, schema);
  };
  const parts = [];
  for (const harness of MCP_HARNESSES) {
    const path = /** @type {string} */ (projectMcpConfigPath(harness));
    try {
      parts.push(await plan(harness, path));
    } catch (error) {
      if (!isAccessError(error)) throw error;
      const cause = /** @type {NodeJS.ErrnoException} */ (error);
      const reason = `${path} cannot be read (${cause.code})`;
      parts.push(mcpProblem(path, { reason, remedy: "Fix the permission", cause }));
    }
  }
  return parts;
}

/**
 * A plan while the folders are listed: `away` holds the reports that another folder can make
 * unnecessary, each with the real path of the entry.
 *
 * @typedef {EjectPlan & { away: (EjectReport & { real: string, record: boolean })[] }} DraftPlan
 */

/**
 * Settles the entries that more than one path leads to, in one folder or across folders (ADR-0033,
 * Decision 3), so each file is written once.
 *
 * - When two folders list the same entry, such as an `AGENTS.md` that a member links to the root's,
 *   the folder that holds the file keeps the item, and nothing is reported. The same holds for a
 *   Git hook script that links to another one.
 * - When different changes lead to one file, such as `opencode.json` linked to `.mcp.json`, each one
 *   is built from the file's text and writes the whole file, so the second would undo the first.
 *   `eject` keeps them all and reports them, naming each path, because the person decides how the
 *   paths should share one file.
 * - A path that leads out of its folder is reported, unless another folder lists what it leads to.
 *
 * A deleted symbolic link is removed as a link, so it changes no file it leads to.
 *
 * @param {DraftPlan[]} drafts
 * @param {CommandWords} words
 * @returns {Promise<EjectPlan[]>}
 */
async function settleSharedFiles(drafts, { command }) {
  /** @typedef {{ draft: DraftPlan, item: EjectItem, linked: boolean }} Planned */
  /** @type {Map<string, Planned[]>} */
  const byFile = new Map();
  for (const draft of drafts) {
    for (const item of draft.items) {
      const { real } = await locationOf(draft.root, item.path, item.action);
      const linked = real !== resolve(draft.root, item.path);
      byFile.set(real, [...(byFile.get(real) ?? []), { draft, item, linked }]);
    }
  }
  /** @param {Planned} a @param {Planned} b */
  const sameChange = (a, b) =>
    a.item.kind === b.item.kind &&
    // Every hook script loses the same kind of line, so one edit covers each path that leads to it.
    (a.item.kind === "hook-script" || (a.draft !== b.draft && a.item.path === b.item.path));
  /** @type {Map<EjectItem, string | undefined>} The items to drop, with the reason to report. */
  const dropped = new Map();
  for (const group of byFile.values()) {
    /** @type {Planned[]} */
    const changes = [];
    // The path that is no link comes first, so it is the one that stays.
    for (const planned of group.toSorted((a, b) => Number(a.linked) - Number(b.linked))) {
      if (changes.some((change) => sameChange(change, planned))) {
        dropped.set(planned.item, undefined);
      } else {
        changes.push(planned);
      }
    }
    if (changes.length < 2 || !changes.some(({ item }) => item.action === "edit")) continue;
    const oneFolder = new Set(changes.map(({ draft }) => draft)).size === 1;
    const names = group
      .filter((planned) => changes.includes(planned))
      .map(({ draft, item }) => (oneFolder ? item.path : resolve(draft.root, item.path)));
    const both = `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`;
    for (const { item } of changes) {
      dropped.set(
        item,
        `${both} lead to the same file, so changing it through one path would undo or lose the change through the other. ${command} leaves ${item.path} as it is; remove Calavera's text from that file yourself if you no longer want it.`,
      );
    }
  }
  return drafts.map(({ away, ...draft }) => {
    const unlisted = away.filter(({ real }) => !byFile.has(real));
    return {
      ...draft,
      items: draft.items.filter((item) => !dropped.has(item)),
      reported: [
        ...draft.reported,
        ...unlisted.map(({ path, reason }) => ({ path, reason })),
        ...draft.items.flatMap((item) => {
          const reason = dropped.get(item);
          return reason === undefined ? [] : [{ path: item.path, reason }];
        }),
      ],
      keptRecords: [
        ...draft.keptRecords,
        ...unlisted.filter(({ record }) => record).map(({ path }) => path),
      ],
    };
  });
}

/**
 * The payload of the package folder at `path`, checked against its lock entry, and why the edits of
 * the folder cannot be detected. The payload path comes from the catalog, as apply finds it, not
 * from the folder's editable manifest (ADR-0017, Decision 2).
 *
 * @param {string} root
 * @param {string} path
 * @param {{ id: string, version: string }} name
 * @param {import("./artifact-lifecycle.js").ArtifactLockEntry[] | undefined} lockEntries
 * @param {string | undefined} lockProblem
 * @returns {Promise<Pick<EjectItem, "reason" | "payload">>}
 */
async function packageFolderPayload(root, path, { id, version }, lockEntries, lockProblem) {
  const entry = lockEntries?.find(
    (candidate) => candidate.id === id && candidate.version === version,
  );
  const artifact = artifactForId(id);
  if (!entry || !artifact) {
    return {
      reason: !entry
        ? `${lockProblem ?? `No entry in ${LOCK_PATH} names this package folder`}; ${CANNOT_DETECT}.`
        : `The catalog no longer has ${id}, so there is no payload path to check; ${CANNOT_DETECT}.`,
    };
  }
  const payloadPath = `${path}/${artifact.payload}`;
  const payloadHash = await payloadHashOf(resolve(root, payloadPath));
  // A missing payload, or an entry without a hash, never counts as unedited.
  const edits =
    payloadHash !== undefined && payloadHash === entry.payloadHash ? "unedited" : "edited";
  return {
    payload: { path: payloadPath, edits },
    reason: `The payload at ${payloadPath} is ${edits}; for the rest of the folder, and for symbolic links under the payload, ${CANNOT_DETECT}.`,
  };
}

/**
 * The names in the folder at `path`, sorted, or none when it is not a folder.
 *
 * @param {string} root
 * @param {string} path
 */
async function namesIn(root, path) {
  const absolute = resolve(root, path);
  return (await entryKind(absolute)) === "folder" ? (await readdir(absolute)).sort() : [];
}

/**
 * The apply plan and its temporary files in `.calavera/tmp/`, which are items of their own.
 *
 * @param {string} root
 * @returns {Promise<string[]>}
 */
async function transientPlanPaths(root) {
  /** @type {string[]} */
  const found = [];
  for (const name of await namesIn(root, TRANSIENT_ROOT)) {
    const path = `${TRANSIENT_ROOT}/${name}`;
    const isTemporary = async () =>
      isTemporaryPlanName(name) && (await entryKind(resolve(root, path))) === "file";
    if (path === APPLY_PLAN_PATH || (await isTemporary())) found.push(path);
  }
  return found;
}

/**
 * What `.calavera/tmp/` holds that Calavera did not write. The folder goes whole, and the list names
 * each of them (ADR-0033, Decision 1).
 *
 * @param {string} root
 * @param {string[]} holders The folders of an interrupted `eject`, which the list names on their own.
 * @returns {Promise<string[]>}
 */
async function foreignTransientEntries(root, holders) {
  const plans = await transientPlanPaths(root);
  const paths = (await namesUnder(resolve(root, TRANSIENT_ROOT))).map(
    (name) => `${TRANSIENT_ROOT}/${name}`,
  );
  const ownIgnore = await hasOwnIgnoreFile(root);
  return paths.filter((path) => {
    if (plans.includes(path)) return false;
    if (ownIgnore && path === `${TRANSIENT_ROOT}/${IGNORE_NAME}`) return false;
    if (holders.some((holder) => path === holder || path.startsWith(`${holder}/`))) return false;
    // A folder is named through what it holds.
    return !paths.some((other) => other.startsWith(`${path}/`));
  });
}

/**
 * Lists the footprint of one project folder, without recovering a pending transaction. Nothing is
 * written.
 *
 * @param {string} root
 * @param {{ sources: EjectSources, words: CommandWords, recipe?: string }} options `recipe` is the path of a recipe with
 *   another name, checked by `checkedRecipePath`.
 * @returns {Promise<DraftPlan>}
 */
async function listFolder(root, { sources, words, recipe }) {
  const { command } = words;
  /** @type {DraftPlan} */
  const draft = {
    root,
    items: [],
    reported: [],
    kept: [],
    keptRecords: [],
    problems: [],
    away: [],
  };
  const { items, reported } = draft;
  /** @type {Promise<AgentGuidanceTexts> | undefined} */
  let texts;
  const guidanceTexts = () => (texts ??= sources.guidanceTexts(root));
  /** @type {Promise<import("./utils/project-formatter.js").ProjectFormatter> | undefined} */
  let formatter;
  const loadFormatter = () => (formatter ??= sources.loadFormatter(root));

  /**
   * Reports an entry that `eject` keeps, and records it when it is one of the folder's records.
   *
   * @param {EjectItemKind} kind
   * @param {string} path
   * @param {string} reason
   */
  const keep = (kind, path, reason) => {
    reported.push({ path, reason: `${reason} Remove it yourself if you no longer want it.` });
    if (RECORD_KINDS.has(kind)) draft.keptRecords.push(path);
  };

  /**
   * Lists an entry that only Calavera writes. A link there is removed as a link. An entry of another
   * kind, or a folder that holds another Git repository, is kept and reported.
   *
   * @param {EjectItemKind} kind
   * @param {string} path
   * @param {() => Promise<Partial<EjectItem>>} [describe] What the list says about the entry. It runs
   *   after the value for the check is read, so a change made in between stops the run.
   */
  const own = (kind, path, describe = async () => ({})) =>
    whileEntriesDisappear(async () => {
      const found = await entryKind(resolve(root, path));
      if (found === undefined) return;
      const expected = FOLDER_KINDS.has(kind) ? "folder" : "file";
      // A file in place of the base skill is listed as edited, as any other change of the skill is.
      if (found !== "link" && found !== expected && !(kind === "base-skill" && found === "file")) {
        if (kind === "package-folder") {
          draft.kept.push(path);
          return;
        }
        keep(
          kind,
          path,
          `${path} is ${found === "other" ? "not a regular file" : `a ${found}`}, and Calavera writes a ${expected} there, so ${command} leaves it.`,
        );
        return;
      }
      const { seen, error } = await seenFor(root, kind, path);
      if (error !== undefined) {
        items.push(unreadableItem(kind, path, error, words));
        return;
      }
      if (found === "link") {
        const reason = linkReason(path, words);
        items.push({ kind, path, action: "delete", edits: "cannot-detect", reason, seen });
        return;
      }
      const repository = found === "folder" ? await repositoryBelow(root, path) : undefined;
      if (repository !== undefined) {
        keep(
          kind,
          path,
          `${repository} is a Git repository inside ${path}, which ${command} never removes, so it leaves the folder.`,
        );
        return;
      }
      const described = await describe();
      items.push({
        kind,
        path,
        action: "delete",
        edits: "not-checked",
        ...described,
        seen,
        ...(found === "folder" ? { wholeFolder: true } : {}),
      });
    });
  const recipeEdits = async () => ({
    edits: /** @type {const} */ ("cannot-detect"),
    reason: `The project's recipe; ${CANNOT_DETECT}.`,
  });

  /** @type {import("./state.js").CalaveraState | undefined} */
  let state;
  /** @type {string | undefined} */
  let stateProblem;
  const calaveraKind = await entryKind(resolve(root, CALAVERA_ROOT));
  if (calaveraKind === "link") {
    // Nothing is read through the link: no record, no pending transaction, and no lock.
    items.push({
      kind: "calavera-link",
      path: CALAVERA_ROOT,
      action: "delete",
      edits: "cannot-detect",
      reason: `${CALAVERA_ROOT} is a symbolic link to ${await readlink(resolve(root, CALAVERA_ROOT))}. ${command} removes only the link and reads nothing through it, so the folder it leads to stays.`,
      ...(await seenFor(root, "calavera-link", CALAVERA_ROOT)),
    });
  } else if (calaveraKind === "folder") {
    ({ state, stateProblem } = await listCalaveraFolder(root, own, draft, words));
  } else if (calaveraKind !== undefined) {
    draft.kept.push(CALAVERA_ROOT);
  }

  await own("recipe", CONFIG_FILE, recipeEdits);
  if (recipe !== undefined) await own("recipe", recipe, recipeEdits);
  await own("base-skill", BASE_SKILL_PATH, () => baseSkillEdits(root, state, stateProblem, words));

  /** @type {PlannedPart[]} */
  const parts = [
    ...(await planMarkers(root, {
      leadsOut: (path) => leadsOut(root, path),
      cacheEdit: (lines) => cacheBlockEdit(state, stateProblem, lines, words),
      words,
    })),
    ...(await planGuidance(root, guidanceTexts, state?.createdAgentsFile === true, words)),
    ...(await planMcpEntries(root, sources.mcpLaunchCommands, loadFormatter, words)),
    await planCodeRabbitConfig(root, words),
  ];
  items.push(...parts.flatMap((part) => part.items ?? []));
  reported.push(...parts.flatMap((part) => part.reported ?? []));
  draft.problems.push(...parts.flatMap((part) => part.problems ?? []));

  const notesFolder = await namesIn(root, MCP_NOTES_ROOT);
  if (items.some(({ kind }) => kind === "mcp-notes")) {
    draft.kept.push(
      ...notesFolder
        .map((name) => `${MCP_NOTES_ROOT}/${name}`)
        .filter((path) => path !== AGENT_BOOTSTRAP_MCP_FILE),
    );
  } else if (notesFolder.length === 0) {
    await listEmptyFolder(root, MCP_NOTES_ROOT, items);
  }

  for (const report of parts.flatMap((part) => part.away ?? [])) {
    const { real } = await locationOf(root, report.path, "edit");
    draft.away.push({ ...report, real, record: false });
  }
  // One test of the location for every item (ADR-0033, Decision 3).
  for (const item of items.slice()) {
    const { real, inside } = await locationOf(root, item.path, item.action);
    if (inside) continue;
    items.splice(items.indexOf(item), 1);
    draft.away.push({
      path: item.path,
      reason: `${item.path} ${LEADS_OUT}, so ${command} leaves it. Remove it yourself if you no longer want it.`,
      real,
      record: RECORD_KINDS.has(item.kind),
    });
  }
  draft.kept.sort();
  return draft;
}

/**
 * Lists an empty folder where Calavera writes, which an interrupted run left. `rmdir` removes it, so
 * nothing in it can be lost.
 *
 * @param {string} root
 * @param {string} path
 * @param {EjectItem[]} items
 */
async function listEmptyFolder(root, path, items) {
  if ((await entryKind(resolve(root, path))) !== "folder") return;
  items.push({
    kind: "empty-folder",
    path,
    action: "delete",
    edits: "not-checked",
    ...(await seenFor(root, "empty-folder", path)),
  });
}

/**
 * Lists what a real `.calavera/` folder holds: Calavera's records, caches, transient folders, and
 * package folders, with everything else in `kept`. Returns the state the other items are checked
 * against, or why it could not be read.
 *
 * @param {string} root
 * @param {(kind: EjectItemKind, path: string, describe?: () => Promise<Partial<EjectItem>>) => Promise<void>} own
 * @param {DraftPlan} draft
 * @param {CommandWords} words
 * @returns {Promise<{ state: import("./state.js").CalaveraState | undefined, stateProblem: string | undefined }>}
 */
async function listCalaveraFolder(root, own, draft, words) {
  const { items } = draft;
  const names = await namesIn(root, CALAVERA_ROOT);
  if (names.length === 0) await listEmptyFolder(root, CALAVERA_ROOT, items);

  /** @param {string} path */
  const isFile = async (path) => (await entryKind(resolve(root, path))) === "file";
  // A record behind a link, or something else in its place, is not read.
  const { value: state, problem: stateProblem } = (await isFile(STATE_PATH))
    ? await readRecord(STATE_PATH, () => readState(root))
    : { value: undefined, problem: undefined };
  const { value: lock, problem: lockProblem } = (await isFile(LOCK_PATH))
    ? await readRecord(LOCK_PATH, () => readCheckedLock(root))
    : { value: undefined, problem: undefined };
  await own("state", STATE_PATH, async () => (stateProblem ? { reason: stateProblem } : {}));
  await own("lock", LOCK_PATH, async () => (lockProblem ? { reason: lockProblem } : {}));
  await own("cache", CACHE_ROOT);
  await own("transient", STAGING_ROOT);
  await own("transient", TRANSACTION_ROOT, async () => ({
    reason: `${TRANSACTION_ROOT} may hold backups of files that an interrupted command replaced. They go with it.`,
  }));
  // ADR-0030, Decision 9: a plan an earlier release left is deleted and never read.
  const oldPlans = await oldPlanPaths(root);
  for (const path of oldPlans) await own("apply-plan", path);
  const lockFiles = names.filter(isTransactionLockFile).map((name) => `${CALAVERA_ROOT}/${name}`);
  for (const path of lockFiles) {
    await own("transaction-lock", path, async () => ({
      reason:
        "A Calavera command holds it while it runs, and leaves it behind when something stops it.",
    }));
  }
  const stateFiles = names.filter(isTemporaryStateFile).map((name) => `${CALAVERA_ROOT}/${name}`);
  for (const path of stateFiles) {
    await own("state-leftover", path, async () => ({
      reason: "A Calavera command that was stopped while it replaced the state leaves it behind.",
    }));
  }
  await listTransientFolder(root, own, draft, words);

  const packagesKind = await entryKind(resolve(root, PACKAGE_PATH));
  if (packagesKind === "link") {
    await own("package-folder", PACKAGE_PATH);
  } else if (packagesKind === "folder") {
    /**
     * Lists `path` itself as the item that cannot be read when `list` cannot read what it holds.
     *
     * @param {string} path
     * @param {() => Promise<void>} list
     */
    const listOrKeep = (path, list) =>
      list().catch((error) => {
        if (!isAccessError(error)) throw error;
        items.push(unreadableItem("package-folder", path, error, words));
      });
    /** @param {string} idPath @param {string} id @param {Awaited<ReturnType<typeof entryKind>>} idKind */
    const listPackage = async (idPath, id, idKind) => {
      const versions = await namesIn(root, idPath);
      if (idKind !== "folder") await own("package-folder", idPath);
      else if (versions.length === 0) await listEmptyFolder(root, idPath, items);
      for (const version of versions) {
        const path = `${idPath}/${version}`;
        await own("package-folder", path, async () => ({
          edits: "cannot-detect",
          ...(await packageFolderPayload(
            root,
            path,
            { id, version },
            lock?.artifacts,
            lockProblem,
          )),
        }));
      }
    };
    await listOrKeep(PACKAGE_PATH, async () => {
      const ids = await namesIn(root, PACKAGE_PATH);
      if (ids.length === 0) await listEmptyFolder(root, PACKAGE_PATH, items);
      // First every kind, so a folder that can be listed and not entered is one item.
      const kinds = await Promise.all(
        ids.map((id) => entryKind(resolve(root, `${PACKAGE_PATH}/${id}`))),
      );
      for (const [index, id] of ids.entries()) {
        const idPath = `${PACKAGE_PATH}/${id}`;
        await listOrKeep(idPath, () => listPackage(idPath, id, kinds[index]));
      }
    });
  } else if (packagesKind !== undefined) {
    draft.kept.push(PACKAGE_PATH);
  }

  const named = new Set([...oldPlans, ...lockFiles, ...stateFiles]);
  draft.kept.push(
    ...names
      .filter((name) => !CALAVERA_ENTRIES.has(name))
      .map((name) => `${CALAVERA_ROOT}/${name}`)
      .filter((path) => !named.has(path)),
  );
  return { state, stateProblem };
}

/**
 * Lists `.calavera/tmp/`, which goes whole, with the apply plan and its temporary files as items of
 * their own. A folder where the plan would be is not Calavera's, so `.calavera/tmp/` is then kept and
 * reported.
 *
 * @param {string} root
 * @param {(kind: EjectItemKind, path: string, describe?: () => Promise<Partial<EjectItem>>) => Promise<void>} own
 * @param {DraftPlan} draft
 * @param {CommandWords} words
 */
async function listTransientFolder(root, own, { items, reported }, { command }) {
  const planKind = await entryKind(resolve(root, APPLY_PLAN_PATH)).catch(() => undefined);
  if (planKind === "folder" || planKind === "other") {
    reported.push({
      path: TRANSIENT_ROOT,
      reason: `${APPLY_PLAN_PATH} is not a file, and Calavera writes a file there, so ${command} leaves ${TRANSIENT_ROOT} and all it holds. Remove it yourself if you no longer want it.`,
    });
    return;
  }
  await own("transient", TRANSIENT_ROOT, async () => {
    const holders = await ejectHolderPaths(root);
    const foreign = await foreignTransientEntries(root, holders);
    const reasons = [
      ...(foreign.length > 0
        ? [`It also holds what Calavera did not write, which goes with it: ${foreign.join(", ")}.`]
        : []),
      // A folder of the person's can have such a name too.
      ...(holders.length > 0
        ? [
            `An interrupted eject leaves folders with names such as ${holders.join(", ")}, and they go too.`,
          ]
        : []),
    ];
    return reasons.length === 0 ? {} : { edits: "cannot-detect", reason: reasons.join(" ") };
  });
  // A folder that stays whole keeps the plan in it.
  if (items.some(({ path, unreadable }) => path === TRANSIENT_ROOT && unreadable)) return;
  for (const path of await transientPlanPaths(root)) await own("apply-plan", path);
}

/**
 * Stops `eject` when the recipe path names a `package.json`: eject never writes `package.json`
 * (ADR-0017, Decision 4), so it refuses rather than list one for deletion. It runs before anything
 * else, the recovery of a pending transaction included.
 *
 * @param {string} config The recipe's path.
 */
export function assertEjectConfig(config) {
  // A file system that ignores case finds the file under any of these names.
  if (basename(config).toLowerCase() === "package.json") {
    throw new RecipePathRefusal(config, "names a package.json, which eject never changes");
  }
}

/** The recipe path does not lead to a recipe that `eject` may delete. `why` follows the path's name. */
export class RecipePathRefusal extends Error {
  /** @param {string} config @param {string} why @param {unknown} [cause] */
  constructor(config, why, cause) {
    super(
      `eject stopped before removing anything, because the recipe path ${config} ${why}. Pass the path of the Calavera recipe, or leave --config out to use ${CONFIG_FILE}.`,
      cause === undefined ? undefined : { cause },
    );
    this.why = why;
  }
}

/**
 * The path of the recipe that `--config` names, relative to `root`, or undefined when it names
 * `calavera.config.json`, which `eject` lists in every folder. Stops when the path does not lead to a
 * recipe that `eject` may delete (ADR-0033, Decision 3): `eject` deletes what the path names, so a
 * mistyped path must never reach the list.
 *
 * @param {string} root The project folder `eject` runs in.
 * @param {string} config The recipe's path, relative to `root` or absolute.
 * @param {{ folders: string[], readRecipe: (path: string) => Promise<import("./index.js").Recipe> }} options
 *   `folders` are all folders of the project. `readRecipe` throws for a file that is no recipe.
 * @returns {Promise<string | undefined>}
 */
export async function checkedRecipePath(root, config, { folders, readRecipe }) {
  /** @param {string} why @param {unknown} [cause] */
  const refuse = (why, cause) => new RecipePathRefusal(config, why, cause);
  const absolute = resolve(root, config);
  const unresolved = isAbsolute(config) ? config : `${root}${sep}${config}`;
  // `resolve` reads `link/..` and a trailing slash as text, and the system does not, so the two can
  // lead to different files. The one that was checked must be the one that goes.
  const [asText, asGiven] = await Promise.all(
    [absolute, unresolved].map((path) =>
      // `stat` first, because `realpath` on macOS ignores a slash after a file.
      stat(path).then(
        () => realpath(path),
        () => undefined,
      ),
    ),
  );
  if (asText !== undefined && asText !== asGiven) {
    throw refuse(
      "leads somewhere else than its text says, for example because of a symbolic link before .. or a slash after a file",
    );
  }
  const kind = await entryKind(absolute);
  if (kind === undefined) {
    // A missing `calavera.config.json` is no mistake, unless the system reads the path as another one.
    const isDefault =
      absolute === join(root, CONFIG_FILE) &&
      /[^\\/.]$/.test(config) &&
      (await realpath(dirname(unresolved)).catch(() => undefined)) === root;
    if (isDefault) return undefined;
    throw refuse("names nothing");
  }
  const { real: given, inside } = await locationOf(root, absolute, "delete");
  // The name as the disk has it, so another spelling of one name is not another item.
  const real = kind === "link" ? given : await realpath(absolute);
  if (real === join(root, CONFIG_FILE)) return undefined;
  if (!inside) throw refuse(LEADS_OUT);
  if ([absolute, real].some((path) => isPathInside(join(root, CALAVERA_ROOT), path))) {
    throw refuse(`lies in ${CALAVERA_ROOT}, where Calavera keeps its own files`);
  }
  const other = folders.findLast(
    (folder) => folder !== root && isPathInside(root, folder) && isPathInside(folder, real),
  );
  if (other !== undefined) {
    throw refuse(`lies in ${other}, another folder of this workspace; run eject there to pass it`);
  }
  const entry = await readTextEntry(root, absolute).catch((error) => {
    throw refuse(`cannot be read (${codeOf(error)})`, error);
  });
  if (entry === undefined) {
    // For a link that leads nowhere or back to itself, the error of the system says which.
    const cause = await stat(absolute).then(
      () => undefined,
      (error) => error,
    );
    throw refuse("does not name a file", cause);
  }
  let recipe;
  try {
    recipe = await readRecipe(absolute);
  } catch (error) {
    throw refuse("does not name a Calavera recipe", error);
  }
  if (!Object.hasOwn(recipe, "integrations") && !Object.hasOwn(recipe, "ai")) {
    throw refuse("does not name a Calavera recipe, which has integrations or ai");
  }
  return relative(root, real).split(sep).join("/");
}

/**
 * The folders whose `.calavera/` is a real folder. `eject` reads no lock and no pending transaction
 * through a linked one.
 *
 * @param {string[]} folders
 */
async function withCalaveraFolder(folders) {
  /** @type {string[]} */
  const found = [];
  for (const folder of folders) {
    if ((await entryKind(join(folder, CALAVERA_ROOT))) === "folder") found.push(folder);
  }
  return found;
}

/**
 * How a message names a folder of the project, or nothing when the project is one folder.
 *
 * @param {string[]} folders Every folder of the project, its root last.
 * @param {string} folder
 */
function folderName(folders, folder) {
  if (folders.length === 1) return "";
  const root = /** @type {string} */ (folders.at(-1));
  return folder === root ? "the workspace root" : relative(root, folder).split(sep).join("/");
}

/**
 * Runs `step` for a folder, and names the folder in the error of a step that fails.
 *
 * @template T
 * @param {string[]} folders
 * @param {string} folder
 * @param {() => Promise<T>} step
 * @returns {Promise<T>}
 */
async function inFolder(folders, folder, step) {
  try {
    return await step();
  } catch (error) {
    const name = folderName(folders, folder);
    if (name === "") throw error;
    throw new Error(`In ${name}: ${messageOf(error)}`, { cause: error });
  }
}

/**
 * Stops `eject` while another Calavera command runs in any folder of the project (ADR-0033,
 * Amendment 1). `eject` takes no lock of its own, and a lock whose command has ended is an item that
 * it removes. Only a file can be a lock, so anything else at that path is left to the list.
 *
 * @param {string[]} folders Every folder of the project, its root last.
 */
export async function refuseRunningCommands(folders) {
  for (const folder of await withCalaveraFolder(folders)) {
    await inFolder(folders, folder, async () => {
      try {
        if ((await entryKind(join(folder, TRANSACTION_LOCK_PATH))) !== "file") return;
        await refuseRunningCommand(folder);
      } catch (error) {
        throw readFailure(error, EJECT_WORDS);
      }
    });
  }
}

/**
 * The folders of the project that have a pending artifact transaction.
 *
 * @param {string[]} folders
 * @returns {Promise<string[]>}
 */
export async function foldersWithPendingTransaction(folders) {
  /** @type {string[]} */
  const pending = [];
  for (const folder of await withCalaveraFolder(folders)) {
    const kind = await inFolder(folders, folder, () =>
      entryKind(join(folder, TRANSACTION_PATH)).catch((error) => {
        throw readFailure(error, EJECT_WORDS);
      }),
    );
    if (kind !== undefined) pending.push(folder);
  }
  return pending;
}

/**
 * Whether any folder of a workspace holds a state, a lock, or a recipe, or a pending transaction, whose
 * recovery can bring one of them back (ADR-0033, Decision 2). It asks whether there is something to
 * remove, not whether Calavera manages the project.
 *
 * @param {string[]} folders Every folder of the workspace, its root last.
 * @param {CommandWords} words
 */
export async function holdsRecord(folders, words) {
  /** @param {string} folder */
  const holdsOne = async (folder) => {
    // As everywhere in `eject`, nothing is read through a link at `.calavera`.
    const isLinked = (await entryKind(join(folder, CALAVERA_ROOT))) === "link";
    for (const path of isLinked ? [CONFIG_FILE] : RECORD_FILES) {
      if ((await entryKind(join(folder, path))) !== undefined) return true;
    }
    return false;
  };
  for (const folder of folders) {
    const found = await inFolder(folders, folder, () =>
      holdsOne(folder).catch((error) => {
        throw readFailure(error, words);
      }),
    );
    if (found) return true;
  }
  return false;
}

/** @typedef {Map<string, import("./artifact-lifecycle.js").RolledBackTransaction>} Recovered */

/**
 * What `eject` rolled back before it listed anything, one clause for each folder.
 *
 * @param {string[]} folders Every folder of the project, its root last.
 * @param {Recovered} recovered
 */
export function recoveredClauses(folders, recovered) {
  return [...recovered].map(([folder, rolledBack]) => {
    const name = folderName(folders, folder);
    return `${rolledBackTransactionClause(rolledBack)}${name === "" ? "" : ` (in ${name})`}`;
  });
}

/**
 * The same as sentences that start a message, or nothing.
 *
 * @param {string[]} folders
 * @param {Recovered} recovered
 */
export function recoveredPrefix(folders, recovered) {
  return recoveredClauses(folders, recovered)
    .map((clause) => `eject first ${clause}. `)
    .join("");
}

/**
 * Recovers the pending artifact transaction of each folder, the way every `artifacts` command does,
 * so the list describes the project as the rollbacks left it (ADR-0017, Decision 7). A recovery that
 * fails stops the run. Folders recovered before it stay recovered, and the message names them.
 *
 * @param {string[]} folders Every folder of the project, its root last.
 * @returns {Promise<Recovered>}
 */
export async function recoverPendingTransactions(folders) {
  /** @type {Recovered} */
  const recovered = new Map();
  for (const folder of await foldersWithPendingTransaction(folders)) {
    try {
      const rolledBack = await recoverArtifactTransaction({ root: folder });
      if (rolledBack !== null) recovered.set(folder, rolledBack);
    } catch (error) {
      const name = folderName(folders, folder);
      throw new Error(
        `${recoveredPrefix(folders, recovered)}${name === "" ? "" : `In ${name}: `}${EJECT_WORDS.stopped}, because recovering the pending artifact transaction in ${TRANSACTION_PATH} failed: ${recoveryProblem(error)}`,
        { cause: error },
      );
    }
  }
  return recovered;
}

/**
 * Lists the footprint of each folder of a project (ADR-0033). It writes nothing, recovers no pending
 * transaction, and does not look at the transaction lock, so an apply that holds it can call it for
 * its own folder.
 *
 * @param {string[]} folders Every folder of the project, its root last.
 * @param {{ sources: EjectSources, words: CommandWords, recipe?: { root: string, path: string } }} options `recipe` is the
 *   recipe that `checkedRecipePath` accepted, in the folder `root`.
 * @returns {Promise<EjectPlan[]>} One plan for each folder, in the order of `folders`.
 */
export async function planEject(folders, { sources, words, recipe }) {
  /** @type {DraftPlan[]} */
  const drafts = [];
  for (const folder of folders) {
    const named = recipe?.root === folder ? { recipe: recipe.path } : {};
    drafts.push(
      await inFolder(folders, folder, async () => {
        try {
          return await listFolder(folder, { sources, words, ...named });
        } catch (error) {
          if (error instanceof FormatterFailure) {
            // The formatter names Calavera in its last step, and this command knows its own name.
            const message = error.message.replace(/run Calavera again\.$/, `${words.again}.`);
            throw new FormatterFailure(error.kind, `${words.stopped}. ${message}`, {
              cause: error.cause,
            });
          }
          throw readFailure(error, words);
        }
      }),
    );
  }
  return settleSharedFiles(drafts, words);
}

/**
 * Stops for the first harness file that the list could not check. `eject` cannot say that Calavera is
 * gone while one of them may still start its MCP server (ADR-0033, Decision 8).
 *
 * @param {EjectPlan[]} plans One for each folder of the project, its root last.
 */
export function refuseProblems(plans) {
  const folders = plans.map(({ root }) => root);
  for (const { root, problems } of plans) {
    const [problem] = problems;
    if (problem === undefined) continue;
    const name = folderName(folders, root);
    throw new Error(
      `${name === "" ? "" : `In ${name}: `}${EJECT_WORDS.stopped}: ${problem.reason}. ${problem.remedy}, then ${EJECT_WORDS.again}.`,
      { cause: problem.cause },
    );
  }
}

/**
 * The order `eject` removes the items of a folder in (ADR-0017, Decision 7). The cache goes before
 * its `.gitignore` block, so a run that stops between the two never shows the cache in `git status`.
 * The package folders go before the lock that checks them, and the state goes last, so a run that
 * stops part way leaves every record a remaining item needs, and the next run continues. Without a
 * state, `removeItems` moves the last record to the end (`lastRecordOf`).
 *
 * @type {Record<EjectItemKind, number>}
 */
export const STEP_ORDER = {
  cache: 0,
  // The plan files go before the temporary folder that ignores them, and, at the old path, before
  // the `artifact-cache` block that an earlier release listed them in.
  "apply-plan": 0,
  gitignore: 1,
  recipe: 2,
  "base-skill": 2,
  transient: 2,
  "transaction-lock": 2,
  "state-leftover": 2,
  "empty-folder": 2,
  "hook-script": 2,
  "guidance-file": 2,
  "guidance-section": 2,
  "calavera-guidance": 2,
  "fallback-guidance": 2,
  "mcp-notes": 2,
  "mcp-entry": 2,
  "coderabbit-config": 2,
  "package-folder": 3,
  lock: 4,
  state: 5,
  // It stands for the state behind it.
  "calavera-link": 5,
};

/**
 * The items in the order `removeItems` removes them.
 *
 * @param {EjectItem[]} items
 * @returns {EjectItem[]}
 */
export function ejectSteps(items) {
  return [...items].sort((a, b) => STEP_ORDER[a.kind] - STEP_ORDER[b.kind]);
}

/**
 * Removes a folder only when it is empty, and leaves it, with what it holds, otherwise.
 *
 * @param {string} path
 */
async function removeIfEmpty(path) {
  try {
    await rmdir(path);
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code !== "ENOENT" && code !== "ENOTEMPTY" && code !== "EEXIST" && code !== "ENOTDIR") {
      throw error;
    }
  }
}

/**
 * Deletes a package folder through `.calavera/tmp/`: the folder is moved there first, which
 * is one rename, and deleted there, so a delete that stops part way leaves a transient folder the
 * next run removes, not a half-removed package folder that its lock entry still names.
 *
 * @param {string} root
 * @param {string} path
 * @param {CommandWords} words
 */
async function removePackageFolder(root, path, { command, again }) {
  const staging = await entryKind(join(root, TRANSIENT_ROOT));
  if (staging === "file" || staging === "other") {
    throw new Error(
      `${TRANSIENT_ROOT} is not a folder, and ${command} moves a package folder there before it deletes it. Move or delete ${TRANSIENT_ROOT}, then ${again}.`,
    );
  }
  // #1599: nothing is staged through a linked folder, which could lead outside the project.
  await refuseLinkedArtifactFolders([TRANSIENT_ROOT], root);
  if (staging === undefined) {
    await makeFolder(join(root, CALAVERA_ROOT));
    await makeFolder(join(root, TRANSIENT_ROOT));
    await writeTransientIgnore(root);
  }
  const holder = await mkdtemp(join(root, TRANSIENT_ROOT, EJECT_HOLDER_PREFIX));
  const staged = join(holder, "package");
  await rename(resolve(root, path), staged);
  await rm(holder, { recursive: true, force: true });
}

/**
 * The paths of the items that changed since they were listed. An item that is gone already counts as
 * removed, so there is nothing left to compare (ADR-0017, Decision 2).
 *
 * @param {Pick<EjectPlan, "root" | "items">} plan
 * @returns {Promise<string[]>}
 */
export async function changedItems({ root, items }) {
  const changed = [];
  for (const { kind, path, seen } of items) {
    try {
      if ((await entryKind(resolve(root, path))) === undefined) continue;
      if ((await seenFor(root, kind, path)).seen === seen) continue;
    } catch {
      // What can no longer be read is not what the list showed.
    }
    changed.push(path);
  }
  return changed;
}

/**
 * Stops when any item of any folder changed since the list, before anything is removed, so `eject`
 * never removes text the approved list did not show.
 *
 * @param {EjectPlan[]} plans One for each folder of the project, its root last.
 */
export async function assertUnchanged(plans) {
  const changed = [];
  for (const plan of plans) {
    changed.push(...(await changedItems(plan)).map((path) => resolve(plan.root, path)));
  }
  refuseChanged(plans, changed);
}

/**
 * Stops when a second list of the same folders differs from the first, before anything is removed.
 * `assertUnchanged` reads only the items of the first list. This also finds what arrived since, such
 * as the state and the package folders of another command that started and ended while the person
 * read the list, and an item that `eject` would now keep, such as a folder that someone cloned a
 * repository into.
 *
 * @param {EjectPlan[]} plans The list the person approved, one plan for each folder.
 * @param {EjectPlan[]} again The list as it is now, for the same folders in the same order.
 */
export function assertSameList(plans, again) {
  const arrived = plans.flatMap((plan, index) => {
    const now = /** @type {EjectPlan} */ (again[index]);
    /** @param {EjectItem} item */
    const isListed = (item) =>
      plan.items.some(({ kind, path }) => kind === item.kind && path === item.path);
    const reported = new Set(plan.reported.map(({ path }) => path));
    return [
      ...now.items.filter((item) => !isListed(item)),
      ...now.reported.filter(({ path }) => !reported.has(path)),
    ].map(({ path }) => resolve(plan.root, path));
  });
  refuseChanged(plans, arrived);
}

/**
 * @param {EjectPlan[]} plans One for each folder of the project, its root last.
 * @param {string[]} paths The absolute paths that changed.
 */
function refuseChanged(plans, paths) {
  const root = /** @type {string} */ (plans.at(-1)?.root);
  const changed = [
    ...new Set(paths.map((path) => relative(root, path).split(sep).join("/") || ".")),
  ];
  if (changed.length > 0) {
    throw new Error(
      `eject stopped before removing anything, because ${changed.join(", ")} changed since eject listed what it would remove. Run eject again to see the new list.`,
    );
  }
}

/**
 * The items `item` depends on: removing it while one of them failed would break Decision 7's
 * guarantees. The `.gitignore` block stays while the cache it hides stays, and the lock stays while
 * a package folder it checks stays. The state needs no entry, because it is always the last record,
 * which stays after any failed removal (`lastRecordOf`).
 *
 * @param {EjectItem} item
 * @returns {EjectItemKind[]}
 */
function dependsOn(item) {
  if (item.kind === "gitignore") return ["cache"];
  if (item.kind === "lock") return ["package-folder"];
  return [];
}

/**
 * The record `removeItems` deletes last: the state, or a linked `.calavera` in its place, or without
 * one the lock, or without a lock the recipe. It stays whenever any other removal in the folder
 * failed or was skipped, whatever the item, so a run that stops partway always leaves a record of
 * what is left (ADR-0030, Decision 6; ADR-0032).
 *
 * @template {{ kind: EjectItemKind }} Item
 * @param {Item[]} items
 * @returns {Item | undefined}
 */
function lastRecordOf(items) {
  for (const kind of /** @type {const} */ (["state", "calavera-link", "lock", "recipe"])) {
    const record = items.find((item) => item.kind === kind);
    if (record !== undefined) return record;
  }
  return undefined;
}

/**
 * Whether an item is no longer what the list showed. Of a link that goes, only the link counts, because
 * an earlier step can have changed or removed the file it leads to.
 *
 * @param {string} root
 * @param {EjectItem} item
 */
async function changedSinceList(root, item) {
  if (item.action === "edit" || (await entryKind(resolve(root, item.path))) !== "link") {
    return (await changedItems({ root, items: [item] })).length > 0;
  }
  const link = (/** @type {string} */ seen) =>
    /** @type {unknown[]} */ (identityIn(seen)).slice(0, 2);
  const now = await seenAt(root, item.path, { identityOnly: true });
  return !isDeepStrictEqual(link(now), link(item.seen));
}

/**
 * Removes one item. A path that leads out of the project folder by now is refused, and so is an item
 * that the list could not read all of. Only an item that was listed as a folder is removed with what it
 * holds: `unlink` never deletes a folder that took the place of a file.
 *
 * @param {string} root
 * @param {EjectItem} item
 * @param {CommandWords} words
 */
async function removeItem(root, item, words) {
  if (item.unreadable !== undefined) throw new Error(item.unreadable);
  if (!(await locationOf(root, item.path, item.action)).inside) {
    throw new Error(`${item.path} ${LEADS_OUT}.`);
  }
  const target = resolve(root, item.path);
  // The steps before this one can take a while, so a line saved in the meantime would be lost.
  // The cache holds only copies. Package folders are staged in `.calavera/tmp/`, so it does change.
  const isCompared = !item.wholeFolder || (item.kind !== "cache" && item.path !== TRANSIENT_ROOT);
  if (isCompared && (await changedSinceList(root, item))) {
    throw new Error(`${item.path} changed after ${words.command} listed it.`);
  }
  if (item.action === "edit") {
    await writeFile(target, /** @type {string} */ (item.contents));
  } else if (item.kind === "empty-folder") {
    await rmdir(target);
  } else if (!item.wholeFolder) {
    await unlink(target).catch((error) => {
      if (codeOf(error) !== "ENOENT") throw error;
    });
  } else if (item.kind === "package-folder") {
    await removePackageFolder(root, item.path, words);
  } else {
    await rm(target, { recursive: true, force: true });
  }
}

/**
 * Removes the items of one project folder, in the order `ejectSteps` gives. The caller calls
 * `assertUnchanged` for every folder first. An item whose
 * removal fails does not stop the others; only the items that depend on it, and the last record
 * (`lastRecordOf`), are skipped. Then it removes the package ID folders it emptied,
 * `.calavera/packages/`, `.calavera/.staging/`, `.calavera/tmp/`, and `.calavera/`, when they are
 * empty, and `.agents/calavera/` when it removed the MCP setup notes from it and nothing else
 * remains (ADR-0017, Decision 2). A folder that still holds anything stays. It never throws, so a
 * failure in one folder does not stop the next.
 *
 * @param {Pick<EjectPlan, "root" | "items">} plan
 * @param {CommandWords} words
 * @param {{ kind: EjectItemKind, path: string }[]} [kept] Items of the folder that the caller decided
 *   to keep. What depends on them stays, as after a failed removal.
 * @returns {Promise<EjectOutcome>}
 */
export async function removeItems({ root, items }, words, kept = []) {
  const runAgain = words.again.charAt(0).toUpperCase() + words.again.slice(1);
  /** @type {EjectOutcome} */
  const outcome = { removed: [], failed: [], skipped: [] };
  /** @type {Set<EjectItemKind>} The kinds that stay. Every skip follows from one. */
  const stayingKinds = new Set(kept.map(({ kind }) => kind));
  /** @param {EjectItem} item @param {unknown} error */
  const fail = (item, error) => {
    stayingKinds.add(item.kind);
    outcome.removed = outcome.removed.filter((removed) => removed !== item);
    if (outcome.failed.some((failure) => failure.item === item)) return;
    outcome.failed.push({ item, error: error instanceof Error ? error : new Error(String(error)) });
  };
  // ADR-0017 Decision 2: a footprint item that is already gone counts as removed, so an item the
  // person deleted after the list is not a failure, and the items that depend on it go too.
  /** @param {EjectItem} item */
  const isGone = async (item) =>
    (await entryKind(resolve(root, item.path)).catch(() => "other")) === undefined;
  /** @type {EjectItem[]} */
  const remaining = [];
  for (const item of items) if (!(await isGone(item))) remaining.push(item);
  // A record the person deleted after the plan protects nothing, so only one that is still there
  // counts.
  const lastRecord = lastRecordOf([...kept, ...remaining]);
  /** @param {EjectItem} item */
  const remove = async (item) => {
    const blocker = dependsOn(item).find((kind) => stayingKinds.has(kind));
    const reason =
      blocker !== undefined
        ? `Kept, because removing the ${blocker} item it depends on failed. ${runAgain} once that is fixed.`
        : item === lastRecord && stayingKinds.size > 0
          ? `Kept as the record of what is left, because another item could not be removed. ${runAgain} once that is fixed.`
          : undefined;
    if (reason !== undefined) {
      outcome.skipped.push({ item, reason });
      return;
    }
    try {
      if (!(await isGone(item))) await removeItem(root, item, words);
      outcome.removed.push(item);
    } catch (error) {
      fail(item, error);
    }
  };

  for (const item of ejectSteps(items).filter((step) => step !== lastRecord)) await remove(item);
  // Staging a package folder creates the temporary folder again after its item removed it. This
  // goes before the last record, which stays when the folder cannot be removed.
  if (items.some(({ kind }) => kind === "package-folder")) {
    try {
      await removeTransientFolderIfUnused(root, { evenAsTemporaryDirectory: true });
    } catch (error) {
      // The folder is one item: the plan's, moved from removed, when the run has it.
      fail(
        items.find(({ path }) => path === TRANSIENT_ROOT) ?? unlisted("transient", TRANSIENT_ROOT),
        error,
      );
    }
  }
  const idFolders = new Set(
    outcome.removed
      .filter(({ kind, path }) => kind === "package-folder" && path !== PACKAGE_PATH)
      .map(({ path }) => dirname(path)),
  );
  /** @param {string} folder */
  const removeEmptied = async (folder) => {
    // A folder without an item in it was not emptied by this run, and a listed one is an item itself.
    if (!items.some(({ path }) => path !== folder && isPathInside(folder, path))) return;
    try {
      if ((await locationOf(root, folder, "delete")).inside)
        await removeIfEmpty(join(root, folder));
    } catch (error) {
      // The folder that holds it is gone too.
      if (codeOf(error) !== "ENOENT") fail(unlisted("empty-folder", folder), error);
    }
  };
  // Before the last record, which stays when one of them does, so the next run finds the folder.
  for (const folder of [...idFolders, PACKAGE_PATH, MCP_NOTES_ROOT]) {
    await removeEmptied(folder);
  }
  // A record that the caller keeps already does its job.
  const lastItem = remaining.find((item) => item === lastRecord);
  if (lastItem !== undefined) await remove(lastItem);
  await removeEmptied(CALAVERA_ROOT);
  return outcome;
}

/**
 * An item for a folder the run itself left behind, which no list named, so a failure to remove it is
 * reported like any other.
 *
 * @param {EjectItemKind} kind
 * @param {string} path
 * @returns {EjectItem}
 */
const unlisted = (kind, path) => ({
  kind,
  path,
  action: "delete",
  edits: "not-checked",
  seen: "",
});

/**
 * Whether a `package.json` script runs Calavera: either of the package's two executables,
 * `create-project-calavera` and `create-project-calavera-mcp`, directly or through a package
 * runner such as `npx` or `pnpm dlx`, or the package through `npm create`, `npm init`, `yarn
 * create`, `pnpm create`, or `bun create`, which run `create-project-calavera`. `eject` reports such
 * a script and never changes it (ADR-0017, Decision 4). A scoped package of the same name, such as
 * `@someone/create-project-calavera`, is another package, and a longer name, or a folder of that
 * name in a path, is another file. A bare word such as `cd create-project-calavera` still counts,
 * which only adds a report the person can ignore.
 *
 * @param {string} value The script's command.
 */
export function scriptRunsCalavera(value) {
  return (
    CALAVERA_EXECUTABLE.test(value) || CALAVERA_INSTALLED.test(value) || CALAVERA_CREATE.test(value)
  );
}

// Not after a name character or a scope, and not followed by a longer name, a file extension, or a
// path separator, so a folder of that name in a path does not count.
const CALAVERA_EXECUTABLE =
  /(?<![\w.@-])(?<!@[\w.-]+\/)create-project-calavera(?:-mcp)?(?![\w/-]|\.\w)/;
// The installed package's folder, which a script runs a file from, such as
// `node node_modules/create-project-calavera/bin/create-project-calavera.js`.
const CALAVERA_INSTALLED = /(?<![\w.@-])node_modules\/create-project-calavera\//;
const CALAVERA_CREATE = /(?<![\w.@/-])(?:create|init)\s+project-calavera(?![\w-]|\.\w)/;

/** The executable every MCP registration Calavera writes launches, in each harness file. */
const MCP_EXECUTABLE = "create-project-calavera-mcp";

/**
 * The footprint paths of ADR-0017 Decision 2 that exist in `directory`, relative to it, for a
 * directory outside the project: the root of the Git repository, or a folder that a workspace root
 * lists but that is another repository. `eject` only names them, so the person can
 * run `eject` there too; it removes nothing there, so this check needs no record. A path counts
 * when it is one only Calavera writes, or when the file holds what Calavera writes into it: a
 * guidance marker in `AGENTS.md`, a block marker in `.gitignore` or a Git hook script, the MCP
 * executable in a harness file, and Calavera's first line in `.coderabbit.yaml`.
 *
 * What cannot be read there is left out, because it is no reason to stop a run that changes nothing
 * there.
 *
 * @param {string} directory
 * @returns {Promise<string[]>}
 */
export async function footprintIn(directory) {
  /** @param {string} path */
  const at = (path) => join(directory, path);
  /** @param {string} path */
  const textOf = (path) => readFile(at(path), "utf8").catch(() => undefined);
  /** @type {string[]} */
  const found = [];
  // A link at `.calavera`, or an empty folder there, is an item of its own.
  const calaveraKind = await entryKind(at(CALAVERA_ROOT)).catch(() => undefined);
  const isLinked = calaveraKind === "link";
  // Undefined when the folder cannot be listed. `namesIn` lists nothing through a link.
  const names = await namesIn(directory, CALAVERA_ROOT).catch(() => undefined);
  const isEmpty = calaveraKind === "folder" && names?.length === 0;
  if (isLinked || isEmpty) found.push(CALAVERA_ROOT);
  const inCalavera = isLinked
    ? []
    : [
        STATE_PATH,
        LOCK_PATH,
        CACHE_ROOT,
        PACKAGE_PATH,
        STAGING_ROOT,
        TRANSIENT_ROOT,
        TRANSACTION_ROOT,
        TRANSACTION_PATH,
        ...(names ?? [])
          .filter((name) => isTransactionLockFile(name) || isTemporaryStateFile(name))
          .map((name) => `${CALAVERA_ROOT}/${name}`),
      ];
  for (const path of [
    ...inCalavera,
    CONFIG_FILE,
    BASE_SKILL_PATH,
    AGENT_BOOTSTRAP_CALAVERA_FILE,
    AGENT_BOOTSTRAP_FALLBACK_GUIDANCE_FILE,
    AGENT_BOOTSTRAP_MCP_FILE,
  ]) {
    const exists = async () =>
      (await entryKind(at(path))) !== undefined && (await hasExactName(at(path)));
    if (await exists().catch(() => false)) found.push(path);
  }
  const guidanceText = await textOf(AGENT_BOOTSTRAP_GUIDANCE_FILE);
  if (
    guidanceText?.includes(AGENT_BOOTSTRAP_MARKER) ||
    guidanceText?.includes(AGENT_BOOTSTRAP_SECTION_START)
  ) {
    found.push(AGENT_BOOTSTRAP_GUIDANCE_FILE);
  }
  const hookScripts = await hookScriptPaths(directory).catch(() => []);
  for (const path of [GITIGNORE_PATH, ...hookScripts]) {
    if (markerIdsIn((await textOf(path)) ?? "").size > 0) found.push(path);
  }
  for (const harness of MCP_HARNESSES) {
    const path = /** @type {string} */ (projectMcpConfigPath(harness));
    if ((await textOf(path))?.includes(MCP_EXECUTABLE)) found.push(path);
  }
  const codeRabbit = await textOf(CODE_RABBIT_CONFIG_PATH);
  if (codeRabbit?.split("\n", 1)[0]?.replace(/\r$/, "") === CODE_RABBIT_CONFIG_FIRST_LINE) {
    found.push(CODE_RABBIT_CONFIG_PATH);
  }
  return found;
}
