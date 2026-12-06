import { always, eventually } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";

export * from "@antithesishq/bombadil/browser/defaults";
export * from "./shared.ts";

// The static markup ships "—" in both fields; src/main.js replaces it with the bundled dataset's
// feature count and "web-features <version>".
const header = extract((state) => ({
  featureCount: state.document.querySelector("#feature-count")?.textContent?.trim() ?? "",
  datasetVersion: state.document.querySelector("#dataset-version")?.textContent?.trim() ?? "",
}));

/**
 * The header reports the bundled dataset within five seconds of every state, so a reload that
 * leaves the "—" placeholders in place fails too.
 */
export const datasetHeaderLoads = always(
  eventually(
    () =>
      /^\d/.test(header.current.featureCount) &&
      header.current.datasetVersion.startsWith("web-features "),
  ).within(5, "seconds"),
);

// A missing container counts as not shown, so removing the active one fails the property.
const modes = extract((state) => ({
  target:
    (state.document.querySelector("#target-controls") as HTMLElement | null)?.hidden === false,
  features:
    (state.document.querySelector("#feature-controls") as HTMLElement | null)?.hidden === false,
}));

/** Exactly one of the target controls and the feature controls is shown. */
export const exactlyOneMode = always(() => modes.current.target !== modes.current.features);
