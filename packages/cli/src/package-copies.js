// @ts-check
import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";

import { FormatterFailure } from "./utils/formatter-failure.js";
import { collectFiles } from "./utils/hash.js";
import { CHANGED_CONTENT, formatJSONText, PRINTS_NOTHING } from "./utils/json-rewrite.js";

// ADR-0029: in a project Vite+ manages, Calavera writes each file of an artifact package copy under
// `.calavera/packages/<id>/<version>/` as `vp fmt --stdin-filepath=<that path>` prints it, so the
// project's `vp check` passes on it and the staged hook (`vp check --fix`) leaves it as it is.
// `vp fmt` runs the project's vite.config.ts, and anything that file prints arrives in the same
// output as the formatted text. So Calavera formats a file type only when it can check, for that
// type, that the output holds the formatted file and nothing else (Decision 1). Every other file
// keeps the tarball's bytes.

/**
 * @typedef {import("./utils/project-formatter.js").ProjectFormatter} ProjectFormatter
 *
 * @typedef {object} CommentSyntax How a type's output is checked: Calavera sends the text between
 *   a start comment and an end comment, each with a random part, and keeps what the formatter
 *   prints between them.
 * @property {(text: string) => string} comment A comment in the type's syntax, on a line of its own.
 * @property {(text: string) => boolean} keepsFirstLine Whether nothing may come before the
 *   text's first line, which the formatter keeps as it is, such as a shebang or the `---` that
 *   opens Markdown front matter. The first line then shows where the text starts.
 * @property {boolean} [blankAfterStart] Whether a blank line follows the start comment, so it
 *   stays a block of its own, as Markdown needs.
 */

/** @type {CommentSyntax} */
const blockComment = {
  comment: (text) => `/* ${text} */`,
  // A shebang must be the first line of a script.
  keepsFirstLine: (text) => text.startsWith("#!"),
};

/** @type {Readonly<Record<string, CommentSyntax | "json">>} */
const CHECKED_TYPES = Object.freeze({
  ".json": "json",
  ".md": {
    comment: (text) => `<!-- ${text} -->`,
    // A comment before front matter would turn the front matter into a thematic break and text.
    keepsFirstLine: (text) => /^---\r?\n/.test(text),
    blankAfterStart: true,
  },
  ".markdown": {
    comment: (text) => `<!-- ${text} -->`,
    keepsFirstLine: (text) => /^---\r?\n/.test(text),
    blankAfterStart: true,
  },
  ".yaml": { comment: (text) => `# ${text}`, keepsFirstLine: () => false },
  ".yml": { comment: (text) => `# ${text}`, keepsFirstLine: () => false },
  ".js": blockComment,
  ".mjs": blockComment,
  ".cjs": blockComment,
  ".jsx": blockComment,
  ".ts": blockComment,
  ".mts": blockComment,
  ".cts": blockComment,
  ".tsx": blockComment,
  ".css": blockComment,
  ".scss": blockComment,
  ".less": blockComment,
});

/**
 * The extensions of the other types Oxfmt formats, as `vp fmt --stdin-filepath` in vite-plus 1.8.0
 * accepts them, for which Calavera has no output check. A copy keeps such a file byte-exact, and
 * `vp check` may report it.
 */
const UNCHECKED_TYPES = new Set([
  ".jsonc",
  ".json5",
  ".mdx",
  ".html",
  ".vue",
  ".svelte",
  ".astro",
  ".toml",
  ".graphql",
  ".gql",
  ".hbs",
  ".handlebars",
]);

/**
 * Whether Calavera formats the file at `path`: `checked` for a type whose formatter output it can
 * check, `unchecked` for another type Oxfmt formats, and `skipped` for a file Oxfmt does not
 * visit, such as `LICENSE` or a shell script.
 *
 * @param {string} path
 * @returns {"checked" | "unchecked" | "skipped"}
 */
export function copyFileKind(path) {
  const extension = extname(path).toLowerCase();
  if (Object.hasOwn(CHECKED_TYPES, extension)) return "checked";
  return UNCHECKED_TYPES.has(extension) ? "unchecked" : "skipped";
}

/**
 * Returns `text` as `formatter` formats the file at `path`, after checking that the output holds
 * the formatted text and nothing that vite.config.ts printed. An empty file and a type without a
 * check keep their text.
 *
 * @param {string} path The file's path relative to the project root, which picks the language and
 *   the settings.
 * @param {string} text
 * @param {ProjectFormatter} formatter
 * @returns {Promise<string>}
 * @throws {FormatterFailure} When the output holds something else or lost what Calavera sent.
 */
export async function formatCopyFile(path, text, formatter) {
  const syntax = CHECKED_TYPES[extname(path).toLowerCase()];
  // Text that is only white space has nothing for the bracket check to keep, so it stays as it is.
  if (syntax === undefined || text.trim() === "") return text;
  if (syntax === "json") return formatJSONText(text, path, formatter);

  // Output that vite.config.ts prints can arrive on either side of the formatted text: a line it
  // prints when it loads comes before, and a line from a timer or an exit handler after (#1272).
  // The start comment, or a first line the formatter keeps, shows where the text starts, and the
  // end comment, after a blank line, where it ends. The random part means that neither the text
  // nor anything printed holds a comment by chance.
  const id = randomUUID();
  const startMarker = syntax.comment(`start of the text Calavera sent ${id}`);
  const endMarker = syntax.comment(`end of the text Calavera sent ${id}`);
  const keepsFirstLine = syntax.keepsFirstLine(text);
  const head = keepsFirstLine ? "" : `${startMarker}\n${syntax.blankAfterStart ? "\n" : ""}`;
  const formatted = await formatter.format(
    path,
    `${head}${text}${text.endsWith("\n") ? "\n" : "\n\n"}${endMarker}\n`,
  );

  // #1157: no error quotes a line, because any one can hold the file's text or whatever
  // vite.config.ts printed.
  const printed = (/** @type {string} */ where) =>
    new FormatterFailure(
      "printed-output",
      `${formatter.description} returned text for ${path} that does not ${where}, so something came with the formatted text, such as output that vite.config.ts printed. ${PRINTS_NOTHING}`,
    );
  const changed = () =>
    new FormatterFailure(
      "changed-content",
      `${formatter.description} returned text for ${path} that does not end the way the text Calavera sent ends, so it lost or changed the end of what Calavera sent. ${CHANGED_CONTENT}`,
    );

  let body = formatted;
  // Only a line's text is compared, because a project whose .editorconfig sets end_of_line = crlf
  // gets each line back followed by "\r\n".
  const firstLine = /** @type {string} */ (formatted.split(/\r?\n/, 1)[0]);
  if (keepsFirstLine) {
    if (firstLine !== text.split(/\r?\n/, 1)[0]) {
      throw printed("start with the first line Calavera sent");
    }
  } else {
    if (firstLine !== startMarker) throw printed("start with the comment Calavera sent first");
    const lineEnd = /^\r?\n/.exec(formatted.slice(firstLine.length))?.[0] ?? "";
    body = formatted.slice(firstLine.length + lineEnd.length);
    if (syntax.blankAfterStart) {
      const blank = /^\r?\n/.exec(body)?.[0];
      if (blank === undefined) throw changed();
      body = body.slice(blank.length);
    }
  }

  const end = body.lastIndexOf(endMarker);
  // A line end, "\n" or "\r\n", may follow the end comment, and nothing else. None follows it when
  // the project's settings turn off the final newline.
  const finalLineEnd = end === -1 ? "" : body.slice(end + endMarker.length);
  if (end !== -1 && !/^(\r?\n)?$/.test(finalLineEnd)) {
    throw printed("end with the formatted text");
  }
  // The blank line before the end comment shows that the comment stayed on a line of its own. The
  // text Calavera writes ends where that blank line starts, followed by the formatter's own final
  // line end, the one after the comment, so it ends the way vp fmt --check expects.
  const beforeMarker = end === -1 ? body : body.slice(0, end);
  if (end === -1 || !/\r?\n\r?\n$/.test(beforeMarker)) throw changed();
  return `${beforeMarker.replace(/\r?\n\r?\n$/, "")}${finalLineEnd}`;
}

/**
 * The files of the copy at `root`, as paths relative to it with "/" separators, sorted.
 *
 * @param {string} root
 */
async function copyFiles(root) {
  return (await collectFiles(root)).map((file) => relative(root, file).split(sep).join("/")).sort();
}

/**
 * Formats the package copy staged at `root`, in place, as the copy at `target` in the project:
 * each file, or each of `only`, whose type Calavera can check goes through
 * `formatter.format` and its check. Nothing happens unless the formatter formats copies.
 *
 * @param {string} root The staged copy, anywhere on disk.
 * @param {string} target The copy's path relative to the project root, such as
 *   `.calavera/packages/<id>/<version>`, which decides the settings each file is formatted with.
 * @param {ProjectFormatter} formatter
 * @param {{ only?: string[] }} [options] `only` limits the run to these files, relative to `root`.
 * @returns {Promise<{ changed: boolean, unchecked: string[] }>} Whether a file changed, and each
 *   file, relative to the project root, that Oxfmt formats but Calavera keeps byte-exact.
 */
export async function formatPackageCopy(root, target, formatter, { only } = {}) {
  if (formatter.copies === undefined) return { changed: false, unchecked: [] };
  let changed = false;
  /** @type {string[]} */
  const unchecked = [];
  const files = only ?? (await copyFiles(root));
  for (const file of files) {
    const projectPath = `${target}/${file}`;
    const kind = copyFileKind(file);
    if (kind === "unchecked") unchecked.push(projectPath);
    if (kind !== "checked") continue;
    const text = await readFile(join(root, file), "utf8");
    const formatted = await formatCopyFile(projectPath, text, formatter);
    if (formatted !== text) {
      await writeFile(join(root, file), formatted);
      changed = true;
    }
  }
  return { changed, unchecked };
}

/**
 * The files of the copy at `root`, relative to the project root through `target`, that the
 * formatter can check, for `outOfShape`.
 *
 * @param {string} root
 * @param {string} target
 */
export async function checkedCopyFiles(root, target) {
  return (await copyFiles(root))
    .filter((file) => copyFileKind(file) === "checked")
    .map((file) => `${target}/${file}`);
}

/**
 * The files of the copy at `root`, relative to the project root through `target`, that Oxfmt
 * formats but Calavera keeps byte-exact, so `vp check` may report them.
 *
 * @param {string} root
 * @param {string} target
 */
export async function uncheckedCopyFiles(root, target) {
  return (await copyFiles(root))
    .filter((file) => copyFileKind(file) === "unchecked")
    .map((file) => `${target}/${file}`);
}

/**
 * The hash of a whole package copy: every file name, with "/" separators, and every file's bytes,
 * `package.json` and `calavera-artifact.json` included, not only the payload (ADR-0029, Decision 6).
 *
 * @param {string} root
 * @returns {Promise<string>}
 */
export async function packageCopyHash(root) {
  const hash = createHash("sha256");
  for (const file of await copyFiles(root)) {
    hash
      .update(file)
      .update("\0")
      .update(await readFile(join(root, file)))
      .update("\0");
  }
  return `sha256-${hash.digest("base64")}`;
}
