// Issue #1497, ADR-0027: the bombadil integration writes the managed runner scripts/explore-ui.mjs,
// a test:explore script, and the bombadil/traces/ ignore line in a `vp create` app, and installs
// @antithesishq/bombadil with vp add -D. It stops before writing anything where apply does not
// delegate to Vite+ and at a workspace root, through the catalog's requiresVitePlus and appliesAt
// fields. Each case applies to a temporary copy of a committed vp create fixture, never to the
// fixture itself.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { integrationCatalog, platformLabels } from "../src/catalog.js";
import { callMcpTool } from "../src/mcp.js";
import { describeIntegrationResponse } from "../src/recipe.js";
import { textHash } from "../src/utils/hash.js";
import {
  copyReleaseFixture,
  createTemporaryFixture,
  readStubInvocations,
  writeVitePlusStub,
} from "./vite-plus-fixtures.mjs";

const cliPath = fileURLToPath(new URL("../bin/create-project-calavera.js", import.meta.url));
const runnerTemplate = new URL("../src/templates/explore-ui.mjs", import.meta.url);
const runnerPath = "scripts/explore-ui.mjs";
const bombadilBlock = ["# calavera:bombadil:start", "bombadil/traces/", "# calavera:bombadil:end"];
const platformsFinding = {
  severity: "info",
  kind: "supported-platforms",
  message:
    'bombadil runs on macOS on Apple silicon, Linux on x64, and Linux on arm64, and drives the Chrome installed on the machine. Apply writes it on any platform, but on another platform test:explore stops with "bombadil: unsupported platform".',
};
const noIndexHtmlFinding = {
  severity: "warning",
  kind: "no-index-html",
  message:
    "This project has no index.html at its root, so bombadil may have no page to explore: test:explore builds the project with vp build and serves the build with vp preview. A project whose Vite config names another entry can ignore this warning.",
};
const vitePlusRefusal =
  "bombadil needs a project that Vite+ manages, because its runner builds the app with vp build and serves it with vp preview, and Vite+ does not manage this project. The dry run and apply stop before writing anything. Run vp create or vp migrate to adopt Vite+, then apply again, or remove bombadil from this recipe.";
const workspaceRootRefusal =
  "bombadil applies in each workspace member, not at the workspace root. The dry run and apply stop before writing anything. Apply a recipe that selects bombadil from each workspace member (cd <member> && pnpm dlx create-project-calavera apply --dry-run), and remove bombadil from this recipe.";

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

/** @param {Array<{ kind: string }>} findings */
const bombadilFindings = (findings) =>
  findings.filter(({ kind }) => ["supported-platforms", "no-index-html"].includes(kind));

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

test("the bombadil entry is experimental, needs Vite+, applies in a package, and names test:explore", () => {
  const entry = integrationCatalog.find(({ id }) => id === "bombadil");

  assert.deepEqual(
    {
      status: entry?.status,
      requiresVitePlus: entry?.requiresVitePlus,
      runsProjectTests: entry?.runsProjectTests,
      appliesAt: entry?.appliesAt,
      standaloneScript: entry?.standaloneScript,
      dependencies: entry?.dependencies,
      ignore: entry?.ignore,
      platforms: entry?.platforms,
    },
    {
      status: "experimental",
      requiresVitePlus: true,
      runsProjectTests: undefined,
      appliesAt: "package",
      standaloneScript: "test:explore",
      dependencies: ["@antithesishq/bombadil"],
      ignore: { gitignore: ["bombadil/traces/"] },
      platforms: ["darwin-arm64", "linux-x64", "linux-arm64"],
    },
  );
});

test("stryker keeps runsProjectTests for its test-file warning and declares requiresVitePlus", () => {
  const entry = integrationCatalog.find(({ id }) => id === "stryker");

  assert.equal(entry?.runsProjectTests, true);
  assert.equal(entry?.requiresVitePlus, true);
});

test("every requiresVitePlus is a boolean, and every platform is one the catalog can name", () => {
  for (const {
    id,
    requiresVitePlus,
    runsProjectTests,
    platforms,
    vitePlusReason,
  } of integrationCatalog) {
    assert.ok(
      requiresVitePlus === undefined || typeof requiresVitePlus === "boolean",
      `${id} declares requiresVitePlus ${requiresVitePlus}`,
    );
    // An integration that runs the project's tests needs Vite+ (ADR-0014 Decision 2), so the
    // flag that names the stop is never missing from one.
    assert.ok(!runsProjectTests || requiresVitePlus === true, `${id} runs tests without the stop`);
    assert.ok(
      vitePlusReason === undefined ||
        (requiresVitePlus === true && typeof vitePlusReason === "string"),
      `${id} declares vitePlusReason without requiresVitePlus`,
    );
    for (const platform of platforms ?? []) {
      assert.ok(Object.hasOwn(platformLabels, platform), `${id} names platform ${platform}`);
    }
  }
});

test("the bombadil platforms are the ones the installed package's bin maps to a binary", async () => {
  // The repository's own Bombadil setup (#1486) installs the package at the workspace root.
  const wrapper = await readFile(
    new URL("../../../node_modules/@antithesishq/bombadil/bin/bombadil.js", import.meta.url),
    "utf8",
  );
  const binaries = wrapper.match(/const binaries = \{([^}]*)\}/)?.[1];
  assert.ok(binaries, "the bin no longer declares its binaries map");
  const supported = [...binaries.matchAll(/"([a-z0-9]+-[a-z0-9]+)":/g)].map(([, key]) => key);

  assert.deepEqual(
    [...(integrationCatalog.find(({ id }) => id === "bombadil")?.platforms ?? [])].sort(),
    supported.sort(),
  );
});

test("bombadil lists its conditions as notes, from the same metadata as stryker", () => {
  const { notes } = describeIntegrationResponse("bombadil");

  assert.deepEqual(notes, [
    "Needs a project that Vite+ manages.",
    "Adds a test:explore script, which quality does not run.",
    "Applies in a single-package project or a workspace member, not at a workspace root.",
  ]);
});

test("vp create application: the dry run lists the dependency, the runner, the script, and the ignore line, and apply writes them", async () => {
  await using fixture = await copyReleaseFixture("application");
  await using logs = await createTemporaryFixture("bombadil-install", {});
  const logPath = join(logs.root, "vp.log");
  await writeVitePlusStub(fixture.root, { logPath });

  await inDirectory(fixture.root, async () => {
    const recipe = await composeRecipe(["bombadil"]);
    const before = await snapshotTree(fixture.root);

    const dryRun = await callMcpTool("dry_run_apply", { recipe });
    const {
      changes,
      dependencies,
      installCommand,
      ignoreChanges,
      scriptChanges,
      projectInspection,
    } = dryRun.result;

    assert.deepEqual(dependencies, ["@antithesishq/bombadil"]);
    assert.equal(installCommand, "vp add -D @antithesishq/bombadil");
    assert.ok(
      changes.some(
        ({ type, path, ownership }) =>
          type === "write" && path === runnerPath && ownership === "calavera",
      ),
      JSON.stringify(changes),
    );
    assert.deepEqual(
      scriptChanges.filter(({ script }) => script === "test:explore"),
      [{ script: "test:explore", value: "node scripts/explore-ui.mjs" }],
    );
    assert.deepEqual(
      ignoreChanges.filter(({ integration }) => integration === "bombadil"),
      [
        {
          path: ".gitignore",
          integration: "bombadil",
          type: "update",
          lines: ["bombadil/traces/"],
        },
      ],
    );
    // The app has index.html, so the dry run only names the platforms.
    assert.deepEqual(bombadilFindings(projectInspection.findings), [platformsFinding]);
    assert.deepEqual(await snapshotTree(fixture.root), before, "the dry run changed a file");

    const applied = await callMcpTool("apply_recipe", { recipe });
    assert.deepEqual(applied.result.changes, changes);
    assert.deepEqual(
      (await readStubInvocations(logPath)).map(({ argv, cwd }) => ({ argv, cwd })),
      [{ argv: ["add", "-D", "@antithesishq/bombadil"], cwd: fixture.root }],
    );

    const runner = await readFile(runnerPath, "utf8");
    assert.equal(runner, await readFile(runnerTemplate, "utf8"));
    const state = JSON.parse(await readFile(".calavera/state.json", "utf8"));
    assert.equal(
      state.managedFiles.find(({ path }) => path === runnerPath)?.hash,
      textHash(runner),
    );
    const manifest = JSON.parse(await readFile("package.json", "utf8"));
    assert.equal(manifest.scripts["test:explore"], "node scripts/explore-ui.mjs");
    // The app's own build and preview scripts stay as vp create wrote them.
    assert.equal(manifest.scripts.build, "tsc && vp build");
    assert.equal(manifest.scripts.preview, "vp preview");
    const gitignore = (await readFile(".gitignore", "utf8")).split("\n");
    const start = gitignore.indexOf(bombadilBlock[0]);
    assert.deepEqual(gitignore.slice(start, start + bombadilBlock.length), bombadilBlock);

    // A second dry run plans the same files and has nothing left to change.
    const second = await callMcpTool("dry_run_apply", { recipe });
    assert.deepEqual(second.result.scriptChanges, []);
    assert.deepEqual(
      second.result.ignoreChanges
        .filter(({ integration }) => integration === "bombadil")
        .map(({ type }) => type),
      ["unchanged"],
    );
  });
});

test("vp create application: a local edit to the runner is a managed-file conflict", async () => {
  await using fixture = await copyReleaseFixture("application");

  await inDirectory(fixture.root, async () => {
    const recipe = await composeRecipe(["bombadil"]);
    await callMcpTool("apply_recipe", { recipe, noInstall: true });
    const edited = `${await readFile(runnerPath, "utf8")}// edited\n`;
    await writeFile(runnerPath, edited);

    const conflict = /Refusing to overwrite existing managed file: scripts\/explore-ui\.mjs/;
    await assert.rejects(callMcpTool("dry_run_apply", { recipe }), conflict);
    await assert.rejects(callMcpTool("apply_recipe", { recipe, noInstall: true }), conflict);
    assert.equal(await readFile(runnerPath, "utf8"), edited);
  });
});

test("vp create library: the dry run warns, without stopping, that the project has no index.html", async () => {
  await using fixture = await copyReleaseFixture("library");

  await inDirectory(fixture.root, async () => {
    const recipe = await composeRecipe(["bombadil"]);

    const dryRun = await callMcpTool("dry_run_apply", { recipe });
    assert.deepEqual(bombadilFindings(dryRun.result.projectInspection.findings), [
      platformsFinding,
      noIndexHtmlFinding,
    ]);
    const inspection = await callMcpTool("inspect_project", { recipe });
    assert.deepEqual(bombadilFindings(inspection.findings), [platformsFinding, noIndexHtmlFinding]);
  });
});

test("a project that Vite+ does not manage stops on bombadil with its own reason, through the MCP tools and the CLI, and writes nothing", async () => {
  await using fixture = await createTemporaryFixture("bombadil-unmanaged", {
    "package.json": `${JSON.stringify({ name: "plain", private: true }, null, 2)}\n`,
    "index.html": "<!doctype html>\n",
  });

  const recipe = await inDirectory(fixture.root, () => composeRecipe(["editorconfig", "bombadil"]));
  await writeRecipe(fixture.root, recipe);
  const before = await snapshotTree(fixture.root);

  const cli = runCliApply(fixture.root, ["--dry-run"]);
  assert.notEqual(cli.status, 0, cli.stdout);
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

  assert.ok(cli.stderr.includes(vitePlusRefusal), cli.stderr);
  const apply = runCliApply(fixture.root, ["--no-install"]);
  assert.notEqual(apply.status, 0, apply.stdout);
  assert.ok(apply.stderr.includes(vitePlusRefusal), apply.stderr);
  assert.deepEqual(await snapshotTree(fixture.root), before, "the refusal changed a file");
});

test("vp create monorepo root: bombadil stops, through the MCP tools and the CLI, and writes nothing", async () => {
  await using fixture = await copyReleaseFixture("monorepo");

  const recipe = await inDirectory(fixture.root, () => composeRecipe(["editorconfig", "bombadil"]));
  await writeRecipe(fixture.root, recipe);
  const before = await snapshotTree(fixture.root);

  const cli = runCliApply(fixture.root, ["--dry-run"]);
  assert.notEqual(cli.status, 0, cli.stdout);
  assert.deepEqual(await snapshotTree(fixture.root), before, "the CLI dry run changed a file");

  await inDirectory(fixture.root, async () => {
    const refuses = (/** @type {unknown} */ error) =>
      error instanceof Error && error.message === workspaceRootRefusal;

    await assert.rejects(callMcpTool("dry_run_apply", { recipe }), refuses);
    await assert.rejects(callMcpTool("apply_recipe", { recipe, noInstall: true }), refuses);
  });

  assert.ok(cli.stderr.includes(workspaceRootRefusal), cli.stderr);
  const apply = runCliApply(fixture.root, ["--no-install"]);
  assert.notEqual(apply.status, 0, apply.stdout);
  assert.ok(apply.stderr.includes(workspaceRootRefusal), apply.stderr);
  assert.deepEqual(await snapshotTree(fixture.root), before, "the refusal changed a file");
});
