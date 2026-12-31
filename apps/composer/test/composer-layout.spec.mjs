import { readFile } from "node:fs/promises";

import { expect, test } from "@playwright/test";

const fixtures = JSON.parse(
  await readFile(new URL("./fixtures/composer-recipes.json", import.meta.url), "utf8"),
);

/** @param {import("@playwright/test").Page} page @param {string} version */
async function openComposer(page, version = "4.0.0") {
  await page.route("https://registry.npmjs.org/create-project-calavera/latest", (route) =>
    route.fulfill({ json: { version } }),
  );
  await page.goto("/");
  await expect(page.locator("#cli-version")).toHaveText(
    `create-project-calavera ${version} on npm`,
  );
}

/** @param {import("@playwright/test").Page} page @param {string} id */
function artifactRow(page, id) {
  return page.locator(".row", { has: page.locator(`[name="aiArtifact"][value="${id}"]`) });
}

/** @param {import("@playwright/test").Page} page */
async function recipeOutput(page) {
  return JSON.parse(await page.locator("#output").textContent());
}

test("the new project command is offered only from CLI 4.0.0", async ({ page }) => {
  await openComposer(page, "3.0.0");
  await expect(page.getByRole("heading", { name: "Starting from nothing?" })).toBeHidden();
  await expect(page.getByRole("radio", { name: "Default" })).toBeHidden();

  await openComposer(page, "4.0.0");
  await expect(page.getByRole("heading", { name: "Starting from nothing?" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Default" })).toBeAttached();
});

// #1604, ADR-0035, Decision 10: a 7.x CLI refuses --managed and keeps the recipe, so the page
// describes the new default only once the published CLI has it.
test("the managed command and the words about the new default are offered only from CLI 8.0.0", async ({
  page,
}) => {
  const managedStart = page.getByRole("region", { name: "Or start a project Calavera manages" });
  const removal = page.locator("#apply-removes");
  const newProjectMode = page.locator("#new-project-mode");

  await openComposer(page, "7.2.0");
  await expect(page.locator("#next-commands li")).toHaveCount(2);
  await expect(managedStart).toBeHidden();
  await expect(removal).toBeHidden();
  await expect(newProjectMode).toBeHidden();

  await openComposer(page, "8.0.0");
  await expect(removal).toBeVisible();
  await expect(removal).toContainText("removes Calavera's own files, including the recipe");
  await expect(newProjectMode).toBeVisible();
  await expect(newProjectMode).toContainText("does not manage");
  await expect(newProjectMode).toContainText("in a workspace that Calavera already manages");
  await expect(managedStart).toBeVisible();
  // The command stops in a folder that has a package.json, so it is not a step in the project folder.
  await expect(managedStart).toContainText("a folder without a package.json");
  await expect(
    page.getByRole("region", { name: "Then, in your project folder" }).locator("#managed-start"),
  ).toHaveCount(0);
  await expect(managedStart.locator("#managed-command code")).toHaveText(
    "npm create project-calavera -- --managed --config calavera.config.json --new",
  );
  await expect(
    managedStart.getByRole("button", { name: "Copy the managed project command" }),
  ).toBeVisible();

  await page.getByRole("radio", { name: "pnpm" }).check();
  await expect(managedStart.locator("#managed-command code")).toHaveText(
    "pnpm dlx create-project-calavera --managed --config calavera.config.json --new",
  );
});

test("clicking a row checkbox toggles the selection without toggling its details", async ({
  page,
}) => {
  await openComposer(page);
  const row = artifactRow(page, "skill-calavera");
  const checkbox = row.getByRole("checkbox", { name: "Calavera" });
  const details = row.locator("details");

  await checkbox.click();
  await expect(checkbox).toBeChecked();
  await expect(details).not.toHaveAttribute("open");

  await row.locator("summary").click();
  await expect(details).toHaveAttribute("open");
  await expect(checkbox).toBeChecked();
  await expect(
    row.getByRole("link", { name: "@schalkneethling/calavera-skill-calavera" }),
  ).toHaveAttribute(
    "href",
    "https://www.npmjs.com/package/@schalkneethling/calavera-skill-calavera",
  );

  await checkbox.click();
  await expect(checkbox).not.toBeChecked();
  await expect(details).toHaveAttribute("open");
});

test("integration rows expand to the catalog summary and homepage", async ({ page }) => {
  await openComposer(page);
  const row = page.locator(".row", { has: page.locator('[name="integration"][value="varlock"]') });

  await row.locator("summary").click();
  await expect(row.locator("details")).toHaveAttribute("open");
  await expect(row.getByRole("checkbox", { name: "Varlock" })).not.toBeChecked();
  await expect(row.getByText(/declarative schema/)).toBeVisible();
  await expect(row.getByRole("link", { name: "varlock.dev" })).toHaveAttribute(
    "href",
    "https://varlock.dev",
  );
});

// #580: the chip and target names come from the CLI catalogs, not from tables in script.js.
test("status chips and target options show the catalog display labels", async ({ page }) => {
  await openComposer(page);
  const scss = page.locator(".row", {
    has: page.locator('[name="integration"][value="stylelint-scss"]'),
  });
  await expect(scss.locator(".chip")).toHaveText("Framework-specific");

  await page.getByRole("tab", { name: /Hooks/ }).click();
  const target = artifactRow(page, "hook-block-dangerous-commands").locator(
    '[data-ai-target="hook-block-dangerous-commands"]',
  );
  await expect(target.locator("option")).toHaveText(["Claude Code", "Codex", "Cursor", "OpenCode"]);
  await expect(page.getByLabel("Install into", { exact: true }).locator("option")).toHaveText([
    "Claude Code",
    "Codex",
    "Cursor",
    "OpenCode",
  ]);
});

test("stryker is offered from CLI 6.2.0 with the conditions it needs", async ({ page }) => {
  const strykerRow = page.locator(".row", {
    has: page.locator('[name="integration"][value="stryker"]'),
  });
  const group = page.locator(".group", {
    has: page.getByRole("heading", { name: "Mutation testing" }),
  });

  await openComposer(page, "6.1.9");
  await expect(strykerRow).toHaveCount(0);

  await openComposer(page, "6.2.0");
  await expect(
    strykerRow.getByRole("checkbox", { name: "Stryker mutation testing" }),
  ).toBeAttached();
  await expect(group.locator(".hint")).toHaveText(
    "Needs a project that Vite+ manages. Adds a test:mutation script, which quality does not run. Applies in a single-package project or a workspace member, not at a workspace root.",
  );
  await expect(group.locator(".hint")).toBeVisible();
  await expect(
    strykerRow.getByRole("checkbox", { name: "Stryker mutation testing" }),
  ).toHaveAccessibleDescription(/^Optional Needs a project that Vite\+ manages\./);
});

// #1498: the notes and the chip come from the catalog entry's standaloneScript, platforms, and
// status. The expected text is written out, as a contract: a catalog change must update it.
test("bombadil is offered from CLI 7.2.0 as experimental, with its script and platforms", async ({
  page,
}) => {
  const bombadilRow = page.locator(".row", {
    has: page.locator('[name="integration"][value="bombadil"]'),
  });
  const group = page.locator(".group", {
    has: page.getByRole("heading", { name: "Property-based UI testing" }),
  });
  const otherNotes =
    "Adds a test:explore script, which quality does not run. Its tool runs only on macOS on Apple silicon, Linux on x64, and Linux on arm64. Applies in a single-package project or a workspace member, not at a workspace root.";
  const notes = `Needs a project that Vite+ manages. ${otherNotes}`;

  await openComposer(page, "7.1.0");
  await expect(bombadilRow).toHaveCount(0);

  await openComposer(page, "7.2.0");
  const checkbox = bombadilRow.getByRole("checkbox", { name: "Bombadil" });
  await expect(checkbox).toBeAttached();
  await expect(bombadilRow.locator(".chip")).toHaveText("Experimental");
  await expect(group.locator(".hint")).toHaveText(notes);
  await expect(group.locator(".hint")).toBeVisible();
  // The status chip comes first, so a screen reader announces Experimental before the notes.
  await expect(checkbox).toHaveAccessibleDescription(`Experimental ${notes}`);

  // #1660, ADR-0037: the first CLI that accepts a command that serves the app without Vite+.
  await openComposer(page, "8.2.0");
  await expect(group.locator(".hint")).toHaveText(
    `Needs a project that Vite+ manages, or the command that serves the app, recorded in integrationOptions.bombadil.serve. ${otherNotes}`,
  );
});

// #1504: fast-check needs only its catalog fields. One package serves every runner (ADR-0028
// Decision 3), so selecting it shows no runner choice and records no integration options.
test("fast-check is offered from CLI 7.2.0 as optional, with no runner choice", async ({
  page,
}) => {
  const fastCheckRow = page.locator(".row", {
    has: page.locator('[name="integration"][value="fast-check"]'),
  });
  const group = page.locator(".group", {
    has: page.getByRole("heading", { name: "Property-based testing", exact: true }),
  });
  const notes =
    "Applies in a single-package project or a workspace member, not at a workspace root.";

  await openComposer(page, "7.1.0");
  await expect(fastCheckRow).toHaveCount(0);

  // #1659: a CLI before 8.2.0 still stops where Vite+ does not manage the project.
  await openComposer(page, "8.1.0");
  await expect(group.locator(".hint")).toHaveText(`Needs a project that Vite+ manages. ${notes}`);

  await openComposer(page, "8.2.0");
  const checkbox = fastCheckRow.getByRole("checkbox", { name: "fast-check" });
  await expect(checkbox).toBeAttached();
  await expect(fastCheckRow.locator(".chip")).toHaveText("Optional");
  await expect(group.locator(".hint")).toHaveText(notes);
  await expect(group.locator(".hint")).toBeVisible();
  await expect(checkbox).toHaveAccessibleDescription(`Optional ${notes}`);

  // Selecting it reveals no options panel, such as the one Stryker shows for its runners.
  const regions = page.getByRole("region");
  const regionCount = await regions.count();
  await checkbox.check();
  await expect(checkbox).toBeChecked();
  await expect(regions).toHaveCount(regionCount);
  await expect(page.getByRole("region", { name: "fast-check" })).toHaveCount(0);
  const recipe = await recipeOutput(page);
  expect(recipe.integrations).toContain("fast-check");
  expect(recipe.integrationOptions).toBeUndefined();
});

test("the Stryker test runner control appears with stryker and records only node:test", async ({
  page,
}) => {
  const panel = page.getByRole("region", { name: "Stryker mutation testing" });
  const runners = panel.getByRole("group", { name: "Test runner" });
  const stryker = page.getByRole("checkbox", { name: "Stryker mutation testing" });

  await openComposer(page, "6.2.0");
  await expect(panel).toBeHidden();

  await stryker.check();
  await expect(panel).toBeVisible();
  // The choices come from the catalog's testRunners, and the first one is preselected.
  await expect(runners.getByRole("radio")).toHaveCount(2);
  await expect(runners.getByRole("radio", { name: "Vitest" })).toBeChecked();
  await expect(runners).toHaveAccessibleDescription(/Vitest is the default/);
  expect((await recipeOutput(page)).integrationOptions).toBeUndefined();

  await runners.getByText("node:test").click();
  await expect(runners.getByRole("radio", { name: "node:test" })).toBeChecked();
  expect((await recipeOutput(page)).integrationOptions).toEqual({
    stryker: { testRunner: "node:test" },
  });

  await runners.getByText("Vitest").click();
  expect((await recipeOutput(page)).integrationOptions).toBeUndefined();

  // A choice made while stryker is selected is dropped when stryker is cleared.
  await runners.getByText("node:test").click();
  await stryker.uncheck();
  await expect(panel).toBeHidden();
  expect((await recipeOutput(page)).integrationOptions).toBeUndefined();
});

test("the repository controls group keeps its repository-root hint", async ({ page }) => {
  await openComposer(page, "6.2.0");
  const group = page.locator(".group", {
    has: page.locator('[name="integration"][value="github-repository-controls"]'),
  });

  await expect(group.locator(".hint")).toHaveText("Applies at the repository root.");
});

// ADR-0026, Decision 8: the skill-calavera row explains when the CLI's bootstrap installs the
// skill, from the catalog's bootstrapRule, and only for a CLI that follows that rule.
test("the Calavera skill row describes the bootstrap's rule only from the CLI that follows it", async ({
  page,
}) => {
  const checkbox = artifactRow(page, "skill-calavera").getByRole("checkbox");
  const hint = page.locator("#artifact-notes-skill-calavera");

  await openComposer(page, "7.1.0");
  await expect(checkbox).not.toBeChecked();
  await expect(checkbox).toHaveAttribute("aria-describedby", "artifact-notes-skill-calavera");
  await expect(hint).toHaveText(
    "With --config, --new and --init install this skill only when the recipe selects it. Without --config, the agent bootstrap installs it.",
  );
  // Visible without opening the row's details.
  await expect(hint).toBeVisible();
  await expect(checkbox).toHaveAccessibleDescription(
    /^With --config, --new and --init install this skill only when the recipe selects it\./,
  );

  await openComposer(page, "7.0.1");
  await expect(checkbox).not.toHaveAttribute("aria-describedby");
  await expect(hint).toHaveCount(0);
});

test("switching artifact tabs keeps selections", async ({ page }) => {
  await openComposer(page);
  await page.getByRole("checkbox", { name: "Calavera" }).check();
  await page.getByRole("tab", { name: /Hooks/ }).click();
  await expect(page.getByRole("tab", { name: /Hooks/ })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("checkbox", { name: "Block dangerous commands" }).check();

  await page.getByRole("tab", { name: /Skills/ }).click();
  await expect(page.getByRole("checkbox", { name: "Calavera" })).toBeChecked();
  await page.getByRole("tab", { name: /Skills/ }).press("ArrowRight");
  await expect(page.getByRole("tab", { name: /Hooks/ })).toBeFocused();
  await expect(page.getByRole("checkbox", { name: "Block dangerous commands" })).toBeChecked();

  expect((await recipeOutput(page)).ai).toEqual([
    { id: "skill-calavera" },
    { id: "hook-block-dangerous-commands", target: "claude-code" },
  ]);
});

test("Install into sets the target of every selected artifact", async ({ page }) => {
  await openComposer(page);
  await page.getByRole("tab", { name: /Hooks/ }).click();
  await page.getByRole("checkbox", { name: "Auto-approve safe commands" }).check();
  await page.getByRole("checkbox", { name: "Block dangerous commands" }).check();
  await page.getByRole("tab", { name: /Agents/ }).click();
  await page.getByRole("checkbox", { name: "Technical devil's advocate" }).check();

  await page.getByLabel("Install into", { exact: true }).selectOption("codex");

  for (const id of [
    "hook-auto-approve-safe-commands",
    "hook-block-dangerous-commands",
    "agent-technical-devils-advocate",
  ]) {
    await expect(page.locator(`[data-ai-target="${id}"]`)).toHaveValue("codex");
  }
  expect((await recipeOutput(page)).ai.map(({ target }) => target)).toEqual([
    "codex",
    "codex",
    "codex",
  ]);
});

test("re-selecting an artifact keeps its own target over Install into", async ({ page }) => {
  await openComposer(page);
  await page.getByRole("tab", { name: /Hooks/ }).click();
  const row = artifactRow(page, "hook-block-dangerous-commands");
  const checkbox = row.getByRole("checkbox", { name: "Block dangerous commands" });
  const target = row.locator('[data-ai-target="hook-block-dangerous-commands"]');

  await checkbox.check();
  await row.locator("summary").click();
  await target.selectOption("codex");
  await checkbox.uncheck();
  await checkbox.check();

  await expect(target).toHaveValue("codex");
  expect((await recipeOutput(page)).ai).toEqual([
    { id: "hook-block-dangerous-commands", target: "codex" },
  ]);
});

test("Copy without the Clipboard API leaves the button unchanged and throws nothing", async ({
  page,
}) => {
  /** @type {Error[]} */
  const pageErrors = [];
  page.on("pageerror", (error) => pageErrors.push(error));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "clipboard", { value: undefined });
  });
  await openComposer(page);

  const copy = page.locator("[data-copy]").first();
  await copy.click();

  await expect(copy).toHaveText("Copy");
  expect(pageErrors).toEqual([]);
});

test("the JSON output for a fixed selection equals the pinned recipe", async ({ page }) => {
  await openComposer(page);
  await page.getByRole("radio", { name: "Minimal" }).check();
  await page.getByRole("radio", { name: "pnpm" }).check();
  await page.getByRole("checkbox", { name: "CSS Baseline" }).check();
  await page.getByRole("checkbox", { name: "GitHub repository controls" }).check();
  await page.getByLabel("Availability").selectOption("2024");
  await page.getByLabel("Severity").selectOption("error");
  await page.getByLabel("Repository (owner/name)").fill("octocat/example");
  await page.getByLabel("Other required checks (optional, comma-separated)").fill("quality, build");
  await page.getByLabel("Other required checks (optional, comma-separated)").blur();

  await page.getByRole("checkbox", { name: "Calavera" }).check();
  await page.getByRole("tab", { name: /Hooks/ }).click();
  const hook = artifactRow(page, "hook-block-dangerous-commands");
  await hook.getByRole("checkbox").check();
  await hook.locator("summary").click();
  await hook.getByLabel("Install Block dangerous commands into").selectOption("codex");
  await page.getByRole("tab", { name: /Agents/ }).click();
  await page.getByRole("checkbox", { name: "Technical devil's advocate" }).check();

  // toHaveText normalizes whitespace; compare the raw text so indentation and line breaks count.
  await expect
    .poll(() => page.locator("#output").textContent())
    .toBe(JSON.stringify(fixtures["page-selection"], null, 2));
  await expect(page.locator("#recipe-summary li")).toHaveText([
    "Minimal profile",
    "pnpm",
    "3 integrations",
    "3 artifacts",
  ]);
  await expect(page.locator("#next-commands code")).toHaveText([
    "pnpm dlx create-project-calavera apply --dry-run",
    "pnpm dlx create-project-calavera apply",
  ]);
});

test("repository controls require CodeQL results by default and accept an empty checks list", async ({
  page,
}) => {
  await openComposer(page);
  await page.getByRole("radio", { name: "Minimal" }).check();
  await page.getByRole("checkbox", { name: "GitHub repository controls" }).check();
  await page.getByLabel("Repository (owner/name)").fill("octocat/example");
  await page.getByLabel("Repository (owner/name)").blur();

  const group = page.getByRole("group", { name: "Merge requirements" });
  const codeql = group.getByRole("checkbox", { name: "Require CodeQL results" });
  const checks = group.getByLabel("Other required checks (optional, comma-separated)");

  await expect(codeql).toBeChecked();
  await expect(checks).toHaveValue("");
  await expect(checks).not.toHaveAttribute("placeholder", /.+/);
  await expect(checks).not.toHaveAttribute("required");
  await expect(checks).toHaveAccessibleDescription(/Empty is valid: no status checks are required/);
  await expect(codeql).toHaveAccessibleDescription(
    /you do not need to enter CodeQL as a status check/,
  );

  let options = (await recipeOutput(page)).integrationOptions["github-repository-controls"];
  expect(options.requiredChecks).toEqual([]);
  expect(options).not.toHaveProperty("requireCodeqlResults");

  await checks.fill("Check, Build");
  await checks.blur();
  options = (await recipeOutput(page)).integrationOptions["github-repository-controls"];
  expect(options.requiredChecks).toEqual(["Check", "Build"]);
  expect(options).not.toHaveProperty("requireCodeqlResults");
  await checks.fill("");
  await checks.blur();

  await codeql.uncheck();
  options = (await recipeOutput(page)).integrationOptions["github-repository-controls"];
  expect(options.requireCodeqlResults).toBe(false);
  expect(options.requiredChecks).toEqual([]);

  await expect(group.getByRole("link", { name: "Available rules for rulesets" })).toHaveAttribute(
    "href",
    "https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets",
  );
  await expect(
    group.getByRole("link", { name: "Creating rulesets for a repository" }),
  ).toHaveAttribute(
    "href",
    "https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository",
  );
});

// #1645, ADR-0036, Decision 6: both entries need CLI 8.1.0, and apply refuses a recipe with the
// skill and without the rules, so the page reports it before the recipe leaves.
test("the type rules and the typescript-types skill are offered from CLI 8.1.0", async ({
  page,
}) => {
  const rules = page.locator('[name="integration"][value="typescript-types-rules"]');
  const skill = page.locator('[name="aiArtifact"][value="skill-typescript-types"]');

  await openComposer(page, "8.0.0");
  await expect(rules).toHaveCount(0);
  await expect(skill).toHaveCount(0);

  await openComposer(page, "8.1.0");
  await expect(rules).toBeAttached();
  await expect(skill).toBeAttached();
});

test("the skill without its rules is reported, and Download and Save write nothing", async ({
  page,
}) => {
  await page.addInitScript(() => {
    globalThis.savePickerCalls = 0;
    globalThis.showSaveFilePicker = async () => {
      globalThis.savePickerCalls += 1;
      throw new DOMException("Cancelled by the test.", "AbortError");
    };
  });
  let downloads = 0;
  page.on("download", () => (downloads += 1));
  await openComposer(page, "8.1.0");

  const status = page.locator("#recipe-problem");
  const skill = page.getByRole("checkbox", { name: "TypeScript types", exact: true });
  const problem = page.locator("#artifact-problem-skill-typescript-types");
  const download = page.getByRole("button", { name: "Download JSON" });
  const save = page.getByRole("button", { name: "Save calavera.config.json" });
  await expect(status).toHaveText("");
  await expect(problem).toBeHidden();

  await skill.check();
  await expect(status).toHaveRole("status");
  await expect(status).toHaveText(
    "TypeScript types needs the TypeScript type rules integration, so the recipe cannot be saved or downloaded.",
  );
  await expect(problem).toBeVisible();
  await expect(skill).toHaveAccessibleDescription(
    /Select the TypeScript type rules integration, or clear this artifact\./,
  );
  // The checkbox keeps the artifact's notes beside the problem.
  const notes = "Needs the typescript-types-rules integration in the same recipe.";
  await expect(skill).toHaveAccessibleDescription(
    `${notes} Select the TypeScript type rules integration, or clear this artifact.`,
  );
  // A change that leaves the problem as it was does not rewrite the status, which would announce
  // it again.
  await status.evaluate((node) => {
    globalThis.statusWrites = 0;
    new MutationObserver((records) => (globalThis.statusWrites += records.length)).observe(node, {
      childList: true,
      characterData: true,
      subtree: true,
    });
  });
  await page.getByRole("radio", { name: "pnpm" }).check();
  await expect(page.locator("#recipe-summary")).toContainText("pnpm");
  expect(await page.evaluate(() => globalThis.statusWrites)).toBe(0);
  await expect(download).toHaveAccessibleDescription(/cannot be saved or downloaded/);
  await expect(save).toHaveAccessibleDescription(/cannot be saved or downloaded/);

  // The refusal leads back to the skill, even from another artifact tab.
  for (const button of [download, save]) {
    await page.getByRole("tab", { name: /Hooks/ }).click();
    await button.click();
    await expect(skill).toBeFocused();
  }
  expect(await skill.evaluate((input) => input.validationMessage)).toBe(
    "Select the TypeScript type rules integration, or clear this artifact.",
  );
  expect(await page.evaluate(() => globalThis.savePickerCalls)).toBe(0);
  expect(downloads).toBe(0);

  // Clearing the skill is one way out.
  await skill.uncheck();
  await expect(status).toHaveText("");
  await expect(problem).toBeHidden();
  await expect(skill).toHaveAccessibleDescription(notes);
  expect(await skill.evaluate((input) => input.validity.valid)).toBe(true);
});

test("adding the rules lets the recipe be downloaded", async ({ page }) => {
  await openComposer(page, "8.1.0");
  const skill = page.getByRole("checkbox", { name: "TypeScript types", exact: true });
  const rules = page.getByRole("checkbox", { name: "TypeScript type rules" });
  await skill.check();

  await page.getByRole("button", { name: "Add TypeScript type rules" }).click();
  await expect(rules).toBeChecked();
  await expect(skill).toBeFocused();
  await expect(page.locator("#recipe-problem")).toHaveText("");
  await expect(page.locator("#artifact-problem-skill-typescript-types")).toBeHidden();

  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download JSON" }).click();
  const recipe = JSON.parse(await readFile(await (await downloading).path(), "utf8"));
  expect(recipe.integrations).toContain("typescript-types-rules");
  expect(recipe.ai).toEqual([{ id: "skill-typescript-types" }]);

  // A new profile resets the integrations, so the problem returns.
  await page.getByRole("radio", { name: "Default" }).check();
  await expect(page.locator("#artifact-problem-skill-typescript-types")).toBeVisible();
});

test("on a narrow screen the sticky Save button opens the skill's group", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 800 });
  await openComposer(page, "8.1.0");
  const toggle = page.locator("#artifact-group-toggle-skills");
  const skill = page.getByRole("checkbox", { name: "TypeScript types", exact: true });
  await toggle.click();
  await skill.check();
  await toggle.click();
  await expect(skill).toBeHidden();

  await page.getByRole("button", { name: "Save recipe" }).click();

  await expect(toggle).toHaveAttribute("aria-expanded", "true");
  await expect(skill).toBeFocused();
});
