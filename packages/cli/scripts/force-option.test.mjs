// ADR-0031 (#1600): `--force`, and `force` in MCP, replaces the managed files, AI artifact outputs,
// and package.json scripts that apply otherwise stops on or keeps, and only the ones the person
// approved: from the plan of a dry run with `--force`, an answer in a terminal, or `--yes`.
// The scripts' own rules are in package-script-ownership.test.mjs.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  lstat,
  mkdir,
  mkdtempDisposable,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { applySummaryLines } from "../src/apply-summary.js";
import { applyRecipeObject, initRecipe, parseArgs } from "../src/index.js";
import { callMcpTool, createMcpServer } from "../src/mcp.js";
import { overwriteLines, refuseOverwriteOutsideProject } from "../src/overwrites.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import {
  APPLY_PLAN_PATH,
  sha256Integrity,
  snapshotDirectory,
  startManaged,
} from "./project-snapshot.mjs";

const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const fakeTerminal = fileURLToPath(new URL("../fixtures/fake-terminal.mjs", import.meta.url));

const GOAL = "skill-project-goal";
const HOOK = "hook-block-dangerous-commands";
const GUARD = "skill-protected-branch-guard";
const SKILL = ".agents/skills/project-goal";
const HOOK_FILE = ".agents/hooks/claude-code/block-dangerous-commands.mjs";
const HOOK_FRAGMENT = ".agents/hooks/claude-code/block-dangerous-commands.settings-fragment.json";
const CONFIG = ".editorconfig";
const TRANSIENT = [".calavera/tmp/", APPLY_PLAN_PATH, ".calavera/tmp/.gitignore"];

const registry = () =>
  stubRegistry(
    new Map([
      [GOAL, "0.1.0"],
      [HOOK, "0.1.0"],
      [GUARD, "0.1.0"],
    ]),
  );

/** @param {string[]} [ai] @param {string[]} [integrations] */
const recipeWith = (ai = [], integrations = ["editorconfig", "knip"]) => ({
  ...buildRecipe("minimal", integrations, "npm"),
  ai: ai.map((id) => (id === GUARD ? { id, inputs: { protectedBranch: "main" } } : { id })),
});

/** @param {unknown} value */
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * Runs `callback` in a new project that holds `files`, inside a folder of its own, so a test can
 * put something beside the project. A `package.json` of null leaves the file out.
 *
 * @param {Record<string, string | null>} files
 * @param {(root: string) => Promise<void>} callback
 */
async function inProject(files, callback) {
  await using outer = await mkdtempDisposable(join(tmpdir(), "calavera-force-"));
  const root = join(await realpath(outer.path), "project");
  await mkdir(root);
  const originalDirectory = process.cwd();
  process.chdir(root);
  try {
    const all = { "package.json": json({ name: "force", scripts: {} }), ...files };
    for (const [path, contents] of Object.entries(all)) {
      if (contents !== null) await put(path, contents);
    }
    await callback(root);
  } finally {
    process.chdir(originalDirectory);
  }
}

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

/** @param {unknown} recipe @param {Record<string, unknown>} [input] */
const dryRun = (recipe, input = { force: true }) =>
  callMcpTool("dry_run_apply", { recipe, ...input }, registry());

/** @param {unknown} recipe @param {Record<string, unknown>} [input] */
const apply = (recipe, input = { force: true }) =>
  callMcpTool("apply_recipe", { recipe, noInstall: true, ...input }, registry());

/**
 * Runs apply as `apply --yes` does, or with `options` in place of that.
 *
 * @param {any} recipe @param {Record<string, unknown>} [options]
 */
const applyCli = (recipe, options = {}) =>
  applyRecipeObject(
    recipe,
    { json: true, noInstall: true, assumeYes: true, force: true, applyPlan: true, ...options },
    registry(),
  );

/** Asserts `run` stops with a message that matches every pattern, and writes nothing.
 * @param {() => Promise<unknown>} run @param {RegExp[]} patterns */
async function assertStops(run, patterns) {
  const before = await snapshotDirectory();
  await assert.rejects(run, (/** @type {Error} */ error) => {
    for (const pattern of patterns) assert.match(error.message, pattern);
    return true;
  });
  assert.deepEqual(await snapshotDirectory(), before, "the run wrote something before it stopped");
}

/** @param {any} result */
const items = (result) =>
  result.overwrites.map(({ kind, path, script, reason }) =>
    [kind, path, script, reason].filter(Boolean).join(" "),
  );

const plan = async () => JSON.parse(await readFile(APPLY_PLAN_PATH, "utf8"));

/** Runs the real CLI. @param {string[]} args @param {{ keys?: string }} [options] `keys` answers a prompt.
 * @returns {Promise<{ code: number | null, output: string }>} */
function cli(args, { keys } = {}) {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [
      ...(keys === undefined ? [] : ["--import", fakeTerminal]),
      cliPath,
      ...args,
    ]);
    let output = "";
    let asked = false;
    const read = (/** @type {Buffer} */ chunk) => {
      output += chunk;
      if (keys !== undefined && !asked && output.includes("Replace ")) {
        asked = true;
        child.stdin.end(keys);
      }
    };
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", fail);
    child.on("close", (code) => done({ code, output }));
    if (keys === undefined) child.stdin.end();
  });
}

test("the dry run with force lists every item with both versions, writes only the plan, and apply replaces and records them", async () => {
  const recipe = recipeWith([GOAL, HOOK]);
  await inProject(
    {
      "package.json": json({ name: "force", scripts: { knip: "own knip" } }),
      [CONFIG]: "mine\n",
      [`${SKILL}/SKILL.md`]: "my skill\n",
      [HOOK_FILE]: "// my hook\n",
    },
    async (root) => {
      await startManaged();
      const before = await snapshotDirectory();
      const preview = await dryRun(recipe);

      assert.deepEqual(items(preview.result), [
        `managed-file ${CONFIG} unrecorded`,
        `ai-artifact ${SKILL} unrecorded`,
        `ai-artifact ${HOOK_FILE} unrecorded`,
        "package-script package.json knip project-owned",
      ]);
      const [config, skill, , script] = preview.result.overwrites;
      assert.equal(config.contents[0].current, "mine\n");
      assert.match(config.contents[0].replacement, /^root = true\n/);
      assert.equal(skill.contents[0].path, `${SKILL}/SKILL.md`);
      assert.equal(skill.contents[0].current, "my skill\n");
      assert.match(skill.contents[0].replacement, /^---\nname: project-goal\n/);
      assert.deepEqual(script.contents, [
        { path: "package.json", current: "own knip", replacement: "knip" },
      ]);

      const after = await snapshotDirectory();
      for (const path of TRANSIENT) delete after[path];
      assert.deepEqual(after, before, "the dry run wrote something other than the plan");
      const written = await plan();
      assert.equal(written.schemaVersion, 3);
      assert.equal(written.force, true);
      assert.deepEqual(
        written.overwrites.map((/** @type {any} */ item) => Object.keys(item)),
        [
          ["kind", "path", "digest"],
          ["kind", "path", "digest"],
          ["kind", "path", "digest"],
          ["kind", "path", "script", "digest"],
        ],
      );
      assert.equal(written.overwrites[0].digest, sha256Integrity("mine\n"));
      assert.equal(written.overwrites[3].digest, sha256Integrity('"own knip"'));
      assert.doesNotMatch(JSON.stringify(written), /own knip|mine/);
      assert.match(preview.approvalBoundary, /every entry in overwrites/);

      const applied = await apply(recipe);

      assert.deepEqual(items(applied.result), items(preview.result));
      for (const item of applied.result.overwrites) {
        assert.equal("contents" in item || "digest" in item, false);
      }
      assert.equal(applied.result.consumedPlanPath, join(root, APPLY_PLAN_PATH));
      assert.match(await readFile(CONFIG, "utf8"), /^root = true\n/);
      assert.match(await readFile(`${SKILL}/SKILL.md`, "utf8"), /name: project-goal/);
      assert.doesNotMatch(await readFile(HOOK_FILE, "utf8"), /my hook/);
      assert.equal(JSON.parse(await readFile("package.json", "utf8")).scripts.knip, "knip");

      // Recorded as Calavera's: the next dry run without force accepts every item.
      const next = await dryRun(recipe, {});
      assert.deepEqual(next.result.overwrites, []);
      assert.deepEqual(next.result.keptScripts, []);
    },
  );
});

test("the summary shows both versions before the overwrite, and names each item in the past tense after it", async () => {
  const recipe = recipeWith();
  await inProject({ [CONFIG]: "mine \u001b[31m\n" }, async () => {
    const lines = applySummaryLines((await dryRun(recipe)).result, { noInstall: true }).map(
      ({ text }) => text,
    );
    assert.ok(lines.includes('      "mine \\u001b[31m"'), lines.join("\n"));
    assert.ok(lines.includes('      "root = true"'), lines.join("\n"));
    assert.equal(lines.join("\n").includes("\u001b"), false);
    assert.equal(lines.filter((line) => line.includes("will replace its current")).length, 1);

    const applied = applySummaryLines((await apply(recipe)).result, { noInstall: true }).map(
      ({ text }) => text,
    );
    assert.equal(
      applied.filter(
        (line) =>
          line ===
          `  ${CONFIG} was not recorded as Calavera-managed; apply replaced its contents with Calavera's.`,
      ).length,
      1,
      applied.join("\n"),
    );
    assert.equal(applied.join("\n").includes("mine"), false);
  });
});

test("the finding of each overwrite is a warning with the kind of its item, before and after the apply", async () => {
  const recipe = recipeWith([GOAL]);
  await inProject(
    {
      "package.json": json({ name: "force", scripts: { knip: "own knip" } }),
      [CONFIG]: "mine\n",
      [`${SKILL}/SKILL.md`]: "my skill\n",
    },
    async () => {
      /** @param {any} result */
      const findings = (result) =>
        result.projectInspection.findings
          .filter(({ kind }) => kind.endsWith("-overwrite"))
          .map(({ severity, kind, path }) => `${severity} ${kind} ${path}`)
          .sort();
      const expected = [
        `warning ai-artifact-overwrite ${SKILL}`,
        `warning managed-file-overwrite ${CONFIG}`,
        "warning package-script-overwrite package.json",
      ];
      assert.deepEqual(findings((await dryRun(recipe)).result), expected);
      assert.deepEqual(findings((await apply(recipe)).result), expected);
    },
  );
});

test("inspect_project with force reports managed files and scripts as warnings, and never AI artifacts", async () => {
  await inProject(
    {
      "package.json": json({ name: "force", scripts: { knip: "own knip" } }),
      [CONFIG]: "mine\n",
      [`${SKILL}/SKILL.md`]: "my skill\n",
    },
    async () => {
      const recipe = recipeWith([GOAL]);
      const kinds = async (/** @type {Record<string, unknown>} */ input) =>
        (await callMcpTool("inspect_project", { recipe, ...input })).findings
          .filter(({ kind }) => /overwrite|managed-file-conflict|project-owned/.test(kind))
          .map(({ severity, kind }) => `${severity} ${kind}`)
          .sort();
      assert.deepEqual(await kinds({ force: true }), [
        "warning managed-file-overwrite",
        "warning package-script-overwrite",
      ]);
      assert.deepEqual(await kinds({}), [
        "error managed-file-conflict",
        "warning project-owned-package-script",
      ]);
    },
  );
});

for (const [name, edit] of /** @type {const} */ ([
  ["unrecorded", async () => {}],
  [
    "edited",
    async () => {
      await startManaged();
      await rm(CONFIG);
      await rm(SKILL, { recursive: true });
      await apply(recipeWith([GOAL]), {});
      await writeFile(CONFIG, "edited\n");
    },
  ],
])) {
  test(`without force, the dry run and apply stop on an ${name} managed file with both ways out`, async () => {
    await inProject({ [CONFIG]: "mine\n", [`${SKILL}/SKILL.md`]: "my skill\n" }, async () => {
      await edit();
      const patterns = [
        /Refusing to overwrite existing managed file: \.editorconfig/,
        /move or rename it, or deselect the tool/,
        /dry_run_apply with force: true, which lists everything/,
      ];
      await assertStops(() => dryRun(recipeWith([GOAL]), {}), patterns);
      await assertStops(() => apply(recipeWith([GOAL]), {}), patterns);
    });
  });
}

test("without force, an unlocked artifact whose output exists stops with the same ways out", async () => {
  await inProject({ [`${SKILL}/SKILL.md`]: "my skill\n" }, async () => {
    for (const run of [dryRun, apply]) {
      await assertStops(
        () => run(recipeWith([GOAL]), {}),
        [
          /Refusing to overwrite existing AI artifact: \.agents\/skills\/project-goal/,
          /dry_run_apply with force: true/,
        ],
      );
    }
  });
});

test("a locked artifact whose output was edited is replaced with force, and refused without it", async () => {
  const recipe = recipeWith([GOAL, HOOK]);
  await inProject({}, async () => {
    await startManaged();
    await apply(recipe, {});
    await writeFile(`${SKILL}/SKILL.md`, "edited\n");
    await writeFile(HOOK_FRAGMENT, "{}\n");
    await assertStops(() => apply(recipe, {}), [/has|appears to have local edits/]);

    const preview = await dryRun(recipe);
    assert.deepEqual(items(preview.result), [
      `ai-artifact ${SKILL} edited`,
      `ai-artifact ${HOOK_FRAGMENT} edited`,
    ]);
    const applied = await apply(recipe);
    assert.deepEqual(items(applied.result), items(preview.result));
    assert.match(await readFile(`${SKILL}/SKILL.md`, "utf8"), /name: project-goal/);
    assert.notEqual(await readFile(HOOK_FRAGMENT, "utf8"), "{}\n");
  });
});

test("a skill folder lists each changed file, each deleted file, and each link, and not a file that stays the same", async () => {
  const recipe = recipeWith([GOAL]);
  await inProject({}, async () => {
    await apply(recipe, {});
    const same = await readFile(`${SKILL}/SKILL.md`, "utf8");
    await writeFile(`${SKILL}/notes.md`, "my notes\n");
    await writeFile(`${SKILL}/logo.bin`, Buffer.from([0xff, 0xfe, 0x00]));
    await symlink("../../../package.json", `${SKILL}/link`);
    await put(`${SKILL}/more/deep/own.md`, "");

    const [skill] = (await dryRun(recipe)).result.overwrites;

    assert.deepEqual(skill.contents, [
      {
        path: `${SKILL}/link`,
        current: "(symbolic link to ../../../package.json)",
        replacement: null,
      },
      {
        path: `${SKILL}/logo.bin`,
        current: `(not UTF-8 text: 3 bytes, ${sha256Integrity(Buffer.from([0xff, 0xfe, 0x00]))})`,
        replacement: null,
      },
      { path: `${SKILL}/more/deep/own.md`, current: "", replacement: null },
      { path: `${SKILL}/notes.md`, current: "my notes\n", replacement: null },
    ]);
    const manifest = await readFile("package.json", "utf8");
    await apply(recipe);
    for (const name of ["link", "logo.bin", "notes.md"]) {
      assert.equal(await exists(`${SKILL}/${name}`), false, name);
    }
    assert.equal(await readFile(`${SKILL}/SKILL.md`, "utf8"), same);
    assert.equal(await readFile("package.json", "utf8"), manifest, "the link's target is kept");
  });
});

// Decision 6: what the plan lists is what apply replaces, compared before the first write.
for (const [name, locked, change, patterns] of /** @type {const} */ ([
  [
    "a listed file was edited again",
    false,
    () => writeFile(CONFIG, "mine, later\n"),
    [/Changed or gone since then: \.editorconfig\./],
  ],
  [
    "a listed file is gone",
    false,
    () => rm(CONFIG),
    [/Changed or gone since then: \.editorconfig/],
  ],
  [
    "a listed file now holds Calavera's own text",
    false,
    async () => {
      const [{ contents }] = (await dryRunInMemory()).overwrites;
      await writeFile(CONFIG, String(contents?.[0]?.replacement));
    },
    [/Changed or gone since then: \.editorconfig/],
  ],
  [
    "another managed file appeared",
    false,
    () => writeFile("knip.json", "{}\n"),
    [/Not in that list: knip\.json\./],
  ],
  [
    "a file was added to a listed skill folder",
    false,
    () => writeFile(`${SKILL}/later.md`, "later\n"),
    [/Changed or gone since then: \.agents\/skills\/project-goal/],
  ],
  [
    "a file was added to a listed, locked skill folder",
    true,
    () => writeFile(`${SKILL}/later.md`, "later\n"),
    [/Changed or gone since then: \.agents\/skills\/project-goal/],
  ],
  [
    "a link was added to a listed skill folder",
    false,
    () => symlink("SKILL.md", `${SKILL}/later`),
    [/Changed or gone since then: \.agents\/skills\/project-goal/],
  ],
  [
    "a listed script has another value",
    false,
    () => writeFile("package.json", json({ name: "force", scripts: { knip: ["later"] } })),
    [/Changed or gone since then: package\.json script knip/],
  ],
  [
    "another script of the person's appeared",
    false,
    () =>
      writeFile(
        "package.json",
        json({ name: "force", scripts: { knip: "own knip", "lint:styles": "own lint" } }),
      ),
    [/Not in that list: package\.json script lint:styles/],
  ],
])) {
  test(`apply stops before it writes anything when ${name}`, async () => {
    const recipe = recipeWith([GOAL], ["editorconfig", "knip", "stylelint"]);
    await inProject({}, async () => {
      if (locked) {
        await startManaged();
        await apply(recipe, {});
      }
      await writeFile("package.json", json({ name: "force", scripts: { knip: "own knip" } }));
      await writeFile(CONFIG, "mine\n");
      await put(`${SKILL}/SKILL.md`, "my skill\n");
      await dryRun(recipe);
      await change();
      const stop = [
        ...patterns,
        /dry_run_apply with force: true again/,
        /^(?!.*artifacts install)/s,
      ];

      await assertStops(() => apply(recipe), stop);
      // --yes never gets past a plan that does not match.
      await assertStops(() => applyCli(recipe), patterns);
    });
  });
}

/** A dry run that leaves the plan on disk alone, as init's does. */
const dryRunInMemory = () => applyCli(recipeWith([GOAL]), { dryRun: true, applyPlan: false });

for (const planned of [true, false]) {
  for (const ai of [[], [GOAL]]) {
    test(`a plan with force: ${planned} stops an apply with force: ${!planned}, ${ai.length > 0 ? "with" : "without"} an artifact, and names both ways on`, async (t) => {
      const recipe = recipeWith(ai);
      if (!planned && ai.length === 0) {
        t.skip("a dry run without force and without an artifact writes no plan");
        return;
      }
      await inProject(planned ? { [CONFIG]: "mine\n" } : {}, async () => {
        await dryRun(recipe, { force: planned });
        await assertStops(
          () => apply(recipe, { force: !planned }),
          planned
            ? [
                /dry run with --force/,
                /apply_recipe with force: true/,
                /dry_run_apply without force/,
              ]
            : [/dry run without --force/, /dry_run_apply with force: true/, /apply_recipe without/],
        );
      });
    });
  }
}

test("a plan an earlier release wrote stops an apply with force and no artifact", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async () => {
    await dryRun(recipeWith());
    const { force: _force, overwrites: _overwrites, ...earlier } = await plan();
    await writeFile(APPLY_PLAN_PATH, json({ ...earlier, schemaVersion: 2 }));
    await assertStops(
      () => apply(recipeWith()),
      [/schemaVersion 2/, /dry_run_apply with force: true/, /delete/],
    );
  });
});

for (const [name, damage] of /** @type {const} */ ([
  ["no force", ({ force: _force, ...rest }) => rest],
  ["no overwrites", ({ overwrites: _overwrites, ...rest }) => rest],
  ["overwrites although force is false", (rest) => ({ ...rest, force: false })],
  ["an unknown kind", (rest) => ({ ...rest, overwrites: [{ ...rest.overwrites[0], kind: "x" }] })],
  [
    "an overwrite without a digest",
    (rest) => ({ ...rest, overwrites: [{ kind: "managed-file", path: CONFIG }] }),
  ],
])) {
  test(`a plan with ${name} stops apply as unusable`, async () => {
    await inProject({ [CONFIG]: "mine\n" }, async () => {
      await dryRun(recipeWith([GOAL]));
      await writeFile(APPLY_PLAN_PATH, json(damage(/** @type {any} */ (await plan()))));
      await assertStops(() => apply(recipeWith([GOAL])), [/apply-plan\.json/, /dry_run_apply/]);
    });
  });
}

test("a recipe changed after a dry run with force stops apply, with force in the dry run it names", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async () => {
    await dryRun(recipeWith());
    await assertStops(
      () => apply(recipeWith([], ["editorconfig"])),
      [/recipe/, /dry_run_apply with force: true/],
    );
  });
});

test("an item that changes after apply started to write is kept, and the error names what was written", async () => {
  const recipe = recipeWith([], ["editorconfig", "knip", "stylelint"]);
  await inProject({ [CONFIG]: "mine\n", "knip.json": "{}\n" }, async () => {
    const preview = await dryRun(recipe);
    const paths = preview.result.changes.map(({ path }) => path);
    const [first, second] = [CONFIG, "knip.json"].sort(
      (a, b) => paths.indexOf(a) - paths.indexOf(b),
    );
    // The write of the first file is followed by an edit of the second.
    const { default: fsPromises } = await import("node:fs/promises");
    const { syncBuiltinESMExports } = await import("node:module");
    const original = fsPromises.writeFile;
    fsPromises.writeFile = /** @type {any} */ (
      async (/** @type {any} */ path, /** @type {any[]} */ ...rest) => {
        await /** @type {any} */ (original)(path, ...rest);
        if (path === first) await original(second, "edited meanwhile\n");
      }
    );
    syncBuiltinESMExports();
    try {
      await assert.rejects(apply(recipe), (/** @type {Error} */ error) => {
        assert.match(error.message, new RegExp(`before replacing ${second.replace(".", "\\.")}`));
        assert.match(error.message, new RegExp(`Already written in this run: .*${first}`));
        assert.match(error.message, /Your version is kept/);
        return true;
      });
    } finally {
      fsPromises.writeFile = original;
      syncBuiltinESMExports();
    }
    assert.equal(await readFile(second, "utf8"), "edited meanwhile\n");
  });
});

// Decision 5: when a dry run writes the plan, and when it deletes an earlier one.
test("a dry run with force and nothing to replace writes no plan, deletes an earlier one, and says so", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async (root) => {
    await dryRun(recipeWith());
    await rm(CONFIG);
    const before = await snapshotDirectory();

    const preview = await dryRun(recipeWith());

    assert.equal(preview.result.planPath, undefined);
    assert.equal(preview.result.removedPlanPath, join(root, APPLY_PLAN_PATH));
    assert.match(preview.approvalBoundary, /deleted .*apply-plan\.json/);
    assert.doesNotMatch(preview.approvalBoundary, /No files were changed/);
    assert.match(
      applySummaryLines(preview.result, { noInstall: true })[0].text,
      /deleted \.calavera\/tmp\/apply-plan\.json/,
    );
    for (const path of TRANSIENT) delete before[path];
    const after = await snapshotDirectory();
    for (const path of TRANSIENT) delete after[path];
    assert.deepEqual(after, before);
    assert.equal(await exists(APPLY_PLAN_PATH), false);
  });
});

test("a dry run without force that stops deletes the plan of a dry run with force, and says so", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async () => {
    await dryRun(recipeWith());
    await assert.rejects(
      dryRun(recipeWith(), {}),
      /Refusing to overwrite .*Calavera also deleted \.calavera\/tmp\/apply-plan\.json, .*run dry_run_apply again/s,
    );
    assert.equal(await exists(APPLY_PLAN_PATH), false);
  });
});

test("a dry run with force that stops keeps the earlier plan, and so does one without force when that plan has none", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async () => {
    await dryRun(recipeWith());
    await mkdir("knip.json");
    await assertStops(() => dryRun(recipeWith()), [/knip\.json is a folder/]);
  });
  await inProject({}, async () => {
    await dryRun(recipeWith([GOAL]), {});
    await writeFile(CONFIG, "mine\n");
    await assertStops(() => dryRun(recipeWith([GOAL]), {}), [/Refusing to overwrite/]);
  });
});

// Decision 7: without a plan.
test("without a plan, apply_recipe with force replaces nothing and asks for dry_run_apply, although it never prompts", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async () => {
    for (const ai of [[], [GOAL]]) {
      await assertStops(
        () => apply(recipeWith(ai)),
        [/no dry run showed/, /\.editorconfig/, /dry_run_apply with force: true/],
      );
    }
  });
});

test("without a plan and with nothing to replace, force changes nothing about apply", async () => {
  await inProject({}, async () => {
    const applied = await apply(recipeWith());
    assert.deepEqual(applied.result.overwrites, []);
    assert.match(await readFile(CONFIG, "utf8"), /root = true/);
  });
});

/** @param {() => Promise<void>} callback */
async function inTerminal(callback) {
  const names = /** @type {const} */ (["isTTY", "setRawMode"]);
  const original = names.map((name) => Object.getOwnPropertyDescriptor(process.stdin, name));
  const originalCI = process.env.CI;
  delete process.env.CI;
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  Object.defineProperty(process.stdin, "setRawMode", {
    value: (/** @type {boolean} */ on) => {
      if (on) throw new Error("apply opened a prompt that this test does not answer");
    },
    configurable: true,
  });
  try {
    await callback();
  } finally {
    for (const [index, name] of names.entries()) {
      const descriptor = original[index];
      if (descriptor) Object.defineProperty(process.stdin, name, descriptor);
      else delete (/** @type {any} */ (process.stdin)[name]);
    }
    if (originalCI !== undefined) process.env.CI = originalCI;
    // A prompt that opened anyway still reads stdin, which would keep this file from ending.
    process.stdin.pause();
  }
}

test("in a terminal, apply --force asks once with the whole list, and yes replaces every item", async () => {
  await inProject({ [CONFIG]: "mine\n", [`${SKILL}/SKILL.md`]: "my skill\n" }, async () => {
    await inTerminal(async () => {
      /** @type {string[][]} */
      const asked = [];
      const result = await applyCli(recipeWith([GOAL]), {
        json: false,
        assumeYes: false,
        confirmOverwrites: async (/** @type {any[]} */ overwrites) => {
          asked.push(overwrites.map(({ path }) => path));
          assert.equal(overwrites[0].contents[0].current, "mine\n");
          return true;
        },
      });
      assert.deepEqual(asked, [[CONFIG, SKILL]]);
      assert.equal(result.overwrites.length, 2);
      assert.match(await readFile(CONFIG, "utf8"), /root = true/);
    });
  });
});

test("an item edited while the question waits is kept", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async () => {
    await inTerminal(async () => {
      await assert.rejects(
        applyCli(recipeWith(), {
          json: false,
          assumeYes: false,
          confirmOverwrites: async () => {
            await writeFile(CONFIG, "edited meanwhile\n");
            return true;
          },
        }),
        /Changed or gone since then: \.editorconfig/,
      );
      assert.equal(await readFile(CONFIG, "utf8"), "edited meanwhile\n");
    });
  });
});

// The question can wait for as long as the person takes, so an edit to a shared file that apply
// merges its own lines into is kept too, although the list does not name that file.
for (const [path, before, ai, integrations] of /** @type {const} */ ([
  [".gitignore", "dist\n", [], ["editorconfig", "varlock"]],
  [".gitignore", "dist\n", [GOAL], ["editorconfig"]],
  [".env.schema", null, [], ["editorconfig", "varlock"]],
  [".coderabbit.yaml", "reviews:\n  profile: chill\n", [GOAL], ["editorconfig"]],
  ["package.json", undefined, [], ["editorconfig", "knip"]],
])) {
  test(`an edit to ${path} while the question waits stops apply and is kept (${[...ai, ...integrations].join(", ")})`, async () => {
    await inProject({ [CONFIG]: "mine\n" }, async () => {
      if (typeof before === "string") await writeFile(path, before);
      await inTerminal(async () => {
        const edited =
          path === "package.json" ? json({ name: "edited" }) : `${before ?? ""}# edited\n`;
        await assert.rejects(
          applyCli(recipeWith([...ai], [...integrations]), {
            json: false,
            assumeYes: false,
            confirmOverwrites: async () => {
              await writeFile(path, edited);
              return true;
            },
          }),
          (/** @type {Error} */ error) => {
            assert.ok(error.message.includes(`before replacing ${path}`), error.message);
            assert.match(error.message, /Nothing was written/);
            return true;
          },
        );
        assert.equal(await readFile(path, "utf8"), edited);
        assert.equal(await readFile(CONFIG, "utf8"), "mine\n");
      });
    });
  });
}

/**
 * Runs `callback` while the first call of the `fs` function `name` that `isTrigger` accepts is
 * followed by `edit`. Returns whether there was one.
 *
 * @param {"readFile" | "rename" | "writeFile"} name
 * @param {(...args: string[]) => boolean} isTrigger
 * @param {(write: typeof writeFile) => Promise<void>} edit
 * @param {() => Promise<void>} callback
 */
async function editAfterCall(name, isTrigger, edit, callback) {
  const { default: fsPromises } = await import("node:fs/promises");
  const { syncBuiltinESMExports } = await import("node:module");
  const functions = /** @type {Record<string, any>} */ (/** @type {unknown} */ (fsPromises));
  const { [name]: original, writeFile: write } = functions;
  let edited = false;
  functions[name] = async (/** @type {any[]} */ ...args) => {
    const result = await original(...args);
    if (!edited && isTrigger(...args.map(String))) {
      edited = true;
      await edit(write);
    }
    return result;
  };
  syncBuiltinESMExports();
  try {
    await callback();
  } finally {
    functions[name] = original;
    syncBuiltinESMExports();
  }
  return edited;
}

/**
 * Runs `callback` while the first write to a path that `isTrigger` accepts is followed by `edit`.
 *
 * @param {(path: string) => boolean} isTrigger
 * @param {(write: typeof writeFile) => Promise<void>} edit
 * @param {() => Promise<void>} callback
 */
async function editAfterWrite(isTrigger, edit, callback) {
  assert.ok(await editAfterCall("writeFile", isTrigger, edit, callback), "the edit never happened");
}

test("an edit to package.json after apply started to write is kept", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async () => {
    await dryRun(recipeWith());
    const edited = json({ name: "edited" });
    await editAfterWrite(
      (path) => path === CONFIG,
      (write) => write("package.json", edited),
      async () => {
        await assert.rejects(apply(recipeWith()), /before replacing package\.json.*\.editorconfig/);
      },
    );
    assert.equal(await readFile("package.json", "utf8"), edited);
  });
});

for (const [path, before, ai, integrations] of /** @type {const} */ ([
  [".gitignore", "dist\n", [], ["editorconfig", "varlock"]],
  [".gitignore", "dist\n", [GOAL], ["editorconfig"]],
  [".env.schema", null, [], ["editorconfig", "varlock"]],
])) {
  test(`an edit to ${path} after apply started to write is kept (${[...ai, ...integrations].join(", ")})`, async () => {
    await inProject({ [CONFIG]: "mine\n", [path]: before }, async () => {
      const recipe = recipeWith([...ai], [...integrations]);
      await dryRun(recipe);
      await editAfterWrite(
        (written) => written === CONFIG,
        (write) => write(path, "edited meanwhile\n"),
        async () => {
          await assert.rejects(apply(recipe), (/** @type {Error} */ error) => {
            assert.ok(error.message.includes(`before replacing ${path}`), error.message);
            const written = error.message.split("Already written in this run: ")[1];
            assert.ok(written?.includes(CONFIG), error.message);
            assert.ok(!written.includes(path), `${path} was kept: ${error.message}`);
            return true;
          });
        },
      );
      assert.equal(await readFile(path, "utf8"), "edited meanwhile\n");
    });
  });
}

// ADR-0033, Decision 6 (#1602): apply does not repeat a line the person already has, which is no edit.
test("lines the person already has in .gitignore and a hook script never stop apply --force", async () => {
  const recipe = recipeWith([GOAL, GUARD]);
  await inProject({}, async () => {
    await startManaged();
    await dryRun(recipe);
    await apply(recipe);
    /** @type {Record<string, string>} */
    const bare = {};
    for (const path of [".gitignore", ".vite-hooks/pre-commit"]) {
      const lines = (await readFile(path, "utf8")).split("\n");
      bare[path] = lines.filter((line) => !line.includes("calavera:")).join("\n");
      assert.notEqual(bare[path], lines.join("\n"), `${path} had marker lines`);
      await writeFile(path, bare[path]);
    }
    await rm(".calavera", { recursive: true });
    await startManaged();
    await writeFile(CONFIG, "mine\n");

    const { result } = await dryRun(recipe);
    assert.deepEqual(
      result.overwrites.map((/** @type {{ path: string }} */ { path }) => path),
      [CONFIG],
    );
    await apply(recipe);

    assert.notEqual(await readFile(CONFIG, "utf8"), "mine\n");
    for (const [path, text] of Object.entries(bare)) {
      assert.equal(await readFile(path, "utf8"), text);
    }
  });
});

test("an edit to a locked hook's settings fragment while its script is written is kept, and the error names the script", async () => {
  const recipe = recipeWith([HOOK]);
  await inProject({}, async () => {
    await startManaged();
    await apply(recipe, {});
    await writeFile(HOOK_FILE, "// mine\n");
    await writeFile(HOOK_FRAGMENT, "{}\n");
    await dryRun(recipe);
    await editAfterWrite(
      (path) => path.endsWith(HOOK_FILE),
      (write) => write(HOOK_FRAGMENT, '{ "edited": true }\n'),
      async () => {
        await assert.rejects(apply(recipe), (/** @type {Error} */ error) => {
          assert.ok(error.message.includes(`before replacing ${HOOK_FRAGMENT}`), error.message);
          assert.match(
            error.message,
            /Already written in this run: .*block-dangerous-commands\.mjs/,
          );
          return true;
        });
      },
    );
    assert.equal(await readFile(HOOK_FRAGMENT, "utf8"), '{ "edited": true }\n');
  });
});

test("an edit to .coderabbit.yaml while a locked skill is written is kept, and the error names the skill", async () => {
  const recipe = recipeWith([GOAL, HOOK]);
  const edited = "reviews:\n  profile: assertive\n";
  await inProject({}, async () => {
    await startManaged();
    await apply(recipe, {});
    await writeFile(`${SKILL}/SKILL.md`, "my skill\n");
    await writeFile(HOOK_FILE, "// mine\n");
    await rm(".coderabbit.yaml");
    await dryRun(recipe);
    // The hook is written after the skill, and .coderabbit.yaml after both.
    await editAfterWrite(
      (path) => path.endsWith(HOOK_FILE),
      (write) => write(".coderabbit.yaml", edited),
      async () => {
        await assert.rejects(apply(recipe), (/** @type {Error} */ error) => {
          assert.match(error.message, /before replacing \.coderabbit\.yaml/);
          assert.match(
            error.message,
            /Already written in this run: .*\.agents\/skills\/project-goal/,
          );
          return true;
        });
      },
    );
    assert.equal(await readFile(".coderabbit.yaml", "utf8"), edited);
  });
});

test("wiring that starts to conflict while the question waits stops apply before the artifact install", async () => {
  await inProject({ [CONFIG]: "mine\n", ".claude/settings.json": "{}\n" }, async () => {
    await inTerminal(async () => {
      const broken = '{ "a": 1,, }\n';
      const before = await snapshotDirectory();
      await assert.rejects(
        applyCli(recipeWith([GUARD], ["editorconfig"]), {
          json: false,
          assumeYes: false,
          confirmOverwrites: async () => {
            await writeFile(".claude/settings.json", broken);
            return true;
          },
        }),
        /stopped before writing anything.*\.claude\/settings\.json/s,
      );
      assert.equal(await readFile(".claude/settings.json", "utf8"), broken);
      await writeFile(".claude/settings.json", "{}\n");
      assert.deepEqual(await snapshotDirectory(), before);
    });
  });
});

for (const [path, before, edited] of /** @type {const} */ ([
  [".claude/settings.json", "{}\n", '{ "model": "mine" }\n'],
  [".vite-hooks/pre-commit", "vp staged\n", "vp staged\nmine\n"],
])) {
  test(`an edit to ${path} after apply started to write is kept, and the error does not name it as written`, async () => {
    await inProject({ [CONFIG]: "mine\n", [path]: before }, async () => {
      const recipe = recipeWith([GUARD], ["editorconfig"]);
      await dryRun(recipe);
      await editAfterWrite(
        (written) => written === CONFIG,
        (write) => write(path, edited),
        async () => {
          await assert.rejects(apply(recipe), (/** @type {Error} */ error) => {
            assert.ok(error.message.includes(`before replacing ${path}`), error.message);
            const written = error.message.split("Already written in this run: ")[1];
            assert.ok(written?.includes(CONFIG) && !written.includes(path), error.message);
            return true;
          });
        },
      );
      assert.equal(await readFile(path, "utf8"), edited);
    });
  });
}

// Apply plans the wiring three times: before the question, after it, and after the install. A later
// read is the check right before the write.
for (const planned of [1, 2, 3]) {
  test(`an edit to .claude/settings.json right after apply reads it to plan the wiring is kept (read ${planned})`, async () => {
    const path = ".claude/settings.json";
    await inProject({ [CONFIG]: "mine\n", [path]: "{}\n" }, async () => {
      const recipe = recipeWith([GUARD], ["editorconfig"]);
      await dryRun(recipe);
      let reads = 0;
      const edited = await editAfterCall(
        "readFile",
        (read) => read.endsWith(path) && ++reads === planned,
        (write) => write(path, '{ "model": "mine" }\n'),
        async () => {
          if (planned < 3) await apply(recipe);
          else await assert.rejects(apply(recipe), /before replacing \.claude\/settings\.json/);
        },
      );
      assert.ok(edited, "the edit never happened");
      assert.match(await readFile(path, "utf8"), /"model": "mine"/);
    });
  });
}

test("an edit to .claude/settings.json while apply writes the wired hooks is kept, and the error names only the written hooks", async () => {
  const path = ".claude/settings.json";
  await inProject({ [CONFIG]: "mine\n", [path]: "{}\n" }, async () => {
    const recipe = recipeWith([GUARD], ["editorconfig"]);
    await dryRun(recipe);
    await editAfterWrite(
      (written) => written.includes(".vite-hooks/"),
      (write) => write(path, '{ "model": "mine" }\n'),
      async () => {
        await assert.rejects(apply(recipe), (/** @type {Error} */ error) => {
          assert.match(error.message, /before replacing \.claude\/settings\.json/);
          const written = error.message.split("Already written in this run: ")[1];
          assert.match(written, /\.vite-hooks\/pre-commit/);
          assert.ok(!written.includes(path), error.message);
          return true;
        });
      },
    );
    assert.equal(await readFile(path, "utf8"), '{ "model": "mine" }\n');
  });
});

test("a stop does not name a wiring file that apply left unchanged as written", async () => {
  await inProject({ ".claude/settings.json": "{}\n" }, async () => {
    await apply(recipeWith([GUARD], ["editorconfig"]), {});
    await writeFile(CONFIG, "mine\n");
    const recipe = recipeWith([GUARD], ["editorconfig", "knip"]);
    await dryRun(recipe);
    await editAfterWrite(
      (path) => path === CONFIG,
      (write) => write("package.json", json({ name: "edited" })),
      async () => {
        await assert.rejects(apply(recipe), (/** @type {Error} */ error) => {
          assert.match(error.message, /before replacing package\.json/);
          const written = error.message.split("Already written in this run: ")[1];
          assert.ok(written?.includes(CONFIG), error.message);
          assert.doesNotMatch(written, /\.claude\/settings\.json|\.vite-hooks/);
          return true;
        });
      },
    );
  });
});

test("wiring that starts to conflict while the install commits stops apply, and the error says the artifacts are installed", async () => {
  await inProject({ [CONFIG]: "mine\n", ".claude/settings.json": "{}\n" }, async () => {
    const recipe = recipeWith([GUARD], ["editorconfig"]);
    await dryRun(recipe);
    const edited = await editAfterCall(
      "rename",
      (_from, to) => to?.endsWith("artifacts.lock.json"),
      (write) => write(".claude/settings.json", '{ "a": 1,, }\n'),
      async () => {
        await assert.rejects(apply(recipe), (/** @type {Error} */ error) => {
          assert.match(error.message, /stopped after installing the artifacts/);
          assert.doesNotMatch(error.message, /before writing anything/);
          assert.match(error.message, /\.claude\/settings\.json/);
          return true;
        });
      },
    );
    assert.ok(edited, "the edit never happened");
    assert.equal(await exists(".agents/skills/protected-branch-guard/SKILL.md"), true);
    assert.equal(await readFile(CONFIG, "utf8"), "mine\n");
  });
});

test("an unlocked artifact behind a link that leads outside the project replaces the link and keeps what it leads to", async () => {
  await inProject({}, async (root) => {
    const outside = join(root, "..", "my-skill");
    await put(join(outside, "SKILL.md"), "outside\n");
    await mkdir(dirname(SKILL), { recursive: true });
    await symlink("../../../my-skill", SKILL);
    const [skill] = (await dryRun(recipeWith([GOAL]))).result.overwrites;
    assert.deepEqual(skill.contents, [
      { path: SKILL, current: "(symbolic link to ../../../my-skill)", replacement: null },
    ]);
    await apply(recipeWith([GOAL]));
    assert.equal((await lstat(SKILL)).isDirectory(), true);
    assert.equal(await readFile(join(outside, "SKILL.md"), "utf8"), "outside\n");
  });
});

test("a refused outside link names the folder that is the link, and not a real folder below it", async () => {
  await inProject({}, async (root) => {
    await put(join(root, "..", "elsewhere/real/file.txt"), "outside\n");
    await symlink("../elsewhere", "linked");
    await assert.rejects(
      refuseOverwriteOutsideProject("linked/real/file.txt"),
      /Replace linked with a real folder/,
    );
  });
});

test("the summary says when a version is empty, deleted, or lacks a last newline", () => {
  const lines = overwriteLines(
    /** @type {any} */ ([
      {
        kind: "ai-artifact",
        path: "skill",
        reason: "unrecorded",
        contents: [
          { path: "skill/a", current: "", replacement: null },
          { path: "skill/b", current: "one\ntwo", replacement: "one\n" },
        ],
      },
      {
        kind: "package-script",
        path: "package.json",
        script: "knip",
        reason: "project-owned",
        contents: [{ path: "package.json", current: "own", replacement: "knip" }],
      },
    ]),
    false,
  ).map(({ text }) => text.trim());
  assert.deepEqual(lines, [
    "skill is not recorded as Calavera-managed; apply will replace its current contents with Calavera's, so your version is lost unless you save a copy first.",
    "Your skill/a: empty",
    "Calavera's version: none, so it is deleted",
    "Your skill/b, without a newline at the end:",
    '"one"',
    '"two"',
    "Calavera's version:",
    '"one"',
    `package.json script knip is "own", not Calavera's "knip"; apply will replace it with Calavera's value, so your value is lost unless you save a copy first.`,
  ]);
});

test("an edit to a locked skill after the comparison is kept, and the error names the package copy apply restored", async () => {
  await inProject({}, async () => {
    await startManaged();
    await applyCli(recipeWith([GOAL]));
    await rm(".calavera/packages", { recursive: true });
    await writeFile(`${SKILL}/SKILL.md`, "my skill\n");
    await dryRun(recipeWith([GOAL]));
    // The restored package is copied into the project after the comparison, right before the skill.
    const { default: fsPromises } = await import("node:fs/promises");
    const { syncBuiltinESMExports } = await import("node:module");
    const original = fsPromises.rename;
    let edited = false;
    fsPromises.rename = async (from, to) => {
      await original(from, to);
      if (!edited && String(to).includes(".calavera/packages")) {
        edited = true;
        await writeFile(`${SKILL}/SKILL.md`, "edited meanwhile\n");
      }
    };
    syncBuiltinESMExports();
    try {
      await assert.rejects(
        apply(recipeWith([GOAL])),
        /before replacing \.agents\/skills\/project-goal.*Already written in this run: .*\.calavera\/packages\/skill-project-goal/,
      );
    } finally {
      fsPromises.rename = original;
      syncBuiltinESMExports();
    }
    assert.ok(edited, "the edit never happened");
    assert.equal(await readFile(`${SKILL}/SKILL.md`, "utf8"), "edited meanwhile\n");
  });
});

test("--force replaces no script in a package.json that links outside the project, and the dry run stops too", async () => {
  await inProject({}, async (root) => {
    const outside = join(root, "..", `${root.split("/").at(-1)}-outside.json`);
    const text = json({ name: "outside", scripts: { knip: "own knip" } });
    await writeFile(outside, text);
    try {
      await rm("package.json");
      await symlink(outside, "package.json");
      await assert.rejects(dryRun(recipeWith()), /package\.json.*outside the project/s);
      await assert.rejects(
        applyCli(recipeWith(), { assumeYes: true }),
        /package\.json.*outside the project/s,
      );
      assert.equal(await readFile(outside, "utf8"), text);
    } finally {
      await rm(outside, { force: true });
    }
  });
});

test("the apply command a stop names keeps --no-install", async () => {
  await inProject({ [CONFIG]: "mine\n", "calavera.config.json": json(recipeWith()) }, async () => {
    await startManaged();
    const stopped = await cli(["apply", "--force", "--no-install", "--json"]);
    assert.match(stopped.output, /apply -- --dry-run --force, review/);
    assert.match(stopped.output, /apply -- --force --no-install/);
  });
});

test("without force, a refused file stops apply before it creates package.json", async () => {
  await inProject({ "package.json": null, [CONFIG]: "mine\n" }, async () => {
    await assertStops(() => apply(recipeWith(), {}), [/Refusing to overwrite .*\.editorconfig/]);
    await assertStops(() => applyCli(recipeWith(), { force: false }), [/Refusing to overwrite/]);
  });
});

test("answering no writes nothing and leaves no staging folder, with an unlocked artifact and without package.json", async () => {
  for (const manifest of [undefined, null]) {
    const files = manifest === null ? { "package.json": null } : {};
    await inProject({ ...files, [`${SKILL}/SKILL.md`]: "my skill\n" }, async () => {
      await inTerminal(() =>
        assertStops(
          () =>
            applyCli(recipeWith([GOAL]), {
              json: false,
              assumeYes: false,
              confirmOverwrites: async () => false,
            }),
          [/^You chose not to replace your versions.*Nothing was changed\.$/],
        ),
      );
    });
  }
});

test("the CLI's question defaults to no, which exits with code 0 and changes nothing, and y replaces the file", async () => {
  await inProject({ [CONFIG]: "mine\n", "calavera.config.json": json(recipeWith()) }, async () => {
    const before = await snapshotDirectory();
    const args = ["apply", "--force", "--no-install"];

    const declined = await cli(args, { keys: "\r" });
    assert.equal(declined.code, 0, declined.output);
    assert.match(declined.output, /"mine"/);
    assert.match(declined.output, /"root = true"/);
    assert.match(declined.output, /Nothing was changed/);
    assert.deepEqual(await snapshotDirectory(), before);

    const cancelled = await cli(args, { keys: "\u0003" });
    assert.equal(cancelled.code, 0, cancelled.output);
    assert.match(cancelled.output, /Nothing was changed/);
    assert.deepEqual(await snapshotDirectory(), before);

    const accepted = await cli(args, { keys: "y" });
    assert.equal(accepted.code, 0, accepted.output);
    assert.match(await readFile(CONFIG, "utf8"), /root = true/);
  });
});

test("the CLI without a terminal stops and names each item, with --json as well, and --yes replaces and names it", async () => {
  await inProject({ [CONFIG]: "mine\n", "calavera.config.json": json(recipeWith()) }, async () => {
    await startManaged();
    for (const extra of [[], ["--json"]]) {
      const before = await snapshotDirectory();
      const stopped = await cli(["apply", "--force", "--no-install", ...extra]);
      assert.equal(stopped.code, 1, stopped.output);
      assert.match(stopped.output, /cannot ask whether to replace: \.editorconfig/);
      assert.match(stopped.output, /apply -- --dry-run --force/);
      assert.match(stopped.output, /--yes/);
      assert.deepEqual(await snapshotDirectory(), before);
    }
    const applied = await cli(["update", "--force", "--no-install", "--yes"]);
    assert.equal(applied.code, 0, applied.output);
    assert.match(applied.output, /\.editorconfig was not recorded .*apply replaced its contents/);
  });
});

test("the CLI's dry run with --force and then apply --force replace the item without a question", async () => {
  await inProject({ [CONFIG]: "mine\n", "calavera.config.json": json(recipeWith()) }, async () => {
    const preview = await cli(["apply", "--dry-run", "--force"]);
    assert.match(preview.output, /wrote only \.calavera\/tmp\/apply-plan\.json/);
    const applied = await cli(["apply", "--force", "--no-install"]);
    assert.equal(applied.code, 0, applied.output);
    assert.match(await readFile(CONFIG, "utf8"), /root = true/);
    assert.equal(await exists(APPLY_PLAN_PATH), false);
  });
});

test("a dry run with --tool keeps that flag, and --package-manager, in the commands a stop names", async () => {
  await inProject(
    { [CONFIG]: "mine\n", "calavera.config.json": json(recipeWith([], ["knip"])) },
    async () => {
      const flags = ["--tool", "editorconfig", "--package-manager", "npm"];
      for (const run of [["--dry-run"], ["--yes"]]) {
        const stopped = await cli(["apply", ...run, ...flags]);
        assert.match(
          stopped.output,
          /apply -- --dry-run --force --tool editorconfig --package-manager npm/,
        );
      }
      const preview = await cli(["apply", "--dry-run", "--force", ...flags]);
      assert.equal(preview.code, 0, preview.output);
      const applied = await cli(["apply", "--force", "--no-install", ...flags]);
      assert.equal(applied.code, 0, applied.output);
      assert.match(await readFile(CONFIG, "utf8"), /root = true/);
    },
  );
});

test("init --apply --force shows the list, replaces the items after its own approval, and neither writes nor reads a plan", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async () => {
    const init = [
      "init",
      "--profile",
      "minimal",
      "--integrations",
      "editorconfig",
      "--package-manager",
      "npm",
      "--apply",
      "--no-install",
      "--yes",
    ];
    const refused = await cli(init);
    assert.equal(refused.code, 1, refused.output);
    assert.match(refused.output, /apply -- --dry-run --force/);
    assert.equal(await readFile(CONFIG, "utf8"), "mine\n");
    await rm("calavera.config.json", { force: true });

    const applied = await cli([...init, "--force"]);
    assert.equal(applied.code, 0, applied.output);
    assert.match(applied.output, /"mine"/);
    assert.match(applied.output, /\.editorconfig was not recorded .*apply replaced its contents/);
    assert.match(await readFile(CONFIG, "utf8"), /root = true/);
    assert.equal(await exists(APPLY_PLAN_PATH), false);
  });
});

test("an item edited while init --apply asks whether to apply is kept", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async () => {
    await inTerminal(async () => {
      const options = /** @type {any} */ (
        parseArgs([
          "init",
          "--profile",
          "minimal",
          "--integrations",
          "editorconfig",
          "--package-manager",
          "npm",
          "--apply",
          "--no-install",
          "--force",
        ])
      );
      await assert.rejects(
        initRecipe({
          ...options,
          initPrompts: {
            groupMultiselect: async () => [],
            confirm: async () => {
              await writeFile(CONFIG, "edited meanwhile\n");
              return true;
            },
          },
        }),
        /Changed or gone since then: \.editorconfig/,
      );
      assert.equal(await readFile(CONFIG, "utf8"), "edited meanwhile\n");
    });
  });
});

test("an empty approved list approves nothing, although init passes --yes", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async () => {
    await assertStops(
      () => applyCli(recipeWith(), { applyPlan: false, approvedOverwrites: [] }),
      [/Not in that list: \.editorconfig/],
    );
  });
});

// A folder without package.json: the comparison comes before package.json is created.
for (const manifestChoice of [undefined, "create-here"]) {
  test(`a stop in a folder without package.json leaves none behind${manifestChoice ? ", with create-here" : ""}`, async () => {
    await inProject({ "package.json": null }, async (root) => {
      if (manifestChoice) {
        await writeFile(join(root, "package.json"), json({ name: "above" }));
        await mkdir("sub");
        process.chdir("sub");
      }
      await writeFile(CONFIG, "mine\n");
      await put(`${SKILL}/SKILL.md`, "my skill\n");
      const input = { force: true, ...(manifestChoice ? { manifestChoice } : {}) };
      await assertStops(() => apply(recipeWith([GOAL]), input), [/no dry run showed/]);
      await dryRun(recipeWith([GOAL]), input);
      await writeFile(CONFIG, "mine, later\n");
      await assertStops(() => apply(recipeWith([GOAL]), input), [/Changed or gone/]);
      assert.equal(await exists("package.json"), false);

      await dryRun(recipeWith([GOAL]), input);
      const applied = await apply(recipeWith([GOAL]), input);
      assert.equal(applied.result.overwrites.length, 2);
      assert.equal(await exists("package.json"), true);
    });
  });
}

test("apply-at-ancestor passes force on to the ancestor", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async (root) => {
    await mkdir("sub");
    process.chdir("sub");
    const input = { force: true, manifestChoice: "apply-at-ancestor" };
    const preview = await dryRun(recipeWith(), input);
    assert.deepEqual(items(preview.result), [`managed-file ${CONFIG} unrecorded`]);
    await apply(recipeWith(), input);
    assert.match(await readFile(join(root, CONFIG), "utf8"), /root = true/);
  });
});

// Decision 3: links and items of the wrong kind.
test("a link inside the project: a managed file is written through it, and an unlocked artifact replaces it", async () => {
  const recipe = recipeWith([GOAL, HOOK]);
  await inProject(
    { "mine/config": "mine\n", "mine/hook.mjs": "// mine\n", "mine/skill/SKILL.md": "mine\n" },
    async () => {
      await mkdir(dirname(HOOK_FILE), { recursive: true });
      await mkdir(dirname(SKILL), { recursive: true });
      await symlink("mine/config", CONFIG);
      await symlink("../../../mine/hook.mjs", HOOK_FILE);
      await symlink("../../mine/skill", SKILL);

      const { overwrites } = (await dryRun(recipe)).result;
      assert.deepEqual(
        Object.fromEntries(overwrites.map(({ path, link }) => [path, link?.replaced])),
        { [CONFIG]: false, [SKILL]: true, [HOOK_FILE]: true },
      );
      const messages = overwrites.map(({ path }) => path);
      assert.equal(messages.length, 3);
      await apply(recipe);

      assert.equal(await readlink(CONFIG), "mine/config");
      assert.match(await readFile("mine/config", "utf8"), /root = true/);
      assert.equal((await lstat(HOOK_FILE)).isSymbolicLink(), false);
      assert.equal(await readFile("mine/hook.mjs", "utf8"), "// mine\n");
      assert.equal((await lstat(SKILL)).isSymbolicLink(), false);
      assert.equal(await readFile("mine/skill/SKILL.md", "utf8"), "mine\n");
    },
  );
});

test("a locked hook behind a link is written through it, and a link pointed elsewhere after the dry run stops apply", async () => {
  const recipe = recipeWith([HOOK]);
  await inProject({ "mine/a.mjs": "// mine\n", "mine/b.mjs": "// mine\n" }, async () => {
    await startManaged();
    await apply(recipe, {});
    await rm(HOOK_FILE);
    await symlink("../../../mine/a.mjs", HOOK_FILE);
    const [hook] = (await dryRun(recipe)).result.overwrites;
    assert.deepEqual(hook.link, { target: "../../../mine/a.mjs", replaced: false });

    await rm(HOOK_FILE);
    await symlink("../../../mine/b.mjs", HOOK_FILE);
    await assertStops(() => apply(recipe), [/Changed or gone since then/]);

    await dryRun(recipe);
    await apply(recipe);
    assert.equal(await readlink(HOOK_FILE), "../../../mine/b.mjs");
    assert.doesNotMatch(await readFile("mine/b.mjs", "utf8"), /mine/);
    assert.equal(await readFile("mine/a.mjs", "utf8"), "// mine\n");
  });
});

test("a managed file behind a link, or below a linked folder, that leads outside the project stops the dry run and apply", async () => {
  for (const linkFolder of [false, true]) {
    await inProject({}, async (root) => {
      const outside = join(root, "../outside");
      await mkdir(outside);
      const recipe = linkFolder ? recipeWith([], ["html-validate"]) : recipeWith();
      await writeFile(join(outside, linkFolder ? "lint-html.mjs" : "config"), "outside\n");
      if (linkFolder) await symlink(outside, "scripts");
      else await symlink("../outside/config", CONFIG);
      const before = await snapshotDirectory(outside);
      for (const run of [() => dryRun(recipe), () => apply(recipe), () => applyCli(recipe)]) {
        await assertStops(run, [
          /outside the project/,
          linkFolder
            ? /Replace scripts with a real folder/
            : /Replace \.editorconfig with a real file/,
        ]);
      }
      assert.deepEqual(await snapshotDirectory(outside), before);
    });
  }
});

test("a locked artifact below a linked folder stops the dry run and apply with force", async () => {
  await inProject({}, async (root) => {
    await startManaged();
    const outside = join(root, "../outside");
    await mkdir(outside);
    await apply(recipeWith([HOOK]), {});
    await rm(dirname(HOOK_FILE), { recursive: true });
    await symlink(outside, dirname(HOOK_FILE));
    await writeFile(HOOK_FILE, "// outside\n");
    for (const run of [dryRun, apply]) {
      await assertStops(() => run(recipeWith([HOOK])), [/Replace \.agents\/hooks\/claude-code/]);
    }
    assert.equal(await readFile(HOOK_FILE, "utf8"), "// outside\n");
  });
});

test("a folder where a file belongs, and a file where a skill folder belongs, stop with the path and what to do", async () => {
  await inProject({}, async () => {
    await mkdir(CONFIG);
    for (const run of [dryRun, apply]) {
      await assertStops(
        () => run(recipeWith()),
        [/\.editorconfig is a folder/, /Move \.editorconfig away/],
      );
    }
    await assertStops(() => dryRun(recipeWith(), {}), [/Move \.editorconfig away/]);
  });
  await inProject({ [SKILL]: "a file\n" }, async () => {
    await assertStops(
      () => dryRun(recipeWith([GOAL])),
      [/project-goal is a file/, /Move \.agents\/skills\/project-goal away/],
    );
  });
});

test("the artifacts commands still refuse an output that is not Calavera's", async () => {
  await inProject({ [`${SKILL}/SKILL.md`]: "my skill\n" }, async () => {
    await startManaged();
    await writeFile("calavera.config.json", json(recipeWith([GOAL])));
    await assert.rejects(
      runArtifactCommand(
        { config: "calavera.config.json", dryRun: false, artifactAction: "install" },
        registry(),
      ),
      /Refusing to overwrite existing AI artifact/,
    );
    assert.equal(await readFile(`${SKILL}/SKILL.md`, "utf8"), "my skill\n");
  });
});

// Decisions 1 and 2: one option, and nothing accepts the old ones.
test("parseArgs takes --force for the commands that apply a recipe, and refuses it for every other command", () => {
  for (const args of [["apply"], ["update"], ["init", "--apply"]]) {
    assert.equal(parseArgs([...args, "--force"]).force, true, args.join(" "));
    assert.equal(parseArgs(args).force, false, args.join(" "));
  }
  for (const args of [
    ["init"],
    ["clean"],
    ["eject"],
    ["doctor"],
    ["--init"],
    ["artifacts", "update"],
  ]) {
    assert.throws(
      () => parseArgs([...args, "--force"]),
      /--force works only with apply, update, and init --apply/,
      args.join(" "),
    );
  }
});

test("the CLI refuses each removed option as unknown", async () => {
  await inProject({ "calavera.config.json": json(recipeWith()) }, async () => {
    for (const option of [
      "--reown-managed-file",
      "--reown-managed-files",
      "--reown-package-script",
      "--reown-package-scripts",
    ]) {
      const run = await cli(["apply", "--dry-run", option, "x"]);
      assert.equal(run.code, 1, option);
      assert.match(run.output, new RegExp(`Unknown option '${option}'`));
    }
  });
});

test("the running MCP server and callMcpTool refuse a removed input, and take force as an optional boolean", async () => {
  await inProject({ [CONFIG]: "mine\n" }, async () => {
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createMcpServer();
    const client = new Client({ name: "calavera-test-client", version: "1.0.0" });
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    try {
      const { tools } = await client.listTools();
      for (const name of ["inspect_project", "dry_run_apply", "apply_recipe"]) {
        const schema = tools.find((tool) => tool.name === name)?.inputSchema;
        const force = /** @type {any} */ (schema?.properties?.force);
        assert.equal(force.type, "boolean", name);
        assert.equal(schema?.required?.includes("force") ?? false, false, name);
        assert.match(force.description, /lost unless/);
        assert.match(force.description, /agreed to lose each item/);
        assert.match(force.description, /inspect_project does not report AI artifacts/);

        for (const [input, value] of [
          ["reownManagedFiles", [CONFIG]],
          ["reownPackageScripts", ["knip"]],
        ]) {
          const args = { recipe: recipeWith(), [String(input)]: value };
          const before = await snapshotDirectory();
          const answer = await client.callTool({ name, arguments: args });
          assert.equal(answer.isError, true, `${name} ${input}`);
          assert.match(JSON.stringify(answer.content), new RegExp(String(input)));
          await assert.rejects(callMcpTool(name, args), new RegExp(`no input named "${input}"`));
          assert.deepEqual(await snapshotDirectory(), before);
        }
        await assert.rejects(
          callMcpTool(name, { recipe: recipeWith(), force: "yes" }),
          /force must be a boolean/,
        );
      }
    } finally {
      await client.close();
      await server.close();
    }
  });
});

test("the digest of a skill folder covers the path and bytes of every file and the target of every link", async () => {
  const recipe = recipeWith([GOAL]);
  await inProject({ [`${SKILL}/SKILL.md`]: "mine\n" }, async () => {
    const digests = new Set();
    const record = async () => digests.add((await dryRun(recipe)).result.overwrites[0].digest);
    await record();
    await writeFile(`${SKILL}/a.md`, "one\n");
    await record();
    await rm(`${SKILL}/a.md`);
    await writeFile(`${SKILL}/b.md`, "one\n");
    await record();
    await writeFile(`${SKILL}/b.md`, "two\n");
    await record();
    await symlink("b.md", `${SKILL}/link`);
    await record();
    await rm(`${SKILL}/link`);
    await symlink("SKILL.md", `${SKILL}/link`);
    await record();
    await put(`${SKILL}/more/deep.md`, "one\n");
    await record();
    await writeFile(`${SKILL}/more/deep.md`, "two\n");
    await record();
    assert.equal(digests.size, 8);
    for (const digest of digests) assert.match(digest, /^sha256-[A-Za-z0-9+/]{43}=$/);
  });
});
