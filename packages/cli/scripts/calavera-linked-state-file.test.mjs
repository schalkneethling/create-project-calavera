// #1434 (follows from #1239 and #1193): `apply`, `update`, and `clean`, with and without
// `--dry-run`, refuse a `.calavera/state.json` that is a symbolic link leading outside the project
// before they write anything, with the check and message that #1239 added for the bootstrap. The
// MCP tools `dry_run_apply` and `apply_recipe` run apply, so they refuse the same way. A link whose
// target stays inside the project is followed, so the state is written to that target. A linked
// `.calavera` folder is #1258's, in calavera-linked-state-folder.test.mjs.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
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

const LINK = ".calavera/state.json";

// A managed file the recipe no longer selects, which clean deletes and drops from the state file
// when nothing stops it, so a clean that is not refused changes both the project and the link
// target.
const STALE_FILE = "stale-managed-file.txt";
const STALE_TEXT = "written by an earlier apply\n";

const STALE_STATE = `${JSON.stringify(
  {
    version: 1,
    profile: "minimal",
    integrations: [],
    managedFiles: [{ path: STALE_FILE, hash: textHash(STALE_TEXT) }],
  },
  null,
  2,
)}\n`;

/**
 * The #1239 refusal for the link `LINK` whose target `target` is outside the project, as
 * `fileLinkRefusal` in project-file-links.js writes it.
 *
 * @param {string} target
 * @param {{ missing: boolean }} options With `missing`, nothing is at `target`.
 */
function refusal(target, { missing }) {
  const why = missing
    ? `does not exist and is outside the project, so writing ${LINK} would create it there`
    : "is outside the project";
  return `Calavera does not write through the symbolic link ${LINK}, because its target ${target} ${why}. Replace ${LINK} with a real file, or point it at a file inside the project, then run the command again.`;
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
 * Runs `callback` with a new project whose recipe selects no AI items, whose `.calavera` is a real
 * folder, and whose `.calavera/state.json` is a symbolic link to `state.json` in a separate folder
 * outside the project. The outside folder holds another file, so a write into it changes its
 * snapshot even when the link is dangling.
 *
 * @param {{ withState: boolean }} setup With `withState`, the link target holds a state file that
 *   records `STALE_FILE` as managed, and the project holds that file. Without it, the link dangles.
 * @param {(paths: { project: string, outside: string, target: string }) => Promise<void>} callback
 */
async function withStateLinkedOutside({ withState }, callback) {
  const project = await realpath(await mkdtemp(join(tmpdir(), "calavera-state-link-")));
  const outside = await realpath(await mkdtemp(join(tmpdir(), "calavera-state-link-outside-")));
  const target = join(outside, "state.json");
  try {
    await writeFile(join(project, "package.json"), '{ "name": "state-link-probe" }\n');
    await writeFile(join(project, "calavera.config.json"), `${JSON.stringify(RECIPE, null, 2)}\n`);
    await writeFile(join(outside, "kept.txt"), "kept\n");
    if (withState) {
      await writeFile(join(project, STALE_FILE), STALE_TEXT);
      await writeFile(target, STALE_STATE);
    }
    await mkdir(join(project, ".calavera"));
    await symlink(target, join(project, LINK));
    await callback({ project, outside, target });
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
}

/**
 * Asserts that the CLI run `result` stopped with `message` on standard error.
 *
 * @param {{ code: number, stdout: string, stderr: string }} result
 * @param {string} message
 */
function assertRefused(result, message) {
  assert.notEqual(result.code, 0, `the command exited 0, so it did not refuse\n${result.stdout}`);
  assert.ok(result.stderr.includes(message), result.stderr);
}

/**
 * Runs the CLI with `args` in a project from `withStateLinkedOutside`, and asserts that it refused
 * and that neither the project nor the folder outside it changed.
 *
 * @param {string[]} args
 * @param {{ withState: boolean }} setup
 */
async function assertCliRefusesUnchanged(args, setup) {
  await withStateLinkedOutside(setup, async ({ project, outside, target }) => {
    const projectBefore = await snapshotDirectory(project);
    const outsideBefore = await snapshotDirectory(outside);

    assertRefused(await runCli(project, args), refusal(target, { missing: !setup.withState }));

    assert.deepEqual(await snapshotDirectory(project), projectBefore);
    assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
  });
}

for (const command of ["apply", "update"]) {
  for (const dryRun of [false, true]) {
    const args = [command, ...(dryRun ? ["--dry-run"] : []), "--yes", "--no-install"];

    test(`${args.join(" ")} refuses a .calavera/state.json link to a state file outside the project and changes nothing`, async () => {
      await assertCliRefusesUnchanged(args, { withState: true });
    });

    test(`${args.join(" ")} refuses a dangling .calavera/state.json link to outside the project and changes nothing`, async () => {
      await assertCliRefusesUnchanged(args, { withState: false });
    });
  }
}

for (const dryRun of [false, true]) {
  const args = ["clean", ...(dryRun ? ["--dry-run"] : []), "--yes"];

  test(`${args.join(" ")} refuses a .calavera/state.json link to a state file outside the project and changes nothing`, async () => {
    await assertCliRefusesUnchanged(args, { withState: true });
  });
}

// Clean refuses the dangling link too, although it would find no state and write none, because
// the check comes before clean reads the state through the link, as #1258's folder check does.
test("clean refuses a dangling .calavera/state.json link to outside the project", async () => {
  await assertCliRefusesUnchanged(["clean", "--yes"], { withState: false });
});

// Only apply_recipe declares noInstall, and a tool refuses an input it does not declare.
for (const tool of ["dry_run_apply", "apply_recipe"]) {
  const input = tool === "apply_recipe" ? { recipe: RECIPE, noInstall: true } : { recipe: RECIPE };

  for (const withState of [true, false]) {
    test(`MCP ${tool} refuses a ${withState ? "" : "dangling "}.calavera/state.json link to outside the project and changes nothing`, async () => {
      await withStateLinkedOutside({ withState }, async ({ project, outside, target }) => {
        const projectBefore = await snapshotDirectory(project);
        const outsideBefore = await snapshotDirectory(outside);
        const originalDirectory = process.cwd();
        process.chdir(project);
        try {
          await assert.rejects(callMcpTool(tool, input), {
            message: refusal(target, { missing: !withState }),
          });
        } finally {
          process.chdir(originalDirectory);
        }

        assert.deepEqual(await snapshotDirectory(project), projectBefore);
        assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
      });
    });
  }
}

/**
 * Runs `callback` with a new project whose `.calavera/state.json` is a relative symbolic link to
 * `records/state.json`, a file inside the project.
 *
 * @param {{ withState: boolean }} setup With `withState`, the target holds a state file that
 *   records `STALE_FILE` as managed, and the project holds that file. Without it, the link dangles.
 * @param {(project: string) => Promise<void>} callback
 */
async function withStateLinkedInside({ withState }, callback) {
  const project = await realpath(await mkdtemp(join(tmpdir(), "calavera-state-link-inside-")));
  try {
    await writeFile(join(project, "package.json"), '{ "name": "state-link-probe" }\n');
    await writeFile(join(project, "calavera.config.json"), `${JSON.stringify(RECIPE, null, 2)}\n`);
    await mkdir(join(project, "records"));
    if (withState) {
      await writeFile(join(project, STALE_FILE), STALE_TEXT);
      await writeFile(join(project, "records", "state.json"), STALE_STATE);
    }
    await mkdir(join(project, ".calavera"));
    await symlink(join("..", "records", "state.json"), join(project, LINK));
    await callback(project);
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}

/**
 * Asserts that `.calavera/state.json` in `project` is still the link, and returns the state that
 * its target holds.
 *
 * @param {string} project
 */
async function linkedState(project) {
  assert.ok((await lstat(join(project, LINK))).isSymbolicLink(), `${LINK} is no longer a link`);
  return JSON.parse(await readFile(join(project, "records", "state.json"), "utf8"));
}

for (const withState of [true, false]) {
  test(`apply follows a ${withState ? "" : "dangling "}.calavera/state.json link whose target is inside the project`, async () => {
    await withStateLinkedInside({ withState }, async (project) => {
      const result = await runCli(project, ["apply", "--yes", "--no-install"]);
      assert.equal(result.code, 0, result.stderr);

      assert.equal((await linkedState(project)).profile, "minimal");
    });
  });
}

test("clean follows a .calavera/state.json link whose target is inside the project", async () => {
  await withStateLinkedInside({ withState: true }, async (project) => {
    const result = await runCli(project, ["clean", "--yes"]);
    assert.equal(result.code, 0, result.stderr);

    await assert.rejects(lstat(join(project, STALE_FILE)), { code: "ENOENT" });
    assert.deepEqual((await linkedState(project)).managedFiles, []);
  });
});

// Review of the #1434 pull request: apply rolls back an interrupted artifact transaction after its
// first check, and the rollback moves each backup the journal names into place. A journal that a
// cloned repository carries can name a backup that is a symbolic link leading outside the project,
// so apply checks the state file again after the rollback, before it reads or writes the state.
test("apply refuses a .calavera/state.json link that the transaction rollback puts in place", async () => {
  const project = await realpath(await mkdtemp(join(tmpdir(), "calavera-state-link-journal-")));
  const outside = await realpath(await mkdtemp(join(tmpdir(), "calavera-state-link-outside-")));
  const target = join(outside, "state.json");
  const transactionRoot = ".calavera/.transactions/1-1";
  try {
    await writeFile(join(project, "package.json"), '{ "name": "state-link-probe" }\n');
    await writeFile(join(project, "calavera.config.json"), `${JSON.stringify(RECIPE, null, 2)}\n`);
    await writeFile(join(outside, "kept.txt"), "kept\n");
    await mkdir(join(project, transactionRoot, "backups"), { recursive: true });
    await symlink(target, join(project, transactionRoot, "backups", "0"));
    await writeFile(
      join(project, ".calavera", "artifact-transaction.json"),
      `${JSON.stringify({
        schemaVersion: 1,
        transactionRoot,
        operations: [
          {
            staged: `${transactionRoot}/staged/0`,
            target: LINK,
            backup: `${transactionRoot}/backups/0`,
            hadTarget: true,
          },
        ],
        createdFolders: [],
      })}\n`,
    );
    const outsideBefore = await snapshotDirectory(outside);

    assertRefused(
      await runCli(project, ["apply", "--yes", "--no-install"]),
      refusal(target, { missing: true }),
    );

    assert.ok((await lstat(join(project, LINK))).isSymbolicLink(), "the rollback did not run");
    assert.deepEqual(await snapshotDirectory(outside), outsideBefore);
  } finally {
    await rm(project, { recursive: true, force: true });
    await rm(outside, { recursive: true, force: true });
  }
});
