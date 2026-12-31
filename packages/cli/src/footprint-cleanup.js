// @ts-check
// The cleanup of an apply in a project that Calavera does not manage (ADR-0035, Decision 5). Such a run
// installs the tooling and then removes Calavera's own files. This module says what a dry run lists,
// and at the end of apply it lists the footprint again and removes only what the person approved or
// what the run itself wrote. `eject.js` makes both lists and does the removal.
import { readFile, readdir, rmdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { isDeepStrictEqual } from "node:util";

import { REMOVAL_KINDS } from "./apply-plan.js";
import { CACHE_ROOT, LOCK_PATH, STATE_PATH, TRANSACTION_LOCK_PATH } from "./artifact-lifecycle.js";
import { changedItems, removeItems, visibleItem } from "./eject.js";
import { entryKind, holdsText, identityIn, seenAt } from "./eject-location.js";
import { removedMarkerLines } from "./eject-markers.js";
import { packageCopyHash } from "./package-copies.js";
import { findProjectMode } from "./project-mode.js";
import { TRANSIENT_ROOT } from "./transient-folder.js";
import { canonicalJSON, digest } from "./utils/digest.js";
import { isPathInside } from "./utils/fs.js";

/**
 * @typedef {import("./eject.js").EjectItem} EjectItem
 * @typedef {import("./eject.js").EjectPlan} EjectPlan
 * @typedef {import("./eject.js").EjectReport} FootprintNote Something of Calavera's that the run
 *   leaves, with what the person can do. It does not make the cleanup unfinished.
 * @typedef {import("./apply-plan.js").PlannedRemoval} PlannedRemoval
 *
 * @typedef {ReturnType<typeof visibleItem> & { outcome: "planned" | "kept", digest?: string }} ListedRemoval
 *   An item a dry run lists. `kept` is one that Calavera cannot read, so it stays. Only an item with a
 *   `digest` is compared later.
 * @typedef {{ kind: import("./eject.js").EjectItemKind, path: string, outcome: "removed" | "kept" | "failed", action?: "edit", reason?: string }} FootprintRemoval
 *   `action` is there when only Calavera's text went and the file stays, such as an `AGENTS.md`.
 *   What the cleanup did with an item. `kept` and `failed` have a reason, and leave the cleanup
 *   unfinished.
 *
 * @typedef {object} RunText
 * @property {string} text The whole text the run wrote, also for a file that is the person's as well.
 * @property {string} [original] The text the file had before the run first wrote it, when it was there
 *   and the run merged its own text into it.
 * @property {boolean} overUnseenText Whether that text, or the one before a later write, was neither the
 *   run's own nor what the list showed. Then the file holds something the person did not approve.
 *
 * @typedef {object} RunWrites What this run wrote into the footprint.
 * @property {Map<string, RunText>} texts Each file, by its path in the project.
 * @property {Map<string, string>} packages The hash of each package folder, by its path.
 * @property {boolean} cache Whether the run could write the package cache.
 */

/** How the list before the first write speaks of the run. */
export const BEFORE_WRITES = {
  command: "apply",
  stopped: "Calavera stopped before writing anything",
  again: "run apply again",
};

/** How the cleanup, and the list it asks for, speak of the run. Only `eject` can finish it. */
export const AFTER_INSTALL = {
  command: "apply",
  stopped: "Calavera installed the tooling, and stopped before removing any of its own files",
  again: "run eject",
};

const CALAVERA_ROOT = dirname(STATE_PATH);
/** The kinds whose file is also the person's. @type {ReadonlySet<import("./eject.js").EjectItemKind>} */
const SHARED_KINDS = new Set(["gitignore", "hook-script", "guidance-section", "mcp-entry"]);
const RECORDS = [STATE_PATH, LOCK_PATH];
const CHANGED = "It changed while apply was working, so apply kept it.";
const APPEARED = "It appeared while apply was working, so apply kept it.";

/**
 * What the state and the lock hold when a run reads them, to compare before it replaces the state.
 *
 * @param {string} root The project folder, as a real, absolute path.
 * @returns {Promise<string[]>} In the order of `RECORDS`.
 */
export const seenRecords = (root) =>
  Promise.all(
    RECORDS.map((path) =>
      seenAt(root, path, { identityOnly: false }).catch((error) => messageOf(error)),
    ),
  );

/**
 * Why the project is no longer one that Calavera does not manage, or undefined when it still is.
 *
 * @param {string} root
 */
async function reasonNotUnmanaged(root) {
  // This also asks before the run creates the `package.json`, which can make the folder a member.
  const { mode, directory, cause } = await findProjectMode(root, { createsManifest: true });
  if (mode === "not-managed") return undefined;
  return mode === "managed"
    ? `Calavera manages ${directory} now`
    : `Calavera cannot tell anymore whether it manages ${directory}${cause === undefined ? "" : ` (${messageOf(cause)})`}`;
}

/**
 * Why the run may not write its mode over the state: the project became managed, or a record is not
 * what the run read. A `git pull` during a long download or question can bring in such a record.
 *
 * @param {string} root
 * @param {string[]} read What `seenRecords` gave when the run read the records.
 */
export async function reasonRecordsArrived(root, read) {
  return (await reasonNotUnmanaged(root)) ?? (await reasonRecordsChanged(root, read, new Map()));
}

/**
 * Why the state or the lock is not the one of this run, or undefined when both are. The run asks before
 * each later write of the state, because that write would replace the record of a managed project.
 *
 * @param {string} root
 * @param {string[]} read What `seenRecords` gave when the run read the records.
 * @param {Map<string, RunText>} texts What the run has written since.
 */
export async function reasonRecordsChanged(root, read, texts) {
  const now = await seenRecords(root);
  const changed = RECORDS.filter((path, index) => {
    const seen = now[index] ?? "";
    const written = texts.get(path);
    // `seenRecords` gives the reason for a record that cannot be read, which is no JSON.
    return written === undefined || !seen.startsWith("[")
      ? seen !== read[index]
      : !holdsText(seen, written.text);
  });
  return changed.length === 0
    ? undefined
    : `${changed.join(" and ")} changed while apply was working`;
}

/** @param {{ kind: string, path: string }} item */
const keyOf = ({ kind, path }) => JSON.stringify([kind, path]);

/** @param {unknown} error */
const messageOf = (error) => (error instanceof Error ? error.message : String(error));

/** @param {unknown} error */
const codeOf = (error) => /** @type {NodeJS.ErrnoException} */ (error).code;

/**
 * Whether a change of the item stops the run or keeps the item (ADR-0035, Decision 6). The others
 * change between a dry run and its apply without the person, and hold nothing of theirs that the dry
 * run does not name.
 *
 * @param {EjectItem} item
 */
const isGuarded = ({ kind, path }) =>
  REMOVAL_KINDS.includes(kind) &&
  !(kind === "transient" && path === TRANSIENT_ROOT) &&
  !(kind === "empty-folder" && path === CALAVERA_ROOT);

/**
 * What the person approves about an item: for a file they share with Calavera only the lines that go,
 * so a line of their own that they add in the meantime changes nothing.
 *
 * @param {EjectItem} item
 */
function removalDigest({ seen, removedLines }) {
  return digest(
    removedLines === undefined
      ? seen
      : canonicalJSON({ entry: identityIn(seen), lines: removedLines }),
  );
}

/**
 * The items of the list that the person has to approve, as the plan records them. An item that
 * Calavera cannot read stays, so there is nothing to approve.
 *
 * @param {EjectItem[]} items
 * @returns {PlannedRemoval[]}
 */
export function plannedRemovals(items) {
  return items
    .filter((item) => isGuarded(item) && item.unreadable === undefined)
    .map((item) => ({ kind: item.kind, path: item.path, digest: removalDigest(item) }));
}

/**
 * The items a dry run shows. It leaves out a plan file, which apply deletes anyway, and
 * `.calavera/tmp/` when only Calavera's own files are in it.
 *
 * @param {EjectItem[]} items
 * @returns {ListedRemoval[]}
 */
export function listedRemovals(items) {
  const digests = new Map(plannedRemovals(items).map((item) => [keyOf(item), item.digest]));
  return items
    .filter(
      ({ kind, path, reason }) =>
        kind !== "apply-plan" && (path !== TRANSIENT_ROOT || reason !== undefined),
    )
    .map((item) => {
      const approvable = digests.get(keyOf(item));
      return {
        ...visibleItem(item),
        ...(item.unreadable === undefined
          ? { outcome: /** @type {const} */ ("planned") }
          : { outcome: /** @type {const} */ ("kept"), reason: item.unreadable }),
        ...(approvable === undefined ? {} : { digest: approvable }),
      };
    });
}

/**
 * What the run leaves of Calavera's without counting it as unfinished, as `eject` does.
 *
 * @param {Pick<EjectPlan, "reported" | "problems" | "kept" | "keptRecords">} plan
 * @returns {FootprintNote[]}
 */
export function footprintNotes({ reported, problems, kept, keptRecords }) {
  return [
    ...reported.filter(({ path }) => !keptRecords.includes(path)),
    ...problems.map(({ path, reason, remedy }) => ({
      path,
      reason: `${reason}. ${remedy}, then ${AFTER_INSTALL.again}.`,
    })),
    ...kept.map((path) => ({
      path,
      reason: "Calavera does not name it, so apply keeps it and the folder that holds it.",
    })),
  ];
}

/**
 * Whether the item is something this run wrote and still holds exactly that.
 *
 * @param {string} root
 * @param {EjectItem} item
 * @param {RunWrites} writes
 */
async function holdsWhatRunWrote(root, item, writes) {
  if (item.kind === "cache") return writes.cache && item.wholeFolder === true;
  if (item.kind === "package-folder") {
    const hash = writes.packages.get(item.path);
    if (hash === undefined || item.wholeFolder !== true) return false;
    const folder = resolve(root, item.path);
    const entries = await readdir(folder, { recursive: true, withFileTypes: true });
    // The hash covers only files. The run writes no link and no empty folder, so one is the person's.
    const filled = new Set(entries.map((entry) => entry.parentPath));
    const holdsOnlyFiles = entries.every(
      (entry) =>
        entry.isFile() || (entry.isDirectory() && filled.has(join(entry.parentPath, entry.name))),
    );
    return holdsOnlyFiles && (await packageCopyHash(folder)) === hash;
  }
  const written = writes.texts.get(item.path);
  if (written === undefined) return false;
  const { text, overUnseenText } = written;
  // Only Calavera's lines go from these two, so what else the run found in them does not matter.
  return item.kind === "gitignore" || item.kind === "hook-script"
    ? isDeepStrictEqual(item.removedLines, removedMarkerLines(item.path, text, AFTER_INSTALL))
    : !overUnseenText && holdsText(item.seen, text);
}

/**
 * Records a file that the run wrote.
 *
 * @param {Map<string, RunText>} texts
 * @param {EjectItem[]} listed The items of the list from before the first write.
 * @param {{ path: string, text: string, original?: string }} write
 */
export function recordWrite(texts, listed, { path, text, original }) {
  const before = texts.get(path);
  const item = listed.find((candidate) => candidate.path === path);
  const isKnown =
    original === undefined ||
    original === before?.text ||
    (item !== undefined && item.unreadable === undefined && holdsText(item.seen, original));
  texts.set(path, {
    text,
    original: before === undefined ? original : before.original,
    overUnseenText: !isKnown || (before?.overUnseenText === true && original !== undefined),
  });
}

/**
 * The item as the cleanup removes it. A blank `.gitignore` that was there before the run was not on the
 * list, because it held nothing of Calavera's, so it gets its text back and is not deleted.
 *
 * @param {EjectItem} item
 * @param {boolean} isApproved
 * @param {RunWrites} writes
 * @returns {EjectItem}
 */
function withoutUnlistedDeletion(item, isApproved, writes) {
  const original = writes.texts.get(item.path)?.original;
  return item.kind === "gitignore" &&
    item.action === "delete" &&
    !isApproved &&
    original !== undefined
    ? { ...item, action: "edit", contents: original }
    : item;
}

/**
 * Why an approved item that the last list does not name is still there, or undefined when it is gone.
 * From a file the person shares with Calavera, Calavera's text can go while the file stays.
 *
 * @param {string} root
 * @param {PlannedRemoval} item
 * @param {EjectPlan} plan
 */
async function reasonStillThere(root, { kind, path }, plan) {
  const noted = footprintNotes(plan).find((note) => note.path === path);
  if (noted !== undefined) return noted.reason;
  if (SHARED_KINDS.has(kind)) return undefined;
  return (await isThere(root, path)) ? CHANGED : undefined;
}

/** @param {string} root @param {string} path */
const isThere = async (root, path) =>
  (await entryKind(resolve(root, path)).catch(() => "other")) !== undefined;

/**
 * The records that the list keeps and reports, such as a folder in place of the lock.
 *
 * @param {EjectPlan} plan
 * @returns {KeptItem[]}
 */
function keptRecords({ keptRecords: paths, reported }) {
  return paths.map((path) => ({
    kind: path === STATE_PATH ? "state" : path === LOCK_PATH ? "lock" : "recipe",
    path,
    reason: reported.find((report) => report.path === path)?.reason ?? CHANGED,
  }));
}

/** @typedef {{ kind: import("./eject.js").EjectItemKind, path: string, reason: string }} KeptItem */

/**
 * Removes Calavera's footprint at the end of a run that has installed the tooling. It never throws,
 * because the tooling is there: what stays is in the result, with the state, so that `eject` can
 * finish.
 *
 * @param {string} root The project folder, as a real, absolute path.
 * @param {object} input
 * @param {() => Promise<EjectPlan>} input.list Lists the footprint of `root`, with `AFTER_INSTALL`,
 *   without the transaction lock that the run still holds.
 * @param {PlannedRemoval[]} input.approved
 * @param {RunWrites} input.writes
 * @param {string} input.dryRunCommand The dry run that shows the mode.
 * @returns {Promise<{ removals: FootprintRemoval[], notes: FootprintNote[] }>}
 */
export async function cleanUpFootprint(root, { list, approved, writes, dryRunCommand }) {
  /**
   * Nothing is removed. Without a list there is no kind for what the run wrote, so the state, which is
   * always there, names it.
   *
   * @param {string} reason
   * @returns {{ removals: FootprintRemoval[], notes: FootprintNote[] }}
   */
  const keepAll = (reason) => {
    const others = approved.filter(({ kind }) => kind !== "state");
    const named = new Set([STATE_PATH, ...others.map(({ path }) => path)]);
    const written = [
      ...writes.texts.keys(),
      ...writes.packages.keys(),
      ...(writes.cache ? [CACHE_ROOT] : []),
    ].filter((path) => !named.has(path));
    const also =
      written.length > 0
        ? ` What Calavera wrote in this run stays too: ${written.join(", ")}.`
        : "";
    return {
      removals: [
        ...others.map(({ kind, path }) => ({
          kind,
          path,
          outcome: /** @type {const} */ ("kept"),
          reason,
        })),
        { kind: "state", path: STATE_PATH, outcome: "kept", reason: `${reason}${also}` },
      ],
      notes: [],
    };
  };

  // ADR-0035, Decision 2: a `git pull` during a long install, or while the list is made, can bring in a
  // managed folder. So this runs right before the first removal.
  const refuseManaged = async () => {
    const reason = await reasonNotUnmanaged(root);
    if (reason === undefined) return;
    throw new Error(
      `${reason}, so apply removed nothing and kept its records. Run ${dryRunCommand} to see what an apply does now, and then apply.`,
    );
  };

  try {
    // Also before the list, because it says more than an error of the list would.
    await refuseManaged();
    const plan = await list();
    return await removeApproved(root, plan, { approved, writes, refuseManaged });
  } catch (error) {
    return keepAll(messageOf(error));
  }
}

/**
 * @param {string} root
 * @param {EjectPlan} plan The footprint as it is now.
 * @param {{ approved: PlannedRemoval[], writes: RunWrites, refuseManaged: () => Promise<void> }} input
 * @returns {Promise<{ removals: FootprintRemoval[], notes: FootprintNote[] }>}
 */
async function removeApproved(root, plan, { approved, writes, refuseManaged }) {
  const approvedDigests = new Map(approved.map((item) => [keyOf(item), item.digest]));
  /** @type {KeptItem[]} */
  const kept = keptRecords(plan);
  /** @type {EjectItem[]} */
  const going = [];
  for (const item of plan.items) {
    const approvedDigest = approvedDigests.get(keyOf(item));
    if (item.unreadable !== undefined) {
      kept.push({ kind: item.kind, path: item.path, reason: item.unreadable });
    } else if (
      !isGuarded(item) ||
      approvedDigest === removalDigest(item) ||
      (await holdsWhatRunWrote(root, item, writes))
    ) {
      going.push(withoutUnlistedDeletion(item, approvedDigest !== undefined, writes));
    } else {
      const known =
        approvedDigest !== undefined ||
        writes.texts.has(item.path) ||
        writes.packages.has(item.path);
      kept.push({ kind: item.kind, path: item.path, reason: known ? CHANGED : APPEARED });
    }
  }

  const listed = new Set([...plan.items, ...kept].map(({ path }) => path));
  const unlisted = approved.filter(({ path }) => !listed.has(path));
  // An empty folder that the run filled goes with the last item in it.
  const filled = unlisted.filter(
    ({ kind, path }) =>
      kind === "empty-folder" &&
      plan.items.some((item) => isPathInside(path, item.path)) &&
      !plan.kept.some((other) => isPathInside(path, other)),
  );
  const gone = unlisted.filter((item) => !filled.includes(item));
  /** The files that are still there and have lost only Calavera's text. */
  const edited = new Set();
  for (const item of gone) {
    if (SHARED_KINDS.has(item.kind) && (await isThere(root, item.path))) edited.add(item.path);
    const reason = await reasonStillThere(root, item, plan);
    if (reason !== undefined) kept.push({ kind: item.kind, path: item.path, reason });
  }

  // The list ran the project's formatter, which takes time, and the removal compares nothing itself.
  const late = new Set(await changedItems({ root, items: going.filter(isGuarded) }));
  const unchanged = going.filter(({ path }) => !late.has(path));
  for (const { kind, path } of going.filter(({ path: item }) => late.has(item))) {
    kept.push({ kind, path, reason: CHANGED });
  }

  await refuseManaged();
  const outcome = await removeItems({ root, items: unchanged }, AFTER_INSTALL, kept);
  const notes = footprintNotes(plan);
  const isStateGone = outcome.removed.some(({ kind }) => kind === "state");
  for (const item of filled) {
    if (outcome.failed.some((failure) => failure.item.path === item.path)) continue;
    if (!(await isThere(root, item.path))) {
      gone.push(item);
    } else if (isStateGone) {
      // Everything of Calavera's is gone, so what the folder holds arrived during the removal.
      notes.push({ path: item.path, reason: "It holds something that is not Calavera's." });
    } else {
      kept.push({ kind: item.kind, path: item.path, reason: "It holds something that stays." });
    }
  }
  const keptPaths = new Set(kept.map(({ path }) => path));
  return {
    removals: [
      ...outcome.removed.map(({ kind, path, action }) => ({
        kind,
        path,
        outcome: /** @type {const} */ ("removed"),
        ...(action === "edit" ? { action } : {}),
      })),
      ...gone
        .filter(({ path }) => !keptPaths.has(path))
        .map(({ kind, path }) => ({
          kind,
          path,
          outcome: /** @type {const} */ ("removed"),
          ...(edited.has(path) ? { action: /** @type {const} */ ("edit") } : {}),
        })),
      ...kept.map((item) => ({ ...item, outcome: /** @type {const} */ ("kept") })),
      ...outcome.skipped.map(({ item: { kind, path }, reason }) => ({
        kind,
        path,
        outcome: /** @type {const} */ ("kept"),
        reason,
      })),
      ...outcome.failed.map(({ item: { kind, path }, error }) => ({
        kind,
        path,
        outcome: /** @type {const} */ ("failed"),
        reason: error.message,
      })),
    ],
    notes: notes.filter(({ path }) => !keptPaths.has(path)),
  };
}

/**
 * Whether something of Calavera's stayed that a completed run had to remove.
 *
 * @param {{ outcome: string }[]} removals
 */
export const isUnfinished = (removals) => removals.some(({ outcome }) => outcome !== "removed");

/**
 * Removes the `.calavera/` folder that is empty once the run has released its lock. A folder that holds
 * something else stays, because the cleanup has already named it, or another command is using it.
 *
 * @returns {Promise<FootprintRemoval | undefined>} What stayed, when it should not have.
 */
export async function removeCalaveraFolder() {
  const remedy = `Delete ${CALAVERA_ROOT} yourself.`;
  try {
    await rmdir(CALAVERA_ROOT);
    return undefined;
  } catch (error) {
    if (codeOf(error) === "ENOENT") return undefined;
    if (await holdsOnlyOwnLock()) {
      return {
        kind: "transaction-lock",
        path: TRANSACTION_LOCK_PATH,
        outcome: "failed",
        reason: `Calavera could not remove the lock of this run. ${remedy}`,
      };
    }
    const isEmpty = (await readdir(CALAVERA_ROOT).catch(() => undefined))?.length === 0;
    if (!isEmpty) return undefined;
    return {
      kind: "empty-folder",
      path: CALAVERA_ROOT,
      outcome: "failed",
      reason: `${messageOf(error)}. ${remedy}`,
    };
  }
}

/** Whether `.calavera/` holds nothing but a transaction lock that this process wrote. */
async function holdsOnlyOwnLock() {
  try {
    const names = await readdir(CALAVERA_ROOT);
    if (names.length !== 1 || names[0] !== basename(TRANSACTION_LOCK_PATH)) return false;
    return JSON.parse(await readFile(TRANSACTION_LOCK_PATH, "utf8")).pid === process.pid;
  } catch {
    return false;
  }
}
