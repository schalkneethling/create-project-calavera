// @ts-check
// Issue #1601, ADR-0032: `eject` in an earlier release left a block named `ejected` in
// `.gitignore`. Calavera no longer reads, changes, or reports it, whatever state the person left it
// in, so it is text like any other line of theirs.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposable, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { callMcpTool } from "../src/mcp.js";
import { startManaged } from "./project-snapshot.mjs";

const cliPath = fileURLToPath(new URL("../bin/create-project-calavera.js", import.meta.url));

// The checkout's own path can hold the word this file looks for, as a worktree's name does.
const checkout = fileURLToPath(new URL("../../../", import.meta.url));

const START = "# calavera:ejected:start";
const LINE = "# create-project-calavera eject removed Calavera's records from this project.";
const END = "# calavera:ejected:end";

const BLOCKS = {
  complete: `${START}\n${LINE}\n${END}\n`,
  edited: `${START}\n${LINE}\ndist/\n${END}\n`,
  broken: `${START}\n${LINE}\n`,
};

/** @param {string} gitignore @param {() => Promise<void>} callback */
async function inProject(gitignore, callback) {
  await using holder = await mkdtempDisposable(join(tmpdir(), "calavera-earlier-block-"));
  const originalDirectory = process.cwd();
  process.chdir(await realpath(holder.path));
  try {
    await writeFile("package.json", '{ "name": "plain", "packageManager": "npm@11.0.0" }\n');
    await writeFile(".gitignore", gitignore);
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/**
 * Runs the CLI, checks its exit status and that no output names the block, and returns the output.
 *
 * @param {string[]} args @param {number} [status]
 */
function run(args, status = 0) {
  const result = spawnSync(process.execPath, [cliPath, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 120_000,
  });
  const output = `${args.join(" ")}:\n${result.stdout}\n${result.stderr}`.replaceAll(
    checkout,
    "<checkout>/",
  );
  assert.equal(result.status, status, output);
  // `eject --json` still reports its own `status` as "ejected", which is not about the block.
  assert.doesNotMatch(output.replaceAll('"status": "ejected"', ""), /ejected/i);
  return result.stdout;
}

for (const [label, block] of Object.entries(BLOCKS)) {
  const gitignore = `node_modules/\n${block}`;

  test(`a project that holds only a ${label} earlier block reads as unmanaged`, async () => {
    await inProject(gitignore, async () => {
      for (const args of [["doctor"], ["artifacts", "doctor"], ["artifacts", "status"]]) {
        const status = args.at(-1) === "status" ? 0 : 1;
        const report = JSON.parse(run([...args, "--json"], status));
        assert.equal(report.phase, "unmanaged", args.join(" "));
        assert.equal("phaseNotes" in report, false);
        run(args, status);
      }
      const fromTool = await callMcpTool("artifact_status", {});
      assert.equal(fromTool.phase, "unmanaged");
      assert.equal("phaseNotes" in fromTool, false);
      assert.equal(JSON.parse(run(["eject", "--yes", "--json"])).status, "nothing-to-do");
      assert.equal(await readFile(".gitignore", "utf8"), gitignore);
    });
  });

  test(`no command changes, reports, or stops on a ${label} earlier block`, async () => {
    await inProject(gitignore, async () => {
      await startManaged();
      const unchanged = async (/** @type {string} */ step) =>
        assert.ok((await readFile(".gitignore", "utf8")).startsWith(gitignore), step);
      for (const args of [
        ["--init", "--yes", "--mcp-harness", "skip"],
        ["init", "--yes"],
        ["apply", "--dry-run", "--no-install"],
        ["apply", "--yes", "--no-install"],
        ["clean", "--dry-run"],
        ["doctor"],
        ["eject", "--dry-run"],
        ["eject", "--yes"],
      ]) {
        run(args);
        await unchanged(args.join(" "));
      }
      // `eject --yes` removes every record, so the project is unmanaged, which `doctor` reports.
      run(["doctor"], 1);
      await unchanged("doctor");
    });
  });
}
