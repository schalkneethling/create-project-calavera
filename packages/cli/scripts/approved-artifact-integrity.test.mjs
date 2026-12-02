// Issue #1364: where apply resolves a pinned artifact version again, it refuses a registry
// integrity that differs from the one it pinned, as `artifacts install` refuses one for a locked
// version (#655). The two sites are the rebuild of a locked package that is missing from
// `.calavera/packages` (`rebuildLockedPackage`), which compares the lock entry's integrity, and the
// install of an approved version (`approvedArtifacts`, from `init --apply`), which compares the
// integrity the dry run reported. Both stop before anything is downloaded, and before the lock or
// the installed artifact changes. An approved version stops with the dry-run command as its
// remedy, not `artifacts install --dry-run`, because that command resolves the tag again and so
// cannot reproduce what was approved (ADR-0024, Decision 4). ADR-0024 also makes an approved
// version that can no longer be resolved stop with the artifact and the version named.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  mkdtempDisposable,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { applyRecipeObject } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { snapshotDirectory as snapshot } from "./project-snapshot.mjs";

const binPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const stubRegistryPreload = fileURLToPath(
  new URL("../fixtures/stub-registry/register.mjs", import.meta.url),
);

const ID = "skill-project-goal";
const PACKAGE = "@schalkneethling/calavera-skill-project-goal";
const APPROVED_INTEGRITY = `sha512-${"a".repeat(86)}==`;
const CHANGED_INTEGRITY = `sha512-${"b".repeat(86)}==`;
// A mirror whose configured URL holds a token in its path. Only its origin may appear in output.
const MIRROR = { origin: "https://mirror.example:8443", source: "project .npmrc" };
const MIRROR_TARBALL = "https://mirror.example:8443/npm/SECRET-PATH-TOKEN/package.tgz";

const applyOptions = {
  json: true,
  noInstall: true,
  assumeYes: true,
  writeConfig: true,
  config: "calavera.config.json",
};

const recipe = { ...buildRecipe("minimal", [], "npm"), ai: [{ id: ID }] };

/**
 * The registry stand-in, serving the workspace payload at `version`. A request that names an
 * exact version gets `pinnedIntegrity`, as a mirror that serves other bytes for that version
 * would; a request for the tag gets the integrity the stand-in always reports. `extracted` lists
 * each artifact it downloads.
 *
 * @param {string} version
 * @param {{ pinnedIntegrity?: string, unavailable?: boolean }} [options]
 */
function mirrorRegistry(version, { pinnedIntegrity, unavailable = false } = {}) {
  const registry = stubRegistry(new Map([[ID, version]]), { registry: MIRROR });
  /** @type {string[]} */
  const extracted = [];
  return {
    ...registry,
    extracted,
    resolve: async (/** @type {Parameters<typeof registry.resolve>[0]} */ request) => {
      if (request.version && unavailable) {
        throw Object.assign(
          new Error(`No matching version found for ${PACKAGE}@${request.version}.`),
          {
            code: "ETARGET",
          },
        );
      }
      const resolution = await registry.resolve(request);
      return request.version && pinnedIntegrity
        ? { ...resolution, integrity: pinnedIntegrity, resolved: MIRROR_TARBALL }
        : resolution;
    },
    extract: async (
      /** @type {Parameters<typeof registry.extract>[0]} */ resolution,
      /** @type {string} */ destination,
    ) => {
      extracted.push(resolution.artifact.id);
      return registry.extract(resolution, destination);
    },
  };
}

/** @param {() => Promise<void>} callback */
async function inProject(callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-approved-integrity-"));
  const originalDirectory = process.cwd();
  process.chdir(project.path);
  try {
    await writeFile(
      "package.json",
      `${JSON.stringify({ name: "fixture", scripts: {} }, null, 2)}\n`,
    );
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/**
 * Asserts that `message` names the package, the version, both integrity values, and only the
 * origin of the registry.
 *
 * @param {string} message
 * @param {string} expected The integrity the refusal compares with.
 */
function assertNamesTheMismatch(message, expected) {
  assert.ok(message.includes(`${PACKAGE}@0.1.0`), "names the package and the version");
  assert.ok(message.includes(expected), "names the integrity Calavera expected");
  assert.ok(message.includes(CHANGED_INTEGRITY), "names the integrity the registry served");
  assert.ok(message.includes(MIRROR.origin), "names the registry's origin");
  assert.ok(!message.includes("SECRET-PATH-TOKEN"), "never prints the registry or tarball path");
}

test("apply refuses an approved version that the registry serves with other bytes, before it downloads or locks anything (#1364)", async () => {
  await inProject(async () => {
    const preview = await applyRecipeObject(
      recipe,
      { ...applyOptions, dryRun: true },
      mirrorRegistry("0.1.0"),
    );
    assert.equal(preview.autoInstalledArtifacts[0].integrity, APPROVED_INTEGRITY);
    const before = await snapshot();
    const registry = mirrorRegistry("0.1.0", { pinnedIntegrity: CHANGED_INTEGRITY });

    await assert.rejects(
      () =>
        applyRecipeObject(
          recipe,
          { ...applyOptions, approvedArtifacts: preview.autoInstalledArtifacts },
          registry,
        ),
      (/** @type {Error} */ error) => {
        assertNamesTheMismatch(error.message, APPROVED_INTEGRITY);
        assert.ok(error.message.includes("the dry run that approved it reported"));
        // No dry-run command was given, so the remedy names the dry run in words.
        assert.ok(error.message.includes("run the dry run again"));
        assert.ok(
          !error.message.includes("artifacts install --dry-run"),
          "the remedy is a new dry run, not an install that resolves the tag again",
        );
        return true;
      },
    );
    assert.deepEqual(registry.extracted, [], "nothing is downloaded");
    assert.deepEqual(
      await snapshot(),
      before,
      "the lock and the artifact outputs stay as they were",
    );
  });
});

test("apply installs an approved version that the registry serves with the approved bytes (#1364)", async () => {
  await inProject(async () => {
    const preview = await applyRecipeObject(
      recipe,
      { ...applyOptions, dryRun: true },
      mirrorRegistry("0.1.0"),
    );

    const result = await applyRecipeObject(
      recipe,
      { ...applyOptions, approvedArtifacts: preview.autoInstalledArtifacts },
      mirrorRegistry("0.2.0", { pinnedIntegrity: APPROVED_INTEGRITY }),
    );

    assert.deepEqual(
      result.autoInstalledArtifacts.map(({ id, version, integrity }) => ({
        id,
        version,
        integrity,
      })),
      [{ id: ID, version: "0.1.0", integrity: APPROVED_INTEGRITY }],
    );
  });
});

test("apply stops on an approved version that can no longer be resolved, naming the artifact and the version (ADR-0024)", async () => {
  await inProject(async () => {
    const preview = await applyRecipeObject(
      recipe,
      { ...applyOptions, dryRun: true },
      mirrorRegistry("0.1.0"),
    );
    const before = await snapshot();
    const registry = mirrorRegistry("0.2.0", { unavailable: true });

    await assert.rejects(
      () =>
        applyRecipeObject(
          recipe,
          { ...applyOptions, approvedArtifacts: preview.autoInstalledArtifacts },
          registry,
        ),
      (/** @type {Error} */ error) => {
        assert.match(error.message, new RegExp(`${ID} 0\\.1\\.0`));
        assert.match(error.message, /the version the dry run approved/);
        assert.ok(!error.message.includes("artifacts install --dry-run"));
        // The registry's own error stays reachable for diagnostics.
        assert.equal(/** @type {{ code?: string }} */ (error.cause?.cause)?.code, "ETARGET");
        return true;
      },
    );
    assert.deepEqual(registry.extracted, []);
    assert.deepEqual(await snapshot(), before);
  });
});

for (const dryRun of [false, true]) {
  test(`${dryRun ? "apply --dry-run" : "apply"} refuses to rebuild a locked package that the cache serves with other bytes than the lock records (#1364)`, async () => {
    await inProject(async () => {
      await applyRecipeObject(recipe, applyOptions, mirrorRegistry("0.1.0"));
      await rm(".calavera/packages", { recursive: true });
      const before = await snapshot();
      const registry = mirrorRegistry("0.1.0", { pinnedIntegrity: CHANGED_INTEGRITY });

      await assert.rejects(
        () => applyRecipeObject(recipe, { ...applyOptions, dryRun }, registry),
        (/** @type {Error} */ error) => {
          assertNamesTheMismatch(error.message, APPROVED_INTEGRITY);
          assert.match(error.message, /artifact lock records/);
          assert.match(error.message, /missing from, or changed in, \.calavera\/packages/);
          assert.match(
            error.message,
            /run create-project-calavera artifacts update skill-project-goal, with --config/,
          );
          // A caller that reports only a code, such as the staging-leftover check, still says why.
          assert.equal(/** @type {{ code?: string }} */ (error).code, "EINTEGRITY");
          return true;
        },
      );
      assert.deepEqual(registry.extracted, [], "the changed package is never extracted");
      assert.deepEqual(await snapshot(), before, "the package is not restored");
    });
  });
}

test("apply rebuilds a locked package that the cache serves with the locked bytes (#1364)", async () => {
  await inProject(async () => {
    await applyRecipeObject(recipe, applyOptions, mirrorRegistry("0.1.0"));
    const installed = await snapshot();
    await rm(".calavera/packages", { recursive: true });

    await applyRecipeObject(
      recipe,
      applyOptions,
      mirrorRegistry("0.1.0", { pinnedIntegrity: APPROVED_INTEGRITY }),
    );

    assert.deepEqual(await snapshot(), installed);
  });
});

test("artifacts install keeps naming the integrity the artifact lock records when it refuses other bytes (#655, #1364)", async () => {
  await inProject(async () => {
    await applyRecipeObject(recipe, applyOptions, mirrorRegistry("0.1.0"));
    await writeFile("calavera.config.json", `${JSON.stringify(recipe, null, 2)}\n`);

    await assert.rejects(
      () =>
        runArtifactCommand(
          { config: "calavera.config.json", dryRun: false, artifactAction: "install" },
          mirrorRegistry("0.1.0", { pinnedIntegrity: CHANGED_INTEGRITY }),
        ),
      (/** @type {Error} */ error) => {
        assertNamesTheMismatch(error.message, APPROVED_INTEGRITY);
        assert.ok(
          error.message.includes(
            `but the artifact lock records ${APPROVED_INTEGRITY} for that version`,
          ),
        );
        return true;
      },
    );
  });
});

/**
 * Runs the real CLI in `cwd` against the stub registry that `settingsPath` configures.
 *
 * @param {string} cwd
 * @param {string} settingsPath
 * @param {string[]} args
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runCli(cwd, settingsPath, args) {
  return new Promise((resolvePromise) => {
    execFile(
      process.execPath,
      ["--import", stubRegistryPreload, binPath, ...args],
      { cwd, env: { ...process.env, CALAVERA_STUB_REGISTRY: settingsPath } },
      (error, stdout, stderr) => {
        resolvePromise({
          code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          stdout,
          stderr,
        });
      },
    );
  });
}

for (const config of ["calavera.config.json", "recipes/calavera.json"]) {
  test(`init --apply ${config === "calavera.config.json" ? "" : "--config "}refuses an approved version the registry serves with other bytes, and names apply --dry-run as the remedy (#1364)`, async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), "calavera-init-integrity-")));
    try {
      const project = join(root, "project");
      const settingsPath = join(root, "registry.json");
      await writeFile(
        settingsPath,
        JSON.stringify({
          releases: { [ID]: "0.1.0" },
          integrity: APPROVED_INTEGRITY,
          pinnedIntegrity: CHANGED_INTEGRITY,
          origin: MIRROR.origin,
        }),
      );
      await mkdir(join(project, "recipes"), { recursive: true });
      await writeFile(
        join(project, "package.json"),
        `${JSON.stringify({ name: "fixture", scripts: {} }, null, 2)}\n`,
      );

      const { code, stderr } = await runCli(project, settingsPath, [
        "init",
        "--apply",
        "--yes",
        "--no-install",
        "--profile",
        "minimal",
        "--package-manager",
        "npm",
        "--ai-artifact",
        ID,
        ...(config === "calavera.config.json" ? [] : ["--config", config]),
      ]);

      assert.notEqual(code, 0);
      assert.ok(stderr.includes(APPROVED_INTEGRITY), stderr);
      assert.ok(stderr.includes(CHANGED_INTEGRITY), stderr);
      assert.ok(
        stderr.includes(
          // The recipe's package manager runs the command (`calaveraCommand`).
          `npm create project-calavera apply -- --dry-run${config === "calavera.config.json" ? "" : ` --config ${config}`} again`,
        ),
        stderr,
      );
      assert.ok(!stderr.includes("artifacts install --dry-run"), stderr);
      await assert.rejects(
        () => readFile(join(project, ".calavera/artifacts.lock.json")),
        /ENOENT/,
        "nothing is locked",
      );
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
}
