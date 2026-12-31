import {
  composeRecipeResponse,
  describeIntegrationResponse,
  explainRecipeResponse,
  listAiArtifactsResponse,
  listAiArtifactOptions,
  listIntegrationOptions,
  listIntegrationsResponse,
  listProfilesResponse,
  missingRequiredIntegrations,
  profileCatalog,
  profileDefaults,
  profileIdsForRecipe,
  recipeToolDescriptions,
  recipeToolInputDescriptions,
  validateRecipe,
  validateRecipeCompositionInput,
  validateRecipeResponse,
} from "../../packages/cli/src/recipe.js";
import { DEFAULT_AI_TARGET } from "../../packages/cli/src/ai/catalog.js";
import {
  baselineMetadata,
  describeBaselineTarget,
  listBaselineTargets,
  recommendBaselineTarget,
  searchBaselineFeatures,
} from "../../packages/baseline-core/src/index.js";
import {
  artifactResponseForCli,
  explanationResponseForCli,
  filterArtifactsForCli,
  filterIntegrationsForCli,
  filterProfilesForCli,
  integrationOptionsSupported,
  integrationResponseForCli,
  loadPublishedCliCompatibility,
  SAFE_CLI_FALLBACK_VERSION,
  startsManagedProjects,
  versionSatisfiesCompatibility,
} from "./cli-compatibility.js";
import {
  assertPublishedCliCompatibility,
  commaSeparatedValues,
  composerNextCommands,
  composerRecipe,
} from "./recipe-builder.js";
import { checkToolInput } from "./tool-input.js";
// Generated from the core's shared tool definitions when Vite builds the page (webmcp-schemas-plugin.js).
import webMcpSchemas from "virtual:webmcp-tool-schemas";

const form = document.querySelector("#composer");
const integrations = document.querySelector("#integrations");
const cssRows = document.querySelector("#css-rows");
const cssOverflow = document.querySelector("#css-overflow");
const cssOverflowCount = document.querySelector("#css-overflow-count");
const aiArtifacts = document.querySelector("#ai-artifacts");
const artifactTabs = document.querySelector("#artifact-tabs");
const aiTargetAll = document.querySelector("#ai-target-all");
const output = document.querySelector("#output");
const recipeSummary = document.querySelector("#recipe-summary");
const recipeProblem = document.querySelector("#recipe-problem");
const nextCommands = document.querySelector("#next-commands");
const optionalCommand = document.querySelector("#optional-command");
const managedStart = document.querySelector("#managed-start");
const managedCommand = document.querySelector("#managed-command");
const webMcpBanner = document.querySelector("#webmcp-banner");
const newProject = document.querySelector("#new-project");
const newProjectMode = document.querySelector("#new-project-mode");
const applyRemoves = document.querySelector("#apply-removes");
const baselineOptions = document.querySelector("#baseline-options");
const baselineAvailable = document.querySelector("#baseline-available");
const repositoryControlsOptions = document.querySelector("#repository-controls-options");
const htmlValidateOptions = document.querySelector("#html-validate-options");
const strykerOptions = document.querySelector("#stryker-options");
const strykerHint = document.querySelector("#stryker-hint");
const strykerTestRunners = document.querySelector("#stryker-test-runners");
const cliVersionBadge = document.querySelector("#cli-version");
const cliCompatibilityNote = document.querySelector("#cli-compatibility");
const stickyBarProfile = document.querySelector("#sticky-bar-profile");
const stickyBarCounts = document.querySelector("#sticky-bar-counts");
const profiles = profileIdsForRecipe();
const allAiArtifactOptions = listAiArtifactOptions();
const NEW_PROJECT_CLI_RANGE = ">=4.0.0";
const statusChipClasses = {
  recommended: "chip-recommended",
  optional: "chip-optional",
  "framework-specific": "chip-framework",
  experimental: "chip-experimental",
};
let cliCompatibility = {
  version: SAFE_CLI_FALLBACK_VERSION,
  source: "fallback",
};
let selectedArtifactGroup;
// Artifacts whose own target select the user changed; re-selecting one keeps that target.
const targetOverrides = new Set();

for (
  let year = baselineMetadata.currentYear;
  year >= baselineMetadata.firstBaselineYear;
  year -= 1
) {
  const option = document.createElement("option");
  option.value = String(year);
  option.textContent = `Baseline ${year}`;
  baselineAvailable.append(option);
}

/**
 * Creates an element with attributes and children. Text children are set as text, never as HTML.
 *
 * @param {string} tagName
 * @param {Record<string, string | boolean | undefined>} [attributes]
 * @param {(Node | string)[]} [children]
 */
function element(tagName, attributes = {}, children = []) {
  const node = document.createElement(tagName);
  for (const [name, value] of Object.entries(attributes)) {
    if (value === undefined || value === false) continue;
    node.setAttribute(name, value === true ? "" : value);
  }
  node.append(...children);
  return node;
}

function chevron() {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("class", "chevron");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", "M5 8l5 5 5-5");
  svg.append(path);
  return svg;
}

/**
 * A selectable row: the checkbox and its label select the item; the disclosure beside them only
 * shows or hides the details, so the two never toggle each other.
 *
 * @param {{ name: string, id: string, label: string, chip?: HTMLElement, details?: Node[], describedBy?: string }} row
 */
function selectableRow({ name, id, label, chip, details, describedBy }) {
  const inputId = `${name}-${id}`;
  const row = element("li", { class: "row" }, [
    element("div", { class: "row-head" }, [
      element("input", {
        id: inputId,
        type: "checkbox",
        name,
        value: id,
        "aria-describedby": describedBy,
      }),
      element("label", { for: inputId }, [label]),
      ...(chip ? [chip] : []),
    ]),
  ]);

  if (details && details.length > 0) {
    row.append(
      element("details", {}, [
        element("summary", {}, [
          element("span", { class: "visually-hidden" }, [`Details for ${label}`]),
          chevron(),
        ]),
        element("div", { class: "row-details" }, details),
      ]),
    );
  }

  return row;
}

/** @param {string} url */
function linkText(url) {
  const { hostname, pathname } = new URL(url);
  const host = hostname.replace(/^www\./, "");
  return pathname === "/" ? host : `${host}${pathname.replace(/\/$/, "")}`;
}

function selectedProfile() {
  return new FormData(form).get("profile");
}

function selectedPackageManager() {
  const packageManager = new FormData(form).get("packageManager");
  return packageManager ? String(packageManager) : undefined;
}

function visibleCatalog(profile = selectedProfile()) {
  return filterIntegrationsForCli(listIntegrationOptions(profile), cliCompatibility.version);
}

function supportedIntegrationIds() {
  return new Set(visibleCatalog().map(({ id }) => id));
}

function visibleAiArtifacts() {
  return filterArtifactsForCli(allAiArtifactOptions, cliCompatibility.version);
}

function visibleProfiles() {
  return filterProfilesForCli(profileCatalog, cliCompatibility.version);
}

function renderCliCompatibility() {
  const allIntegrations = listIntegrationOptions();
  const availableIntegrations = filterIntegrationsForCli(allIntegrations, cliCompatibility.version);
  const hiddenIntegrationCount = allIntegrations.length - availableIntegrations.length;
  const hiddenArtifactCount = allAiArtifactOptions.length - visibleAiArtifacts().length;
  const hiddenProfileCount = profileCatalog.length - visibleProfiles().length;
  const hidden = [
    hiddenProfileCount > 0
      ? `${hiddenProfileCount} profile${hiddenProfileCount === 1 ? "" : "s"}`
      : undefined,
    hiddenIntegrationCount > 0
      ? `${hiddenIntegrationCount} integration${hiddenIntegrationCount === 1 ? "" : "s"}`
      : undefined,
    hiddenArtifactCount > 0
      ? `${hiddenArtifactCount} AI artifact${hiddenArtifactCount === 1 ? "" : "s"}`
      : undefined,
  ].filter(Boolean);

  cliVersionBadge.textContent =
    cliCompatibility.source === "npm"
      ? `create-project-calavera ${cliCompatibility.version} on npm`
      : `create-project-calavera ${cliCompatibility.version}, safe fallback`;
  cliCompatibilityNote.hidden = hidden.length === 0;
  cliCompatibilityNote.textContent =
    hidden.length > 0 ? `${hidden.join(" and ")} waiting for a newer CLI release.` : "";
  newProject.hidden = !versionSatisfiesCompatibility(
    cliCompatibility.version,
    NEW_PROJECT_CLI_RANGE,
  );

  const offersManagedMode = startsManagedProjects(cliCompatibility.version);
  for (const part of [newProjectMode, applyRemoves, managedStart]) {
    part.hidden = !offersManagedMode;
  }
}

function syncProfileAvailability() {
  const supportedIds = new Set(visibleProfiles().map(({ id }) => id));

  for (const radio of form.querySelectorAll('[name="profile"]')) {
    const supported = supportedIds.has(radio.value);
    radio.disabled = !supported;
    radio.closest("label").hidden = !supported;
  }

  if (!supportedIds.has(selectedProfile())) {
    const firstSupportedId = profiles.find((id) => supportedIds.has(id));
    if (firstSupportedId) {
      form.querySelector(`[name="profile"][value="${firstSupportedId}"]`).checked = true;
    }
  }
}

/** The hint in an integration's options panel, which describes its checkbox. */
const integrationHintIds = {
  "github-repository-controls": "repository-controls-hint",
};

/**
 * The id of the chip that shows an integration's status, so the integration's checkbox names the
 * status, such as Experimental, in aria-describedby before its notes.
 *
 * @param {string} id
 */
function integrationStatusId(id) {
  return `integration-status-${id}`;
}

/**
 * The id of the group hint that holds an integration's notes, so the integration's checkbox
 * names them in aria-describedby.
 *
 * @param {string} id
 */
function integrationNotesId(id) {
  return `integration-notes-${id}`;
}

/** @param {ReturnType<typeof listIntegrationOptions>[number]} integration */
function integrationRow(integration) {
  const details = [];
  if (integration.summary) details.push(element("p", {}, [integration.summary]));
  if (integration.homepage) {
    details.push(element("a", { href: integration.homepage }, [linkText(integration.homepage)]));
  }

  return selectableRow({
    name: "integration",
    id: integration.id,
    label: integration.label,
    describedBy: [
      integrationStatusId(integration.id),
      integrationHintIds[integration.id],
      integration.notes.length > 0 ? integrationNotesId(integration.id) : undefined,
    ]
      .filter(Boolean)
      .join(" "),
    chip: element(
      "span",
      {
        class: `chip ${statusChipClasses[integration.status] ?? "chip-optional"}`,
        id: integrationStatusId(integration.id),
      },
      [integration.statusLabel],
    ),
    details,
  });
}

/**
 * Groups catalog entries by their `group`, in the order each group first appears. This is the
 * order the Composer has always listed, and so recorded, integrations and AI artifacts in.
 *
 * @template {{ group: string }} T
 * @param {T[]} items
 * @returns {Map<string, T[]>}
 */
function groupedByCatalogGroup(items) {
  return items.reduce((grouped, item) => {
    grouped.set(item.group, [...(grouped.get(item.group) ?? []), item]);
    return grouped;
  }, new Map());
}

const integrationOrder = [...groupedByCatalogGroup(listIntegrationOptions()).values()]
  .flat()
  .map(({ id }) => id);

/**
 * Stylelint-based integrations share the CSS section; every other catalog group gets its own.
 *
 * @param {ReturnType<typeof listIntegrationOptions>[number]} integration
 */
function isCssIntegration(integration) {
  return integration.platform.startsWith("stylelint");
}

/** Phone layout (#572) folds CSS rows beyond this count behind a disclosure. */
const CSS_OVERFLOW_VISIBLE_ROW_COUNT = 5;

/**
 * Marks CSS rows beyond the first five as foldable and updates the "N more CSS packs"
 * disclosure. The marking is inert at tiers where the disclosure is hidden by CSS.
 */
function renderCssOverflow() {
  const rows = [...cssRows.children];
  const overflowRows = rows.slice(CSS_OVERFLOW_VISIBLE_ROW_COUNT);

  for (const row of rows) row.removeAttribute("data-overflow");
  for (const row of overflowRows) row.setAttribute("data-overflow", "");

  cssOverflow.hidden = overflowRows.length === 0;
  cssOverflowCount.textContent = `${overflowRows.length} more CSS pack${
    overflowRows.length === 1 ? "" : "s"
  }`;
}

function renderIntegrations() {
  syncProfileAvailability();
  integrations.replaceChildren();
  cssRows.replaceChildren();
  renderCliCompatibility();

  const groups = groupedByCatalogGroup(visibleCatalog());
  let cssItemCount = 0;

  for (const [group, items] of groups) {
    if (items.every(isCssIntegration)) {
      cssRows.append(...items.map(integrationRow));
      cssItemCount += items.length;
      continue;
    }

    const section = element("section", { class: "group" }, [
      element("h3", { class: "group-heading" }, [group]),
      element("ul", { class: "rows" }, items.map(integrationRow)),
    ]);
    for (const { id, notes } of items) {
      if (notes.length === 0) continue;
      section.append(
        element("p", { class: "hint", id: integrationNotesId(id) }, [notes.join(" ")]),
      );
    }
    integrations.append(section);
  }

  cssRows.closest("section").hidden = cssItemCount === 0;
  renderCssOverflow();
}

/** @param {string} artifactId */
function artifactTargetIds(artifactId) {
  return (allAiArtifactOptions.find(({ id }) => id === artifactId)?.targets ?? []).map(
    ({ id }) => id,
  );
}

/** @param {ReturnType<typeof listAiArtifactOptions>[number]["targets"]} targets */
function targetOptions(targets) {
  return targets.map(({ id, label }) =>
    element("option", { value: id, selected: id === aiTargetAll.value || undefined }, [label]),
  );
}

/** @param {ReturnType<typeof listAiArtifactOptions>[number]} artifact */
function artifactRow(artifact) {
  const npmUrl = `https://www.npmjs.com/package/${artifact.packageName}`;
  const details = [
    element("dl", { class: "facts" }, [
      element("div", {}, [element("dt", {}, ["Type"]), element("dd", {}, [artifact.type])]),
      element("div", {}, [
        element("dt", {}, ["Package"]),
        element("dd", {}, [element("a", { href: npmUrl }, [artifact.packageName])]),
      ]),
    ]),
  ];

  if (artifact.defaultTarget) {
    details.push(
      element("div", { class: "inline-field" }, [
        element("label", { for: `ai-target-${artifact.id}` }, [`Install ${artifact.label} into`]),
        element(
          "select",
          { id: `ai-target-${artifact.id}`, "data-ai-target": artifact.id, disabled: true },
          targetOptions(artifact.targets),
        ),
      ]),
    );
  }

  const row = selectableRow({
    name: "aiArtifact",
    id: artifact.id,
    label: artifact.label,
    describedBy: artifact.notes.length > 0 ? artifactNotesId(artifact.id) : undefined,
    details,
  });

  // ADR-0026: notes, such as when the CLI's bootstrap installs the Calavera skill, stay visible
  // under the row's label, outside its closed details, and the checkbox names them in
  // aria-describedby, as an integration's notes are named.
  if (artifact.notes.length > 0) {
    row
      .querySelector(".row-head")
      .after(
        element("p", { class: "hint row-hint", id: artifactNotesId(artifact.id) }, [
          artifact.notes.join(" "),
        ]),
      );
  }

  if (artifact.requiresIntegrations) {
    row
      .querySelector("details")
      .before(
        element("div", { class: "row-problem", id: artifactProblemId(artifact.id), hidden: true }, [
          element("p", { class: "hint problem", id: artifactProblemTextId(artifact.id) }),
          element("div", { class: "actions" }),
        ]),
      );
  }

  return row;
}

/** @param {string} id */
function artifactProblemId(id) {
  return `artifact-problem-${id}`;
}

/**
 * The id of the sentence that says what is wrong, which the artifact's checkbox names in
 * aria-describedby while the problem lasts.
 *
 * @param {string} id
 */
function artifactProblemTextId(id) {
  return `artifact-problem-text-${id}`;
}

/**
 * The id of the hint that holds an AI artifact's notes, so its checkbox names them in
 * aria-describedby.
 *
 * @param {string} id
 */
function artifactNotesId(id) {
  return `artifact-notes-${id}`;
}

/** @param {string} group */
function selectArtifactGroup(group) {
  selectedArtifactGroup = group;
  for (const tab of artifactTabs.querySelectorAll('[role="tab"]')) {
    const selected = tab.dataset.group === group;
    tab.setAttribute("aria-selected", String(selected));
    tab.tabIndex = selected ? 0 : -1;
  }
  for (const panel of aiArtifacts.querySelectorAll('[role="tabpanel"]')) {
    panel.hidden = panel.dataset.group !== group;
  }
}

function renderAiTargetAll() {
  const targets = new Map(
    visibleAiArtifacts()
      .flatMap(({ targets }) => targets)
      .map((target) => [target.id, target.label]),
  );
  const current = aiTargetAll.value || DEFAULT_AI_TARGET;
  aiTargetAll.replaceChildren(
    ...[...targets].map(([id, label]) => element("option", { value: id }, [label])),
  );
  aiTargetAll.value = targets.has(current) ? current : ([...targets.keys()][0] ?? "");
  aiTargetAll.closest(".inline-field").hidden = targets.size === 0;
}

function renderAiArtifacts() {
  const selectedIds = new Set(
    [...form.querySelectorAll('[name="aiArtifact"]:checked')].map(({ value }) => value),
  );
  const targets = new Map(
    [...form.querySelectorAll("[data-ai-target]")].map((select) => [
      select.dataset.aiTarget,
      select.value,
    ]),
  );
  renderAiTargetAll();
  aiArtifacts.replaceChildren();
  artifactTabs.replaceChildren();

  const groups = groupedByCatalogGroup(visibleAiArtifacts());

  for (const [group, items] of groups) {
    const slug = group.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    artifactTabs.append(
      element(
        "button",
        {
          type: "button",
          class: "tab",
          role: "tab",
          id: `artifact-tab-${slug}`,
          "aria-controls": `artifact-panel-${slug}`,
          "data-group": group,
        },
        [`${group} (${items.length})`],
      ),
    );
    const panel = element(
      "div",
      {
        role: "tabpanel",
        id: `artifact-panel-${slug}`,
        "aria-labelledby": `artifact-tab-${slug}`,
        "data-group": group,
      },
      [element("ul", { class: "rows rows-grid" }, items.map(artifactRow))],
    );
    const selectedCount = items.filter(({ id }) => selectedIds.has(id)).length;

    // Phone layout (#572): each group also folds behind its own disclosure button. A
    // plain button, not a native <details>, wraps the panel so the panel's own children
    // (the checkboxes) stay reliably interactive once the browser makes a closed
    // <details>'s content inert: at wider tiers the toggle is hidden by CSS and the
    // tabs above control visibility exactly as before.
    aiArtifacts.append(
      element("div", { class: "artifact-group", "data-group": group }, [
        element(
          "button",
          {
            type: "button",
            class: "group-disclosure-toggle",
            id: `artifact-group-toggle-${slug}`,
            "aria-expanded": "false",
            "aria-controls": `artifact-panel-${slug}`,
          },
          [
            element("span", {}, [group]),
            element("span", { class: "group-disclosure-count", "data-group": group }, [
              `${selectedCount} of ${items.length}`,
            ]),
          ],
        ),
        panel,
      ]),
    );
  }

  for (const checkbox of form.querySelectorAll('[name="aiArtifact"]')) {
    checkbox.checked = selectedIds.has(checkbox.value);
  }
  for (const select of form.querySelectorAll("[data-ai-target]")) {
    const target = targets.get(select.dataset.aiTarget);
    if (target) select.value = target;
  }

  const [firstGroup] = groups.keys();
  selectArtifactGroup(groups.has(selectedArtifactGroup) ? selectedArtifactGroup : firstGroup);
}

/**
 * Updates each artifact group disclosure's "N of M" count without re-rendering the
 * groups themselves, so checking a box doesn't rebuild the tabs or lose focus.
 */
function updateArtifactGroupCounts() {
  const selectedIds = new Set(
    [...form.querySelectorAll('[name="aiArtifact"]:checked')].map(({ value }) => value),
  );

  for (const [group, items] of groupedByCatalogGroup(visibleAiArtifacts())) {
    const countElement = aiArtifacts.querySelector(
      `.group-disclosure-count[data-group="${CSS.escape(group)}"]`,
    );
    if (!countElement) continue;
    const selectedCount = items.filter(({ id }) => selectedIds.has(id)).length;
    countElement.textContent = `${selectedCount} of ${items.length}`;
  }
}

function selectIntegrations(integrationIds) {
  for (const checkbox of form.querySelectorAll('[name="integration"]')) {
    checkbox.checked = integrationIds.includes(checkbox.value);
  }
}

function syncAiTargetStates() {
  for (const targetInput of form.querySelectorAll("[data-ai-target]")) {
    const checkbox = form.querySelector(
      `[name="aiArtifact"][value="${targetInput.dataset.aiTarget}"]`,
    );
    targetInput.disabled = !checkbox?.checked;
  }
}

/**
 * Sets the target of every selected artifact that installs through a target adapter.
 *
 * @param {string} target
 */
function applyTargetToSelectedArtifacts(target) {
  for (const checkbox of form.querySelectorAll('[name="aiArtifact"]:checked')) {
    const select = form.querySelector(`[data-ai-target="${checkbox.value}"]`);
    if (select && artifactTargetIds(checkbox.value).includes(target)) {
      select.value = target;
      targetOverrides.delete(checkbox.value);
    }
  }
}

/** The Stryker integration's test runners, from its catalog metadata; the first is the default. */
function strykerRunnerChoices() {
  return listIntegrationOptions().find(({ id }) => id === "stryker")?.testRunners ?? [];
}

/** Renders one radio per runner the catalog lists, with the first checked and named as the default. */
function renderStrykerTestRunners() {
  const [defaultRunner] = strykerRunnerChoices();
  if (!defaultRunner) return;

  strykerHint.textContent = `Choose the test runner that the project's tests use. ${defaultRunner.label} is the default, and the recipe records only another choice.`;
  strykerTestRunners.replaceChildren(
    ...strykerRunnerChoices().map(({ id, label }) =>
      element("label", {}, [
        element("input", {
          type: "radio",
          name: "strykerTestRunner",
          value: id,
          checked: id === defaultRunner.id,
        }),
        label,
      ]),
    ),
  );
}

function syncIntegrationOptions() {
  const enabled = Boolean(
    form.querySelector('[name="integration"][value="stylelint-baseline"]:checked'),
  );
  baselineOptions.hidden = !enabled;
  repositoryControlsOptions.hidden = !form.querySelector(
    '[name="integration"][value="github-repository-controls"]:checked',
  );
  const htmlValidate = listIntegrationOptions().find(({ id }) => id === "html-validate");
  htmlValidateOptions.hidden = !(
    form.querySelector('[name="integration"][value="html-validate"]:checked') &&
    integrationOptionsSupported(htmlValidate, cliCompatibility.version)
  );
  const stryker = listIntegrationOptions().find(({ id }) => id === "stryker");
  strykerOptions.hidden = !(
    form.querySelector('[name="integration"][value="stryker"]:checked') &&
    strykerRunnerChoices().length > 0 &&
    integrationOptionsSupported(stryker, cliCompatibility.version)
  );
}

function selectedAiArtifacts() {
  return [...form.querySelectorAll('[name="aiArtifact"]:checked')].map((checkbox) => {
    const targetInput = form.querySelector(`[data-ai-target="${checkbox.value}"]`);
    return targetInput ? { id: checkbox.value, target: targetInput.value } : { id: checkbox.value };
  });
}

function recipe() {
  const data = new FormData(form);

  return composerRecipe({
    profile: String(data.get("profile") ?? ""),
    packageManager: data.get("packageManager") ? String(data.get("packageManager")) : undefined,
    integrations: integrationOrder.filter((id) => data.getAll("integration").includes(id)),
    aiArtifacts: selectedAiArtifacts(),
    baseline: {
      available: data.get("baselineAvailable"),
      severity: data.get("baselineSeverity"),
    },
    repositoryControls: {
      repository: data.get("repositoryControlsRepository"),
      requiredChecks: commaSeparatedValues(data.get("repositoryControlsRequiredChecks")),
      requireCodeqlResults: data.has("repositoryControlsRequireCodeql"),
    },
    // The panel is hidden when html-validate is not selected or the published CLI predates
    // the option; either way, quality keeps lint:html and the recipe records no option.
    htmlValidate: {
      quality: htmlValidateOptions.hidden || data.get("htmlValidateQuality") === "on",
    },
    // The panel is hidden when stryker is not selected; then the recipe records no runner.
    stryker: {
      testRunner: strykerOptions.hidden ? undefined : String(data.get("strykerTestRunner")),
    },
  });
}

/**
 * @param {{ label: string, command: string }} step
 * @param {string} copyLabel
 */
function commandStep({ label, command }, copyLabel) {
  return [
    element("span", { class: "hint" }, [label]),
    element("div", { class: "command" }, [
      element("code", {}, [command]),
      element("button", { type: "button", "data-copy": true, "aria-label": copyLabel }, ["Copy"]),
    ]),
  ];
}

function renderNextCommands() {
  const steps = composerNextCommands(selectedPackageManager());
  const step = (id) => steps.find((candidate) => candidate.id === id);

  nextCommands.replaceChildren(
    element(
      "li",
      { class: "command-step" },
      commandStep(step("applyDryRun"), "Copy the dry run command"),
    ),
    element(
      "li",
      { class: "command-step" },
      commandStep(step("applyRecipe"), "Copy the apply command"),
    ),
  );
  optionalCommand.replaceChildren(
    ...commandStep(step("agentBootstrap"), "Copy the agent bootstrap command"),
  );
  managedCommand.replaceChildren(
    ...commandStep(step("managedNew"), "Copy the managed project command"),
  );
}

/**
 * @param {number} count
 * @param {string} noun
 */
function counted(count, noun) {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

function renderRecipeSummary() {
  const data = new FormData(form);
  const profile = String(data.get("profile") ?? "");
  recipeSummary.replaceChildren(
    ...[
      `${profile.charAt(0).toUpperCase()}${profile.slice(1)} profile`,
      selectedPackageManager() ?? "npm",
      counted(data.getAll("integration").length, "integration"),
      counted(data.getAll("aiArtifact").length, "artifact"),
    ].map((text) => element("li", { class: "chip chip-summary" }, [text])),
  );
}

/** Phone layout (#572): the sticky bottom bar mirrors the recipe summary chips. */
function renderStickyBar() {
  const data = new FormData(form);
  const profile = String(data.get("profile") ?? "");
  const profileLabel = profile ? `${profile.charAt(0).toUpperCase()}${profile.slice(1)}` : "";

  stickyBarProfile.textContent = `${profileLabel}, ${selectedPackageManager() ?? "npm"}`;
  stickyBarCounts.textContent = `${counted(data.getAll("integration").length, "pack")}, ${counted(
    data.getAll("aiArtifact").length,
    "artifact",
  )}`;
}

/** The selected artifacts that miss an integration they require, as the CLI decides it. */
function requirementProblems() {
  const data = new FormData(form);
  return missingRequiredIntegrations(
    data.getAll("integration").map(String),
    data.getAll("aiArtifact").map(String),
  );
}

/**
 * Shows each missing integration on its artifact's row, with a button that selects it, marks the
 * artifact's checkbox invalid, and names the problem in the recipe's status (ADR-0036, Decision 6).
 */
function renderRequirementProblems() {
  const integrationLabels = new Map(listIntegrationOptions().map(({ id, label }) => [id, label]));
  const problems = requirementProblems();

  for (const artifact of visibleAiArtifacts()) {
    if (!artifact.requiresIntegrations) continue;

    const checkbox = form.querySelector(`[name="aiArtifact"][value="${artifact.id}"]`);
    const container = aiArtifacts.querySelector(`#${artifactProblemId(artifact.id)}`);
    const missing = problems
      .filter(({ artifactId }) => artifactId === artifact.id)
      .map(({ integrationId }) => ({
        id: integrationId,
        label: integrationLabels.get(integrationId),
      }));
    const message =
      missing.length > 0
        ? `Select the ${missing.map(({ label }) => label).join(" and ")} integration, or clear this artifact.`
        : "";

    checkbox.setCustomValidity(message);
    container.hidden = message === "";
    container.querySelector("p").textContent = message;
    container
      .querySelector(".actions")
      .replaceChildren(
        ...missing.map(({ id, label }) =>
          element(
            "button",
            { type: "button", class: "button button-secondary", "data-add-integration": id },
            [`Add ${label}`],
          ),
        ),
      );

    const describedBy = [
      artifact.notes.length > 0 ? artifactNotesId(artifact.id) : undefined,
      message ? artifactProblemTextId(artifact.id) : undefined,
    ]
      .filter(Boolean)
      .join(" ");
    if (describedBy) checkbox.setAttribute("aria-describedby", describedBy);
    else checkbox.removeAttribute("aria-describedby");
  }

  const summary = problems
    .map(
      ({ artifactId, integrationId }) =>
        `${allAiArtifactOptions.find(({ id }) => id === artifactId).label} needs the ${integrationLabels.get(integrationId)} integration, so the recipe cannot be saved or downloaded.`,
    )
    .join(" ");
  // Writing the same text again would announce it again.
  if (recipeProblem.textContent !== summary) recipeProblem.textContent = summary;
}

/**
 * Takes the person to the first selected artifact that misses an integration, opening its group,
 * and returns whether there is one. Apply refuses such a recipe, so it does not leave the page.
 */
function reportRequirementProblem() {
  const [problem] = requirementProblems();
  if (!problem) return false;

  const checkbox = form.querySelector(`[name="aiArtifact"][value="${problem.artifactId}"]`);
  const group = checkbox.closest(".artifact-group");
  selectArtifactGroup(group.dataset.group);
  group.querySelector(".group-disclosure-toggle").setAttribute("aria-expanded", "true");
  checkbox.reportValidity();
  return true;
}

function render() {
  renderRequirementProblems();
  try {
    output.textContent = JSON.stringify(recipe(), null, 2);
  } catch (error) {
    output.textContent = error instanceof Error ? error.message : String(error);
  }
  renderRecipeSummary();
  renderNextCommands();
  updateArtifactGroupCounts();
  renderStickyBar();
}

function setDefaults() {
  renderIntegrations();
  const profile = selectedProfile();
  selectIntegrations(profileDefaults[profile]);
  syncAiTargetStates();
  syncIntegrationOptions();
  render();
}

async function saveFile() {
  const contents = JSON.stringify(recipe(), null, 2);

  if (!globalThis.showSaveFilePicker) {
    downloadFile();
    return;
  }

  const handle = await showSaveFilePicker({
    suggestedName: "calavera.config.json",
    types: [
      {
        description: "JSON",
        accept: { "application/json": [".json"] },
      },
    ],
  });
  const writable = await handle.createWritable();
  await writable.write(`${contents}\n`);
  await writable.close();
}

function downloadFile(recipeContents = recipe()) {
  const blob = new Blob([`${JSON.stringify(recipeContents, null, 2)}\n`], {
    type: "application/json",
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "calavera.config.json";
  document.body.append(link);
  link.click();

  setTimeout(() => {
    link.remove();
    URL.revokeObjectURL(url);
  }, 100);
}

function downloadRecipe({ recipe: recipeInput } = {}) {
  const recipeContents = assertPublishedCliCompatibility(
    recipeInput === undefined ? recipe() : recipeInput,
    cliCompatibility.version,
  );
  downloadFile(recipeContents);

  return {
    downloaded: true,
    filename: "calavera.config.json",
    mimeType: "application/json",
    recipe: recipeContents,
    browserConstraint:
      "WebMCP can download recipes from the browser, but cannot dry-run or apply them to a project filesystem.",
  };
}

function revealWebMcpBanner() {
  webMcpBanner.hidden = false;
}

// download_recipe reads only recipe and ignores any other field, so the schema does not refuse one.
const downloadRecipeInputSchema = {
  type: "object",
  properties: {
    recipe: {
      type: "object",
      description: recipeToolInputDescriptions.optionalDownloadRecipe,
    },
  },
};

/**
 * Registers a WebMCP tool whose execute function first checks its input against the inputSchema it
 * registers (#1176). The browser does not check the input against the schema before it calls
 * execute, so this is the only check. `coreCheck` runs the core's own check on a refused input, so
 * the refusal carries the core's message. `registerTool` returns a promise that rejects when the
 * browser refuses the tool, for example a duplicate name (WebMCP specification, section 4.2). The
 * rejection is logged with the tool's name, and the returned promise resolves to whether the tool
 * was registered.
 *
 * @param {{ inputSchema: Record<string, unknown>, execute: (input: any, options?: unknown) => unknown, coreCheck?: (input: any) => unknown, [key: string]: unknown }} tool
 */
async function registerCheckedTool({ coreCheck, execute, ...tool }) {
  try {
    await document.modelContext.registerTool({
      ...tool,
      // The second argument carries the call's AbortSignal (ToolExecuteCallbackOptions).
      execute: async (input, options) =>
        execute(checkToolInput(tool.inputSchema, input, coreCheck), options),
    });
    return true;
  } catch (error) {
    console.info(`WebMCP did not register ${tool.name}.`, error);
    return false;
  }
}

// The WebMCP specification (section 4.1, "Extensions to Document") and Chrome's imperative API
// guide expose the tool registry as document.modelContext; neither documents navigator.modelContext.
async function registerWebMcpTools() {
  if (!document.modelContext?.registerTool) {
    return;
  }

  try {
    // Each registration settles on its own: the browser rejects one tool (a duplicate name, a
    // schema it cannot serialize) without touching the others, so one rejection does not stop the
    // rest. ADR-0018 Decision 2: the input and output schemas of the tools the MCP server shares
    // come from one definition in the core, through webMcpSchemas.
    const registered = await Promise.all([
      registerCheckedTool({
        name: "list_profiles",
        description: recipeToolDescriptions.list_profiles,
        ...webMcpSchemas.list_profiles,
        annotations: {
          readOnlyHint: true,
          untrustedContentHint: false,
        },
        execute: async () => {
          const response = listProfilesResponse({ browser: true });
          const supportedIds = new Set(
            filterIntegrationsForCli(listIntegrationOptions(), cliCompatibility.version).map(
              ({ id }) => id,
            ),
          );

          return {
            ...response,
            profiles: response.profiles.map((profile) => ({
              ...profile,
              defaultIntegrations: profile.defaultIntegrations.filter((id) => supportedIds.has(id)),
            })),
          };
        },
      }),

      registerCheckedTool({
        name: "list_integrations",
        description: recipeToolDescriptions.list_integrations,
        ...webMcpSchemas.list_integrations,
        annotations: {
          readOnlyHint: true,
          untrustedContentHint: false,
        },
        execute: async (input) => {
          const response = listIntegrationsResponse(input);
          return integrationResponseForCli(response, cliCompatibility.version);
        },
      }),

      registerCheckedTool({
        name: "describe_integration",
        description: recipeToolDescriptions.describe_integration,
        ...webMcpSchemas.describe_integration,
        coreCheck: ({ id }) => describeIntegrationResponse(id),
        annotations: {
          readOnlyHint: true,
          untrustedContentHint: false,
        },
        execute: async (input) => {
          const integration = describeIntegrationResponse(input.id);
          const [supportedIntegration] = filterIntegrationsForCli(
            [integration],
            cliCompatibility.version,
          );
          if (!supportedIntegration) {
            throw new Error(
              `${integration.id} is not available in the published Calavera CLI v${cliCompatibility.version}.`,
            );
          }
          return supportedIntegration;
        },
      }),

      registerCheckedTool({
        name: "list_ai_artifacts",
        description: recipeToolDescriptions.list_ai_artifacts,
        ...webMcpSchemas.list_ai_artifacts,
        annotations: {
          readOnlyHint: true,
          untrustedContentHint: false,
        },
        execute: async () =>
          artifactResponseForCli(
            listAiArtifactsResponse(recipe().ai ?? []),
            cliCompatibility.version,
          ),
      }),

      registerCheckedTool({
        name: "list_baseline_targets",
        description: recipeToolDescriptions.list_baseline_targets,
        ...webMcpSchemas.list_baseline_targets,
        annotations: { readOnlyHint: true, untrustedContentHint: false },
        execute: async () => ({ metadata: baselineMetadata, targets: listBaselineTargets() }),
      }),

      registerCheckedTool({
        name: "describe_baseline_target",
        description: recipeToolDescriptions.describe_baseline_target,
        ...webMcpSchemas.describe_baseline_target,
        coreCheck: ({ target }) => describeBaselineTarget(target),
        annotations: { readOnlyHint: true, untrustedContentHint: false },
        execute: async ({ target }) => describeBaselineTarget(target),
      }),

      registerCheckedTool({
        name: "search_baseline_features",
        description: recipeToolDescriptions.search_baseline_features,
        ...webMcpSchemas.search_baseline_features,
        annotations: { readOnlyHint: true, untrustedContentHint: false },
        execute: async ({ query, limit }) => ({
          metadata: baselineMetadata,
          features: searchBaselineFeatures(query, { limit }),
        }),
      }),

      registerCheckedTool({
        name: "recommend_baseline_target",
        description: recipeToolDescriptions.recommend_baseline_target,
        ...webMcpSchemas.recommend_baseline_target,
        coreCheck: ({ features }) => recommendBaselineTarget(features),
        annotations: { readOnlyHint: true, untrustedContentHint: false },
        execute: async ({ features }) => recommendBaselineTarget(features),
      }),

      registerCheckedTool({
        name: "compose_recipe",
        description: recipeToolDescriptions.compose_recipe,
        ...webMcpSchemas.compose_recipe,
        coreCheck: (input) => validateRecipeCompositionInput(input),
        annotations: {
          readOnlyHint: true,
          untrustedContentHint: false,
        },
        execute: async (input) => {
          const response = composeRecipeResponse(input, { browser: true });
          assertPublishedCliCompatibility(response.recipe, cliCompatibility.version);
          return response;
        },
      }),

      registerCheckedTool({
        name: "validate_recipe",
        description: recipeToolDescriptions.validate_recipe,
        ...webMcpSchemas.validate_recipe,
        annotations: {
          readOnlyHint: true,
          untrustedContentHint: false,
        },
        execute: async (input) => {
          const validation = validateRecipeResponse(input.recipe);
          if (!validation.ok) return validation;

          try {
            return {
              ok: true,
              recipe: assertPublishedCliCompatibility(input.recipe, cliCompatibility.version),
            };
          } catch (error) {
            return {
              ok: false,
              errors: [error instanceof Error ? error.message : String(error)],
            };
          }
        },
      }),

      registerCheckedTool({
        name: "explain_recipe",
        description: recipeToolDescriptions.explain_recipe,
        ...webMcpSchemas.explain_recipe,
        coreCheck: ({ recipe }) => validateRecipe(recipe),
        annotations: {
          readOnlyHint: true,
          untrustedContentHint: false,
        },
        execute: async (input) =>
          explanationResponseForCli(
            explainRecipeResponse(
              assertPublishedCliCompatibility(input.recipe, cliCompatibility.version),
            ),
            cliCompatibility.version,
          ),
      }),

      registerCheckedTool({
        name: "download_recipe",
        description: recipeToolDescriptions.download_recipe,
        inputSchema: downloadRecipeInputSchema,
        coreCheck: ({ recipe }) => recipe === undefined || validateRecipe(recipe),
        annotations: {
          readOnlyHint: false,
          untrustedContentHint: false,
        },
        execute: async (input) => downloadRecipe(input),
      }),
    ]);

    if (registered.includes(true)) {
      revealWebMcpBanner();
    }
  } catch (error) {
    console.info("WebMCP tool registration failed.", error);
  }
}

form.addEventListener("change", (event) => {
  if (event.target.name === "profile") {
    setDefaults();
    return;
  }
  if (event.target === aiTargetAll) {
    applyTargetToSelectedArtifacts(aiTargetAll.value);
  } else if (event.target.dataset.aiTarget) {
    targetOverrides.add(event.target.dataset.aiTarget);
  } else if (
    event.target.name === "aiArtifact" &&
    event.target.checked &&
    !targetOverrides.has(event.target.value)
  ) {
    const select = form.querySelector(`[data-ai-target="${event.target.value}"]`);
    if (select && artifactTargetIds(event.target.value).includes(aiTargetAll.value)) {
      select.value = aiTargetAll.value;
    }
  }
  syncAiTargetStates();
  syncIntegrationOptions();
  render();
});

artifactTabs.addEventListener("click", (event) => {
  const tab = event.target.closest('[role="tab"]');
  if (tab) selectArtifactGroup(tab.dataset.group);
});

artifactTabs.addEventListener("keydown", (event) => {
  const tabs = [...artifactTabs.querySelectorAll('[role="tab"]')];
  const currentIndex = tabs.indexOf(event.target);
  if (currentIndex === -1) return;

  const nextIndex = {
    ArrowLeft: (currentIndex - 1 + tabs.length) % tabs.length,
    ArrowRight: (currentIndex + 1) % tabs.length,
    Home: 0,
    End: tabs.length - 1,
  }[event.key];
  if (nextIndex === undefined) return;

  event.preventDefault();
  selectArtifactGroup(tabs[nextIndex].dataset.group);
  tabs[nextIndex].focus();
});

aiArtifacts.addEventListener("click", (event) => {
  const add = event.target.closest("[data-add-integration]");
  if (add) {
    const checkbox = add.closest(".row").querySelector('[name="aiArtifact"]');
    form.querySelector(`[name="integration"][value="${add.dataset.addIntegration}"]`).checked =
      true;
    syncIntegrationOptions();
    render();
    // The button is gone, so focus returns to the artifact it belonged to.
    checkbox.focus();
    return;
  }

  const toggle = event.target.closest(".group-disclosure-toggle");
  if (!toggle) return;
  toggle.setAttribute("aria-expanded", String(toggle.getAttribute("aria-expanded") !== "true"));
});

document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-copy]");
  if (!button) return;

  // navigator.clipboard is undefined outside secure contexts.
  if (!navigator.clipboard?.writeText) {
    console.info("Copying the command failed: the Clipboard API is not available.");
    return;
  }

  const command = button.closest(".command").querySelector("code").textContent;
  navigator.clipboard.writeText(command).then(
    () => {
      button.textContent = "Copied";
      setTimeout(() => {
        button.textContent = "Copy";
      }, 1500);
    },
    (error) => {
      console.info("Copying the command failed.", error);
    },
  );
});

/**
 * The desktop panel's Save button and the phone layout's sticky bar Save button both
 * call this same function (#572).
 */
function handleSaveClick() {
  if (reportRequirementProblem()) return;
  saveFile().catch((error) => {
    if (error.name !== "AbortError") {
      console.info(error);
    }
  });
}

document.querySelector("#save").addEventListener("click", handleSaveClick);
document.querySelector("#save-sticky").addEventListener("click", handleSaveClick);
document.querySelector("#download").addEventListener("click", () => {
  if (reportRequirementProblem()) return;
  downloadFile();
});

renderAiArtifacts();
renderStrykerTestRunners();
setDefaults();
registerWebMcpTools();

loadPublishedCliCompatibility().then((compatibility) => {
  const selectedIds = new FormData(form).getAll("integration").map(String);
  cliCompatibility = compatibility;
  renderIntegrations();
  renderAiArtifacts();
  const supportedIds = supportedIntegrationIds();
  selectIntegrations(selectedIds.filter((id) => supportedIds.has(id)));
  syncAiTargetStates();
  syncIntegrationOptions();
  render();
});
