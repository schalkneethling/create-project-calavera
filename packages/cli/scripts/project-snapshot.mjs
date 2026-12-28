// Shared by the tests that assert a command left a project directory unchanged.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  cp,
  mkdir,
  mkdtempDisposable,
  readFile,
  readdir,
  readlink,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { artifactForId } from "@schalkneethling/calavera-artifact-core";

import { packageCopyHash } from "../src/package-copies.js";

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

/**
 * Makes the project in `directory` one that Calavera manages, with the state that `--managed --new`
 * writes (ADR-0035, Decision 3). A test calls it when it proves something about a managed project,
 * because apply leaves no record in any other. The state has no `profile`, which only an apply records.
 *
 * @param {string} [directory]
 */
export async function startManaged(directory = ".") {
  await mkdir(join(directory, ".calavera"), { recursive: true });
  await writeFile(
    join(directory, ".calavera/state.json"),
    `${JSON.stringify({ version: 1, managed: true }, null, 2)}\n`,
    { flag: "wx" },
  );
}

/** The plan a dry run writes for the apply that follows it (ADR-0024, Decision 1). */
export const APPLY_PLAN_PATH = ".calavera/tmp/apply-plan.json";
/** The file that keeps the plan's folder out of Git (ADR-0030, Decision 9). */
export const TRANSIENT_IGNORE_PATH = ".calavera/tmp/.gitignore";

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
 * the digest of the lock's bytes, or null without a lock, each unlocked artifact the dry run
 * would install, the hash of each package copy it would write (ADR-0029, Decision 6), and, for a dry
 * run with `--force`, each item it would replace (ADR-0031, Decision 5). Every command manages the
 * project it applies to, so the plan removes nothing (ADR-0035, Decision 6).
 *
 * @param {{ recipe: unknown, lock?: string | Buffer | null, artifacts?: { id: string, version: string, tag: string, integrity: string }[], packageCopies?: { id: string, version: string, hash: string }[], force?: boolean, overwrites?: { kind: string, path: string, script?: string, digest: string }[] }} plan
 */
export function expectedApplyPlan({
  recipe,
  lock = null,
  artifacts = [],
  packageCopies = [],
  force = false,
  overwrites = [],
}) {
  return {
    schemaVersion: 4,
    recipeHash: sha256Integrity(canonicalJSON(recipe)),
    lockHash: lock === null ? null : sha256Integrity(lock),
    managed: true,
    force,
    overwrites,
    removals: [],
    artifacts: artifacts.map(({ id, version, tag, integrity }) => ({
      id,
      version,
      tag,
      integrity,
    })),
    packageCopies: packageCopies.map(({ id, version, hash }) => ({ id, version, hash })),
  };
}

/**
 * The hash of the package copy that a registry stand-in serving only the workspace payload of
 * artifact `id` writes in a project without Vite+, where the copy keeps the served bytes, computed
 * apart from the dry run, from the workspace files (ADR-0029, Decision 6).
 *
 * @param {string} id
 */
export async function payloadOnlyCopyHash(id) {
  const artifact = artifactForId(id);
  assert.ok(artifact, id);
  await using copy = await mkdtempDisposable(join(tmpdir(), "calavera-copy-hash-"));
  await cp(
    fileURLToPath(new URL(`../../artifacts/${id}/${artifact.payload}`, import.meta.url)),
    join(copy.path, artifact.payload),
    { recursive: true },
  );
  // `await` keeps the folder until the hash has read every file (#1574).
  return await packageCopyHash(copy.path);
}

/**
 * ADR-0024, Decision 8, and ADR-0030, Decision 9: asserts that the only difference between
 * `before` and `after`, two snapshots of the project at `root` taken around a dry run, is the plan
 * the dry run wrote at `.calavera/tmp/apply-plan.json` and the `.gitignore` of its folder, that the
 * plan holds `expected`, and that the `.gitignore` holds the single line `*`. When the project had
 * no `.calavera/` or `.calavera/tmp/`, the folders the dry run created are allowed too, and the
 * comparison allows them only while they hold nothing but those two files. A `.gitignore` that was
 * there before must be unchanged. Every other path must be unchanged, so a third write still fails.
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
  const key = (/** @type {string} */ path) =>
    relativeKeys ? join(project, path) : join(root, path);
  const planKey = key(APPLY_PLAN_PATH);
  const ignoreKey = key(TRANSIENT_IGNORE_PATH);
  const created = [
    ...(relativeKeys
      ? []
      : [`${join(root, ".calavera")}/`, `${join(root, ".calavera/tmp")}/`].filter(
          (folder) => !Object.hasOwn(beforeEntries, folder),
        )),
    ...(Object.hasOwn(beforeEntries, ignoreKey) ? [] : [ignoreKey]),
    planKey,
  ];
  assert.ok(Object.hasOwn(afterEntries, planKey), `the dry run wrote ${APPLY_PLAN_PATH}`);
  assert.ok(
    !Object.hasOwn(beforeEntries, planKey),
    `${APPLY_PLAN_PATH} existed before the dry run`,
  );
  assert.deepEqual(
    afterEntries,
    {
      ...beforeEntries,
      ...Object.fromEntries(created.map((path) => [path, afterEntries[path]])),
    },
    "the dry run wrote something other than the plan",
  );
  const directory = join(root, relativeKeys ? project : ".");
  assert.equal(await readFile(join(directory, TRANSIENT_IGNORE_PATH), "utf8"), "*\n");
  assert.deepEqual(JSON.parse(await readFile(join(directory, APPLY_PLAN_PATH), "utf8")), expected);
}
