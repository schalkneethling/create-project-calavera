// #1644, ADR-0036, Decisions 5 and 6: the typescript-types skill is a pinned copy, and its catalog
// entry names the integration whose rules check it. A recipe cannot select the skill without them.
// `artifacts install` installs only artifacts, so it installs the skill and says what is missing.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempDisposable, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { artifactForId, artifactCatalog } from "@schalkneethling/calavera-artifact-core";

import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { applyRecipeObject } from "../src/index.js";
import { callMcpTool } from "../src/mcp.js";
import {
  buildRecipe,
  composeRecipe,
  listAiArtifactOptions,
  validateRecipe,
} from "../src/recipe.js";
import { groupedPromptOptions } from "../src/utils/prompt-options.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { snapshotDirectory, startManaged } from "./project-snapshot.mjs";

const SKILL = "skill-typescript-types";
const RULES = "typescript-types-rules";
const OTHER = "skill-project-goal";
const CONFIG = "calavera.config.json";
const INSTALLED = ".agents/skills/typescript-types/SKILL.md";

// The bytes of SKILL.md at the pinned commit of skills-autoresearch-typescript. A new pin changes
// this hash, the commit in SOURCE.md, and the package version together.
const SOURCE_COMMIT = "c06e87f0b3307c369593c75406a849ac1ae6a0ec";
const SKILL_SHA256 = "4d7b0dc10aeafb40f3e5c0f87eec7c43c014af84c1a818e48d087593f53fa0de";

const packageRoot = new URL(`../../artifacts/${SKILL}/`, import.meta.url);
const payloadFile = (name) => new URL(`payload/typescript-types/${name}`, packageRoot);

const REFUSAL = `${SKILL} needs the ${RULES} integration, which is not selected. Add ${RULES} to the integrations, or remove ${SKILL}.`;
const refusal = { message: REFUSAL };

const recipeWith = (integrations, ai = [{ id: SKILL }]) => ({
  ...buildRecipe("minimal", integrations, "npm"),
  ai,
});

const registry = () =>
  stubRegistry(
    new Map([
      [SKILL, "0.1.0"],
      [OTHER, "0.2.0"],
    ]),
  );

/** @param {() => Promise<void>} callback */
async function inManagedProject(callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-typescript-types-"));
  const originalDirectory = process.cwd();
  process.chdir(await realpath(project.path));
  try {
    await writeFile("package.json", `${JSON.stringify({ name: "fixture" }, null, 2)}\n`);
    await startManaged();
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

const writeRecipe = (recipe) => writeFile(CONFIG, `${JSON.stringify(recipe, null, 2)}\n`);

const install = (options = {}) =>
  runArtifactCommand(
    { artifactAction: "install", config: CONFIG, dryRun: false, json: false, ...options },
    registry(),
  );

/** What apply records about the integrations it added to the project. */
async function recordIntegrations(integrations) {
  const path = ".calavera/state.json";
  const state = JSON.parse(await readFile(path, "utf8"));
  await writeFile(path, `${JSON.stringify({ ...state, integrations }, null, 2)}\n`);
}

test("the package ships SKILL.md as it is in the pinned source commit", async () => {
  const bytes = await readFile(payloadFile("SKILL.md"));

  assert.equal(createHash("sha256").update(bytes).digest("hex"), SKILL_SHA256);
});

test("the payload names its source, commit, license, and the tool it was measured with", async () => {
  const source = await readFile(payloadFile("SOURCE.md"), "utf8");
  const { files } = JSON.parse(await readFile(new URL("package.json", packageRoot), "utf8"));

  assert.ok(files.includes("payload"), "SOURCE.md must be published with the package");
  assert.match(source, /schalkneethling\/skills-autoresearch-typescript/);
  assert.ok(source.includes(SOURCE_COMMIT));
  assert.match(source, /MIT License[\s\S]*Permission is hereby granted/);
  assert.match(source, /measured with Claude Code only/);
});

test("the catalog names the integration the skill requires", () => {
  assert.deepEqual(artifactForId(SKILL)?.requiresIntegrations, [RULES]);
  assert.deepEqual(
    artifactCatalog.filter((artifact) => artifact.requiresIntegrations).map(({ id }) => id),
    [SKILL],
  );
});

test("the artifact list and the init prompt name the required integration", () => {
  const artifact = listAiArtifactOptions().find(({ id }) => id === SKILL);
  assert.deepEqual(artifact?.requiresIntegrations, [RULES]);
  assert.ok(artifact?.notes.includes(`Needs the ${RULES} integration in the same recipe.`));

  const prompt = Object.values(groupedPromptOptions(listAiArtifactOptions()))
    .flat()
    .find(({ value }) => value === SKILL);
  assert.ok(prompt?.hint.split(" · ").includes(`needs ${RULES}`));
});

test("a recipe with the skill and without the rules is rejected", () => {
  assert.throws(() => validateRecipe(recipeWith([])), refusal);
  assert.throws(
    () => validateRecipe(recipeWith([], [{ type: "skill", src: "skills/typescript-types" }])),
    refusal,
  );
});

test("a recipe with both, or with only the rules, is accepted", () => {
  assert.doesNotThrow(() => validateRecipe(recipeWith([RULES])));
  assert.doesNotThrow(() => validateRecipe(recipeWith([RULES], [])));
  assert.doesNotThrow(() => validateRecipe(buildRecipe("minimal", [RULES], "npm")));
});

test("an unknown integration is reported before the missing requirement", () => {
  assert.throws(() => validateRecipe(recipeWith(["no-such-integration"])), {
    message: "Unknown integrations: no-such-integration.",
  });
});

test("composing and explaining refuse the skill without the rules", async () => {
  const input = {
    profile: "minimal",
    packageManager: "npm",
    tools: [],
    aiArtifacts: [{ id: SKILL }],
  };

  assert.throws(() => composeRecipe(input), refusal);
  await assert.rejects(callMcpTool("compose_recipe", input), (error) => {
    assert.ok(error instanceof Error && error.message.includes(REFUSAL), String(error));
    return true;
  });
  await assert.rejects(callMcpTool("explain_recipe", { recipe: recipeWith([]) }), (error) => {
    assert.ok(error instanceof Error && error.message.includes(REFUSAL), String(error));
    return true;
  });
  const validation = await callMcpTool("validate_recipe", { recipe: recipeWith([]) });
  assert.deepEqual(validation, { ok: false, errors: [REFUSAL] });
  assert.deepEqual(composeRecipe({ ...input, tools: [RULES] }).ai, [{ id: SKILL }]);
});

test("apply, its dry run, and dry_run_apply refuse it and write nothing", async () => {
  await inManagedProject(async () => {
    const before = await snapshotDirectory();

    for (const dryRun of [true, false]) {
      await assert.rejects(
        applyRecipeObject(recipeWith([]), { dryRun, noInstall: true, json: true }, registry()),
        refusal,
      );
    }
    await assert.rejects(
      callMcpTool("dry_run_apply", { recipe: recipeWith([]) }, registry()),
      (error) => error instanceof Error && error.message.includes(REFUSAL),
    );

    assert.deepEqual(await snapshotDirectory(), before);
  });
});

const notInProject = (command) =>
  `${SKILL} needs the ${RULES} integration, which this project does not have yet. To add it, run: ${command}`;

test("artifacts install installs the skill and says how to add the rules", async () => {
  await inManagedProject(async () => {
    await writeRecipe(recipeWith([]));
    const warning = notInProject(`npm create project-calavera apply -- --tool ${RULES}`);

    const preview = await install({ dryRun: true });
    assert.deepEqual(preview.warnings, [warning]);

    const result = await install();
    assert.deepEqual(result.warnings, [warning]);
    assert.equal(
      createHash("sha256")
        .update(await readFile(INSTALLED))
        .digest("hex"),
      SKILL_SHA256,
    );

    const update = await install({ artifactAction: "update", artifactId: SKILL });
    assert.deepEqual(update.warnings, [warning]);
  });
});

test("artifacts install names apply when the recipe selects rules that are not applied", async () => {
  await inManagedProject(async () => {
    await writeRecipe(recipeWith([RULES]));

    const result = await install();

    assert.deepEqual(result.warnings, [notInProject("npm create project-calavera apply")]);
  });
});

test("artifacts install says nothing when the project and the recipe have the rules", async () => {
  await inManagedProject(async () => {
    await recordIntegrations([RULES]);
    await writeRecipe(recipeWith([RULES]));

    const result = await install();

    assert.deepEqual(result.warnings, []);
  });
});

// The next apply refuses this recipe, so the rules being installed is not enough to stay silent.
test("artifacts install says that the recipe must select rules the project already has", async () => {
  await inManagedProject(async () => {
    await recordIntegrations([RULES]);
    await writeRecipe(recipeWith([]));

    const result = await install();

    assert.deepEqual(result.warnings, [
      `${SKILL} needs the ${RULES} integration, which this project has and the recipe does not select, so apply refuses the recipe. To add it to the recipe, run: npm create project-calavera apply -- --tool ${RULES}`,
    ]);
  });
});

test("artifacts update of another artifact does not repeat the notice", async () => {
  await inManagedProject(async () => {
    await writeRecipe(recipeWith([], [{ id: SKILL }, { id: OTHER }]));
    await install();

    const result = await install({ artifactAction: "update", artifactId: OTHER });

    assert.deepEqual(result.warnings, []);
  });
});

test("artifacts install still refuses a recipe that is invalid in another way", async () => {
  await inManagedProject(async () => {
    await writeRecipe(recipeWith(["no-such-integration"]));

    await assert.rejects(install(), { message: "Unknown integrations: no-such-integration." });
  });
});
