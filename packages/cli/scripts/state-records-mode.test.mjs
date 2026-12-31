// @ts-check
// Issue #1604, ADR-0035, Decision 1: every state that a command writes in a managed project records
// `managed: true`, and a bootstrap or a clean never makes a project managed. project-mode.test.mjs
// covers what the field means.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { agentBootstrap, applyRecipeObject } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import { textHash } from "../src/utils/hash.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { snapshotDirectory } from "./project-snapshot.mjs";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const STATE = ".calavera/state.json";
const RECIPE = "calavera.config.json";
const SKILL = "skill-project-goal";
const registry = () => stubRegistry(new Map([[SKILL, "0.1.0"]]));
const minimal = buildRecipe("minimal", [], "npm");
const withSkill = { ...minimal, ai: [{ id: SKILL }] };

/**
 * Runs `callback` in a new project that holds `files`, as the working directory.
 *
 * @param {Record<string, unknown>} files
 * @param {() => Promise<void>} callback
 */
async function inProject(files, callback) {
  const previous = process.cwd();
  await using project = await createTemporaryFixture("records-mode", {});
  process.chdir(project.root);
  try {
    await mkdir(".calavera");
    for (const [path, value] of Object.entries({ "package.json": { name: "p" }, ...files })) {
      await writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
    }
    await callback();
  } finally {
    process.chdir(previous);
  }
}

async function readState() {
  return JSON.parse(await readFile(STATE, "utf8"));
}

/** @param {object} recipe @param {object} [options] */
const apply = (recipe, options) =>
  applyRecipeObject(
    structuredClone(recipe),
    { json: true, noInstall: true, assumeYes: true, writeConfig: true, config: RECIPE, ...options },
    /** @type {any} */ (registry()),
  );

/** @param {object} options */
const artifacts = (options) =>
  runArtifactCommand(
    { config: RECIPE, dryRun: false, ...options },
    /** @type {any} */ (registry()),
  );

const bootstrap = () => agentBootstrap({ json: true, mcpHarness: "skip" });

function clean() {
  const cli = fileURLToPath(new URL("../src/index.js", import.meta.url));
  const { status, stdout, stderr } = spawnSync(process.execPath, [cli, "clean", "--yes"], {
    encoding: "utf8",
  });
  assert.equal(status, 0, stderr);
  return `${stdout}${stderr}`;
}

/** @type {[name: string, run: () => Promise<unknown>][]} */
const WRITERS = [
  ["apply", () => apply(minimal)],
  ["apply that installs an artifact", () => apply(withSkill)],
  ["artifacts install", () => artifacts({ artifactAction: "install" })],
  ["artifacts update --all", () => artifacts({ artifactAction: "update", artifactAll: true })],
  [
    "artifacts status --check-updates",
    () => artifacts({ artifactAction: "status", checkUpdates: true }),
  ],
  [
    "artifacts doctor --check-updates",
    () => artifacts({ artifactAction: "doctor", checkUpdates: true }),
  ],
  ["--init", bootstrap],
];

// `--managed --new` records only the mode, so everything in this state comes from this one run. The files are read
// from disk, because a record that differs from the file reads as an edit by the person.
test("the first apply in a new managed project records what it wrote", async () => {
  const guard = "skill-protected-branch-guard";
  const recipe = {
    ...buildRecipe("default", ["editorconfig", "knip", "stylelint"], "npm"),
    ai: [{ id: guard, inputs: { protectedBranch: "main" } }],
  };
  await inProject({ [STATE]: { version: 1, managed: true } }, async () => {
    const services = stubRegistry(new Map([[guard, "0.1.0"]]));
    await applyRecipeObject(
      recipe,
      { json: true, noInstall: true, assumeYes: true, config: RECIPE },
      /** @type {any} */ (services),
    );
    const state = await readState();

    const files = [".editorconfig", ".stylelintrc.json", "knip.json"];
    assert.deepEqual(state.files, files);
    assert.deepEqual(
      state.managedFiles,
      await Promise.all(
        files.map(async (path) => ({ path, hash: textHash(await readFile(path, "utf8")) })),
      ),
    );

    const script = "node .agents/skills/protected-branch-guard/scripts/guard.mjs";
    assert.deepEqual(state.aiWiring, [
      {
        artifact: guard,
        viteHooks: {
          "pre-commit": `${script} commit main`,
          "prepare-commit-msg": `${script} commit main`,
          "pre-push": `${script} pre-push main`,
        },
        claudeCode: JSON.parse(await readFile(".claude/settings.json", "utf8")).hooks,
      },
    ]);

    const [start, ...lines] = (await readFile(".gitignore", "utf8")).trimEnd().split("\n");
    assert.equal(start, "# calavera:artifact-cache:start");
    assert.equal(lines.pop(), "# calavera:artifact-cache:end");
    assert.deepEqual(state.gitignoreBlocks, [{ integration: "artifact-cache", lines }]);

    const { scripts } = JSON.parse(await readFile("package.json", "utf8"));
    assert.deepEqual(Object.keys(scripts), ["lint:styles", "lint:styles:fix", "knip", "quality"]);
    assert.deepEqual(
      state.packageScripts,
      Object.fromEntries(
        Object.entries(scripts).map(([name, value]) => [
          name,
          { owner: "calavera", calaveraValue: value },
        ]),
      ),
    );
  });
});

/** The state of a project that a release without the mode field applied. */
const EARLIER = { version: 1, profile: "minimal" };

for (const [name, run] of WRITERS) {
  test(`${name} records the mode in a project that an earlier release applied`, async () => {
    await inProject({ [RECIPE]: withSkill, [STATE]: EARLIER }, async () => {
      await run();
      const state = await readState();
      assert.equal(state.managed, true);
      assert.deepEqual(Object.keys(state).slice(0, 3), ["version", "managed", "profile"]);
    });
  });
}

// Without this block on disk, the install records it first, and the mode with it.
test("artifacts install records the mode in its own write too", async () => {
  await inProject({ [RECIPE]: withSkill, [STATE]: EARLIER }, async () => {
    await artifacts({ artifactAction: "install" });
    const { managed: _managed, ...earlier } = await readState();
    await writeFile(STATE, JSON.stringify(earlier));
    await rm(".calavera/packages", { recursive: true });
    assert.match(await readFile(".gitignore", "utf8"), /# calavera:artifact-cache:start/);

    await artifacts({ artifactAction: "install" });
    assert.equal((await readState()).managed, true);
  });
});

const offline = new Error("no registry");
/** A registry that stops each command when it resolves its first package. */
const failing = {
  ...registry(),
  resolve: async () => {
    throw offline;
  },
};

test("the cache block that artifacts install records before it resolves anything carries the mode", async () => {
  await inProject({ [RECIPE]: withSkill, [STATE]: EARLIER }, async () => {
    const options = { config: RECIPE, dryRun: false, artifactAction: "install" };
    await assert.rejects(runArtifactCommand(options, failing), offline);
    assert.equal((await readState()).managed, true);
  });
});

test("an apply that stops after it created package.json leaves a state with the mode", async () => {
  await inProject({ [RECIPE]: withSkill, [STATE]: EARLIER }, async () => {
    await rm("package.json");
    await assert.rejects(
      applyRecipeObject(
        structuredClone(withSkill),
        { json: true, noInstall: true, assumeYes: true, config: RECIPE },
        failing,
      ),
      /no registry/,
    );
    const state = await readState();
    assert.equal(state.managed, true);
    assert.equal(typeof state.createdPackageJSON.hash, "string");
  });
});

test("clean records the mode when an earlier release applied the project", async () => {
  await inProject(
    {
      [RECIPE]: minimal,
      [STATE]: { version: 1, profile: "minimal", managedFiles: [{ path: "gone.txt", hash: "a" }] },
    },
    async () => {
      clean();
      const state = await readState();
      assert.equal(state.managed, true);
      assert.deepEqual(state.managedFiles, []);
    },
  );
});

test("clean leaves the records and the tooling of an unfinished run that is not managed, and names eject", async () => {
  await inProject({ [RECIPE]: minimal }, async () => {
    // The recipe does not select these files, so a managed project would lose them.
    const managedFiles = [{ path: ".editorconfig", hash: textHash("root = true\n") }];
    await writeFile(".editorconfig", "root = true\n");
    await writeFile(STATE, JSON.stringify({ version: 1, managed: false, managedFiles }));
    const before = await snapshotDirectory();
    assert.match(clean(), /npm create project-calavera eject/);
    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("a bootstrap in a folder without a package.json records the mode of the workspace that lists it", async () => {
  const root = { "package.json": { workspaces: ["packages/*"] }, [STATE]: { managed: true } };
  await inProject(root, async () => {
    await mkdir("packages/new", { recursive: true });
    process.chdir("packages/new");
    await bootstrap();
    assert.equal((await readState()).managed, true);
  });
});

test("a bootstrap alone records no mode", async () => {
  await inProject({}, async () => {
    await bootstrap();
    const state = await readState();
    assert.equal(Object.hasOwn(state, "managed"), false);
    assert.equal(state.aiArtifacts.length, 1);
  });
});

test("a bootstrap keeps the mode of an unfinished run that is not managed", async () => {
  await inProject({ [STATE]: { version: 1, managed: false, profile: "minimal" } }, async () => {
    await bootstrap();
    assert.equal((await readState()).managed, false);
  });
});

test("a bootstrap in a managed workspace records that the member is managed", async () => {
  await inProject({ "package.json": { workspaces: ["packages/*"] } }, async () => {
    await mkdir("packages/ui/.calavera", { recursive: true });
    await writeFile("packages/ui/package.json", "{}");
    await writeFile(join("packages/ui", STATE), JSON.stringify({ managed: true }));
    await bootstrap();
    assert.equal((await readState()).managed, true);
  });
});

// Every command asks project-mode.js, so none decides the mode on its own. This reads the source as
// text, as apply-plan-callers.test.mjs does.
test("only project-mode.js reads the mode that the state records", async () => {
  const root = fileURLToPath(new URL("../src/", import.meta.url));
  /** @type {string[]} */
  const readers = [];
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    const text = await readFile(join(entry.parentPath, entry.name), "utf8");
    for (const [match] of text.matchAll(
      /\b\w*[sS]tate\w*\??\.managed\b|\{[^{}]*\bmanaged\b[^{}]*\} = \w*[sS]tate/g,
    )) {
      readers.push(`${entry.name}: ${match}`);
    }
  }
  assert.deepEqual([...new Set(readers)].sort(), [
    "project-mode.js: state.managed",
    "state.js: rawState.managed",
  ]);
});
