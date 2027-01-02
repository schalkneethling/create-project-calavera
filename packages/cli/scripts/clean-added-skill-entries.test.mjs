// #1684: the hash that Calavera records for a skill covers only regular files, so a symbolic link or
// an empty folder that the person added to the skill does not change it. `clean` deletes the whole
// folder of a stale skill, so it has to look for both, and keep the skill, as it keeps one with an
// edited file (ADR-0038, Decision 4).
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFile, lstat, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { snapshotDirectory as snapshot, startManaged } from "./project-snapshot.mjs";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const cli = fileURLToPath(new URL("../src/index.js", import.meta.url));
const skillId = "skill-project-goal";
const skill = ".agents/skills/project-goal";
const ACTION =
  "Clean keeps your version. To have clean remove it, delete what you added, or delete it yourself.";

/** @param {string[]} args */
function runCli(...args) {
  const result = spawnSync(process.execPath, [cli, ...args], { encoding: "utf8" });
  assert.equal(result.status, 0, `${args.join(" ")} exited ${result.status}\n${result.stderr}`);
  return result.stdout;
}

/**
 * Runs `callback` in a managed project whose recipe selected a skill, which apply installed, and
 * then dropped it.
 *
 * @param {() => Promise<void>} callback
 */
async function withStaleSkill(callback) {
  await using fixture = await createTemporaryFixture("clean-added-skill-entries", {
    "package.json": `${JSON.stringify({ name: "fixture" }, null, 2)}\n`,
    "shared/notes.md": "# Mine\n",
  });
  const originalDirectory = process.cwd();
  process.chdir(fixture.root);
  try {
    await startManaged();
    const recipe = { ...buildRecipe("minimal", [], "npm"), ai: [{ id: skillId }] };
    await callMcpTool(
      "apply_recipe",
      { recipe, noInstall: true },
      stubRegistry(new Map([[skillId, "0.1.0"]])),
    );
    await writeFile("calavera.config.json", `${JSON.stringify({ ...recipe, ai: [] }, null, 2)}\n`);
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @param {string} reason */
const skipOf = (reason) => ({
  type: "skip",
  path: skill,
  category: "ai",
  aiType: "skill",
  name: "project-goal",
  reason,
  skipReasons: ["local-edits"],
});

for (const { label, add, added } of [
  {
    label: "a symbolic link to a file",
    add: () => symlink("../../../shared/notes.md", `${skill}/notes.md`),
    added: `${skill}/notes.md`,
  },
  {
    label: "a symbolic link to a folder",
    add: () => symlink("../../../shared", `${skill}/shared`),
    added: `${skill}/shared`,
  },
  {
    label: "a symbolic link that leads nowhere",
    add: () => symlink("missing.md", `${skill}/broken.md`),
    added: `${skill}/broken.md`,
  },
  {
    label: "an empty folder",
    add: () => mkdir(`${skill}/drafts`),
    added: `${skill}/drafts`,
  },
  {
    label: "several added entries, in the order of their paths",
    add: async () => {
      await mkdir(`${skill}/mine/empty`, { recursive: true });
      await symlink("../SKILL.md", `${skill}/mine/link.md`);
      await symlink("SKILL.md", `${skill}/mine-too.md`);
    },
    added: `${skill}/mine-too.md, ${skill}/mine/empty, ${skill}/mine/link.md`,
  },
]) {
  test(`clean keeps a stale skill that holds ${label}, and names what was added`, async () => {
    await withStaleSkill(async () => {
      await add();
      const before = await snapshot();
      const reason = `AI artifact holds symbolic links or empty folders that Calavera did not install: ${added}. ${ACTION}`;

      const preview = JSON.parse(runCli("clean", "--dry-run", "--json"));
      assert.deepEqual(preview.changes, [skipOf(reason)]);
      assert.ok(
        runCli("clean", "--dry-run").includes(`Would skip ${skill}: ${reason}`),
        "the dry run names what was added",
      );

      assert.deepEqual(JSON.parse(runCli("clean", "--yes", "--json")).changes, [skipOf(reason)]);
      assert.ok(
        runCli("clean", "--yes").includes(`Skipped ${skill}: ${reason}`),
        "clean names what was added",
      );
      assert.deepEqual(await snapshot(), before);
    });
  });
}

test("clean names both the edit and what was added to a stale skill that holds both", async () => {
  await withStaleSkill(async () => {
    await appendFile(`${skill}/SKILL.md`, "\nMine.\n");
    await mkdir(`${skill}/drafts`);

    const { changes } = JSON.parse(runCli("clean", "--yes", "--json"));
    assert.equal(changes.length, 1);
    assert.match(
      changes[0].reason,
      /^AI artifact has local edits \(installed=\w+, state=\w+\)\. It also holds symbolic links or empty folders that Calavera did not install: \.agents\/skills\/project-goal\/drafts\. Clean keeps your version\. To have clean remove it, restore the content Calavera wrote and delete what you added, or delete it yourself\.$/,
    );
    assert.deepEqual(changes[0].skipReasons, ["local-edits"]);
    assert.ok((await lstat(`${skill}/drafts`)).isDirectory());
  });
});

test("clean removes a stale skill once what was added is gone, and its record with it", async () => {
  await withStaleSkill(async () => {
    await mkdir(`${skill}/drafts`);
    runCli("clean", "--yes");
    await rm(`${skill}/drafts`, { recursive: true });

    const { changes } = JSON.parse(runCli("clean", "--yes", "--json"));
    assert.deepEqual(
      changes.map((/** @type {{ type: string, path: string }} */ { type, path }) => [type, path]),
      [["delete", skill]],
    );
    await assert.rejects(lstat(skill), { code: "ENOENT" });
    assert.deepEqual(JSON.parse(await readFile(".calavera/state.json", "utf8")).aiArtifacts, []);
  });
});
