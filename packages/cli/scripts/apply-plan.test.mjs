// ADR-0024 (#613): when the recipe selects an artifact, the dry run of `apply` and `update`, and
// the MCP tool `dry_run_apply`, write the apply plan, `.calavera/tmp/apply-plan.json`, and the
// `.gitignore` of its folder (ADR-0030, Decision 9). The plan records the hash of the recipe the
// dry run planned, the digest of `.calavera/artifacts.lock.json`, and the version, tag, and
// integrity of each unlocked artifact the dry run would install. `apply`, `update`, and
// `apply_recipe` read the plan, stop and ask for a new dry run when the recipe or the lock changed,
// install exactly the planned versions, and refuse other bytes for them (#1364).
// Apply keeps the plan until its artifact transaction commits and deletes it then. These tests run
// the MCP tools, which pass the plan option to the shared core as the CLI does; the CLI pair runs
// in apply-plan-cli.test.mjs.
import assert from "node:assert/strict";
import fsPromises, {
  lstat,
  mkdir,
  mkdtempDisposable,
  readFile,
  readdir,
  readlink,
  realpath,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { applyRecipe } from "../src/index.js";
import { callMcpTool, createMcpServer } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import {
  APPLY_PLAN_PATH,
  assertOnlyApplyPlanWritten,
  expectedApplyPlan,
  payloadOnlyCopyHash,
  snapshotDirectory as snapshot,
  startManaged,
} from "./project-snapshot.mjs";
import { createTemporaryFixture, json, plainViteManifest } from "./vite-plus-fixtures.mjs";

const LOCK_PATH = ".calavera/artifacts.lock.json";
const INTEGRITY = `sha512-${"a".repeat(86)}==`;
const CHANGED_INTEGRITY = `sha512-${"b".repeat(86)}==`;
const MIRROR = { origin: "https://mirror.example:8443", source: "project .npmrc" };
const GOAL = "skill-project-goal";
const HOOK = "hook-block-dangerous-commands";

/** @param {string[]} ids */
function recipeWith(ids) {
  return { ...buildRecipe("minimal", [], "npm"), ai: ids.map((id) => ({ id })) };
}

/**
 * The registry stand-in with versions a test can move between calls. A request for an exact
 * version gets `pinned.integrity` when set, as a mirror that serves other bytes would, and fails
 * when `pinned.unavailable` is set. `extracted` lists each artifact it downloads, and `onResolve`
 * runs before each answer.
 *
 * @param {Map<string, string>} releases
 */
function movingRegistry(releases) {
  const registry = stubRegistry(releases, { registry: MIRROR });
  /** @type {{ integrity?: string, unavailable?: boolean }} */
  const pinned = {};
  /** @type {string[]} */
  const extracted = [];
  const state = {
    ...registry,
    pinned,
    extracted,
    /** @type {(() => Promise<void>) | undefined} */
    onResolve: undefined,
    resolve: async (/** @type {Parameters<typeof registry.resolve>[0]} */ request) => {
      await state.onResolve?.();
      if (request.version && pinned.unavailable) {
        throw Object.assign(new Error(`No matching version found for ${request.id}.`), {
          code: "ETARGET",
        });
      }
      const resolution = await registry.resolve(request);
      return request.version && pinned.integrity
        ? { ...resolution, integrity: pinned.integrity }
        : resolution;
    },
    extract: async (
      /** @type {Parameters<typeof registry.extract>[0]} */ resolution,
      /** @type {string} */ destination,
    ) => {
      extracted.push(resolution.artifact.id);
      return registry.extract(resolution, destination);
    },
  };
  return state;
}

/**
 * Runs `callback` in a new project that holds only a package.json.
 *
 * @param {(project: string) => Promise<void>} callback
 */
async function inProject(callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-apply-plan-"));
  const originalDirectory = process.cwd();
  process.chdir(project.path);
  try {
    await writeFile(
      "package.json",
      `${JSON.stringify({ name: "fixture", scripts: {} }, null, 2)}\n`,
    );
    await callback(process.cwd());
  } finally {
    process.chdir(originalDirectory);
  }
}

async function planBytes() {
  return readFile(APPLY_PLAN_PATH);
}

async function readLock() {
  return JSON.parse(await readFile(LOCK_PATH, "utf8"));
}

async function exists(/** @type {string} */ path) {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

/** @param {{ id: string, version: string }[]} entries */
function idsAndVersions(entries) {
  return entries.map(({ id, version }) => ({ id, version }));
}

/** @param {string} version */
function planned(version, id = GOAL) {
  return { id, version, tag: "latest", integrity: INTEGRITY };
}

test("dry_run_apply writes the plan, and apply_recipe installs the planned version after the tag moves and deletes the plan", async () => {
  await inProject(async (project) => {
    await startManaged();
    const releases = new Map([[GOAL, "0.1.0"]]);
    const registry = movingRegistry(releases);
    const recipe = recipeWith([GOAL]);
    const before = await snapshot();

    const preview = await callMcpTool("dry_run_apply", { recipe }, registry);

    // ADR-0024: the plan is the only write, with the recipe's hash, no lock, and the version shown.
    await assertOnlyApplyPlanWritten(
      before,
      await snapshot(),
      expectedApplyPlan({
        recipe: preview.result.recipe,
        artifacts: [planned("0.1.0")],
        packageCopies: [{ id: GOAL, version: "0.1.0", hash: await payloadOnlyCopyHash(GOAL) }],
      }),
    );
    assert.equal(preview.result.planPath, join(project, APPLY_PLAN_PATH));
    assert.match(preview.approvalBoundary, /wrote only .*apply-plan\.json/);
    assert.match(preview.approvalBoundary, /apply_recipe installs exactly the artifact versions/);
    assert.doesNotMatch(preview.approvalBoundary, /No files were changed/);

    releases.set(GOAL, "0.2.0");
    registry.requests.length = 0;
    const applied = await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry);

    assert.deepEqual(idsAndVersions(applied.result.autoInstalledArtifacts), [
      { id: GOAL, version: "0.1.0" },
    ]);
    assert.deepEqual(idsAndVersions((await readLock()).artifacts), [
      { id: GOAL, version: "0.1.0" },
    ]);
    assert.deepEqual(registry.requests, [{ id: GOAL, version: "0.1.0" }]);
    assert.equal(applied.result.consumedPlanPath, join(project, APPLY_PLAN_PATH));
    assert.equal(applied.result.removedPlanPath, undefined);
    assert.equal(await exists(APPLY_PLAN_PATH), false, "apply deletes the plan it installed from");
    // The plan's removal is its own field, so the dry run and the apply report the same changes.
    assert.deepEqual(
      applied.result.changes.map(({ path }) => path),
      preview.result.changes.map(({ path }) => path),
    );
  });
});

test("a dry run without artifacts writes no plan, deletes an earlier plan and leftover temporary plan files, and writes nothing else", async () => {
  await inProject(async (project) => {
    await startManaged();
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    await callMcpTool("dry_run_apply", { recipe: recipeWith([GOAL]) }, registry);
    const leftover = ".calavera/tmp/apply-plan.json.4242-deadbeef.tmp";
    const unrelated = ".calavera/tmp/apply-plan.json.keep";
    await writeFile(leftover, "{");
    await writeFile(unrelated, "kept\n");
    const withoutArtifacts = recipeWith([]);
    const before = await snapshot();

    const preview = await callMcpTool("dry_run_apply", { recipe: withoutArtifacts }, registry);

    // ADR-0031, Decision 5: only the earlier plan and what a stopped dry run left of one go.
    const { [APPLY_PLAN_PATH]: earlierPlan, [leftover]: _leftover, ...others } = before;
    assert.ok(earlierPlan);
    assert.deepEqual(await snapshot(), others, "the dry run changed something else");
    assert.equal(preview.result.planPath, undefined);
    assert.equal(preview.result.removedPlanPath, join(project, APPLY_PLAN_PATH));
    assert.match(preview.approvalBoundary, /deleted .*apply-plan\.json/);
    assert.doesNotMatch(preview.approvalBoundary, /No files were changed/);

    const applied = await callMcpTool(
      "apply_recipe",
      { recipe: withoutArtifacts, noInstall: true },
      registry,
    );

    assert.equal(applied.result.removedPlanPath, undefined);
    assert.equal(applied.result.consumedPlanPath, undefined);
    assert.equal(await exists(leftover), false, "a leftover temporary plan file is removed");
    assert.equal(await readFile(unrelated, "utf8"), "kept\n", "a file that does not match stays");
    assert.equal(
      applied.result.changes.some(({ path }) => path === APPLY_PLAN_PATH),
      false,
      "the removed plan is not a change",
    );
  });
});

test("a dry run with every artifact locked writes a plan with no artifacts and the lock's digest, and apply deletes it after its last write", async () => {
  await inProject(async (project) => {
    await startManaged();
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    const recipe = recipeWith([GOAL]);
    await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry);
    const before = await snapshot();

    const preview = await callMcpTool("dry_run_apply", { recipe }, registry);

    await assertOnlyApplyPlanWritten(
      before,
      await snapshot(),
      expectedApplyPlan({ recipe: preview.result.recipe, lock: await readFile(LOCK_PATH) }),
    );

    const applied = await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry);

    assert.equal(applied.result.consumedPlanPath, join(project, APPLY_PLAN_PATH));
    assert.equal(await exists(APPLY_PLAN_PATH), false);
    assert.deepEqual(await snapshot(), before, "deleting the plan is apply's only change here");
  });
});

/**
 * Asserts that `run` stops apply on the plan before anything is written, that the plan stays byte
 * for byte, and that the error names the plan and the dry run to run again.
 *
 * @param {() => Promise<unknown>} run
 * @param {RegExp[]} patterns What the error says besides the plan and the remedy.
 */
async function assertStopsOnPlan(run, patterns) {
  const before = await snapshot();
  await assert.rejects(run, (/** @type {Error} */ error) => {
    assert.ok(error.message.includes(APPLY_PLAN_PATH), error.message);
    assert.match(error.message, /dry_run_apply/);
    for (const pattern of patterns) assert.match(error.message, pattern);
    return true;
  });
  assert.deepEqual(await snapshot(), before, "apply wrote something before it stopped");
}

test("a plan for a different recipe stops apply_recipe before it writes anything, lists the causes, and stays", async () => {
  await inProject(async () => {
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    await callMcpTool("dry_run_apply", { recipe: recipeWith([GOAL]) }, registry);

    await assertStopsOnPlan(
      () =>
        callMcpTool(
          "apply_recipe",
          { recipe: recipeWith([GOAL, HOOK]), noInstall: true },
          registry,
        ),
      [/recipe was edited after the dry run/, /--config/, /result\.recipe/, /delete/],
    );
  });
});

test("a plan for a different lock stops apply_recipe before it writes anything, names the causes, and stays", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    const recipe = recipeWith([GOAL]);
    await callMcpTool("dry_run_apply", { recipe }, registry);
    await writeFile("calavera.config.json", `${JSON.stringify(recipe, null, 2)}\n`);
    const plan = await planBytes();

    // artifacts install and artifacts update neither read nor delete a plan.
    await runArtifactCommand(
      { config: "calavera.config.json", dryRun: false, artifactAction: "install" },
      registry,
    );
    assert.deepEqual(await planBytes(), plan, "artifacts install leaves the plan alone");

    await assertStopsOnPlan(
      () => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry),
      [/artifacts\.lock\.json/, /artifacts install/, /git pull/, /init --apply/],
    );
  });
});

for (const [name, damage, reason] of /** @type {const} */ ([
  ["text that is not JSON", (/** @type {string} */ path) => writeFile(path, "{"), /JSON/],
  [
    "another schema version",
    async (/** @type {string} */ path) => {
      const plan = JSON.parse(await readFile(path, "utf8"));
      await writeFile(path, JSON.stringify({ ...plan, schemaVersion: 5 }));
    },
    /schemaVersion 5/,
  ],
  [
    "artifacts other than the recipe's unlocked selections",
    async (/** @type {string} */ path) => {
      const plan = JSON.parse(await readFile(path, "utf8"));
      await writeFile(path, JSON.stringify({ ...plan, artifacts: [] }));
    },
    /skill-project-goal/,
  ],
]))
  test(`a plan with ${name} stops apply_recipe before it writes anything and stays`, async () => {
    await inProject(async () => {
      const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
      const recipe = recipeWith([GOAL]);
      await callMcpTool("dry_run_apply", { recipe }, registry);
      await damage(APPLY_PLAN_PATH);

      await assertStopsOnPlan(
        () => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry),
        [reason],
      );
    });
  });

test("a symbolic link at the plan's path is replaced by the dry run, and refused and kept by apply_recipe, with its target unchanged", async () => {
  await inProject(async () => {
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    const recipe = recipeWith([GOAL]);
    await mkdir(".calavera/tmp", { recursive: true });
    await writeFile("target.json", "the link's target\n");
    await symlink("../../target.json", APPLY_PLAN_PATH);

    await callMcpTool("dry_run_apply", { recipe }, registry);

    assert.equal((await lstat(APPLY_PLAN_PATH)).isFile(), true, "the dry run replaced the link");
    assert.equal(await readFile("target.json", "utf8"), "the link's target\n");

    await rm(APPLY_PLAN_PATH);
    await symlink("../../target.json", APPLY_PLAN_PATH);
    await assertStopsOnPlan(
      () => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry),
      [/symbolic link/],
    );
    assert.equal(await readlink(APPLY_PLAN_PATH), "../../target.json", "a link stays a link");
    assert.equal(await readFile("target.json", "utf8"), "the link's target\n");
  });
});

// Merge-gate review of PR #1456: a dry run cannot replace a folder, so the remedy is to delete it.
test("a folder at the plan's path stops apply_recipe with a remedy that deletes it, and stays", async () => {
  await inProject(async () => {
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    const recipe = recipeWith([GOAL]);
    await mkdir(APPLY_PLAN_PATH, { recursive: true });

    await assertStopsOnPlan(
      () => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry),
      [/is not a regular file/, /A dry run cannot replace it/, /Delete it, then run/],
    );
    assert.equal((await lstat(APPLY_PLAN_PATH)).isDirectory(), true, "the folder stays");
  });
});

test("a planned version the registry serves with other bytes stops apply_recipe before it downloads anything, and the plan stays (#1364)", async () => {
  await inProject(async () => {
    const releases = new Map([[GOAL, "0.1.0"]]);
    const registry = movingRegistry(releases);
    const recipe = recipeWith([GOAL]);
    await callMcpTool("dry_run_apply", { recipe }, registry);
    const plan = await planBytes();
    registry.pinned.integrity = CHANGED_INTEGRITY;
    registry.extracted.length = 0;

    await assert.rejects(
      () => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry),
      (/** @type {Error} */ error) => {
        assert.ok(error.message.includes("@schalkneethling/calavera-skill-project-goal@0.1.0"));
        assert.ok(error.message.includes(INTEGRITY));
        assert.ok(error.message.includes(CHANGED_INTEGRITY));
        assert.ok(error.message.includes(MIRROR.origin));
        assert.match(error.message, /run dry_run_apply again/);
        assert.ok(!error.message.includes("artifacts install --dry-run"));
        return true;
      },
    );
    assert.deepEqual(registry.extracted, []);
    assert.deepEqual(await planBytes(), plan, "the plan stays, so a retry meets the same check");
    assert.equal(await exists(LOCK_PATH), false);
  });
});

test("a planned version the registry no longer serves stops apply_recipe with the artifact and the version named, and the plan stays", async () => {
  await inProject(async () => {
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    const recipe = recipeWith([GOAL]);
    await callMcpTool("dry_run_apply", { recipe }, registry);
    const plan = await planBytes();
    registry.pinned.unavailable = true;

    await assert.rejects(
      () => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry),
      (/** @type {Error} */ error) => {
        assert.match(error.message, /skill-project-goal 0\.1\.0/);
        assert.match(error.message, /run dry_run_apply again/);
        return true;
      },
    );
    assert.deepEqual(await planBytes(), plan);
    assert.equal(await exists(LOCK_PATH), false);
  });
});

/**
 * Makes every write of `package.json` fail, which apply does after its artifact transaction.
 *
 * @param {import("node:test").TestContext} t
 */
function failPackageJSONWrite(t) {
  const write = fsPromises.writeFile;
  t.mock.method(fsPromises, "writeFile", (/** @type {Parameters<typeof write>} */ ...args) =>
    String(args[0]).endsWith("package.json")
      ? Promise.reject(new Error("EROFS: read-only file system"))
      : write(...args),
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

test("apply_recipe deletes the plan right after its artifact transaction commits, so a later failure leaves no plan", async (t) => {
  await inProject(async () => {
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    const recipe = recipeWith([GOAL]);
    await callMcpTool("dry_run_apply", { recipe }, registry);
    failPackageJSONWrite(t);

    await assert.rejects(
      () => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry),
      /EROFS/,
    );

    assert.deepEqual(idsAndVersions((await readLock()).artifacts), [
      { id: GOAL, version: "0.1.0" },
    ]);
    assert.equal(await exists(APPLY_PLAN_PATH), false);
  });
});

test("apply_recipe leaves a plan whose bytes changed after it read them", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    const recipe = recipeWith([GOAL]);
    await callMcpTool("dry_run_apply", { recipe }, registry);
    const newer = `${(await planBytes()).toString("utf8")}\n`;
    registry.onResolve = async () => {
      // A dry run that runs at the same time replaces the plan after apply read it.
      await writeFile(APPLY_PLAN_PATH, newer);
    };

    const applied = await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry);

    assert.equal(applied.result.consumedPlanPath, undefined);
    assert.equal(await readFile(APPLY_PLAN_PATH, "utf8"), newer);
  });
});

test("a plan left by an apply stopped between its commit and the deletion stops the next apply_recipe", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    const recipe = recipeWith([GOAL]);
    await callMcpTool("dry_run_apply", { recipe }, registry);
    const plan = await planBytes();
    await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry);
    // As if the process had been killed after the commit and before the deletion.
    await mkdir(".calavera/tmp", { recursive: true });
    await writeFile(APPLY_PLAN_PATH, plan);

    await assertStopsOnPlan(
      () => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry),
      [/stopped before it could delete the plan/],
    );
  });
});

/**
 * Makes the commit of `skill-code-review` fail part way, and the rollback after it fail too, so
 * the transaction stays pending, as a process killed during the commit leaves it.
 *
 * @param {import("node:test").TestContext} t
 */
function leaveTransactionPending(t) {
  const rename = fsPromises.rename;
  // The commit fails at its move into .agents/skills/code-review. The rollback then fails as it
  // moves the package folder aside into the transaction folder (#612), which it does before it
  // restores or removes any target.
  t.mock.method(fsPromises, "rename", (/** @type {string} */ from, /** @type {string} */ to) =>
    String(to).endsWith(join(".agents", "skills", "code-review"))
      ? Promise.reject(new Error("ENOSPC: no space left on device"))
      : String(from).endsWith(join(".calavera", "packages", "skill-code-review", "0.3.0"))
        ? Promise.reject(new Error("EBUSY: resource busy"))
        : rename(from, to),
  );
  syncBuiltinESMExports();
  return () => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  };
}

test("apply_recipe rolls back a transaction interrupted during its commit before the plan check, and the plan then matches", async (t) => {
  await inProject(async () => {
    await startManaged();
    const releases = new Map([["skill-code-review", "0.3.0"]]);
    const registry = movingRegistry(releases);
    const recipe = recipeWith(["skill-code-review"]);
    await callMcpTool("dry_run_apply", { recipe }, registry);
    const restore = leaveTransactionPending(t);
    await assert.rejects(() => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry));
    restore();
    await stat(".calavera/artifact-transaction.json");
    releases.set("skill-code-review", "0.4.0");

    const applied = await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry);

    assert.deepEqual(idsAndVersions(applied.result.autoInstalledArtifacts), [
      { id: "skill-code-review", version: "0.3.0" },
    ]);
    assert.equal(typeof applied.result.consumedPlanPath, "string");
  });
});

test("apply_recipe that rolls back a transaction and then stops says that it rolled back, not that it wrote nothing", async (t) => {
  await inProject(async () => {
    const registry = movingRegistry(new Map([["skill-code-review", "0.3.0"]]));
    const recipe = recipeWith(["skill-code-review"]);
    await callMcpTool("dry_run_apply", { recipe }, registry);
    const restore = leaveTransactionPending(t);
    await assert.rejects(() => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry));
    restore();

    await assert.rejects(
      () =>
        callMcpTool(
          "apply_recipe",
          { recipe: recipeWith(["skill-code-review", HOOK]), noInstall: true },
          registry,
        ),
      (/** @type {Error} */ error) => {
        assert.match(error.message, /rolled back an interrupted artifact transaction/);
        assert.doesNotMatch(error.message, /before writing anything(?! else)/);
        assert.ok(error.message.includes(APPLY_PLAN_PATH), "the plan refusal follows");
        return true;
      },
    );
    assert.equal(await exists(".calavera/artifact-transaction.json"), false);
  });
});

test("a refusal after a rollback keeps the refusal, with its code, as its cause", async (t) => {
  await inProject(async () => {
    const registry = movingRegistry(new Map([["skill-code-review", "0.3.0"]]));
    const recipe = recipeWith(["skill-code-review"]);
    await callMcpTool("dry_run_apply", { recipe }, registry);
    const restore = leaveTransactionPending(t);
    await assert.rejects(() => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry));
    restore();
    registry.pinned.integrity = CHANGED_INTEGRITY;

    await assert.rejects(
      () => callMcpTool("apply_recipe", { recipe, noInstall: true }, registry),
      (/** @type {Error} */ error) => {
        assert.match(error.message, /^Apply first rolled back an interrupted artifact transaction/);
        // The install step's wrapper, then the integrity refusal with its code (#1364).
        const causes = [];
        for (let cause = error.cause; cause instanceof Error; cause = cause.cause)
          causes.push(cause);
        assert.ok(
          causes.some((cause) => /** @type {{ code?: string }} */ (cause).code === "EINTEGRITY"),
          "the refusal's code stays reachable",
        );
        return true;
      },
    );
  });
});

test("a plan an apply without artifacts cannot read is reported as a leftover and kept, and never stops it", async () => {
  await inProject(async (project) => {
    await startManaged();
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    await callMcpTool("dry_run_apply", { recipe: recipeWith([GOAL]) }, registry);
    await fsPromises.chmod(APPLY_PLAN_PATH, 0o000);
    try {
      const applied = await callMcpTool(
        "apply_recipe",
        { recipe: recipeWith([]), noInstall: true },
        registry,
      );
      assert.equal(applied.result.removedPlanPath, undefined);
      assert.deepEqual(
        applied.result.temporaryFolderLeftovers.map(({ path }) => path),
        [join(project, APPLY_PLAN_PATH)],
      );
      assert.match(
        applied.result.temporaryFolderLeftovers[0].reason,
        /could not read the plan an earlier dry run wrote \(EACCES\)/,
      );
    } finally {
      await fsPromises.chmod(APPLY_PLAN_PATH, 0o644);
    }
  });
});

/**
 * Makes writing the plan's temporary file fail.
 *
 * @param {import("node:test").TestContext} t
 */
function failPlanWrite(t) {
  const write = fsPromises.writeFile;
  t.mock.method(fsPromises, "writeFile", (/** @type {Parameters<typeof write>} */ ...args) =>
    /apply-plan\.json\..*\.tmp$/.test(String(args[0]))
      ? Promise.reject(Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" }))
      : write(...args),
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

test("a dry run that cannot write the plan fails, names the path and the cause, and leaves no temporary file or .calavera folder it created", async (t) => {
  await inProject(async (project) => {
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    const before = await snapshot();
    failPlanWrite(t);

    await assert.rejects(
      () => callMcpTool("dry_run_apply", { recipe: recipeWith([GOAL]) }, registry),
      (/** @type {Error} */ error) => {
        assert.ok(error.message.includes(join(project, APPLY_PLAN_PATH)), error.message);
        assert.match(error.message, /EACCES/);
        return true;
      },
    );
    assert.deepEqual(await snapshot(), before);
  });
});

test("a dry run that cannot write its plan, or that stops, leaves an earlier plan byte for byte", async (t) => {
  await inProject(async () => {
    const releases = new Map([[GOAL, "0.1.0"]]);
    const registry = movingRegistry(releases);
    const recipe = recipeWith([GOAL]);
    await callMcpTool("dry_run_apply", { recipe }, registry);
    const plan = await planBytes();
    releases.set(GOAL, "0.2.0");

    // A dry run that stops: an untracked file at the artifact's destination is a conflict.
    await mkdir(".agents/skills/project-goal", { recursive: true });
    await writeFile(".agents/skills/project-goal/SKILL.md", "my own skill\n");
    await assert.rejects(() => callMcpTool("dry_run_apply", { recipe }, registry));
    assert.deepEqual(await planBytes(), plan);
    await rm(".agents", { recursive: true });

    failPlanWrite(t);
    await assert.rejects(() => callMcpTool("dry_run_apply", { recipe }, registry), /EACCES/);
    assert.deepEqual(await planBytes(), plan);
    assert.deepEqual(
      (await readdir(".calavera/tmp")).filter((name) => name.endsWith(".tmp")),
      [],
      "no temporary plan file is left",
    );
  });
});

test("the next dry run and apply_recipe remove leftover temporary plan files and leave anything else", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    const recipe = recipeWith([GOAL]);
    await mkdir(".calavera/tmp", { recursive: true });
    await writeFile(".calavera/tmp/apply-plan.json.1-00000000.tmp", "{");
    await writeFile(".calavera/tmp/apply-plan.json.keep", "kept\n");
    await mkdir(".calavera/tmp/apply-plan.json.folder.tmp");

    await callMcpTool("dry_run_apply", { recipe }, registry);
    assert.equal(await exists(".calavera/tmp/apply-plan.json.1-00000000.tmp"), false);

    await writeFile(".calavera/tmp/apply-plan.json.2-00000000.tmp", "{");
    await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry);
    assert.equal(await exists(".calavera/tmp/apply-plan.json.2-00000000.tmp"), false);
    assert.equal(await readFile(".calavera/tmp/apply-plan.json.keep", "utf8"), "kept\n");
    assert.equal(
      (await stat(".calavera/tmp/apply-plan.json.folder.tmp")).isDirectory(),
      true,
      "only regular files are removed",
    );
  });
});

test("a linked .calavera stops apply --dry-run and dry_run_apply for a recipe with artifacts, and no plan is written", async () => {
  await inProject(async (project) => {
    await using outside = await mkdtempDisposable(join(tmpdir(), "calavera-apply-plan-outside-"));
    const registry = movingRegistry(new Map([[GOAL, "0.1.0"]]));
    const recipe = recipeWith([GOAL]);
    await writeFile("calavera.config.json", `${JSON.stringify(recipe, null, 2)}\n`);
    await symlink(outside.path, ".calavera");
    const before = await snapshot();
    const beforeOutside = await snapshot(outside.path);

    await assert.rejects(
      () => callMcpTool("dry_run_apply", { recipe }, registry),
      /symbolic link \.calavera/,
    );
    await assert.rejects(
      () =>
        applyRecipe({
          command: "apply",
          config: join(project, "calavera.config.json"),
          dryRun: true,
          json: true,
          noInstall: true,
          assumeYes: true,
        }),
      /symbolic link \.calavera/,
    );

    assert.deepEqual(await snapshot(), before);
    assert.deepEqual(await snapshot(outside.path), beforeOutside);
  });
});

test("dry_run_apply with create-here writes its plan in the working directory, and apply_recipe at the ancestor applies without it and leaves it", async () => {
  await using fixture = await createTemporaryFixture("apply-plan-ancestor", {
    "package.json": json(plainViteManifest),
  });
  const working = join(fixture.root, "sub");
  await mkdir(working);
  await mkdir(join(fixture.root, ".git"));
  const originalDirectory = process.cwd();
  process.chdir(working);
  try {
    const releases = new Map([[GOAL, "0.1.0"]]);
    const registry = movingRegistry(releases);
    const recipe = recipeWith([GOAL]);

    // Without a choice, and with abandon, the dry run plans nothing and writes no plan.
    for (const manifestChoice of [undefined, "abandon"]) {
      await callMcpTool("dry_run_apply", { recipe, manifestChoice }, registry);
      assert.equal(await exists(join(working, APPLY_PLAN_PATH)), false);
    }

    const preview = await callMcpTool(
      "dry_run_apply",
      { recipe, manifestChoice: "create-here" },
      registry,
    );
    assert.equal(preview.result.planPath, join(await realpath(working), APPLY_PLAN_PATH));
    const plan = await readFile(join(working, APPLY_PLAN_PATH));

    releases.set(GOAL, "0.2.0");
    const applied = await callMcpTool(
      "apply_recipe",
      { recipe, manifestChoice: "apply-at-ancestor", noInstall: true },
      registry,
    );

    assert.deepEqual(idsAndVersions(applied.result.autoInstalledArtifacts), [
      { id: GOAL, version: "0.2.0" },
    ]);
    assert.equal(applied.result.consumedPlanPath, undefined);
    assert.deepEqual(await readFile(join(working, APPLY_PLAN_PATH)), plan);
  } finally {
    process.chdir(originalDirectory);
  }
});

test("dry_run_apply with apply-at-ancestor writes its plan in the ancestor, and apply_recipe there installs from it", async () => {
  await using fixture = await createTemporaryFixture("apply-plan-at-ancestor", {
    "package.json": json(plainViteManifest),
  });
  const working = join(fixture.root, "sub");
  await mkdir(working);
  await mkdir(join(fixture.root, ".git"));
  const originalDirectory = process.cwd();
  process.chdir(working);
  try {
    const releases = new Map([[GOAL, "0.1.0"]]);
    const registry = movingRegistry(releases);
    const recipe = recipeWith([GOAL]);

    const preview = await callMcpTool(
      "dry_run_apply",
      { recipe, manifestChoice: "apply-at-ancestor" },
      registry,
    );
    assert.equal(preview.result.planPath, join(fixture.root, APPLY_PLAN_PATH));
    assert.equal(await exists(join(working, ".calavera")), false);

    releases.set(GOAL, "0.2.0");
    const applied = await callMcpTool(
      "apply_recipe",
      { recipe, manifestChoice: "apply-at-ancestor", noInstall: true },
      registry,
    );

    assert.deepEqual(idsAndVersions(applied.result.autoInstalledArtifacts), [
      { id: GOAL, version: "0.1.0" },
    ]);
    assert.equal(applied.result.consumedPlanPath, join(fixture.root, APPLY_PLAN_PATH));
    assert.equal(await exists(join(fixture.root, APPLY_PLAN_PATH)), false);
  } finally {
    process.chdir(originalDirectory);
  }
});

test("dry_run_apply advertises that it can write a file and contacts the registry (ADR-0024, Decision 6)", async () => {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer();
  const client = new Client({ name: "calavera-test-client", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    const dryRun = tools.find(({ name }) => name === "dry_run_apply");
    assert.deepEqual(dryRun?.annotations, {
      readOnlyHint: false,
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
    });
    assert.match(dryRun?.description ?? "", /\.calavera\/tmp\/apply-plan\.json/);
    const apply = tools.find(({ name }) => name === "apply_recipe");
    assert.match(apply?.description ?? "", /last dry_run_apply recorded/);
  } finally {
    await client.close();
    await server.close();
  }
});
