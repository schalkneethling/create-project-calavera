import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";

import semver from "semver";

import { publishSkipLine } from "./release-orchestrator.mjs";

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const changesets = await readJson(".changeset/config.json");
const publishWorkflow = await readFile(".github/workflows/publish.yml", "utf8");
const releasePrWorkflow = await readFile(".github/workflows/release-pr.yml", "utf8");
const menuWorkflow = await readFile(".github/workflows/menu-bar-release.yml", "utf8");
const workspace = await readFile("pnpm-workspace.yaml", "utf8");
const rootPackage = await readJson("package.json");
const knip = await readJson("knip.json");

const workflowJob = (workflow, jobName) => {
  const lines = workflow.split("\n");
  const start = lines.findIndex((line) => line === `  ${jobName}:`);
  assert.notEqual(start, -1, `workflow must define jobs.${jobName}`);
  const nextJob = lines.findIndex(
    (line, index) => index > start && /^ {2}[a-zA-Z0-9_-]+:$/.test(line),
  );
  return lines.slice(start, nextJob === -1 ? undefined : nextJob).join("\n");
};
const stepRun = (job, stepName) => {
  const start = job.indexOf(`      - name: ${stepName}\n`);
  assert.notEqual(start, -1, `the job must have a "${stepName}" step`);
  const next = job.indexOf("\n      - name: ", start + 1);
  return job.slice(start, next === -1 ? undefined : next);
};
const testJob = workflowJob(publishWorkflow, "test");
const buildJob = workflowJob(publishWorkflow, "build");
const publishJob = workflowJob(publishWorkflow, "publish");

const publicPackagePaths = ["packages/artifact-core", "packages/baseline-core", "packages/cli"];
for (const entry of await readdir("packages/artifacts", { withFileTypes: true })) {
  if (entry.isDirectory()) publicPackagePaths.push(join("packages/artifacts", entry.name));
}
const publicPackages = await Promise.all(
  publicPackagePaths.map((path) => readJson(join(path, "package.json"))),
);
const applications = await Promise.all(
  ["apps/composer", "apps/baseline-explorer", "apps/menu-bar"].map((path) =>
    readJson(join(path, "package.json")),
  ),
);
assert.equal(
  new Set(publicPackages.map(({ name }) => name)).size,
  publicPackages.length,
  "every public workspace must have an independent package identity",
);
assert.equal(
  publicPackages.every(({ private: isPrivate }) => isPrivate !== true),
  true,
  "releaseable workspaces must remain public",
);
for (const [index, packageJson] of publicPackages.entries()) {
  assert.deepEqual(
    packageJson.repository,
    {
      type: "git",
      url: "git+ssh://git@github.com/schalkneethling/create-project-calavera.git",
      directory: publicPackagePaths[index],
    },
    `${packageJson.name} must identify its monorepo source for npm provenance`,
  );
}
assert.equal(
  applications.every(({ private: isPrivate }) => isPrivate === true),
  true,
  "independently deployed applications must remain private npm workspaces",
);

assert.deepEqual(changesets.fixed, [], "public packages must not share a fixed version group");
assert.deepEqual(changesets.linked, [], "public package versions must not be linked");
for (const application of [
  "@calavera/composer",
  "@calavera/baseline-explorer",
  "@calavera/menu-bar",
]) {
  assert(
    changesets.ignore.includes(application),
    `${application} must remain outside npm Changesets`,
  );
}
assert.match(rootPackage.scripts["release:fixture"], /scripts\/release-integration\.test\.mjs/);
assert.match(rootPackage.scripts["release:rehearse"], /@calavera\/baseline-explorer build/);
assert.match(rootPackage.scripts["release:rehearse"], /@calavera\/menu-bar build:web/);
assert.equal(rootPackage.scripts["release:version"], "node scripts/release-version.mjs");
assert.equal(
  rootPackage.scripts["release:prepare"],
  "node scripts/release-orchestrator.mjs prepare",
);
assert.equal(
  rootPackage.scripts["release:publish"],
  "node scripts/release-orchestrator.mjs publish",
);
assert.match(rootPackage.scripts["release:contracts"], /release-orchestrator\.test\.mjs/);
assert.match(rootPackage.scripts["release:contracts"], /move-next-tag\.test\.mjs/);
assert.match(rootPackage.scripts["release:contracts"], /publish-workflow\.test\.mjs/);
// Without this test, the smoke test runs only after a publish and goes out of date (#1661).
assert.match(rootPackage.scripts["release:contracts"], /scripts\/release-smoke\.test\.mjs/);
assert.equal(
  semver.valid(rootPackage.devDependencies.fledgling),
  rootPackage.devDependencies.fledgling,
  "the fledgling devDependency must be exact so pnpm exec fledgling runs a reviewed binary",
);
assert(
  knip.ignoreDependencies.includes("fledgling"),
  "Knip must account for Fledgling, which operators run by hand through pnpm exec",
);
assert.deepEqual(rootPackage.fledgling, {
  provider: "github",
  workflow: "publish.yml",
  environment: "publish",
  publish: true,
});
assert.match(releasePrWorkflow, /version-script: pnpm release:version/);
assert.match(workspace, /packages:\n\s+- "apps\/\*"/);
assert.match(workspace, /- "packages\/artifacts\/\*"/);
const packDestinations = [...publishWorkflow.matchAll(/--pack-destination\s+([^\s]+)/g)].map(
  ([, destination]) => destination,
);
assert.equal(packDestinations.length, 4, "publish workflow must pack every public package group");
assert.deepEqual(
  packDestinations,
  Array(4).fill('"$PACKAGE_DIR"'),
  "publish workflow must pack tarballs into the isolated package directory",
);
assert.match(testJob, /uses: pnpm\/setup@[0-9a-f]{40}/);
assert.match(testJob, /runtime: node@24/);
assert.match(buildJob, /uses: pnpm\/setup@[0-9a-f]{40}/);
assert.match(buildJob, /runtime: node@24/);
assert.match(
  buildJob,
  /PACKAGE_DIR: \$\{\{ runner\.temp \}\}\/package-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/,
);
assert.match(
  buildJob,
  /path: \$\{\{ runner\.temp \}\}\/package-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}\/\*\.tgz/,
);
assert.match(
  buildJob,
  /- name: Upload package artifact[\s\S]*?\n {10}name: package[\s\S]*?\n {10}overwrite: true/,
);
assert.match(
  publishJob,
  /PACKAGE_DIR: \$\{\{ runner\.temp \}\}\/package-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/,
);
assert.match(
  publishJob,
  /path: \$\{\{ runner\.temp \}\}\/package-\$\{\{ github\.run_id \}\}-\$\{\{ github\.run_attempt \}\}/,
);
assert.match(publishJob, /- name: Download package artifact[\s\S]*?\n {10}name: package/);
assert.match(publishWorkflow, /find "\$PACKAGE_DIR" -maxdepth 1 -name "\*\.tgz"/);
assert.match(publishWorkflow, /npm view .*version >"\$view_output" 2>&1/);
assert.match(publishWorkflow, /grep -Eq .*E404\|404/);
assert.match(publishWorkflow, /exit "\$view_status"/);
assert.match(publishWorkflow, /version_core=\$\{package_version%%\+\*\}/);
assert.match(publishWorkflow, /\[\[ "\$version_core" == \*-\* \]\]/);
assert.match(publishWorkflow, /dist_tag=next/);
assert.match(publishJob, /^ {4}environment: publish$/m);
assert.match(publishJob, /^ {6}id-token: write$/m);
assert.match(publishJob, /node-version: 24\.8\.0/);
assert.match(publishJob, /npm publish .*--access public.*--tag "\$dist_tag"/);
assert.doesNotMatch(publishJob, /NODE_AUTH_TOKEN|NPM_TOKEN/);
// A stable release also moves `next` to it (#993, #1126). Trusted publishing can change a dist-tag
// only with npm CLI 11.21.0 or later, so the publish job must install an exact npm of at least that
// version before it publishes, and confirm it is the npm on PATH, whatever npm the pinned Node.js
// bundles.
const npmUpgrade = publishJob.match(/^ {10}npm install --global npm@(\S+)$/m);
assert(npmUpgrade, "the publish job must install an exact npm version");
assert.equal(semver.valid(npmUpgrade[1]), npmUpgrade[1], "the publish job's npm must be exact");
assert(
  semver.gte(npmUpgrade[1], "11.21.0"),
  "trusted publishing changes dist-tags only with npm CLI 11.21.0 or later",
);
assert(
  publishJob.indexOf(npmUpgrade[0]) < publishJob.indexOf("npm publish"),
  "the publish job must install npm before it publishes",
);
// Only move-next-tag.mjs changes a dist-tag, so its guards against moving `next` backward or to a
// prerelease cannot be bypassed by an inline command.
const publishCommands = publishJob
  .split("\n")
  .filter((line) => !line.trimStart().startsWith("#"))
  .join("\n");
assert.doesNotMatch(publishCommands, /\bnpm\b[^\n]*\bdist-tag\b/);
assert(
  publishJob.includes(`test "$(npm --version)" = ${npmUpgrade[1]}`),
  "the publish job must confirm the npm it installed is the one on PATH",
);
// The tag script runs while the job can mint OIDC tokens, so it comes from the release commit, not
// from the artifact the build job wrote.
assert.match(
  publishJob,
  /- name: Checkout next tag script\n {8}uses: actions\/checkout@[0-9a-f]{40} # v\S+\n {8}with:\n {10}persist-credentials: false\n {10}sparse-checkout: scripts\/move-next-tag\.mjs\n {10}sparse-checkout-cone-mode: false\n/,
);
assert.match(
  publishJob,
  /NEXT_TAG_SCRIPT: \$\{\{ github\.workspace \}\}\/scripts\/move-next-tag\.mjs/,
);
assert.doesNotMatch(buildJob, /move-next-tag/, "the build artifact must not carry the tag script");
assert.match(publishJob, /publish_state=skipped/);
assert.match(publishJob, /publish_state=published/);
// publish-workflow.test.mjs runs the step to prove its control flow; these keep its shell options
// from being weakened in a way that test might not exercise.
assert.match(
  stepRun(publishJob, "Publish package"),
  /^ {10}set -euo pipefail$/m,
  "the publish step must stop on the first failed command",
);
assert.doesNotMatch(publishJob, /^\s*set \+[a-z]*e/m, "the publish job must not turn off -e");
assert.doesNotMatch(publishJob, /npm publish [^\n]*\|\|/, "a failed npm publish must stop the job");
assert.match(
  publishJob,
  /if ! node "\$NEXT_TAG_SCRIPT" "\$package_name" "\$package_version" "\$publish_state"; then\n {14}next_tag_failures\+=\("\$\{package_name\}@\$\{package_version\}"\)/,
  "every tarball, published or skipped, must run the tag script, and a failure must not stop the loop",
);
assert.match(
  publishJob,
  /\n {10}done\n {10}if \[ "\$\{#next_tag_failures\[@\]\}" -gt 0 \]; then\n[^\n]*\n {12}exit 1\n {10}fi\n/,
  "the publish job must fail after the loop when any next tag did not move",
);
assert.equal(
  publishWorkflow.includes(`echo "${publishSkipLine("${package_name}", "${package_version}")}"`),
  true,
  "publish workflow must emit the exact skip line verifyPublishedPackages expects",
);
assert.match(menuWorkflow, /tags: \["menu-bar-v\*"\]/);
assert.match(menuWorkflow, /--target universal-apple-darwin/);
assert.match(menuWorkflow, /environment: publish/);

// Every setup-uv step requires a SHA-256 checksum bundled with the pinned action (#1342). Without
// require-checksums, setup-uv can fall back to a checksum it fetches at run time from the uv
// versions manifest.
const SETUP_UV = "astral-sh/setup-uv@";
const indentOf = (line) => line.search(/\S/);
const isContent = (line) => line.trim() !== "" && !line.trim().startsWith("#");
let setupUvSteps = 0;
for (const name of await readdir(".github/workflows")) {
  if (!/\.ya?ml$/.test(name)) continue;
  const text = await readFile(join(".github/workflows", name), "utf8");
  const lines = text.split("\n");
  let found = 0;
  lines.forEach((line, index) => {
    if (!new RegExp(`^\\s*(?:-\\s+)?uses:\\s*["']?${SETUP_UV}`).test(line)) return;
    found += 1;
    // The step starts at its own "- " line: this line, or the nearest earlier one that is less
    // indented than the uses key. It ends at the next content line indented no deeper than that
    // dash, which is the next step or a key of the job that holds the step.
    let start = index;
    while (
      start >= 0 &&
      !(/^\s*-\s/.test(lines[start]) && indentOf(lines[start]) < line.indexOf("uses:"))
    ) {
      start -= 1;
    }
    assert.notEqual(start, -1, `${name}:${index + 1}: setup-uv must be a step in a steps list`);
    const dash = indentOf(lines[start]);
    const next = lines.findIndex(
      (other, otherIndex) => otherIndex > start && isContent(other) && indentOf(other) <= dash,
    );
    const step = lines.slice(start, next === -1 ? undefined : next).join("\n");
    assert.match(
      step,
      /^\s+require-checksums: "true"\s*$/m,
      `${name}:${index + 1}: setup-uv must set require-checksums: "true"`,
    );
  });
  // A spelling the matcher above does not recognize fails here instead of going unchecked.
  assert.equal(
    found,
    text.split(SETUP_UV).length - 1,
    `${name}: every ${SETUP_UV} reference must be a step the check above recognizes`,
  );
  setupUvSteps += found;
}
assert.notEqual(setupUvSteps, 0, "the workflows must install uv through setup-uv");

// Calavera's own CodeQL scan runs the security-extended suite, so an alert that a project's
// security-extended scan would raise in a generated script shows up here first (#1362).
const codeqlWorkflow = await readFile(".github/workflows/codeql.yml", "utf8");
assert.match(
  codeqlWorkflow,
  /uses: github\/codeql-action\/init@[^\n]*\n\s+with:\n(?:\s+(?:#[^\n]*|[a-z-]+:[^\n]*)\n)*?\s+queries: security-extended\n/,
  "codeql.yml must run the security-extended query suite",
);

console.info("Release boundaries and channels satisfy the documented contracts.");
