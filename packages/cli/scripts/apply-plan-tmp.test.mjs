// ADR-0030, Decision 9 (#1599): the apply plan lives in `.calavera/tmp/`, which ignores itself;
// eject stages the package folders it removes there; and a plan an earlier release left at
// `.calavera/apply-plan.json` is deleted, never read. The paths are written out here, so these tests
// fail on their assertions against code that uses another path. Scenarios:
// scenarios/1599-apply-plan-tmp.feature.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fsPromises, {
  chmod,
  lstat,
  mkdir,
  mkdtempDisposable,
  readFile,
  readdir,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { promisify } from "node:util";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { oldPlanPaths, removeOldPlanFiles } from "../src/apply-plan.js";
import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import {
  ejectHolderPaths,
  removeTransientFolderIfUnused,
  writeTransientIgnore,
} from "../src/transient-folder.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { snapshotDirectory, startManaged } from "./project-snapshot.mjs";

const execFileAsync = promisify(execFile);
const binPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const GOAL = "skill-project-goal";
const PLAN = ".calavera/tmp/apply-plan.json";
const TMP = ".calavera/tmp";
const OLD_PLAN = ".calavera/apply-plan.json";
const OLD_TEMPORARY = ".calavera/apply-plan.json.4242-deadbeef.tmp";

/** @param {string[]} ids */
function recipeWith(ids) {
  return { ...buildRecipe("minimal", [], "npm"), ai: ids.map((id) => ({ id })) };
}

const registry = () => stubRegistry(new Map([[GOAL, "0.1.0"]]));

/** @param {(project: string) => Promise<void>} callback */
async function inProject(callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-plan-tmp-"));
  const originalDirectory = process.cwd();
  process.chdir(project.path);
  try {
    await execFileAsync("git", ["init", "--quiet"]);
    await writeFile(
      "package.json",
      `${JSON.stringify({ name: "fixture", scripts: {} }, null, 2)}\n`,
    );
    await writeFile("calavera.config.json", `${JSON.stringify(recipeWith([GOAL]), null, 2)}\n`);
    await callback(process.cwd());
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @param {string[]} args */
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

async function gitStatus() {
  const { stdout } = await execFileAsync("git", ["status", "--porcelain", "--untracked-files=all"]);
  return stdout;
}

const dryRun = (ids = [GOAL]) =>
  callMcpTool("dry_run_apply", { recipe: recipeWith(ids) }, registry());
const apply = (ids = [GOAL]) =>
  callMcpTool("apply_recipe", { recipe: recipeWith(ids), noInstall: true }, registry());

async function writeOldPlan(text = '{ "schemaVersion": 2 }\n') {
  await mkdir(".calavera", { recursive: true });
  await writeFile(OLD_PLAN, text);
  await writeFile(OLD_TEMPORARY, "{");
}

test("a dry run writes the plan and the folder's .gitignore, and git status shows neither", async () => {
  await inProject(async () => {
    const before = await snapshotDirectory();

    await dryRun();

    const after = await snapshotDirectory();
    assert.deepEqual(
      Object.keys(after)
        .filter((key) => !(key in before))
        .map((key) => key.replaceAll("\\", "/"))
        .sort(),
      [".calavera/", ".calavera/tmp/", ".calavera/tmp/.gitignore", PLAN],
    );
    for (const key of Object.keys(before)) assert.equal(after[key], before[key], key);
    assert.equal(await readFile(`${TMP}/.gitignore`, "utf8"), "*\n");
    assert.doesNotMatch(await gitStatus(), /\.calavera/);
  });
});

test("a dry run keeps a .gitignore that is already in the folder", async () => {
  await inProject(async () => {
    await mkdir(TMP, { recursive: true });
    await writeFile(`${TMP}/.gitignore`, "*\n!keep\n");

    await dryRun();

    assert.equal(await readFile(`${TMP}/.gitignore`, "utf8"), "*\n!keep\n");
  });
});

for (const folder of [".calavera", TMP]) {
  test(`a linked ${folder} stops the dry run, apply, and clean, and nothing is written through the link`, async () => {
    await inProject(async () => {
      await using outside = await mkdtempDisposable(join(tmpdir(), "calavera-plan-outside-"));
      await writeFile(join(outside.path, "apply-plan.json"), "outside\n");
      if (folder === TMP) await mkdir(".calavera");
      await symlink(outside.path, folder);
      const beforeOutside = await snapshotDirectory(outside.path);
      const refusal = new RegExp(`symbolic link ${folder.replaceAll(".", "\\.")}`);

      await assert.rejects(dryRun, refusal);
      await assert.rejects(apply, refusal);
      await assert.rejects(
        () => cli(["clean", "--yes"]),
        (error) => refusal.test(String(/** @type {{ stderr?: string }} */ (error).stderr)),
      );

      assert.deepEqual(await snapshotDirectory(outside.path), beforeOutside);
    });
  });
}

test("apply removes .calavera/tmp/ after it removes the plan, with and without artifacts", async () => {
  await inProject(async () => {
    await startManaged();
    await dryRun();
    assert.equal(await exists(TMP), true);
    await apply();
    assert.equal(await exists(TMP), false, "after an apply that installs from the plan");

    await dryRun();
    await apply([]);
    assert.equal(await exists(TMP), false, "after an apply without artifacts");
  });
});

test("apply keeps .calavera/tmp/ and its .gitignore while the folder holds another file", async () => {
  await inProject(async () => {
    await startManaged();
    await dryRun();
    assert.equal(await exists(TMP), true);
    await writeFile(`${TMP}/notes.txt`, "mine\n");

    await apply();

    assert.deepEqual((await readdir(TMP)).sort(), [".gitignore", "notes.txt"]);
  });
});

test("clean and eject remove .calavera/tmp/ and what an interrupted run left there", async () => {
  for (const command of ["clean", "eject"]) {
    await inProject(async () => {
      await startManaged();
      await apply();
      await dryRun();
      await mkdir(`${TMP}/eject-abc123/package`, { recursive: true });
      await writeFile(`${TMP}/apply-plan.json.4242-deadbeef.tmp`, "{");

      await cli([command, "--yes"]);

      assert.equal(await exists(TMP), false, command);
    });
  }
});

test("eject moves a package folder into .calavera/tmp/ before it deletes it", async (t) => {
  await inProject(async () => {
    await startManaged();
    await apply();
    const { executeEject, planEject } = await import("./eject-one-folder.mjs");
    const { agentBootstrapTexts } = await import("../src/index.js");
    const { projectFormatterLoader } = await import("../src/utils/project-formatter.js");
    const loadFormatter = projectFormatterLoader(process.cwd());
    const plan = await planEject({
      dryRun: true,
      guidance: await agentBootstrapTexts(loadFormatter),
      loadFormatter,
    });
    assert.ok(plan.items.some(({ kind }) => kind === "package-folder"));
    /** @type {string[]} */
    const destinations = [];
    const rename = fsPromises.rename;
    t.mock.method(fsPromises, "rename", (/** @type {any[]} */ ...args) => {
      destinations.push(relative(process.cwd(), String(args[1])));
      return rename(args[0], args[1]);
    });
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });

    const outcome = await executeEject(plan.items);

    assert.deepEqual(outcome.failed, []);
    assert.ok(destinations.length > 0);
    assert.ok(
      destinations.every((destination) =>
        destination.replaceAll("\\", "/").startsWith(".calavera/tmp/eject-"),
      ),
      destinations.join(", "),
    );
    assert.equal(await exists(TMP), false);
  });
});

test("apply lists, then deletes, a plan an earlier release left, and never reads it", async () => {
  await inProject(async () => {
    await startManaged();
    await writeOldPlan("not a plan\n");

    const preview = await dryRun();

    assert.deepEqual(
      preview.result.changes.filter((change) => change.type === "delete").map(({ path }) => path),
      [OLD_PLAN, OLD_TEMPORARY],
    );
    assert.equal(await readFile(OLD_PLAN, "utf8"), "not a plan\n");
    assert.equal(await exists(OLD_TEMPORARY), true);

    await rm(TMP, { recursive: true, force: true });
    const applied = await apply();

    assert.equal(await exists(OLD_PLAN), false);
    assert.equal(await exists(OLD_TEMPORARY), false);
    assert.equal(
      applied.result.changes.filter((change) => change.type === "delete").length,
      2,
      "the apply reports what it deleted",
    );
  });
});

test("the apply dry run prints the deletion of a plan an earlier release left", async () => {
  await inProject(async () => {
    await writeOldPlan();

    const { stdout } = await cli(["apply", "--dry-run", "--no-install"]);

    assert.match(stdout, /Would remove \.calavera\/apply-plan\.json\b/);
  });
});

test("clean lists, then deletes, a plan an earlier release left", async () => {
  await inProject(async () => {
    await writeOldPlan();

    const { stdout } = await cli(["clean", "--dry-run"]);

    assert.match(stdout, /Would remove \.calavera\/apply-plan\.json\b/);
    assert.match(stdout, /Would remove \.calavera\/apply-plan\.json\.4242-deadbeef\.tmp/);
    assert.equal(await exists(OLD_PLAN), true);

    await cli(["clean", "--yes"]);

    assert.equal(await exists(OLD_PLAN), false);
    assert.equal(await exists(OLD_TEMPORARY), false);
    assert.equal(await exists(".calavera"), false, "the folder that held only the old plan goes");
  });
});

test("eject lists, then deletes, a plan an earlier release left", async () => {
  await inProject(async () => {
    await writeOldPlan();

    const { stdout } = await cli(["eject", "--dry-run"]);

    assert.match(stdout, /\.calavera\/apply-plan\.json\b/);
    assert.match(stdout, /\.calavera\/apply-plan\.json\.4242-deadbeef\.tmp/);
    assert.equal(await exists(OLD_PLAN), true);

    await cli(["eject", "--yes"]);

    assert.equal(await exists(OLD_PLAN), false);
    assert.equal(await exists(OLD_TEMPORARY), false);
  });
});

test("apply rewrites a recorded artifact-cache block without the plan's lines", async () => {
  await inProject(async () => {
    await startManaged();
    await apply();
    const oldLines = [".calavera/cache/", OLD_PLAN, `${OLD_PLAN}.*.tmp`];
    await writeFile(
      ".gitignore",
      `# calavera:artifact-cache:start\n${oldLines.join("\n")}\n# calavera:artifact-cache:end\n`,
    );
    const state = JSON.parse(await readFile(".calavera/state.json", "utf8"));
    state.gitignoreBlocks = [{ integration: "artifact-cache", lines: oldLines }];
    await writeFile(".calavera/state.json", `${JSON.stringify(state, null, 2)}\n`);

    await apply();

    const gitignore = await readFile(".gitignore", "utf8");
    assert.match(gitignore, /\.calavera\/cache\/\n/);
    assert.doesNotMatch(gitignore, /apply-plan/);
  });
});

// The modules behind those behaviors, called in this process, so that a change to what they delete
// or swallow fails a test.
const rootUser = process.getuid?.() === 0;
const unwritableFolder = {
  skip: process.platform === "win32" || rootUser ? "needs POSIX folder permissions" : false,
};

test("only a folder shaped as eject stages it counts as one an eject left", async () => {
  await inProject(async () => {
    await mkdir(`${TMP}/eject-abc123/package`, { recursive: true });
    await mkdir(`${TMP}/eject-Zz9000`, { recursive: true });
    await mkdir(`${TMP}/eject-notes`, { recursive: true });
    await mkdir(`${TMP}/eject-mine00/drafts`, { recursive: true });
    await mkdir(`${TMP}/notes-eject-abc123`, { recursive: true });
    await writeFile(`${TMP}/eject-file00`, "mine\n");

    assert.deepEqual(await ejectHolderPaths(), [`${TMP}/eject-Zz9000`, `${TMP}/eject-abc123`]);
  });
});

test("writing the folder's .gitignore fails when the folder is missing", async () => {
  await inProject(async () => {
    await assert.rejects(writeTransientIgnore(), { code: "ENOENT" });
  });
});

test("removing the unused folder accepts a folder that another command filled or removed", async (t) => {
  await inProject(async () => {
    for (const code of ["ENOTEMPTY", "EEXIST", "ENOENT"]) {
      await mkdir(TMP, { recursive: true });
      const mocked = t.mock.method(fsPromises, "rmdir", async () => {
        throw Object.assign(new Error(code), { code });
      });
      syncBuiltinESMExports();
      try {
        await removeTransientFolderIfUnused();
      } finally {
        mocked.mock.restore();
        syncBuiltinESMExports();
      }
    }
  });
});

test("removing the unused folder reports any other failure", unwritableFolder, async () => {
  await inProject(async () => {
    await mkdir(TMP, { recursive: true });
    await chmod(".calavera", 0o555);
    try {
      await assert.rejects(removeTransientFolderIfUnused(), { code: "EACCES" });
    } finally {
      await chmod(".calavera", 0o755);
    }
  });
});

test("only a file or, at the plan's old path, a link counts as a plan an earlier release left", async () => {
  await inProject(async () => {
    await mkdir(".calavera", { recursive: true });
    await symlink("../package.json", OLD_PLAN);
    await symlink("../package.json", OLD_TEMPORARY);
    await writeFile(".calavera/state.json", "{}\n");

    assert.deepEqual(await oldPlanPaths(), [OLD_PLAN]);
  });
});

test(
  "a plan an earlier release left that cannot be deleted is reported",
  unwritableFolder,
  async () => {
    await inProject(async () => {
      await writeOldPlan();
      await chmod(".calavera", 0o555);
      try {
        const { removed, leftovers } = await removeOldPlanFiles(await oldPlanPaths());

        assert.deepEqual(removed, []);
        assert.equal(leftovers.length, 2);
        assert.match(JSON.stringify(leftovers), /a plan file an earlier release wrote/);
      } finally {
        await chmod(".calavera", 0o755);
      }
    });
  },
);

test("clean lists, then deletes, only the folders an interrupted eject left", async () => {
  await inProject(async () => {
    await startManaged();
    await apply();
    await mkdir(`${TMP}/eject-abc123/package`, { recursive: true });
    await mkdir(`${TMP}/eject-notes`, { recursive: true });
    await writeFile(`${TMP}/eject-notes/mine.md`, "mine\n");

    const preview = JSON.parse((await cli(["clean", "--dry-run", "--json"])).stdout);
    assert.deepEqual(
      preview.changes.map((/** @type {{ path: string }} */ change) => change.path),
      [`${TMP}/eject-abc123`],
    );
    assert.match(
      (await cli(["clean", "--dry-run"])).stdout,
      /Would remove \.calavera\/tmp\/eject-abc123/,
    );
    assert.equal(await exists(`${TMP}/eject-abc123`), true);

    await cli(["clean", "--yes"]);

    assert.equal(await exists(`${TMP}/eject-abc123`), false);
    assert.equal(await readFile(`${TMP}/eject-notes/mine.md`, "utf8"), "mine\n");
  });
});

test("eject --yes removes .calavera/tmp/ whole, after the list names a file Calavera did not write", async () => {
  await inProject(async () => {
    await startManaged();
    await apply();
    await mkdir(TMP, { recursive: true });
    await writeFile(`${TMP}/notes.md`, "mine\n");

    const preview = await cli(["eject", "--dry-run"]);
    assert.match(preview.stdout, /notes\.md/);

    await cli(["eject", "--yes"]);

    assert.equal(await exists(TMP), false);
  });
});

test("apply keeps .calavera/tmp/ and a .gitignore there that Calavera did not write", async () => {
  await inProject(async () => {
    await startManaged();
    await mkdir(TMP, { recursive: true });
    await writeFile(`${TMP}/.gitignore`, "# mine\n");

    await apply();

    assert.equal(await readFile(`${TMP}/.gitignore`, "utf8"), "# mine\n");
  });
});

test("apply keeps .calavera/tmp/ while TMPDIR points into it", async () => {
  await inProject(async (project) => {
    await startManaged();
    await mkdir(TMP, { recursive: true });
    const before = process.env.TMPDIR;
    process.env.TMPDIR = join(project, TMP);
    try {
      await dryRun();
      await apply();

      assert.equal(await exists(TMP), true);
    } finally {
      if (before === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = before;
    }
  });
});

test("the folder keeps its .gitignore when a file arrives while it is being removed", async (t) => {
  await inProject(async () => {
    await mkdir(TMP, { recursive: true });
    await writeTransientIgnore();
    const mocked = t.mock.method(fsPromises, "rmdir", async () => {
      await writeFile(`${TMP}/apply-plan.json`, "{}\n");
      throw Object.assign(new Error("not empty"), { code: "ENOTEMPTY" });
    });
    syncBuiltinESMExports();
    try {
      await removeTransientFolderIfUnused();
    } finally {
      mocked.mock.restore();
      syncBuiltinESMExports();
    }

    assert.equal(await readFile(`${TMP}/.gitignore`, "utf8"), "*\n");
  });
});

test("a dry run writes its plan when another command removes the folder under it", async (t) => {
  await inProject(async () => {
    const rename = fsPromises.rename;
    let removed = false;
    const mocked = t.mock.method(fsPromises, "rename", async (from, to) => {
      if (!removed && String(to).endsWith("apply-plan.json")) {
        removed = true;
        await rm(TMP, { recursive: true, force: true });
      }
      return rename(from, to);
    });
    syncBuiltinESMExports();
    try {
      await dryRun();
    } finally {
      mocked.mock.restore();
      syncBuiltinESMExports();
    }

    assert.equal(removed, true);
    assert.equal(await exists(PLAN), true);
    assert.equal(await gitStatus().then((status) => status.includes(".calavera/tmp")), false);
  });
});

test("apply and clean finish when .calavera cannot be listed", unwritableFolder, async () => {
  await inProject(async () => {
    await startManaged();
    await apply();
    await chmod(".calavera", 0o300);
    try {
      await apply();
      await cli(["clean", "--yes"]);
    } finally {
      await chmod(".calavera", 0o755);
    }
  });
});

test(
  "eject --yes keeps a .calavera/tmp/ it cannot read, and the state, and fails",
  unwritableFolder,
  async () => {
    await inProject(async () => {
      await startManaged();
      await apply();
      await mkdir(TMP, { recursive: true });
      await chmod(TMP, 0o000);
      try {
        // Package folders are staged in that folder, so they stay, and the state with them.
        await assert.rejects(cli(["eject", "--yes"]), (error) => {
          const { code, stdout } = /** @type {{ code: number, stdout: string }} */ (error);
          assert.equal(code, 1);
          assert.match(stdout, /Calavera cannot read all of this item \(EACCES\)/);
          return true;
        });

        assert.equal(await exists(TMP), true);
        assert.equal(await exists(".calavera/state.json"), true);
      } finally {
        await chmod(TMP, 0o755);
      }
    });
  },
);

test("a dry run stops when the folder's .gitignore does not keep the plan out of Git", async () => {
  for (const text of ["# mine\n", "*\n!*.json\n", "*\n!apply\\-plan.json\n"]) {
    await inProject(async () => {
      await mkdir(TMP, { recursive: true });
      await writeFile(`${TMP}/.gitignore`, text);

      await assert.rejects(dryRun(), (error) => {
        const { message } = /** @type {Error} */ (error);
        assert.match(message, /does not keep the apply plan out of Git/);
        // Adding a `*` line does not undo a `!` line, so the remedy must not say so.
        const negated = text.includes("\n!");
        assert.equal(message.includes("Add a line with only *"), !negated, message);
        assert.equal(message.includes("Remove the line that starts with !"), negated, message);
        return true;
      });

      assert.equal(await exists(PLAN), false);
      assert.equal(await readFile(`${TMP}/.gitignore`, "utf8"), text);
    });
  }
});

for (const [label, prepare] of /** @type {const} */ ([
  [
    "in a managed project",
    async () => {
      await startManaged();
      await apply();
    },
  ],
  ["in a project without a state", async () => {}],
])) {
  test(`clean without --yes asks before it deletes what an interrupted eject left, ${label}`, async () => {
    await inProject(async () => {
      await prepare();
      await mkdir(`${TMP}/eject-abc123/package`, { recursive: true });

      const running = execFileAsync(process.execPath, [binPath, "clean"]);
      running.child.stdin?.end("n");
      const { stdout } = await running;

      assert.match(stdout, /eject-abc123/);
      assert.match(stdout, /Clean cancelled\./);
      assert.equal(await exists(`${TMP}/eject-abc123`), true);
    });
  });
}

test("clean keeps a folder an eject left that changed while its prompt waited", async () => {
  for (const added of ["notes.md", "package/notes.md"]) {
    await inProject(async () => {
      await mkdir(`${TMP}/eject-abc123/package`, { recursive: true });

      const running = execFileAsync(process.execPath, [binPath, "clean"]);
      await new Promise((resolve) => running.child.stdout?.once("data", resolve));
      await writeFile(`${TMP}/eject-abc123/${added}`, "mine\n");
      running.child.stdin?.end("y");
      const { stdout } = await running;

      assert.match(stdout, /eject-abc123.*changed while the prompt waited.*[Rr]un clean again/);
      assert.doesNotMatch(stdout, /Nothing to clean/);
      assert.equal(await readFile(`${TMP}/eject-abc123/${added}`, "utf8"), "mine\n");
    });
  }
});
