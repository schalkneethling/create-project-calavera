// Issue #612: artifact transaction recovery restores the project wherever a commit stops, flushes
// the journal before the first move, and reports what it rolled back.
import assert from "node:assert/strict";
import fsPromises, {
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import test from "node:test";

import {
  TRANSACTION_PATH,
  commitArtifactTransaction,
  recoverArtifactTransaction,
} from "../src/artifact-lifecycle.js";
import { snapshotDirectory } from "./project-snapshot.mjs";
import { removeTemporaryFolderAfter } from "../../../scripts/temporary-folder.mjs";

/**
 * A project with three paths a transaction replaces or creates: `.gitignore`, a file, which
 * exists; `.agents/skills/kept`, a folder, which exists; and `.codex/agents/reviewer.toml`, whose
 * folders `.codex` and `.codex/agents` do not exist yet, so the commit creates them. Their
 * replacements are staged in `.calavera/.transactions/t/records` and `.../t/packages`. The commit renames five times: a backup
 * and a move for each existing target, and one move for the new one.
 *
 * @param {(paths: { project: string, root: string, operations: { staged: string, target: string }[] }) => Promise<void>} callback
 */
async function inProject(callback) {
  const originalDirectory = process.cwd();
  const project = await realpath(await mkdtemp(join(tmpdir(), "calavera-recovery-")));
  await removeTemporaryFolderAfter(project, async () => {
    try {
      process.chdir(project);
      const root = join(project, ".calavera/.transactions/t");
      await writeFile(".gitignore", "node_modules\n");
      await mkdir(".agents/skills/kept/references", { recursive: true });
      await writeFile(".agents/skills/kept/SKILL.md", "# Kept, before\n");
      await writeFile(".agents/skills/kept/references/guide.md", "Before.\n");
      // Staged one level down, as the commands stage records and packages, so the transaction
      // folder itself holds only folders and is flushed for its own sake.
      await mkdir(join(root, "packages/skill/references"), { recursive: true });
      await mkdir(join(root, "records"), { recursive: true });
      await writeFile(join(root, "records/gitignore"), "node_modules\n.calavera/cache/\n");
      await writeFile(join(root, "packages/skill/SKILL.md"), "# Kept, after\n");
      await writeFile(join(root, "packages/skill/references/guide.md"), "After.\n");
      await writeFile(join(root, "records/reviewer.toml"), 'name = "reviewer"\n');
      await callback({
        project,
        root,
        operations: [
          { staged: join(root, "records/gitignore"), target: join(project, ".gitignore") },
          { staged: join(root, "packages/skill"), target: join(project, ".agents/skills/kept") },
          {
            staged: join(root, "records/reviewer.toml"),
            target: join(project, ".codex/agents/reviewer.toml"),
          },
        ],
      });
    } finally {
      process.chdir(originalDirectory);
    }
  });
}

/**
 * Everything in the project outside `.calavera`, whose staging and transaction folders belong to
 * Calavera and are left out on purpose: #606 covers the empty folders there.
 *
 * @param {string} project
 */
async function projectOutsideCalavera(project) {
  const entries = await snapshotDirectory(project);
  return Object.fromEntries(
    Object.entries(entries).filter(
      ([path]) => !relative(project, path).split(/[\\/]/)[0].startsWith(".calavera"),
    ),
  );
}

/**
 * Makes the `count + 1`th call to `name` in `fs/promises`, counted among the calls `matches`
 * accepts, throw as if the process had stopped there, so the commit leaves its state on disk as a
 * process that ended at that point would. Returns the error it throws.
 *
 * @param {import("node:test").TestContext} t
 * @param {"rename" | "rm"} name
 * @param {number} count
 * @param {(path: string) => boolean} [matches]
 */
function stopAt(t, name, count, matches = () => true) {
  const stopped = new Error(`stopped at ${name} ${count}`);
  const original = fsPromises[name];
  let calls = 0;
  t.mock.method(
    fsPromises,
    name,
    /** @param {[string, ...unknown[]]} args */
    async (...args) => {
      if (matches(String(args[0])) && calls++ === count) throw stopped;
      return /** @type {(...args: unknown[]) => Promise<void>} */ (original)(...args);
    },
  );
  syncBuiltinESMExports();
  return stopped;
}

/** @param {import("node:test").TestContext} t */
function restoreFileSystem(t) {
  t.mock.restoreAll();
  syncBuiltinESMExports();
}

const RENAMES = 5;

// #612, gap 3: a fault-injection test stops the commit after each individual move, and after the
// last move, before it removes the journal. Recovery then restores every path outside
// `.calavera` byte for byte, and removes the empty folders the commit created for a new target.
for (let moves = 0; moves <= RENAMES; moves++) {
  const point =
    moves === RENAMES
      ? "after every move, before it removes the journal"
      : `after ${moves} of ${RENAMES} moves`;
  test(`recovery restores the project when the commit stops ${point}`, async (t) => {
    t.after(() => restoreFileSystem(t));
    await inProject(async ({ project, root, operations }) => {
      const before = await projectOutsideCalavera(project);
      const stopped =
        moves === RENAMES
          ? stopAt(t, "rm", 0, (path) => resolve(path) === resolve(TRANSACTION_PATH))
          : stopAt(t, "rename", moves);

      await assert.rejects(commitArtifactTransaction(root, operations), stopped);
      restoreFileSystem(t);
      await recoverArtifactTransaction();

      assert.deepEqual(await projectOutsideCalavera(project), before);
      await assert.rejects(readFile(TRANSACTION_PATH), { code: "ENOENT" });
    });
  });
}

// Review of PR #1464: a target that is a symbolic link is moved into its backup as the link, where
// a relative destination no longer resolves. The commit and the rollback test whether the target
// or its backup is there without following it, so a link whose destination does not resolve, there
// or from the start, is backed up and restored, never taken for a missing path and lost.
for (const [name, destination] of [
  ["that resolves only from its own folder", "shared/gitignore"],
  ["whose destination does not exist", "missing/gitignore"],
]) {
  test(`recovery restores a .gitignore that is a symbolic link ${name}`, async (t) => {
    t.after(() => restoreFileSystem(t));
    await inProject(async ({ project, root, operations }) => {
      await mkdir("shared");
      await writeFile("shared/gitignore", "node_modules\n");
      await rm(".gitignore");
      await symlink(destination, ".gitignore");
      const before = await projectOutsideCalavera(project);
      // The first rename moves the link into its backup; the commit stops at the second.
      const stopped = stopAt(t, "rename", 1);

      await assert.rejects(commitArtifactTransaction(root, operations), stopped);
      restoreFileSystem(t);
      const report = await recoverArtifactTransaction();

      assert.equal(await readlink(".gitignore").catch(() => "no link"), destination);
      assert.deepEqual(await projectOutsideCalavera(project), before);
      assert.deepEqual(report, { restored: [".gitignore"], removed: [] });
    });
  });
}

// #612, gap 4: recovery returns what it rolled back, in the journal's order, so apply, the
// artifacts commands, and apply_recipe can report it. A target the stopped commit never reached is
// neither restored nor removed, so it is not named. The folders the commit created and the rollback
// removed come last, deepest first.
for (const { moves, restored, removed } of [
  { moves: 1, restored: [".gitignore"], removed: [] },
  { moves: 3, restored: [".gitignore", ".agents/skills/kept"], removed: [] },
  {
    moves: 4,
    restored: [".gitignore", ".agents/skills/kept"],
    removed: [".codex/agents", ".codex"],
  },
  {
    moves: RENAMES,
    restored: [".gitignore", ".agents/skills/kept"],
    removed: [".codex/agents/reviewer.toml", ".codex/agents", ".codex"],
  },
]) {
  test(`recovery reports the paths it restored and removed after ${moves} moves`, async (t) => {
    t.after(() => restoreFileSystem(t));
    await inProject(async ({ root, operations }) => {
      const stopped =
        moves === RENAMES
          ? stopAt(t, "rm", 0, (path) => resolve(path) === resolve(TRANSACTION_PATH))
          : stopAt(t, "rename", moves);
      await assert.rejects(commitArtifactTransaction(root, operations), stopped);
      restoreFileSystem(t);

      assert.deepEqual(await recoverArtifactTransaction(), { restored, removed });
    });
  });
}

test("recovery without a pending journal reports no rollback", async () => {
  await inProject(async () => {
    assert.equal(await recoverArtifactTransaction(), null);
  });
});

// #612, gap 2: the journal must reach the disk before the first move, or a power loss could keep
// the moves and lose the journal that undoes them. So the commit flushes each staged file and the
// journal's bytes, then the folder that holds the journal, before it moves anything. After the
// last move it flushes the folders the moves changed before it removes the journal, and then the
// journal's folder, so the removal never reaches the disk before the moves do. Windows cannot open
// a folder to flush it, so there only the files are flushed.
test("the commit flushes the staged files, the journal, and its folder before the first move", async (t) => {
  t.after(() => restoreFileSystem(t));
  await inProject(async ({ project, root, operations }) => {
    /** @type {string[]} */
    const events = [];
    const { link, open, rename, rm } = fsPromises;
    t.mock.method(
      fsPromises,
      "link",
      /** @param {[string, string]} args */
      async (...args) => {
        if (resolve(args[1]) === resolve(TRANSACTION_PATH)) events.push("link journal");
        return link(...args);
      },
    );
    t.mock.method(
      fsPromises,
      "open",
      /** @param {[string, ...unknown[]]} args */
      async (...args) => {
        const handle =
          await /** @type {(...args: unknown[]) => Promise<import("node:fs/promises").FileHandle>} */ (
            open
          )(...args);
        const sync = handle.sync.bind(handle);
        handle.sync = async () => {
          events.push(`flush ${relative(project, resolve(String(args[0]))) || "."}`);
          return sync();
        };
        return handle;
      },
    );
    t.mock.method(
      fsPromises,
      "rename",
      /** @param {[string, string]} args */
      async (...args) => {
        events.push(`move ${relative(project, args[1])}`);
        return rename(...args);
      },
    );
    t.mock.method(
      fsPromises,
      "rm",
      /** @param {[string, ...unknown[]]} args */
      async (...args) => {
        if (resolve(String(args[0])) === resolve(TRANSACTION_PATH)) events.push("remove journal");
        return /** @type {(...args: unknown[]) => Promise<void>} */ (rm)(...args);
      },
    );
    syncBuiltinESMExports();

    await commitArtifactTransaction(root, operations);
    restoreFileSystem(t);

    const firstMove = events.findIndex((event) => event.startsWith("move "));
    const lastMove = events.findLastIndex((event) => event.startsWith("move "));
    const removal = events.indexOf("remove journal");
    const at = (/** @type {string} */ event) => {
      const index = events.indexOf(event);
      assert.notEqual(index, -1, `${event} is missing from ${events.join(", ")}`);
      return index;
    };
    // The journal's bytes reach the disk before its name does, so a power loss never leaves an
    // empty journal that no command can read.
    const journalFlush = events.findIndex((event) =>
      /^flush \.calavera[\\/]artifact-transaction\.json\.\d+\.[0-9a-f-]+\.tmp$/.test(event),
    );
    assert.notEqual(journalFlush, -1, `the journal is never flushed: ${events.join(", ")}`);
    assert.ok(journalFlush < at("link journal"), events.join(", "));
    assert.ok(at("link journal") < firstMove, events.join(", "));
    for (const staged of [
      ".calavera/.transactions/t/records/gitignore",
      ".calavera/.transactions/t/packages/skill/SKILL.md",
      ".calavera/.transactions/t/packages/skill/references/guide.md",
      ".calavera/.transactions/t/records/reviewer.toml",
    ]) {
      assert.ok(at(`flush ${join(staged)}`) < journalFlush, events.join(", "));
    }
    assert.ok(lastMove < removal, events.join(", "));
    if (process.platform === "win32") return;
    const journalFolder = `flush ${dirname(TRANSACTION_PATH)}`;
    assert.ok(events.indexOf(journalFolder) > at("link journal"), events.join(", "));
    assert.ok(events.indexOf(journalFolder) < firstMove, events.join(", "));
    // #612 review: the folder that receives the backups, and each folder above it, are flushed
    // before the first move, so a backup's name can never be lost while its original is gone. The
    // project root is among them, because it holds `.calavera`, which this command may create.
    for (const folder of [
      ".calavera/.transactions/t/backups",
      ".calavera/.transactions/t",
      ".calavera/.transactions",
      ".calavera",
      ".",
    ]) {
      assert.ok(at(`flush ${join(folder)}`) < firstMove, `${folder}: ${events.join(", ")}`);
    }
    for (const folder of [
      ".",
      ".agents/skills",
      ".codex/agents",
      ".calavera/.transactions/t/backups",
    ]) {
      const flushed = events.lastIndexOf(`flush ${join(folder)}`);
      assert.ok(flushed > lastMove && flushed < removal, `${folder}: ${events.join(", ")}`);
    }
    assert.ok(events.lastIndexOf(journalFolder) > removal, events.join(", "));
  });
});

// C8: local edits are preserved. The rollback removes a folder the stopped commit created only
// while it is empty, so a file the person added there since keeps the folder and its parents.
for (const moves of [4, RENAMES]) {
  test(`recovery keeps a folder the commit created when a file was added to it, after ${moves} moves`, async (t) => {
    t.after(() => restoreFileSystem(t));
    await inProject(async ({ root, operations }) => {
      const stopped =
        moves === RENAMES
          ? stopAt(t, "rm", 0, (path) => resolve(path) === resolve(TRANSACTION_PATH))
          : stopAt(t, "rename", moves);
      await assert.rejects(commitArtifactTransaction(root, operations), stopped);
      restoreFileSystem(t);
      await writeFile(".codex/agents/mine.toml", 'name = "mine"\n');

      await recoverArtifactTransaction();

      assert.equal(await readFile(".codex/agents/mine.toml", "utf8"), 'name = "mine"\n');
      await assert.rejects(readFile(".codex/agents/reviewer.toml"), { code: "ENOENT" });
      await assert.rejects(readFile(TRANSACTION_PATH), { code: "ENOENT" });
    });
  });
}

// Review of PR #1464: a created folder the rollback keeps, because it holds a file, keeps no sign
// that the rollback removed it. A person who then removes the folder before a stopped rollback
// resumes does not see it reported as one Calavera removed.
test("a resumed rollback does not report a kept folder the person removed after it stopped", async (t) => {
  t.after(() => restoreFileSystem(t));
  await inProject(async ({ root, operations }) => {
    const journal = (/** @type {string} */ path) => resolve(path) === resolve(TRANSACTION_PATH);
    await assert.rejects(commitArtifactTransaction(root, operations), stopAt(t, "rm", 0, journal));
    restoreFileSystem(t);
    await writeFile(".codex/agents/mine.toml", 'name = "mine"\n');
    await assert.rejects(recoverArtifactTransaction(), stopAt(t, "rm", 0, journal));
    restoreFileSystem(t);
    await rm(".codex", { recursive: true });

    const report = await recoverArtifactTransaction();

    // The first rollback removed the new file, and kept both folders, which held mine.toml.
    assert.deepEqual(report.removed, [".codex/agents/reviewer.toml"]);
  });
});

test("a rollback that cannot record a folder it removes stops and keeps its journal", async (t) => {
  t.after(() => restoreFileSystem(t));
  await inProject(async ({ root, operations }) => {
    await assert.rejects(
      commitArtifactTransaction(root, operations),
      stopAt(t, "rm", 0, (path) => resolve(path) === resolve(TRANSACTION_PATH)),
    );
    restoreFileSystem(t);
    // A file where the rollback keeps its records of the folders it removes.
    await writeFile(join(root, "removed-folders"), "");

    await assert.rejects(recoverArtifactTransaction(), { code: "EEXIST" });

    assert.ok(await readFile(TRANSACTION_PATH, "utf8"));
  });
});

test("the journal records the folders the commit creates, deepest first", async (t) => {
  t.after(() => restoreFileSystem(t));
  await inProject(async ({ project, root, operations }) => {
    const stopped = stopAt(t, "rename", 0);
    await assert.rejects(commitArtifactTransaction(root, operations), stopped);
    restoreFileSystem(t);

    const journal = JSON.parse(await readFile(TRANSACTION_PATH, "utf8"));
    assert.deepEqual(journal.createdFolders, [
      join(project, ".codex/agents"),
      join(project, ".codex"),
    ]);
  });
});

// A journal names the folders the rollback removes, so each must lie strictly inside the project
// above one of the journal's targets; any other journal is refused before anything changes.
for (const { name, createdFolders, message } of [
  {
    name: "is not a list",
    createdFolders: ".codex",
    message: /^Invalid artifact transaction journal created folders\.$/,
  },
  {
    name: "holds something other than a path",
    createdFolders: [1],
    message: /^Invalid artifact transaction journal created folders\.$/,
  },
  {
    name: "names the project root",
    createdFolders: ["."],
    message:
      /^Artifact transaction journal created folder 0 is not a folder above one of its targets\./,
  },
  {
    name: "names a folder outside the project",
    createdFolders: [tmpdir()],
    message:
      /^Artifact transaction journal created folder 0 is not a folder above one of its targets\./,
  },
  {
    name: "names a folder above no target",
    createdFolders: [".agents/skills", "docs"],
    message:
      /^Artifact transaction journal created folder 1 is not a folder above one of its targets\. Calavera does not roll this journal back\./,
  },
  {
    name: "names a target itself",
    createdFolders: [".agents/skills/kept"],
    message:
      /^Artifact transaction journal created folder 0 is not a folder above one of its targets\./,
  },
]) {
  test(`recovery refuses a journal whose created folders entry ${name}, and changes nothing`, async (t) => {
    t.after(() => restoreFileSystem(t));
    await inProject(async ({ project, root, operations }) => {
      await mkdir("docs");
      const stopped = stopAt(t, "rename", 3);
      await assert.rejects(commitArtifactTransaction(root, operations), stopped);
      restoreFileSystem(t);
      const journal = JSON.parse(await readFile(TRANSACTION_PATH, "utf8"));
      await writeFile(TRANSACTION_PATH, JSON.stringify({ ...journal, createdFolders }));
      const before = await snapshotDirectory(project);

      await assert.rejects(recoverArtifactTransaction(), { message });

      assert.deepEqual(await snapshotDirectory(project), before);
    });
  });
}

test("recovery rolls back a journal from before #612, which records no created folders", async (t) => {
  t.after(() => restoreFileSystem(t));
  await inProject(async ({ root, operations }) => {
    const stopped = stopAt(t, "rename", 3);
    await assert.rejects(commitArtifactTransaction(root, operations), stopped);
    restoreFileSystem(t);
    const { createdFolders: _, ...journal } = JSON.parse(await readFile(TRANSACTION_PATH, "utf8"));
    await writeFile(TRANSACTION_PATH, JSON.stringify(journal));

    assert.deepEqual(await recoverArtifactTransaction(), {
      restored: [".gitignore", ".agents/skills/kept"],
      removed: [],
    });
  });
});

/**
 * Makes `handle.sync()` reject with `code` for every folder the module under test opens.
 *
 * @param {import("node:test").TestContext} t
 * @param {string} code
 */
function folderFlushFails(t, code) {
  const { open } = fsPromises;
  t.mock.method(
    fsPromises,
    "open",
    /** @param {[string, ...unknown[]]} args */
    async (...args) => {
      const handle =
        await /** @type {(...args: unknown[]) => Promise<import("node:fs/promises").FileHandle>} */ (
          open
        )(...args);
      if ((await handle.stat()).isDirectory()) {
        handle.sync = async () => {
          throw Object.assign(new Error(`${code}: flush`), { code });
        };
      }
      return handle;
    },
  );
  syncBuiltinESMExports();
}

// A file system that cannot flush a folder says so with EINVAL or ENOTSUP; the commit then relies
// on that file system's own ordering, as it must. Any other failure stops the commit before it
// moves anything, so the journal is never trusted without its flush.
test(
  "the commit goes on when the file system cannot flush a folder, and stops on any other flush failure",
  { skip: process.platform === "win32" },
  async (t) => {
    t.after(() => restoreFileSystem(t));
    await inProject(async ({ root, operations }) => {
      folderFlushFails(t, "EINVAL");
      await commitArtifactTransaction(root, operations);
      restoreFileSystem(t);
      assert.equal(await readFile(".gitignore", "utf8"), "node_modules\n.calavera/cache/\n");
      await assert.rejects(readFile(TRANSACTION_PATH), { code: "ENOENT" });
    });
    await inProject(async ({ project, root, operations }) => {
      const before = await projectOutsideCalavera(project);
      folderFlushFails(t, "EIO");
      await assert.rejects(commitArtifactTransaction(root, operations), { code: "EIO" });
      restoreFileSystem(t);
      assert.deepEqual(await projectOutsideCalavera(project), before);
    });
  },
);

// A created folder that cannot be removed for a reason other than holding something stops the
// recovery with that error, and leaves the journal, so the next command tries again; the rollback
// has nothing left to move by then, and removes the folder.
test("recovery stops when it cannot remove an empty created folder, and the next one finishes", async (t) => {
  t.after(() => restoreFileSystem(t));
  await inProject(async ({ project, root, operations }) => {
    const before = await projectOutsideCalavera(project);
    const stopped = stopAt(t, "rm", 0, (path) => resolve(path) === resolve(TRANSACTION_PATH));
    await assert.rejects(commitArtifactTransaction(root, operations), stopped);
    restoreFileSystem(t);
    const busy = Object.assign(new Error("EBUSY: busy"), { code: "EBUSY" });
    t.mock.method(fsPromises, "rmdir", async () => {
      throw busy;
    });
    syncBuiltinESMExports();

    await assert.rejects(recoverArtifactTransaction(), busy);
    restoreFileSystem(t);
    await readFile(TRANSACTION_PATH, "utf8");

    // The first recovery already rolled every target back and reported nothing, because it
    // stopped; the retry reports those changes too, from the targets the first one moved aside.
    assert.deepEqual(await recoverArtifactTransaction(), FULL_REPORT);
    assert.deepEqual(await projectOutsideCalavera(project), before);
  });
});

/**
 * Makes the `count + 1`th call to `rename`, `rm`, or `rmdir`, counted together, throw as if the
 * process had stopped there. A recursive `rm` of a folder that holds something first removes one
 * entry, as a removal that a stop cuts short would. Returns the error, and a function that gives
 * the number of calls so far.
 *
 * @param {import("node:test").TestContext} t
 * @param {number} count
 */
function stopRecoveryAt(t, count) {
  const stopped = new Error(`stopped at call ${count}`);
  const { readdir, rename, rm, rmdir } = fsPromises;
  let calls = 0;
  // The transaction lock's own files are left out: the lock is #611's, and its tests cover it.
  const step = async (
    /** @type {string} */ path,
    /** @type {() => Promise<unknown>} */ partway,
  ) => {
    if (String(path).includes("artifact-transaction.lock")) return;
    if (calls++ !== count) return;
    await partway();
    throw stopped;
  };
  t.mock.method(
    fsPromises,
    "rename",
    /** @param {[string, string]} args */
    async (...args) => {
      await step(args[0], async () => {});
      return rename(...args);
    },
  );
  t.mock.method(
    fsPromises,
    "rm",
    /** @param {[string, { recursive?: boolean, force?: boolean }?]} args */
    async (...args) => {
      await step(args[0], async () => {
        const [path, options] = args;
        if (!options?.recursive) return;
        const entries = await readdir(path).catch(() => []);
        if (entries.length > 0) await rm(join(path, entries[0]), { recursive: true, force: true });
      });
      return rm(...args);
    },
  );
  t.mock.method(
    fsPromises,
    "rmdir",
    /** @param {[string]} args */
    async (...args) => {
      await step(args[0], async () => {});
      return rmdir(...args);
    },
  );
  syncBuiltinESMExports();
  return { stopped, calls: () => calls };
}

const FULL_REPORT = {
  restored: [".gitignore", ".agents/skills/kept"],
  removed: [".codex/agents/reviewer.toml", ".codex/agents", ".codex"],
};

/**
 * What the rollback reports after the commit stopped after `moves` of its moves, or, at `RENAMES`,
 * after every move and before it removed the journal. A target the commit has not reached yet is
 * not named. The commit creates `.codex/agents` and `.codex` just before its last move, so they
 * are named from 4 moves on.
 *
 * @param {number} moves
 */
function reportAfter(moves) {
  return {
    restored: [
      ...(moves >= 1 ? [".gitignore"] : []),
      ...(moves >= 3 ? [".agents/skills/kept"] : []),
    ],
    removed: [
      ...(moves >= RENAMES ? [".codex/agents/reviewer.toml"] : []),
      ...(moves >= 4 ? [".codex/agents", ".codex"] : []),
    ],
  };
}

// #612 review: a recovery can stop part way too, at any of its own moves or removals, even inside
// the removal of a replaced folder. The next recovery must still finish the rollback, restore the
// project, and report everything the rollback changed, never refuse the half-removed folder as the
// person's edit and block every command. That holds wherever the commit stopped: a target that the
// commit had moved into its backup, and not yet replaced, is restored to a missing path, and a
// folder that the commit created before its move is empty, so the next recovery must name both.
for (let moves = 0; moves <= RENAMES; moves++) {
  const point =
    moves === RENAMES
      ? "after every move, before it removes the journal"
      : `after ${moves} of ${RENAMES} moves`;
  const stopCommit = (/** @type {import("node:test").TestContext} */ t) =>
    moves === RENAMES
      ? stopAt(t, "rm", 0, (path) => resolve(path) === resolve(TRANSACTION_PATH))
      : stopAt(t, "rename", moves);
  test(`a recovery that stops at any of its own steps, when the commit stopped ${point}, leaves a rollback the next recovery finishes`, async (t) => {
    t.after(() => restoreFileSystem(t));
    const expected = reportAfter(moves);
    let steps = 0;
    await inProject(async ({ root, operations }) => {
      const stopped = stopCommit(t);
      await assert.rejects(commitArtifactTransaction(root, operations), stopped);
      restoreFileSystem(t);
      const counter = stopRecoveryAt(t, Number.POSITIVE_INFINITY);
      assert.deepEqual(await recoverArtifactTransaction(), expected);
      steps = counter.calls();
      restoreFileSystem(t);
    });
    assert.ok(steps > 0);
    for (let step = 0; step < steps; step++) {
      await inProject(async ({ project, root, operations }) => {
        const before = await projectOutsideCalavera(project);
        const commitStop = stopCommit(t);
        await assert.rejects(commitArtifactTransaction(root, operations), commitStop);
        restoreFileSystem(t);
        const { stopped } = stopRecoveryAt(t, step);
        const first = await recoverArtifactTransaction().then(
          (report) => ({ report }),
          (error) => ({ error }),
        );
        restoreFileSystem(t);

        // The step that removes the transaction folder comes after the journal is gone, so the
        // rollback is complete and returns its report; every earlier step stops it, and the next
        // recovery reports everything both rollbacks changed, from what the first one left.
        if ("error" in first) {
          assert.equal(first.error, stopped, `step ${step}`);
          assert.deepEqual(await recoverArtifactTransaction(), expected, `step ${step}`);
        } else {
          assert.deepEqual(first.report, expected, `step ${step}`);
        }

        assert.deepEqual(await projectOutsideCalavera(project), before, `step ${step}`);
        await assert.rejects(readFile(TRANSACTION_PATH), { code: "ENOENT" });
      });
    }
  });
}

// The rollback moves a target aside to its backup's path plus `.discarded`, so a journal whose
// backups overlap each other, or that place, is refused before anything changes: the move aside
// would otherwise replace another operation's backup.
for (const { name, backup } of [
  { name: "the same backup", backup: (/** @type {string} */ other) => other },
  { name: "a backup where another target moves aside", backup: (other) => `${other}.discarded` },
  { name: "a backup inside another", backup: (other) => join(other, "inner") },
]) {
  test(`recovery refuses a journal with ${name}, and changes nothing`, async (t) => {
    t.after(() => restoreFileSystem(t));
    await inProject(async ({ project, root, operations }) => {
      const stopped = stopAt(t, "rm", 0, (path) => resolve(path) === resolve(TRANSACTION_PATH));
      await assert.rejects(commitArtifactTransaction(root, operations), stopped);
      restoreFileSystem(t);
      const journal = JSON.parse(await readFile(TRANSACTION_PATH, "utf8"));
      journal.operations[1].backup = backup(journal.operations[0].backup);
      await writeFile(TRANSACTION_PATH, JSON.stringify(journal));
      const before = await snapshotDirectory(project);

      await assert.rejects(recoverArtifactTransaction(), {
        message:
          /^Artifact transaction journal operations 0 and 1 keep their backups at \.calavera[\\/]\.transactions[\\/]t[\\/]backups[\\/]0 and .+, which overlap\. Calavera does not roll this journal back\./,
      });
      assert.deepEqual(await snapshotDirectory(project), before);
    });
  });
}

// The journal's bytes are flushed before it gets its name. A flush that fails stops the commit
// before the journal exists or anything moves, and leaves no temporary file behind.
test("a journal that cannot be flushed stops the commit before it is named or anything moves", async (t) => {
  t.after(() => restoreFileSystem(t));
  await inProject(async ({ project, root, operations }) => {
    const before = await snapshotDirectory(project);
    const failure = Object.assign(new Error("EIO: flush"), { code: "EIO" });
    const { open } = fsPromises;
    t.mock.method(
      fsPromises,
      "open",
      /** @param {[string, ...unknown[]]} args */
      async (...args) => {
        const handle =
          await /** @type {(...args: unknown[]) => Promise<import("node:fs/promises").FileHandle>} */ (
            open
          )(...args);
        if (/artifact-transaction\.json\.\d+\.[0-9a-f-]+\.tmp$/.test(String(args[0]))) {
          handle.sync = async () => {
            throw failure;
          };
        }
        return handle;
      },
    );
    syncBuiltinESMExports();

    await assert.rejects(commitArtifactTransaction(root, operations), failure);
    restoreFileSystem(t);

    assert.deepEqual(await snapshotDirectory(project), before);
  });
});

// #612 review: the rollback removes the transaction root and moves targets aside beside their
// backups, so the root must be a folder of its own inside .calavera/.transactions, and each staged
// path and backup must lie strictly inside the root. The commit and recovery both refuse otherwise.
test("the commit refuses .calavera/.transactions itself as its root, and moves nothing", async () => {
  await inProject(async ({ project, operations }) => {
    const before = await snapshotDirectory(project);
    const transactions = join(project, ".calavera/.transactions");
    await assert.rejects(commitArtifactTransaction(transactions, operations), {
      message: `The artifact transaction root ${transactions} is ${transactions} itself, not a folder inside it.`,
    });
    assert.deepEqual(await snapshotDirectory(project), before);
  });
});

for (const { name, edit, message } of [
  {
    name: "a root that is .calavera/.transactions itself",
    edit: (/** @type {any} */ journal, /** @type {string} */ project) => {
      journal.transactionRoot = join(project, ".calavera/.transactions");
    },
    message: /^Invalid artifact transaction root\.$/,
  },
  {
    name: "a backup that is the root itself",
    edit: (/** @type {any} */ journal) => {
      journal.operations[0].backup = journal.transactionRoot;
    },
    message: /^Artifact transaction journal path escapes its workspace\.$/,
  },
  // #612 review: the rollback leaves a sign in `removed-folders` for each created folder it
  // removes, so a backup there could be mistaken for a sign, or a sign for a backup.
  {
    name: "a backup where the rollback records the folders it removes",
    edit: (/** @type {any} */ journal) => {
      journal.operations[0].backup = join(journal.transactionRoot, "removed-folders/0");
    },
    message:
      /^Artifact transaction journal operation 0 keeps its backup at \.calavera[\\/]\.transactions[\\/]t[\\/]removed-folders[\\/]0, which overlaps \.calavera[\\/]\.transactions[\\/]t[\\/]removed-folders, where the rollback records the folders it removes\. Calavera does not roll this journal back\./,
  },
]) {
  test(`recovery refuses a journal with ${name}, and changes nothing`, async (t) => {
    t.after(() => restoreFileSystem(t));
    await inProject(async ({ project, root, operations }) => {
      const stopped = stopAt(t, "rm", 0, (path) => resolve(path) === resolve(TRANSACTION_PATH));
      await assert.rejects(commitArtifactTransaction(root, operations), stopped);
      restoreFileSystem(t);
      const journal = JSON.parse(await readFile(TRANSACTION_PATH, "utf8"));
      edit(journal, project);
      await writeFile(TRANSACTION_PATH, JSON.stringify(journal));
      const before = await snapshotDirectory(project);

      await assert.rejects(recoverArtifactTransaction(), { message });

      assert.deepEqual(await snapshotDirectory(project), before);
    });
  });
}

// The rollback is complete once its journal is gone, so a transaction folder it cannot remove is
// a warning, and the report of what it changed still reaches the command.
test("recovery that cannot remove its transaction folder warns and still reports the rollback", async (t) => {
  t.after(() => restoreFileSystem(t));
  await inProject(async ({ root, operations }) => {
    const stopped = stopAt(t, "rm", 0, (path) => resolve(path) === resolve(TRANSACTION_PATH));
    await assert.rejects(commitArtifactTransaction(root, operations), stopped);
    restoreFileSystem(t);
    const busy = Object.assign(new Error("EBUSY: busy"), { code: "EBUSY" });
    const { rm } = fsPromises;
    t.mock.method(
      fsPromises,
      "rm",
      /** @param {[string, ...unknown[]]} args */
      async (...args) => {
        if (resolve(String(args[0])) === root) throw busy;
        return /** @type {(...args: unknown[]) => Promise<void>} */ (rm)(...args);
      },
    );
    syncBuiltinESMExports();
    const warnings = t.mock.method(console, "warn", () => {});

    assert.deepEqual(await recoverArtifactTransaction(), FULL_REPORT);
    restoreFileSystem(t);
    await readFile(join(root, "backups/0.discarded"), "utf8");
    assert.ok(
      warnings.mock.calls.some((call) =>
        String(call.arguments[0]).includes(
          "Calavera rolled back the interrupted artifact transaction but could not remove its folder .calavera/.transactions/t: EBUSY: busy",
        ),
      ),
      JSON.stringify(warnings.mock.calls.map((call) => call.arguments)),
    );
  });
});
