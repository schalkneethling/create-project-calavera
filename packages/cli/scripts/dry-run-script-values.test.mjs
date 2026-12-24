// Issue #623: the dry run is the approval boundary, so it shows the command
// each added, changed, or renamed package.json script will run, and for a
// changed or renamed script the command it runs now, in the human output,
// `--json`, and `dry_run_apply`. Apply reports the same script changes.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempDisposable, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { applyRecipeObject } from "../src/index.js";
import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));

// The recipe names npm; every run below passes pnpm explicitly, so the quality
// value shows that the dry run uses the package manager apply uses.
const recipe = buildRecipe("default", ["stylelint", "knip"], "npm");
const lintStyles = 'stylelint "**/*.{css,scss}" --allow-empty-input';
const lintStylesFix = 'stylelint "**/*.{css,scss}" --allow-empty-input --fix';
const quality = "pnpm lint:styles && pnpm knip";

// A user-defined command that names an environment variable. The dry run
// shows it as written and never expands the variable.
const secretName = "CALAVERA_TEST_623_SECRET";
const secretValue = "expanded-secret-value";
const userKnip = `echo $${secretName}`;
// The quality the first apply writes under npm, the recipe's package manager.
const npmQuality = "npm run lint:styles && npm run knip";

// ADR-0025, Decision 11: a changed script needs a value Calavera can show it wrote, so each
// project is first applied by this release under npm, which records every script as Calavera's.
// The fixture then edits knip, which is kept as the person's, and removes lint:styles:fix, which
// is written again. lint:styles stays the unchanged example, and quality, recorded and unchanged,
// changes to its pnpm value.
/** @param {Record<string, unknown>} scripts */
function editAfterApply(scripts) {
  scripts.knip = userKnip;
  delete scripts["lint:styles:fix"];
}

const expectedScriptChanges = [
  { script: "lint:styles:fix", value: lintStylesFix },
  { script: "quality", value: quality, previous: npmQuality },
];
const expectedKeptScripts = [{ script: "knip", value: userKnip, calaveraValue: "knip" }];

const applyOptions = { json: true, noInstall: true, assumeYes: true, packageManager: "pnpm" };

/**
 * Runs `callback` in a new temporary project that holds the recipe as calavera.config.json and that
 * this release applied under npm, after `edit` changed its scripts.
 *
 * @param {() => Promise<void>} callback
 * @param {(scripts: Record<string, unknown>) => void} [edit]
 */
async function inProject(callback, edit = editAfterApply) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-dry-run-scripts-"));
  const originalDirectory = process.cwd();
  process.chdir(project.path);

  try {
    await writeManifest({ scripts: {} });
    await writeFile("calavera.config.json", `${JSON.stringify(recipe, null, 2)}\n`);
    await applyRecipeObject(recipe, { json: true, noInstall: true, assumeYes: true });
    const manifest = JSON.parse(await readFile("package.json", "utf8"));
    edit(manifest.scripts);
    await writeManifest(manifest);
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @returns {Promise<unknown>} */
async function readManifest() {
  return JSON.parse(await readFile("package.json", "utf8"));
}

/** @param {unknown} manifest */
async function writeManifest(manifest) {
  await writeFile("package.json", `${JSON.stringify(manifest, null, 2)}\n`);
}

/** @param {{ path: string, type: string }[]} changes */
function packageJSONChange(changes) {
  return changes.find(({ path }) => path === "package.json");
}

/** @param {string[]} cliArgs */
async function runCli(cliArgs) {
  const { stdout } = await execFileAsync(process.execPath, [cliPath, ...cliArgs], {
    env: { ...process.env, [secretName]: secretValue },
  });
  return stdout;
}

// ADR-0025, Decision 11: the fixture is an apply of this release, edited; knip is kept.
test("the --json dry run lists added and changed scripts with their values", async () => {
  await inProject(async () => {
    const before = await readManifest();
    const result = JSON.parse(
      await runCli(["apply", "--dry-run", "--json", "--package-manager", "pnpm"]),
    );
    const change = packageJSONChange(result.changes);

    assert.equal(result.packageManager, "pnpm");
    assert.equal(change.type, "update");
    assert.deepEqual(result.scriptChanges, expectedScriptChanges);
    assert.deepEqual(result.keptScripts, expectedKeptScripts);
    // The scripts field lists the names whose value is, or becomes, Calavera's (ADR-0025).
    assert.deepEqual(change.scripts, ["lint:styles", "lint:styles:fix", "quality"]);
    assert.equal(JSON.stringify(result).includes(secretValue), false);
    assert.deepEqual(await readManifest(), before);
  });
});

// ADR-0025, Decision 11: as the --json dry run, over MCP.
test("dry_run_apply lists added and changed scripts with their values", async () => {
  await inProject(async () => {
    const before = await readManifest();
    const response = await callMcpTool("dry_run_apply", { recipe, packageManager: "pnpm" });
    assert.equal(packageJSONChange(response.result.changes).type, "update");
    assert.deepEqual(response.result.scriptChanges, expectedScriptChanges);
    assert.deepEqual(response.result.keptScripts, expectedKeptScripts);
    assert.deepEqual(await readManifest(), before);
  });
});

// ADR-0025, Decision 11: knip is named once, on the project-owned line, with its value unexpanded.
test("the human dry run shows each added and changed script, and names the unchanged ones", async () => {
  await inProject(async () => {
    const stdout = await runCli(["apply", "--dry-run", "--package-manager", "pnpm"]);
    // #617: the script lines sit under the Scripts heading, indented.
    const lines = stdout.split("\n").map((line) => line.trim());

    // lint:styles already holds Calavera's value after the fixture's apply.
    assert.ok(
      lines.includes(
        'Would add script lint:styles:fix: "stylelint \\"**/*.{css,scss}\\" --allow-empty-input --fix"',
      ),
    );
    assert.ok(lines.includes(`Would change script quality from "${npmQuality}" to "${quality}"`));
    assert.ok(
      lines.includes(
        `Inspection warning: package.json script knip is "${userKnip}", not Calavera's "knip", so Calavera keeps it as your own script. To replace it with Calavera's value, run: \`npm create project-calavera apply -- --dry-run --force --package-manager pnpm\`. It lists everything \`--force\` would replace, not only this script.`,
      ),
      stdout,
    );
    assert.ok(lines.includes("Scripts already set: lint:styles"));
    assert.doesNotMatch(stdout, /Would (add|change) script knip/);
    assert.doesNotMatch(stdout, /Would add scripts:/);
    assert.equal(stdout.includes(secretValue), false);
  });
});

// ADR-0025, Decision 11: knip keeps the person's value, and the second dry run names nothing.
test("apply reports the script changes its dry run showed, and a dry run after it lists none", async () => {
  await inProject(async () => {
    const dryRun = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true });
    const applied = await applyRecipeObject(recipe, applyOptions);
    const written = JSON.parse(await readFile("package.json", "utf8")).scripts;

    assert.deepEqual(dryRun.scriptChanges, expectedScriptChanges);
    assert.deepEqual(dryRun.keptScripts, expectedKeptScripts);
    assert.deepEqual(applied.scriptChanges, dryRun.scriptChanges);
    assert.deepEqual(applied.keptScripts, dryRun.keptScripts);
    for (const { script, value } of dryRun.scriptChanges) {
      assert.equal(written[script], value, `${script} was not written as the dry run showed`);
    }
    assert.equal(written.knip, userKnip);

    const secondDryRun = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true });

    assert.equal(packageJSONChange(secondDryRun.changes).type, "unchanged");
    assert.deepEqual(secondDryRun.scriptChanges, []);
    assert.deepEqual(secondDryRun.keptScripts, []);
  });
});

test("apply --json carries the script changes apply --dry-run --json showed", async () => {
  await inProject(async () => {
    const cliArgs = ["apply", "--json", "--no-install", "--package-manager", "pnpm"];
    const dryRun = JSON.parse(await runCli([...cliArgs, "--dry-run"]));
    const applied = JSON.parse(await runCli(cliArgs));

    assert.equal(applied.dryRun, false);
    assert.deepEqual(applied.scriptChanges, expectedScriptChanges);
    assert.deepEqual(applied.scriptChanges, dryRun.scriptChanges);
    // ADR-0025, Decision 11.
    assert.deepEqual(applied.keptScripts, expectedKeptScripts);
    assert.deepEqual(applied.keptScripts, dryRun.keptScripts);
  });
});

test("apply_recipe carries the script changes dry_run_apply showed", async () => {
  await inProject(async () => {
    const input = { recipe, packageManager: "pnpm" };
    const dryRun = await callMcpTool("dry_run_apply", input);
    const applied = await callMcpTool("apply_recipe", { ...input, noInstall: true });

    assert.deepEqual(applied.result.scriptChanges, expectedScriptChanges);
    assert.deepEqual(applied.result.scriptChanges, dryRun.result.scriptChanges);
    // ADR-0025, Decision 11.
    assert.deepEqual(applied.result.keptScripts, expectedKeptScripts);
    assert.deepEqual(applied.result.keptScripts, dryRun.result.keptScripts);
  });
});

test("a renamed script is one entry with its old name and value, and one human line", async () => {
  // A value an earlier release wrote for lint, which apply renames.
  const legacyLint = 'eslint . && stylelint "**/*.{css,scss}"';

  await inProject(async () => {
    await applyRecipeObject(recipe, applyOptions);
    const {
      "lint:styles": _lint,
      "lint:styles:fix": _lintFix,
      ...rest
    } = JSON.parse(await readFile("package.json", "utf8")).scripts;
    await writeManifest({
      scripts: { lint: legacyLint, "lint:fix": lintStylesFix, ...rest },
    });

    const dryRun = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true });

    assert.deepEqual(dryRun.scriptChanges, [
      { script: "lint:styles", value: lintStyles, renamedFrom: "lint", previous: legacyLint },
      {
        script: "lint:styles:fix",
        value: lintStylesFix,
        renamedFrom: "lint:fix",
        previous: lintStylesFix,
      },
    ]);
    // The rename data on the package.json change is unchanged.
    assert.deepEqual(packageJSONChange(dryRun.changes).renamedScripts, [
      { from: "lint", to: "lint:styles" },
      { from: "lint:fix", to: "lint:styles:fix" },
    ]);

    const stdout = await runCli(["apply", "--dry-run", "--package-manager", "pnpm"]);
    // #617: the script lines sit under the Scripts heading, indented.
    const lines = stdout.split("\n").map((line) => line.trim());

    assert.ok(
      lines.includes(
        'Would rename script lint to lint:styles: "stylelint \\"**/*.{css,scss}\\" --allow-empty-input"',
      ),
    );
    assert.ok(
      lines.includes(
        'Would rename script lint:fix to lint:styles:fix: "stylelint \\"**/*.{css,scss}\\" --allow-empty-input --fix"',
      ),
    );
    assert.equal(lines.filter((line) => line.startsWith("Would rename script")).length, 2);
    assert.doesNotMatch(stdout, /Would add script lint:styles/);
  });
});

// ADR-0025, Decision 11: the hostile value is an edit after the apply. With --force, it is still the
// previous value of the changed line; kept, it is the value of the project-owned line.
test("the human dry run escapes control and format characters in script values", async () => {
  const hostile = "echo \u001b[31mred\u202ereversed\u2028next\u007f";
  const escaped = "echo \\u001b[31mred\\u202ereversed\\u2028next\\u007f";

  await inProject(
    async () => {
      const forced = await applyRecipeObject(recipe, {
        ...applyOptions,
        dryRun: true,
        force: true,
      });
      assert.equal(
        forced.scriptChanges.find(({ script }) => script === "quality").previous,
        hostile,
      );
      const kept = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true });
      assert.deepEqual(kept.keptScripts, [
        { script: "quality", value: hostile, calaveraValue: quality },
      ]);

      const forceStdout = await runCli([
        "apply",
        "--dry-run",
        "--package-manager",
        "pnpm",
        "--force",
      ]);
      const keptStdout = await runCli(["apply", "--dry-run", "--package-manager", "pnpm"]);

      assert.ok(
        forceStdout
          .split("\n")
          .map((line) => line.trim())
          .includes(`Would change script quality from "${escaped}" to "${quality}"`),
        forceStdout,
      );
      assert.ok(
        keptStdout
          .split("\n")
          .map((line) => line.trim())
          .includes(
            `Inspection warning: package.json script quality is "${escaped}", not Calavera's "${quality}", so Calavera keeps it as your own script. To replace it with Calavera's value, run: \`npm create project-calavera apply -- --dry-run --force --package-manager pnpm\`. It lists everything \`--force\` would replace, not only this script.`,
          ),
        keptStdout,
      );
      for (const stdout of [forceStdout, keptStdout]) {
        for (const character of ["\u001b", "\u202e", "\u2028", "\u007f"]) {
          assert.equal(
            stdout.includes(character),
            false,
            `stdout holds U+${character.codePointAt(0)?.toString(16).padStart(4, "0")}`,
          );
        }
      }
    },
    (scripts) => {
      scripts.quality = hostile;
    },
  );
});

// ADR-0025, Decision 11: 42 is an edit after the apply. With --force, it is the previous value;
// kept, it stays 42.
test("a script whose current value is not a string shows that value", async () => {
  await inProject(
    async () => {
      const forced = await applyRecipeObject(recipe, {
        ...applyOptions,
        dryRun: true,
        force: true,
      });
      assert.deepEqual(
        forced.scriptChanges.find(({ script }) => script === "quality"),
        { script: "quality", value: quality, previous: 42 },
      );
      const kept = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true });
      assert.deepEqual(kept.keptScripts, [
        { script: "quality", value: 42, calaveraValue: quality },
      ]);

      const forceStdout = await runCli([
        "apply",
        "--dry-run",
        "--package-manager",
        "pnpm",
        "--force",
      ]);
      const keptStdout = await runCli(["apply", "--dry-run", "--package-manager", "pnpm"]);

      assert.ok(
        forceStdout
          .split("\n")
          .map((line) => line.trim())
          .includes(`Would change script quality from 42 to "${quality}"`),
      );
      assert.ok(
        keptStdout
          .split("\n")
          .map((line) => line.trim())
          .includes(
            `Inspection warning: package.json script quality is 42, not Calavera's "${quality}", so Calavera keeps it as your own script. To replace it with Calavera's value, run: \`npm create project-calavera apply -- --dry-run --force --package-manager pnpm\`. It lists everything \`--force\` would replace, not only this script.`,
          ),
        keptStdout,
      );
    },
    (scripts) => {
      scripts.quality = 42;
    },
  );
});
