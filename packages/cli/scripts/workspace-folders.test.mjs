// @ts-check
// Issue #1602, ADR-0033, Decision 2: which folders form one project. `eject-workspace.test.mjs`
// covers what `eject` does with them.
import assert from "node:assert/strict";
import { lstat, mkdir, mkdtempDisposable, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";

import { findProjectFolders, memberPatternsIn } from "../src/workspace-folders.js";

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

test("a pattern may start with a slash or an even number of !, and never finds a folder in node_modules", async () => {
  const tree = {
    ".": ["/a", ".//b//", "!!c", "in!side", "**/deep"],
    a: null,
    b: null,
    c: null,
    deep: null,
    "in!side": null,
    "node_modules/deep": null,
  };
  await inTree(tree, async (root) => {
    assert.deepEqual((await projectOf(root, ".")).folders, ["a", "b", "c", "deep", "in!side", "."]);
  });
});

test("only the text entries of a list are patterns", () => {
  assert.deepEqual(memberPatternsIn([5, "", " ", null, "a", "!b"]), ["a", "!b"]);
  for (const nothing of [["", 5], [], "a", undefined]) {
    assert.equal(memberPatternsIn(nothing), undefined);
  }
});

test("a folder in another Git repository is outside, and nothing above a repository is read", async () => {
  await inTree(
    { ".": null, repo: ["z", "a", "m"], "repo/z": null, "repo/a": null, "repo/m": null },
    async (top) => {
      for (const repository of ["repo", "repo/z", "repo/a"])
        await mkdir(join(top, repository, ".git"));
      // The folder around the repository cannot stop the search.
      await writeFile(join(top, "package.json"), "{bad");
      const reason = "it belongs to another Git repository, such as a submodule";
      assert.deepEqual(await findProjectFolders(join(top, "repo")), {
        root: join(top, "repo"),
        folders: [join(top, "repo/m"), join(top, "repo")],
        outside: [
          { directory: join(top, "repo/a"), reason },
          { directory: join(top, "repo/z"), reason },
        ],
        unreadable: [],
        unreadableFolders: [],
      });
      assert.deepEqual((await projectOf(top, "repo/z")).folders, ["repo/z"]);
    },
  );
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

      /** @type {[string, string][]} */
      const reasons = [
        ["../beside", "it is not below the workspace root that lists it"],
        ["links/linked", "the symbolic link links/linked leads to it"],
      ];
      await mkdir(join(top, "repo/links"));
      await symlink(join(top, "beside"), join(top, "repo/links/linked"));
      for (const [pattern, reason] of reasons) {
        await writeFile(join(top, "repo/package.json"), JSON.stringify({ workspaces: [pattern] }));
        const alone = await findProjectFolders(join(top, "repo"));
        assert.deepEqual(alone.outside, [{ directory: join(top, "beside"), reason }]);
      }
    },
  );
});

test("a workspace file that cannot be read or parsed is returned with its path and place, without its text", async () => {
  /** @type {[string, string, RegExp][]} */
  const cases = [
    ["package.json", '{ "token": SECRET }', /line 1/],
    ["pnpm-workspace.yaml", "packages: [SECRET\n", /YAML error \S+ at line \d+, column \d+\./],
    // An alias without an anchor is an error without a code or a place.
    ["pnpm-workspace.yaml", "packages: *SECRET\n", /YAML error of an unknown kind\.$/],
  ];
  for (const [file, text, place] of cases) {
    await inTree({ ".": ["a"], a: ["b"], "a/b": null }, async (root) => {
      await writeFile(join(root, file), text);
      for (const start of [".", "a", "a/b"]) {
        const { folders, unreadable } = await findProjectFolders(join(root, start));
        // The search goes on without that file.
        const expected = start === "." ? ["."] : ["a/b", "a"];
        assert.deepEqual(
          folders.map((folder) => relative(root, folder) || "."),
          expected,
        );
        assert.equal(unreadable.length, 1);
        const [error] = unreadable;
        assert.ok(error instanceof Error);
        assert.ok(error.message.includes(join(root, file)), error.message);
        assert.match(error.message, place);
        assert.doesNotMatch(error.message, /SECRET/);
        assert.ok(error.cause instanceof Error);
      }
    });
  }
});

test("a folder without a package.json is a member when it holds a record, or when the caller is about to create the file", async () => {
  await inTree({ ".": ["packages/*", "!packages/skip"], "packages/a": null }, async (root) => {
    for (const [folder, record] of [
      ["state", ".calavera/state.json"],
      ["lock", ".calavera/artifacts.lock.json"],
      ["recipe", "calavera.config.json"],
      ["skip", "calavera.config.json"],
      ["other", ".calavera/notes.md"],
    ]) {
      const path = join(
        root,
        "packages",
        /** @type {string} */ (folder),
        /** @type {string} */ (record),
      );
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "{}");
    }
    const folders = ["packages/a", "packages/lock", "packages/recipe", "packages/state", "."];
    for (const start of folders) {
      assert.deepEqual((await projectOf(root, start)).folders, folders, start);
    }

    assert.deepEqual((await projectOf(root, "packages/other")).folders, ["packages/other"]);
    /** @param {string} start */
    const withManifest = async (start) =>
      (await findProjectFolders(join(root, start), { createsManifest: true })).folders.map(
        (folder) => relative(root, folder) || ".",
      );
    assert.deepEqual(
      await withManifest("packages/other"),
      [...folders, "packages/other"].sort((a, b) =>
        a === "." ? 1 : b === "." ? -1 : a < b ? -1 : 1,
      ),
    );
    assert.deepEqual(await withManifest("packages/skip"), ["packages/skip"]);
    // A file system that ignores case matches another spelling of the folder too.
    await writeFile(join(root, "package.json"), '{ "workspaces": ["Packages/other"] }');
    const ignoresCase = await lstat(join(root, "PACKAGES")).then(
      () => true,
      () => false,
    );
    assert.deepEqual(
      await withManifest("packages/other"),
      ignoresCase ? ["packages/other", "."] : ["packages/other"],
    );
    // Links that a pattern matches: one that leads nowhere, and one that leads to the folder.
    await symlink("gone", join(root, "packages/broken"));
    await symlink("other", join(root, "packages/alias"));
    for (const [pattern, expected] of /** @type {const} */ ([
      [
        "packages/*",
        [
          "packages/a",
          "packages/lock",
          "packages/other",
          "packages/recipe",
          "packages/skip",
          "packages/state",
          ".",
        ],
      ],
      ["packages/alias", ["packages/other"]],
    ])) {
      await writeFile(join(root, "package.json"), JSON.stringify({ workspaces: [pattern] }));
      assert.deepEqual(await withManifest("packages/other"), expected);
    }
    await mkdir(join(root, "elsewhere"));
    assert.deepEqual(await withManifest("elsewhere"), ["elsewhere"]);
  });
});
