// ADR-0024 (#613) through the real CLI: `apply --dry-run` and `update --dry-run` write the apply
// plan when the recipe selects an artifact, and `apply` and `update` install exactly the versions
// it records, even after the tag moved, and delete it. `update` is `apply` under another name, so
// either command's dry run approves the other's apply. `init --apply` passes its approval in
// memory and neither writes nor removes a plan. The registry is a stand-in that each CLI process
// reads from a settings file, so a test can move a tag between two invocations.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { buildRecipe } from "../src/recipe.js";
import {
  APPLY_PLAN_PATH,
  assertOnlyApplyPlanWritten,
  expectedApplyPlan,
  payloadOnlyCopyHash,
  snapshotDirectory,
} from "./project-snapshot.mjs";

const binPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const stubRegistryPreload = fileURLToPath(
  new URL("../fixtures/stub-registry/register.mjs", import.meta.url),
);

const GOAL = "skill-project-goal";
const INTEGRITY = `sha512-${"a".repeat(86)}==`;
const recipe = { ...buildRecipe("minimal", [], "npm"), ai: [{ id: GOAL }] };

/**
 * Runs `callback` in a new project with a package.json and, unless `withRecipe` is false, the
 * recipe at calavera.config.json. `release(version)` moves the stand-in registry's tag, and
 * `cli(args)` runs the real CLI there against it.
 *
 * @param {(project: { root: string, release: (version: string) => Promise<void>, cli: (args: string[]) => Promise<{ code: number, stdout: string, stderr: string }> }) => Promise<void>} callback
 * @param {{ withRecipe?: boolean }} [options]
 */
async function inProject(callback, { withRecipe = true } = {}) {
  const outer = await realpath(await mkdtemp(join(tmpdir(), "calavera-apply-plan-cli-")));
  const root = join(outer, "project");
  const settingsPath = join(outer, "registry.json");
  try {
    await mkdir(root);
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify({ name: "fixture", scripts: {} }, null, 2)}\n`,
    );
    if (withRecipe) {
      await writeFile(join(root, "calavera.config.json"), `${JSON.stringify(recipe, null, 2)}\n`);
    }
    const release = (/** @type {string} */ version) =>
      writeFile(
        settingsPath,
        JSON.stringify({ releases: { [GOAL]: version }, integrity: INTEGRITY }),
      );
    await release("0.1.0");
    const cli = (/** @type {string[]} */ args) =>
      new Promise((resolvePromise) => {
        execFile(
          process.execPath,
          ["--import", stubRegistryPreload, binPath, ...args],
          { cwd: root, env: { ...process.env, CALAVERA_STUB_REGISTRY: settingsPath } },
          (error, stdout, stderr) => {
            resolvePromise({
              code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
              stdout,
              stderr,
            });
          },
        );
      });
    await callback({ root, release, cli });
  } finally {
    await rm(outer, { recursive: true, force: true });
  }
}

/** @param {string} root */
async function lockedVersions(root) {
  const lock = JSON.parse(await readFile(join(root, ".calavera/artifacts.lock.json"), "utf8"));
  return lock.artifacts.map((/** @type {{ id: string, version: string }} */ { id, version }) => ({
    id,
    version,
  }));
}

/** @param {string} path */
async function exists(path) {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

for (const [dryRunCommand, applyCommand] of [
  ["apply", "apply"],
  ["update", "update"],
  ["apply", "update"],
]) {
  test(`${dryRunCommand} --dry-run writes the plan, and ${applyCommand} installs the planned version after the tag moves and deletes the plan`, async () => {
    await inProject(async ({ root, release, cli }) => {
      const before = await snapshotDirectory(root);

      const preview = await cli([dryRunCommand, "--dry-run", "--yes", "--no-install"]);

      assert.equal(preview.code, 0, preview.stderr);
      // ADR-0024: the plan is the dry run's only write.
      await assertOnlyApplyPlanWritten(
        before,
        await snapshotDirectory(root),
        expectedApplyPlan({
          recipe,
          artifacts: [{ id: GOAL, version: "0.1.0", tag: "latest", integrity: INTEGRITY }],
          packageCopies: [{ id: GOAL, version: "0.1.0", hash: await payloadOnlyCopyHash(GOAL) }],
        }),
        root,
      );
      assert.match(
        preview.stdout,
        /Calavera wrote only \.calavera\/tmp\/apply-plan\.json, which the next apply uses to install the artifact versions shown, and \.calavera\/tmp\/\.gitignore, which keeps that folder out of Git\./,
      );

      await release("0.2.0");
      const applied = await cli([applyCommand, "--yes", "--no-install"]);

      assert.equal(applied.code, 0, applied.stderr);
      assert.deepEqual(await lockedVersions(root), [{ id: GOAL, version: "0.1.0" }]);
      assert.equal(await exists(join(root, APPLY_PLAN_PATH)), false);
      assert.match(
        applied.stdout,
        /Removed \.calavera\/tmp\/apply-plan\.json, the plan the dry run wrote\./,
      );
    });
  });
}

test("apply without a dry run resolves the tag as before (#605)", async () => {
  await inProject(async ({ root, cli }) => {
    const applied = await cli(["apply", "--yes", "--no-install"]);

    assert.equal(applied.code, 0, applied.stderr);
    assert.deepEqual(await lockedVersions(root), [{ id: GOAL, version: "0.1.0" }]);
  });
});

test("apply stops on a plan for a different recipe, names the dry run with the package manager's runner, and keeps the plan", async () => {
  await inProject(async ({ root, cli }) => {
    await cli(["apply", "--dry-run", "--yes", "--no-install"]);
    const plan = await readFile(join(root, APPLY_PLAN_PATH));
    await writeFile(
      join(root, "calavera.config.json"),
      `${JSON.stringify({ ...recipe, ai: [...recipe.ai, { id: "skill-code-review" }] }, null, 2)}\n`,
    );
    const before = await snapshotDirectory(root);

    const applied = await cli(["apply", "--yes", "--no-install"]);

    assert.notEqual(applied.code, 0);
    assert.match(applied.stderr, /recipe was edited after the dry run/);
    assert.ok(
      applied.stderr.includes("Run npm create project-calavera apply -- --dry-run again"),
      applied.stderr,
    );
    assert.deepEqual(await readFile(join(root, APPLY_PLAN_PATH)), plan);
    assert.deepEqual(await snapshotDirectory(root), before);
  });
});

test("init --apply neither writes nor removes a plan, and init --apply --dry-run writes none", async () => {
  await inProject(
    async ({ root, cli }) => {
      const preview = await cli([
        "init",
        "--apply",
        "--dry-run",
        "--yes",
        "--no-install",
        "--profile",
        "minimal",
        "--package-manager",
        "npm",
        "--ai-artifact",
        GOAL,
      ]);
      assert.equal(preview.code, 0, preview.stderr);
      assert.equal(await exists(join(root, APPLY_PLAN_PATH)), false);

      // A plan an earlier apply --dry-run left, which init leaves as it is.
      const earlier = '{ "left": "by an earlier dry run" }\n';
      await mkdir(join(root, ".calavera/tmp"), { recursive: true });
      await writeFile(join(root, APPLY_PLAN_PATH), earlier);

      const applied = await cli([
        "init",
        "--apply",
        "--yes",
        "--no-install",
        "--profile",
        "minimal",
        "--package-manager",
        "npm",
        "--ai-artifact",
        GOAL,
      ]);

      assert.equal(applied.code, 0, applied.stderr);
      assert.deepEqual(await lockedVersions(root), [{ id: GOAL, version: "0.1.0" }]);
      assert.equal(await readFile(join(root, APPLY_PLAN_PATH), "utf8"), earlier);
    },
    { withRecipe: false },
  );
});
