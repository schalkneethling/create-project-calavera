// ADR-0035 (#1604): an apply in a project that Calavera does not manage installs the tooling and then
// removes Calavera's own files, and only the ones the person approved or the run itself wrote.
import assert from "node:assert/strict";
import fsPromises from "node:fs/promises";
import {
  lstat,
  mkdir,
  mkdtempDisposable,
  readFile,
  realpath,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { applySummaryLines } from "../src/apply-summary.js";
import { agentBootstrapTexts, applyRecipeObject, ejectProject, parseArgs } from "../src/index.js";
import { callMcpTool } from "../src/mcp.js";
import { OverwritesDeclined } from "../src/overwrites.js";
import { findProjectMode } from "../src/project-mode.js";
import { buildRecipe } from "../src/recipe.js";
import { projectFormatterLoader } from "../src/utils/project-formatter.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import {
  APPLY_PLAN_PATH,
  expectedApplyPlan,
  snapshotDirectory,
  startManaged,
} from "./project-snapshot.mjs";

/** @typedef {import("../src/index.js").ApplyResult} ApplyResult */

const killedApply = fileURLToPath(new URL("killed-apply-child.mjs", import.meta.url));
const GOAL = "skill-project-goal";
const HOOK = "hook-block-dangerous-commands";
const GUARD = "skill-protected-branch-guard";
const BASE = "skill-calavera";
const STATE = ".calavera/state.json";
const LOCK = ".calavera/artifacts.lock.json";
const RECIPE = "calavera.config.json";
const CONFIG = ".editorconfig";

const guidance = await agentBootstrapTexts(projectFormatterLoader(tmpdir()));
const MCP = json({ mcpServers: { calavera: guidance.mcpLaunchCommands[0] } });

/**
 * The registry fills its cache, as the real one does, so an install has a cache to clean up.
 *
 * @param {() => Promise<unknown>} [duringDownload]
 */
const registry = (duringDownload) => {
  const stub = stubRegistry(new Map([GOAL, HOOK, GUARD, BASE].map((id) => [id, "0.1.0"])));
  return {
    ...stub,
    resolve: async (/** @type {Parameters<typeof stub.resolve>[0]} */ request) => {
      await put(join(request.cache, "index"), request.id);
      await duringDownload?.();
      return stub.resolve(request);
    },
  };
};

/** @param {unknown} value */
function json(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

/** @param {string[]} [ai] @param {string[]} [integrations] */
const recipeWith = (ai = [], integrations = ["editorconfig", "knip"]) => ({
  ...buildRecipe("minimal", integrations, "npm"),
  ai: ai.map((id) => (id === GUARD ? { id, inputs: { protectedBranch: "main" } } : { id })),
});
const FULL = recipeWith([GOAL, HOOK, GUARD]);
const PLAIN = recipeWith();
/** One artifact, for a test that needs a transaction and not every kind of file. */
const SKILL = recipeWith([GOAL]);

/** @param {string} path @param {string} contents */
async function put(path, contents) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, contents);
}

/** @param {string} path */
const exists = (path) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/**
 * Runs `callback` in a new project that holds `files`. A path that starts with `../` is beside it.
 *
 * @param {Record<string, string>} files
 * @param {(root: string) => Promise<void>} callback
 */
async function inProject(files, callback) {
  await using outer = await mkdtempDisposable(join(tmpdir(), "calavera-cleanup-"));
  const root = join(await realpath(outer.path), "project");
  await mkdir(root);
  const originalDirectory = process.cwd();
  process.chdir(root);
  try {
    const all = { "package.json": json({ name: "cleanup", scripts: {} }), ...files };
    for (const [path, contents] of Object.entries(all)) await put(path, contents);
    await callback(root);
  } finally {
    process.chdir(originalDirectory);
  }
}

/** What `--init` leaves, with a line of the person's in each file they share with Calavera. */
const BOOTSTRAPPED = {
  [RECIPE]: json(PLAIN),
  "CALAVERA.md": guidance.file,
  "AGENTS.md": `# Mine\n\n${guidance.section}`,
  ".mcp.json": MCP,
};
const BOOTSTRAPPED_REMOVALS = [
  ["guidance-section", "AGENTS.md"],
  ["calavera-guidance", "CALAVERA.md"],
  ["mcp-entry", ".mcp.json"],
  ["recipe", RECIPE],
];

/** @param {any} recipe @param {Record<string, unknown>} [options] @param {() => Promise<unknown>} [duringDownload] */
const apply = (recipe, options = {}, duringDownload = undefined) =>
  applyRecipeObject(
    recipe,
    {
      json: true,
      noInstall: true,
      assumeYes: true,
      applyPlan: true,
      config: RECIPE,
      ...options,
    },
    registry(duringDownload),
  );
/** @param {any} recipe @param {Record<string, unknown>} [options] */
const dryRun = (recipe, options = {}) => apply(recipe, { dryRun: true, ...options });

/** Applies `recipe` in a new project that Calavera manages. @param {any} recipe */
async function applyManaged(recipe) {
  await startManaged();
  return apply(recipe);
}

/** @param {ApplyResult} result @param {string} outcome */
const withOutcome = ({ removals = [] }, outcome) =>
  removals
    .filter((item) => item.outcome === outcome)
    .map(({ path }) => path)
    .sort();

/** @param {ApplyResult} result @param {string} path */
const reasonFor = ({ removals = [] }, path) => removals.find((item) => item.path === path)?.reason;

/** @param {ApplyResult} result */
const text = (result) =>
  applySummaryLines(result)
    .map((line) => line.text)
    .join("\n");

const mode = async () => (await findProjectMode()).mode;

/** Asserts that `run` stops with a message that matches every pattern, and changes nothing.
 * @param {() => Promise<unknown>} run @param {RegExp[]} patterns */
async function assertStops(run, patterns) {
  const before = await snapshotDirectory();
  await assert.rejects(run, (/** @type {Error} */ error) => {
    for (const pattern of patterns) assert.match(error.message, pattern);
    return true;
  });
  assert.deepEqual(await snapshotDirectory(), before);
}

/** `eject` finishes what an apply left, and leaves the same project as a run that did not fail. */
async function assertEjectFinishes() {
  const result = await ejectProject(parseArgs(["eject", "--yes"]), { interactive: false });
  assert.equal(result.status, "ejected", result.message);
  assert.equal(await exists(".calavera"), false);
  assert.equal(await mode(), "not-managed");
}

/**
 * Replaces a `node:fs/promises` function until the returned function runs, or the test ends.
 *
 * @param {import("node:test").TestContext} t
 * @param {"rm" | "rmdir" | "rename" | "writeFile" | "readFile" | "unlink" | "mkdir" | "cp"} name
 * @param {(original: Function, ...args: any[]) => unknown} replacement
 */
function mockFs(t, name, replacement) {
  const original = fsPromises[name];
  const mocked = t.mock.method(fsPromises, name, (/** @type {any[]} */ ...args) =>
    replacement(original, ...args),
  );
  syncBuiltinESMExports();
  const restore = () => {
    mocked.mock.restore();
    syncBuiltinESMExports();
  };
  t.after(restore);
  return restore;
}

const failing = (code = "EIO") =>
  Promise.reject(Object.assign(new Error(`${code}: refused`), { code }));

/** @param {unknown} path @param {string} expected The path in the project. */
const isPath = (path, expected) => resolve(String(path)) === resolve(expected);

/**
 * Runs `edit` once, right after the run has written its last state, which is before the cleanup.
 *
 * @param {import("node:test").TestContext} t @param {() => Promise<unknown>} edit
 */
function beforeCleanup(t, edit) {
  let done = false;
  mockFs(t, "rename", async (original, from, to) => {
    await original(from, to);
    if (done || !isPath(to, STATE)) return;
    if (!JSON.parse(await readFile(STATE, "utf8")).profile) return;
    done = true;
    await edit();
  });
}

const CODE_RABBIT = ".coderabbit.yaml";
/** Calavera's own `.coderabbit.yaml`, as a run writes it. */
const codeRabbitConfig = await (async () => {
  let config = "";
  await inProject({}, async () => {
    await applyManaged(SKILL);
    config = await readFile(CODE_RABBIT, "utf8");
  });
  return config;
})();
/** The same file without one filter, so a run adds that filter to it. */
const EARLIER_CODE_RABBIT = codeRabbitConfig.replace(/^ *- .*\n/m, "");
assert.notEqual(EARLIER_CODE_RABBIT, codeRabbitConfig);

test("a run that is not managed leaves the project that a managed run and eject leave, and nothing of Calavera's", async () => {
  /** @type {Record<string, string>[]} */
  const trees = [];
  await inProject({}, async () => {
    const result = await applyManaged(FULL);
    assert.equal(result.managed, true);
    assert.equal(Object.hasOwn(result, "removals"), false);
    assert.equal(Object.hasOwn(result, "footprintNotes"), false);
    assert.equal(await mode(), "managed");
    await assertEjectFinishes();
    trees.push(await snapshotDirectory());
  });
  await inProject({}, async () => {
    const result = await apply(FULL);
    assert.equal(result.managed, false);
    assert.deepEqual(withOutcome(result, "kept"), []);
    assert.deepEqual(withOutcome(result, "failed"), []);
    for (const path of [STATE, LOCK, ".calavera/cache"])
      assert.ok(withOutcome(result, "removed").includes(path), path);
    assert.deepEqual(result.footprintNotes, []);
    assert.match(text(result), /^Calavera apply complete\./);
    trees.push(await snapshotDirectory());
  });
  assert.deepEqual(trees[1], trees[0]);
  assert.ok(Object.hasOwn(trees[1] ?? {}, CONFIG));
  assert.ok(Object.hasOwn(trees[1] ?? {}, ".agents/skills/project-goal/"));
  assert.equal(Object.hasOwn(trees[1] ?? {}, ".calavera/"), false);
});

test("a person's file in .calavera/ stays after apply, and is not on the list of removals", async () => {
  await inProject({}, async () => {
    await put(".calavera/notes.txt", "mine\n");
    for (const result of [await dryRun(FULL), await apply(FULL)]) {
      assert.equal(result.managed, false);
      assert.ok(!result.removals?.some(({ path }) => path === ".calavera/notes.txt"));
    }
    assert.equal(await readFile(".calavera/notes.txt", "utf8"), "mine\n");
    assert.deepEqual(await fsPromises.readdir(".calavera"), ["notes.txt"]);
  });
});

test("the dry run lists what is in the project, writes only the plan, and apply removes that and keeps the person's lines", async () => {
  await inProject(BOOTSTRAPPED, async () => {
    const before = await snapshotDirectory();
    const planned = await dryRun(FULL);
    assert.equal(planned.managed, false);
    assert.deepEqual(
      planned.removals?.map(({ kind, path }) => [kind, path]).sort(),
      [...BOOTSTRAPPED_REMOVALS].sort(),
    );
    const plan = JSON.parse(await readFile(APPLY_PLAN_PATH, "utf8"));
    assert.deepEqual(plan, {
      ...expectedApplyPlan({
        recipe: planned.recipe,
        artifacts: planned.autoInstalledArtifacts,
        packageCopies: planned.packageCopies,
      }),
      managed: false,
      removals: planned.removals?.map((item) => {
        assert.ok("digest" in item && item.digest);
        return { kind: item.kind, path: item.path, digest: item.digest };
      }),
    });
    const after = await snapshotDirectory();
    for (const path of [
      ".calavera/",
      ".calavera/tmp/",
      ".calavera/tmp/.gitignore",
      APPLY_PLAN_PATH,
    ])
      delete after[path];
    assert.deepEqual(after, before);
    const summary = text(planned);
    assert.match(summary, /remove only the items under Cleanup/);
    assert.match(summary, /AGENTS\.md/);

    const result = await apply(planned.recipe, { assumeYes: false });
    assert.deepEqual(
      result.removals?.filter(({ outcome }) => outcome !== "removed"),
      [],
    );
    for (const [, path] of BOOTSTRAPPED_REMOVALS)
      assert.ok(withOutcome(result, "removed").includes(String(path)), path);
    assert.equal(await readFile("AGENTS.md", "utf8"), "# Mine\n");
    // `eject` keeps a harness file that it empties, because its settings are the person's.
    assert.deepEqual(JSON.parse(await readFile(".mcp.json", "utf8")), {});
    for (const path of [RECIPE, "CALAVERA.md", ".calavera"])
      assert.equal(await exists(path), false, path);
    assert.ok(await exists(".agents/skills/project-goal/SKILL.md"));
  });
});

test("a dry run with nothing to install, replace, or remove writes no plan and deletes an earlier one", async () => {
  await inProject({ "CALAVERA.md": guidance.file }, async () => {
    assert.ok((await dryRun(PLAIN)).planPath);
    await rm("CALAVERA.md");
    const result = await dryRun(PLAIN);
    assert.equal(result.planPath, undefined);
    assert.ok(result.removedPlanPath);
    assert.deepEqual(result.removals, []);
  });
});

for (const [
  name,
  change,
  patterns,
] of /** @type {[string, () => Promise<unknown>, RegExp[]][]} */ ([
  [
    "changed",
    () => writeFile("CALAVERA.md", "# Mine\n"),
    [/Changed or gone since then: CALAVERA\.md/],
  ],
  ["gone", () => rm("CALAVERA.md"), [/CALAVERA\.md/]],
  [
    "replaced with a link",
    async () => {
      await rename("CALAVERA.md", "../elsewhere.md");
      await symlink("../elsewhere.md", "CALAVERA.md");
    },
    [/CALAVERA\.md/],
  ],
  [
    "not on the list",
    () => mkdir(".cursor").then(() => writeFile(".cursor/mcp.json", MCP)),
    [/\.cursor\/mcp\.json/],
  ],
])) {
  test(`an item that is ${name} since the dry run stops apply before it writes anything`, async () => {
    await inProject(BOOTSTRAPPED, async () => {
      const planned = await dryRun(SKILL);
      await change();
      await assertStops(
        () => apply(planned.recipe),
        [/stopped before writing anything/, /would remove/, ...patterns, /Run .* again/],
      );
    });
  });
}

test("a line of the person's in a shared file, and a changed file in .calavera/tmp/, do not stop apply after the dry run", async () => {
  await inProject(BOOTSTRAPPED, async () => {
    const planned = await dryRun(PLAIN);
    await writeFile("AGENTS.md", `# Mine\n\nA new line.\n\n${guidance.section}`);
    await put(".calavera/tmp/other.txt", "x");
    const result = await apply(planned.recipe);
    assert.deepEqual(withOutcome(result, "kept"), []);
    assert.equal(await readFile("AGENTS.md", "utf8"), "# Mine\n\nA new line.\n");
    assert.equal(await exists(".calavera"), false);
  });
});

test("a plan of the other mode stops apply in both directions", async () => {
  await inProject(BOOTSTRAPPED, async () => {
    await startManaged();
    const managed = await dryRun(PLAIN, { force: true });
    assert.equal(managed.planPath, undefined);
    await dryRun(SKILL);
    await rm(STATE);
    await assertStops(() => apply(SKILL), [/does not manage it now/, /dry run again/]);
    await dryRun(PLAIN);
    await startManaged();
    await assertStops(() => apply(PLAIN), [/it manages it now/, /dry run again/]);
  });
});

test("without a plan, a run that cannot ask stops, and apply_recipe sends the caller to dry_run_apply", async () => {
  await inProject(BOOTSTRAPPED, async () => {
    await assertStops(
      () => apply(PLAIN, { assumeYes: false }),
      [/cannot ask whether to remove: .*CALAVERA\.md/, /or add --yes to remove them/],
    );
    await assertStops(
      () => apply(PLAIN, { overwritesNeedDryRun: true }),
      [/no dry run showed what it would remove: .*CALAVERA\.md/],
    );
  });
});

test("in a terminal, apply asks once about the overwrites and the removals together", async (t) => {
  const { isTTY } = process.stdin;
  t.after(() => {
    process.stdin.isTTY = isTTY;
  });
  process.stdin.isTTY = true;
  await inProject({ ...BOOTSTRAPPED, [CONFIG]: "mine\n" }, async () => {
    /** @type {[string[], string[]][]} */
    const asked = [];
    /** @param {boolean} answer */
    const options = (answer) => ({
      json: false,
      assumeYes: false,
      force: true,
      confirmOverwrites: async (
        /** @type {{ path: string }[]} */ overwrites,
        /** @type {{ path: string }[]} */ removals,
      ) => {
        asked.push([overwrites, removals].map((list) => list.map(({ path }) => path).sort()));
        return answer;
      },
    });
    const before = await snapshotDirectory();
    await assert.rejects(apply(PLAIN, options(false)), (/** @type {Error} */ error) => {
      assert.ok(error instanceof OverwritesDeclined);
      assert.match(error.message, /not to replace or remove the listed items/);
      return true;
    });
    assert.deepEqual(await snapshotDirectory(), before);
    await apply(PLAIN, options(true));
    const lists = [[CONFIG], BOOTSTRAPPED_REMOVALS.map(([, path]) => path).sort()];
    assert.deepEqual(asked, [lists, lists]);
    assert.notEqual(await readFile(CONFIG, "utf8"), "mine\n");
    assert.equal(await exists("CALAVERA.md"), false);
  });
  await inProject({}, async () => {
    await apply(PLAIN, {
      json: false,
      assumeYes: false,
      confirmOverwrites: () => assert.fail("nothing to ask about"),
    });
  });
});

test("the removals of an earlier dry run can be approved in memory", async () => {
  await inProject(BOOTSTRAPPED, async () => {
    const options = { applyPlan: false, assumeYes: false, overwritesNeedDryRun: true };
    const planned = await dryRun(PLAIN, options);
    const approvedRemovals = planned.removals?.flatMap((item) =>
      "digest" in item && item.digest !== undefined
        ? [{ kind: item.kind, path: item.path, digest: item.digest }]
        : [],
    );
    await assertStops(
      () => apply(PLAIN, { ...options, approvedOverwrites: [] }),
      [/Not in that list: .*CALAVERA\.md/],
    );
    const result = await apply(PLAIN, { ...options, approvedRemovals });
    assert.deepEqual(withOutcome(result, "kept"), []);
    assert.equal(await exists("CALAVERA.md"), false);
  });
});

const BROKEN_GUIDANCE = `# Mine\n\n${guidance.section.split("\n").slice(0, 3).join("\n")}\n`;

test("a list that cannot be made stops apply before it writes anything, with apply as the next command", async () => {
  await inProject({ ...BOOTSTRAPPED, "AGENTS.md": BROKEN_GUIDANCE }, async () => {
    for (const run of [apply, dryRun])
      await assertStops(() => run(SKILL), [/stopped before writing anything/, /run apply again/]);
  });
});

test("a list that cannot be made after the install removes nothing and leaves the rest to eject", async (t) => {
  await inProject(BOOTSTRAPPED, async () => {
    beforeCleanup(t, () => writeFile("AGENTS.md", BROKEN_GUIDANCE));
    const result = await apply(SKILL);
    assert.deepEqual(withOutcome(result, "removed"), []);
    assert.deepEqual(
      withOutcome(result, "kept"),
      [...BOOTSTRAPPED_REMOVALS.map(([, path]) => path), STATE].sort(),
    );
    assert.match(reasonFor(result, STATE) ?? "", /installed the tooling.*run eject/s);
    assert.match(text(result), /^Calavera applied the recipe.*cleanup is not finished/);
    assert.ok(await exists("CALAVERA.md"));
    assert.equal(await mode(), "not-managed");
    await writeFile("AGENTS.md", `# Mine\n\n${guidance.section}`);
    await assertEjectFinishes();
  });
});

test("a harness file that is cut off is reported, and apply still finishes", async () => {
  await inProject({ [RECIPE]: json(PLAIN), ".mcp.json": '{ "mcpServers": {' }, async () => {
    const result = await apply(PLAIN);
    assert.deepEqual(withOutcome(result, "kept"), []);
    const note = result.footprintNotes?.find(({ path }) => path === ".mcp.json");
    assert.match(note?.reason ?? "", /cannot be parsed as JSON.*run eject/s);
    assert.equal(await exists(".calavera"), false);
  });
});

test("a mode that cannot be written stops apply, and the project is as it was", async (t) => {
  for (const recipe of [PLAIN, SKILL]) {
    await inProject(BOOTSTRAPPED, async () => {
      const restore = mockFs(t, "rename", (original, from, to) =>
        isPath(to, STATE) ? failing() : original(from, to),
      );
      await assertStops(
        () => apply(recipe),
        [
          /could not record in \.calavera\/state\.json/,
          /EIO/,
          /Fix the cause, then run apply again/,
        ],
      );
      restore();
      assert.deepEqual(withOutcome(await apply(recipe), "kept"), []);
    });
  }
});

test("an artifact transaction that fails and is rolled back leaves only the state, and apply can run again", async (t) => {
  await inProject({}, async () => {
    const before = await snapshotDirectory();
    const restore = mockFs(t, "rename", (original, from, to) =>
      isPath(to, LOCK) ? failing() : original(from, to),
    );
    await assert.rejects(apply(SKILL), /EIO/);
    restore();
    const { [STATE]: state, ".calavera/": folder, ...rest } = await snapshotDirectory();
    assert.ok(state && folder);
    assert.deepEqual(rest, before);
    assert.equal(JSON.parse(await readFile(STATE, "utf8")).managed, false);
    assert.equal(await mode(), "not-managed");
    const planned = await dryRun(SKILL);
    assert.deepEqual(withOutcome(await apply(planned.recipe), "kept"), []);
    assert.equal(await exists(".calavera"), false);
  });
});

test("a write that fails after the transaction leaves a project that is not managed, and apply accepts its files", async (t) => {
  await inProject({}, async () => {
    const restore = mockFs(t, "writeFile", (original, path, ...rest) =>
      typeof path === "string" && isPath(path, "package.json")
        ? failing()
        : original(path, ...rest),
    );
    await assert.rejects(apply(SKILL), /EIO/);
    restore();
    assert.ok(await exists(LOCK));
    assert.ok(await exists(CONFIG));
    assert.equal(await mode(), "not-managed");
    const planned = await dryRun(SKILL);
    assert.deepEqual(withOutcome(await apply(planned.recipe), "kept"), []);
    assert.equal(await exists(".calavera"), false);
  });
});

test("an install that fails keeps the footprint, and the error names both ways to finish", async () => {
  await inProject({}, async (root) => {
    const bin = join(root, "../bin");
    await put(join(bin, "npm"), "#!/bin/sh\nexit 3\n");
    await fsPromises.chmod(join(bin, "npm"), 0o755);
    const { PATH } = process.env;
    process.env.PATH = `${bin}:${PATH}`;
    try {
      await assert.rejects(
        apply(PLAIN, { noInstall: false }),
        /A new dry run and apply does that, and so does eject once you have run the install command/,
      );
    } finally {
      process.env.PATH = PATH;
    }
    assert.ok(await exists(STATE));
    assert.equal(await mode(), "not-managed");
    await assertEjectFinishes();
  });
});

test("the mode is in the state before a package.json is created", async () => {
  await inProject({}, async (root) => {
    await rm("package.json");
    const bin = join(root, "../bin");
    await put(join(bin, "npm"), `#!/bin/sh\ncp ${STATE} ../seen.json\necho '{}' > package.json\n`);
    await fsPromises.chmod(join(bin, "npm"), 0o755);
    const { PATH } = process.env;
    process.env.PATH = `${bin}:${PATH}`;
    try {
      const result = await apply(PLAIN);
      assert.deepEqual(withOutcome(result, "kept"), []);
    } finally {
      process.env.PATH = PATH;
    }
    assert.equal(JSON.parse(await readFile("../seen.json", "utf8")).managed, false);
    assert.ok(JSON.parse(await readFile("package.json", "utf8")).scripts);
    assert.equal(await exists(".calavera"), false);
  });
});

test("a removal that fails keeps what depends on it and the state, and removes the rest", async (t) => {
  await inProject(BOOTSTRAPPED, async () => {
    const restore = mockFs(t, "rename", (original, from, to) =>
      isPath(dirname(String(from)), `.calavera/packages/${GOAL}`)
        ? failing("EBUSY")
        : original(from, to),
    );
    const result = await apply(SKILL);
    restore();
    const [failed] = withOutcome(result, "failed");
    assert.match(failed ?? "", /packages\/skill-project-goal/);
    assert.match(reasonFor(result, String(failed)) ?? "", /EBUSY/);
    assert.deepEqual(withOutcome(result, "kept"), [LOCK, STATE]);
    assert.equal(await exists("CALAVERA.md"), false);
    assert.equal(await exists(".calavera/cache"), false);
    assert.match(text(result), /Could not remove .*skill-project-goal/);
    assert.equal(await mode(), "not-managed");
    await assertEjectFinishes();
  });
});

test("a state that cannot be removed is reported, and eject removes it", async (t) => {
  await inProject({}, async () => {
    const restore = mockFs(t, "unlink", (original, path, ...rest) =>
      isPath(path, STATE) ? failing() : original(path, ...rest),
    );
    const result = await apply(PLAIN);
    restore();
    assert.deepEqual(withOutcome(result, "failed"), [STATE]);
    assert.equal(await mode(), "not-managed");
    await assertEjectFinishes();
  });
});

test("an approved file that changed during the run, and one that appeared, are kept with the state", async (t) => {
  await inProject(BOOTSTRAPPED, async () => {
    beforeCleanup(t, async () => {
      await writeFile("CALAVERA.md", "# Mine\n");
      await put(".cursor/mcp.json", MCP);
    });
    const result = await apply(SKILL);
    assert.deepEqual(
      withOutcome(result, "kept"),
      [STATE, ".cursor/mcp.json", "CALAVERA.md"].sort(),
    );
    assert.match(reasonFor(result, "CALAVERA.md") ?? "", /changed while apply was working/);
    assert.match(reasonFor(result, ".cursor/mcp.json") ?? "", /appeared while apply was working/);
    assert.equal(await readFile("CALAVERA.md", "utf8"), "# Mine\n");
    assert.equal(await readFile(".cursor/mcp.json", "utf8"), MCP);
    assert.equal(await exists(RECIPE), false);
    await assertEjectFinishes();
  });
});

test("a file the run wrote is kept when it no longer holds that text, with what depends on it", async (t) => {
  await inProject({}, async () => {
    beforeCleanup(t, async () => {
      const [folder] = await fsPromises.readdir(`.calavera/packages/${GOAL}`);
      await put(`.calavera/packages/${GOAL}/${folder}/mine.txt`, "mine\n");
    });
    const result = await apply(SKILL);
    const kept = withOutcome(result, "kept");
    assert.ok(kept.includes(LOCK) && kept.includes(STATE));
    const folder = kept.find((path) => path.includes(`packages/${GOAL}`));
    assert.match(reasonFor(result, String(folder)) ?? "", /changed while apply was working/);
    assert.equal(await readFile(`${folder}/mine.txt`, "utf8"), "mine\n");
  });
});

test("a line saved to .gitignore after the last list is not lost", async (t) => {
  await inProject({ ".gitignore": "mine\n" }, async () => {
    /** @type {string | undefined} */
    let saved;
    let states = 0;
    mockFs(t, "readFile", async (original, path, ...rest) => {
      const contents = await original(path, ...rest);
      // The first read of the file after the last state is the one the list is made from.
      if (typeof path === "string" && isPath(path, ".gitignore") && states > 0 && !saved) {
        saved = `${await original(".gitignore", "utf8")}late\n`;
        await writeFile(".gitignore", saved);
      }
      return contents;
    });
    beforeCleanup(t, async () => {
      states += 1;
    });
    const result = await apply(FULL);
    assert.ok(saved);
    assert.match(reasonFor(result, ".gitignore") ?? "", /changed while apply was working/);
    assert.equal(await readFile(".gitignore", "utf8"), saved);
    assert.ok(withOutcome(result, "kept").includes(STATE));
  });
});

test("an approved item that is gone when the cleanup starts counts as removed", async (t) => {
  await inProject(BOOTSTRAPPED, async () => {
    beforeCleanup(t, () => rm("CALAVERA.md"));
    const result = await apply(PLAIN);
    assert.ok(withOutcome(result, "removed").includes("CALAVERA.md"));
    assert.deepEqual(withOutcome(result, "kept"), []);
  });
});

test("a shared file whose entry is gone when the cleanup starts is not reported as removed", async (t) => {
  await inProject(BOOTSTRAPPED, async () => {
    const others = json({ mcpServers: { other: { command: "other" } } });
    beforeCleanup(t, () => writeFile(".mcp.json", others));
    const result = await apply(PLAIN);
    assert.equal(await readFile(".mcp.json", "utf8"), others);
    assert.match(text(result), /Removed only Calavera's text from .*\.mcp\.json/);
    assert.doesNotMatch(text(result), /Removed (?!only).*\.mcp\.json/);
  });
});

test(
  "an item that Calavera cannot read is shown as kept, and stays with the state",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs POSIX modes" : false },
  async () => {
    await inProject(BOOTSTRAPPED, async () => {
      await fsPromises.chmod("CALAVERA.md", 0o000);
      const planned = await dryRun(PLAIN);
      assert.deepEqual(withOutcome(planned, "kept"), ["CALAVERA.md"]);
      assert.match(text(planned), /Kept CALAVERA\.md: Calavera cannot read/);
      const result = await apply(planned.recipe);
      assert.deepEqual(withOutcome(result, "kept"), [STATE, "CALAVERA.md"]);
      await fsPromises.chmod("CALAVERA.md", 0o644);
      await assertEjectFinishes();
    });
  },
);

test("a folder that becomes managed during the run keeps every record", async (t) => {
  await inProject(BOOTSTRAPPED, async () => {
    beforeCleanup(t, async () => {
      const state = JSON.parse(await readFile(STATE, "utf8"));
      await writeFile(STATE, json({ ...state, managed: true }));
    });
    const result = await apply(SKILL);
    assert.deepEqual(withOutcome(result, "removed"), []);
    assert.match(reasonFor(result, STATE) ?? "", /Calavera manages .* now.*then apply/s);
    // The summary does not contradict the reason.
    assert.doesNotMatch(text(result), /does not manage this project|removed its own files/);
    assert.match(text(result), /apply kept its own files/);
    assert.ok(await exists(LOCK));
    assert.ok(await exists("CALAVERA.md"));
  });
});

test("a lock or an empty .calavera/ that cannot be removed is named, to delete by hand", async (t) => {
  for (const [name, target, path] of /** @type {const} */ ([
    ["rmdir", ".calavera", ".calavera"],
    ["rm", ".calavera/artifact-transaction.lock", ".calavera/artifact-transaction.lock"],
  ])) {
    await inProject({}, async () => {
      const restore = mockFs(t, name, (original, ...args) => {
        if (!isPath(args[0], target)) return original(...args);
        return failing();
      });
      const result = await apply(PLAIN);
      restore();
      assert.deepEqual(withOutcome(result, "failed"), [path], name);
      assert.match(reasonFor(result, path) ?? "", /Delete \.calavera yourself/);
      assert.equal(await mode(), "not-managed");
    });
  }
});

test("the base skill is skipped, and one that --init installed is removed", async () => {
  await inProject({}, async () => {
    const recipe = recipeWith([BASE, GOAL]);
    const planned = await dryRun(recipe);
    assert.deepEqual(
      planned.autoInstalledArtifacts.map(({ id }) => id),
      [GOAL],
    );
    assert.match(text(planned), /Skipped skill-calavera/);
    assert.deepEqual(planned.recipe.ai, recipe.ai);
    const result = await apply(planned.recipe);
    assert.equal(await exists(".agents/skills/calavera"), false);
    assert.doesNotMatch(text(result), /\.agents\/skills\/calavera/);
    assert.ok(await exists(".agents/skills/project-goal/SKILL.md"));
  });
});

test("the recipe that --config names goes when it lies in the project, and stays outside it", async () => {
  await inProject({ "recipes/team.json": json(PLAIN), "../team.json": json(PLAIN) }, async () => {
    const outside = await dryRun(PLAIN, { config: resolve("../team.json") });
    assert.deepEqual(outside.removals, []);
    assert.deepEqual(outside.footprintNotes, []);
    const result = await apply(PLAIN, {
      config: "recipes/team.json",
      assumeYes: true,
      applyPlan: false,
    });
    assert.deepEqual(
      withOutcome(result, "removed").filter((path) => path.includes("team")),
      ["recipes/team.json"],
    );
    assert.equal(await exists("recipes/team.json"), false);
    assert.ok(await exists("../team.json"));
  });
  await inProject({ "notes.json": '{ "name": "mine" }\n' }, async () => {
    const result = await apply(PLAIN, { config: "notes.json" });
    assert.match(result.footprintNotes?.[0]?.reason ?? "", /does not name a Calavera recipe/);
    assert.ok(await exists("notes.json"));
  });
});

test("apply names Calavera's files in the other folders of the workspace and leaves them", async () => {
  await inProject(
    {
      "package.json": json({ name: "root", private: true, workspaces: ["packages/*"] }),
      "packages/a/package.json": json({ name: "a" }),
      "packages/a/CALAVERA.md": guidance.file,
    },
    async () => {
      const result = await apply(PLAIN);
      assert.deepEqual(
        result.footprintNotes?.map(({ path }) => path),
        ["packages/a"],
      );
      assert.match(
        result.footprintNotes?.[0]?.reason ?? "",
        /CALAVERA\.md.*run eject in packages\/a/,
      );
      assert.ok(await exists("packages/a/CALAVERA.md"));
    },
  );
});

test("an apply at the ancestor can run again after it stopped partway, and never over a managed one", async (t) => {
  await inProject({ "packages/a/calavera.config.json": json(PLAIN) }, async (root) => {
    const run = () => {
      process.chdir(join(root, "packages/a"));
      return apply(PLAIN, {
        config: resolve(RECIPE),
        manifestChoice: "apply-at-ancestor",
      }).finally(() => process.chdir(root));
    };
    const restore = mockFs(t, "writeFile", (original, path, ...rest) =>
      typeof path === "string" && basename(path) === "package.json"
        ? failing()
        : original(path, ...rest),
    );
    await assert.rejects(run(), /EIO/);
    restore();
    assert.equal(await mode(), "not-managed");
    await writeFile(RECIPE, json(recipeWith([], ["knip"])));
    await assert.rejects(run(), /calavera\.config\.json/);
    await writeFile(RECIPE, json(PLAIN));
    await writeFile(STATE, json({ version: 1, managed: true }));
    await assert.rejects(run(), /calavera\.config\.json/);
    await writeFile(STATE, json({ version: 1, managed: false }));
    const result = await run();
    assert.deepEqual(withOutcome(result, "kept"), []);
    assert.equal(await exists(".calavera"), false);
    assert.ok(await exists("packages/a/calavera.config.json"), "the recipe here stays");
  });
});

test("the summary shows what the cleanup removes, what stayed with its reason, and what is left to the person", async (t) => {
  const cleanup = (/** @type {ApplyResult} */ result) => {
    const [, ...lines] = text(result).split("Cleanup:\n");
    assert.equal(lines.length, 1, "one group");
    return lines[0]?.split(/\n(?=\S)/)[0] ?? "";
  };
  await inProject(
    { "AGENTS.md": `# Mine\n\n${guidance.section}`, "CALAVERA.md": "mine\n" },
    async () => {
      const planned = await dryRun(PLAIN);
      assert.match(
        text(planned),
        /which the next apply uses to remove only the items under Cleanup, and/,
      );
      assert.match(
        cleanup(planned),
        /does not manage this project, so apply removes its own files at its end, those it writes in this run included\./,
      );
      assert.match(
        cleanup(planned),
        /AGENTS\.md[^]*apply removes only Calavera's text from this file/,
      );
      assert.doesNotMatch(cleanup(planned), /Removed|Kept|Could not/);
      beforeCleanup(t, () => fsPromises.appendFile("AGENTS.md", "late\n"));
      const done = await apply(planned.recipe);
      assert.match(text(done), /Calavera apply complete\./);
      assert.match(cleanup(done), /so apply removed its own files\.\n +Removed /);
      assert.doesNotMatch(cleanup(done), /Kept/);
    },
  );
  await inProject({ ".mcp.json": MCP.slice(0, -5) }, async () => {
    beforeCleanup(t, () => put("CALAVERA.md", guidance.file));
    const result = await apply(PLAIN);
    assert.match(text(result), /the tooling is in place, but the cleanup is not finished/);
    assert.match(cleanup(result), /Kept CALAVERA\.md: It appeared while apply was working/);
    assert.match(cleanup(result), /Left for you: \.mcp\.json\. .*run eject/);
    assert.doesNotMatch(cleanup(result), /Removed/);
  });
});

test("a run that starts with a lock removes what it restores and what it writes again", async () => {
  await inProject({}, async () => {
    await applyManaged(SKILL);
    await rm(CODE_RABBIT);
    await rm(".calavera/packages", { recursive: true });
    await writeFile(STATE, json({ ...JSON.parse(await readFile(STATE, "utf8")), managed: false }));
    const planned = await dryRun(SKILL);
    const result = await apply(planned.recipe);
    assert.deepEqual(withOutcome(result, "kept"), []);
    assert.equal(await exists(CODE_RABBIT), false);
    assert.equal(await exists(".calavera"), false);
  });
});

test("the summary of a run with --no-install ends with the install command", async () => {
  await inProject({}, async () => {
    const result = await apply(PLAIN);
    assert.ok(result.laterInstallCommand);
    assert.equal(text(result).split(result.laterInstallCommand).length, 2, "named once");
    assert.ok(text(result).trimEnd().endsWith(result.laterInstallCommand));
  });
});

for (const [name, target, left] of /** @type {const} */ ([
  ["commit of the artifact transaction", LOCK, "unknown"],
  ["cleanup", LOCK, "not-managed"],
])) {
  test(`a process that stops during the ${name} leaves a project that eject finishes`, async () => {
    await inProject({ [RECIPE]: json(SKILL) }, async () => {
      const { signal, stderr } = spawnSync(
        process.execPath,
        [killedApply, name === "cleanup" ? "unlink" : "rename", target, GOAL],
        { encoding: "utf8" },
      );
      assert.equal(signal, "SIGKILL", stderr);
      assert.equal(await mode(), left);
      await assertEjectFinishes();
      assert.equal(await exists("package.json"), true);
    });
  });
}

test("an edit made while apply downloads stays, although the run then writes to the same file", async () => {
  await inProject({ [CODE_RABBIT]: EARLIER_CODE_RABBIT }, async () => {
    const result = await apply(SKILL);
    assert.ok(withOutcome(result, "removed").includes(CODE_RABBIT));
  });
  for (const [before, during] of /** @type {const} */ ([
    [EARLIER_CODE_RABBIT, `${EARLIER_CODE_RABBIT}tone_instructions: mine\n`],
    [undefined, `${EARLIER_CODE_RABBIT}tone_instructions: mine\n`],
  ])) {
    await inProject(before === undefined ? {} : { [CODE_RABBIT]: before }, async () => {
      const result = await apply(SKILL, {}, () => writeFile(CODE_RABBIT, during));
      assert.match(reasonFor(result, CODE_RABBIT) ?? "", /changed while apply was working/);
      assert.match(await readFile(CODE_RABBIT, "utf8"), /tone_instructions: mine/);
      assert.ok(withOutcome(result, "kept").includes(STATE));
    });
  }
});

/** @param {string} path @param {string} from @param {string} to */
const replaceIn = async (path, from, to) => {
  const before = await readFile(path, "utf8");
  assert.ok(before.includes(from), `${path} holds ${from}`);
  await writeFile(path, before.replace(from, to));
};

for (const [path, edit] of /** @type {[string, () => Promise<unknown>][]} */ ([
  [CODE_RABBIT, () => fsPromises.appendFile(CODE_RABBIT, "tone_instructions: mine\n")],
  [LOCK, () => fsPromises.appendFile(LOCK, "\n")],
  [".gitignore", () => replaceIn(".gitignore", ".calavera/cache/", ".calavera/cache/\nmine")],
])) {
  test(`${path}, which the run wrote, is kept when it changed before the cleanup`, async (t) => {
    await inProject({}, async () => {
      /** @type {string | undefined} */
      let edited;
      beforeCleanup(t, async () => {
        await edit();
        edited = await readFile(path, "utf8");
      });
      const result = await apply(SKILL);
      assert.match(reasonFor(result, path) ?? "", /changed while apply was working/);
      assert.equal(await readFile(path, "utf8"), edited);
      assert.ok(withOutcome(result, "kept").includes(STATE));
    });
  });
}

/** @type {[string, Record<string, string>, string, string, RegExp, Record<string, unknown>?][]} */
const UNLISTED = [
  [
    "is cut off",
    { ".mcp.json": MCP },
    ".mcp.json",
    MCP.slice(0, -5),
    /cannot be parsed.*run eject/s,
  ],
  [
    "is no recipe anymore",
    { "recipes/team.json": json(PLAIN) },
    "recipes/team.json",
    '{ "name": "mine" }\n',
    /does not name a Calavera recipe/,
    { config: "./recipes/team.json" },
  ],
  [
    "is a file now",
    { ".calavera/packages/old/1.0.0/package.json": "{}\n" },
    ".calavera/packages/old/1.0.0",
    "mine\n",
    /Calavera does not name it, so apply keeps it/,
  ],
  [
    "has lost Calavera's header",
    { [CODE_RABBIT]: codeRabbitConfig },
    CODE_RABBIT,
    "tone_instructions: mine\n",
    /./,
  ],
];
for (const [name, files, path, edited, reason, options] of UNLISTED) {
  test(`an approved item that ${name} (${path}) is kept with the state, and not called removed`, async (t) => {
    await inProject(files, async () => {
      beforeCleanup(t, async () => {
        await rm(path, { recursive: true });
        await writeFile(path, edited);
      });
      const result = await apply(PLAIN, options);
      assert.match(reasonFor(result, path) ?? "", reason);
      assert.deepEqual(withOutcome(result, "kept"), [STATE, path].sort());
      assert.equal(await readFile(path, "utf8"), edited);
      assert.equal(
        result.footprintNotes?.some((note) => note.path === path),
        false,
        "named once",
      );
    });
  });
}

test("a .gitignore with nothing but Calavera's lines is listed as going whole, and goes", async () => {
  let ignored = "";
  await inProject({}, async () => {
    await applyManaged(SKILL);
    ignored = await readFile(".gitignore", "utf8");
  });
  await inProject({ ".gitignore": ignored.replace("cache/", "old-cache/") }, async () => {
    await assertStops(() => dryRun(SKILL), [/./]);
  });
  await inProject({ ".gitignore": ignored }, async () => {
    const planned = await dryRun(SKILL);
    const item = planned.removals?.find(({ path }) => path === ".gitignore");
    assert.match(item?.note ?? "", /so apply deletes it/);
    assert.deepEqual(withOutcome(await apply(planned.recipe), "kept"), []);
    assert.equal(await exists(".gitignore"), false);
  });
});

test("a shared file that has lost Calavera's text before the cleanup counts as removed", async (t) => {
  const mine = {
    "AGENTS.md": "# Mine\n",
    ".mcp.json": json({ mcpServers: { other: { command: "other" } } }),
    ".gitignore": "mine\n",
    ".vite-hooks/pre-push": "mine\n",
  };
  const markers = "# calavera:old:start\nmine\n# calavera:old:end\n";
  const files = { ...BOOTSTRAPPED, ".gitignore": markers, ".vite-hooks/pre-push": markers };
  await inProject(files, async () => {
    beforeCleanup(t, async () => {
      for (const [path, contents] of Object.entries(mine)) await writeFile(path, contents);
    });
    const result = await apply(PLAIN);
    assert.deepEqual(withOutcome(result, "kept"), []);
    for (const [path, contents] of Object.entries(mine)) {
      assert.ok(withOutcome(result, "removed").includes(path), path);
      assert.equal(await readFile(path, "utf8"), contents);
    }
  });
});

test("a blank .gitignore that was there before the run stays as it was", async () => {
  await inProject({ ".gitignore": "\n" }, async () => {
    const planned = await dryRun(SKILL);
    assert.deepEqual(planned.removals, []);
    assert.deepEqual(withOutcome(await apply(planned.recipe), "kept"), []);
    assert.equal(await readFile(".gitignore", "utf8"), "\n");
  });
  await inProject({}, async () => {
    await apply(SKILL);
    assert.equal(await exists(".gitignore"), false);
  });
});

test("a recipe is found through a link to the project, and a package.json never is one", async () => {
  await inProject({ "recipes/team.json": json(PLAIN) }, async (root) => {
    await symlink(root, "../link");
    const result = await apply(PLAIN, { config: resolve("../link/recipes/team.json") });
    assert.ok(withOutcome(result, "removed").includes("recipes/team.json"));
    assert.equal(await exists("recipes/team.json"), false);
  });
  const manifest = json({ name: "mine", integrations: [], ai: [] });
  await inProject({ "package.json": manifest }, async () => {
    const planned = await dryRun(PLAIN, { config: "package.json" });
    assert.deepEqual(planned.removals, []);
    assert.match(
      planned.footprintNotes?.[0]?.reason ?? "",
      /package\.json, which eject never changes/,
    );
  });
});

test("a recipe that the run writes goes, also through a link", async () => {
  const recipe = recipeWith([], ["knip"]);
  await inProject({ "cfg/x.json": json(PLAIN) }, async () => {
    await symlink("cfg/x.json", RECIPE);
    const before = await exists("cfg/x.json");
    assert.ok(before);
    const result = await apply(recipe, { recipeEdit: undefined, writeConfig: false });
    assert.deepEqual(withOutcome(result, "kept"), []);
  });
  await inProject({ [RECIPE]: json(PLAIN) }, async () => {
    const result = await apply(recipe, { writeConfig: true });
    assert.deepEqual(withOutcome(result, "kept"), []);
    assert.equal(await exists(RECIPE), false);
  });
  await inProject({ "recipes/team.json": json(PLAIN) }, async () => {
    const path = resolve("recipes/team.json");
    const result = await apply(recipe, {
      config: path,
      recipeEdit: { path, text: json(recipe), added: ["knip"] },
    });
    assert.deepEqual(withOutcome(result, "kept"), []);
    assert.equal(await exists(path), false);
  });
  await inProject({ "../team.json": json(recipe) }, async () => {
    const source = resolve("../team.json");
    const result = await apply(recipe, {
      config: source,
      recipeCopy: { source, bytes: Buffer.from(json(recipe)), unchanged: false },
    });
    assert.deepEqual(withOutcome(result, "kept"), []);
    assert.equal(await exists(RECIPE), false);
    assert.ok(await exists(source));
  });
});

test("when the last list cannot be made, the state's reason names what the run wrote", async (t) => {
  await inProject({ "AGENTS.md": "# Mine\n" }, async () => {
    beforeCleanup(t, () => writeFile("AGENTS.md", BROKEN_GUIDANCE));
    const result = await apply(SKILL);
    assert.deepEqual(withOutcome(result, "kept"), [STATE]);
    const reason = reasonFor(result, STATE) ?? "";
    for (const path of [
      LOCK,
      ".gitignore",
      CODE_RABBIT,
      `.calavera/packages/${GOAL}/0.1.0`,
      ".calavera/cache",
    ])
      assert.ok(reason.includes(path), path);
    assert.equal(reason.includes(`${STATE},`), false);
  });
});

test("a line saved to .gitignore while the cleanup removes other files is not lost", async (t) => {
  await inProject({ ".gitignore": "mine\n" }, async () => {
    mockFs(t, "rm", async (original, path, ...rest) => {
      await original(path, ...rest);
      if (isPath(path, ".calavera/cache")) await fsPromises.appendFile(".gitignore", "late\n");
    });
    const result = await apply(SKILL);
    assert.deepEqual(withOutcome(result, "failed"), [".gitignore"]);
    assert.equal(reasonFor(result, ".gitignore"), ".gitignore changed after apply listed it.");
    assert.match(await readFile(".gitignore", "utf8"), /^mine\n[^]*late\n$/);
    assert.ok(withOutcome(result, "kept").includes(STATE));
  });
});

test("a .gitignore deleted while the cleanup removes other files does not come back", async (t) => {
  await inProject({ ".gitignore": "mine\n" }, async () => {
    mockFs(t, "rm", async (original, path, ...rest) => {
      await original(path, ...rest);
      if (isPath(path, ".calavera/cache")) await original(".gitignore");
    });
    const result = await apply(SKILL);
    assert.deepEqual(withOutcome(result, "failed"), []);
    assert.equal(await exists(".gitignore"), false);
  });
});

test("an approved file that changes while the last list is made is kept", async (t) => {
  await inProject(BOOTSTRAPPED, async () => {
    let armed = false;
    let done = false;
    mockFs(t, "readFile", async (original, path, ...rest) => {
      const contents = await original(path, ...rest);
      if (armed && !done && typeof path === "string" && isPath(path, "CALAVERA.md")) {
        done = true;
        await writeFile("CALAVERA.md", "# Mine\n");
      }
      return contents;
    });
    beforeCleanup(t, async () => {
      armed = true;
    });
    const result = await apply(PLAIN);
    assert.ok(done);
    assert.deepEqual(withOutcome(result, "kept"), [STATE, "CALAVERA.md"]);
    assert.equal(await readFile("CALAVERA.md", "utf8"), "# Mine\n");
  });
});

test("a folder in place of the lock is kept, with the state", async (t) => {
  await inProject({}, async () => {
    beforeCleanup(t, async () => {
      await rm(LOCK);
      await put(`${LOCK}/mine.txt`, "mine\n");
    });
    const result = await apply(SKILL);
    assert.deepEqual(withOutcome(result, "kept"), [LOCK, STATE]);
    assert.equal(await readFile(`${LOCK}/mine.txt`, "utf8"), "mine\n");
  });
});

test("a shared file that became a link since the dry run stops apply", async () => {
  await inProject(BOOTSTRAPPED, async () => {
    const planned = await dryRun(PLAIN);
    await mkdir("docs");
    await rename("AGENTS.md", "docs/agents.md");
    await symlink("docs/agents.md", "AGENTS.md");
    await assertStops(() => apply(planned.recipe), [/Changed or gone since then: AGENTS\.md/]);
  });
});

test("an old package copy in .calavera/.staging/ is left to the cleanup, after the dry run listed it", async () => {
  await inProject({}, async () => {
    await applyManaged(SKILL);
    await fsPromises.cp(`.calavera/packages/${GOAL}/0.1.0`, `.calavera/.staging/${GOAL}`, {
      recursive: true,
    });
    await writeFile(STATE, json({ ...JSON.parse(await readFile(STATE, "utf8")), managed: false }));
    const planned = await dryRun(SKILL);
    assert.deepEqual(planned.stagingLeftovers, []);
    assert.ok(planned.removals?.some(({ path }) => path.startsWith(".calavera/.staging")));
    const result = await apply(planned.recipe);
    assert.deepEqual(result.stagingLeftovers, []);
    assert.deepEqual(withOutcome(result, "kept"), []);
    assert.equal(await exists(".calavera"), false);
  });
});

test("the Varlock lines in .gitignore stay, and Calavera's own lines go", async () => {
  await inProject({ ".gitignore": "mine\n" }, async () => {
    const result = await apply(recipeWith([GOAL], ["varlock"]));
    assert.deepEqual(withOutcome(result, "kept"), []);
    const ignored = await readFile(".gitignore", "utf8");
    assert.match(ignored, /^mine\n/);
    assert.match(ignored, /\.env/);
    assert.doesNotMatch(ignored, /calavera/i);
  });
});

test("a line of the person's saved during the run stays in each file that the run wrote its lines into", async (t) => {
  const hook = ".vite-hooks/pre-commit";
  await inProject({ ".gitignore": "mine\n" }, async () => {
    beforeCleanup(t, async () => {
      for (const path of [".gitignore", hook]) await fsPromises.appendFile(path, "# late\n");
    });
    const result = await apply(FULL);
    assert.deepEqual(withOutcome(result, "kept"), []);
    for (const path of [".gitignore", hook]) {
      const contents = await readFile(path, "utf8");
      assert.match(contents, /# late\n$/, path);
      assert.doesNotMatch(contents, /calavera:/, path);
    }
  });
});

const MANAGED_STATE = json({ version: 1, managed: true });
/** The records of a project that Calavera manages, as a `git pull` brings them. */
const MANAGED_RECORDS = {
  [STATE]: MANAGED_STATE,
  [LOCK]: json({ schemaVersion: 1, artifacts: [] }),
  ".calavera/packages/skill-other/1.0.0/package.json": "{}\n",
};
const arrives = async (/** @type {Record<string, string>} */ files) => {
  for (const [path, contents] of Object.entries(files)) await put(path, contents);
};

for (const [name, files, reason] of /** @type {[string, Record<string, string>, RegExp][]} */ ([
  ["a managed state", { [STATE]: MANAGED_STATE }, /Calavera manages .* now/],
  ["every record of a managed project", MANAGED_RECORDS, /Calavera manages .* now/],
  ["the state of another run", { [STATE]: json({ version: 1, managed: false }) }, /state\.json/],
  ["a lock without entries", { [LOCK]: MANAGED_RECORDS[LOCK] ?? "" }, /artifacts\.lock\.json/],
])) {
  test(`${name} that arrives while apply downloads stops the run and stays`, async () => {
    // Without a dry run, `.calavera/` is new, and a failed install empties a folder it created.
    for (const isPlanned of [true, false]) {
      await inProject({}, async () => {
        const recipe = isPlanned ? (await dryRun(SKILL)).recipe : SKILL;
        const before = await snapshotDirectory();
        await assert.rejects(
          apply(recipe, { assumeYes: !isPlanned }, () => arrives(files)),
          (/** @type {Error} */ error) => {
            assert.match(error.message, reason);
            assert.match(error.message, /stopped before writing.* Run the dry run to see what/s);
            assert.doesNotMatch(error.message, /artifacts install --dry-run/);
            return true;
          },
        );
        const after = await snapshotDirectory();
        // What is left is what was there and what arrived.
        await rm(".calavera", { recursive: true });
        if (isPlanned) await dryRun(SKILL);
        await arrives(files);
        assert.deepEqual(after, { ...(await snapshotDirectory()), ...before });
      });
    }
  });
}

for (const [name, contents, reason] of /** @type {const} */ ([
  ["a managed state", MANAGED_STATE, /stopped before writing.*Calavera manages .* now/s],
  [
    "a state that cannot be parsed",
    "{ cut",
    /stopped before writing.*cannot tell anymore whether it manages .*state\.json/s,
  ],
])) {
  test(`${name} that arrives while the question waits stops a run without artifacts`, async (t) => {
    const { isTTY } = process.stdin;
    t.after(() => {
      process.stdin.isTTY = isTTY;
    });
    process.stdin.isTTY = true;
    await inProject({ "CALAVERA.md": guidance.file }, async () => {
      const before = await snapshotDirectory();
      const run = apply(PLAIN, {
        json: false,
        assumeYes: false,
        confirmOverwrites: async () => {
          await put(STATE, contents);
          return true;
        },
      });
      await assert.rejects(run, reason);
      const { [STATE]: state, ".calavera/": folder, ...rest } = await snapshotDirectory();
      assert.ok(state && folder);
      assert.deepEqual(rest, before);
      assert.equal(await readFile(STATE, "utf8"), contents);
    });
  });
}

test("a state and a lock that another run changes during the download stop the run", async () => {
  await inProject({ [STATE]: json({ version: 1, managed: false }) }, async () => {
    const changed = {
      [STATE]: json({ version: 1, managed: false, profile: "minimal" }),
      [LOCK]: MANAGED_RECORDS[LOCK] ?? "",
    };
    await assert.rejects(
      apply(SKILL, {}, () => arrives(changed)),
      /because \.calavera\/state\.json and \.calavera\/artifacts\.lock\.json changed while/,
    );
    for (const [path, contents] of Object.entries(changed)) {
      assert.equal(await readFile(path, "utf8"), contents);
    }
  });
});

test("a folder of the workspace that becomes managed during the download stops the run", async () => {
  const files = {
    "package.json": json({ name: "root", workspaces: ["packages/*"], scripts: {} }),
    "packages/a/package.json": json({ name: "a" }),
  };
  await inProject(files, async () => {
    const before = await snapshotDirectory();
    const member = `packages/a/${STATE}`;
    await assert.rejects(
      apply(SKILL, {}, () => put(member, MANAGED_STATE)),
      /stopped before writing.*Calavera manages .*packages.a now/s,
    );
    const after = await snapshotDirectory();
    assert.ok(Object.hasOwn(after, member));
    delete after[member];
    delete after["packages/a/.calavera/"];
    assert.deepEqual(after, before);
  });
});

test("a workspace that becomes managed while the question waits stops a run before it creates a package.json there", async (t) => {
  const { isTTY } = process.stdin;
  t.after(() => {
    process.stdin.isTTY = isTTY;
  });
  process.stdin.isTTY = true;
  const files = {
    "package.json": json({ name: "root", workspaces: ["packages/*"], scripts: {} }),
    "packages/new/CALAVERA.md": guidance.file,
  };
  await inProject(files, async (root) => {
    const before = await snapshotDirectory();
    process.chdir("packages/new");
    try {
      const run = apply(PLAIN, {
        config: undefined,
        manifestChoice: "create-here",
        json: false,
        assumeYes: false,
        confirmOverwrites: async () => {
          await put(join(root, STATE), MANAGED_STATE);
          return true;
        },
      });
      await assert.rejects(run, /stopped before writing.*Calavera manages .* now/s);
    } finally {
      process.chdir(root);
    }
    const after = await snapshotDirectory();
    for (const path of [STATE, ".calavera/"]) {
      assert.ok(Object.hasOwn(after, path), path);
      delete after[path];
    }
    // The run makes the folder for its own state before the check that stops it.
    delete after["packages/new/.calavera/"];
    assert.deepEqual(after, before);
  });
});

for (const managed of [true, false]) {
  test(`apply_recipe keeps a recipe that a person saves during the download, ${managed ? "" : "not "}managed`, async () => {
    for (const [found, saved] of [
      [json(PLAIN), json({ ...PLAIN, integrations: ["knip"] })],
      [undefined, json(PLAIN)],
    ]) {
      await inProject(found === undefined ? {} : { [RECIPE]: found }, async () => {
        if (managed) await startManaged();
        await callMcpTool("dry_run_apply", { recipe: SKILL }, registry());
        const during = registry(() => put(RECIPE, saved));
        await assert.rejects(
          callMcpTool("apply_recipe", { recipe: SKILL, noInstall: true }, during),
          /stopped before writing calavera\.config\.json, because the file changed/,
        );
        assert.equal(await readFile(RECIPE, "utf8"), saved);
      });
    }
  });
}

for (const folder of [`.calavera/packages/${GOAL}`, ".calavera/packages"]) {
  test(`an approved empty ${folder} that the run fills counts as removed`, async () => {
    await inProject({}, async () => {
      await mkdir(folder, { recursive: true });
      const planned = await dryRun(SKILL);
      assert.deepEqual(withOutcome(planned, "planned"), [folder]);
      const result = await apply(planned.recipe, { assumeYes: false });
      assert.deepEqual(withOutcome(result, "kept"), []);
      assert.deepEqual(withOutcome(result, "failed"), []);
      assert.ok(withOutcome(result, "removed").includes(folder));
      assert.equal(await exists(".calavera"), false);
    });
  });
}

test("an approved empty folder that holds something of the person's at the end is kept", async (t) => {
  for (const [path, contents] of [
    [`.calavera/packages/${GOAL}/mine.txt`, "mine\n"],
    [`.calavera/packages/${GOAL}/0.1.0/mine.txt`, "mine\n"],
  ]) {
    await inProject({}, async () => {
      const folder = `.calavera/packages/${GOAL}`;
      await mkdir(folder, { recursive: true });
      beforeCleanup(t, async () => {
        const [version] = await fsPromises.readdir(folder);
        await put(String(path).replace("0.1.0", String(version)), String(contents));
      });
      const result = await apply(SKILL);
      assert.match(reasonFor(result, folder) ?? "", /changed while|holds something that stays/);
      assert.ok(withOutcome(result, "kept").includes(folder));
      assert.ok(withOutcome(result, "kept").includes(STATE));
      assert.ok(await exists(folder));
      assert.ok(await exists(STATE));
      const paths = result.removals?.map((item) => item.path) ?? [];
      assert.equal(new Set(paths).size, paths.length, "each item once");
    });
  }
});

test("a file that goes whole keeps a line saved while the cleanup deletes the cache", async (t) => {
  await inProject(BOOTSTRAPPED, async () => {
    mockFs(t, "rm", async (original, path, ...rest) => {
      await original(path, ...rest);
      if (isPath(path, ".calavera/cache")) await fsPromises.appendFile("CALAVERA.md", "late\n");
    });
    const result = await apply(SKILL);
    assert.deepEqual(withOutcome(result, "failed"), ["CALAVERA.md"]);
    assert.equal(reasonFor(result, "CALAVERA.md"), "CALAVERA.md changed after apply listed it.");
    assert.equal(await readFile("CALAVERA.md", "utf8"), `${guidance.file}late\n`);
    assert.ok(withOutcome(result, "kept").includes(STATE));
    assert.equal(await exists(RECIPE), false);
  });
});

test("an apply at the ancestor stops at the recipe it applies when no unfinished run left it", async () => {
  await inProject(
    { [RECIPE]: json(PLAIN), "packages/a/calavera.config.json": json(PLAIN) },
    async (root) => {
      process.chdir(join(root, "packages/a"));
      try {
        await assert.rejects(
          apply(PLAIN, { config: resolve(RECIPE), manifestChoice: "apply-at-ancestor" }),
          /calavera\.config\.json/,
        );
      } finally {
        process.chdir(root);
      }
      assert.equal(await readFile(RECIPE, "utf8"), json(PLAIN));
      assert.equal(await exists(CONFIG), false);
    },
  );
});

test("an approved empty folder that the run fills and that cannot be removed is named once", async (t) => {
  await inProject({}, async () => {
    const folder = `.calavera/packages/${GOAL}`;
    await mkdir(folder, { recursive: true });
    mockFs(t, "rmdir", (original, path, ...rest) =>
      isPath(path, folder) ? failing() : original(path, ...rest),
    );
    const result = await apply(SKILL);
    assert.deepEqual(withOutcome(result, "failed"), [folder]);
    assert.deepEqual(withOutcome(result, "kept"), [STATE]);
  });
});

test("a run that creates a package.json in a managed workspace is managed, and names the folder that decides it", async () => {
  const files = {
    "package.json": json({ name: "root", workspaces: ["packages/*"], scripts: {} }),
    "packages/new/README.md": "# New\n",
    [STATE]: MANAGED_STATE,
  };
  await inProject(files, async (root) => {
    process.chdir("packages/new");
    try {
      // Without a package.json the folder is not yet a member, and the run makes it one.
      const planned = await dryRun(PLAIN, { config: undefined, manifestChoice: "create-here" });
      assert.deepEqual([planned.managed, planned.managedBy], [true, root]);
      const result = await apply(PLAIN, { config: undefined, manifestChoice: "create-here" });
      assert.deepEqual([result.managed, result.managedBy], [true, root]);
      assert.equal(JSON.parse(await readFile(STATE, "utf8")).managed, true);
    } finally {
      process.chdir(root);
    }
  });
});

for (const [name, ai, last] of /** @type {const} */ ([
  // The managed records arrive right after the run wrote `last`.
  ["before the artifacts are moved into place", [GOAL], STATE],
  ["while the run writes the tooling", [GOAL], CONFIG],
  ["in a run without artifacts", [], STATE],
])) {
  test(`the records of a managed project that arrive ${name} stop the run and stay`, async (t) => {
    await inProject(BOOTSTRAPPED, async () => {
      let done = false;
      const arriveAfter = async (/** @type {unknown} */ path) => {
        if (done || !isPath(path, last)) return;
        done = true;
        await arrives(MANAGED_RECORDS);
      };
      const restoreRename = mockFs(t, "rename", async (original, from, to) => {
        await original(from, to);
        await arriveAfter(to);
      });
      const restoreWrite = mockFs(t, "writeFile", async (original, path, ...rest) => {
        await original(path, ...rest);
        await arriveAfter(path);
      });
      await assert.rejects(
        apply(recipeWith([...ai])),
        /state\.json and \.calavera\/artifacts\.lock\.json changed while apply was working.* Run the dry run/s,
      );
      restoreWrite();
      restoreRename();
      assert.ok(done);
      for (const [path, contents] of Object.entries(MANAGED_RECORDS)) {
        assert.equal(await readFile(path, "utf8"), contents);
      }
      for (const path of ["CALAVERA.md", RECIPE]) assert.ok(await exists(path), path);
      for (const path of [".calavera/artifact-transaction.json", ".calavera/.transactions"]) {
        assert.equal(await exists(path), false, path);
      }
      assert.equal(await mode(), "managed");
    });
  });
}

test("records that arrive before the package copies are restored stop the run before it does", async (t) => {
  await inProject({}, async () => {
    await applyManaged(SKILL);
    await rm(".calavera/packages", { recursive: true });
    await writeFile(STATE, json({ ...JSON.parse(await readFile(STATE, "utf8")), managed: false }));
    const { recipe } = await dryRun(SKILL);
    let done = false;
    mockFs(t, "rename", async (original, from, to) => {
      await original(from, to);
      if (done || !isPath(to, STATE)) return;
      done = true;
      await arrives(MANAGED_RECORDS);
    });
    await assert.rejects(apply(recipe), /changed while apply was working/);
    assert.equal(await exists(`.calavera/packages/${GOAL}`), false);
    assert.equal(await readFile(LOCK, "utf8"), MANAGED_RECORDS[LOCK]);
  });
});

test("a folder that becomes managed while the last list is made keeps every record", async (t) => {
  const files = {
    ...BOOTSTRAPPED,
    "package.json": json({ name: "root", workspaces: ["packages/*"], scripts: {} }),
    "packages/a/package.json": json({ name: "a" }),
  };
  await inProject(files, async () => {
    let armed = false;
    mockFs(t, "readFile", async (original, path, ...rest) => {
      const contents = await original(path, ...rest);
      if (armed && typeof path === "string" && isPath(path, "CALAVERA.md")) {
        armed = false;
        await put(`packages/a/${STATE}`, MANAGED_STATE);
      }
      return contents;
    });
    beforeCleanup(t, async () => {
      armed = true;
    });
    const result = await apply(SKILL);
    assert.equal(armed, false);
    assert.deepEqual(withOutcome(result, "removed"), []);
    assert.match(reasonFor(result, STATE) ?? "", /Calavera manages .*packages.a now.*then apply/s);
    for (const path of [LOCK, "CALAVERA.md", RECIPE]) assert.ok(await exists(path), path);
  });
});

test("a symbolic link that a person adds to a package folder the run wrote is not lost", async (t) => {
  await inProject({ "mine.md": "mine\n" }, async () => {
    const folder = `.calavera/packages/${GOAL}/0.1.0`;
    beforeCleanup(t, () => symlink(resolve("mine.md"), `${folder}/payload/mine.md`));
    const result = await apply(SKILL);
    assert.deepEqual(withOutcome(result, "kept"), [LOCK, folder, STATE]);
    assert.equal(await readFile(`${folder}/payload/mine.md`, "utf8"), "mine\n");
  });
});

test("an empty folder that a person adds to a package folder the run wrote is kept", async (t) => {
  await inProject({}, async () => {
    const folder = `.calavera/packages/${GOAL}/0.1.0`;
    beforeCleanup(t, () => mkdir(`${folder}/mine`));
    const result = await apply(SKILL);
    assert.deepEqual(withOutcome(result, "kept"), [LOCK, folder, STATE]);
    assert.ok(await exists(`${folder}/mine`));
  });
});

for (const folder of [".calavera/.staging", ".calavera/.transactions", ".agents/skills/calavera"]) {
  test(`a file saved in ${folder}/ while the cleanup deletes the cache is not lost`, async (t) => {
    await inProject({}, async () => {
      if (folder.startsWith(".agents")) await applyManaged(recipeWith([BASE]));
      else await put(`${folder}/old/file.txt`, "old\n");
      if (await exists(STATE)) {
        const state = JSON.parse(await readFile(STATE, "utf8"));
        await writeFile(STATE, json({ ...state, managed: false }));
      }
      const { recipe } = await dryRun(SKILL);
      let done = false;
      mockFs(t, "rm", async (original, path, ...rest) => {
        await original(path, ...rest);
        if (!isPath(path, ".calavera/cache")) return;
        done = true;
        await writeFile(`${folder}/mine.txt`, "mine\n");
      });
      const result = await apply(recipe);
      assert.ok(done);
      assert.deepEqual(withOutcome(result, "failed"), [folder]);
      assert.equal(await readFile(`${folder}/mine.txt`, "utf8"), "mine\n");
      assert.ok(withOutcome(result, "kept").includes(STATE));
    });
  });
}

test("an approved empty folder that a person fills during the removal is left to them, and the cleanup is finished", async (t) => {
  await inProject({}, async () => {
    const folder = `.calavera/packages/${GOAL}`;
    await mkdir(folder, { recursive: true });
    mockFs(t, "rm", async (original, path, ...rest) => {
      await original(path, ...rest);
      if (isPath(path, ".calavera/cache")) await writeFile(`${folder}/mine.txt`, "mine\n");
    });
    const result = await apply(SKILL);
    assert.equal(await readFile(`${folder}/mine.txt`, "utf8"), "mine\n");
    assert.equal(await exists(STATE), false);
    assert.deepEqual([...withOutcome(result, "kept"), ...withOutcome(result, "failed")], []);
    assert.equal(withOutcome(result, "removed").includes(folder), false);
    assert.ok(result.footprintNotes?.some(({ path }) => path === folder));
  });
});

test("a managed state that arrives right before the run writes its mode stops the run and stays", async (t) => {
  const { isTTY } = process.stdin;
  t.after(() => {
    process.stdin.isTTY = isTTY;
  });
  process.stdin.isTTY = true;
  await inProject({ "CALAVERA.md": guidance.file }, async () => {
    // Once the person has answered, the next folder the run makes is the one for the state.
    let answered = false;
    mockFs(t, "mkdir", async (original, path, ...rest) => {
      const made = await original(path, ...rest);
      if (answered && isPath(path, ".calavera")) {
        answered = false;
        await writeFile(STATE, MANAGED_STATE);
      }
      return made;
    });
    const run = apply(PLAIN, {
      json: false,
      assumeYes: false,
      confirmOverwrites: async () => {
        answered = true;
        return true;
      },
    });
    await assert.rejects(run, /stopped before writing.*Calavera manages .* now/s);
    assert.equal(await readFile(STATE, "utf8"), MANAGED_STATE);
    assert.equal(await exists(CONFIG), false);
  });
});

test("a file saved in a package folder while the cleanup deletes the cache is not lost", async (t) => {
  await inProject({}, async () => {
    const folder = `.calavera/packages/${GOAL}/0.1.0`;
    mockFs(t, "rm", async (original, path, ...rest) => {
      await original(path, ...rest);
      if (isPath(path, ".calavera/cache")) await writeFile(`${folder}/mine.txt`, "mine\n");
    });
    const result = await apply(SKILL);
    assert.deepEqual(withOutcome(result, "failed"), [folder]);
    assert.equal(await readFile(`${folder}/mine.txt`, "utf8"), "mine\n");
    assert.deepEqual(withOutcome(result, "kept"), [LOCK, STATE]);
  });
});
