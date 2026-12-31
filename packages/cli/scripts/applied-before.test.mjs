// Owner decision of 2026-11-17 on PR #1017 (#960): apply decides that it applied to a project
// before from a record that only apply writes, not from the existence of .calavera/state.json.
// `artifacts install`, `artifacts update`, `artifacts status --check-updates`, and the bootstrap
// also write that file, and only after an earlier apply is a script under its old name
// Calavera's to rename (ADR-0013, Decision 6). The record is the state's `profile`, which no other
// command writes. The tests below cover install and status; update and the bootstrap build their
// state the same way, by carrying the earlier state through.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { applyRecipeObject, inspectProject } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { startManaged } from "./project-snapshot.mjs";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const dryRunOptions = { dryRun: true, json: true, noInstall: true, assumeYes: true };
const applyOptions = { json: true, noInstall: true, assumeYes: true };

// The values Calavera writes for Stylelint, which ADR-0013 moved from `lint` to `lint:styles`.
// A person can hold the same values under the old names without Calavera having written them.
const stylelintLint = 'stylelint "**/*.{css,scss}" --allow-empty-input';
const stylelintFix = 'stylelint "**/*.{css,scss}" --allow-empty-input --fix';
const ownScripts = { lint: stylelintLint, "lint:fix": stylelintFix };

const recipe = {
  ...buildRecipe("default", ["stylelint", "knip"], "npm"),
  ai: [{ id: "skill-project-goal" }],
};
const registry = () => stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));

/**
 * Runs `callback` in a new project whose package.json holds `scripts` and whose recipe is
 * `recipe`.
 *
 * @param {Record<string, string>} scripts
 * @param {() => Promise<void>} callback
 */
async function inProject(scripts, callback) {
  await using fixture = await createTemporaryFixture("applied-before", {
    "package.json": `${JSON.stringify({ name: "project", scripts }, null, 2)}\n`,
    "calavera.config.json": `${JSON.stringify(recipe, null, 2)}\n`,
  });
  const originalDirectory = process.cwd();
  process.chdir(fixture.root);
  try {
    // The state of a managed project that no apply has run in: it has no profile.
    await startManaged();
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @param {{ path: string }[]} changes */
const packageChange = (changes) => changes.find(({ path }) => path === "package.json");

const readJSON = async (/** @type {string} */ path) => JSON.parse(await readFile(path, "utf8"));

const commandsThatWriteState = [
  {
    name: "artifacts install",
    run: () =>
      runArtifactCommand(
        { config: "calavera.config.json", dryRun: false, artifactAction: "install" },
        registry(),
      ),
  },
  {
    name: "artifacts status --check-updates",
    run: () =>
      runArtifactCommand(
        {
          config: "calavera.config.json",
          dryRun: false,
          artifactAction: "status",
          checkUpdates: true,
        },
        registry(),
      ),
  },
];

for (const { name, run } of commandsThatWriteState) {
  test(`a project whose only state came from ${name} keeps its own lint scripts on the first apply`, async () => {
    await inProject(ownScripts, async () => {
      await run();
      // The command wrote the state file, which used to count as an earlier apply.
      const state = await readJSON(".calavera/state.json");
      assert.equal(state.profile, undefined);

      const dryRun = await applyRecipeObject(recipe, dryRunOptions, registry());
      assert.equal(packageChange(dryRun.changes)?.renamedScripts, undefined);

      await applyRecipeObject(recipe, applyOptions, registry());
      const { scripts } = await readJSON("package.json");
      assert.equal(scripts.lint, stylelintLint);
      assert.equal(scripts["lint:fix"], stylelintFix);
      assert.equal(scripts["lint:styles"], stylelintLint);
    });
  });
}

test("an apply that installs only artifacts over state another command wrote records the profile", async () => {
  const artifactsOnly = { ...buildRecipe("minimal", [], "npm"), ai: recipe.ai };
  await inProject({}, async () => {
    await runArtifactCommand(
      { config: "calavera.config.json", dryRun: false, artifactAction: "install" },
      registry(),
    );

    await applyRecipeObject(artifactsOnly, applyOptions, registry());

    const state = await readJSON(".calavera/state.json");
    assert.equal(state.profile, "minimal");
  });
});

test("inspection of a project this release applied still reports a lint script of the person's own", async () => {
  await inProject({ lint: "eslint ." }, async () => {
    await applyRecipeObject(recipe, applyOptions, registry());

    const inspection = await inspectProject(recipe);

    assert.deepEqual(
      inspection.findings.filter(({ kind }) => kind === "legacy-package-script").length,
      1,
    );
  });
});

test("a second artifacts-only apply writes the state the first one wrote, byte for byte", async () => {
  const artifactsOnly = { ...buildRecipe("minimal", [], "npm"), ai: recipe.ai };
  await inProject({}, async () => {
    await applyRecipeObject(artifactsOnly, applyOptions, registry());
    const first = await readFile(".calavera/state.json", "utf8");
    assert.match(first, /"profile": "minimal"/);

    await applyRecipeObject(artifactsOnly, applyOptions, registry());

    assert.equal(await readFile(".calavera/state.json", "utf8"), first);
  });
});
