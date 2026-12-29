// Issue #1643: pnpm writes the build approval to pnpm-workspace.yaml in its own shape, which vp check
// refuses. Apply formats the file after the install when it was in the formatter's shape before, or
// absent, and never loses an edit or writes through a link that leads out of the workspace.
import assert from "node:assert/strict";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { watchApprovalRecord } from "../src/approval-record.js";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const FILE = "pnpm-workspace.yaml";
const installed = "allowBuilds:\n  '@ast-grep/cli': true\n";
const shaped = installed.replaceAll("'", '"');

/** A formatter that writes double quotes, as Oxfmt does. */
const formatter =
  (/** @type {(path: string, text: string) => unknown} */ onFormat = () => {}) =>
  async () => ({
    description: "test formatter",
    format: async (/** @type {string} */ path, /** @type {string} */ text) =>
      /** @type {string} */ ((await onFormat(path, text)) ?? text.replaceAll("'", '"')),
  });

/**
 * Runs the check before an install that writes `after`, and returns what formatting it reported.
 *
 * @param {{ before?: string, after?: string, loadFormatter?: any, install?: (root: string) => Promise<void> }} [options]
 */
async function afterInstall({
  before,
  after = installed,
  loadFormatter = formatter(),
  install = (root) => writeFile(join(root, FILE), after),
} = {}) {
  await using fixture = await createTemporaryFixture(
    "approval-record",
    before === undefined ? { "package.json": "{}" } : { [FILE]: before },
  );
  const record = await watchApprovalRecord({ directory: fixture.root, file: FILE, loadFormatter });
  await install(fixture.root);
  const problem = await record.format();
  return { problem, text: await readFile(join(fixture.root, FILE), "utf8") };
}

test("a file that the install created, or that was in shape before, is formatted", async () => {
  assert.deepEqual(await afterInstall(), { problem: undefined, text: shaped });
  const before = 'catalog:\n  "a": "1"\n';
  assert.deepEqual(await afterInstall({ before, after: before + installed }), {
    problem: undefined,
    text: before + shaped,
  });
});

test("a file that was not in shape before stays as the install wrote it", async () => {
  const before = "catalog:\n  'a': '1'\n";
  assert.deepEqual(await afterInstall({ before, after: before + installed }), {
    problem: undefined,
    text: before + installed,
  });
});

test("a file the install did not change, or did not write, is not touched", async () => {
  let formats = 0;
  const loadFormatter = formatter(() => {
    formats += 1;
  });
  await afterInstall({ before: shaped, after: shaped, loadFormatter });
  assert.equal(formats, 1);

  await using fixture = await createTemporaryFixture("approval-record", { "package.json": "{}" });
  const record = await watchApprovalRecord({ directory: fixture.root, file: FILE, loadFormatter });
  assert.equal(await record.format(), undefined);
  assert.equal(formats, 1);
});

test("an edit made while the formatter runs is kept and reported", async () => {
  let root = "";
  const { problem, text } = await afterInstall({
    install: async (directory) => {
      root = directory;
      await writeFile(join(root, FILE), installed);
    },
    loadFormatter: formatter(() => writeFile(join(root, FILE), "packages: []\n")),
  });
  assert.equal(text, "packages: []\n");
  assert.match(String(problem), /changed while Calavera formatted it/);
});

test("formatter output that does not hold the same settings is not written, and quotes nothing", async () => {
  for (const output of [`printed by vite.config.ts\n${shaped}`, "allowBuilds: {}\n", ": [secret"]) {
    const { problem, text } = await afterInstall({ loadFormatter: formatter(() => output) });
    assert.equal(text, installed);
    assert.match(String(problem), /does not hold the settings/);
    assert.doesNotMatch(String(problem), /secret|printed by/);
  }
});

test("a formatter that fails, before or after the install, is reported and stops nothing", async () => {
  const fails = async () => {
    throw new Error("vp fmt exited with code 1");
  };
  for (const before of [undefined, "a: 1\n"]) {
    const { problem, text } = await afterInstall({ before, loadFormatter: fails });
    assert.equal(text, installed);
    assert.match(String(problem), /vp fmt exited with code 1/);
  }
  // Nobody knows whether the file was in shape before, so a formatter that works again is not used.
  let calls = 0;
  const failsOnce = () => ((calls += 1) === 1 ? fails() : formatter()());
  const { problem, text } = await afterInstall({ before: "a: 1\n", loadFormatter: failsOnce });
  assert.equal(text, installed);
  assert.match(String(problem), /vp fmt exited with code 1/);
  // Nothing to report when the install left the file alone.
  assert.equal(
    (await afterInstall({ before: "a: 1\n", after: "a: 1\n", loadFormatter: fails })).problem,
    undefined,
  );
});

test("a link that leads out of the workspace root is not written through, wherever apply runs", async () => {
  await using fixture = await createTemporaryFixture("approval-record", {
    "outside.yaml": installed,
  });
  const root = join(fixture.root, "root");
  await mkdir(root);
  const record = await watchApprovalRecord({
    directory: root,
    file: FILE,
    loadFormatter: formatter(),
  });
  await symlink("../outside.yaml", join(root, FILE));
  assert.match(String(await record.format()), /symbolic link pnpm-workspace\.yaml/);
  assert.equal(await readFile(join(fixture.root, "outside.yaml"), "utf8"), installed);
});
