// @ts-check
// The human-readable output of `init` around the apply dry run (#1022). With --apply, init prints
// the apply dry run with the grouped summary `apply --dry-run` prints (#617), so the recipe summary
// before it and the closing lines after it leave out what that summary names: the package
// manager, each integration with its packages, each artifact, and the notes. The `--json` result
// keeps its shape.
import {
  APPLY_DRY_RUN_HEADLINE,
  applySummaryBody,
  cleanupLines,
  completedApplyFindingLines,
  completedHeadline,
  laterInstallLines,
} from "./apply-summary.js";
import { overwriteLines } from "./overwrites.js";
import { ITEM, info, pushGroup, warn } from "./summary-lines.js";
import { temporaryFolderLeftoverLine } from "./utils/cleanup.js";
import { pluralizeCount, style } from "./utils/text.js";

/**
 * @typedef {import("./index.js").InitResult} InitResult
 * @typedef {import("./summary-lines.js").SummaryLine} SummaryLine
 */

/**
 * The body of the recipe summary note. With --apply, only the profile, the one fact the apply dry
 * run that follows does not state.
 *
 * @param {import("./index.js").Recipe} recipe
 * @param {{ dependencies: string[], aiArtifacts: unknown[] }} explanation
 * @param {boolean} apply
 * @returns {string}
 */
export function initRecipeSummary(recipe, explanation, apply) {
  const profile = `${style("bold", "Profile")}: ${recipe.profile}`;
  if (apply) return profile;
  return [
    profile,
    `${style("bold", "Package manager")}: ${recipe.packageManager}`,
    `${style("bold", "Integrations")}: ${pluralizeCount((recipe.integrations ?? []).length, "item")}`,
    `${style("bold", "Dependencies")}: ${
      explanation.dependencies.length > 0 ? explanation.dependencies.join(", ") : "none"
    }`,
    `${style("bold", "AI artifacts")}: ${explanation.aiArtifacts.length}`,
  ].join("\n");
}

/**
 * One line for each input whose value came from the default, because nobody was asked for it, with
 * where the recipe records it (#846). With --apply, they sit under a heading and name the input by
 * its place in the recipe, not by its artifact, because the apply dry run that follows names the
 * artifact with the same input under Artifacts.
 *
 * @param {import("./ai/artifact-inputs.js").ResolvedInput[]} artifactInputs
 * @param {import("./integration-inputs.js").ResolvedIntegrationInput[]} integrationInputs
 * @param {string} config The recipe file.
 * @param {boolean} apply
 * @returns {SummaryLine[]}
 */
export function initDefaultInputLines(artifactInputs, integrationInputs, config, apply) {
  const defaults = [
    ...artifactInputs
      .filter(({ source }) => source === "default")
      .map(({ artifact, index, name, value }) => ({
        subject: `${artifact} ${name}`,
        path: `ai[${index}].inputs.${name}`,
        value,
      })),
    ...integrationInputs
      .filter(({ source }) => source === "default")
      .map(({ integration, name, path, value }) => ({
        subject: `${integration} ${name}`,
        path,
        value,
      })),
  ];
  if (!apply) {
    return defaults.map(({ subject, path, value }) =>
      info(
        `Input: ${subject} = ${value}, the default, recorded as ${path} in ${config}. Change it there if it is wrong.`,
      ),
    );
  }
  /** @type {SummaryLine[]} */
  const lines = [];
  pushGroup(
    lines,
    "Defaults recorded in the recipe",
    defaults.map(({ path, value }) =>
      info(`${ITEM}${path} = ${value} in ${config}. Change it there if it is wrong.`),
    ),
  );
  // The apply dry run headline follows, so a blank line keeps it out of this group.
  if (lines.length > 0) lines.push(info(""));
  return lines;
}

/**
 * The headline of the apply dry run init prints: what init itself has done to the recipe file so
 * far, unless init is a dry run too.
 *
 * @param {{ config: string, dryRun: boolean, existingRecipe?: InitResult["existingRecipe"] }} init
 */
function initApplyDryRunHeadline({ config, dryRun, existingRecipe }) {
  if (dryRun) return APPLY_DRY_RUN_HEADLINE;
  return existingRecipe === "identical"
    ? `Calavera apply dry run complete. Apply has not changed any files yet, and init left ${config} unchanged.`
    : `Calavera apply dry run complete. Apply has not changed any files yet; init wrote only ${config}.`;
}

/**
 * The apply dry run as `apply --dry-run` prints it, with a headline that says what init has
 * already done to the recipe file, unless init itself is a dry run.
 *
 * @param {import("./index.js").ApplyResult} applyDryRun
 * @param {{ config: string, dryRun: boolean, noInstall: boolean, existingRecipe?: InitResult["existingRecipe"] }} init
 * @returns {SummaryLine[]}
 */
export function initApplyDryRunLines(applyDryRun, init) {
  return [
    info(initApplyDryRunHeadline(init)),
    ...applySummaryBody(applyDryRun, { noInstall: init.noInstall }),
  ];
}

/**
 * The line that names the recipe file, once: written, left unchanged because it already holds the
 * recipe, or replaced after the person confirmed (#1247). A dry run says what the real run would
 * do, and warns that it would ask before replacing a file.
 *
 * @param {InitResult} result
 * @returns {SummaryLine}
 */
function recipeFileLine({ config, dryRun, existingRecipe }) {
  const dryRunHeadline = "Calavera recipe dry run complete.";
  if (existingRecipe === "identical") {
    return info(
      dryRun
        ? `${dryRunHeadline} ${config} already holds this recipe, so init would leave it unchanged.`
        : `${config} already holds this recipe, so init left it unchanged.`,
    );
  }
  if (existingRecipe === "differs") {
    return dryRun
      ? warn(
          `${dryRunHeadline} Would replace ${config}, which differs from this recipe. init asks before it replaces the file, and a run that cannot ask, including --yes and --json, stops without writing.`,
        )
      : { level: "success", text: `Replaced ${config}.` };
  }
  return dryRun
    ? info(`${dryRunHeadline} Would write ${config}.`)
    : { level: "success", text: `Wrote ${config}.` };
}

/**
 * The lines init prints after its outro, in order. The caller prints a line with the logger
 * method its level names.
 *
 * @param {InitResult} result
 * @returns {SummaryLine[]}
 */
export function initSummaryLines(result) {
  const { recipe, applyDryRun, applyResult } = result;
  /** @type {SummaryLine[]} */
  const lines = [recipeFileLine(result)];

  // With --apply, the recipe summary and the apply dry run already named these.
  if (applyDryRun === undefined) {
    lines.push(
      info(`Profile: ${recipe.profile}`),
      info(`Package manager: ${recipe.packageManager}`),
      info(`Integrations: ${(recipe.integrations ?? []).join(", ") || "none"}`),
    );
    if (Array.isArray(recipe.ai) && recipe.ai.length > 0) {
      lines.push(info(`AI artifacts: ${recipe.ai.length}`));
    }
  } else if (applyResult === undefined) {
    lines.push(info("Apply was previewed but not run."));
  } else {
    // init applies only after its dry run, whose Notes group already printed the pointers the
    // two share.
    const printed = new Set(applyDryRun.pointers);
    lines.push(
      completedHeadline(applyResult),
      // ADR-0025, Decision 6: the apply records a kept script only when it writes, so its summary
      // names it once more, as the apply summary does.
      ...completedApplyFindingLines(applyResult),
      ...overwriteLines(applyResult.overwrites, true),
      ...applyResult.pointers.filter((pointer) => !printed.has(pointer)).map(info),
      // #1033: apply finished, but a temporary folder it could not remove is still named.
      ...applyResult.temporaryFolderLeftovers.map((leftover) =>
        warn(temporaryFolderLeftoverLine(leftover)),
      ),
    );
    pushGroup(lines, "Cleanup", cleanupLines(applyResult));
    pushGroup(lines, "Next", laterInstallLines(applyResult));
  }

  return lines;
}
