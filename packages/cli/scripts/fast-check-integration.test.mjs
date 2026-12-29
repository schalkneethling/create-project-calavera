// Issue #1502, ADR-0028: the fast-check integration installs fast-check with vp add -D in a
// `vp create` project, and writes no file of its own: no managed file, no script, no ignore line.
// It stops before writing anything where apply does not delegate to Vite+ and at a workspace root,
// through the catalog's requiresVitePlus and appliesAt fields, and the stop gives ADR-0009's reason
// because the entry declares no vitePlusReason. Each case applies to a temporary copy of a
// committed vp create fixture, never to the fixture itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import Ajv from "ajv";

import { integrationCatalog } from "../src/catalog.js";
import { callMcpTool } from "../src/mcp.js";
import { describeIntegrationResponse, validateRecipeResponse } from "../src/recipe.js";
import { sharedToolSchemas, webMcpToolSchemas } from "../src/tool-schemas.js";
import { startManaged } from "./project-snapshot.mjs";
import {
  copyReleaseFixture,
  createTemporaryFixture,
  readStubInvocations,
  writeVitePlusStub,
} from "./vite-plus-fixtures.mjs";

const cliPath = fileURLToPath(new URL("../bin/create-project-calavera.js", import.meta.url));
// ADR-0028 Decision 2: the entry omits vitePlusReason, so the stop falls back to ADR-0009's reason,
// not to the Vitest reason of an integration that runs the project's tests.
const vitePlusRefusal =
  "fast-check needs a project that Vite+ manages, because Calavera provides no JavaScript or TypeScript test tooling to a project that has not adopted Vite+, and Vite+ does not manage this project. The dry run and apply stop before writing anything. Run vp create or vp migrate to adopt Vite+, then apply again, or remove fast-check from this recipe.";
const workspaceRootRefusal =
  "fast-check applies in each workspace member, not at the workspace root. The dry run and apply stop before writing anything. Apply a recipe that selects fast-check from each workspace member (cd <member> && pnpm dlx create-project-calavera apply --dry-run), and remove fast-check from this recipe.";

/**
 * @template T
 * @param {string} directory
 * @param {() => Promise<T>} callback
 * @returns {Promise<T>}
 */
async function inDirectory(directory, callback) {
  const originalDirectory = process.cwd();
  process.chdir(directory);

  try {
    return await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/**
 * Every file under `root`, keyed by its path relative to `root`.
 *
 * @param {string} root
 * @returns {Promise<Map<string, Buffer>>}
 */
async function snapshotTree(root) {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  const files = new Map();

  for (const entry of entries.filter((candidate) => candidate.isFile())) {
    const path = join(entry.parentPath, entry.name);
    files.set(relative(root, path), await readFile(path));
  }

  return files;
}

/** @param {string[]} tools */
async function composeRecipe(tools) {
  const { recipe } = await callMcpTool("compose_recipe", {
    profile: "minimal",
    packageManager: "pnpm",
    tools,
  });
  return recipe;
}

/**
 * Writes `recipe` as the calavera.config.json the real CLI reads in `directory`. A test takes its
 * snapshot after this write and before it runs the CLI, so the snapshot shows anything the CLI
 * itself writes.
 *
 * @param {string} directory
 * @param {object} recipe
 */
async function writeRecipe(directory, recipe) {
  await writeFile(join(directory, "calavera.config.json"), `${JSON.stringify(recipe, null, 2)}\n`);
}

/**
 * Runs the real CLI's `apply` with `args` in `directory`.
 *
 * @param {string} directory
 * @param {string[]} args
 */
function runCliApply(directory, args) {
  return spawnSync(process.execPath, [cliPath, "apply", ...args], {
    cwd: directory,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    timeout: 60_000,
  });
}

/**
 * Applies `tools` to a fresh copy of the vp create library through a vp stub, and returns the
 * files after apply, the dry run's result, and the commands the stub received.
 *
 * @param {string[]} tools
 */
async function applyToLibrary(tools) {
  await using fixture = await copyReleaseFixture("library");
  await startManaged(fixture.root);
  await using logs = await createTemporaryFixture("fast-check-install", {});
  const logPath = join(logs.root, "vp.log");
  await writeVitePlusStub(fixture.root, { logPath });

  return await inDirectory(fixture.root, async () => {
    const recipe = await composeRecipe(tools);
    const before = await snapshotTree(fixture.root);
    const dryRun = await callMcpTool("dry_run_apply", { recipe });
    assert.deepEqual(await snapshotTree(fixture.root), before, "the dry run changed a file");

    const applied = await callMcpTool("apply_recipe", { recipe });
    assert.deepEqual(applied.result.changes, dryRun.result.changes);

    return {
      dryRun: dryRun.result,
      files: await snapshotTree(fixture.root),
      invocations: (await readStubInvocations(logPath).catch(() => [])).map(({ argv, cwd }) => ({
        argv,
        cwd: relative(fixture.root, cwd),
      })),
    };
  });
}

test("the fast-check entry is optional, needs Vite+, applies in a package, and installs fast-check alone", () => {
  const entry = integrationCatalog.find(({ id }) => id === "fast-check");

  assert.deepEqual(
    {
      status: entry?.status,
      requiresVitePlus: entry?.requiresVitePlus,
      vitePlusReason: entry?.vitePlusReason,
      runsProjectTests: entry?.runsProjectTests,
      appliesAt: entry?.appliesAt,
      dependencies: entry?.dependencies,
      testRunners: entry?.testRunners,
      standaloneScript: entry?.standaloneScript,
      ignore: entry?.ignore,
      platforms: entry?.platforms,
    },
    {
      status: "optional",
      requiresVitePlus: true,
      vitePlusReason: undefined,
      runsProjectTests: undefined,
      appliesAt: "package",
      dependencies: ["fast-check"],
      testRunners: undefined,
      standaloneScript: undefined,
      ignore: undefined,
      platforms: undefined,
    },
  );
});

test("fast-check lists its conditions as notes, from the same metadata as bombadil and stryker", () => {
  const { notes } = describeIntegrationResponse("fast-check");

  assert.deepEqual(notes, [
    "Needs a project that Vite+ manages.",
    "Applies in a single-package project or a workspace member, not at a workspace root.",
  ]);
});

test("the MCP and WebMCP schemas accept compose_recipe and validate_recipe inputs that name fast-check", async () => {
  const webMcpSchemas = webMcpToolSchemas();
  const ajv = new Ajv({ allErrors: true, strict: false });
  const composeInput = { profile: "minimal", packageManager: "pnpm", tools: ["fast-check"] };
  const recipe = await composeRecipe(["fast-check"]);
  assert.deepEqual(recipe.integrations, ["fast-check"]);
  // The core accepts the recipe too, so the schemas are checked against an input that is valid.
  assert.deepEqual(validateRecipeResponse(recipe), { ok: true, recipe });

  for (const [tool, input] of [
    ["compose_recipe", composeInput],
    ["validate_recipe", { recipe }],
  ]) {
    const mcp = sharedToolSchemas[tool].input.safeParse(input);
    assert.equal(mcp.success, true, `MCP ${tool}: ${JSON.stringify(mcp.error?.issues)}`);
    assert.equal(
      ajv.validate(webMcpSchemas[tool].inputSchema, input),
      true,
      `WebMCP ${tool}: ${ajv.errorsText()}`,
    );
  }
});

test("vp create library: apply installs fast-check with vp add -D and writes no other file", async () => {
  const baseline = await applyToLibrary([]);
  const withFastCheck = await applyToLibrary(["fast-check"]);
  const { dryRun } = withFastCheck;

  assert.deepEqual(dryRun.dependencies, ["fast-check"]);
  assert.equal(dryRun.installCommand, "vp add -D fast-check");
  // The dry run plans the same files, scripts, and ignore lines as a recipe without fast-check.
  assert.deepEqual(dryRun.changes, baseline.dryRun.changes);
  assert.deepEqual(dryRun.scriptChanges, baseline.dryRun.scriptChanges);
  assert.deepEqual(dryRun.ignoreChanges, baseline.dryRun.ignoreChanges);
  assert.deepEqual(
    dryRun.projectInspection.findings.filter(({ severity }) => severity === "error"),
    [],
  );
  assert.deepEqual(withFastCheck.invocations, [{ argv: ["add", "-D", "fast-check"], cwd: "" }]);

  // Both runs write the same set of files. The vp stub embeds its own log path, so its file
  // differs between the two copies and is left out.
  const stub = "node_modules/vite-plus/bin/vp";
  assert.deepEqual([...withFastCheck.files.keys()].sort(), [...baseline.files.keys()].sort());
  const changed = [...withFastCheck.files.keys()].filter(
    (path) => path !== stub && !baseline.files.get(path)?.equals(withFastCheck.files.get(path)),
  );
  assert.deepEqual(changed.sort(), [
    ".calavera/state.json",
    "calavera.config.json",
    "package.json",
  ]);

  /** @param {string} path */
  const both = (path) =>
    [baseline, withFastCheck].map(({ files }) => JSON.parse(String(files.get(path))));
  // The recipe and the state differ only in the integration they record.
  for (const path of ["calavera.config.json", ".calavera/state.json"]) {
    const [before, after] = both(path);
    assert.deepEqual([before.integrations, after.integrations], [[], ["fast-check"]], path);
    assert.deepEqual({ ...after, integrations: [] }, before, path);
  }
  // package.json differs only by the dev dependency the install adds.
  const [before, after] = both("package.json");
  assert.equal(after.devDependencies["fast-check"], "^1.0.0");
  delete after.devDependencies["fast-check"];
  assert.deepEqual(after, before);
});

test("a project that Vite+ does not manage stops on fast-check with ADR-0009's reason, through the MCP tools and the CLI, and writes nothing", async () => {
  await using fixture = await createTemporaryFixture("fast-check-unmanaged", {
    "package.json": `${JSON.stringify({ name: "plain", private: true }, null, 2)}\n`,
  });

  const recipe = await inDirectory(fixture.root, () =>
    composeRecipe(["editorconfig", "fast-check"]),
  );
  await writeRecipe(fixture.root, recipe);
  const before = await snapshotTree(fixture.root);

  const cli = runCliApply(fixture.root, ["--dry-run"]);
  assert.notEqual(cli.status, 0, cli.stdout);
  assert.ok(cli.stderr.includes(vitePlusRefusal), cli.stderr);
  assert.deepEqual(await snapshotTree(fixture.root), before, "the CLI dry run changed a file");

  await inDirectory(fixture.root, async () => {
    const refuses = (/** @type {unknown} */ error) =>
      error instanceof Error && error.message === vitePlusRefusal;

    const inspection = await callMcpTool("inspect_project", { recipe });
    assert.deepEqual(
      inspection.findings.filter(({ kind }) => kind === "vite-plus-required"),
      [{ severity: "error", kind: "vite-plus-required", message: vitePlusRefusal }],
    );
    await assert.rejects(callMcpTool("dry_run_apply", { recipe }), refuses);
    await assert.rejects(callMcpTool("apply_recipe", { recipe, noInstall: true }), refuses);
  });

  const apply = runCliApply(fixture.root, ["--no-install"]);
  assert.notEqual(apply.status, 0, apply.stdout);
  assert.ok(apply.stderr.includes(vitePlusRefusal), apply.stderr);
  assert.deepEqual(await snapshotTree(fixture.root), before, "the refusal changed a file");
});

test("vp create monorepo root: fast-check stops, through the MCP tools and the CLI, and writes nothing", async () => {
  await using fixture = await copyReleaseFixture("monorepo");

  const recipe = await inDirectory(fixture.root, () =>
    composeRecipe(["editorconfig", "fast-check"]),
  );
  await writeRecipe(fixture.root, recipe);
  const before = await snapshotTree(fixture.root);

  const cli = runCliApply(fixture.root, ["--dry-run"]);
  assert.notEqual(cli.status, 0, cli.stdout);
  assert.ok(cli.stderr.includes(workspaceRootRefusal), cli.stderr);
  assert.deepEqual(await snapshotTree(fixture.root), before, "the CLI dry run changed a file");

  await inDirectory(fixture.root, async () => {
    const refuses = (/** @type {unknown} */ error) =>
      error instanceof Error && error.message === workspaceRootRefusal;

    await assert.rejects(callMcpTool("dry_run_apply", { recipe }), refuses);
    await assert.rejects(callMcpTool("apply_recipe", { recipe, noInstall: true }), refuses);
  });

  const apply = runCliApply(fixture.root, ["--no-install"]);
  assert.notEqual(apply.status, 0, apply.stdout);
  assert.ok(apply.stderr.includes(workspaceRootRefusal), apply.stderr);
  assert.deepEqual(await snapshotTree(fixture.root), before, "the refusal changed a file");
});
