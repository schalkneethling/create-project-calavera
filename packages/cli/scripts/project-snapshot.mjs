// Shared by the tests that assert a command left a project directory unchanged.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, readdir, readlink, stat } from "node:fs/promises";
import { join } from "node:path";

/**
 * Maps every directory below `directory` to "directory", every symbolic link to its target, without
 * following it, and every file to a hash of its contents and its permission bits, so a file that
 * loses its executable bit counts as changed. A link's target is hashed only when it is
 * inside `directory`, as its own entry, so a change to a file outside `directory` that a link
 * points to is not detected.
 *
 * @param {string} [directory]
 * @returns {Promise<Record<string, string>>}
 */
export async function snapshotDirectory(directory = ".") {
  /** @type {Record<string, string>} */
  const entries = {};
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      entries[`${path}/`] = "directory";
      Object.assign(entries, await snapshotDirectory(path));
    } else if (entry.isSymbolicLink()) {
      entries[path] = `link to ${await readlink(path)}`;
    } else {
      const hash = createHash("sha256")
        .update(await readFile(path))
        .digest("hex");
      entries[path] = `${hash} mode ${((await stat(path)).mode & 0o777).toString(8)}`;
    }
  }
  return entries;
}

/** The plan a dry run writes for the apply that follows it (ADR-0024, Decision 1). */
export const APPLY_PLAN_PATH = ".calavera/apply-plan.json";

/**
 * `value` as JSON with the keys of every object sorted and no whitespace, written here rather than
 * imported from the CLI, so the C8 tests check the hash ADR-0024, Decision 1, defines and not
 * whatever the implementation computes.
 *
 * @param {unknown} value
 * @returns {string}
 */
function canonicalJSON(value) {
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJSON(item)).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJSON(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * A SHA-256 digest as ADR-0024, Decision 1, writes it: `sha256-` and the digest in base64.
 *
 * @param {string | Buffer} bytes
 */
export function sha256Integrity(bytes) {
  return `sha256-${createHash("sha256").update(bytes).digest("base64")}`;
}

/**
 * The plan a dry run of `recipe` writes (ADR-0024, Decision 1): the hash of the filled-in recipe,
 * the digest of the lock's bytes, or null without a lock, and each unlocked artifact the dry run
 * would install.
 *
 * @param {{ recipe: unknown, lock?: string | Buffer | null, artifacts?: { id: string, version: string, tag: string, integrity: string }[] }} plan
 */
export function expectedApplyPlan({ recipe, lock = null, artifacts = [] }) {
  return {
    schemaVersion: 1,
    recipeHash: sha256Integrity(canonicalJSON(recipe)),
    lockHash: lock === null ? null : sha256Integrity(lock),
    artifacts: artifacts.map(({ id, version, tag, integrity }) => ({
      id,
      version,
      tag,
      integrity,
    })),
  };
}

/**
 * ADR-0024, Decision 8: asserts that the only difference between `before` and `after`, two
 * snapshots of the project at `root` taken around a dry run, is the plan the dry run wrote at
 * `.calavera/apply-plan.json`, and that the plan holds `expected`. When the project had no
 * `.calavera/`, the folder the dry run created for the plan is allowed too, and the comparison
 * allows it only while it holds nothing but the plan. Every other path must be unchanged, so a
 * second write still fails.
 *
 * A snapshot is either what `snapshotDirectory(root)` returns, which keys each path as `root`
 * joined with the project path and records folders, or a Map of files only, keyed by their path
 * relative to `root`, such as `snapshotTree` in vp-project-flow.test.mjs returns. Such a Map can
 * cover a whole workspace, so `project` names the project's folder relative to `root`.
 *
 * @param {Record<string, unknown> | Map<string, unknown>} before
 * @param {Record<string, unknown> | Map<string, unknown>} after
 * @param {ReturnType<typeof expectedApplyPlan>} expected
 * @param {string} [root]
 * @param {string} [project] The project's folder relative to `root`, for a Map snapshot.
 */
export async function assertOnlyApplyPlanWritten(
  before,
  after,
  expected,
  root = ".",
  project = ".",
) {
  const relativeKeys = before instanceof Map;
  const beforeEntries = before instanceof Map ? Object.fromEntries(before) : before;
  const afterEntries = after instanceof Map ? Object.fromEntries(after) : after;
  const planKey = relativeKeys ? join(project, APPLY_PLAN_PATH) : join(root, APPLY_PLAN_PATH);
  const folderKey = `${join(root, ".calavera")}/`;
  const allowsFolder = !relativeKeys && !Object.hasOwn(beforeEntries, folderKey);
  assert.ok(Object.hasOwn(afterEntries, planKey), `the dry run wrote ${APPLY_PLAN_PATH}`);
  assert.ok(
    !Object.hasOwn(beforeEntries, planKey),
    `${APPLY_PLAN_PATH} existed before the dry run`,
  );
  assert.deepEqual(
    afterEntries,
    {
      ...beforeEntries,
      ...(allowsFolder ? { [folderKey]: afterEntries[folderKey] } : {}),
      [planKey]: afterEntries[planKey],
    },
    "the dry run wrote something other than the plan",
  );
  assert.deepEqual(
    JSON.parse(await readFile(join(root, relativeKeys ? project : ".", APPLY_PLAN_PATH), "utf8")),
    expected,
  );
}
