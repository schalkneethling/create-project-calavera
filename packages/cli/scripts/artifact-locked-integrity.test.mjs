// Issue #655: a locked artifact version that `artifacts install`, or an `artifacts update` naming
// another artifact, resolves again must arrive with the integrity the lock records. A published
// version's bytes never change on the public registry, but a mirror, or a changed project `.npmrc`,
// can serve other bytes for the same version. The command stops before it changes the lock, and
// says which package, version, integrity values, and registry are involved, and how to update the
// artifact on purpose. `artifacts update <id>` for that artifact is the intentional path, so it
// accepts the new integrity.
//
// Issue #1369: `artifacts update --all` advances every selection, but one whose tag resolves to the
// version already locked is not advanced, so it is refused the same way. Every selection is checked
// before any package is downloaded, so a refusal also leaves the artifact that would have advanced
// unchanged.
import assert from "node:assert/strict";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { snapshotDirectory as snapshot } from "./project-snapshot.mjs";

const LOCK_PATH = ".calavera/artifacts.lock.json";
const CONFIG = "calavera.config.json";
// The integrity the registry stand-in reports unless a test changes it.
const LOCKED_INTEGRITY = `sha512-${"a".repeat(86)}==`;
const CHANGED_INTEGRITY = `sha512-${"b".repeat(86)}==`;
// A mirror whose configured URL holds a token in its path. Only its origin may appear in output.
const MIRROR = { origin: "https://mirror.example:8443", source: "project .npmrc" };
const MIRROR_TARBALL = "https://mirror.example:8443/npm/SECRET-PATH-TOKEN/package.tgz";

/** @param {string[]} ids */
function recipeWith(ids) {
  return { ...buildRecipe("minimal", [], "pnpm"), ai: ids.map((id) => ({ id })) };
}

/**
 * The registry stand-in, serving the workspace payloads, with the integrity and the registry of
 * each resolution taken from `served` when it names the artifact, as a mirror would serve them.
 * `extracted` lists the ID of each package it downloads and extracts, and `tags` the release tag
 * of each resolve request.
 *
 * @param {Map<string, string>} releases
 * @param {Map<string, string>} served Integrity per artifact ID.
 */
function mirrorRegistry(releases, served) {
  const registry = stubRegistry(releases, { registry: MIRROR });
  /** @type {string[]} */
  const extracted = [];
  /** @type {(string | undefined)[]} */
  const tags = [];
  return {
    ...registry,
    extracted,
    tags,
    extract: async (
      /** @type {Parameters<typeof registry.extract>[0]} */ resolution,
      /** @type {string} */ destination,
    ) => {
      extracted.push(resolution.artifact.id);
      return registry.extract(resolution, destination);
    },
    resolve: async (/** @type {Parameters<typeof registry.resolve>[0]} */ request) => {
      tags.push(request.tag);
      const resolution = await registry.resolve(request);
      const integrity = served.get(request.id);
      return integrity ? { ...resolution, integrity, resolved: MIRROR_TARBALL } : resolution;
    },
  };
}

/**
 * Runs `callback` in a new project whose recipe selects `ids`, each installed and locked through
 * the registry stand-in at the version in `releases`.
 *
 * @param {string[]} ids
 * @param {Map<string, string>} releases
 * @param {() => Promise<void>} callback
 */
async function inLockedProject(ids, releases, callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-locked-integrity-"));
  const originalDirectory = process.cwd();
  process.chdir(project.path);
  try {
    await writeFile(
      "package.json",
      `${JSON.stringify({ name: "fixture", scripts: {} }, null, 2)}\n`,
    );
    await writeFile(CONFIG, `${JSON.stringify(recipeWith(ids), null, 2)}\n`);
    await runArtifactCommand(
      { config: CONFIG, dryRun: false, artifactAction: "install" },
      stubRegistry(releases),
    );
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

async function readLock() {
  return JSON.parse(await readFile(LOCK_PATH, "utf8"));
}

/**
 * Asserts that `error` is the refusal for skill-project-goal at 0.1.0 served by the mirror.
 *
 * @param {unknown} error
 */
function assertRefusal(error) {
  assert.ok(error instanceof Error);
  const { message } = error;
  assert.match(message, /@schalkneethling\/calavera-skill-project-goal@0\.1\.0/);
  assert.ok(message.includes(LOCKED_INTEGRITY), "names the integrity the lock records");
  assert.ok(message.includes(CHANGED_INTEGRITY), "names the integrity the registry served");
  assert.ok(message.includes(MIRROR.origin), "names the registry's origin");
  assert.ok(
    message.includes("pnpm dlx create-project-calavera artifacts update skill-project-goal"),
    "names the command that updates the artifact on purpose",
  );
  assert.ok(!message.includes("SECRET-PATH-TOKEN"), "never prints the registry or tarball path");
  return true;
}

test("artifacts install accepts a locked version the registry serves with the locked integrity", async () => {
  const releases = new Map([["skill-project-goal", "0.1.0"]]);
  await inLockedProject(["skill-project-goal"], releases, async () => {
    const before = await snapshot();
    const registry = mirrorRegistry(releases, new Map([["skill-project-goal", LOCKED_INTEGRITY]]));

    const [lockedEntry] = (await readLock()).artifacts;

    await runArtifactCommand(
      { config: CONFIG, dryRun: false, artifactAction: "install" },
      registry,
    );

    assert.deepEqual(registry.requests, [{ id: "skill-project-goal", version: "0.1.0" }]);
    // The lock records the mirror's tarball URL for the same bytes, and nothing else changes.
    const [entry] = (await readLock()).artifacts;
    assert.deepEqual(entry, { ...lockedEntry, resolved: MIRROR_TARBALL });
    const { [LOCK_PATH]: _lockBefore, ...unchangedBefore } = before;
    const { [LOCK_PATH]: _lockAfter, ...unchangedAfter } = await snapshot();
    assert.deepEqual(unchangedAfter, unchangedBefore);
  });
});

for (const dryRun of [false, true]) {
  test(`artifacts install${dryRun ? " --dry-run" : ""} refuses a locked version the registry serves with other bytes, and changes nothing`, async () => {
    const releases = new Map([["skill-project-goal", "0.1.0"]]);
    await inLockedProject(["skill-project-goal"], releases, async () => {
      const before = await snapshot();
      const registry = mirrorRegistry(
        releases,
        new Map([["skill-project-goal", CHANGED_INTEGRITY]]),
      );

      await assert.rejects(
        runArtifactCommand({ config: CONFIG, dryRun, artifactAction: "install" }, registry),
        assertRefusal,
      );

      // The refusal comes before the download, so the changed bytes are never fetched.
      assert.deepEqual(registry.extracted, []);
      assert.deepEqual(await snapshot(), before);
    });
  });
}

test("artifacts update naming another artifact refuses a locked version the registry serves with other bytes", async () => {
  const releases = new Map([
    ["skill-project-goal", "0.1.0"],
    ["skill-code-review", "0.1.0"],
  ]);
  await inLockedProject(["skill-project-goal", "skill-code-review"], releases, async () => {
    const before = await snapshot();
    releases.set("skill-code-review", "0.2.0");
    const registry = mirrorRegistry(releases, new Map([["skill-project-goal", CHANGED_INTEGRITY]]));

    await assert.rejects(
      runArtifactCommand(
        {
          config: CONFIG,
          dryRun: false,
          artifactAction: "update",
          artifactId: "skill-code-review",
        },
        registry,
      ),
      assertRefusal,
    );

    assert.ok(
      !registry.extracted.includes("skill-project-goal"),
      "the changed bytes are never fetched",
    );
    assert.deepEqual(await snapshot(), before);
  });
});

test("artifacts update naming the artifact accepts the bytes the registry now serves and locks their integrity", async () => {
  const releases = new Map([["skill-project-goal", "0.1.0"]]);
  await inLockedProject(["skill-project-goal"], releases, async () => {
    const registry = mirrorRegistry(releases, new Map([["skill-project-goal", CHANGED_INTEGRITY]]));

    await runArtifactCommand(
      {
        config: CONFIG,
        dryRun: false,
        artifactAction: "update",
        artifactId: "skill-project-goal",
      },
      registry,
    );

    // The update resolves the tag again, without the locked version, and without --tag follows
    // latest.
    assert.deepEqual(registry.requests, [{ id: "skill-project-goal", version: undefined }]);
    assert.deepEqual(registry.tags, ["latest"]);
    const [entry] = (await readLock()).artifacts;
    assert.equal(entry.version, "0.1.0");
    assert.equal(entry.integrity, CHANGED_INTEGRITY);
  });
});

test("the refusal for an artifact locked on next names the update that keeps it on next", async () => {
  const releases = new Map([["skill-project-goal", "0.1.0"]]);
  await inLockedProject(["skill-project-goal"], releases, async () => {
    await runArtifactCommand(
      {
        config: CONFIG,
        dryRun: false,
        artifactAction: "update",
        artifactId: "skill-project-goal",
        artifactTag: "next",
      },
      stubRegistry(releases),
    );
    const registry = mirrorRegistry(releases, new Map([["skill-project-goal", CHANGED_INTEGRITY]]));

    await assert.rejects(
      runArtifactCommand({ config: CONFIG, dryRun: false, artifactAction: "install" }, registry),
      (/** @type {unknown} */ error) => {
        assertRefusal(error);
        const { message } = /** @type {Error} */ (error);
        assert.ok(
          message.includes(
            "pnpm dlx create-project-calavera artifacts update skill-project-goal --tag next, which resolves the next tag",
          ),
          message,
        );
        return true;
      },
    );
  });
});

// Two locked artifacts at 0.1.0. skill-code-review comes first in the recipe, so it would be
// downloaded before skill-project-goal if the check ran per artifact.
const BOTH = ["skill-code-review", "skill-project-goal"];

for (const dryRun of [false, true]) {
  test(`artifacts update --all${dryRun ? " --dry-run" : ""} refuses a version that stays locked but arrives with other bytes, and changes nothing`, async () => {
    const releases = new Map([
      ["skill-code-review", "0.1.0"],
      ["skill-project-goal", "0.1.0"],
    ]);
    await inLockedProject(BOTH, releases, async () => {
      const before = await snapshot();
      // skill-code-review advances, and skill-project-goal's latest tag still names 0.1.0.
      releases.set("skill-code-review", "0.2.0");
      const registry = mirrorRegistry(
        releases,
        new Map([["skill-project-goal", CHANGED_INTEGRITY]]),
      );

      await assert.rejects(
        runArtifactCommand(
          { config: CONFIG, dryRun, artifactAction: "update", artifactAll: true },
          registry,
        ),
        assertRefusal,
      );

      // The refusal comes before any download, including the artifact that would have advanced.
      assert.deepEqual(registry.extracted, []);
      assert.deepEqual(await snapshot(), before);
    });
  });
}

test("artifacts update --all advances an artifact and keeps a version that arrives with the locked bytes", async () => {
  const releases = new Map([
    ["skill-code-review", "0.1.0"],
    ["skill-project-goal", "0.1.0"],
  ]);
  await inLockedProject(BOTH, releases, async () => {
    const lockedGoal = (await readLock()).artifacts.find(
      (/** @type {{ id: string }} */ { id }) => id === "skill-project-goal",
    );
    releases.set("skill-code-review", "0.2.0");
    // The advancing artifact's new version has its own bytes, so an integrity other than the one
    // its old version's lock entry records is not a conflict.
    const registry = mirrorRegistry(
      releases,
      new Map([
        ["skill-code-review", CHANGED_INTEGRITY],
        ["skill-project-goal", LOCKED_INTEGRITY],
      ]),
    );

    await runArtifactCommand(
      { config: CONFIG, dryRun: false, artifactAction: "update", artifactAll: true },
      registry,
    );

    assert.deepEqual(registry.extracted, BOTH);
    const entries = new Map(
      (await readLock()).artifacts.map((/** @type {{ id: string }} */ entry) => [entry.id, entry]),
    );
    assert.equal(entries.get("skill-code-review").version, "0.2.0");
    assert.equal(entries.get("skill-code-review").integrity, CHANGED_INTEGRITY);
    // The same bytes from the mirror: only the tarball URL changes.
    assert.deepEqual(entries.get("skill-project-goal"), {
      ...lockedGoal,
      resolved: MIRROR_TARBALL,
    });
  });
});

test("artifacts update naming the artifact accepts the bytes that update --all refuses", async () => {
  const releases = new Map([
    ["skill-code-review", "0.1.0"],
    ["skill-project-goal", "0.1.0"],
  ]);
  await inLockedProject(BOTH, releases, async () => {
    releases.set("skill-code-review", "0.2.0");
    const registry = mirrorRegistry(releases, new Map([["skill-project-goal", CHANGED_INTEGRITY]]));

    await runArtifactCommand(
      {
        config: CONFIG,
        dryRun: false,
        artifactAction: "update",
        artifactId: "skill-project-goal",
      },
      registry,
    );

    const entries = new Map(
      (await readLock()).artifacts.map((/** @type {{ id: string }} */ entry) => [entry.id, entry]),
    );
    assert.equal(entries.get("skill-project-goal").version, "0.1.0");
    assert.equal(entries.get("skill-project-goal").integrity, CHANGED_INTEGRITY);
    // The other artifact keeps its locked version, because the update names only one.
    assert.equal(entries.get("skill-code-review").version, "0.1.0");
  });
});

test("the refusal under update --all names the update on the channel the run resolved, not the locked one", async () => {
  const releases = new Map([["skill-project-goal", "0.1.0"]]);
  await inLockedProject(["skill-project-goal"], releases, async () => {
    // Locked on next at 0.1.0, which latest now names as well.
    await runArtifactCommand(
      {
        config: CONFIG,
        dryRun: false,
        artifactAction: "update",
        artifactId: "skill-project-goal",
        artifactTag: "next",
      },
      stubRegistry(releases),
    );
    const registry = mirrorRegistry(releases, new Map([["skill-project-goal", CHANGED_INTEGRITY]]));

    await assert.rejects(
      runArtifactCommand(
        { config: CONFIG, dryRun: false, artifactAction: "update", artifactAll: true },
        registry,
      ),
      (/** @type {unknown} */ error) => {
        assertRefusal(error);
        const { message } = /** @type {Error} */ (error);
        // The remedy does on purpose what the refused update would have done: follow latest.
        assert.ok(
          message.includes(
            "pnpm dlx create-project-calavera artifacts update skill-project-goal, which resolves the latest tag",
          ),
          message,
        );
        return true;
      },
    );
    assert.deepEqual(registry.tags, ["latest"]);
  });
});

test("the refusal under update --all --tag next names the update that follows next", async () => {
  const releases = new Map([["skill-project-goal", "0.1.0"]]);
  // Locked on latest at 0.1.0, which next names as well.
  await inLockedProject(["skill-project-goal"], releases, async () => {
    const registry = mirrorRegistry(releases, new Map([["skill-project-goal", CHANGED_INTEGRITY]]));

    await assert.rejects(
      runArtifactCommand(
        {
          config: CONFIG,
          dryRun: false,
          artifactAction: "update",
          artifactAll: true,
          artifactTag: "next",
        },
        registry,
      ),
      (/** @type {unknown} */ error) => {
        assertRefusal(error);
        const { message } = /** @type {Error} */ (error);
        assert.ok(
          message.includes(
            "pnpm dlx create-project-calavera artifacts update skill-project-goal --tag next, which resolves the next tag",
          ),
          message,
        );
        return true;
      },
    );
    assert.deepEqual(registry.tags, ["next"]);
  });
});
