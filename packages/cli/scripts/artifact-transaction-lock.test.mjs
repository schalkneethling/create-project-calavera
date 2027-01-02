// Issue #611: two Calavera processes on the same project must not overwrite or roll back each
// other's artifact transaction. A command that changes artifacts holds
// `.calavera/artifact-transaction.lock`, which names its process. Another command stops while that
// process runs, and takes the lock over once the process has ended, so an interrupted transaction
// is still recovered. The journal is created exclusively, so a commit never replaces one.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fsPromises, {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { readFileSync, readlinkSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  commitArtifactTransaction,
  recoverArtifactTransaction,
  runArtifactCommand,
  takeOverEndedLock,
  withArtifactTransactionLock,
  writtenFingerprint,
} from "../src/artifact-lifecycle.js";
import {
  agentBootstrap,
  applyRecipeObject,
  doctor,
  ejectProject,
  parseArgs,
} from "../src/index.js";
import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import { textHash } from "../src/utils/hash.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { snapshotDirectory, startManaged } from "./project-snapshot.mjs";
import { removeTemporaryFolderAfter } from "../../../scripts/temporary-folder.mjs";

const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const JOURNAL = ".calavera/artifact-transaction.json";
const LOCK = ".calavera/artifact-transaction.lock";
const STARTED_AT = "2026-11-30T08:00:00.000Z";

/**
 * Runs `callback` in a new temporary project that holds a package.json and a minimal recipe.
 *
 * @param {(project: string) => Promise<void>} callback
 */
async function inProject(callback) {
  const originalDirectory = process.cwd();
  const project = await realpath(await mkdtemp(join(tmpdir(), "calavera-transaction-lock-")));
  await removeTemporaryFolderAfter(project, async () => {
    try {
      process.chdir(project);
      await writeFile("package.json", `${JSON.stringify({ name: "fixture", scripts: {} })}\n`);
      await writeFile(
        "calavera.config.json",
        `${JSON.stringify(buildRecipe("minimal", [], "npm"), null, 2)}\n`,
      );
      await callback(project);
    } finally {
      process.chdir(originalDirectory);
    }
  });
}

/**
 * Runs `callback` in a project as `inProject` makes it, with a pending artifact transaction: its
 * journal records that it moved a new skill into `.agents/skills/new`, so a rollback removes that
 * folder.
 *
 * @param {(project: string) => Promise<void>} callback
 */
async function inProjectWithPendingTransaction(callback) {
  await inProject(async (project) => {
    const transactionRoot = join(project, ".calavera/.transactions/pending");
    const target = join(project, ".agents/skills/new");
    await mkdir(target, { recursive: true });
    await writeFile(join(target, "SKILL.md"), "# New\n");
    await mkdir(transactionRoot, { recursive: true });
    await writeFile(
      JOURNAL,
      `${JSON.stringify({
        schemaVersion: 1,
        transactionRoot,
        operations: [
          {
            staged: join(transactionRoot, "staged"),
            target,
            backup: join(transactionRoot, "backups/0"),
            hadTarget: false,
            writtenHash: await writtenFingerprint(target),
          },
        ],
      })}\n`,
    );
    await callback(project);
  });
}

/** This process's process ID namespace on Linux, or null where there is none to read. */
function pidNamespace() {
  try {
    return readlinkSync("/proc/self/ns/pid");
  } catch {
    return null;
  }
}

/**
 * The text of a lock that process `pid` holds on this computer, with `fields` replacing any of its
 * fields.
 *
 * @param {number} pid
 * @param {Record<string, unknown>} [fields]
 */
function lockText(pid, fields = {}) {
  return `${JSON.stringify({
    pid,
    hostname: hostname(),
    platform: process.platform,
    pidNamespace: pidNamespace(),
    startedAt: STARTED_AT,
    ...fields,
  })}\n`;
}

/**
 * Writes the lock as the command of process `pid` would hold it.
 *
 * @param {number} pid
 * @param {string} [host]
 * @param {string} [startedAt]
 */
async function writeLock(pid, host = hostname(), startedAt = STARTED_AT) {
  const text = lockText(pid, { hostname: host, startedAt });
  await mkdir(".calavera", { recursive: true });
  await writeFile(LOCK, text);
  return text;
}

/** A process that keeps running until the test kills it. */
async function liveProcess() {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    stdio: "ignore",
  });
  await once(child, "spawn");
  return {
    pid: /** @type {number} */ (child.pid),
    [Symbol.asyncDispose]: async () => {
      child.kill();
      if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
    },
  };
}

/** The process ID of a process that has ended. */
function endedProcessId() {
  const child = spawnSync(process.execPath, ["-e", ""]);
  return child.pid;
}

/** @param {string} path */
async function exists(path) {
  try {
    await readFile(path);
    return true;
  } catch {
    return false;
  }
}

/** @param {string[]} args */
function runCli(args) {
  return spawnSync(process.execPath, [cliPath, ...args], {
    stdio: ["ignore", "pipe", "pipe"],
    encoding: "utf8",
    timeout: 120_000,
  });
}

/**
 * Asserts that `message` refuses because process `pid` holds the lock, names the lock and the
 * journal, and gives both remedies.
 *
 * @param {string} message
 * @param {number} pid
 * @param {string} [startedAt] When the holder took the lock.
 */
function assertLiveRefusal(message, pid, startedAt = STARTED_AT) {
  assert.match(message, new RegExp(`process ${pid}\\b`));
  assert.ok(message.includes(`since ${startedAt}`), message);
  assert.ok(message.includes(LOCK), message);
  assert.ok(message.includes(JOURNAL), message);
  assert.match(message, /Wait for that command to finish/);
  assert.match(message, /If no Calavera command is running in this project, remove/);
}

/**
 * Asserts that `message` refuses because another call in this process holds the lock, which it
 * says instead of calling this process another command, and gives both remedies.
 *
 * @param {string} message
 * @param {string} startedAt When the other call took the lock.
 */
function assertSameProcessRefusal(message, startedAt) {
  assert.ok(
    message.startsWith(`Another call in this Calavera process, process ${process.pid}, has held `),
    message,
  );
  assert.ok(message.includes(`since ${startedAt}`), message);
  assert.ok(message.includes(LOCK), message);
  assert.ok(message.includes(JOURNAL), message);
  assert.match(message, /Wait for that call to finish/);
  assert.match(message, /If no Calavera command is running in this project, remove/);
}

test("recovery leaves a transaction alone while another live process holds the lock", async () => {
  await inProjectWithPendingTransaction(async () => {
    await using owner = await liveProcess();
    await writeLock(owner.pid);
    const before = await snapshotDirectory();

    await assert.rejects(recoverArtifactTransaction(), (error) => {
      assert.ok(error instanceof Error);
      assertLiveRefusal(error.message, owner.pid);
      return true;
    });

    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("recovery leaves a transaction alone while another call in this process holds the lock", async () => {
  // As two MCP tool calls in one server process would: the lock names this process, but this
  // call did not take it.
  await inProjectWithPendingTransaction(async () => {
    const startedAt = new Date().toISOString();
    await writeLock(process.pid, hostname(), startedAt);
    const before = await snapshotDirectory();

    await assert.rejects(recoverArtifactTransaction(), (error) => {
      assert.ok(error instanceof Error);
      assertSameProcessRefusal(error.message, startedAt);
      return true;
    });

    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("a call that holds the lock recovers inside it, while a concurrent call in this process stops", async () => {
  await inProjectWithPendingTransaction(async () => {
    const before = await snapshotDirectory();
    /** @type {() => void} */
    let finish = () => {};
    const holding = new Promise((resolve) => {
      finish = resolve;
    });
    /** @type {() => void} */
    let started = () => {};
    const holds = new Promise((resolve) => {
      started = resolve;
    });
    const holder = withArtifactTransactionLock(async () => {
      started();
      await holding;
      // The chain that holds the lock takes it again without stopping, and rolls back.
      await recoverArtifactTransaction();
    });
    await holds;

    const { startedAt } = JSON.parse(await readFile(LOCK, "utf8"));
    await assert.rejects(recoverArtifactTransaction(), (error) => {
      assert.ok(error instanceof Error);
      assertSameProcessRefusal(error.message, startedAt);
      return true;
    });
    const { [LOCK]: lock, ...rest } = await snapshotDirectory();
    assert.ok(lock, "the holder's lock is in place");
    assert.deepEqual(rest, before);

    finish();
    await holder;
    assert.equal(await exists(".agents/skills/new/SKILL.md"), false);
    assert.equal(await exists(JOURNAL), false);
    assert.equal(await exists(LOCK), false);
  });
});

test(
  "recovery leaves a transaction alone when the lock's process exists but cannot be signaled",
  {
    // Process 1 belongs to another user, so `process.kill(1, 0)` fails with EPERM, which means the
    // process exists. Windows has no process 1, and root may signal it.
    skip: process.platform === "win32" || process.getuid?.() === 0,
  },
  async () => {
    await inProjectWithPendingTransaction(async () => {
      await writeLock(1);
      const before = await snapshotDirectory();

      await assert.rejects(recoverArtifactTransaction(), (error) => {
        assert.ok(error instanceof Error);
        assertLiveRefusal(error.message, 1);
        return true;
      });

      assert.deepEqual(await snapshotDirectory(), before);
    });
  },
);

test("recovery leaves a transaction alone when the lock names a process on another computer", async () => {
  // A process ID means nothing on another computer, or in a container that shares the project, so
  // the lock counts as live even though no process here has that ID.
  await inProjectWithPendingTransaction(async () => {
    const pid = endedProcessId();
    await writeLock(pid, `${hostname()}-elsewhere`);
    const before = await snapshotDirectory();

    await assert.rejects(recoverArtifactTransaction(), (error) => {
      assert.ok(error instanceof Error);
      assert.match(
        error.message,
        new RegExp(`process ${pid} on another computer, container, or operating system`),
      );
      // The host name the lock records, quoted, so the person can find that command.
      assert.ok(
        error.message.includes(`with the host name ${JSON.stringify(`${hostname()}-elsewhere`)}`),
        error.message,
      );
      assert.ok(error.message.includes(LOCK), error.message);
      return true;
    });

    assert.deepEqual(await snapshotDirectory(), before);
  });
});

for (const [name, fields] of [
  // As WSL beside Windows, which shares the Windows computer name.
  ["another operating system with this host name", { platform: `${process.platform}-elsewhere` }],
  // As a container or sandbox that shares the host's name but not its processes.
  ["another process ID namespace with this host name", { pidNamespace: "pid:[1]" }],
]) {
  test(`recovery leaves a transaction alone when the lock names a process in ${name}`, async () => {
    await inProjectWithPendingTransaction(async () => {
      const pid = endedProcessId();
      await mkdir(".calavera", { recursive: true });
      await writeFile(LOCK, lockText(pid, fields));
      const before = await snapshotDirectory();

      await assert.rejects(recoverArtifactTransaction(), (error) => {
        assert.ok(error instanceof Error);
        assert.match(
          error.message,
          new RegExp(`process ${pid} on another computer, container, or operating system`),
        );
        return true;
      });

      assert.deepEqual(await snapshotDirectory(), before);
    });
  });
}

test("a lock that names this process ID in another namespace is live, though it predates this process", async () => {
  // Two containers that share a host name each run their command as process 1.
  await inProjectWithPendingTransaction(async () => {
    await mkdir(".calavera", { recursive: true });
    await writeFile(LOCK, lockText(process.pid, { pidNamespace: "pid:[1]" }));
    const before = await snapshotDirectory();

    await assert.rejects(
      recoverArtifactTransaction(),
      /on another computer, container, or operating system/,
    );

    assert.deepEqual(await snapshotDirectory(), before);
  });
});

/** @param {Record<string, unknown>} fields */
const lockWith = (fields) => lockText(12345, fields);

/** @param {string} field */
const lockWithout = (field) => {
  const lock = JSON.parse(lockText(12345));
  delete lock[field];
  return `${JSON.stringify(lock)}\n`;
};

for (const [name, text] of [
  ["is not JSON", "not json\n"],
  ["is null", "null\n"],
  ["is a number", "12345\n"],
  ["names process 0, which would signal this process group", lockWith({ pid: 0 })],
  ["names a negative process", lockWith({ pid: -1 })],
  ["names a process that is not a whole number", lockWith({ pid: 1.5 })],
  ["names a process as text", lockWith({ pid: "12345" })],
  ["names no process", lockWithout("pid")],
  ["names no host", lockWithout("hostname")],
  ["names a host that is not text", lockWith({ hostname: 7 })],
  ["names no operating system", lockWithout("platform")],
  ["names an operating system that is not text", lockWith({ platform: 7 })],
  ["names no process ID namespace", lockWithout("pidNamespace")],
  ["names a process ID namespace that is neither text nor null", lockWith({ pidNamespace: 7 })],
  ["names no start time", lockWithout("startedAt")],
  ["names a start time that is not text", lockWith({ startedAt: 7 })],
  ["names a start time that is not a date", lockWith({ startedAt: "yesterday" })],
]) {
  test(`recovery leaves a transaction alone when the lock ${name}`, async () => {
    await inProjectWithPendingTransaction(async () => {
      await writeFile(LOCK, text);
      const before = await snapshotDirectory();

      await assert.rejects(recoverArtifactTransaction(), (error) => {
        assert.ok(error instanceof Error);
        assert.ok(
          error.message.startsWith(`${LOCK} does not name the Calavera command that holds it`),
          error.message,
        );
        assert.match(error.message, /If no Calavera command is running in this project, remove/);
        // The parse error stays as the cause, so the failure is still diagnosable.
        assert.equal(error.cause !== undefined, text === "not json\n");
        return true;
      });

      assert.deepEqual(await snapshotDirectory(), before);
    });
  });
}

test("recovery takes over the lock of a process that has ended, rolls back, and says so", async (t) => {
  await inProjectWithPendingTransaction(async () => {
    const warn = t.mock.method(console, "warn", () => {});
    const pid = endedProcessId();
    await writeLock(pid);

    await recoverArtifactTransaction();

    assert.equal(await exists(".agents/skills/new/SKILL.md"), false);
    assert.equal(await exists(JOURNAL), false);
    assert.equal(await exists(LOCK), false);
    // #606: the rollback removes the transactions folder it emptied.
    assert.deepEqual(await readdir(".calavera"), []);
    const warnings = warn.mock.calls.map(({ arguments: args }) => args.join(" "));
    assert.equal(warnings.length, 1, warnings.join("\n"));
    assert.match(warnings[0], new RegExp(`Process ${pid}, which started a Calavera command`));
    assert.ok(warnings[0].includes(LOCK), warnings[0]);
  });
});

test("a commit refuses to replace a journal it did not create, and moves nothing", async () => {
  await inProjectWithPendingTransaction(async (project) => {
    const root = join(project, ".calavera/.transactions/second");
    const staged = join(root, "staged.txt");
    await mkdir(root, { recursive: true });
    await writeFile(staged, "staged\n");
    const before = await snapshotDirectory();

    await assert.rejects(
      commitArtifactTransaction(root, [{ staged, target: join(project, ".agents/skills/other") }]),
      (error) => {
        assert.ok(error instanceof Error);
        assert.ok(
          error.message.startsWith(
            `Calavera did not start the artifact transaction, because ${JOURNAL} already records one that this command did not create.`,
          ),
          error.message,
        );
        return true;
      },
    );

    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("an artifacts command stops while another process holds the lock, and changes nothing", async () => {
  await inProjectWithPendingTransaction(async () => {
    await using owner = await liveProcess();
    await writeLock(owner.pid);
    const before = await snapshotDirectory();

    const ran = runCli(["artifacts", "install"]);

    assert.equal(ran.status, 1, ran.stdout);
    assertLiveRefusal(ran.stderr, owner.pid);
    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("artifacts status run in this process stops at a pending transaction while another process holds the lock", async () => {
  await inProjectWithPendingTransaction(async () => {
    await using owner = await liveProcess();
    await writeLock(owner.pid);
    const before = await snapshotDirectory();

    await assert.rejects(
      runArtifactCommand({ artifactAction: "status", config: "calavera.config.json" }),
      (error) => {
        assert.ok(error instanceof Error);
        assertLiveRefusal(error.message, owner.pid);
        return true;
      },
    );
    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("apply stops while another process holds the lock, and changes nothing", async () => {
  await inProjectWithPendingTransaction(async () => {
    await using owner = await liveProcess();
    await writeLock(owner.pid);
    const before = await snapshotDirectory();

    const ran = runCli(["apply", "--yes", "--no-install", "--json"]);

    assert.equal(ran.status, 1, ran.stdout);
    assertLiveRefusal(`${ran.stdout}${ran.stderr}`, owner.pid);
    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("apply --dry-run names the live command instead of asking for a recovery", async () => {
  await inProjectWithPendingTransaction(async () => {
    await using owner = await liveProcess();
    await writeLock(owner.pid);
    const before = await snapshotDirectory();

    await assert.rejects(
      applyRecipeObject(buildRecipe("minimal", [], "npm"), {
        dryRun: true,
        json: true,
        noInstall: true,
        assumeYes: true,
        config: "calavera.config.json",
      }),
      (error) => {
        assert.ok(error instanceof Error);
        assertLiveRefusal(error.message, owner.pid);
        return true;
      },
    );
    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("apply_recipe stops while another process holds the lock, and changes nothing", async () => {
  await inProjectWithPendingTransaction(async () => {
    await using owner = await liveProcess();
    await writeLock(owner.pid);
    const before = await snapshotDirectory();

    await assert.rejects(
      callMcpTool("apply_recipe", {
        recipe: buildRecipe("minimal", [], "npm"),
        noInstall: true,
      }),
      (error) => {
        assert.ok(error instanceof Error);
        assertLiveRefusal(error.message, owner.pid);
        return true;
      },
    );
    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("apply recovers the transaction of a command that ended, and releases the lock", async () => {
  await inProjectWithPendingTransaction(async () => {
    const pid = endedProcessId();
    await writeLock(pid);

    const ran = runCli(["apply", "--yes", "--no-install", "--json"]);

    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
    assert.match(ran.stderr, new RegExp(`Process ${pid}, which started a Calavera command`));
    assert.equal(await exists(".agents/skills/new/SKILL.md"), false);
    assert.equal(await exists(JOURNAL), false);
    assert.equal(await exists(LOCK), false);
  });
});

/** A managed file that the recipe no longer selects, with its record, so clean removes it. */
async function writeStaleFile() {
  const text = "stale\n";
  await writeFile("stale.txt", text);
  await mkdir(".calavera", { recursive: true });
  await writeFile(
    ".calavera/state.json",
    `${JSON.stringify({
      managed: true,
      files: ["stale.txt"],
      managedFiles: [{ path: "stale.txt", hash: textHash(text) }],
    })}\n`,
  );
}

// Without a journal, only the lock that apply and the artifacts commands hold for their whole run
// stops them: no recovery runs, so nothing else would.
for (const { name, run } of [
  {
    name: "artifacts install",
    run: async () => {
      const ran = runCli(["artifacts", "install"]);
      assert.equal(ran.status, 1, ran.stdout);
      return ran.stderr;
    },
  },
  {
    name: "artifacts doctor --check-updates, which records the cache block",
    run: async () => {
      const ran = runCli(["artifacts", "doctor", "--check-updates"]);
      assert.equal(ran.status, 1, ran.stdout);
      return ran.stderr;
    },
  },
  {
    name: "apply",
    run: async () => {
      const ran = runCli(["apply", "--yes", "--no-install", "--json"]);
      assert.equal(ran.status, 1, ran.stdout);
      return `${ran.stdout}${ran.stderr}`;
    },
  },
  ...["clean", "eject", "agent-init"].map((command) => ({
    name: command,
    run: async () => {
      const ran = runCli([command, "--yes", "--json"]);
      assert.equal(ran.status, 1, ran.stdout);
      return `${ran.stdout}${ran.stderr}`;
    },
  })),
  {
    name: "apply_recipe",
    run: async () => {
      try {
        await callMcpTool("apply_recipe", {
          recipe: buildRecipe("minimal", [], "npm"),
          noInstall: true,
        });
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
      assert.fail("apply_recipe did not stop");
    },
  },
]) {
  test(`${name} stops while another process holds the lock without a journal, and changes nothing`, async () => {
    await inProject(async () => {
      await using owner = await liveProcess();
      await writeStaleFile();
      await writeLock(owner.pid);
      const before = await snapshotDirectory();

      assertLiveRefusal(await run(), owner.pid);

      assert.deepEqual(await snapshotDirectory(), before);
    });
  });
}

test("a command leaves a lock that another command replaced while it ran", async () => {
  await inProject(async () => {
    const replaced = lockText(1);

    await withArtifactTransactionLock(async () => {
      await writeFile(LOCK, replaced);
    });

    assert.equal(await readFile(LOCK, "utf8"), replaced);
  });
});

test("a command that creates .calavera for the lock removes it again when it changes nothing", async () => {
  await inProject(async () => {
    const before = await snapshotDirectory();

    await withArtifactTransactionLock(async () => {
      assert.ok(await exists(LOCK));
    });

    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("a command that exits while it holds the lock, as a cancelled prompt does, removes the lock", async () => {
  await inProject(async () => {
    const lifecycle = new URL("../src/artifact-lifecycle.js", import.meta.url).href;
    const ran = spawnSync(
      process.execPath,
      [
        "--input-type=module",
        "-e",
        `const { withArtifactTransactionLock } = await import(${JSON.stringify(lifecycle)});
await withArtifactTransactionLock(async () => process.exit(0));`,
      ],
      { encoding: "utf8" },
    );

    assert.equal(ran.status, 0, ran.stderr);
    assert.deepEqual(await readdir("."), ["calavera.config.json", "package.json"].sort());
  });
});

test("a lock that names this process but predates it is an ended command's, and is taken over", async (t) => {
  // As in a container where every command runs as process 1.
  await inProjectWithPendingTransaction(async () => {
    const warn = t.mock.method(console, "warn", () => {});
    await writeLock(process.pid);
    const earlier = JSON.parse(await readFile(LOCK, "utf8"));
    assert.ok(Date.parse(earlier.startedAt) < performance.timeOrigin);

    await recoverArtifactTransaction();

    assert.equal(await exists(".agents/skills/new/SKILL.md"), false);
    assert.equal(await exists(LOCK), false);
    assert.equal(warn.mock.callCount(), 1);
  });
});

test("taking over an ended lock leaves a lock another command took in the meantime", async () => {
  await inProject(async () => {
    await mkdir(".calavera");
    const ended = lockText(endedProcessId());
    const taken = lockText(process.pid, { startedAt: new Date().toISOString() });
    await writeFile(LOCK, taken);

    assert.equal(await takeOverEndedLock(join(process.cwd(), LOCK), { text: ended }), false);

    assert.equal(await readFile(LOCK, "utf8"), taken);
    assert.deepEqual(await readdir(".calavera"), ["artifact-transaction.lock"]);
  });
});

/**
 * Makes every `link` call fail with `code`, as on a file system without hard links, until the test
 * ends, and returns the mock.
 *
 * @param {import("node:test").TestContext} t
 * @param {string} code
 */
function failLinks(t, code) {
  const mock = t.mock.method(fsPromises, "link", async () => {
    throw Object.assign(new Error(`${code}, link`), { code });
  });
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
  return mock;
}

for (const code of ["EPERM", "ENOTSUP", "EOPNOTSUPP", "ENOSYS", "EISDIR"]) {
  test(`when link fails with ${code}, the lock and the journal are still created exclusively`, async (t) => {
    await inProjectWithPendingTransaction(async (project) => {
      const link = failLinks(t, code);
      const journal = await readFile(JOURNAL, "utf8");
      const root = join(project, ".calavera/.transactions/second");
      const staged = join(root, "staged.txt");
      await mkdir(root, { recursive: true });
      await writeFile(staged, "staged\n");

      // The lock is created, so the commit reaches the journal, which it refuses to replace.
      await assert.rejects(
        commitArtifactTransaction(root, [
          { staged, target: join(project, ".agents/skills/other") },
        ]),
        /already records one that this command did not create/,
      );
      assert.equal(link.mock.callCount(), 2);
      assert.equal(await readFile(JOURNAL, "utf8"), journal);
      assert.deepEqual((await readdir(".calavera")).sort(), [
        ".transactions",
        "artifact-transaction.json",
      ]);
    });
  });
}

test("when link fails for another reason, the command stops with that error and leaves no lock", async (t) => {
  await inProject(async () => {
    failLinks(t, "EACCES");

    await assert.rejects(
      withArtifactTransactionLock(async () => {}),
      { code: "EACCES" },
    );

    assert.deepEqual((await readdir(".")).sort(), ["calavera.config.json", "package.json"]);
  });
});

test("a command that cannot take the lock after three tries stops and removes the .calavera it created", async (t) => {
  await inProject(async () => {
    // Each try finds the path taken, and the lock gone by the time it reads it.
    failLinks(t, "EEXIST");

    await assert.rejects(
      withArtifactTransactionLock(async () => {}),
      {
        message:
          "Calavera could not take .calavera/artifact-transaction.lock, because other Calavera commands kept taking it, so this command stopped before changing anything. Wait for the other Calavera commands in this project to finish, then run this command again. If no Calavera command is running in this project, remove .calavera/artifact-transaction.lock, and the next Calavera command that changes the project rolls back any artifact transaction left in .calavera/artifact-transaction.json.",
      },
    );

    assert.deepEqual((await readdir(".")).sort(), ["calavera.config.json", "package.json"]);
  });
});

test("a command keeps an empty .calavera that it did not create", async (t) => {
  await inProject(async () => {
    await mkdir(".calavera");

    await withArtifactTransactionLock(async () => {});
    assert.deepEqual(await readdir(".calavera"), []);

    failLinks(t, "EEXIST");
    await assert.rejects(
      withArtifactTransactionLock(async () => {}),
      /could not take/,
    );
    assert.deepEqual(await readdir(".calavera"), []);
  });
});

test("a command finishes when the lock is already gone as it releases it", async (t) => {
  await inProject(async () => {
    const warn = t.mock.method(console, "warn", () => {});
    await mkdir(".calavera");
    const result = await withArtifactTransactionLock(async () => {
      await rm(LOCK);
      return "done";
    });

    assert.equal(result, "done");
    assert.deepEqual(await readdir(".calavera"), []);
    // A lock that is already gone is not a failure to remove it.
    assert.equal(warn.mock.callCount(), 0);
  });
});

test("a command keeps the .calavera it created for the lock when it wrote something into it", async (t) => {
  await inProject(async () => {
    const warn = t.mock.method(console, "warn", () => {});

    await withArtifactTransactionLock(async () => {
      await writeFile(".calavera/state.json", "{}\n");
    });

    assert.deepEqual(await readdir(".calavera"), ["state.json"]);
    assert.equal(warn.mock.callCount(), 0);
  });
});

test(
  "a lock that cannot be removed is reported after the command, and with its failure",
  {
    // Windows does not stop a read through file permissions.
    skip: process.platform === "win32" || process.getuid?.() === 0,
  },
  async (t) => {
    await inProject(async () => {
      const warn = t.mock.method(console, "warn", () => {});

      const result = await withArtifactTransactionLock(async () => {
        await chmod(LOCK, 0o000);
        return "done";
      });

      assert.equal(result, "done");
      assert.equal(warn.mock.callCount(), 1);
      const warning = warn.mock.calls[0].arguments.join(" ");
      assert.ok(warning.includes(`Calavera could not remove ${LOCK}: `), warning);
      assert.ok(
        warning.endsWith(
          "The next Calavera command in this project takes it over once this command has ended.",
        ),
        warning,
      );
      await chmod(LOCK, 0o644);
      await rm(LOCK);

      const failure = new Error("the command failed");
      await assert.rejects(
        withArtifactTransactionLock(async () => {
          await chmod(LOCK, 0o000);
          throw failure;
        }),
        (error) => {
          assert.ok(error instanceof AggregateError);
          assert.equal(error.cause, failure);
          assert.equal(error.errors[0], failure);
          assert.equal(error.errors[1].code, "EACCES");
          assert.ok(
            error.message.startsWith(`the command failed Removing ${LOCK} also failed: `),
            error.message,
          );
          assert.ok(error.message.endsWith("once this command has ended."), error.message);
          return true;
        },
      );
      await chmod(LOCK, 0o644);
    });
  },
);

test("taking over an ended lock stops with the error that removing it fails with", async (t) => {
  await inProject(async () => {
    await mkdir(".calavera");
    const ended = lockText(endedProcessId());
    await writeFile(LOCK, ended);
    replaceFsMethod(t, "rm", async (original, ...args) => {
      if (String(args[0]).endsWith(LOCK)) {
        throw Object.assign(new Error("EACCES, unlink"), { code: "EACCES" });
      }
      return original(...args);
    });

    await assert.rejects(takeOverEndedLock(join(process.cwd(), LOCK), { text: ended }), {
      code: "EACCES",
    });

    assert.equal(await readFile(LOCK, "utf8"), ended);
    // The claim is removed, so the next command can try again.
    assert.deepEqual(await readdir(".calavera"), ["artifact-transaction.lock"]);
  });
});

test("only one command takes over an ended lock: another command's claim stops this one", async () => {
  await inProject(async () => {
    await mkdir(".calavera");
    const ended = lockText(endedProcessId());
    await writeFile(LOCK, ended);
    const claim = `${LOCK}.${createHash("sha256").update(ended).digest("hex")}.takeover`;
    await writeFile(claim, "4242\n");

    assert.equal(await takeOverEndedLock(join(process.cwd(), LOCK), { text: ended }), false);

    assert.equal(await readFile(LOCK, "utf8"), ended);
    assert.equal(await readFile(claim, "utf8"), "4242\n");
  });
});

test("a claim that an ended takeover left stops commands with the remedy to remove the lock", async () => {
  await inProjectWithPendingTransaction(async () => {
    const endedPid = endedProcessId();
    const ended = await writeLock(endedPid);
    const claim = `${LOCK}.${createHash("sha256").update(ended).digest("hex")}.takeover`;
    await writeFile(claim, "1\n");
    const before = await snapshotDirectory();

    // Review of #1440: no other command is running, so the message names the ended process and
    // the claim its unfinished takeover left, instead of saying other commands kept taking it.
    await assert.rejects(recoverArtifactTransaction(), (/** @type {Error} */ error) => {
      assert.doesNotMatch(error.message, /kept taking it/);
      assert.match(
        error.message,
        new RegExp(`process ${endedPid}, which started a Calavera command at `),
      );
      assert.ok(error.message.includes(claim), error.message);
      assert.match(error.message, /If no Calavera command is running in this project, remove/);
      return true;
    });
    assert.deepEqual(await snapshotDirectory(), before);

    // Removing the lock and the claim, as the message says, lets the next command recover and
    // leaves neither behind.
    await rm(LOCK);
    await rm(claim);
    await recoverArtifactTransaction();
    assert.equal(await exists(".agents/skills/new/SKILL.md"), false);
    assert.equal(await exists(LOCK), false);
    assert.equal(await exists(claim), false);
  });
});

test("taking over a lock that is already gone takes nothing over", async () => {
  await inProject(async () => {
    await mkdir(".calavera");

    assert.equal(await takeOverEndedLock(join(process.cwd(), LOCK), { text: "" }), false);

    assert.deepEqual(await readdir(".calavera"), []);
  });
});

test("apply --dry-run asks for a recovery when no running command holds the lock", async () => {
  await inProjectWithPendingTransaction(async () => {
    const before = await snapshotDirectory();

    await assert.rejects(
      applyRecipeObject(buildRecipe("minimal", [], "npm"), {
        dryRun: true,
        json: true,
        noInstall: true,
        assumeYes: true,
        config: "calavera.config.json",
      }),
      { message: "A pending artifact transaction requires recovery before a dry run." },
    );
    assert.deepEqual(await snapshotDirectory(), before);
  });
});

for (const action of ["status", "doctor"]) {
  test(`artifacts ${action} --check-updates run in this process stops while another process holds the lock`, async () => {
    await inProject(async () => {
      await using owner = await liveProcess();
      await writeLock(owner.pid);
      const before = await snapshotDirectory();

      await assert.rejects(
        runArtifactCommand({
          artifactAction: action,
          config: "calavera.config.json",
          dryRun: false,
          checkUpdates: true,
        }),
        (error) => {
          assert.ok(error instanceof Error);
          assertLiveRefusal(error.message, owner.pid);
          return true;
        },
      );
      assert.deepEqual(await snapshotDirectory(), before);
    });
  });

  test(`artifacts ${action} without --check-updates reports while another process holds the lock`, async () => {
    await inProject(async () => {
      await using owner = await liveProcess();
      await writeLock(owner.pid);
      const before = await snapshotDirectory();

      await runArtifactCommand({
        artifactAction: action,
        config: "calavera.config.json",
        dryRun: false,
      });

      assert.deepEqual(await snapshotDirectory(), before);
    });
  });
}

test("artifacts install --dry-run, which writes nothing, does not stop at a running command's lock", async () => {
  await inProject(async () => {
    await startManaged();
    await using owner = await liveProcess();
    await writeLock(owner.pid);
    const before = await snapshotDirectory();

    await runArtifactCommand({
      artifactAction: "install",
      config: "calavera.config.json",
      dryRun: true,
    });

    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("taking the lock refuses a linked .calavera before it writes the lock through it", async () => {
  // The lock lies in `.calavera`, so a linked `.calavera` would put it outside the project (#1193).
  // apply refuses the link before it takes the lock (#1258), but the artifacts commands take the
  // lock before their own checks of the folders they write (#1209), so the lock checks it too.
  await inProject(async (project) => {
    const outside = await realpath(
      await mkdtemp(join(tmpdir(), "calavera-transaction-lock-outside-")),
    );
    await removeTemporaryFolderAfter(outside, async () => {
      await symlink(outside, join(project, ".calavera"));
      const before = await snapshotDirectory();
      let ran = false;

      await assert.rejects(
        withArtifactTransactionLock(async () => {
          ran = true;
        }),
        {
          message:
            "Calavera does not write artifacts through the symbolic link .calavera. Replace .calavera with a real folder, then run the command again.",
        },
      );

      assert.equal(ran, false);
      assert.deepEqual(await snapshotDirectory(), before);
      assert.deepEqual(await readdir(outside), []);
    });
  });
});

test("artifacts doctor neither takes the lock nor rolls back a pending transaction", async () => {
  // ADR-0020, owner decision 20: doctor reports a pending transaction instead of recovering it.
  await inProjectWithPendingTransaction(async () => {
    const before = await snapshotDirectory();

    await runArtifactCommand({
      artifactAction: "doctor",
      config: "calavera.config.json",
      dryRun: false,
    });

    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test(
  "a lock that cannot be read stops the command with the read error",
  {
    // Windows does not stop a read through file permissions.
    skip: process.platform === "win32" || process.getuid?.() === 0,
  },
  async () => {
    await inProject(async () => {
      await writeLock(endedProcessId());
      await chmod(LOCK, 0o000);
      try {
        await assert.rejects(
          withArtifactTransactionLock(async () => {}),
          { code: "EACCES" },
        );
      } finally {
        await chmod(LOCK, 0o644);
      }
      assert.equal(JSON.parse(await readFile(LOCK, "utf8")).startedAt, STARTED_AT);
    });
  },
);

test("taking over an ended lock leaves, without hard links, a lock another command took", async (t) => {
  await inProject(async () => {
    await mkdir(".calavera");
    const taken = lockText(process.pid, { startedAt: new Date().toISOString() });
    await writeFile(LOCK, taken);
    failLinks(t, "EPERM");

    assert.equal(
      await takeOverEndedLock(join(process.cwd(), LOCK), { text: lockText(endedProcessId()) }),
      false,
    );

    assert.equal(await readFile(LOCK, "utf8"), taken);
    assert.deepEqual(await readdir(".calavera"), ["artifact-transaction.lock"]);
  });
});

test("a command tries again when another command removes .calavera as it writes the lock", async (t) => {
  await inProject(async () => {
    const writeFileBefore = fsPromises.writeFile;
    let failed = false;
    const mock = t.mock.method(
      fsPromises,
      "writeFile",
      async (/** @type {Parameters<typeof writeFileBefore>} */ ...args) => {
        if (!failed && String(args[0]).includes("artifact-transaction.lock")) {
          failed = true;
          throw Object.assign(new Error("ENOENT, open"), { code: "ENOENT" });
        }
        return writeFileBefore(...args);
      },
    );
    syncBuiltinESMExports();
    t.after(() => {
      mock.mock.restore();
      syncBuiltinESMExports();
    });
    let held = false;

    await withArtifactTransactionLock(async () => {
      held = await exists(LOCK);
    });

    assert.equal(failed, true);
    assert.equal(held, true);
    assert.equal(await exists(LOCK), false);
  });
});

/** A recipe that selects one AI artifact, which apply installs before the rest of the recipe. */
const recipeWithSkill = () => ({
  ...buildRecipe("minimal", [], "npm"),
  ai: [{ id: "skill-code-review" }],
});

test("apply leaves a journal it did not create, and the transaction it records, as they are", async () => {
  // The lock was lost while apply ran, for example because the person removed it, and another
  // command committed a transaction during apply's install.
  await inProject(async (project) => {
    await startManaged();
    await rm("calavera.config.json");
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]));
    const extract = registry.extract;
    /** @type {string | undefined} */
    let foreignJournal;
    registry.extract = async (...args) => {
      const result = await extract(...args);
      const root = join(project, ".calavera/.transactions/other");
      const target = join(project, ".agents/skills/foreign");
      await mkdir(target, { recursive: true });
      await writeFile(join(target, "SKILL.md"), "# Foreign\n");
      await mkdir(join(root, "backups"), { recursive: true });
      foreignJournal = `${JSON.stringify({
        schemaVersion: 1,
        transactionRoot: root,
        operations: [
          {
            staged: join(root, "staged"),
            target,
            backup: join(root, "backups/0"),
            hadTarget: false,
            writtenHash: await writtenFingerprint(target),
          },
        ],
      })}\n`;
      await writeFile(JOURNAL, foreignJournal);
      return result;
    };

    await assert.rejects(
      applyRecipeObject(
        recipeWithSkill(),
        {
          json: true,
          noInstall: true,
          assumeYes: true,
          writeConfig: true,
          config: "calavera.config.json",
        },
        registry,
      ),
      /already records one that this command did not create/,
    );

    assert.equal(await readFile(".agents/skills/foreign/SKILL.md", "utf8"), "# Foreign\n");
    assert.equal(await readFile(JOURNAL, "utf8"), foreignJournal);
    assert.deepEqual(await readdir(".calavera/.transactions"), ["other"]);
    assert.equal(await exists(LOCK), false);
  });
});

test("apply keeps an empty .calavera that existed before an install that failed", async () => {
  await inProject(async () => {
    await rm("calavera.config.json");
    await mkdir(".calavera");
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]), {
      failFor: "skill-code-review",
      error: new Error("The registry is not reachable."),
    });

    await assert.rejects(
      applyRecipeObject(
        recipeWithSkill(),
        {
          json: true,
          noInstall: true,
          assumeYes: true,
          writeConfig: true,
          config: "calavera.config.json",
        },
        registry,
      ),
      /The registry is not reachable\./,
    );

    assert.deepEqual(await readdir(".calavera"), []);
  });
});

test("without hard links, a lock that cannot be written stops the command with that error", async (t) => {
  await inProject(async () => {
    failLinks(t, "EPERM");
    const writeFileBefore = fsPromises.writeFile;
    const mock = t.mock.method(
      fsPromises,
      "writeFile",
      async (/** @type {Parameters<typeof writeFileBefore>} */ ...args) => {
        if (String(args[0]).endsWith("artifact-transaction.lock")) {
          throw Object.assign(new Error("EACCES, open"), { code: "EACCES" });
        }
        return writeFileBefore(...args);
      },
    );
    syncBuiltinESMExports();
    t.after(() => {
      mock.mock.restore();
      syncBuiltinESMExports();
    });

    await assert.rejects(
      withArtifactTransactionLock(async () => {}),
      { code: "EACCES" },
    );

    assert.equal(await exists(".calavera"), false);
  });
});

test("a failed install inside a command that holds the lock keeps the lock until the command ends", async () => {
  await inProject(async () => {
    await rm("calavera.config.json");
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]), {
      failFor: "skill-code-review",
      error: new Error("The registry is not reachable."),
    });

    await withArtifactTransactionLock(async () => {
      await assert.rejects(
        applyRecipeObject(
          recipeWithSkill(),
          {
            json: true,
            noInstall: true,
            assumeYes: true,
            writeConfig: true,
            config: "calavera.config.json",
          },
          registry,
        ),
        /The registry is not reachable\./,
      );

      assert.deepEqual(await readdir(".calavera"), ["artifact-transaction.lock"]);
    });

    assert.equal(await exists(".calavera"), false);
  });
});

test("a failed install keeps what .calavera held before it, and removes what it added", async () => {
  await inProject(async () => {
    await rm("calavera.config.json");
    await mkdir(".calavera");
    await writeFile(".calavera/notes.txt", "kept\n");
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]));
    registry.extract = async () => {
      throw new Error("The package cannot be extracted.");
    };

    await assert.rejects(
      applyRecipeObject(
        recipeWithSkill(),
        {
          json: true,
          noInstall: true,
          assumeYes: true,
          writeConfig: true,
          config: "calavera.config.json",
        },
        registry,
      ),
      /The package cannot be extracted\./,
    );

    assert.deepEqual(await readdir(".calavera"), ["notes.txt"]);
  });
});

test("a failed install in a project without .calavera leaves none", async () => {
  await inProject(async () => {
    await rm("calavera.config.json");
    const registry = stubRegistry(new Map([["skill-code-review", "0.3.0"]]));
    registry.extract = async () => {
      // As a real extraction does, the cache lies in `.calavera` by then.
      assert.ok(await exists(".calavera/artifact-transaction.lock"));
      await mkdir(".calavera/cache/npm", { recursive: true });
      throw new Error("The package cannot be extracted.");
    };

    await assert.rejects(
      applyRecipeObject(
        recipeWithSkill(),
        {
          json: true,
          noInstall: true,
          assumeYes: true,
          writeConfig: true,
          config: "calavera.config.json",
        },
        registry,
      ),
      /The package cannot be extracted\./,
    );

    assert.equal(await exists(".calavera"), false);
  });
});

test("recovery does nothing when the journal is gone by the time it holds the lock", async (t) => {
  // Another command finished its commit, and removed its journal, between this recovery's check
  // for the journal and its taking the lock.
  await inProjectWithPendingTransaction(async () => {
    const linkBefore = fsPromises.link;
    const mock = t.mock.method(
      fsPromises,
      "link",
      async (/** @type {Parameters<typeof linkBefore>} */ ...args) => {
        await rm(JOURNAL, { force: true });
        return linkBefore(...args);
      },
    );
    syncBuiltinESMExports();
    t.after(() => {
      mock.mock.restore();
      syncBuiltinESMExports();
    });

    await recoverArtifactTransaction();

    assert.equal(await readFile(".agents/skills/new/SKILL.md", "utf8"), "# New\n");
    assert.equal(await exists(LOCK), false);
  });
});

test("a command finishes when the .calavera it created for the lock is already gone", async (t) => {
  await inProject(async () => {
    const warn = t.mock.method(console, "warn", () => {});

    await withArtifactTransactionLock(async () => {
      await rm(".calavera", { recursive: true });
    });

    assert.equal(await exists(".calavera"), false);
    assert.equal(warn.mock.callCount(), 0);
  });
});

test("a .calavera that cannot be removed after the command is reported", async (t) => {
  await inProject(async () => {
    const warn = t.mock.method(console, "warn", () => {});
    const mock = t.mock.method(fsPromises, "rmdir", async () => {
      throw Object.assign(new Error("EACCES, rmdir"), { code: "EACCES" });
    });
    syncBuiltinESMExports();
    t.after(() => {
      mock.mock.restore();
      syncBuiltinESMExports();
    });

    await withArtifactTransactionLock(async () => {});

    assert.equal(warn.mock.callCount(), 1);
    assert.match(warn.mock.calls[0].arguments.join(" "), /EACCES, rmdir/);
    assert.equal(await exists(LOCK), false);
  });
});

/**
 * Replaces `fsPromises[name]` with `replacement` until the test ends, for the module under test as
 * well, and returns the original.
 *
 * @template {"readFile" | "rename" | "rm" | "rmdir" | "writeFile"} Name
 * @param {import("node:test").TestContext} t
 * @param {Name} name
 * @param {(original: (typeof fsPromises)[Name], ...args: any[]) => Promise<unknown>} replacement
 */
function replaceFsMethod(t, name, replacement) {
  const original = fsPromises[name];
  const mock = t.mock.method(fsPromises, name, (/** @type {any[]} */ ...args) =>
    replacement(original, ...args),
  );
  syncBuiltinESMExports();
  t.after(() => {
    mock.mock.restore();
    syncBuiltinESMExports();
  });
}

test("a takeover of an ended lock never lets a third command replace a running command's lock", async (t) => {
  // Merge-gate review of #611. Command A ended and left its lock. Commands B and C both read it.
  // B took it over and wrote its own lock, and B runs. C, still judging A's lock, must not move
  // B's lock aside: if it does, command D can create a lock in that moment, and B and D both run.
  // D tries to create the lock after each file operation of C's takeover, which covers every
  // moment in which C could have moved B's lock.
  await inProject(async (project) => {
    await mkdir(".calavera");
    const lockPath = join(project, LOCK);
    const running = lockText(process.pid, { startedAt: new Date().toISOString() });
    await writeFile(LOCK, running);
    const dLock = `${lockPath}.d.tmp`;
    await writeFile(dLock, lockText(process.pid, { startedAt: "2026-12-01T00:00:00.000Z" }));
    const link = fsPromises.link;
    let dCreated = false;
    for (const name of /** @type {const} */ (["readFile", "rename", "rm", "writeFile"])) {
      replaceFsMethod(t, name, async (original, ...args) => {
        try {
          return await /** @type {(...args: any[]) => Promise<unknown>} */ (original)(...args);
        } finally {
          await link(dLock, lockPath).then(
            () => {
              dCreated = true;
            },
            () => {},
          );
        }
      });
    }

    const result = await takeOverEndedLock(lockPath, {
      text: lockText(endedProcessId()),
    }).catch((/** @type {unknown} */ error) => error);

    assert.equal(dCreated, false, "D created a lock while B held one");
    assert.equal(await fsPromises.readFile(LOCK, "utf8"), running);
    assert.equal(result, false);
  });
});

test("a call that a locked call leaves to run after the lock is released takes the lock itself", async () => {
  // The chain of calls still marks the lock as held after the call that took it has released it,
  // so a callback that the locked call scheduled must not run as if it held the lock.
  await inProject(async () => {
    /** @type {() => void} */
    let markReleased = () => {};
    const released = new Promise((resolve) => {
      markReleased = () => resolve(undefined);
    });
    /** @type {Promise<boolean> | undefined} */
    let later;

    await withArtifactTransactionLock(async () => {
      later = (async () => {
        await released;
        return withArtifactTransactionLock(async () => exists(LOCK));
      })();
    });
    assert.equal(await exists(LOCK), false);
    markReleased();

    assert.equal(await later, true);
    assert.equal(await exists(LOCK), false);
  });
});

test("a call that a failed locked call leaves to run after the release takes the lock itself", async () => {
  await inProject(async () => {
    /** @type {() => void} */
    let markReleased = () => {};
    const released = new Promise((resolve) => {
      markReleased = () => resolve(undefined);
    });
    /** @type {Promise<boolean> | undefined} */
    let later;
    const failure = new Error("the command failed");

    await assert.rejects(
      withArtifactTransactionLock(async () => {
        later = (async () => {
          await released;
          return withArtifactTransactionLock(async () => exists(LOCK));
        })();
        throw failure;
      }),
      failure,
    );
    markReleased();

    assert.equal(await later, true);
    assert.equal(await exists(LOCK), false);
  });
});

for (const [step, name, suffix] of /** @type {const} */ ([
  ["writing its claim", "writeFile", ".takeover"],
  ["reading the lock", "readFile", LOCK],
])) {
  test(`taking over an ended lock stops with the error that ${step} fails with`, async (t) => {
    await inProject(async () => {
      await mkdir(".calavera");
      const ended = lockText(endedProcessId());
      await writeFile(LOCK, ended);
      replaceFsMethod(t, name, async (original, ...args) => {
        if (String(args[0]).endsWith(suffix)) {
          throw Object.assign(new Error(`EACCES, ${name}`), { code: "EACCES" });
        }
        return /** @type {(...args: any[]) => Promise<unknown>} */ (original)(...args);
      });

      await assert.rejects(takeOverEndedLock(join(process.cwd(), LOCK), { text: ended }), {
        code: "EACCES",
      });

      // Read synchronously, past the replaced readFile.
      assert.equal(readFileSync(LOCK, "utf8"), ended);
    });
  });
}

test("taking over an ended lock whose folder is already gone takes nothing over", async () => {
  await inProject(async (project) => {
    assert.equal(
      await takeOverEndedLock(join(project, LOCK), { text: lockText(endedProcessId()) }),
      false,
    );

    assert.equal(await exists(".calavera"), false);
  });
});

test("taking over an ended lock leaves a running command's lock in place when writing a temporary file fails", async (t) => {
  // Merge-gate review of #611: the takeover moved the lock aside, and removed it when putting it
  // back failed, for example with ENOSPC, so a running command lost its lock.
  await inProject(async () => {
    await mkdir(".calavera");
    const taken = lockText(process.pid, { startedAt: new Date().toISOString() });
    await writeFile(LOCK, taken);
    replaceFsMethod(t, "writeFile", async (original, ...args) => {
      if (String(args[0]).endsWith(".tmp")) {
        throw Object.assign(new Error("ENOSPC, write"), { code: "ENOSPC" });
      }
      return original(...args);
    });

    const result = await takeOverEndedLock(join(process.cwd(), LOCK), {
      text: lockText(endedProcessId()),
    }).catch((/** @type {unknown} */ error) => error);

    assert.equal(await readFile(LOCK, "utf8").catch(() => "(no lock)"), taken);
    assert.equal(result, false);
    assert.deepEqual(await readdir(".calavera"), ["artifact-transaction.lock"]);
  });
});

test("a command runs, and releases its lock, when it cannot remove the temporary file it linked", async (t) => {
  // Merge-gate review of #611: the failure to remove the temporary file replaced the lock that had
  // been created, so the command stopped and left a lock naming its own process.
  await inProject(async () => {
    const warn = t.mock.method(console, "warn", () => {});
    replaceFsMethod(t, "rm", async (original, ...args) => {
      if (String(args[0]).endsWith(".tmp")) {
        throw Object.assign(new Error("EBUSY, unlink"), { code: "EBUSY" });
      }
      return original(...args);
    });

    const result = await withArtifactTransactionLock(async () =>
      (await exists(LOCK)) ? "held" : "not held",
    ).catch((/** @type {Error} */ error) => error.message);

    assert.equal(result, "held");
    assert.equal(await exists(LOCK), false);
    const [temporary, ...others] = (await readdir(".calavera")).filter((name) =>
      name.endsWith(".tmp"),
    );
    assert.equal(others.length, 0);
    assert.equal(warn.mock.callCount(), 1);
    const warning = warn.mock.calls[0].arguments.join(" ");
    assert.ok(warning.includes(join(".calavera", temporary)), warning);
    assert.match(warning, /EBUSY, unlink/);
  });
});

test("a refusal keeps its message when the .calavera it created cannot be removed", async (t) => {
  // Keep failures diagnosable: the cleanup failure must not hide why the command stopped.
  await inProject(async () => {
    failLinks(t, "EEXIST");
    replaceFsMethod(t, "rmdir", async () => {
      throw Object.assign(new Error("EACCES, rmdir"), { code: "EACCES" });
    });

    await assert.rejects(
      withArtifactTransactionLock(async () => {}),
      (/** @type {AggregateError} */ error) => {
        assert.ok(error instanceof AggregateError, String(error));
        assert.ok(
          error.message.startsWith(`Calavera could not take ${LOCK}, because other Calavera`),
          error.message,
        );
        assert.ok(error.message.includes("EACCES, rmdir"), error.message);
        assert.equal(error.cause, error.errors[0]);
        assert.match(/** @type {Error} */ (error.errors[0]).message, /kept taking it/);
        assert.equal(/** @type {NodeJS.ErrnoException} */ (error.errors[1]).code, "EACCES");
        return true;
      },
    );
  });
});

// ---- #1425: clean, agent-init, eject, and the doctors ----

test("clean holds the lock while it runs the project's formatter, and then removes the lock", async () => {
  await inProject(async () => {
    await writeStaleFile();
    // A Vite+ project, whose `vp fmt` records whether the lock is there while clean runs.
    await writeFile("package.json", '{ "devDependencies": { "vite-plus": "1.0.0" } }\n');
    await mkdir("node_modules/vite-plus", { recursive: true });
    await writeFile(
      "node_modules/vite-plus/package.json",
      '{ "name": "vite-plus", "version": "1.0.0", "bin": "vp.cjs" }\n',
    );
    await writeFile(
      "node_modules/vite-plus/vp.cjs",
      `const fs = require("node:fs");
fs.writeFileSync("held.txt", String(fs.existsSync(${JSON.stringify(LOCK)})));
process.stdout.write(fs.readFileSync(0, "utf8"));
`,
    );

    const ran = runCli(["clean", "--yes", "--json"]);

    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
    assert.equal(await readFile("held.txt", "utf8"), "true");
    assert.equal(await exists("stale.txt"), false);
    assert.deepEqual(await readdir(".calavera"), ["state.json"]);
  });
});

test("clean removes the .calavera folder that it empties, once it has released the lock", async () => {
  await inProject(async () => {
    await mkdir(".calavera/tmp", { recursive: true });
    await writeFile(".calavera/tmp/apply-plan.json", "{}\n");

    const ran = runCli(["clean", "--yes", "--json"]);

    assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
    assert.deepEqual((await readdir(".")).sort(), ["calavera.config.json", "package.json"]);
  });
});

test("agent-init holds the lock while its prompt waits, and then removes the lock", async (t) => {
  await inProject(async () => {
    const isTTY = process.stdin.isTTY;
    process.stdin.isTTY = true;
    t.after(() => {
      process.stdin.isTTY = isTTY;
    });
    let held = false;

    await agentBootstrap(
      {},
      {
        ask: {
          mcpHarness: async () => {
            held = await exists(LOCK);
            return "skip";
          },
        },
      },
    );

    assert.equal(held, true);
    assert.deepEqual(await readdir(".calavera"), ["state.json"]);
  });
});

for (const command of ["clean", "agent-init"]) {
  test(`${command} --dry-run writes nothing, so it does not stop at a running command`, async () => {
    await inProject(async () => {
      await using owner = await liveProcess();
      await writeStaleFile();
      await writeLock(owner.pid);
      const before = await snapshotDirectory();

      const ran = runCli([command, "--dry-run", "--json"]);

      assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
      assert.deepEqual(await snapshotDirectory(), before);
    });
  });

  test(`${command} takes over the lock of a command that ended, and does not claim a rollback`, async () => {
    await inProject(async () => {
      await writeStaleFile();
      const pid = endedProcessId();
      await writeLock(pid);

      const ran = runCli([command, "--yes", "--json"]);

      assert.equal(ran.status, 0, `${ran.stdout}\n${ran.stderr}`);
      assert.match(ran.stderr, new RegExp(`Process ${pid}, which started a Calavera command`));
      assert.doesNotMatch(ran.stderr, /and rolls back/);
      assert.equal(await exists(LOCK), false);
    });
  });
}

test("eject removes nothing when another command takes the lock while the prompt waits", async () => {
  await inProject(async () => {
    await using owner = await liveProcess();
    await writeStaleFile();
    /** @type {Record<string, unknown>} */
    let before = {};

    await assert.rejects(
      ejectProject(parseArgs(["eject"]), {
        interactive: true,
        show: () => {},
        confirm: async () => {
          await writeLock(owner.pid);
          before = await snapshotDirectory();
          return true;
        },
      }),
      (error) => {
        assert.ok(error instanceof Error);
        assertLiveRefusal(error.message, owner.pid);
        return true;
      },
    );

    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("eject stops when a command takes the lock while the second list runs the formatter", async () => {
  // The formatter stub takes the lock on its last call, after the first check of this run passed.
  await inProject(async () => {
    await using owner = await liveProcess();
    await agentBootstrap({ mcpHarness: "claude-code", assumeYes: true });
    await writeFile("package.json", '{ "devDependencies": { "vite-plus": "1.0.0" } }\n');
    await mkdir("node_modules/vite-plus", { recursive: true });
    await writeFile(
      "node_modules/vite-plus/package.json",
      '{ "name": "vite-plus", "version": "1.0.0", "bin": "vp.cjs" }\n',
    );
    await writeFile(
      "node_modules/vite-plus/vp.cjs",
      `const fs = require("node:fs");
if (fs.existsSync("approved")) fs.writeFileSync(${JSON.stringify(LOCK)}, ${JSON.stringify(lockText(owner.pid))});
process.stdout.write(fs.readFileSync(0, "utf8"));
`,
    );

    await assert.rejects(
      ejectProject(parseArgs(["eject"]), {
        interactive: true,
        show: () => {},
        confirm: async () => {
          await writeFile("approved", "");
          return true;
        },
      }),
      (error) => {
        assert.ok(error instanceof Error);
        assertLiveRefusal(error.message, owner.pid);
        return true;
      },
    );
    assert.equal(await exists(".calavera/state.json"), true);
    assert.equal(await exists("CALAVERA.md"), true);
  });
});

/** Each report that reads the project phase, with the message of its phase line and its result. */
const PHASE_REPORTS = [
  {
    name: "doctor",
    read: async () => {
      const result = await doctor({ config: "calavera.config.json" });
      return { ...result, message: result.phaseLine?.message ?? "" };
    },
  },
  {
    name: "artifacts doctor",
    read: async () => {
      const ran = runCli(["artifacts", "doctor", "--json"]);
      const result = JSON.parse(ran.stdout);
      return { ...result, message: result.phaseLine.message };
    },
  },
  {
    name: "artifact_status",
    read: async () => {
      const result = /** @type {any} */ (await callMcpTool("artifact_status", {}));
      return { ...result, message: result.phaseLine.message };
    },
  },
];

for (const { name, read } of PHASE_REPORTS) {
  test(`${name} names the running command that commits a transaction, and asks for no rollback`, async () => {
    await inProjectWithPendingTransaction(async () => {
      await using owner = await liveProcess();
      await writeLock(owner.pid);
      const before = await snapshotDirectory();

      const result = await read();

      assert.equal(result.phase, "pending-transaction");
      assert.equal(result.ok, false);
      assertLiveReport(result.message, owner.pid);
      assert.match(result.message, /^Another Calavera command, process \d+, has held /);
      assert.doesNotMatch(result.message, /stopped before its rollback ran|artifacts status/);
      assert.deepEqual(result.rollbackFiles, []);
      assert.deepEqual(await snapshotDirectory(), before);
    });
  });

  test(`${name} names the running command while it has no journal yet`, async () => {
    await inProject(async () => {
      await using owner = await liveProcess();
      await writeLock(owner.pid);

      const result = await read();

      assert.equal(result.phase, "composed");
      assert.match(result.message, /^The recipe in calavera\.config\.json is not applied yet/);
      assertLiveReport(result.message, owner.pid);
    });
  });

  test(`${name} still reports the stopped transaction of a command that ended`, async () => {
    await inProjectWithPendingTransaction(async () => {
      await writeLock(endedProcessId());

      const result = await read();

      assert.match(result.message, /^An artifact operation stopped before its rollback ran/);
      assert.deepEqual(result.rollbackFiles, [".agents/skills/new"]);
    });
  });

  test(`${name} reports as before beside a lock that names no command`, async () => {
    await inProject(async () => {
      await mkdir(".calavera");
      await writeFile(LOCK, "not json\n");

      const result = await read();

      assert.equal(result.phase, "composed");
      assert.doesNotMatch(result.message, /Another Calavera command/);
    });
  });
}

/**
 * Asserts that a report's `message` names process `pid` as the command that holds the lock, and
 * says to wait for it.
 *
 * @param {string} message
 * @param {number} pid
 */
function assertLiveReport(message, pid) {
  assert.ok(
    message.includes(
      `Another Calavera command, process ${pid}, has held ${LOCK} since ${STARTED_AT}`,
    ),
    message,
  );
  assert.match(message, /Wait for that command to finish, then run this report again/);
}

test("clean --dry-run and agent-init --dry-run still stop at a transaction that a running command commits", async () => {
  await inProjectWithPendingTransaction(async () => {
    await using owner = await liveProcess();
    await writeLock(owner.pid);
    const before = await snapshotDirectory();

    for (const command of ["clean", "agent-init"]) {
      const ran = runCli([command, "--dry-run", "--json"]);
      assert.equal(ran.status, 1, ran.stdout);
    }

    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("doctor names a command that takes the lock while doctor looks for its journal", async (t) => {
  await inProjectWithPendingTransaction(async () => {
    await using owner = await liveProcess();
    replaceFsMethod(t, "readFile", async (original, ...args) => {
      if (!String(args[0]).endsWith(LOCK) || (await exists("taken"))) return original(...args);
      // The first look finds no lock, and the command takes it right after.
      await writeFile("taken", "");
      await writeLock(owner.pid);
      throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    });

    const result = await doctor({ config: "calavera.config.json" });

    assertLiveReport(result.phaseLine?.message ?? "", owner.pid);
    assert.deepEqual(result.rollbackFiles, []);
  });
});

test("a report does not name its own command as a running one", async () => {
  await inProject(async () => {
    const result = await withArtifactTransactionLock(() =>
      doctor({ config: "calavera.config.json" }),
    );

    assert.equal(result.phase, "composed");
    assert.doesNotMatch(result.phaseLine?.message ?? "", /has held/);
  });
});

test("eject does not take a folder at the lock's path for a running command", async () => {
  await inProject(async () => {
    await mkdir(LOCK, { recursive: true });
    await writeFile(join(LOCK, "mine.txt"), "mine\n");

    const result = await ejectProject(parseArgs(["eject", "--yes"]), { interactive: false });

    assert.equal(await readFile(join(LOCK, "mine.txt"), "utf8"), "mine\n");
    assert.ok(
      result.folders.some(({ items }) => items.some(({ path }) => path === "calavera.config.json")),
    );
  });
});
