// @ts-check
// Issue #1612: `eject --config .` listed the project folder as the recipe, and approving the list
// deleted the whole folder, `.git` included. `eject` now stops, before it recovers a transaction,
// lists, or removes anything, when the recipe path names something that exists and does not lead to
// a file. A failing test here really deletes a folder, so every project is a temporary folder this
// file creates, with one file beside the project and one inside it that must both survive.
import assert from "node:assert/strict";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import {
  chmod,
  lstat,
  mkdir,
  mkdtempDisposable,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { executeEject, planEject, selectEjectItems } from "../src/eject.js";
import { agentBootstrapTexts, ejectProject, parseArgs } from "../src/index.js";
import { snapshotDirectory } from "./project-snapshot.mjs";

const RECIPE = '{ "profile": "minimal" }\n';
const JOURNAL = ".calavera/artifact-transaction.json";
const LOCK = ".calavera/artifacts.lock.json";

const loadFormatter = async () => ({
  description: "no formatter",
  format: async (/** @type {string} */ _path, /** @type {string} */ text) => text,
});
const guidance = await agentBootstrapTexts(loadFormatter);

/** @param {string} path */
const exists = (path) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** @param {string} path @param {string} text */
async function write(path, text) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

/**
 * Runs `callback` in `<holder>/project`, a project with a recipe, a record, source, and a `.git`
 * folder. `<holder>` is a new temporary folder with a file of its own beside the project.
 *
 * @param {(folders: { holder: string, project: string }) => Promise<void>} callback
 */
async function inProject(callback) {
  await using temporary = await mkdtempDisposable(join(tmpdir(), "calavera-eject-config-"));
  const holder = await realpath(temporary.path);
  const project = join(holder, "project");
  await write(join(holder, "beside.txt"), "beside the project\n");
  for (const [path, text] of /** @type {[string, string][]} */ ([
    ["package.json", "{}\n"],
    [".git/HEAD", "ref: refs/heads/main\n"],
    ["src/index.js", "export {};\n"],
    ["calavera.config.json", RECIPE],
    [LOCK, `${JSON.stringify({ schemaVersion: 1, artifacts: [] })}\n`],
  ])) {
    await write(join(project, path), text);
  }
  const originalDirectory = process.cwd();
  process.chdir(project);
  try {
    await callback({ holder, project });
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @typedef {(folders: { holder: string, project: string }) => string} ConfigFor */

/** Each way to run `eject`, with whether it asks and gets an approval. */
const RUNS = /** @type {const} */ ([
  { run: "an approved interactive run", flags: [], interactive: true },
  { run: "a run with --yes", flags: ["--yes"], interactive: false },
  { run: "a dry run", flags: ["--dry-run"], interactive: false },
  { run: "a run that cannot ask", flags: [], interactive: false },
]);

/**
 * Runs `eject` and records whether it showed a list or asked for an approval.
 *
 * @param {readonly string[]} args The flags after `eject`.
 * @param {{ interactive?: boolean, beforeApproval?: () => Promise<void> }} [options]
 */
async function eject(args, { interactive = true, beforeApproval } = {}) {
  const calls = { shown: 0, asked: 0 };
  const outcome = await ejectProject(parseArgs(["eject", ...args]), {
    interactive,
    show: () => {
      calls.shown += 1;
    },
    confirm: async () => {
      calls.asked += 1;
      await beforeApproval?.();
      return true;
    },
  }).then(
    (result) => ({ result, error: undefined }),
    (/** @type {Error} */ error) => ({ result: undefined, error }),
  );
  return { ...outcome, ...calls };
}

/**
 * Asserts that `eject --config <config>` changes nothing in any kind of run, shows no list, and
 * names the path and the remedy.
 *
 * @param {string} holder
 * @param {string} config
 */
async function assertRefused(holder, config) {
  const before = await snapshotDirectory(holder);
  for (const { run, flags, interactive } of RUNS) {
    const { error, result, shown, asked } = await eject([...flags, "--config", config], {
      interactive,
    });
    assert.deepEqual(await snapshotDirectory(holder), before, `${run} changed nothing`);
    assert.equal(result, undefined, `${run} lists nothing: ${JSON.stringify(result?.items)}`);
    assert.equal(
      error?.message,
      `eject stopped before removing anything, because the recipe path ${config} does not lead to a file, so it is not a Calavera recipe. Pass the path of the Calavera recipe, or leave --config out to use calavera.config.json.`,
      run,
    );
    assert.deepEqual({ shown, asked }, { shown: 0, asked: 0 }, run);
  }
}

for (const [label, configFor] of /** @type {[string, ConfigFor][]} */ ([
  ["the project as .", () => "."],
  ["the project as ./", () => "./"],
  ["the project's absolute path", ({ project }) => project],
  ["the project's absolute path with a trailing slash", ({ project }) => `${project}/`],
  ["a folder below the project", () => "src"],
  ["a folder below the project with a trailing slash", () => "src/"],
  ["the .git folder", () => ".git"],
  ["the parent folder", () => ".."],
  ["the parent folder's absolute path", ({ holder }) => holder],
])) {
  test(`eject stops, and changes nothing, when --config names ${label}`, async () => {
    await inProject(async (folders) => {
      await assertRefused(folders.holder, configFor(folders));
    });
  });
}

for (const [label, target] of /** @type {[string, string][]} */ ([
  ["a folder below the project", "src"],
  ["the project", "."],
  ["the parent folder", ".."],
  ["nothing", "missing"],
  ["itself", "linked"],
])) {
  test(`eject stops, and changes nothing, when --config names a link to ${label}`, async () => {
    await inProject(async ({ holder }) => {
      await symlink(target, "linked");
      await assertRefused(holder, "linked");
    });
  });
}

test("eject stops, and changes nothing, when --config names a link to a folder with a trailing slash", async () => {
  await inProject(async ({ holder }) => {
    await symlink("src", "linked");
    await assertRefused(holder, "linked/");
  });
});

// The recipe is good here, so the remedy must not say to move or remove it.
for (const ending of ["/", "/."]) {
  test(`eject stops, and changes nothing, when --config names a file followed by ${ending}`, async () => {
    await inProject(async ({ holder }) => {
      await assertRefused(holder, `calavera.config.json${ending}`);
    });
  });
}

test("the refusal keeps the file system's error as its cause", async () => {
  await inProject(async () => {
    await symlink("linked", "linked");
    const { error } = await eject(["--dry-run", "--config", "linked"]);
    assert.equal(/** @type {NodeJS.ErrnoException} */ (error?.cause)?.code, "ELOOP");
  });
});

test(
  "a link to a recipe that cannot be reached stops eject, and the message does not say to remove it",
  { skip: process.getuid?.() === 0 && "root reads every folder" },
  async () => {
    await inProject(async () => {
      await write("private/tooling.json", RECIPE);
      await rm("calavera.config.json");
      await symlink("private/tooling.json", "calavera.config.json");
      const before = await snapshotDirectory();
      await chmod("private", 0o000);
      try {
        for (const { run, flags, interactive } of RUNS) {
          const { error, shown } = await eject(flags, { interactive });
          assert.equal(shown, 0, run);
          assert.equal(
            error?.message,
            "eject stopped before removing anything, because it could not check the recipe path calavera.config.json: EACCES: permission denied, stat 'calavera.config.json'. Fix the cause, then run eject again.",
            run,
          );
          assert.equal(/** @type {NodeJS.ErrnoException} */ (error?.cause)?.code, "EACCES", run);
        }
      } finally {
        await chmod("private", 0o755);
      }
      assert.deepEqual(await snapshotDirectory(), before);
    });
  },
);

test("without --config, a folder at calavera.config.json stops eject with a remedy that works", async () => {
  await inProject(async ({ holder }) => {
    await rm("calavera.config.json");
    await write("calavera.config.json/mine.txt", "mine\n");
    const before = await snapshotDirectory(holder);
    for (const { run, flags, interactive } of RUNS) {
      const { error, shown } = await eject(flags, { interactive });
      assert.deepEqual(await snapshotDirectory(holder), before, `${run} changed nothing`);
      assert.equal(
        error?.message,
        "eject stopped before removing anything, because the recipe path calavera.config.json does not lead to a file, so it is not a Calavera recipe. Move or remove it, or pass the path of the Calavera recipe with --config.",
        run,
      );
      assert.equal(shown, 0, run);
    }
  });
});

test("a recipe path that names a folder stops eject before it recovers a pending transaction", async () => {
  await inProject(async ({ holder, project }) => {
    await write(
      JOURNAL,
      `${JSON.stringify({ schemaVersion: 1, transactionRoot: join(project, ".calavera/.transactions/t"), operations: [] })}\n`,
    );
    await assertRefused(holder, ".");
    assert.equal(await exists(JOURNAL), true);
  });
});

test("a folder that recovering a transaction restores at the recipe path is not listed as the recipe", async () => {
  await inProject(async ({ holder, project }) => {
    const transactionRoot = join(project, ".calavera/.transactions/pending");
    await write(join(transactionRoot, "backups/0/mine.txt"), "mine\n");
    await write(
      JOURNAL,
      `${JSON.stringify({
        schemaVersion: 1,
        transactionRoot,
        operations: [
          {
            staged: join(transactionRoot, "staged"),
            target: join(project, ".agents/skills/restored"),
            backup: join(transactionRoot, "backups/0"),
            hadTarget: true,
          },
        ],
      })}\n`,
    );
    const { error, shown, asked } = await eject(["--config", ".agents/skills/restored"]);
    assert.equal(await readFile(".agents/skills/restored/mine.txt", "utf8"), "mine\n");
    assert.match(
      error?.message ?? "",
      /^eject first .+ eject stopped before removing anything, because the recipe path \.agents\/skills\/restored does not lead to a file/,
    );
    assert.deepEqual({ shown, asked }, { shown: 0, asked: 0 });
    assert.equal(await exists(join(holder, "beside.txt")), true);
  });
});

test("a recipe replaced by a folder before the approval is not removed", async () => {
  await inProject(async () => {
    const { error, asked } = await eject([], {
      beforeApproval: async () => {
        await rm("calavera.config.json");
        await write("calavera.config.json/mine.txt", "mine\n");
      },
    });
    assert.equal(asked, 1);
    assert.match(error?.message ?? "", /calavera\.config\.json changed since eject listed/);
    assert.equal(await readFile("calavera.config.json/mine.txt", "utf8"), "mine\n");
    assert.equal(await exists(LOCK), true);
  });
});

test("a recipe replaced by a folder while eject removes the other items is not removed", async () => {
  await inProject(async () => {
    const plan = await planEject({ guidance, loadFormatter, dryRun: false });
    const { remove } = selectEjectItems(plan, { assumeYes: false });
    const recipe = remove.find(({ kind }) => kind === "recipe");
    assert.ok(recipe);
    const { action } = recipe;
    let swapped = false;
    // `executeEject` compares every item with the plan first and reads `action` only when it
    // removes the item, so this getter swaps the file after the last comparison.
    Object.defineProperty(recipe, "action", {
      get() {
        if (!swapped) {
          swapped = true;
          rmSync("calavera.config.json");
          mkdirSync("calavera.config.json");
          writeFileSync("calavera.config.json/mine.txt", "mine\n");
        }
        return action;
      },
    });
    const outcome = await executeEject(remove);
    assert.equal(swapped, true);
    assert.equal(await readFile("calavera.config.json/mine.txt", "utf8"), "mine\n");
    assert.deepEqual(
      outcome.failed.map(({ item }) => item.kind),
      ["recipe"],
    );
  });
});

for (const [label, configFor] of /** @type {[string, ConfigFor][]} */ ([
  ["under another name", () => "recipes/tooling.json"],
  ["given as an absolute path", ({ project }) => join(project, "recipes/tooling.json")],
])) {
  test(`a recipe ${label} is listed, left by --yes, and removed once approved`, async () => {
    await inProject(async (folders) => {
      await write("recipes/tooling.json", RECIPE);
      const config = configFor(folders);

      const dryRun = await eject(["--dry-run", "--config", config], { interactive: false });
      const listed = dryRun.result?.items.find(({ kind }) => kind === "recipe");
      assert.equal(listed?.path, config);
      assert.equal(listed?.outcome, "planned");
      assert.equal(await exists("recipes/tooling.json"), true);

      const yes = await eject(["--yes", "--config", config], { interactive: false });
      assert.equal(yes.result?.items.find(({ kind }) => kind === "recipe")?.outcome, "left");
      assert.equal(await exists("recipes/tooling.json"), true);

      const approved = await eject(["--config", config]);
      assert.equal(approved.result?.status, "ejected");
      assert.equal(await exists("recipes/tooling.json"), false);
      assert.equal(await exists("recipes"), true);
      // Only the recipe the path names goes.
      assert.equal(await readFile("calavera.config.json", "utf8"), RECIPE);
      assert.equal(await exists("src/index.js"), true);
    });
  });
}

test("an approved run removes a link to a recipe file, and keeps the file", async () => {
  await inProject(async () => {
    await write("recipes/tooling.json", RECIPE);
    await symlink("recipes/tooling.json", "linked.json");
    const { result } = await eject(["--config", "linked.json"]);
    assert.equal(result?.status, "ejected");
    assert.equal(result?.items.find(({ kind }) => kind === "recipe")?.outcome, "removed");
    assert.equal(await exists("linked.json"), false);
    assert.equal(await readFile("recipes/tooling.json", "utf8"), RECIPE);
  });
});

for (const config of ["missing.json", "missing/recipe.json"]) {
  test(`a recipe path that does not exist (${config}) lists no recipe, and the rest still goes`, async () => {
    await inProject(async () => {
      const dryRun = await eject(["--dry-run", "--config", config], { interactive: false });
      assert.deepEqual(
        dryRun.result?.items.map(({ kind }) => kind),
        ["lock"],
      );
      const { result } = await eject(["--config", config]);
      assert.equal(result?.status, "ejected");
      assert.equal(await exists(LOCK), false);
      assert.equal(await readFile("calavera.config.json", "utf8"), RECIPE);
    });
  });
}
