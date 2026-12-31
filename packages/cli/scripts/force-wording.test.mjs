// #1167 and #1600 (ADR-0031): `--force`, and the MCP input `force`, lets apply overwrite a file that
// holds local edits with Calavera's contents. Every description of it must say that the person's
// version is replaced and lost unless they saved it, and none may present it as a way to keep the
// edit, because the C8 rule is that local edits are preserved.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { listingViolations, namedItems } from "../../../scripts/rehearsal-checks.mjs";
import { applySummaryLines } from "../src/apply-summary.js";
import { applyRecipeObject, formatHelp } from "../src/index.js";
import { buildRecipe, recipeToolInputDescriptions } from "../src/recipe.js";
import { bundledSkillCopies } from "./bundled-skill-copies.mjs";
import { startManaged } from "./project-snapshot.mjs";

// Wording that reads as keeping the current contents.
const KEEPS_EDIT =
  /approved managed-file baseline|\bas approved\b|\bas the baseline\b|intentional local state/;

/**
 * Applies a stylelint recipe in a managed project, edits the recorded `.stylelintrc.json`, and runs
 * `body` in the project.
 *
 * @param {() => Promise<void>} body
 */
async function withEditedManagedFile(body) {
  const originalDirectory = process.cwd();
  const projectDirectory = await mkdtemp(join(tmpdir(), "calavera-force-wording-"));

  try {
    process.chdir(projectDirectory);
    await writeFile("package.json", `${JSON.stringify({ scripts: {} }, null, 2)}\n`);
    await startManaged();
    await applyRecipeObject(buildRecipe("default", ["stylelint"], "npm"), {
      json: true,
      noInstall: true,
      assumeYes: true,
    });
    const installed = JSON.parse(await readFile(".stylelintrc.json", "utf8"));
    await writeFile(".stylelintrc.json", `${JSON.stringify(installed, null, 4)}\n`);
    await body();
  } finally {
    process.chdir(originalDirectory);
    await rm(projectDirectory, { recursive: true, force: true });
  }
}

const nextRecipe = () =>
  buildRecipe("default", ["stylelint", "stylelint-standard", "stylelint-order"], "npm");

test("the dry run's managed-file-overwrite warning says apply replaces the edited file, and the summary line names only that file", async () => {
  await withEditedManagedFile(async () => {
    const dryRun = await applyRecipeObject(nextRecipe(), {
      dryRun: true,
      json: true,
      noInstall: true,
      assumeYes: true,
      force: true,
    });
    const message =
      ".stylelintrc.json has local edits relative to Calavera state; apply will replace its current contents with Calavera's, so the edits are lost unless you save a copy first.";
    const warning = dryRun.projectInspection.findings.find(
      ({ kind }) => kind === "managed-file-overwrite",
    );
    assert.equal(warning?.message, message);

    const output = applySummaryLines(dryRun, { noInstall: true })
      .map(({ text }) => text)
      .join("\n");
    assert.equal(output.split("\n").filter((line) => line === `  ${message}`).length, 1, output);
    assert.doesNotMatch(output, KEEPS_EDIT);
    // The warning line names the file it is about and no other planned item. Other inspection
    // findings in this output repeated `.stylelintrc.json` and `stylelint` before this change, so
    // the whole output is not checked for duplicates here.
    for (const item of namedItems(JSON.parse(JSON.stringify(dryRun)))) {
      if (item !== ".stylelintrc.json") {
        // `listingViolations` matches whole names, so `stylelint` inside `.stylelintrc.json` does not
        // count; it reports an item the line does not name as printed 0 times.
        assert.deepEqual(
          listingViolations(message, [item]),
          [`${item} is printed 0 times`],
          `the warning also names ${item}`,
        );
      }
    }
  });
});

test("--help says --force replaces your version, and that it is lost", () => {
  const help = formatHelp();

  assert.match(
    help,
    /--force {14}With apply, update, or init --apply: replace the managed\n {23}files, AI artifacts, and package\.json scripts that apply\n {23}would otherwise stop on or keep as your own\. Your version\n {23}is lost unless you save a copy first; --dry-run --force\n {23}lists each one\n/,
  );
  assert.doesNotMatch(help, KEEPS_EDIT);
});

test("the MCP force input says the user's version is lost, and to ask before using it", () => {
  const description = recipeToolInputDescriptions.force;

  assert.match(description, /user's version of each is lost unless they save a copy first/);
  assert.match(description, /only after the user has seen that list and agreed to lose each item/);
  assert.match(description, /Never use it to keep an edit/);
  assert.doesNotMatch(description, KEEPS_EDIT);
});

for (const { source, url } of bundledSkillCopies) {
  test(`the bundled Calavera skill at ${source} says force replaces the user's version`, async () => {
    const skill = await readFile(url, "utf8");
    const guidance = skill.split("\n").filter((line) => line.startsWith("Use `force`"));

    assert.equal(guidance.length, 1, `${source} should describe force in one paragraph`);
    assert.match(guidance[0], /only after the user explicitly approves losing each item/);
    assert.match(guidance[0], /version is lost unless they save a copy first/);
    assert.match(guidance[0], /only after the user agrees to lose every item/);
    assert.match(guidance[0], /[Nn]ever use it to keep an edit/);
    assert.doesNotMatch(guidance[0], KEEPS_EDIT);
    assert.match(skill, /`keptScripts`/);
  });
}
