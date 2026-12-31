// Issue #644: the generated lint:styles, lint:styles:fix, and lint:html
// scripts pass when there are no CSS or HTML files to check, and still fail
// on a real Stylelint or HTML Validate error. A recipe option leaves lint:html
// out of quality, and a later apply keeps both settings.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import {
  mkdir,
  mkdtempDisposable,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { applyRecipeObject } from "../src/index.js";
import { buildRecipe, composeRecipe, validateRecipe } from "../src/recipe.js";
import { packageDirectory } from "./installed-package.mjs";
import { startManaged } from "./project-snapshot.mjs";

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const wrapperTemplatePath = fileURLToPath(
  new URL("../src/templates/lint-html.mjs", import.meta.url),
);

const lintStyles = 'stylelint "**/*.{css,scss}" --allow-empty-input';
const lintStylesFix = 'stylelint "**/*.{css,scss}" --allow-empty-input --fix';
const lintHtml = 'node scripts/lint-html.mjs "**/*.html"';

const applyOptions = {
  json: true,
  noInstall: true,
  assumeYes: true,
  writeConfig: true,
  config: "calavera.config.json",
};

/** @param {Record<string, unknown>} [htmlValidateOptions] */
function recipeFor(htmlValidateOptions) {
  return buildRecipe(
    "default",
    ["stylelint", "stylelint-standard", "html-validate"],
    "npm",
    [],
    htmlValidateOptions ? { "html-validate": htmlValidateOptions } : undefined,
  );
}

/**
 * Runs `callback` in a new temporary project that holds `manifest` as
 * package.json, with the process working directory set to it, as apply reads
 * the project from `process.cwd()`.
 *
 * @param {(directory: string) => Promise<void>} callback
 * @param {unknown} [manifest]
 */
async function inProject(callback, manifest = { name: "lint-empty-input", scripts: {} }) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-lint-empty-input-"));
  const directory = await realpath(project.path);
  const originalDirectory = process.cwd();
  process.chdir(directory);

  try {
    await writeFile("package.json", `${JSON.stringify(manifest, null, 2)}\n`);
    await callback(directory);
  } finally {
    process.chdir(originalDirectory);
  }
}

async function packageScripts() {
  return JSON.parse(await readFile("package.json", "utf8")).scripts;
}

test("lint:styles and lint:styles:fix pass --allow-empty-input to Stylelint", async () => {
  await inProject(async () => {
    await applyRecipeObject(recipeFor(), applyOptions);
    const scripts = await packageScripts();

    assert.equal(scripts["lint:styles"], lintStyles);
    assert.equal(scripts["lint:styles:fix"], lintStylesFix);
  });
});

test("lint:html runs the HTML Validate wrapper, which apply writes and records as managed", async () => {
  await inProject(async () => {
    await startManaged();
    const result = await applyRecipeObject(recipeFor(), applyOptions);
    const scripts = await packageScripts();
    const state = JSON.parse(await readFile(".calavera/state.json", "utf8"));

    assert.equal(scripts["lint:html"], lintHtml);
    assert.equal(
      await readFile("scripts/lint-html.mjs", "utf8"),
      await readFile(wrapperTemplatePath, "utf8"),
    );
    assert.ok(
      result.changes.some(
        ({ path, ownership }) => path === "scripts/lint-html.mjs" && ownership === "calavera",
      ),
    );
    assert.ok(state.managedFiles.some(({ path }) => path === "scripts/lint-html.mjs"));
  });
});

test("doctor reports a missing HTML Validate wrapper", async () => {
  await inProject(async () => {
    await startManaged();
    await applyRecipeObject(recipeFor(), applyOptions);
    await rm("scripts/lint-html.mjs");

    // A managed file apply wrote and someone deleted is an error, so doctor exits 1 (ADR-0020,
    // owner decision 4); its JSON result is on standard output either way.
    const { stdout } = await execFileAsync(process.execPath, [cliPath, "doctor", "--json"]).catch(
      (/** @type {{ stdout: string }} */ error) => error,
    );

    assert.ok(
      JSON.parse(stdout).issues.some(
        ({ message }) =>
          message ===
          "The state records scripts/lint-html.mjs, and it does not exist, so apply writes it again. Run npm create project-calavera apply.",
      ),
      stdout,
    );
  });
});

test("the html-validate quality option leaves lint:html out of quality and keeps the script", async () => {
  await inProject(async () => {
    const result = await applyRecipeObject(recipeFor({ quality: false }), applyOptions);
    const scripts = await packageScripts();
    const packageChange = result.changes.find(({ path }) => path === "package.json");

    // With lint:html left out, quality would only run lint:styles, so it is not
    // generated as an alias of that script (#230).
    assert.equal(Object.hasOwn(scripts, "quality"), false);
    assert.deepEqual(
      packageChange.omittedScripts.find(({ script }) => script === "quality"),
      {
        script: "quality",
        reason:
          'quality was requested, but it would only run "npm run lint:styles", so Calavera does not generate quality as an alias of that script.',
      },
    );
    assert.equal(scripts["lint:html"], lintHtml);
    assert.deepEqual(packageChange.omittedQualitySteps, [
      {
        step: "lint:html",
        reason:
          'the recipe sets integrationOptions["html-validate"].quality to false, so quality does not validate HTML files.',
      },
    ]);
  });
});

test("quality keeps lint:html when the html-validate quality option is true or absent", async () => {
  for (const options of [undefined, { quality: true }]) {
    await inProject(async () => {
      await applyRecipeObject(recipeFor(options), applyOptions);

      assert.equal((await packageScripts()).quality, "npm run lint:styles && npm run lint:html");
    });
  }
});

test("a second apply and dry run keep both settings and report nothing to change", async () => {
  await inProject(async () => {
    await startManaged();
    await applyRecipeObject(recipeFor({ quality: false }), applyOptions);
    const firstScripts = await packageScripts();

    const reapplied = await applyRecipeObject(recipeFor({ quality: false }), applyOptions);
    assert.ok(reapplied.changes.every(({ type }) => type === "unchanged"));
    assert.deepEqual(reapplied.scriptChanges, []);
    assert.deepEqual(await packageScripts(), firstScripts);
    assert.equal(Object.hasOwn(firstScripts, "quality"), false);
    assert.equal(firstScripts["lint:styles"], lintStyles);

    // The CLI reads the recipe that the first apply wrote to calavera.config.json.
    const { stdout } = await execFileAsync(process.execPath, [cliPath, "apply", "--dry-run"]);

    assert.match(stdout, /Nothing to change: the project already matches this recipe\./);
    assert.doesNotMatch(stdout, /Would (write|update|change|add)/);
    assert.ok(
      stdout
        .split("\n")
        .some((line) =>
          line.endsWith(
            'Would omit lint:html from script quality: the recipe sets integrationOptions["html-validate"].quality to false, so quality does not validate HTML files.',
          ),
        ),
      stdout,
    );
  });
});

const earlierScripts = {
  "lint:styles": 'stylelint "**/*.{css,scss}"',
  "lint:styles:fix": 'stylelint "**/*.{css,scss}" --fix',
  "lint:html": 'html-validate "**/*.html"',
  quality: "npm run lint:styles && npm run lint:html",
};

/**
 * `.calavera/state.json` as 4.1.0 wrote it after applying `recipeFor`: a profile, the integrations,
 * and records of the html-validate and Stylelint files, but none of `scripts/lint-html.mjs`, which
 * 5.0.0 added, and none of `aiWiring`, `qualityScript`, and `packageScripts`, which later releases
 * write (ADR-0025, Decision 3).
 *
 * @param {string[]} [extraFiles] More managed-file records, such as one a later release leaves.
 */
async function writeStateAs410Left(extraFiles = []) {
  const files = [".stylelintrc.json", ".htmlvalidate.json", ".htmlvalidateignore", ...extraFiles];
  await mkdir(".calavera", { recursive: true });
  await writeFile(
    ".calavera/state.json",
    `${JSON.stringify(
      {
        version: 1,
        profile: "default",
        integrations: ["html-validate", "stylelint", "stylelint-standard"],
        files,
        managedFiles: files.map((path) => ({ path, hash: "0".repeat(64) })),
        aiArtifacts: [],
      },
      null,
      2,
    )}\n`,
  );
}

/** @param {string} script @param {string} value @param {string} calaveraValue */
const keptLine = (script, value, calaveraValue) =>
  `Inspection warning: package.json script ${script} is ${JSON.stringify(value)}, not Calavera's ${JSON.stringify(calaveraValue)}, so Calavera keeps it as your own script. To replace it with Calavera's value, run: \`npm create project-calavera apply -- --dry-run --force\`. It lists everything \`--force\` would replace, not only this script.`;

// ADR-0025, Decision 11: the project gains the state file 4.1.0 wrote. lint:html passes the proof
// of Decision 3, so it changes; the lint:styles scripts hold values a recipe flag gates, which no
// state proves, so they are kept.
test("a dry run on a project 4.1.0 applied changes its lint:html and keeps the lint:styles scripts it cannot show it wrote (ADR-0025)", async () => {
  await inProject(
    async () => {
      await writeFile(
        "calavera.config.json",
        `${JSON.stringify(recipeFor({ quality: false }), null, 2)}\n`,
      );
      await writeStateAs410Left();
      const { stdout } = await execFileAsync(process.execPath, [cliPath, "apply", "--dry-run"]);
      const lines = stdout.split("\n");

      for (const expected of [
        keptLine("lint:styles", earlierScripts["lint:styles"], lintStyles),
        keptLine("lint:styles:fix", earlierScripts["lint:styles:fix"], lintStylesFix),
        'Would change script lint:html from "html-validate \\"**/*.html\\"" to "node scripts/lint-html.mjs \\"**/*.html\\""',
        // quality would now only alias lint:styles (#230). The state predates the quality record,
        // so the dry run names the match with an earlier release's value.
        'Would omit script quality: quality was requested, but it would only run "npm run lint:styles", so Calavera does not generate quality as an alias of that script. package.json keeps its quality script, "npm run lint:styles && npm run lint:html", because Calavera cannot show that it wrote that value. It matches a value an earlier release wrote for this recipe, so remove it if you did not write it yourself.',
      ]) {
        assert.ok(
          lines.some((line) => line.endsWith(expected)),
          `missing ${expected}\n${stdout}`,
        );
      }
      assert.doesNotMatch(stdout, /Would change script lint:styles/);
    },
    { name: "earlier-release", scripts: earlierScripts },
  );
});

test("a dry run on a project whose state records scripts/lint-html.mjs keeps its lint:html, because a release from 5.0.0 on applied it (ADR-0025)", async () => {
  await inProject(
    async () => {
      await writeFile(
        "calavera.config.json",
        `${JSON.stringify(recipeFor({ quality: false }), null, 2)}\n`,
      );
      await writeStateAs410Left(["scripts/lint-html.mjs"]);
      const { stdout } = await execFileAsync(process.execPath, [cliPath, "apply", "--dry-run"]);
      const lines = stdout.split("\n");

      assert.ok(
        lines.some((line) =>
          line.endsWith(keptLine("lint:html", earlierScripts["lint:html"], lintHtml)),
        ),
        stdout,
      );
      assert.doesNotMatch(stdout, /Would change script lint:html/);
    },
    { name: "earlier-release", scripts: earlierScripts },
  );
});

const htmlOnlyRecipe = buildRecipe("minimal", ["html-validate"], "npm", [], {
  "html-validate": { quality: false },
});
const htmlLeftOutStep =
  'Would omit lint:html from script quality: the recipe sets integrationOptions["html-validate"].quality to false, so quality does not validate HTML files.';
const htmlOnlyQualityOmission =
  'Would omit script quality: quality was requested, but integrationOptions["html-validate"].quality leaves out lint:html, the only generated script quality would run, so Calavera does not generate quality.';

/** @param {string[]} args */
async function runCli(args) {
  const { stdout } = await execFileAsync(process.execPath, [cliPath, ...args]);
  return stdout.split("\n");
}

/**
 * @param {string[]} lines
 * @param {string} expected
 */
function assertLine(lines, expected) {
  assert.ok(
    lines.some((line) => line.endsWith(expected)),
    `missing ${expected}\n${lines.join("\n")}`,
  );
}

test('with only lint:html left out, a first apply keeps the project\'s own quality: "npm run lint:html" and says so', async () => {
  // #937: the value matches what a release before #644 wrote, but without a
  // state file nothing shows that Calavera wrote it, so it is a local edit.
  const ownQuality = "npm run lint:html";

  await inProject(
    async () => {
      await startManaged();
      await writeFile("calavera.config.json", `${JSON.stringify(htmlOnlyRecipe, null, 2)}\n`);
      const dryRunLines = await runCli(["apply", "--dry-run"]);

      assertLine(
        dryRunLines,
        `${htmlOnlyQualityOmission} package.json keeps its quality script, "${ownQuality}", because Calavera cannot show that it wrote that value.`,
      );
      assertLine(dryRunLines, htmlLeftOutStep);
      assert.equal(
        dryRunLines.some((line) => line.includes("Would remove script quality")),
        false,
      );

      const applied = await applyRecipeObject(htmlOnlyRecipe, applyOptions);
      const packageChange = applied.changes.find(({ path }) => path === "package.json");

      assert.equal((await packageScripts()).quality, ownQuality);
      assert.equal(packageChange.removedQualityScript, undefined);
      // ADR-0025, Decision 4: apply creates no entry for a name the plan does not write.
      assert.equal(
        JSON.parse(await readFile(".calavera/state.json", "utf8")).packageScripts.quality,
        undefined,
      );

      // The second apply keeps it too, because the state has no calavera entry for quality.
      const reapplied = await applyRecipeObject(htmlOnlyRecipe, applyOptions);
      assert.ok(reapplied.changes.every(({ type }) => type === "unchanged"));
      assert.equal((await packageScripts()).quality, ownQuality);
    },
    // ADR-0025, Decision 11: a lint:html of html-validate "**/*.html" would now be kept as the
    // person's on the first apply, and this test is about quality, so the fixture has none.
    { name: "html-only", scripts: { quality: ownQuality } },
  );
});

test("with only lint:html left out, apply removes a quality the state records it wrote, and a second apply changes nothing", async () => {
  const recordedQuality = "npm run lint:html && npm run knip";

  await inProject(async () => {
    await startManaged();
    // The first recipe runs two scripts, so apply writes quality and records it.
    await applyRecipeObject(buildRecipe("minimal", ["html-validate", "knip"], "npm"), applyOptions);
    assert.equal((await packageScripts()).quality, recordedQuality);

    await writeFile("calavera.config.json", `${JSON.stringify(htmlOnlyRecipe, null, 2)}\n`);
    const dryRunLines = await runCli(["apply", "--dry-run"]);

    assertLine(dryRunLines, `Would remove script quality: "${recordedQuality}"`);
    assertLine(dryRunLines, htmlOnlyQualityOmission);
    assertLine(dryRunLines, htmlLeftOutStep);

    const applied = await applyRecipeObject(htmlOnlyRecipe, applyOptions);
    const scripts = await packageScripts();
    const packageChange = applied.changes.find(({ path }) => path === "package.json");

    assert.equal(Object.hasOwn(scripts, "quality"), false);
    assert.equal(scripts["lint:html"], lintHtml);
    assert.equal(packageChange.removedQualityScript, recordedQuality);
    assert.deepEqual(packageChange.omittedQualitySteps, [
      {
        step: "lint:html",
        reason:
          'the recipe sets integrationOptions["html-validate"].quality to false, so quality does not validate HTML files.',
      },
    ]);

    const reapplied = await applyRecipeObject(htmlOnlyRecipe, applyOptions);
    assert.ok(reapplied.changes.every(({ type }) => type === "unchanged"));
    assert.equal(Object.hasOwn(await packageScripts(), "quality"), false);

    const secondDryRunLines = await runCli(["apply", "--dry-run"]);
    assertLine(secondDryRunLines, "Nothing to change: the project already matches this recipe.");
    assertLine(secondDryRunLines, htmlOnlyQualityOmission);
    assert.equal(
      secondDryRunLines.some((line) => line.includes("Would remove script quality")),
      false,
    );
  });
});

test("with only lint:html left out, apply keeps a quality an earlier release wrote and names the match", async () => {
  await inProject(
    async () => {
      await startManaged();
      await applyRecipeObject(htmlOnlyRecipe, applyOptions);
      // A state file from a release before #230 has no qualityScript record, and none of
      // packageScripts, which replaced it (ADR-0025).
      const state = JSON.parse(await readFile(".calavera/state.json", "utf8"));
      delete state.packageScripts;
      delete state.qualityScript;
      await writeFile(".calavera/state.json", `${JSON.stringify(state, null, 2)}\n`);

      const dryRunLines = await runCli(["apply", "--dry-run"]);
      assertLine(
        dryRunLines,
        `${htmlOnlyQualityOmission} package.json keeps its quality script, "npm run lint:html", because Calavera cannot show that it wrote that value. It matches a value an earlier release wrote for this recipe, so remove it if you did not write it yourself.`,
      );

      await applyRecipeObject(htmlOnlyRecipe, applyOptions);
      assert.equal((await packageScripts()).quality, "npm run lint:html");
    },
    // ADR-0025, Decision 11: as above, the fixture has no lint:html.
    { name: "html-only-earlier-release", scripts: { quality: "npm run lint:html" } },
  );
});

test("with only lint:html left out, apply keeps a quality of the user's own and says so", async () => {
  const userQuality = "npm run lint:html && npm test";

  await inProject(
    async () => {
      await writeFile("calavera.config.json", `${JSON.stringify(htmlOnlyRecipe, null, 2)}\n`);
      const dryRunLines = await runCli(["apply", "--dry-run"]);

      assertLine(
        dryRunLines,
        `${htmlOnlyQualityOmission} package.json keeps its quality script, "${userQuality}", because Calavera cannot show that it wrote that value.`,
      );
      assert.equal(
        dryRunLines.some((line) => line.includes("Would remove script quality")),
        false,
      );

      await applyRecipeObject(htmlOnlyRecipe, applyOptions);
      assert.equal((await packageScripts()).quality, userQuality);
    },
    { name: "html-only-user-quality", scripts: { quality: userQuality } },
  );
});

test("quality with no generated script to run keeps its earlier reason", async () => {
  await inProject(async () => {
    const result = await applyRecipeObject(
      buildRecipe("minimal", ["editorconfig"], "npm"),
      applyOptions,
    );
    const packageChange = result.changes.find(({ path }) => path === "package.json");

    assert.deepEqual(
      packageChange.omittedScripts.find(({ script }) => script === "quality"),
      {
        script: "quality",
        reason: "quality was requested but no generated scripts are available to aggregate.",
      },
    );
    assert.equal(packageChange.removedQualityScript, undefined);
  });
});

test("the html-validate options accept only a boolean quality field on a selected html-validate", () => {
  // Only the non-default choice is recorded, so a recipe that keeps lint:html
  // in quality stays valid for a CLI release that predates the option.
  assert.equal(recipeFor({}).integrationOptions, undefined);
  assert.equal(recipeFor({ quality: true }).integrationOptions, undefined);
  assert.deepEqual(
    composeRecipe({
      profile: "default",
      tools: ["html-validate"],
      integrationOptions: { "html-validate": { quality: false } },
    }).integrationOptions,
    { "html-validate": { quality: false } },
  );
  assert.throws(
    () => recipeFor({ quality: "no" }),
    /integrationOptions\.html-validate\.quality must be a boolean\./,
  );
  assert.throws(
    () => recipeFor({ quality: false, ignore: true }),
    /Unknown integrationOptions\.html-validate fields: ignore\./,
  );
  assert.throws(
    () =>
      validateRecipe({
        ...buildRecipe("default", ["stylelint"], "npm"),
        integrationOptions: { "html-validate": { quality: false } },
      }),
    /integrationOptions\.html-validate requires the html-validate integration\./,
  );
});

/**
 * Links the workspace's installed packages into `directory`, so the
 * generated scripts run the real tools without a network install. The
 * Stylelint binary is linked into node_modules/.bin, where `npm run` finds it.
 *
 * @param {string} directory
 */
async function linkInstalledTools(directory) {
  const bin = join(directory, "node_modules", ".bin");
  await mkdir(bin, { recursive: true });

  for (const name of ["stylelint", "stylelint-config-standard", "html-validate"]) {
    await symlink(await packageDirectory(name), join(directory, "node_modules", name), "dir");
  }

  const stylelintDirectory = await packageDirectory("stylelint");
  const { bin: stylelintBin } = JSON.parse(
    await readFile(join(stylelintDirectory, "package.json"), "utf8"),
  );
  await symlink(join(stylelintDirectory, stylelintBin.stylelint), join(bin, "stylelint"));
}

/**
 * Runs the generated quality script with npm and returns its exit code and
 * combined output.
 *
 * @param {string} directory
 */
async function runQuality(directory) {
  try {
    const { stdout, stderr } = await execFileAsync("npm", ["run", "quality"], {
      cwd: directory,
      env: { ...process.env, npm_config_update_notifier: "false" },
    });
    return { code: 0, output: `${stdout}${stderr}` };
  } catch (error) {
    return { code: error.code, output: `${error.stdout}${error.stderr}` };
  }
}

const validHtml = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <title>Valid</title>
  </head>
  <body>
    <p>Valid</p>
  </body>
</html>
`;

const invalidHtml = validHtml.replace("<p>Valid</p>", "<div></span>");

test(
  "quality runs the real Stylelint and HTML Validate: empty input passes, a real error fails",
  { skip: process.platform === "win32" && "links the Stylelint binary with a POSIX symlink" },
  async () => {
    await inProject(async (directory) => {
      await applyRecipeObject(recipeFor(), applyOptions);
      await linkInstalledTools(directory);

      const empty = await runQuality(directory);
      assert.equal(empty.code, 0, empty.output);
      assert.match(
        empty.output,
        /No files match \*\*\/\*\.html, so HTML Validate has nothing to check\./,
      );

      await writeFile("broken.css", "a { colr: red; }\n");
      const brokenCss = await runQuality(directory);
      assert.notEqual(brokenCss.code, 0, brokenCss.output);
      assert.match(brokenCss.output, /property-no-unknown/);

      await writeFile("broken.css", "a { color: red; }\n");
      await writeFile("index.html", invalidHtml);
      const brokenHtml = await runQuality(directory);
      assert.notEqual(brokenHtml.code, 0, brokenHtml.output);
      assert.match(brokenHtml.output, /close-order/);

      await writeFile("index.html", validHtml);
      const valid = await runQuality(directory);
      assert.equal(valid.code, 0, valid.output);

      // .htmlvalidateignore lists coverage/, so its HTML does not count as input.
      await rm("index.html");
      await mkdir("coverage");
      await writeFile(join("coverage", "index.html"), invalidHtml);
      const ignoredOnly = await runQuality(directory);
      assert.equal(ignoredOnly.code, 0, ignoredOnly.output);
      assert.match(ignoredOnly.output, /HTML Validate has nothing to check/);
    });
  },
);

/**
 * Runs a command in `directory` and returns its exit code and combined output.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {string} directory
 */
async function runCommand(command, args, directory) {
  try {
    const { stdout, stderr } = await execFileAsync(command, args, {
      cwd: directory,
    });
    return { code: 0, output: `${stdout}${stderr}` };
  } catch (error) {
    return { code: error.code, output: `${error.stdout}${error.stderr}` };
  }
}

test(
  "the generated Stylelint and HTML Validate configuration ignores agent worktrees, even for a path passed directly",
  { skip: process.platform === "win32" && "links the Stylelint binary with a POSIX symlink" },
  async () => {
    await inProject(async (directory) => {
      await applyRecipeObject(recipeFor(), applyOptions);
      await linkInstalledTools(directory);

      // The default "**" patterns skip dot-directories on their own, so only a path
      // that names .claude/worktrees directly shows whether the ignore files list it.
      // Agent worktrees are full checkouts of other branches, with errors of their own.
      await mkdir(join(".claude", "worktrees", "other-branch"), { recursive: true });
      await writeFile(
        join(".claude", "worktrees", "other-branch", "broken.css"),
        "a { colr: red; }\n",
      );
      await writeFile(join(".claude", "worktrees", "other-branch", "index.html"), invalidHtml);

      const styles = await runCommand(
        join(directory, "node_modules", ".bin", "stylelint"),
        [".claude/worktrees/**/*.css", "--allow-empty-input"],
        directory,
      );
      assert.equal(styles.code, 0, styles.output);
      assert.doesNotMatch(styles.output, /property-no-unknown/);

      const html = await runCommand(
        process.execPath,
        ["scripts/lint-html.mjs", ".claude/worktrees/**/*.html"],
        directory,
      );
      assert.equal(html.code, 0, html.output);
      assert.match(html.output, /HTML Validate has nothing to check/);
    });
  },
);
