// #674 and ADR-0026, Decision 7: `apply` with a recipe that does not select `skill-calavera` keeps
// the base Calavera skill that the bootstrap installed, and its record, because only `eject`
// removes it (ADR-0017). It says so in a note in `pointers`, which the summary prints under
// "Notes", and adds no entry to `changes`, so a second dry run still reports that nothing changes
// (#617). A recorded copy with local edits gets the note too; an unrecorded folder, and a record
// whose folder is gone, get none. A recipe that selects `skill-calavera` locks the versioned
// package over an unedited bootstrap copy and stops over an edited or unrecorded one.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  listingViolations,
  namedItems,
  nextStepCommands,
} from "../../../scripts/rehearsal-checks.mjs";
import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { snapshotDirectory, startManaged } from "./project-snapshot.mjs";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const binPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const BASE_SKILL = ".agents/skills/calavera";
const STATE = ".calavera/state.json";
const LOCK = ".calavera/artifacts.lock.json";
const NOTE =
  ".agents/skills/calavera stays: the recipe does not select skill-calavera, and only eject removes the base Calavera skill and its record.";

/** @param {unknown} value */
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

// No AI items, so applying it needs no registry.
const leavesSkillOut = buildRecipe("minimal", [], "npm");
const selectsSkill = buildRecipe("minimal", [], "npm", [{ id: "skill-calavera" }]);
const registry = () => stubRegistry(new Map([["skill-calavera", "0.2.6"]]));

/**
 * Runs the real CLI in `cwd`, which must succeed unless `expectFailure` is set.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runCli(cwd, args) {
  return new Promise((resolvePromise) => {
    const env = { ...process.env };
    delete env.CI;
    execFile(process.execPath, [binPath, ...args], { cwd, env }, (error, stdout, stderr) => {
      resolvePromise({
        code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
        stdout,
        stderr,
      });
    });
  });
}

/**
 * @param {string} cwd
 * @param {string[]} args
 */
async function succeed(cwd, args) {
  const result = await runCli(cwd, args);
  assert.equal(result.code, 0, `${args.join(" ")}\n${result.stdout}\n${result.stderr}`);
  return result.stdout;
}

/**
 * A managed project with a package.json and the given recipe, removed when the handle is disposed.
 * It is managed because apply keeps the base skill and its record only there.
 */
async function project(recipe = leavesSkillOut) {
  const fixture = await createTemporaryFixture("apply-kept-base-skill", {
    "package.json": json({ name: "kept-base-skill" }),
    "calavera.config.json": json(recipe),
  });
  await startManaged(fixture.root);
  return fixture;
}

/** @param {string} root */
async function recordedPaths(root) {
  const state = JSON.parse(await readFile(join(root, STATE), "utf8"));
  return state.aiArtifacts.map((/** @type {{ path: string }} */ { path }) => path);
}

/** @param {{ changes: { path: string }[] }} result */
function skillChanges(result) {
  return result.changes.filter(({ path }) => path.startsWith(BASE_SKILL));
}

test("apply with a recipe that leaves the skill out keeps the bootstrap's skill and its record, notes it, and lists no change for it", async () => {
  await using fixture = await project();
  await succeed(fixture.root, ["--init", "--mcp-harness", "skip"]);
  const skillBefore = await snapshotDirectory(join(fixture.root, BASE_SKILL));

  for (const flags of [["--dry-run"], []]) {
    const result = JSON.parse(await succeed(fixture.root, ["apply", ...flags, "--json"]));

    assert.ok(result.pointers.includes(NOTE), JSON.stringify(result.pointers));
    assert.deepEqual(skillChanges(result), []);
  }
  assert.deepEqual(await snapshotDirectory(join(fixture.root, BASE_SKILL)), skillBefore);
  assert.deepEqual(await recordedPaths(fixture.root), [BASE_SKILL]);
});

test("a second apply --dry-run lists only unchanged changes, prints Nothing to change, and prints the note once under Notes, which the rehearsal checks accept", async () => {
  await using fixture = await project();
  await succeed(fixture.root, ["--init", "--mcp-harness", "skip"]);
  await succeed(fixture.root, ["apply"]);

  const result = JSON.parse(await succeed(fixture.root, ["apply", "--dry-run", "--json"]));
  assert.deepEqual(
    result.changes.filter((/** @type {{ type: string }} */ { type }) => type !== "unchanged"),
    [],
  );
  assert.ok(result.pointers.includes(NOTE));

  const output = await succeed(fixture.root, ["apply", "--dry-run"]);
  assert.ok(output.includes("Nothing to change: the project already matches this recipe."), output);
  assert.equal(output.split(NOTE).length - 1, 1, output);
  assert.ok(output.indexOf("Notes:") < output.indexOf(NOTE), output);
  assert.ok(output.indexOf("Notes:") !== -1, output);
  assert.deepEqual(
    nextStepCommands(output).filter((line) => NOTE.includes(line) || line.includes("stays:")),
    [],
  );
  assert.deepEqual(listingViolations(output, namedItems(result)), []);
});

test("apply keeps a record whose folder is gone and prints no note for it", async () => {
  await using fixture = await project();
  await succeed(fixture.root, ["--init", "--mcp-harness", "skip"]);
  await rm(join(fixture.root, BASE_SKILL), { recursive: true });

  const result = JSON.parse(await succeed(fixture.root, ["apply", "--json"]));

  assert.equal(result.pointers.includes(NOTE), false);
  assert.deepEqual(skillChanges(result), []);
  assert.deepEqual(await recordedPaths(fixture.root), [BASE_SKILL]);
});

test("a recorded copy with local edits gets the note too, and stays as it is", async () => {
  await using fixture = await project();
  await succeed(fixture.root, ["--init", "--mcp-harness", "skip"]);
  await writeFile(join(fixture.root, BASE_SKILL, "SKILL.md"), "# Edited\n");

  const result = JSON.parse(await succeed(fixture.root, ["apply", "--json"]));

  assert.ok(result.pointers.includes(NOTE));
  assert.equal(await readFile(join(fixture.root, BASE_SKILL, "SKILL.md"), "utf8"), "# Edited\n");
});

test("an unrecorded folder at the skill's path gets no note and stays as it is", async () => {
  await using fixture = await project();
  await mkdir(join(fixture.root, BASE_SKILL), { recursive: true });
  await writeFile(join(fixture.root, BASE_SKILL, "SKILL.md"), "# Mine\n");

  const result = JSON.parse(await succeed(fixture.root, ["apply", "--json"]));

  assert.equal(result.pointers.includes(NOTE), false);
  assert.equal(await readFile(join(fixture.root, BASE_SKILL, "SKILL.md"), "utf8"), "# Mine\n");
});

// The approval boundary rests on the dry run that dry_run_apply returns (ADR-0026, Decision 10).
test("dry_run_apply over MCP returns the note in pointers and no change for the kept skill", async () => {
  await using fixture = await project();
  await succeed(fixture.root, ["--init", "--mcp-harness", "skip"]);
  const previousDirectory = process.cwd();
  process.chdir(fixture.root);
  try {
    const { result } =
      /** @type {{ result: { pointers: string[], changes: { path: string }[] } }} */ (
        await callMcpTool("dry_run_apply", { recipe: leavesSkillOut })
      );

    assert.ok(result.pointers.includes(NOTE), JSON.stringify(result.pointers));
    assert.deepEqual(skillChanges(result), []);
  } finally {
    process.chdir(previousDirectory);
  }
});

test("apply with a recipe that selects skill-calavera locks the package over an unedited bootstrap copy and records its hash", async () => {
  await using fixture = await project(selectsSkill);
  await succeed(fixture.root, ["--init", "--mcp-harness", "skip"]);
  const previousDirectory = process.cwd();
  process.chdir(fixture.root);
  try {
    const { result } = /** @type {{ result: { pointers: string[] } }} */ (
      await callMcpTool("apply_recipe", { recipe: selectsSkill, noInstall: true }, registry())
    );

    assert.equal(result.pointers.includes(NOTE), false);
    const lock = JSON.parse(await readFile(LOCK, "utf8"));
    assert.equal(JSON.stringify(lock).includes("skill-calavera"), true, JSON.stringify(lock));
    const state = JSON.parse(await readFile(STATE, "utf8"));
    const record = state.aiArtifacts.find(
      (/** @type {{ path: string }} */ { path }) => path === BASE_SKILL,
    );
    assert.equal(record.source, "skill-calavera", JSON.stringify(record));
    assert.match(record.hash, /\S/);
  } finally {
    process.chdir(previousDirectory);
  }
});

for (const [label, prepare, reason] of [
  [
    "an edited bootstrap copy",
    async (/** @type {string} */ root) => {
      await succeed(root, ["--init", "--mcp-harness", "skip"]);
      await writeFile(join(root, BASE_SKILL, "SKILL.md"), "# Edited\n");
    },
    /It appears to have local edits/,
  ],
  [
    "an unrecorded folder that differs from the package",
    async (/** @type {string} */ root) => {
      await mkdir(join(root, BASE_SKILL), { recursive: true });
      await writeFile(join(root, BASE_SKILL, "SKILL.md"), "# Mine\n");
    },
    /It is not recorded as Calavera-managed/,
  ],
]) {
  test(`apply with a recipe that selects skill-calavera stops over ${label} before any write`, async () => {
    await using fixture = await project(selectsSkill);
    await /** @type {(root: string) => Promise<void>} */ (prepare)(fixture.root);
    const before = await snapshotDirectory(fixture.root);
    const previousDirectory = process.cwd();
    process.chdir(fixture.root);
    try {
      await assert.rejects(
        () => callMcpTool("apply_recipe", { recipe: selectsSkill, noInstall: true }, registry()),
        /** @type {RegExp} */ (reason),
      );
    } finally {
      process.chdir(previousDirectory);
    }
    assert.deepEqual(await snapshotDirectory(fixture.root), before);
  });
}
