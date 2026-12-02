// ADR-0024, Decisions 4 and 5 (#613): every path that can leave `.calavera/apply-plan.json` behind
// removes it. `clean` deletes the plan and leftover temporary plan files whatever the plan holds and
// whether or not `.calavera/state.json` exists, reports it in `removedPlanPath`, not in `changes`,
// and removes `.calavera/` when that leaves it empty. `eject` removes them as footprint items. The
// `artifact-cache` block in `.gitignore` lists the plan and the pattern of its temporary files, so
// neither shows in `git status` while the block is in place, and an apply whose recipe drops its
// artifacts removes the block and the plan together.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  chmod,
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
import { promisify } from "node:util";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { APPLY_PLAN_PATH, snapshotDirectory } from "./project-snapshot.mjs";

const execFileAsync = promisify(execFile);
const binPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const GOAL = "skill-project-goal";
const LEFTOVER = ".calavera/apply-plan.json.4242-deadbeef.tmp";
const REMOVED_LINE = "Removed .calavera/apply-plan.json, the plan an earlier dry run wrote.";

/** @param {string[]} ids */
function recipeWith(ids) {
  return { ...buildRecipe("minimal", [], "npm"), ai: ids.map((id) => ({ id })) };
}

/**
 * Runs `callback` in a new Git repository that holds a package.json and the recipe that selects
 * `ids`, with the working directory set to it.
 *
 * @param {string[]} ids
 * @param {(project: string) => Promise<void>} callback
 */
async function inProject(ids, callback) {
  const project = await realpath(await mkdtemp(join(tmpdir(), "calavera-plan-cleanup-")));
  const originalDirectory = process.cwd();
  try {
    process.chdir(project);
    await execFileAsync("git", ["init", "--quiet"]);
    await writeFile(
      "package.json",
      `${JSON.stringify({ name: "fixture", scripts: {} }, null, 2)}\n`,
    );
    await writeFile("calavera.config.json", `${JSON.stringify(recipeWith(ids), null, 2)}\n`);
    await callback(project);
  } finally {
    process.chdir(originalDirectory);
    await rm(project, { recursive: true, force: true });
  }
}

/**
 * Runs the real CLI in the working directory.
 *
 * @param {string[]} args
 */
async function cli(args) {
  return execFileAsync(process.execPath, [binPath, ...args], { cwd: process.cwd() });
}

/** @param {string} path */
async function exists(path) {
  return lstat(path).then(
    () => true,
    () => false,
  );
}

const registry = () => stubRegistry(new Map([[GOAL, "0.1.0"]]));

async function writePlan() {
  await callMcpTool("dry_run_apply", { recipe: recipeWith([GOAL]) }, registry());
  assert.equal(await exists(APPLY_PLAN_PATH), true);
}

test("clean without .calavera/state.json removes a plan and leftover temporary plan files, reports it in removedPlanPath, and removes the empty .calavera", async () => {
  await inProject([GOAL], async (project) => {
    await writePlan();
    await writeFile(LEFTOVER, "{");

    const { stdout } = await cli(["clean", "--yes", "--json"]);
    const result = JSON.parse(stdout);

    assert.equal(result.removedPlanPath, join(project, APPLY_PLAN_PATH));
    assert.deepEqual(result.changes, []);
    assert.equal(result.message, `No Calavera state found. ${REMOVED_LINE}`);
    assert.equal(await exists(".calavera"), false, "the folder that held only the plan is gone");
  });
});

test("clean without state or plan keeps its message", async () => {
  await inProject([GOAL], async () => {
    const { stdout } = await cli(["clean", "--yes", "--json"]);

    assert.equal(JSON.parse(stdout).message, "No Calavera state found. Nothing to clean.");
    assert.equal(JSON.parse(stdout).removedPlanPath, undefined);
  });
});

test("clean --dry-run lists the plan it would remove and writes nothing, and clean then removes it, keeping .calavera and other files there", async () => {
  await inProject([GOAL], async (project) => {
    await callMcpTool("apply_recipe", { recipe: recipeWith([GOAL]), noInstall: true }, registry());
    await writePlan();
    await writeFile(".calavera/apply-plan.json.keep", "kept\n");
    const before = await snapshotDirectory();

    const preview = await cli(["clean", "--dry-run"]);
    const previewJson = JSON.parse((await cli(["clean", "--dry-run", "--json"])).stdout);

    assert.match(
      preview.stdout,
      /Would remove \.calavera\/apply-plan\.json, the plan an earlier dry run wrote\./,
    );
    assert.equal(previewJson.removedPlanPath, join(project, APPLY_PLAN_PATH));
    assert.equal(
      previewJson.changes.some(
        (/** @type {{ path: string }} */ { path }) => path === APPLY_PLAN_PATH,
      ),
      false,
    );
    assert.deepEqual(await snapshotDirectory(), before);

    const applied = await cli(["clean", "--yes"]);

    assert.match(
      applied.stdout,
      /Removed \.calavera\/apply-plan\.json, the plan an earlier dry run wrote\./,
    );
    assert.equal(await exists(APPLY_PLAN_PATH), false);
    assert.equal(await readFile(".calavera/apply-plan.json.keep", "utf8"), "kept\n");
    assert.equal(await exists(".calavera/state.json"), true);
  });
});

test("clean and eject remove a symbolic link at the plan's path, and leave its target", async () => {
  for (const command of [
    ["clean", "--yes"],
    ["eject", "--yes"],
  ]) {
    await inProject([GOAL], async () => {
      await mkdir(".calavera");
      await writeFile("target.json", "the link's target\n");
      await symlink("../target.json", APPLY_PLAN_PATH);

      await cli(command);

      assert.equal(await exists(APPLY_PLAN_PATH), false, `${command[0]} removes the link`);
      assert.equal(await readFile("target.json", "utf8"), "the link's target\n");
    });
  }
});

test("eject --yes removes the plan and leftover temporary plan files", async () => {
  await inProject([GOAL], async () => {
    await callMcpTool("apply_recipe", { recipe: recipeWith([GOAL]), noInstall: true }, registry());
    await writePlan();
    await writeFile(LEFTOVER, "{");

    await cli(["eject", "--yes"]);

    // --yes leaves the package folder and the recipe for an interactive approval, so .calavera
    // stays, but the plan and the leftover are footprint items it removes without one.
    assert.equal(await exists(APPLY_PLAN_PATH), false, "eject removes the plan");
    assert.equal(await exists(LEFTOVER), false, "eject removes a leftover temporary plan file");
  });
});

test("apply writes the plan and its temporary files into the artifact-cache block, so git status shows neither", async () => {
  await inProject([GOAL], async () => {
    const recipe = recipeWith([GOAL]);
    await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry());

    // The block also holds the cache and the transaction lock's lines (#611); the plan's two lines
    // close it.
    assert.match(
      await readFile(".gitignore", "utf8"),
      /\n\.calavera\/apply-plan\.json\n\.calavera\/apply-plan\.json\.\*\.tmp\n# calavera:artifact-cache:end\n/,
    );
    await writePlan();
    await writeFile(LEFTOVER, "{");

    const { stdout } = await execFileAsync("git", [
      "status",
      "--porcelain",
      "--untracked-files=all",
    ]);
    assert.doesNotMatch(stdout, /apply-plan/);
  });
});

test("apply updates an unedited artifact-cache block from an earlier release to list the plan", async () => {
  await inProject([GOAL], async () => {
    const recipe = recipeWith([GOAL]);
    await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry());
    // As an earlier release wrote and recorded the block.
    const oldBlock =
      "# calavera:artifact-cache:start\n.calavera/cache/\n# calavera:artifact-cache:end\n";
    await writeFile(".gitignore", oldBlock);
    const state = JSON.parse(await readFile(".calavera/state.json", "utf8"));
    state.gitignoreBlocks = state.gitignoreBlocks.map(
      (/** @type {{ integration: string }} */ block) =>
        block.integration === "artifact-cache" ? { ...block, lines: [".calavera/cache/"] } : block,
    );
    await writeFile(".calavera/state.json", `${JSON.stringify(state, null, 2)}\n`);

    const preview = await callMcpTool("dry_run_apply", { recipe }, registry());
    assert.ok(
      preview.result.ignoreChanges.some(
        (/** @type {{ integration: string, type: string }} */ { integration, type }) =>
          integration === "artifact-cache" && type === "update",
      ),
      JSON.stringify(preview.result.ignoreChanges),
    );
    await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry());

    assert.match(await readFile(".gitignore", "utf8"), /\.calavera\/apply-plan\.json\.\*\.tmp\n/);
  });
});

test("an apply whose recipe drops its artifacts after the cache is gone removes the block and the plan together, so git status lists neither", async () => {
  await inProject([GOAL], async (project) => {
    await callMcpTool("apply_recipe", { recipe: recipeWith([GOAL]), noInstall: true }, registry());
    await writePlan();
    await rm(".calavera/cache", { recursive: true, force: true });

    const applied = await callMcpTool(
      "apply_recipe",
      { recipe: recipeWith([]), noInstall: true },
      registry(),
    );

    assert.equal(applied.result.removedPlanPath, join(project, APPLY_PLAN_PATH));
    assert.doesNotMatch(await readFile(".gitignore", "utf8").catch(() => ""), /artifact-cache/);
    const { stdout } = await execFileAsync("git", [
      "status",
      "--porcelain",
      "--untracked-files=all",
    ]);
    assert.doesNotMatch(stdout, /apply-plan/);
  });
});

test("clean finds no plan when .calavera is a file, and keeps its message", async () => {
  await inProject([GOAL], async () => {
    await writeFile(".calavera", "not a folder\n");
    const { stdout } = await cli(["clean", "--yes", "--json"]);
    assert.equal(JSON.parse(stdout).message, "No Calavera state found. Nothing to clean.");
  });
});

test("clean --dry-run and clean leave a folder at the plan's path, and say nothing about it", async () => {
  await inProject([GOAL], async () => {
    await mkdir(APPLY_PLAN_PATH, { recursive: true });
    const preview = JSON.parse((await cli(["clean", "--dry-run", "--json"])).stdout);
    const applied = JSON.parse((await cli(["clean", "--yes", "--json"])).stdout);

    assert.equal(preview.removedPlanPath, undefined);
    assert.equal(applied.removedPlanPath, undefined);
    assert.equal((await lstat(APPLY_PLAN_PATH)).isDirectory(), true);
  });
});

test("clean removes leftover temporary plan files without a plan, and the .calavera they leave empty", async () => {
  await inProject([GOAL], async () => {
    await mkdir(".calavera");
    await writeFile(LEFTOVER, "{");
    await cli(["clean", "--yes"]);
    assert.equal(await exists(".calavera"), false);
  });
});

test("clean reports a plan it cannot remove as a leftover and still finishes", async () => {
  await inProject([GOAL], async (project) => {
    await writePlan();
    await chmod(".calavera", 0o555);
    try {
      const { stdout } = await cli(["clean", "--yes", "--json"]);
      const result = JSON.parse(stdout);
      assert.equal(result.message, "No Calavera state found. Nothing to clean.");
      assert.deepEqual(
        result.temporaryFolderLeftovers.map((/** @type {{ path: string }} */ { path }) => path),
        [join(project, APPLY_PLAN_PATH)],
      );
      const text = await cli(["clean", "--yes"]);
      assert.match(
        text.stdout,
        /Not removed .*apply-plan\.json: Calavera could not remove the plan/,
      );
    } finally {
      await chmod(".calavera", 0o755);
    }
  });
});

// Merge-gate review of PR #1457: clean reports a plan it cannot read, and a .calavera it cannot
// remove, as leftovers instead of failing after it has cleaned (ADR-0024, Decision 4).
test("clean reports a plan it cannot read as a leftover and still finishes", async () => {
  if (process.getuid?.() === 0) return;
  await inProject([GOAL], async (project) => {
    await writePlan();
    await chmod(APPLY_PLAN_PATH, 0);
    try {
      const result = JSON.parse((await cli(["clean", "--yes", "--json"])).stdout);
      assert.deepEqual(
        result.temporaryFolderLeftovers.map(
          (/** @type {{ path: string, reason: string }} */ { path, reason }) => ({ path, reason }),
        ),
        [
          {
            path: join(project, APPLY_PLAN_PATH),
            reason:
              "Calavera could not remove the plan an earlier dry run wrote (EACCES). Nothing uses it once apply has run, so remove it yourself.",
          },
        ],
      );
      assert.equal(await exists(APPLY_PLAN_PATH), true);
    } finally {
      await chmod(APPLY_PLAN_PATH, 0o644);
    }
  });
});

test("clean reports a .calavera it emptied but cannot remove as a leftover and still finishes", async () => {
  if (process.getuid?.() === 0) return;
  await inProject([GOAL], async (project) => {
    await writePlan();
    await chmod(project, 0o555);
    try {
      const result = JSON.parse((await cli(["clean", "--yes", "--json"])).stdout);
      assert.equal(result.removedPlanPath, join(project, APPLY_PLAN_PATH));
      assert.deepEqual(
        result.temporaryFolderLeftovers.map((/** @type {{ path: string }} */ { path }) => path),
        [join(project, ".calavera")],
      );
      assert.match(result.temporaryFolderLeftovers[0].reason, /\(EACCES\)/);
    } finally {
      await chmod(project, 0o755);
    }
  });
});

test("eject --dry-run lists the plan, and eject keeps .calavera and lists a file it does not name", async () => {
  await inProject([GOAL], async () => {
    await writePlan();
    await writeFile(LEFTOVER, "{");
    await writeFile(".calavera/notes.txt", "mine\n");

    const preview = await cli(["eject", "--dry-run"]);
    assert.match(preview.stdout, /\.calavera\/apply-plan\.json/);
    assert.match(preview.stdout, /\.calavera\/apply-plan\.json\.4242-deadbeef\.tmp/);

    const ejected = await cli(["eject", "--yes"]);
    assert.equal(await exists(APPLY_PLAN_PATH), false);
    assert.equal(await readFile(".calavera/notes.txt", "utf8"), "mine\n");
    assert.match(ejected.stdout, /\.calavera\/notes\.txt/);
  });
});

test("eject --yes leaves a folder at the plan's path for an interactive approval", async () => {
  await inProject([GOAL], async () => {
    await mkdir(APPLY_PLAN_PATH, { recursive: true });
    await writeFile(join(APPLY_PLAN_PATH, "inside.txt"), "mine\n");
    await cli(["eject", "--yes"]);
    assert.equal(await readFile(join(APPLY_PLAN_PATH, "inside.txt"), "utf8"), "mine\n");
  });
});

// Merge-gate review of PR #1457: the artifact-cache block hides the plan's path, so it stays while
// eject --yes leaves something there, as it stays for a linked cache (ADR-0017, Amendment 2).
test("eject --yes keeps the artifact-cache block while it leaves a folder at the plan's path", async () => {
  await inProject([GOAL], async () => {
    await callMcpTool("apply_recipe", { recipe: recipeWith([GOAL]), noInstall: true }, registry());
    assert.match(await readFile(".gitignore", "utf8"), /\.calavera\/apply-plan\.json\n/);
    await mkdir(APPLY_PLAN_PATH);
    await writeFile(join(APPLY_PLAN_PATH, "inside.txt"), "mine\n");

    await cli(["eject", "--yes"]);

    assert.equal(await readFile(join(APPLY_PLAN_PATH, "inside.txt"), "utf8"), "mine\n");
    assert.match(
      await readFile(".gitignore", "utf8"),
      /# calavera:artifact-cache:start\n[^]*\.calavera\/apply-plan\.json\n[^]*# calavera:artifact-cache:end\n/,
    );
  });
});
