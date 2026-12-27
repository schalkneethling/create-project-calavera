// #1258 (owner decision of 2026-11-30, extending #1193): `.calavera/state.json` is Calavera's own
// record, so `apply`, `update`, and `clean`, with and without `--dry-run`, refuse a `.calavera`
// folder that is a symbolic link before they write anything, whatever the recipe selects. The MCP
// tools `dry_run_apply` and `apply_recipe` run apply, so they refuse the same way. Every recipe
// here selects no AI items, the case that used to write the state file through the link.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import { textHash } from "../src/utils/hash.js";
import { snapshotDirectory } from "./project-snapshot.mjs";

const binPath = fileURLToPath(new URL("../src/index.js", import.meta.url));

const RECIPE = buildRecipe("minimal", [], "npm");

const REFUSAL =
  "Calavera does not write artifacts through the symbolic link .calavera. Replace .calavera with a real folder, then run the command again.";

// A managed file the recipe no longer selects, which clean deletes and drops from the state file
// when nothing stops it, so a clean that is not refused changes both the project and the link
// target.
const STALE_FILE = "stale-managed-file.txt";
const STALE_TEXT = "written by an earlier apply\n";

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
 * Runs `callback` with a new project whose recipe selects no AI items and whose `.calavera` is a
 * symbolic link to a separate folder outside the project. The outside folder holds a file, so a
 * write into it changes its snapshot.
 *
 * @param {{ withState: boolean }} setup With `withState`, the link target holds a state file that
 *   records `STALE_FILE` as managed, and the project holds that file.
 * @param {(paths: { project: string, outside: string }) => Promise<void>} callback
 */
async function withLinkedCalavera({ withState }, callback) {
  const project = await realpath(await mkdtemp(join(tmpdir(), "calavera-linked-state-")));
  const outside = await realpath(await mkdtemp(join(tmpdir(), "calavera-linked-state-outside-")));
  try {
    await writeFile(join(project, "package.json"), '{ "name": "linked-state-probe" }\n');
    await writeFile(join(project, "calavera.config.json"), `${JSON.stringify(RECIPE, null, 2)}\n`);
    await writeFile(join(outside, "kept.txt"), "kept\n");
    if (withState) {
      await writeFile(join(project, STALE_FILE), STALE_TEXT);
      await writeFile(
        join(outside, "state.json"),
        `${JSON.stringify(
          {
            version: 1,
            profile: "minimal",
            integrations: [],
            managedFiles: [{ path: STALE_FILE, hash: textHash(STALE_TEXT) }],
          },
          null,
          2,
        )}\n`,
      );
    }
    await symlink(outside, join(project, ".calavera"));
    await callback({ project, outside });
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
}

/**
 * Asserts that the CLI run `result` stopped with the refusal on standard error.
 *
 * @param {{ code: number, stdout: string, stderr: string }} result
 */
function assertRefused(result) {
  assert.notEqual(result.code, 0, `the command exited 0, so it did not refuse\n${result.stdout}`);
  assert.ok(result.stderr.includes(REFUSAL), result.stderr);
}

for (const command of ["apply", "update"]) {
  for (const dryRun of [false, true]) {
    const args = [command, ...(dryRun ? ["--dry-run"] : []), "--yes", "--no-install"];

    test(`${args.join(" ")} refuses a linked .calavera for a recipe without AI items and changes nothing`, async () => {
      await withLinkedCalavera({ withState: false }, async ({ project, outside }) => {
        const projectBefore = await snapshotDirectory(project);
        const outsideBefore = await snapshotDirectory(outside);

        assertRefused(await runCli(project, args));

        assert.deepEqual(await snapshotDirectory(project), projectBefore);
        assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
      });
    });
  }
}

for (const dryRun of [false, true]) {
  const args = ["clean", ...(dryRun ? ["--dry-run"] : []), "--yes"];

  test(`${args.join(" ")} refuses a linked .calavera for a recipe without AI items and changes nothing`, async () => {
    await withLinkedCalavera({ withState: true }, async ({ project, outside }) => {
      const projectBefore = await snapshotDirectory(project);
      const outsideBefore = await snapshotDirectory(outside);

      assertRefused(await runCli(project, args));

      assert.deepEqual(await snapshotDirectory(project), projectBefore);
      assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
    });
  });
}

// Clean refuses the link even when the link target holds no state file, because the check comes
// before clean reads the state through the link.
test("clean refuses a linked .calavera that holds no state file", async () => {
  await withLinkedCalavera({ withState: false }, async ({ project, outside }) => {
    const projectBefore = await snapshotDirectory(project);
    const outsideBefore = await snapshotDirectory(outside);

    assertRefused(await runCli(project, ["clean", "--yes"]));

    assert.deepEqual(await snapshotDirectory(project), projectBefore);
    assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
  });
});

// Only apply_recipe declares noInstall, and a tool refuses an input it does not declare.
for (const tool of ["dry_run_apply", "apply_recipe"]) {
  const input = tool === "apply_recipe" ? { recipe: RECIPE, noInstall: true } : { recipe: RECIPE };

  test(`MCP ${tool} refuses a linked .calavera for a recipe without AI items and changes nothing`, async () => {
    await withLinkedCalavera({ withState: false }, async ({ project, outside }) => {
      const projectBefore = await snapshotDirectory(project);
      const outsideBefore = await snapshotDirectory(outside);
      const originalDirectory = process.cwd();
      process.chdir(project);
      try {
        await assert.rejects(callMcpTool(tool, input), {
          message: REFUSAL,
        });
      } finally {
        process.chdir(originalDirectory);
      }

      assert.deepEqual(await snapshotDirectory(project), projectBefore);
      assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
    });
  });
}
