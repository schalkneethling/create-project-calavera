// #1336: a dry run rebuilds a locked package that is missing from `.calavera/packages` through a
// copy of the project's artifact cache, so the lookup cannot change the project's cache. When
// `.calavera/cache/npm` is a symbolic link to a folder outside the project, no earlier check
// refuses it, because apply itself uses a linked cache (#1193 refuses only the folders an artifact
// transaction writes into). The copy holds the files the link points to rather than another link,
// so the dry run's lookup never reads or writes through the link, and Calavera never writes outside
// the project through a link.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtempDisposable,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { startRegistry } from "../../../scripts/rehearsal-registry.mjs";
import { CACHE_PATH } from "../src/artifact-lifecycle.js";
import { applyRecipeObject } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { snapshotDirectory } from "./project-snapshot.mjs";

const cli = fileURLToPath(new URL("../src/index.js", import.meta.url));
const ID = "skill-project-goal";
const CONFIG = "calavera.config.json";
const recipe = { ...buildRecipe("minimal", [], "npm"), ai: [{ id: ID }] };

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
        // Stands in for any write the registry makes to the cache it is given, such as an npm
        // cache entry. The real offline lookup writes none today, so only a resolver that writes
        // shows where a write would land.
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

test("apply --dry-run stops with the cause when it cannot copy a linked cache, and changes nothing", async () => {
  await inProject(async ({ project, outside }) => {
    await installArtifact();
    // A link inside the target that leads nowhere, so copying the target's files fails.
    await symlink(join(outside, "missing"), join(outside, "broken"));
    await linkCacheAndRemovePackages(CACHE_PATH, outside);
    const projectBefore = await snapshotDirectory(project);
    const outsideBefore = await snapshotDirectory(outside);
    const registry = stubRegistry(new Map());

    await assert.rejects(applyRecipeObject(recipe, dryRunOptions, registry), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(
        error.message,
        `Calavera could not copy the artifact cache ${CACHE_PATH} (ENOENT), which a dry run resolves through so that it never changes the cache. Make sure every file and link in ${CACHE_PATH} can be read, then run the dry run again.`,
      );
      assert.equal(/** @type {{ code?: unknown }} */ (error).code, "ENOENT");
      assert.equal(/** @type {{ code?: unknown }} */ (error.cause).code, "ENOENT");
      return true;
    });

    assert.deepEqual(registry.requests, []);
    assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
    assert.deepEqual(await snapshotDirectory(project), projectBefore);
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

// The real CLI and npm's cache: no earlier check refuses a linked cache, and the real offline lookup
// rebuilds the package from the copy of the link target's files. The real lookup writes nothing to
// its cache today, so this test passes with the copy that keeps the link too; the tests above, whose
// lookup writes, are the ones that fail when the copy keeps the link.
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
      assert.deepEqual(await snapshotDirectory(project), projectBefore);
    });
  } finally {
    await registry.close();
  }
});
