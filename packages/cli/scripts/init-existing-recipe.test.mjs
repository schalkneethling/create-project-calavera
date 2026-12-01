// #1247: init keeps a calavera.config.json that differs from the recipe it composed unless the
// person confirms the replacement in a terminal, because C8 preserves local edits. An identical
// file is left alone. A run that cannot ask, including --yes and --json, stops before it writes
// anything and names the remedy: move or remove the file, or pass --config with another path.
// The dry run never asks; it says that the real run would replace the file.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { chmod, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import test, { mock } from "node:test";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";

import { confirm } from "@clack/prompts";

import { initRecipe } from "../src/index.js";
import { initSummaryLines } from "../src/init-summary.js";
import { createTemporaryFixture, json, plainViteManifest } from "./vite-plus-fixtures.mjs";

// A regression that reaches a real terminal prompt leaves a listener on stdin, which would keep
// the test process alive until the CI job times out. Closing stdin lets the failure report at once.
test.after(() => process.stdin.destroy());

const cliPath = fileURLToPath(new URL("../bin/create-project-calavera.js", import.meta.url));

/**
 * The value a clack prompt resolves to when the person cancels it, taken from a real prompt that
 * an aborted signal cancels before it shows anything.
 */
const cancelled = await confirm({
  message: "cancelled",
  signal: AbortSignal.abort(),
  input: new PassThrough(),
  output: new PassThrough(),
});

/** A recipe the person edited by hand, which no run of init below composes. */
const editedRecipe = json({
  profile: "default",
  packageManager: "npm",
  integrations: ["editorconfig"],
  integrationOptions: { editorconfig: { note: "edited by hand" } },
});

const REPLACE_QUESTION =
  "calavera.config.json differs from the recipe init composed. Replace it and discard what it holds now?";

/**
 * Confirm prompts that answer from `answers` in order and record each message, so a test can tell
 * whether init asked. Any other prompt fails the test, because every run below answers the recipe
 * questions with flags.
 *
 * @param {unknown[]} answers
 */
function scriptedConfirm(answers) {
  /** @type {string[]} */
  const asked = [];
  /** @type {unknown[]} */
  const initialValues = [];
  const remaining = [...answers];
  const unexpected = async (/** @type {any} */ request) => {
    assert.fail(`init asked an unexpected question: ${request.message}`);
  };
  return {
    asked,
    initialValues,
    remaining,
    prompts: {
      select: unexpected,
      groupMultiselect: unexpected,
      confirm: async (/** @type {any} */ request) => {
        asked.push(request.message);
        initialValues.push(request.initialValue);
        assert.ok(remaining.length > 0, `init asked an unexpected question: ${request.message}`);
        return remaining.shift();
      },
    },
  };
}

/**
 * Runs `callback` in `directory` with standard input reported as a terminal or not and `CI` set or
 * unset, as init sees them (#1079), and restores all three afterwards.
 *
 * @template T
 * @param {string} directory
 * @param {{ terminal: boolean, ci?: string }} environment
 * @param {() => Promise<T>} callback
 * @returns {Promise<T>}
 */
async function inEnvironment(directory, { terminal, ci }, callback) {
  const originalDirectory = process.cwd();
  const originalIsTTY = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  const originalCI = process.env.CI;
  Object.defineProperty(process.stdin, "isTTY", { value: terminal, configurable: true });
  if (ci === undefined) {
    delete process.env.CI;
  } else {
    process.env.CI = ci;
  }
  process.chdir(directory);
  try {
    return await callback();
  } finally {
    process.chdir(originalDirectory);
    if (originalCI === undefined) {
      delete process.env.CI;
    } else {
      process.env.CI = originalCI;
    }
    if (originalIsTTY) {
      Object.defineProperty(process.stdin, "isTTY", originalIsTTY);
    } else {
      delete process.stdin.isTTY;
    }
  }
}

/** Options that answer every recipe question, so only the replacement question can be asked. */
const baseOptions = {
  command: "init",
  config: "calavera.config.json",
  json: false,
  noInstall: true,
  assumeYes: false,
  dryRun: false,
  apply: false,
  profile: "minimal",
  packageManager: "npm",
  integrations: ["editorconfig"],
  // An AI artifact answers that question too, because a run without a terminal would otherwise
  // stop there, before init reaches the recipe file.
  aiArtifacts: [{ id: "hook-block-dangerous-commands", target: "claude-code" }],
};

/** A modification time long before any run of the tests, so a rewrite shows as a newer one. */
const PAST = new Date("2020-01-01T00:00:00Z");

/**
 * A project whose calavera.config.json holds `recipe`, dated in the past.
 *
 * @param {string} label
 * @param {string} recipe
 */
async function projectWithRecipe(label, recipe) {
  const fixture = await createTemporaryFixture(label, {
    "package.json": json(plainViteManifest),
    "calavera.config.json": recipe,
  });
  await utimes(join(fixture.root, "calavera.config.json"), PAST, PAST);
  return fixture;
}

/**
 * The recipe file's text and whether init rewrote it since `projectWithRecipe` dated it.
 *
 * @param {string} root
 */
async function recipeFile(root) {
  const path = join(root, "calavera.config.json");
  return {
    text: await readFile(path, "utf8"),
    rewritten: (await stat(path)).mtimeMs !== PAST.getTime(),
  };
}

/**
 * The recipe text init writes for `baseOptions`, read from a run in a project without a recipe.
 */
async function composedRecipeText() {
  await using fixture = await createTemporaryFixture("init-existing-recipe-composed", {
    "package.json": json(plainViteManifest),
  });
  await inEnvironment(fixture.root, { terminal: false, ci: "1" }, () =>
    initRecipe({ ...baseOptions, assumeYes: true }),
  );
  return readFile(join(fixture.root, "calavera.config.json"), "utf8");
}

test("init leaves an identical recipe alone and asks nothing", async () => {
  const composed = await composedRecipeText();
  // A byte order mark (BOM) and Windows line endings, as Git for Windows checks a file out, do not
  // make a recipe differ.
  const copies = {
    "as composed": composed,
    "with CRLF line endings": composed.replaceAll("\n", "\r\n"),
    "with a BOM": `\uFEFF${composed}`,
  };
  for (const [copy, text] of Object.entries(copies)) {
    for (const assumeYes of [false, true]) {
      const label = `${copy}, assumeYes: ${assumeYes}`;
      await using fixture = await projectWithRecipe("init-existing-recipe-identical", text);
      const { asked, prompts } = scriptedConfirm([]);

      const result = await inEnvironment(fixture.root, { terminal: true }, () =>
        initRecipe({ ...baseOptions, assumeYes, initPrompts: prompts }),
      );

      assert.deepEqual(asked, [], label);
      assert.equal(result.existingRecipe, "identical", label);
      assert.deepEqual(await recipeFile(fixture.root), { text, rewritten: false }, label);
    }
  }
});

test("init writes a recipe where there is none and asks nothing", async () => {
  await using fixture = await createTemporaryFixture("init-existing-recipe-none", {
    "package.json": json(plainViteManifest),
  });
  const { asked, prompts } = scriptedConfirm([]);

  const result = await inEnvironment(fixture.root, { terminal: true }, () =>
    initRecipe({ ...baseOptions, initPrompts: prompts }),
  );

  assert.deepEqual(asked, []);
  assert.equal(result.existingRecipe, "none");
  assert.equal(
    await readFile(join(fixture.root, "calavera.config.json"), "utf8"),
    await composedRecipeText(),
  );
});

test("init replaces a differing recipe after the person confirms in a terminal", async () => {
  await using fixture = await projectWithRecipe("init-existing-recipe-confirm", editedRecipe);
  const { asked, initialValues, remaining, prompts } = scriptedConfirm([true]);

  const result = await inEnvironment(fixture.root, { terminal: true }, () =>
    initRecipe({ ...baseOptions, initPrompts: prompts }),
  );

  assert.deepEqual(remaining, []);
  assert.deepEqual(asked, [REPLACE_QUESTION]);
  // The prompt suggests keeping the file, so pressing Enter loses nothing.
  assert.deepEqual(initialValues, [false]);
  assert.equal(result.existingRecipe, "differs");
  assert.deepEqual(await recipeFile(fixture.root), {
    text: await composedRecipeText(),
    rewritten: true,
  });
});

test("init keeps a recipe the person edits while init waits for the confirmation", async () => {
  await using fixture = await projectWithRecipe(
    "init-existing-recipe-edited-while-asked",
    editedRecipe,
  );
  const recipePath = join(fixture.root, "calavera.config.json");
  // The person opens the file to see what differs, saves an edit, and then answers yes. The answer
  // approved replacing the text init compared, not the newer edit.
  const newerEdit = json({ ...JSON.parse(editedRecipe), packageManager: "pnpm" });
  const { asked, prompts } = scriptedConfirm([true]);
  const confirmAfterEditing = async (/** @type {any} */ request) => {
    await writeFile(recipePath, newerEdit);
    return prompts.confirm(request);
  };

  await assert.rejects(
    inEnvironment(fixture.root, { terminal: true }, () =>
      initRecipe({ ...baseOptions, initPrompts: { ...prompts, confirm: confirmAfterEditing } }),
    ),
    {
      message:
        "calavera.config.json changed while init waited for an answer. init wrote nothing. Run init again to compare the recipe as it is now.",
    },
  );
  assert.deepEqual(asked, [REPLACE_QUESTION]);
  assert.equal(await readFile(recipePath, "utf8"), newerEdit);
});

test("init keeps a differing recipe at the path --config names", async () => {
  await using fixture = await createTemporaryFixture("init-existing-recipe-config-path", {
    "package.json": json(plainViteManifest),
    "recipes/team.json": editedRecipe,
  });

  await assert.rejects(
    inEnvironment(fixture.root, { terminal: false }, () =>
      initRecipe({ ...baseOptions, config: "recipes/team.json" }),
    ),
    /Move or remove recipes\/team\.json, or pass --config with another path\./,
  );
  assert.equal(await readFile(join(fixture.root, "recipes/team.json"), "utf8"), editedRecipe);
});

test("init keeps a differing recipe and stops when the person declines or cancels", async () => {
  const exit = mock.method(process, "exit", (/** @type {number} */ code) => {
    throw Object.assign(new Error("process.exit"), { exitCode: code });
  });
  try {
    for (const [label, answer] of /** @type {const} */ ([
      ["declined", false],
      ["cancelled", cancelled],
    ])) {
      for (const apply of [false, true]) {
        await using fixture = await projectWithRecipe("init-existing-recipe-decline", editedRecipe);
        const { asked, prompts } = scriptedConfirm([answer]);
        /** @type {string[]} */
        const printed = [];
        const write = mock.method(process.stdout, "write", (/** @type {unknown} */ chunk) => {
          printed.push(String(chunk));
          return true;
        });

        try {
          await assert.rejects(
            inEnvironment(fixture.root, { terminal: true }, () =>
              initRecipe({ ...baseOptions, apply, initPrompts: prompts }),
            ),
            { message: "process.exit", exitCode: 0 },
            label,
          );
        } finally {
          write.mock.restore();
        }

        assert.match(
          stripVTControlCharacters(printed.join("")),
          /Kept calavera\.config\.json\. init wrote nothing\. To keep both recipes, run init again with --config and another path\./,
          label,
        );

        // With --apply, the apply question comes after the recipe write, so declining the
        // replacement is the only question asked, and nothing is applied.
        assert.deepEqual(asked, [REPLACE_QUESTION], label);
        assert.deepEqual(
          await recipeFile(fixture.root),
          { text: editedRecipe, rewritten: false },
          label,
        );
        assert.equal(
          await stat(join(fixture.root, ".editorconfig")).then(
            () => true,
            () => false,
          ),
          false,
          label,
        );
      }
    }
  } finally {
    exit.mock.restore();
  }
});

test("init that cannot ask keeps a differing recipe and stops with a remedy", async () => {
  const remedy = "Move or remove calavera.config.json, or pass --config with another path.";
  const cases = [
    {
      label: "no terminal",
      environment: { terminal: false },
      options: {},
      because: "stdin is not a terminal",
    },
    {
      label: "CI set",
      environment: { terminal: true, ci: "1" },
      options: {},
      because: "CI is set",
    },
    {
      label: "--yes",
      environment: { terminal: true },
      options: { assumeYes: true },
      because: "--yes does not approve replacing a recipe",
    },
    {
      label: "--yes --apply",
      environment: { terminal: true },
      options: { assumeYes: true, apply: true },
      because: "--yes does not approve replacing a recipe",
    },
    {
      label: "--json",
      environment: { terminal: true },
      options: { json: true },
      because: "--json was given, so the prompt would corrupt the JSON output",
    },
  ];
  for (const { label, environment, options, because } of cases) {
    await using fixture = await projectWithRecipe("init-existing-recipe-refuse", editedRecipe);
    const { asked, prompts } = scriptedConfirm([true]);

    await assert.rejects(
      inEnvironment(fixture.root, environment, () =>
        initRecipe({ ...baseOptions, ...options, initPrompts: prompts }),
      ),
      {
        message: `init refused: Calavera cannot ask "${REPLACE_QUESTION}" because ${because}. ${remedy}`,
      },
      label,
    );

    assert.deepEqual(asked, [], label);
    assert.deepEqual(
      await recipeFile(fixture.root),
      { text: editedRecipe, rewritten: false },
      label,
    );
    assert.equal(
      await stat(join(fixture.root, ".editorconfig")).then(
        () => true,
        () => false,
      ),
      false,
      label,
    );
  }
});

test("init --dry-run asks nothing, keeps a differing recipe, and says init would replace it", async () => {
  for (const options of [{}, { assumeYes: true }, { json: true }]) {
    await using fixture = await projectWithRecipe("init-existing-recipe-dry-run", editedRecipe);
    const { asked, prompts } = scriptedConfirm([]);

    const result = await inEnvironment(fixture.root, { terminal: false }, () =>
      initRecipe({ ...baseOptions, ...options, dryRun: true, initPrompts: prompts }),
    );

    const label = JSON.stringify(options);
    assert.deepEqual(asked, [], label);
    assert.equal(result.existingRecipe, "differs", label);
    assert.deepEqual(
      await recipeFile(fixture.root),
      { text: editedRecipe, rewritten: false },
      label,
    );
  }
});

test(
  "init reports a recipe it cannot read instead of treating it as absent",
  { skip: process.getuid?.() === 0 ? "the superuser can read any file" : false },
  async () => {
    // A recipe init cannot read could hold edits, so init stops before it compares or writes, and
    // the error names the path and keeps the cause.
    await using fixture = await projectWithRecipe("init-existing-recipe-unreadable", editedRecipe);
    const path = join(fixture.root, "calavera.config.json");
    await chmod(path, 0o200);
    try {
      const error = await inEnvironment(fixture.root, { terminal: true }, () =>
        initRecipe({ ...baseOptions, assumeYes: true }),
      ).then(
        () => assert.fail("init wrote over a recipe it could not read"),
        (/** @type {Error} */ caught) => caught,
      );

      assert.match(
        error.message,
        /^init could not read calavera\.config\.json to compare it with the recipe it composed: EACCES: .*\. Calavera stopped before writing anything\.$/,
      );
      assert.equal(/** @type {NodeJS.ErrnoException} */ (error.cause).code, "EACCES");
    } finally {
      await chmod(path, 0o644);
    }
    assert.deepEqual(await recipeFile(fixture.root), { text: editedRecipe, rewritten: false });
  },
);

test("init names the recipe once: written, left unchanged, or replaced", () => {
  const recipe = { profile: "minimal", packageManager: "npm", integrations: [] };
  const first = (/** @type {Record<string, unknown>} */ overrides) =>
    initSummaryLines(
      /** @type {import("../src/index.js").InitResult} */ ({
        command: "init",
        config: "calavera.config.json",
        recipe,
        ...overrides,
      }),
    )[0];

  assert.deepEqual(first({ dryRun: false, existingRecipe: "none" }), {
    level: "success",
    text: "Wrote calavera.config.json.",
  });
  assert.deepEqual(first({ dryRun: true, existingRecipe: "none" }), {
    level: "info",
    text: "Calavera recipe dry run complete. Would write calavera.config.json.",
  });
  assert.deepEqual(first({ dryRun: false, existingRecipe: "identical" }), {
    level: "info",
    text: "calavera.config.json already holds this recipe, so init left it unchanged.",
  });
  assert.deepEqual(first({ dryRun: true, existingRecipe: "identical" }), {
    level: "info",
    text: "Calavera recipe dry run complete. calavera.config.json already holds this recipe, so init would leave it unchanged.",
  });
  assert.deepEqual(first({ dryRun: false, existingRecipe: "differs" }), {
    level: "success",
    text: "Replaced calavera.config.json.",
  });
  assert.deepEqual(first({ dryRun: true, existingRecipe: "differs" }), {
    level: "warn",
    text: "Calavera recipe dry run complete. Would replace calavera.config.json, which differs from this recipe. init asks before it replaces the file, and a run that cannot ask, including --yes and --json, stops without writing.",
  });
});

/**
 * Runs the real CLI in `cwd` with standard input that is not a terminal.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<{ code: number | null, stdout: string, stderr: string }>}
 */
function runCli(cwd, args) {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      [cliPath, ...args],
      { cwd, env: { ...process.env, CI: "1" } },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (typeof error.code === "number" ? error.code : null) : 0,
          stdout,
          stderr,
        });
      },
    );
    child.stdin?.end();
  });
}

test("the CLI keeps a differing recipe under init --yes and init --json and exits 1 (#1247)", async () => {
  const cliArgs = ["init", "--profile", "minimal", "--package-manager", "npm"];
  for (const extra of [["--yes"], ["--yes", "--json"]]) {
    await using fixture = await projectWithRecipe("init-existing-recipe-cli", editedRecipe);

    const { code, stdout, stderr } = await runCli(fixture.root, [...cliArgs, ...extra]);

    assert.equal(code, 1, `${extra.join(" ")}\n${stdout}\n${stderr}`);
    const output = extra.includes("--json") ? JSON.parse(stdout).issues[0].message : stderr;
    assert.match(
      output,
      /Move or remove calavera\.config\.json, or pass --config with another path\./,
    );
    assert.deepEqual(await recipeFile(fixture.root), { text: editedRecipe, rewritten: false });
  }
});

test("the CLI writes a differing recipe to another path that --config names (#1247)", async () => {
  await using fixture = await projectWithRecipe("init-existing-recipe-other-path", editedRecipe);

  const { code, stdout, stderr } = await runCli(fixture.root, [
    "init",
    "--yes",
    "--profile",
    "minimal",
    "--package-manager",
    "npm",
    "--config",
    "calavera.minimal.json",
  ]);

  assert.equal(code, 0, `${stdout}\n${stderr}`);
  assert.deepEqual(await recipeFile(fixture.root), { text: editedRecipe, rewritten: false });
  assert.equal(
    JSON.parse(await readFile(join(fixture.root, "calavera.minimal.json"), "utf8")).profile,
    "minimal",
  );
});

test("the CLI's init --dry-run names a recipe it would replace once and exits 0 (#1247)", async () => {
  await using fixture = await projectWithRecipe("init-existing-recipe-cli-dry-run", editedRecipe);

  const { code, stdout, stderr } = await runCli(fixture.root, [
    "init",
    "--dry-run",
    "--yes",
    "--profile",
    "minimal",
    "--package-manager",
    "npm",
  ]);

  assert.equal(code, 0, `${stdout}\n${stderr}`);
  const output = stripVTControlCharacters(`${stdout}\n${stderr}`);
  assert.equal(output.split("calavera.config.json").length - 1, 1, output);
  assert.match(output, /Calavera recipe previewed\./);
  // The line is a warning, so it is printed on standard error.
  assert.match(
    stripVTControlCharacters(stderr),
    /Calavera recipe dry run complete\. Would replace calavera\.config\.json, which differs from this recipe\./,
  );
  assert.deepEqual(await recipeFile(fixture.root), { text: editedRecipe, rewritten: false });
});

test("the CLI says it left an identical recipe unchanged instead of claiming it wrote it (#1247)", async () => {
  await using fixture = await createTemporaryFixture("init-existing-recipe-cli-identical", {
    "package.json": json(plainViteManifest),
  });
  const cliArgs = ["init", "--yes", "--profile", "minimal", "--package-manager", "npm"];
  const first = await runCli(fixture.root, cliArgs);
  assert.equal(first.code, 0, `${first.stdout}\n${first.stderr}`);
  assert.match(stripVTControlCharacters(first.stdout), /Calavera recipe written\./);

  const { code, stdout, stderr } = await runCli(fixture.root, cliArgs);

  assert.equal(code, 0, `${stdout}\n${stderr}`);
  const output = stripVTControlCharacters(stdout);
  assert.match(output, /Calavera recipe unchanged\./);
  assert.match(
    output,
    /calavera\.config\.json already holds this recipe, so init left it unchanged\./,
  );
  assert.doesNotMatch(output, /Calavera recipe written\.|Wrote calavera\.config\.json\./);
});
