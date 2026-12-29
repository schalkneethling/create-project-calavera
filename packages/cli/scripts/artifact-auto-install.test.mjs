// Issue #605: a project without a lock entry for a selected artifact previews and applies the
// recipe. Apply installs the unlocked selections first, through the same staging and transaction
// as `artifacts install`, and stops on a conflict or failure without changing the project.
import assert from "node:assert/strict";
import fsPromises, {
  lstat,
  mkdir,
  mkdtempDisposable,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { artifactForId } from "@schalkneethling/calavera-artifact-core";
import Ajv from "ajv";
import { hashArtifactPayload } from "@schalkneethling/calavera-artifact-core/registry";

import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { applyRecipeObject } from "../src/index.js";
import { callMcpTool, createMcpServer } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import { TemporaryFolderError } from "../src/utils/cleanup.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import {
  assertOnlyApplyPlanWritten,
  expectedApplyPlan,
  snapshotDirectory as snapshot,
  startManaged,
} from "./project-snapshot.mjs";
import { vitePlusFixtureRelease, writeVitePlusFormatter } from "./vite-plus-fixtures.mjs";

const artifactPackagesRoot = fileURLToPath(new URL("../../artifacts/", import.meta.url));
const LOCK_PATH = ".calavera/artifacts.lock.json";

const applyOptions = {
  json: true,
  noInstall: true,
  assumeYes: true,
  writeConfig: true,
  config: "calavera.config.json",
};

/** @param {string[]} ids */
function recipeWith(ids) {
  return { ...buildRecipe("minimal", [], "npm"), ai: ids.map((id) => ({ id })) };
}

/**
 * Runs `callback` in a new temporary project that holds only a package.json.
 *
 * @param {() => Promise<void>} callback
 */
async function inProject(callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-auto-install-"));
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

async function readLock() {
  return JSON.parse(await readFile(LOCK_PATH, "utf8"));
}

/** @param {{ id: string, version: string }[]} entries */
function idsAndVersions(entries) {
  return entries.map(({ id, version }) => ({ id, version }));
}

test("apply --dry-run without a lock reports the artifacts it would lock and writes nothing", async () => {
  await inProject(async () => {
    const registry = stubRegistry(
      new Map([
        ["skill-project-goal", "0.1.0"],
        ["hook-block-dangerous-commands", "0.4.0"],
      ]),
    );
    const before = await snapshot();

    const result = await applyRecipeObject(
      recipeWith(["skill-project-goal", "hook-block-dangerous-commands"]),
      { ...applyOptions, dryRun: true },
      registry,
    );

    assert.deepEqual(idsAndVersions(result.autoInstalledArtifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
      { id: "hook-block-dangerous-commands", version: "0.4.0" },
    ]);
    assert.equal(
      result.autoInstalledArtifacts[0].package,
      "@schalkneethling/calavera-skill-project-goal",
    );
    // #956: an output that already matches is reported as unchanged, so only writes count here.
    const aiWrites = result.changes.filter(
      ({ category, type }) => category === "ai" && type === "write",
    );
    assert.deepEqual(aiWrites.map(({ path }) => path).sort(), [
      ".agents/hooks/claude-code/block-dangerous-commands.mjs",
      ".agents/hooks/claude-code/block-dangerous-commands.settings-fragment.json",
      ".agents/skills/project-goal",
    ]);
    assert.equal(
      result.changes.filter(({ path }) => path === ".agents/skills/project-goal").length,
      1,
      "each planned artifact write is reported once",
    );
    assert.deepEqual(await snapshot(), before);
  });
});

test("apply --dry-run reports the registry artifacts resolve from and the npm configuration warnings", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(
      new Map([
        ["skill-project-goal", "0.1.0"],
        ["hook-block-dangerous-commands", "0.4.0"],
      ]),
      {
        // artifact-core also names the setting, for messages only; the report leaves it out.
        registry: {
          origin: "https://npm.example.com",
          source: "project .npmrc",
          setting: "@schalkneethling:registry",
        },
        warnings: [
          "Ignored https-proxy in the project .npmrc: Calavera reads proxies only from user configuration files and environment variables. No other proxy setting applies. To use it, set it in your user .npmrc.",
        ],
      },
    );
    const recipe = recipeWith(["skill-project-goal", "hook-block-dangerous-commands"]);

    const result = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true }, registry);
    assert.deepEqual(result.artifactRegistries, [
      { origin: "https://npm.example.com", source: "project .npmrc" },
    ]);
    assert.deepEqual(result.artifactWarnings, [
      "Ignored https-proxy in the project .npmrc: Calavera reads proxies only from user configuration files and environment variables. No other proxy setting applies. To use it, set it in your user .npmrc.",
    ]);

    const preview = await callMcpTool("dry_run_apply", { recipe }, registry);
    assert.deepEqual(preview.result.artifactRegistries, result.artifactRegistries);
    assert.deepEqual(preview.result.artifactWarnings, result.artifactWarnings);

    await writeFile("calavera.config.json", `${JSON.stringify(recipe, null, 2)}\n`);
    const install = await runArtifactCommand(
      {
        config: "calavera.config.json",
        dryRun: true,
        artifactAction: "install",
      },
      registry,
    );
    assert.deepEqual(install.registries, result.artifactRegistries);
    assert.deepEqual(install.warnings, result.artifactWarnings);
  });
});

test("apply --dry-run reports no registry when the resolver gives none", async () => {
  await inProject(async () => {
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    const result = await applyRecipeObject(
      recipeWith(["skill-project-goal"]),
      { ...applyOptions, dryRun: true },
      registry,
    );
    assert.deepEqual(result.artifactRegistries, []);
    assert.deepEqual(result.artifactWarnings, []);
  });
});

test("apply without a lock installs, locks, and applies the selected artifacts", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));

    const result = await applyRecipeObject(
      recipeWith(["skill-project-goal"]),
      applyOptions,
      registry,
    );

    assert.deepEqual(idsAndVersions(result.autoInstalledArtifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
    ]);
    const lock = await readLock();
    assert.deepEqual(idsAndVersions(lock.artifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
    ]);
    const artifact = artifactForId("skill-project-goal");
    assert.ok(artifact);
    const storePayload = join(".calavera/packages/skill-project-goal/0.1.0", artifact.payload);
    assert.equal(await hashArtifactPayload(storePayload), lock.artifacts[0].payloadHash);
    assert.equal(
      await hashArtifactPayload(".agents/skills/project-goal"),
      await hashArtifactPayload(storePayload),
    );
    assert.ok(
      result.changes.some(
        ({ path, category, type }) =>
          path === ".agents/skills/project-goal" && category === "ai" && type === "write",
      ),
      "the apply result names the artifact output it wrote",
    );
    const state = JSON.parse(await readFile(".calavera/state.json", "utf8"));
    assert.ok(state.aiArtifacts.some(({ path }) => path === ".agents/skills/project-goal"));

    const packageJSON = JSON.parse(await readFile("package.json", "utf8"));
    assert.equal(packageJSON.dependencies, undefined);
    assert.equal(packageJSON.devDependencies, undefined);
    await assert.rejects(() => stat("node_modules"), /ENOENT/);

    const reapplied = await applyRecipeObject(
      recipeWith(["skill-project-goal"]),
      applyOptions,
      registry,
    );
    assert.deepEqual(reapplied.autoInstalledArtifacts, []);
  });
});

test("auto-install keeps locked artifacts at their exact locked versions", async () => {
  await inProject(async () => {
    await startManaged();
    const releases = new Map([["skill-project-goal", "0.1.0"]]);
    const registry = stubRegistry(releases);
    await applyRecipeObject(recipeWith(["skill-project-goal"]), applyOptions, registry);

    releases.set("skill-project-goal", "0.2.0");
    releases.set("skill-code-review", "0.3.0");
    registry.requests.length = 0;
    const result = await applyRecipeObject(
      recipeWith(["skill-project-goal", "skill-code-review"]),
      applyOptions,
      registry,
    );

    assert.deepEqual(idsAndVersions(result.autoInstalledArtifacts), [
      { id: "skill-code-review", version: "0.3.0" },
    ]);
    assert.deepEqual(idsAndVersions((await readLock()).artifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
      { id: "skill-code-review", version: "0.3.0" },
    ]);
    assert.equal(
      registry.requests.some(({ id, version }) => id === "skill-project-goal" && !version),
      false,
      "a locked artifact is never resolved without its locked version",
    );
    await assert.rejects(() => stat(".calavera/packages/skill-project-goal/0.2.0"), /ENOENT/);
  });
});

test("apply installs the artifact versions an approved dry run reported, even after the tag moves", async () => {
  await inProject(async () => {
    await startManaged();
    const releases = new Map([["skill-project-goal", "0.1.0"]]);
    const registry = stubRegistry(releases);
    const recipe = recipeWith(["skill-project-goal"]);
    const preview = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true }, registry);

    releases.set("skill-project-goal", "0.2.0");
    registry.requests.length = 0;
    const result = await applyRecipeObject(
      recipe,
      { ...applyOptions, approvedArtifacts: preview.autoInstalledArtifacts },
      registry,
    );

    assert.deepEqual(idsAndVersions(result.autoInstalledArtifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
    ]);
    assert.deepEqual(idsAndVersions((await readLock()).artifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
    ]);
    assert.deepEqual(registry.requests, [{ id: "skill-project-goal", version: "0.1.0" }]);
  });
});

test("an untracked file at an artifact destination stops apply and dry run without changes", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    await mkdir(".agents/skills/project-goal", { recursive: true });
    await writeFile(".agents/skills/project-goal/SKILL.md", "my own skill\n");
    const before = await snapshot();

    for (const dryRun of [true, false]) {
      await assert.rejects(
        () =>
          applyRecipeObject(
            recipeWith(["skill-project-goal"]),
            { ...applyOptions, dryRun },
            registry,
          ),
        (/** @type {Error} */ error) => {
          assert.match(error.message, /artifacts install/);
          assert.match(error.message, /skill-project-goal/);
          assert.match(
            error.message,
            /this step did not change the artifact lock, artifact outputs, or Calavera state/,
          );
          assert.ok(error.cause instanceof Error);
          assert.match(
            error.cause.message,
            /Refusing to overwrite existing AI artifact: \.agents\/skills\/project-goal\. It is not recorded as Calavera-managed\./,
          );
          return true;
        },
      );
      assert.deepEqual(await snapshot(), before, `dryRun=${dryRun} left the project unchanged`);
    }
  });
});

test("a locally edited artifact output without a lock entry stops apply without changes", async () => {
  await inProject(async () => {
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    await mkdir(".agents/skills/project-goal", { recursive: true });
    await writeFile(".agents/skills/project-goal/SKILL.md", "edited after install\n");
    await mkdir(".calavera", { recursive: true });
    await writeFile(
      ".calavera/state.json",
      `${JSON.stringify({
        version: 1,
        aiArtifacts: [
          {
            type: "skill",
            name: "project-goal",
            source: "skill-project-goal",
            path: ".agents/skills/project-goal",
            hash: "0".repeat(64),
          },
        ],
      })}\n`,
    );
    const before = await snapshot();

    await assert.rejects(
      () => applyRecipeObject(recipeWith(["skill-project-goal"]), applyOptions, registry),
      (/** @type {Error} */ error) => {
        assert.match(error.message, /artifacts install/);
        assert.ok(error.cause instanceof Error);
        assert.match(error.cause.message, /It appears to have local edits/);
        return true;
      },
    );
    assert.deepEqual(await snapshot(), before);
  });
});

test("a failed auto-install leaves the project unchanged and preserves the cause", async () => {
  await inProject(async () => {
    await startManaged();
    const registryError = new Error("registry.example is unreachable");
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]), {
      failFor: "skill-code-review",
      error: registryError,
    });
    await writeFile("calavera.config.json", "{}\n");
    const before = await snapshot();

    /** @type {Error | undefined} */
    let installError;
    await assert.rejects(
      () =>
        applyRecipeObject(
          recipeWith(["skill-project-goal", "skill-code-review"]),
          applyOptions,
          registry,
        ),
      (/** @type {Error} */ error) => {
        installError = error;
        return true;
      },
    );
    assert.ok(installError);
    assert.equal(installError.cause, registryError);
    assert.match(installError.message, /registry\.example is unreachable/);
    assert.match(installError.message, /artifacts install/);
    assert.deepEqual(await snapshot(), before);

    // A conflict and a registry failure stay distinguishable after wrapping.
    await mkdir(".agents/skills/project-goal", { recursive: true });
    await writeFile(".agents/skills/project-goal/SKILL.md", "my own skill\n");
    await assert.rejects(
      () => applyRecipeObject(recipeWith(["skill-project-goal"]), applyOptions, registry),
      (/** @type {Error} */ error) => {
        assert.notEqual(error.message, installError?.message);
        assert.doesNotMatch(error.message, /unreachable/);
        return true;
      },
    );
  });
});

test("dry_run_apply and apply_recipe auto-install unlocked artifacts the same way", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    const recipe = recipeWith(["skill-project-goal"]);
    const before = await snapshot();

    const preview = await callMcpTool("dry_run_apply", { recipe }, registry);
    assert.deepEqual(idsAndVersions(preview.result.autoInstalledArtifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
    ]);
    // ADR-0024, Decision 8: the apply plan, with the recipe's hash, no lock, and the version the dry
    // run resolved, is the dry run's only write.
    await assertOnlyApplyPlanWritten(
      before,
      await snapshot(),
      expectedApplyPlan({
        recipe: preview.result.recipe,
        artifacts: preview.result.autoInstalledArtifacts,
        packageCopies: preview.result.packageCopies,
      }),
    );

    const applied = await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry);
    assert.deepEqual(idsAndVersions(applied.result.autoInstalledArtifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
    ]);
    assert.deepEqual(idsAndVersions((await readLock()).artifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
    ]);
    assert.equal((await stat(".agents/skills/project-goal/SKILL.md")).isFile(), true);
  });
});

test("dry_run_apply and apply --dry-run --json say which artifacts they would lock already have matching files (#1021)", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(
      new Map([
        ["skill-project-goal", "0.1.0"],
        ["skill-code-review", "0.3.0"],
      ]),
    );
    await applyRecipeObject(recipeWith(["skill-project-goal"]), applyOptions, registry);
    // As after a bootstrap that installed the files before the project had a lock (#749).
    await rm(LOCK_PATH);
    const recipe = recipeWith(["skill-project-goal", "skill-code-review"]);
    const matching = (/** @type {{ id: string, filesAlreadyMatch?: boolean }[]} */ entries) =>
      entries.map(({ id, filesAlreadyMatch }) => ({ id, filesAlreadyMatch }));
    const expected = [
      { id: "skill-project-goal", filesAlreadyMatch: true },
      { id: "skill-code-review", filesAlreadyMatch: false },
    ];

    // `apply --dry-run --json` prints this result as it is.
    const cliResult = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true }, registry);
    assert.deepEqual(matching(cliResult.autoInstalledArtifacts), expected);

    const preview = await callMcpTool("dry_run_apply", { recipe }, registry);
    assert.deepEqual(matching(preview.result.autoInstalledArtifacts), expected);

    // The output schema dry_run_apply advertises declares the field and accepts the result.
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer();
    const client = new Client({ name: "calavera-test-client", version: "1.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const { tools } = await client.listTools();
      const outputSchema = tools.find(({ name }) => name === "dry_run_apply")?.outputSchema;
      const entrySchema =
        outputSchema?.properties?.result?.properties?.autoInstalledArtifacts?.items;
      assert.equal(entrySchema?.properties?.filesAlreadyMatch?.type, "boolean");
      assert.ok(entrySchema?.required?.includes("filesAlreadyMatch"));
      const validate = new Ajv({ allErrors: true, strict: false }).compile(outputSchema);
      assert.ok(validate(preview), JSON.stringify(validate.errors));
      const withoutField = structuredClone(preview);
      delete withoutField.result.autoInstalledArtifacts[0].filesAlreadyMatch;
      assert.equal(validate(withoutField), false, "an entry without the field is rejected");
    } finally {
      await client.close();
      await server.close();
    }

    // Apply reports the same, and the lock it writes keeps its own shape.
    const applied = await applyRecipeObject(
      cliResult.recipe,
      { ...applyOptions, approvedArtifacts: cliResult.autoInstalledArtifacts },
      registry,
    );
    assert.deepEqual(matching(applied.autoInstalledArtifacts), expected);
    for (const entry of (await readLock()).artifacts) {
      assert.equal(Object.hasOwn(entry, "filesAlreadyMatch"), false, entry.id);
    }
  });
});

test("dry_run_apply through the MCP server resolves artifacts from the registry it was given and passes output validation (#1147)", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    const recipe = recipeWith(["skill-project-goal"]);
    const before = await snapshot();
    /** @type {{ recipe: unknown, autoInstalledArtifacts: { id: string, version: string, tag: string, integrity: string }[] } | undefined} */
    let dryRunResult;

    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer(registry);
    const client = new Client({ name: "calavera-test-client", version: "1.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      // Listing the tools first makes the client validate the result against the output schema
      // too, in addition to the server's own validation before it sends the result.
      await client.listTools();
      const response = await client.callTool({ name: "dry_run_apply", arguments: { recipe } });

      assert.equal(response.isError, undefined, JSON.stringify(response.content));
      const preview =
        /** @type {{ result: { recipe: unknown, autoInstalledArtifacts: { id: string, version: string, tag: string, integrity: string }[] } }} */ (
          response.structuredContent
        );
      dryRunResult = preview.result;
      assert.deepEqual(idsAndVersions(preview.result.autoInstalledArtifacts), [
        { id: "skill-project-goal", version: "0.1.0" },
      ]);
      assert.deepEqual(registry.requests, [{ id: "skill-project-goal", version: undefined }]);
    } finally {
      await client.close();
      await server.close();
    }
    // ADR-0024, Decision 8: the apply plan is the dry run's only write.
    assert.ok(dryRunResult);
    await assertOnlyApplyPlanWritten(
      before,
      await snapshot(),
      expectedApplyPlan({
        recipe: dryRunResult.recipe,
        artifacts: dryRunResult.autoInstalledArtifacts,
        packageCopies: dryRunResult.packageCopies,
      }),
    );
  });
});

test("an artifact apply locks with only some of its files matching does not report them as matching (#1021)", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["hook-block-dangerous-commands", "0.4.0"]]));
    const recipe = recipeWith(["hook-block-dangerous-commands"]);
    await applyRecipeObject(recipe, applyOptions, registry);
    await rm(LOCK_PATH);
    await rm(".agents/hooks/claude-code/block-dangerous-commands.mjs");

    const preview = await callMcpTool("dry_run_apply", { recipe }, registry);

    assert.deepEqual(
      preview.result.changes
        .filter(({ category }) => category === "ai")
        .map(({ path, type }) => `${type} ${path}`),
      [
        "write .agents/hooks/claude-code/block-dangerous-commands.mjs",
        "unchanged .agents/hooks/claude-code/block-dangerous-commands.settings-fragment.json",
      ],
    );
    assert.equal(preview.result.autoInstalledArtifacts[0].filesAlreadyMatch, false);
  });
});

test("apply restores a locked package that is missing from .calavera/packages and leaves no staging folder", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    const recipe = recipeWith(["skill-project-goal"]);
    await applyRecipeObject(recipe, applyOptions, registry);
    const installed = await snapshot();
    await rm(".calavera/packages", { recursive: true });

    await applyRecipeObject(recipe, applyOptions, registry);

    // #988: the restored package is byte-for-byte the one the install wrote, and the restore
    // stages outside the project.
    assert.deepEqual(await snapshot(), installed);
  });
});

/**
 * Records every temporary folder Calavera creates to rebuild a locked package, so a test can check
 * that each one is gone once the command returns or throws.
 *
 * @param {import("node:test").TestContext} t
 */
function recordRebuildFolders(t) {
  const mkdtemp = fsPromises.mkdtemp;
  /** @type {string[]} */
  const folders = [];
  t.mock.method(fsPromises, "mkdtemp", async (/** @type {string} */ prefix, ...rest) => {
    const folder = await mkdtemp(prefix, ...rest);
    if (prefix.includes("calavera-locked-artifact-")) folders.push(folder);
    return folder;
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
  return folders;
}

test("apply and its dry run remove the temporary folders they rebuild a locked package in, whether they finish or stop", async (t) => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    const recipe = recipeWith(["skill-project-goal"]);
    await applyRecipeObject(recipe, applyOptions, registry);
    const folders = recordRebuildFolders(t);

    await rm(".calavera/packages", { recursive: true });
    await applyRecipeObject(recipe, { ...applyOptions, dryRun: true }, registry);
    await applyRecipeObject(recipe, applyOptions, registry);
    await rm(".calavera/packages", { recursive: true });
    await assert.rejects(
      applyRecipeObject(
        recipe,
        applyOptions,
        stubRegistry(new Map(), {
          failFor: "skill-project-goal",
          error: new Error("ENOTCACHED: skill-project-goal is not in the offline cache"),
        }),
      ),
      /ENOTCACHED/,
    );

    assert.equal(folders.length, 3, "each run rebuilds the missing package once");
    for (const folder of folders) {
      await assert.rejects(stat(folder), { code: "ENOENT" }, `${folder} was left behind`);
    }
  });
});

test("a dry run with every artifact locked removes its rebuild folders when planning the outputs stops", async (t) => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    const recipe = recipeWith(["skill-project-goal"]);
    await applyRecipeObject(recipe, applyOptions, registry);
    await rm(".calavera/packages", { recursive: true });
    await writeFile(".agents/skills/project-goal/SKILL.md", "local edit\n");
    const folders = recordRebuildFolders(t);

    await assert.rejects(
      applyRecipeObject(recipe, { ...applyOptions, dryRun: true }, registry),
      /Refusing to overwrite existing AI artifact: \.agents\/skills\/project-goal/,
    );

    // #989: the folder is removed when the package is rebuilt and planning then refuses an edited
    // output.
    assert.equal(folders.length, 1, "the dry run rebuilds the missing package once");
    await assert.rejects(
      stat(folders[0]),
      { code: "ENOENT" },
      "the rebuild folder was left behind",
    );
  });
});

test("a dry run with every artifact locked removes its rebuild folders when planning the wiring stops", async (t) => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-protected-branch-guard", "0.1.0"]]));
    const recipe = {
      ...buildRecipe("minimal", [], "npm"),
      ai: [{ id: "skill-protected-branch-guard", inputs: { protectedBranch: "main" } }],
    };
    await applyRecipeObject(recipe, applyOptions, registry);
    await rm(".calavera/packages", { recursive: true });
    const prePush = ".vite-hooks/pre-push";
    await writeFile(prePush, (await readFile(prePush, "utf8")).replace("main", "main # mine"));
    const folders = recordRebuildFolders(t);

    await assert.rejects(
      applyRecipeObject(recipe, { ...applyOptions, dryRun: true }, registry),
      /\.vite-hooks\/pre-push: the Calavera block for .* was edited/,
    );

    // #989: the folder is removed when planning the wiring, not the outputs, stops the dry run.
    assert.equal(folders.length, 1, "the dry run rebuilds the missing package once");
    await assert.rejects(
      stat(folders[0]),
      { code: "ENOENT" },
      "the rebuild folder was left behind",
    );
  });
});

test("a dry run with every artifact locked removes its rebuild folders when formatting the state stops", async (t) => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    const recipe = recipeWith(["skill-project-goal"]);
    await applyRecipeObject(recipe, applyOptions, registry);
    await rm(".calavera/packages", { recursive: true });
    // #838: the project's Vite+ formatter loads, so planning runs, but cannot format the state.
    await writeFile(
      "package.json",
      `${JSON.stringify({ name: "fixture", scripts: {}, devDependencies: { "vite-plus": vitePlusFixtureRelease } }, null, 2)}\n`,
    );
    await writeVitePlusFormatter(process.cwd(), { failFor: ".calavera/state.json" });
    const folders = recordRebuildFolders(t);

    await assert.rejects(
      applyRecipeObject(recipe, { ...applyOptions, dryRun: true }, registry),
      /could not format \.calavera\/state\.json: it exited with code 2\./,
    );

    // #989: the folder is removed when formatting the state, the last step before apply disposes
    // the rebuilt sources, stops the dry run.
    assert.equal(folders.length, 1, "the dry run rebuilds the missing package once");
    await assert.rejects(
      stat(folders[0]),
      { code: "ENOENT" },
      "the rebuild folder was left behind",
    );
  });
});

test("apply replaces a locked package whose payload no longer matches the lock", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    const recipe = recipeWith(["skill-project-goal"]);
    await applyRecipeObject(recipe, applyOptions, registry);
    const installed = await snapshot();
    await writeFile(
      ".calavera/packages/skill-project-goal/0.1.0/payload/project-goal/SKILL.md",
      "changed\n",
    );

    await applyRecipeObject(recipe, applyOptions, registry);

    assert.deepEqual(await snapshot(), installed);
  });
});

test("apply that installs an unlocked artifact also restores a missing locked package, and removes every temporary folder", async (t) => {
  await inProject(async () => {
    await startManaged();
    const releases = new Map([["skill-project-goal", "0.1.0"]]);
    const registry = stubRegistry(releases);
    await applyRecipeObject(recipeWith(["skill-project-goal"]), applyOptions, registry);
    await rm(".calavera/packages", { recursive: true });
    releases.set("skill-code-review", "0.3.0");
    const folders = recordRebuildFolders(t);

    await applyRecipeObject(
      recipeWith(["skill-project-goal", "skill-code-review"]),
      applyOptions,
      registry,
    );

    assert.equal(
      (
        await stat(".calavera/packages/skill-project-goal/0.1.0/payload/project-goal/SKILL.md")
      ).isFile(),
      true,
    );
    assert.equal((await stat(".agents/skills/code-review/SKILL.md")).isFile(), true);
    assert.equal(folders.length, 1, "apply rebuilds the missing locked package once");
    await assert.rejects(stat(folders[0]), { code: "ENOENT" });
    // #606: the staging folder, and the transactions folder it emptied, are both gone.
    await assert.rejects(
      fsPromises.readdir(".calavera/.transactions"),
      { code: "ENOENT" },
      "the install's staging folder was left behind",
    );
  });
});

test("when removing the install's staging folder fails, apply finishes, still removes the rebuild folder, and reports the failure", async (t) => {
  await inProject(async () => {
    await startManaged();
    const releases = new Map([["skill-project-goal", "0.1.0"]]);
    const registry = stubRegistry(releases);
    await applyRecipeObject(recipeWith(["skill-project-goal"]), applyOptions, registry);
    await rm(".calavera/packages", { recursive: true });
    releases.set("skill-code-review", "0.3.0");
    const folders = recordRebuildFolders(t);
    const remove = fsPromises.rm;
    const busy = Object.assign(new Error("EBUSY: resource busy"), { code: "EBUSY" });
    t.mock.method(
      fsPromises,
      "rm",
      (/** @type {string} */ path, /** @type {import("node:fs").RmOptions} */ rmOptions) =>
        // Only the cleanup after the install committed fails, not the install's own preparation,
        // nor the transaction that restores the rebuilt copy, whose folder ends in -copies
        // (ADR-0029, Decision 4).
        String(path).includes(join(".calavera", ".transactions", "")) &&
        !String(path).endsWith("-copies") &&
        readFileSync(LOCK_PATH, "utf8").includes("skill-code-review")
          ? Promise.reject(busy)
          : remove(path, rmOptions),
    );
    syncBuiltinESMExports();

    // #1033 (owner decision of 2026-11-18): the failure comes after the AI outputs are written, so
    // it is a warning that names the folder, and apply finishes.
    const result = await applyRecipeObject(
      recipeWith(["skill-project-goal", "skill-code-review"]),
      applyOptions,
      registry,
    );
    assert.equal(result.temporaryFolderLeftovers.length, 1);
    const [leftover] = result.temporaryFolderLeftovers;
    assert.match(leftover.path, /\.calavera\/\.transactions\/\d+-\d+$/);
    assert.match(leftover.reason, /could not remove this temporary folder \(EBUSY\)/);
    assert.equal(folders.length, 1, "apply rebuilds the missing locked package once");
    await assert.rejects(
      stat(folders[0]),
      { code: "ENOENT" },
      "the rebuild folder was left behind",
    );
  });
});

test("when a locked package cannot be rebuilt and removing its rebuild folder fails, apply reports both failures", async (t) => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    const recipe = recipeWith(["skill-project-goal"]);
    await applyRecipeObject(recipe, applyOptions, registry);
    await rm(".calavera/packages", { recursive: true });
    const offlineMiss = new Error("ENOTCACHED: skill-project-goal is not in the offline cache");
    const busy = new Error("EBUSY: resource busy");
    const remove = fsPromises.rm;
    t.mock.method(
      fsPromises,
      "rm",
      (/** @type {string} */ path, /** @type {import("node:fs").RmOptions} */ rmOptions) =>
        String(path).includes("calavera-locked-artifact-")
          ? Promise.reject(busy)
          : remove(path, rmOptions),
    );
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });

    await assert.rejects(
      applyRecipeObject(
        recipe,
        applyOptions,
        stubRegistry(new Map(), { failFor: "skill-project-goal", error: offlineMiss }),
      ),
      (/** @type {Error} */ error) => {
        assert.ok(error instanceof AggregateError);
        assert.equal(error.errors.length, 2);
        assert.equal(error.errors[0], offlineMiss);
        // The removal failure names the rebuild folder and keeps the underlying error as its cause.
        assert.ok(error.errors[1] instanceof TemporaryFolderError);
        assert.match(error.errors[1].path, /calavera-locked-artifact-/);
        assert.equal(error.errors[1].cause, busy);
        assert.equal(error.cause, offlineMiss);
        return true;
      },
    );
  });
});

test("a local edit to a locked artifact stops apply before an unlocked artifact is installed", async () => {
  await inProject(async () => {
    await startManaged();
    const releases = new Map([["skill-project-goal", "0.1.0"]]);
    const registry = stubRegistry(releases);
    await applyRecipeObject(recipeWith(["skill-project-goal"]), applyOptions, registry);
    await writeFile(".agents/skills/project-goal/SKILL.md", "local edit\n");
    releases.set("skill-code-review", "0.3.0");
    const before = await snapshot();

    await assert.rejects(
      () =>
        applyRecipeObject(
          recipeWith(["skill-project-goal", "skill-code-review"]),
          applyOptions,
          registry,
        ),
      (/** @type {Error} */ error) => {
        assert.match(
          error.message,
          /Apply stopped before installing the unlocked artifacts this recipe selects \(skill-code-review\)/,
        );
        assert.match(error.message, /artifacts install/);
        assert.ok(error.cause instanceof Error);
        assert.match(
          error.cause.message,
          /Refusing to overwrite existing AI artifact: \.agents\/skills\/project-goal\. It appears to have local edits/,
        );
        return true;
      },
    );
    assert.deepEqual(await snapshot(), before);
  });
});

test("a locked payload that cannot be restored stops apply before an unlocked artifact is installed", async () => {
  await inProject(async () => {
    await startManaged();
    await applyRecipeObject(
      recipeWith(["skill-project-goal"]),
      applyOptions,
      stubRegistry(new Map([["skill-project-goal", "0.1.0"]])),
    );
    await rm(".calavera/packages", { recursive: true });
    const offlineMiss = new Error("ENOTCACHED: skill-project-goal is not in the offline cache");
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]), {
      failFor: "skill-project-goal",
      error: offlineMiss,
    });
    const before = await snapshot();

    await assert.rejects(
      () =>
        applyRecipeObject(
          recipeWith(["skill-project-goal", "skill-code-review"]),
          applyOptions,
          registry,
        ),
      (/** @type {Error} */ error) => error === offlineMiss,
    );
    assert.equal(
      registry.requests.some(({ id }) => id === "skill-code-review"),
      false,
      "the unlocked artifact is not resolved once a locked payload fails",
    );
    assert.deepEqual(await snapshot(), before);
  });
});

/**
 * Makes `rename` fail for the artifact output `.agents/skills/code-review`, so the artifact
 * transaction fails after it has moved the package into place, and optionally makes `rm` fail for
 * that package so the rollback fails too.
 *
 * @param {import("node:test").TestContext} t
 * @param {{ failRollback?: boolean }} [options]
 */
function failCommitPartway(t, options = {}) {
  const rename = fsPromises.rename;
  // With `failRollback`, the rollback fails too, as it moves the package folder aside into the
  // transaction folder (#612), which it does before it restores or removes any target.
  t.mock.method(fsPromises, "rename", (/** @type {string} */ from, /** @type {string} */ to) =>
    String(to).endsWith(join(".agents", "skills", "code-review"))
      ? Promise.reject(new Error("ENOSPC: no space left on device"))
      : options.failRollback &&
          String(from).endsWith(join(".calavera", "packages", "skill-code-review", "0.3.0"))
        ? Promise.reject(new Error("EBUSY: resource busy"))
        : rename(from, to),
  );
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

test("a commit that fails part way is rolled back and leaves the project unchanged", async (t) => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]));
    const before = await snapshot();
    failCommitPartway(t);

    await assert.rejects(
      () => applyRecipeObject(recipeWith(["skill-code-review"]), applyOptions, registry),
      (/** @type {Error} */ error) => {
        assert.match(error.message, /Could not install the unlocked artifacts/);
        assert.ok(error.cause instanceof Error);
        assert.match(error.cause.message, /ENOSPC/);
        return true;
      },
    );
    assert.deepEqual(await snapshot(), before);
  });
});

/**
 * A registry stand-in that fills the npm cache in `.calavera/`, as a real download does, then runs
 * `duringDownload`, and then fails.
 *
 * @param {() => Promise<void>} duringDownload
 */
function registryThatFailsAfterCaching(duringDownload) {
  return {
    ...stubRegistry(new Map([["skill-code-review", "0.3.0"]])),
    extract: async () => {
      await mkdir(".calavera/cache/npm/_cacache/tmp", { recursive: true });
      await writeFile(".calavera/cache/npm/_cacache/index", "cached\n");
      await duringDownload();
      throw new Error("The package cannot be extracted.");
    },
  };
}

/** What a person can save in `.calavera/` while an install runs, by path. */
const PERSONS_FILES = {
  ".calavera/team.md": "mine\n",
  ".calavera/notes/plan.md": "mine\n",
  ".calavera/cache/team.md": "mine\n",
  ".calavera/packages/team.md": "mine\n",
  ".calavera/.transactions/team.md": "mine\n",
};

/** @param {Record<string, string>} files */
async function save(files) {
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, contents);
  }
}

// #1629: a failed install removes only what it wrote, in a managed project and in any other.
for (const managed of [true, false]) {
  const project = managed ? "a managed project" : "a project that is not managed";

  test(`a download that fails keeps a person's files in .calavera/ and removes its own, in ${project}`, async () => {
    for (const files of [PERSONS_FILES, {}]) {
      await inProject(async () => {
        if (managed) await startManaged();
        const before = await snapshot();

        await assert.rejects(
          applyRecipeObject(
            recipeWith(["skill-code-review"]),
            applyOptions,
            registryThatFailsAfterCaching(() => save(files)),
          ),
          /The package cannot be extracted\./,
        );

        const after = await snapshot();
        await rm(".calavera", { recursive: true, force: true });
        if (managed) await startManaged();
        await save(files);
        assert.deepEqual(after, { ...(await snapshot()), ...before });
      });
    }
  });

  for (const linked of [".calavera", ".calavera/cache", ".calavera/cache/npm"]) {
    test(`a download that fails deletes nothing through a link that ${linked} became meanwhile, in ${project}`, async () => {
      await using target = await mkdtempDisposable(join(tmpdir(), "calavera-link-target-"));
      const folder = join(target.path, "folder");
      const saved = join(folder, relative(linked, ".calavera/cache/npm"), "team.md");
      await inProject(async () => {
        if (managed) await startManaged();
        const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]));
        registry.extract = async () => {
          await mkdir(dirname(linked), { recursive: true });
          // `.calavera` holds the staging folder by now, so it moves to the target as it is.
          if (linked === ".calavera") await fsPromises.rename(linked, folder);
          await mkdir(dirname(saved), { recursive: true });
          await writeFile(saved, "mine\n");
          await symlink(folder, linked, "junction");
          throw new Error("The package cannot be extracted.");
        };

        await assert.rejects(
          applyRecipeObject(recipeWith(["skill-code-review"]), applyOptions, registry),
          (/** @type {Error} */ error) => {
            assert.match(error.message, /The package cannot be extracted\./);
            assert.doesNotMatch(error.message, /also failed|ENOTDIR/);
            return true;
          },
        );

        assert.equal(await readFile(saved, "utf8"), "mine\n");
        assert.ok((await lstat(linked)).isSymbolicLink());
      });
    });
  }

  test(`a commit that fails part way keeps a person's files in .calavera/ and removes its own, in ${project}`, async (t) => {
    await inProject(async () => {
      if (managed) await startManaged();
      const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]));
      const { extract } = registry;
      registry.extract = async (...args) => {
        await save(PERSONS_FILES);
        return extract(...args);
      };
      failCommitPartway(t);

      await assert.rejects(
        applyRecipeObject(recipeWith(["skill-code-review"]), applyOptions, registry),
        /ENOSPC/,
      );

      const { ".calavera/state.json": state, ...after } = await snapshot();
      // A not-managed run records its mode right before the commit, and the record stays.
      assert.equal(JSON.parse(await readFile(".calavera/state.json", "utf8")).managed, managed);
      assert.ok(state);
      await rm(".calavera", { recursive: true });
      await save(PERSONS_FILES);
      assert.deepEqual(after, await snapshot());
    });
  });
}

test("a failed rollback reports both the install failure and the rollback failure", async (t) => {
  await inProject(async () => {
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]));
    failCommitPartway(t, { failRollback: true });

    await assert.rejects(
      () => applyRecipeObject(recipeWith(["skill-code-review"]), applyOptions, registry),
      (/** @type {AggregateError} */ error) => {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(
          error.errors.map(({ message }) => message.split(":")[0]),
          ["ENOSPC", "EBUSY"],
        );
        assert.equal(error.cause, error.errors[0]);
        assert.match(error.message, /ENOSPC/);
        assert.match(error.message, /Rollback failure: EBUSY/);
        assert.match(
          error.message,
          /Run create-project-calavera apply or any create-project-calavera artifacts command to retry the rollback\./,
        );
        return true;
      },
    );
    await stat(".calavera/artifact-transaction.json");
  });
});

test("a dry run with locked and unlocked artifacts reports only the unlocked ones", async () => {
  await inProject(async () => {
    await startManaged();
    const releases = new Map([["skill-project-goal", "0.1.0"]]);
    const registry = stubRegistry(releases);
    await applyRecipeObject(recipeWith(["skill-project-goal"]), applyOptions, registry);
    releases.set("skill-project-goal", "0.2.0");
    releases.set("skill-code-review", "0.3.0");
    const before = await snapshot();

    const result = await applyRecipeObject(
      recipeWith(["skill-project-goal", "skill-code-review"]),
      { ...applyOptions, dryRun: true },
      registry,
    );

    assert.deepEqual(idsAndVersions(result.autoInstalledArtifacts), [
      { id: "skill-code-review", version: "0.3.0" },
    ]);
    // #956: the locked artifact's files already match, so it is named once, as unchanged.
    assert.deepEqual(
      result.changes
        .filter(({ category }) => category === "ai")
        .map(({ path, type }) => `${type} ${path}`),
      ["write .agents/skills/code-review", "unchanged .agents/skills/project-goal"],
    );
    assert.deepEqual(await snapshot(), before);
  });
});

test("a legacy type and src selection without a lock is auto-installed", async () => {
  await inProject(async () => {
    await startManaged();
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    const recipe = {
      ...buildRecipe("minimal", [], "npm"),
      ai: [{ type: "skill", src: "skills/project-goal" }],
    };
    const before = await snapshot();

    const preview = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true }, registry);
    assert.deepEqual(idsAndVersions(preview.autoInstalledArtifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
    ]);
    assert.deepEqual(await snapshot(), before);

    const applied = await applyRecipeObject(recipe, applyOptions, registry);
    assert.deepEqual(idsAndVersions(applied.autoInstalledArtifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
    ]);
    assert.deepEqual(idsAndVersions((await readLock()).artifacts), [
      { id: "skill-project-goal", version: "0.1.0" },
    ]);
    assert.equal(
      await hashArtifactPayload(".agents/skills/project-goal"),
      await hashArtifactPayload(
        join(artifactPackagesRoot, "skill-project-goal", "payload", "project-goal"),
      ),
    );
  });
});

test("a directory cleanup failure after a rollback is reported with the install failure", async (t) => {
  await inProject(async () => {
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]));
    failCommitPartway(t);
    const removeDirectory = fsPromises.rmdir;
    t.mock.method(fsPromises, "rmdir", (/** @type {string} */ path) =>
      path === join(".agents", "skills")
        ? Promise.reject(
            Object.assign(new Error("EACCES: permission denied, rmdir '.agents/skills'"), {
              code: "EACCES",
            }),
          )
        : removeDirectory(path),
    );
    syncBuiltinESMExports();

    await assert.rejects(
      () => applyRecipeObject(recipeWith(["skill-code-review"]), applyOptions, registry),
      (/** @type {AggregateError} */ error) => {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(
          error.errors.map(({ message }) => message.split(":")[0]),
          ["ENOSPC", "EACCES"],
        );
        assert.equal(error.cause, error.errors[0]);
        assert.match(error.message, /the artifact lock, artifact outputs, or Calavera state/);
        assert.match(error.message, /empty directories may remain: EACCES/);
        return true;
      },
    );
    // The mode, which a run records before its first write (ADR-0035, Decision 5).
    assert.deepEqual(await fsPromises.readdir(".calavera"), ["state.json"]);
    await assert.rejects(() => stat(".agents/skills/code-review"), /ENOENT/);
  });
});
