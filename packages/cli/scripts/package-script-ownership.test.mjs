// ADR-0025: a package.json script under a name Calavera generates belongs to Calavera or to the
// person. Apply writes Calavera's value only into a script that is Calavera's, or into a name the
// project does not define, keeps every value it cannot show it wrote, and names a kept script once,
// with the command that hands it back. Each test runs the real CLI, or the MCP tools, so it fails
// when the check it covers is removed (kickoff #1410, exit condition).
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";

import { applyRecipe, applyRecipeObject, formatHelp } from "../src/index.js";
import { callMcpTool, createMcpServer } from "../src/mcp.js";
import { buildRecipe, recipeToolInputDescriptions } from "../src/recipe.js";
import { bundledSkillCopies } from "./bundled-skill-copies.mjs";
import {
  copyReleaseFixture,
  createTemporaryFixture,
  plainViteManifest,
  writeVitePlusFormatter,
} from "./vite-plus-fixtures.mjs";

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));

// A recipe that generates every script Calavera generates. stryker needs a project Vite+ manages.
const everyScriptRecipe = buildRecipe(
  "default",
  [
    "stylelint",
    "react-doctor",
    "knip",
    "html-validate",
    "varlock",
    "stryker",
    "github-repository-controls",
  ],
  "npm",
  [],
  { "github-repository-controls": { repository: "example/ownership", defaultBranch: "main" } },
);
const everyScript = {
  "lint:styles": 'stylelint "**/*.{css,scss}" --allow-empty-input',
  "lint:styles:fix": 'stylelint "**/*.{css,scss}" --allow-empty-input --fix',
  "react:doctor": "react-doctor --offline",
  "react:doctor:diff": "react-doctor --offline --diff",
  knip: "knip",
  "lint:html": 'node scripts/lint-html.mjs "**/*.html"',
  "env:load": "varlock load",
  "test:mutation": "stryker run",
  "repo:controls:check": "node scripts/repository-controls.mjs",
  "repo:controls:apply": "node scripts/repository-controls.mjs --apply",
  quality:
    "vp check && vp test --passWithNoTests && npm run lint:styles && npm run lint:html && npm run knip && npm run react:doctor && npm run env:load",
};
const everyName = Object.keys(everyScript);

const unmanagedRecipe = buildRecipe("default", ["stylelint", "knip"], "npm");
const unmanagedQuality = "npm run lint:styles && npm run knip";
const lintStyles = everyScript["lint:styles"];
const lintStylesFix = everyScript["lint:styles:fix"];

/** @param {unknown} value */
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * Runs `callback` in a new project with `scripts` in package.json and `recipe` as
 * calavera.config.json. A managed project has vite-plus and the formatter apply loads.
 *
 * @param {{ recipe: unknown, scripts?: Record<string, unknown>, managed?: boolean, files?: Record<string, string> }} setup
 * @param {() => Promise<void>} callback
 */
async function inProject({ recipe, scripts = {}, managed = false, files = {} }, callback) {
  const manifest = managed
    ? { name: "ownership", devDependencies: { "vite-plus": "1.0.0" }, scripts }
    : { name: "ownership", scripts };
  await using fixture = await createTemporaryFixture("ownership", {
    "package.json": json(manifest),
    "calavera.config.json": json(recipe),
    ...files,
  });
  if (managed) {
    await writeVitePlusFormatter(fixture.root);
  }
  const originalDirectory = process.cwd();
  process.chdir(fixture.root);
  try {
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @param {string[]} args */
async function cli(args) {
  const { stdout } = await execFileAsync(process.execPath, [cliPath, ...args]);
  return stdout;
}

/** @param {string[]} [extra] */
async function dryRunJSON(extra = []) {
  return JSON.parse(await cli(["apply", "--dry-run", "--json", ...extra]));
}

/** @param {string[]} [extra] */
async function applyJSON(extra = []) {
  return JSON.parse(await cli(["apply", "--json", "--no-install", ...extra]));
}

/** @param {string[]} [extra] */
async function dryRunLines(extra = []) {
  return (await cli(["apply", "--dry-run", ...extra])).split("\n").map((line) => line.trim());
}

async function scripts() {
  return JSON.parse(await readFile("package.json", "utf8")).scripts;
}

/** @param {(scripts: Record<string, unknown>) => void} edit */
async function editScripts(edit) {
  const manifest = JSON.parse(await readFile("package.json", "utf8"));
  edit(manifest.scripts);
  await writeFile("package.json", json(manifest));
}

async function readState() {
  return JSON.parse(await readFile(".calavera/state.json", "utf8"));
}

/** @param {(state: Record<string, unknown>) => Record<string, unknown> | void} edit */
async function editState(edit) {
  const state = await readState();
  await writeFile(".calavera/state.json", json(edit(state) ?? state));
}

/** @param {unknown} state */
async function writeState(state) {
  await mkdir(".calavera", { recursive: true });
  await writeFile(".calavera/state.json", json(state));
}

/** @param {{ kind: string }[]} findings @param {string} kind */
function ofKind(findings, kind) {
  return findings.filter((finding) => finding.kind === kind);
}

/** @param {string} script @param {unknown} value @param {string} calaveraValue @param {string} [flags] */
function keptMessage(script, value, calaveraValue, flags = "") {
  return `package.json script ${script} is ${JSON.stringify(value)}, not Calavera's ${JSON.stringify(calaveraValue)}, so Calavera keeps it as your own script. To replace it with Calavera's value, run: npm create project-calavera apply -- --reown-package-script ${script}${flags}`;
}

/** @param {Record<string, string>} planned @param {(script: string) => unknown} valueOf */
function keptList(planned, valueOf) {
  return Object.entries(planned).map(([script, calaveraValue]) => ({
    script,
    value: valueOf(script),
    calaveraValue,
  }));
}

test("before any apply, every generated name that holds the person's value is kept, recorded as theirs, and named once", async () => {
  const own = Object.fromEntries(everyName.map((script) => [script, `own ${script}`]));
  await inProject({ recipe: everyScriptRecipe, scripts: own, managed: true }, async () => {
    const dryRun = await dryRunJSON();
    const expected = keptList(everyScript, (script) => `own ${script}`);

    assert.deepEqual(dryRun.keptScripts, expected);
    assert.deepEqual(dryRun.scriptChanges, []);
    assert.deepEqual(dryRun.changes.find(({ path }) => path === "package.json").scripts, []);
    assert.deepEqual(
      ofKind(dryRun.projectInspection.findings, "project-owned-package-script").map(
        ({ script, message }) => ({ script, message }),
      ),
      expected.map(({ script, value, calaveraValue }) => ({
        script,
        message: keptMessage(script, value, calaveraValue),
      })),
    );

    const applied = await applyJSON();
    assert.deepEqual(applied.keptScripts, expected);
    assert.deepEqual(await scripts(), own);
    assert.deepEqual(
      (await readState()).packageScripts,
      Object.fromEntries(
        Object.entries(everyScript).map(([script, calaveraValue]) => [
          script,
          { owner: "project", calaveraValue },
        ]),
      ),
    );

    const second = await dryRunJSON();
    assert.deepEqual(second.keptScripts, []);
    assert.deepEqual(ofKind(second.projectInspection.findings, "project-owned-package-script"), []);
  });
});

test("before any apply, a value an earlier release wrote is the person's, because no state proves it", async () => {
  // Values releases before this one wrote (ADR-0025, Decision 3, the table of earlier values).
  const earlier = {
    "lint:styles": 'stylelint "**/*.{css,scss}"',
    "lint:styles:fix": 'stylelint "**/*.{css,scss}" --fix',
    "react:doctor":
      'node .calavera/run-if-files.mjs "React" "js,jsx,ts,tsx" -- react-doctor --offline',
    "react:doctor:diff":
      'node .calavera/run-if-files.mjs "React" "js,jsx,ts,tsx" -- react-doctor --offline --diff',
    "lint:html": 'html-validate "**/*.html"',
    quality: "npm run lint && npm run lint:html && npm run knip",
  };
  await inProject({ recipe: everyScriptRecipe, scripts: earlier, managed: true }, async () => {
    const dryRun = await dryRunJSON();

    assert.deepEqual(
      dryRun.keptScripts.map(({ script }) => script),
      everyName.filter((script) => Object.hasOwn(earlier, script)),
    );
    await applyJSON();
    assert.deepEqual(
      Object.fromEntries(Object.keys(earlier).map((script) => [script, script])),
      Object.fromEntries(
        Object.entries(await scripts())
          .filter(([script, value]) => earlier[script] === value)
          .map(([script]) => [script, script]),
      ),
    );
  });
});

test("after an apply, an edit to every generated name is kept and named once, and the next run is quiet", async () => {
  await inProject({ recipe: everyScriptRecipe, managed: true }, async () => {
    await applyJSON();
    await editScripts((current) => {
      for (const script of everyName) current[script] = `edited ${script}`;
    });

    const dryRun = await dryRunJSON();
    const expected = keptList(everyScript, (script) => `edited ${script}`);
    assert.deepEqual(dryRun.keptScripts, expected);
    assert.equal(dryRun.changes.find(({ path }) => path === "package.json").type, "unchanged");

    const applied = await applyJSON();
    assert.deepEqual(applied.keptScripts, expected);
    for (const script of everyName) {
      assert.equal((await scripts())[script], `edited ${script}`);
      assert.deepEqual((await readState()).packageScripts[script], {
        owner: "project",
        calaveraValue: everyScript[script],
      });
    }

    const second = await dryRunJSON();
    assert.deepEqual(second.keptScripts, []);
    assert.deepEqual(ofKind(second.projectInspection.findings, "project-owned-package-script"), []);
  });
});

test("a project-owned script set by hand to Calavera's value is Calavera's again, and nothing is named", async () => {
  await inProject({ recipe: unmanagedRecipe }, async () => {
    await applyJSON();
    await editScripts((current) => {
      current.knip = "knip --production";
    });
    await applyJSON();
    assert.equal((await readState()).packageScripts.knip.owner, "project");
    await editScripts((current) => {
      current.knip = "knip";
    });

    const dryRun = await dryRunJSON();
    assert.deepEqual(dryRun.keptScripts, []);
    assert.deepEqual(ofKind(dryRun.projectInspection.findings, "project-owned-package-script"), []);

    await applyJSON();
    assert.deepEqual((await readState()).packageScripts.knip, {
      owner: "calavera",
      calaveraValue: "knip",
    });
  });
});

test("a recipe change that alters Calavera's value for a project-owned script keeps it and names it again with the new value", async () => {
  const withHtml = buildRecipe("default", ["stylelint", "knip", "html-validate"], "npm");
  await inProject({ recipe: withHtml }, async () => {
    await applyJSON();
    await editScripts((current) => {
      current.quality = "npm run knip && npm test";
    });
    await applyJSON();
    // Nothing new: the record already holds Calavera's value.
    assert.deepEqual((await dryRunJSON()).keptScripts, []);

    await writeFile("calavera.config.json", json(unmanagedRecipe));
    const dryRun = await dryRunJSON();
    assert.deepEqual(dryRun.keptScripts, [
      { script: "quality", value: "npm run knip && npm test", calaveraValue: unmanagedQuality },
    ]);
    assert.equal(
      ofKind(dryRun.projectInspection.findings, "project-owned-package-script")[0]?.message,
      keptMessage("quality", "npm run knip && npm test", unmanagedQuality),
    );

    await applyJSON();
    assert.equal((await scripts()).quality, "npm run knip && npm test");
    assert.deepEqual((await readState()).packageScripts.quality, {
      owner: "project",
      calaveraValue: unmanagedQuality,
    });
    assert.deepEqual((await dryRunJSON()).keptScripts, []);
  });
});

test("a deleted project-owned script is written again, recorded as Calavera's, and named once, on its add line", async () => {
  await inProject({ recipe: unmanagedRecipe }, async () => {
    await applyJSON();
    await editScripts((current) => {
      current.knip = "knip --production";
    });
    await applyJSON();
    await editScripts((current) => {
      delete current.knip;
    });

    const dryRun = await dryRunJSON();
    assert.deepEqual(dryRun.keptScripts, []);
    assert.deepEqual(
      dryRun.scriptChanges.filter(({ script }) => script === "knip"),
      [{ script: "knip", value: "knip" }],
    );
    const lines = await dryRunLines();
    assert.deepEqual(
      lines.filter((line) => /\bscript knip\b/.test(line)),
      ['Would add script knip: "knip"'],
    );

    await applyJSON();
    assert.equal((await scripts()).knip, "knip");
    assert.deepEqual((await readState()).packageScripts.knip, {
      owner: "calavera",
      calaveraValue: "knip",
    });
  });
});

test("the flag hands back a script with no record, and the warning quotes each value", async () => {
  const hostile = "knip \u001b[31m--production‮";
  const escaped = "knip \\u001b[31m--production\\u202e";
  await inProject({ recipe: unmanagedRecipe, scripts: { knip: hostile } }, async () => {
    const dryRun = await dryRunJSON(["--reown-package-script", "knip"]);
    const message = `package.json script knip is "${escaped}", not Calavera's "knip"; apply will replace it with Calavera's value, so your value is lost unless you save a copy first.`;

    assert.deepEqual(
      ofKind(dryRun.projectInspection.findings, "package-script-reown").map(
        ({ script, message: text }) => ({ script, message: text }),
      ),
      [{ script: "knip", message }],
    );
    assert.deepEqual(ofKind(dryRun.projectInspection.findings, "project-owned-package-script"), []);
    assert.deepEqual(
      dryRun.scriptChanges.find(({ script }) => script === "knip"),
      { script: "knip", value: "knip", previous: hostile },
    );

    const lines = await dryRunLines(["--reown-package-script", "knip"]);
    assert.equal(lines.filter((line) => line === `Inspection warning: ${message}`).length, 1);
    assert.ok(lines.includes(`Would change script knip from "${escaped}" to "knip"`));
    assert.equal(lines.join("\n").includes("\u001b"), false);

    await applyJSON(["--reown-package-script", "knip"]);
    assert.equal((await scripts()).knip, "knip");
    assert.deepEqual((await readState()).packageScripts.knip, {
      owner: "calavera",
      calaveraValue: "knip",
    });
  });
});

test("--reown-package-script repeats, and --reown-package-scripts takes a comma-separated list", async () => {
  await inProject(
    {
      recipe: unmanagedRecipe,
      scripts: { knip: "own knip", "lint:styles": "own lint", quality: "own quality" },
    },
    async () => {
      const handBack = [
        "--reown-package-script",
        "knip",
        "--reown-package-scripts",
        "lint:styles,quality",
      ];
      const dryRun = await dryRunJSON(handBack);
      assert.deepEqual(
        ofKind(dryRun.projectInspection.findings, "package-script-reown").map(
          ({ script }) => script,
        ),
        ["lint:styles", "knip", "quality"],
      );

      await applyJSON(handBack);
      const after = await scripts();
      assert.equal(after.knip, "knip");
      assert.equal(after["lint:styles"], lintStyles);
      assert.equal(after.quality, unmanagedQuality);
    },
  );
});

test("a name the plan does not write stops inspect_project, the dry run, and apply, before anything is written", async () => {
  await inProject({ recipe: unmanagedRecipe, scripts: { knip: "own knip" } }, async () => {
    const message =
      'Calavera cannot hand back package.json script "knipp", because this recipe does not write it. The scripts it writes are: lint:styles, lint:styles:fix, knip, quality.';
    const inspection = await callMcpTool("inspect_project", {
      recipe: unmanagedRecipe,
      reownPackageScripts: ["knipp"],
    });
    assert.deepEqual(
      ofKind(inspection.findings, "package-script-reown-unknown").map(
        ({ severity, script, message: text }) => ({ severity, script, message: text }),
      ),
      [{ severity: "error", script: "knipp", message }],
    );

    const before = await readFile("package.json", "utf8");
    for (const args of [
      ["apply", "--dry-run", "--reown-package-script", "knipp"],
      ["apply", "--json", "--no-install", "--reown-package-script", "knipp"],
    ]) {
      await assert.rejects(
        execFileAsync(process.execPath, [cliPath, ...args]),
        (error) => {
          assert.match(
            `${error.stdout}${error.stderr}`,
            /cannot hand back package\.json script \\?"knipp\\?"/,
          );
          return true;
        },
        args.join(" "),
      );
    }
    await assert.rejects(
      callMcpTool("dry_run_apply", { recipe: unmanagedRecipe, reownPackageScripts: ["knipp"] }),
      new RegExp(message.replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")),
    );
    assert.equal(await readFile("package.json", "utf8"), before);
    await assert.rejects(readFile(".calavera/state.json", "utf8"), { code: "ENOENT" });
  });
});

test("handing back the new name of a blocked rename says why it is not written, with the rename's remedy", async () => {
  await inProject({ recipe: unmanagedRecipe }, async () => {
    await applyJSON();
    await editScripts((current) => {
      current.lint = current["lint:styles"];
      current["lint:styles"] = "stylelint src";
    });

    const inspection = await callMcpTool("inspect_project", {
      recipe: unmanagedRecipe,
      reownPackageScripts: ["lint:styles"],
    });
    assert.deepEqual(
      ofKind(inspection.findings, "package-script-reown-unknown").map(({ message }) => message),
      [
        'Calavera cannot hand back package.json script "lint:styles", because this recipe does not write lint:styles while package.json defines "lint" with a value Calavera wrote and "lint:styles" with a value of your own. Rename or remove your "lint:styles" and apply again to complete the rename.',
      ],
    );
  });
});

// Settled 2026-12-01 on #624, following ADR-0013's intent and C8: a lint:styles of the person's
// blocks the rename whatever its type, so apply keeps both scripts, as the dry run says.
for (const own of [42, null]) {
  for (const order of ["before", "after"]) {
    test(`a lint:styles of ${JSON.stringify(own)} ${order} lint blocks the ADR-0013 rename, so apply keeps both scripts as the dry run says`, async () => {
      await inProject({ recipe: unmanagedRecipe }, async () => {
        await applyJSON();
        const manifest = JSON.parse(await readFile("package.json", "utf8"));
        const { "lint:styles": calaveraLint, ...others } = manifest.scripts;
        manifest.scripts =
          order === "before"
            ? { "lint:styles": own, lint: calaveraLint, ...others }
            : { lint: calaveraLint, ...others, "lint:styles": own };
        await writeFile("package.json", json(manifest));
        const expected = { ...manifest.scripts };

        const dryRun = await dryRunJSON();
        const planned = dryRun.changes.find(({ path }) => path === "package.json");
        assert.equal(planned.renamedScripts, undefined, JSON.stringify(planned));
        assert.deepEqual(
          ofKind(dryRun.projectInspection.findings, "legacy-package-script-conflict").length,
          1,
        );
        const lines = await dryRunLines();
        assert.deepEqual(
          lines.filter((line) => line.startsWith("Would rename script")),
          [],
        );

        await applyJSON();

        assert.deepEqual(await scripts(), expected);
        // ADR-0025, Decision 4: the plan does not write lint:styles, and its calavera entry holds
        // another value, so the entry becomes the project's.
        assert.deepEqual((await readState()).packageScripts["lint:styles"], { owner: "project" });
      });
    });
  }
}

test("under a package-manager override, the dry run's findings match apply's writes: a quality with no record that holds this release's value is Calavera's", async () => {
  const pnpmQuality = "pnpm lint:styles && pnpm knip";
  await inProject({ recipe: unmanagedRecipe, scripts: { quality: pnpmQuality } }, async () => {
    const override = ["--package-manager", "pnpm"];
    const dryRun = await dryRunJSON(override);

    assert.deepEqual(dryRun.keptScripts, []);
    assert.deepEqual(ofKind(dryRun.projectInspection.findings, "project-owned-package-script"), []);
    assert.equal(
      dryRun.scriptChanges.some(({ script }) => script === "quality"),
      false,
    );

    await applyJSON(override);
    assert.equal((await scripts()).quality, pnpmQuality);
    assert.deepEqual((await readState()).packageScripts.quality, {
      owner: "calavera",
      calaveraValue: pnpmQuality,
    });
  });
});

test("the hand-back command keeps a --package-manager override and a recipe path that is not the default", async () => {
  await inProject(
    {
      recipe: unmanagedRecipe,
      scripts: { knip: "own knip" },
      files: { "recipes/web.json": json(unmanagedRecipe) },
    },
    async () => {
      const dryRun = await dryRunJSON([
        "--package-manager",
        "pnpm",
        "--config",
        "recipes/web.json",
      ]);
      assert.equal(
        ofKind(dryRun.projectInspection.findings, "project-owned-package-script")[0]?.message,
        keptMessage(
          "knip",
          "own knip",
          "knip",
          " --package-manager pnpm --config recipes/web.json",
        ),
      );
    },
  );
});

test("apply converts a qualityScript that holds the project's value, so a new quality value replaces it", async () => {
  await inProject(
    { recipe: buildRecipe("default", ["stylelint", "knip", "html-validate"], "npm") },
    async () => {
      await applyJSON();
      const written = (await scripts()).quality;
      // A state file as 7.0.0 to 7.0.1 wrote it.
      await editState((state) => {
        delete state.packageScripts;
        state.qualityScript = written;
      });
      await writeFile("calavera.config.json", json(unmanagedRecipe));

      const dryRun = await dryRunJSON();
      assert.deepEqual(dryRun.keptScripts, []);
      assert.deepEqual(
        dryRun.scriptChanges.find(({ script }) => script === "quality"),
        { script: "quality", value: unmanagedQuality, previous: written },
      );
    },
  );
});

// ADR-0025, Decision 3: the four facts that prove a release from 2.3.0 to 4.1.0 made the last
// apply that selected html-validate. Each case removes one, and the value is then kept.
const htmlRecipe = buildRecipe("minimal", ["html-validate"], "npm");
const earlierLintHtml = 'html-validate "**/*.html"';
const lintHtml = everyScript["lint:html"];
const state410 = () => ({
  version: 1,
  profile: "minimal",
  integrations: ["html-validate"],
  files: [".htmlvalidate.json", ".htmlvalidateignore"],
  managedFiles: [
    { path: ".htmlvalidate.json", hash: "0".repeat(64) },
    { path: ".htmlvalidateignore", hash: "0".repeat(64) },
  ],
  aiArtifacts: [],
});

test("a lint:html that releases 2.3.0 to 4.1.0 wrote is Calavera's when the state proves that such a release made the last apply", async () => {
  await inProject({ recipe: htmlRecipe, scripts: { "lint:html": earlierLintHtml } }, async () => {
    await writeState(state410());
    const dryRun = await dryRunJSON();

    assert.deepEqual(dryRun.keptScripts, []);
    assert.deepEqual(
      dryRun.scriptChanges.find(({ script }) => script === "lint:html"),
      { script: "lint:html", value: lintHtml, previous: earlierLintHtml },
    );
    await applyJSON();
    assert.equal((await scripts())["lint:html"], lintHtml);
    assert.deepEqual((await readState()).packageScripts["lint:html"], {
      owner: "calavera",
      calaveraValue: lintHtml,
    });
  });
});

test("the proven lint:html value counts only under lint:html, so another script that holds it stays the person's", async () => {
  const recipe = buildRecipe("minimal", ["html-validate", "knip"], "npm");
  await inProject(
    { recipe, scripts: { "lint:html": earlierLintHtml, knip: earlierLintHtml } },
    async () => {
      await writeState({ ...state410(), integrations: ["html-validate", "knip"] });
      const dryRun = await dryRunJSON();

      assert.deepEqual(dryRun.keptScripts, [
        { script: "knip", value: earlierLintHtml, calaveraValue: "knip" },
      ]);
      assert.ok(dryRun.scriptChanges.some(({ script }) => script === "lint:html"));
    },
  );
});

const failedFacts = [
  {
    name: "the state shows no earlier apply",
    state: () => ({ ...state410(), profile: undefined }),
  },
  {
    name: "the state's integrations do not hold html-validate",
    state: () => ({ ...state410(), integrations: [] }),
  },
  {
    name: "the state records scripts/lint-html.mjs, as 5.0.0 and later leave it",
    state: () => {
      const state = state410();
      state.files.push("scripts/lint-html.mjs");
      state.managedFiles.push({ path: "scripts/lint-html.mjs", hash: "0".repeat(64) });
      return state;
    },
  },
  {
    name: "scripts/lint-html.mjs is on disk",
    state: state410,
    // Calavera's own wrapper, so apply accepts the file (a different file is a hard stop).
    files: {
      "scripts/lint-html.mjs": readFileSync(
        fileURLToPath(new URL("../src/templates/lint-html.mjs", import.meta.url)),
        "utf8",
      ),
    },
  },
  {
    name: "the state does not record .htmlvalidate.json",
    state: () => {
      const state = state410();
      state.files = [".htmlvalidateignore"];
      state.managedFiles = state.managedFiles.filter(({ path }) => path !== ".htmlvalidate.json");
      return state;
    },
  },
  {
    name: "the state has aiWiring, as 6.0.0 and later write",
    state: () => ({ ...state410(), aiWiring: [] }),
  },
  {
    name: "the state has qualityScript, as 7.0.0 and later write",
    state: () => ({ ...state410(), qualityScript: null }),
  },
  {
    name: "the state has packageScripts",
    state: () => ({ ...state410(), packageScripts: {} }),
  },
];

for (const { name, state, files } of failedFacts) {
  test(`a lint:html that releases 2.3.0 to 4.1.0 wrote is kept when ${name}`, async () => {
    await inProject(
      { recipe: htmlRecipe, scripts: { "lint:html": earlierLintHtml }, files },
      async () => {
        await writeState(state());
        const dryRun = await dryRunJSON();

        assert.deepEqual(dryRun.keptScripts, [
          { script: "lint:html", value: earlierLintHtml, calaveraValue: lintHtml },
        ]);
        await applyJSON();
        assert.equal((await scripts())["lint:html"], earlierLintHtml);
      },
    );
  });
}

test("the react:doctor scripts 1.0.1 to 2.0.6 wrote are kept, even in a state that records .calavera/run-if-files.mjs", async () => {
  const reactRecipe = buildRecipe("default", ["react-doctor"], "npm");
  const earlier = {
    "react:doctor":
      'node .calavera/run-if-files.mjs "React" "js,jsx,ts,tsx" -- react-doctor --offline',
    "react:doctor:diff":
      'node .calavera/run-if-files.mjs "React" "js,jsx,ts,tsx" -- react-doctor --offline --diff',
  };
  await inProject({ recipe: reactRecipe, scripts: earlier }, async () => {
    // As 2.0.6 left the state: no record that a later release wrote.
    await writeState({
      version: 1,
      profile: "default",
      integrations: ["react-doctor"],
      files: [".calavera/run-if-files.mjs"],
      managedFiles: [{ path: ".calavera/run-if-files.mjs", hash: "0".repeat(64) }],
      aiArtifacts: [],
    });
    const dryRun = await dryRunJSON();

    assert.deepEqual(
      dryRun.keptScripts.map(({ script }) => script),
      ["react:doctor", "react:doctor:diff"],
    );
    await applyJSON();
    assert.deepEqual(
      {
        "react:doctor": (await scripts())["react:doctor"],
        "react:doctor:diff": (await scripts())["react:doctor:diff"],
      },
      earlier,
    );
  });
});

test("a project-owned quality is named again, with the reason it fails, once a completed rename removes the lint it runs", async () => {
  const lintQuality = "npm run lint && npm run knip";
  await inProject({ recipe: unmanagedRecipe }, async () => {
    await applyJSON();
    // A blocked ADR-0013 rename: lint holds the value Calavera wrote, lint:styles the person's.
    await editScripts((current) => {
      current.lint = current["lint:styles"];
      current["lint:styles"] = "stylelint src";
      current.quality = lintQuality;
    });
    await editState((state) => {
      delete state.packageScripts;
    });

    const blocked = await dryRunJSON();
    assert.deepEqual(
      ofKind(blocked.projectInspection.findings, "project-owned-package-script").map(
        ({ message }) => message,
      ),
      [keptMessage("quality", lintQuality, unmanagedQuality)],
    );
    await applyJSON();
    assert.deepEqual((await dryRunJSON()).keptScripts, []);

    // The person removes their lint:styles, as legacy-package-script-conflict says, so the rename
    // completes and lint goes, while Calavera's quality value is unchanged.
    await editScripts((current) => {
      delete current["lint:styles"];
    });
    const renamed = await dryRunJSON();
    assert.deepEqual(renamed.changes.find(({ path }) => path === "package.json").renamedScripts, [
      { from: "lint", to: "lint:styles" },
    ]);
    assert.deepEqual(
      ofKind(renamed.projectInspection.findings, "project-owned-package-script").map(
        ({ message }) => message,
      ),
      [
        keptMessage("quality", lintQuality, unmanagedQuality).replace(
          " To replace it",
          ' It runs "lint", which package.json no longer defines after this apply, so quality fails until you replace it. To replace it',
        ),
      ],
    );
  });
});

test("the shorty-pants case of #703: knip and lint:html are kept, and the lint:styles scripts that hold today's values are unchanged", async () => {
  const recipe = buildRecipe("default", ["stylelint", "knip", "html-validate"], "npm");
  const ownKnip = "knip --config knip.config.ts --tsConfig tsconfig.build.json";
  const ownLintHtml = 'html-validate "web/**/*.html"';
  await inProject({ recipe }, async () => {
    await applyJSON();
    await editScripts((current) => {
      current.knip = ownKnip;
      current["lint:html"] = ownLintHtml;
    });
    // As 7.0.1 left the state: qualityScript, and no packageScripts.
    const quality = (await scripts()).quality;
    await editState((state) => {
      delete state.packageScripts;
      state.qualityScript = quality;
    });

    const dryRun = await dryRunJSON();
    assert.deepEqual(
      dryRun.keptScripts.map(({ script }) => script),
      ["knip", "lint:html"],
    );
    assert.deepEqual(dryRun.scriptChanges, []);

    await applyJSON();
    const after = await scripts();
    assert.equal(after.knip, ownKnip);
    assert.equal(after["lint:html"], ownLintHtml);
    assert.equal(after["lint:styles"], lintStyles);
    assert.equal(after["lint:styles:fix"], lintStylesFix);
  });
});

test("the dry run and the apply summary each name a kept script on one line, and a hand-back replaces that line with its warning", async () => {
  await inProject({ recipe: unmanagedRecipe, scripts: { knip: "own knip" } }, async () => {
    const kept = `Inspection warning: ${keptMessage("knip", "own knip", "knip")}`;
    // The lines that name the script, not the knip package or its config file.
    assert.deepEqual(
      (await dryRunLines()).filter((line) => line.includes("script knip")),
      [kept],
    );
    const applyLines = (await cli(["apply", "--no-install", "--yes"]))
      .split("\n")
      .map((line) => line.trim());
    assert.deepEqual(
      applyLines.filter((line) => line.includes("script knip")),
      [kept],
    );

    await editScripts((current) => {
      current.knip = "own knip again";
    });
    const handBack = await dryRunLines(["--reown-package-script", "knip"]);
    assert.deepEqual(
      handBack.filter((line) => line.startsWith("Inspection warning: package.json script knip")),
      [
        `Inspection warning: package.json script knip is "own knip again", not Calavera's "knip"; apply will replace it with Calavera's value, so your value is lost unless you save a copy first.`,
      ],
    );
    assert.ok(handBack.includes('Would change script knip from "own knip again" to "knip"'));
  });
});

// ADR-0025, Decision 5: every description of the hand-back says that the person's value is
// replaced and lost unless they save a copy, in the words of the reownManagedFiles counterparts.
test("--help documents --reown-package-script and says the person's value is lost", () => {
  assert.match(
    formatHelp(),
    /--reown-package-script <name>\n {23}Replace a package\.json script Calavera keeps as your own\n {23}with Calavera's value; your value is lost unless you save\n {23}a copy first\n/,
  );
});

test("the MCP reownPackageScripts input says apply replaces the value and the user's value is lost", async () => {
  const description = recipeToolInputDescriptions.reownPackageScripts;

  assert.match(description, /replaces each script's current value/);
  assert.match(description, /the user's value is lost unless they saved a copy first/);

  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createMcpServer();
  const client = new Client({ name: "calavera-test-client", version: "1.0.0" });
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const { tools } = await client.listTools();
    for (const tool of ["inspect_project", "dry_run_apply", "apply_recipe"]) {
      const input = tools.find(({ name }) => name === tool)?.inputSchema;
      assert.deepEqual(
        input?.properties?.reownPackageScripts,
        { type: "array", items: { type: "string" }, description },
        `${tool} takes reownPackageScripts`,
      );
    }
  } finally {
    await client.close();
    await server.close();
  }
});

for (const { source, url } of bundledSkillCopies) {
  test(`the bundled Calavera skill at ${source} says reownPackageScripts replaces the user's value`, async () => {
    const skill = await readFile(url, "utf8");
    const guidance = skill.split("\n").filter((line) => line.includes("`reownPackageScripts`"));

    assert.equal(guidance.length, 1, `${source} should describe reownPackageScripts on one line`);
    assert.match(guidance[0], /only after the user explicitly approves losing their own value/);
    assert.match(guidance[0], /value is lost unless they save a copy first/);
    assert.match(guidance[0], /[Nn]ever use it to keep a script/);
    assert.match(skill, /`keptScripts`/);
  });
}

test("a script the person edits while apply waits at a prompt is classified as it is when apply plans the scripts", async () => {
  // ADR-0025, Decision 6: the classification reads package.json after the prompts, so the dry run
  // names the edit instead of planning over a value it never showed.
  await using fixture = await copyReleaseFixture("library");
  const recipe = buildRecipe("minimal", ["stryker"], "pnpm");
  const originalDirectory = process.cwd();
  const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
  process.chdir(fixture.root);
  Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
  try {
    const result = await applyRecipeObject(structuredClone(recipe), {
      dryRun: true,
      noInstall: true,
      askForTestRunner: {
        testRunner: async () => {
          await editScripts((current) => {
            current["test:mutation"] = "stryker run --incremental";
          });
          return "vitest";
        },
        testFiles: async () => [],
      },
    });
    assert.deepEqual(result.keptScripts, [
      { script: "test:mutation", value: "stryker run --incremental", calaveraValue: "stryker run" },
    ]);
    assert.equal(
      result.scriptChanges.some(({ script }) => script === "test:mutation"),
      false,
    );
  } finally {
    process.chdir(originalDirectory);
    if (original) Object.defineProperty(process.stdin, "isTTY", original);
    else delete (/** @type {any} */ (process.stdin).isTTY);
  }
});

/**
 * Runs `callback` in `sub/`, a folder with the recipe and no package.json, below a plain Vite
 * project whose package.json holds `scripts`, as the manifest choice tests build it.
 *
 * @param {Record<string, unknown>} scripts
 * @param {(root: string) => Promise<void>} callback
 */
async function belowAnAncestor(scripts, callback) {
  await using fixture = await createTemporaryFixture("ownership-ancestor", {
    "package.json": json({
      ...plainViteManifest,
      scripts: { ...plainViteManifest.scripts, ...scripts },
    }),
    "sub/calavera.config.json": json(unmanagedRecipe),
  });
  await mkdir(`${fixture.root}/.git`);
  const originalDirectory = process.cwd();
  process.chdir(`${fixture.root}/sub`);
  try {
    await callback(fixture.root);
  } finally {
    process.chdir(originalDirectory);
  }
}

test("under apply-at-ancestor, the dry run's hand-back command keeps the choice, and the completed apply's runs in the ancestor (ADR-0025)", async () => {
  await belowAnAncestor({ knip: "own knip" }, async (root) => {
    const choice = ["--manifest-choice", "apply-at-ancestor"];
    const dryRun = await dryRunJSON(choice);
    const dryRunCommand =
      "npm create project-calavera apply -- --reown-package-script knip --manifest-choice apply-at-ancestor";
    assert.equal(
      ofKind(dryRun.projectInspection.findings, "project-owned-package-script")[0]?.message,
      keptMessage("knip", "own knip", "knip", " --manifest-choice apply-at-ancestor"),
    );

    const applied = await applyJSON(choice);
    const finding = ofKind(applied.projectInspection.findings, "project-owned-package-script")[0];
    const appliedCommand =
      "cd .. && npm create project-calavera apply -- --reown-package-script knip --config sub/calavera.config.json";
    assert.ok(finding?.message.endsWith(`run: ${appliedCommand}`), finding?.message);
    assert.ok(!finding?.message.includes(dryRunCommand));

    // The printed command works from here: it hands knip back in the ancestor.
    await execFileAsync("sh", [
      "-c",
      appliedCommand.replace(
        "npm create project-calavera apply --",
        `"${process.execPath}" "${cliPath}" apply --no-install --yes`,
      ),
    ]);
    assert.equal(JSON.parse(await readFile(`${root}/package.json`, "utf8")).scripts.knip, "knip");
  });
});

test("a name the plan does not write stops create-here and apply-at-ancestor before anything is written", async () => {
  for (const choice of ["create-here", "apply-at-ancestor"]) {
    await belowAnAncestor({}, async (root) => {
      const before = await readFile(`${root}/package.json`, "utf8");
      await assert.rejects(
        execFileAsync(process.execPath, [
          cliPath,
          "apply",
          "--no-install",
          "--yes",
          "--manifest-choice",
          choice,
          "--reown-package-script",
          "knipp",
        ]),
        (error) => {
          assert.match(`${error.stdout}${error.stderr}`, /cannot hand back package\.json script/);
          return true;
        },
        choice,
      );
      assert.equal(await readFile(`${root}/package.json`, "utf8"), before, choice);
      await assert.rejects(readFile("package.json", "utf8"), { code: "ENOENT" }, choice);
      await assert.rejects(readFile(`${root}/.calavera/state.json`, "utf8"), { code: "ENOENT" });
      await assert.rejects(readFile(".calavera/state.json", "utf8"), { code: "ENOENT" });
    });
  }
});

test("dry_run_apply with an absolute recipe path prints the hand-back command with the path from the project", async () => {
  await inProject(
    {
      recipe: unmanagedRecipe,
      scripts: { knip: "own knip" },
      files: { "recipes/web.json": json(unmanagedRecipe) },
    },
    async () => {
      const response = await callMcpTool("dry_run_apply", {
        recipe: unmanagedRecipe,
        packageManager: "pnpm",
        config: `${process.cwd()}/recipes/web.json`,
      });
      assert.equal(
        ofKind(response.result.projectInspection.findings, "project-owned-package-script")[0]
          ?.message,
        keptMessage(
          "knip",
          "own knip",
          "knip",
          " --package-manager pnpm --config recipes/web.json",
        ),
      );
    },
  );
});

/** The hand-back command a finding prints, after its "run: ". @param {{ message: string }[]} findings */
function printedHandBack(findings) {
  const message = ofKind(findings, "project-owned-package-script")[0]?.message ?? "";
  return message.slice(message.indexOf("run: ") + "run: ".length);
}

/**
 * Runs a printed hand-back command as printed, from the working directory, through this
 * repository's CLI instead of the published package, without an install or a prompt.
 *
 * @param {string} command
 */
async function runPrinted(command) {
  assert.match(command, /npm create project-calavera apply -- /);
  return execFileAsync("sh", [
    "-c",
    command.replace(
      "npm create project-calavera apply --",
      `"${process.execPath}" "${cliPath}" apply --no-install --yes`,
    ),
  ]);
}

// Review of PR #1445: every hand-back command runs as printed (ADR-0025, Decision 6).
test("a dry run with --config outside the project prints a hand-back command that names that recipe, and it runs as printed", async () => {
  await using fixture = await createTemporaryFixture("ownership-outside", {
    "project/package.json": json({ name: "ownership", scripts: { knip: "own knip" } }),
    "recipes/web.json": json(unmanagedRecipe),
  });
  const originalDirectory = process.cwd();
  process.chdir(`${fixture.root}/project`);
  try {
    const dryRun = await dryRunJSON(["--config", "../recipes/web.json"]);
    const command = printedHandBack(dryRun.projectInspection.findings);
    assert.equal(
      command,
      "npm create project-calavera apply -- --reown-package-script knip --config ../recipes/web.json",
    );

    await runPrinted(command);
    assert.equal((await scripts()).knip, "knip");
  } finally {
    process.chdir(originalDirectory);
  }
});

test("under apply-at-ancestor, the CLI dry run's hand-back command runs as printed", async () => {
  await belowAnAncestor({ knip: "own knip" }, async (root) => {
    const dryRun = await dryRunJSON(["--manifest-choice", "apply-at-ancestor"]);

    await runPrinted(printedHandBack(dryRun.projectInspection.findings));
    assert.equal(JSON.parse(await readFile(`${root}/package.json`, "utf8")).scripts.knip, "knip");
  });
});

test("under apply-at-ancestor, MCP dry_run_apply and apply_recipe print the command that runs where apply_recipe wrote the recipe", async () => {
  await belowAnAncestor({ knip: "own knip" }, async (root) => {
    // An agent passes the recipe as an object, so no recipe file exists below the ancestor.
    await rm("calavera.config.json");
    const input = { recipe: unmanagedRecipe, manifestChoice: "apply-at-ancestor" };

    const dryRun = await callMcpTool("dry_run_apply", input);
    const applied = await callMcpTool("apply_recipe", { ...input, noInstall: true });
    const command = printedHandBack(applied.result.projectInspection.findings);

    assert.equal(applied.configWritten, `${root}/calavera.config.json`);
    assert.equal(
      command,
      "cd .. && npm create project-calavera apply -- --reown-package-script knip",
    );
    // The approved dry run gave the same command, which runs once apply_recipe has written the recipe.
    assert.equal(printedHandBack(dryRun.result.projectInspection.findings), command);
    await runPrinted(command);
    assert.equal(JSON.parse(await readFile(`${root}/package.json`, "utf8")).scripts.knip, "knip");
  });
});

test("under apply-at-ancestor, an apply that recorded a typed answer prints a command that reads the recipe with that answer", async () => {
  // Stryker needs a project that Vite+ manages.
  await belowAnAncestor({ knip: "own knip" }, async (root) => {
    const manifest = JSON.parse(await readFile(`${root}/package.json`, "utf8"));
    manifest.devDependencies = { ...manifest.devDependencies, "vite-plus": "1.0.0" };
    await writeFile(`${root}/package.json`, json(manifest));
    await writeVitePlusFormatter(root);
    const strykerRecipe = buildRecipe("default", ["stylelint", "knip", "stryker"], "npm");
    await writeFile("calavera.config.json", json(strykerRecipe));
    const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
    Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
    let result;
    try {
      result = await applyRecipe({
        command: "apply",
        config: "calavera.config.json",
        manifestChoice: "apply-at-ancestor",
        noInstall: true,
        json: false,
        assumeYes: false,
        reownManagedFiles: [],
        reownPackageScripts: [],
        askForTestRunner: { testRunner: async () => "node:test", testFiles: async () => [] },
      });
    } finally {
      if (original) Object.defineProperty(process.stdin, "isTTY", original);
      else delete (/** @type {any} */ (process.stdin).isTTY);
    }
    const ancestorRecipe = JSON.parse(await readFile(`${root}/calavera.config.json`, "utf8"));
    assert.equal(ancestorRecipe.integrationOptions?.stryker?.testRunner, "node:test");
    const strykerConfig = await readFile(`${root}/stryker.config.json`, "utf8");
    const command = printedHandBack(result.projectInspection.findings);

    assert.equal(
      command,
      "cd .. && npm create project-calavera apply -- --reown-package-script knip",
    );
    await runPrinted(command);
    assert.equal(JSON.parse(await readFile(`${root}/package.json`, "utf8")).scripts.knip, "knip");
    // The hand-back run planned with the answer, so it left the test runner as it was.
    assert.equal(await readFile(`${root}/stryker.config.json`, "utf8"), strykerConfig);
  });
});
