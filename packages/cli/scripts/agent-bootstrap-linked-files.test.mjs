// #1239 (owner decision of 2026-11-30): `agent-init`, `--init`, and `bootstrap` resolve each file
// they write. A symbolic link whose target is inside the project is followed, so the common pattern
// of linking AGENTS.md to another file in the repository keeps working. A link whose target is
// outside the project, or a dangling link whose target would be created outside it, stops the run
// before anything is written, a dry run as well, so the project and the link target stay
// byte-identical. Folder links are refused by #1231 and #1238
// (agent-bootstrap-linked-folders.test.mjs).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { hashAiInstall } from "../src/ai/artifacts.js";
import { agentBootstrap } from "../src/index.js";
import { snapshotDirectory } from "./project-snapshot.mjs";

const binPath = fileURLToPath(new URL("../src/index.js", import.meta.url));

// The three names the CLI runs the bootstrap under (`runAgentBootstrap` in src/index.js).
const ENTRY_POINTS = [["agent-init"], ["--init"], ["bootstrap"]];

// Every file the bootstrap writes, with the arguments under which a run writes it, so each case
// fails when its check is removed: the write would then follow the link out of the project. A file
// the run only reads is not refused; the tests after the loops cover those cases. AGENTS.md is
// written when it lacks the Calavera section, CALAVERA.md when it does not exist, and the manual
// MCP setup notes when no harness config is written. The last four are the project MCP configs that
// `projectMcpConfigPath` names for each harness (#1239, comment of 2026-11-28).
// `options` are the same arguments as `agentBootstrap` options, for the in-process runs.
const LINKED_FILES = [
  { file: "AGENTS.md", args: ["--mcp-harness", "skip"], options: { mcpHarness: "skip" } },
  { file: "CALAVERA.md", args: ["--mcp-harness", "skip"], options: { mcpHarness: "skip" } },
  {
    file: ".agents/calavera/mcp.md",
    args: ["--mcp-harness", "skip"],
    options: { mcpHarness: "skip" },
  },
  {
    file: ".calavera/state.json",
    args: ["--mcp-harness", "skip"],
    options: { mcpHarness: "skip" },
  },
  { file: ".coderabbit.yaml", args: ["--mcp-harness", "skip"], options: { mcpHarness: "skip" } },
  {
    file: ".mcp.json",
    args: ["--mcp-harness", "claude-code"],
    options: { mcpHarness: "claude-code" },
  },
  {
    file: ".codex/config.toml",
    args: ["--mcp-harness", "codex"],
    options: { mcpHarness: "codex" },
  },
  {
    file: ".cursor/mcp.json",
    args: ["--mcp-harness", "cursor"],
    options: { mcpHarness: "cursor" },
  },
  {
    file: "opencode.json",
    args: ["--mcp-harness", "opencode"],
    options: { mcpHarness: "opencode" },
  },
];

/**
 * The message that refuses a write through the file link `link`, which leads to `destination`
 * outside the project.
 *
 * @param {string} link Project path of the link.
 * @param {string} target The link's own target, resolved against the link's folder.
 * @param {{ destination?: string, exists: boolean }} options `destination` is where the chain of
 *   links ends, when it ends somewhere other than `target`.
 */
function refusal(link, target, { destination = target, exists }) {
  const where = destination === target ? target : `${target}, which leads to ${destination},`;
  const why = exists
    ? `is outside the project`
    : `does not exist and is outside the project, so writing ${link} would create it there`;
  return `Calavera does not write through the symbolic link ${link}, because its target ${where} ${why}. Replace ${link} with a real file, or point it at a file inside the project, then run the command again.`;
}

/**
 * Runs the real CLI in `cwd`.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runCli(cwd, args) {
  return new Promise((resolvePromise) => {
    execFile(process.execPath, [binPath, ...args], { cwd }, (error, stdout, stderr) => {
      resolvePromise({
        code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
        stdout,
        stderr,
      });
    });
  });
}

/**
 * Runs `callback` with a new project that has a `package.json`, and a separate folder outside the
 * project for a link to point to. The outside folder holds a file, so its snapshot is never empty.
 *
 * @param {(paths: { project: string, outside: string }) => Promise<void>} callback
 */
async function withProject(callback) {
  const project = await realpath(await mkdtemp(join(tmpdir(), "calavera-bootstrap-file-link-")));
  const outside = await realpath(await mkdtemp(join(tmpdir(), "calavera-bootstrap-outside-")));
  try {
    await writeFile(join(project, "package.json"), '{ "name": "linked-file-probe" }\n');
    await writeFile(join(outside, "kept.txt"), "kept\n");
    await callback({ project, outside });
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
}

/**
 * Creates the files of `setup` in `project`, and a link at the project path `file` that points to
 * `target`, with the folders it needs.
 *
 * @param {string} project
 * @param {string} file
 * @param {string} target
 * @param {Record<string, string>} [setup]
 */
async function linkFile(project, file, target, setup = {}) {
  for (const [path, contents] of Object.entries(setup)) {
    await writeFile(join(project, path), contents);
  }
  await mkdir(dirname(join(project, file)), { recursive: true });
  await symlink(target, join(project, file));
}

/**
 * Runs `run` in `project` with standard input reported as a terminal, so the bootstrap may prompt,
 * then restores the working folder and `process.stdin.isTTY`.
 *
 * @param {string} project
 * @param {() => Promise<void>} run
 */
async function inTerminal(project, run) {
  const previousCwd = process.cwd();
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  process.chdir(project);
  try {
    await run();
  } finally {
    process.chdir(previousCwd);
    if (original) Object.defineProperty(process.stdin, "isTTY", original);
    else delete process.stdin.isTTY;
  }
}

/**
 * Runs the CLI with `args` in `project` and asserts that it refused with `message` and left the
 * project and the outside folder byte-identical.
 *
 * @param {{ project: string, outside: string }} paths
 * @param {string[]} args
 * @param {string} message
 */
async function assertRefused({ project, outside }, args, message) {
  const projectBefore = await snapshotDirectory(project);
  const outsideBefore = await snapshotDirectory(outside);

  const result = await runCli(project, args);

  assert.notEqual(result.code, 0, result.stdout);
  assert.ok(result.stderr.includes(message), result.stderr);
  assert.deepEqual(await snapshotDirectory(project), projectBefore);
  assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
}

// A dangling link whose target would be created outside the project: the probe from the review of
// #1238, where `agent-init --mcp-harness codex` created the outside `config.toml`.
for (const { file, args: fileArgs, setup } of LINKED_FILES) {
  for (const entryPoint of ENTRY_POINTS) {
    for (const dryRun of [false, true]) {
      const args = [...entryPoint, ...(dryRun ? ["--dry-run"] : []), ...fileArgs];

      test(`${args.join(" ")} refuses a ${file} link to a missing file outside the project`, async () => {
        await withProject(async (paths) => {
          const target = join(paths.outside, basename(file));
          await linkFile(paths.project, file, target, setup);

          await assertRefused(paths, args, refusal(file, target, { exists: false }));
        });
      });
    }
  }
}

// The same refusal in-process, so mutation testing, which sees only code that runs in the test's
// own process, sees the bootstrap's checks too.
for (const { file, options, setup } of LINKED_FILES) {
  test(`agentBootstrap refuses a ${file} link to a missing file outside the project`, async () => {
    await withProject(async (paths) => {
      const target = join(paths.outside, basename(file));
      await linkFile(paths.project, file, target, setup);
      const projectBefore = await snapshotDirectory(paths.project);
      const outsideBefore = await snapshotDirectory(paths.outside);
      const previousCwd = process.cwd();
      process.chdir(paths.project);
      try {
        await assert.rejects(
          agentBootstrap(/** @type {Parameters<typeof agentBootstrap>[0]} */ (options)),
          { message: refusal(file, target, { exists: false }) },
        );
      } finally {
        process.chdir(previousCwd);
      }

      assert.deepEqual(await snapshotDirectory(paths.project), projectBefore);
      assert.deepEqual(await snapshotDirectory(paths.outside), outsideBefore);
    });
  });
}

// A link to an existing file outside the project, which a run would otherwise read and change. An
// existing CALAVERA.md that differs is kept as a local edit, so the run only reads it; the test
// after this loop covers it.
for (const { file, args: fileArgs, setup } of LINKED_FILES.filter(
  ({ file }) => file !== "CALAVERA.md",
)) {
  for (const dryRun of [false, true]) {
    const args = ["agent-init", ...(dryRun ? ["--dry-run"] : []), ...fileArgs];

    test(`${args.join(" ")} refuses a ${file} link to an existing file outside the project`, async () => {
      await withProject(async (paths) => {
        const target = join(paths.outside, basename(file));
        await writeFile(target, "# Outside the project\n");
        await linkFile(paths.project, file, target, setup);

        await assertRefused(paths, args, refusal(file, target, { exists: true }));
      });
    });
  }
}

// #1239: a file the run only reads is not refused, because nothing is written through its link. A
// monorepo package may link AGENTS.md to the repository's root guidance: once that file holds the
// Calavera section, the run only reads it.
test("agent-init follows an AGENTS.md link outside the project that it only reads", async () => {
  await withProject(async ({ project, outside }) => {
    await writeFile(
      join(outside, "AGENTS.md"),
      "# Root guidance\n\n<!-- calavera-agent-bootstrap:start -->\n\nWhen you work with Calavera, read this file: @CALAVERA.md\n\n<!-- calavera-agent-bootstrap:end -->\n",
    );
    await symlink(join(outside, "AGENTS.md"), join(project, "AGENTS.md"));
    const outsideBefore = await snapshotDirectory(outside);

    const result = await runCli(project, ["agent-init", "--mcp-harness", "skip"]);

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
    assert.ok(
      (await readFile(join(project, "CALAVERA.md"), "utf8")).includes("Calavera"),
      "the guidance is written in the project",
    );
  });
});

// A CALAVERA.md that differs from the guidance is kept as a local edit, so a link to one outside
// the project is only read.
test("agent-init follows a CALAVERA.md link outside the project that it keeps", async () => {
  await withProject(async ({ project, outside }) => {
    await writeFile(join(outside, "CALAVERA.md"), "# Edited guidance\n");
    await symlink(join(outside, "CALAVERA.md"), join(project, "CALAVERA.md"));
    const outsideBefore = await snapshotDirectory(outside);

    const result = await runCli(project, ["agent-init", "--mcp-harness", "skip"]);

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
  });
});

// ADR-0034: an earlier release's AGENTS.calavera.md is removed only when it is a file of the
// project's own, so a link stays even when the text it leads to is unedited.
test("agent-init keeps an AGENTS.calavera.md that is a link, with its target", async () => {
  await withProject(async ({ project, outside }) => {
    const first = await runCli(project, ["agent-init", "--mcp-harness", "skip"]);
    assert.equal(first.code, 0, first.stderr);
    const target = join(outside, "AGENTS.calavera.md");
    await writeFile(target, await readFile(join(project, "CALAVERA.md")));
    await symlink(target, join(project, "AGENTS.calavera.md"));
    const outsideBefore = await snapshotDirectory(outside);

    const result = await runCli(project, ["agent-init", "--mcp-harness", "skip"]);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(await readlink(join(project, "AGENTS.calavera.md")), target);
    assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
  });
});

// A .coderabbit.yaml that already holds every filter is not written, so a link to one outside the
// project is only read. The first run writes the file in the project; it is then moved outside.
test("agent-init follows a .coderabbit.yaml link outside the project that is up to date", async () => {
  await withProject(async ({ project, outside }) => {
    const first = await runCli(project, ["agent-init", "--mcp-harness", "skip"]);
    assert.equal(first.code, 0, first.stderr);
    await writeFile(
      join(outside, ".coderabbit.yaml"),
      await readFile(join(project, ".coderabbit.yaml")),
    );
    await rm(join(project, ".coderabbit.yaml"));
    await symlink(join(outside, ".coderabbit.yaml"), join(project, ".coderabbit.yaml"));
    const outsideBefore = await snapshotDirectory(outside);

    const result = await runCli(project, ["agent-init", "--mcp-harness", "skip"]);

    assert.equal(result.code, 0, result.stderr);
    assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
  });
});

// A chain is followed to its end: a link to a link inside the project that leaves it is refused,
// and the message names where the chain ends.
test("agent-init refuses an AGENTS.md link to an inside link that leads outside the project", async () => {
  await withProject(async (paths) => {
    const destination = join(paths.outside, "AGENTS.md");
    const target = join(paths.project, "guidance.md");
    await symlink(destination, target);
    await linkFile(paths.project, "AGENTS.md", "guidance.md");

    await assertRefused(
      paths,
      ["agent-init", "--mcp-harness", "skip"],
      refusal("AGENTS.md", target, { destination, exists: false }),
    );
  });
});

// The target is resolved through the real folders, not by its name: a target inside a folder that
// links out of the project is outside, although its path names a folder in the project.
test("agent-init refuses an AGENTS.md link into a project folder that links outside", async () => {
  await withProject(async (paths) => {
    await symlink(paths.outside, join(paths.project, "docs"));
    const target = join(paths.project, "docs", "AGENTS.md");
    await linkFile(paths.project, "AGENTS.md", "docs/AGENTS.md");

    await assertRefused(
      paths,
      ["agent-init", "--mcp-harness", "skip"],
      refusal("AGENTS.md", target, {
        destination: join(paths.outside, "AGENTS.md"),
        exists: false,
      }),
    );
  });
});

// A link that the write could not follow is refused as well, before the write would fail partway
// through the run, after the skill was copied: a loop, and a link to a file in a missing folder.
test("agent-init refuses an AGENTS.md link that loops", async () => {
  await withProject(async (paths) => {
    await linkFile(paths.project, "AGENTS.md", "AGENTS.md");

    await assertRefused(
      paths,
      ["agent-init", "--mcp-harness", "skip"],
      `Calavera does not write through the symbolic link AGENTS.md, because its target ${join(paths.project, "AGENTS.md")} does not lead to a file, or to a folder where Calavera could create one (ELOOP). Replace AGENTS.md with a real file, or point it at a file inside the project, then run the command again.`,
    );
  });
});

test("agent-init refuses an AGENTS.md link to a file in a missing folder", async () => {
  await withProject(async (paths) => {
    await linkFile(paths.project, "AGENTS.md", "docs/missing/AGENTS.md");

    await assertRefused(
      paths,
      ["agent-init", "--mcp-harness", "skip"],
      `Calavera does not write through the symbolic link AGENTS.md, because its target ${join(paths.project, "docs", "missing", "AGENTS.md")} does not lead to a file, or to a folder where Calavera could create one (ENOENT). Replace AGENTS.md with a real file, or point it at a file inside the project, then run the command again.`,
    );
  });
});

// A `..` in a target leaves the folder that the file system reached, not the folder that the
// target's text names: after the folder link `sub`, which leads out of the project, `sub/..` is
// outside too. Nothing writes into `sub`, so its own link is allowed. Collapsing `sub/..` as text
// would put these targets inside the project and write the outside files.
test("agent-init refuses a .calavera/state.json link whose `..` follows a folder link out of the project", async () => {
  await withProject(async (paths) => {
    await mkdir(join(paths.outside, "a", "b"), { recursive: true });
    await symlink(join(paths.outside, "a", "b"), join(paths.project, "sub"));
    await linkFile(paths.project, ".calavera/state.json", "../sub/../evil-state.json");

    await assertRefused(
      paths,
      ["agent-init", "--mcp-harness", "skip"],
      refusal(".calavera/state.json", `${paths.project}/.calavera/../sub/../evil-state.json`, {
        destination: join(paths.outside, "a", "evil-state.json"),
        exists: false,
      }),
    );
  });
});

test("agent-init refuses an AGENTS.md link whose `..` follows a folder link out of the project", async () => {
  await withProject(async (paths) => {
    await mkdir(join(paths.outside, "home", "x"), { recursive: true });
    await writeFile(join(paths.outside, "home", "victimrc"), "export KEPT=1\n");
    await symlink(join(paths.outside, "home", "x"), join(paths.project, "sub"));
    await linkFile(paths.project, "AGENTS.md", "sub/../victimrc");

    await assertRefused(
      paths,
      ["agent-init", "--mcp-harness", "skip"],
      refusal("AGENTS.md", `${paths.project}/sub/../victimrc`, {
        destination: join(paths.outside, "home", "victimrc"),
        exists: true,
      }),
    );
  });
});

// The same `sub/..` that stays inside the project is followed: the guidance is appended to the
// file the file system reaches, docs/AGENTS.md, and not reported as a loop through AGENTS.md.
test("agent-init follows an AGENTS.md link whose `..` follows a folder link inside the project", async () => {
  await withProject(async ({ project }) => {
    await mkdir(join(project, "docs", "deep"), { recursive: true });
    await writeFile(join(project, "docs", "AGENTS.md"), "# Project guidance\n");
    await symlink("docs/deep", join(project, "sub"));
    await symlink("sub/../AGENTS.md", join(project, "AGENTS.md"));

    const result = await runCli(project, ["agent-init", "--mcp-harness", "skip"]);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(await readlink(join(project, "AGENTS.md")), "sub/../AGENTS.md");
    const guidance = await readFile(join(project, "docs", "AGENTS.md"), "utf8");
    assert.ok(guidance.startsWith("# Project guidance\n"), guidance);
    assert.ok(guidance.includes("<!-- calavera-agent-bootstrap:start -->"), guidance);
  });
});

// A link to a folder inside the project is refused before anything is written, because the write
// to the folder would fail partway through the run, after AGENTS.md had been written.
for (const dryRun of [false, true]) {
  const args = ["agent-init", ...(dryRun ? ["--dry-run"] : []), "--mcp-harness", "skip"];

  test(`${args.join(" ")} refuses a .agents/calavera/mcp.md link to a folder inside the project`, async () => {
    await withProject(async (paths) => {
      await mkdir(join(paths.project, "docs"));
      await writeFile(join(paths.project, "docs", "notes.md"), "# Notes\n");
      await linkFile(paths.project, ".agents/calavera/mcp.md", "../../docs");

      await assertRefused(
        paths,
        args,
        `Calavera does not write through the symbolic link .agents/calavera/mcp.md, because its target ${paths.project}/.agents/calavera/../../docs, which leads to ${join(paths.project, "docs")}, is not a regular file. Replace .agents/calavera/mcp.md with a real file, or point it at a file inside the project, then run the command again.`,
      );
    });
  });
}

// The common pattern keeps working: AGENTS.md linked to CLAUDE.md is followed, so the guidance is
// appended to CLAUDE.md and the link stays a link.
for (const entryPoint of ENTRY_POINTS) {
  const args = [...entryPoint, "--mcp-harness", "skip"];

  test(`${args.join(" ")} follows an AGENTS.md link to CLAUDE.md inside the project`, async () => {
    await withProject(async ({ project }) => {
      await writeFile(join(project, "CLAUDE.md"), "# Project guidance\n");
      await symlink("CLAUDE.md", join(project, "AGENTS.md"));

      const result = await runCli(project, args);

      assert.equal(result.code, 0, result.stderr);
      assert.equal(await readlink(join(project, "AGENTS.md")), "CLAUDE.md");
      const guidance = await readFile(join(project, "CLAUDE.md"), "utf8");
      assert.ok(guidance.startsWith("# Project guidance\n"), guidance);
      assert.ok(guidance.includes("<!-- calavera-agent-bootstrap:start -->"), guidance);
    });
  });
}

// A dangling link whose target is inside the project is followed too, so the write creates the
// target where the link says.
test("agent-init --mcp-harness claude-code follows a .mcp.json link to a missing file inside the project", async () => {
  await withProject(async ({ project }) => {
    await mkdir(join(project, "config"));
    await symlink("config/mcp.json", join(project, ".mcp.json"));

    const result = await runCli(project, ["agent-init", "--mcp-harness", "claude-code"]);

    assert.equal(result.code, 0, result.stderr);
    assert.equal(await readlink(join(project, ".mcp.json")), "config/mcp.json");
    const config = JSON.parse(await readFile(join(project, "config", "mcp.json"), "utf8"));
    assert.ok(config.mcpServers.calavera, JSON.stringify(config));
  });
});

// The state file is always written, so its link is refused before any prompt, as the linked folders
// of #1231 are. In a terminal, the MCP prompt would otherwise be asked.
test("agent-init in a terminal refuses a .calavera/state.json link outside the project before it asks anything", async () => {
  await withProject(async (paths) => {
    await writeFile(join(paths.project, "AGENTS.md"), "# Existing project guidance\n");
    const target = join(paths.outside, "state.json");
    await linkFile(paths.project, ".calavera/state.json", target);
    const projectBefore = await snapshotDirectory(paths.project);
    const outsideBefore = await snapshotDirectory(paths.outside);
    /** @type {string[]} */
    const asked = [];
    const ask = (/** @type {string} */ prompt) => async () => {
      asked.push(prompt);
      throw new Error(`asked ${prompt} before the refusal`);
    };
    await inTerminal(paths.project, async () => {
      await assert.rejects(agentBootstrap({}, { ask: { mcpHarness: ask("mcpHarness") } }), {
        message: refusal(".calavera/state.json", target, { exists: false }),
      });
    });

    assert.deepEqual(asked, []);
    assert.deepEqual(await snapshotDirectory(paths.project), projectBefore);
    assert.deepEqual(await snapshotDirectory(paths.outside), outsideBefore);
  });
});

// A harness picked at the prompt is known only after the first check, so its MCP config is checked
// again before anything is written.
test("agent-init in a terminal refuses a .mcp.json link outside the project after claude-code is picked at the prompt", async () => {
  await withProject(async (paths) => {
    const target = join(paths.outside, "mcp.json");
    await linkFile(paths.project, ".mcp.json", target);
    const projectBefore = await snapshotDirectory(paths.project);
    const outsideBefore = await snapshotDirectory(paths.outside);
    await inTerminal(paths.project, async () => {
      await assert.rejects(
        agentBootstrap(
          {},
          {
            ask: { mcpHarness: async () => "claude-code" },
          },
        ),
        { message: refusal(".mcp.json", target, { exists: false }) },
      );
    });

    assert.deepEqual(await snapshotDirectory(paths.project), projectBefore);
    assert.deepEqual(await snapshotDirectory(paths.outside), outsideBefore);
  });
});

/**
 * The message that refuses a write through the file link `link`, whose chain leads to or through
 * `through`, a path that the run writes or replaces itself.
 *
 * @param {string} link
 * @param {string} through
 */
function throughRefusal(link, through) {
  return `Calavera does not write through the symbolic link ${link}, because it leads to or through ${through}, which this run writes or creates too, so the run's own writes could change where ${link} leads. Replace ${link} with a real file, or point it at a file that the run does not write, then run the command again.`;
}

/**
 * Runs `callback` with a folder that holds the project, `proj`, so a target can leave the project
 * by `..` into that folder, as in the reproductions from the review of #1432.
 *
 * @param {(paths: { base: string, project: string }) => Promise<void>} callback
 */
async function withNestedProject(callback) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "calavera-bootstrap-run-order-")));
  const project = join(base, "proj");
  try {
    await mkdir(project);
    await writeFile(join(project, "package.json"), '{ "name": "run-order-probe" }\n');
    await callback({ base, project });
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

/**
 * Runs the CLI with `args` in `project` and asserts that it stopped with `message` and left the
 * whole `base` folder, the project and what is beside it, byte-identical.
 *
 * @param {{ base: string, project: string }} paths
 * @param {string[]} args
 * @param {string} message
 */
async function assertRefusedInBase({ base, project }, args, message) {
  const before = await snapshotDirectory(base);

  const result = await runCli(project, args);

  assert.notEqual(result.code, 0, result.stdout);
  assert.ok(result.stderr.includes(message), result.stderr);
  assert.deepEqual(await snapshotDirectory(base), before);
}

// Review of #1432, first escape: the run writes .coderabbit.yaml before the guidance, so a dangling
// AGENTS.md link to it exists by the time the guidance is written, and the run would add to it
// rather than create it. Both guidance files the run writes are checked, and a link to a file that
// the run writes is refused, so both runs stop before anything is written.
for (const dryRun of [false, true]) {
  const args = ["agent-init", ...(dryRun ? ["--dry-run"] : []), "--mcp-harness", "skip"];

  test(`${args.join(" ")} refuses a CALAVERA.md link outside the project when AGENTS.md links to .coderabbit.yaml`, async () => {
    await withProject(async (paths) => {
      const target = join(paths.outside, "evil.md");
      await linkFile(paths.project, "AGENTS.md", ".coderabbit.yaml");
      await linkFile(paths.project, "CALAVERA.md", target);

      await assertRefused(paths, args, refusal("CALAVERA.md", target, { exists: false }));
    });
  });

  test(`${args.join(" ")} refuses an AGENTS.md link to .coderabbit.yaml, which the run writes first`, async () => {
    await withProject(async (paths) => {
      await linkFile(paths.project, "AGENTS.md", ".coderabbit.yaml");

      await assertRefused(paths, args, throughRefusal("AGENTS.md", ".coderabbit.yaml"));
    });
  });
}

/**
 * Installs the skill with a first run, lets `change` edit the installed skill, then records the
 * edited skill as the one Calavera wrote in a state file at `stateDestination`, and links
 * `.calavera/state.json` to it with `stateLink`. The next run reads the state through the link, so
 * it takes the edited skill for an earlier copy that it may replace, and plans to copy the skill
 * again, as in the reproduction from the review of #1432.
 *
 * @param {string} project
 * @param {() => Promise<void>} change
 * @param {string} stateDestination Absolute path where the link leads when the run starts.
 * @param {string} stateLink The target of the `.calavera/state.json` link.
 */
async function installEditedSkill(project, change, stateDestination, stateLink) {
  const first = await runCli(project, ["agent-init", "--mcp-harness", "skip"]);
  assert.equal(first.code, 0, first.stderr);
  await change();
  const statePath = join(project, ".calavera", "state.json");
  const state = JSON.parse(await readFile(statePath, "utf8"));
  const skill = join(project, ".agents", "skills", "calavera");
  for (const artifact of state.aiArtifacts) {
    if (artifact.path === ".agents/skills/calavera") {
      artifact.hash = await hashAiInstall("skill", skill, artifact.target);
    }
  }
  await writeFile(stateDestination, `${JSON.stringify(state, null, 2)}\n`);
  await rm(statePath);
  await symlink(stateLink, statePath);
}

// Review of #1432, second escape: the skill copy removes .agents/skills/calavera and copies it
// again, which turns the folder link `agents` inside it into a real folder. A chain through that
// link stayed inside the project when it was checked, in deep/victimrc, and led to the folder
// beside the project once the copy had run, so the state file overwrote an outside file. A link
// inside the skill folder is refused before anything is written.
for (const dryRun of [false, true]) {
  const args = ["agent-init", ...(dryRun ? ["--dry-run"] : []), "--mcp-harness", "skip"];

  test(`${args.join(" ")} refuses a link inside the skill folder that a state file link passes through`, async () => {
    await withNestedProject(async (paths) => {
      const { base, project } = paths;
      const deep = join(project, "deep", "1", "2", "3", "4", "5");
      const agents = join(project, ".agents", "skills", "calavera", "agents");
      await writeFile(join(base, "victimrc"), "export KEPT=1\n");
      await installEditedSkill(
        project,
        async () => {
          await mkdir(deep, { recursive: true });
          await writeFile(join(deep, "openai.yaml"), "edited: true\n");
          await rm(agents, { recursive: true });
          await symlink("../../../deep/1/2/3/4/5", agents);
        },
        join(project, "deep", "victimrc"),
        "../.agents/skills/calavera/agents/../../../../../victimrc",
      );

      await assertRefusedInBase(
        paths,
        args,
        "Calavera does not replace .agents/skills/calavera while it holds the symbolic link .agents/skills/calavera/agents, because the copy removes that link, so a path through it would lead somewhere else partway through the run. Remove .agents/skills/calavera/agents, then run the command again.",
      );
    });
  });

  // The same kind of chain through a real folder of an earlier skill copy is refused too, because
  // the copy replaces every folder below .agents/skills/calavera.
  test(`${args.join(" ")} refuses a state file link through the skill folder that the run replaces`, async () => {
    await withNestedProject(async (paths) => {
      const { project } = paths;
      await installEditedSkill(
        project,
        () =>
          writeFile(
            join(project, ".agents", "skills", "calavera", "agents", "openai.yaml"),
            "edited: true\n",
          ),
        join(project, "state.json"),
        "../.agents/skills/calavera/agents/../../../../state.json",
      );

      await assertRefusedInBase(
        paths,
        args,
        throughRefusal(".calavera/state.json", ".agents/skills/calavera"),
      );
    });
  });

  // A link to the skill folder, which the copy creates: it was missing when it was checked, so the
  // run failed with a bare EISDIR after it had written the skill, the guidance, and the notes.
  test(`${args.join(" ")} refuses a state file link to the skill folder that the copy creates`, async () => {
    await withNestedProject(async (paths) => {
      await mkdir(join(paths.project, ".agents", "skills"), { recursive: true });
      await linkFile(paths.project, ".calavera/state.json", "../.agents/skills/calavera");

      await assertRefusedInBase(paths, args, danglingStateRefusal("../.agents/skills/calavera"));
    });
  });

  // A guidance file that is a folder stops the run with a message that names the file, and keeps
  // the file system's error as the cause.
  test(`${args.join(" ")} names AGENTS.md when it links to the project folder`, async () => {
    await withProject(async (paths) => {
      await linkFile(paths.project, "AGENTS.md", ".");

      await assertRefused(paths, args, "Cannot read AGENTS.md (EISDIR).");
    });
  });
}

// Every write is checked again just before it happens, so a link that appears partway through the
// run cannot lead a write out of the project either. A stand-in for `opencode` on PATH, which the
// bootstrap runs after it has written the skill, .coderabbit.yaml, and AGENTS.md, and before it
// writes opencode.json, makes opencode.json a link to a file outside the project. The run stops at
// that write and says what it had already written.
test(
  "agent-init --mcp-harness opencode refuses a link that appears partway through the run",
  { skip: process.platform === "win32" && "the stand-in for opencode is a shell script" },
  async () => {
    await withProject(async (paths) => {
      const bin = join(paths.outside, "bin");
      const target = join(paths.outside, "opencode.json");
      await mkdir(bin);
      await writeFile(
        join(bin, "opencode"),
        `#!/bin/sh\nln -s "$PROBE_TARGET" "$PROBE_PROJECT/opencode.json"\necho 2.0.0\n`,
        { mode: 0o755 },
      );
      const outsideBefore = await snapshotDirectory(paths.outside);

      const result = await new Promise((resolvePromise) => {
        execFile(
          process.execPath,
          [binPath, "agent-init", "--mcp-harness", "opencode"],
          {
            cwd: paths.project,
            env: {
              ...process.env,
              CALAVERA_NO_OPENCODE_VERSION_CHECK: "",
              PATH: `${bin}:${process.env.PATH}`,
              PROBE_PROJECT: paths.project,
              PROBE_TARGET: target,
            },
          },
          (error, stdout, stderr) =>
            resolvePromise({ code: error ? (error.code ?? 1) : 0, stdout, stderr }),
        );
      });

      assert.notEqual(result.code, 0, result.stdout);
      assert.ok(
        result.stderr.includes(
          `${refusal("opencode.json", target, { exists: false })} Calavera stopped after it wrote .agents/skills/calavera, .coderabbit.yaml, CALAVERA.md, AGENTS.md, .calavera/state.json.`,
        ),
        result.stderr,
      );
      assert.deepEqual(await snapshotDirectory(paths.outside), outsideBefore);
    });
  },
);

// A guidance file that the run only reads decides what the run writes, so its link may lead
// outside the project, but not into the skill folder that the copy replaces: an AGENTS.md linked
// to a file of an earlier skill copy that holds the Calavera section is left alone when the run is
// planned, and the copy would remove that file, so the real run would write AGENTS.md instead.
for (const dryRun of [false, true]) {
  const args = ["agent-init", ...(dryRun ? ["--dry-run"] : []), "--mcp-harness", "skip"];

  test(`${args.join(" ")} refuses an AGENTS.md link into the skill folder that it only reads`, async () => {
    await withNestedProject(async (paths) => {
      const { project } = paths;
      const skill = join(project, ".agents", "skills", "calavera");
      await installEditedSkill(
        project,
        async () => {
          // The text the first run wrote: the section alone.
          await writeFile(join(skill, "notes.md"), await readFile(join(project, "AGENTS.md")));
          await rm(join(project, "AGENTS.md"));
          await symlink(".agents/skills/calavera/notes.md", join(project, "AGENTS.md"));
        },
        join(project, "state.json"),
        "../state.json",
      );

      await assertRefusedInBase(
        paths,
        args,
        throughRefusal("AGENTS.md", ".agents/skills/calavera"),
      );
    });
  });
}

/**
 * The refusal of a state link that leads to no file (ADR-0035, Decision 1). It comes before the checks
 * of what the run creates, so a link to a folder that the run would create stops there.
 *
 * @param {string} target
 */
function danglingStateRefusal(target) {
  return `Calavera does not write through the symbolic link .calavera/state.json, because it leads to ${target}, and no file is there (ENOENT). Put that file back, or delete the link, then run the command again.`;
}

// Adversarial review of the fix for #1432: a link to a folder that the run creates, such as
// .agents or .calavera, was missing when it was checked, so the real run wrote several files and
// then failed with a bare EISDIR or EEXIST. A folder where the run writes a file failed the same
// way. Each is refused before anything is written, in a dry run as well.
const CREATED_FOLDER_CASES = [
  {
    name: "an AGENTS.md link to .agents, which the skill copy creates",
    args: ["--mcp-harness", "skip"],
    setup: (/** @type {string} */ project) => symlink(".agents", join(project, "AGENTS.md")),
    message: throughRefusal("AGENTS.md", ".agents"),
  },
  {
    name: "a state file link to the folder of the MCP setup notes",
    args: ["--mcp-harness", "skip"],
    setup: async (/** @type {string} */ project) => {
      await mkdir(join(project, ".agents"));
      await mkdir(join(project, ".calavera"));
      await symlink("../.agents/calavera", join(project, ".calavera", "state.json"));
    },
    message: danglingStateRefusal("../.agents/calavera"),
  },
  {
    name: "a state file link to .codex, which the Codex config write creates",
    args: ["--mcp-harness", "codex"],
    setup: async (/** @type {string} */ project) => {
      await mkdir(join(project, ".calavera"));
      await symlink("../.codex", join(project, ".calavera", "state.json"));
    },
    message: danglingStateRefusal("../.codex"),
  },
  {
    name: "an AGENTS.md link to .calavera, where the state folder goes",
    args: ["--mcp-harness", "skip"],
    setup: (/** @type {string} */ project) => symlink(".calavera", join(project, "AGENTS.md")),
    message: throughRefusal("AGENTS.md", ".calavera"),
  },
  {
    name: "a folder at .agents/calavera/mcp.md",
    args: ["--mcp-harness", "skip"],
    setup: (/** @type {string} */ project) =>
      mkdir(join(project, ".agents", "calavera", "mcp.md"), { recursive: true }),
    message:
      "Calavera cannot write .agents/calavera/mcp.md, because it is not a regular file. Move it away, then run the command again.",
  },
];

for (const { name, args: caseArgs, setup, message } of CREATED_FOLDER_CASES) {
  for (const dryRun of [false, true]) {
    const args = ["agent-init", ...(dryRun ? ["--dry-run"] : []), ...caseArgs];

    test(`${args.join(" ")} refuses ${name} before it writes anything`, async () => {
      await withNestedProject(async (paths) => {
        await setup(paths.project);

        await assertRefusedInBase(paths, args, message);
      });
    });
  }
}
