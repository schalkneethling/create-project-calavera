// Issue #643: the generated repository-controls script sorted arrays with `.sort()` and no
// comparator, which type-aware linting in a generated project reports as
// typescript(require-array-sort-compare). The script also put a value that type-aware linting
// cannot prove is a string into a template literal, reported as
// typescript(restrict-template-expressions). Every sort now passes one code-unit comparison, which
// keeps the order the default sort gave, so the drift results do not change, and keeps the order
// independent of the locale.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  createRepositoryControlsConfig,
  normalizeGithubRepositoryControlsOptions,
} from "../src/github-repository-controls.js";
import {
  codeqlDefaultSetupPayload,
  desiredState,
  mainRulesetPayload,
  normalizeCodeqlDefaultSetup,
  normalizeMainRuleset,
  normalizeReleaseEnvironment,
  repositorySettingsPayload,
  runRepositoryControls,
} from "../src/templates/repository-controls.mjs";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const TEMPLATE = fileURLToPath(
  new URL("../src/templates/repository-controls.mjs", import.meta.url),
);
const OXLINT = fileURLToPath(new URL("bin/oxlint", import.meta.resolve("oxlint/package.json")));
const TYPE_AWARE_RULES = [
  "typescript/require-array-sort-compare",
  "typescript/restrict-template-expressions",
];

// Ordered by UTF-16 code unit, as the default sort orders them: digits, then uppercase, then the
// underscore, then lowercase, then letters outside ASCII. A locale-aware comparison would place
// "_e2e" first and "äudit" next to "Build".
const UNSORTED = ["lint", "Build", "äudit", "_e2e", "10-x", "9-y"];
const CODE_UNIT_ORDER = ["10-x", "9-y", "Build", "_e2e", "lint", "äudit"];

function policy() {
  return createRepositoryControlsConfig(
    normalizeGithubRepositoryControlsOptions({
      repository: "octocat/example",
      defaultBranch: "main",
    }),
  );
}

test("the template has no type-aware lint warnings for sorting or template literals", () => {
  // The repository's own `oxlint` run is not type-aware, but generated projects lint with
  // `lint.options.typeAware: true`, so this runs the two type-aware rules on the template.
  const result = spawnSync(
    process.execPath,
    [
      OXLINT,
      "--type-aware",
      "-A",
      "all",
      ...TYPE_AWARE_RULES.flatMap((rule) => ["-D", rule]),
      "--format",
      "json",
      TEMPLATE,
    ],
    { cwd: REPOSITORY_ROOT, encoding: "utf8" },
  );
  assert.equal(result.error, undefined);
  assert.ok(
    result.stdout.trimStart().startsWith("{"),
    `oxlint did not report JSON:\n${result.stdout}\n${result.stderr}`,
  );
  const report = JSON.parse(result.stdout);
  // Oxlint ignores an unknown rule name, and runs no type-aware rule without oxlint-tsgolint, so a
  // count below two means the check silently stopped checking.
  assert.equal(report.number_of_rules, TYPE_AWARE_RULES.length);
  assert.deepEqual(
    report.diagnostics.map(
      ({ code, labels }) => `${labels[0]?.span.line}:${labels[0]?.span.column} ${code}`,
    ),
    [],
  );
  assert.equal(result.status, 0);
});

test("desired state sorts required checks, merge methods, and release branches by code unit", () => {
  const config = policy();
  config.mainRuleset.requiredChecks = [...UNSORTED];
  config.mainRuleset.allowedMergeMethods = ["squash", "merge", "rebase"];
  config.releaseEnvironment = {
    name: "release",
    waitTimer: 0,
    preventSelfReview: true,
    reviewers: [],
    branches: [...UNSORTED],
    customBranchesOnly: true,
    guardValue: "approved-release-environment-v1",
  };

  const desired = desiredState(config);

  assert.deepEqual(desired.mainRuleset.requiredChecks, CODE_UNIT_ORDER);
  assert.deepEqual(desired.mainRuleset.allowedMergeMethods, ["merge", "rebase", "squash"]);
  assert.deepEqual(desired.releaseEnvironment?.branches, CODE_UNIT_ORDER);
});

test("current state sorts required checks, merge methods, and release branches by code unit", () => {
  const config = policy();
  config.mainRuleset.requiredChecks = ["lint"];
  const ruleset = mainRulesetPayload(desiredState(config).mainRuleset);
  for (const rule of ruleset.rules) {
    if (rule.type === "required_status_checks") {
      rule.parameters.required_status_checks = UNSORTED.map((context) => ({ context }));
    }
    if (rule.type === "pull_request") {
      rule.parameters.allowed_merge_methods = ["squash", "merge", "rebase"];
    }
  }
  const current = normalizeMainRuleset(ruleset);
  assert.deepEqual(current?.requiredChecks, CODE_UNIT_ORDER);
  assert.deepEqual(current?.allowedMergeMethods, ["merge", "rebase", "squash"]);

  const environment = normalizeReleaseEnvironment(
    { name: "release", protection_rules: [], deployment_branch_policy: null },
    UNSORTED.map((name) => ({ name })),
    [],
  );
  assert.deepEqual(environment?.branches, CODE_UNIT_ORDER);
});

test("CodeQL default setup languages are sorted by code unit", () => {
  const setup = normalizeCodeqlDefaultSetup({
    state: "configured",
    languages: ["ruby", "actions", "python"],
  });
  assert.deepEqual(setup.languages, ["actions", "python", "ruby"]);
});

test("configured CodeQL languages merged with the policy are sorted before the drift check", async () => {
  // The policy asks for python. GitHub reports actions and python, already sorted by the
  // normalizer. The merge keeps the policy's languages first, so without a sort it would list
  // python before actions and report drift that does not exist.
  const config = policy();
  config.security.codeqlDefaultSetup.languages = ["python"];
  const desired = desiredState(config);
  const reported = { ...desired.security.codeqlDefaultSetup, languages: ["python", "actions"] };
  const api = {
    request(method, endpoint) {
      assert.equal(method, "GET");
      if (endpoint === "repos/octocat/example") {
        return { default_branch: "main", ...repositorySettingsPayload(desired.repositorySettings) };
      }
      if (endpoint.endsWith("/actions/permissions/workflow")) {
        return { default_workflow_permissions: "read", can_approve_pull_request_reviews: false };
      }
      if (endpoint === "repos/octocat/example/rulesets/1") {
        return { id: 1, ...mainRulesetPayload(desired.mainRuleset) };
      }
      throw new Error(`Unexpected GET: ${endpoint}`);
    },
    optional(endpoint) {
      if (endpoint.endsWith("/immutable-releases")) return { enabled: true };
      if (endpoint.endsWith("/vulnerability-alerts")) return undefined;
      if (endpoint.endsWith("/automated-security-fixes")) return { enabled: true, paused: false };
      throw new Error(`Unexpected optional GET: ${endpoint}`);
    },
    capability(endpoint) {
      if (endpoint.endsWith("/code-scanning/default-setup")) {
        return { supported: true, value: codeqlDefaultSetupPayload(reported) };
      }
      if (endpoint.endsWith("/rulesets?includes_parents=false")) {
        return {
          supported: true,
          value: [{ id: 1, name: desired.mainRuleset.name, target: "branch" }],
        };
      }
      throw new Error(`Unexpected capability GET: ${endpoint}`);
    },
  };

  const check = await runRepositoryControls({ api, config, skipGhChecks: true, log: () => {} });

  assert.deepEqual(check.changes, []);
  assert.equal(check.ok, true);
});
