// @ts-check
// Issue #1604, ADR-0035, Decision 1: the state is replaced with a rename, because a run that is killed
// during a plain write leaves half a file, and the mode with it. #1434: a link at the state that leads
// to a file inside the project is followed.
import assert from "node:assert/strict";
import {
  link,
  lstat,
  mkdir,
  mkdtempDisposable,
  readFile,
  readdir,
  readlink,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { writeAtomicTextThroughLink } from "../src/utils/fs.js";

/** @param {(folder: string) => Promise<void>} callback */
async function inFolder(callback) {
  await using folder = await mkdtempDisposable(join(tmpdir(), "calavera-atomic-write-"));
  await callback(folder.path);
}

test("the old file keeps its text while the new one takes its name", async () => {
  await inFolder(async (folder) => {
    const path = join(folder, "state.json");
    await writeFile(path, "old");
    // A second name for the old file shows whether its own bytes changed.
    await link(path, join(folder, "old-file"));
    await writeAtomicTextThroughLink(path, "new");
    assert.equal(await readFile(path, "utf8"), "new");
    assert.equal(await readFile(join(folder, "old-file"), "utf8"), "old");
    assert.deepEqual((await readdir(folder)).sort(), ["old-file", "state.json"]);
  });
});

test("a missing file is created, with its folder", async () => {
  await inFolder(async (folder) => {
    await writeAtomicTextThroughLink(join(folder, ".calavera/state.json"), "new");
    assert.equal(await readFile(join(folder, ".calavera/state.json"), "utf8"), "new");
  });
});

for (const exists of [true, false]) {
  test(`a link to a file that ${exists ? "exists" : "is missing"} stays, and its target gets the text`, async () => {
    await inFolder(async (folder) => {
      const path = join(folder, "state.json");
      await mkdir(join(folder, "records"));
      if (exists) await writeFile(join(folder, "records/state.json"), "old");
      await symlink("records/state.json", path);
      await writeAtomicTextThroughLink(path, "new");
      assert.equal(await readlink(path), "records/state.json");
      assert.equal(await readFile(join(folder, "records/state.json"), "utf8"), "new");
      assert.deepEqual(await readdir(join(folder, "records")), ["state.json"]);
    });
  });
}

test("a write that fails leaves no temporary file", async () => {
  await inFolder(async (folder) => {
    const path = join(folder, "state.json");
    await mkdir(path);
    await assert.rejects(writeAtomicTextThroughLink(path, "new"));
    assert.ok((await lstat(path)).isDirectory());
    assert.deepEqual(await readdir(folder), ["state.json"]);
  });
});

test("a temporary file that was there before is not overwritten or removed", async () => {
  await inFolder(async (folder) => {
    const path = join(folder, "state.json");
    const temporary = `state.json.${process.pid}.tmp`;
    await writeFile(join(folder, temporary), "another process");
    await assert.rejects(writeAtomicTextThroughLink(path, "new"), { code: "EEXIST" });
    assert.deepEqual(await readdir(folder), [temporary]);
    assert.equal(await readFile(join(folder, temporary), "utf8"), "another process");
  });
});
