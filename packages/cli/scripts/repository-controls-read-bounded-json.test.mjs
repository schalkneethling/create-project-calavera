// Issue #916: the generated repository-controls script checked its config by path and then read it
// by looking the path up again, so a path swapped for a symlink between the two was read through.
// CodeQL reports that as js/file-system-race. readBoundedJson now opens the path once, refusing a
// symlink, and checks and reads that one open file.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { mkdir, mkdtempDisposable, symlink, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { readBoundedJson } from "../src/templates/repository-controls.mjs";

const TEMPLATE_URL = new URL("../src/templates/repository-controls.mjs", import.meta.url);

const ORIGINAL = { source: "the file that was checked" };
const SWAPPED = { source: "the file the symlink points to" };
const POSIX_ONLY = { skip: process.platform === "win32" };

/** A temporary folder holding `config.json` and `other.json`, removed when the handle is disposed. */
async function fixture() {
  const directory = await mkdtempDisposable(join(tmpdir(), "calavera-read-bounded-json-"));
  await writeFile(join(directory.path, "config.json"), JSON.stringify(ORIGINAL));
  await writeFile(join(directory.path, "other.json"), JSON.stringify(SWAPPED));
  return {
    directory,
    config: join(directory.path, "config.json"),
    other: join(directory.path, "other.json"),
    [Symbol.asyncDispose]: () => directory[Symbol.asyncDispose](),
  };
}

/** How many file descriptors this process holds open. */
const openDescriptors = () => fs.readdirSync("/dev/fd").length;

test(
  "a config path swapped for a symlink after it is checked is not read through",
  POSIX_ONLY,
  async (t) => {
    await using paths = await fixture();
    // The first file-type check of any kind swaps the path for a symlink, the way another process
    // could between the check and the read. The check still sees the file it was given.
    let swapped = false;
    const swapAfter =
      (/** @type {(...args: any[]) => fs.Stats} */ check) =>
      (/** @type {any[]} */ ...args) => {
        const stats = check(...args);
        if (!swapped) {
          swapped = true;
          fs.renameSync(paths.config, `${paths.config}.checked`);
          fs.symlinkSync(paths.other, paths.config);
        }
        return stats;
      };
    const { fstatSync, lstatSync, statSync } = fs;
    t.mock.method(fs, "lstatSync", swapAfter(lstatSync));
    t.mock.method(fs, "statSync", swapAfter(statSync));
    t.mock.method(fs, "fstatSync", swapAfter(fstatSync));
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });

    const result = readBoundedJson(paths.config);

    assert.ok(swapped, "the config was checked before it was read");
    assert.deepEqual(result, ORIGINAL);
  },
);

test("readBoundedJson refuses a symlink, even one to a valid file", POSIX_ONLY, async () => {
  await using paths = await fixture();
  const link = join(paths.directory.path, "link.json");
  await symlink(paths.other, link);

  assert.throws(() => readBoundedJson(link), { message: `${link} must be a regular file.` });
});

test("readBoundedJson refuses a symlink that points nowhere", POSIX_ONLY, async () => {
  await using paths = await fixture();
  const link = join(paths.directory.path, "dangling.json");
  await symlink(join(paths.directory.path, "missing.json"), link);

  assert.throws(() => readBoundedJson(link), { message: `${link} must be a regular file.` });
});

test("readBoundedJson refuses a folder and closes what it opened", POSIX_ONLY, async () => {
  await using paths = await fixture();
  const folder = join(paths.directory.path, "folder.json");
  await mkdir(folder);
  const before = openDescriptors();

  assert.throws(() => readBoundedJson(folder), { message: `${folder} must be a regular file.` });
  assert.equal(openDescriptors(), before);
});

// Opening a named pipe without O_NONBLOCK waits for a writer and blocks the whole process, which
// no test timeout can interrupt. The read runs in a child process, so that wait fails the test
// when the time limit kills the child, rather than hanging the test run.
test("readBoundedJson refuses a named pipe without waiting for a writer", POSIX_ONLY, async () => {
  await using paths = await fixture();
  const pipe = join(paths.directory.path, "pipe.json");
  execFileSync("mkfifo", [pipe]);
  const read = `
    import { readBoundedJson } from ${JSON.stringify(TEMPLATE_URL.href)};
    try {
      readBoundedJson(${JSON.stringify(pipe)});
    } catch (error) {
      console.log(error.message);
    }
  `;

  const child = spawnSync(process.execPath, ["--input-type=module", "--eval", read], {
    encoding: "utf8",
    timeout: 5_000,
  });

  assert.equal(child.signal, null, "reading the pipe did not wait for a writer");
  assert.equal(child.stdout.trim(), `${pipe} must be a regular file.`);
});

test("readBoundedJson refuses a file over the limit and closes what it opened", async () => {
  await using paths = await fixture();
  const size = fs.statSync(paths.config).size;
  const before = process.platform === "win32" ? 0 : openDescriptors();

  assert.throws(() => readBoundedJson(paths.config, size - 1), {
    message: `${paths.config} exceeds the ${size - 1}-byte safety limit.`,
  });
  if (process.platform !== "win32") assert.equal(openDescriptors(), before);
});

test("readBoundedJson reads a regular file at exactly the limit", async () => {
  await using paths = await fixture();
  const size = fs.statSync(paths.config).size;
  const before = process.platform === "win32" ? 0 : openDescriptors();

  assert.deepEqual(readBoundedJson(paths.config, size), ORIGINAL);
  if (process.platform !== "win32") assert.equal(openDescriptors(), before);
});

test("readBoundedJson reports a missing file as the file system does", async () => {
  await using paths = await fixture();

  assert.throws(() => readBoundedJson(join(paths.directory.path, "missing.json")), {
    code: "ENOENT",
  });
});
