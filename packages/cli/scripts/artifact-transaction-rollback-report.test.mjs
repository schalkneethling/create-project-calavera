// Issue #612, gap 4: a command that rolls back an artifact transaction an interrupted command left
// says what the rollback restored and removed, in its text output, its JSON result, and the result
// of apply_recipe. ADR-0024, Decision 3: a refusal after that rollback says that apply rolled it
// back, not that it stopped before writing anything.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  rolledBackTransactionClause,
  runArtifactCommand,
  writtenFingerprint,
} from "../src/artifact-lifecycle.js";
import { ejectProject, parseArgs } from "../src/index.js";
import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { isolateGitConfiguration } from "./git-isolation.mjs";
import { startManaged } from "./project-snapshot.mjs";
import { removeTemporaryFolderAfter } from "../../../scripts/temporary-folder.mjs";

isolateGitConfiguration({ "init.defaultBranch": "main" });

const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const JOURNAL = ".calavera/artifact-transaction.json";
const ROLLED_BACK =
  "Calavera first rolled back an interrupted artifact transaction, which restored .gitignore, and removed .agents/skills/new.";
const REPORT = { restored: [".gitignore"], removed: [".agents/skills/new"] };

/**
 * Runs `callback` in a new project that holds a minimal recipe and the journal of a transaction an
 * interrupted command left: it replaced `.gitignore`, whose backup holds `node_modules`, and
 * created `.agents/skills/new`.
 *
 * @param {(project: string) => Promise<void>} callback
 * @param {{ recipe?: unknown }} [options]
 */
async function inProjectWithPendingTransaction(callback, { recipe } = {}) {
  const originalDirectory = process.cwd();
  const project = await realpath(await mkdtemp(join(tmpdir(), "calavera-rollback-report-")));
  await removeTemporaryFolderAfter(project, async () => {
    try {
      process.chdir(project);
      await writeFile("package.json", `${JSON.stringify({ name: "fixture", scripts: {} })}\n`);
      await writeFile(
        "calavera.config.json",
        `${JSON.stringify(recipe ?? buildRecipe("minimal", [], "npm"), null, 2)}\n`,
      );
      await callback(project);
    } finally {
      process.chdir(originalDirectory);
    }
  });
}

/** Writes the pending journal into the project in the working directory. */
async function writePendingTransaction() {
  const project = process.cwd();
  const transactionRoot = join(project, ".calavera/.transactions/pending");
  const created = join(project, ".agents/skills/new");
  await mkdir(created, { recursive: true });
  await writeFile(join(created, "SKILL.md"), "# New\n");
  await writeFile(".gitignore", "node_modules\n.calavera/cache/\n");
  await mkdir(join(transactionRoot, "backups"), { recursive: true });
  await writeFile(join(transactionRoot, "backups/0"), "node_modules\n");
  await writeFile(
    JOURNAL,
    `${JSON.stringify({
      schemaVersion: 1,
      transactionRoot,
      operations: [
        {
          staged: join(transactionRoot, "staged/0"),
          target: join(project, ".gitignore"),
          backup: join(transactionRoot, "backups/0"),
          hadTarget: true,
          writtenHash: await writtenFingerprint(join(project, ".gitignore")),
        },
        {
          staged: join(transactionRoot, "staged/1"),
          target: created,
          backup: join(transactionRoot, "backups/1"),
          hadTarget: false,
          writtenHash: await writtenFingerprint(created),
        },
      ],
      createdFolders: [],
    })}\n`,
  );
}

/** @param {string[]} args */
function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 120_000,
  });
}

async function assertRolledBack() {
  assert.equal(await readFile(".gitignore", "utf8"), "node_modules\n");
  await assert.rejects(readFile(".agents/skills/new/SKILL.md"), { code: "ENOENT" });
  await assert.rejects(readFile(JOURNAL), { code: "ENOENT" });
}

test("apply says what it rolled back in its summary and its JSON result", async () => {
  await inProjectWithPendingTransaction(async () => {
    // Apply runs again and again here, and only a managed project keeps its recipe.
    await startManaged();
    await writePendingTransaction();
    const text = runCli(["apply", "--yes", "--no-install"]);
    assert.equal(text.status, 0, `${text.stdout}\n${text.stderr}`);
    assert.ok(`${text.stdout}${text.stderr}`.includes(ROLLED_BACK), text.stdout);
    await assertRolledBack();

    await writePendingTransaction();
    const json = runCli(["apply", "--yes", "--no-install", "--json"]);
    assert.equal(json.status, 0, `${json.stdout}\n${json.stderr}`);
    assert.deepEqual(JSON.parse(json.stdout).rolledBackTransaction, REPORT);

    // Without a pending transaction, the result has no report.
    const again = runCli(["apply", "--yes", "--no-install", "--json"]);
    assert.equal(again.status, 0, `${again.stdout}\n${again.stderr}`);
    assert.equal(Object.hasOwn(JSON.parse(again.stdout), "rolledBackTransaction"), false);
    assert.doesNotMatch(runCli(["apply", "--yes", "--no-install"]).stdout, /rolled back/);
  });
});

test("apply_recipe returns what it rolled back", async () => {
  await inProjectWithPendingTransaction(async () => {
    await startManaged();
    await writePendingTransaction();
    const { result } = await callMcpTool("apply_recipe", {
      recipe: buildRecipe("minimal", [], "npm"),
      noInstall: true,
    });
    assert.deepEqual(result.rolledBackTransaction, REPORT);
    await assertRolledBack();
  });
});

test("artifacts status says what it rolled back in its output and its JSON result", async () => {
  await inProjectWithPendingTransaction(async () => {
    await writePendingTransaction();
    const text = runCli(["artifacts", "status"]);
    assert.equal(text.status, 0, `${text.stdout}\n${text.stderr}`);
    assert.ok(`${text.stdout}${text.stderr}`.includes(ROLLED_BACK), text.stdout);
    await assertRolledBack();

    await writePendingTransaction();
    const json = runCli(["artifacts", "status", "--json"]);
    assert.equal(json.status, 0, `${json.stdout}\n${json.stderr}`);
    assert.deepEqual(JSON.parse(json.stdout).rolledBackTransaction, REPORT);
  });
});

test("an artifacts command that fails after a rollback says what it rolled back", async () => {
  await inProjectWithPendingTransaction(async () => {
    await writePendingTransaction();
    const ran = runCli(["artifacts", "update", "no-such-artifact"]);
    assert.equal(ran.status, 1, ran.stdout);
    assert.ok(ran.stderr.startsWith(`${ROLLED_BACK} `), ran.stderr);
    await assertRolledBack();
  });
});

// The wiring check runs after the rollback, so the refusal of an edited guard block is one that
// would otherwise say that Calavera stopped before writing anything.
test("a refusal after apply rolled back a transaction says so, not that apply wrote nothing", async () => {
  const id = "skill-protected-branch-guard";
  const recipe = {
    ...buildRecipe("minimal", [], "npm"),
    ai: [{ id, inputs: { protectedBranch: "main" } }],
  };
  await inProjectWithPendingTransaction(
    async () => {
      execFileSync("git", ["init", "--quiet", "--initial-branch=main"]);
      await startManaged();
      const registry = stubRegistry(new Map([[id, "0.1.0"]]));
      await callMcpTool("apply_recipe", { recipe, noInstall: true }, registry);
      await writeFile(
        ".vite-hooks/pre-push",
        (await readFile(".vite-hooks/pre-push", "utf8")).replace("pre-push main", "pre-push dev"),
      );
      await writePendingTransaction();

      await assert.rejects(
        callMcpTool("apply_recipe", { recipe, noInstall: true }, registry),
        (/** @type {unknown} */ error) => {
          assert.ok(error instanceof Error);
          assert.ok(
            error.message.startsWith(
              "Apply first rolled back an interrupted artifact transaction, which restored .gitignore, and removed .agents/skills/new. ",
            ),
            error.message,
          );
          assert.match(error.message, /then stopped before writing anything else/);
          assert.doesNotMatch(error.message, /Calavera stopped before writing anything/);
          assert.ok(error.cause instanceof Error);
          assert.match(
            error.cause.message,
            /pre-push: the Calavera block for skill-protected-branch-guard was edited/,
          );
          return true;
        },
      );
      await assertRolledBack();
    },
    { recipe },
  );
});

test("the rollback clause names only the kinds of change the rollback made", () => {
  assert.equal(
    rolledBackTransactionClause({ restored: [".gitignore", ".calavera/state.json"], removed: [] }),
    "rolled back an interrupted artifact transaction, which restored .gitignore and .calavera/state.json",
  );
  assert.equal(
    rolledBackTransactionClause({ restored: [], removed: ["a", "b", "c"] }),
    "rolled back an interrupted artifact transaction, which removed a, b, and c",
  );
  assert.equal(
    rolledBackTransactionClause({ restored: [], removed: [] }),
    "rolled back an interrupted artifact transaction, which changed no project file",
  );
});

test("an artifacts command run in this process returns what it rolled back, and only then", async () => {
  await inProjectWithPendingTransaction(async () => {
    await writePendingTransaction();
    const result = await runArtifactCommand({
      artifactAction: "status",
      config: "calavera.config.json",
    });
    assert.deepEqual(result.rolledBackTransaction, REPORT);
    await assertRolledBack();

    const again = await runArtifactCommand({
      artifactAction: "status",
      config: "calavera.config.json",
    });
    assert.equal(Object.hasOwn(again, "rolledBackTransaction"), false);
  });
});

test("an artifacts command run in this process that fails after a rollback keeps the failure as the cause", async () => {
  await inProjectWithPendingTransaction(async () => {
    await writePendingTransaction();
    await assert.rejects(
      runArtifactCommand({
        artifactAction: "update",
        artifactId: "no-such-artifact",
        config: "calavera.config.json",
      }),
      (/** @type {unknown} */ error) => {
        assert.ok(error instanceof Error);
        assert.ok(error.message.startsWith(`${ROLLED_BACK} `), error.message);
        assert.ok(error.cause instanceof Error);
        assert.equal(error.message, `${ROLLED_BACK} ${error.cause.message}`);
        return true;
      },
    );
    await assertRolledBack();

    // Without a rollback, the failure is not wrapped.
    await assert.rejects(
      runArtifactCommand({
        artifactAction: "update",
        artifactId: "no-such-artifact",
        config: "calavera.config.json",
      }),
      (/** @type {unknown} */ error) => {
        assert.ok(error instanceof Error);
        assert.doesNotMatch(error.message, /rolled back/);
        return true;
      },
    );
  });
});

// #612 review, finding 1: apply rolls back before it reads the state and .gitignore (ADR-0024,
// Decision 3), so the files it then writes start from what the rollback restored. Here apply
// rewrites .gitignore to remove its recorded `artifact-cache` block, because the recipe selects no
// artifact, and the transaction's own line must not come back with it.
test("apply plans from the files the rollback restored, so the restore lasts", async () => {
  await inProjectWithPendingTransaction(async (project) => {
    const block =
      "# calavera:artifact-cache:start\n.calavera/cache/\n# calavera:artifact-cache:end\n";
    await mkdir(".calavera", { recursive: true });
    await writeFile(
      ".calavera/state.json",
      `${JSON.stringify({
        version: 1,
        gitignoreBlocks: [{ integration: "artifact-cache", lines: [".calavera/cache/"] }],
      })}\n`,
    );
    const transactionRoot = join(project, ".calavera/.transactions/pending");
    await mkdir(join(transactionRoot, "backups"), { recursive: true });
    await writeFile(".gitignore", `node_modules\n.calavera/cache/\n${block}`);
    await writeFile(join(transactionRoot, "backups/0"), `node_modules\n${block}`);
    await writeFile(
      JOURNAL,
      `${JSON.stringify({
        schemaVersion: 1,
        transactionRoot,
        operations: [
          {
            staged: join(transactionRoot, "staged/0"),
            target: join(project, ".gitignore"),
            backup: join(transactionRoot, "backups/0"),
            hadTarget: true,
            writtenHash: await writtenFingerprint(join(project, ".gitignore")),
          },
        ],
        createdFolders: [],
      })}\n`,
    );

    const ran = runCli(["apply", "--yes", "--no-install"]);

    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
    assert.ok(
      `${ran.stdout}${ran.stderr}`.includes(
        "Calavera first rolled back an interrupted artifact transaction, which restored .gitignore.",
      ),
      ran.stdout,
    );
    assert.equal(await readFile(".gitignore", "utf8"), "node_modules\n");
  });
});

// #612 review, finding 4: eject rolls back a pending transaction as every artifacts command does,
// and reports it the same way, in its message and its JSON result.
test("eject says what it rolled back in its message and its JSON result", async () => {
  await inProjectWithPendingTransaction(async () => {
    await writePendingTransaction();
    const text = runCli(["eject", "--yes"]);
    assert.equal(text.status, 0, `${text.stdout}\n${text.stderr}`);
    assert.ok(
      text.stdout.includes(
        "eject first rolled back an interrupted artifact transaction, which restored .gitignore, and removed .agents/skills/new.",
      ),
      text.stdout,
    );
    await assertRolledBack();
  });
  await inProjectWithPendingTransaction(async () => {
    await writePendingTransaction();
    const json = runCli(["eject", "--yes", "--json"]);
    assert.equal(json.status, 0, `${json.stdout}\n${json.stderr}`);
    const result = JSON.parse(json.stdout);
    assert.deepEqual(result.folders[0].rolledBackTransaction, REPORT);
    assert.match(result.message, /^eject first rolled back an interrupted artifact transaction, /);

    // Without a pending transaction, the result has no report and the message none.
    await writeFile(
      "calavera.config.json",
      `${JSON.stringify(buildRecipe("minimal", [], "npm"), null, 2)}\n`,
    );
    const again = JSON.parse(runCli(["eject", "--yes", "--json"]).stdout);
    assert.equal(Object.hasOwn(again.folders[0], "rolledBackTransaction"), false);
    assert.doesNotMatch(again.message, /rolled back/);
  });
});

// An eject whose plan fails after it rolled back a transaction says first what the rollback
// changed, and keeps the failure as the cause. Here eject cannot parse .mcp.json.
test("eject that stops after a rollback says what it rolled back, and keeps the cause", async () => {
  await inProjectWithPendingTransaction(async () => {
    await writePendingTransaction();
    await writeFile(".mcp.json", "{ not json");

    await assert.rejects(
      ejectProject(parseArgs(["eject", "--yes"]), { interactive: false }),
      (/** @type {unknown} */ error) => {
        assert.ok(error instanceof Error);
        assert.ok(error.cause instanceof Error);
        assert.match(error.cause.message, /\.mcp\.json/);
        assert.equal(
          error.message,
          `eject first rolled back an interrupted artifact transaction, which restored .gitignore, and removed .agents/skills/new. ${error.cause.message}`,
        );
        return true;
      },
    );
    await assertRolledBack();
  });
});

test("eject names the folder of each rollback in a workspace", async () => {
  await inProjectWithPendingTransaction(async (project) => {
    await writeFile("package.json", '{ "name": "fixture", "workspaces": ["packages/*"] }\n');
    for (const member of ["app", "lib"]) {
      const folder = join(project, "packages", member);
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, "package.json"), "{}\n");
      process.chdir(folder);
      if (member === "app") await writePendingTransaction();
    }
    process.chdir(project);
    await writePendingTransaction();
    const result = await ejectProject(parseArgs(["eject", "--yes"]), { interactive: false });
    /** @param {string} name */
    const rolledBackIn = (name) =>
      ROLLED_BACK.replace("Calavera", "eject").replace(/\.$/, ` (in ${name}).`);
    const inApp = rolledBackIn("packages/app");
    assert.ok(
      result.message.startsWith(`${inApp} ${rolledBackIn("the workspace root")} Removed`),
      result.message,
    );
    assert.deepEqual(
      result.folders.map(({ directory, rolledBackTransaction }) => [
        directory,
        rolledBackTransaction,
      ]),
      [
        ["packages/app", REPORT],
        [".", REPORT],
      ],
    );

    // A recovery that fails names its folder too, and what was rolled back before it.
    for (const member of ["app", "lib"]) {
      process.chdir(join(project, "packages", member));
      await writePendingTransaction();
    }
    await writeFile(JOURNAL, "{bad");
    process.chdir(project);
    await assert.rejects(
      ejectProject(parseArgs(["eject", "--yes"]), { interactive: false }),
      (/** @type {Error} */ error) =>
        error.message.startsWith(
          `${inApp} In packages/lib: eject stopped before removing anything, because recovering`,
        ),
    );
  });
});
