import { always, weighted } from "@antithesishq/bombadil";
import { actions, extract, registerCustomAction } from "@antithesishq/bombadil/browser";
import { defaultActions } from "@antithesishq/bombadil/browser/defaults";

export * from "@antithesishq/bombadil/browser/defaults/properties";
export * from "./shared.ts";

/** The checked integrations, and the two places that summarize their count. */
const integrationCounts = extract((state) => {
  const document = state.document;
  const checked = document.querySelectorAll('input[name="integration"]:checked').length;
  const chips = [...document.querySelectorAll("#recipe-summary li")].map(
    (chip) => chip.textContent ?? "",
  );
  return {
    checked,
    summaryChip: chips.find((text) => /\bintegrations?\b/.test(text)) ?? null,
    stickyBar: document.querySelector("#sticky-bar-counts")?.textContent ?? "",
  };
});

// script.js renders the summary, the sticky bar, and the recipe preview synchronously when the
// module runs, before Bombadil's first state, so a missing chip or empty text is a failure, not a
// state to skip. Renaming the wording fails these properties until they are updated with it.

/** The recipe summary chip names the number of checked integrations. */
export const summaryCountsCheckedIntegrations = always(() => {
  const { checked, summaryChip } = integrationCounts.current;
  return summaryChip !== null && summaryChip.startsWith(`${checked} integration`);
});

/** The phone layout's sticky bar names the same number. */
export const stickyBarCountsCheckedIntegrations = always(() => {
  const { checked, stickyBar } = integrationCounts.current;
  return stickyBar.startsWith(`${checked} pack`);
});

const recipePreview = extract(
  (state) => state.document.querySelector("#output")?.textContent?.trim() ?? "",
);

/** The recipe preview is never blank. */
export const recipePreviewNeverBlank = always(() => recipePreview.current !== "");

// Random typing rarely produces an owner/name repository, so this action fills
// the GitHub repository controls field with valid, invalid, and empty values.
const fillRepository = registerCustomAction(
  "fillRepository",
  async (document, _window, value: string) => {
    const field = document.querySelector("#repository-controls-repository");
    if (!(field instanceof HTMLInputElement) || field.closest("[hidden]")) return;
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
  },
);

const repositoryFieldShown = extract((state) => {
  const field = state.document.querySelector("#repository-controls-repository");
  return field instanceof HTMLInputElement && field.closest("[hidden]") === null;
});

const repositoryValues = actions(() =>
  ["", "  ", "owner", "owner/", "/name", "owner/name", "my-org/my.repo", "a/b/c"].map((value) =>
    fillRepository(value),
  ),
).when(() => repositoryFieldShown.current);

export const composerActions = weighted([
  [9, defaultActions],
  [1, repositoryValues],
]);
