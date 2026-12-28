// Issue #1081: a dry run that Ctrl+C (SIGINT) or SIGTERM interrupts removes the temporary folders
// it created, by their exact paths, and leaves every other folder in the system's temporary
// folder alone, including another run's folder with the same prefix.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtempDisposable, readdir, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { startManaged } from "./project-snapshot.mjs";
import { startSignalChild } from "./signal-child.mjs";

const CHILD = fileURLToPath(new URL("./interrupted-dry-run-child.mjs", import.meta.url));
const ANOTHER_RUN = ["calavera-locked-artifact-another-run", "calavera-artifact-stage-another-run"];

// SIGTERM takes the same path, which interrupt-listeners.test.mjs covers for both signals. On
// Windows, a child process cannot handle a signal another process sends it.
test(
  "a mixed locked and unlocked dry run that SIGINT interrupts removes only the temporary folders it created",
  { skip: process.platform === "win32" },
  async () => {
    // One folder the test owns holds the child's system temporary folder and its project, so
    // disposing it removes everything the run left, whatever the outcome.
    await using owned = await mkdtempDisposable(join(tmpdir(), "calavera-1081-"));
    const temporaryRoot = { path: join(owned.path, "tmp") };
    const project = { path: join(owned.path, "project") };
    await mkdir(temporaryRoot.path);
    await mkdir(project.path);
    await startManaged(project.path);
    // Another run's folders, with the same prefixes as the ones the dry run creates.
    for (const name of ANOTHER_RUN) {
      await mkdir(join(temporaryRoot.path, name));
      await writeFile(join(temporaryRoot.path, name, "keep.txt"), "another run\n");
    }

    const run = startSignalChild(CHILD, [project.path], temporaryRoot.path);
    let code;
    let exitSignal;
    /** @type {string[]} */
    let created = [];
    try {
      assert.equal(await run.nextLine(), "ready");
      created = (await readdir(temporaryRoot.path)).filter((name) => !ANOTHER_RUN.includes(name));
      assert.deepEqual(
        created.map((name) => name.replace(/[^-]+$/, "")).sort(),
        ["calavera-artifact-stage-", "calavera-locked-artifact-"],
        "the dry run rebuilds the locked package and stages the unlocked one",
      );
      run.child.kill("SIGINT");
      [code, exitSignal] = await run.exited();
    } finally {
      run.stop();
    }

    assert.equal(code, null);
    assert.equal(exitSignal, "SIGINT", "the process still ends by the signal it received");
    for (const name of created) {
      await assert.rejects(stat(join(temporaryRoot.path, name)), { code: "ENOENT" }, name);
    }
    for (const name of ANOTHER_RUN) {
      assert.equal(
        (await stat(join(temporaryRoot.path, name, "keep.txt"))).isFile(),
        true,
        `${name} survives`,
      );
    }
  },
);

// #1336: the dry run checks an old .calavera/.staging folder by rebuilding the locked package in a
// temporary folder that holds a copy of the artifact cache, which may hold files from outside the
// project. An interrupt removes that folder too.
test(
  "a dry run that SIGINT interrupts while it checks a .calavera/.staging folder removes the folder it rebuilds the package in",
  { skip: process.platform === "win32" },
  async () => {
    await using owned = await mkdtempDisposable(join(tmpdir(), "calavera-1336-"));
    const temporaryRoot = join(owned.path, "tmp");
    const project = join(owned.path, "project");
    await mkdir(temporaryRoot);
    await mkdir(project);
    await startManaged(project);

    const run = startSignalChild(CHILD, [project, "staging-leftover"], temporaryRoot);
    let exitSignal;
    /** @type {string[]} */
    let created = [];
    try {
      assert.equal(await run.nextLine(), "ready");
      created = await readdir(temporaryRoot);
      assert.deepEqual(
        created.map((name) => name.replace(/[^-]+$/, "")),
        ["calavera-staging-check-"],
      );
      run.child.kill("SIGINT");
      [, exitSignal] = await run.exited();
    } finally {
      run.stop();
      // The child made a folder in the project's cache read-only.
      await chmod(join(project, ".calavera/cache/npm/read-only"), 0o755).catch(() => {});
    }

    assert.equal(exitSignal, "SIGINT");
    for (const name of created) {
      await assert.rejects(stat(join(temporaryRoot, name)), { code: "ENOENT" }, name);
    }
  },
);
