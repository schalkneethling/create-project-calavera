// #1408 (C8, local edits are preserved): `apply` records in `.calavera/state.json` the path filters
// it adds to a `.coderabbit.yaml` that the project owns. A filter it added that the project has
// since removed is not added again, and the dry run and the summary name it once: on the run that
// first leaves it out, as ADR-0025 names a kept script. A filter apply never added that the file
// lacks is still added. The tests run the real CLI against a locked skill, so no registry is needed;
// `artifacts install`, which resolves from a registry, runs in process against a stub.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { artifactForId } from "@schalkneethling/calavera-artifact-core";
import { hashArtifactPayload } from "@schalkneethling/calavera-artifact-core/registry";

import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { applyRecipeObject } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { startManaged } from "./project-snapshot.mjs";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const binPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const artifactPackagesRoot = fileURLToPath(new URL("../../artifacts/", import.meta.url));
const CONFIG = ".coderabbit.yaml";
const STATE = ".calavera/state.json";
const LOCK = ".calavera/artifacts.lock.json";
const SKILL_ID = "skill-frontend-engineering";
const SECOND_SKILL_ID = "skill-frontend-testing";
const REMOVED = "!.claude/skills/**";
const DRY_RUN_LINE = `    Would leave out the path filter "${REMOVED}", which Calavera added earlier and the project removed.`;
const APPLY_LINE = `    Left out the path filter "${REMOVED}", which Calavera added earlier and the project removed.`;

/** The project's own file, written before Calavera: it already holds one of Calavera's filters. */
const PROJECT_CONFIG =
  'language: en-US\nreviews:\n  path_filters:\n    - "src/**"\n    - "!pnpm-lock.yaml"\n';
/** The filters apply adds to `PROJECT_CONFIG`, in the order it adds them. */
const ADDED = [
  "!.claude/skills/**",
  "!.agents/skills/**",
  "!.agents/agents/claude-code/**",
  "!.calavera/packages/**",
];

/** @param {unknown} value */
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * Runs the real CLI in `cwd` and requires it to succeed.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<string>} stdout
 */
function succeed(cwd, args) {
  return new Promise((resolvePromise, reject) => {
    const env = { ...process.env };
    delete env.CI;
    execFile(process.execPath, [binPath, ...args], { cwd, env }, (error, stdout, stderr) => {
      if (error) reject(new Error(`${args.join(" ")} failed\n${stdout}\n${stderr}`));
      else resolvePromise(stdout);
    });
  });
}

/**
 * Runs the real CLI in `cwd` and requires it to fail.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<string>} stdout and stderr
 */
function fail(cwd, args) {
  return new Promise((resolvePromise, reject) => {
    const env = { ...process.env };
    delete env.CI;
    execFile(process.execPath, [binPath, ...args], { cwd, env }, (error, stdout, stderr) => {
      if (error) resolvePromise(`${stdout}\n${stderr}`);
      else reject(new Error(`${args.join(" ")} succeeded\n${stdout}`));
    });
  });
}

/**
 * Locks `SKILL_ID` with its workspace payload under `.calavera/packages/`, so apply installs it
 * without a registry.
 *
 * @param {string} root
 */
async function lockSkill(root) {
  const artifact = artifactForId(SKILL_ID);
  assert.ok(artifact);
  const version = "0.0.0-test";
  const payloadPath = join(root, ".calavera", "packages", SKILL_ID, version, artifact.payload);
  await mkdir(dirname(payloadPath), { recursive: true });
  await cp(join(artifactPackagesRoot, SKILL_ID, artifact.payload), payloadPath, {
    recursive: true,
  });
  const lock = {
    schemaVersion: 1,
    artifacts: [
      {
        id: SKILL_ID,
        type: artifact.type,
        package: artifact.packageName,
        version,
        resolved: `https://registry.example/${SKILL_ID}-${version}.tgz`,
        integrity: `sha512-${"a".repeat(86)}==`,
        tag: "latest",
        manifestVersion: 1,
        destination: ".agents/skills/frontend-engineering",
        payloadHash: await hashArtifactPayload(payloadPath),
      },
    ],
  };
  await writeFile(join(root, ".calavera", "artifacts.lock.json"), json(lock));
}

/** A project whose recipe selects one locked skill and that owns `.coderabbit.yaml`. */
async function project(config = PROJECT_CONFIG) {
  const fixture = await createTemporaryFixture("coderabbit-removed-filter", {
    "package.json": json({ name: "coderabbit-removed-filter" }),
    "calavera.config.json": json(buildRecipe("minimal", [], "npm", [{ id: SKILL_ID }])),
    [CONFIG]: config,
  });
  await lockSkill(fixture.root);
  return fixture;
}

/** @param {string} root */
const readConfig = (root) => readFile(join(root, CONFIG), "utf8");

/** @param {string} root */
const readState = async (root) => JSON.parse(await readFile(join(root, STATE), "utf8"));

/**
 * Removes the line that holds `filter` from the project's `.coderabbit.yaml`, as a person would.
 *
 * @param {string} root
 * @param {string} filter
 */
async function removeFilter(root, filter) {
  const text = await readConfig(root);
  const kept = text.split("\n").filter((line) => line !== `    - "${filter}"`);
  assert.equal(kept.length, text.split("\n").length - 1, `${filter} is not one line of:\n${text}`);
  await writeFile(join(root, CONFIG), kept.join("\n"));
}

/** @param {{ changes: { path: string }[] }} result */
const configChange = (result) => result.changes.find(({ path }) => path === CONFIG);

/**
 * How many times `text` occurs in `output`.
 *
 * @param {string} output
 * @param {string} text
 */
const occurrences = (output, text) => output.split(text).length - 1;

const apply = ["apply", "--no-install"];

test("apply records the filters it adds to a project-owned .coderabbit.yaml, and only those", async () => {
  await using fixture = await project();

  await succeed(fixture.root, apply);

  // `!pnpm-lock.yaml` was the project's own, so apply did not add it and does not record it.
  assert.deepEqual((await readState(fixture.root)).codeRabbitFilters, {
    added: ADDED,
    removed: [],
  });
  const config = await readConfig(fixture.root);
  for (const filter of ADDED) assert.ok(config.includes(`- "${filter}"`), config);
});

test("a filter apply added and the project removed is left out, named once, and the file stays byte-identical", async () => {
  await using fixture = await project();
  await succeed(fixture.root, apply);
  await removeFilter(fixture.root, REMOVED);
  const edited = await readConfig(fixture.root);

  // The dry run names the filter once, under the file's line, and changes nothing.
  const dryRun = await succeed(fixture.root, [...apply, "--dry-run"]);
  assert.equal(occurrences(dryRun, REMOVED), 1, dryRun);
  assert.ok(dryRun.includes(`  Unchanged ${CONFIG}\n${DRY_RUN_LINE}\n`), dryRun);
  const dryRunJSON = JSON.parse(await succeed(fixture.root, [...apply, "--dry-run", "--json"]));
  assert.deepEqual(configChange(dryRunJSON), {
    type: "unchanged",
    path: CONFIG,
    ownership: "project",
    leftOutFilters: [REMOVED],
  });
  assert.equal(await readConfig(fixture.root), edited);

  // The apply names it once too, leaves the file byte-identical, and records the removal.
  const summary = await succeed(fixture.root, apply);
  assert.equal(occurrences(summary, REMOVED), 1, summary);
  assert.ok(summary.includes(`  Unchanged ${CONFIG}\n${APPLY_LINE}\n`), summary);
  assert.equal(await readConfig(fixture.root), edited);
  assert.deepEqual((await readState(fixture.root)).codeRabbitFilters, {
    added: ADDED,
    removed: [REMOVED],
  });

  // Once recorded, later runs leave the file as it is and no longer name the filter.
  const stateText = await readFile(join(fixture.root, STATE), "utf8");
  for (const flags of [["--dry-run"], []]) {
    const output = await succeed(fixture.root, [...apply, ...flags]);
    assert.equal(occurrences(output, REMOVED), 0, output);
    assert.equal(await readConfig(fixture.root), edited);
  }
  const quietJSON = JSON.parse(await succeed(fixture.root, [...apply, "--json"]));
  assert.deepEqual(configChange(quietJSON), {
    type: "unchanged",
    path: CONFIG,
    ownership: "project",
  });
  assert.equal(await readFile(join(fixture.root, STATE), "utf8"), stateText);
});

test("an apply that adds other filters still leaves out the removed one and names it in the update", async () => {
  await using fixture = await project();
  await succeed(fixture.root, apply);
  await removeFilter(fixture.root, REMOVED);
  // The project's own `!pnpm-lock.yaml` goes too, and apply never added it, so apply adds it back.
  await removeFilter(fixture.root, "!pnpm-lock.yaml");

  const result = JSON.parse(await succeed(fixture.root, [...apply, "--json"]));

  assert.deepEqual(configChange(result), {
    type: "update",
    path: CONFIG,
    action: "update",
    ownership: "project",
    leftOutFilters: [REMOVED],
  });
  const config = await readConfig(fixture.root);
  assert.ok(config.includes('- "!pnpm-lock.yaml"'), config);
  assert.ok(!config.includes(REMOVED), config);
  // This time apply added `!pnpm-lock.yaml`, so a later removal of it is the project's to keep.
  assert.deepEqual((await readState(fixture.root)).codeRabbitFilters, {
    added: [...ADDED, "!pnpm-lock.yaml"],
    removed: [REMOVED],
  });
});

test("a filter the project puts back is recorded as present again, and removing it again names it again", async () => {
  await using fixture = await project();
  await succeed(fixture.root, apply);
  await removeFilter(fixture.root, REMOVED);
  await succeed(fixture.root, apply);
  const withoutFilter = await readConfig(fixture.root);
  await writeFile(join(fixture.root, CONFIG), `${withoutFilter}    - "${REMOVED}"\n`);

  await succeed(fixture.root, apply);
  assert.deepEqual((await readState(fixture.root)).codeRabbitFilters.removed, []);

  await removeFilter(fixture.root, REMOVED);
  const output = await succeed(fixture.root, apply);
  assert.equal(occurrences(output, REMOVED), 1, output);
  assert.ok(!(await readConfig(fixture.root)).includes(REMOVED));
});

test("a filter the state does not record is added when the file lacks it, as before #1408", async () => {
  await using fixture = await project();
  await succeed(fixture.root, apply);
  await removeFilter(fixture.root, REMOVED);
  // A state written before #1408 has no record of the filters apply added.
  const { codeRabbitFilters: _record, ...state } = await readState(fixture.root);
  await writeFile(join(fixture.root, STATE), json(state));

  const output = await succeed(fixture.root, apply);

  assert.ok(output.includes(`  Updated ${CONFIG}\n`), output);
  assert.ok((await readConfig(fixture.root)).includes(`- "${REMOVED}"`));
  assert.deepEqual((await readState(fixture.root)).codeRabbitFilters, {
    added: [REMOVED],
    removed: [],
  });
});

test("apply refuses a damaged codeRabbitFilters record and leaves the file unchanged", async (t) => {
  for (const [name, record] of [
    ["a record that is not an object", ["!.claude/skills/**"]],
    ["an added list that is not an array of strings", { added: [1], removed: [] }],
    ["a removed list that is missing", { added: [] }],
    ["a removed filter that was never added", { added: [], removed: [REMOVED] }],
    ["an added list with a duplicate", { added: [REMOVED, REMOVED], removed: [] }],
    ["a removed list with a duplicate", { added: [REMOVED], removed: [REMOVED, REMOVED] }],
  ]) {
    await t.test(name, async () => {
      await using fixture = await project();
      await succeed(fixture.root, apply);
      await removeFilter(fixture.root, REMOVED);
      const edited = await readConfig(fixture.root);
      const state = await readState(fixture.root);
      await writeFile(join(fixture.root, STATE), json({ ...state, codeRabbitFilters: record }));

      const output = await fail(fixture.root, apply);

      assert.match(output, /Calavera state codeRabbitFilters must be/);
      assert.equal(await readConfig(fixture.root), edited);
    });
  }
});

test("the agent bootstrap records the filters it adds, and leaves out one the project removed", async () => {
  await using fixture = await createTemporaryFixture("coderabbit-removed-filter-bootstrap", {
    "package.json": json({ name: "coderabbit-removed-filter-bootstrap" }),
    [CONFIG]: PROJECT_CONFIG,
  });
  const bootstrap = ["--init", "--mcp-harness", "skip"];
  await succeed(fixture.root, bootstrap);
  assert.deepEqual((await readState(fixture.root)).codeRabbitFilters, {
    added: ADDED,
    removed: [],
  });
  await removeFilter(fixture.root, REMOVED);
  const edited = await readConfig(fixture.root);

  const output = await succeed(fixture.root, bootstrap);

  assert.equal(occurrences(output, REMOVED), 1, output);
  assert.ok(
    output.includes(
      `Left out the path filter "${REMOVED}", which Calavera added earlier and the project removed.`,
    ),
    output,
  );
  assert.equal(await readConfig(fixture.root), edited);
  assert.deepEqual((await readState(fixture.root)).codeRabbitFilters.removed, [REMOVED]);
});

test("artifacts install records the filters it adds, and leaves out one the project removed", async () => {
  await using fixture = await createTemporaryFixture("coderabbit-removed-filter-install", {
    "package.json": json({ name: "coderabbit-removed-filter-install" }),
    "calavera.config.json": json(buildRecipe("minimal", [], "npm", [{ id: SKILL_ID }])),
    [CONFIG]: PROJECT_CONFIG,
  });
  const options = { config: "calavera.config.json", dryRun: false, artifactAction: "install" };
  const registry = () => stubRegistry(new Map([[SKILL_ID, "1.0.0"]]));
  const originalDirectory = process.cwd();
  process.chdir(fixture.root);
  await startManaged();

  try {
    await runArtifactCommand(options, registry());
    assert.deepEqual((await readState(fixture.root)).codeRabbitFilters, {
      added: ADDED,
      removed: [],
    });
    await removeFilter(fixture.root, REMOVED);
    const edited = await readConfig(fixture.root);

    const result = /** @type {{ changes: { path: string }[] }} */ (
      await runArtifactCommand(options, registry())
    );

    assert.deepEqual(configChange(result), {
      type: "unchanged",
      path: CONFIG,
      ownership: "project",
      leftOutFilters: [REMOVED],
    });
    assert.equal(await readConfig(fixture.root), edited);
    assert.deepEqual((await readState(fixture.root)).codeRabbitFilters.removed, [REMOVED]);
  } finally {
    process.chdir(originalDirectory);
  }
});

test("an apply that selects no skill keeps the record, so selecting one again still leaves the filter out", async () => {
  await using fixture = await project();
  await succeed(fixture.root, apply);
  await removeFilter(fixture.root, REMOVED);
  await succeed(fixture.root, apply);
  const edited = await readConfig(fixture.root);
  const recipePath = join(fixture.root, "calavera.config.json");
  const withSkill = await readFile(recipePath, "utf8");

  // A recipe without a skill plans no .coderabbit.yaml, so the record stays as it was.
  await writeFile(recipePath, json(buildRecipe("minimal", [], "npm")));
  await succeed(fixture.root, apply);
  assert.deepEqual((await readState(fixture.root)).codeRabbitFilters, {
    added: ADDED,
    removed: [REMOVED],
  });

  await writeFile(recipePath, withSkill);
  await succeed(fixture.root, apply);
  assert.equal(await readConfig(fixture.root), edited);
});

test("apply writes no record when the project's file already holds every filter", async () => {
  await using fixture = await project(
    `reviews:\n  path_filters:\n${[...ADDED, "!pnpm-lock.yaml"].map((filter) => `    - "${filter}"`).join("\n")}\n`,
  );

  await succeed(fixture.root, apply);

  assert.equal(Object.hasOwn(await readState(fixture.root), "codeRabbitFilters"), false);
});

test("an apply that installs the skill first keeps the record the install wrote", async () => {
  // Review of #1408: apply read the state before its automatic install committed the record, then
  // wrote the state from that earlier read, so the record was lost and the filter came back.
  await using fixture = await createTemporaryFixture("coderabbit-removed-filter-auto-install", {
    "package.json": json({ name: "coderabbit-removed-filter-auto-install" }),
    [CONFIG]: PROJECT_CONFIG,
  });
  const recipe = buildRecipe("minimal", [], "npm", [{ id: SKILL_ID }]);
  const options = { json: true, noInstall: true, assumeYes: true };
  const registry = () => stubRegistry(new Map([[SKILL_ID, "1.0.0"]]));
  const originalDirectory = process.cwd();
  process.chdir(fixture.root);
  await startManaged();

  try {
    await applyRecipeObject(recipe, options, registry());
    assert.deepEqual((await readState(fixture.root)).codeRabbitFilters, {
      added: ADDED,
      removed: [],
    });
    await removeFilter(fixture.root, REMOVED);
    const edited = await readConfig(fixture.root);

    const result = await applyRecipeObject(recipe, options, registry());

    assert.deepEqual(configChange(result), {
      type: "unchanged",
      path: CONFIG,
      ownership: "project",
      leftOutFilters: [REMOVED],
    });
    assert.equal(await readConfig(fixture.root), edited);

    // A second skill joins the recipe, so this apply installs it first: the install, not the
    // earlier state, now decides the file, and it must still leave the removed filter out.
    const withSecondSkill = buildRecipe("minimal", [], "npm", [
      { id: SKILL_ID },
      { id: SECOND_SKILL_ID },
    ]);
    await applyRecipeObject(
      withSecondSkill,
      options,
      stubRegistry(
        new Map([
          [SKILL_ID, "1.0.0"],
          [SECOND_SKILL_ID, "1.0.0"],
        ]),
      ),
    );

    const lock = JSON.parse(await readFile(join(fixture.root, LOCK), "utf8"));
    assert.ok(
      lock.artifacts.some(({ id }) => id === SECOND_SKILL_ID),
      "the second skill installed",
    );
    assert.equal(await readConfig(fixture.root), edited);
    assert.deepEqual((await readState(fixture.root)).codeRabbitFilters.removed, [REMOVED]);
  } finally {
    process.chdir(originalDirectory);
  }
});

test("a project that removed the whole list under a merge key keeps it removed, without the merge key refusal", async () => {
  // A `reviews` mapping with a `<<` merge key and its own list: apply adds every filter to it.
  const merged =
    'defaults: &d\n  profile: chill\nreviews:\n  <<: *d\n  path_filters:\n    - "src/**"\n';
  await using fixture = await project(merged);
  await succeed(fixture.root, apply);
  // The project then removes the list, and so every filter Calavera added.
  const withoutList = "defaults: &d\n  profile: chill\nreviews:\n  <<: *d\n";
  await writeFile(join(fixture.root, CONFIG), withoutList);

  const output = await succeed(fixture.root, apply);

  assert.equal(await readConfig(fixture.root), withoutList);
  assert.ok(output.includes(`  Unchanged ${CONFIG}\n`), output);
  assert.deepEqual((await readState(fixture.root)).codeRabbitFilters.removed, [
    ...ADDED,
    "!pnpm-lock.yaml",
  ]);
});

test("a run that plans no .coderabbit.yaml keeps the record last, so the next run writes the same state", async () => {
  await using fixture = await project();
  await succeed(fixture.root, apply);
  // A state from before ADR-0025 has no packageScripts, which the next apply appends.
  const { packageScripts: _scripts, ...state } = await readState(fixture.root);
  await writeFile(join(fixture.root, STATE), json(state));
  await writeFile(
    join(fixture.root, "calavera.config.json"),
    json(buildRecipe("minimal", [], "npm")),
  );

  await succeed(fixture.root, apply);
  const first = await readFile(join(fixture.root, STATE), "utf8");
  await succeed(fixture.root, apply);

  assert.equal(await readFile(join(fixture.root, STATE), "utf8"), first);
  assert.equal(Object.keys(JSON.parse(first)).at(-1), "codeRabbitFilters");
});

test("a project that deletes .coderabbit.yaml gets the whole file again, and the record keeps what was added", async () => {
  await using fixture = await project();
  await succeed(fixture.root, apply);
  await removeFilter(fixture.root, REMOVED);
  await succeed(fixture.root, apply);
  await rm(join(fixture.root, CONFIG));

  const output = await succeed(fixture.root, apply);

  // The file Calavera creates whole holds every filter, so none is left out or named.
  assert.ok(output.includes(`  Wrote ${CONFIG}\n`), output);
  assert.equal(occurrences(output, "Left out"), 0, output);
  assert.ok((await readConfig(fixture.root)).includes(`- "${REMOVED}"`));
  assert.deepEqual((await readState(fixture.root)).codeRabbitFilters, {
    added: ADDED,
    removed: [],
  });
});
