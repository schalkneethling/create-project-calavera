// Issue #1660, ADR-0037 Decisions 2 and 4: integrationOptions.bombadil records how to build and
// serve an app that Vite+ does not manage. These tests cover the validation, that the published
// JSON Schema refuses the same values, and the runner Calavera renders from the commands: the file
// must hold them unchanged and must already have the shape Oxfmt gives it, because vp check reads it
// in a Vite+ project. explore-ui-runner.test.mjs runs the rendered file.
import assert from "node:assert/strict";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

import Ajv2020 from "ajv/dist/2020.js";
import fc from "fast-check";
import { format } from "oxfmt";

import { integrationCatalog } from "../src/catalog.js";
import { plannedManagedFiles } from "../src/managed-file-plans.js";
import { buildRecipe } from "../src/recipe.js";

const bombadil = integrationCatalog.filter(({ id }) => id === "bombadil");
const serve = ["next", "start", "--hostname", "127.0.0.1", "--port", "{port}"];
const template = await readFile(
  new URL("../src/templates/explore-ui.mjs", import.meta.url),
  "utf8",
);

const schema = JSON.parse(
  await readFile(
    new URL("../../../apps/composer/public/calavera.config.schema.json", import.meta.url),
    "utf8",
  ),
);
const validate = new Ajv2020({ allErrors: true, validateFormats: false }).compile(schema);

/** @param {unknown} options */
const build = (options) => buildRecipe("minimal", ["bombadil"], "npm", [], { bombadil: options });

/** @param {unknown} [options] */
function runnerFor(options) {
  const [plan, ...others] = plannedManagedFiles(
    /** @type {any} */ (bombadil),
    options ? { bombadil: options } : {},
  );
  assert.deepEqual(others, []);
  assert.equal(plan?.path, "scripts/explore-ui.mjs");
  return plan.contents;
}

test("integrationOptions.bombadil records build, serve, and path as the person wrote them", () => {
  for (const options of [
    { serve },
    { build: ["next", "build"], serve },
    { build: ["next", "build"], serve, path: "/docs/" },
    { serve: ["env", "PORT={port}", "node", "server.js"], path: "/" },
  ]) {
    const recipe = build(options);
    assert.deepEqual(recipe.integrationOptions, { bombadil: options });
    assert.equal(validate(recipe), true, JSON.stringify(validate.errors));
  }
  assert.equal(buildRecipe("minimal", ["bombadil"], "npm").integrationOptions, undefined);
});

const example = '["next", "start", "--hostname", "127.0.0.1", "--port", "{port}"]';
const serveMissing = `integrationOptions.bombadil.serve is required, because test:explore needs the command that serves the app. Record the command and its arguments as a list, such as ${example}.`;
/** @param {string} field */
const notACommand = (field) =>
  `integrationOptions.bombadil.${field} must be a list of one command and its arguments, and each must be a non-empty string, such as ${field === "serve" ? example : '["next", "build"]'}.`;
const noPort = `integrationOptions.bombadil.serve must contain {port}, which test:explore replaces with a free port, such as ${example}.`;
/** @param {unknown} path */
const badPath = (path) =>
  `integrationOptions.bombadil.path is ${JSON.stringify(path)}, but it must be a string that starts with a single /, such as "/docs/", because it is added to the address of the local server.`;

test("validation and the published schema refuse the same bombadil options", () => {
  const refused = [
    { options: {}, message: serveMissing },
    { options: { build: ["next", "build"] }, message: serveMissing },
    { options: { path: "/" }, message: serveMissing },
    { options: { serve: [] }, message: notACommand("serve") },
    { options: { serve: "next start --port {port}" }, message: notACommand("serve") },
    { options: { serve: null }, message: notACommand("serve") },
    { options: { serve: ["next", 3000, "{port}"] }, message: notACommand("serve") },
    { options: { serve: ["", "{port}"] }, message: notACommand("serve") },
    { options: { serve: ["next", "start"] }, message: noPort },
    { options: { serve: ["next", "start", "--port", "{PORT}"] }, message: noPort },
    { options: { serve, build: [] }, message: notACommand("build") },
    { options: { serve, build: "next build" }, message: notACommand("build") },
    { options: { serve, build: null }, message: notACommand("build") },
    { options: { serve, build: ["next", true] }, message: notACommand("build") },
    ...["docs", "", "//example.com", "/\\example.com", "http://example.com/", 5, null].map(
      (path) => ({ options: { serve, path }, message: badPath(path) }),
    ),
    {
      options: { serve, port: 3000 },
      message: "Unknown integrationOptions.bombadil fields: port.",
    },
    {
      options: { serve, port: 3000, url: "/" },
      message: "Unknown integrationOptions.bombadil fields: port, url.",
    },
  ];
  for (const { options, message } of refused) {
    assert.throws(() => build(options), { message }, JSON.stringify(options));
    const recipe = {
      ...buildRecipe("minimal", ["bombadil"], "npm"),
      integrationOptions: { bombadil: options },
    };
    assert.equal(validate(recipe), false, `the schema accepts ${JSON.stringify(options)}`);
  }
  assert.throws(() => build("next start"), {
    message: "integrationOptions.bombadil must be an object.",
  });
});

test("bombadil options need the bombadil integration, in the recipe and the published schema", () => {
  assert.throws(
    () => buildRecipe("minimal", ["editorconfig"], "npm", [], { bombadil: { serve } }),
    { message: "integrationOptions.bombadil requires the bombadil integration." },
  );
  assert.equal(
    validate({
      ...buildRecipe("minimal", ["editorconfig"], "npm"),
      integrationOptions: { bombadil: { serve } },
    }),
    false,
  );
});

test("without recorded commands, the runner is the template, unchanged", () => {
  assert.equal(runnerFor(), template);
});

/**
 * Imports a rendered runner, which runs nothing on import, and returns the commands it holds.
 *
 * @param {string} contents
 */
async function commandsIn(contents) {
  await using directory = await mkdtempDisposable(join(tmpdir(), "calavera-bombadil-runner-"));
  const path = join(directory.path, "explore-ui.mjs");
  await writeFile(path, contents);
  const { RECORDED_COMMANDS } = await import(pathToFileURL(path).href);
  return RECORDED_COMMANDS;
}

test("the runner holds the recorded commands, and a missing path is /", async () => {
  assert.equal(await commandsIn(runnerFor()), null);
  assert.deepEqual(await commandsIn(runnerFor({ serve })), { serve, path: "/" });
  assert.deepEqual(
    await commandsIn(runnerFor({ build: ["next", "build"], serve, path: "/docs/" })),
    { build: ["next", "build"], serve, path: "/docs/" },
  );
});

test("quotes inside an argument and a path past the print width keep the shape Oxfmt gives them", async () => {
  // The property test below reaches these cases only by chance.
  for (const [argument, literal] of [
    [`say "hi"`, `'say "hi"'`],
    [`it's "so"`, `'it\\'s "so"'`],
    ["it's", `"it's"`],
  ]) {
    const contents = runnerFor({ serve: [argument, "{port}"] });
    assert.ok(contents.includes(`    ${literal},\n`), literal);
    assert.equal((await commandsIn(contents)).serve[0], argument);
    assert.equal((await format("explore-ui.mjs", contents, { printWidth: 100 })).code, contents);
  }
  const path = `/${"p".repeat(200)}`;
  const contents = runnerFor({ serve, path });
  assert.ok(contents.includes(`  path: "${path}",\n`));
  assert.equal((await format("explore-ui.mjs", contents, { printWidth: 100 })).code, contents);
});

test("any recorded command reaches the runner unchanged, in the shape Oxfmt gives the file", async () => {
  // Quotes, backslashes, `$&` (a replacement pattern), line breaks, and template syntax are what
  // could break a string that is rendered into source text.
  const text = fc.oneof(
    fc.string({ minLength: 1 }),
    fc
      .array(
        fc.constantFrom('"', "'", "\\", "`", "${x}", "$&", "$'", "\n", "\u2028", "*/", "é", "a "),
        {
          minLength: 1,
          maxLength: 60,
        },
      )
      .map((parts) => parts.join("")),
  );
  const command = fc.array(text, { minLength: 1, maxLength: 6 });
  await fc.assert(
    fc.asyncProperty(
      command,
      fc.option(command, { nil: undefined }),
      fc.option(
        text.map((suffix) => `/p${suffix}`),
        { nil: undefined },
      ),
      async (serveArguments, buildCommand, path) => {
        const options = {
          ...(buildCommand ? { build: buildCommand } : {}),
          serve: [...serveArguments, "{port}"],
          ...(path ? { path } : {}),
        };
        build(options);
        const contents = runnerFor(options);
        assert.deepEqual(await commandsIn(contents), { path: "/", ...options });
        const formatted = await format("explore-ui.mjs", contents, { printWidth: 100 });
        assert.deepEqual(formatted.errors, []);
        assert.equal(formatted.code, contents);
      },
    ),
    { numRuns: 60 },
  );
});
