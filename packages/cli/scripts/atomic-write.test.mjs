// @ts-check
// Issue #1604, ADR-0035, Decision 1: the state is replaced with a rename, because a run that is killed
// during a plain write leaves half a file, and the mode with it. #1434: a link at the state that leads
// to a file inside the project is followed.
import assert from "node:assert/strict";
import {
  chmod,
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

import { replaceText } from "../src/utils/fs.js";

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
    await replaceText(path, "new");
    assert.equal(await readFile(path, "utf8"), "new");
    assert.equal(await readFile(join(folder, "old-file"), "utf8"), "old");
    assert.deepEqual((await readdir(folder)).sort(), ["old-file", "state.json"]);
  });
});

test("the target of a link is replaced in one step too", async () => {
  await inFolder(async (folder) => {
    await writeFile(join(folder, "target"), "old");
    await link(join(folder, "target"), join(folder, "old-file"));
    await symlink("target", join(folder, "state.json"));
    await replaceText(join(folder, "state.json"), "new");
    assert.equal(await readFile(join(folder, "target"), "utf8"), "new");
    assert.equal(await readFile(join(folder, "old-file"), "utf8"), "old");
  });
});

test("a missing file is created, with its folder", async () => {
  await inFolder(async (folder) => {
    await replaceText(join(folder, ".calavera/state.json"), "new");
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
      await replaceText(path, "new");
      assert.equal(await readlink(path), "records/state.json");
      assert.equal(await readFile(join(folder, "records/state.json"), "utf8"), "new");
      assert.deepEqual(await readdir(join(folder, "records")), ["state.json"]);
    });
  });
}

test("a chain of links that dangles creates the file at its end, also from a linked folder", async () => {
  await inFolder(async (folder) => {
    await mkdir(join(folder, "real/records"), { recursive: true });
    await symlink("real/records", join(folder, "linked"));
    await symlink("../second", join(folder, "real/records/state.json"));
    await symlink("records/last.json", join(folder, "real/second"));
    await replaceText(join(folder, "linked/state.json"), "new");
    assert.equal(await readFile(join(folder, "real/records/last.json"), "utf8"), "new");
    assert.equal(await readlink(join(folder, "real/second")), "records/last.json");
    assert.deepEqual((await readdir(join(folder, "real/records"))).sort(), [
      "last.json",
      "state.json",
    ]);
  });
});

test("a link that leads to itself is an error", async () => {
  await inFolder(async (folder) => {
    await symlink("state.json", join(folder, "state.json"));
    await assert.rejects(replaceText(join(folder, "state.json"), "new"), { code: "ELOOP" });
    assert.equal(await readlink(join(folder, "state.json")), "state.json");
  });
});

test("a write that fails leaves no temporary file", async () => {
  await inFolder(async (folder) => {
    const path = join(folder, "state.json");
    await mkdir(path);
    await assert.rejects(replaceText(path, "new"));
    assert.ok((await lstat(path)).isDirectory());
    assert.deepEqual(await readdir(folder), ["state.json"]);
  });
});

test("a temporary file that a killed run left does not stop a later run with the same process ID", async () => {
  await inFolder(async (folder) => {
    const leftovers = [`state.json.${process.pid}.tmp`, `state.json.${process.pid}.x.tmp`];
    for (const name of leftovers) await writeFile(join(folder, name), "half");
    await replaceText(join(folder, "state.json"), "new");
    assert.equal(await readFile(join(folder, "state.json"), "utf8"), "new");
    for (const name of leftovers) {
      assert.equal(await readFile(join(folder, name), "utf8"), "half");
    }
  });
});

for (const linked of [false, true]) {
  test(`a file${linked ? " behind a link" : ""} keeps its permissions`, async (t) => {
    if (process.platform === "win32") return t.skip("Windows has no such permissions");
    await inFolder(async (folder) => {
      const file = join(folder, "file");
      await writeFile(file, "old");
      // Private, and with a bit that the usual umask would clear.
      await chmod(file, 0o620);
      if (linked) await symlink("file", join(folder, "link"));
      await replaceText(linked ? join(folder, "link") : file, "new");
      assert.equal(await readFile(file, "utf8"), "new");
      assert.equal((await lstat(file)).mode & 0o777, 0o620);
    });
  });
}

test("a file that is read-only stops the write, as a plain write does", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    return t.skip("needs POSIX permissions");
  }
  await inFolder(async (folder) => {
    const path = join(folder, "state.json");
    await writeFile(path, "old");
    await chmod(path, 0o444);
    await assert.rejects(replaceText(path, "new"), { code: "EACCES" });
    assert.equal(await readFile(path, "utf8"), "old");
    assert.deepEqual(await readdir(folder), ["state.json"]);
  });
});
