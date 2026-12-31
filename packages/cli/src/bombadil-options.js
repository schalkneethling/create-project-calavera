// @ts-check
// integrationOptions.bombadil (ADR-0037, Decision 2): the commands that build and serve the app
// Bombadil explores, for a project that does not use vp build and vp preview. The Composer bundles
// this module through recipe.js, so it imports nothing from Node.js.
import { assertPlainObject } from "./utils/assertions.js";

export const BOMBADIL_ID = "bombadil";

/** What the runner replaces with a free port in the serve command. */
export const PORT_PLACEHOLDER = "{port}";

/**
 * A path that starts with a single slash. A second slash, or the backslash that a URL parser reads
 * as one, starts a host name, and the path must never look as if it names another host.
 */
export const APP_PATH_PATTERN = /^\/(?![/\\])/;

/**
 * @typedef {{ build?: string[], serve: string[], path?: string }} BombadilOptions Each command is a
 *   list of the command and its arguments, which the runner starts without a shell.
 */

/** The example every message about these options shows. */
export const BOMBADIL_OPTIONS_EXAMPLE = Object.freeze({
  build: ["next", "build"],
  serve: ["next", "start", "--hostname", "127.0.0.1", "--port", PORT_PLACEHOLDER],
});

/** @param {string[]} command */
const listed = (command) => `[${command.map((argument) => JSON.stringify(argument)).join(", ")}]`;

/**
 * @param {"build" | "serve"} field
 * @param {unknown} command
 * @returns {string[]}
 */
function commandList(field, command) {
  if (
    !Array.isArray(command) ||
    command.length === 0 ||
    command.some((argument) => typeof argument !== "string" || argument.length === 0)
  ) {
    throw new Error(
      `integrationOptions.${BOMBADIL_ID}.${field} must be a list of one command and its arguments, and each must be a non-empty string, such as ${listed(BOMBADIL_OPTIONS_EXAMPLE[field])}.`,
    );
  }
  return command;
}

/**
 * Validates `integrationOptions.bombadil` and returns the value the recipe records.
 *
 * @param {unknown} value
 * @returns {BombadilOptions}
 */
export function normalizeBombadilOptions(value) {
  const name = `integrationOptions.${BOMBADIL_ID}`;
  assertPlainObject(name, value);
  const unknownFields = Object.keys(value).filter(
    (field) => !["build", "serve", "path"].includes(field),
  );
  if (unknownFields.length > 0) {
    throw new Error(`Unknown ${name} fields: ${unknownFields.join(", ")}.`);
  }

  const example = listed(BOMBADIL_OPTIONS_EXAMPLE.serve);
  if (value.serve === undefined) {
    throw new Error(
      `${name}.serve is required, because test:explore needs the command that serves the app. Record the command and its arguments as a list, such as ${example}.`,
    );
  }
  const serve = commandList("serve", value.serve);
  if (!serve.some((argument) => argument.includes(PORT_PLACEHOLDER))) {
    throw new Error(
      `${name}.serve must contain ${PORT_PLACEHOLDER}, which test:explore replaces with a free port, such as ${example}.`,
    );
  }
  const build = value.build === undefined ? undefined : commandList("build", value.build);
  const { path } = value;
  if (path !== undefined && (typeof path !== "string" || !APP_PATH_PATTERN.test(path))) {
    throw new Error(
      `${name}.path is ${JSON.stringify(path)}, but it must be a string that starts with a single /, such as "/docs/", because it is added to the address of the local server.`,
    );
  }

  return { ...(build ? { build } : {}), serve, ...(path === undefined ? {} : { path }) };
}

/**
 * The commands the recipe records for Bombadil, or undefined when it records none, so the runner
 * uses vp build and vp preview.
 *
 * @param {Record<string, unknown>} [integrationOptions] Options that recipe validation accepted.
 * @returns {BombadilOptions | undefined}
 */
export function recordedBombadilCommands(integrationOptions) {
  return /** @type {BombadilOptions | undefined} */ (integrationOptions?.[BOMBADIL_ID]);
}
