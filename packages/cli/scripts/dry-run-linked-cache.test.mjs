// #1336: a dry run rebuilds a locked package that is missing from `.calavera/packages` through a
// copy of the project's artifact cache, so the lookup cannot change the project's cache. When
// `.calavera/cache/npm` is a symbolic link to a folder outside the project, no earlier check
// refuses it, because apply itself uses a linked cache (#1193 refuses only the folders an artifact
// transaction writes into). The copy holds the files the link points to rather than another link,
// so the dry run's lookup never reads or writes through the link, and Calavera never writes outside
// the project through a link. The copy leaves out what the real lookup could not read either, so
// the dry run decides as apply does, for the locked-package rebuild and the `.calavera/.staging`
// check alike.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fsPromises, {
  chmod,
  cp,
  lstat,
  mkdir,
  mkdtemp,
  mkdtempDisposable,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { startRegistry } from "../../../scripts/rehearsal-registry.mjs";
import { CACHE_PATH, CacheCopyError, cacheCopyLeavesOut } from "../src/artifact-lifecycle.js";
import { applyRecipeObject } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import {
  assertOnlyApplyPlanWritten,
  expectedApplyPlan,
  snapshotDirectory,
} from "./project-snapshot.mjs";
import { STAGING_ROOT } from "../src/staging-leftovers.js";

const cli = fileURLToPath(new URL("../src/index.js", import.meta.url));
const ID = "skill-project-goal";
const CONFIG = "calavera.config.json";
const recipe = { ...buildRecipe("minimal", [], "npm"), ai: [{ id: ID }] };
// A root user reads files whatever their permissions, so the permission cases skip.
const isRoot = process.getuid?.() === 0;

/**
 * Runs `callback` in a new project that holds only a package.json and a recipe selecting `ID`,
 * with a separate folder outside the project for the cache link to point to.
 *
 * @param {(paths: { project: string, outside: string }) => Promise<void>} callback
 */
async function inProject(callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-linked-cache-project-"));
  await using outside = await mkdtempDisposable(join(tmpdir(), "calavera-linked-cache-outside-"));
  const originalDirectory = process.cwd();
  process.chdir(project.path);
  try {
    await writeFile("package.json", `${JSON.stringify({ name: "fixture", scripts: {} })}\n`);
    await writeFile(CONFIG, `${JSON.stringify(recipe, null, 2)}\n`);
    await callback({
      project: await realpath(project.path),
      outside: await realpath(outside.path),
    });
  } finally {
    process.chdir(originalDirectory);
  }
}

/** The apply options of an approved apply, and of its dry run. */
const applyOptions = {
  json: true,
  noInstall: true,
  assumeYes: true,
  writeConfig: true,
  config: CONFIG,
};
const dryRunOptions = { ...applyOptions, writeConfig: undefined, dryRun: true };

/** Installs and locks `ID` through the registry stand-in, as an earlier apply would. */
async function installArtifact() {
  await applyRecipeObject(recipe, applyOptions, stubRegistry(new Map([[ID, "0.1.0"]])));
}

/**
 * Replaces the project's artifact cache with one whose folder `link` is a symbolic link to
 * `outside`, and removes `.calavera/packages`, so the next apply rebuilds the locked package
 * through the cache. `.calavera/cache/npm` is a real folder unless `link` is it or its parent.
 *
 * @param {string} link
 * @param {string} outside
 */
async function linkCacheAndRemovePackages(link, outside) {
  await rm(".calavera/cache", { recursive: true, force: true });
  await mkdir(dirname(link), { recursive: true });
  await symlink(outside, link, "dir");
  await mkdir(CACHE_PATH, { recursive: true });
  await rm(".calavera/packages", { recursive: true });
}

// Each linked folder, the folder of the dry run's cache copy that it becomes, and the folder of the
// link target that holds the cached file.
const CASES = [
  { link: CACHE_PATH, inCopy: "", inTarget: "" },
  { link: ".calavera/cache", inCopy: "", inTarget: "npm" },
  { link: `${CACHE_PATH}/nested`, inCopy: "nested", inTarget: "" },
];

for (const { link, inCopy, inTarget } of CASES) {
  test(`apply --dry-run copies the files of a linked ${link} into its cache, so the lookup never reads or writes through the link`, async () => {
    await inProject(async ({ project, outside }) => {
      await installArtifact();
      await mkdir(join(outside, inTarget), { recursive: true });
      await writeFile(join(outside, inTarget, "index-v5"), "cached\n");
      await linkCacheAndRemovePackages(link, outside);
      const projectBefore = await snapshotDirectory(project);
      const outsideBefore = await snapshotDirectory(outside);

      const stub = stubRegistry(new Map());
      /** @type {{ cacheWasLink: boolean, cached: string }[]} */
      const lookups = [];
      await applyRecipeObject(recipe, dryRunOptions, {
        ...stub,
        // Stands in for the writes npm's offline lookup makes to the cache it is given: cacache
        // rewrites the index bucket of the entry it reads. This resolver writes a new file, so a
        // write through the link changes what the snapshots compare.
        resolve: async (request) => {
          const folder = join(request.cache, inCopy);
          lookups.push({
            cacheWasLink: (await lstat(folder)).isSymbolicLink(),
            cached: await readFile(join(folder, "index-v5"), "utf8"),
          });
          await writeFile(join(folder, "written-by-lookup"), "written\n");
          return stub.resolve(request);
        },
      });

      // One offline lookup, which read the cached file from a copy that is not a link.
      assert.deepEqual(lookups, [{ cacheWasLink: false, cached: "cached\n" }]);
      // The link target and the project, the link included, are byte-identical.
      assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
      assert.deepEqual(await snapshotDirectory(project), projectBefore);
    });
  });
}

// Entries of the cache that a lookup through the real cache never reads, because npm reads only
// the index and content entries of the package it looks up, and that would stop a copy of the
// whole cache. The dry run's copy leaves each out, so it decides as apply does, which never reads
// them. The last two are entries the copy keeps but must still remove afterward, or must not copy
// into itself. `make` adds the entry to `folder`, the cache folder, and returns how to undo what it
// changed outside the cache, or a permission change, so the temporary folders can be removed.
const CACHE_ENTRIES = [
  {
    entry: "a link that leads nowhere",
    make: async (/** @type {string} */ folder) => {
      await symlink(join(folder, "missing"), join(folder, "dangling"));
    },
  },
  {
    entry: "a link to itself",
    make: async (/** @type {string} */ folder) => {
      await symlink(join(folder, "self"), join(folder, "self"));
    },
  },
  {
    // Without the loop check, the copy follows the links until the path is too deep (ELOOP).
    entry: "two links back to the cache folder",
    make: async (/** @type {string} */ folder) => {
      await symlink(folder, join(folder, "loop-a"), "dir");
      await mkdir(join(folder, "nested"));
      await symlink(folder, join(folder, "nested", "loop-b"), "dir");
    },
  },
  {
    entry: "a FIFO",
    // mkfifo does not exist on Windows.
    skip: process.platform === "win32",
    make: async (/** @type {string} */ folder) => {
      execFileSync("mkfifo", [join(folder, "pipe")]);
    },
  },
  {
    entry: "a file nobody can read",
    skip: isRoot,
    make: async (/** @type {string} */ folder) => {
      await writeFile(join(folder, "unreadable"), "secret\n", { mode: 0o000 });
    },
  },
  {
    entry: "a folder nobody can read",
    skip: isRoot,
    make: async (/** @type {string} */ folder) => {
      await mkdir(join(folder, "unreadable"));
      await writeFile(join(folder, "unreadable", "file"), "secret\n");
      await chmod(join(folder, "unreadable"), 0o000);
      return () => chmod(join(folder, "unreadable"), 0o755);
    },
  },
  {
    // The copy keeps the folder's mode, so removing the copy needs the folder made writable.
    entry: "a folder nobody can write to",
    make: async (/** @type {string} */ folder) => {
      await mkdir(join(folder, "read-only"));
      await writeFile(join(folder, "read-only", "file"), "kept\n");
      await chmod(join(folder, "read-only"), 0o555);
      return () => chmod(join(folder, "read-only"), 0o755);
    },
  },
  {
    // A link inside the cache leads to a folder that holds the system's temporary folder, so a copy
    // that follows it reaches its own destination. Node.js refuses a destination inside the cache
    // itself (ERR_FS_CP_EINVAL), so the temporary folder is outside it.
    entry: "a link to a folder that holds the system's temporary folder",
    make: async (/** @type {string} */ folder) => {
      const holder = await mkdtemp(join(tmpdir(), "calavera-temporary-holder-"));
      await mkdir(join(holder, "system-temporary"));
      await symlink(holder, join(folder, "to-temporary"), "dir");
      const original = process.env.TMPDIR;
      process.env.TMPDIR = join(holder, "system-temporary");
      return async () => {
        if (original === undefined) delete process.env.TMPDIR;
        else process.env.TMPDIR = original;
        await rm(holder, { recursive: true, force: true });
      };
    },
  },
];

/**
 * The outcome of `run`: "done", or the code of the error it stopped with.
 *
 * @param {() => Promise<unknown>} run
 */
async function outcomeOf(run) {
  try {
    await run();
    return "done";
  } catch (error) {
    return /** @type {{ code?: unknown }} */ (error)?.code ?? String(error);
  }
}

/**
 * Makes `.calavera/cache/npm` hold the entry npm reads for the locked package, `index-v5`, and
 * `make`'s entry. When `linked`, the cache is a symbolic link to `outside`, which holds both.
 *
 * @param {{ linked: boolean, outside: string, make: (folder: string) => Promise<(() => Promise<void>) | void> }} options
 */
async function prepareCache({ linked, outside, make }) {
  await rm(".calavera/cache", { recursive: true, force: true });
  await mkdir(dirname(CACHE_PATH), { recursive: true });
  if (linked) {
    await symlink(outside, CACHE_PATH, "dir");
  } else {
    await mkdir(CACHE_PATH);
  }
  const folder = linked ? outside : resolve(CACHE_PATH);
  await writeFile(join(folder, "index-v5"), "cached\n");
  return await make(folder);
}

for (const { entry, skip, make } of CACHE_ENTRIES) {
  for (const linked of [false, true]) {
    const cache = linked ? "a linked cache" : "a cache";
    test(
      `apply --dry-run and apply both rebuild a locked package from ${cache} that holds ${entry}`,
      { skip, timeout: 60_000 },
      async (t) => {
        await inProject(async ({ outside }) => {
          await installArtifact();
          const undo = await prepareCache({ linked, outside, make });
          try {
            await rm(".calavera/packages", { recursive: true });
            const folders = recordTemporaryFolders(t, "calavera-locked-artifact-");
            const stub = stubRegistry(new Map());
            /** @type {string[]} */
            const cached = [];
            const registry = {
              ...stub,
              // Reads only the entry it needs, as npm's offline lookup does.
              resolve: async (/** @type {Parameters<typeof stub.resolve>[0]} */ request) => {
                cached.push(await readFile(join(request.cache, "index-v5"), "utf8"));
                return stub.resolve(request);
              },
            };

            const dryRun = await outcomeOf(() =>
              applyRecipeObject(recipe, dryRunOptions, registry),
            );
            const applied = await outcomeOf(() =>
              applyRecipeObject(recipe, applyOptions, registry),
            );

            assert.deepEqual({ dryRun, applied }, { dryRun: "done", applied: "done" });
            assert.deepEqual(cached, ["cached\n", "cached\n"]);
            await assertRemoved(folders, 2);
          } finally {
            await undo?.();
          }
        });
      },
    );

    test(
      `apply --dry-run lists the same .calavera/.staging decision as apply for ${cache} that holds ${entry}`,
      { skip, timeout: 60_000 },
      async (t) => {
        await inProject(async ({ outside }) => {
          await installArtifact();
          await mkdir(STAGING_ROOT, { recursive: true });
          await cp(`.calavera/packages/${ID}/0.1.0`, `${STAGING_ROOT}/${ID}`, { recursive: true });
          const undo = await prepareCache({ linked, outside, make });
          try {
            const registry = stubRegistry(new Map());
            const folders = recordTemporaryFolders(t, "calavera-staging-check-");

            const dryRun = await applyRecipeObject(recipe, dryRunOptions, registry);
            const applied = await applyRecipeObject(recipe, applyOptions, registry);

            assert.deepEqual(dryRun.stagingLeftovers, applied.stagingLeftovers);
            assert.deepEqual(
              [dryRun.temporaryFolderLeftovers, applied.temporaryFolderLeftovers],
              [[], []],
            );
            await assertRemoved(folders, 2);
            assert.deepEqual(
              applied.stagingLeftovers.map(({ path, action }) => ({ path, action })),
              [{ path: `${STAGING_ROOT}/${ID}`, action: "remove" }],
            );
          } finally {
            await undo?.();
          }
        });
      },
    );
  }
}

/**
 * Makes `cp` fail with `code` from the `failFrom`th copy of the project's artifact cache on, as a
 * full disk would, until the test ends. The error names the file it read as `path` and the file it
 * wrote as `dest`, as the errors of Node.js's `cp` do.
 *
 * @param {import("node:test").TestContext} t
 * @param {string} code
 * @param {number} [failFrom]
 */
function failCacheCopy(t, code, failFrom = 1) {
  const original = fsPromises.cp;
  let copies = 0;
  t.mock.method(fsPromises, "cp", async (/** @type {string} */ source, ...rest) => {
    if (source === resolve(CACHE_PATH) && ++copies >= failFrom) {
      throw Object.assign(new Error(`${code}: copy failed`), {
        code,
        path: "/cache/index-v5/bucket",
        dest: "/temporary/cache/index-v5/bucket",
      });
    }
    return original(source, ...rest);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

/**
 * Records each temporary folder whose name starts with `prefix`, until the test ends.
 *
 * @param {import("node:test").TestContext} t
 * @param {string} prefix
 */
function recordTemporaryFolders(t, prefix) {
  const original = fsPromises.mkdtemp;
  /** @type {string[]} */
  const folders = [];
  t.mock.method(fsPromises, "mkdtemp", async (/** @type {string} */ path, ...rest) => {
    const folder = await original(path, ...rest);
    if (path.includes(prefix)) folders.push(folder);
    return folder;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return folders;
}

/**
 * Checks that `count` temporary folders were made and that each is gone.
 *
 * @param {string[]} folders
 * @param {number} count
 */
async function assertRemoved(folders, count) {
  assert.equal(folders.length, count);
  for (const folder of folders) {
    await assert.rejects(lstat(folder), { code: "ENOENT" }, `${folder} was left behind`);
  }
}

/**
 * @param {string} code
 * @param {string} path The path the message names.
 * @param {string} remedy
 */
function cacheCopyError(code, path, remedy) {
  return (/** @type {unknown} */ error) => {
    assert.ok(error instanceof Error);
    assert.equal(error.name, "CacheCopyError");
    assert.equal(
      error.message,
      `Calavera could not copy the artifact cache ${CACHE_PATH} into the system's temporary folder (${code} at ${path}). A dry run resolves through this copy so that it never changes the cache. ${remedy}, then run the dry run again.`,
    );
    assert.equal(/** @type {{ code?: unknown }} */ (error).code, code);
    assert.equal(/** @type {{ code?: unknown }} */ (error.cause).code, code);
    return true;
  };
}

// The copy leaves out only an entry a lookup could not read either. A passing error, such as too
// many open files, would otherwise drop an entry npm needs, so the dry run would report a missing
// package for what is a load problem; it stops the copy instead, with its own code.
test("the cache copy leaves out only entries no lookup can read, and stops on any other error", () => {
  for (const code of ["ENOENT", "ELOOP", "EACCES", "EPERM", "ENAMETOOLONG", "ENOTDIR"]) {
    assert.equal(cacheCopyLeavesOut(Object.assign(new Error(code), { code })), true, code);
  }
  for (const code of ["EMFILE", "ENFILE", "EIO", "EBUSY", undefined]) {
    assert.equal(
      cacheCopyLeavesOut(Object.assign(new Error(String(code)), { code })),
      false,
      String(code),
    );
  }
});

// A failed mkdir names only the folder it made, as `path`, and some errors name no path at all.
test("CacheCopyError names the path the error names, and leaves the path out when there is none", () => {
  const ending = "A dry run resolves through this copy so that it never changes the cache.";
  assert.equal(
    new CacheCopyError(
      Object.assign(new Error("full"), { code: "ENOSPC", path: "/temporary/cache" }),
    ).message,
    `Calavera could not copy the artifact cache ${CACHE_PATH} into the system's temporary folder (ENOSPC at /temporary/cache). ${ending} Free space in the system's temporary folder, then run the dry run again.`,
  );
  assert.equal(
    new CacheCopyError(Object.assign(new Error("busy"), { code: "EBUSY" })).message,
    `Calavera could not copy the artifact cache ${CACHE_PATH} into the system's temporary folder (EBUSY). ${ending} Fix what the error code names, then run the dry run again.`,
  );
});

test("apply --dry-run stops with the cause when it cannot copy the cache to rebuild a locked package, and changes nothing", async (t) => {
  await inProject(async ({ project }) => {
    await installArtifact();
    await mkdir(CACHE_PATH, { recursive: true });
    await rm(".calavera/packages", { recursive: true });
    const projectBefore = await snapshotDirectory(project);
    const registry = stubRegistry(new Map());
    failCacheCopy(t, "ENOSPC");

    await assert.rejects(
      applyRecipeObject(recipe, dryRunOptions, registry),
      // A full disk holds the copy, so the message names the file the copy was writing.
      cacheCopyError(
        "ENOSPC",
        "/temporary/cache/index-v5/bucket",
        "Free space in the system's temporary folder",
      ),
    );

    assert.deepEqual(registry.requests, []);
    assert.deepEqual(await snapshotDirectory(project), projectBefore);
  });
});

// The copy leaves out every entry a lookup could not read, so it fails only for a reason outside
// the cache's contents, such as a full disk, or a cache that another program changes during the
// copy. The dry run then cannot tell whether apply removes the staging folder, so it stops rather
// than list a decision apply may not make. The locked package is missing too, so the dry run has
// already rebuilt it in a temporary folder of its own, which it still removes.
test("apply --dry-run stops with the cause when it cannot copy the cache to check a .calavera/.staging folder, and removes its temporary folders", async (t) => {
  await inProject(async ({ project }) => {
    await installArtifact();
    await mkdir(CACHE_PATH, { recursive: true });
    await mkdir(STAGING_ROOT, { recursive: true });
    await cp(`.calavera/packages/${ID}/0.1.0`, `${STAGING_ROOT}/${ID}`, { recursive: true });
    await rm(".calavera/packages", { recursive: true });
    const projectBefore = await snapshotDirectory(project);
    const registry = stubRegistry(new Map());
    const folders = recordTemporaryFolders(t, "calavera-");
    // The first copy rebuilds the locked package; the second is the staging folder's check.
    failCacheCopy(t, "EMFILE", 2);

    await assert.rejects(
      applyRecipeObject(recipe, dryRunOptions, registry),
      cacheCopyError("EMFILE", "/cache/index-v5/bucket", "Fix what the error code names"),
    );

    assert.deepEqual(
      folders.map((folder) => basename(folder).replace(/[^-]+$/, "")),
      ["calavera-locked-artifact-", "calavera-staging-check-"],
    );
    for (const folder of folders) {
      await assert.rejects(lstat(folder), { code: "ENOENT" }, `${folder} was left behind`);
    }
    assert.deepEqual(await snapshotDirectory(project), projectBefore);
  });
});

// Two old staging folders: the first check succeeds but its temporary folder cannot be removed,
// and the second check cannot copy the cache. The dry run stops with the copy's failure, and the
// folder the first check left joins it, because the plan that recorded that folder is not
// returned.
test("apply --dry-run stops with the copy failure and every folder an earlier .calavera/.staging check left", async (t) => {
  await inProject(async () => {
    const SECOND = "skill-code-review";
    const twoArtifacts = { ...recipe, ai: [{ id: ID }, { id: SECOND }] };
    const releases = new Map([
      [ID, "0.1.0"],
      [SECOND, "0.3.0"],
    ]);
    await applyRecipeObject(twoArtifacts, applyOptions, stubRegistry(releases));
    await mkdir(CACHE_PATH, { recursive: true });
    await mkdir(STAGING_ROOT, { recursive: true });
    for (const [id, version] of releases) {
      await cp(`.calavera/packages/${id}/${version}`, `${STAGING_ROOT}/${id}`, { recursive: true });
    }
    const folders = recordTemporaryFolders(t, "calavera-staging-check-");
    // The checks run in name order, so skill-code-review's copy succeeds and the second fails.
    failCacheCopy(t, "ENOSPC", 2);
    const originalRm = fsPromises.rm;
    t.mock.method(fsPromises, "rm", async (/** @type {string} */ path, ...rest) => {
      if (path === folders[0]) throw Object.assign(new Error("EBUSY: busy"), { code: "EBUSY" });
      return originalRm(path, ...rest);
    });
    syncBuiltinESMExports();

    try {
      await assert.rejects(
        applyRecipeObject(twoArtifacts, dryRunOptions, stubRegistry(new Map())),
        (/** @type {unknown} */ error) => {
          assert.ok(error instanceof AggregateError);
          assert.equal(/** @type {Error} */ (error.cause).name, "CacheCopyError");
          assert.deepEqual(
            error.errors.map((/** @type {{ code?: unknown }} */ failure) => failure.code),
            ["ENOSPC", "EBUSY"],
          );
          assert.match(error.message, new RegExp(`\\nNot removed ${folders[0]}: `));
          return true;
        },
      );
    } finally {
      await Promise.all(
        folders.map((folder) => originalRm(folder, { recursive: true, force: true })),
      );
    }
    assert.equal(folders.length, 2);
  });
});

/** Packs the workspace package of `ID` into `destination`, as the registry would serve it. */
async function packArtifact(/** @type {string} */ destination) {
  const packageRoot = fileURLToPath(new URL(`../../artifacts/${ID}/`, import.meta.url));
  await new Promise((done, fail) =>
    execFile("pnpm", ["pack", "--pack-destination", destination], { cwd: packageRoot }, (error) =>
      error ? fail(error) : done(undefined),
    ),
  );
  const name = (await readdir(destination)).find((entry) => entry.endsWith(".tgz"));
  assert.ok(name, "pnpm pack wrote no tarball");
  const path = join(destination, name);
  const bytes = await readFile(path);
  const manifest = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  return {
    name: manifest.name,
    version: manifest.version,
    path,
    integrity: `sha512-${createHash("sha512").update(bytes).digest("base64")}`,
    shasum: createHash("sha1").update(bytes).digest("hex"),
    manifest,
  };
}

/** @param {string} cwd @param {string[]} args @param {string} registry */
function runCli(cwd, args, registry) {
  return /** @type {Promise<{ code: number | null, stdout: string, stderr: string }>} */ (
    new Promise((done) => {
      execFile(
        process.execPath,
        [cli, ...args],
        {
          cwd,
          env: {
            ...process.env,
            npm_config_registry: registry,
            "npm_config_@schalkneethling:registry": registry,
          },
        },
        (error, stdout, stderr) =>
          done({
            code: error ? (typeof error.code === "number" ? error.code : null) : 0,
            stdout,
            stderr,
          }),
      );
    })
  );
}

/**
 * Maps every file below `directory` to its inode number. cacache replaces an index bucket by
 * renaming a new file over it, which gives the same bytes and mode a new inode, so only the inode
 * shows that the lookup wrote it.
 *
 * @param {string} directory
 * @returns {Promise<Record<string, bigint>>}
 */
async function inodes(directory) {
  /** @type {Record<string, bigint>} */
  const entries = {};
  for (const entry of await readdir(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    entries[path] = (await lstat(path, { bigint: true })).ino;
  }
  return entries;
}

// The real CLI and npm's cache: no earlier check refuses a linked cache, and the real offline lookup
// rebuilds the package from the copy of the link target's files. That lookup rewrites the index
// bucket it reads, with the same bytes, so a copy that keeps the link lets it replace the bucket in
// the link target, which the inode numbers show.
test("apply --dry-run through the CLI rebuilds a locked package offline from a copy of a linked npm cache and leaves the link target byte-identical", async () => {
  await using tarballs = await mkdtempDisposable(join(tmpdir(), "calavera-linked-cache-pack-"));
  const packed = await packArtifact(tarballs.path);
  const registry = await startRegistry({
    local: new Map([[packed.name, packed]]),
    fetchUpstream: async (url) => {
      throw new Error(`The test registry does not forward ${url}.`);
    },
  });
  try {
    await inProject(async ({ project, outside }) => {
      const install = await runCli(project, ["artifacts", "install"], registry.url);
      assert.equal(install.code, 0, install.stderr);
      // The install filled a real npm cache; it moves outside the project behind the link.
      await rm(outside, { recursive: true });
      await rename(CACHE_PATH, outside);
      await linkCacheAndRemovePackages(CACHE_PATH, outside);
      const projectBefore = await snapshotDirectory(project);
      const outsideBefore = await snapshotDirectory(outside);
      const inodesBefore = await inodes(outside);
      const requestsBefore = registry.requests.length;

      const dryRun = await runCli(
        project,
        ["apply", "--dry-run", "--json", "--no-install", "--yes"],
        registry.url,
      );

      assert.equal(dryRun.code, 0, dryRun.stderr);
      assert.equal(JSON.parse(dryRun.stdout).dryRun, true);
      // The rebuild ran offline, from the files of the linked cache.
      assert.deepEqual(registry.requests.slice(requestsBefore), []);
      assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
      assert.deepEqual(
        await inodes(outside),
        inodesBefore,
        "the lookup rewrote a file in the link target",
      );
      // ADR-0024, Decision 8: this test postdates the ADR's list, and it is a Group 1 test, a CLI
      // dry run of a recipe that selects an artifact followed by a whole-project comparison. Every
      // artifact is locked, so the plan records the lock's digest and no artifact, and it is the
      // dry run's only write.
      await assertOnlyApplyPlanWritten(
        projectBefore,
        await snapshotDirectory(project),
        expectedApplyPlan({
          recipe: JSON.parse(dryRun.stdout).recipe,
          lock: await readFile(join(project, ".calavera/artifacts.lock.json")),
          // ADR-0029, Decision 6: the plan records the hash of the copy the rebuild would restore.
          packageCopies: JSON.parse(dryRun.stdout).packageCopies,
        }),
        project,
      );
    });
  } finally {
    await registry.close();
  }
});
