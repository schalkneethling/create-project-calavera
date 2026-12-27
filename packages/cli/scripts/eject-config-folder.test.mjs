// @ts-check
// Issue #1612, for #1602: `eject` deletes what `--config` names, so a path that does not lead to one
// recipe file must stop the run before it changes anything. A failing test here really deletes a
// folder, so every project is a temporary folder this file creates, with one file beside the project
// and one inside it that must both survive. `eject-workspace.test.mjs` covers the other reasons to
// refuse a path.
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

import { writtenFingerprint } from "../src/artifact-lifecycle.js";
import { agentBootstrapTexts, ejectProject, parseArgs } from "../src/index.js";
import { executeEject, planEject } from "./eject-one-folder.mjs";
import { snapshotDirectory } from "./project-snapshot.mjs";

const RECIPE = '{ "integrations": [] }\n';
const JOURNAL = ".calavera/artifact-transaction.json";
const LOCK = ".calavera/artifacts.lock.json";
const REMEDY =
  "Pass the path of the Calavera recipe, or leave --config out to use calavera.config.json.";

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
 * names the path and a remedy that never says to move or remove what is there.
 *
 * @param {string} holder
 * @param {string} config
 * @param {RegExp} [reason]
 */
async function assertRefused(holder, config, reason = /./) {
  const before = await snapshotDirectory(holder);
  for (const { run, flags, interactive } of RUNS) {
    const { error, result, shown, asked } = await eject([...flags, "--config", config], {
      interactive,
    });
    assert.deepEqual(await snapshotDirectory(holder), before, `${run} changed nothing`);
    assert.equal(result, undefined, `${run} lists nothing`);
    const message = error?.message ?? "";
    assert.ok(
      message.startsWith(
        `eject stopped before removing anything, because the recipe path ${config} `,
      ),
      message,
    );
    assert.match(message, reason);
    assert.ok(message.endsWith(REMEDY), message);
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

test("the refusal keeps the file system's error as its cause", async () => {
  await inProject(async () => {
    await symlink("linked", "linked");
    await symlink("missing", "broken");
    for (const [config, code] of [
      ["linked", "ELOOP"],
      ["broken", "ENOENT"],
    ]) {
      const { error } = await eject(["--dry-run", "--config", /** @type {string} */ (config)]);
      assert.equal(/** @type {NodeJS.ErrnoException} */ (error?.cause)?.code, code);
    }
    // A folder is no error of the file system.
    const { error } = await eject(["--dry-run", "--config", "src"]);
    assert.ok(error);
    assert.equal(error.cause, undefined);
  });
});

// `resolve` drops a trailing slash as text, but the system finds no file there.
for (const path of ["calavera.config.json", "recipes/tooling.json"]) {
  for (const ending of ["/", "/."]) {
    test(`eject stops, and never says to remove the recipe, when --config names ${path}${ending}`, async () => {
      await inProject(async ({ holder }) => {
        await write("recipes/tooling.json", RECIPE);
        await assertRefused(holder, `${path}${ending}`, /leads somewhere else than its text says/);
      });
    });
  }
}

test("eject stops for another spelling of calavera.config.json when the file does not exist", async () => {
  await inProject(async ({ holder, project }) => {
    await rm("calavera.config.json");
    await mkdir("other/deep", { recursive: true });
    await symlink("other/deep", "linked");
    for (const config of [
      "calavera.config.json/",
      "calavera.config.json/.",
      `${project}/calavera.config.json/`,
      // The system reads this as `other/calavera.config.json`.
      "linked/../calavera.config.json",
      "missing/../calavera.config.json",
    ]) {
      await assertRefused(holder, config, /names nothing/);
    }
    for (const config of [
      "calavera.config.json",
      "./calavera.config.json",
      "src/../calavera.config.json",
    ]) {
      const { result, error } = await eject(["--dry-run", "--config", config]);
      assert.equal(error, undefined, config);
      assert.ok(result, config);
    }
  });
});

test("eject stops when .. after a link leads to another recipe than the text of the path names", async () => {
  await inProject(async ({ holder, project }) => {
    // The system follows the link first, so `linked/../tooling.json` is `other/tooling.json`.
    await write("other/tooling.json", RECIPE);
    await write("tooling.json", RECIPE);
    await mkdir("other/deep");
    await symlink("other/deep", "linked");
    for (const config of ["linked/../tooling.json", join(project, "linked") + "/../tooling.json"]) {
      await assertRefused(holder, config, /leads somewhere else than its text says/);
    }
    await rm("tooling.json");
    await assertRefused(holder, "linked/../tooling.json", /names nothing/);
    // Without a link, .. is what its text says.
    const { result } = await eject(["--dry-run", "--config", "src/../other/tooling.json"]);
    assert.ok(result?.folders[0]?.items.some(({ path }) => path === "other/tooling.json"));
  });
});

for (const config of ["package.json", "PACKAGE.JSON", "src/../Package.json", "package.json/."]) {
  test(`eject never deletes package.json for --config ${config}`, async () => {
    await inProject(async ({ holder }) => {
      await writeFile("package.json", '{ "integrations": [] }\n');
      await assertRefused(holder, config);
    });
  });
}

test(
  "a recipe that cannot be read stops eject with its cause, and stays",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs POSIX modes" : false },
  async () => {
    await inProject(async ({ holder }) => {
      await write("private/tooling.json", RECIPE);
      await chmod("private/tooling.json", 0o000);
      try {
        const { error, shown } = await eject(["--yes", "--config", "private/tooling.json"]);
        assert.equal(shown, 0);
        assert.match(error?.message ?? "", /the recipe path private\/tooling\.json cannot be read/);
        assert.equal(/** @type {NodeJS.ErrnoException} */ (error?.cause)?.code, "EACCES");
      } finally {
        await chmod("private/tooling.json", 0o644);
      }
      assert.equal(await exists(join(holder, "project/private/tooling.json")), true);
    });
  },
);

test("without --config, a folder at calavera.config.json is kept and reported", async () => {
  await inProject(async () => {
    await rm("calavera.config.json");
    await write("calavera.config.json/mine.txt", "mine\n");
    const { result } = await eject(["--yes"]);
    assert.equal(result?.status, "failed");
    assert.match(
      result?.folders[0]?.reported[0]?.reason ?? "",
      /^calavera\.config\.json is a folder, and Calavera writes a file there, so eject leaves it\./,
    );
    assert.equal(await readFile("calavera.config.json/mine.txt", "utf8"), "mine\n");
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

test("the recipe path is checked again after a pending transaction is rolled back", async () => {
  await inProject(async ({ holder, project }) => {
    // The rollback puts the person's folder back where a recipe is now.
    const restored = ".agents/skills/restored";
    await write(restored, RECIPE);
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
            target: join(project, restored),
            backup: join(transactionRoot, "backups/0"),
            hadTarget: true,
            writtenHash: await writtenFingerprint(join(project, restored)),
          },
        ],
      })}\n`,
    );
    const { error, shown, asked } = await eject(["--config", restored]);
    assert.equal(await readFile(`${restored}/mine.txt`, "utf8"), "mine\n");
    assert.match(
      error?.message ?? "",
      /^eject first rolled back .+ eject stopped before removing anything, because the recipe path \.agents\/skills\/restored does not name a file/,
    );
    assert.deepEqual({ shown, asked }, { shown: 0, asked: 0 });
    assert.equal(await exists(LOCK), true);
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
    const { items } = await planEject({ guidance, loadFormatter, dryRun: false });
    const recipe = items.find(({ kind }) => kind === "recipe");
    assert.ok(recipe);
    const { action } = recipe;
    let swapped = false;
    // `action` is read only when the item is removed, so this getter swaps the file after the last
    // comparison.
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
    const outcome = await executeEject(items);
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
  test(`a recipe ${label} is listed and removed, and its folder stays`, async () => {
    await inProject(async (folders) => {
      await write("recipes/tooling.json", RECIPE);
      const config = configFor(folders);
      const dryRun = await eject(["--dry-run", "--config", config], { interactive: false });
      const recipes = dryRun.result?.folders[0]?.items.filter(({ kind }) => kind === "recipe");
      assert.deepEqual(
        recipes?.map(({ path }) => path),
        ["calavera.config.json", "recipes/tooling.json"],
      );
      const { result } = await eject(["--yes", "--config", config], { interactive: false });
      assert.equal(result?.status, "ejected");
      assert.equal(await exists("recipes/tooling.json"), false);
      assert.equal(await exists("recipes"), true);
      assert.equal(await exists("src/index.js"), true);
    });
  });
}

test("a link to a recipe file goes, and the file it leads to stays", async () => {
  await inProject(async () => {
    await write("recipes/tooling.json", RECIPE);
    await symlink("recipes/tooling.json", "linked.json");
    const { result } = await eject(["--config", "linked.json"]);
    assert.equal(result?.status, "ejected");
    assert.equal(await exists("linked.json"), false);
    assert.equal(await readFile("recipes/tooling.json", "utf8"), RECIPE);
  });
});
