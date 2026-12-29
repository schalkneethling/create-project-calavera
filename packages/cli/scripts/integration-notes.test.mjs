// Issue #735: the Composer and the MCP server say where an integration works. The notes come
// from catalog metadata (`appliesAt`, `requiresVitePlus`, `requiresVitePlusOrServeCommand`,
// `standaloneScript`, `existingCodeScript`), so a client that lists or describes an integration reads the Vite+
// requirement, the `test:mutation` script, and the workspace-member scope without the README.
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { aiArtifactCatalog } from "../src/ai/catalog.js";
import { integrationCatalog, platformSentence } from "../src/catalog.js";
import { callMcpTool } from "../src/mcp.js";
import {
  buildRecipe,
  describeIntegrationResponse,
  listIntegrationOptions,
  recipeToolDescriptions,
  recipeToolInputDescriptions,
} from "../src/recipe.js";
import { bundledSkillCopies } from "./bundled-skill-copies.mjs";
import { copyReleaseFixture } from "./vite-plus-fixtures.mjs";

const rootNote = "Applies at the repository root.";
const viteNote = "Needs a project that Vite+ manages.";
const scriptNote = "Adds a test:mutation script, which quality does not run.";
const packageNote =
  "Applies in a single-package project or a workspace member, not at a workspace root.";

test("stryker lists its three conditions as notes, in a fixed order", () => {
  const { notes } = describeIntegrationResponse("stryker");

  assert.deepEqual(notes, [viteNote, scriptNote, packageNote]);
});

test("the stryker description ends with the notes, after the catalog sentence", () => {
  const { description } = describeIntegrationResponse("stryker");

  assert.ok(description.endsWith(` ${[viteNote, scriptNote, packageNote].join(" ")}`));
});

test("github-repository-controls keeps only its repository-root note", () => {
  const { notes, description } = describeIntegrationResponse("github-repository-controls");

  assert.deepEqual(notes, [rootNote]);
  assert.ok(description.endsWith(` ${rootNote}`));
});

test("an integration without placement metadata has no notes", () => {
  const withoutMetadata = integrationCatalog.filter(
    ({ appliesAt, requiresVitePlus, standaloneScript, existingCodeScript }) =>
      !appliesAt && !requiresVitePlus && !standaloneScript && !existingCodeScript,
  );

  assert.ok(withoutMetadata.length > 0);
  for (const { id } of withoutMetadata) {
    const integration = listIntegrationOptions().find((candidate) => candidate.id === id);
    assert.deepEqual(integration?.notes, [], id);
    assert.equal(integration?.description.includes("Applies"), false, id);
  }
});

test("typescript-types-rules says that its script also checks existing files, and explain_recipe repeats it", async () => {
  const note =
    "Adds a lint:types script, which also checks existing files, so it, and quality with it, may fail until their findings are addressed.";
  assert.deepEqual(describeIntegrationResponse("typescript-types-rules").notes, [note]);

  const explained = await callMcpTool("explain_recipe", {
    recipe: buildRecipe("minimal", ["typescript-types-rules"], "npm"),
  });
  const { reason } = explained.integrations.find(({ id }) => id === "typescript-types-rules");
  assert.ok(reason.includes(note), reason);
});

test("list_integrations, describe_integration, and explain_recipe carry the stryker notes", async () => {
  const listed = await callMcpTool("list_integrations", {});
  const described = await callMcpTool("describe_integration", { id: "stryker" });
  const explained = await callMcpTool("explain_recipe", {
    recipe: buildRecipe("minimal", ["stryker"], "npm"),
  });
  const fromList = listed.integrations.find(({ id }) => id === "stryker");
  const reason = explained.integrations.find(({ id }) => id === "stryker").reason;

  for (const text of [fromList.description, described.description, reason]) {
    assert.ok(text.includes(viteNote), text);
    assert.ok(text.includes(scriptNote), text);
    assert.ok(text.includes(packageNote), text);
  }
  assert.deepEqual(fromList.notes, [viteNote, scriptNote, packageNote]);
});

test("the script the note names is the script apply plans", async () => {
  const { standaloneScript } = integrationCatalog.find(({ id }) => id === "stryker");
  await using fixture = await copyReleaseFixture("library");
  await mkdir(join(fixture.root, "tests"));
  await writeFile(join(fixture.root, "tests/index.test.ts"), "export {};\n");

  const originalDirectory = process.cwd();
  process.chdir(fixture.root);
  try {
    const dryRun = await callMcpTool("dry_run_apply", {
      recipe: buildRecipe("minimal", ["stryker"], "pnpm"),
    });
    const manifestChange = dryRun.result.changes.find(
      ({ type, path }) => type === "update" && path === "package.json",
    );

    assert.equal(standaloneScript, "test:mutation");
    assert.ok(manifestChange.scripts.includes(standaloneScript), JSON.stringify(manifestChange));
    assert.ok(scriptNote.includes(standaloneScript));
  } finally {
    process.chdir(originalDirectory);
  }
});

// Issue #1498: the Bombadil integration reaches people and agents through the same notes. The
// platforms note reads the catalog entry's `platforms`, named as the dry run names them.
const bombadil = integrationCatalog.find(({ id }) => id === "bombadil");
// ADR-0037 Decision 2: without Vite+, the recipe records the command that serves the app.
const serveNote =
  "Needs a project that Vite+ manages, or the command that serves the app, recorded in integrationOptions.bombadil.serve.";
const exploreNote = "Adds a test:explore script, which quality does not run.";
const platformNote =
  "Its tool runs only on macOS on Apple silicon, Linux on x64, and Linux on arm64.";

test("bombadil lists its conditions as notes, with the platforms after the script", () => {
  const { notes, description } = describeIntegrationResponse("bombadil");

  assert.deepEqual(notes, [serveNote, exploreNote, platformNote, packageNote]);
  assert.ok(description.includes("Status: experimental."), description);
  assert.ok(description.endsWith(` ${notes.join(" ")}`), description);
});

test("the Composer's bombadil row reads Experimental from the catalog status", () => {
  const integration = listIntegrationOptions().find(({ id }) => id === "bombadil");

  assert.equal(bombadil?.status, "experimental");
  assert.equal(integration?.statusLabel, "Experimental");
});

test("list_integrations tells an agent to show the notes and the experimental status", () => {
  const description = recipeToolDescriptions.list_integrations;

  for (const phrase of ["status and notes", "experimental", "platforms", "serves the app"]) {
    assert.ok(description.includes(phrase), `list_integrations does not mention ${phrase}`);
  }
});

test("the integrationOptions input tells an agent what bombadil records", () => {
  const description = recipeToolInputDescriptions.integrationOptions;

  for (const phrase of ["Bombadil", "serve", "build", "path", "{port}", "confirm"]) {
    assert.ok(description.includes(phrase), `integrationOptions does not mention ${phrase}`);
  }
});

// The drift check (#1498). A surface may name a script only as a catalog entry's
// standaloneScript, and a platform only by a catalog key, such as `linux-x64`, or inside the exact
// sentence `platformSentence` builds from an entry's `platforms`. Any other operating-system or
// architecture word, such as "Windows" or "macOS on Intel", is a platform the catalog does not
// list, so the check fails on it.
const integrationsWithScript = integrationCatalog.filter(
  ({ standaloneScript }) => standaloneScript,
);
const scriptPrefixes = [
  ...new Set(integrationsWithScript.map(({ standaloneScript }) => standaloneScript.split(":")[0])),
];
// Only script names whose prefix a catalog entry already uses (today `test:`) are caught, so a
// surface that names, say, `lint:explore` passes until an entry adds a `lint:` script.
const scriptName = new RegExp(`\\b(?:${scriptPrefixes.join("|")}):[a-z][a-z0-9:-]*\\b`, "g");
// Case-insensitive, and only a letter or a digit continues a word, so `_` and `-` separate words:
// `x86_64` and `Darwin` match, but `armchair` and `intelligence` do not. Longer spellings come
// first, so `x86_64` is reported whole rather than as `x86`.
const platformWord =
  /(?<![a-z0-9])(?:windows|macos|mac|linux|freebsd|openbsd|intel|apple silicon|x86_64|x86|x64|amd64|aarch64|arm64|arm|ia32|win32|darwin|aix|sunos)(?![a-z0-9])/gi;

// Issue #1504: a surface may name a package only as a catalog entry's dependency, or as an AI
// artifact's package. A package is named in one of three ways: as a scoped name, such as
// `@fast-check/vitest`; in an npm package URL; or as an argument to an install or run command that
// opens a code span or a string, such as `vp add -D fast-check` or `npx fc-extra`. A command that
// follows `&&`, `||`, `;`, or `|` in the same span is read as its own command. A bare unscoped name
// in prose, or a command written as prose without backticks or quotes, is not caught, because
// neither can be told apart from ordinary words. Nor is an `exec` command, such as `vp exec` or
// `pnpm exec`, because it runs a binary the project already has rather than naming a package.
const scopedPackage = /(?<![\w@/.-])@[a-z0-9][\w.-]*\/[a-z0-9][\w.-]*/gi;
const packageUrl = /npmjs\.com\/package\/((?:@[\w.-]+\/)?[\w.-]+)/gi;
// Flags that take the next word as their value, so that word is not read as a package.
const valueFlags = new Set(["--filter", "-F", "--dir", "-C", "--workspace"]);
const flagBeforeVerb = `[ \\t]+(?:(?:${[...valueFlags].join("|")})[ \\t]+[^\\s\`"'<]+|-{1,2}[\\w-]+(?:=[^\\s\`"'<]+)?)`;
const installCommand = new RegExp(
  `(?<=[\`"'>]|(?:&&|\\|\\||;|\\|)[ \\t]*)(?:(npx|bunx|vpx)|(?:vp|npm|pnpm|yarn|bun)(?:${flagBeforeVerb})*[ \\t]+(?:(?:global[ \\t]+)?add|install|i|(dlx)))(?![\\w-])([^\`"'<\\n&|;]*)`,
  "gi",
);
const packageShape = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*$/i;

/**
 * The packages an install command's arguments name: flags and their values are skipped, and a
 * version, such as `@^4`, and trailing punctuation are dropped. A run command, such as `npx`,
 * names one package, and the words after it are that package's own arguments.
 *
 * @param {string} argumentText
 * @param {boolean} runsOne
 */
function commandPackages(argumentText, runsOne) {
  const names = [];
  const words = argumentText.trim().split(/[ \t]+/);
  for (let index = 0; index < words.length; index += 1) {
    const word = words[index];
    if (valueFlags.has(word)) index += 1;
    if (word.startsWith("-")) continue;
    const name = word.replace(/[.,;:)]+$/, "").replace(/(?<=.)@[^@/]*$/, "");
    if (!packageShape.test(name)) continue;
    names.push(name);
    if (runsOne) break;
  }
  return names;
}

/**
 * Every package an entry installs: its own `dependencies` and those of any nested option, such
 * as a Stryker test runner.
 *
 * @param {unknown} value
 * @returns {string[]}
 */
function catalogPackages(value) {
  if (Array.isArray(value)) return value.flatMap(catalogPackages);
  if (!value || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, nested]) =>
    key === "dependencies" && Array.isArray(nested)
      ? nested.filter((name) => typeof name === "string")
      : catalogPackages(nested),
  );
}

/**
 * The packages `text` names, as scoped names or as install-command arguments.
 *
 * @param {string} text
 */
function packagesNamed(text) {
  return [
    ...[...text.matchAll(scopedPackage)].map(([name]) => name),
    ...[...text.matchAll(packageUrl)].map(([, name]) => name),
    ...[...text.matchAll(installCommand)].flatMap(([, runner, dlx, names]) =>
      commandPackages(names, Boolean(runner || dlx)),
    ),
  ];
}

// Besides the integrations' packages, a surface may name Calavera's own CLI package and the
// packages of the AI artifact catalog.
const { name: cliPackage } = JSON.parse(
  await readFile(new URL("../package.json", import.meta.url), "utf8"),
);
const artifactPackages = [cliPackage, ...aiArtifactCatalog.map(({ packageName }) => packageName)];

/**
 * The scripts, platforms, and packages `text` names that none of `entries` lists.
 *
 * @param {string} text
 * @param {typeof integrationCatalog} entries
 * @param {string[]} [otherPackages] packages a surface may name besides the entries' own
 */
function namesOutside(text, entries, otherPackages = []) {
  const scripts = new Set(entries.map(({ standaloneScript }) => standaloneScript).filter(Boolean));
  const packages = new Set([...catalogPackages(entries), ...otherPackages]);
  let rest = text;
  for (const { platforms = [] } of entries) {
    if (platforms.length > 0) rest = rest.replaceAll(platformSentence(platforms), "");
    for (const key of platforms) rest = rest.replaceAll(key, "");
  }
  return [
    ...[...text.matchAll(scriptName)].map(([name]) => name).filter((name) => !scripts.has(name)),
    ...[...rest.matchAll(platformWord)].map(([word]) => word),
    ...new Set(packagesNamed(text).filter((name) => !packages.has(name))),
  ];
}

test("the drift check fails on a script or platform the catalog entry does not list", () => {
  assert.deepEqual(namesOutside("Adds a `test:explore` script.", [bombadil]), []);
  assert.deepEqual(namesOutside("Adds a `test:mutation` script.", [bombadil]), ["test:mutation"]);
  assert.deepEqual(namesOutside("Runs on Windows and macOS on Intel.", [bombadil]), [
    "Windows",
    "macOS",
    "Intel",
  ]);
  assert.deepEqual(namesOutside("Runs on `darwin-x64`.", [bombadil]), ["darwin", "x64"]);
  assert.deepEqual(namesOutside("Not x86_64 or Darwin or aarch64 on Apple Silicon.", [bombadil]), [
    "x86_64",
    "Darwin",
    "aarch64",
    "Apple Silicon",
  ]);
  assert.deepEqual(namesOutside(platformNote, [bombadil]), []);
});

const fastCheck = integrationCatalog.find(({ id }) => id === "fast-check");

test("the drift check fails on a package the catalog entry does not list", () => {
  assert.deepEqual(
    namesOutside("Installs `fast-check` with `vp add -D fast-check`.", [fastCheck]),
    [],
  );
  assert.deepEqual(namesOutside("For Vitest, also add `@fast-check/vitest`.", [fastCheck]), [
    "@fast-check/vitest",
  ]);
  assert.deepEqual(namesOutside("Run `pnpm add --save-dev fast-check fc-extra`.", [fastCheck]), [
    "fc-extra",
  ]);
  assert.deepEqual(namesOutside("Run `npm install @antithesishq/bombadil`.", [fastCheck]), [
    "@antithesishq/bombadil",
  ]);
  assert.deepEqual(namesOutside("Run `npm install @antithesishq/bombadil`.", [bombadil]), []);
  // A runner's packages are the entry's packages too.
  assert.deepEqual(
    namesOutside("`@stryker-mutator/tap-runner`", [
      integrationCatalog.find(({ id }) => id === "stryker"),
    ]),
    [],
  );
  // An email address is not a scoped package.
  assert.deepEqual(namesOutside("Write to someone@example.com/inbox.", [fastCheck]), []);
  // A version, a trailing period, and flags with their values are not packages.
  assert.deepEqual(namesOutside("Run `vp add -D fast-check@^4.`", [fastCheck]), []);
  assert.deepEqual(namesOutside("Run `vp add -D --filter web fast-check`.", [fastCheck]), []);
  // A command in prose, outside a code span or a string, is ordinary words.
  assert.deepEqual(namesOutside("Run npm install to fetch dependencies.", [fastCheck]), []);
  // Run commands, flags between packages, flags before the verb, and npm URLs are read too.
  for (const text of [
    "`npx fc-extra --flag value`",
    "`pnpm dlx fc-extra`",
    '"pnpm add fast-check -D fc-extra"',
    "`pnpm --filter web add fc-extra`",
    "`npm install --save-exact=true fc-extra`",
    "`vpx fc-extra`",
    "`yarn global add fc-extra`",
    "`vp add fast-check && vp add fc-extra`",
    "`vp add fc-extra || true`",
    "`vp add fc-extra; echo done`",
    "`vp add fc-extra | tee log`",
  ]) {
    assert.deepEqual(namesOutside(text, [fastCheck]), ["fc-extra"], text);
  }
  assert.deepEqual(namesOutside("https://www.npmjs.com/package/@fast-check/vitest", [fastCheck]), [
    "@fast-check/vitest",
  ]);
  // An AI artifact's package is allowed only where the caller passes it.
  assert.deepEqual(namesOutside("`@schalkneethling/calavera-skill-calavera`", [fastCheck]), [
    "@schalkneethling/calavera-skill-calavera",
  ]);
  assert.deepEqual(
    namesOutside("`@schalkneethling/calavera-skill-calavera`", [fastCheck], artifactPackages),
    [],
  );
});

test("the import stripping keeps a package named in a user-visible string", () => {
  const source = [
    'import { a } from "@x/loaded";',
    '  import "@x/indented";',
    "export * from `@x/reexported`;",
    "const b = await import(`@x/dynamic`);",
    "const text = \"Install it from '@evil/pkg' today\";",
    'import {\n  c,\n  d,\n} from "@x/multiline";',
    "export { e } from '@x/named-reexport';",
    "export const hint = \"Install it from '@evil/exported' today\";",
    "export function note() {\n  return \"Install it from '@evil/returned' today\";\n}",
  ].join("\n");

  assert.deepEqual(namesOutside(stripImports(source), [fastCheck]), [
    "@evil/pkg",
    "@evil/exported",
    "@evil/returned",
  ]);
});

test("each integration's notes name only its own script and platforms", () => {
  for (const integration of listIntegrationOptions()) {
    const text = integration.notes.join(" ");
    assert.deepEqual(namesOutside(text, [integration]), [], integration.id);
    if (integration.standaloneScript) assert.ok(text.includes(integration.standaloneScript));
    if (integration.platforms?.length) {
      assert.ok(text.includes(platformSentence(integration.platforms)), integration.id);
    }
  }
});

test("the MCP tool and input descriptions name no script, platform, or package the catalog does not", () => {
  const descriptions = {
    ...recipeToolDescriptions,
    ...Object.fromEntries(
      Object.entries(recipeToolInputDescriptions).map(([name, text]) => [`input ${name}`, text]),
    ),
  };
  for (const [name, description] of Object.entries(descriptions)) {
    assert.deepEqual(
      namesOutside(String(description), integrationCatalog, artifactPackages),
      [],
      name,
    );
  }
});

/**
 * `source` without its import and re-export specifiers, which name packages the surface's code
 * loads, not packages it offers. Only an `import` statement, or an `export *` or `export {`
 * re-export, that starts a line is stripped. The text before `from` may span lines, as a
 * multi-line import does, but cannot contain a quote or a `;`, so a string that says
 * "from '@x/y'", in an `export const` or anywhere else, is still checked.
 *
 * @param {string} source
 */
function stripImports(source) {
  return source.replaceAll(
    /^[ \t]*(?:import\b|export[ \t]*[*{])[^;"'`]*?\bfrom\s*(["'`])[^"'`]+\1|^[ \t]*import\s*(["'`])[^"'`]+\2|\bimport\s*\(\s*(["'`])[^"'`]+\3\s*\)/gm,
    "",
  );
}

const sourceSurfaces = [
  "../src/mcp.js",
  "../src/tool-schemas.js",
  "../src/agent-guidance.js",
  ...(await readdir(new URL("../../../apps/composer/", import.meta.url)))
    .filter((file) => /\.(?:html|js)$/.test(file))
    .map((file) => `../../../apps/composer/${file}`),
];

for (const path of sourceSurfaces) {
  test(`${path} names no script, platform, or package the catalog does not`, async () => {
    // An import specifier names a package the surface's code loads, not one it offers.
    const text = stripImports(await readFile(new URL(path, import.meta.url), "utf8"));
    assert.deepEqual(namesOutside(text, integrationCatalog, artifactPackages), [], path);
  });
}

for (const { source, url } of bundledSkillCopies) {
  test(`the Calavera skill at ${source} names each integration's script, platforms, and packages from its entry`, async () => {
    const skill = await readFile(url, "utf8");

    assert.deepEqual(namesOutside(skill, integrationCatalog, artifactPackages), [], source);
    for (const line of skill.split("\n")) {
      const named = integrationCatalog.filter(({ id }) => line.includes(`\`${id}\``));
      if (named.length === 0) continue;
      assert.deepEqual(namesOutside(line, named), [], `${source}: ${line}`);
    }
  });

  test(`the Calavera skill at ${source} describes bombadil from its catalog fields`, async () => {
    const skill = await readFile(url, "utf8");
    const guidance = skill.split("\n").filter((line) => line.includes("`bombadil`"));

    assert.equal(guidance.length, 1, `${source} has no single line of guidance for bombadil`);
    for (const fact of [
      `\`${bombadil?.standaloneScript}\``,
      `\`${bombadil?.status}\``,
      "`quality`",
      "`notes`",
    ]) {
      assert.ok(guidance[0].includes(fact), `${source} does not name ${fact} for bombadil`);
    }
    // ADR-0037 Decision 2: the agent proposes the commands, and the person confirms them.
    const commands = skill
      .split("\n")
      .filter((line) => line.includes("integrationOptions.bombadil"));
    assert.equal(commands.length, 1, `${source} has no single line about bombadil's commands`);
    for (const fact of ["`serve`", "`build`", "`path`", "`{port}`", "confirm", "scripts"]) {
      assert.ok(commands[0].includes(fact), `${source} does not name ${fact} for the commands`);
    }
  });
}

// Issue #1504: fast-check reaches the same surfaces through its catalog entry alone. It needs
// Vite+, applies at the package level, adds no script, and lists no test runners, because one
// package serves every runner (ADR-0028 Decision 3).
test("fast-check lists its conditions as notes, with no script, platforms, or runner choice", () => {
  const { notes, description, testRunners } = describeIntegrationResponse("fast-check");

  assert.deepEqual(notes, [viteNote, packageNote]);
  assert.equal(testRunners, undefined);
  assert.ok(description.includes("Status: optional."), description);
  assert.ok(description.endsWith(` ${notes.join(" ")}`), description);
});

test("list_integrations, describe_integration, and explain_recipe carry the fast-check notes", async () => {
  const listed = await callMcpTool("list_integrations", {});
  const described = await callMcpTool("describe_integration", { id: "fast-check" });
  const explained = await callMcpTool("explain_recipe", {
    recipe: buildRecipe("minimal", ["fast-check"], "npm"),
  });
  const fromList = listed.integrations.find(({ id }) => id === "fast-check");
  const reason = explained.integrations.find(({ id }) => id === "fast-check").reason;

  for (const text of [fromList.description, described.description, reason]) {
    assert.ok(text.includes(`${viteNote} ${packageNote}`), text);
  }
  assert.deepEqual(fromList.notes, [viteNote, packageNote]);
  assert.equal(fromList.testRunners, undefined);
  assert.deepEqual(described.dependencies, fastCheck?.dependencies);
});

for (const { source, url } of bundledSkillCopies) {
  test(`the Calavera skill at ${source} describes fast-check from its catalog fields`, async () => {
    const skill = await readFile(url, "utf8");
    const guidance = skill.split("\n").filter((line) => line.includes("`fast-check`"));

    assert.equal(guidance.length, 1, `${source} has no single line of guidance for fast-check`);
    // The skill points at the fields an agent reads, rather than restating them: the notes, and
    // the testRunners list that fast-check does not have, so no runner is asked for.
    assert.equal(fastCheck?.testRunners, undefined);
    for (const fact of ["`notes`", "`testRunners`", "`stryker`"]) {
      assert.ok(guidance[0].includes(fact), `${source} does not name ${fact} for fast-check`);
    }
    for (const dependency of fastCheck?.dependencies ?? []) {
      assert.ok(guidance[0].includes(`\`${dependency}\``), `${source} does not name ${dependency}`);
    }
  });
}
