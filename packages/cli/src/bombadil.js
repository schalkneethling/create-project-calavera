// @ts-check
// The bombadil integration (ADR-0027, ADR-0037): the findings that tell the person, before apply,
// where Bombadil runs, which commands it runs, and whether the project has a page to explore, and
// the runner that holds the commands the recipe records.
import { stat } from "node:fs/promises";
import { join } from "node:path";

import {
  BOMBADIL_OPTIONS_EXAMPLE,
  PORT_PLACEHOLDER,
  recordedBombadilCommands,
} from "./bombadil-options.js";
import { platformSentence } from "./catalog.js";
import { EXPLORE_UI_RUNNER_PATH } from "./project-inspection.js";

/** @typedef {import("./bombadil-options.js").BombadilOptions} BombadilOptions */

/** @param {string} path */
async function isFile(path) {
  try {
    return (await stat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The stop for a project where the runner has nothing to serve the app with: Vite+ does not manage
 * it, and the recipe records no serve command (ADR-0037, Decision 2).
 *
 * @param {string} id
 * @returns {import("./index.js").ProjectInspectionFinding}
 */
export function serveCommandRequiredFinding(id) {
  return {
    severity: "error",
    kind: "serve-command-required",
    message: `${id} needs the command that serves this project's app, because Vite+ does not manage this project and the recipe records no command. The dry run and apply stop before writing anything. Record the command as serve in the recipe's integrationOptions, and build when the app needs one, for example "integrationOptions": ${JSON.stringify({ [id]: BOMBADIL_OPTIONS_EXAMPLE })}, where ${PORT_PLACEHOLDER} becomes a free port. Then apply again, or remove ${id} from this recipe.`,
  };
}

/**
 * The dry-run findings for the bombadil integration. An info finding names the platforms the
 * catalog entry lists and the Chrome requirement; it does not stop, because a recipe applied on
 * another platform can still run on a Linux CI machine or a colleague's Mac (ADR-0027, Decision
 * 5). When the recipe records commands, an info finding shows them, because apply writes a script
 * that runs them (ADR-0037, Decision 4). Otherwise the runner uses vp, and a warning says when the
 * project has no `index.html` at its root; it does not stop either, because a Vite config can name
 * another entry (ADR-0027, Decision 2).
 *
 * @param {{ id: string, platforms?: string[], standaloneScript?: string }} integration
 * @param {Record<string, unknown> | undefined} integrationOptions
 * @param {string} directory
 * @returns {Promise<import("./index.js").ProjectInspectionFinding[]>}
 */
export async function bombadilFindings(
  { id, platforms = [], standaloneScript },
  integrationOptions,
  directory,
) {
  /** @type {import("./index.js").ProjectInspectionFinding[]} */
  const findings = [
    {
      severity: "info",
      kind: "supported-platforms",
      message: `${id} runs on ${platformSentence(platforms)}, and drives the Chrome installed on the machine. Apply writes it on any platform, but on another platform ${standaloneScript} stops with "bombadil: unsupported platform".`,
    },
  ];
  const commands = recordedBombadilCommands(integrationOptions);
  if (commands) {
    const { build, serve, path = "/" } = commands;
    findings.push({
      severity: "info",
      kind: "recorded-commands",
      message: `${standaloneScript} will run what integrationOptions.${id} records, without a shell: ${build ? `build ${JSON.stringify(build)}, then ` : ""}serve ${JSON.stringify(serve)}, where ${PORT_PLACEHOLDER} becomes a free port. ${id} then explores the path ${JSON.stringify(path)}. Apply writes this to ${EXPLORE_UI_RUNNER_PATH} and runs none of it.`,
    });
  } else if (!(await isFile(join(directory, "index.html")))) {
    findings.push({
      severity: "warning",
      kind: "no-index-html",
      message: `This project has no index.html at its root, so ${id} may have no page to explore: ${standaloneScript} builds the project with vp build and serves the build with vp preview. A project whose Vite config names another entry can ignore this warning.`,
    });
  }
  return findings;
}

/** The line of the runner's template that the recorded commands replace. */
const NO_RECORDED_COMMANDS = "export const RECORDED_COMMANDS = null;\n";

/** Oxfmt's default print width, past which it moves a long string to its own line. */
const PRINT_WIDTH = 100;

/**
 * A JavaScript string literal in the quotes Oxfmt picks: double, unless single quotes need fewer
 * escapes.
 *
 * @param {string} text
 */
function stringLiteral(text) {
  const doubles = text.split('"').length;
  const singles = text.split("'").length;
  const literal = JSON.stringify(text);
  if (doubles <= singles) return literal;
  const content = literal
    .slice(1, -1)
    .replaceAll(/\\.|'/g, (part) => (part === '\\"' ? '"' : part === "'" ? "\\'" : part));
  return `'${content}'`;
}

/**
 * The runner with the commands the recipe records, or the template unchanged when it records none.
 * Apply does not format a .mjs file, so the text already has the shape Oxfmt gives it, and vp check
 * accepts it in a Vite+ project. The comment in each list keeps one argument per line at any width.
 *
 * @param {string} template
 * @param {BombadilOptions | undefined} commands
 */
export function renderExploreUiRunner(template, commands) {
  if (!commands) return template;
  if (!template.includes(NO_RECORDED_COMMANDS)) {
    throw new Error(
      "The Bombadil runner template has no line for the recorded commands, so Calavera cannot write them.",
    );
  }

  /** @param {"build" | "serve"} field @param {string[]} command */
  const list = (field, command) => [
    `  ${field}: [`,
    `    // integrationOptions.bombadil.${field}`,
    ...command.map((argument) => `    ${stringLiteral(argument)},`),
    "  ],",
  ];
  const path = stringLiteral(commands.path ?? "/");
  const pathLine = `  path: ${path},`;
  const rendered = [
    "export const RECORDED_COMMANDS = {",
    ...(commands.build ? list("build", commands.build) : []),
    ...list("serve", commands.serve),
    ...(pathLine.length > PRINT_WIDTH ? ["  path:", `    ${path},`] : [pathLine]),
    "};",
    "",
  ].join("\n");
  // A function, because a replacement string would expand patterns such as $& in an argument.
  return template.replace(NO_RECORDED_COMMANDS, () => rendered);
}
