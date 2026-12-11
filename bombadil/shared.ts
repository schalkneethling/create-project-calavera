// Properties that hold for every UI app in this repository. Each app's
// specification re-exports these alongside the Bombadil defaults.
import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";

/**
 * IDs named by aria-labelledby, aria-describedby, aria-controls, or a label's
 * `for` that match no element in the document. A dangling reference leaves a
 * control without its name or description for assistive technology.
 */
const danglingIdReferences = extract((state) => {
  const document = state.document;
  const attributes = ["aria-labelledby", "aria-describedby", "aria-controls"];
  const dangling: string[] = [];

  for (const attribute of attributes) {
    for (const element of document.querySelectorAll(`[${attribute}]`)) {
      for (const id of (element.getAttribute(attribute) ?? "").split(/\s+/).filter(Boolean)) {
        if (!document.getElementById(id)) dangling.push(`${attribute}="${id}"`);
      }
    }
  }
  for (const label of document.querySelectorAll("label[for]")) {
    const id = label.getAttribute("for") ?? "";
    if (!document.getElementById(id)) dangling.push(`for="${id}"`);
  }
  return dangling;
});

export const noDanglingIdReferences = always(() => danglingIdReferences.current.length === 0);

/**
 * For each populated tablist: how many tabs are selected, whether every tab
 * references an existing tab panel, and which of those panels are visible.
 */
const tablists = extract((state) =>
  [...state.document.querySelectorAll('[role="tablist"]')]
    .map((tablist) => {
      const tabs = [...tablist.querySelectorAll('[role="tab"]')];
      const selected = tabs.filter((tab) => tab.getAttribute("aria-selected") === "true");
      const panels = tabs.map((tab) =>
        state.document.getElementById(tab.getAttribute("aria-controls") ?? ""),
      );
      const existingPanels = panels.filter(
        (panel): panel is HTMLElement =>
          panel instanceof HTMLElement && panel.getAttribute("role") === "tabpanel",
      );
      return {
        label: tablist.getAttribute("aria-label") ?? "",
        tabCount: tabs.length,
        selectedCount: selected.length,
        everyTabControlsAPanel: existingPanels.length === tabs.length,
        selectedPanel: selected[0]?.getAttribute("aria-controls") ?? null,
        visiblePanels: existingPanels.filter((panel) => !panel.hidden).map((panel) => panel.id),
      };
    })
    .filter((tablist) => tablist.tabCount > 0),
);

export const tablistsSelectExactlyOneTab = always(() =>
  tablists.current.every((tablist) => tablist.selectedCount === 1),
);

/**
 * A tab without aria-controls has no dangling reference to report, so this
 * property catches a removed or misdirected reference.
 */
export const tabsControlExistingPanels = always(() =>
  tablists.current.every((tablist) => tablist.everyTabControlsAPanel),
);

export const tabpanelVisibilityFollowsSelection = always(() =>
  tablists.current.every(
    (tablist) =>
      tablist.visiblePanels.length === 1 && tablist.visiblePanels[0] === tablist.selectedPanel,
  ),
);
