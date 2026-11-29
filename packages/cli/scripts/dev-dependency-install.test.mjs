// Issue #618 and ADR-0012: in a Vite+-managed project, apply installs the
// recipe's development dependencies with the project's own `vp add -D`, so
// Vite+ runs the package manager the project pins. Every other project keeps
// its package manager's command. At the root of a pnpm workspace, both add
// `-w` (#731). A failed install stops the spinner, exits non-zero, and says
// what was already written and how to finish.
//
// No test installs anything: a stand-in vite-plus package under node_modules,
// or a stand-in package manager first on PATH, records what apply ran.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  applyRecipeObject,
  describeCommandFailure,
  devDependencyInstallCommand,
  formatCommand,
} from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import {
  copyReleaseFixture,
  createTemporaryFixture,
  json,
  plainViteManifest,
  readStubInvocations,
  writePackageManagerStubs,
  writeVitePlusStub,
} from "./vite-plus-fixtures.mjs";

const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const recipe = buildRecipe("minimal", ["editorconfig", "knip"], "pnpm", [], {});
// Long enough for a slow CI runner; a CLI held open by a running spinner
// timer never exits on its own, so it reaches this limit instead.
const CLI_TIMEOUT_MS = 30_000;

/**
 * A copy of the committed `vp create` library fixture with the recipe saved as
 * `calavera.config.json`. The package-manager stand-ins and the logs live in a
 * separate directory, outside the project. With `vitePlus`, a stand-in
 * vite-plus package is installed in the project.
 *
 * @param {{ vitePlus?: { exitCode?: number } }} [options]
 */
async function managedProject({ vitePlus } = {}) {
  const project = await copyReleaseFixture("library", { vitePlus: false });
  const tools = await createTemporaryFixture("install-tools", {});
  const vpLog = join(tools.root, "vp.log");

  await mkdir(join(project.root, ".git"));
  await writeFile(join(project.root, "calavera.config.json"), json(recipe));
  await writePackageManagerStubs(join(tools.root, "bin"));

  if (vitePlus) {
    await writeVitePlusStub(project.root, { logPath: vpLog, exitCode: vitePlus.exitCode });
  }

  return {
    project: project.root,
    bin: join(tools.root, "bin"),
    vpLog,
    packageManagerLog: join(tools.root, "package-manager.log"),
    async [Symbol.asyncDispose]() {
      await project[Symbol.asyncDispose]();
      await tools[Symbol.asyncDispose]();
    },
  };
}

/**
 * A project without vite-plus, with the recipe saved as `calavera.config.json`
 * and package-manager stand-ins in a sibling `bin`. Without `manifest`, the
 * project has no package.json, so apply has to create one.
 *
 * @param {string} label
 * @param {{ manifest?: boolean }} [options]
 */
async function unmanagedProject(label, { manifest = true } = {}) {
  const fixture = await createTemporaryFixture(`install-${label}`, {
    ...(manifest ? { "project/package.json": json(plainViteManifest) } : {}),
    "project/calavera.config.json": json(recipe),
  });
  await mkdir(join(fixture.root, "project/.git"));
  await writePackageManagerStubs(join(fixture.root, "bin"));

  return {
    project: join(fixture.root, "project"),
    bin: join(fixture.root, "bin"),
    packageManagerLog: join(fixture.root, "package-manager.log"),
    [Symbol.asyncDispose]: () => fixture[Symbol.asyncDispose](),
  };
}

/**
 * Runs the CLI in `project` with the stand-ins first on PATH. `timedOut` is
 * true when the CLI had to be killed because it did not exit on its own.
 *
 * @param {{ project: string, bin: string, packageManagerLog: string }} workspace
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 * @returns {Promise<{ code: number, timedOut: boolean, stdout: string, stderr: string }>}
 */
function runCli(workspace, args, env = {}) {
  return new Promise((resolvePromise) => {
    execFile(
      process.execPath,
      [cliPath, ...args],
      {
        cwd: workspace.project,
        timeout: CLI_TIMEOUT_MS,
        env: {
          ...process.env,
          PATH: `${workspace.bin}${delimiter}${process.env.PATH ?? ""}`,
          STUB_LOG: workspace.packageManagerLog,
          ...env,
        },
      },
      (error, stdout, stderr) => {
        resolvePromise({
          code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          timedOut: Boolean(error?.killed),
          stdout,
          stderr,
        });
      },
    );
  });
}

/** @param {string} path */
async function exists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * A new workspace member of the committed `vp create` monorepo fixture: a
 * directory with the recipe and no package.json of its own, whose workspace
 * root declares vite-plus and has a stand-in vite-plus installed.
 */
async function memberWithoutManifest() {
  const workspace = await copyReleaseFixture("monorepo");
  const tools = await createTemporaryFixture("install-member-tools", {});
  const project = join(workspace.root, "packages/fresh");
  const vpLog = join(tools.root, "vp.log");

  await mkdir(join(workspace.root, ".git"));
  await mkdir(project);
  await writeFile(join(project, "calavera.config.json"), json(recipe));
  await writePackageManagerStubs(join(tools.root, "bin"));
  await writeVitePlusStub(workspace.root, { logPath: vpLog });

  return {
    project,
    bin: join(tools.root, "bin"),
    vpLog,
    packageManagerLog: join(tools.root, "package-manager.log"),
    async [Symbol.asyncDispose]() {
      await workspace[Symbol.asyncDispose]();
      await tools[Symbol.asyncDispose]();
    },
  };
}

/**
 * The root of the committed `vp create` monorepo fixture, whose
 * `pnpm-workspace.yaml` lists three package patterns, with the recipe saved
 * there and a stand-in vite-plus that refuses a root install without `-w`.
 */
async function managedWorkspaceRoot() {
  const workspace = await copyReleaseFixture("monorepo");
  const tools = await createTemporaryFixture("install-root-tools", {});
  const vpLog = join(tools.root, "vp.log");

  await mkdir(join(workspace.root, ".git"));
  await writeFile(join(workspace.root, "calavera.config.json"), json(recipe));
  await writePackageManagerStubs(join(tools.root, "bin"));
  await writeVitePlusStub(workspace.root, { logPath: vpLog });

  return {
    project: workspace.root,
    bin: join(tools.root, "bin"),
    vpLog,
    packageManagerLog: join(tools.root, "package-manager.log"),
    async [Symbol.asyncDispose]() {
      await workspace[Symbol.asyncDispose]();
      await tools[Symbol.asyncDispose]();
    },
  };
}

/**
 * Runs `callback` with the process working directory set to `directory`.
 *
 * @template T
 * @param {string} directory
 * @param {() => Promise<T>} callback
 * @returns {Promise<T>}
 */
async function inDirectory(directory, callback) {
  const previousDirectory = process.cwd();
  process.chdir(directory);

  try {
    return await callback();
  } finally {
    process.chdir(previousDirectory);
  }
}

/** @param {"managed" | "unmanaged" | "unknown"} status @param {"managed" | "unmanaged"} [ancestorStatus] */
function detection(status, ancestorStatus) {
  return {
    status,
    corroborating: [],
    ...(ancestorStatus
      ? { ancestor: { manifestPath: "/workspace/package.json", status: ancestorStatus } }
      : {}),
  };
}

test("devDependencyInstallCommand delegates to vp add -D when Vite+ manages the project, whatever the package manager", () => {
  for (const packageManager of /** @type {const} */ (["npm", "pnpm", "yarn", "bun"])) {
    for (const vitePlus of [detection("managed"), detection("unknown", "managed")]) {
      assert.deepEqual(devDependencyInstallCommand(packageManager, vitePlus, ["knip", "varlock"]), [
        "vp",
        ["add", "-D", "knip", "varlock"],
      ]);
    }
  }
});

test("devDependencyInstallCommand keeps each package manager's command when the project is not Vite+-managed", () => {
  for (const vitePlus of [
    detection("unmanaged"),
    detection("unknown"),
    detection("unknown", "unmanaged"),
  ]) {
    assert.deepEqual(devDependencyInstallCommand("npm", vitePlus, ["knip"]), [
      "npm",
      ["install", "--save-dev", "knip"],
    ]);
    assert.deepEqual(devDependencyInstallCommand("pnpm", vitePlus, ["knip"]), [
      "pnpm",
      ["add", "--save-dev", "knip"],
    ]);
    assert.deepEqual(devDependencyInstallCommand("yarn", vitePlus, ["knip"]), [
      "yarn",
      ["add", "--dev", "knip"],
    ]);
    assert.deepEqual(devDependencyInstallCommand("bun", vitePlus, ["knip"]), [
      "bun",
      ["add", "--dev", "knip"],
    ]);
  }
});

test("devDependencyInstallCommand adds -w at the root of a pnpm workspace, to vp add -D and to pnpm only", () => {
  const root = { pnpmWorkspaceRoot: true };

  for (const packageManager of /** @type {const} */ (["npm", "pnpm", "yarn", "bun"])) {
    for (const vitePlus of [detection("managed"), detection("unknown", "managed")]) {
      assert.deepEqual(devDependencyInstallCommand(packageManager, vitePlus, ["knip"], root), [
        "vp",
        ["add", "-D", "-w", "knip"],
      ]);
    }
  }

  const unmanaged = detection("unmanaged");
  assert.deepEqual(devDependencyInstallCommand("pnpm", unmanaged, ["knip"], root), [
    "pnpm",
    ["add", "--save-dev", "-w", "knip"],
  ]);
  assert.deepEqual(devDependencyInstallCommand("npm", unmanaged, ["knip"], root), [
    "npm",
    ["install", "--save-dev", "knip"],
  ]);
  assert.deepEqual(devDependencyInstallCommand("yarn", unmanaged, ["knip"], root), [
    "yarn",
    ["add", "--dev", "knip"],
  ]);
  assert.deepEqual(devDependencyInstallCommand("bun", unmanaged, ["knip"], root), [
    "bun",
    ["add", "--dev", "knip"],
  ]);
});

// #731: pnpm refuses to add a dependency at a workspace root without -w
// (ERR_PNPM_ADDING_TO_ROOT), and so does vp add, which runs pnpm there.
test("the stand-in vp add refuses a workspace-root install without -w, as pnpm does, and accepts it with -w or in a member", async () => {
  await using workspace = await managedWorkspaceRoot();
  const vp = join(workspace.project, "node_modules/vite-plus/bin/vp");
  /**
   * @param {string} cwd
   * @param {string[]} vpArgs
   * @returns {Promise<{ code: number | string | null | undefined, stdout: string }>}
   */
  const run = (cwd, vpArgs) =>
    new Promise((resolvePromise) => {
      execFile(process.execPath, [vp, ...vpArgs], { cwd }, (error, stdout) =>
        resolvePromise({ code: error ? error.code : 0, stdout }),
      );
    });

  const refused = await run(workspace.project, ["add", "-D", "knip"]);
  assert.equal(refused.code, 1);
  assert.match(refused.stdout, /ERR_PNPM_ADDING_TO_ROOT/);
  assert.deepEqual(await run(workspace.project, ["add", "-D", "-w", "knip"]), {
    code: 0,
    stdout: "",
  });
  assert.deepEqual(await run(join(workspace.project, "packages/utils"), ["add", "-D", "knip"]), {
    code: 0,
    stdout: "",
  });
});

// pnpm raises ERR_PNPM_ADDING_TO_ROOT only for more than one pattern, but it
// accepts -w at any workspace root, so a single pattern gets -w too.
test("a dry run at the root of a pnpm workspace that lists a single package pattern names pnpm add --save-dev -w", async () => {
  await using fixture = await createTemporaryFixture("single-pattern", {
    "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
    "calavera.config.json": json(recipe),
    "package.json": json(plainViteManifest),
  });

  const result = await inDirectory(fixture.root, () =>
    applyRecipeObject(recipe, { json: true, dryRun: true }),
  );
  assert.equal(result.installCommand, "pnpm add --save-dev -w knip");
});

test("at the root of a Vite+-managed pnpm workspace, the dry run and apply name vp add -D -w, and the install succeeds", async () => {
  await using workspace = await managedWorkspaceRoot();

  const human = await runCli(workspace, ["apply", "--dry-run"]);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /^ {2}Install command: vp add -D -w knip$/m);

  const dryRun = await runCli(workspace, ["apply", "--dry-run", "--json"]);
  assert.equal(dryRun.code, 0, dryRun.stderr);
  const planned = JSON.parse(dryRun.stdout);
  assert.equal(planned.installCommand, "vp add -D -w knip");
  assert.deepEqual(await readStubInvocations(workspace.vpLog), [], "the dry run ran vp");

  const applied = await runCli(workspace, ["apply", "--yes", "--json"]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.equal(applied.timedOut, false);
  assert.equal(JSON.parse(applied.stdout).installCommand, planned.installCommand);
  assert.deepEqual(await readStubInvocations(workspace.vpLog), [
    { argv: ["add", "-D", "-w", "knip"], cwd: workspace.project },
  ]);
  assert.deepEqual(await readStubInvocations(workspace.packageManagerLog), []);
});

test("at the root of a pnpm workspace Vite+ does not manage, the dry run and apply name pnpm add --save-dev -w, and the install succeeds", async () => {
  await using workspace = await unmanagedProject("pnpm-root");
  await writeFile(
    join(workspace.project, "pnpm-workspace.yaml"),
    "packages:\n  - apps/*\n  - packages/*\n",
  );

  const human = await runCli(workspace, ["apply", "--dry-run"]);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /^ {2}Install command: pnpm add --save-dev -w knip$/m);

  const dryRun = await runCli(workspace, ["apply", "--dry-run", "--json"]);
  assert.equal(dryRun.code, 0, dryRun.stderr);
  const planned = JSON.parse(dryRun.stdout);
  assert.equal(planned.installCommand, "pnpm add --save-dev -w knip");

  const applied = await runCli(workspace, ["apply", "--yes", "--json"]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).installCommand, planned.installCommand);
  assert.deepEqual(await readStubInvocations(workspace.packageManagerLog), [
    { argv: ["add", "--save-dev", "-w", "knip"], cwd: workspace.project },
  ]);
});

test("apply --dry-run names vp add -D, and how apply runs it, in a Vite+-managed project", async () => {
  await using workspace = await managedProject({ vitePlus: {} });
  const spawned = new RegExp(
    `^Vite\\+ runs this with the package manager the project pins; apply runs it as: \\S+ ${workspace.project}/node_modules/vite-plus/bin/vp add -D knip$`,
    "m",
  );
  // #617: the summary leaves out the arguments the Install command line above already names.
  const summarized = new RegExp(
    `^ {2}Vite\\+ runs this with the package manager the project pins; apply runs it with: \\S+ ${workspace.project}/node_modules/vite-plus/bin/vp$`,
    "m",
  );

  const human = await runCli(workspace, ["apply", "--dry-run"]);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /^ {2}Install command: vp add -D knip$/m);
  assert.match(human.stdout, summarized);

  const machine = await runCli(workspace, ["apply", "--dry-run", "--json"]);
  assert.equal(machine.code, 0, machine.stderr);
  const result = JSON.parse(machine.stdout);
  assert.equal(result.installCommand, "vp add -D knip");
  assert.equal(result.installNotes.length, 1);
  assert.match(result.installNotes[0], spawned);

  assert.deepEqual(await readStubInvocations(workspace.vpLog), [], "the dry run ran vp");
  assert.deepEqual(
    await readStubInvocations(workspace.packageManagerLog),
    [],
    "the dry run ran a package manager",
  );
});

test("apply --dry-run says an explicit package manager does not change the install command in a Vite+-managed project", async () => {
  await using workspace = await managedProject({ vitePlus: {} });

  const result = await runCli(workspace, ["apply", "--dry-run", "--package-manager", "npm"]);

  assert.equal(result.code, 0, result.stderr);
  assert.match(result.stdout, /^ {2}Install command: vp add -D knip$/m);
  assert.match(
    result.stdout,
    /^ {2}The package manager given to Calavera \(npm\) does not change this command: Vite\+ installs with the package manager the project pins\.$/m,
  );
});

test("apply --dry-run names the package manager's own command in a project Vite+ does not manage", async () => {
  await using workspace = await unmanagedProject("dry-run");

  const human = await runCli(workspace, ["apply", "--dry-run"]);
  assert.equal(human.code, 0, human.stderr);
  assert.match(human.stdout, /^ {2}Install command: pnpm add --save-dev knip$/m);

  const machine = await runCli(workspace, ["apply", "--dry-run", "--json"]);
  const result = JSON.parse(machine.stdout);
  assert.equal(result.installCommand, "pnpm add --save-dev knip");
  assert.deepEqual(result.installNotes, []);
});

test("apply runs the project's own vp add -D in a Vite+-managed project and no package manager from PATH", async () => {
  await using workspace = await managedProject({ vitePlus: {} });

  const result = await runCli(workspace, ["apply", "--yes"]);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.timedOut, false);
  assert.deepEqual(await readStubInvocations(workspace.vpLog), [
    { argv: ["add", "-D", "knip"], cwd: workspace.project },
  ]);
  assert.deepEqual(await readStubInvocations(workspace.packageManagerLog), []);
});

test("apply keeps the package manager's own command in a project Vite+ does not manage", async () => {
  await using workspace = await unmanagedProject("unmanaged");

  const result = await runCli(workspace, ["apply", "--yes"]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(await readStubInvocations(workspace.packageManagerLog), [
    { argv: ["add", "--save-dev", "knip"], cwd: workspace.project },
  ]);
});

test("in a workspace member without its own package.json under a Vite+ workspace, the dry run and apply name the same vp add -D", async () => {
  await using workspace = await memberWithoutManifest();

  // #430: without a manifest of its own, apply acts only on the person's choice.
  const dryRun = await runCli(workspace, [
    "apply",
    "--dry-run",
    "--json",
    "--yes",
    "--manifest-choice",
    "create-here",
  ]);
  assert.equal(dryRun.code, 0, dryRun.stderr);
  const planned = JSON.parse(dryRun.stdout);
  assert.equal(planned.vitePlus.status, "unknown");
  assert.equal(planned.installCommand, "vp add -D knip");
  assert.ok(
    planned.installNotes.includes(
      "This directory has no package.json; apply creates one with pnpm init.",
    ),
    JSON.stringify(planned.installNotes),
  );
  assert.equal(await exists(join(workspace.project, "package.json")), false);

  const applied = await runCli(workspace, [
    "apply",
    "--yes",
    "--json",
    "--manifest-choice",
    "create-here",
  ]);
  assert.equal(applied.code, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).installCommand, planned.installCommand);
  assert.deepEqual(await readStubInvocations(workspace.packageManagerLog), [
    { argv: ["init"], cwd: workspace.project },
  ]);
  assert.deepEqual(await readStubInvocations(workspace.vpLog), [
    { argv: ["add", "-D", "knip"], cwd: workspace.project },
  ]);
  // #622 and ADR-0013: the quality script follows the same decision as the
  // install, so the new member runs the Vite+ checks.
  assert.equal(
    JSON.parse(await readFile(join(workspace.project, "package.json"), "utf8")).scripts.quality,
    "vp check && vp test --passWithNoTests && pnpm knip",
  );
});

// #669: apply formats the files it writes with the project's own vp fmt, so without vite-plus
// neither the dry run nor an apply with --no-install can say what apply would write.
const formatterMissing =
  /uses Vite\+, but Calavera cannot find its vite-plus package, so it cannot format the files it writes the way vp check expects\. Run vp install, then run Calavera again\./;

test("a Vite+-managed project without vite-plus installed: the dry run and every apply stop before writing anything and say to install", async () => {
  await using workspace = await managedProject();

  const dryRun = await runCli(workspace, ["apply", "--dry-run"]);
  assert.equal(dryRun.code, 1);
  assert.match(dryRun.stderr, formatterMissing);

  const result = await runCli(workspace, ["apply", "--yes"]);
  assert.equal(result.code, 1);
  assert.equal(result.timedOut, false);
  assert.match(
    result.stderr,
    /but vite-plus is not installed: no node_modules\/vite-plus was found in \S+ or any ancestor directory\./,
  );
  assert.match(
    result.stderr,
    /Install the project's dependencies, then run apply again\. Calavera stopped before writing anything\./,
  );
  // --no-install would stop as well, so the message does not offer it.
  assert.doesNotMatch(result.stderr, /--no-install/);
  assert.doesNotMatch(result.stderr, /\bvp install\b/);
  assert.deepEqual(await readStubInvocations(workspace.packageManagerLog), []);

  const skipped = await runCli(workspace, ["apply", "--yes", "--no-install"]);
  assert.equal(skipped.code, 1);
  assert.match(skipped.stderr, formatterMissing);
  assert.equal(await exists(join(workspace.project, "knip.json")), false);
  assert.equal(await exists(join(workspace.project, ".calavera/state.json")), false);
});

const unusableVitePlus = [
  {
    name: "does not export ./package.json",
    manifest: json({ name: "vite-plus", bin: { vp: "./bin/vp" }, exports: { ".": "./index.js" } }),
    message:
      /but the installed vite-plus does not export \.\/package\.json, so its vp bin cannot be located\./,
  },
  {
    name: "has an unparseable manifest",
    manifest: "{ not json",
    message: /but vite-plus could not be resolved from \S+ \(/,
  },
  {
    name: "declares its bin as a string",
    manifest: json({ name: "vite-plus", bin: "./bin/vp" }),
    message: /node_modules\/vite-plus\/package\.json does not declare a vp bin in its bin field\./,
  },
  {
    name: "declares a vp bin outside the package",
    manifest: json({ name: "vite-plus", bin: { vp: "../../outside.js" } }),
    message:
      /node_modules\/vite-plus\/package\.json declares a vp bin outside the vite-plus package: \.\.\/\.\.\/outside\.js\./,
  },
  {
    name: "declares a vp bin that does not exist",
    manifest: json({
      name: "vite-plus",
      bin: { vp: "./bin/missing" },
      exports: { "./package.json": "./package.json" },
    }),
    message:
      /node_modules\/vite-plus\/package\.json declares the vp bin \.\/bin\/missing, but .*node_modules\/vite-plus\/bin\/missing does not exist, so the vite-plus installation is incomplete\./,
  },
];

for (const variant of unusableVitePlus) {
  test(`apply stops before writing anything when the project's vite-plus ${variant.name}`, async () => {
    await using workspace = await managedProject();
    await writeVitePlusStub(workspace.project, {
      logPath: workspace.vpLog,
      manifest: variant.manifest,
    });

    await inDirectory(workspace.project, () =>
      assert.rejects(applyRecipeObject(recipe, { json: true, assumeYes: true }), (error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, variant.message);
        assert.match(error.message, /Calavera stopped before writing anything\.$/);
        assert.ok(error.cause instanceof Error, "the cause was dropped");
        return true;
      }),
    );

    assert.equal(await exists(join(workspace.project, "knip.json")), false);
    assert.equal(await exists(join(workspace.project, ".calavera/state.json")), false);
    assert.deepEqual(await readStubInvocations(workspace.vpLog), []);
  });
}

// #1130: the vp bin check uses `isPathBelow` (#1302). A bin in a sibling folder whose name extends
// vite-plus is outside, even when the file exists, and the package folder itself is no bin.
for (const [bin, why] of [
  ["../vite-plus-evil/vp", "in a sibling folder whose name extends vite-plus"],
  [".", "the package folder itself"],
  ["../vite-plus-evil/vp/", "outside, written with a trailing separator"],
]) {
  test(`apply stops before writing anything when the vp bin is ${why}`, async () => {
    await using workspace = await managedProject();
    await writeVitePlusStub(workspace.project, {
      logPath: workspace.vpLog,
      manifest: json({ name: "vite-plus", bin: { vp: bin } }),
    });
    await mkdir(join(workspace.project, "node_modules/vite-plus-evil"), { recursive: true });
    await writeFile(join(workspace.project, "node_modules/vite-plus-evil/vp"), "");

    await inDirectory(workspace.project, () =>
      assert.rejects(applyRecipeObject(recipe, { json: true, assumeYes: true }), (error) => {
        assert.ok(error instanceof Error);
        assert.match(error.message, /declares a vp bin outside the vite-plus package/);
        return true;
      }),
    );
    assert.equal(await exists(join(workspace.project, "knip.json")), false);
    assert.deepEqual(await readStubInvocations(workspace.vpLog), []);
  });
}

// #1130: a bin whose folder name only starts with `..` is inside the package, under the precise
// rule the owner chose on #1026, so apply runs it.
test("apply runs a vp bin in a package folder whose name starts with ..", async () => {
  await using workspace = await managedProject({ vitePlus: {} });
  const packageDirectory = join(workspace.project, "node_modules/vite-plus");
  await rename(join(packageDirectory, "bin"), join(packageDirectory, "..bin"));
  await writeFile(
    join(packageDirectory, "package.json"),
    json({ name: "vite-plus", bin: { vp: "./..bin/vp" } }),
  );

  await inDirectory(workspace.project, () =>
    applyRecipeObject(recipe, { json: true, assumeYes: true }),
  );
  assert.deepEqual(await readStubInvocations(workspace.vpLog), [
    { argv: ["add", "-D", "knip"], cwd: workspace.project },
  ]);
});

test("a failed vp add -D stops the spinner, exits non-zero, and says what was written and how to finish", async () => {
  await using workspace = await managedProject({ vitePlus: { exitCode: 3 } });

  const result = await runCli(workspace, ["apply", "--yes"]);

  assert.equal(result.timedOut, false, "the CLI did not exit after the install failed");
  assert.equal(result.code, 1);
  assert.match(result.stdout, /Could not install development dependencies/);
  assert.match(result.stderr, /could not install the recipe's development dependencies/);
  assert.match(
    result.stderr,
    /^Already written: package\.json, \.editorconfig, knip\.json, \.calavera\/state\.json\.$/m,
  );
  assert.match(
    result.stderr,
    new RegExp(
      `^Install command: \\S+ ${workspace.project}/node_modules/vite-plus/bin/vp add -D knip$`,
      "m",
    ),
  );
  assert.match(result.stderr, /^It exited with code 3\.$/m);
  assert.match(result.stderr, /^Its last output:\nvp stub: ERR_STUB_INSTALL the install failed$/m);
  assert.match(
    result.stderr,
    new RegExp(`^To finish the install, run the install command in ${workspace.project}\\.$`, "m"),
  );
  // The cause adds execa's own summary of the command once, and not the output the
  // message already shows (#619).
  assert.match(
    result.stderr,
    /^Caused by: ExecaError: Command failed with exit code 3: .*vp add -D knip$/m,
  );
  assert.equal(result.stderr.split("ERR_STUB_INSTALL").length - 1, 1, result.stderr);
  assert.ok(await exists(join(workspace.project, ".calavera/state.json")));
});

test("a failed install keeps the underlying error as cause", async () => {
  await using workspace = await managedProject({ vitePlus: { exitCode: 3 } });

  await inDirectory(workspace.project, () =>
    assert.rejects(applyRecipeObject(recipe, { json: true, assumeYes: true }), (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /^Calavera applied the recipe's files, package\.json scripts/);
      assert.ok(error.cause instanceof Error, "the cause was dropped");
      assert.equal(/** @type {{ exitCode?: number }} */ (error.cause).exitCode, 3);
      return true;
    }),
  );
});

test("a failed package-manager install in a project Vite+ does not manage names that package manager's command", async () => {
  await using workspace = await unmanagedProject("unmanaged-failure");

  const result = await runCli(workspace, ["apply", "--yes"], { STUB_EXIT: "4" });

  assert.equal(result.timedOut, false, "the CLI did not exit after the install failed");
  assert.equal(result.code, 1);
  assert.match(result.stderr, /^Install command: pnpm add --save-dev knip$/m);
  assert.match(result.stderr, /^It exited with code 4\.$/m);
  assert.match(result.stderr, /ERR_STUB_COMMAND/);
});

test("a failed package.json creation stops the spinner and exits non-zero", async () => {
  await using workspace = await unmanagedProject("init-failure", { manifest: false });

  const result = await runCli(workspace, ["apply", "--yes"], { STUB_EXIT: "5" });

  assert.equal(result.timedOut, false, "the CLI did not exit after package.json creation failed");
  assert.equal(result.code, 1);
  assert.match(result.stdout, /Could not create package\.json/);
  assert.match(
    result.stderr,
    /Calavera could not create package\.json with pnpm init, so it stopped before applying the recipe\. It exited with code 5\./,
  );
  assert.equal(result.stderr.split("ERR_STUB_COMMAND").length - 1, 1, result.stderr);
  assert.match(
    result.stderr,
    /^Caused by: ExecaError: Command failed with exit code 5: pnpm init$/m,
  );
  assert.deepEqual(await readStubInvocations(workspace.packageManagerLog), [
    { argv: ["init"], cwd: workspace.project },
  ]);
});

/**
 * #1244: a project Vite+ does not manage, inside a folder whose package.json sets no
 * `packageManager`, so Corepack's auto-pin would write that field into the folder's package.json,
 * which is outside the project. Without `manifest`, the project has no package.json, so apply
 * creates one under `--manifest-choice create-here`. The package-manager stand-ins and their logs
 * sit beside the project, and the stand-ins record their environment in `envLog`.
 *
 * @param {string} label
 * @param {{ packageManager: "pnpm" | "yarn", manifest: boolean }} options
 */
async function projectBelowUnpinnedManifest(label, { packageManager, manifest }) {
  const parentManifest = json({ name: "workspace-root", private: true });
  const fixture = await createTemporaryFixture(`auto-pin-${label}`, {
    "package.json": parentManifest,
    ...(manifest ? { "project/package.json": json(plainViteManifest) } : {}),
    "project/calavera.config.json": json(
      buildRecipe("minimal", ["editorconfig", "knip"], packageManager, [], {}),
    ),
  });
  await mkdir(join(fixture.root, ".git"));
  await writePackageManagerStubs(join(fixture.root, "bin"));

  return {
    root: fixture.root,
    parentManifest,
    project: join(fixture.root, "project"),
    bin: join(fixture.root, "bin"),
    packageManagerLog: join(fixture.root, "package-manager.log"),
    envLog: join(fixture.root, "package-manager-env.log"),
    [Symbol.asyncDispose]: () => fixture[Symbol.asyncDispose](),
  };
}

// #1244: Corepack pins before the package manager runs, so the package.json creation and the
// development dependency install would each edit the parent's package.json, which no dry run
// names. Both receive COREPACK_ENABLE_AUTO_PIN=0, as vp create does (#1080), which replaces a
// user's own value in any letter case. Every other variable reaches them unchanged.
for (const corepackVersion of ["0.32.0", "0.36.0"]) {
  for (const packageManager of /** @type {const} */ (["pnpm", "yarn"])) {
    for (const { manifest, args, calls } of [
      {
        manifest: false,
        args: ["apply", "--yes", "--manifest-choice", "create-here"],
        calls: ["init", "install"],
      },
      { manifest: true, args: ["apply", "--yes"], calls: ["install"] },
    ]) {
      test(`apply runs ${packageManager} ${calls.join(" and ")} with Corepack's auto-pin off, so Corepack ${corepackVersion} leaves a parent package.json untouched`, async () => {
        await using workspace = await projectBelowUnpinnedManifest(
          `${packageManager}-${calls.join("-")}`,
          { packageManager, manifest },
        );
        const launch = {
          STUB_ENV_LOG: workspace.envLog,
          STUB_COREPACK_VERSION: corepackVersion,
          STUB_COREPACK_ROOT: workspace.root,
          COREPACK_ENABLE_AUTO_PIN: "1",
          // A user's own value in another letter case, as Windows reads it.
          corepack_enable_auto_pin: "1",
          CALAVERA_PASSTHROUGH: "kept",
        };

        const result = await runCli(workspace, args, launch);

        assert.equal(result.code, 0, result.stderr);
        assert.equal(
          await readFile(join(workspace.root, "package.json"), "utf8"),
          workspace.parentManifest,
        );
        const install = packageManager === "pnpm" ? ["add", "--save-dev"] : ["add", "--dev"];
        const invocations = await readStubInvocations(workspace.envLog);
        assert.deepEqual(
          invocations.map(({ argv }) => argv),
          calls.map((call) =>
            call === "init"
              ? ["init", ...(packageManager === "yarn" ? ["-y"] : [])]
              : [...install, "knip"],
          ),
        );
        /** @type {Record<string, string | undefined>} */
        const expected = {
          ...process.env,
          PATH: `${workspace.bin}${delimiter}${process.env.PATH ?? ""}`,
          STUB_LOG: workspace.packageManagerLog,
          ...launch,
        };
        for (const key of Object.keys(expected)) {
          if (key.toUpperCase() === "COREPACK_ENABLE_AUTO_PIN") delete expected[key];
        }
        expected.COREPACK_ENABLE_AUTO_PIN = "0";
        for (const { env } of invocations) assert.deepEqual(env, expected);
      });
    }
  }
}

test("formatCommand quotes every argument a POSIX shell would not read as one plain word, including a backslash", () => {
  assert.equal(
    formatCommand(["/usr/bin/node", ["/work/a\\b/vp", "add", "-D", "knip"]], "linux"),
    "/usr/bin/node '/work/a\\b/vp' add -D knip",
  );
  assert.equal(
    formatCommand(["/usr/bin/node", ["/my project/it's/vp", "add"]], "darwin"),
    "/usr/bin/node '/my project/it'\\''s/vp' add",
  );
  assert.equal(
    formatCommand(["pnpm", ["add", "--save-dev", "@scope/pkg"]], "linux"),
    "pnpm add --save-dev @scope/pkg",
  );
});

// Issue #1026: on POSIX shells formatCommand quotes through quoteShellToken, so it follows the
// #1037 rules: a leading `=` (zsh's EQUALS option), and `==` or `:=` (zsh's MAGIC_EQUAL_SUBST) are
// quoted, although they hold only plain-word characters. A `~` was quoted before #1026 as well; its
// case guards that behavior.
test("formatCommand quotes the tokens zsh and bash would expand, as quoteShellToken does", () => {
  for (const platform of ["linux", "darwin"]) {
    assert.equal(
      formatCommand(["npm", ["install", "=ls", "--with==x", "PATH=a:=b", "~/vp"]], platform),
      "npm install '=ls' '--with==x' 'PATH=a:=b' '~/vp'",
    );
  }
});

test("formatCommand on Windows keeps its own quoting, which leaves a leading `=` as is", () => {
  assert.equal(
    formatCommand(["npm", ["install", "=ls", "a b", 'say "hi"']], "win32"),
    'npm install =ls "a b" "say \\"hi\\""',
  );
});

test("formatCommand keeps a Windows path's backslashes and quotes it in double quotes when it has a space", () => {
  assert.equal(
    formatCommand(["C:\\Program Files\\nodejs\\node.exe", ["C:\\work\\vp", "add"]], "win32"),
    '"C:\\Program Files\\nodejs\\node.exe" C:\\work\\vp add',
  );
});

test("describeCommandFailure embeds at most the last ten output lines, each cut at 300 characters", () => {
  const lines = Array.from({ length: 12 }, (_, index) => `line ${index + 1}`);
  lines[11] = "x".repeat(1000);
  const description = describeCommandFailure({ exitCode: 1, stdout: lines.join("\n") });
  const [outcome, heading, ...output] = description.split("\n");

  assert.equal(outcome, "It exited with code 1.");
  assert.equal(heading, "Its last output:");
  assert.equal(output.length, 10);
  assert.equal(output[0], "line 3");
  assert.equal(output[9], `${"x".repeat(300)}… [line truncated]`);
});
