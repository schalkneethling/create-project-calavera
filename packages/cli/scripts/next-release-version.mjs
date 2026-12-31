// The version the pending changesets give create-project-calavera, read offline as Changesets does.
// Before the version pull request, package.json still names the last release.
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

import { assembleReleasePlan } from "@changesets/assemble-release-plan";
import { readConfig } from "@changesets/config";
import { readPreState } from "@changesets/pre";
import { readChangesets } from "@changesets/read";
import { getPackages } from "@manypkg/get-packages";

import packageJson from "../package.json" with { type: "json" };

/** The next release's version, or package.json's when no changeset is pending. */
export async function nextReleaseVersion() {
  const root = fileURLToPath(new URL("../../..", import.meta.url));
  const packages = await getPackages(root);
  const { config, errors } = await readConfig(root, packages);
  assert.equal(errors, undefined, "the Changesets config reads without errors");
  // No `since` reference, so Changesets reads the files in .changeset and never asks Git.
  const plan = assembleReleasePlan(
    await readChangesets(root),
    packages,
    config,
    await readPreState(root),
  );
  return (
    plan.releases.find(({ name }) => name === packageJson.name)?.newVersion ?? packageJson.version
  );
}
