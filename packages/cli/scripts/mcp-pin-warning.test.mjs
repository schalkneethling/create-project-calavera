// ADR-0025, Decision 9: an MCP configuration that pins the Calavera MCP server to an earlier
// release runs that release's apply_recipe, which replaces the scripts this release keeps as the
// person's. The dry run, the apply summary, and doctor warn once, naming the pinned version and the
// file that pins it. Each test runs the real CLI or the MCP tools.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, chmod, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
import { startManaged } from "./project-snapshot.mjs";
import { createTemporaryFixture, plainViteManifest } from "./vite-plus-fixtures.mjs";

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

/** The harness `--mcp-harness` names for each file. */
const harnessOf = {
  ".mcp.json": "claude-code",
  ".cursor/mcp.json": "cursor",
  "opencode.json": "opencode",
  ".codex/config.toml": "codex",
};

/** Each harness file `--init` writes, holding an entry pinned to `pinned`. */
const harnessFiles = {
  ".mcp.json": (/** @type {string} */ pinned) => json(createMcpServersJsonConfig(launch(pinned))),
  ".cursor/mcp.json": (/** @type {string} */ pinned) =>
    json(createCursorMcpJsonConfig(launch(pinned))),
  "opencode.json": (/** @type {string} */ pinned) =>
    json(createOpenCodeMcpJsonConfig(launch(pinned))),
  ".codex/config.toml": (/** @type {string} */ pinned) => createCodexMcpTomlBlock(launch(pinned)),
};

/**
 * @param {keyof typeof harnessOf} path
 * @param {string} pinned
 * @param {boolean} [written] Whether Calavera wrote the entry, so --init updates it.
 */
const warning = (path, pinned, written = true) =>
  `${path} pins the Calavera MCP server to create-project-calavera@${pinned}, earlier than this release, ${version}. An agent that applies a recipe through that server runs ${pinned}, which can undo what this release does, such as keeping the package.json scripts you changed. ${
    written
      ? `To update the pin to ${version}, run: npm create project-calavera -- --init --mcp-harness ${harnessOf[path]} --config calavera.config.json`
      : `Change create-project-calavera@${pinned} in that entry to create-project-calavera@${version}.`
  }`;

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

/** @param {string} path */
async function exists(path) {
  return access(path).then(
    () => true,
    () => false,
  );
}

/** @param {string[]} args */
async function cli(args) {
  const { stdout } = await execFileAsync(process.execPath, [cliPath, ...args]);
  return stdout;
}

/** @param {{ kind: string }[]} findings */
const pinFindings = (findings) => findings.filter(({ kind }) => kind === "mcp-server-pin-earlier");

// The dry run, the apply summary, and doctor all print these findings, so each file needs only its
// finding here, and the test after this one follows one finding through the three outputs.
for (const [path, write] of Object.entries(harnessFiles)) {
  test(`${path} pinned to an earlier release is one warning finding with the --init remedy`, async () => {
    await inProject({ [path]: write("6.2.1") }, async () => {
      const inspection = await callMcpTool("inspect_project", { recipe });
      assert.deepEqual(
        pinFindings(inspection.findings).map(({ severity, path: file, message }) => ({
          severity,
          path: file,
          message,
        })),
        [{ severity: "warning", path, message: warning(path, "6.2.1") }],
      );
    });
  });
}

test("the dry run, the apply summary, and doctor each warn once about a pin to an earlier release", async () => {
  const path = ".mcp.json";
  await inProject({ [path]: harnessFiles[path]("6.2.1") }, async () => {
    await startManaged();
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

    // The warning line goes to stderr, as each warning doctor prints does, and doctor still
    // succeeds: a warning is not an error.
    const doctor = await execFileAsync(process.execPath, [cliPath, "doctor"]);
    assert.equal(count(`${doctor.stdout}${doctor.stderr}`), 1, doctor.stdout);
    const doctorJSON = JSON.parse(
      (await execFileAsync(process.execPath, [cliPath, "doctor", "--json"])).stdout,
    );
    assert.equal(doctorJSON.ok, true);
    assert.deepEqual(
      doctorJSON.issues.filter(({ message }) => message === expected),
      [{ level: "warning", check: "project", message: expected }],
    );
  });
});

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
    // Releases 2.2.0 to 6.2.1 wrote this layout with `enabled: true`, so an entry without it is
    // not one a release wrote, and the remedy names the pin to change.
    assert.deepEqual(
      pinFindings(inspection.findings).map(({ message }) => message),
      [warning("opencode.json", "6.2.1", false)],
    );
  });
});

test("opencode.json's earlier layout as 2.2.0 to 6.2.1 wrote it, with enabled, gets the --init remedy", async () => {
  // createEarlierOpenCodeMcpEntry: --init moves this entry to mcp.servers (ADR-0022, Decision 8).
  const written = {
    $schema: "https://opencode.ai/config.json",
    mcp: {
      calavera: {
        type: "local",
        command: ["npx", ...launch("6.2.1").args],
        enabled: true,
      },
    },
  };
  await inProject({ "opencode.json": json(written) }, async () => {
    const inspection = await callMcpTool("inspect_project", { recipe });
    assert.deepEqual(
      pinFindings(inspection.findings).map(({ message }) => message),
      [warning("opencode.json", "6.2.1")],
    );
  });
});

for (const [name, path, text] of /** @type {const} */ ([
  [
    "an entry the person edited",
    ".mcp.json",
    json({ mcpServers: { calavera: { ...launch("6.2.1"), env: { DEBUG: "1" } } } }),
  ],
  ["a pin to a version npm does not have", ".mcp.json", harnessFiles[".mcp.json"]("6.2.1-local.1")],
  [
    "an opencode.json with comments, which --init does not rewrite",
    "opencode.json",
    `// mine\n${harnessFiles["opencode.json"]("6.2.1")}`,
  ],
  [
    "a .mcp.json with a repeated key, which --init leaves unchanged",
    ".mcp.json",
    `{"mcpServers":{"calavera":{"command":"mine"},"calavera":${JSON.stringify(launch("6.2.1"))}}}\n`,
  ],
  [
    "a Codex table written in another layout, which --init does not rewrite",
    ".codex/config.toml",
    `mcp_servers.calavera.command = "npx"\nmcp_servers.calavera.args = ${JSON.stringify(launch("6.2.1").args).replaceAll(",", ", ")}\n`,
  ],
])) {
  test(`for ${name}, the warning names the pin to change instead of --init`, async () => {
    await inProject({ [path]: text }, async () => {
      const pinned = name.includes("npm does not have") ? "6.2.1-local.1" : "6.2.1";
      const inspection = await callMcpTool("inspect_project", { recipe });
      assert.deepEqual(
        pinFindings(inspection.findings).map(({ message }) => message),
        [warning(path, pinned, false)],
      );
    });
  });
}

test("only the launch command counts, so a pin elsewhere in the entry does not warn", async () => {
  const entry = { ...launch(version), env: { NOTE: "create-project-calavera@1.0.0" } };
  await inProject({ ".mcp.json": json({ mcpServers: { calavera: entry } }) }, async () => {
    const inspection = await callMcpTool("inspect_project", { recipe });
    assert.deepEqual(pinFindings(inspection.findings), []);
  });
});

test("a named pipe in place of .mcp.json is skipped without blocking", async () => {
  await inProject({}, async () => {
    await execFileAsync("mkfifo", [".mcp.json"]);
    const inspection = await callMcpTool("inspect_project", { recipe });
    assert.deepEqual(pinFindings(inspection.findings), []);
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
  [
    "a .mcp.json cut off partway, which --init cannot parse either",
    { ".mcp.json": harnessFiles[".mcp.json"]("6.2.1").slice(0, 80) },
  ],
  [
    "a .mcp.json with a comment, which --init reads as JSON and cannot parse",
    { ".mcp.json": `// mine\n${harnessFiles[".mcp.json"]("6.2.1")}` },
  ],
])) {
  test(`nothing warns about ${name}`, async () => {
    await inProject(files, async () => {
      const dryRun = JSON.parse(await cli(["apply", "--dry-run", "--json"]));
      assert.deepEqual(pinFindings(dryRun.projectInspection.findings), []);
      const doctor = await execFileAsync(process.execPath, [cliPath, "doctor"]);
      assert.doesNotMatch(`${doctor.stdout}${doctor.stderr}`, /pins the Calavera MCP server/);
    });
  });
}

/** Brackets nested `depth` deep, which a recursive parser or JSON.stringify cannot walk. */
const nested = (/** @type {number} */ depth) => `${"[".repeat(depth)}${"]".repeat(depth)}`;

// Review of PR #1446: no configuration file can stop a run, so a file nested too deep to evaluate
// is skipped like one that does not parse.
for (const [path, text] of Object.entries({
  ".mcp.json": `{"mcpServers":{"calavera":{"command":"npx","args":${JSON.stringify(launch("6.2.1").args)},"x":${nested(5000)}}}}\n`,
  ".cursor/mcp.json": `{"mcpServers":{"calavera":{"type":"stdio","command":"npx","args":${JSON.stringify(launch("6.2.1").args)},"x":${nested(5000)}}}}\n`,
  "opencode.json": `${nested(5000)}\n`,
  ".codex/config.toml": `[mcp_servers.calavera]\ncommand = "npx"\nargs = ${JSON.stringify(launch("6.2.1").args)}\nx = ${nested(5000)}\n`,
})) {
  test(`a ${path} nested 5,000 deep stops neither the dry run, apply, doctor, nor the MCP tools`, async () => {
    await inProject({ [path]: text }, async () => {
      JSON.parse(await cli(["apply", "--dry-run", "--json"]));
      await callMcpTool("inspect_project", { recipe });
      await callMcpTool("dry_run_apply", { recipe });
      await execFileAsync(process.execPath, [cliPath, "doctor", "--json"]);
      await cli(["apply", "--no-install", "--yes"]);
    });
  });
}

test("an opencode.json whose calavera entry is nested 5,000 deep is skipped too", async () => {
  const text = `{"mcp":{"servers":{"calavera":{"type":"local","command":${JSON.stringify(["npx", ...launch("6.2.1").args])},"x":${nested(5000)}}}}}\n`;
  await inProject({ "opencode.json": text }, async () => {
    const dryRun = JSON.parse(await cli(["apply", "--dry-run", "--json"]));
    assert.deepEqual(pinFindings(dryRun.projectInspection.findings), []);
  });
});

/**
 * Runs `callback` in `sub/`, a folder with the recipe and no package.json, below a plain Vite
 * project that holds `files`.
 *
 * @param {Record<string, string>} files
 * @param {(root: string) => Promise<void>} callback
 */
async function belowAnAncestor(files, callback) {
  await using fixture = await createTemporaryFixture("mcp-pin-ancestor", {
    "package.json": json(plainViteManifest),
    "sub/calavera.config.json": json(recipe),
    ...files,
  });
  await mkdir(`${fixture.root}/.git`);
  const originalDirectory = process.cwd();
  process.chdir(`${fixture.root}/sub`);
  try {
    await callback(fixture.root);
  } finally {
    process.chdir(originalDirectory);
  }
}

/**
 * Runs a printed `--init` command as printed, from the working directory, through this
 * repository's CLI instead of the published package.
 *
 * @param {string} command
 */
async function runPrinted(command) {
  assert.match(command, /npm create project-calavera -- --init /);
  return execFileAsync("sh", [
    "-c",
    command.replace("npm create project-calavera --", `"${process.execPath}" "${cliPath}"`),
  ]);
}

/** The remedy a pin warning prints, after its "run: ". @param {string} message */
const printedRemedy = (message) => message.slice(message.indexOf("run: ") + "run: ".length);

// An apply in a project that Calavera does not manage removes the registration, and a managed ancestor
// stops apply-at-ancestor, so nothing is left to warn about there (ADR-0035, Decision 4).
test("under apply-at-ancestor, neither the dry run nor the apply warns about a pin that the apply removes", async () => {
  await belowAnAncestor({ ".mcp.json": harnessFiles[".mcp.json"]("6.2.1") }, async (root) => {
    const choice = ["--json", "--manifest-choice", "apply-at-ancestor"];
    const planned = JSON.parse(await cli(["apply", "--dry-run", ...choice]));
    assert.deepEqual(pinFindings(planned.projectInspection.findings), []);
    assert.ok(
      planned.removals.some((/** @type {{ path: string }} */ { path }) => path === ".mcp.json"),
    );

    const applied = JSON.parse(await cli(["apply", "--no-install", "--yes", ...choice]));
    assert.deepEqual(pinFindings(applied.projectInspection.findings), []);
    assert.doesNotMatch(await readFile(`${root}/.mcp.json`, "utf8"), /create-project-calavera/);
    assert.equal(await exists(`${root}/.calavera/state.json`), false);
  });
});

/** Another folder of the ancestor's workspace, which makes Calavera manage the ancestor too. */
const managedMember = {
  "package.json": json({ ...plainViteManifest, workspaces: ["packages/*"] }),
  "packages/a/package.json": json({ name: "a" }),
  "packages/a/.calavera/state.json": json({ version: 1, managed: true }),
};

// Review of PR #1446: under apply-at-ancestor the file that pins lies in the ancestor. Before the
// apply, --init there would make the ancestor a managed project, where apply-at-ancestor stops, so
// the dry run names the edit by hand. After a completed apply, the --init remedy runs as printed.
test("under apply-at-ancestor in a managed workspace, the dry run names the pin to change by hand, and apply-at-ancestor still runs", async () => {
  await belowAnAncestor(
    { ...managedMember, ".mcp.json": harnessFiles[".mcp.json"]("6.2.1") },
    async (root) => {
      const result = JSON.parse(
        await cli(["apply", "--dry-run", "--json", "--manifest-choice", "apply-at-ancestor"]),
      );
      const [finding] = pinFindings(result.projectInspection.findings);
      assert.ok(
        finding?.message.startsWith("../.mcp.json pins the Calavera MCP server"),
        finding?.message,
      );
      assert.ok(
        finding.message.endsWith(
          `Change create-project-calavera@6.2.1 in that entry to create-project-calavera@${version}.`,
        ),
        finding.message,
      );
      await cli(["apply", "--no-install", "--yes", "--manifest-choice", "apply-at-ancestor"]);
      assert.equal(await exists(`${root}/.calavera/state.json`), true);
    },
  );
});

test("under apply-at-ancestor in a managed workspace, the completed apply's --init remedy runs as printed and updates the ancestor's pin", async () => {
  await belowAnAncestor(
    { ...managedMember, ".mcp.json": harnessFiles[".mcp.json"]("6.2.1") },
    async (root) => {
      const result = JSON.parse(
        await cli([
          "apply",
          "--no-install",
          "--yes",
          "--json",
          "--manifest-choice",
          "apply-at-ancestor",
        ]),
      );
      const [finding] = pinFindings(result.projectInspection.findings);
      const command = printedRemedy(finding.message);
      assert.equal(
        command,
        "cd .. && npm create project-calavera -- --init --mcp-harness claude-code --config sub/calavera.config.json",
      );

      await runPrinted(command);
      assert.match(
        await readFile(`${root}/.mcp.json`, "utf8"),
        new RegExp(`create-project-calavera@${version.replaceAll(".", "\\.")}"`),
      );
    },
  );
});

// Merge-gate review of PR #1446: the remedy passes --config, so --init follows the recipe for the
// base skill (ADR-0026, Decision 1) and installs no skill the recipe does not select.
test("the --init remedy runs as printed and installs no skill the recipe does not select", async () => {
  await inProject({ ".mcp.json": harnessFiles[".mcp.json"]("6.2.1") }, async () => {
    await startManaged();
    const result = JSON.parse(await cli(["apply", "--dry-run", "--json"]));
    const [finding] = pinFindings(result.projectInspection.findings);
    await runPrinted(printedRemedy(finding.message));
    assert.match(
      await readFile(".mcp.json", "utf8"),
      new RegExp(`create-project-calavera@${version.replaceAll(".", "\\.")}"`),
    );
    assert.equal(await exists(".agents/skills/calavera"), false);
  });
});

// Review of PR #1446: the reader does not follow a link out of the project, so neither a file there
// nor a device is read, and --init, which refuses such a link, is not offered.
for (const [name, setup] of /** @type {const} */ ([
  [
    "a .mcp.json linked to a file outside the project",
    async (/** @type {string} */ outside) => {
      await writeFile(join(outside, "mcp.json"), harnessFiles[".mcp.json"]("6.2.1"));
      await symlink(join(outside, "mcp.json"), ".mcp.json");
    },
  ],
  [
    "a .cursor folder linked to a folder outside the project",
    async (/** @type {string} */ outside) => {
      await writeFile(join(outside, "mcp.json"), harnessFiles[".cursor/mcp.json"]("6.2.1"));
      await symlink(outside, ".cursor");
    },
  ],
  ["a .mcp.json linked to a device", async () => symlink("/dev/zero", ".mcp.json")],
])) {
  test(`nothing is read through ${name}`, async () => {
    await using outside = await createTemporaryFixture("mcp-pin-outside", {});
    await inProject({}, async () => {
      await setup(outside.root);
      const dryRun = JSON.parse(await cli(["apply", "--dry-run", "--json"]));
      assert.deepEqual(pinFindings(dryRun.projectInspection.findings), []);
      assert.deepEqual(unreadableFindings(dryRun.projectInspection.findings), []);
    });
  });
}

test("a .mcp.json linked to a file inside the project is read", async () => {
  await inProject({ "config/mcp.json": harnessFiles[".mcp.json"]("6.2.1") }, async () => {
    await symlink("config/mcp.json", ".mcp.json");
    const inspection = await callMcpTool("inspect_project", { recipe });
    assert.deepEqual(
      pinFindings(inspection.findings).map(({ message }) => message),
      [warning(".mcp.json", "6.2.1")],
    );
  });
});

/** @param {{ kind: string }[]} findings */
const unreadableFindings = (findings) =>
  findings.filter(({ kind }) => kind === "mcp-server-config-unreadable");

// Review of PR #1446: a configuration file that cannot be read is named once, without its text.
test("a configuration file that cannot be read is named once, in the dry run, the apply summary, and doctor", async () => {
  if (process.getuid?.() === 0) return;
  await inProject({ ".mcp.json": harnessFiles[".mcp.json"]("6.2.1") }, async () => {
    await startManaged();
    await chmod(".mcp.json", 0);
    const expected =
      "Calavera could not read .mcp.json (EACCES), so it cannot tell whether that file pins the Calavera MCP server to a release earlier than this one.";

    const dryRun = JSON.parse(await cli(["apply", "--dry-run", "--json"]));
    assert.deepEqual(
      unreadableFindings(dryRun.projectInspection.findings).map(({ severity, message }) => ({
        severity,
        message,
      })),
      [{ severity: "warning", message: expected }],
    );
    const count = (/** @type {string} */ output) =>
      output.split("\n").filter((line) => line.includes(expected)).length;
    assert.equal(count(await cli(["apply", "--dry-run"])), 1);
    assert.equal(count(await cli(["apply", "--no-install", "--yes"])), 1);
    const doctor = await execFileAsync(process.execPath, [cliPath, "doctor"]);
    assert.equal(count(`${doctor.stdout}${doctor.stderr}`), 1);
  });
});

// Review of PR #1446: the 1 MiB cap holds while reading, not only when the file is opened.
test("a .mcp.json over 1 MiB is not read, even with a pin at its start", async () => {
  const large = `${harnessFiles[".mcp.json"]("6.2.1").trimEnd()}${" ".repeat(1024 * 1024)}\n`;
  await inProject({ ".mcp.json": large }, async () => {
    const inspection = await callMcpTool("inspect_project", { recipe });
    assert.deepEqual(pinFindings(inspection.findings), []);
    assert.deepEqual(
      unreadableFindings(inspection.findings).map(({ message }) => message),
      [
        "Calavera could not read .mcp.json (larger than 1 MiB), so it cannot tell whether that file pins the Calavera MCP server to a release earlier than this one.",
      ],
    );
  });
});

// CodeRabbit review of PR #1446: --init cannot update the pin in these cases, so the warning names
// the edit by hand instead of a command that stops.
test("without a usable recipe file, the warning names the pin to change by hand, because --init --config would stop", async () => {
  await inProject({ ".mcp.json": harnessFiles[".mcp.json"]("6.2.1") }, async () => {
    // Missing, not JSON, and JSON that is not a recipe.
    for (const contents of [undefined, "{ not json", json({ hello: 1 })]) {
      await rm("calavera.config.json", { force: true });
      if (contents !== undefined) await writeFile("calavera.config.json", contents);
      const inspection = await callMcpTool("inspect_project", { recipe });
      assert.deepEqual(
        pinFindings(inspection.findings).map(({ message }) => message),
        [warning(".mcp.json", "6.2.1", false)],
        String(contents),
      );
    }
  });
});

test("a .codex/config.toml whose multi-line string holds the table text gets the edit by hand, because --init would refuse it", async () => {
  const table = harnessFiles[".codex/config.toml"]("6.2.1");
  await inProject({ ".codex/config.toml": `note = '''\n${table}'''\n\n${table}` }, async () => {
    const inspection = await callMcpTool("inspect_project", { recipe });
    assert.deepEqual(
      pinFindings(inspection.findings).map(({ message }) => message),
      [warning(".codex/config.toml", "6.2.1", false)],
    );
    const before = await readFile(".codex/config.toml", "utf8");
    const init = await execFileAsync(process.execPath, [
      cliPath,
      "--init",
      "--mcp-harness",
      "codex",
      "--config",
      "calavera.config.json",
    ]).then(
      ({ stdout, stderr }) => `${stdout}${stderr}`,
      (/** @type {{ stdout: string, stderr: string }} */ error) => `${error.stdout}${error.stderr}`,
    );
    assert.equal(await readFile(".codex/config.toml", "utf8"), before, init);
  });
});

test("a harness folder that is a symbolic link inside the project gets the edit by hand, because --init does not write through it", async () => {
  await inProject(
    { "config-cursor/mcp.json": harnessFiles[".cursor/mcp.json"]("6.2.1") },
    async () => {
      await symlink("config-cursor", ".cursor");
      const inspection = await callMcpTool("inspect_project", { recipe });
      assert.deepEqual(
        pinFindings(inspection.findings).map(({ message }) => message),
        [warning(".cursor/mcp.json", "6.2.1", false)],
      );
      await assert.rejects(
        execFileAsync(process.execPath, [
          cliPath,
          "--init",
          "--mcp-harness",
          "cursor",
          "--config",
          "calavera.config.json",
        ]),
      );
    },
  );
});

// Review of PR #1446: --init refuses a link on the path of any folder it writes into, not only the
// folder of the MCP configuration, so a linked .agents gets the edit by hand too.
test("a linked .agents folder gets the edit by hand, because --init does not write through it", async () => {
  await inProject(
    { ".mcp.json": harnessFiles[".mcp.json"]("6.2.1"), "real-agents/.keep": "" },
    async () => {
      await symlink("real-agents", ".agents");
      const inspection = await callMcpTool("inspect_project", { recipe });
      assert.deepEqual(
        pinFindings(inspection.findings).map(({ message }) => message),
        [warning(".mcp.json", "6.2.1", false)],
      );
      await assert.rejects(
        execFileAsync(process.execPath, [
          cliPath,
          "--init",
          "--mcp-harness",
          "claude-code",
          "--config",
          "calavera.config.json",
        ]),
        /symbolic link \.agents/,
      );
    },
  );
});

test("a harness folder whose name differs only in capitals is not taken for a link", async (t) => {
  await inProject({ ".Cursor/mcp.json": harnessFiles[".cursor/mcp.json"]("6.2.1") }, async () => {
    // Only a file system that ignores capitals, such as the macOS default, finds .cursor here.
    if (!(await exists(".cursor/mcp.json"))) {
      t.skip("this file system tells capitals apart");
      return;
    }
    const inspection = await callMcpTool("inspect_project", { recipe });
    assert.deepEqual(
      pinFindings(inspection.findings).map(({ message }) => message),
      [warning(".cursor/mcp.json", "6.2.1")],
    );
  });
});

test("dry_run_apply without a recipe file offers --init, because the apply it approves writes the recipe", async () => {
  await inProject({ ".mcp.json": harnessFiles[".mcp.json"]("6.2.1") }, async () => {
    await startManaged();
    await rm("calavera.config.json");
    const response = await callMcpTool("dry_run_apply", { recipe });
    assert.deepEqual(
      pinFindings(response.result.projectInspection.findings).map(({ message }) => message),
      [warning(".mcp.json", "6.2.1")],
    );
  });
});
