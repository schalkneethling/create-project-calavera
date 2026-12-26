// Issue #548: once a recipe is applied, a second dry run reports each planned
// write and script update as unchanged and does not warn about the files and
// scripts Calavera recorded. Conflicts and foreign files keep their findings.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempDisposable, readFile, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { applyRecipeObject, inspectProject } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));

const recipe = buildRecipe(
  "default",
  ["editorconfig", "stylelint", "knip", "github-repository-controls"],
  "npm",
  [],
  { "github-repository-controls": { repository: "example/unchanged", defaultBranch: "main" } },
);

const applyOptions = {
  json: true,
  noInstall: true,
  assumeYes: true,
  writeConfig: true,
  config: "calavera.config.json",
};

/**
 * Runs `callback` in a new temporary project that holds only a package.json.
 *
 * @param {(directory: string) => Promise<void>} callback
 */
async function inProject(callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-dry-run-unchanged-"));
  const originalDirectory = process.cwd();
  process.chdir(project.path);

  try {
    await writeFile("package.json", `${JSON.stringify({ scripts: {} }, null, 2)}\n`);
    await callback(project.path);
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @param {{ kind: string }[]} findings */
function existingFindings(findings) {
  return findings.filter(({ kind }) => kind.startsWith("existing-"));
}

test("a second dry run on an unchanged project reports every change unchanged", async () => {
  await inProject(async () => {
    const applied = await applyRecipeObject(recipe, applyOptions);
    assert.equal(
      applied.changes.some(({ type }) => type === "unchanged"),
      false,
    );

    const dryRun = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true });

    assert.ok(dryRun.changes.length > 0);
    assert.deepEqual(
      dryRun.changes,
      applied.changes.map((change) => ({ ...change, type: "unchanged" })),
    );
    assert.deepEqual(existingFindings(dryRun.projectInspection.findings), []);
    assert.deepEqual(existingFindings((await inspectProject(recipe)).findings), []);
  });
});

test("apply after an unchanged dry run rewrites none of the unchanged files", async () => {
  await inProject(async () => {
    const applied = await applyRecipeObject(recipe, applyOptions);
    const paths = applied.changes.map(({ path }) => path);
    const past = new Date("2020-01-01T00:00:00Z");

    for (const path of paths) {
      await utimes(path, past, past);
    }

    const reapplied = await applyRecipeObject(recipe, applyOptions);

    assert.ok(reapplied.changes.every(({ type }) => type === "unchanged"));
    for (const path of paths) {
      assert.equal((await stat(path)).mtimeMs, past.getTime(), `${path} was rewritten`);
    }
  });
});

test("the CLI dry run names each unchanged file and says there is nothing to change", async () => {
  await inProject(async () => {
    await applyRecipeObject(recipe, applyOptions);

    const { stdout } = await execFileAsync(process.execPath, [cliPath, "apply", "--dry-run"]);

    assert.match(stdout, /Unchanged \.editorconfig/);
    assert.match(stdout, /Unchanged package\.json/);
    assert.match(stdout, /Scripts already set: lint:styles, lint:styles:fix, knip/);
    assert.match(stdout, /Nothing to change: the project already matches this recipe\./);
    assert.doesNotMatch(stdout, /Would (write|update)/);
  });
});

test("a managed file with local edits still yields managed-file-conflict", async () => {
  await inProject(async () => {
    await applyRecipeObject(recipe, applyOptions);
    await writeFile(".editorconfig", "local edits\n");

    const inspection = await inspectProject(recipe);

    assert.ok(
      inspection.findings.some(
        ({ kind, path, severity }) =>
          kind === "managed-file-conflict" && path === ".editorconfig" && severity === "error",
      ),
    );
    await assert.rejects(
      () => applyRecipeObject(recipe, { ...applyOptions, dryRun: true }),
      /Refusing to overwrite existing managed file: \.editorconfig/,
    );
    assert.equal(await readFile(".editorconfig", "utf8"), "local edits\n");
  });
});

test("a foreign .editorconfig that Calavera did not record still yields existing-config", async () => {
  await inProject(async () => {
    await applyRecipeObject(recipe, applyOptions);

    // .editorconfig keeps exactly the contents Calavera would write, but state
    // no longer records it, so it is a foreign file.
    const state = JSON.parse(await readFile(".calavera/state.json", "utf8"));
    const managedFiles = state.managedFiles.filter(({ path }) => path !== ".editorconfig");
    await writeFile(
      ".calavera/state.json",
      `${JSON.stringify(
        { ...state, files: managedFiles.map(({ path }) => path), managedFiles },
        null,
        2,
      )}\n`,
    );

    const dryRun = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true });

    assert.deepEqual(
      existingFindings(dryRun.projectInspection.findings).map(({ kind, path }) => ({
        kind,
        path,
      })),
      [{ kind: "existing-config", path: ".editorconfig" }],
    );
    assert.equal(dryRun.changes.find(({ path }) => path === ".editorconfig")?.type, "write");
  });
});

// ADR-0025, Decision 11: this C8 test asserted a replacement with a warning. It now asserts that
// the edit is preserved, recorded, and named once with the dry run that shows its replacement.
test("a recorded script the user changed is kept, recorded as project-owned, and named once with the dry run that shows its replacement (ADR-0025)", async () => {
  await inProject(async () => {
    await applyRecipeObject(recipe, applyOptions);
    const packageJSON = JSON.parse(await readFile("package.json", "utf8"));
    const lint = packageJSON.scripts["lint:styles"];
    packageJSON.scripts["lint:styles"] = "stylelint src";
    await writeFile("package.json", `${JSON.stringify(packageJSON, null, 2)}\n`);

    const dryRun = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true });
    const kept = dryRun.projectInspection.findings.filter(
      ({ kind }) => kind === "project-owned-package-script",
    );

    assert.deepEqual(
      kept.map(({ kind, script, message }) => ({ kind, script, message })),
      [
        {
          kind: "project-owned-package-script",
          script: "lint:styles",
          message: `package.json script lint:styles is "stylelint src", not Calavera's ${JSON.stringify(lint)}, so Calavera keeps it as your own script. To replace it with Calavera's value, run: \`npm create project-calavera apply -- --dry-run --force\`. It lists everything \`--force\` would replace, not only this script.`,
        },
      ],
    );
    assert.deepEqual(existingFindings(dryRun.projectInspection.findings), []);
    assert.equal(dryRun.changes.find(({ path }) => path === "package.json")?.type, "unchanged");
    assert.deepEqual(dryRun.keptScripts, [
      { script: "lint:styles", value: "stylelint src", calaveraValue: lint },
    ]);

    await applyRecipeObject(recipe, applyOptions);
    assert.equal(
      JSON.parse(await readFile("package.json", "utf8")).scripts["lint:styles"],
      "stylelint src",
    );
    assert.deepEqual(
      JSON.parse(await readFile(".calavera/state.json", "utf8")).packageScripts["lint:styles"],
      { owner: "project", calaveraValue: lint },
    );

    const secondDryRun = await applyRecipeObject(recipe, { ...applyOptions, dryRun: true });
    assert.deepEqual(
      secondDryRun.projectInspection.findings.filter(({ kind }) => kind.endsWith("package-script")),
      [],
    );
    assert.deepEqual(secondDryRun.keptScripts, []);
  });
});

test("--force replaces a recorded script the user changed: the dry run warns, and apply writes and records Calavera's value (ADR-0025, ADR-0031)", async () => {
  await inProject(async () => {
    await applyRecipeObject(recipe, applyOptions);
    const packageJSON = JSON.parse(await readFile("package.json", "utf8"));
    const lint = packageJSON.scripts["lint:styles"];
    packageJSON.scripts["lint:styles"] = "stylelint src";
    await writeFile("package.json", `${JSON.stringify(packageJSON, null, 2)}\n`);
    const forced = { ...applyOptions, force: true };

    const dryRun = await applyRecipeObject(recipe, { ...forced, dryRun: true });

    assert.deepEqual(
      dryRun.projectInspection.findings
        .filter(({ kind }) => kind.endsWith("package-script") || kind.endsWith("-overwrite"))
        .map(({ kind, script, message }) => ({ kind, script, message })),
      [
        {
          kind: "package-script-overwrite",
          script: "lint:styles",
          message: `package.json script lint:styles is "stylelint src", not Calavera's ${JSON.stringify(lint)}; apply will replace it with Calavera's value, so your value is lost unless you save a copy first.`,
        },
      ],
    );
    assert.deepEqual(dryRun.keptScripts, []);
    assert.deepEqual(dryRun.scriptChanges, [
      { script: "lint:styles", value: lint, previous: "stylelint src" },
    ]);

    await applyRecipeObject(recipe, forced);
    assert.equal(JSON.parse(await readFile("package.json", "utf8")).scripts["lint:styles"], lint);
    assert.deepEqual(
      JSON.parse(await readFile(".calavera/state.json", "utf8")).packageScripts["lint:styles"],
      { owner: "calavera", calaveraValue: lint },
    );
  });
});
