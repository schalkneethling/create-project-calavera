// Issue #1502, ADR-0028: the fast-check integration installs fast-check and writes no file of its
// own: no managed file, no script, no ignore line. Apply uses vp add -D in a `vp create` project,
// and the project's package manager elsewhere (#1659, ADR-0037 Decision 1). It stops at a
// workspace root through the catalog's appliesAt field. Each Vite+ case applies to a temporary copy
// of a committed vp create fixture, never to the fixture itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { delimiter, join, relative } from "node:path";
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
  writePackageManagerStubs,
  writeVitePlusStub,
} from "./vite-plus-fixtures.mjs";

const cliPath = fileURLToPath(new URL("../bin/create-project-calavera.js", import.meta.url));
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

/**
 * @param {string[]} tools
 * @param {string} [packageManager]
 */
async function composeRecipe(tools, packageManager = "pnpm") {
  const { recipe } = await callMcpTool("compose_recipe", {
    profile: "minimal",
    packageManager,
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
 * @param {NodeJS.ProcessEnv} [env]
 */
function runCliApply(directory, args, env = process.env) {
  return spawnSync(process.execPath, [cliPath, "apply", ...args], {
    cwd: directory,
    env,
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

test("the fast-check entry is optional, needs no Vite+, applies in a package, and installs fast-check alone", () => {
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
      requiresVitePlus: undefined,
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

for (const [packageManager, installArguments] of [
  ["npm", ["install", "--save-dev", "fast-check"]],
  ["pnpm", ["add", "--save-dev", "fast-check"]],
  ["yarn", ["add", "--dev", "fast-check"]],
  ["bun", ["add", "--dev", "fast-check"]],
]) {
  test(`a project that Vite+ does not manage gets fast-check through ${packageManager}, and no other file`, async () => {
    await using fixture = await createTemporaryFixture("fast-check-unmanaged", {
      "package.json": `${JSON.stringify({ name: "plain", private: true }, null, 2)}\n`,
    });
    await using tools = await createTemporaryFixture("fast-check-package-managers", {});
    const bin = join(tools.root, "bin");
    await writePackageManagerStubs(bin);
    // The log does not name the stub that ran, so every other package manager fails.
    for (const other of ["npm", "pnpm", "yarn", "bun"].filter((name) => name !== packageManager)) {
      await writeFile(join(bin, other), "#!/bin/sh\nexit 1\n");
    }
    const logPath = join(tools.root, "package-manager.log");
    const env = {
      ...process.env,
      PATH: `${bin}${delimiter}${process.env.PATH ?? ""}`,
      STUB_LOG: logPath,
    };

    const recipe = await inDirectory(fixture.root, () =>
      composeRecipe(["fast-check"], packageManager),
    );
    await writeRecipe(fixture.root, recipe);
    const before = await snapshotTree(fixture.root);

    const { result } = await inDirectory(fixture.root, () =>
      callMcpTool("dry_run_apply", { recipe }),
    );
    assert.equal(result.installCommand, `${packageManager} ${installArguments.join(" ")}`);
    assert.deepEqual(result.scriptChanges, []);
    assert.deepEqual(result.ignoreChanges, []);
    // Apply removes Calavera's own files from a project it does not manage, so the dry run writes
    // the plan for that under .calavera/tmp/ (ADR-0030) and nothing else.
    const afterDryRun = [...(await snapshotTree(fixture.root))].filter(
      ([path]) => !path.startsWith(".calavera/tmp/"),
    );
    assert.deepEqual(new Map(afterDryRun), before, "the dry run changed a file");

    const dryRun = runCliApply(fixture.root, ["--dry-run"], env);
    assert.equal(dryRun.status, 0, dryRun.stderr);
    const apply = runCliApply(fixture.root, [], env);
    assert.equal(apply.status, 0, `${apply.stdout}\n${apply.stderr}`);
    const installs = (await readStubInvocations(logPath)).filter(({ argv }) =>
      argv.includes("fast-check"),
    );
    assert.deepEqual(
      installs.map(({ argv }) => argv),
      [installArguments],
    );

    // Apply removes Calavera's own files from a project it does not manage. The stand-in installs
    // nothing, so the only other change is the empty scripts object apply adds.
    const after = await snapshotTree(fixture.root);
    assert.deepEqual([...after.keys()], ["package.json"]);
    assert.deepEqual(JSON.parse(String(after.get("package.json"))), {
      name: "plain",
      private: true,
      scripts: {},
    });
  });
}

test("a workspace root that Vite+ does not manage stops on fast-check and writes nothing", async () => {
  await using fixture = await createTemporaryFixture("fast-check-unmanaged-root", {
    "package.json": `${JSON.stringify({ name: "root", private: true, workspaces: ["packages/*"] }, null, 2)}\n`,
    "packages/member/package.json": `${JSON.stringify({ name: "member" }, null, 2)}\n`,
  });

  const recipe = await inDirectory(fixture.root, () => composeRecipe(["fast-check"]));
  await writeRecipe(fixture.root, recipe);
  const before = await snapshotTree(fixture.root);

  for (const args of [["--dry-run"], ["--no-install"]]) {
    const stopped = runCliApply(fixture.root, args);
    assert.notEqual(stopped.status, 0, stopped.stdout);
    assert.ok(stopped.stderr.includes(workspaceRootRefusal), stopped.stderr);
    assert.deepEqual(await snapshotTree(fixture.root), before, "the refusal changed a file");
  }
});

// ADR-0037: fast-check 5 has no default export, so a default import fails the type check and fails
// to load. A namespace import works with fast-check 4 and 5.
test("the property-based testing guidance imports fast-check as a namespace, with and without Vite+", async () => {
  const reference = await readFile(
    new URL(
      "../../artifacts/skill-frontend-testing/payload/frontend-testing/references/property-based-testing.md",
      import.meta.url,
    ),
    "utf8",
  );
  const imports = reference.split("\n").filter((line) => /^import .*"fast-check";$/.test(line));

  assert.ok(imports.length > 0);
  for (const line of imports) {
    assert.equal(line, 'import * as fc from "fast-check";');
  }
  assert.match(reference, /from "vite-plus\/test";/);
  // A default create-next-app project does not allow a .ts extension in an import (TS5097).
  assert.match(
    reference,
    /import \{ expect, test \} from "vitest";\n\nimport \{ toQueryString \} from "\.\/query";/,
  );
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
