// #1561: when the artifact cache holds other bytes under a locked package's integrity, the rebuild
// stops with EINTEGRITY. A dry run reads a copy of the cache in a temporary folder, so the message
// must name the project's cache, not the copy, and its remedy must name the command that
// downloads the locked versions again, because the rebuild itself only reads the cache offline.

import assert from "node:assert/strict";
import { mkdtempDisposable } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { CACHE_PATH, rebuildLockedPackage } from "../src/artifact-lifecycle.js";

const entry = {
  id: "skill-css-tokens",
  tag: "latest",
  version: "1.0.0",
  integrity: "sha512-locked",
};

/** A registry whose cache holds other bytes than `entry`'s integrity, read from `cache`. */
const tamperedCache = {
  resolve: async (/** @type {{ cache: string }} */ request) => ({
    ...request,
    integrity: entry.integrity,
  }),
  extract: async (/** @type {{ cache: string }} */ resolution) => {
    throw Object.assign(new Error(`The artifact cache in ${resolution.cache} holds other bytes`), {
      code: "EINTEGRITY",
    });
  },
};

for (const dryRun of [true, false]) {
  test(`Given a cache with other bytes under the locked integrity, when ${dryRun ? "a dry run" : "apply"} rebuilds the locked package, then it stops with EINTEGRITY, names the project's cache, and leads its remedy with artifacts install`, async () => {
    const previous = process.cwd();
    await using project = await mkdtempDisposable(join(tmpdir(), "calavera-cached-integrity-"));
    await using temporaryRoot = await mkdtempDisposable(join(tmpdir(), "calavera-rebuild-"));
    process.chdir(project.path);
    try {
      await assert.rejects(
        rebuildLockedPackage(entry, temporaryRoot.path, dryRun, tamperedCache),
        (/** @type {Error & { code?: string, cause?: { code?: string } }} */ error) => {
          assert.equal(error.code, "EINTEGRITY");
          assert.equal(error.cause?.code, "EINTEGRITY");
          assert.ok(error.message.includes(`${entry.id} ${entry.version}`), error.message);
          // artifacts install alone recovers, so it comes first, and removing the whole cache,
          // with every other package and the evidence, is only the fallback.
          const install = error.message.indexOf("Run create-project-calavera artifacts install");
          const removal = error.message.indexOf(`remove ${CACHE_PATH}`);
          assert.ok(install !== -1, error.message);
          assert.ok(removal > install, error.message);
          assert.ok(
            error.message.includes("create-project-calavera artifacts install"),
            error.message,
          );
          assert.ok(!error.message.includes(temporaryRoot.path), error.message);
          return true;
        },
      );
    } finally {
      process.chdir(previous);
    }
  });
}
