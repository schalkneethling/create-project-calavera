import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { access, cp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  assertNothingToVersion,
  defaultViewNpm,
  discoverPublicPackages,
  fledglingArgs,
  fledglingCommand,
  isExplicitRegistryNotFound,
  npmViewArgs,
  npxSmokeArgs,
  npmViewWithRetry,
  packagesFromReleaseNotes,
  parseOptions,
  pendingReleases,
  prepareRelease,
  publishRelease,
  publishSkipLine,
  ReleaseError,
  releaseChannel,
  releaseGates,
  releaseTag,
  reportNextTags,
  runGate,
  runGates,
  checkNextTags,
  staleNextTags,
  validateReleaseMetadata,
  verifyPublishedPackages,
  waitForRun,
} from "./release-orchestrator.mjs";
import { generatedFormatPaths, versionPackages } from "./release-version.mjs";
import { temporaryFolder } from "./temporary-folder.mjs";

const root = fileURLToPath(new URL("..", import.meta.url));

test("registry absence accepts only explicit 404 responses", () => {
  assert.equal(
    isExplicitRegistryNotFound({ status: 1, stdout: "", stderr: "npm error code E404" }),
    true,
  );
  assert.equal(
    isExplicitRegistryNotFound({ status: 1, stdout: "", stderr: "npm error code ENOTFOUND" }),
    false,
  );
  assert.equal(isExplicitRegistryNotFound({ status: 0, stdout: '"1.0.0"', stderr: "" }), false);
});

test("release channels and tags are derived from exact versions", () => {
  assert.equal(releaseChannel("2.4.0-next.1"), "next");
  assert.equal(releaseChannel("2.4.0"), "latest");
  assert.equal(releaseChannel("1.0.0+build-1"), "latest");
  assert.equal(
    releaseTag([{ name: "create-project-calavera", version: "2.4.0-next.1" }], "a".repeat(40)),
    "v2.4.0-next.1",
  );
  assert.equal(releaseTag([], "abcdef1234567890"), "packages-abcdef123456");
});

test("release options require an explicit tag value", () => {
  assert.deepEqual(parseOptions(["--tag", "v2.4.0-next.1", "--yes"]), {
    yes: true,
    tag: "v2.4.0-next.1",
  });
  assert.throws(() => parseOptions(["--tag"]), /requires a following value/);
  assert.throws(() => parseOptions(["--tag", "--yes"]), /requires a following value/);
});

test("release options accept pnpm's argument separator and reject unknown flags", () => {
  assert.deepEqual(parseOptions(["--", "--yes"]), { yes: true });
  assert.throws(() => parseOptions(["--bootstrap"]), /Unknown option --bootstrap/);
  assert.throws(() => parseOptions(["--yes", "extra"]), /Unknown option extra/);
});

test("the Fledgling command is printed in dry-run and apply forms from one argument builder", () => {
  const names = ["@schalkneethling/calavera-new", "calavera-other"];
  const shared =
    "--repo schalkneethling/create-project-calavera --workflow publish.yml --env publish --publish --placeholder-version 0.0.0";
  assert.equal(
    fledglingCommand(names, true),
    `pnpm exec fledgling add @schalkneethling/calavera-new calavera-other --dry-run ${shared}`,
  );
  assert.equal(
    fledglingCommand(names, false),
    `pnpm exec fledgling add @schalkneethling/calavera-new calavera-other --yes ${shared}`,
  );
  assert.equal(fledglingArgs(names, true).includes("--tag"), false);
});

const candidateSha = "a".repeat(40);

function packagePlan(overrides) {
  return {
    name: "create-project-calavera",
    version: "2.4.0",
    path: "packages/cli",
    channel: "latest",
    published: false,
    packageExists: true,
    tagsBefore: { latest: "2.3.0" },
    ...overrides,
  };
}

function prepareWith(packages, events) {
  return prepareRelease({
    assertCleanCandidate: () => candidateSha,
    planPackages: async () => packages,
    runGates(sha) {
      events.push(`gates ${sha}`);
    },
  });
}

test("prepareRelease stops before the gates with the Fledgling commands when a name is not minted", async () => {
  const events = [];
  const unminted = ["@schalkneethling/calavera-new", "calavera-other"];
  await assert.rejects(
    prepareWith(
      [
        packagePlan({}),
        ...unminted.map((name) =>
          packagePlan({ name, version: "1.0.0", packageExists: false, tagsBefore: {} }),
        ),
      ],
      events,
    ),
    (error) => {
      assert.ok(error instanceof ReleaseError);
      assert.match(error.message, /@schalkneethling\/calavera-new, calavera-other/);
      assert.match(error.message, /minted on npm by hand/);
      assert.ok(error.message.includes(`\n  ${fledglingCommand(unminted, true)}\n`));
      assert.ok(error.message.includes(`\n  ${fledglingCommand(unminted, false)}\n`));
      assert.ok(
        error.message.indexOf("--dry-run") < error.message.indexOf("--yes"),
        "the dry-run plan must be printed before the apply command",
      );
      assert.match(error.message, /npm 11\.15\.0 or newer/);
      assert.match(error.message, /rerun pnpm release:prepare/);
      return true;
    },
  );
  assert.deepEqual(events, []);
});

test("prepareRelease refuses a prerelease as the first real version of a minted package", async () => {
  const events = [];
  await assert.rejects(
    prepareWith(
      [
        packagePlan({
          name: "@schalkneethling/calavera-new",
          version: "1.0.0-next.0",
          channel: "next",
          tagsBefore: { latest: "0.0.0" },
        }),
      ],
      events,
    ),
    (error) => {
      assert.ok(error instanceof ReleaseError);
      assert.match(error.message, /@schalkneethling\/calavera-new@1\.0\.0-next\.0/);
      assert.match(
        error.message,
        /must be stable so it replaces the 0\.0\.0 placeholder on latest/,
      );
      assert.doesNotMatch(error.message, /fledgling add/);
      return true;
    },
  );
  assert.deepEqual(events, []);
});

test("prepareRelease runs the gates once the plan passes the minting and placeholder checks", async () => {
  const events = [];
  const packages = [
    packagePlan({}),
    packagePlan({
      name: "@schalkneethling/calavera-new",
      version: "1.0.0",
      tagsBefore: { latest: "0.0.0" },
    }),
    packagePlan({
      name: "@schalkneethling/calavera-artifact-core",
      version: "0.3.0",
      published: true,
      tagsBefore: undefined,
    }),
  ];
  const plan = await prepareWith(packages, events);
  assert.deepEqual(plan, { sha: candidateSha, packages });
  assert.deepEqual(events, [`gates ${candidateSha}`]);
});

class Sentinel extends Error {}

const v300Plan = [
  packagePlan({ version: "3.0.0", published: true, tagsBefore: undefined }),
  packagePlan({
    name: "@schalkneethling/calavera-skill-calavera",
    version: "0.2.1",
    path: "packages/artifacts/skill-calavera",
    tagsBefore: { latest: "0.2.0" },
  }),
];

// Every stub either answers or throws a Sentinel, so these tests never reach gh, npm, or npx.
function publishWith(packages, overrides) {
  const events = [];
  const promise = publishRelease({
    assertCleanCandidate: () => candidateSha,
    planPackages: async () => packages,
    runGates() {},
    readRelease(tag) {
      events.push(`read ${tag}`);
      throw new Sentinel(`stopped after resolving ${tag}`);
    },
    watchRun(workflowRun) {
      events.push(`watch ${workflowRun.databaseId}`);
    },
    ...overrides(events),
  });
  return { events, promise };
}

test("publishRelease reuses the published release for the candidate commit while a package is still propagating", async () => {
  const { events, promise } = publishWith(v300Plan, (events) => ({
    listReleases: () => [
      { tag_name: "packages-aaaaaaaaaaaa", target_commitish: candidateSha, draft: true },
      { tag_name: "v3.0.0", target_commitish: candidateSha, draft: false },
      { tag_name: "v2.6.0", target_commitish: "b".repeat(40), draft: false },
    ],
    readRelease(tag) {
      events.push(`read ${tag}`);
      if (tag !== "v3.0.0") throw new Sentinel(`unexpected release lookup for ${tag}`);
      return {
        url: "https://github.com/schalkneethling/create-project-calavera/releases/tag/v3.0.0",
        tagName: "v3.0.0",
        targetCommitish: candidateSha,
        isDraft: false,
        isPrerelease: false,
        body: "Packages:\n- create-project-calavera@3.0.0\n- @schalkneethling/calavera-skill-calavera@0.2.1",
      };
    },
    getRuns() {
      events.push("runs");
      return [{ headSha: candidateSha, headBranch: "v3.0.0", databaseId: 42 }];
    },
    readLog() {
      events.push("verify");
      throw new Sentinel("reached verification");
    },
  }));
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof Sentinel, error.message);
    assert.equal(error.message, "reached verification");
    return true;
  });
  assert.deepEqual(events, ["read v3.0.0", "runs", "watch 42", "verify"]);
});

test("publishRelease still refuses a published release that does not list a package absent from npm", async () => {
  const { promise } = publishWith(v300Plan, () => ({
    listReleases: () => [{ tag_name: "v3.0.0", target_commitish: candidateSha, draft: false }],
    readRelease: () => ({
      tagName: "v3.0.0",
      targetCommitish: candidateSha,
      isDraft: false,
      isPrerelease: false,
      body: "Packages:\n- create-project-calavera@3.0.0",
    }),
  }));
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ReleaseError, error.message);
    assert.match(error.message, /Release v3\.0\.0 is already published/);
    assert.match(error.message, /@schalkneethling\/calavera-skill-calavera@0\.2\.1/);
    return true;
  });
});

test("publishRelease derives the tag from the candidates when no published release targets the commit", async () => {
  const { events, promise } = publishWith(v300Plan, () => ({
    listReleases: () => [
      { tag_name: "v3.0.0", target_commitish: candidateSha, draft: true },
      { tag_name: "v2.6.0", target_commitish: "b".repeat(40), draft: false },
    ],
  }));
  await assert.rejects(promise, Sentinel);
  assert.deepEqual(events, [`read packages-${candidateSha.slice(0, 12)}`]);
});

test("publishRelease stops when more than one published release targets the commit", async () => {
  const { events, promise } = publishWith(v300Plan, () => ({
    listReleases: () => [
      { tag_name: "packages-aaaaaaaaaaaa", target_commitish: candidateSha, draft: false },
      { tag_name: "v3.0.0", target_commitish: candidateSha, draft: false },
    ],
  }));
  await assert.rejects(promise, (error) => {
    assert.ok(error instanceof ReleaseError, error.message);
    assert.match(error.message, /packages-aaaaaaaaaaaa, v3\.0\.0/);
    assert.ok(error.message.includes(candidateSha));
    return true;
  });
  assert.deepEqual(events, []);
});

test("publishRelease lets an explicit --tag win over the release found for the commit", async () => {
  const { events, promise } = publishWith(v300Plan, (events) => ({
    tag: "v3.0.1",
    listReleases() {
      events.push("list");
      return [{ tag_name: "v3.0.0", target_commitish: candidateSha, draft: false }];
    },
  }));
  await assert.rejects(promise, Sentinel);
  assert.deepEqual(events, ["read v3.0.1"]);
});

/**
 * @param {import("node:test").TestContext} t
 * @param {string} fledglingSpec
 */
async function contractFixture(t, fledglingSpec) {
  const directory = await temporaryFolder(t, "calavera-release-contracts-");
  for (const path of [
    "knip.json",
    "pnpm-workspace.yaml",
    ".changeset/config.json",
    ".github/workflows/publish.yml",
    ".github/workflows/release-pr.yml",
    ".github/workflows/menu-bar-release.yml",
    ".github/workflows/codeql.yml",
  ]) {
    await cp(join(root, path), join(directory, path));
  }
  for (const parent of ["apps", "packages", "packages/artifacts"]) {
    for (const entry of await readdir(join(root, parent), { withFileTypes: true })) {
      const manifest = join(parent, entry.name, "package.json");
      if (!entry.isDirectory()) continue;
      await mkdir(join(directory, parent, entry.name), { recursive: true });
      try {
        await cp(join(root, manifest), join(directory, manifest));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
  }
  const rootPackage = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  rootPackage.devDependencies.fledgling = fledglingSpec;
  await writeFile(join(directory, "package.json"), `${JSON.stringify(rootPackage, null, 2)}\n`);
  return directory;
}

/**
 * @param {import("node:test").TestContext} t
 * @param {string} fledglingSpec
 */
async function runContracts(t, fledglingSpec) {
  const directory = await contractFixture(t, fledglingSpec);
  return spawnSync(process.execPath, [join(root, "scripts", "check-release-contracts.mjs")], {
    cwd: directory,
    encoding: "utf8",
  });
}

test("release contracts accept any exact Fledgling pin and reject anything else", async (t) => {
  for (const spec of ["1.2.1", "1.3.1", "2.0.0-beta.1"]) {
    const result = await runContracts(t, spec);
    assert.equal(result.status, 0, `${spec} must pass:\n${result.stderr}`);
  }
  for (const spec of ["^1.2.1", "~1.2.1", "v1.2.1", "01.2.1", "1.2"]) {
    const result = await runContracts(t, spec);
    assert.notEqual(result.status, 0, `${spec} must fail`);
    assert.match(result.stderr, /must be exact so pnpm exec fledgling runs a reviewed binary/);
  }
});

test("release workflow polling waits asynchronously within a configurable budget", async () => {
  let polls = 0;
  const delays = [];
  const run = await waitForRun("v2.4.0-next.1", "abc123", {
    pollIntervalMs: 20,
    timeoutMs: 60,
    getRuns() {
      polls += 1;
      return polls === 2
        ? [{ headSha: "abc123", headBranch: "v2.4.0-next.1", databaseId: 42 }]
        : [];
    },
    async delay(milliseconds) {
      delays.push(milliseconds);
    },
  });
  assert.equal(run.databaseId, 42);
  assert.deepEqual(delays, [20]);

  await assert.rejects(
    waitForRun("missing", "abc123", {
      pollIntervalMs: 20,
      timeoutMs: 40,
      getRuns: () => [],
      delay: async () => {},
    }),
    /No publish\.yml run appeared/,
  );
});

test("npm view arguments revalidate against the registry with --prefer-online", () => {
  assert.deepEqual(npmViewArgs(["@scope/pkg@1.0.0", "version", "--json"]), [
    "view",
    "--prefer-online",
    "@scope/pkg@1.0.0",
    "version",
    "--json",
  ]);
});

test("the default npm view runner receives --prefer-online", () => {
  const calls = [];
  defaultViewNpm(["@scope/pkg", "dist-tags", "--json"], (command, args) => {
    calls.push([command, args]);
    return { status: 0, stdout: "", stderr: "" };
  });
  assert.deepEqual(calls, [
    ["npm", ["view", "--prefer-online", "@scope/pkg", "dist-tags", "--json"]],
  ]);
});

test("npx smoke arguments revalidate against the registry with --prefer-online", () => {
  assert.deepEqual(npxSmokeArgs({ name: "pkg", version: "1.0.0" }, ["bin", "--help"]), [
    "--yes",
    "--prefer-online",
    "--package",
    "pkg@1.0.0",
    "bin",
    "--help",
  ]);
});

test("npm view retries only explicit 404 responses, waiting the given backoff between attempts", async () => {
  let calls = 0;
  const delays = [];
  const result = await npmViewWithRetry(["@scope/pkg@1.0.0", "version", "--json"], {
    delays: [10, 20],
    async delay(milliseconds) {
      delays.push(milliseconds);
    },
    report() {},
    viewNpm() {
      calls += 1;
      return calls < 3
        ? { status: 1, stdout: "", stderr: "npm error code E404" }
        : { status: 0, stdout: '"1.0.0"\n', stderr: "" };
    },
  });
  assert.equal(result, '"1.0.0"');
  assert.equal(calls, 3);
  assert.deepEqual(delays, [10, 20]);
});

test("npm view retry fails immediately on a non-404 error without waiting or reporting", async () => {
  let waited = false;
  const reported = [];
  await assert.rejects(
    npmViewWithRetry(["@scope/pkg@1.0.0", "version", "--json"], {
      delays: [10],
      async delay() {
        waited = true;
      },
      report(line) {
        reported.push(line);
      },
      viewNpm: () => ({ status: 1, stdout: "", stderr: "npm error code ENOTFOUND" }),
    }),
    /failed with exit code 1/,
  );
  assert.equal(waited, false);
  assert.deepEqual(reported, []);
});

test("npm view retry exhausts its bounded backoff with actionable guidance", async () => {
  const delays = [];
  await assert.rejects(
    npmViewWithRetry(["@scope/pkg@1.0.0", "version", "--json"], {
      delays: [10, 20],
      async delay(milliseconds) {
        delays.push(milliseconds);
      },
      report() {},
      viewNpm: () => ({ status: 1, stdout: "", stderr: "npm error code E404" }),
    }),
    /re-run pnpm release:publish/,
  );
  assert.deepEqual(delays, [10, 20]);
});

test("npm view retry reports progress through an injectable reporter before each wait", async () => {
  let calls = 0;
  const reported = [];
  const result = await npmViewWithRetry(["@scope/pkg@1.0.0", "version", "--json"], {
    delays: [5000, 10000, 20000],
    async delay() {
      // The line for this attempt must already be reported when the wait starts.
      assert.equal(reported.length, calls);
    },
    report(line) {
      reported.push(line);
    },
    viewNpm() {
      calls += 1;
      return calls < 3
        ? { status: 1, stdout: "", stderr: "npm error code E404" }
        : { status: 0, stdout: '"1.0.0"\n', stderr: "" };
    },
  });
  assert.equal(result, '"1.0.0"');
  assert.equal(calls, 3);
  assert.deepEqual(reported, [
    "Waiting 5s for npm view --prefer-online @scope/pkg@1.0.0 version --json (attempt 1 of 3).",
    "Waiting 10s for npm view --prefer-online @scope/pkg@1.0.0 version --json (attempt 2 of 3).",
  ]);
});

test("verifyPublishedPackages rejects malformed exact-version JSON", async () => {
  const plan = {
    packages: [{ name: "pkg-a", version: "1.0.0", channel: "latest", published: false }],
  };
  await assert.rejects(
    verifyPublishedPackages(plan, 42, {
      readLog: () => "Signed provenance statement\n+ pkg-a@1.0.0",
      viewNpm: (args) =>
        args[1] === "version"
          ? { status: 0, stdout: "not-json", stderr: "" }
          : { status: 0, stdout: "{}", stderr: "" },
    }),
    /pkg-a@1\.0\.0 version --json returned malformed JSON/,
  );
});

test("verifyPublishedPackages rejects malformed dist-tags JSON", async () => {
  const plan = {
    packages: [{ name: "pkg-a", version: "1.0.0", channel: "latest", published: false }],
  };
  await assert.rejects(
    verifyPublishedPackages(plan, 42, {
      readLog: () => "Signed provenance statement\n+ pkg-a@1.0.0",
      viewNpm: (args) =>
        args[1] === "version"
          ? { status: 0, stdout: '"1.0.0"', stderr: "" }
          : { status: 0, stdout: "not-json", stderr: "" },
    }),
    /pkg-a dist-tags --json returned malformed JSON/,
  );
});

test("verifyPublishedPackages rejects a registry version that differs from the plan", async () => {
  const plan = {
    packages: [{ name: "pkg-a", version: "1.0.0", channel: "latest", published: false }],
  };
  await assert.rejects(
    verifyPublishedPackages(plan, 42, {
      readLog: () => "Signed provenance statement\n+ pkg-a@1.0.0",
      viewNpm: (args) =>
        args[1] === "version"
          ? { status: 0, stdout: '"0.9.9"', stderr: "" }
          : { status: 0, stdout: '{"latest":"0.9.9"}', stderr: "" },
    }),
    /Registry did not return pkg-a@1\.0\.0/,
  );
});

test("verifyPublishedPackages rejects a missing or incorrect dist-tag for the package's channel", async () => {
  const plan = {
    packages: [{ name: "pkg-a", version: "1.0.0", channel: "latest", published: false }],
  };
  await assert.rejects(
    verifyPublishedPackages(plan, 42, {
      readLog: () => "Signed provenance statement\n+ pkg-a@1.0.0",
      viewNpm: (args) =>
        args[1] === "version"
          ? { status: 0, stdout: '"1.0.0"', stderr: "" }
          : { status: 0, stdout: "{}", stderr: "" },
    }),
    /pkg-a latest does not point to 1\.0\.0/,
  );
});

test("publishSkipLine renders the exact text the publish workflow echoes", () => {
  assert.equal(publishSkipLine("pkg-a", "1.0.0"), "Skipping already published pkg-a@1.0.0.");
});

test("verifyPublishedPackages accepts a skip line as confirmation and still checks npm for it", async () => {
  const plan = {
    packages: [
      { name: "pkg-a", version: "1.0.0", channel: "latest", published: false },
      { name: "pkg-b", version: "2.0.0", channel: "latest", published: false },
    ],
  };
  const versions = { "pkg-a": "1.0.0", "pkg-b": "2.0.0" };
  const viewCalls = [];
  await verifyPublishedPackages(plan, 42, {
    readLog: () =>
      ["Signed provenance statement", "+ pkg-a@1.0.0", publishSkipLine("pkg-b", "2.0.0")].join(
        "\n",
      ),
    viewNpm(args) {
      viewCalls.push(args[0]);
      if (args[1] === "version") {
        const name = args[0].split("@").slice(0, -1).join("@");
        return { status: 0, stdout: JSON.stringify(versions[name]), stderr: "" };
      }
      return { status: 0, stdout: JSON.stringify({ latest: versions[args[0]] }), stderr: "" };
    },
  });
  assert.deepEqual(viewCalls, ["pkg-a@1.0.0", "pkg-a", "pkg-b@2.0.0", "pkg-b"]);
});

test("verifyPublishedPackages matches publish and skip lines only at the end of a log line", async () => {
  const plan = {
    packages: [{ name: "pkg-a", version: "1.0.0", channel: "latest", published: false }],
  };
  const viewNpm = () => {
    throw new Error("npm must not be consulted before the log confirms the package");
  };
  await assert.rejects(
    verifyPublishedPackages(plan, 42, {
      readLog: () => "Signed provenance statement\n+ pkg-a@1.0.0-beta.1",
      viewNpm,
    }),
    /does not confirm pkg-a@1\.0\.0/,
  );
  await assert.rejects(
    verifyPublishedPackages(plan, 42, {
      readLog: () =>
        `Signed provenance statement\n${publishSkipLine("pkg-a", "1.0.0")} (not skipped)`,
      viewNpm,
    }),
    /does not confirm pkg-a@1\.0\.0/,
  );
});

test("verifyPublishedPackages still requires the publish line or skip line for every candidate", async () => {
  const plan = {
    packages: [{ name: "pkg-a", version: "1.0.0", channel: "latest", published: false }],
  };
  let viewCalls = 0;
  await assert.rejects(
    verifyPublishedPackages(plan, 42, {
      readLog: () => "Signed provenance statement",
      viewNpm: () => {
        viewCalls += 1;
        return { status: 0, stdout: "{}", stderr: "" };
      },
    }),
    /Publish log does not confirm pkg-a@1\.0\.0/,
  );
  assert.equal(viewCalls, 0);
});

test("verifyPublishedPackages counts only the packages expected to actually publish for provenance", async () => {
  const plan = {
    packages: [
      { name: "pkg-a", version: "1.0.0", channel: "latest", published: false },
      { name: "pkg-b", version: "2.0.0", channel: "latest", published: false },
    ],
  };
  await assert.rejects(
    verifyPublishedPackages(plan, 42, {
      readLog: () => publishSkipLine("pkg-b", "2.0.0"),
      viewNpm: () => {
        throw new Error("npm view must not run before the provenance count is satisfied");
      },
    }),
    /Publish log contains 0 provenance statements for 1 packages\./,
  );
});

test("release gates check the Baseline data first, right after the frozen install, and install browsers before the rehearsal", async () => {
  assert.deepEqual(
    releaseGates.map(([command, args]) => [command, ...args].join(" ")),
    [
      "pnpm install --frozen-lockfile",
      "pnpm baseline:check",
      "pnpm browsers:install",
      "pnpm release:rehearse",
      "pnpm release:rehearse:cli",
      "pnpm workflow:check",
    ],
  );
  const { scripts } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  assert.equal(
    scripts["baseline:check"],
    "pnpm --filter @schalkneethling/calavera-baseline-core check:data",
  );
  // One package at a time: with --with-deps, each package runs apt-get, and two at once fail on its lock.
  assert.equal(
    scripts["browsers:install"],
    "pnpm --recursive --if-present --workspace-concurrency=1 browsers:install",
  );
});

test("every workspace package with Playwright tests installs its own Chromium build", async () => {
  const workspace = JSON.parse(
    execFileSync("pnpm", ["ls", "--recursive", "--depth", "-1", "--json"], {
      cwd: root,
      encoding: "utf8",
    }),
  );
  const manifests = await Promise.all(
    workspace.map(async ({ path }) =>
      JSON.parse(await readFile(join(path, "package.json"), "utf8")),
    ),
  );
  const playwrightPackages = manifests.filter(
    ({ devDependencies, dependencies }) =>
      devDependencies?.["@playwright/test"] || dependencies?.["@playwright/test"],
  );
  assert.ok(playwrightPackages.length > 0, "Expected at least one package with Playwright tests.");
  for (const { name, scripts } of playwrightPackages) {
    assert.equal(scripts?.["browsers:install"], "playwright install chromium", name);
  }
});

test("every CI job that runs the checks installs browsers through the shared script first", async () => {
  const workflowsDir = join(root, ".github/workflows");
  const command = "pnpm browsers:install --with-deps";
  const install = `run: ${command}`;
  const jobsRunningChecks = [];
  for (const file of await readdir(workflowsDir)) {
    const lines = (await readFile(join(workflowsDir, file), "utf8")).split(/\r?\n/);
    for (const line of lines) {
      assert.ok(
        !/playwright\s+install/.test(line),
        `${file} runs the Playwright CLI directly; use ${command} instead: ${line.trim()}`,
      );
      if (line.includes("browsers:install")) {
        assert.equal(
          line.trim().replace(/^- /, ""),
          install,
          `${file} must run browsers:install as ${command}, for every package`,
        );
      }
    }
    const jobsAt = lines.indexOf("jobs:");
    const jobStarts = lines.flatMap((line, index) =>
      index > jobsAt && /^ {2}[\w-]+:$/.test(line) ? [index] : [],
    );
    jobStarts.forEach((start, position) => {
      const job = lines.slice(start, jobStarts[position + 1]).map((line) => line.trim());
      const check = job.indexOf("run: pnpm check");
      if (check === -1) return;
      const name = `${file} jobs.${lines[start].trim().slice(0, -1)}`;
      jobsRunningChecks.push(name);
      const installAt = job.indexOf(install);
      assert.ok(
        installAt !== -1 && installAt < check,
        `${name} runs pnpm check without first running ${command}.`,
      );
    });
  }
  assert.deepEqual(jobsRunningChecks.sort(), [
    "publish.yml jobs.test",
    "pull-request.yml jobs.check",
  ]);
});

test("a failed browser install gate explains the cause and the remedy and keeps the original failure", () => {
  const gate = releaseGates.find(([, args]) => args[0] === "browsers:install");
  const failure = new ReleaseError("pnpm browsers:install failed with exit code 1.");
  assert.throws(
    () =>
      runGate(gate, () => {
        throw failure;
      }),
    (error) => {
      assert.ok(error instanceof ReleaseError);
      assert.match(error.message, /^pnpm browsers:install failed with exit code 1\./);
      assert.match(error.message, /Playwright could not install the Chromium build/);
      assert.match(error.message, /run pnpm browsers:install until it succeeds/);
      assert.match(error.message, /pnpm release:prepare/);
      assert.equal(error.cause, failure);
      return true;
    },
  );
});

test("a failed cli-experience rehearsal gate names the result table and the remedy and keeps the original failure (#918)", async () => {
  const gate = releaseGates.find(([, args]) => args[0] === "release:rehearse:cli");
  assert.ok(gate, "release:rehearse:cli is a release gate");
  // One pinned run: the release needs this candidate's result, and the CI workflow proves two runs
  // agree on every Version Packages pull request.
  assert.deepEqual(gate.slice(0, 2), ["pnpm", ["release:rehearse:cli"]]);
  const { scripts } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
  assert.equal(scripts["release:rehearse:cli"], "node scripts/rehearse-cli-experience.mjs");
  const failure = new ReleaseError("pnpm release:rehearse:cli failed with exit code 1.");
  assert.throws(
    () =>
      runGate(gate, () => {
        throw failure;
      }),
    (error) => {
      assert.ok(error instanceof ReleaseError);
      assert.match(error.message, /^pnpm release:rehearse:cli failed with exit code 1\./);
      assert.match(error.message, /cli-experience rehearsal/);
      assert.match(error.message, /result table above/);
      assert.match(error.message, /pnpm release:prepare/);
      assert.equal(error.cause, failure);
      return true;
    },
  );
});

test("a failed gate without a remedy rethrows its original failure unchanged", () => {
  const failure = new ReleaseError("pnpm workflow:check failed with exit code 1.");
  assert.throws(
    () =>
      runGate(["pnpm", ["workflow:check"]], () => {
        throw failure;
      }),
    (error) => error === failure,
  );
});

test("a gate passes its command and arguments to the runner", () => {
  const calls = [];
  runGate(["pnpm", ["browsers:install"], "remedy"], (command, args) => calls.push([command, args]));
  assert.deepEqual(calls, [["pnpm", ["browsers:install"]]]);
});

/**
 * Creates a repository with one public package and one ignored application, commits it on `main`,
 * and gives it the changesets in `changesets`, whose keys are file names.
 */
async function changesetsFixture(t, changesets, { mode } = {}) {
  const directory = await temporaryFolder(t, "calavera-pending-changesets-");
  const files = {
    "package.json": JSON.stringify({ name: "release-fixture", private: true }),
    "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n  - "apps/*"\n',
    "packages/fixture/package.json": JSON.stringify({ name: "fixture-package", version: "1.0.0" }),
    "apps/private/package.json": JSON.stringify({
      name: "private-app",
      version: "0.1.0",
      private: true,
    }),
    ".changeset/config.json": JSON.stringify({
      $schema: "https://unpkg.com/@changesets/config@4.0.0/schema.json",
      changelog: false,
      baseBranch: "main",
      ignore: ["private-app"],
      format: false,
    }),
    ...(mode && { ".changeset/pre.json": JSON.stringify({ mode, tag: "next" }) }),
    ...Object.fromEntries(
      Object.entries(changesets).map(([name, text]) => [`.changeset/${name}`, text]),
    ),
  };
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(directory, path)), { recursive: true });
    await writeFile(join(directory, path), text);
  }
  execFileSync("git", ["init", "-q", "-b", "main"], { cwd: directory });
  execFileSync("git", ["add", "."], { cwd: directory });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Calavera Test",
      "-c",
      "user.email=calavera@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-q",
      "-m",
      "fixture",
    ],
    { cwd: directory },
  );
  return directory;
}

const minorChangeset = '---\n"fixture-package": minor\n---\n\nAdd a fixture feature.\n';

// These tests run the installed Changesets, because the check once read a message whose wording a
// new major version changed, and then never reported anything (#1617).
test("a pending changeset stops the release and names the package and its next version", async (t) => {
  const directory = await changesetsFixture(t, { "one-change.md": minorChangeset });
  await assert.rejects(assertNothingToVersion({ rootDir: directory }), (error) => {
    assert.ok(error instanceof ReleaseError);
    assert.match(error.message, /- fixture-package 1\.0\.0 -> 1\.1\.0 \(minor\)/);
    assert.match(error.message, /merge the generated version PR/i);
    return true;
  });
});

test("a pending changeset stops the release in prerelease mode", async (t) => {
  const directory = await changesetsFixture(
    t,
    { "one-change.md": minorChangeset },
    { mode: "pre" },
  );
  await assert.rejects(
    assertNothingToVersion({ rootDir: directory }),
    /- fixture-package 1\.0\.0 -> 1\.1\.0-next\.0 \(minor\)/,
  );
});

for (const [label, changesets, options] of [
  ["no changeset is left", {}],
  ["a changeset names no package", { "empty.md": "---\n---\n\nNothing to release.\n" }],
  [
    "a changeset names only an ignored application",
    { "app.md": '---\n"private-app": minor\n---\n\nChange the application.\n' },
  ],
  [
    "prerelease mode already turned the changeset into a version",
    { "pre/one-change.md": minorChangeset },
    { mode: "pre" },
  ],
]) {
  test(`the release goes on when ${label}`, async (t) => {
    const directory = await changesetsFixture(t, changesets, options);
    await assertNothingToVersion({ rootDir: directory });
  });
}

test("the release stops with the output of Changesets when its status fails", async (t) => {
  const directory = await changesetsFixture(t, {
    "unknown.md": '---\n"no-such-package": minor\n---\n\nChange nothing.\n',
  });
  await assert.rejects(assertNothingToVersion({ rootDir: directory }), (error) => {
    assert.ok(error instanceof ReleaseError);
    assert.match(error.message, /no-such-package/);
    return true;
  });
});

for (const [label, script, expected] of [
  ["writes no plan", "exit 0", /ENOENT/],
  ["writes a plan that is not JSON", 'printf "{" > "$3"', /JSON/],
]) {
  test(`the release stops and names Changesets when its status ${label}`, async (t) => {
    const directory = await temporaryFolder(t, "calavera-changeset-stub-");
    const changesetBin = join(directory, "changeset");
    await writeFile(changesetBin, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
    await assert.rejects(assertNothingToVersion({ rootDir: directory, changesetBin }), (error) => {
      assert.ok(error instanceof ReleaseError);
      assert.match(error.message, /changeset status did not write a readable release plan/);
      assert.match(error.message, expected);
      assert.ok(error.cause instanceof Error);
      return true;
    });
  });
}

test("the reason for a Changesets failure stays when stderr holds a warning too", async (t) => {
  const directory = await temporaryFolder(t, "calavera-changeset-stub-");
  const changesetBin = join(directory, "changeset");
  await writeFile(
    changesetBin,
    '#!/bin/sh\necho "a warning" >&2\necho "Found mixed changeset"\nexit 1\n',
    { mode: 0o755 },
  );
  await assert.rejects(assertNothingToVersion({ rootDir: directory, changesetBin }), (error) => {
    assert.match(error.message, /a warning/);
    assert.match(error.message, /Found mixed changeset/);
    return true;
  });
});

test("a release of the type none is not pending", () => {
  const release = { name: "a", type: "none", oldVersion: "1.0.0", newVersion: "1.0.0" };
  const patch = { name: "b", type: "patch", oldVersion: "1.0.0", newVersion: "1.0.1" };
  assert.deepEqual(pendingReleases({ releases: [release, patch] }), [patch]);
});

test("a release plan of another shape stops the release instead of passing as empty", () => {
  for (const plan of [null, [], {}, { releases: {} }, { releases: [{ name: "x" }] }]) {
    assert.throws(() => pendingReleases(plan), ReleaseError, JSON.stringify(plan));
  }
});

test("the candidate is checked after every gate and after the check for pending changesets", async (t) => {
  const directory = await changesetsFixture(t, {});
  const events = [];
  await runGates("abc123", {
    rootDir: directory,
    run: () => events.push("gate"),
    assertCandidateUnchanged: (sha) => events.push(sha),
  });
  assert.deepEqual(events, [...releaseGates.flatMap(() => ["gate", "abc123"]), "abc123"]);
});

test("prepareRelease waits for the gates and stops when they fail", async () => {
  await assert.rejects(
    prepareRelease({
      assertCleanCandidate: () => candidateSha,
      planPackages: async () => [packagePlan({})],
      runGates: async () => {
        throw new ReleaseError("a changeset is pending");
      },
    }),
    /a changeset is pending/,
  );
});

test("the release gates end with the check for pending changesets", async (t) => {
  const directory = await changesetsFixture(t, { "one-change.md": minorChangeset });
  const commands = [];
  let candidateChecks = 0;
  await assert.rejects(
    runGates("abc123", {
      rootDir: directory,
      run: (command, args) => commands.push([command, args]),
      assertCandidateUnchanged: () => {
        candidateChecks += 1;
      },
    }),
    /fixture-package/,
  );
  assert.deepEqual(
    commands,
    releaseGates.map(([command, args]) => [command, args]),
  );
  // The last candidate check comes after the check that stopped here, so it did not run.
  assert.equal(candidateChecks, releaseGates.length);
});

test("release metadata must identify the exact candidate transition", () => {
  const metadata = {
    tagName: "v2.4.0-next.1",
    targetCommitish: "abc123",
    isDraft: true,
    isPrerelease: true,
  };
  assert.doesNotThrow(() =>
    validateReleaseMetadata(metadata, {
      tag: "v2.4.0-next.1",
      sha: "abc123",
      draft: true,
      prerelease: true,
    }),
  );
  assert.throws(
    () =>
      validateReleaseMetadata(metadata, {
        tag: "v2.4.0-next.1",
        sha: "different",
        draft: true,
        prerelease: true,
      }),
    /does not match/,
  );
});

test("published release notes recover the exact package inventory for reruns", () => {
  const plan = {
    packages: [
      {
        name: "create-project-calavera",
        version: "2.4.0-next.0",
        published: true,
      },
      {
        name: "@schalkneethling/calavera-artifact-core",
        version: "0.3.0-next.0",
        published: true,
      },
      {
        name: "@schalkneethling/unrelated",
        version: "1.0.0",
        published: true,
      },
    ],
  };
  assert.deepEqual(
    packagesFromReleaseNotes(
      plan,
      "Packages:\n- create-project-calavera@2.4.0-next.0\n- @schalkneethling/calavera-artifact-core@0.3.0-next.0",
    ).map(({ name, published }) => ({ name, published })),
    [
      { name: "create-project-calavera", published: false },
      { name: "@schalkneethling/calavera-artifact-core", published: false },
    ],
  );
});

test("public release packages are discovered from workspace metadata", async () => {
  const packages = await discoverPublicPackages();
  assert.ok(packages.some(({ name }) => name === "create-project-calavera"));
  assert.ok(
    packages.some(({ name }) => name === "@schalkneethling/calavera-skill-release-with-confidence"),
  );
  assert.equal(
    packages.some(({ name }) => name === "@calavera/menu-bar"),
    false,
  );
});

test("version formatting is limited to changed generated documents", () => {
  assert.deepEqual(
    generatedFormatPaths([
      ".changeset/pre.json",
      "packages/cli/package.json",
      "packages/cli/CHANGELOG.md",
      "packages/cli/src/index.js",
      ".changeset/pre.json",
    ]),
    [".changeset/pre.json", "packages/cli/CHANGELOG.md", "packages/cli/package.json"],
  );
});

test("version generation formats one-item prerelease state deterministically", async (t) => {
  const directory = await temporaryFolder(t, "calavera-version-fixture-");
  await mkdir(join(directory, ".changeset"));
  await mkdir(join(directory, "packages", "fixture"), { recursive: true });
  await mkdir(join(directory, "apps", "private"), { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "release-fixture",
        private: true,
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(directory, "pnpm-workspace.yaml"),
    'packages:\n  - "packages/*"\n  - "apps/*"\n',
  );
  await writeFile(join(directory, ".oxfmtrc.json"), "{}\n");
  await writeFile(
    join(directory, ".changeset", "config.json"),
    `${JSON.stringify(
      {
        $schema: "https://unpkg.com/@changesets/config@4.0.0/schema.json",
        changelog: false,
        commit: false,
        fixed: [],
        linked: [],
        access: "restricted",
        baseBranch: "main",
        updateInternalDependencies: "patch",
        ignore: ["private-app"],
        format: false,
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(directory, ".changeset", "pre.json"),
    `${JSON.stringify(
      {
        mode: "pre",
        tag: "next",
        initialVersions: {
          "fixture-package": "1.0.0",
        },
        changesets: [],
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(directory, ".changeset", "one-change.md"),
    `---\n"fixture-package": minor\n---\n\nAdd a fixture feature.\n`,
  );
  await writeFile(
    join(directory, "packages", "fixture", "package.json"),
    `${JSON.stringify({ name: "fixture-package", version: "1.0.0" }, null, 2)}\n`,
  );
  const privateManifest = `${JSON.stringify(
    { name: "private-app", version: "0.1.0", private: true },
    null,
    2,
  )}\n`;
  await writeFile(join(directory, "apps", "private", "package.json"), privateManifest);
  await writeFile(join(directory, "tracked-notes.json"), '{ "before": true }\n');

  execFileSync("git", ["init", "-b", "main"], { cwd: directory });
  execFileSync("git", ["add", "."], { cwd: directory });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Calavera Test",
      "-c",
      "user.email=calavera@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "fixture",
    ],
    { cwd: directory },
  );

  const preexistingTrackedChange = '{"tracked" : "leave unchanged"}\n';
  const preexistingUntrackedChange = '{"untracked" : "leave unchanged"}\n';
  await writeFile(join(directory, "tracked-notes.json"), preexistingTrackedChange);
  await writeFile(join(directory, "untracked-notes.json"), preexistingUntrackedChange);

  const options = {
    rootDir: directory,
    changesetBin: join(root, "node_modules", ".bin", "changeset"),
    formatterBin: join(root, "node_modules", ".bin", "oxfmt"),
    commandStdio: "pipe",
  };
  versionPackages(options);

  const preState = await readFile(join(directory, ".changeset", "pre.json"), "utf8");
  const packageManifest = JSON.parse(
    await readFile(join(directory, "packages", "fixture", "package.json"), "utf8"),
  );
  assert.deepEqual(JSON.parse(preState), { mode: "pre", tag: "next" });
  await access(join(directory, ".changeset", "pre", "one-change.md"));
  assert.equal(packageManifest.version, "1.1.0-next.0");
  assert.equal(
    await readFile(join(directory, "apps", "private", "package.json"), "utf8"),
    privateManifest,
  );
  assert.equal(
    await readFile(join(directory, "tracked-notes.json"), "utf8"),
    preexistingTrackedChange,
  );
  assert.equal(
    await readFile(join(directory, "untracked-notes.json"), "utf8"),
    preexistingUntrackedChange,
  );

  versionPackages(options);
  assert.equal(await readFile(join(directory, ".changeset", "pre.json"), "utf8"), preState);
});

test("stable version generation preserves ignored private applications", async (t) => {
  const directory = await temporaryFolder(t, "calavera-version-exit-fixture-");
  await mkdir(join(directory, ".changeset"));
  await mkdir(join(directory, "packages", "fixture"), { recursive: true });
  await mkdir(join(directory, "apps", "unversioned"), { recursive: true });
  await mkdir(join(directory, "apps", "versioned"), { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    `${JSON.stringify(
      {
        name: "release-exit-fixture",
        private: true,
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(directory, "pnpm-workspace.yaml"),
    'packages:\n  - "packages/*"\n  - "apps/*"\n',
  );
  await writeFile(join(directory, ".oxfmtrc.json"), "{}\n");
  await writeFile(
    join(directory, ".changeset", "config.json"),
    `${JSON.stringify(
      {
        $schema: "https://unpkg.com/@changesets/config@4.0.0/schema.json",
        changelog: "@changesets/cli/changelog",
        commit: false,
        fixed: [],
        linked: [],
        access: "public",
        baseBranch: "main",
        updateInternalDependencies: "patch",
        ignore: ["unversioned-app", "versioned-app"],
        privatePackages: {
          version: false,
          tag: false,
        },
        format: false,
      },
      null,
      2,
    )}\n`,
  );
  await writeFile(
    join(directory, ".changeset", "pre.json"),
    `${JSON.stringify(
      {
        mode: "exit",
        tag: "next",
      },
      null,
      2,
    )}\n`,
  );
  await mkdir(join(directory, ".changeset", "pre"));
  await writeFile(
    join(directory, ".changeset", "pre", "one-change.md"),
    `---\n"fixture-package": minor\n---\n\nAdd a fixture feature.\n`,
  );
  await writeFile(
    join(directory, "packages", "fixture", "package.json"),
    `${JSON.stringify({ name: "fixture-package", version: "1.1.0-next.0" }, null, 2)}\n`,
  );
  const unversionedManifest = `${JSON.stringify(
    { name: "unversioned-app", private: true },
    null,
    2,
  )}\n`;
  const versionedManifest = `${JSON.stringify(
    { name: "versioned-app", version: "0.1.0", private: true },
    null,
    2,
  )}\n`;
  const versionedChangelog = "# Existing private app history\n";
  await writeFile(join(directory, "apps", "unversioned", "package.json"), unversionedManifest);
  await writeFile(join(directory, "apps", "versioned", "package.json"), versionedManifest);
  await writeFile(join(directory, "apps", "versioned", "CHANGELOG.md"), versionedChangelog);

  execFileSync("git", ["init", "-b", "main"], { cwd: directory });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Calavera Test",
      "-c",
      "user.email=calavera@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "--allow-empty",
      "-m",
      "seed repository",
    ],
    { cwd: directory },
  );
  execFileSync("git", ["add", "."], { cwd: directory });
  execFileSync(
    "git",
    [
      "-c",
      "user.name=Calavera Test",
      "-c",
      "user.email=calavera@example.invalid",
      "-c",
      "commit.gpgsign=false",
      "commit",
      "-m",
      "fixture",
    ],
    { cwd: directory },
  );
  const fixtureCommit = execFileSync("git", ["rev-parse", "--short=7", "HEAD"], {
    cwd: directory,
    encoding: "utf8",
  }).trim();

  versionPackages({
    rootDir: directory,
    changesetBin: join(root, "node_modules", ".bin", "changeset"),
    formatterBin: join(root, "node_modules", ".bin", "oxfmt"),
    commandStdio: "pipe",
  });

  const publicManifest = JSON.parse(
    await readFile(join(directory, "packages", "fixture", "package.json"), "utf8"),
  );
  assert.equal(publicManifest.version, "1.1.0");
  assert.equal(
    await readFile(join(directory, "packages", "fixture", "CHANGELOG.md"), "utf8"),
    `# fixture-package\n\n## 1.1.0\n\n### Minor Changes\n\n- ${fixtureCommit}: Add a fixture feature.\n`,
  );
  assert.equal(
    await readFile(join(directory, "apps", "unversioned", "package.json"), "utf8"),
    unversionedManifest,
  );
  assert.equal(
    await readFile(join(directory, "apps", "versioned", "package.json"), "utf8"),
    versionedManifest,
  );
  assert.equal(
    await readFile(join(directory, "apps", "versioned", "CHANGELOG.md"), "utf8"),
    versionedChangelog,
  );
  await assert.rejects(access(join(directory, "apps", "unversioned", "CHANGELOG.md")), /ENOENT/);
});

function distTagViewer(tagsByPackage) {
  return (args) => ({
    status: 0,
    stdout: JSON.stringify(tagsByPackage[args[0]]),
    stderr: "",
  });
}

test("staleNextTags reports a next tag that resolves below latest, with the command that moves it", async () => {
  const plan = { packages: [{ name: "pkg-a" }, { name: "pkg-b" }] };
  const result = await staleNextTags(plan, {
    viewNpm: distTagViewer({
      "pkg-a": { latest: "2.0.0", next: "2.0.0-beta.3" },
      "pkg-b": { latest: "1.0.0" },
    }),
  });
  assert.deepEqual(result, {
    stale: [
      {
        name: "pkg-a",
        latest: "2.0.0",
        next: "2.0.0-beta.3",
        command: "npm dist-tag add pkg-a@2.0.0 next",
      },
    ],
    unparseable: [],
  });
});

test("staleNextTags reports a stable package this release published that has no next tag", async () => {
  const plan = {
    packages: [
      { name: "pkg-a", version: "2.0.0", channel: "latest", published: false },
      { name: "pkg-b", version: "1.0.0", channel: "latest", published: true },
    ],
  };
  const result = await staleNextTags(plan, {
    viewNpm: distTagViewer({ "pkg-a": { latest: "2.0.0" }, "pkg-b": { latest: "1.0.0" } }),
  });
  assert.deepEqual(result, {
    stale: [
      {
        name: "pkg-a",
        latest: "2.0.0",
        next: undefined,
        command: "npm dist-tag add pkg-a@2.0.0 next",
      },
    ],
    unparseable: [],
  });
});

test("staleNextTags leaves a missing next tag alone when this release's version is not latest", async () => {
  const plan = {
    packages: [{ name: "pkg-a", version: "1.4.1", channel: "latest", published: false }],
  };
  const result = await staleNextTags(plan, {
    viewNpm: distTagViewer({ "pkg-a": { latest: "2.0.0" } }),
  });
  assert.deepEqual(result, { stale: [], unparseable: [] });
});

test("staleNextTags accepts a next tag ahead of latest and a package without a next tag", async () => {
  const plan = { packages: [{ name: "pkg-a" }, { name: "pkg-b" }] };
  const result = await staleNextTags(plan, {
    viewNpm: distTagViewer({
      "pkg-a": { latest: "1.0.0", next: "2.0.0-beta.1" },
      "pkg-b": { latest: "1.0.0" },
    }),
  });
  assert.deepEqual(result, { stale: [], unparseable: [] });
});

test("staleNextTags reads dist-tags through the injected view helper", async () => {
  const calls = [];
  await staleNextTags(
    { packages: [{ name: "pkg-a" }] },
    {
      viewNpm(args) {
        calls.push(args);
        return { status: 0, stdout: "{}", stderr: "" };
      },
    },
  );
  assert.deepEqual(calls, [["pkg-a", "dist-tags", "--json"]]);
});

test("staleNextTags skips the next tag a prerelease publish just set", async () => {
  const plan = {
    packages: [
      { name: "pkg-a", version: "1.0.1-next.0", channel: "next", published: false },
      { name: "pkg-b", version: "1.0.0", channel: "latest", published: false },
    ],
  };
  const result = await staleNextTags(plan, {
    viewNpm: distTagViewer({
      "pkg-a": { latest: "2.0.0", next: "1.0.1-next.0" },
      "pkg-b": { latest: "1.0.0", next: "0.9.0-next.1" },
    }),
  });
  assert.deepEqual(
    result.stale.map(({ name }) => name),
    ["pkg-b"],
  );
});

test("staleNextTags reports tags it cannot compare instead of guessing", async () => {
  const plan = { packages: [{ name: "pkg-a" }, { name: "pkg-b" }, { name: "pkg-c" }] };
  const result = await staleNextTags(plan, {
    viewNpm: distTagViewer({
      "pkg-a": { latest: "1.0.0", next: "not-a-version" },
      "pkg-b": { next: "1.0.0-next.1" },
      "pkg-c": { next: "1.0.0-next.1", latest: "1.0.0" },
    }),
  });
  assert.deepEqual(result.unparseable, [
    { name: "pkg-a", latest: "1.0.0", next: "not-a-version" },
    { name: "pkg-b", latest: undefined, next: "1.0.0-next.1" },
  ]);
  assert.deepEqual(
    result.stale.map(({ name }) => name),
    ["pkg-c"],
  );
});

test("reportNextTags leads with an ACTION REQUIRED heading and the exact remedy commands", () => {
  const lines = [];
  reportNextTags(
    {
      stale: [
        {
          name: "pkg-a",
          latest: "2.0.0",
          next: "2.0.0-beta.3",
          command: "npm dist-tag add pkg-a@2.0.0 next",
        },
        {
          name: "pkg-c",
          latest: "3.0.0",
          next: undefined,
          command: "npm dist-tag add pkg-c@3.0.0 next",
        },
      ],
      unparseable: [{ name: "pkg-b", latest: "1.0.0", next: "oops" }],
    },
    (line) => lines.push(line),
  );
  const text = lines.join("\n");
  assert.match(text, /^ACTION REQUIRED: 2 stale next tag\(s\)/m);
  assert.match(text, /Move each tag to latest/);
  assert.match(text, /pkg-a: next 2\.0\.0-beta\.3 is behind latest 2\.0\.0/);
  assert.match(text, /^ {2}npm dist-tag add pkg-a@2\.0\.0 next$/m);
  assert.match(text, /pkg-c: next is missing, but latest is 3\.0\.0/);
  assert.match(text, /^ {2}npm dist-tag add pkg-c@3\.0\.0 next$/m);
  assert.match(text, /unparseable dist-tags.*pkg-b/s);
  const quiet = [];
  reportNextTags({ stale: [], unparseable: [] }, (line) => quiet.push(line));
  assert.deepEqual(quiet, []);
});

test("checkNextTags turns a registry failure into a report that names the cause and the manual check", async () => {
  const lines = [];
  await checkNextTags(
    { packages: [{ name: "pkg-a" }] },
    {
      viewNpm: () => ({ status: 1, stdout: "", stderr: "npm error network" }),
      report: (line) => lines.push(line),
    },
  );
  const text = lines.join("\n");
  assert.match(text, /could not check next dist-tags: .*failed with exit code 1/);
  assert.match(text, /npm view <pkg> dist-tags --json/);
  assert.match(text, /npm dist-tag add <pkg>@<latest> next/);
});

function releasedPackages() {
  return [
    packagePlan({ version: "3.0.0" }),
    packagePlan({
      name: "@schalkneethling/calavera-skill-calavera",
      version: "0.2.1",
      path: "packages/artifacts/skill-calavera",
    }),
  ];
}

// Drives publishRelease through verification with stubs; the first dist-tags read per package
// belongs to verification, any later one belongs to the stale next tag check.
function finishRelease({ rerun, nextTags, failCheck, failWatch }) {
  const packages = rerun
    ? releasedPackages().map((pkg) => ({ ...pkg, published: true }))
    : releasedPackages();
  const events = [];
  const reads = {};
  const metadata = {
    url: "https://example.test/release",
    tagName: "v3.0.0",
    targetCommitish: candidateSha,
    isDraft: !rerun,
    isPrerelease: false,
    body: packages.map(({ name, version }) => `- ${name}@${version}`).join("\n"),
  };
  const promise = publishRelease({
    assertCleanCandidate: () => candidateSha,
    planPackages: async () => packages,
    runGates() {},
    tag: "v3.0.0",
    yes: true,
    run() {},
    readRelease: () => metadata,
    getRuns: () => [{ headSha: candidateSha, headBranch: "v3.0.0", databaseId: 42 }],
    watchRun() {
      if (failWatch instanceof Error) throw failWatch;
      if (failWatch) throw new ReleaseError("gh run watch 42 failed with exit code 1.");
    },
    readLog: () =>
      [
        "Signed provenance statement",
        "Signed provenance statement",
        ...packages.map(({ name, version }) => `+ ${name}@${version}`),
      ].join("\n"),
    delays: [],
    viewNpm(args) {
      const [spec, field] = args;
      if (field === "version") {
        const name = spec.split("@").slice(0, -1).join("@") || spec;
        const pkg = packages.find((candidate) => candidate.name === name);
        return { status: 0, stdout: JSON.stringify(pkg.version), stderr: "" };
      }
      reads[spec] = (reads[spec] ?? 0) + 1;
      if (reads[spec] > 1 && failCheck) return { status: 1, stdout: "", stderr: "npm error" };
      const pkg = packages.find((candidate) => candidate.name === spec);
      const tags = reads[spec] > 1 ? nextTags(pkg) : { next: pkg.version };
      return {
        status: 0,
        stdout: JSON.stringify({ latest: pkg.version, ...tags }),
        stderr: "",
      };
    },
    smokePublishedArtifacts: async () => {
      events.push("smoke");
    },
    assertCandidateUnchanged: () => {
      events.push("unchanged");
    },
    report: (line) => events.push(line),
  });
  return { events, promise };
}

for (const rerun of [false, true]) {
  const label = rerun ? "rerun" : "first-publish";

  test(`publishRelease (${label}) reports a stale next tag after the success line`, async () => {
    const { events, promise } = finishRelease({
      rerun,
      nextTags: () => ({ next: "0.1.0-next.1" }),
    });
    await promise;
    const success = events.findIndex((line) => /published and verified/.test(line));
    const action = events.findIndex((line) => /ACTION REQUIRED: 2 stale next tag/.test(line));
    assert.ok(success >= 0, events.join("\n"));
    assert.ok(action > success, events.join("\n"));
    assert.ok(events.includes("  npm dist-tag add create-project-calavera@3.0.0 next"));
    if (!rerun) assert.ok(events.indexOf("unchanged") < action);
  });

  test(`publishRelease (${label}) stays quiet when no next tag is stale`, async () => {
    const { events, promise } = finishRelease({
      rerun,
      nextTags: (pkg) => ({ next: pkg.version }),
    });
    await promise;
    assert.equal(
      events.some((line) => /ACTION REQUIRED|could not check/.test(line)),
      false,
    );
  });

  test(`publishRelease (${label}) reports a next tag the workflow did not create`, async () => {
    const { events, promise } = finishRelease({ rerun, nextTags: () => ({}) });
    await promise;
    assert.ok(
      events.some((line) => /ACTION REQUIRED: 2 stale next tag/.test(line)),
      events.join("\n"),
    );
  });

  test(`publishRelease (${label}) names the failed run and how to recover`, async () => {
    const { promise } = finishRelease({ rerun, failWatch: true });
    await assert.rejects(promise, (error) => {
      assert.ok(error instanceof ReleaseError);
      assert.match(error.message, /^gh run watch 42 failed with exit code 1\./);
      assert.match(error.message, /Read the run's log/);
      assert.match(error.message, /Could not move next/);
      assert.match(
        error.message,
        /gh run rerun 42 --repo schalkneethling\/create-project-calavera --failed/,
      );
      assert.match(error.message, /pnpm release:publish -- --yes/);
      assert.equal(error.message.split("\n").length, 4);
      assert.ok(error.cause instanceof ReleaseError);
      return true;
    });
  });

  test(`publishRelease (${label}) passes an unexpected watch error through unchanged`, async () => {
    const { promise } = finishRelease({ rerun, failWatch: new TypeError("boom") });
    await assert.rejects(
      promise,
      (error) => error instanceof TypeError && error.message === "boom",
    );
  });

  test(`publishRelease (${label}) completes when the next tag check cannot reach the registry`, async () => {
    const { events, promise } = finishRelease({ rerun, failCheck: true });
    await promise;
    assert.ok(events.some((line) => /could not check next dist-tags/.test(line)));
  });
}

const guidanceTableFiles = [
  "packages/cli/src/utils/earlier-guidance.js",
  "packages/cli/fixtures/agent-guidance/epochs.json",
];

/**
 * Runs the version script in a repository that holds this checkout's earlier-guidance table, with a
 * stand-in for Changesets that gives the CLI `version`.
 */
async function versionGuidanceTable(directory, { version, edit = (contents) => contents }) {
  const before = {};
  for (const file of guidanceTableFiles) {
    before[file] = edit(await readFile(join(root, file), "utf8"), file);
    await mkdir(dirname(join(directory, file)), { recursive: true });
    await writeFile(join(directory, file), before[file]);
  }
  await mkdir(join(directory, ".changeset"));
  await writeFile(join(directory, ".changeset", "config.json"), "{}\n");
  const manifest = join(directory, "packages/cli/package.json");
  await writeFile(manifest, '{ "name": "create-project-calavera", "version": "0.0.1" }\n');
  execFileSync("git", ["init", "--quiet", "-b", "main"], { cwd: directory });
  execFileSync("git", ["add", "."], { cwd: directory });

  const changesetBin = join(directory, "changeset-stand-in.mjs");
  await writeFile(
    changesetBin,
    `#!/usr/bin/env node
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(manifest)}, ${JSON.stringify(
      `${JSON.stringify({ name: "create-project-calavera", version }, null, 2)}\n`,
    )});
`,
    { mode: 0o755 },
  );
  versionPackages({ rootDir: directory, changesetBin, commandStdio: "pipe" });

  const [table, epochs] = await Promise.all(
    guidanceTableFiles.map((file) => readFile(join(directory, file), "utf8")),
  );
  return { before, table, epochs };
}

/** The `releases` lists of each kind in earlier-guidance.js, read from the module itself. */
async function tableReleases(source) {
  // The module imports semver, which a data: URL cannot resolve, and the lists do not need it.
  const module = await import(
    `data:text/javascript,${encodeURIComponent(source.replace('import semver from "semver";', ""))}`
  );
  return releasesOf(module.EARLIER_TEMPLATES);
}

function releasesOf(templates) {
  return Object.fromEntries(
    ["guidance", "section", "mcp"].map((kind) => [
      kind,
      templates[kind].map(({ releases }) => releases),
    ]),
  );
}

test("versioning lists a new CLI version in the last template of each kind (#1405)", async (t) => {
  // Longer than one line of the source file, so the result also has to be formatted.
  const version = `99.0.0-next.${"1".repeat(90)}`;
  const onSeveralLines = (contents) =>
    contents.replaceAll(/releases: \["([\d.]+)"\],/g, 'releases: [\n      "$1",\n    ],');
  for (const edit of [undefined, onSeveralLines]) {
    const directory = await temporaryFolder(t, "calavera-version-guidance-");
    const { before, table, epochs } = await versionGuidanceTable(directory, { version, edit });

    const expected = releasesOf(JSON.parse(before[guidanceTableFiles[1]]));
    for (const templates of Object.values(expected)) templates.at(-1).push(version);
    assert.deepEqual(releasesOf(JSON.parse(epochs)), expected);
    assert.deepEqual(await tableReleases(table), expected);
    execFileSync(join(root, "node_modules", ".bin", "oxfmt"), ["--check", guidanceTableFiles[0]], {
      cwd: directory,
      stdio: "pipe",
    });
  }
});

test("versioning leaves the table alone when a template lists the CLI version (#1405)", async (t) => {
  const { guidance } = JSON.parse(await readFile(join(root, guidanceTableFiles[1]), "utf8"));
  // The last template: a pull request that changed the text listed the release ahead of time.
  // An earlier template: the text changed, and this run does not release the CLI.
  for (const version of [guidance.at(-1).releases.at(-1), guidance.at(-2).releases.at(-1)]) {
    const { before, table, epochs } = await versionGuidanceTable(
      await temporaryFolder(t, "calavera-version-guidance-"),
      { version },
    );
    assert.equal(table, before[guidanceTableFiles[0]], version);
    assert.equal(epochs, before[guidanceTableFiles[1]], version);
  }
});

test("versioning fails, naming the file, when it cannot find a kind's templates (#1405)", async (t) => {
  const directory = await temporaryFolder(t, "calavera-version-guidance-");
  await assert.rejects(
    versionGuidanceTable(directory, {
      version: "99.0.0",
      edit: (contents) => contents.replace("const SECTION = [", "const SECTIONS = ["),
    }),
    /earlier-guidance\.js.*SECTION/,
  );
  // The other file could have been listed, and is left alone too.
  assert.equal(
    await readFile(join(directory, guidanceTableFiles[1]), "utf8"),
    await readFile(join(root, guidanceTableFiles[1]), "utf8"),
  );
});
