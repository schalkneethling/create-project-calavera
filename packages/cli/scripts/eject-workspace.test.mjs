// @ts-check
// Issue #1602, ADR-0033: `eject` is final and covers the whole workspace. These tests cover what the
// command does across folders: which folders belong to the project (Decision 2), what it never
// touches (Decision 3), the check before removal in every folder (Decision 4), the last record of
// each folder (Decision 5), the marker lines (Decision 6), and the transaction lock (Decision 7).
// `eject-command.test.mjs` covers the command in a project of one folder.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readlinkSync } from "node:fs";
import fsPromises, {
  appendFile,
  chmod,
  cp,
  mkdir,
  mkdtempDisposable,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { hostname, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { CODE_RABBIT_CONFIG_FIRST_LINE } from "../src/ai/artifacts.js";
import { EJECT_WORDS, removeItems, STEP_ORDER } from "../src/eject.js";
import { planGitignoreBlocks } from "../src/ignore-lines.js";
import { formatErrorChain } from "../src/utils/error-chain.js";
import { FormatterFailure } from "../src/utils/formatter-failure.js";
import { planViteHookBlock } from "../src/ai/vite-hook-blocks.js";
import { agentBootstrap, ejectProject, parseArgs } from "../src/index.js";
import { snapshotDirectory, startManaged } from "./project-snapshot.mjs";

/** @typedef {import("../src/index.js").EjectResult} EjectResult */

const TRANSIENT_NAMES = ["apply-plan.json", ".gitignore", "notes.md"];
const PACKAGE_FOLDER = ".calavera/packages/skill-project-goal/0.1.0";
const LOCK_FILE = ".calavera/artifact-transaction.lock";
const LOCK_LEFTOVER = `${LOCK_FILE}.${"0".repeat(64)}.takeover`;
/** What a killed run leaves when it stops while it replaces the state (#1604). */
const STATE_LEFTOVER = ".calavera/state.json.4242.00000000-0000-4000-8000-000000000000.tmp";
const HOOK = ".vite-hooks/pre-commit";
const HOOK_TEXT =
  "#!/bin/sh\n# calavera:hook-x:start\necho hook-x\n# calavera:hook-x:end\nvp staged\n";
const GITIGNORE_TEXT =
  "node_modules/\n# calavera:stylelint:start\n.stylelintcache\n# calavera:stylelint:end\n# calavera:artifact-cache:start\n.calavera/cache/\n# calavera:artifact-cache:end\n";

/** @param {string} path @param {string} text */
async function write(path, text) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

/**
 * A Vite+ project in the current folder, with a `vp` that returns the text it gets.
 *
 * @param {string} [first] Code that `vp` runs before that.
 */
async function vitePlusStub(first = "") {
  await write("package.json", '{ "devDependencies": { "vite-plus": "1.0.0" } }\n');
  await write(
    "node_modules/vite-plus/package.json",
    '{ "name": "vite-plus", "version": "1.0.0", "bin": "vp.cjs" }\n',
  );
  await write(
    "node_modules/vite-plus/vp.cjs",
    `const fs = require("node:fs");\n${first}\nprocess.stdout.write(fs.readFileSync(0, "utf8"));\n`,
  );
}

/** @param {string} cwd @param {string[]} args */
function git(cwd, args) {
  const run = spawnSync("git", args, { cwd, encoding: "utf8" });
  return { status: run.status, stdout: run.stdout.trim(), stderr: run.stderr };
}

/**
 * Runs `callback` in a new temporary folder that is a Git repository unless `repository` is false.
 * The folder has a sibling, `outside`, for what must stay as it is.
 *
 * @param {(root: string, outside: string) => Promise<void>} callback
 * @param {{ repository?: boolean }} [options]
 */
async function inWorkspace(callback, { repository = true } = {}) {
  await using holder = await mkdtempDisposable(join(tmpdir(), "calavera-eject-workspace-"));
  const base = await realpath(holder.path);
  const root = join(base, "repo");
  const outside = join(base, "outside");
  const originalDirectory = process.cwd();
  await mkdir(root);
  await mkdir(outside);
  if (repository) assert.equal(git(root, ["init", "-q"]).status, 0);
  process.chdir(root);
  try {
    await callback(root, outside);
  } finally {
    process.chdir(originalDirectory);
  }
}

/** A workspace manifest. @param {string} path @param {string[]} [workspaces] */
const manifest = (path, workspaces) =>
  write(
    join(path, "package.json"),
    `${JSON.stringify({ name: "x", ...(workspaces ? { workspaces } : {}) })}\n`,
  );

/**
 * A small footprint in `folder`: the state, the recipe, `CALAVERA.md`, and a Git hook block.
 *
 * @param {string} folder
 */
async function smallFootprint(folder) {
  await write(join(folder, ".calavera/state.json"), "{}\n");
  await write(join(folder, "calavera.config.json"), '{ "integrations": [] }\n');
  await write(join(folder, "CALAVERA.md"), "# Edited\n");
  await write(join(folder, HOOK), HOOK_TEXT);
}
const SMALL_PATHS = [
  ".calavera/state.json",
  "calavera.config.json",
  HOOK,
  "CALAVERA.md",
].toSorted();

/** @param {string} cwd @param {() => Promise<EjectResult>} run */
async function runIn(cwd, run) {
  const before = process.cwd();
  process.chdir(cwd);
  try {
    return await run();
  } finally {
    process.chdir(before);
  }
}

/** @param {string} cwd @param {string[]} [args] The flags after `eject`. */
const eject = (cwd, args = ["--yes"]) =>
  runIn(cwd, () => ejectProject(parseArgs(["eject", ...args]), { interactive: false }));

/** @param {string} cwd @param {() => Promise<void>} [beforeAnswer] What happens while the prompt waits. */
const approve = (cwd, beforeAnswer = async () => {}) =>
  runIn(cwd, () =>
    ejectProject(parseArgs(["eject"]), {
      interactive: true,
      show: () => {},
      confirm: async () => {
        await beforeAnswer();
        return true;
      },
    }),
  );

/** The paths of the items of each folder. @param {EjectResult} result */
const listed = (result) =>
  Object.fromEntries(
    result.folders.map(({ directory, items }) => [
      directory,
      items.map(({ path }) => path).toSorted(),
    ]),
  );

// ---- Decision 1: what the list says ----

const HOLDERS =
  "An interrupted eject leaves folders with names such as .calavera/tmp/eject-abc123, .calavera/tmp/eject-def456, and they go too.";

test(
  "the list names a pipe with the name of a temporary plan",
  { skip: process.platform === "win32" },
  async () => {
    await inWorkspace(async (root) => {
      await manifest(".");
      await write(".calavera/tmp/.gitignore", "*\n");
      assert.equal(spawnSync("mkfifo", [".calavera/tmp/apply-plan.json.x.tmp"]).status, 0);
      const [item] = (await eject(root, ["--dry-run"])).folders[0]?.items ?? [];
      assert.deepEqual(
        [item?.path, item?.edits, item?.reason],
        [
          ".calavera/tmp",
          "cannot-detect",
          "It also holds what Calavera did not write, which goes with it: .calavera/tmp/apply-plan.json.x.tmp.",
        ],
      );
    });
  },
);

test("the list says what .calavera holds, and names what Calavera did not write in .calavera/tmp", async () => {
  await inWorkspace(async (root) => {
    await fullFootprint();
    const plan = ".calavera/tmp/apply-plan.json";
    for (const path of [
      `${plan}.1.tmp`,
      // Not a name that Calavera gives a file.
      ".calavera/state.json.old.tmp",
      ".calavera/tmp/eject-abc123/package/file",
      // Only the plan's own folder holds its temporary files.
      ".calavera/tmp/mine/apply-plan.json.1.tmp",
      ".calavera/tmp/mine/deep/file.md",
      ".calavera/unknown.txt",
      ".calavera/another.txt",
    ]) {
      await write(path, "x\n");
    }
    await mkdir(`${plan}.2.tmp`);
    await mkdir(".calavera/tmp/eject-def456");
    const list = async () => {
      const folder = (await eject(root, ["--dry-run"])).folders[0];
      assert.deepEqual(folder?.reported, []);
      return {
        kept: folder?.kept,
        items: (folder?.items ?? [])
          .filter(({ path }) => path.startsWith(".calavera/"))
          .map(({ kind, path, action, edits, reason }) => {
            assert.equal(action, "delete", path);
            return [kind, path, edits, ...(reason === undefined ? [] : [reason])];
          }),
      };
    };
    const { items, kept } = await list();
    assert.deepEqual(kept, [
      ".calavera/another.txt",
      ".calavera/state.json.old.tmp",
      ".calavera/unknown.txt",
    ]);
    assert.deepEqual(items, [
      ["state", ".calavera/state.json", "not-checked"],
      ["lock", ".calavera/artifacts.lock.json", "not-checked"],
      ["cache", ".calavera/cache", "not-checked"],
      ["transient", ".calavera/.staging", "not-checked"],
      [
        "transient",
        ".calavera/.transactions",
        "not-checked",
        ".calavera/.transactions may hold backups of files that an interrupted command replaced. They go with it.",
      ],
      [
        "transaction-lock",
        LOCK_LEFTOVER,
        "not-checked",
        "A Calavera command holds it while it runs, and leaves it behind when something stops it.",
      ],
      [
        "state-leftover",
        STATE_LEFTOVER,
        "not-checked",
        "A Calavera command that was stopped while it replaced the state leaves it behind.",
      ],
      [
        "transient",
        ".calavera/tmp",
        "cannot-detect",
        `It also holds what Calavera did not write, which goes with it: .calavera/tmp/.gitignore, .calavera/tmp/apply-plan.json.2.tmp, .calavera/tmp/mine/apply-plan.json.1.tmp, .calavera/tmp/mine/deep/file.md, .calavera/tmp/notes.md. ${HOLDERS}`,
      ],
      ["apply-plan", plan, "not-checked"],
      ["apply-plan", `${plan}.1.tmp`, "not-checked"],
      ["empty-folder", ".calavera/packages/empty", "not-checked"],
      [
        "package-folder",
        PACKAGE_FOLDER,
        "cannot-detect",
        "No entry in .calavera/artifacts.lock.json names this package folder; edits cannot be detected.",
      ],
    ]);

    // The .gitignore that Calavera writes there is not named, and hides nothing else.
    await writeFile(".calavera/tmp/.gitignore", "*\n");
    const withOwnIgnore = (await list()).items.find(([, path]) => path === ".calavera/tmp");
    assert.match(
      String(withOwnIgnore?.at(-1)),
      /goes with it: \.calavera\/tmp\/apply-plan\.json\.2\.tmp, \.calavera\/tmp\/mine\/.*notes\.md\. An interrupted/,
    );

    // A folder of the person's can have such a name too, so the list always names them.
    for (const name of ["notes.md", "mine", "apply-plan.json.2.tmp"]) {
      await rm(`.calavera/tmp/${name}`, { recursive: true });
    }
    assert.deepEqual(
      (await list()).items.find(([, path]) => path === ".calavera/tmp"),
      ["transient", ".calavera/tmp", "cannot-detect", HOLDERS],
    );

    // Without either, the folder is Calavera's own.
    for (const name of ["eject-abc123", "eject-def456"]) {
      await rm(`.calavera/tmp/${name}`, { recursive: true });
    }
    // Nothing but empty folders is left of the packages.
    await rm(".calavera/packages", { recursive: true });
    await mkdir(".calavera/packages");
    const own = (await list()).items;
    assert.deepEqual(
      own.find(([, path]) => path === ".calavera/tmp"),
      ["transient", ".calavera/tmp", "not-checked"],
    );
    assert.deepEqual(own.at(-1), ["empty-folder", ".calavera/packages", "not-checked"]);
  });
});

test("a folder where the plan would be keeps .calavera/tmp, and says why", async () => {
  await inWorkspace(async (root) => {
    await writeFile("calavera.config.json", "{}\n");
    await write(".calavera/tmp/apply-plan.json/mine.md", "mine\n");
    const result = await eject(root);
    assert.deepEqual(result.folders[0]?.reported, [
      {
        path: ".calavera/tmp",
        reason:
          ".calavera/tmp/apply-plan.json is not a file, and Calavera writes a file there, so eject leaves .calavera/tmp and all it holds. Remove it yourself if you no longer want it.",
      },
    ]);
    assert.equal(await readFile(".calavera/tmp/apply-plan.json/mine.md", "utf8"), "mine\n");
  });
});

// ---- Decision 4: the check before removal ----

/** Builds one project with every kind of item that can exist beside the others. */
async function fullFootprint() {
  await agentBootstrap({ mcpHarness: "claude-code", packageManager: "npm" });
  await writeFile("calavera.config.json", '{ "profile": "minimal" }\n');
  await write(".calavera/artifacts.lock.json", '{ "schemaVersion": 1, "artifacts": [] }\n');
  await write(".calavera/cache/index", "x\n");
  for (const name of TRANSIENT_NAMES) await write(`.calavera/tmp/${name}`, "{}\n");
  await write(".calavera/.staging/old/file", "x\n");
  await write(".calavera/.transactions/old/file", "x\n");
  await write(LOCK_LEFTOVER, "x\n");
  await write(STATE_LEFTOVER, "{");
  await write(`${PACKAGE_FOLDER}/package.json`, "{}\n");
  await write(`${PACKAGE_FOLDER}/skill/SKILL.md`, "# Goal\n");
  await mkdir(".calavera/packages/empty", { recursive: true });
  await write("AGENTS.calavera.md", "# Old\n");
  await write(".agents/calavera/mcp.md", "# Notes\n");
  await write(HOOK, HOOK_TEXT);
  await write(".gitignore", GITIGNORE_TEXT);
  await write(".coderabbit.yaml", `${CODE_RABBIT_CONFIG_FIRST_LINE}\n`);
}

/** @param {string} path */
const append = (path) => appendFile(path, "x\n");
/** @param {string} path */
const replaceWithLink = async (path) => {
  await rename(path, `${path}-moved`);
  await symlink(`${path}-moved`, path);
};
/** @param {string} name */
const addFile = (name) => (/** @type {string} */ path) => write(join(path, name), "mine\n");

/**
 * A change of each kind of item after the list. The cache and an empty folder have no content to
 * compare, so a link in their place is the change.
 *
 * @type {Record<import("../src/eject.js").EjectItemKind, { path: string, change: (path: string) => Promise<void>, prepare?: () => Promise<void> }>}
 */
const CHANGES = {
  state: { path: ".calavera/state.json", change: append },
  lock: { path: ".calavera/artifacts.lock.json", change: append },
  recipe: { path: "calavera.config.json", change: append },
  cache: { path: ".calavera/cache", change: replaceWithLink },
  transient: { path: ".calavera/tmp", change: addFile("arrived.md") },
  "apply-plan": { path: ".calavera/tmp/apply-plan.json", change: append },
  "transaction-lock": { path: LOCK_LEFTOVER, change: append },
  "state-leftover": { path: STATE_LEFTOVER, change: append },
  "empty-folder": { path: ".calavera/packages/empty", change: replaceWithLink },
  "base-skill": { path: ".agents/skills/calavera", change: addFile("notes/mine.md") },
  // The payload is in skill/, so this file is outside what the lock records.
  "package-folder": { path: PACKAGE_FOLDER, change: addFile("arrived.md") },
  gitignore: { path: ".gitignore", change: append },
  "hook-script": { path: HOOK, change: append },
  "guidance-section": { path: "AGENTS.md", change: append },
  "calavera-guidance": { path: "CALAVERA.md", change: append },
  "fallback-guidance": { path: "AGENTS.calavera.md", change: append },
  "mcp-notes": { path: ".agents/calavera/mcp.md", change: append },
  "mcp-entry": { path: ".mcp.json", change: append },
  "coderabbit-config": { path: ".coderabbit.yaml", change: append },
  "guidance-file": {
    path: "AGENTS.md",
    change: append,
    // The whole file that release 2.0.0 wrote.
    prepare: () =>
      cp(
        fileURLToPath(new URL("../fixtures/agent-guidance/guidance/2.0.0.md", import.meta.url)),
        "AGENTS.md",
      ),
  },
  "calavera-link": {
    path: ".calavera",
    change: async (path) => {
      await unlink(path);
      await symlink("other", path);
    },
    prepare: async () => {
      await rename(".calavera", "shared");
      await symlink("shared", ".calavera");
    },
  },
};

test("the cases below cover every kind of item", () => {
  assert.deepEqual(Object.keys(CHANGES).toSorted(), Object.keys(STEP_ORDER).toSorted());
});

for (const [kind, { path, change, prepare }] of Object.entries(CHANGES)) {
  for (const folder of ["packages/app", "."]) {
    test(`a ${kind} item that changes after the list in ${folder} stops the run in every folder`, async () => {
      await inWorkspace(async (root) => {
        await fullFootprint();
        await prepare?.();
        // Members with the same footprint, so a run that went on would remove something elsewhere.
        await cp(root, join(root, "../copy"), { recursive: true, verbatimSymlinks: true });
        await rm("../copy/.git", { recursive: true });
        await cp("../copy", "packages/app", { recursive: true, verbatimSymlinks: true });
        await manifest("packages/app");
        await manifest(".", ["packages/*"]);

        const dryRun = await eject(root, ["--dry-run"]);
        const found = dryRun.folders
          .find(({ directory }) => directory === folder)
          ?.items.find((item) => item.path === path);
        assert.equal(found?.kind, kind, `the list names ${path}`);

        /** @type {Record<string, string>} */
        let before = {};
        const changed = join(folder, path);
        await assert.rejects(
          approve(root, async () => {
            await change(resolve(folder, path));
            before = await snapshotDirectory(".");
          }),
          (/** @type {Error} */ error) => {
            assert.match(error.message, /^eject stopped before removing anything, because /);
            assert.ok(error.message.includes(`${changed}`), error.message);
            assert.match(error.message, /Run eject again to see the new list\.$/);
            return true;
          },
        );
        assert.ok(Object.keys(before).length > 0, "the change happened");
        assert.deepEqual(await snapshotDirectory("."), before);
      });
    });
  }
}

test("a footprint that arrives in any folder while the prompt waits stops the run", async () => {
  /** @type {[string, (root: string) => Promise<void>][]} */
  const arrivals = [
    // What another Calavera command leaves when it starts and ends while the prompt waits.
    [".calavera/state.json", () => write(".calavera/state.json", "{}\n")],
    [
      "packages/app/.calavera/packages/skill-x/1.0.0",
      () => write("packages/app/.calavera/packages/skill-x/1.0.0/package.json", "{}\n"),
    ],
    // A folder in place of a record is kept, so the run would end with a project still managed.
    [
      "packages/app/.calavera/state.json",
      () => write("packages/app/.calavera/state.json/mine.md", "mine\n"),
    ],
    // The cache's contents are not compared, but a clone in it makes eject keep the folder.
    [
      ".calavera/cache",
      async () => {
        await write(".calavera/cache/clone/work.md", "Not pushed yet.\n");
        assert.equal(git(".calavera/cache/clone", ["init", "-q"]).status, 0);
      },
    ],
  ];
  for (const [path, arrive] of arrivals) {
    await inWorkspace(async (root) => {
      await manifest(".", ["packages/*"]);
      await manifest("packages/app");
      await writeFile("calavera.config.json", '{ "integrations": [] }\n');
      await write(".calavera/cache/index", "x\n");
      // Another version of the package is on the list already.
      await write("packages/app/.calavera/packages/skill-x/0.9.0/package.json", "{}\n");
      /** @type {Record<string, string>} */
      let before = {};
      await assert.rejects(
        approve(root, async () => {
          await arrive(root);
          before = await snapshotDirectory(".");
        }),
        (/** @type {Error} */ error) =>
          error.message.includes(`because ${path} changed since eject listed`),
        path,
      );
      assert.deepEqual(await snapshotDirectory("."), before, path);
    });
  }
});

// ---- Decision 4: what eject cannot read ----

const needsModes = {
  skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs POSIX modes" : false,
};

/**
 * An entry of each kind that is Calavera's by its path. For a folder, `hidden` is a folder inside it
 * that nobody can read.
 *
 * @type {{ path: string, hidden?: string }[]}
 */
const UNREADABLE = [
  { path: ".calavera/tmp", hidden: ".calavera/tmp" },
  { path: ".calavera/tmp", hidden: ".calavera/tmp/private" },
  { path: ".calavera/.staging", hidden: ".calavera/.staging/private" },
  { path: ".calavera/.transactions", hidden: ".calavera/.transactions/private" },
  { path: ".calavera/cache", hidden: ".calavera/cache/private" },
  { path: PACKAGE_FOLDER, hidden: `${PACKAGE_FOLDER}/private` },
  { path: dirname(PACKAGE_FOLDER), hidden: dirname(PACKAGE_FOLDER) },
  { path: ".calavera/packages", hidden: ".calavera/packages" },
  { path: ".agents/skills/calavera", hidden: ".agents/skills/calavera/private" },
  { path: ".calavera/state.json" },
  { path: ".calavera/artifacts.lock.json" },
  { path: "calavera.config.json" },
  { path: "CALAVERA.md" },
  { path: "AGENTS.calavera.md" },
  { path: ".agents/calavera/mcp.md" },
];

/** A workspace whose member has every item, and whose root and other member have a few. */
async function workspaceWithFullMember() {
  await mkdir("packages/app", { recursive: true });
  process.chdir("packages/app");
  await fullFootprint();
  process.chdir("../..");
  await manifest(".", ["packages/*"]);
  await manifest("packages/app");
  await manifest("packages/lib");
  await smallFootprint(".");
  await smallFootprint("packages/lib");
}

for (const { path, hidden } of UNREADABLE) {
  test(
    `eject keeps ${path} when it cannot read ${hidden ?? "it"}, removes the rest, and a second run finishes`,
    needsModes,
    async () => {
      await inWorkspace(async (root) => {
        await workspaceWithFullMember();
        const locked = join(root, "packages/app", hidden ?? path);
        if (hidden !== undefined) await write(join(locked, "mine.md"), "mine\n");
        const restored = hidden === undefined ? 0o644 : 0o755;
        await chmod(locked, 0o000);
        /** @type {EjectResult} */
        let result;
        try {
          const dryRun = await eject(root, ["--dry-run"]);
          const listedItem = dryRun.folders
            .find(({ directory }) => directory === "packages/app")
            ?.items.find((item) => item.path === path);
          assert.equal(listedItem?.edits, "cannot-detect");
          assert.match(
            listedItem?.reason ?? "",
            /^Calavera could not .* \(EACCES.*edits cannot be/,
          );
          assert.match(
            listedItem?.note ?? "",
            /^eject leaves it unless you make it readable first/,
          );
          result = await eject(root);
        } finally {
          await chmod(locked, restored);
        }
        assert.equal(result.status, "failed");
        assert.match(result.message, /run eject again in packages\/app\./);
        const outcomes = Object.fromEntries(
          result.folders.map(({ directory, items }) => [
            directory,
            items.filter(({ outcome }) => outcome !== "removed"),
          ]),
        );
        assert.deepEqual([outcomes["."], outcomes["packages/lib"]], [[], []]);
        const kept = outcomes["packages/app"] ?? [];
        const failed = kept.filter(({ outcome }) => outcome === "failed");
        assert.ok(
          failed.some((item) => item.path === path),
          JSON.stringify(kept),
        );
        const { error } = failed.find((item) => item.path === path) ?? {};
        assert.equal(
          error,
          `Calavera cannot read all of ${path} (EACCES), so eject leaves it. Make it readable, with everything in it, or remove it yourself.`,
        );
        assert.match(result.message, /^Removed \d+ items? in 3 folders\. \d+ items? could not/);
        // Only what depends on the entry stays with it, and the last record of its folder.
        const expected = new Set([path, ".calavera/state.json"]);
        if (path === ".calavera/cache") expected.add(".gitignore");
        if (PACKAGE_FOLDER.startsWith(path)) expected.add(".calavera/artifacts.lock.json");
        // Package folders are staged in this one.
        if (hidden === ".calavera/tmp") {
          expected.add(PACKAGE_FOLDER).add(".calavera/artifacts.lock.json");
        }
        assert.deepEqual(kept.map((item) => item.path).toSorted(), [...expected].toSorted());
        if (hidden !== undefined) {
          assert.equal(await readFile(join(locked, "mine.md"), "utf8"), "mine\n");
        }

        const second = await eject(join(root, "packages/lib"));
        assert.equal(second.status, "ejected");
        assert.deepEqual(Object.keys(listed(second)), ["packages/app"]);
        assert.equal((await eject(root)).status, "nothing-to-do");
      });
    },
  );
}

for (const [label, before, after] of /** @type {const} */ ([
  ["becomes unreadable", 0o755, 0o000],
  ["becomes readable", 0o000, 0o755],
])) {
  for (const path of [".calavera/tmp", ".calavera/cache", ".agents/skills/calavera"]) {
    test(`a folder in ${path} that ${label} after the list stops the run`, needsModes, async () => {
      await inWorkspace(async (root) => {
        await workspaceWithFullMember();
        const locked = join(root, "packages/app", path, "private");
        await write(join(locked, "mine.md"), "mine\n");
        const unchanged = await snapshotDirectory(".");
        await chmod(locked, before);
        try {
          await assert.rejects(
            approve(root, () => chmod(locked, after)),
            (/** @type {Error} */ error) =>
              error.message.includes(`because packages/app/${path} changed since eject listed`),
          );
        } finally {
          await chmod(locked, 0o755);
        }
        assert.deepEqual(await snapshotDirectory("."), unchanged);
      });
    });
  }
}

test("an entry that disappears while eject reads it is listed as it is then", async (t) => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await smallFootprint(".");
    const gone = join(root, ".calavera/tmp/eject-abc123/package/payload");
    await write(join(gone, "file"), "x\n");
    const original = fsPromises.readdir;
    let reads = 0;
    const mock = t.mock.method(fsPromises, "readdir", async (/** @type {any[]} */ ...args) => {
      if (resolve(String(args[0])) === gone) {
        reads += 1;
        // Another process deletes the folder between two reads.
        await rm(gone, { recursive: true });
      }
      return /** @type {Function} */ (original)(...args);
    });
    syncBuiltinESMExports();
    /** @type {EjectResult} */
    let result;
    try {
      result = await eject(root, ["--dry-run"]);
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(reads, 1);
    assert.deepEqual(listed(result), { ".": [...SMALL_PATHS, ".calavera/tmp"].toSorted() });
  });
});

test("a file listed as one file is never removed as a folder that takes its place", async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await smallFootprint(".");
    const items = ["state", "recipe", "calavera-guidance"].map((kind) => ({
      kind: /** @type {import("../src/eject.js").EjectItemKind} */ (kind),
      path:
        { state: ".calavera/state.json", recipe: "calavera.config.json" }[kind] ?? "CALAVERA.md",
      action: /** @type {const} */ ("delete"),
      edits: /** @type {const} */ ("not-checked"),
      seen: "",
    }));
    for (const { path } of items) {
      await rm(path);
      await write(join(path, "mine.md"), "mine\n");
    }
    const outcome = await removeItems({ root, items }, EJECT_WORDS);
    assert.deepEqual(outcome.removed, []);
    for (const { path } of items) {
      assert.equal(await readFile(join(path, "mine.md"), "utf8"), "mine\n");
    }
  });
});

test("a folder that takes the place of a listed file or link is never removed", async () => {
  await inWorkspace(async (root, outside) => {
    await manifest(".");
    await write(".agents/skills/calavera", "a file\n");
    await mkdir(".calavera/packages/skill-x", { recursive: true });
    await symlink(outside, ".calavera/cache");
    await symlink(outside, ".calavera/packages/skill-x/1.0.0");
    const paths = [
      ".agents/skills/calavera",
      ".calavera/cache",
      ".calavera/packages/skill-x/1.0.0",
    ];
    const { folders } = await eject(root, ["--dry-run"]);
    assert.deepEqual(folders[0]?.items.map(({ path }) => path).toSorted(), paths);
    const items = folders[0]?.items.map((item) => ({ ...item, seen: "" })) ?? [];
    for (const path of paths) {
      await unlink(path);
      await write(join(path, "mine.md"), "mine\n");
    }
    assert.deepEqual((await removeItems({ root, items }, EJECT_WORDS)).removed, []);
    for (const path of paths) {
      assert.equal(await readFile(join(path, "mine.md"), "utf8"), "mine\n");
    }
  });
});

test(
  "a link to something eject cannot read is still only a link, so it goes",
  needsModes,
  async () => {
    await inWorkspace(async (root, outside) => {
      await manifest(".");
      await write(".calavera/state.json", "{}\n");
      const target = join(outside, "private.md");
      await write(target, "mine\n");
      await chmod(target, 0o000);
      try {
        for (const path of ["calavera.config.json", "CALAVERA.md"]) await symlink(target, path);
        const result = await eject(root);
        assert.equal(result.status, "ejected");
        assert.deepEqual(await snapshotDirectory("."), await onlyManifest());
      } finally {
        await chmod(target, 0o644);
      }
      assert.equal(await readFile(target, "utf8"), "mine\n");
    });
  },
);

/** What is left of a project with one manifest and nothing else. */
async function onlyManifest() {
  const all = await snapshotDirectory(".");
  return Object.fromEntries(
    Object.entries(all).filter(([path]) => path === "package.json" || path.startsWith(".git/")),
  );
}

test(
  "an unreadable state leaves no empty AGENTS.md behind after the second run",
  needsModes,
  async () => {
    await inWorkspace(async (root) => {
      await manifest(".");
      await agentBootstrap({ mcpHarness: "claude-code", packageManager: "npm" });
      await chmod(".calavera/state.json", 0o000);
      try {
        assert.equal((await eject(root)).status, "failed");
      } finally {
        await chmod(".calavera/state.json", 0o644);
      }
      assert.equal((await eject(root)).status, "ejected");
      assert.equal("AGENTS.md" in (await snapshotDirectory(".")), false);
    });
  },
);

test("an item eject cannot read is not counted as one it would remove", needsModes, async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await write(".calavera/state.json", "{}\n");
    await chmod(".calavera/state.json", 0o000);
    try {
      const { message } = await eject(root, ["--dry-run"]);
      assert.match(message, /eject would remove 0 items\. It cannot read 1 item, and leaves it\.$/);
      // There is nothing to approve.
      const result = await runIn(root, () =>
        ejectProject(parseArgs(["eject"]), {
          interactive: true,
          show: () => {},
          confirm: async () => assert.fail("asked"),
        }),
      );
      assert.equal(result.status, "failed");
    } finally {
      await chmod(".calavera/state.json", 0o644);
    }
  });
});

test(
  "the counts keep items apart that eject cannot read, and name the workspace root",
  needsModes,
  async () => {
    await inWorkspace(async (root) => {
      await manifest(".", ["packages/*"]);
      await manifest("packages/app");
      await smallFootprint(".");
      await write(".calavera/tmp/apply-plan.json", "{}\n");
      assert.doesNotMatch((await eject(root, ["--dry-run"])).message, /cannot read/);
      await chmod(".calavera/state.json", 0o000);
      await chmod("CALAVERA.md", 0o000);
      try {
        const dryRun = await eject(root, ["--dry-run"]);
        assert.match(
          dryRun.message,
          /eject would remove 4 items in 1 folder\. It cannot read 2 items, and leaves them\. The list/,
        );
        // An item that cannot be read hides no other one.
        assert.ok(listed(dryRun)["."]?.includes(".calavera/tmp/apply-plan.json"));
        assert.match((await eject(root)).message, /run eject again in the workspace root\.$/);
      } finally {
        await chmod(".calavera/state.json", 0o644);
        await chmod("CALAVERA.md", 0o644);
      }
    });
    await inWorkspace(async (root) => {
      await manifest(".");
      await write(".calavera/state.json", "{}\n");
      await chmod(".calavera/state.json", 0o000);
      try {
        assert.match((await eject(root)).message, /Fix the cause, then run eject again\.$/);
      } finally {
        await chmod(".calavera/state.json", 0o644);
      }
    });
  },
);

test("an edit made while eject reads the list a second time stops the run", async () => {
  await inWorkspace(async (root, outside) => {
    const signal = join(outside, "edit-now");
    const edited = [
      "CALAVERA.md",
      ".agents/skills/calavera/SKILL.md",
      "calavera.config.json",
      ".gitignore",
    ];
    // The formatter runs during the second list, after eject has read every item once more.
    await vitePlusStub(
      `try { fs.unlinkSync(${JSON.stringify(signal)}); for (const path of ${JSON.stringify(edited)}) fs.appendFileSync(path, "\\n"); } catch (error) { if (error.code !== "ENOENT") throw error; }`,
    );
    await smallFootprint(".");
    await write(".agents/skills/calavera/SKILL.md", "# Skill\n");
    await write(".gitignore", GITIGNORE_TEXT);
    await assert.rejects(
      approve(root, () => writeFile(signal, "")),
      (/** @type {Error} */ error) => {
        assert.match(error.message, /^eject stopped before removing anything, because .* changed/);
        for (const path of [...edited.slice(2), "CALAVERA.md", ".agents/skills/calavera"]) {
          assert.ok(error.message.includes(path), path);
        }
        return true;
      },
    );
    for (const path of edited) assert.match(await readFile(path, "utf8"), /\n\n$/, path);
    assert.equal(await readFile(".calavera/state.json", "utf8"), "{}\n");
  });
});

test(
  "a .calavera folder that cannot be entered stops eject with the remedy",
  needsModes,
  async () => {
    // As the only folder, as a member, and where another member holds a record.
    for (const [folder, name, footprint] of /** @type {const} */ ([
      [".", "", false],
      ["packages/b", "In packages/b: ", false],
      ["packages/b", "In packages/b: ", true],
    ])) {
      await inWorkspace(async (root) => {
        await manifest(".", folder === "." ? undefined : ["packages/*"]);
        if (folder !== ".") {
          await manifest("packages/a");
          await manifest("packages/b");
        }
        if (footprint) await smallFootprint("packages/a");
        const calavera = join(folder, ".calavera");
        await write(join(calavera, "state.json"), "{}\n");
        await chmod(calavera, 0o000);
        try {
          await assert.rejects(eject(root), (/** @type {Error} */ error) => {
            const start = `${name}eject stopped before removing anything, because it cannot read everything it would remove: EACCES`;
            assert.ok(error.message.startsWith(start), error.message);
            assert.ok(error.cause instanceof Error);
            assert.match(
              error.message,
              /\.calavera\/.*'\. Fix the permission, then run eject again\.$/,
            );
            return true;
          });
          if (footprint)
            assert.equal(await readFile("packages/a/CALAVERA.md", "utf8"), "# Edited\n");
        } finally {
          await chmod(calavera, 0o755);
        }
      });
    }
  },
);

test("a record behind a linked .calavera does not make eject cover the workspace", async () => {
  await inWorkspace(async (root, outside) => {
    await manifest(".", ["packages/*"]);
    await manifest("packages/a");
    await manifest("packages/b");
    await write(join(outside, "state.json"), "{}\n");
    await symlink(outside, "packages/a/.calavera");
    await write("packages/a/CALAVERA.md", "# Edited\n");
    await write("packages/b/CALAVERA.md", "# Edited\n");
    assert.deepEqual(listed(await eject(join(root, "packages/b"), ["--dry-run"])), {
      ".": ["CALAVERA.md"],
    });
  });
});

test("a dry run never recovers a transaction that an interrupted command left meanwhile", async (t) => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await smallFootprint(".");
    const journal = ".calavera/artifact-transaction.json";
    await write(journal, "{ bad");
    const { lstat } = fsPromises;
    let hidden = true;
    // The journal arrives right after eject looked for one.
    const mock = t.mock.method(fsPromises, "lstat", async (/** @type {any[]} */ ...args) => {
      if (hidden && resolve(String(args[0])) === join(root, journal)) {
        hidden = false;
        throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      }
      return /** @type {Function} */ (lstat)(...args);
    });
    syncBuiltinESMExports();
    try {
      for (const args of [["--dry-run"], []]) {
        hidden = true;
        assert.equal((await eject(root, args)).status, args.length > 0 ? "dry-run" : "refused");
        assert.equal(hidden, false);
      }
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(await readFile(journal, "utf8"), "{ bad");
  });
});

test(
  "a marker file outside the project that cannot be read is reported and stops nothing",
  needsModes,
  async () => {
    for (const { path, prepare, locked } of [
      {
        path: ".gitignore",
        locked: "ignore",
        prepare: async (/** @type {string} */ outside) => {
          await write(join(outside, "ignore"), GITIGNORE_TEXT);
          await symlink(join(outside, "ignore"), ".gitignore");
        },
      },
      {
        path: HOOK,
        locked: "hooks/pre-commit",
        prepare: async (/** @type {string} */ outside) => {
          await write(join(outside, "hooks/pre-commit"), HOOK_TEXT);
          await symlink(join(outside, "hooks"), ".vite-hooks");
        },
      },
    ]) {
      await inWorkspace(async (root, outside) => {
        await manifest(".");
        await write("CALAVERA.md", "# Edited\n");
        await prepare(outside);
        await chmod(join(outside, locked), 0o000);
        try {
          const result = await eject(root);
          assert.equal(result.status, "ejected");
          assert.deepEqual(listed(result), { ".": ["CALAVERA.md"] });
          assert.deepEqual(result.folders[0]?.reported, [
            {
              path,
              reason: `${path} leads to a file outside the project that eject cannot read (EACCES), so eject leaves it. Delete any Calavera markers there yourself.`,
            },
          ]);
        } finally {
          await chmod(join(outside, locked), 0o755);
        }
      });
    }
  },
);

test(
  "the bootstrap and eject finish when a folder of the workspace cannot be entered",
  needsModes,
  async () => {
    for (const mode of [0o000, 0o111, 0o444]) {
      await inWorkspace(async (root) => {
        await manifest(".", ["packages/*"]);
        await manifest("packages/a");
        // Without it the mode is unknown, and the bootstrap stops (ADR-0035, Decision 4).
        await startManaged();
        await chmod("packages", mode);
        try {
          // The bootstrap looks for the folders of the workspace too, to find the mode.
          await agentBootstrap({ mcpHarness: "skip" });
          assert.ok((await readFile("CALAVERA.md", "utf8")).length > 0);
          const result = await eject(root);
          assert.equal(result.status, "ejected", mode.toString(8));
          await assert.rejects(readFile("CALAVERA.md"), { code: "ENOENT" });
        } finally {
          await chmod("packages", 0o755);
        }
      });
    }
  },
);

test(
  "a marker file that is inside the project, or could be, stops eject when it cannot be read",
  needsModes,
  async () => {
    // Behind a folder it cannot enter, eject cannot tell where the file is.
    for (const locked of ["shared/ignore", "shared"]) {
      await inWorkspace(async (root) => {
        await manifest(".");
        await write("CALAVERA.md", "# Edited\n");
        await write("shared/ignore", GITIGNORE_TEXT);
        await symlink("shared/ignore", ".gitignore");
        await chmod(locked, 0o000);
        try {
          await assert.rejects(eject(root), /EACCES.*Fix the permission, then run eject again\.$/);
          assert.equal(await readFile("CALAVERA.md", "utf8"), "# Edited\n");
        } finally {
          await chmod(locked, 0o755);
        }
      });
    }
  },
);

test("a disk error behind a link stops eject instead of hiding the file", async (t) => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await write("CALAVERA.md", "# Edited\n");
    await write("shared", GITIGNORE_TEXT);
    await symlink("shared", ".gitignore");
    const { stat } = fsPromises;
    const mock = t.mock.method(fsPromises, "stat", async (/** @type {any[]} */ ...args) => {
      if (resolve(String(args[0])) === join(root, ".gitignore")) {
        throw Object.assign(new Error("EIO: i/o error"), { code: "EIO" });
      }
      return /** @type {Function} */ (stat)(...args);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(eject(root), { code: "EIO" });
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(await readFile("CALAVERA.md", "utf8"), "# Edited\n");
  });
});

test("the report of a folder outside the workspace names every kind of leftover", async () => {
  for (const { prepare, paths } of [
    { prepare: () => symlink("missing", "vendor/.calavera"), paths: [".calavera"] },
    { prepare: () => mkdir("vendor/.calavera"), paths: [".calavera"] },
    { prepare: () => write(join("vendor", LOCK_FILE), "{}"), paths: [LOCK_FILE] },
  ]) {
    await inWorkspace(async (root) => {
      await manifest(".", ["vendor"]);
      await manifest("vendor");
      assert.equal(git("vendor", ["init", "-q"]).status, 0);
      await smallFootprint(".");
      await prepare();
      const { elsewhere } = await eject(root);
      assert.deepEqual(
        elsewhere.map(({ directory, paths: named }) => [directory, named]),
        [["vendor", paths]],
      );
    });
  }
});

test(
  "a .calavera outside the workspace that cannot be entered hides only itself",
  needsModes,
  async () => {
    await inWorkspace(async (root) => {
      await manifest(".", ["vendor"]);
      await manifest("vendor");
      assert.equal(git("vendor", ["init", "-q"]).status, 0);
      await smallFootprint(".");
      await smallFootprint("vendor");
      await chmod("vendor/.calavera", 0o000);
      try {
        const { elsewhere } = await eject(root);
        assert.deepEqual(
          elsewhere.map(({ paths }) => paths.toSorted()),
          [SMALL_PATHS.filter((path) => path !== ".calavera/state.json")],
        );
      } finally {
        await chmod("vendor/.calavera", 0o755);
      }
    });
  },
);

test(
  "a .coderabbit.yaml stops eject when it cannot be read, but not as a link",
  needsModes,
  async () => {
    await inWorkspace(async (root, outside) => {
      await manifest(".");
      await write("CALAVERA.md", "# Edited\n");
      await write(".coderabbit.yaml", `${CODE_RABBIT_CONFIG_FIRST_LINE}\n`);
      await chmod(".coderabbit.yaml", 0o000);
      await assert.rejects(eject(root), /EACCES.*Fix the permission, then run eject again\.$/);
      await rm(".coderabbit.yaml");

      await write(join(outside, "locked/config"), `${CODE_RABBIT_CONFIG_FIRST_LINE}\n`);
      await symlink(join(outside, "locked/config"), ".coderabbit.yaml");
      await chmod(join(outside, "locked"), 0o000);
      try {
        const result = await eject(root);
        assert.equal(result.status, "ejected");
        assert.deepEqual(
          result.folders[0]?.reported.map(({ path }) => path),
          [".coderabbit.yaml"],
        );
      } finally {
        await chmod(join(outside, "locked"), 0o755);
      }
    });
  },
);

test("a link at .calavera that leads nowhere readable goes as a link", async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await symlink(".calavera", ".calavera");
    await write("CALAVERA.md", "# Edited\n");
    assert.equal((await eject(root)).status, "ejected");
    assert.deepEqual(await snapshotDirectory("."), await onlyManifest());
  });
});

test("a link to a .calavera folder without permission goes as a link", needsModes, async () => {
  await inWorkspace(async (root, outside) => {
    await manifest(".");
    await symlink(outside, ".calavera");
    await chmod(outside, 0o000);
    try {
      assert.equal((await eject(root)).status, "ejected");
      assert.deepEqual(await snapshotDirectory("."), await onlyManifest());
    } finally {
      await chmod(outside, 0o755);
    }
  });
});

test("a link that leads back to itself above an item stops eject with the remedy", async () => {
  for (const path of [".agents", ".agents/skills", ".agents/calavera", ".vite-hooks"]) {
    await inWorkspace(async (root) => {
      await manifest(".");
      await smallFootprint(".");
      await rm(path, { recursive: true, force: true });
      await mkdir(dirname(path), { recursive: true });
      await symlink(resolve(path), path);
      await assert.rejects(eject(root), (/** @type {Error} */ error) => {
        assert.match(
          error.message,
          /^eject stopped before removing anything, because a symbolic link leads back to itself: ELOOP.*'\. Repair or remove that link, then run eject again\.$/,
          path,
        );
        assert.ok(error.message.includes(join(root, path)), error.message);
        return true;
      });
      assert.equal(await readFile(".calavera/state.json", "utf8"), "{}\n");
    });
  }
});

test("a formatter that fails stops eject with a remedy that names eject", async () => {
  for (const { installed, remedy } of [
    { installed: true, remedy: "vite.config.ts prints nothing when vp fmt loads it" },
    { installed: false, remedy: "Run vp install" },
  ]) {
    await inWorkspace(async (root) => {
      await vitePlusStub('process.stdout.write("noise\\n");');
      if (!installed) await rm("node_modules", { recursive: true });
      await smallFootprint(".");
      const before = await snapshotDirectory(".");
      await assert.rejects(eject(root), (/** @type {Error} */ error) => {
        assert.ok(error instanceof FormatterFailure);
        const text = formatErrorChain(error, {});
        assert.ok(text.startsWith("eject stopped before removing anything. "), text);
        assert.ok(error.message.endsWith(`${remedy}, then run eject again.`), text);
        assert.doesNotMatch(text, /run Calavera again/);
        assert.equal(text.includes("Caused by: Cannot find module"), !installed);
        return true;
      });
      assert.deepEqual(await snapshotDirectory("."), before);
    });
  }
});

test("a failed recovery gives one remedy", async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await write(".calavera/artifact-transaction.json", "{ bad");
    await assert.rejects(eject(root), (/** @type {Error} */ error) => {
      const text = formatErrorChain(error, {});
      assert.match(
        text,
        /failed: [^\n]*artifact-transaction\.json cannot be parsed as JSON: [^.]*\. Correct the JSON there, then run the command again\.$/,
      );
      return true;
    });
  });
});

test("an error other than a missing permission stops the run", async (t) => {
  for (const path of [".calavera/state.json", "CALAVERA.md", ".mcp.json", ".calavera/packages"]) {
    await inWorkspace(async (root) => {
      await manifest(".");
      await smallFootprint(".");
      await write(".calavera/packages/skill-x/1.0.0/package.json", "{}\n");
      await write(".mcp.json", "{}\n");
      const before = await snapshotDirectory(".");
      const mocks = /** @type {const} */ (["readFile", "readdir"]).map((name) => {
        const original = /** @type {Function} */ (fsPromises[name]);
        return t.mock.method(fsPromises, name, async (/** @type {any[]} */ ...args) => {
          if (resolve(String(args[0])) === join(root, path)) {
            throw Object.assign(new Error("EIO: i/o error"), {
              code: "EIO",
              message: "EIO: i/o error",
            });
          }
          return original(...args);
        });
      });
      syncBuiltinESMExports();
      try {
        await assert.rejects(eject(root), { code: "EIO" }, path);
      } finally {
        for (const mock of mocks) mock.mock.restore();
        syncBuiltinESMExports();
      }
      assert.deepEqual(await snapshotDirectory("."), before);
    });
  }
});

test("a blank AGENTS.md that no record names as Calavera's stays", async () => {
  for (const [state, text, goes] of /** @type {const} */ ([
    ["{}", "", false],
    ["{}", "\n\n", false],
    ['{ "createdAgentsFile": true }', "\n\n", true],
    ['{ "createdAgentsFile": true }', "# Mine\n", false],
  ])) {
    await inWorkspace(async (root) => {
      await manifest(".");
      await write(".calavera/state.json", state);
      await writeFile("AGENTS.md", text);
      const result = await eject(root);
      assert.equal(result.status, "ejected");
      assert.equal("AGENTS.md" in (await snapshotDirectory(".")), !goes);
      const item = result.folders[0]?.items.find(({ path }) => path === "AGENTS.md");
      assert.equal(item?.edits, goes ? "unedited" : undefined);
    });
  }
});

test("a change inside the cache while the prompt waits does not stop the run", async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await write(".calavera/cache/npm/index", "x\n");
    const result = await approve(root, () => write(".calavera/cache/npm/more", "y\n"));
    assert.equal(result.status, "ejected");
    assert.deepEqual(await snapshotDirectory("."), await onlyManifest());
  });
});

test("--config makes the run cover a workspace that holds no other record", async () => {
  await inWorkspace(async (root) => {
    await manifest(".", ["packages/*"]);
    await manifest("packages/app");
    await write("tooling.json", '{ "integrations": [] }\n');
    await write("packages/app/CALAVERA.md", "# Edited\n");
    assert.deepEqual(listed(await eject(root, ["--dry-run", "--config", "tooling.json"])), {
      "packages/app": ["CALAVERA.md"],
      ".": ["tooling.json"],
    });
  });
});

test("an empty folder behind a folder that leads away is reported and stays", async () => {
  await inWorkspace(async (root, outside) => {
    await manifest(".");
    await smallFootprint(".");
    await mkdir(join(outside, "agents/calavera"), { recursive: true });
    await symlink(join(outside, "agents"), ".agents");
    const before = await snapshotDirectory(outside);
    const result = await eject(root);
    assert.deepEqual(
      result.folders[0]?.reported.map(({ path }) => path),
      [".agents/calavera"],
    );
    assert.deepEqual(await snapshotDirectory(outside), before);
  });
  // The same when the folder is a repository of its own.
  await inWorkspace(async (root) => {
    await manifest(".");
    await smallFootprint(".");
    await mkdir(".agents/calavera", { recursive: true });
    assert.equal(git(".agents", ["init", "-q"]).status, 0);
    await eject(root);
    assert.equal((await fsPromises.stat(".agents/calavera")).isDirectory(), true);
  });
});

test("eject removes the temporary folder it staged in, also when TMPDIR names it", async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await write(".calavera/packages/skill-x/1.0.0/package.json", "{}\n");
    await mkdir(".calavera/tmp");
    const before = process.env["TMPDIR"];
    process.env["TMPDIR"] = join(root, ".calavera/tmp");
    try {
      assert.equal((await eject(root)).status, "ejected");
    } finally {
      if (before === undefined) delete process.env["TMPDIR"];
      else process.env["TMPDIR"] = before;
    }
    assert.deepEqual(await snapshotDirectory("."), await onlyManifest());
  });
});

test("eject writes nothing into a repository in .calavera/tmp", async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await write(".calavera/packages/skill-x/1.0.0/package.json", "{}\n");
    await write(".calavera/tmp/work.md", "Not pushed yet.\n");
    assert.equal(git(".calavera/tmp", ["init", "-q"]).status, 0);
    const before = await snapshotDirectory(".calavera/tmp");
    await eject(root);
    assert.deepEqual(await snapshotDirectory(".calavera/tmp"), before);
  });
});

test(
  "an emptied folder that cannot be removed keeps the record, so a second run finishes",
  needsModes,
  async () => {
    for (const [holder, emptied, file] of /** @type {const} */ ([
      [".agents", ".agents/calavera", ".agents/calavera/mcp.md"],
      [
        ".calavera/packages",
        ".calavera/packages/skill-x",
        ".calavera/packages/skill-x/1.0.0/package.json",
      ],
    ])) {
      await inWorkspace(async (root) => {
        await manifest(".", ["packages/*"]);
        await manifest("packages/app");
        await smallFootprint("packages/app");
        await write(join("packages/app", file), "{}\n");
        await chmod(join("packages/app", holder), 0o555);
        /** @type {EjectResult} */
        let result;
        try {
          result = await eject(root);
        } finally {
          await chmod(join("packages/app", holder), 0o755);
        }
        assert.equal(result.status, "failed");
        const kept = result.folders[0]?.items.filter(({ outcome }) => outcome !== "removed") ?? [];
        assert.deepEqual(
          kept.map(({ path, outcome }) => [path, outcome]).toSorted(),
          [
            [".calavera/state.json", "skipped"],
            [emptied, "failed"],
          ].toSorted(),
        );
        assert.equal((await eject(root)).status, "ejected");
        await assert.rejects(fsPromises.lstat(join("packages/app", emptied)), { code: "ENOENT" });
      });
    }
  },
);

test(
  "a folder that failed and has no record is named, and a run there finishes",
  needsModes,
  async () => {
    await inWorkspace(async (root) => {
      await manifest(".", ["packages/*"]);
      await smallFootprint(".");
      for (const folder of ["packages/a", "packages/b"]) {
        await manifest(folder);
        await write(join(folder, "CALAVERA.md"), "# Edited\n");
        await chmod(join(folder, "CALAVERA.md"), 0o000);
      }
      const { message } = await eject(root);
      for (const folder of ["packages/a", "packages/b"]) {
        await chmod(join(folder, "CALAVERA.md"), 0o644);
      }
      assert.match(message, /run eject again in packages\/a and packages\/b\.$/);
      for (const folder of ["packages/a", "packages/b"]) {
        assert.equal((await eject(join(root, folder))).status, "ejected");
        await assert.rejects(fsPromises.lstat(join(folder, "CALAVERA.md")), { code: "ENOENT" });
      }
    });
  },
);

test("a harness file that breaks while the prompt waits stops the run", async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await smallFootprint(".");
    /** @type {Record<string, string>} */
    let before = {};
    await assert.rejects(
      approve(root, async () => {
        await writeFile(".mcp.json", '{ "mcpServers": { "calavera": ');
        before = await snapshotDirectory(".");
      }),
      /^Error: eject stopped before removing anything: \.mcp\.json cannot be parsed as JSON/,
    );
    assert.deepEqual(await snapshotDirectory("."), before);
  });
  // In a workspace, the message names the folder.
  await inWorkspace(async (root) => {
    await manifest(".", ["packages/*"]);
    await manifest("packages/app");
    await smallFootprint(".");
    await writeFile("packages/app/.mcp.json", "{ bad");
    await assert.rejects(
      eject(root),
      /^Error: In packages\/app: eject stopped before removing anything: \.mcp\.json cannot be/,
    );
  });
});

test("a workspace folder that arrives while the prompt waits stops the run", async () => {
  await inWorkspace(async (root) => {
    await manifest(".", ["packages/*"]);
    await smallFootprint(".");
    /** @type {Record<string, string>} */
    let before = {};
    await assert.rejects(
      approve(root, async () => {
        await smallFootprint("packages/new");
        before = await snapshotDirectory(".");
      }),
      /because the folders of the workspace changed since eject listed/,
    );
    assert.deepEqual(await snapshotDirectory("."), before);
  });
});

test("a record that arrives in a member while the prompt waits stops a run in one folder", async () => {
  await inWorkspace(async (root) => {
    await manifest(".", ["packages/*"]);
    await manifest("packages/app");
    // Without a record in the workspace, the run covers only the folder it starts in.
    await write("CALAVERA.md", "# Edited\n");
    assert.deepEqual(listed(await eject(root, ["--dry-run"])), { ".": ["CALAVERA.md"] });
    await assert.rejects(
      approve(root, () => smallFootprint("packages/app")),
      /because the folders of the workspace changed since eject listed/,
    );
    assert.equal(await readFile("CALAVERA.md", "utf8"), "# Edited\n");
  });
});

test("a member that only a pending transaction makes one stays in the run that rolls it back", async () => {
  await inWorkspace(async (root) => {
    await manifest(".", ["packages/*"]);
    await smallFootprint(".");
    const folder = join(root, "packages/bare/.calavera");
    await mkdir(join(folder, ".transactions/t1"), { recursive: true });
    await write(
      join(folder, "artifact-transaction.json"),
      `${JSON.stringify({ schemaVersion: 1, transactionRoot: join(folder, ".transactions/t1"), operations: [] })}\n`,
    );
    assert.equal((await eject(root)).status, "ejected");
    await assert.rejects(fsPromises.lstat(folder), { code: "ENOENT" });
  });
});

for (const mode of [0o444, 0o600]) {
  test(
    `a packages folder with mode ${mode.toString(8)}, which can be listed and not entered, is kept`,
    needsModes,
    async () => {
      await inWorkspace(async (root) => {
        await manifest(".", ["packages/*"]);
        await manifest("packages/app");
        await smallFootprint("packages/app");
        await smallFootprint(".");
        const folder = "packages/app/.calavera/packages";
        await write(join(folder, "skill-x/1.0.0/package.json"), "{}\n");
        await chmod(folder, mode);
        /** @type {EjectResult} */
        let result;
        try {
          result = await eject(root);
        } finally {
          await chmod(folder, 0o755);
        }
        const kept = result.folders.flatMap(({ items }) =>
          items.filter(({ outcome }) => outcome !== "removed").map(({ path }) => path),
        );
        assert.deepEqual(kept.toSorted(), [".calavera/packages", ".calavera/state.json"]);
        assert.equal((await eject(root)).status, "ejected");
      });
    },
  );
}

test("an empty folder that cannot be removed is counted once", needsModes, async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await smallFootprint(".");
    await mkdir(".agents/calavera", { recursive: true });
    await chmod(".agents", 0o555);
    try {
      const { message, folders } = await eject(root);
      assert.match(message, / 2 items could not be removed/);
      assert.equal(folders[0]?.items.filter(({ outcome }) => outcome === "failed").length, 1);
    } finally {
      await chmod(".agents", 0o755);
    }
  });
});

test("a workspace file eject cannot use stops it with a remedy", async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await smallFootprint(".");
    await writeFile("pnpm-workspace.yaml", "packages: [a\n");
    const before = await snapshotDirectory(".");
    await assert.rejects(eject(root), (/** @type {Error} */ error) => {
      assert.match(error.message, /^eject stopped before removing anything\. Calavera cannot tell/);
      assert.match(error.message, /column \d+\. Repair the file, then run eject again\.$/);
      assert.ok(error.cause instanceof Error);
      return true;
    });
    assert.deepEqual(await snapshotDirectory("."), before);

    // One remedy, although the JSON parser gives one of its own.
    await rm("pnpm-workspace.yaml");
    await writeFile("package.json", "{ bad");
    await assert.rejects(eject(root), (/** @type {Error} */ error) => {
      assert.match(error.message, /line 1, column \d+\. Repair the file, then run eject again\.$/);
      assert.equal(error.message.split("package.json").length, 2);
      assert.doesNotMatch(error.message, /run the command again/);
      return true;
    });
  });
});

// ---- Decision 2: which folders belong to the project ----

/** The workspace of ADR-0033, Decision 2, with a footprint in every folder. */
async function nestedWorkspace() {
  await manifest(".", ["packages/*"]);
  await manifest("packages/app", ["plugins/*"]);
  await manifest("packages/app/plugins/one");
  await manifest("packages/lib");
  await manifest("packages/vendor");
  assert.equal(git("packages/vendor", ["init", "-q"]).status, 0);
  await manifest("examples/demo");
  for (const folder of [
    ".",
    "packages/app",
    "packages/app/plugins/one",
    "packages/lib",
    "packages/vendor",
    "examples/demo",
  ]) {
    await smallFootprint(folder);
  }
}
const COVERED = ["packages/app", "packages/app/plugins/one", "packages/lib", "."];

test("eject leaves the same project behind from the root, a member, and a nested workspace", async () => {
  /** @type {Record<string, string>[]} */
  const after = [];
  for (const start of COVERED) {
    await inWorkspace(async (root) => {
      await nestedWorkspace();
      const outsideBefore = [
        await snapshotDirectory("packages/vendor"),
        await snapshotDirectory("examples/demo"),
      ];
      const result = await eject(join(root, start));
      assert.equal(result.status, "ejected", start);
      assert.deepEqual(
        listed(result),
        Object.fromEntries(COVERED.map((folder) => [folder, SMALL_PATHS])),
        start,
      );
      // The submodule is named with its reason and the remedy, and not changed.
      assert.deepEqual(
        result.elsewhere.map(({ reason }) => reason),
        ["it belongs to another Git repository, such as a submodule"],
      );
      assert.deepEqual(result.elsewhere[0]?.paths.toSorted(), SMALL_PATHS);
      assert.equal(result.elsewhere[0]?.directory, "packages/vendor");
      assert.deepEqual(
        [await snapshotDirectory("packages/vendor"), await snapshotDirectory("examples/demo")],
        outsideBefore,
      );
      await rm(".git", { recursive: true });
      await rm("packages/vendor/.git", { recursive: true });
      after.push(await snapshotDirectory("."));
    });
  }
  for (const snapshot of after) assert.deepEqual(snapshot, after[0]);
});

for (const [start, name] of [
  ["packages/vendor", "a submodule"],
  ["examples/demo", "a folder no workspace root lists"],
]) {
  test(`eject in ${name} leaves the workspace around it unchanged`, async () => {
    await inWorkspace(async (root) => {
      await nestedWorkspace();
      const around = async () =>
        Object.fromEntries(
          Object.entries(await snapshotDirectory(".")).filter(
            ([path]) => !path.startsWith(`${start}/`),
          ),
        );
      const before = await around();
      const result = await eject(join(root, /** @type {string} */ (start)));
      assert.equal(result.status, "ejected");
      assert.deepEqual(listed(result), { ".": SMALL_PATHS });
      assert.deepEqual(await around(), before);
    });
  });
}

test("a workspace that Calavera does not manage is ignored, and the folder eject runs in is not", async () => {
  await inWorkspace(async (root) => {
    await manifest(".", ["packages/*"]);
    for (const folder of [".", "packages/app", "packages/lib"]) {
      if (folder !== ".") await manifest(folder);
      // No folder has a state, a lock, or a recipe, so these can be the person's own files.
      await writeFile(join(folder, "CALAVERA.md"), "# Mine\n");
    }
    const result = await eject(join(root, "packages/app"));
    assert.deepEqual(listed(result), { ".": ["CALAVERA.md"] });
    assert.deepEqual(result.elsewhere, []);
    assert.equal(await readFile("CALAVERA.md", "utf8"), "# Mine\n");
    assert.equal(await readFile("packages/lib/CALAVERA.md", "utf8"), "# Mine\n");

    // One managed folder makes the workspace managed (ADR-0030, Decision 4).
    await writeFile("packages/lib/calavera.config.json", "{}\n");
    const managed = await eject(join(root, "packages/app"));
    assert.deepEqual(listed(managed), {
      "packages/lib": ["CALAVERA.md", "calavera.config.json"],
      ".": ["CALAVERA.md"],
    });
  });
});

test("a member folder without a package.json is covered when it holds a record of Calavera's", async () => {
  await inWorkspace(async (root) => {
    await manifest(".", ["packages/*"]);
    await smallFootprint(".");
    await smallFootprint("packages/bare");
    // Without a record, a folder that a pattern matches is only a folder.
    await writeFile("packages/notes.md", "mine\n");
    await write("packages/plain/CALAVERA.md", "# Mine\n");
    const fromRoot = listed(await eject(root, ["--dry-run"]));
    assert.deepEqual(fromRoot, { "packages/bare": SMALL_PATHS, ".": SMALL_PATHS });
    assert.deepEqual(listed(await eject(join(root, "packages/bare"), ["--dry-run"])), fromRoot);
    assert.deepEqual(listed(await eject(join(root, "packages/plain"), ["--dry-run"])), {
      ".": ["CALAVERA.md"],
    });
  });
});

test("a workspace without Git is covered whole, and a member with a repository of its own is not", async () => {
  await inWorkspace(
    async (root) => {
      await manifest(".", ["packages/*"]);
      for (const folder of [".", "packages/app", "packages/own"]) {
        if (folder !== ".") await manifest(folder);
        await smallFootprint(folder);
      }
      assert.equal(git("packages/own", ["init", "-q"]).status, 0);
      const before = await snapshotDirectory("packages/own");
      const result = await eject(join(root, "packages/app"));
      assert.deepEqual(Object.keys(listed(result)), ["packages/app", "."]);
      assert.deepEqual(await snapshotDirectory("packages/own"), before);
    },
    { repository: false },
  );
});

for (const [file, text] of [
  ["package.json", "{bad"],
  ["pnpm-workspace.yaml", "packages: [\n"],
]) {
  test(`a workspace ${file} that cannot be parsed stops eject in every folder`, async () => {
    await inWorkspace(async (root) => {
      await manifest(".", ["packages/*"]);
      await manifest("packages/app");
      await smallFootprint(".");
      await smallFootprint("packages/app");
      await writeFile(/** @type {string} */ (file), /** @type {string} */ (text));
      const before = await snapshotDirectory(".");
      for (const start of [".", "packages/app"]) {
        await assert.rejects(
          eject(join(root, start)),
          (/** @type {Error} */ error) =>
            error.message.includes(join(root, /** @type {string} */ (file))),
          start,
        );
      }
      assert.deepEqual(await snapshotDirectory("."), before);
    });
  });
}

// ---- Decision 3: what eject never touches ----

/**
 * Runs `eject --yes` in a workspace that `build` changed, and asserts that the folder outside the
 * repository is unchanged.
 *
 * @param {(root: string, outside: string) => Promise<void>} build
 * @param {(result: EjectResult, root: string) => Promise<void>} check
 */
async function ejectBeside(build, check) {
  await inWorkspace(async (root, outside) => {
    await manifest(".", ["packages/*"]);
    await manifest("packages/app");
    await smallFootprint("packages/app");
    await smallFootprint(outside);
    await manifest(outside);
    await build(root, outside);
    const before = await snapshotDirectory(outside);
    await check(await eject(root), root);
    assert.deepEqual(await snapshotDirectory(outside), before);
  });
}

test("a workspace pattern with .. finds no member outside the root", async () => {
  await ejectBeside(
    () => manifest(".", ["packages/*", "../outside"]),
    async (result) => {
      assert.deepEqual(listed(result), { "packages/app": SMALL_PATHS });
      assert.deepEqual(
        result.elsewhere.map(({ directory, reason }) => [directory, reason]),
        [["../outside", "it is not below the workspace root that lists it"]],
      );
    },
  );
});

test("a member that a link leads to is outside, and its folder stays as it is", async () => {
  await ejectBeside(
    async (_root, outside) => {
      await manifest(".", ["packages/app", "packages/linked"]);
      await symlink(outside, "packages/linked");
    },
    async (result, root) => {
      assert.deepEqual(listed(result), { "packages/app": SMALL_PATHS });
      assert.deepEqual(
        result.elsewhere.map(({ reason }) => reason),
        ["the symbolic link packages/linked leads to it"],
      );
      assert.ok(Object.hasOwn(await snapshotDirectory(root), join(root, "packages/linked")));
    },
  );
});

/**
 * A member that the search for the project cannot read, and how to make it readable again.
 *
 * @type {[name: string, code: string, close: (outside: string) => Promise<() => Promise<unknown>>][]}
 */
const MEMBERS_THAT_CANNOT_BE_READ = [
  [
    "a .git link into a locked folder",
    "EACCES",
    async (outside) => {
      await write(join(outside, "locked/git"), "");
      await symlink(join(outside, "locked/git"), "packages/a/.git");
      await chmod(join(outside, "locked"), 0o000);
      return async () => {
        await chmod(join(outside, "locked"), 0o755);
        await unlink("packages/a/.git");
      };
    },
  ],
  [
    "a .git link that points to itself",
    "ELOOP",
    async () => {
      await symlink(".git", "packages/a/.git");
      return () => unlink("packages/a/.git");
    },
  ],
  [
    "a folder that can be listed but not entered",
    "EACCES",
    async () => {
      await chmod("packages/a", 0o444);
      return () => chmod("packages/a", 0o755);
    },
  ],
];

for (const [name, code, close] of MEMBERS_THAT_CANNOT_BE_READ) {
  test(
    `eject finishes beside a member with ${name}, keeps the member whole, and names it once`,
    needsModes,
    async () => {
      await inWorkspace(async (root, outside) => {
        await manifest(".", ["packages/**"]);
        for (const member of ["packages/a", "packages/b"]) await manifest(member);
        for (const folder of [".", "packages/a", "packages/b"]) await smallFootprint(folder);
        const before = await snapshotDirectory(join(root, "packages/a"));
        const open = await close(outside);
        try {
          for (const [flag, status] of [
            ["--dry-run", "dry-run"],
            ["--yes", "ejected"],
          ]) {
            const result = await eject(root, [flag ?? ""]);
            assert.equal(result.status, status);
            assert.deepEqual(listed(result), { "packages/b": SMALL_PATHS, ".": SMALL_PATHS });
            assert.deepEqual(
              result.keptFolders.map(({ directory }) => directory),
              ["packages/a"],
            );
            assert.match(
              result.keptFolders[0]?.reason ?? "",
              new RegExp(`^it cannot be read: ${code}`),
            );
          }
        } finally {
          await open();
        }
        assert.deepEqual(await snapshotDirectory(join(root, "packages/a")), before);
        const second = await eject(root);
        assert.deepEqual(listed(second), { "packages/a": SMALL_PATHS });
        assert.deepEqual(second.keptFolders, []);
      });
    },
  );
}

test("an item below a linked parent folder that leads out is kept and reported", async () => {
  await ejectBeside(
    async (_root, outside) => {
      await write(join(outside, "skills/calavera/SKILL.md"), "# Theirs\n");
      await symlink(outside, "packages/app/.agents");
    },
    async (result) => {
      assert.equal(result.status, "ejected");
      assert.deepEqual(listed(result), { "packages/app": SMALL_PATHS });
      assert.match(
        result.folders[0]?.reported.find(({ path }) => path === ".agents/skills/calavera")
          ?.reason ?? "",
        /leads outside the project folder or into another Git repository, so eject leaves it/,
      );
    },
  );
});

test("an .agents folder that is a submodule is kept and reported", async () => {
  await ejectBeside(
    async () => {
      await write("packages/app/.agents/skills/calavera/SKILL.md", "# Shared\n");
      assert.equal(git("packages/app/.agents", ["init", "-q"]).status, 0);
    },
    async (result) => {
      assert.deepEqual(listed(result), { "packages/app": SMALL_PATHS });
      assert.deepEqual(
        result.folders[0]?.reported.map(({ path }) => path),
        [".agents/skills/calavera"],
      );
      assert.equal(
        await readFile("packages/app/.agents/skills/calavera/SKILL.md", "utf8"),
        "# Shared\n",
      );
    },
  );
});

for (const path of [
  ".agents/skills/calavera",
  PACKAGE_FOLDER,
  ".calavera/cache",
  ".calavera/.staging",
  ".calavera/.transactions",
  ".calavera/tmp",
]) {
  test(`a clone inside ${path} is never removed`, async () => {
    await ejectBeside(
      async () => {
        const clone = join("packages/app", path, "deep/clone");
        await write(join(clone, "work.md"), "Not pushed yet.\n");
        assert.equal(git(clone, ["init", "-q"]).status, 0);
      },
      async (result) => {
        const [folder] = result.folders;
        assert.equal(
          folder?.items.some((item) => item.path === path),
          false,
        );
        assert.match(
          folder?.reported.find((report) => report.path === path)?.reason ?? "",
          /deep\/clone\/\.git is a Git repository inside/,
        );
        assert.equal(
          await readFile(join("packages/app", path, "deep/clone/work.md"), "utf8"),
          "Not pushed yet.\n",
        );
        assert.equal(result.status, "ejected");
      },
    );
  });
}

test("a parent folder that becomes a link out of the project after the check is not followed", async () => {
  await inWorkspace(async (root, outside) => {
    await write(".agents/skills/calavera/SKILL.md", "# Skill\n");
    await writeFile("calavera.config.json", "{}\n");
    const items = (await eject(root, ["--dry-run"])).folders[0]?.items ?? [];
    await rename(".agents", join(outside, "agents"));
    await symlink(join(outside, "agents"), ".agents");
    const before = await snapshotDirectory(outside);

    // The check would stop here, so this calls what runs after it.
    const outcome = await removeItems(
      { root, items: items.map((item) => ({ ...item, seen: "" })) },
      EJECT_WORDS,
    );
    assert.deepEqual(
      outcome.failed.map(({ item }) => item.path),
      [".agents/skills/calavera"],
    );
    assert.match(outcome.failed[0]?.error.message ?? "", /leads outside the project folder/);
    assert.deepEqual(await snapshotDirectory(outside), before);
  });
});

test("--config stops for anything that is not a recipe of this folder, and nothing changes", async () => {
  await inWorkspace(async (root, outside) => {
    await manifest(".", ["packages/*"]);
    await manifest("packages/app");
    await smallFootprint(".");
    await smallFootprint("packages/app");
    await smallFootprint(outside);
    await writeFile("tsconfig.json", "{}\n");
    await write("vendor/recipe.json", '{ "integrations": [] }\n');
    assert.equal(git("vendor", ["init", "-q"]).status, 0);
    await symlink(outside, "linked");
    await symlink(".calavera", "alias");
    const before = [await snapshotDirectory("."), await snapshotDirectory(outside)];
    /** @type {[string, RegExp][]} */
    const cases = [
      [".", /leads outside the project folder|does not name a file/],
      ["packages", /does not name a file/],
      ["tsconfig.json", /does not name a Calavera recipe/],
      ["missing.json", /names nothing/],
      ["vendor/recipe.json", /leads outside the project folder or into another Git repository/],
      ["linked/calavera.config.json", /leads outside the project folder/],
      ["../outside/calavera.config.json", /leads outside the project folder/],
      [".calavera/state.json", /lies in \.calavera/],
      ["alias/state.json", /lies in \.calavera/],
      ["packages/app/calavera.config.json", /another folder of this workspace/],
      ["package.json", /names a package\.json/],
    ];
    for (const [config, reason] of cases) {
      for (const args of [["--yes"], ["--dry-run"]]) {
        await assert.rejects(eject(root, [...args, "--config", config]), (error) => {
          assert.ok(error instanceof Error);
          assert.match(error.message, reason, config);
          assert.match(error.message, /leave --config out/);
          return true;
        });
      }
    }
    assert.deepEqual([await snapshotDirectory("."), await snapshotDirectory(outside)], before);
  });
});

test("--config adds its recipe to the default one, and two spellings of a path are one item", async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await smallFootprint(".");
    await writeFile("other.json", '{ "integrations": [] }\n');
    const same = await eject(root, ["--dry-run", "--config", "./calavera.config.json"]);
    assert.deepEqual(listed(same), { ".": SMALL_PATHS });
    const result = await eject(root, ["--yes", "--config", "./other.json"]);
    assert.deepEqual(listed(result), { ".": [...SMALL_PATHS, "other.json"].toSorted() });
  });
});

test("a name in another case is not Calavera's, or is the same file, as the disk says", async () => {
  await inWorkspace(async (root) => {
    await write("package.json", '{ "name": "x", "ai": {} }\n');
    await writeFile("calavera.config.json", '{ "integrations": [] }\n');
    await writeFile("calavera.md", "# Our own page\n");
    const ignoresCase = await readFile("CALAVERA.CONFIG.JSON").then(
      () => true,
      () => false,
    );
    await assert.rejects(
      eject(root, ["--yes", "--config", "Package.json"]),
      /names a package\.json/,
    );
    if (ignoresCase) {
      const spelled = await eject(root, ["--dry-run", "--config", "CALAVERA.CONFIG.JSON"]);
      assert.deepEqual(listed(spelled), { ".": ["calavera.config.json"] });
    }
    assert.deepEqual(listed(await eject(root)), { ".": ["calavera.config.json"] });
    assert.equal(await readFile("calavera.md", "utf8"), "# Our own page\n");
  });
});

test(
  "a folder outside the project that cannot be read does not lose the report",
  needsModes,
  async () => {
    await ejectBeside(
      async () => {
        await manifest("packages/vendor");
        assert.equal(git("packages/vendor", ["init", "-q"]).status, 0);
        await smallFootprint("packages/vendor");
        await chmod("packages/vendor/.vite-hooks", 0o000);
      },
      async (result) => {
        await chmod("packages/vendor/.vite-hooks", 0o700);
        assert.equal(result.status, "ejected");
        assert.deepEqual(listed(result), { "packages/app": SMALL_PATHS });
        assert.deepEqual(
          result.elsewhere.map(({ directory, paths }) => [directory, paths.toSorted()]),
          [["packages/vendor", SMALL_PATHS.filter((path) => path !== HOOK)]],
        );
      },
    );
  },
);

test("a Git hook script that links to another one in its folder is covered by it", async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await smallFootprint(".");
    // One name sorts before the script it leads to, and one after it.
    await symlink("pre-commit", ".vite-hooks/commit-msg");
    await symlink("pre-commit", ".vite-hooks/pre-push");
    const result = await eject(root);
    assert.deepEqual(listed(result), { ".": SMALL_PATHS });
    assert.deepEqual(result.folders[0]?.reported, []);
    assert.equal(await readFile(HOOK, "utf8"), "#!/bin/sh\necho hook-x\nvp staged\n");
  });
});

test("a folder in place of the state is kept, and the run fails because the project is still managed", async () => {
  await ejectBeside(
    async () => {
      await rm("packages/app/.calavera/state.json");
      await write("packages/app/.calavera/state.json/mine.md", "mine\n");
    },
    async (result) => {
      assert.equal(result.status, "failed");
      assert.match(
        result.message,
        /eject keeps packages\/app\/\.calavera\/state\.json, for the reason below, so a part of Calavera stays in the project/,
      );
      assert.equal(await readFile("packages/app/.calavera/state.json/mine.md", "utf8"), "mine\n");
    },
  );
});

test("a .calavera that is a submodule is kept, and the run fails because the project is still managed", async () => {
  await ejectBeside(
    async () => {
      assert.equal(git("packages/app/.calavera", ["init", "-q"]).status, 0);
    },
    async (result) => {
      assert.equal(result.status, "failed");
      assert.match(result.message, /eject keeps packages\/app\/\.calavera\/state\.json, for/);
      assert.equal(await readFile("packages/app/.calavera/state.json", "utf8"), "{}\n");
    },
  );
});

test("different changes to one file from two folders are kept, and the report names both paths", async () => {
  await inWorkspace(async (root) => {
    await manifest(".", ["packages/*"]);
    await manifest("packages/app");
    await smallFootprint(".");
    // The root's .gitignore is the hook script of the member, so each plans another change of it.
    const script = join(root, "packages/app", HOOK);
    await write(script, HOOK_TEXT);
    await symlink(`packages/app/${HOOK}`, ".gitignore");
    const result = await eject(root);
    assert.equal(await readFile(script, "utf8"), HOOK_TEXT);
    const reasons = result.folders.flatMap(({ reported }) => reported);
    assert.deepEqual(
      reasons.map(({ path }) => path),
      [HOOK, ".gitignore"],
    );
    for (const { reason } of reasons) {
      assert.ok(
        reason.startsWith(`${script} and ${join(root, ".gitignore")} lead to the same file`),
        reason,
      );
    }
  });
});

test("an AGENTS.md that a member links to the root's is listed once, at the root", async () => {
  await inWorkspace(async (root) => {
    await manifest(".", ["packages/*"]);
    await manifest("packages/app");
    await writeFile("AGENTS.md", "# Mine\n");
    await agentBootstrap({ mcpHarness: "skip", packageManager: "npm" });
    await symlink("../../AGENTS.md", "packages/app/AGENTS.md");
    const result = await eject(root);
    assert.equal(result.status, "ejected");
    assert.deepEqual(Object.keys(listed(result)), ["."]);
    assert.ok(listed(result)["."]?.includes("AGENTS.md"));
    assert.equal(await readFile("packages/app/AGENTS.md", "utf8"), "# Mine\n");
  });
});

// ---- Decisions 1 and 4: --yes and an approved run ----

test("eject --yes and an approved interactive run leave the same workspace", async () => {
  /** @type {Record<string, string>[]} */
  const after = [];
  for (const run of [
    (/** @type {string} */ root) => approve(root),
    (/** @type {string} */ root) => eject(root),
  ]) {
    await inWorkspace(async (root) => {
      await fullFootprint();
      await manifest(".", ["packages/*"]);
      await manifest("packages/app");
      await smallFootprint("packages/app");
      assert.equal((await run(root)).status, "ejected");
      const snapshot = await snapshotDirectory(".");
      assert.deepEqual(
        Object.keys(snapshot).filter((path) => /calavera/i.test(path)),
        [],
      );
      after.push(
        Object.fromEntries(Object.entries(snapshot).filter(([path]) => !path.startsWith(".git/"))),
      );
    });
  }
  assert.deepEqual(after[1], after[0]);
});

test("a run that cannot ask lists every folder and changes nothing", async () => {
  await inWorkspace(async (root) => {
    await nestedWorkspace();
    const before = await snapshotDirectory(".");
    const result = await eject(join(root, "packages/lib"), ["--json"]);
    assert.equal(result.status, "refused");
    assert.deepEqual(Object.keys(listed(result)).toSorted(), COVERED.toSorted());
    assert.match(result.message, /although you ran eject in packages\/lib/);
    assert.deepEqual(await snapshotDirectory("."), before);
  });
});

// ---- Decision 5: a failure stays in its folder ----

test("a failure in one folder keeps the last record of that folder only, and a second run from another folder finishes", async (t) => {
  await inWorkspace(async (root) => {
    await nestedWorkspace();
    const blocked = join(root, "packages/app/CALAVERA.md");
    const original = fsPromises.unlink;
    const mock = t.mock.method(
      fsPromises,
      "unlink",
      async (/** @type {Parameters<typeof original>} */ ...args) => {
        if (resolve(String(args[0])) === blocked) throw new Error("the disk refused");
        return original(...args);
      },
    );
    syncBuiltinESMExports();
    /** @type {EjectResult} */
    let result;
    try {
      result = await eject(root);
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(result.status, "failed");
    assert.match(result.message, /run eject again in packages\/app\.$/);
    for (const { directory, items } of result.folders) {
      const outcomes = Object.fromEntries(items.map(({ path, outcome }) => [path, outcome]));
      const isBlocked = directory === "packages/app";
      assert.equal(outcomes["CALAVERA.md"], isBlocked ? "failed" : "removed", directory);
      assert.equal(outcomes[".calavera/state.json"], isBlocked ? "skipped" : "removed", directory);
      assert.equal(outcomes["calavera.config.json"], "removed", directory);
    }
    const second = await eject(join(root, "packages/lib"));
    assert.equal(second.status, "ejected");
    assert.deepEqual(listed(second), {
      "packages/app": [".calavera/state.json", "CALAVERA.md"],
    });
    assert.equal((await eject(root)).status, "nothing-to-do");
  });
});

test("a linked .calavera goes last, and stays when another removal fails", needsModes, async () => {
  await inWorkspace(async (root, outside) => {
    await manifest(".");
    await smallFootprint(".");
    await rm(".calavera", { recursive: true });
    await write(join(outside, "state.json"), "{}\n");
    // eject removes these when it empties them, but never through a link.
    await mkdir(join(outside, "packages"));
    await mkdir(join(outside, ".staging"));
    await symlink(outside, ".calavera");
    const before = await snapshotDirectory(outside);
    await write(".agents/calavera/mcp.md", "# Notes\n");
    await chmod(".agents/calavera", 0o500);
    try {
      const failed = await eject(root);
      assert.equal(failed.status, "failed");
      const link = failed.folders[0]?.items.find(({ kind }) => kind === "calavera-link");
      assert.equal(link?.outcome, "skipped");
    } finally {
      await chmod(".agents/calavera", 0o700);
    }
    const second = await eject(root);
    assert.equal(second.status, "ejected");
    assert.equal(Object.hasOwn(await snapshotDirectory("."), ".calavera"), false);
    assert.deepEqual(await snapshotDirectory(outside), before);
  });
});

// ---- Decision 7: the transaction lock ----

test("eject stops in every folder while a command runs in one of them, and then removes what it left", async () => {
  await inWorkspace(async (root) => {
    await nestedWorkspace();
    const lock = join("packages/app", LOCK_FILE);
    /** @param {number | undefined} pid */
    const lockOf = (pid) =>
      `${JSON.stringify({ pid, hostname: hostname(), platform: process.platform, pidNamespace: pidNamespace(), startedAt: new Date().toISOString() })}\n`;
    // The process that started this test file runs, so its lock is not a leftover.
    await write(lock, lockOf(process.ppid));
    const before = await snapshotDirectory(".");
    for (const args of [["--yes"], ["--dry-run"], []]) {
      await assert.rejects(eject(join(root, "packages/lib"), args), (error) => {
        assert.ok(error instanceof Error);
        assert.ok(
          error.message.startsWith(
            `In packages/app: Another Calavera command, process ${process.ppid}, has held ${LOCK_FILE}`,
          ),
          error.message,
        );
        return true;
      });
      assert.deepEqual(await snapshotDirectory("."), before);
    }

    await write(lock, lockOf(spawnSync(process.execPath, ["-e", ""]).pid));
    const dryRun = await eject(join(root, "packages/lib"), ["--dry-run"]);
    const app = dryRun.folders.find(({ directory }) => directory === "packages/app");
    assert.equal(app?.items.find(({ path }) => path === LOCK_FILE)?.kind, "transaction-lock");
    assert.equal((await eject(join(root, "packages/lib"))).status, "ejected");
    assert.equal(Object.hasOwn(await snapshotDirectory("."), lock), false);
  });
});

/** As the lock names it: this process's process ID namespace on Linux, and null elsewhere. */
function pidNamespace() {
  try {
    return readlinkSync("/proc/self/ns/pid");
  } catch {
    return null;
  }
}

// ---- Decision 6: the marker lines ----

test("after eject Git still ignores the integration's paths, the hook still runs, and apply adds no line twice", async () => {
  await inWorkspace(async (root) => {
    await manifest(".");
    await smallFootprint(".");
    await writeFile(".gitignore", GITIGNORE_TEXT);
    await chmod(HOOK, 0o755);
    const runHook = () =>
      // `vp staged` is not what this test checks, so an empty function stands in for it.
      spawnSync("sh", ["-ec", `vp() { :; }; . ./${HOOK}`], { encoding: "utf8" }).stdout;
    assert.equal(runHook(), "hook-x\n");
    const mode = (await snapshotDirectory("."))[HOOK]?.split(" ").at(-1);

    assert.equal((await eject(root)).status, "ejected");

    const gitignore = await readFile(".gitignore", "utf8");
    assert.equal(gitignore, "node_modules/\n.stylelintcache\n");
    assert.equal(git(root, ["check-ignore", ".stylelintcache"]).stdout, ".stylelintcache");
    const hook = await readFile(HOOK, "utf8");
    assert.equal(hook, "#!/bin/sh\necho hook-x\nvp staged\n");
    assert.equal(runHook(), "hook-x\n");
    assert.equal((await snapshotDirectory("."))[HOOK]?.split(" ").at(-1), mode);

    const ignorePlan = planGitignoreBlocks({
      contents: gitignore,
      declared: [{ integration: "stylelint", lines: [".stylelintcache"] }],
      records: [],
    });
    assert.equal(ignorePlan.contents, gitignore);
    const hookPlan = planViteHookBlock({
      path: HOOK,
      contents: hook,
      artifactId: "hook-x",
      line: "echo hook-x",
      recorded: undefined,
    });
    assert.equal(hookPlan.contents, hook);
  });
});
