// @ts-check
// The `# calavera:<id>:start` and `# calavera:<id>:end` lines in `.gitignore` and in the Git hook
// scripts of `.vite-hooks/`. `eject` keeps what an integration or an artifact wrote between them,
// because that is tooling, and removes the marker lines, because they are Calavera's (ADR-0033,
// Decision 6). The `artifact-cache` block serves Calavera itself, so it goes whole.
import { readdir } from "node:fs/promises";
import { resolve } from "node:path";

import { ARTIFACT_CACHE_BLOCK } from "./artifact-lifecycle.js";
import { isAccessError, readTextEntry } from "./eject-location.js";
import { GITIGNORE_PATH } from "./ignore-lines.js";
import { findBlock } from "./utils/marked-block.js";
import { isUtf8Text } from "./utils/utf8-text.js";

const HOOKS_ROOT = ".vite-hooks";
const MARKER = /calavera:([^\s:]+):(?:start|end)/g;
// ADR-0032: the block an earlier release wrote on eject is plain text now.
const PLAIN_TEXT_BLOCK = "ejected";

/** @param {string} line */
const idsIn = (line) => [...line.matchAll(MARKER)].map(([, id]) => /** @type {string} */ (id));

/**
 * The owners of the blocks `text` holds a marker of, broken blocks included.
 *
 * @param {string} text
 */
export function markerIdsIn(text) {
  return new Set(idsIn(text).filter((id) => id !== PLAIN_TEXT_BLOCK));
}

/**
 * The files directly in `.vite-hooks/`, linked ones included.
 *
 * @param {string} root
 * @returns {Promise<string[]>}
 */
export async function hookScriptPaths(root) {
  try {
    const entries = await readdir(resolve(root, HOOKS_ROOT), { withFileTypes: true });
    return entries
      .filter((entry) => !entry.isDirectory())
      .map(({ name }) => `${HOOKS_ROOT}/${name}`)
      .sort();
  } catch (error) {
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    if (code === "ENOENT" || code === "ENOTDIR") return [];
    throw error;
  }
}

/** @param {number[]} numbers */
const lineList = (numbers) =>
  numbers.length === 1
    ? `line ${numbers[0]}`
    : `lines ${numbers.slice(0, -1).join(", ")} and ${numbers.at(-1)}`;

/**
 * The text of a file without the lines at `indexes`. Every other line keeps its bytes. When the last
 * line goes and it had no line break, the line before it still owns the break that separated them.
 *
 * @param {string[]} lines The text split on `\n`.
 * @param {Set<number>} indexes
 */
function withoutIndexes(lines, indexes) {
  const kept = lines.filter((_line, index) => !indexes.has(index));
  if (indexes.has(lines.length - 1)) kept.push("");
  return kept.join("\n");
}

/**
 * @param {string} path
 * @param {string} text
 * @param {import("./eject.js").CommandWords} words
 */
function planMarkerLines(path, text, { command, stopped, again }) {
  const lines = text.split("\n");
  /** @type {Set<number>} */
  const goes = new Set();
  /** @type {string[]} The owners of the blocks whose lines stay. */
  const stays = [];
  /** @type {string[]} */
  const broken = [];
  /** @type {string | undefined} */
  let cacheLines;
  for (const id of markerIdsIn(text)) {
    const found = findBlock(path, text, id, again);
    const wholeBlock = path === GITIGNORE_PATH && id === ARTIFACT_CACHE_BLOCK;
    if ("reason" in found) {
      if (wholeBlock) throw new Error(`${stopped}: ${found.reason}`);
      const at = lines.flatMap((line, index) => (idsIn(line).includes(id) ? [index + 1] : []));
      broken.push(
        `The markers of the Calavera block for ${id} in ${path} are changed, repeated, or incomplete, so ${command} cannot tell where the block ends and keeps all of it. Delete the marker on ${lineList(at)} yourself.`,
      );
      continue;
    }
    if (!wholeBlock) {
      goes.add(found.startIndex).add(found.endIndex);
      stays.push(id);
      continue;
    }
    cacheLines = found.current;
    for (let index = found.startIndex; index <= found.endIndex; index += 1) goes.add(index);
    const other = lines
      .slice(found.startIndex + 1, found.endIndex)
      .findIndex((line) => idsIn(line).length > 0);
    if (other !== -1) {
      throw new Error(
        `${stopped}: ${path}: line ${found.startIndex + other + 2} is a marker of another block inside the Calavera block for ${id}, which ${command} removes whole. Move the marker out of the block, or delete it, and ${again}.`,
      );
    }
  }
  const removedLines = [...goes]
    .sort((a, b) => a - b)
    .map((index) => /** @type {string} */ (lines[index]).replace(/\r$/, ""));
  return { lines, goes, stays, broken, cacheLines, removedLines };
}

/**
 * The lines that the list removes from a `.gitignore` or a hook script that holds `text`.
 *
 * @param {string} path
 * @param {string} text
 * @param {import("./eject.js").CommandWords} words
 */
export function removedMarkerLines(path, text, words) {
  return planMarkerLines(path, text, words).removedLines;
}

/**
 * Plans the marker lines of one file, and the `artifact-cache` block of a `.gitignore`.
 *
 * @param {string} root
 * @param {string} path
 * @param {"gitignore" | "hook-script"} kind
 * @param {{ leadsOut: () => Promise<boolean>, words: import("./eject.js").CommandWords, cacheEdit?: (lines: string) => string | undefined }} options
 *   `cacheEdit` says why the lines of the `artifact-cache` block count as edited, or nothing when
 *   they match their record.
 * @returns {Promise<import("./eject.js").PlannedPart>}
 */
async function planMarkerFile(root, path, kind, { leadsOut, words, cacheEdit }) {
  const { command } = words;
  let entry;
  try {
    entry = await readTextEntry(root, path);
  } catch (error) {
    // `eject` leaves a file outside the project anyway, so one it cannot read stops nothing. Behind a
    // folder it cannot enter, the file could be inside, and Calavera's lines would stay unnoticed.
    if (!isAccessError(error) || !(await leadsOut().catch(() => false))) throw error;
    const { code } = /** @type {NodeJS.ErrnoException} */ (error);
    return {
      reported: [
        {
          path,
          reason: `${path} leads to a file outside the project that ${command} cannot read (${code}), so ${command} leaves it. Delete any Calavera markers there yourself.`,
        },
      ],
    };
  }
  // A link that leads nowhere, or a folder, holds no text of Calavera's.
  if (entry === undefined || markerIdsIn(entry.text).size === 0) return {};
  const at = lineList(
    entry.text.split("\n").flatMap((line, index) => {
      const ids = idsIn(line).filter((id) => id !== PLAIN_TEXT_BLOCK);
      return ids.length > 0 ? [index + 1] : [];
    }),
  );
  if (await leadsOut()) {
    return {
      away: [
        {
          path,
          reason: `${path} leads outside the project folder or into another Git repository, so ${command} leaves the Calavera markers there. Delete the markers on ${at}, and the ${ARTIFACT_CACHE_BLOCK} block if it has one, yourself.`,
        },
      ],
    };
  }
  if (!isUtf8Text(entry.bytes)) {
    // Rewriting the file would replace the bytes it cannot decode.
    return {
      reported: [
        {
          path,
          reason: `${path} is not UTF-8 text, so ${command} does not rewrite it. Delete the Calavera markers on ${at}, and the ${ARTIFACT_CACHE_BLOCK} block if it has one, yourself.`,
        },
      ],
    };
  }
  const { lines, goes, stays, broken, cacheLines, removedLines } = planMarkerLines(
    path,
    entry.text,
    words,
  );
  const reported = broken.map((reason) => ({ path, reason }));
  if (goes.size === 0) return { reported };
  const contents = withoutIndexes(lines, goes);
  const deletesFile = kind === "gitignore" && !entry.linked && contents.trim() === "";
  const reason = cacheLines === undefined ? undefined : cacheEdit?.(cacheLines);
  const notes = [
    ...(stays.length > 0
      ? [
          `The lines between the markers of ${stays.join(", ")} stay, because the tooling needs them.`,
        ]
      : []),
    ...(deletesFile ? [`Nothing else is in the file, so ${command} deletes it.`] : []),
  ];
  return {
    items: [
      {
        kind,
        path,
        action: deletesFile ? "delete" : "edit",
        edits: reason === undefined ? "unedited" : "edited",
        ...(reason === undefined ? {} : { reason }),
        ...(notes.length > 0 ? { note: notes.join(" ") } : {}),
        removedLines,
        ...(deletesFile ? {} : { contents }),
        seen: entry.seen,
      },
    ],
    reported,
  };
}

/**
 * Plans the marker lines in the project folder's `.gitignore` and Git hook scripts.
 *
 * @param {string} root
 * @param {{ leadsOut: (path: string) => Promise<boolean>, cacheEdit: (lines: string) => string | undefined, words: import("./eject.js").CommandWords }} options
 * @returns {Promise<import("./eject.js").PlannedPart[]>}
 */
export async function planMarkers(root, { leadsOut, cacheEdit, words }) {
  const parts = [
    await planMarkerFile(root, GITIGNORE_PATH, "gitignore", {
      leadsOut: () => leadsOut(GITIGNORE_PATH),
      cacheEdit,
      words,
    }),
  ];
  for (const path of await hookScriptPaths(root)) {
    parts.push(
      await planMarkerFile(root, path, "hook-script", { leadsOut: () => leadsOut(path), words }),
    );
  }
  return parts;
}
