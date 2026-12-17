// Issue #735: the Composer and the MCP server say where an integration works. The notes come
// from catalog metadata (`appliesAt`, `requiresVitePlus`, `standaloneScript`), so a client that
// lists or describes an integration reads the Vite+ requirement, the `test:mutation` script, and
// the workspace-member scope without reading the README.
import assert from "node:assert/strict";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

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
    ({ appliesAt, requiresVitePlus, standaloneScript }) =>
      !appliesAt && !requiresVitePlus && !standaloneScript,
  );

  assert.ok(withoutMetadata.length > 0);
  for (const { id } of withoutMetadata) {
    const integration = listIntegrationOptions().find((candidate) => candidate.id === id);
    assert.deepEqual(integration?.notes, [], id);
    assert.equal(integration?.description.includes("Applies"), false, id);
  }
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
const exploreNote = "Adds a test:explore script, which quality does not run.";
const platformNote =
  "Its tool runs only on macOS on Apple silicon, Linux on x64, and Linux on arm64.";

test("bombadil lists its conditions as notes, with the platforms after the script", () => {
  const { notes, description } = describeIntegrationResponse("bombadil");

  assert.deepEqual(notes, [viteNote, exploreNote, platformNote, packageNote]);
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

  for (const phrase of ["status and notes", "experimental", "platforms"]) {
    assert.ok(description.includes(phrase), `list_integrations does not mention ${phrase}`);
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

/**
 * The scripts and platforms `text` names that none of `entries` lists.
 *
 * @param {string} text
 * @param {typeof integrationCatalog} entries
 */
function namesOutside(text, entries) {
  const scripts = new Set(entries.map(({ standaloneScript }) => standaloneScript).filter(Boolean));
  let rest = text;
  for (const { platforms = [] } of entries) {
    if (platforms.length > 0) rest = rest.replaceAll(platformSentence(platforms), "");
    for (const key of platforms) rest = rest.replaceAll(key, "");
  }
  return [
    ...[...text.matchAll(scriptName)].map(([name]) => name).filter((name) => !scripts.has(name)),
    ...[...rest.matchAll(platformWord)].map(([word]) => word),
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

test("the MCP tool and input descriptions name no script or platform the catalog does not", () => {
  const descriptions = {
    ...recipeToolDescriptions,
    ...Object.fromEntries(
      Object.entries(recipeToolInputDescriptions).map(([name, text]) => [`input ${name}`, text]),
    ),
  };
  for (const [name, description] of Object.entries(descriptions)) {
    assert.deepEqual(namesOutside(String(description), integrationCatalog), [], name);
  }
});

const sourceSurfaces = [
  "../src/mcp.js",
  "../src/tool-schemas.js",
  "../src/agent-guidance.js",
  ...(await readdir(new URL("../../../apps/composer/", import.meta.url)))
    .filter((file) => /\.(?:html|js)$/.test(file))
    .map((file) => `../../../apps/composer/${file}`),
];

for (const path of sourceSurfaces) {
  test(`${path} names no script or platform the catalog does not`, async () => {
    const text = await readFile(new URL(path, import.meta.url), "utf8");
    assert.deepEqual(namesOutside(text, integrationCatalog), [], path);
  });
}

for (const { source, url } of bundledSkillCopies) {
  test(`the Calavera skill at ${source} names each integration's script and platforms from its entry`, async () => {
    const skill = await readFile(url, "utf8");

    assert.deepEqual(namesOutside(skill, integrationCatalog), [], source);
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
  });
}
