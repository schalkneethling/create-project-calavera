// @ts-check
// ADR-0031 (#1600): what `--force` replaces. Without `--force`, apply refuses to overwrite a
// managed file or an artifact output that differs from Calavera's, and keeps a script it cannot
// show it wrote. With it, apply replaces them, but only the ones the person approved: the dry run
// lists each one with both versions, and the plan records a digest of the person's version.
// This module owns the list: how an item is read, compared, approved, and described. The code that
// writes managed files, artifact outputs, and scripts asks the gate right before each overwrite.
import { lstat, readFile, readdir, readlink, realpath, stat } from "node:fs/promises";
import { dirname, join, relative, resolve } from "node:path";

import { DETAIL, ITEM, info } from "./summary-lines.js";
import { refuseFileLinksOutsideProject } from "./project-file-links.js";
import { canonicalJSON, digest } from "./utils/digest.js";
import { isPathInside } from "./utils/fs.js";
import { quoteScriptValue } from "./utils/text.js";
import { isUtf8Text } from "./utils/utf8-text.js";

/**
 * @typedef {"managed-file" | "ai-artifact" | "package-script"} OverwriteKind
 * @typedef {{ kind: OverwriteKind, path: string, script?: string, digest: string }} PlannedOverwrite
 *   An overwrite as the apply plan records it. `digest` covers the person's version.
 *
 * @typedef {object} OverwriteContents
 * @property {string} path
 * @property {unknown} current The person's text, or, for a script, its value, which may not be a
 *   string. A file that is not UTF-8 text is described by its size and digest, and a link by where
 *   it leads.
 * @property {string | null} replacement Calavera's text, or null when the file or link is deleted.
 *
 * @typedef {object} Overwrite
 * @property {OverwriteKind} kind
 * @property {string} path
 * @property {string} [script]
 * @property {"edited" | "unrecorded" | "project-owned"} reason
 * @property {{ target: string, replaced: boolean }} [link] Present when `path` is a symbolic link:
 *   where it leads, and whether apply replaces the link itself or the file it leads to.
 * @property {OverwriteContents[]} contents
 * @property {string} digest
 *
 * @typedef {Omit<Overwrite, "contents" | "digest"> & Partial<Pick<Overwrite, "contents" | "digest">>} ReportedOverwrite
 *   An overwrite in a result. A completed apply leaves out `contents` and `digest`.
 *
 * @typedef {object} OverwriteCommands How the person runs each command a stop names. MCP names its
 *   tools instead.
 * @property {string} forceDryRun
 * @property {string} plainDryRun
 * @property {string} forceApply
 * @property {string} plainApply
 */

/** The kinds an apply plan can list. */
export const OVERWRITE_KINDS = Object.freeze(["managed-file", "ai-artifact", "package-script"]);

/** @type {OverwriteCommands} */
export const DEFAULT_OVERWRITE_COMMANDS = {
  forceDryRun: "the dry run with --force",
  plainDryRun: "the dry run without --force",
  forceApply: "apply with --force",
  plainApply: "apply without --force",
};

/**
 * A stop about something apply would overwrite or remove, or about the mode it records first
 * (ADR-0035). It names its own remedy, so code that wraps it adds none.
 */
export class OverwriteStop extends Error {}

/**
 * The stop of a run without `--force` at an item it would overwrite. An install adds its own remedy
 * to it, as it did before `--force`.
 */
export class OverwriteRefusal extends OverwriteStop {}

/** The person answered no, or cancelled, when apply asked about the listed items. */
export class OverwritesDeclined extends Error {}

/**
 * The first error in the cause chain of `error` that is an instance of `type`.
 *
 * @template {Error} T
 * @param {unknown} error
 * @param {new (...args: any[]) => T} type
 * @returns {T | undefined}
 */
export function errorOfType(error, type) {
  for (let current = error; current instanceof Error; current = current.cause) {
    if (current instanceof type) return current;
  }
  return undefined;
}

/** @param {string} path */
async function linkTarget(path) {
  return (await lstat(path)).isSymbolicLink() ? readlink(path) : undefined;
}

/**
 * Stops when what is at `path` is not a file, or not a folder, so apply never reads it as one. A
 * link is followed, because a link to a file is read as that file. `path` must exist.
 *
 * @param {string} path
 * @param {"file" | "folder"} expected
 */
export async function assertOverwriteKind(path, expected) {
  const stats = await stat(path);
  if (expected === "file" ? stats.isFile() : stats.isDirectory()) return;
  const found = stats.isDirectory() ? "a folder" : stats.isFile() ? "a file" : "not a regular file";
  throw new OverwriteStop(
    `${path} is ${found}, and Calavera writes a ${expected} there, so it stopped before writing anything. Move ${path} away, then run the command again.`,
  );
}

/**
 * Stops when writing to `path` would change a file outside the project, because `path`, or a
 * folder on the way to it, is a symbolic link that leads there (ADR-0031, Decision 3).
 *
 * @param {string} path
 */
export async function refuseOverwriteOutsideProject(path) {
  try {
    await refuseFileLinksOutsideProject([path]);
  } catch (error) {
    throw new OverwriteStop(error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
  const root = await realpath(resolve("."));
  if (isPathInside(root, await realpath(path))) return;
  let folder = dirname(path);
  // The outermost link on the way is the one that leaves the project first.
  for (let parent = folder; parent !== "."; parent = dirname(parent)) {
    if ((await lstat(parent)).isSymbolicLink()) folder = parent;
  }
  throw new OverwriteStop(
    `Calavera does not write ${path} through the symbolic link ${folder}, because it leads outside the project. Replace ${folder} with a real folder, then run the command again.`,
  );
}

/** @param {Buffer} bytes */
function shownText(bytes) {
  return isUtf8Text(bytes)
    ? bytes.toString("utf8")
    : `(not UTF-8 text: ${bytes.length} bytes, ${digest(bytes)})`;
}

/** @param {string} target */
const shownLink = (target) => `(symbolic link to ${target})`;

/**
 * The overwrite of the file at `path`, read now. When the path is a link, the digest also covers
 * where it leads, so a link pointed at another file with the same bytes counts as a change.
 *
 * @param {object} input
 * @param {"managed-file" | "ai-artifact"} input.kind
 * @param {string} input.path
 * @param {"edited" | "unrecorded"} input.reason
 * @param {string | Buffer} input.replacement
 * @param {boolean} [input.replacesLink] Whether apply moves a new file into place, which replaces a
 *   link, instead of writing through it.
 * @returns {Promise<Overwrite>}
 */
export async function fileOverwrite({ kind, path, reason, replacement, replacesLink = false }) {
  if (!replacesLink) await refuseOverwriteOutsideProject(path);
  const target = await linkTarget(path);
  const bytes = await readFile(path);
  return {
    kind,
    path,
    reason,
    ...(target === undefined ? {} : { link: { target, replaced: replacesLink } }),
    contents: [
      { path, current: shownText(bytes), replacement: shownText(Buffer.from(replacement)) },
    ],
    digest:
      target === undefined
        ? digest(bytes)
        : digest(
            canonicalJSON({
              link: target,
              leadsTo: relative(await realpath(resolve(".")), await realpath(path)),
              file: digest(bytes),
            }),
          ),
  };
}

/**
 * Every entry below `folder` that replacing the folder removes, keyed by its path in the folder,
 * with `/` between names: a file's bytes, or where a link leads.
 *
 * @param {string} folder
 * @returns {Promise<Map<string, { bytes: Buffer } | { link: string } | { other: true }>>}
 */
async function folderEntries(folder, prefix = "") {
  /** @type {Awaited<ReturnType<typeof folderEntries>>} */
  const entries = new Map();
  const found = await readdir(folder, { withFileTypes: true });
  for (const entry of found.sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = join(folder, entry.name);
    const name = `${prefix}${entry.name}`;
    if (entry.isSymbolicLink()) entries.set(name, { link: await readlink(path) });
    else if (entry.isDirectory()) {
      for (const [key, value] of await folderEntries(path, `${name}/`)) entries.set(key, value);
    } else if (entry.isFile()) entries.set(name, { bytes: await readFile(path) });
    else entries.set(name, { other: true });
  }
  return entries;
}

/**
 * The overwrite of the skill folder at `path`, read now. Apply removes the folder and writes it
 * again, so the contents name every file that changes or is deleted, and every link in it. When
 * the path itself is a link, apply replaces the link and leaves what it leads to.
 *
 * @param {object} input
 * @param {string} input.path
 * @param {"edited" | "unrecorded"} input.reason
 * @param {Map<string, Buffer>} input.replacement Calavera's files, keyed by their path in the
 *   folder, with `/` between names.
 * @returns {Promise<Overwrite>}
 */
export async function folderOverwrite({ path, reason, replacement }) {
  const target = await linkTarget(path);
  const entries = await folderEntries(path);
  /** @type {OverwriteContents[]} */
  const contents = [];
  if (target !== undefined) {
    contents.push({ path, current: shownLink(target), replacement: null });
  } else {
    for (const [name, entry] of entries) {
      const next = replacement.get(name);
      if ("bytes" in entry && next !== undefined && next.equals(entry.bytes)) continue;
      contents.push({
        path: `${path}/${name}`,
        current:
          "bytes" in entry
            ? shownText(entry.bytes)
            : "link" in entry
              ? shownLink(entry.link)
              : "(not a regular file)",
        replacement: next === undefined ? null : shownText(next),
      });
    }
  }
  return {
    kind: "ai-artifact",
    path,
    reason,
    ...(target === undefined ? {} : { link: { target, replaced: true } }),
    contents,
    digest: digest(
      canonicalJSON({
        link: target,
        entries: [...entries].map(([name, entry]) => [
          name,
          "bytes" in entry ? { file: digest(entry.bytes) } : entry,
        ]),
      }),
    ),
  };
}

/**
 * @param {import("./package-script-ownership.js").KeptScript} script
 * @returns {Overwrite}
 */
export function scriptOverwrite({ script, value, calaveraValue }) {
  return {
    kind: "package-script",
    path: "package.json",
    script,
    reason: "project-owned",
    contents: [{ path: "package.json", current: value, replacement: calaveraValue }],
    digest: digest(canonicalJSON(value)),
  };
}

/** @typedef {import("./apply-plan.js").PlannedRemoval} PlannedRemoval */

/**
 * @param {Overwrite | PlannedRemoval} item
 * @returns {item is Overwrite}
 */
const isOverwrite = (item) => OVERWRITE_KINDS.includes(item.kind);

/**
 * @param {Overwrite | PlannedRemoval} item
 * @returns {item is PlannedRemoval}
 */
const isRemoval = (item) => !isOverwrite(item);

/**
 * What apply would do to `items`, for a stop that names them.
 *
 * @param {{ kind: string }[]} items
 */
function lossVerb(items) {
  const overwrites = items.filter(({ kind }) => OVERWRITE_KINDS.includes(kind)).length;
  if (overwrites === items.length) return "replace";
  return overwrites === 0 ? "remove" : "replace or remove";
}

/** @param {{ kind: string, path: string, script?: string }} overwrite */
const keyOf = ({ kind, path, script }) => JSON.stringify([kind, path, script ?? null]);

/**
 * The item's name in a stop. A stop never carries contents (ADR-0031, Decision 4). A plan is a file
 * anyone can edit, so the names it gives are escaped.
 *
 * @param {{ path: string, script?: string }} overwrite
 */
function nameOf({ path, script }) {
  const shown = (/** @type {string} */ text) => quoteScriptValue(text).slice(1, -1);
  return script === undefined ? shown(path) : `package.json script ${shown(script)}`;
}

/**
 * The sentence that names an overwrite, in the finding and in the summary. A completed apply uses
 * the past tense (#1264).
 *
 * @param {ReportedOverwrite} overwrite
 * @param {boolean} completed
 */
function overwriteMessage({ kind, path, script, reason, link, contents }, completed) {
  if (kind === "package-script") {
    const values =
      contents === undefined
        ? "your own"
        : `${quoteScriptValue(contents[0]?.current)}, not Calavera's ${quoteScriptValue(contents[0]?.replacement)}`;
    return completed
      ? `package.json script ${script} was ${values}; apply replaced it with Calavera's value.`
      : `package.json script ${script} is ${values}; apply will replace it with Calavera's value, so your value is lost unless you save a copy first.`;
  }
  const linked =
    link === undefined
      ? ""
      : ` It ${completed ? "was" : "is"} a symbolic link to ${quoteScriptValue(link.target).slice(1, -1)}, and apply ${
          link.replaced
            ? `${completed ? "replaced" : "replaces"} the link itself, not what it leads to.`
            : `${completed ? "wrote" : "writes"} to the file it leads to.`
        }`;
  const state =
    reason === "edited"
      ? `${path} ${completed ? "had" : "has"} local edits relative to Calavera state`
      : `${path} ${completed ? "was" : "is"} not recorded as Calavera-managed`;
  return completed
    ? `${state}; apply replaced its contents with Calavera's.${linked}`
    : `${state}; apply will replace its current contents with Calavera's, so ${
        reason === "edited" ? "the edits are" : "your version is"
      } lost unless you save a copy first.${linked}`;
}

/**
 * The inspection finding for an overwrite.
 *
 * @param {Overwrite} overwrite
 * @param {boolean} completed
 * @returns {import("./index.js").ProjectInspectionFinding}
 */
export function overwriteFinding(overwrite, completed) {
  const { kind, path, script } = overwrite;
  return {
    severity: "warning",
    kind: `${kind}-overwrite`,
    path,
    ...(script === undefined ? {} : { script }),
    message: overwriteMessage(overwrite, completed),
  };
}

/** The finding kinds the summary prints as overwrites, not among the other findings. */
export const OVERWRITE_FINDINGS = new Set(OVERWRITE_KINDS.map((kind) => `${kind}-overwrite`));

/**
 * The lines of `text`, each quoted as a script value is, so a file cannot recolor or reorder the
 * output (#623).
 *
 * @param {string} heading
 * @param {string | null} text
 */
function versionLines(heading, text) {
  if (text === null) return [info(`${DETAIL}${heading}: none, so it is deleted`)];
  if (text === "") return [info(`${DETAIL}${heading}: empty`)];
  const lines = text.split("\n");
  const ended = lines.at(-1) === "";
  if (ended) lines.pop();
  return [
    info(`${DETAIL}${heading}${ended ? "" : ", without a newline at the end"}:`),
    ...lines.map((line) => info(`${DETAIL}${ITEM}${quoteScriptValue(line)}`)),
  ];
}

/**
 * The summary lines for `overwrites`: a sentence for each, and, before the overwrite, both versions
 * of each file. A script's sentence already holds both values.
 *
 * @param {ReportedOverwrite[]} overwrites
 * @param {boolean} completed
 * @returns {import("./summary-lines.js").SummaryLine[]}
 */
export function overwriteLines(overwrites, completed) {
  return overwrites.flatMap((overwrite) => [
    info(`${ITEM}${overwriteMessage(overwrite, completed)}`),
    ...(overwrite.kind === "package-script" ? [] : (overwrite.contents ?? [])).flatMap(
      ({ path, current, replacement }) => {
        const name = quoteScriptValue(path).slice(1, -1);
        return [
          ...versionLines(`Your ${name}`, String(current)),
          ...versionLines("Calavera's version", replacement),
        ];
      },
    ),
  ]);
}

/**
 * What a completed apply reports: each item, without either version.
 *
 * @param {Overwrite[]} overwrites
 * @returns {ReportedOverwrite[]}
 */
export function completedOverwrites(overwrites) {
  return overwrites.map(({ contents: _contents, digest: _digest, ...item }) => item);
}

/**
 * The refusal of an item apply would overwrite in a run without `--force`.
 *
 * @param {string} refusal What apply refuses, and why.
 * @param {OverwriteCommands} commands
 */
export function overwriteRefusal(refusal, commands) {
  return new OverwriteRefusal(
    `${refusal} To keep it, move or rename it, or deselect the tool that writes it. To replace it, run ${commands.forceDryRun}, which lists everything --force would replace.`,
  );
}

/**
 * How `buildAiApplyResult` treats an output that differs from its package and its record. Without
 * it, as in the `artifacts` commands and the bootstrap, the output is refused.
 *
 * @typedef {object} AiOverwritePolicy
 * @property {boolean} force
 * @property {OverwriteCommands} commands
 * @property {(id: string) => boolean} replacesLink Whether the artifact's files are moved into
 *   place, which replaces a link there.
 * @property {(path: string, overwrite: Overwrite | undefined) => void} visit Called for each output
 *   right before the artifact is written, with its overwrite, or undefined when it has none.
 * @property {(paths: string[]) => void} [written] Called after an output is written in place.
 * @property {(path: string) => Promise<void>} [beforeSharedWrite] Called right before a file apply
 *   merges its own lines into, `.coderabbit.yaml`, is written in place. It throws when the file
 *   changed since apply read it.
 */

/**
 * Holds what the person approved, and stops apply before it replaces anything else. Apply asks once
 * for both lists: what it would replace, and what a not-managed run would remove at its end
 * (ADR-0035, Decision 6).
 *
 * `settle` runs with the complete list before apply writes anything. With an approval, from the
 * plan or from `init`, the list must match it exactly. Without one, `--yes` approves the list, a
 * terminal asks, and any other run stops. `verify` runs right before each write, with the item as
 * it is then.
 *
 * @param {object} input
 * @param {(PlannedOverwrite | PlannedRemoval)[] | undefined} input.approved
 * @param {OverwriteCommands} input.commands
 * @param {boolean} input.force Which of the commands a stop names.
 * @param {boolean} input.assumeYes
 * @param {boolean} input.needsDryRun Whether only a dry run can approve, as in MCP, where
 *   `assumeYes` does not come from the person.
 * @param {((overwrites: Overwrite[], removals: PlannedRemoval[]) => Promise<boolean>) | undefined} input.ask
 * @param {() => string[]} input.written What this run has written so far, for a stop part way.
 */
export function createOverwriteGate({
  approved,
  commands,
  force,
  assumeYes,
  needsDryRun,
  ask,
  written,
}) {
  let shownBy = "the dry run";
  /** @type {Map<string, PlannedOverwrite | PlannedRemoval> | undefined} */
  let allowed = approved && new Map(approved.map((item) => [keyOf(item), item]));
  const dryRun = force ? commands.forceDryRun : commands.plainDryRun;
  const again = () => `Run ${dryRun} again, and review what it lists.`;

  /** @param {(Overwrite | PlannedRemoval)[]} found */
  const compare = (found) => {
    const items = /** @type {Map<string, PlannedOverwrite | PlannedRemoval>} */ (allowed);
    const now = new Map(found.map((item) => [keyOf(item), item]));
    const unlisted = found.filter((item) => !items.has(keyOf(item)));
    const changed = [...items].filter(([key, item]) => now.get(key)?.digest !== item.digest);
    if (unlisted.length === 0 && changed.length === 0) return;
    throw new OverwriteStop(
      [
        `Calavera stopped before writing anything, because what it would ${lossVerb([...found, ...items.values()])} is not what ${shownBy} showed.`,
        ...(unlisted.length > 0 ? [`Not in that list: ${unlisted.map(nameOf).join(", ")}.`] : []),
        ...(changed.length > 0
          ? [`Changed or gone since then: ${changed.map(([, item]) => nameOf(item)).join(", ")}.`]
          : []),
        again(),
      ].join(" "),
    );
  };

  /** @param {string} name */
  const changedSinceCheck = (name) => {
    const paths = written();
    return new OverwriteStop(
      `Calavera stopped before replacing ${name}, because it changed after apply checked it. Your version is kept. ${
        paths.length > 0
          ? `Already written in this run: ${paths.join(", ")}.`
          : "Nothing was written."
      } ${again()}`,
    );
  };

  return {
    /**
     * @param {() => Promise<(Overwrite | PlannedRemoval)[]>} list Reads every item as it is now.
     */
    async settle(list) {
      const found = await list();
      if (allowed !== undefined) {
        compare(found);
        return;
      }
      const names = found.map(nameOf).join(", ");
      const verb = lossVerb(found);
      if (found.length > 0 && needsDryRun) {
        throw new OverwriteStop(
          `Calavera stopped before writing anything, because no dry run showed what it would ${verb}: ${names}. Call ${dryRun}, show the user what it lists, and apply only after they agree to lose each item.`,
        );
      }
      if (found.length > 0 && !assumeYes) {
        if (ask === undefined) {
          throw new OverwriteStop(
            `Calavera stopped before writing anything, because this run cannot ask whether to ${verb}: ${names}. Run ${dryRun}, review what it lists, and then run ${force ? commands.forceApply : commands.plainApply}, or add --yes to ${verb} them without a review.`,
          );
        }
        if (!(await ask(found.filter(isOverwrite), found.filter(isRemoval)))) {
          throw new OverwritesDeclined(
            `You chose not to ${verb} ${verb === "replace" ? "your versions" : "the listed items"}, so Calavera stopped before writing anything. Nothing was changed.`,
          );
        }
      }
      shownBy = "apply";
      allowed = new Map(found.map((item) => [keyOf(item), item]));
      // The person may have edited an item while the question waited.
      if (found.length > 0 && ask !== undefined) compare(await list());
    },

    /**
     * @param {OverwriteKind} kind
     * @param {string} path
     * @param {Overwrite | undefined} overwrite The item as it is now.
     */
    verify(kind, path, overwrite) {
      if (allowed?.get(keyOf({ kind, path }))?.digest !== overwrite?.digest) {
        throw changedSinceCheck(nameOf({ path }));
      }
    },

    changedSinceCheck,

    /**
     * Drops the items a committed install already replaced, so `verify` expects none there.
     *
     * @param {string[]} paths
     */
    replaced(paths) {
      for (const path of paths) allowed?.delete(keyOf({ kind: "ai-artifact", path }));
    },
  };
}
