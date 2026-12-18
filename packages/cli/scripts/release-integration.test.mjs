import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { createRequire } from "node:module";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify, stripVTControlCharacters } from "node:util";

import { artifactForId } from "@schalkneethling/calavera-artifact-core";
import { hashArtifactPayload } from "@schalkneethling/calavera-artifact-core/registry";
import { resolveArtifactPackage as resolvePackedArtifact } from "../fixtures/packed-registry/registry.mjs";
import cliPackageJson from "../package.json" with { type: "json" };

import {
  assertPublishedCliCompatibility,
  composerRecipe,
} from "../../../apps/composer/recipe-builder.js";
import { aiArtifactOutputPaths } from "../src/ai/artifacts.js";
import { packageCopyHash } from "../src/package-copies.js";
import { releaseFixturePath, writeVitePlusFormatter } from "./vite-plus-fixtures.mjs";
import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { callMcpTool } from "../src/mcp.js";
import { aiArtifactRecipeItems, buildRecipe, validateRecipe } from "../src/recipe.js";
import {
  assertOnlyApplyPlanWritten,
  expectedApplyPlan,
  snapshotDirectory,
} from "./project-snapshot.mjs";

const execFileAsync = promisify(execFile);
// pacote is artifact-core's dependency, which extracts a packed tarball as Calavera does.
const pacote = createRequire(
  fileURLToPath(import.meta.resolve("@schalkneethling/calavera-artifact-core")),
)("pacote");
const artifactPackagesRoot = fileURLToPath(new URL("../../artifacts/", import.meta.url));
const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const packedRegistryPreload = fileURLToPath(
  new URL("../fixtures/packed-registry/register.mjs", import.meta.url),
);
// This repository's Oxlint and its type-aware linter, which stand in for `vp lint` (#1413).
const oxlintBin = fileURLToPath(new URL("../bin/oxlint", import.meta.resolve("oxlint")));
const tsgolintBin = fileURLToPath(import.meta.resolve("oxlint-tsgolint/bin/tsgolint.js"));

/** @type {string} */
let workRoot;
/** @type {Map<string, string | undefined>} */
const previousNpmConfig = new Map();
/** @type {Map<string, { packageName: string, version: string, path: string, url: string, integrity: string }>} */
const packedArtifacts = new Map();
/** @type {import("node:http").Server | undefined} */
let tarballServer;

/**
 * Serves each packed tarball at /<artifact id>.tgz on a loopback port, because Calavera fetches
 * artifact tarballs only from https URLs or loopback http URLs, never from a local path (#1194).
 * @param {Map<string, { path: string }>} tarballs
 */
async function serveTarballs(tarballs) {
  const server = createServer(async (request, response) => {
    const tarball = tarballs.get(request.url?.slice(1, -".tgz".length) ?? "");
    if (!tarball || !request.url?.endsWith(".tgz")) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "application/octet-stream" });
    response.end(await readFile(tarball.path));
  });
  await new Promise((listening) => server.listen(0, "127.0.0.1", () => listening(undefined)));
  return server;
}

async function artifactDirectories() {
  const entries = await readdir(artifactPackagesRoot, { withFileTypes: true });
  return entries
    .filter((entry) => entry.isDirectory())
    .map(({ name }) => name)
    .sort();
}

/** @param {string} directory */
async function packArtifact(directory) {
  const packageRoot = join(artifactPackagesRoot, directory);
  const destination = join(workRoot, "tarballs", directory);
  await mkdir(destination, { recursive: true });
  await execFileAsync("pnpm", ["pack", "--pack-destination", destination], { cwd: packageRoot });
  const name = (await readdir(destination)).find((entry) => entry.endsWith(".tgz"));
  if (!name) throw new Error(`pnpm pack produced no tarball for ${directory}.`);
  const path = join(destination, name);
  const packageJson = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(packageRoot, "calavera-artifact.json"), "utf8"));
  assert.equal(manifest.id, directory, `${directory} manifest id must match its directory`);
  return {
    id: manifest.id,
    packageName: packageJson.name,
    version: packageJson.version,
    path,
    integrity: `sha512-${createHash("sha512")
      .update(await readFile(path))
      .digest("base64")}`,
  };
}

/**
 * The hash of the package copy the tarball at `path` extracts to, as a project without Vite+ keeps
 * it (ADR-0029, Decision 6).
 *
 * @param {string} path
 */
async function packedCopyHash(path) {
  const destination = await mkdtemp(join(tmpdir(), "calavera-packed-copy-"));
  try {
    await pacote.extract(`file:${path}`, destination);
    return await packageCopyHash(destination);
  } finally {
    await rm(destination, { recursive: true, force: true });
  }
}

/**
 * Asserts that the project in the current directory locks exactly `ids` at their packed versions and
 * that every installed output matches its package-store payload.
 *
 * @param {string[]} ids
 */
async function assertInstalledFromPack(ids) {
  const lock = JSON.parse(await readFile(".calavera/artifacts.lock.json", "utf8"));
  assert.deepEqual(lock.artifacts.map(({ id }) => id).sort(), [...ids].sort());
  for (const id of ids) {
    const packed = packedArtifacts.get(id);
    const artifact = artifactForId(id);
    const entry = lock.artifacts.find((candidate) => candidate.id === id);
    assert.equal(entry.package, packed.packageName, id);
    assert.equal(entry.version, packed.version, id);
    assert.equal(entry.integrity, packed.integrity, id);
    assert.equal(
      await hashArtifactPayload(join(".calavera", "packages", id, entry.version, artifact.payload)),
      entry.payloadHash,
      `${id} locked payload hash`,
    );
    // Installation copies the payload verbatim for the default target: a skill directory as is,
    // a hook as hook.mjs plus its settings fragment, an agent as one file. Compare every installed
    // output against the package-store payload, not just its existence.
    const storePayload = join(".calavera", "packages", id, entry.version, artifact.payload);
    const outputs = aiArtifactOutputPaths({ type: entry.type, path: entry.destination });
    const expected =
      entry.type === "hook"
        ? [
            [outputs[0], join(storePayload, "hook.mjs")],
            [outputs[1], join(storePayload, "settings-fragment.json")],
          ]
        : [[outputs[0], storePayload]];
    assert.equal(expected.length, outputs.length, `${id} covers every installed output`);
    for (const [installed, source] of expected) {
      assert.equal(
        await hashArtifactPayload(installed),
        await hashArtifactPayload(source),
        `${id} installed ${installed} matches its payload`,
      );
    }
  }
}

/** @param {string} name @param {string[]} ids */
async function installInFixture(name, ids) {
  const projectDirectory = join(workRoot, "projects", name);
  await mkdir(projectDirectory, { recursive: true });
  const originalDirectory = process.cwd();
  try {
    process.chdir(projectDirectory);
    const recipe = buildRecipe(
      "minimal",
      [],
      "npm",
      aiArtifactRecipeItems(ids.map((id) => ({ id }))),
    );
    await writeFile("calavera.config.json", `${JSON.stringify(recipe, null, 2)}\n`);
    await runArtifactCommand(
      { config: "calavera.config.json", dryRun: false, artifactAction: "install" },
      { resolve: resolvePackedArtifact },
    );

    await assertInstalledFromPack(ids);
  } finally {
    process.chdir(originalDirectory);
  }
}

before(async () => {
  workRoot = await mkdtemp(join(tmpdir(), "calavera-release-integration-"));
  const packed = await Promise.all((await artifactDirectories()).map(packArtifact));
  tarballServer = await serveTarballs(new Map(packed.map(({ id, path }) => [id, { path }])));
  const { port } = /** @type {import("node:net").AddressInfo} */ (tarballServer.address());
  for (const { id, ...details } of packed) {
    packedArtifacts.set(id, { ...details, url: `http://127.0.0.1:${port}/${id}.tgz` });
  }
  process.env.CALAVERA_PACKED_ARTIFACTS = JSON.stringify(Object.fromEntries(packedArtifacts));
  // Extraction reads npm configuration. Point it at a missing file so a developer's own user
  // .npmrc cannot change the result; the spawned CLI inherits this environment.
  // Also drop every other npm_config_* variable, such as a registry that npm exported when it
  // started the test run, and restore them afterwards.
  for (const [name, value] of Object.entries(process.env)) {
    if (!/^npm_config_/i.test(name)) continue;
    previousNpmConfig.set(name, value);
    delete process.env[name];
  }
  process.env.npm_config_userconfig = join(workRoot, "missing.npmrc");
});

after(async () => {
  await new Promise((closed) => (tarballServer ? tarballServer.close(closed) : closed(undefined)));
  delete process.env.CALAVERA_PACKED_ARTIFACTS;
  delete process.env.npm_config_userconfig;
  for (const [name, value] of previousNpmConfig) process.env[name] = value;
  if (workRoot) await rm(workRoot, { recursive: true, force: true });
});

test(`every workspace artifact installs from its packed tarball with CLI ${cliPackageJson.version}`, async (t) => {
  assert.ok(packedArtifacts.size > 0, "no workspace artifacts were packed");
  for (const id of packedArtifacts.keys()) {
    await t.test(id, () => installInFixture(id, [id]));
  }
});

test("all workspace artifacts install together into one project", async () => {
  await installInFixture("all-artifacts", [...packedArtifacts.keys()]);
});

test(`a Composer-built recipe passes the CLI ${cliPackageJson.version} guard, validation, and dry run`, async () => {
  const recipe = composerRecipe({
    profile: "minimal",
    packageManager: "npm",
    integrations: ["editorconfig", "html-validate"],
    aiArtifacts: [
      { id: "skill-release-with-confidence" },
      { id: "hook-block-dangerous-commands", target: "codex" },
    ],
  });
  assertPublishedCliCompatibility(recipe, cliPackageJson.version);
  assert.throws(
    () => assertPublishedCliCompatibility(recipe, "2.3.0"),
    /does not support these AI artifacts: skill-release-with-confidence\./,
  );

  const projectDirectory = join(workRoot, "projects", "composer-recipe");
  await mkdir(projectDirectory, { recursive: true });
  const originalDirectory = process.cwd();
  try {
    process.chdir(projectDirectory);
    await writeFile("calavera.config.json", `${JSON.stringify(recipe, null, 2)}\n`);
    await runArtifactCommand(
      { config: "calavera.config.json", dryRun: false, artifactAction: "install" },
      { resolve: resolvePackedArtifact },
    );

    validateRecipe(JSON.parse(await readFile("calavera.config.json", "utf8")));
    const response = await callMcpTool("dry_run_apply", { recipe });
    assert.equal(response.result.dryRun, true);
    assert.ok(response.result.changes.length > 0, "the dry run plans no changes");
  } finally {
    process.chdir(originalDirectory);
  }
});

/** The same Composer-built recipe the hosted Composer produces with artifacts selected. */
function composerRecipeWithArtifacts() {
  return composerRecipe({
    profile: "minimal",
    packageManager: "npm",
    integrations: ["editorconfig", "html-validate"],
    aiArtifacts: [
      { id: "skill-release-with-confidence" },
      { id: "hook-block-dangerous-commands", target: "codex" },
    ],
  });
}

/** @param {string} name */
async function freshProject(name) {
  const projectDirectory = join(workRoot, "projects", name);
  await mkdir(projectDirectory, { recursive: true });
  await writeFile(
    join(projectDirectory, "package.json"),
    `${JSON.stringify({ name, private: true, scripts: {} }, null, 2)}\n`,
  );
  return projectDirectory;
}

/** @param {string} value */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

test("a first apply of a Composer-built recipe with artifacts installs them through the CLI", async () => {
  const recipe = composerRecipeWithArtifacts();
  const ids = recipe.ai.map(({ id }) => id);
  const projectDirectory = await freshProject("composer-first-apply-cli");
  await writeFile(
    join(projectDirectory, "calavera.config.json"),
    `${JSON.stringify(recipe, null, 2)}\n`,
  );
  const before = await snapshotDirectory(projectDirectory);
  /** @param {string[]} args */
  const runCli = (args) =>
    execFileAsync(process.execPath, ["--import", packedRegistryPreload, cliPath, ...args], {
      cwd: projectDirectory,
    });

  const preview = await runCli(["apply", "--dry-run"]);
  for (const id of ids) {
    const packed = packedArtifacts.get(id);
    assert.ok(packed);
    assert.match(
      preview.stdout,
      new RegExp(`^ {2}Would lock ${id} ${escapeRegExp(packed.version)}( and write[ :]|; )`, "m"),
    );
  }
  // ADR-0024, Decision 8: the recipe selects artifacts, so the dry run writes the apply plan, with
  // the recipe's hash, no lock, and the packed versions it resolved, and nothing else.
  await assertOnlyApplyPlanWritten(
    before,
    await snapshotDirectory(projectDirectory),
    expectedApplyPlan({
      recipe,
      artifacts: ids.map((id) => {
        const packed = packedArtifacts.get(id);
        assert.ok(packed);
        return { id, version: packed.version, tag: "latest", integrity: packed.integrity };
      }),
      // ADR-0029, Decision 6: the project does not use Vite+, so each copy holds the tarball's
      // bytes, and the plan records the hash of the extracted tarball.
      packageCopies: await Promise.all(
        ids.map(async (id) => {
          const packed = packedArtifacts.get(id);
          assert.ok(packed);
          return { id, version: packed.version, hash: await packedCopyHash(packed.path) };
        }),
      ),
    }),
    projectDirectory,
  );

  const applied = await runCli(["apply", "--yes", "--no-install"]);
  for (const id of ids) {
    assert.match(applied.stdout, new RegExp(`^ {2}Locked ${id} `, "m"));
  }
  const originalDirectory = process.cwd();
  try {
    process.chdir(projectDirectory);
    await assertInstalledFromPack(ids);
    const packageJson = JSON.parse(await readFile("package.json", "utf8"));
    assert.equal(packageJson.dependencies, undefined);
    assert.equal(packageJson.devDependencies, undefined);
  } finally {
    process.chdir(originalDirectory);
  }
});

// ADR-0029, Decision 9: in a project that Vite+ manages, with formatter settings other than
// Oxfmt's defaults, the real CLI installs the packed tarballs in the shape `vp fmt` gives them, so
// the project's format check passes on every copy and a second apply rewrites nothing. The Vite+
// stand-in hands `vp fmt` to this repository's Oxfmt, which reads `.oxfmtrc.json`.
test("a first apply in a Vite+ project with non-default formatter settings writes the packed artifacts in the formatter's shape", async () => {
  const ids = ["skill-code-review", "skill-css-tokens", "skill-release-with-confidence"];
  const recipe = {
    ...buildRecipe("minimal", [], "npm"),
    ai: aiArtifactRecipeItems(ids.map((id) => ({ id }))),
  };
  const projectDirectory = await freshProject("vite-plus-formatted-copies");
  await writeFile(
    join(projectDirectory, "package.json"),
    `${JSON.stringify({ name: "vite-plus-formatted-copies", private: true, type: "module", devDependencies: { "vite-plus": "1.0.0" } }, null, 2)}\n`,
  );
  await writeVitePlusFormatter(projectDirectory);
  await writeFile(join(projectDirectory, "vite.config.ts"), "export default {};\n");
  await writeFile(
    join(projectDirectory, ".oxfmtrc.json"),
    `${JSON.stringify({ semi: false, singleQuote: true, printWidth: 60, useTabs: true }, null, 2)}\n`,
  );
  await writeFile(
    join(projectDirectory, "calavera.config.json"),
    `${JSON.stringify(recipe, null, 2)}\n`,
  );
  /** @param {string[]} args */
  const runCli = (args) =>
    execFileAsync(process.execPath, ["--import", packedRegistryPreload, cliPath, ...args], {
      cwd: projectDirectory,
    });
  const vpFmt = (/** @type {string[]} */ args) =>
    execFileAsync(
      process.execPath,
      [join(projectDirectory, "node_modules/vite-plus/bin/vp"), "fmt", ...args],
      { cwd: projectDirectory },
    );

  await runCli(["apply", "--yes", "--no-install"]);

  // The format check that `vp check` runs passes on every copy.
  await vpFmt(["--check", ".calavera/packages"]);
  const lock = JSON.parse(
    await readFile(join(projectDirectory, ".calavera/artifacts.lock.json"), "utf8"),
  );
  let rewritten = 0;
  for (const id of ids) {
    const packed = packedArtifacts.get(id);
    const artifact = artifactForId(id);
    assert.ok(packed && artifact);
    const entry = lock.artifacts.find((/** @type {{ id: string }} */ item) => item.id === id);
    const payload = join(
      projectDirectory,
      ".calavera/packages",
      id,
      packed.version,
      artifact.payload,
    );
    // The lock's payload hash is the hash of the payload as written, and the integrity is the
    // packed tarball's.
    assert.equal(entry.payloadHash, await hashArtifactPayload(payload), id);
    assert.equal(entry.integrity, packed.integrity, id);
    const shipped = await hashArtifactPayload(join(artifactPackagesRoot, id, artifact.payload));
    if (entry.payloadHash !== shipped) rewritten += 1;
  }
  assert.ok(rewritten > 0, "the settings reformatted no payload, so the case checks nothing");

  const before = await snapshotDirectory(projectDirectory);
  await runCli(["apply", "--yes", "--no-install"]);
  const after = await snapshotDirectory(projectDirectory);
  for (const path of Object.keys({ ...before, ...after })) {
    if (path.startsWith(".calavera/packages/") || path === ".calavera/artifacts.lock.json") {
      assert.equal(after[path], before[path], `the second apply changed ${path}`);
    }
  }
});

// #1413: `vp check` lints every file Calavera vendors, and `vp create` turns on type-aware linting
// with type checking. `.calavera/` and `.agents/` start with a dot, so the project's tsconfig.json
// does not include them, and Oxlint checks each TypeScript file there on its own, without Node.js
// types. A packed artifact must therefore ship no file that fails that check, whatever the project
// installs. This repository's Oxlint stands in for `vp lint`, with the options the committed
// `vp create` fixtures set.
test("every packed artifact, installed in a vp create project, passes the type-aware lint that vp check runs", async () => {
  for (const name of /** @type {const} */ (["application", "library"])) {
    const config = await readFile(join(releaseFixturePath(name), "vite.config.ts"), "utf8");
    assert.match(config, /typeAware: true/, `${name} turns on type-aware linting`);
    assert.match(config, /typeCheck: true/, `${name} turns on type checking`);
  }
  const ids = [...packedArtifacts.keys()];
  await installInFixture("type-aware-lint", ids);
  const projectDirectory = join(workRoot, "projects", "type-aware-lint");
  await cp(
    join(releaseFixturePath("application"), "tsconfig.json"),
    join(projectDirectory, "tsconfig.json"),
  );
  // `vp lint` finds the type-aware linter in the project's dependencies, which this project does
  // not have, so the path to this repository's copy is passed the way Oxlint reads it.
  const result = await execFileAsync(
    process.execPath,
    [oxlintBin, "--type-aware", "--type-check", "--deny-warnings", ".calavera/packages", ".agents"],
    {
      cwd: projectDirectory,
      env: { ...process.env, OXLINT_TSGOLINT_PATH: tsgolintBin },
    },
  ).catch((/** @type {{ code: number, stdout: string }} */ error) => error);
  assert.equal(
    "code" in result ? result.code : 0,
    0,
    `Oxlint reported problems in the vendored files:\n${result.stdout}`,
  );
});

test("a first apply of a Composer-built recipe with artifacts installs them through the MCP tools", async () => {
  const recipe = composerRecipeWithArtifacts();
  const ids = recipe.ai.map(({ id }) => id);
  const projectDirectory = await freshProject("composer-first-apply-mcp");
  const originalDirectory = process.cwd();
  try {
    process.chdir(projectDirectory);
    const before = await snapshotDirectory();

    const preview = await callMcpTool(
      "dry_run_apply",
      { recipe },
      { resolve: resolvePackedArtifact },
    );
    assert.deepEqual(
      preview.result.autoInstalledArtifacts.map(({ id, version }) => ({ id, version })),
      ids.map((id) => ({ id, version: packedArtifacts.get(id)?.version })),
    );
    // ADR-0024, Decision 8: the apply plan is the dry run's only write.
    await assertOnlyApplyPlanWritten(
      before,
      await snapshotDirectory(),
      expectedApplyPlan({
        recipe: preview.result.recipe,
        artifacts: preview.result.autoInstalledArtifacts,
        packageCopies: preview.result.packageCopies,
      }),
    );

    const applied = await callMcpTool(
      "apply_recipe",
      { recipe, noInstall: true },
      { resolve: resolvePackedArtifact },
    );
    assert.deepEqual(
      applied.result.autoInstalledArtifacts.map(({ id }) => id),
      ids,
    );
    await assertInstalledFromPack(ids);
  } finally {
    process.chdir(originalDirectory);
  }
});

test("init --apply lists the artifacts it would lock in its approval summary", async () => {
  const id = "skill-release-with-confidence";
  const packed = packedArtifacts.get(id);
  assert.ok(packed);
  const projectDirectory = await freshProject("init-apply-summary");
  const before = await snapshotDirectory(projectDirectory);

  const { stdout } = await execFileAsync(
    process.execPath,
    [
      "--import",
      packedRegistryPreload,
      cliPath,
      "init",
      "--apply",
      "--dry-run",
      "--yes",
      "--profile",
      "minimal",
      "--package-manager",
      "npm",
      "--ai-artifact",
      id,
    ],
    { cwd: projectDirectory },
  );

  // Compare the text without the Clack frame around the recipe summary. test-environment.mjs turns
  // color off; stripping escape sequences keeps this comparison plain if a run turns it back on.
  const summary = stripVTControlCharacters(stdout)
    .replace(/[│├╮╯─◇]/g, " ")
    .replace(/\s+/g, " ");
  // #1022: the grouped summary names the version apply locks and the destination it writes.
  assert.match(summary, new RegExp(`Would lock ${id} ${escapeRegExp(packed.version)} and write`));
  assert.deepEqual(await snapshotDirectory(projectDirectory), before, "init --dry-run wrote files");
});
