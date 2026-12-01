// ADR-0025, Decision 9: an MCP configuration that pins the Calavera MCP server to an earlier
// release runs that release's apply_recipe, which replaces the scripts this release keeps as the
// person's. The dry run, the apply summary, and doctor warn once, naming the pinned version and the
// file that pins it. Each test runs the real CLI or the MCP tools.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import packageJson from "../package.json" with { type: "json" };
import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import {
  createCodexMcpTomlBlock,
  createCursorMcpJsonConfig,
  createMcpServersJsonConfig,
  createOpenCodeMcpJsonConfig,
} from "../src/utils/mcp-config.js";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const { version } = packageJson;
const recipe = buildRecipe("default", ["knip"], "npm");

/** @param {unknown} value */
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** @param {string} pinned */
const launch = (pinned) => ({
  command: "npx",
  args: ["--package", `create-project-calavera@${pinned}`, "create-project-calavera-mcp"],
});

/** Each harness file `--init` writes, holding an entry pinned to `pinned`. */
const harnessFiles = {
  ".mcp.json": (/** @type {string} */ pinned) => json(createMcpServersJsonConfig(launch(pinned))),
  ".cursor/mcp.json": (/** @type {string} */ pinned) =>
    json(createCursorMcpJsonConfig(launch(pinned))),
  "opencode.json": (/** @type {string} */ pinned) =>
    json(createOpenCodeMcpJsonConfig(launch(pinned))),
  ".codex/config.toml": (/** @type {string} */ pinned) => createCodexMcpTomlBlock(launch(pinned)),
};

/** @param {string} path @param {string} pinned */
const warning = (path, pinned) =>
  `${path} pins the Calavera MCP server to create-project-calavera@${pinned}, earlier than this release, ${version}. An agent that applies a recipe through that server runs ${pinned}, which replaces the package.json scripts this release keeps as your own and drops their record. Update the pinned version to ${version}; npm create project-calavera -- --init updates a pin Calavera wrote.`;

/**
 * Runs `callback` in a new project with the recipe and `files`.
 *
 * @param {Record<string, string>} files
 * @param {() => Promise<void>} callback
 */
async function inProject(files, callback) {
  await using fixture = await createTemporaryFixture("mcp-pin", {
    "package.json": json({ name: "mcp-pin", scripts: {} }),
    "calavera.config.json": json(recipe),
    ...files,
  });
  const originalDirectory = process.cwd();
  process.chdir(fixture.root);
  try {
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @param {string[]} args */
async function cli(args) {
  const { stdout } = await execFileAsync(process.execPath, [cliPath, ...args]);
  return stdout;
}

/** @param {{ kind: string }[]} findings */
const pinFindings = (findings) => findings.filter(({ kind }) => kind === "mcp-server-pin-earlier");

for (const [path, write] of Object.entries(harnessFiles)) {
  test(`the dry run, the apply summary, and doctor each warn once about ${path} pinned to an earlier release`, async () => {
    await inProject({ [path]: write("6.2.1") }, async () => {
      const expected = warning(path, "6.2.1");

      const dryRun = JSON.parse(await cli(["apply", "--dry-run", "--json"]));
      assert.deepEqual(
        pinFindings(dryRun.projectInspection.findings).map(({ severity, path: file, message }) => ({
          severity,
          path: file,
          message,
        })),
        [{ severity: "warning", path, message: expected }],
      );

      const count = (/** @type {string} */ output) =>
        output.split("\n").filter((line) => line.includes(expected)).length;
      assert.equal(count(await cli(["apply", "--dry-run"])), 1);
      assert.equal(count(await cli(["apply", "--no-install", "--yes"])), 1);

      // The warning line goes to stderr, as each warning doctor prints does.
      const doctor = await execFileAsync(process.execPath, [cliPath, "doctor"]).catch(
        (/** @type {{ stdout: string, stderr: string }} */ error) => error,
      );
      assert.equal(count(`${doctor.stdout}${doctor.stderr}`), 1, doctor.stdout);
      const doctorJSON = JSON.parse(
        (
          await execFileAsync(process.execPath, [cliPath, "doctor", "--json"]).catch(
            (/** @type {{ stdout: string }} */ error) => error,
          )
        ).stdout,
      );
      assert.deepEqual(
        doctorJSON.issues.filter(({ message }) => message === expected),
        [{ level: "warning", check: "project", message: expected }],
      );
    });
  });
}

test("opencode.json's earlier layout, with calavera directly under mcp, is read too", async () => {
  const earlierLayout = {
    $schema: "https://opencode.ai/config.json",
    mcp: {
      calavera: {
        type: "local",
        command: [
          "npx",
          "--package",
          "create-project-calavera@6.2.1",
          "create-project-calavera-mcp",
        ],
      },
    },
  };
  await inProject({ "opencode.json": json(earlierLayout) }, async () => {
    const inspection = await callMcpTool("inspect_project", { recipe });
    assert.deepEqual(
      pinFindings(inspection.findings).map(({ message }) => message),
      [warning("opencode.json", "6.2.1")],
    );
  });
});

test("dry_run_apply over MCP carries the warning", async () => {
  await inProject({ ".mcp.json": harnessFiles[".mcp.json"]("7.0.0") }, async () => {
    const response = await callMcpTool("dry_run_apply", { recipe });
    assert.deepEqual(
      pinFindings(response.result.projectInspection.findings).map(({ message }) => message),
      [warning(".mcp.json", "7.0.0")],
    );
  });
});

for (const [name, files] of /** @type {const} */ ([
  ["no MCP configuration", {}],
  ["a pin to this release", { ".mcp.json": harnessFiles[".mcp.json"](version) }],
  ["a pin to a later release", { ".mcp.json": harnessFiles[".mcp.json"]("99.0.0") }],
  ["a pin that is not a version", { ".mcp.json": harnessFiles[".mcp.json"]("latest") }],
  [
    "a configuration whose calavera entry is under another server name",
    {
      ".mcp.json": json({
        mcpServers: { other: launch("6.2.1") },
      }),
    },
  ],
  ["a configuration that does not parse", { ".codex/config.toml": "[mcp_servers.calavera\n" }],
])) {
  test(`nothing warns about ${name}`, async () => {
    await inProject(files, async () => {
      const dryRun = JSON.parse(await cli(["apply", "--dry-run", "--json"]));
      assert.deepEqual(pinFindings(dryRun.projectInspection.findings), []);
      const doctor = await execFileAsync(process.execPath, [cliPath, "doctor"]).catch(
        (/** @type {{ stdout: string, stderr: string }} */ error) => error,
      );
      assert.doesNotMatch(`${doctor.stdout}${doctor.stderr}`, /pins the Calavera MCP server/);
    });
  });
}
