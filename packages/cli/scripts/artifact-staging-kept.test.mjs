// #1282: an artifact transaction stages its files, and the backups of the files it replaces, in a
// staging folder inside `.calavera/.transactions`. When a commit stops part way and its own
// rollback fails too, the journal stays pending and names those backups, so the staging folder must
// stay for the next command's rollback. In every other failure the staging folder holds nothing a
// rollback needs, so it is removed. Two catch blocks decide this, one in the commit of the cache
// block and one in the install, and these tests pin both.
import assert from "node:assert/strict";
import fsPromises, {
  mkdir,
  mkdtempDisposable,
  readdir,
  readFile,
  stat,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import test from "node:test";

import {
  LOCK_PATH,
  STATE_PATH,
  TRANSACTION_PATH,
  TRANSACTION_ROOT,
  prepareArtifactSources,
  runArtifactCommand,
} from "../src/artifact-lifecycle.js";
import { applyRecipeObject } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";

const RECIPE = { ...buildRecipe("minimal", [], "npm"), ai: [{ id: "skill-code-review" }] };

/** @param {() => Promise<void>} callback */
async function inProject(callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-staging-kept-"));
  const originalDirectory = process.cwd();
  process.chdir(project.path);
  try {
    await writeFile(
      "package.json",
      `${JSON.stringify({ name: "fixture", scripts: {} }, null, 2)}\n`,
    );
    // An applied project, so the cache block replaces .gitignore and the state, and the install
    // replaces the state: each commit then has a backup to keep when it stops part way.
    await applyRecipeObject(
      buildRecipe("minimal", [], "npm"),
      {
        json: true,
        noInstall: true,
        assumeYes: true,
        writeConfig: true,
        config: "calavera.config.json",
      },
      stubRegistry(new Map()),
    );
    await writeFile("calavera.config.json", `${JSON.stringify(RECIPE, null, 2)}\n`);
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/**
 * Runs `artifacts install`, which commits the cache block and then the install, each in its own
 * transaction.
 *
 * @param {ReturnType<typeof stubRegistry>} [registry]
 */
function install(registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]))) {
  return runArtifactCommand(
    { config: "calavera.config.json", dryRun: false, artifactAction: "install" },
    registry,
  );
}

/** The names inside `.calavera/.transactions`, or none when the folder is gone. */
async function stagingFolders() {
  try {
    return await readdir(TRANSACTION_ROOT);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code === "ENOENT") return [];
    throw error;
  }
}

/** @param {string} path */
async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Replaces the fs/promises method `name` for the rest of the test with `replacement`, which gets
 * the original method as its last argument.
 *
 * @param {import("node:test").TestContext} t
 * @param {"rename" | "writeFile"} name
 * @param {(...args: any[]) => Promise<void>} replacement
 */
function replaceFsMethod(t, name, replacement) {
  const original = fsPromises[name];
  t.mock.method(fsPromises, name, (/** @type {any[]} */ ...args) => replacement(...args, original));
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

/**
 * Stops the commit when it moves a staged file onto `target`, after it has moved the files before
 * it. `artifacts install` leaves such a transaction pending, for the next command to roll back.
 *
 * @param {import("node:test").TestContext} t
 * @param {string} target
 */
function stopCommitAt(t, target) {
  replaceFsMethod(t, "rename", (from, to, rename) =>
    String(to).endsWith(target) && String(from).includes(`${sep}.transactions${sep}`)
      ? Promise.reject(new Error("ENOSPC: no space left on device"))
      : rename(from, to),
  );
}

/**
 * Stops commit number `nth` of the command before its journal is written, so the commit started
 * but left no journal. The journal is written to a temporary file beside it first.
 *
 * @param {import("node:test").TestContext} t
 * @param {number} nth
 */
function stopJournalWrite(t, nth) {
  let writes = 0;
  replaceFsMethod(t, "writeFile", (path, ...rest) => {
    const writeFile = rest.pop();
    const journal = String(path).startsWith(`${resolve(TRANSACTION_PATH)}.`);
    return journal && ++writes === nth
      ? Promise.reject(new Error("ENOSPC: no space left on device"))
      : writeFile(path, ...rest);
  });
}

/** A journal that another command wrote, with the staging folder it names. */
async function writeForeignJournal() {
  const root = resolve(TRANSACTION_ROOT, "other");
  await mkdir(join(root, "backups"), { recursive: true });
  const text = `${JSON.stringify({
    schemaVersion: 1,
    transactionRoot: root,
    operations: [
      {
        staged: join(root, "staged"),
        target: resolve(".agents/skills/foreign"),
        backup: join(root, "backups/0"),
        hadTarget: false,
      },
    ],
  })}\n`;
  await writeFile(TRANSACTION_PATH, text);
  return text;
}

/**
 * Asserts that the pending journal is the one of the commit that moves a staged file onto
 * `target`, and that its staging folder exists and holds the backup of each target the commit
 * replaced, so the next command's rollback can restore them.
 *
 * @param {string} target
 */
async function assertStagingKeptForRollback(target) {
  const journal = JSON.parse(await readFile(TRANSACTION_PATH, "utf8"));
  assert.ok(
    journal.operations.some((/** @type {any} */ operation) => operation.target === resolve(target)),
    `the pending journal is the one of the commit that writes ${target}`,
  );
  assert.ok(await exists(journal.transactionRoot), "the staging folder stays");
  const replaced = journal.operations.filter((/** @type {any} */ { hadTarget }) => hadTarget);
  assert.ok(replaced.length > 0, "the commit had replaced a file before it stopped");
  for (const { backup } of replaced) {
    assert.ok(await exists(backup), `the backup ${backup} stays`);
  }
}

test("the cache block keeps its staging folder when its commit stops part way", async (t) => {
  await inProject(async () => {
    stopCommitAt(t, STATE_PATH);

    await assert.rejects(install(), /ENOSPC/);

    // Only the cache block's commit writes .gitignore.
    await assertStagingKeptForRollback(".gitignore");
  });
});

test("the cache block removes its staging folder when its commit stops before it writes the journal", async (t) => {
  await inProject(async () => {
    stopJournalWrite(t, 1);

    await assert.rejects(install(), /ENOSPC/);

    assert.equal(await exists(TRANSACTION_PATH), false);
    assert.deepEqual(await stagingFolders(), []);
  });
});

test("the cache block removes its staging folder when it fails before the commit starts", async (t) => {
  await inProject(async () => {
    replaceFsMethod(t, "writeFile", (path, ...rest) => {
      const writeFile = rest.pop();
      return String(path).endsWith(join("records", "state.json"))
        ? Promise.reject(new Error("ENOSPC: no space left on device"))
        : writeFile(path, ...rest);
    });

    await assert.rejects(install(), /ENOSPC/);

    assert.deepEqual(await stagingFolders(), []);
  });
});

test("the cache block removes its own staging folder, and keeps another command's journal, when it fails before the commit starts", async (t) => {
  await inProject(async () => {
    /** @type {string | undefined} */
    let foreignJournal;
    replaceFsMethod(t, "writeFile", async (path, ...rest) => {
      const writeFile = rest.pop();
      if (!String(path).endsWith(join("records", "state.json"))) return writeFile(path, ...rest);
      // Another command, which no longer sees the lock, records its transaction now.
      t.mock.restoreAll();
      syncBuiltinESMExports();
      foreignJournal = await writeForeignJournal();
      throw new Error("ENOSPC: no space left on device");
    });

    await assert.rejects(install(), /ENOSPC/);

    assert.equal(await readFile(TRANSACTION_PATH, "utf8"), foreignJournal);
    assert.deepEqual(await stagingFolders(), ["other"]);
  });
});

test("the cache block removes its staging folder when its commit stops at another command's journal", async (t) => {
  await inProject(async () => {
    /** @type {string | undefined} */
    let foreignJournal;
    replaceFsMethod(t, "writeFile", async (path, ...rest) => {
      const writeFile = rest.pop();
      await writeFile(path, ...rest);
      if (String(path).endsWith(join("records", "state.json"))) {
        t.mock.restoreAll();
        syncBuiltinESMExports();
        foreignJournal = await writeForeignJournal();
      }
    });

    await assert.rejects(install(), /did not create/);

    assert.equal(await readFile(TRANSACTION_PATH, "utf8"), foreignJournal);
    assert.deepEqual(await stagingFolders(), ["other"]);
  });
});

test("the install removes its staging folder when its commit stops at another command's journal", async (t) => {
  await inProject(async () => {
    /** @type {string | undefined} */
    let foreignJournal;
    let stagedStates = 0;
    replaceFsMethod(t, "writeFile", async (path, ...rest) => {
      const writeFile = rest.pop();
      await writeFile(path, ...rest);
      // The cache block stages the first state, and the install the second.
      if (String(path).endsWith(join("records", "state.json")) && ++stagedStates === 2) {
        t.mock.restoreAll();
        syncBuiltinESMExports();
        foreignJournal = await writeForeignJournal();
      }
    });

    await assert.rejects(install(), /did not create/);

    assert.equal(await readFile(TRANSACTION_PATH, "utf8"), foreignJournal);
    assert.deepEqual(await stagingFolders(), ["other"]);
  });
});

test("the install keeps its staging folder when its commit stops part way", async (t) => {
  await inProject(async () => {
    stopCommitAt(t, LOCK_PATH);

    await assert.rejects(install(), /ENOSPC/);

    // Only the install's commit writes the lock.
    await assertStagingKeptForRollback(LOCK_PATH);
  });
});

test("the install removes its staging folder when its commit stops before it writes the journal", async (t) => {
  await inProject(async () => {
    // The cache block's commit writes the first journal.
    stopJournalWrite(t, 2);

    await assert.rejects(install(), /ENOSPC/);

    assert.equal(await exists(TRANSACTION_PATH), false);
    assert.deepEqual(await stagingFolders(), []);
  });
});

test("the install removes its staging folder when it fails before the commit starts", async () => {
  await inProject(async () => {
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]), {
      failFor: "skill-code-review",
      error: new Error("The registry is not reachable."),
    });

    await assert.rejects(install(registry), /not reachable/);

    assert.deepEqual(await stagingFolders(), []);
  });
});

test("the install removes its own staging folder, and keeps another command's journal, when it fails before the commit starts", async () => {
  await inProject(async () => {
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]));
    /** @type {string | undefined} */
    let foreignJournal;
    registry.extract = async () => {
      foreignJournal = await writeForeignJournal();
      throw new Error("The registry is not reachable.");
    };

    await assert.rejects(install(registry), /not reachable/);

    assert.equal(await readFile(TRANSACTION_PATH, "utf8"), foreignJournal);
    assert.deepEqual(await stagingFolders(), ["other"]);
  });
});

// Only apply has a step after the install's commit: it deletes the apply plan there (ADR-0024,
// Decision 4).
test("the install removes its staging folder when a step after its commit fails", async () => {
  await inProject(async () => {
    // A folder from before the install, so apply's own cleanup, which removes a
    // .calavera/.transactions that the install created, cannot hide a staging folder that stays.
    await mkdir(join(TRANSACTION_ROOT, "earlier"), { recursive: true });
    const afterCommit = async () => {
      throw new Error("The step after the commit failed.");
    };

    await assert.rejects(
      prepareArtifactSources(
        RECIPE,
        false,
        stubRegistry(new Map([["skill-code-review", "0.3.0"]])),
        undefined,
        { managed: true, afterCommit },
      ),
      /The step after the commit failed\./,
    );

    assert.equal(await exists(TRANSACTION_PATH), false);
    assert.deepEqual(await stagingFolders(), ["earlier"]);
    // The commit finished, so the skill it installed stays.
    assert.ok(await exists(join(".agents", "skills", "code-review")));
  });
});
