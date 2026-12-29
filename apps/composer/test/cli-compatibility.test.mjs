import assert from "node:assert/strict";
import test from "node:test";

import Ajv from "ajv";
import { integrationCatalog } from "../../../packages/cli/src/catalog.js";
import { aiArtifactCatalog } from "../../../packages/cli/src/ai/catalog.js";
import {
  aiArtifactsResponse,
  composeRecipeResponse,
  describeIntegrationResponse,
  explainRecipeResponse,
  listAiArtifactOptions,
  listIntegrationsResponse,
  profileCatalog,
} from "../../../packages/cli/src/recipe.js";
import { webMcpToolSchemas } from "../../../packages/cli/src/tool-schemas.js";
import {
  artifactResponseForCli,
  assertRecipeArtifactsSupported,
  assertRecipeIntegrationsSupported,
  assertRecipeProfileSupported,
  CLI_VERSION_PATTERN,
  explanationResponseForCli,
  filterArtifactsForCli,
  filterIntegrationsForCli,
  filterProfilesForCli,
  integrationResponseForCli,
  isFallbackCliIntegration,
  loadPublishedCliCompatibility,
  SAFE_CLI_FALLBACK_VERSION,
  startsManagedProjects,
  versionSatisfiesCompatibility,
  versionMeetsMinimum,
} from "../cli-compatibility.js";
import viteConfig from "../vite.config.js";

const webMcpSchemas = webMcpToolSchemas();

test("WebMCP release-environment schema accepts every disabled representation", () => {
  const validate = new Ajv({ strict: true }).compile(
    webMcpSchemas.compose_recipe.inputSchema.properties.integrationOptions.properties[
      "github-repository-controls"
    ].properties.releaseEnvironment,
  );

  assert.equal(validate(false), true);
  assert.equal(validate(null), true);
  assert.equal(validate({ reviewers: ["octocat"] }), true);
  assert.equal(validate({}), false);
  assert.equal(validate({ reviewers: ["octocat"], waitTimer: 43_201 }), false);
});

test("the Composer's integration responses match the WebMCP output schemas", () => {
  const ajv = new Ajv({ allErrors: true, strict: false });
  for (const version of [SAFE_CLI_FALLBACK_VERSION, "6.2.1"]) {
    const list = integrationResponseForCli(listIntegrationsResponse(), version);
    assert.equal(ajv.validate(webMcpSchemas.list_integrations.outputSchema, list), true, version);

    for (const integration of filterIntegrationsForCli(list.integrations, version)) {
      assert.equal(
        ajv.validate(
          webMcpSchemas.describe_integration.outputSchema,
          describeIntegrationResponse(integration.id),
        ),
        true,
        integration.id,
      );
    }
  }
});

test("version comparison keeps unreleased integrations behind their CLI release", () => {
  assert.equal(versionMeetsMinimum("2.2.0", "2.3.0"), false);
  assert.equal(versionMeetsMinimum("2.3.0-alpha", "2.3.0-beta"), false);
  assert.equal(versionMeetsMinimum("2.3.0-beta", "2.3.0-alpha"), true);
  assert.equal(versionMeetsMinimum("2.3.0-beta.2", "2.3.0-beta.11"), false);
  assert.equal(versionMeetsMinimum("2.3.0-next.1", "2.3.0"), false);
  assert.equal(versionMeetsMinimum("2.3.0", "2.3.0-next.1"), true);
  assert.equal(versionMeetsMinimum("2.3.0", "2.3.0"), true);
  assert.equal(versionMeetsMinimum("3.0.0", "2.3.0"), true);
});

test("artifact compatibility honors complete Calavera version ranges", () => {
  assert.equal(versionSatisfiesCompatibility("2.3.0", ">=2.3.0 <3"), true);
  assert.equal(versionSatisfiesCompatibility("2.4.0-next.1", ">=2.4.0 <3"), false);
  assert.equal(versionSatisfiesCompatibility("2.4.0", ">=2.4.0 <3"), true);
  assert.equal(versionSatisfiesCompatibility("3.0.0", ">=2.4.0 <3"), false);
  assert.equal(versionSatisfiesCompatibility("2.5.0", "^2.4.0"), true);
  assert.throws(
    () => versionSatisfiesCompatibility("2.4.0", "not a semver range"),
    /Invalid Calavera compatibility range/,
  );
});

test("every post-v2.2 integration declares its minimum CLI version", () => {
  for (const integration of integrationCatalog) {
    if (isFallbackCliIntegration(integration.id)) continue;
    assert.equal(typeof integration.minimumCliVersion, "string", integration.id);
    assert.match(integration.minimumCliVersion, CLI_VERSION_PATTERN, integration.id);
  }
});

test("an options minimum CLI version is exact and not below the integration's minimum", () => {
  const withOptionsMinimum = integrationCatalog.filter(
    (integration) => integration.optionsMinimumCliVersion !== undefined,
  );

  assert.ok(withOptionsMinimum.length > 0);
  for (const integration of withOptionsMinimum) {
    assert.match(integration.optionsMinimumCliVersion, CLI_VERSION_PATTERN, integration.id);
    assert.ok(
      versionMeetsMinimum(
        integration.optionsMinimumCliVersion,
        integration.minimumCliVersion ?? SAFE_CLI_FALLBACK_VERSION,
      ),
      `${integration.id}: optionsMinimumCliVersion is below minimumCliVersion`,
    );
  }
});

test("v2.2 compatibility excludes post-v2.2 integrations until v2.3 is published", () => {
  const v220Ids = filterIntegrationsForCli(integrationCatalog, "2.2.0").map(({ id }) => id);
  const v230Ids = filterIntegrationsForCli(integrationCatalog, "2.3.0").map(({ id }) => id);

  assert.equal(v220Ids.includes("stylelint-logical-css"), false);
  assert.equal(v220Ids.includes("knip"), false);
  assert.equal(v220Ids.includes("varlock"), false);
  assert.equal(v220Ids.includes("stylelint-baseline"), true);
  assert.equal(v230Ids.includes("stylelint-logical-css"), true);
  assert.equal(v230Ids.includes("knip"), true);
  assert.equal(v230Ids.includes("varlock"), true);
});

test("repository controls require the Calavera 2.5 CLI contract", () => {
  const before = filterIntegrationsForCli(integrationCatalog, "2.4.0").map(({ id }) => id);
  const supported = filterIntegrationsForCli(integrationCatalog, "2.5.0").map(({ id }) => id);

  assert.equal(before.includes("github-repository-controls"), false);
  assert.equal(supported.includes("github-repository-controls"), true);
});

test("WebMCP catalog responses and recipes use the same published CLI boundary", () => {
  const response = integrationResponseForCli(
    { profile: "minimal", integrations: integrationCatalog },
    "2.2.0",
  );

  assert.equal(
    response.integrations.some(({ id }) => id === "knip"),
    false,
  );
  assert.throws(
    () =>
      assertRecipeIntegrationsSupported(
        { integrations: ["stylelint-logical-css"] },
        integrationCatalog,
        "2.2.0",
      ),
    /does not support: stylelint-logical-css/,
  );
  assert.deepEqual(
    assertRecipeIntegrationsSupported(
      { integrations: ["stylelint-logical-css"] },
      integrationCatalog,
      "2.3.0",
    ),
    { integrations: ["stylelint-logical-css"] },
  );

  const artifactResponse = artifactResponseForCli({ artifacts: aiArtifactCatalog }, "2.3.0");
  assert.equal(
    artifactResponse.artifacts.some(({ id }) => id === "skill-release-with-confidence"),
    false,
  );
  assert.throws(
    () =>
      assertRecipeArtifactsSupported(
        { ai: [{ id: "skill-release-with-confidence" }] },
        aiArtifactCatalog,
        "2.3.0",
      ),
    /does not support these AI artifacts: skill-release-with-confidence/,
  );
  assert.deepEqual(
    assertRecipeArtifactsSupported(
      { ai: [{ id: "skill-release-with-confidence" }] },
      aiArtifactCatalog,
      "2.4.0",
    ),
    { ai: [{ id: "skill-release-with-confidence" }] },
  );
});

test("every profile declares its minimum CLI version", () => {
  for (const profile of profileCatalog) {
    assert.equal(typeof profile.minimumCliVersion, "string", profile.id);
    assert.match(profile.minimumCliVersion, CLI_VERSION_PATTERN, profile.id);
  }
});

test("v3.0.0 compatibility excludes the default profile until v4.0.0 is published", () => {
  const v300Ids = filterProfilesForCli(profileCatalog, "3.0.0").map(({ id }) => id);
  const v400Ids = filterProfilesForCli(profileCatalog, "4.0.0").map(({ id }) => id);

  assert.deepEqual(v300Ids, ["minimal"]);
  assert.deepEqual(v400Ids, ["default", "minimal"]);
});

test("a default recipe is refused below the CLI release that accepts it", () => {
  assert.throws(
    () => assertRecipeProfileSupported({ profile: "default" }, profileCatalog, "3.0.0"),
    /The published Calavera CLI v3\.0\.0 does not support: default/,
  );
  assert.deepEqual(assertRecipeProfileSupported({ profile: "default" }, profileCatalog, "4.0.0"), {
    profile: "default",
  });
  assert.deepEqual(assertRecipeProfileSupported({ profile: "minimal" }, profileCatalog, "3.0.0"), {
    profile: "minimal",
  });
});

test("release-with-confidence remains hidden until CLI 2.4.0 is published", () => {
  const v230Ids = filterArtifactsForCli(aiArtifactCatalog, "2.3.0").map(({ id }) => id);
  const v240Ids = filterArtifactsForCli(aiArtifactCatalog, "2.4.0").map(({ id }) => id);

  assert.equal(v230Ids.includes("skill-release-with-confidence"), false);
  assert.equal(v240Ids.includes("skill-release-with-confidence"), true);
});

// ADR-0036, Decision 6: CLI 8.0.0 does not know that the skill requires its rules, so it would
// accept a recipe without them.
test("typescript-types remains hidden until CLI 8.1.0 is published", () => {
  const v800Ids = filterArtifactsForCli(aiArtifactCatalog, "8.0.0").map(({ id }) => id);
  const v810Ids = filterArtifactsForCli(aiArtifactCatalog, "8.1.0").map(({ id }) => id);

  assert.equal(v800Ids.includes("skill-typescript-types"), false);
  assert.equal(v810Ids.includes("skill-typescript-types"), true);
});

// ADR-0026, Decision 8: the note about the bootstrap's rule describes CLI behavior that starts at
// bootstrapRule.minimumCliVersion, so an older published CLI gets the row without it.
test("filterArtifactsForCli keeps the bootstrap rule notes only for a CLI that follows the rule", () => {
  const skill = listAiArtifactOptions().find(({ id }) => id === "skill-calavera");
  assert.ok(skill?.bootstrapRule);
  const minimum = skill.bootstrapRule.minimumCliVersion;
  const before = filterArtifactsForCli(listAiArtifactOptions(), "7.0.1").find(
    ({ id }) => id === "skill-calavera",
  );
  const from = filterArtifactsForCli(listAiArtifactOptions(), minimum).find(
    ({ id }) => id === "skill-calavera",
  );

  assert.deepEqual(before?.notes, []);
  assert.equal(
    before?.description,
    skill.description.slice(0, -skill.notes.map((note) => ` ${note}`).join("").length),
  );
  assert.ok(!before?.description.includes("--config"));
  assert.deepEqual(from?.notes, skill.notes);
  assert.equal(from?.description, skill.description);

  const olderResponse = artifactResponseForCli(aiArtifactsResponse(), "7.0.1");
  assert.deepEqual(olderResponse.artifacts.find(({ id }) => id === "skill-calavera")?.notes, []);
  const otherIds = listAiArtifactOptions()
    .filter(({ bootstrapRule }) => bootstrapRule === undefined)
    .map(({ id }) => id);
  for (const artifact of filterArtifactsForCli(listAiArtifactOptions(), "7.0.1")) {
    if (otherIds.includes(artifact.id)) {
      assert.deepEqual(
        artifact,
        listAiArtifactOptions().find(({ id }) => id === artifact.id),
      );
    }
  }
});

test("filterArtifactsForCli removes only notes it can find at the end of the description", () => {
  const skill = listAiArtifactOptions().find(({ id }) => id === "skill-calavera");
  assert.ok(skill);
  const edited = { ...skill, description: "Written elsewhere." };

  assert.deepEqual(filterArtifactsForCli([edited], "7.0.1"), [{ ...edited, notes: [] }]);
  // The raw catalog carries bootstrapRule without notes, and passes through unchanged.
  const raw = aiArtifactCatalog.find(({ id }) => id === "skill-calavera");
  assert.deepEqual(filterArtifactsForCli([raw], "7.0.1"), [raw]);
});

// #1659, #1660, ADR-0037: CLI 8.1.0 and earlier stop on both tools where Vite+ does not manage the
// project, and refuse integrationOptions.bombadil, so the texts must not promise more for them. The
// notes are written out, as a contract: a catalog change must update them.
const needsVitePlus = "Needs a project that Vite+ manages.";
const appliesInPackage =
  "Applies in a single-package project or a workspace member, not at a workspace root.";
const bombadilNotes = [
  "Adds a test:explore script, which quality does not run.",
  "Its tool runs only on macOS on Apple silicon, Linux on x64, and Linux on arm64.",
  appliesInPackage,
];
for (const { id, before, from } of [
  {
    id: "fast-check",
    before: [needsVitePlus, appliesInPackage],
    from: [appliesInPackage],
  },
  {
    id: "bombadil",
    before: [needsVitePlus, ...bombadilNotes],
    from: [
      "Needs a project that Vite+ manages, or the command that serves the app, recorded in integrationOptions.bombadil.serve.",
      ...bombadilNotes,
    ],
  },
]) {
  test(`${id} says that it needs Vite+ before CLI 8.2.0, when listed, described, and explained`, () => {
    const current = describeIntegrationResponse(id);
    const explanation = explainRecipeResponse(
      composeRecipeResponse({ profile: "minimal", tools: [id] }).recipe,
    );
    assert.equal(current.withoutVitePlusMinimumCliVersion, "8.2.0");

    for (const [cliVersion, notes] of /** @type {const} */ ([
      ["8.1.0", before],
      ["8.2.0", from],
    ])) {
      const listed = integrationResponseForCli(
        listIntegrationsResponse(),
        cliVersion,
      ).integrations.find((integration) => integration.id === id);
      const [described] = filterIntegrationsForCli([current], cliVersion);
      const [explained] = explanationResponseForCli(explanation, cliVersion).integrations;

      const sentences = `${current.summary} ${current.label}. Category: ${current.group}. Status: ${current.status}.`;
      for (const integration of [listed, described]) {
        assert.deepEqual(integration.notes, notes, cliVersion);
        assert.equal(integration.description, `${sentences} ${notes.join(" ")}`, cliVersion);
      }
      assert.equal(
        explained.reason,
        `Explicitly selected in the recipe. ${notes.join(" ")}`,
        cliVersion,
      );
    }
    assert.deepEqual(filterIntegrationsForCli([current], "8.2.0"), [current]);
    assert.deepEqual(explanationResponseForCli(explanation, "8.2.0"), explanation);
  });
}

test("published CLI lookup fails closed to the known v2.2 catalog", async () => {
  const compatibility = await loadPublishedCliCompatibility(async () => {
    throw new Error("registry unavailable");
  });

  assert.deepEqual(compatibility, {
    version: SAFE_CLI_FALLBACK_VERSION,
    source: "fallback",
  });
});

test("published CLI lookup accepts valid npm latest metadata", async () => {
  const compatibility = await loadPublishedCliCompatibility(async () => ({
    ok: true,
    json: async () => ({ version: "2.3.0" }),
  }));

  assert.deepEqual(compatibility, { version: "2.3.0", source: "npm" });
});

test("Composer build rejects Node-only modules in its browser graph", () => {
  const browserOnlyPlugin = viteConfig.plugins.find(
    ({ name }) => name === "browser-only-module-graph",
  );

  assert.ok(browserOnlyPlugin);
  assert.equal(browserOnlyPlugin.enforce, "pre");
  assert.throws(
    () =>
      browserOnlyPlugin.resolveId.call(
        {
          error(message) {
            throw new Error(message);
          },
        },
        "node:path",
        "packages/cli/src/recipe.js",
      ),
    {
      message: "Node-only module node:path reached the Composer from packages/cli/src/recipe.js.",
    },
  );
});

test("Composer build keeps Zod out of its browser graph", () => {
  const browserOnlyPlugin = viteConfig.plugins.find(
    ({ name }) => name === "browser-only-module-graph",
  );
  const context = {
    error(message) {
      throw new Error(message);
    },
  };

  for (const source of ["zod", "zod/mini"]) {
    assert.throws(
      () => browserOnlyPlugin.resolveId.call(context, source, "packages/cli/src/tool-schemas.js"),
      {
        message: `${source} reached the Composer from packages/cli/src/tool-schemas.js. The build generates the WebMCP schemas, so the page needs no Zod.`,
      },
    );
  }
});

test("the build generates the WebMCP schemas from the core's shared tool definitions", async () => {
  // #1051 owner decision of 2026-11-22: the schemas are generated at build time from
  // sharedToolSchemas, so Zod stays out of the bundle and no generated copy can go stale.
  const plugin = viteConfig.plugins.find(({ name }) => name === "webmcp-tool-schemas");
  assert.ok(plugin);
  const id = plugin.resolveId("virtual:webmcp-tool-schemas");
  assert.equal(typeof id, "string");
  assert.equal(plugin.resolveId("./script.js"), undefined);

  const source = await plugin.load(id);
  const exported = JSON.parse(source.replace(/^export default /, "").replace(/;\s*$/, ""));
  assert.deepEqual(exported, webMcpToolSchemas());
  assert.equal(await plugin.load("/script.js"), undefined);
});

test("stryker is offered from the CLI that added it and hidden from older ones", () => {
  const stryker = integrationCatalog.find(({ id }) => id === "stryker");

  assert.equal(stryker?.minimumCliVersion, "6.2.0");
  assert.equal(
    filterIntegrationsForCli(integrationCatalog, "6.1.9").some(({ id }) => id === "stryker"),
    false,
  );
  assert.equal(
    filterIntegrationsForCli(integrationCatalog, "6.2.0").some(({ id }) => id === "stryker"),
    true,
  );
  assert.throws(
    () =>
      assertRecipeIntegrationsSupported({ integrations: ["stryker"] }, integrationCatalog, "6.1.9"),
    /does not support: stryker/,
  );
});

test("a managed project can be started from CLI 8.0.0, and not from the fallback version", () => {
  assert.equal(startsManagedProjects("7.2.0"), false);
  assert.equal(startsManagedProjects("8.0.0-next.0"), false);
  assert.equal(startsManagedProjects("8.0.0"), true);
  assert.equal(startsManagedProjects("8.1.0"), true);
  assert.equal(startsManagedProjects(SAFE_CLI_FALLBACK_VERSION), false);
});
