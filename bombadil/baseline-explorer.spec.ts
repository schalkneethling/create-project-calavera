import { always, eventually } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";

// The app's own source of the header values. The root package cannot resolve the workspace
// package by name, so the import uses its path.
import { baselineMetadata } from "../packages/baseline-core/src/index.js";

export * from "@antithesishq/bombadil/browser/defaults";
export * from "./shared.ts";

// The static markup ships "—" in both fields; src/main.js replaces them with the bundled dataset's
// feature count, formatted with toLocaleString(), and "web-features <version>".
const header = extract((state) => ({
  featureCount: state.document.querySelector("#feature-count")?.textContent?.trim() ?? "",
  datasetVersion: state.document.querySelector("#dataset-version")?.textContent?.trim() ?? "",
}));

/** Removes the digit group separators that toLocaleString() inserts: comma, period, apostrophe, and spaces. */
const ungroup = (count: string) => count.replace(/[,.'\s]/g, "");

/**
 * The header reports the bundled dataset's feature count and web-features version within five
 * seconds of every state, so a reload that leaves the "—" placeholders, or any other value, fails.
 */
export const datasetHeaderLoads = always(
  eventually(
    () =>
      ungroup(header.current.featureCount) === String(baselineMetadata.featureCount) &&
      header.current.datasetVersion === `web-features ${baselineMetadata.sources.webFeatures}`,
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
