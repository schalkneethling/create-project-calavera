// @ts-check
// Issue #1602, ADR-0033, Decisions 3 and 4: where a change to a path happens, and what the check
// before removal compares. `eject-workspace.test.mjs` covers what `eject` does with the answers.
import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { locationOf, repositoryBelow, seenAt } from "../src/eject-location.js";

/** @param {(root: string) => Promise<void>} callback */
async function inFolder(callback) {
  await using holder = await mkdtempDisposable(join(tmpdir(), "calavera-eject-location-"));
  await callback(await realpath(holder.path));
}

test("a repository is found at any depth, in any folder, and never through a link", async () => {
  await inFolder(async (root) => {
    await mkdir(join(root, "folder/a/deep"), { recursive: true });
    await mkdir(join(root, "folder/b/c"), { recursive: true });
    await mkdir(join(root, "outside/.git"), { recursive: true });
    await writeFile(join(root, "folder/a/file"), "");
    await symlink(join(root, "outside"), join(root, "folder/a/link"));
    assert.equal(await repositoryBelow(root, "folder"), undefined);
    // A submodule and a linked worktree hold a `.git` file instead of a folder.
    await writeFile(join(root, "folder/b/c/.git"), "gitdir: elsewhere\n");
    assert.equal(await repositoryBelow(root, "folder"), "folder/b/c/.git");
  });
});

test("a link that leads nowhere has its own value, which changes with its target", async () => {
  await inFolder(async (root) => {
    const seen = async (/** @type {string} */ target) => {
      await rm(join(root, "link"), { force: true });
      await symlink(target, join(root, "link"));
      return seenAt(root, "link", { identityOnly: false });
    };
    const first = await seen("missing");
    assert.equal(await seen("missing"), first);
    assert.notEqual(await seen("other"), first);
  });
});

test("only an item that is compared by its contents changes with them", async () => {
  await inFolder(async (root) => {
    await mkdir(join(root, "folder"));
    const both = async () => [
      await seenAt(root, "folder", { identityOnly: true }),
      await seenAt(root, "folder", { identityOnly: false }),
    ];
    const [identity, contents] = await both();
    await writeFile(join(root, "folder/file"), "x");
    const [sameIdentity, otherContents] = await both();
    assert.equal(sameIdentity, identity);
    assert.notEqual(otherContents, contents);
  });
});

test("deleting a link stays in the folder, and editing through it does not", async () => {
  await inFolder(async (top) => {
    const root = join(top, "project");
    await mkdir(root);
    await writeFile(join(top, "file"), "x");
    await symlink(join(top, "file"), join(root, "link"));
    assert.deepEqual(await locationOf(root, "link", "delete"), {
      real: join(root, "link"),
      inside: true,
    });
    assert.deepEqual(await locationOf(root, "link", "edit"), {
      real: join(top, "file"),
      inside: false,
    });
  });
});
