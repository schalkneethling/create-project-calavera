// @ts-check
// Issue #1602, owner decision of 2026-12-26: `eject` never deletes the skills, subagents, and hooks a
// project uses, edited or not. The only skill it removes is Calavera's own. This test installs real
// artifacts in a workspace member and compares the whole workspace before and after `eject --yes`.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFile,
  mkdir,
  mkdtempDisposable,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { agentBootstrap } from "../src/index.js";
import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { snapshotDirectory, startManaged } from "./project-snapshot.mjs";

const cliPath = fileURLToPath(new URL("../bin/create-project-calavera.js", import.meta.url));

const GUARD = "skill-protected-branch-guard";
// Git runs hooks from the root of the repository, so the skill that wires one is installed there.
const ARTIFACTS = {
  ".": [GUARD],
  "packages/app": [
    "skill-project-goal",
    "agent-technical-devils-advocate",
    "hook-block-dangerous-commands",
  ],
};
/** Everything in a folder of the workspace that is Calavera's own. */
const FOOTPRINT = [
  ".calavera/",
  ".agents/calavera/",
  ".agents/skills/calavera/",
  ".coderabbit.yaml",
  "CALAVERA.md",
  "AGENTS.md",
  "calavera.config.json",
];

/**
 * Sets up the current folder with `--init` and installs `ids` there.
 *
 * @param {string[]} ids
 */
async function install(ids) {
  await agentBootstrap({ mcpHarness: "claude-code", packageManager: "npm" });
  const recipe = {
    ...buildRecipe("minimal", ["editorconfig"], "npm"),
    ai: ids.map((id) => (id === GUARD ? { id, inputs: { protectedBranch: "main" } } : { id })),
  };
  await writeFile("calavera.config.json", `${JSON.stringify(recipe)}\n`);
  const registry = () => /** @type {any} */ (stubRegistry(new Map(ids.map((id) => [id, "0.1.0"]))));
  await callMcpTool("dry_run_apply", { recipe }, registry());
  await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry());
}

test("eject --yes from a member keeps every installed skill, subagent, and hook, with its wiring, byte for byte", async () => {
  await using holder = await mkdtempDisposable(join(tmpdir(), "calavera-eject-artifacts-"));
  const root = await realpath(holder.path);
  const originalDirectory = process.cwd();
  assert.equal(spawnSync("git", ["init", "-q"], { cwd: root }).status, 0);
  await mkdir(join(root, "packages/app"), { recursive: true });
  await writeFile(join(root, "package.json"), '{ "name": "root", "workspaces": ["packages/*"] }\n');
  await writeFile(join(root, "packages/app/package.json"), '{ "name": "app" }\n');
  // The records and marker lines of the installs stay for `eject` only in a managed workspace.
  await startManaged(root);
  try {
    for (const [folder, ids] of Object.entries(ARTIFACTS)) {
      process.chdir(join(root, folder));
      await install(ids);
    }
    process.chdir(root);

    const all = Object.keys(await snapshotDirectory("."));
    /** @param {string} end */
    const installed = (end) => {
      const path = all.find((candidate) => candidate.endsWith(end));
      assert.ok(path, `apply installed ${end}`);
      return path;
    };
    installed(".agents/skills/protected-branch-guard/SKILL.md");
    installed(".claude/settings.json");
    // One skill, one subagent, and one hook are edited.
    for (const path of [
      installed(".agents/skills/project-goal/SKILL.md"),
      installed("technical-devils-advocate.md"),
      installed("claude-code/block-dangerous-commands.mjs"),
    ]) {
      await appendFile(path, "\n// my own line\n");
    }
    await writeFile("packages/app/.agents/skills/project-goal/notes.md", "my notes\n");

    const before = await snapshotDirectory(".");
    const GIT_HOOKS = Object.keys(before).filter((path) => /^\.vite-hooks\/[^/]+[^/]$/.test(path));
    assert.ok(GIT_HOOKS.length > 0, "apply wired the Git hooks");
    const hooks = await Promise.all(GIT_HOOKS.map((path) => readFile(path, "utf8")));
    for (const hook of hooks)
      assert.match(hook, /^# calavera:skill-protected-branch-guard:start$/m);

    const run = spawnSync(process.execPath, [cliPath, "eject", "--yes"], {
      cwd: join(root, "packages/app"),
      encoding: "utf8",
      timeout: 120_000,
    });
    assert.equal(run.status, 0, `${run.stdout}\n${run.stderr}`);

    const after = await snapshotDirectory(".");
    const inFolder = (/** @type {string} */ path) => path.replace(/^packages\/app\//, "");
    const removed = Object.keys(before).filter((path) => !(path in after));
    for (const path of removed) {
      assert.ok(
        [...FOOTPRINT, ".gitignore", ".mcp.json"].some((own) => inFolder(path).startsWith(own)),
        `${path} is not Calavera's own`,
      );
    }
    for (const folder of ["", "packages/app/"]) {
      assert.ok(removed.includes(`${folder}.agents/skills/calavera/SKILL.md`));
    }
    // Only Calavera's block, its MCP entry, and its marker lines go from a file that stays.
    for (const path of Object.keys(after).filter((name) => before[name] !== after[name])) {
      assert.ok([".gitignore", ".mcp.json", ...GIT_HOOKS].includes(inFolder(path)), path);
    }
    for (const [index, path] of GIT_HOOKS.entries()) {
      const lines = (hooks[index] ?? "").split("\n");
      const kept = lines.filter((line) => !line.startsWith("# calavera:"));
      assert.equal(await readFile(path, "utf8"), kept.join("\n"));
    }
  } finally {
    process.chdir(originalDirectory);
  }
});
