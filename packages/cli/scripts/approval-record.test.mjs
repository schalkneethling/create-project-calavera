// Issue #1643: pnpm writes the build approval to a pnpm-workspace.yaml in its own shape, which vp
// check refuses. After the install, apply formats the file that gained the approval when it was in
// the formatter's shape before, or absent, and never loses an edit or writes through a link that
// leads out of the workspace.
import assert from "node:assert/strict";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import test from "node:test";

import { formatApprovalRecords, readApprovalRecords } from "../src/approval-record.js";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const FILE = "pnpm-workspace.yaml";
const PACKAGE = "@ast-grep/cli";
const installed = `allowBuilds:\n  '${PACKAGE}': true\n`;
const shaped = installed.replaceAll("'", '"');

/**
 * A formatter that writes double quotes, as Oxfmt does, or what `onFormat` returns.
 *
 * @param {(text: string) => unknown} [onFormat]
 */
const formatter =
  (onFormat = () => {}) =>
  async () => ({
    description: "test formatter",
    format: async (/** @type {string} */ _path, /** @type {string} */ text) =>
      /** @type {string} */ ((await onFormat(text)) ?? text.replaceAll("'", '"')),
  });

/**
 * Reads the files before an install that writes `after`, by path, in a workspace whose `project`
 * folder holds the project, and returns what formatting reported and the texts it left.
 *
 * @param {{ before?: Record<string, string>, after?: Record<string, string>, loadFormatter?: any }} [options]
 */
async function afterInstall({
  before = {},
  after = { [`project/${FILE}`]: installed },
  loadFormatter = formatter(),
} = {}) {
  await using fixture = await createTemporaryFixture("approval-record", {
    "project/package.json": "{}",
    ...before,
  });
  const { root } = fixture;
  const records = await readApprovalRecords(join(root, "project"));
  for (const [path, text] of Object.entries(after)) await writeFile(join(root, path), text);
  const results = await formatApprovalRecords(records, [PACKAGE], loadFormatter);
  return {
    results: results.map(({ directory, ...rest }) => ({ in: relative(root, directory), ...rest })),
    texts: await Promise.all(Object.keys(after).map((path) => readFile(join(root, path), "utf8"))),
  };
}

const own = `project/${FILE}`;

test("a file that the install created, or that was in shape before, is formatted", async () => {
  const written = [{ in: "project" }];
  assert.deepEqual(await afterInstall(), { results: written, texts: [shaped] });
  const before = 'catalog:\n  "a": "1"\n';
  assert.deepEqual(
    await afterInstall({ before: { [own]: before }, after: { [own]: before + installed } }),
    { results: written, texts: [before + shaped] },
  );
  // How pnpm 10 records it beside the older setting.
  assert.deepEqual(
    await afterInstall({ after: { [own]: `onlyBuiltDependencies:\n  - '${PACKAGE}'\n` } }),
    { results: written, texts: [`onlyBuiltDependencies:\n  - "${PACKAGE}"\n`] },
  );
});

test("the file that gained the approval is formatted, here or above, and the other is left", async () => {
  const above = "packages:\n  - other/*\n";
  const edited = "packages:\n  - 'edited/*'\n";
  assert.deepEqual(
    await afterInstall({ before: { [FILE]: above }, after: { [FILE]: edited, [own]: installed } }),
    { results: [{ in: "project" }], texts: [edited, shaped] },
  );
  assert.deepEqual(
    await afterInstall({ before: { [FILE]: above }, after: { [FILE]: above + installed } }),
    { results: [{ in: "" }], texts: [above + shaped] },
  );
});

test("a file that was not in shape before stays as the install wrote it", async () => {
  const before = "catalog:\n  'a': '1'\n";
  assert.deepEqual(
    await afterInstall({ before: { [own]: before }, after: { [own]: before + installed } }),
    { results: [], texts: [before + installed] },
  );
});

test("an edit saved during an install that adds no approval is not formatted", async () => {
  let formats = 0;
  const loadFormatter = formatter(() => {
    formats += 1;
  });
  for (const [before, after] of [
    ["a: 1\n", "a: '1'\n"],
    [shaped, `${installed}a: '1'\n`],
    ["a: 1\n", `allowBuilds:\n  '${PACKAGE}': false\n`],
    ["a: 1\n", "allowBuilds:\n  'other': true\n"],
    ["a: 1\n", ": [not yaml"],
    [shaped, shaped],
  ]) {
    assert.deepEqual(
      await afterInstall({ before: { [own]: before }, after: { [own]: after }, loadFormatter }),
      { results: [], texts: [after] },
    );
  }
  assert.equal(formats, 0);
});

test("an edit made while the formatter runs is kept and reported", async () => {
  await using fixture = await createTemporaryFixture("approval-record", { "package.json": "{}" });
  const path = join(fixture.root, FILE);
  const records = await readApprovalRecords(fixture.root);
  await writeFile(path, installed);
  const [{ problem }] = await formatApprovalRecords(
    records,
    [PACKAGE],
    formatter(() => writeFile(path, "packages: []\n")),
  );
  assert.equal(await readFile(path, "utf8"), "packages: []\n");
  assert.match(String(problem), /changed while Calavera formatted it/);
});

test("formatter output that does not hold the same settings is not written, and quotes nothing", async () => {
  for (const output of [`printed by vite.config.ts\n${shaped}`, "allowBuilds: {}\n", ": [secret"]) {
    const { results, texts } = await afterInstall({ loadFormatter: formatter(() => output) });
    assert.deepEqual(texts, [installed]);
    assert.match(String(results[0].problem), /does not hold the settings/);
    assert.doesNotMatch(String(results[0].problem), /secret|printed by/);
  }
});

test("a formatter that fails is reported and stops nothing", async () => {
  const { results, texts } = await afterInstall({
    loadFormatter: async () => {
      throw new Error("vp fmt exited with code 1");
    },
  });
  assert.deepEqual(texts, [installed]);
  assert.deepEqual(results, [{ in: "project", problem: "vp fmt exited with code 1" }]);
});

test("a link that leads out of the workspace is not written through, wherever apply runs", async () => {
  await using fixture = await createTemporaryFixture("approval-record", {
    "outside.yaml": installed,
  });
  const root = join(fixture.root, "root");
  await mkdir(root);
  const records = await readApprovalRecords(root);
  await symlink("../outside.yaml", join(root, FILE));
  const [{ problem }] = await formatApprovalRecords(records, [PACKAGE], formatter());
  assert.match(String(problem), /symbolic link pnpm-workspace\.yaml/);
  assert.doesNotMatch(String(problem), /Calavera stopped/);
  assert.equal(await readFile(join(fixture.root, "outside.yaml"), "utf8"), installed);
  await rm(join(root, FILE));
  assert.deepEqual(await formatApprovalRecords(records, [PACKAGE], formatter()), []);
});
