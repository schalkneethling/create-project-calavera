// Property-based tests for the GitHub repository controls options (#1489). The example-based tests
// in github-repository-controls.test.mjs and shared-tool-schemas.test.mjs pin chosen cases; these
// state rules that hold for every input and let fast-check generate the inputs and shrink any
// failure to the smallest one. Each property runs fast-check's default 100 cases with a fresh seed,
// and a failure prints the seed and the shrunk counterexample, so it can be replayed with
// `fc.assert(property, { seed, path })`.
import assert from "node:assert/strict";
import test from "node:test";

import Ajv from "ajv";
import fc from "fast-check";

import {
  CODEQL_LANGUAGES,
  CODEQL_QUERY_SUITES,
  DEPENDABOT_ECOSYSTEMS,
  MERGE_METHODS,
  RELEASE_ENVIRONMENT_MAX_WAIT_TIMER,
  normalizeGithubRepositoryControlsOptions as normalize,
} from "../src/github-repository-controls-options.js";
import { composeRecipeResponse } from "../src/recipe.js";
import { sharedToolSchemas, webMcpToolSchemas } from "../src/tool-schemas.js";

// The characters REPOSITORY_NAME_PATTERN allows in an owner or a name.
const NAME_CHARACTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-";
// Every character String.prototype.trim removes, which is also the set regular expressions match
// with \s: the WhiteSpace and LineTerminator code points of ECMAScript.
const TRIMMED_WHITESPACE = [
  ..."\t\n\v\f\r \u00a0\u1680\u2028\u2029\u202f\u205f\u3000\ufeff",
  ...Array.from({ length: 11 }, (_, index) => String.fromCharCode(0x2000 + index)),
];

const namePart = fc.string({ unit: fc.constantFrom(...NAME_CHARACTERS), minLength: 1 });
const whitespace = fc.string({ unit: fc.constantFrom(...TRIMMED_WHITESPACE) });
const innerWhitespace = fc.string({ unit: fc.constantFrom(...TRIMMED_WHITESPACE), minLength: 1 });
const ownerAndName = fc.tuple(namePart, namePart).map(([owner, name]) => `${owner}/${name}`);

/** @param {string} repository */
const repositoryOnly = (repository) => normalize({ repository }).repository;

test("an owner/name built from the allowed characters is accepted and trimmed", () => {
  fc.assert(
    fc.property(whitespace, ownerAndName, whitespace, (before, repository, after) => {
      assert.equal(repositoryOnly(`${before}${repository}${after}`), repository);
    }),
  );
});

test("a repository with no slash or more than one slash is refused", () => {
  const withoutSlash = fc.oneof(
    fc.string({ unit: "binary" }).filter((value) => !value.includes("/")),
    // A value that would be a valid name if it had a slash, so only the missing slash refuses it.
    namePart,
  );
  // Parts built from the allowed characters, so only the extra slashes refuse the value. Random
  // parts would almost always hold an empty part or another character, which refuses the value
  // for a different reason: that version caught a core that allowed `a/b/c` in 2 of 20 runs.
  const withSlashes = fc.array(namePart, { minLength: 3 }).map((parts) => parts.join("/"));
  fc.assert(
    fc.property(fc.oneof(withoutSlash, withSlashes), (repository) => {
      assert.throws(
        () => repositoryOnly(repository),
        /repository must use owner\/name format|repository must be a non-empty string/,
      );
    }),
  );
});

test("an owner or name that is empty, or holds a character outside the allowed set, is refused", () => {
  const outside = fc
    .string({ unit: "binary", minLength: 1 })
    .filter((value) => [...value.trim()].some((character) => !NAME_CHARACTERS.includes(character)))
    .filter((value) => !value.includes("/"));
  const broken = fc.oneof(
    fc.constant("/"),
    namePart.map((name) => `/${name}`),
    namePart.map((owner) => `${owner}/`),
    fc.tuple(outside, namePart).map(([owner, name]) => `${owner}/${name}`),
    fc.tuple(namePart, outside).map(([owner, name]) => `${owner}/${name}`),
    // Whitespace beside the slash. `outside` cannot produce it, because trimming a part removes the
    // whitespace that would make it invalid, and the core trims only the whole value.
    fc
      .tuple(namePart, innerWhitespace, namePart)
      .map(([owner, space, name]) => `${owner}${space}/${name}`),
    fc
      .tuple(namePart, innerWhitespace, namePart)
      .map(([owner, space, name]) => `${owner}/${space}${name}`),
  );
  fc.assert(
    fc.property(broken, (repository) => {
      assert.throws(() => repositoryOnly(repository), /repository must use owner\/name format/);
    }),
  );
});

// A value padded with trimmed whitespace, which the core reads as the value itself.
/** @param {fc.Arbitrary<string>} value */
const padded = (value) =>
  fc.tuple(whitespace, value, whitespace).map(([before, text, after]) => before + text + after);
const nonBlank = padded(
  fc.string({ unit: "binary", minLength: 1 }).filter((value) => value.trim() !== ""),
);
/** @param {readonly string[]} values */
const enumList = (values) => fc.array(padded(fc.constantFrom(...values)), { minLength: 1 });

const releaseEnvironment = fc.oneof(
  fc.constantFrom(false, null),
  fc.record(
    {
      name: nonBlank,
      reviewers: fc.array(nonBlank, { minLength: 1 }),
      waitTimer: fc.option(fc.integer({ min: 0, max: RELEASE_ENVIRONMENT_MAX_WAIT_TIMER })),
      preventSelfReview: fc.boolean(),
      branches: fc.array(nonBlank, { minLength: 1 }),
    },
    { requiredKeys: ["reviewers"] },
  ),
);

// Options the core accepts: every field is optional apart from the repository, and each holds a
// value the core reads, including the forms it tolerates, such as null for a field it reads with
// `??`, padded list values, and duplicates.
const acceptedOptions = fc.record(
  {
    repository: padded(ownerAndName),
    defaultBranch: nonBlank,
    requiredChecks: fc.array(nonBlank),
    requireCodeqlResults: fc.boolean(),
    mergeMethods: enumList(MERGE_METHODS),
    wiki: fc.boolean(),
    projects: fc.boolean(),
    autoMerge: fc.boolean(),
    deleteBranchOnMerge: fc.boolean(),
    updateBranch: fc.boolean(),
    dependabotEcosystems: enumList(DEPENDABOT_ECOSYSTEMS),
    codeqlLanguages: enumList(CODEQL_LANGUAGES),
    codeqlQuerySuite: fc.option(fc.constantFrom(...CODEQL_QUERY_SUITES)),
    releaseEnvironment,
  },
  { requiredKeys: ["repository"] },
);

test("normalizing options the core has already normalized returns the same options", () => {
  fc.assert(
    fc.property(acceptedOptions, (options) => {
      const once = normalize(options);
      // The core returns `releaseEnvironment: null` for an absent environment, and reads null back
      // as absent, so the normalized form is a fixed point.
      assert.deepEqual(normalize(structuredClone(once)), once);
    }),
  );
});

const ajv = new Ajv({ allErrors: true, strict: false });
const webMcpComposeInput = ajv.compile(webMcpToolSchemas().compose_recipe.inputSchema);

/** @param {unknown} options */
const composeInput = (options) => ({
  profile: "default",
  tools: ["github-repository-controls"],
  integrationOptions: { "github-repository-controls": options },
});

// ADR-0018 Decision 6: a declared schema that refuses an input the core accepts is a breaking
// change, because the Composer's handlers enforce the schemas (#1176).
test("both declared schemas accept every repository-controls input the core accepts", () => {
  fc.assert(
    fc.property(acceptedOptions, (options) => {
      const input = composeInput(options);
      assert.doesNotThrow(() => composeRecipeResponse(structuredClone(input)));
      assert.equal(sharedToolSchemas.compose_recipe.input.safeParse(input).success, true, "MCP");
      assert.equal(webMcpComposeInput(input), true, "WebMCP");
    }),
  );
});
