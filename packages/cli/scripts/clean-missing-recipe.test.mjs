// #1616: a recipe that does not exist is not an empty recipe. `clean` used to treat it as one, so a
// mistyped `--config` path made every unedited managed file and artifact look stale and deleted it.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { snapshotDirectory, startManaged } from "./project-snapshot.mjs";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const cli = fileURLToPath(new URL("../src/index.js", import.meta.url));
const RECIPE = "calavera.config.json";
const PLAN = ".calavera/tmp/apply-plan.json";
const SKILL = "skill-project-goal";
const recipe = { ...buildRecipe("minimal", ["editorconfig"], "npm"), ai: [{ id: SKILL }] };

/** The three ways a person runs clean: approved, asked in a terminal, and previewed. */
const runs = [["--yes"], [], ["--dry-run"]];

/** @param {string[]} args */
function clean(args) {
  return spawnSync(process.execPath, [cli, "clean", ...args], { encoding: "utf8", input: "y" });
}

/**
 * Runs `callback` in a managed project with an applied file, an applied skill, and the plan of a
 * dry run, each of which clean would remove if it took the missing recipe for an empty one.
 *
 * @param {() => Promise<void>} callback
 */
async function inAppliedProject(callback) {
  await using fixture = await createTemporaryFixture("clean-missing-recipe", {
    "package.json": `${JSON.stringify({ name: "fixture" }, null, 2)}\n`,
    [RECIPE]: `${JSON.stringify(recipe, null, 2)}\n`,
  });
  const originalDirectory = process.cwd();
  process.chdir(fixture.root);
  try {
    await startManaged();
    const registry = stubRegistry(new Map([[SKILL, "0.1.0"]]));
    await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry);
    await mkdir(".calavera/tmp", { recursive: true });
    await writeFile(PLAN, "{}\n");
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/**
 * Runs clean in each of the three ways, and asserts that it stops before it asks, changes nothing,
 * and says `message`.
 *
 * @param {string[]} args
 * @param {RegExp} message
 */
async function assertCleanStops(args, message) {
  const before = await snapshotDirectory();
  assert.ok(Object.hasOwn(before, ".editorconfig"));
  assert.ok(Object.hasOwn(before, ".agents/skills/project-goal/"));
  for (const run of runs) {
    const { status, stdout, stderr } = clean([...args, ...run]);
    const label = `clean ${[...args, ...run].join(" ")}\n${stdout}${stderr}`;
    assert.deepEqual(await snapshotDirectory(), before, label);
    assert.equal(status, 1, label);
    assert.match(stderr, message, label);
    assert.doesNotMatch(stdout, /Remove .*\?/, label);
  }
}

test("Given a --config path that does not exist, clean changes nothing, names the path, and gives the remedy", async () => {
  await inAppliedProject(async () => {
    await assertCleanStops(
      ["--config", "typo.json"],
      /clean removed nothing, because typo\.json does not exist.*Correct the --config path, or leave --config out to use calavera\.config\.json, then run clean again\./,
    );
    await assertCleanStops(["--config", `${RECIPE}/typo.json`], /typo\.json does not exist/);
    // The message leaves the error code out, so only the printed cause holds it.
    await assertCleanStops(["--config", "typo.json"], /ENOENT/);
  });
});

test("Given a --config path that is a link to nothing, clean changes nothing", async () => {
  await inAppliedProject(async () => {
    await symlink("gone.json", "linked.json");
    await assertCleanStops(["--config", "linked.json"], /linked\.json does not exist/);
  });
});

test("Given a --config path that is a folder, clean changes nothing, names the path, and gives the remedy", async () => {
  await inAppliedProject(async () => {
    await mkdir("recipes");
    await assertCleanStops(
      ["--config", "recipes"],
      /clean removed nothing, because recipes is not a file.*Correct the --config path/,
    );
  });
});

test("Given a --config path that cannot be checked, clean changes nothing and keeps the cause", async () => {
  await inAppliedProject(async () => {
    await symlink("loop.json", "loop.json");
    await assertCleanStops(
      ["--config", "loop.json"],
      /clean removed nothing, because loop\.json cannot be read[^]*ELOOP/,
    );
  });
});

for (const args of [[], ["--config", RECIPE], ["--config", `./${RECIPE}`]]) {
  test(`Given no calavera.config.json, clean ${args.join(" ")} changes nothing, and names restoring it and eject`, async () => {
    await inAppliedProject(async () => {
      await rm(RECIPE);
      await assertCleanStops(
        args,
        /clean removed nothing, because (\.\/)?calavera\.config\.json does not exist.*Restore calavera\.config\.json, or pass the path of your recipe with --config, then run clean again\. To stop using Calavera in this project instead, run npm create project-calavera eject\./,
      );
    });
  });
}

test("Given a managed project without a state, a --config path that does not exist still stops clean", async () => {
  await inAppliedProject(async () => {
    await rm(".calavera/state.json");
    // The lock entry of the skill keeps the project managed.
    await assertCleanStops(["--config", "typo.json"], /typo\.json does not exist/);
  });
});

test("Given a project that Calavera does not manage, a --config path that does not exist does not stop clean", async () => {
  await using fixture = await createTemporaryFixture("clean-missing-recipe-unmanaged", {
    "package.json": `${JSON.stringify({ name: "fixture" }, null, 2)}\n`,
  });
  const { status, stdout, stderr } = spawnSync(
    process.execPath,
    [cli, "clean", "--config", "typo.json", "--yes"],
    { cwd: fixture.root, encoding: "utf8" },
  );
  assert.equal(status, 0, stderr);
  assert.match(stdout, /Nothing to clean/);
});

test("Given an empty --config path, clean changes nothing and says that the path is empty", async () => {
  await inAppliedProject(async () => {
    await assertCleanStops(["--config", ""], /because the empty --config path does not exist/);
  });
});

test("Given a managed project without a state or a recipe, clean without --config still removes the plan", async () => {
  await inAppliedProject(async () => {
    await rm(".calavera/state.json");
    await rm(RECIPE);
    const before = await snapshotDirectory();
    const { status, stderr } = clean(["--yes"]);
    assert.equal(status, 0, stderr);
    delete before[PLAN];
    delete before[".calavera/tmp/"];
    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("Given a --config path that exists, clean reads that recipe and removes only what it does not select", async () => {
  await inAppliedProject(async () => {
    await rename(RECIPE, "team.json");
    await writeFile("team.json", `${JSON.stringify({ ...recipe, ai: [] }, null, 2)}\n`);
    await symlink("team.json", "linked.json");
    const { status, stderr } = clean(["--config", "linked.json", "--yes"]);
    assert.equal(status, 0, stderr);
    const after = await snapshotDirectory();
    assert.ok(Object.hasOwn(after, ".editorconfig"));
    assert.ok(!Object.hasOwn(after, ".agents/skills/project-goal/"));
    const state = JSON.parse(await readFile(".calavera/state.json", "utf8"));
    assert.deepEqual(state.aiArtifacts, []);
  });
});
