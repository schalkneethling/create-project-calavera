// Issue #1643, ADR-0036 Decision 7: the install command approves the install script of a package
// with --allow-build only where pnpm installs it, in a version that accepts the option, and only
// when the project has not decided about the package itself. The rules that say which package
// manager vp add runs are those of Vite+ 1.12.0.
import assert from "node:assert/strict";
import { join, relative } from "node:path";
import test from "node:test";

import {
  approvalRecordFile,
  planBuildApprovals,
  vitePlusPackageManager,
} from "../src/build-approval.js";
import { devDependencyInstallCommand } from "../src/index.js";
import { createTemporaryFixture, json } from "./vite-plus-fixtures.mjs";

const PACKAGE = "@ast-grep/cli";

/**
 * @param {Record<string, string>} files
 * @param {{ vitePlus?: boolean, packageManager?: string, pnpmVersion?: string, env?: Record<string, string>, in?: string }} [options]
 */
async function approvals(
  files,
  { vitePlus = true, packageManager = "npm", pnpmVersion, env = {}, in: folder = "." } = {},
) {
  await using fixture = await createTemporaryFixture("build-approval", files);
  const { packages } = await planBuildApprovals({
    packages: [PACKAGE],
    directory: join(fixture.root, folder),
    vitePlus,
    packageManager,
    pnpmVersion: async () => pnpmVersion,
    env,
  });
  return packages;
}

/** @param {object} fields */
const manifest = (fields = {}) => ({ "package.json": json({ name: "x", ...fields }) });

test("with Vite+, only pnpm gets the approval, whatever package manager Calavera resolved", async () => {
  for (const [name, version] of [
    ["npm", "11.21.3"],
    ["yarn", "4.19.0"],
    ["bun", "1.4.5"],
  ]) {
    const files = manifest({ packageManager: `${name}@${version}` });
    assert.deepEqual(await approvals(files, { packageManager: "pnpm" }), [], name);
  }
  const files = manifest({ packageManager: "pnpm@11.28.10+sha512.abc" });
  assert.deepEqual(await approvals(files, { packageManager: "npm" }), [PACKAGE]);
});

test("without Vite+, the package manager that installs and its own version decide", async () => {
  const run = (/** @type {string} */ packageManager, /** @type {string | undefined} */ version) =>
    approvals(manifest({ packageManager: "pnpm@9.0.0" }), {
      vitePlus: false,
      packageManager,
      pnpmVersion: version,
    });
  for (const other of ["npm", "yarn", "bun"]) assert.deepEqual(await run(other, "11.0.0"), []);
  assert.deepEqual(await run("pnpm", "9.15.9"), []);
  assert.deepEqual(await run("pnpm", "10.3.0"), []);
  assert.deepEqual(await run("pnpm", "10.4.0"), [PACKAGE]);
  assert.deepEqual(await run("pnpm", "12.0.0-rc.1"), [PACKAGE]);
  // pnpm did not say its version, so the command assumes a current one.
  assert.deepEqual(await run("pnpm", undefined), [PACKAGE]);
});

test("with Vite+, a pinned version or range that cannot be 10.4.0 or later gets no approval", async () => {
  /** @param {string} [version] */
  const range = (version) =>
    approvals(manifest({ devEngines: { packageManager: { name: "pnpm", version } } }));
  assert.deepEqual(await approvals(manifest({ packageManager: "pnpm@9.15.9" })), []);
  assert.deepEqual(await range("^9.0.0"), []);
  assert.deepEqual(await range("^10.0.0"), [PACKAGE]);
  assert.deepEqual(await range(), [PACKAGE]);
  // No version, so nothing says that it is too old.
  assert.deepEqual(await range("latest"), [PACKAGE]);
});

/** The two places pnpm 10 reads its build settings from, with the pnpm the project pins. */
const settingsIn = (
  /** @type {string} */ version,
  /** @type {Record<string, unknown>} */ settings,
) => ({
  manifest: { ...manifest({ packageManager: `pnpm@${version}`, pnpm: settings }) },
  workspace: {
    ...manifest({ packageManager: `pnpm@${version}` }),
    "pnpm-workspace.yaml": JSON.stringify(settings),
  },
});

test("a decision in allowBuilds stands, for the package or one version of it, and a text is no decision", async () => {
  for (const version of ["10.34.10", "11.28.10"]) {
    /** @param {Record<string, unknown>} allowBuilds */
    const decided = (allowBuilds) => approvals(settingsIn(version, { allowBuilds }).workspace);
    for (const decision of [true, false]) {
      assert.deepEqual(await decided({ [PACKAGE]: decision }), [], version);
      assert.deepEqual(await decided({ [`${PACKAGE}@0.51.4`]: decision }), [], version);
    }
    // The text pnpm 11 writes for a package it blocked, and packages with a similar name.
    assert.deepEqual(await decided({ [PACKAGE]: "set this to true or false" }), [PACKAGE]);
    assert.deepEqual(await decided({ esbuild: false, [`${PACKAGE}-extra`]: false }), [PACKAGE]);
  }
  assert.deepEqual(await approvals({ ...manifest(), "pnpm-workspace.yaml": ": not yaml: [" }), [
    PACKAGE,
  ]);
});

// Measured with pnpm 10.34.10 and 11.28.10: --allow-build with one of these settings makes pnpm 10
// stop, and pnpm 10 never needs the option. pnpm 11 ignores all of them, except
// dangerouslyAllowAllBuilds in pnpm-workspace.yaml, and stops without the option.
test("the build settings of pnpm 10 rule the option out for pnpm 10 only", async () => {
  for (const settings of [
    { neverBuiltDependencies: ["esbuild"] },
    { neverBuiltDependencies: [] },
    { ignoredBuiltDependencies: [PACKAGE] },
    { onlyBuiltDependencies: [PACKAGE] },
  ]) {
    for (const [place, files] of Object.entries(settingsIn("10.34.10", settings))) {
      assert.deepEqual(await approvals(files), [], `${place} ${json(settings)}`);
    }
    for (const [place, files] of Object.entries(settingsIn("11.28.10", settings))) {
      assert.deepEqual(await approvals(files), [PACKAGE], `${place} ${json(settings)}`);
    }
  }
  for (const settings of [
    { ignoredBuiltDependencies: ["esbuild"] },
    { onlyBuiltDependencies: ["esbuild"] },
    { dangerouslyAllowAllBuilds: false },
  ]) {
    for (const files of Object.values(settingsIn("10.34.10", settings))) {
      assert.deepEqual(await approvals(files), [PACKAGE], json(settings));
    }
  }
  const allowsAll = { dangerouslyAllowAllBuilds: true };
  for (const version of ["10.34.10", "11.28.10"]) {
    assert.deepEqual(await approvals(settingsIn(version, allowsAll).workspace), [], version);
  }
  assert.deepEqual(await approvals(settingsIn("11.28.10", allowsAll).manifest), [PACKAGE]);
});

test("without a known version, the settings count as pnpm 11 reads them", async () => {
  const files = {
    ...manifest({ pnpm: { neverBuiltDependencies: [] } }),
    "pnpm-workspace.yaml": "catalog: {}\n",
  };
  assert.deepEqual(await approvals(files), [PACKAGE]);
  assert.deepEqual(await approvals(files, { vitePlus: false, packageManager: "pnpm" }), [PACKAGE]);
  assert.deepEqual(
    await approvals(files, { vitePlus: false, packageManager: "pnpm", pnpmVersion: "10.34.10" }),
    [],
  );
});

test("pnpm records the approval in the workspace root, and pnpm 10 in a package.json with a pnpm field", async () => {
  /** @param {Record<string, string>} files @param {string} [folder] */
  const recordedIn = async (files, folder = ".") => {
    await using fixture = await createTemporaryFixture("approval-record", files);
    const { version } = await vitePlusPackageManager(join(fixture.root, folder), {});
    const { directory, file } = await approvalRecordFile(join(fixture.root, folder), version);
    return [relative(fixture.root, directory), file];
  };
  const yaml = "pnpm-workspace.yaml";
  assert.deepEqual(await recordedIn(manifest({ packageManager: "pnpm@10.34.10" })), ["", yaml]);
  assert.deepEqual(await recordedIn(settingsIn("10.34.10", { overrides: {} }).manifest), [
    "",
    "package.json",
  ]);
  assert.deepEqual(await recordedIn(settingsIn("11.28.10", { overrides: {} }).manifest), [
    "",
    yaml,
  ]);
  assert.deepEqual(
    await recordedIn(
      {
        ...manifest({ packageManager: "pnpm@11.28.10" }),
        [yaml]: "packages:\n  - apps/*\n",
        "apps/a/package.json": "{}",
      },
      "apps/a",
    ),
    ["", yaml],
  );
});

test("a workspace member follows the pin and the decision of its workspace root", async () => {
  const files = {
    ...manifest({ packageManager: "pnpm@11.28.10" }),
    "pnpm-workspace.yaml": `packages:\n  - packages/*\n  - "!packages/out"\nallowBuilds:\n  "${PACKAGE}": false\n`,
    "packages/in/package.json": "{}",
  };
  assert.deepEqual(await approvals(files, { in: "packages/in" }), []);
});

test("Vite+ finds the package manager in the environment, the manifest, and then the files", async () => {
  /** @type {[Record<string, string>, string, string?][]} */
  const cases = [
    [manifest(), "pnpm"],
    [
      manifest({ packageManager: "npm@11.0.0", devEngines: { packageManager: { name: "bun" } } }),
      "npm",
    ],
    [manifest({ devEngines: { packageManager: [{ name: "other" }, { name: "yarn" }] } }), "yarn"],
    [{ ...manifest(), "package-lock.json": "{}", "yarn.lock": "" }, "yarn"],
    [{ ...manifest(), "package-lock.json": "{}", "pnpm-lock.yaml": "" }, "pnpm"],
    [{ ...manifest(), "package-lock.json": "{}", "pnpm-workspace.yaml": "catalog: {}\n" }, "pnpm"],
    [{ ...manifest(), "bun.lock": "{}", "package-lock.json": "{}" }, "npm"],
    [{ ...manifest(), "bun.lock": "{}" }, "bun"],
    [{ ...manifest(), ".yarnrc.yml": "" }, "yarn"],
    [{ ...manifest(), "bun.lockb": "", ".pnpmfile.cjs": "" }, "bun"],
    [{ ...manifest(), ".pnpmfile.cjs": "", "bunfig.toml": "" }, "pnpm"],
    [{ ...manifest(), "pnpmfile.cjs": "", "bunfig.toml": "" }, "pnpm"],
    [{ ...manifest(), "bunfig.toml": "", "yarn.config.cjs": "" }, "bun"],
    [{ ...manifest(), "yarn.config.cjs": "" }, "yarn"],
    // A package manager that Vite+ does not know counts as none.
    [{ ...manifest({ packageManager: "cnpm@9.0.0" }), "bun.lock": "" }, "bun"],
    // A folder that is a workspace root itself, also when a root above lists it.
    ...[
      { "apps/a/pnpm-workspace.yaml": "" },
      { "apps/a/package.json": json({ workspaces: [] }) },
    ].map(
      (nested) =>
        /** @type {[Record<string, string>, string, string]} */ ([
          {
            ...manifest({ workspaces: ["apps/*"], packageManager: "npm@11.0.0" }),
            "apps/a/package.json": "{}",
            ...nested,
          },
          "pnpm",
          "apps/a",
        ]),
    ),
    [
      {
        ...manifest({ workspaces: ["apps/*"], packageManager: "npm@11.0.0" }),
        "apps/a/package.json": "{}",
      },
      "npm",
      "apps/a",
    ],
    [
      {
        ...manifest({ workspaces: { packages: ["./apps/*/"] }, packageManager: "bun@1.4.5" }),
        "apps/a/package.json": "{}",
      },
      "bun",
      "apps/a",
    ],
    // Not a member, so the root above it does not count.
    [
      {
        ...manifest({ workspaces: ["apps/*"], packageManager: "npm@11.0.0" }),
        "tools/a/package.json": "{}",
      },
      "pnpm",
      "tools/a",
    ],
    [
      {
        ...manifest({ workspaces: ["apps/*", "!apps/a"], packageManager: "npm@11.0.0" }),
        "apps/a/package.json": "{}",
      },
      "pnpm",
      "apps/a",
    ],
  ];
  for (const [files, expected, folder = "."] of cases) {
    await using fixture = await createTemporaryFixture("vp-package-manager", files);
    const { name } = await vitePlusPackageManager(join(fixture.root, folder), {});
    assert.equal(name, expected, json(files));
    const fromEnvironment = await vitePlusPackageManager(join(fixture.root, folder), {
      VP_PACKAGE_MANAGER: "yarn@4.19.0",
    });
    assert.deepEqual(fromEnvironment, { name: "yarn", version: "4.19.0" });
  }
});

test("the install command names each approval before the packages, for vp add and pnpm add", () => {
  const options = { pnpmWorkspaceRoot: true, allowBuilds: [PACKAGE] };
  assert.deepEqual(
    devDependencyInstallCommand(
      "npm",
      { status: "managed", corroborating: [] },
      [PACKAGE],
      options,
    ),
    ["vp", ["add", "-D", "-w", `--allow-build=${PACKAGE}`, PACKAGE]],
  );
  assert.deepEqual(
    devDependencyInstallCommand(
      "pnpm",
      { status: "unmanaged", corroborating: [] },
      [PACKAGE],
      options,
    ),
    ["pnpm", ["add", "--save-dev", "-w", `--allow-build=${PACKAGE}`, PACKAGE]],
  );
});
