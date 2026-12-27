// #606: a successful install leaves no empty transaction or staging folder in the project. Each
// artifact transaction stages in a folder of its own inside `.calavera/.transactions`, and removes
// that folder when it is done; the parent folder, which only Calavera writes, goes too once it is
// empty. `.calavera/.staging` belongs to eject and to releases before #988, so no install creates it.
import assert from "node:assert/strict";
import fsPromises, { mkdir, mkdtempDisposable, readdir, stat, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import {
  TRANSACTION_PATH,
  TRANSACTION_ROOT,
  commitArtifactTransaction,
  recoverArtifactTransaction,
  runArtifactCommand,
} from "../src/artifact-lifecycle.js";
import { applyRecipeObject } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import { STAGING_ROOT } from "../src/staging-leftovers.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";

const WARNING = `Calavera could not remove ${TRANSACTION_ROOT} (EPERM). Remove it once it is empty and ${TRANSACTION_PATH} is gone.`;
const RECIPE = { ...buildRecipe("minimal", [], "npm"), ai: [{ id: "skill-code-review" }] };
const APPLY_OPTIONS = {
  json: true,
  noInstall: true,
  assumeYes: true,
  writeConfig: true,
  config: "calavera.config.json",
};

/** @param {() => Promise<void>} callback */
async function inProject(callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-transaction-folders-"));
  const originalDirectory = process.cwd();
  process.chdir(project.path);
  try {
    await writeFile(
      "package.json",
      `${JSON.stringify({ name: "fixture", scripts: {} }, null, 2)}\n`,
    );
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @param {string} path */
async function exists(path) {
  return stat(path).then(
    () => true,
    () => false,
  );
}

/** Asserts that neither Calavera folder for staging is left in the project. */
async function assertNoStagingFolders() {
  assert.equal(await exists(TRANSACTION_ROOT), false, `${TRANSACTION_ROOT} is removed`);
  assert.equal(await exists(STAGING_ROOT), false, `${STAGING_ROOT} is not created`);
}

/** @param {"install" | "update"} artifactAction */
function artifactCommand(artifactAction) {
  return runArtifactCommand(
    {
      config: "calavera.config.json",
      dryRun: false,
      artifactAction,
      ...(artifactAction === "update" ? { artifactId: "skill-code-review" } : {}),
    },
    stubRegistry(new Map([["skill-code-review", "0.3.0"]])),
  );
}

test("apply that installs an artifact leaves no empty transaction or staging folder", async () => {
  await inProject(async () => {
    await applyRecipeObject(
      RECIPE,
      APPLY_OPTIONS,
      stubRegistry(new Map([["skill-code-review", "0.3.0"]])),
    );

    assert.ok(await exists(".agents/skills/code-review"));
    await assertNoStagingFolders();
  });
});

for (const artifactAction of /** @type {const} */ (["install", "update"])) {
  test(`artifacts ${artifactAction} leaves no empty transaction or staging folder`, async () => {
    await inProject(async () => {
      await applyRecipeObject(
        buildRecipe("minimal", [], "npm"),
        APPLY_OPTIONS,
        stubRegistry(new Map()),
      );
      await writeFile("calavera.config.json", `${JSON.stringify(RECIPE, null, 2)}\n`);
      if (artifactAction === "update") await artifactCommand("install");

      await artifactCommand(artifactAction);

      assert.ok(await exists(".agents/skills/code-review"));
      await assertNoStagingFolders();
    });
  });
}

test("an install keeps a transaction folder that holds something it did not put there", async () => {
  await inProject(async () => {
    await applyRecipeObject(
      buildRecipe("minimal", [], "npm"),
      APPLY_OPTIONS,
      stubRegistry(new Map()),
    );
    await writeFile("calavera.config.json", `${JSON.stringify(RECIPE, null, 2)}\n`);
    await mkdir(join(TRANSACTION_ROOT, "other"), { recursive: true });

    await artifactCommand("install");

    assert.deepEqual(await readdir(TRANSACTION_ROOT), ["other"]);
  });
});

test("an install that fails before it commits leaves no empty transaction folder", async () => {
  await inProject(async () => {
    await applyRecipeObject(
      buildRecipe("minimal", [], "npm"),
      APPLY_OPTIONS,
      stubRegistry(new Map()),
    );
    await writeFile("calavera.config.json", `${JSON.stringify(RECIPE, null, 2)}\n`);
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]), {
      failFor: "skill-code-review",
      error: new Error("The registry is not reachable."),
    });

    await assert.rejects(
      runArtifactCommand(
        { config: "calavera.config.json", dryRun: false, artifactAction: "install" },
        registry,
      ),
      /not reachable/,
    );

    await assertNoStagingFolders();
  });
});

// Review of #606: a pending journal can keep its backups in .calavera/.transactions, so a folder
// that cannot be removed is named in a warning that says when removing it is safe, never as a
// leftover whose remedy is to remove it.
test("a transactions folder that cannot be removed gets one warning, no leftover, and the install finishes", async (t) => {
  await inProject(async () => {
    await applyRecipeObject(
      buildRecipe("minimal", [], "npm"),
      APPLY_OPTIONS,
      stubRegistry(new Map()),
    );
    await writeFile("calavera.config.json", `${JSON.stringify(RECIPE, null, 2)}\n`);
    const rmdir = fsPromises.rmdir;
    t.mock.method(fsPromises, "rmdir", (/** @type {string} */ path, ...rest) =>
      resolve(path) === resolve(TRANSACTION_ROOT)
        ? Promise.reject(
            Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }),
          )
        : rmdir(path, ...rest),
    );
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    const warn = t.mock.method(console, "warn", () => {});

    const result = await artifactCommand("install");

    assert.ok(await exists(".agents/skills/code-review"));
    assert.deepEqual(result.temporaryFolderLeftovers, []);
    assert.deepEqual(
      warn.mock.calls.map(({ arguments: args }) => args.join(" ")),
      [WARNING],
    );
  });
});

test("a rollback that cannot remove the emptied transactions folder warns, and still reports what it changed", async (t) => {
  await inProject(async () => {
    const root = resolve(TRANSACTION_ROOT, "t");
    await mkdir(join(root, "records"), { recursive: true });
    await writeFile(join(root, "records", "gitignore"), "node_modules/\n");
    // The commit moves the file into place, then stops before it removes its journal.
    const rm = fsPromises.rm;
    t.mock.method(fsPromises, "rm", (/** @type {string} */ path, ...rest) =>
      resolve(path) === resolve(TRANSACTION_PATH)
        ? Promise.reject(new Error("stopped"))
        : rm(path, ...rest),
    );
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    await assert.rejects(
      commitArtifactTransaction(root, [
        { staged: join(root, "records", "gitignore"), target: resolve(".gitignore") },
      ]),
      /stopped/,
    );
    t.mock.restoreAll();
    const rmdir = fsPromises.rmdir;
    t.mock.method(fsPromises, "rmdir", (/** @type {string} */ path, ...rest) =>
      resolve(path) === resolve(TRANSACTION_ROOT)
        ? Promise.reject(
            Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }),
          )
        : rmdir(path, ...rest),
    );
    syncBuiltinESMExports();
    const warn = t.mock.method(console, "warn", () => {});

    const report = await recoverArtifactTransaction();

    assert.deepEqual(report, { restored: [], removed: [".gitignore"] });
    const warnings = warn.mock.calls.map(({ arguments: args }) => args.join(" "));
    assert.deepEqual(warnings, [WARNING]);
  });
});

// CodeRabbit review of #1469: in artifacts install, a cache block that fails stops the command
// before the install's own cleanup runs, so the cache block removes the empty folder itself.
test("artifacts install whose cache block fails before it commits leaves no empty transaction folder", async (t) => {
  await inProject(async () => {
    await applyRecipeObject(
      buildRecipe("minimal", [], "npm"),
      APPLY_OPTIONS,
      stubRegistry(new Map()),
    );
    await writeFile("calavera.config.json", `${JSON.stringify(RECIPE, null, 2)}\n`);
    const writeFileOriginal = fsPromises.writeFile;
    t.mock.method(fsPromises, "writeFile", (/** @type {string} */ path, ...rest) =>
      String(path).endsWith(join("records", "state.json"))
        ? Promise.reject(new Error("ENOSPC: no space left on device"))
        : writeFileOriginal(path, ...rest),
    );
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });

    await assert.rejects(artifactCommand("install"), /ENOSPC/);

    await assertNoStagingFolders();
  });
});
