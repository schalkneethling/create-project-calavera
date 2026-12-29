// Issue #1643, ADR-0036 Decision 7: the install command approves the install script of a package
// with --allow-build only where pnpm installs it, in a version that accepts the option, and only
// when the project has not decided about the package itself. The rules that say which package
// manager vp add runs are those of Vite+ 1.12.0.
import assert from "node:assert/strict";
import { join } from "node:path";
import test from "node:test";

import { buildApprovals, vitePlusPackageManager } from "../src/build-approval.js";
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
  return await buildApprovals({
    packages: [PACKAGE],
    directory: join(fixture.root, folder),
    vitePlus,
    packageManager,
    pnpmVersion: async () => pnpmVersion,
    env,
  });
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

test("a recorded decision about the package stands, and anything else is no decision", async () => {
  /** @param {string} workspace @param {object} [fields] */
  const decided = (workspace, fields) =>
    approvals({ ...manifest(fields), "pnpm-workspace.yaml": workspace });
  assert.deepEqual(await decided(`allowBuilds:\n  "${PACKAGE}": true\n`), []);
  assert.deepEqual(await decided(`allowBuilds:\n  "${PACKAGE}": false\n`), []);
  assert.deepEqual(await decided(`ignoredBuiltDependencies:\n  - "${PACKAGE}"\n`), []);
  assert.deepEqual(
    await decided("catalog: {}\n", { pnpm: { ignoredBuiltDependencies: [PACKAGE] } }),
    [],
  );
  // The text pnpm 11 writes for a package it blocked.
  assert.deepEqual(await decided(`allowBuilds:\n  "${PACKAGE}": set this to true or false\n`), [
    PACKAGE,
  ]);
  assert.deepEqual(await decided("allowBuilds:\n  esbuild: false\n"), [PACKAGE]);
  assert.deepEqual(await decided(": not yaml: ["), [PACKAGE]);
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
