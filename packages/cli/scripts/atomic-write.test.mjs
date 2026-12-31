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

test("a link to a file stays, and its target gets the text, also from a linked folder", async () => {
  await inFolder(async (folder) => {
    await mkdir(join(folder, "real/records"), { recursive: true });
    await writeFile(join(folder, "real/last.json"), "old");
    await symlink("real/records", join(folder, "linked"));
    // The file system leaves the real folder with `..`, not the link that led to it.
    await symlink("../last.json", join(folder, "real/records/state.json"));
    await replaceText(join(folder, "linked/state.json"), "new");
    assert.equal(await readlink(join(folder, "real/records/state.json")), "../last.json");
    assert.equal(await readFile(join(folder, "real/last.json"), "utf8"), "new");
    assert.deepEqual(await readdir(join(folder, "real")), ["last.json", "records"]);
    assert.deepEqual(await readdir(join(folder, "real/records")), ["state.json"]);
  });
});

for (const { name, target, code } of [
  { name: "a missing file", target: "missing.json", code: "ENOENT" },
  { name: "a file in a missing folder", target: "missing/state.json", code: "ENOENT" },
  { name: "a path below a file", target: "file/state.json", code: "ENOTDIR" },
]) {
  test(`a link to ${name} stops the write, and the error names the link and what to do`, async () => {
    await inFolder(async (folder) => {
      await writeFile(join(folder, "file"), "old");
      await symlink(target, join(folder, "state.json"));
      await assert.rejects(
        replaceText(join(folder, "state.json"), "new"),
        (/** @type {any} */ error) => {
          assert.equal(error.code, code);
          assert.equal(error.cause.code, code);
          assert.match(error.message, /state\.json, because it leads to /);
          assert.ok(error.message.includes(target), error.message);
          assert.match(
            error.message,
            /Put that file back, or delete the link, then run the command/,
          );
          return true;
        },
      );
      assert.deepEqual((await readdir(folder)).sort(), ["file", "state.json"]);
      assert.equal(await readFile(join(folder, "file"), "utf8"), "old");
    });
  });
}

test("a link that leads to itself is an error", async () => {
  await inFolder(async (folder) => {
    await symlink("state.json", join(folder, "state.json"));
    await assert.rejects(replaceText(join(folder, "state.json"), "new"), {
      code: "ELOOP",
      message: /state\.json, because it leads to state\.json, and no file is there \(ELOOP\)\. Put/,
    });
    assert.equal(await readlink(join(folder, "state.json")), "state.json");
  });
});

test("a link into a folder that cannot be entered is not reported as a missing file", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    return t.skip("needs POSIX permissions");
  }
  await inFolder(async (folder) => {
    await mkdir(join(folder, "locked"));
    await writeFile(join(folder, "locked/state.json"), "old");
    await symlink("locked/state.json", join(folder, "state.json"));
    await chmod(join(folder, "locked"), 0o000);
    try {
      await assert.rejects(replaceText(join(folder, "state.json"), "new"), {
        code: "EACCES",
        message: /^EACCES/,
      });
    } finally {
      await chmod(join(folder, "locked"), 0o755);
    }
    assert.equal(await readFile(join(folder, "locked/state.json"), "utf8"), "old");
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
