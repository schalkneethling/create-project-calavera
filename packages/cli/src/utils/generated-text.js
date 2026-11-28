// @ts-check
import { randomUUID } from "node:crypto";

import { CHANGED_CONTENT, PRINTS_NOTHING, writeJSON } from "./json-rewrite.js";
import { FormatterFailure } from "./formatter-failure.js";

// The JSON and Markdown files Calavera generates pass through the project's formatter before the
// dry run, so a Vite+ project's `vp check` accepts them as written (#669). Nothing formats them
// after they are written: the comparison that decides whether a managed file is unchanged reads
// the bytes Calavera wrote.

/**
 * @typedef {import("./project-formatter.js").ProjectFormatter} ProjectFormatter
 */

/** @type {ProjectFormatter} */
const unformatted = {
  description: "no formatter, because Calavera formats only generated files named .json or .md",
  format: async (_path, text) => text,
};

/**
 * Returns the formatter `formatGeneratedText` formats the JSON file at `path` with: the project's
 * for a name that ends in .json, and none for any other name, such as a recipe passed as
 * `--config recipe`. A check that asks how the file would be written, such as
 * `rewriteLossProblem`, uses this so it judges the text that is written (#1078).
 *
 * @param {string} path The file path relative to the project root.
 * @param {() => Promise<ProjectFormatter>} loadFormatter Called only for a .json name.
 * @returns {Promise<ProjectFormatter>}
 */
export async function generatedJSONFormatter(path, loadFormatter) {
  return isFormattedJSON(path) ? loadFormatter() : unformatted;
}

/** @param {string} path */
function isFormattedJSON(path) {
  return path.endsWith(".json");
}

/**
 * Returns the text Calavera writes for a file it generates. A JSON or Markdown file is formatted
 * by the project's formatter; any other file, such as `.editorconfig`, keeps `text`. Nothing is
 * written, so the dry run can show exactly this text.
 *
 * @param {string} path The file path relative to the project root, which picks the language.
 * @param {string} text The generated text. JSON must parse.
 * @param {() => Promise<ProjectFormatter>} loadFormatter Called only for JSON or Markdown, so a
 *   recipe that generates neither never loads the formatter.
 * @returns {Promise<string>}
 * @throws When the formatted text does not hold what Calavera generated.
 */
export async function formatGeneratedText(path, text, loadFormatter) {
  if (isFormattedJSON(path)) {
    return writeJSON(JSON.parse(text), path, await loadFormatter());
  }

  if (path.endsWith(".md")) {
    const formatter = await loadFormatter();
    // Output that vite.config.ts prints can arrive on either side of the formatted text: a line it
    // prints when it loads comes before, and a line it prints from a timer or an exit handler
    // comes after (#1272). The text's first line shows where it starts. Nothing in the text shows
    // where it ends, so Calavera sends an end marker after a blank line, as a block of its own: an
    // HTML comment, which the formatter keeps as it is and which leaves the blocks before it as
    // they would be without it. The random part means that neither the text nor anything printed
    // holds the marker by chance. The text ends with whatever the formatter puts after the
    // marker, so text without a final line end gets one, unless the project turns it off.
    const endMarker = `<!-- end of the text Calavera sent ${randomUUID()} -->`;
    const formatted = await formatter.format(
      path,
      `${text}${text.endsWith("\n") ? "\n" : "\n\n"}${endMarker}\n`,
    );
    // Every Markdown file Calavera generates starts with a line the formatter keeps as it is, a
    // heading or an HTML comment, so formatted text that starts differently holds something else.
    // Only the line's text is compared, because a project whose .editorconfig sets
    // end_of_line = crlf gets that line back followed by "\r\n", not "\n".
    const firstLine = text.split("\n", 1)[0] ?? "";
    const formattedFirstLine = formatted.split(/\r?\n/, 1)[0];
    // #1157: no error quotes a line, because any one can hold the file's text or whatever
    // vite.config.ts printed.
    if (formattedFirstLine !== firstLine) {
      throw new FormatterFailure(
        "printed-output",
        `${formatter.description} returned text for ${path} that does not start with the first line Calavera sent, so something came before the formatted text, such as output that vite.config.ts printed. ${PRINTS_NOTHING}`,
      );
    }
    if (formattedFirstLine.length === formatted.length) {
      throw new FormatterFailure(
        "changed-content",
        `${formatter.description} returned text for ${path} that ends after the first line, so it lost the rest of what Calavera sent. ${CHANGED_CONTENT}`,
      );
    }
    const end = formatted.lastIndexOf(endMarker);
    // A line end, "\n" or "\r\n", may follow the marker, and nothing else. No line end follows it
    // when the project's Oxfmt settings turn off the final newline.
    const finalLineEnd = formatted.slice(end + endMarker.length);
    if (end !== -1 && !/^(\r?\n)?$/.test(finalLineEnd)) {
      throw new FormatterFailure(
        "printed-output",
        `${formatter.description} returned text for ${path} that does not end with the formatted text, so something came after it, such as output that vite.config.ts printed. ${PRINTS_NOTHING}`,
      );
    }
    // The blank line before the marker shows that the marker stayed a block of its own. The text
    // Calavera writes ends where that blank line starts, followed by the formatter's own final
    // line end, the one after the marker, so it ends the way vp fmt --check expects.
    const beforeMarker = formatted.slice(0, end);
    if (end === -1 || !/\r?\n\r?\n$/.test(beforeMarker)) {
      throw new FormatterFailure(
        "changed-content",
        `${formatter.description} returned text for ${path} that does not end the way the text Calavera sent ends, so it lost or changed the end of what Calavera sent. ${CHANGED_CONTENT}`,
      );
    }
    return `${beforeMarker.replace(/\r?\n\r?\n$/, "")}${finalLineEnd}`;
  }

  return text;
}
