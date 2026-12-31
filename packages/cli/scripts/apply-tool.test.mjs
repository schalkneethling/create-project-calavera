// Issue #1566 (owner decision of 2026-12-17): `apply --tool <id>`, repeatable, adds the ids to the
// `integrations` of the project's recipe, then applies as usual. Only the added ids change in the
// recipe's text; an id it already selects changes nothing; an unknown id, or one the catalog
// refuses for this project, stops before anything is written with the message apply gives today.
// The dry run writes nothing more than it already may, shows the recipe change, and its apply plan
// (ADR-0024) covers the added ids, so an apply whose --tool list differs from the plan stops.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { applySummaryLines } from "../src/apply-summary.js";
import { integrationCatalog } from "../src/catalog.js";
import { applyRecipe } from "../src/index.js";
import { editJson } from "../src/utils/json-edit.js";
import {
  APPLY_PLAN_PATH,
  assertOnlyApplyPlanWritten,
  expectedApplyPlan,
  payloadOnlyCopyHash,
  snapshotDirectory,
  startManaged,
} from "./project-snapshot.mjs";
import {
  copyReleaseFixture,
  createTemporaryFixture,
  json,
  plainViteManifest,
  readStubInvocations,
  writeVitePlusStub,
} from "./vite-plus-fixtures.mjs";

const binPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const stubRegistryPreload = fileURLToPath(
  new URL("../fixtures/stub-registry/register.mjs", import.meta.url),
);

const GOAL = "skill-project-goal";
const INTEGRITY = `sha512-${"a".repeat(86)}==`;

// A recipe in the person's own layout: keys in their order, the array on one line, four-space
// indentation, no final newline. Apply keeps every byte of it apart from the added ids.
const recipeText = (/** @type {string} */ extra = "") =>
  `{\n    "version": 1,\n    "integrations": ["editorconfig"],\n    "profile": "minimal",\n    "packageManager": "npm",\n    "scripts": {}${extra}\n}`;

/**
 * Runs `callback` in a new project, with a package.json and the recipe `text`, outside any Git
 * repository. `cli(args)` runs the real CLI there, against a stand-in registry that holds GOAL,
 * with the settings `registry(root)` returns.
 *
 * @param {string} text
 * @param {(project: { root: string, outer: string, cli: (args: string[]) => Promise<{ code: number, stdout: string, stderr: string }> }) => Promise<void>} callback
 * @param {(root: string) => object} [registry]
 */
async function inProject(text, callback, registry = (/** @type {string} */ _root) => ({})) {
  const outer = await realpath(await mkdtemp(join(tmpdir(), "calavera-apply-tool-")));
  const root = join(outer, "project");
  const settingsPath = join(outer, "registry.json");
  try {
    await mkdir(root);
    await writeFile(
      join(root, "package.json"),
      `${JSON.stringify({ name: "fixture", scripts: {} }, null, 2)}\n`,
    );
    await writeFile(join(root, "calavera.config.json"), text);
    await writeFile(
      settingsPath,
      JSON.stringify({ releases: { [GOAL]: "0.1.0" }, integrity: INTEGRITY, ...registry(root) }),
    );
    const cli = (/** @type {string[]} */ args) =>
      runCli(root, ["--import", stubRegistryPreload, binPath, ...args], {
        CALAVERA_STUB_REGISTRY: settingsPath,
      });
    await callback({ root, outer, cli });
  } finally {
    await rm(outer, { recursive: true, force: true });
  }
}

/**
 * @param {string} cwd
 * @param {string[]} args Node.js arguments.
 * @param {Record<string, string>} [env]
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runCli(cwd, args, env = {}) {
  return new Promise((resolvePromise) => {
    execFile(
      process.execPath,
      args,
      { cwd, env: { ...process.env, ...env } },
      (error, stdout, stderr) => {
        resolvePromise({
          code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          stdout,
          stderr,
        });
      },
    );
  });
}

/** @param {string} root */
async function recipeOn(root) {
  return readFile(join(root, "calavera.config.json"), "utf8");
}

test("the dry run of apply --tool changes no file and shows the recipe change with every other planned write", async () => {
  await inProject(recipeText(), async ({ root, cli }) => {
    await startManaged(root);
    const before = await snapshotDirectory(root);

    const preview = await cli(["apply", "--tool", "html-validate", "--dry-run", "--yes"]);

    assert.equal(preview.code, 0, preview.stderr);
    assert.deepEqual(await snapshotDirectory(root), before);
    assert.ok(
      preview.stdout.includes("Would add integration html-validate to calavera.config.json"),
      preview.stdout,
    );
    assert.ok(preview.stdout.includes("Would write and own .htmlvalidate.json"), preview.stdout);

    const json = await cli(["apply", "--tool", "html-validate", "--dry-run", "--yes", "--json"]);
    const result = JSON.parse(json.stdout);
    assert.deepEqual(result.integrations, ["editorconfig", "html-validate"]);
    assert.deepEqual(
      result.changes.filter(({ path }) => path === "calavera.config.json"),
      [
        {
          type: "update",
          path: "calavera.config.json",
          action: "update",
          ownership: "project",
          addedIntegrations: ["html-validate"],
        },
      ],
    );
    assert.deepEqual(await snapshotDirectory(root), before);
  });
});

test("apply --tool adds the ids to the recipe, keeping the rest of its text as written, and applies them", async () => {
  await inProject(recipeText(), async ({ root, cli }) => {
    await startManaged(root);
    const label = integrationCatalog.find(({ id }) => id === "knip")?.label;
    assert.ok(label);

    // Ids are added in catalog order, whatever order the flags give them in, and a label names
    // its id, as init's --tool does.
    const applied = await cli([
      "apply",
      "--tool",
      "html-validate",
      "--tool",
      label,
      "--yes",
      "--no-install",
    ]);

    assert.equal(applied.code, 0, applied.stderr);
    assert.equal(
      await recipeOn(root),
      recipeText().replace('["editorconfig"]', '["editorconfig", "knip", "html-validate"]'),
    );
    assert.ok(
      applied.stdout.includes("Added integrations knip, html-validate to calavera.config.json"),
      applied.stdout,
    );
    const state = JSON.parse(await readFile(join(root, ".calavera/state.json"), "utf8"));
    assert.deepEqual(state.integrations, ["editorconfig", "knip", "html-validate"]);
    await readFile(join(root, ".htmlvalidate.json"));

    // The recipe now selects them, so a plain dry run plans no recipe change.
    const again = JSON.parse((await cli(["apply", "--dry-run", "--yes", "--json"])).stdout);
    assert.deepEqual(
      again.changes.filter(({ path }) => path === "calavera.config.json"),
      [],
    );
  });
});

test("an id the recipe already selects changes no file: apply --tool plans and writes what apply does", async () => {
  await inProject(recipeText(), async ({ root, cli }) => {
    await startManaged(root);
    const plain = JSON.parse((await cli(["apply", "--dry-run", "--yes", "--json"])).stdout);
    const withTool = JSON.parse(
      (
        await cli([
          "apply",
          "--tool",
          "editorconfig",
          "--tool",
          "editorconfig",
          "--dry-run",
          "--yes",
          "--json",
        ])
      ).stdout,
    );
    assert.deepEqual(withTool.changes, plain.changes);

    const applied = await cli(["apply", "--tool", "editorconfig", "--yes", "--no-install"]);
    assert.equal(applied.code, 0, applied.stderr);
    assert.equal(await recipeOn(root), recipeText());
    assert.doesNotMatch(applied.stdout, /calavera\.config\.json/);
  });
});

test("an unknown id stops before anything is written, with apply's own message", async () => {
  await inProject(recipeText(), async ({ root, cli }) => {
    const before = await snapshotDirectory(root);

    for (const args of [["--dry-run"], []]) {
      const stopped = await cli([
        "apply",
        "--tool",
        "html-validate",
        "--tool",
        "nope",
        "--yes",
        ...args,
      ]);
      assert.notEqual(stopped.code, 0);
      assert.match(stopped.stderr, /Unknown integrations: nope\./);
      assert.deepEqual(await snapshotDirectory(root), before);
    }
  });
});

test("an id the catalog refuses for this project stops before anything is written, as it does in the recipe", async () => {
  await inProject(recipeText(), async ({ root, cli }) => {
    const before = await snapshotDirectory(root);

    for (const args of [["--dry-run"], []]) {
      const stopped = await cli(["apply", "--tool", "stryker", "--yes", ...args]);
      assert.notEqual(stopped.code, 0);
      assert.match(stopped.stderr, /stryker needs a project that Vite\+ manages/);
      assert.deepEqual(await snapshotDirectory(root), before);
    }
  });
});

// #1659: fast-check needs no Vite+, so a managed project without it takes the id.
test("apply --tool fast-check in a project that Vite+ does not manage passes the dry run and apply", async () => {
  await inProject(recipeText(), async ({ root, cli }) => {
    await startManaged(root);

    const preview = await cli(["apply", "--tool", "fast-check", "--dry-run", "--yes"]);
    assert.equal(preview.code, 0, preview.stderr);
    assert.ok(preview.stdout.includes("npm install --save-dev fast-check"), preview.stdout);

    const applied = await cli(["apply", "--tool", "fast-check", "--yes", "--no-install"]);
    assert.equal(applied.code, 0, applied.stderr);
    assert.deepEqual(JSON.parse(await recipeOn(root)).integrations, ["editorconfig", "fast-check"]);
  });
});

test("apply --tool with a recipe from outside the project stops before anything is written", async () => {
  await inProject(recipeText(), async ({ root, outer, cli }) => {
    await startManaged(root);
    await rm(join(root, "calavera.config.json"));
    const outside = join(outer, "recipe.json");
    await writeFile(outside, recipeText());
    const before = await snapshotDirectory(root);

    const stopped = await cli(["apply", "--config", outside, "--tool", "knip", "--yes"]);

    assert.notEqual(stopped.code, 0);
    assert.match(stopped.stderr, /--tool adds the integration knip to the project's own recipe/);
    assert.ok(stopped.stderr.includes(`apply -- --config ${outside}`), stopped.stderr);
    assert.deepEqual(await snapshotDirectory(root), before);
    assert.equal(await readFile(outside, "utf8"), recipeText());
  });
});

test("the dry run's apply plan covers the added ids, and an apply whose --tool list differs stops", async () => {
  const text = recipeText(`,\n    "ai": [{ "id": "${GOAL}" }]`);
  await inProject(text, async ({ root, cli }) => {
    await startManaged(root);
    const before = await snapshotDirectory(root);

    const preview = await cli(["apply", "--tool", "knip", "--dry-run", "--yes", "--no-install"]);

    assert.equal(preview.code, 0, preview.stderr);
    await assertOnlyApplyPlanWritten(
      before,
      await snapshotDirectory(root),
      expectedApplyPlan({
        recipe: { ...JSON.parse(text), integrations: ["editorconfig", "knip"] },
        artifacts: [{ id: GOAL, version: "0.1.0", tag: "latest", integrity: INTEGRITY }],
        packageCopies: [{ id: GOAL, version: "0.1.0", hash: await payloadOnlyCopyHash(GOAL) }],
      }),
      root,
    );
    const plan = await readFile(join(root, APPLY_PLAN_PATH));
    const planned = await snapshotDirectory(root);

    // The stop names different --tool flags among its causes, and the dry run with this run's flags.
    for (const tools of [
      [],
      ["--tool", "html-validate"],
      ["--tool", "knip", "--tool", "html-validate"],
    ]) {
      const stopped = await cli(["apply", ...tools, "--yes", "--no-install"]);
      assert.notEqual(stopped.code, 0, tools.join(" "));
      assert.ok(
        stopped.stderr.includes(
          "Possible causes: the recipe was edited after the dry run; apply was given different --tool flags than the dry run, so run the dry run and apply with the same --tool flags;",
        ),
        stopped.stderr,
      );
      assert.ok(
        stopped.stderr.includes(
          `Run npm create project-calavera apply -- --dry-run${tools.length === 0 ? "" : ` ${tools.join(" ")}`} again`,
        ),
        stopped.stderr,
      );
      assert.deepEqual(await readFile(join(root, APPLY_PLAN_PATH)), plan);
      assert.deepEqual(await snapshotDirectory(root), planned);
    }

    const applied = await cli(["apply", "--tool", "knip", "--yes", "--no-install"]);

    assert.equal(applied.code, 0, applied.stderr);
    assert.equal(
      await recipeOn(root),
      text.replace('["editorconfig"]', '["editorconfig", "knip"]'),
    );
    await assert.rejects(readFile(join(root, APPLY_PLAN_PATH)), { code: "ENOENT" });
  });
});

test("vp create application that already uses Calavera: apply --tool adds Bombadil and fast-check and keeps every integration it had", async () => {
  await using fixture = await copyReleaseFixture("application");
  await startManaged(fixture.root);
  await using logs = await createTemporaryFixture("apply-tool-install", {});
  const logPath = join(logs.root, "vp.log");
  await writeVitePlusStub(fixture.root, { logPath });
  const text =
    '{\n  "version": 1,\n  "profile": "minimal",\n  "packageManager": "pnpm",\n  "integrations": [\n    "editorconfig",\n    "html-validate"\n  ],\n  "scripts": {}\n}\n';
  await writeFile(join(fixture.root, "calavera.config.json"), text);
  const cli = (/** @type {string[]} */ args) => runCli(fixture.root, [binPath, ...args]);

  const first = await cli(["apply", "--yes"]);
  assert.equal(first.code, 0, first.stderr);
  const installsBefore = (await readStubInvocations(logPath)).length;
  const before = await snapshotDirectory(fixture.root);

  const preview = await cli([
    "apply",
    "--tool",
    "fast-check",
    "--tool",
    "bombadil",
    "--dry-run",
    "--yes",
  ]);

  assert.equal(preview.code, 0, preview.stderr);
  assert.deepEqual(await snapshotDirectory(fixture.root), before);
  assert.ok(
    preview.stdout.includes("Would add integrations bombadil, fast-check to calavera.config.json"),
    preview.stdout,
  );
  assert.ok(preview.stdout.includes("Would write and own scripts/explore-ui.mjs"), preview.stdout);

  const applied = await cli(["apply", "--tool", "fast-check", "--tool", "bombadil", "--yes"]);

  assert.equal(applied.code, 0, applied.stderr);
  assert.equal(
    await readFile(join(fixture.root, "calavera.config.json"), "utf8"),
    text.replace('"html-validate"\n', '"html-validate",\n    "bombadil",\n    "fast-check"\n'),
  );
  const state = JSON.parse(await readFile(join(fixture.root, ".calavera/state.json"), "utf8"));
  assert.deepEqual(state.integrations, ["editorconfig", "html-validate", "bombadil", "fast-check"]);
  // The integrations the project had keep their files.
  await readFile(join(fixture.root, ".editorconfig"));
  await readFile(join(fixture.root, ".htmlvalidate.json"));
  await readFile(join(fixture.root, "scripts/explore-ui.mjs"));
  const installs = (await readStubInvocations(logPath)).slice(installsBefore);
  assert.ok(
    installs.some(
      ({ argv }) =>
        argv[0] === "add" && argv.includes("@antithesishq/bombadil") && argv.includes("fast-check"),
    ),
    JSON.stringify(installs),
  );
});

// The cases below call applyRecipe in this process, as the CLI does, so a mutation test that runs
// this file sees the code they cover. The tests above run the real CLI in a child process.

/**
 * @template T
 * @param {string} directory
 * @param {() => Promise<T>} callback
 * @returns {Promise<T>}
 */
async function inDirectory(directory, callback) {
  const originalDirectory = process.cwd();
  process.chdir(directory);
  try {
    return await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/**
 * The options the CLI parses from `command --tool <id>... --yes --no-install --json`.
 *
 * @param {string[]} integrations
 * @param {{ command?: string, config?: string, dryRun?: boolean }} [options]
 */
function cliOptions(
  integrations,
  { command = "apply", config = "calavera.config.json", dryRun = false } = {},
) {
  return {
    command,
    config,
    dryRun,
    json: true,
    noInstall: true,
    assumeYes: true,
    integrations,
  };
}

test("in process: apply --tool plans and writes the added ids, deduplicated, in catalog order", async () => {
  await inProject(recipeText(), async ({ root }) => {
    await startManaged(root);
    await inDirectory(root, async () => {
      const before = await snapshotDirectory(root);
      const preview = await applyRecipe(
        cliOptions(["html-validate", "knip", "editorconfig", "html-validate"], { dryRun: true }),
      );
      assert.deepEqual(await snapshotDirectory(root), before);
      assert.deepEqual(preview.integrations, ["editorconfig", "knip", "html-validate"]);
      assert.deepEqual(preview.recipe.integrations, ["editorconfig", "knip", "html-validate"]);
      const lines = applySummaryLines(preview).map(({ text }) => text);
      assert.ok(
        lines.some((text) =>
          text.endsWith("Would add integrations knip, html-validate to calavera.config.json"),
        ),
        lines.join("\n"),
      );

      const applied = await applyRecipe(cliOptions(["html-validate", "knip"]));
      assert.ok(
        applySummaryLines(applied).some(({ text }) =>
          text.endsWith("Added integrations knip, html-validate to calavera.config.json"),
        ),
      );
      assert.deepEqual(applied.changes, preview.changes);
      assert.equal(
        await recipeOn(root),
        recipeText().replace('["editorconfig"]', '["editorconfig", "knip", "html-validate"]'),
      );
    });
  });
});

test("in process: update ignores --tool, and apply without it plans no recipe change", async () => {
  await inProject(recipeText(), async ({ root }) => {
    await startManaged(root);
    await inDirectory(root, async () => {
      for (const options of [cliOptions(["knip"], { command: "update" }), cliOptions([])]) {
        const result = await applyRecipe(options);
        assert.deepEqual(result.integrations, ["editorconfig"]);
        assert.deepEqual(
          result.changes.filter(({ path }) => path === "calavera.config.json"),
          [],
        );
        assert.equal(await recipeOn(root), recipeText());
      }
    });
  });
});

test("in process: apply --tool with a recipe from outside the project names the two commands to run instead", async () => {
  await inProject(recipeText(), async ({ root, outer }) => {
    await startManaged(root);
    await rm(join(root, "calavera.config.json"));
    const outside = join(outer, "recipe.json");
    await writeFile(outside, recipeText());
    await inDirectory(root, async () => {
      await assert.rejects(applyRecipe(cliOptions(["knip"], { config: outside })), {
        message: `apply refused: --tool adds the integration knip to the project's own recipe, but ${outside}, given with --config, is outside the project, and apply copies it into the project byte for byte. Calavera stopped before writing anything. Copy and apply it first with npm create project-calavera apply -- --config ${outside}, then add the integration with npm create project-calavera apply -- --tool knip.`,
      });
    });
    await assert.rejects(readFile(join(root, "calavera.config.json")), { code: "ENOENT" });
  });
});

test("in process: a recipe that is a link to a file outside the project stops apply --tool before anything is written (#1208)", async () => {
  await inProject(recipeText(), async ({ root, outer }) => {
    const outside = join(outer, "recipe.json");
    await writeFile(outside, recipeText());
    await rm(join(root, "calavera.config.json"));
    await symlink(outside, join(root, "calavera.config.json"));
    const before = await snapshotDirectory(root);

    await inDirectory(root, async () => {
      for (const dryRun of [true, false]) {
        await assert.rejects(applyRecipe(cliOptions(["knip"], { dryRun })), {
          message: new RegExp(
            `^Calavera refused to write the recipe: .*calavera\\.config\\.json is a link to ${outside.replaceAll(".", "\\.")}, which is outside `,
          ),
        });
      }
    });
    assert.deepEqual(await snapshotDirectory(root), before);
    assert.equal(await readFile(outside, "utf8"), recipeText());
  });
});

test("in process: an id another selected integration already includes changes nothing", async () => {
  const text = recipeText().replace('["editorconfig"]', '["editorconfig", "stylelint-order"]');
  await inProject(text, async ({ root }) => {
    await inDirectory(root, async () => {
      const result = await applyRecipe(cliOptions(["stylelint"], { dryRun: true }));
      assert.deepEqual(result.recipe.integrations, ["editorconfig", "stylelint-order"]);
      assert.deepEqual(
        result.changes.filter(({ path }) => path === "calavera.config.json"),
        [],
      );
    });
    assert.equal(await recipeOn(root), text);
  });
});

test("in process: a value typed during apply --tool changes only its own member of the recipe's text", async () => {
  await using fixture = await copyReleaseFixture("library");
  const root = fixture.root;
  await startManaged(root);
  const text = recipeText().replace('"packageManager": "npm"', '"packageManager": "pnpm"');
  await writeFile(join(root, "calavera.config.json"), text);
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });

  let result;
  try {
    result = await inDirectory(root, () =>
      applyRecipe({
        ...cliOptions(["stryker"]),
        json: false,
        assumeYes: false,
        askForTestRunner: {
          testRunner: async () => "node:test",
          testFiles: async () => [],
        },
      }),
    );
  } finally {
    if (original) Object.defineProperty(process.stdin, "isTTY", original);
    else delete (/** @type {any} */ (process.stdin).isTTY);
  }

  assert.deepEqual(
    result.changes.filter(({ path }) => path === "calavera.config.json"),
    [
      {
        type: "update",
        path: "calavera.config.json",
        action: "update",
        ownership: "project",
        addedIntegrations: ["stryker"],
      },
    ],
  );
  const written = await readFile(join(root, "calavera.config.json"), "utf8");
  assert.equal(JSON.parse(written).integrationOptions?.stryker?.testRunner, "node:test");
  assert.equal(
    editJson(written, [{ path: ["integrationOptions"], value: undefined }]),
    text.replace('["editorconfig"]', '["editorconfig", "stryker"]'),
  );
});

test("in process: --tool under apply-at-ancestor stops before anything is written, and names both ways on", async () => {
  await using fixture = await createTemporaryFixture("apply-tool-ancestor", {
    "package.json": json(plainViteManifest),
    "sub/calavera.config.json": recipeText(),
  });
  await mkdir(join(fixture.root, ".git"));
  const before = await snapshotDirectory(fixture.root);

  await inDirectory(join(fixture.root, "sub"), async () => {
    for (const dryRun of [true, false]) {
      await assert.rejects(
        applyRecipe({ ...cliOptions(["knip"], { dryRun }), manifestChoice: "apply-at-ancestor" }),
        (error) => {
          assert.ok(error instanceof Error);
          assert.match(
            error.message,
            /^apply refused: --tool adds the integration knip to calavera\.config\.json, but apply-at-ancestor applies the recipe in .* and writes nothing in .*\. Calavera stopped before writing anything\./,
          );
          assert.ok(
            error.message.includes(
              "add knip to the recipe's integrations yourself, then run npm create project-calavera apply -- --manifest-choice apply-at-ancestor.",
            ),
            error.message,
          );
          assert.ok(
            error.message.includes(
              "run npm create project-calavera apply -- --tool knip --manifest-choice create-here.",
            ),
            error.message,
          );
          return true;
        },
      );
    }
  });
  assert.deepEqual(await snapshotDirectory(fixture.root), before);
});

test("in process: a call with integrations and no command adds them, as apply does", async () => {
  await inProject(recipeText(), async ({ root }) => {
    await inDirectory(root, async () => {
      const { command: _command, ...options } = cliOptions(["knip"], { dryRun: true });
      const result = await applyRecipe(options);
      assert.deepEqual(result.recipe.integrations, ["editorconfig", "knip"]);
    });
  });
});

test("an edit saved to the recipe while apply --tool installs artifacts is kept, and apply stops before writing the recipe (#1568)", async () => {
  const text = recipeText(`,\n    "ai": [{ "id": "${GOAL}" }]`);
  await inProject(
    text,
    async ({ root, cli }) => {
      const stopped = await cli(["apply", "--tool", "knip", "--yes", "--no-install"]);

      assert.notEqual(stopped.code, 0);
      assert.ok(
        stopped.stderr.includes(
          "Calavera stopped before writing calavera.config.json, because the file changed after apply read it, and apply does not write over an edit. Your edit is kept.",
        ),
        stopped.stderr,
      );
      assert.ok(
        stopped.stderr.includes(
          "run npm create project-calavera apply -- --dry-run --tool knip to see what is left",
        ),
        stopped.stderr,
      );
      assert.equal(await recipeOn(root), `${text}\n`);
    },
    (root) => ({ appendOnResolve: { path: join(root, "calavera.config.json"), text: "\n" } }),
  );
});

for (const [name, integrations, tools] of [
  ["apply", ["editorconfig", "stryker"], []],
  ["apply --tool", ["editorconfig"], ["stryker"]],
]) {
  test(`in process: an edit saved to the recipe while ${name} waits at a prompt is kept, and apply stops before writing the recipe (#1568)`, async () => {
    await using fixture = await copyReleaseFixture("library");
    await startManaged(fixture.root);
    const path = join(fixture.root, "calavera.config.json");
    const text = recipeText()
      .replace('"packageManager": "npm"', '"packageManager": "pnpm"')
      .replace('["editorconfig"]', JSON.stringify(integrations).replaceAll(",", ", "));
    await writeFile(path, text);
    const edited = text.replace('"scripts": {}', '"scripts": {"x": true}');
    const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });

    try {
      await inDirectory(fixture.root, () =>
        assert.rejects(
          applyRecipe({
            ...cliOptions(tools),
            json: false,
            assumeYes: false,
            askForTestRunner: {
              testRunner: async () => {
                await writeFile(path, edited);
                return "node:test";
              },
              testFiles: async () => [],
            },
          }),
          /^Error: Calavera stopped before writing calavera\.config\.json, because the file changed after apply read it/,
        ),
      );
    } finally {
      if (original) Object.defineProperty(process.stdin, "isTTY", original);
      else delete (/** @type {any} */ (process.stdin).isTTY);
    }
    assert.equal(await readFile(path, "utf8"), edited);
  });
}
