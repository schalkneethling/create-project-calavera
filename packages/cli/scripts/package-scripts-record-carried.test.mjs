// ADR-0025, Decision 2: commands that carry a state forward without planning scripts, the
// `artifacts` commands and `--init`, keep the `packageScripts` record, and a `qualityScript` that
// 7.0.0 to 7.0.1 wrote, as they are, because the next apply reads them. `clean` is covered in
// quality-script.test.mjs.
import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { agentBootstrap } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";

const records = {
  "packageScripts (7.1.0 and later)": {
    packageScripts: {
      knip: { owner: "project", calaveraValue: "knip" },
      quality: { owner: "calavera", calaveraValue: "npm run knip && npm run lint:styles" },
      "lint:styles": { owner: "project" },
    },
  },
  "qualityScript (7.0.0 to 7.0.1)": { qualityScript: "npm run knip && npm run lint:styles" },
};

/**
 * Runs `callback` in a new temporary project whose state file holds `record`.
 *
 * @param {Record<string, unknown>} record
 * @param {() => Promise<void>} callback
 */
async function inProjectWithRecord(record, callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-scripts-record-"));
  const originalDirectory = process.cwd();
  process.chdir(await realpath(project.path));

  try {
    await writeFile("package.json", `${JSON.stringify({ scripts: { knip: "knip" } }, null, 2)}\n`);
    await mkdir(".calavera");
    await writeFile(
      ".calavera/state.json",
      `${JSON.stringify({ version: 1, integrations: [], managedFiles: [], ...record }, null, 2)}\n`,
    );
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @param {Record<string, unknown>} record */
async function assertRecordCarried(record) {
  const state = JSON.parse(await readFile(".calavera/state.json", "utf8"));
  // The command did rewrite the state, so the record survived a write, not an untouched file.
  assert.ok(state.aiArtifacts.length > 0, JSON.stringify(state.aiArtifacts));
  for (const key of ["packageScripts", "qualityScript"]) {
    assert.deepEqual(state[key], record[key], key);
  }
}

for (const [name, record] of Object.entries(records)) {
  test(`artifacts install keeps ${name} as it is`, async () => {
    await inProjectWithRecord({ managed: true, ...record }, async () => {
      const recipe = { ...buildRecipe("minimal", [], "npm"), ai: [{ id: "skill-project-goal" }] };
      await writeFile("calavera.config.json", `${JSON.stringify(recipe, null, 2)}\n`);

      await runArtifactCommand(
        { config: "calavera.config.json", dryRun: false, artifactAction: "install" },
        stubRegistry(new Map([["skill-project-goal", "0.1.0"]])),
      );

      await assertRecordCarried(record);
    });
  });

  test(`--init keeps ${name} as it is`, async () => {
    await inProjectWithRecord(record, async () => {
      await agentBootstrap({ mcpHarness: "skip", packageManager: "npm" });

      await assertRecordCarried(record);
    });
  });
}
