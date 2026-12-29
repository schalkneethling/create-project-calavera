import satisfies from "semver/functions/satisfies.js";
import validRange from "semver/ranges/valid.js";

import { integrationCatalog } from "../../packages/cli/src/catalog.js";
import { integrationNotes } from "../../packages/cli/src/recipe.js";

export const NPM_LATEST_CLI_URL = "https://registry.npmjs.org/create-project-calavera/latest";
export const SAFE_CLI_FALLBACK_VERSION = "2.2.0";
export const CLI_VERSION_PATTERN =
  /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-((?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*)(?:\.(?:0|[1-9]\d*|\d*[A-Za-z-][0-9A-Za-z-]*))*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

const fallbackIntegrationIds = new Set([
  "editorconfig",
  "react-doctor",
  "stylelint",
  "stylelint-standard",
  "stylelint-order",
  "stylelint-baseline",
  "stylelint-scss",
  "stylelint-stylistic",
  "css-property-type-validator",
]);

function parseVersion(version) {
  const match = CLI_VERSION_PATTERN.exec(version);
  if (!match) throw new Error(`Invalid Calavera CLI version: ${version}.`);

  return {
    numbers: match.slice(1, 4).map(Number),
    prerelease: match[4]?.split(".") ?? [],
  };
}

function comparePrereleaseIdentifiers(current, minimum) {
  const length = Math.max(current.length, minimum.length);

  for (let index = 0; index < length; index += 1) {
    const currentIdentifier = current[index];
    const minimumIdentifier = minimum[index];
    if (currentIdentifier === undefined) return -1;
    if (minimumIdentifier === undefined) return 1;
    if (currentIdentifier === minimumIdentifier) continue;

    const currentIsNumeric = /^\d+$/.test(currentIdentifier);
    const minimumIsNumeric = /^\d+$/.test(minimumIdentifier);
    if (currentIsNumeric && minimumIsNumeric) {
      return Number(currentIdentifier) > Number(minimumIdentifier) ? 1 : -1;
    }
    if (currentIsNumeric !== minimumIsNumeric) return currentIsNumeric ? -1 : 1;
    return currentIdentifier > minimumIdentifier ? 1 : -1;
  }

  return 0;
}

function compareVersions(version, referenceVersion) {
  const current = parseVersion(version);
  const reference = parseVersion(referenceVersion);

  for (let index = 0; index < current.numbers.length; index += 1) {
    if (current.numbers[index] !== reference.numbers[index]) {
      return current.numbers[index] > reference.numbers[index] ? 1 : -1;
    }
  }

  if (current.prerelease.length === 0 && reference.prerelease.length === 0) return 0;
  if (current.prerelease.length === 0) return 1;
  if (reference.prerelease.length === 0) return -1;
  return comparePrereleaseIdentifiers(current.prerelease, reference.prerelease);
}

export function versionMeetsMinimum(version, minimumVersion) {
  return compareVersions(version, minimumVersion) >= 0;
}

// The first CLI that has --managed, and whose apply removes Calavera's own files from a project it
// does not manage (ADR-0035, Decision 10). An earlier one refuses the flag and keeps the files.
const MANAGED_MODE_CLI_VERSION = "8.0.0";

export function startsManagedProjects(cliVersion) {
  return versionMeetsMinimum(cliVersion, MANAGED_MODE_CLI_VERSION);
}

export function versionSatisfiesCompatibility(version, compatibility) {
  if (!validRange(compatibility)) {
    throw new Error(`Invalid Calavera compatibility range: ${compatibility}.`);
  }
  return satisfies(version, compatibility);
}

export function isFallbackCliIntegration(id) {
  return fallbackIntegrationIds.has(id);
}

function minimumCliVersionForIntegration(integration) {
  if (integration.minimumCliVersion) return integration.minimumCliVersion;
  if (isFallbackCliIntegration(integration.id)) return SAFE_CLI_FALLBACK_VERSION;

  throw new Error(
    `Integration ${integration.id} must declare minimumCliVersion before the hosted Composer can offer it.`,
  );
}

function noteSuffix(notes) {
  return notes.map((note) => ` ${note}`).join("");
}

function stillNeedsVitePlus(integration, cliVersion) {
  const minimumCliVersion = integration?.withoutVitePlusMinimumCliVersion;
  return Boolean(minimumCliVersion) && !versionMeetsMinimum(cliVersion, minimumCliVersion);
}

/**
 * The integration with the note that it needs Vite+, when the CLI is older than the first version
 * that offers it without Vite+ (`withoutVitePlusMinimumCliVersion`). That CLI still stops apply, so
 * the person has to be told. A catalog entry without notes passes through unchanged.
 */
function withVitePlusNoteBefore(integration, cliVersion) {
  if (!integration.notes || !stillNeedsVitePlus(integration, cliVersion)) return integration;

  const notes = integrationNotes({ ...integration, requiresVitePlus: true });
  const suffix = noteSuffix(integration.notes);
  return {
    ...integration,
    notes,
    description: integration.description.endsWith(suffix)
      ? `${integration.description.slice(0, -suffix.length)}${noteSuffix(notes)}`
      : integration.description,
  };
}

export function filterIntegrationsForCli(integrations, cliVersion) {
  return integrations
    .filter((integration) =>
      versionMeetsMinimum(cliVersion, minimumCliVersionForIntegration(integration)),
    )
    .map((integration) => withVitePlusNoteBefore(integration, cliVersion));
}

/** `explain_recipe` ends each reason with the integration's notes, so an older CLI needs them too. */
export function explanationResponseForCli(response, cliVersion) {
  return {
    ...response,
    integrations: response.integrations.map((explained) => {
      const entry = integrationCatalog.find(({ id }) => id === explained.id);
      if (!stillNeedsVitePlus(entry, cliVersion)) return explained;

      const suffix = noteSuffix(integrationNotes(entry));
      if (!explained.reason.endsWith(suffix)) return explained;
      return {
        ...explained,
        reason: `${explained.reason.slice(0, -suffix.length)}${noteSuffix(
          integrationNotes({ ...entry, requiresVitePlus: true }),
        )}`,
      };
    }),
  };
}

export function integrationResponseForCli(response, cliVersion) {
  return {
    ...response,
    integrations: filterIntegrationsForCli(response.integrations, cliVersion),
  };
}

/**
 * The artifact without the notes about the bootstrap's rule, and without the sentences they add to
 * its description, when the CLI is older than the version that follows the rule (ADR-0026). A note
 * that describes the rule would be wrong for such a CLI. Only `listAiArtifactOptions` adds notes,
 * and it appends each one to the description after a space; a catalog entry without notes passes
 * through unchanged.
 */
function withoutBootstrapRuleNotesBefore(artifact, cliVersion) {
  const minimumCliVersion = artifact.bootstrapRule?.minimumCliVersion;
  if (
    !minimumCliVersion ||
    !artifact.notes?.length ||
    versionMeetsMinimum(cliVersion, minimumCliVersion)
  ) {
    return artifact;
  }

  const suffix = noteSuffix(artifact.notes);
  return {
    ...artifact,
    notes: [],
    description: artifact.description.endsWith(suffix)
      ? artifact.description.slice(0, -suffix.length)
      : artifact.description,
  };
}

export function filterArtifactsForCli(artifacts, cliVersion) {
  return artifacts
    .filter((artifact) => {
      const compatibility = artifact.compatibility?.calavera;
      if (typeof compatibility !== "string") {
        throw new Error(
          `Artifact ${artifact.id} must declare Calavera compatibility before the hosted Composer can offer it.`,
        );
      }
      return versionSatisfiesCompatibility(cliVersion, compatibility);
    })
    .map((artifact) => withoutBootstrapRuleNotesBefore(artifact, cliVersion));
}

export function artifactResponseForCli(response, cliVersion) {
  return {
    ...response,
    artifacts: filterArtifactsForCli(response.artifacts, cliVersion),
  };
}

export function assertRecipeIntegrationsSupported(recipe, integrations, cliVersion) {
  const supportedIds = new Set(
    filterIntegrationsForCli(integrations, cliVersion).map(({ id }) => id),
  );
  const unsupportedIds = recipe.integrations.filter((id) => !supportedIds.has(id));

  if (unsupportedIds.length > 0) {
    throw new Error(
      `The published Calavera CLI v${cliVersion} does not support: ${unsupportedIds.join(
        ", ",
      )}. Wait for the required CLI release before downloading this recipe.`,
    );
  }

  return recipe;
}

/**
 * Whether the CLI accepts the integration's integrationOptions entry. Options
 * without their own minimum arrived with the integration.
 */
export function integrationOptionsSupported(integration, cliVersion) {
  return (
    !integration.optionsMinimumCliVersion ||
    versionMeetsMinimum(cliVersion, integration.optionsMinimumCliVersion)
  );
}

export function assertRecipeIntegrationOptionsSupported(recipe, integrations, cliVersion) {
  const unsupportedIds = Object.keys(recipe.integrationOptions ?? {}).filter((id) => {
    const integration = integrations.find((candidate) => candidate.id === id);
    return integration && !integrationOptionsSupported(integration, cliVersion);
  });

  if (unsupportedIds.length > 0) {
    throw new Error(
      `The published Calavera CLI v${cliVersion} does not support integrationOptions for: ${unsupportedIds.join(
        ", ",
      )}. Wait for the required CLI release before downloading this recipe.`,
    );
  }

  return recipe;
}

export function assertRecipeArtifactsSupported(recipe, artifacts, cliVersion) {
  const supportedIds = new Set(filterArtifactsForCli(artifacts, cliVersion).map(({ id }) => id));
  const unsupportedIds = (recipe.ai ?? [])
    .map((item) => {
      if (item.id) return supportedIds.has(item.id) ? undefined : item.id;
      const artifact = artifacts.find(
        (candidate) => candidate.type === item.type && candidate.src === item.src,
      );
      return artifact && !supportedIds.has(artifact.id) ? artifact.id : undefined;
    })
    .filter(Boolean);

  if (unsupportedIds.length > 0) {
    throw new Error(
      `The published Calavera CLI v${cliVersion} does not support these AI artifacts: ${unsupportedIds.join(
        ", ",
      )}. Wait for the required CLI release before downloading this recipe.`,
    );
  }

  return recipe;
}

export function filterProfilesForCli(profiles, cliVersion) {
  return profiles.filter((profile) => {
    if (typeof profile.minimumCliVersion !== "string") {
      throw new Error(
        `Profile ${profile.id} must declare minimumCliVersion before the hosted Composer can offer it.`,
      );
    }
    return versionMeetsMinimum(cliVersion, profile.minimumCliVersion);
  });
}

export function assertRecipeProfileSupported(recipe, profiles, cliVersion) {
  const supportedIds = new Set(filterProfilesForCli(profiles, cliVersion).map(({ id }) => id));
  const unsupportedIds = supportedIds.has(recipe.profile) ? [] : [recipe.profile];

  if (unsupportedIds.length > 0) {
    throw new Error(
      `The published Calavera CLI v${cliVersion} does not support: ${unsupportedIds.join(
        ", ",
      )}. Wait for the required CLI release before downloading this recipe.`,
    );
  }

  return recipe;
}

export async function loadPublishedCliCompatibility(fetchLatest = globalThis.fetch) {
  try {
    const response = await fetchLatest(NPM_LATEST_CLI_URL, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) throw new Error(`npm registry returned ${response.status}.`);

    const metadata = await response.json();
    parseVersion(metadata.version);
    return { version: metadata.version, source: "npm" };
  } catch {
    return { version: SAFE_CLI_FALLBACK_VERSION, source: "fallback" };
  }
}
