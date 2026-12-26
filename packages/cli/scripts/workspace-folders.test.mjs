// @ts-check
// Issue #1602, ADR-0033, Decision 2: which folders form one project. `eject-workspace.test.mjs`
// covers what `eject` does with them.
import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";

import { findProjectFolders } from "../src/workspace-folders.js";

/**
 * Creates a folder tree and returns its real path. A value is the `workspaces` of the folder's
 * `package.json`, or the text of `pnpm-workspace.yaml` beside an empty `package.json`.
 *
 * @param {Record<string, string[] | string | null>} folders
 * @param {(root: string) => Promise<void>} callback
 */
async function inTree(folders, callback) {
  await using holder = await mkdtempDisposable(join(tmpdir(), "calavera-workspace-folders-"));
  const root = await realpath(holder.path);
  for (const [folder, workspaces] of Object.entries(folders)) {
    await mkdir(join(root, folder), { recursive: true });
    const manifest = Array.isArray(workspaces) ? { workspaces } : {};
    await writeFile(join(root, folder, "package.json"), JSON.stringify(manifest));
    if (typeof workspaces === "string") {
      await writeFile(join(root, folder, "pnpm-workspace.yaml"), workspaces);
    }
  }
  await callback(root);
}

/** The project of `start`, with paths relative to `root`. @param {string} root @param {string} start */
async function projectOf(root, start) {
  const project = await findProjectFolders(join(root, start));
  /** @param {string} path */
  const name = (path) => relative(root, path) || ".";
  return {
    root: name(project.root),
    folders: project.folders.map(name),
    outside: project.outside.map(({ directory }) => name(directory)),
  };
}

test("every folder of a nested workspace gives the same project, its root last", async () => {
  const tree = {
    ".": ["packages/*"],
    "packages/app": ["plugins/*"],
    "packages/app/plugins/one": null,
    "packages/lib": null,
    "examples/demo": null,
  };
  await inTree(tree, async (root) => {
    const folders = ["packages/app", "packages/app/plugins/one", "packages/lib", "."];
    for (const start of folders) {
      assert.deepEqual(await projectOf(root, start), { root: ".", folders, outside: [] }, start);
    }
    assert.deepEqual(await projectOf(root, "examples/demo"), {
      root: "examples/demo",
      folders: ["examples/demo"],
      outside: [],
    });
  });
});

test("a folder that only a higher root lists belongs to that root", async () => {
  // The nearest root, packages/app, does not list packages/app/tools.
  const tree = {
    ".": ["packages/*", "packages/app/tools"],
    "packages/app": ["plugins/*"],
    "packages/app/tools": null,
  };
  await inTree(tree, async (root) => {
    for (const start of Object.keys(tree)) {
      assert.deepEqual((await projectOf(root, start)).folders, [
        "packages/app",
        "packages/app/tools",
        ".",
      ]);
    }
  });
});

test("a workspace that lists its own root, and a member listed twice, count each folder once", async () => {
  await inTree({ ".": [".", "a", "./a/", "*"], a: null }, async (root) => {
    assert.deepEqual(await projectOf(root, "."), { root: ".", folders: ["a", "."], outside: [] });
  });
});

test("pnpm-workspace.yaml answers before package.json, and an exclusion counts", async () => {
  const tree = { ".": 'packages: ["packages/*", "!packages/skip"]\n', "packages/a": null };
  await inTree({ ...tree, "packages/skip": null }, async (root) => {
    // package.json is not needed, so a broken one stops nothing.
    await writeFile(join(root, "package.json"), "{bad");
    assert.deepEqual((await projectOf(root, "packages/a")).folders, ["packages/a", "."]);
    assert.deepEqual((await projectOf(root, "packages/skip")).folders, ["packages/skip"]);
  });
});

test("a linked folder and a folder above the root are outside, with the reason", async () => {
  await inTree(
    { "repo/x": null, repo: ["x", "linked", "../beside"], beside: null },
    async (top) => {
      await symlink(join(top, "beside"), join(top, "repo/linked"));
      const { folders, outside } = await findProjectFolders(join(top, "repo"));
      assert.deepEqual(folders, [join(top, "repo/x"), join(top, "repo")]);
      assert.equal(outside.length, 1, "one folder, whichever way leads to it");
      assert.equal(outside[0]?.directory, join(top, "beside"));
    },
  );
});

test("a workspace file that cannot be parsed stops the search with its path and place, without its text", async () => {
  /** @type {[string, string, RegExp][]} */
  const cases = [
    ["package.json", '{ "token": SECRET }', /line 1/],
    ["pnpm-workspace.yaml", "packages: [SECRET\n", /YAML error \S+ at line \d+, column \d+\./],
  ];
  for (const [file, text, place] of cases) {
    await inTree({ ".": ["a"], a: null }, async (root) => {
      await writeFile(join(root, file), text);
      for (const start of [".", "a"]) {
        await assert.rejects(findProjectFolders(join(root, start)), (error) => {
          assert.ok(error instanceof Error);
          assert.ok(error.message.includes(join(root, file)), error.message);
          assert.match(error.message, place);
          assert.doesNotMatch(error.message, /SECRET/);
          assert.ok(error.cause instanceof Error);
          return true;
        });
      }
    });
  }
});
