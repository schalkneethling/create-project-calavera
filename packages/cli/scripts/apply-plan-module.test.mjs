// ADR-0024 (#613): the edges of `packages/cli/src/apply-plan.js` that the apply and MCP tests reach
// only on the happy path: the canonical recipe text the hash covers, which names count as leftover
// temporary plan files, how the plan is written and what a failed write cleans up, and which plans
// apply refuses as unusable.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fsPromises, {
  lstat,
  mkdir,
  mkdtempDisposable,
  readFile,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  APPLY_PLAN_PATH,
  REMOVAL_KINDS,
  deleteApplyPlan,
  isForcePlan,
  isNotManagedPlan,
  isTemporaryPlanName,
  lockHash,
  plannedArtifacts,
  readPlanOnDisk,
  recipeHash,
  removeTemporaryPlanFiles,
  writeApplyPlan,
} from "../src/apply-plan.js";
import { listingViolations } from "../../../scripts/rehearsal-checks.mjs";
import { STEP_ORDER } from "../src/eject.js";
import { DEFAULT_OVERWRITE_COMMANDS } from "../src/overwrites.js";
import { applySummaryLines } from "../src/apply-summary.js";
import { applyRecipeObject } from "../src/index.js";
import { callMcpTool } from "../src/mcp.js";
import { buildRecipe } from "../src/recipe.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import { startManaged } from "./project-snapshot.mjs";

const plainFormatter = async () =>
  /** @type {import("../src/utils/project-formatter.js").ProjectFormatter} */ (
    /** @type {unknown} */ ({
      description: "no formatter",
      format: async (/** @type {string} */ _path, /** @type {string} */ text) => text,
    })
  );

/** @param {() => Promise<void>} callback */
async function inProject(callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-apply-plan-module-"));
  const originalDirectory = process.cwd();
  process.chdir(project.path);
  try {
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @param {string} text */
function sha256(text) {
  return `sha256-${createHash("sha256").update(text).digest("base64")}`;
}

/**
 * Replaces a `node:fs/promises` function for the rest of the test.
 *
 * @param {import("node:test").TestContext} t
 * @param {"writeFile" | "rm" | "rmdir"} name
 * @param {(original: Function, ...args: any[]) => Promise<unknown>} replacement
 */
function mockFs(t, name, replacement) {
  const original = fsPromises[name];
  t.mock.method(fsPromises, name, (/** @type {any[]} */ ...args) => replacement(original, ...args));
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });
}

const failing = (/** @type {string} */ code) =>
  Promise.reject(Object.assign(new Error(`${code}: refused`), { code }));

test("the recipe hash covers JSON with sorted keys and no whitespace, keeps array order, and drops undefined values", () => {
  assert.equal(
    recipeHash({ b: [2, 1], a: { d: 1, c: "x" }, skipped: undefined }),
    sha256('{"a":{"c":"x","d":1},"b":[2,1]}'),
  );
  assert.equal(recipeHash({ b: 1, a: 2 }), recipeHash({ a: 2, b: 1 }));
  assert.notEqual(recipeHash({ list: [1, 2] }), recipeHash({ list: [2, 1] }));
  assert.equal(recipeHash([undefined, null]), sha256("[null,null]"));
  assert.equal(recipeHash({ list: [{ b: 1, a: 1 }] }), sha256('{"list":[{"a":1,"b":1}]}'));
  assert.equal(recipeHash(null), sha256("null"));
  assert.equal(
    recipeHash({ e: 5, d: 4, c: 3, b: 2, a: 1 }),
    sha256('{"a":1,"b":2,"c":3,"d":4,"e":5}'),
  );
});

test("a leftover temporary plan file is any name that matches apply-plan.json.*.tmp", () => {
  for (const name of [
    "apply-plan.json.1-deadbeef.tmp",
    "apply-plan.json..tmp",
    "apply-plan.json.x.y.tmp",
  ]) {
    assert.equal(isTemporaryPlanName(name), true, name);
  }
  for (const name of [
    "apply-plan.json.tmp",
    "apply-plan.json",
    "apply-plan.json.keep",
    "other.json.1.tmp",
    "xapply-plan.json.1.tmp",
  ]) {
    assert.equal(isTemporaryPlanName(name), false, name);
  }
});

test("the lock digest is null without a lock and stops on any other read failure", async () => {
  await inProject(async () => {
    assert.equal(await lockHash("lock.json"), null);
    await writeFile("lock.json", "{}\n");
    assert.equal(await lockHash("lock.json"), sha256("{}\n"));
    await mkdir("folder");
    await assert.rejects(() => lockHash("folder"), /EISDIR/);
  });
});

test("removing leftover temporary plan files removes only regular files that match, and reports one it cannot remove", async (t) => {
  await inProject(async () => {
    assert.deepEqual(await removeTemporaryPlanFiles(), [], "no .calavera, nothing to remove");
    await mkdir(".calavera/tmp/apply-plan.json.folder.tmp", { recursive: true });
    await writeFile(".calavera/tmp/apply-plan.json.1-a.tmp", "{");
    await writeFile(".calavera/tmp/apply-plan.json.keep", "kept");
    await symlink("apply-plan.json.keep", ".calavera/tmp/apply-plan.json.link.tmp");

    assert.deepEqual(await removeTemporaryPlanFiles(), []);
    assert.deepEqual((await fsPromises.readdir(".calavera/tmp")).sort(), [
      "apply-plan.json.folder.tmp",
      "apply-plan.json.keep",
      "apply-plan.json.link.tmp",
    ]);

    await writeFile(".calavera/tmp/apply-plan.json.2-b.tmp", "{");
    mockFs(t, "rm", (original, path, options) =>
      String(path).endsWith(".tmp") ? failing("EBUSY") : original(path, options),
    );
    const leftovers = await removeTemporaryPlanFiles();
    assert.equal(leftovers.length, 1);
    assert.equal(leftovers[0].path, join(process.cwd(), ".calavera/tmp/apply-plan.json.2-b.tmp"));
    assert.equal(
      leftovers[0].reason,
      "Calavera could not remove a temporary file an earlier dry run left (EBUSY). Nothing uses it once apply has run, so remove it yourself.",
    );
  });
});

const plan = /** @type {const} */ ({
  schemaVersion: 4,
  recipeHash: "sha256-recipe",
  lockHash: null,
  managed: true,
  force: false,
  overwrites: [],
  removals: [],
  artifacts: [],
  packageCopies: [],
});

test("a leftover whose error has no code is reported without one", async (t) => {
  await inProject(async () => {
    await mkdir(".calavera/tmp", { recursive: true });
    await writeFile(".calavera/tmp/apply-plan.json.3-c.tmp", "{");
    mockFs(t, "rm", () => Promise.reject(new Error("no code")));
    const [leftover] = await removeTemporaryPlanFiles();
    assert.equal(
      leftover.reason,
      "Calavera could not remove a temporary file an earlier dry run left. Nothing uses it once apply has run, so remove it yourself.",
    );
  });
});

test("the plan is written through an exclusive temporary file and renamed into place", async (t) => {
  await inProject(async () => {
    /** @type {unknown[]} */
    const flags = [];
    mockFs(t, "writeFile", (original, path, text, options) => {
      if (String(path).includes("apply-plan.json.")) flags.push(options?.flag);
      return original(path, text, options);
    });

    const { path, leftovers } = await writeApplyPlan(plan, plainFormatter);

    assert.equal(path, join(process.cwd(), APPLY_PLAN_PATH));
    assert.deepEqual(leftovers, []);
    assert.deepEqual(flags, ["wx"]);
    assert.deepEqual(JSON.parse(await readFile(APPLY_PLAN_PATH, "utf8")), plan);
    assert.deepEqual(await fsPromises.readdir(".calavera/tmp"), [".gitignore", "apply-plan.json"]);
  });
});

test("a plan that cannot be written leaves the .calavera folder that was there", async (t) => {
  await inProject(async () => {
    await mkdir(".calavera");
    await writeFile(".calavera/state.json", "{}\n");
    mockFs(t, "writeFile", (original, path, ...rest) =>
      String(path).includes("apply-plan.json.") ? failing("ENOSPC") : original(path, ...rest),
    );

    await assert.rejects(
      () => writeApplyPlan(plan, plainFormatter),
      (/** @type {Error} */ error) => {
        assert.ok(!(error instanceof AggregateError));
        assert.match(error.message, /could not write .*apply-plan\.json.*ENOSPC/);
        assert.equal(/** @type {{ code?: string }} */ (error.cause)?.code, "ENOSPC");
        return true;
      },
    );
    assert.deepEqual(await fsPromises.readdir(".calavera"), ["state.json"]);
  });
});

test("a plan whose temporary file cannot be removed after a failed write names both failures and the folder it created", async (t) => {
  await inProject(async () => {
    mockFs(t, "writeFile", (original, path, ...rest) =>
      String(path).includes("apply-plan.json.")
        ? original(path, ...rest).then(() => failing("ENOSPC"))
        : original(path, ...rest),
    );
    mockFs(t, "rm", (original, path, options) =>
      String(path).includes("apply-plan.json.") ? failing("EPERM") : original(path, options),
    );

    await assert.rejects(
      () => writeApplyPlan(plan, plainFormatter),
      (/** @type {AggregateError} */ error) => {
        assert.ok(error instanceof AggregateError);
        assert.match(error.message, /ENOSPC/);
        assert.match(
          error.message,
          / or the \.calavera folder it created also failed: EPERM: refused$/,
        );
        assert.equal(error.errors.length, 2);
        assert.equal(/** @type {{ code?: string }} */ (error.cause)?.code, "ENOSPC");
        return true;
      },
    );
  });
});

for (const [code, reported] of /** @type {const} */ ([
  ["EACCES", true],
  ["ENOTEMPTY", false],
  ["ENOENT", false],
])) {
  test(`a failed plan write ${reported ? "reports" : "does not report"} a .calavera folder it created that rmdir refuses with ${code}`, async (t) => {
    await inProject(async () => {
      mockFs(t, "writeFile", (original, path, ...rest) =>
        String(path).includes("apply-plan.json.") ? failing("ENOSPC") : original(path, ...rest),
      );
      mockFs(t, "rmdir", () => failing(code));
      await assert.rejects(
        () => writeApplyPlan(plan, plainFormatter),
        (/** @type {Error} */ error) => {
          assert.equal(error instanceof AggregateError, reported);
          if (reported) assert.match(error.message, /folder it created also failed: EACCES/);
          return true;
        },
      );
    });
  });
}

test("a failed plan write names every cleanup failure, separated by spaces", async (t) => {
  await inProject(async () => {
    mockFs(t, "writeFile", (original, path, ...rest) =>
      String(path).includes("apply-plan.json.")
        ? original(path, ...rest).then(() => failing("ENOSPC"))
        : original(path, ...rest),
    );
    mockFs(t, "rm", (original, path, options) =>
      String(path).includes("apply-plan.json.") ? failing("EPERM") : original(path, options),
    );
    mockFs(t, "rmdir", () => failing("EACCES"));
    await assert.rejects(
      () => writeApplyPlan(plan, plainFormatter),
      /also failed: EPERM: refused EACCES: refused$/,
    );
  });
});

test("a .calavera folder that cannot be created stops the plan write", async (t) => {
  await inProject(async () => {
    const make = fsPromises.mkdir;
    t.mock.method(fsPromises, "mkdir", (/** @type {any[]} */ ...args) =>
      String(args[0]) === ".calavera" ? failing("EACCES") : make(...args),
    );
    syncBuiltinESMExports();
    t.after(() => {
      t.mock.restoreAll();
      syncBuiltinESMExports();
    });
    await assert.rejects(() => writeApplyPlan(plan, plainFormatter), /EACCES/);
  });
});

test("a formatter that fails on the plan stops the write before .calavera is created", async () => {
  await inProject(async () => {
    const failingFormatter = async () =>
      /** @type {import("../src/utils/project-formatter.js").ProjectFormatter} */ (
        /** @type {unknown} */ ({
          description: "broken",
          format: async () => {
            throw new Error("formatter broke");
          },
        })
      );
    await assert.rejects(() => writeApplyPlan(plan, failingFormatter), /formatter broke/);
    await assert.rejects(() => lstat(".calavera"), /ENOENT/);
  });
});

test("reading the plan reports what is at its path without following a link, and finds none when .calavera is a file", async () => {
  await inProject(async () => {
    await writeFile(".calavera", "a file where the folder belongs");
    assert.deepEqual(await readPlanOnDisk(), { kind: "missing" });
  });
  await inProject(async () => {
    assert.deepEqual(await readPlanOnDisk(), { kind: "missing" });
    await mkdir(".calavera/tmp", { recursive: true });
    await symlink("elsewhere.json", APPLY_PLAN_PATH);
    assert.deepEqual(await readPlanOnDisk(), { kind: "link", target: "elsewhere.json" });
  });
});

const expected = {
  recipeHash: "sha256-recipe",
  lockHash: null,
  unlockedIds: ["skill-project-goal"],
  dryRunCommand: "dry_run_apply",
  managed: true,
  force: false,
  commands: DEFAULT_OVERWRITE_COMMANDS,
};
const artifact = {
  id: "skill-project-goal",
  version: "0.1.0",
  tag: "latest",
  integrity: "sha512-x",
};

/** @param {unknown} value */
function file(value) {
  return /** @type {const} */ ({
    kind: "file",
    bytes: Buffer.from(typeof value === "string" ? value : JSON.stringify(value)),
  });
}

const managedFile = { kind: "managed-file", path: ".editorconfig", digest: "sha256-x" };
const removal = { kind: "recipe", path: "calavera.config.json", digest: "sha256-x" };

test("apply refuses a plan that is not a plan object, lacks a field, or names an unknown artifact", () => {
  for (const [value, problem] of /** @type {const} */ ([
    ["null", "does not hold a plan object"],
    ["[]", "does not hold a plan object"],
    ['"text"', "does not hold a plan object"],
    [{ ...plan, schemaVersion: "4" }, 'has schemaVersion "4"'],
    // ADR-0029, Decision 6: a plan an earlier release wrote has no package copy hashes.
    [{ ...plan, schemaVersion: 1 }, "has schemaVersion 1"],
    // ADR-0031, Decision 5: version 2 has no `force` and no overwrites.
    [{ ...plan, schemaVersion: 2 }, "has schemaVersion 2"],
    // ADR-0035, Decision 6: version 3 has no `managed` and no removals.
    [{ ...plan, schemaVersion: 3 }, "has schemaVersion 3"],
    [{ ...plan, recipeHash: "" }, "does not have the fields a plan holds"],
    [{ ...plan, recipeHash: 1 }, "does not have the fields a plan holds"],
    [{ ...plan, lockHash: "" }, "does not have the fields a plan holds"],
    [{ ...plan, artifacts: {} }, "does not have the fields a plan holds"],
    [{ ...plan, artifacts: [null] }, "does not have the fields a plan holds"],
    [{ ...plan, artifacts: ["skill-project-goal"] }, "does not have the fields a plan holds"],
    [{ ...plan, artifacts: [{ ...artifact, tag: "" }] }, "does not have the fields a plan holds"],
    [{ ...plan, packageCopies: undefined }, "does not have the fields a plan holds"],
    [{ ...plan, packageCopies: [null] }, "does not have the fields a plan holds"],
    [
      { ...plan, packageCopies: [{ id: "skill-project-goal", version: "0.1.0" }] },
      "does not have the fields a plan holds",
    ],
    // ADR-0031, Decision 5: a boolean `force`, and overwrites only with it, each with its fields.
    ...[
      { force: undefined },
      { force: "true" },
      { overwrites: undefined },
      { force: false, overwrites: [managedFile] },
      ...[
        null,
        "managed-file",
        { ...managedFile, kind: "other" },
        { ...managedFile, path: "" },
        { ...managedFile, digest: "" },
        { ...managedFile, script: "lint" },
        { ...managedFile, kind: "package-script" },
        { ...managedFile, kind: "package-script", script: 1 },
      ].map((item) => ({ force: true, overwrites: [item] })),
      // ADR-0035, Decision 6: a boolean `managed`, and removals only without it, each with its fields.
      { managed: undefined },
      { managed: "false" },
      { removals: undefined },
      { managed: true, removals: [removal] },
      ...[
        null,
        "recipe",
        { ...removal, kind: "other" },
        // The plan itself and the transaction lock change without the person, so no plan lists them.
        { ...removal, kind: "apply-plan" },
        { ...removal, kind: "transaction-lock" },
        { ...removal, path: "" },
        { ...removal, digest: "" },
      ].map((item) => ({ managed: false, removals: [item] })),
    ].map((fields) => [{ ...plan, ...fields }, "does not have the fields a plan holds"]),
    [
      { ...plan, artifacts: [{ ...artifact, id: "not-an-artifact" }] },
      "does not have the fields a plan holds",
    ],
  ]))
    assert.throws(
      () => plannedArtifacts(file(value), expected),
      (/** @type {Error} */ error) => {
        assert.equal(
          error.message,
          `${APPLY_PLAN_PATH} ${problem}${problem.startsWith("has schemaVersion") ? ", and this Calavera reads only schemaVersion 4" : ""}, so apply cannot use it, and Calavera stopped before writing anything. Run dry_run_apply again, which replaces it, and review what it shows, or delete ${APPLY_PLAN_PATH} to apply without it.`,
        );
        return true;
      },
      JSON.stringify(value),
    );
});

test("a plan is a plan with force only when it is a file this release reads and its force is true", () => {
  assert.equal(isForcePlan(file({ ...plan, force: true })), true);
  for (const onDisk of [
    file({ ...plan, force: false }),
    file({ ...plan, force: "true" }),
    file({ ...plan, schemaVersion: 2, force: true }),
    file("null"),
    file("{"),
    /** @type {const} */ ({ kind: "missing" }),
    /** @type {const} */ ({ kind: "other" }),
    /** @type {const} */ ({ kind: "link", target: "plan.json" }),
  ])
    assert.equal(isForcePlan(onDisk), false, JSON.stringify(onDisk));
});

test("a plan is one of a not-managed run only when it is a file this release reads and its managed is false", () => {
  assert.equal(isNotManagedPlan(file({ ...plan, managed: false })), true);
  for (const onDisk of [
    file(plan),
    file({ ...plan, managed: undefined }),
    file({ ...plan, schemaVersion: 3, managed: false }),
    file("null"),
    /** @type {const} */ ({ kind: "missing" }),
  ])
    assert.equal(isNotManagedPlan(onDisk), false, JSON.stringify(onDisk));
});

test("a plan of the other mode stops apply, before --force and the recipe are compared, and the error says what would differ", () => {
  const other = { force: true, recipeHash: "sha256-other" };
  for (const [managed, why] of /** @type {const} */ ([
    [true, /managed this project, and it does not manage it now, so the plan does not show/],
    [false, /did not manage this project, and it manages it now, so apply would keep the files/],
  ]))
    assert.throws(
      () =>
        plannedArtifacts(file({ ...plan, ...other, managed }), { ...expected, managed: !managed }),
      (/** @type {Error} */ error) => {
        assert.match(error.message, why);
        assert.match(error.message, /stopped before writing anything\. Run dry_run_apply again/);
        return true;
      },
    );
});

test("a plan can list every kind that eject removes, except the plan and the transaction lock", () => {
  assert.deepEqual(
    [...REMOVAL_KINDS, "apply-plan", "transaction-lock"].sort(),
    Object.keys(STEP_ORDER).sort(),
  );
});

// Merge-gate review of PR #1456: the parser's error stays the cause, so its position survives.
test("a plan that is not valid JSON keeps the parser's error as the cause", () => {
  assert.throws(
    () => plannedArtifacts(file("{"), expected),
    (/** @type {Error} */ error) => {
      assert.match(error.message, /is not valid JSON, so apply cannot use it/);
      assert.ok(error.cause instanceof SyntaxError, String(error.cause));
      return true;
    },
  );
});

test("apply refuses planned artifacts in another order, or none where the recipe has unlocked ones, and names both lists", () => {
  const two = { ...expected, unlockedIds: ["skill-project-goal", "skill-code-review"] };
  assert.throws(
    () =>
      plannedArtifacts(
        file({ ...plan, artifacts: [{ ...artifact, id: "skill-code-review" }, artifact] }),
        two,
      ),
    /lists the artifacts skill-code-review, skill-project-goal, but the artifacts this recipe selects without a lock entry are skill-project-goal, skill-code-review, so/,
  );
  assert.throws(
    () => plannedArtifacts(file(plan), expected),
    /lists the artifacts none, but .* are skill-project-goal, so/,
  );
  assert.throws(
    () =>
      plannedArtifacts(file({ ...plan, artifacts: [artifact] }), { ...expected, unlockedIds: [] }),
    /lists the artifacts skill-project-goal, but .* are none, so/,
  );
  assert.deepEqual(plannedArtifacts(file({ ...plan, artifacts: [artifact] }), expected), {
    artifacts: [{ ...artifact, package: "@schalkneethling/calavera-skill-project-goal" }],
    packageCopies: [],
    overwrites: [],
    removals: [],
  });
  assert.equal(plannedArtifacts({ kind: "missing" }, expected), undefined);
});

test("deleting the plan removes an unchanged link itself, keeps a changed one, and reports one it cannot remove", async (t) => {
  await inProject(async () => {
    await mkdir(".calavera/tmp", { recursive: true });
    await writeFile("target.json", "target\n");
    await symlink("../../target.json", APPLY_PLAN_PATH);
    const read = await readPlanOnDisk();

    assert.deepEqual(await deleteApplyPlan(read), {
      removedPath: join(process.cwd(), APPLY_PLAN_PATH),
      leftovers: [],
    });
    assert.equal(await readFile("target.json", "utf8"), "target\n");

    // Removing the plan removed the folder it left empty.
    await mkdir(".calavera/tmp", { recursive: true });
    await symlink("../../other.json", APPLY_PLAN_PATH);
    assert.deepEqual(await deleteApplyPlan(read), { leftovers: [] }, "a changed link stays");
    await fsPromises.rm(APPLY_PLAN_PATH);

    await writeFile(APPLY_PLAN_PATH, "{}");
    assert.deepEqual(
      await deleteApplyPlan(read),
      { leftovers: [] },
      "a file where a link was stays",
    );
    assert.deepEqual(await deleteApplyPlan({ kind: "other" }), { leftovers: [] });
    await fsPromises.rm(APPLY_PLAN_PATH);
    await symlink("../../target.json", APPLY_PLAN_PATH);
    assert.deepEqual(
      await deleteApplyPlan({ kind: "file", bytes: Buffer.from("{}") }),
      { leftovers: [] },
      "a link where a file was stays",
    );
    assert.equal((await lstat(APPLY_PLAN_PATH)).isSymbolicLink(), true);
    await fsPromises.rm(APPLY_PLAN_PATH);
    await writeFile(APPLY_PLAN_PATH, "{}");

    const plainRead = await readPlanOnDisk();
    mockFs(t, "rm", (original, path, options) =>
      String(path) === APPLY_PLAN_PATH ? failing("EBUSY") : original(path, options),
    );
    const { removedPath, leftovers } = await deleteApplyPlan(plainRead);
    assert.equal(removedPath, undefined);
    assert.deepEqual(leftovers, [
      {
        path: join(process.cwd(), APPLY_PLAN_PATH),
        reason:
          "Calavera could not remove the plan an earlier dry run wrote (EBUSY). Nothing uses it once apply has run, so remove it yourself.",
      },
    ]);
  });
});

test("the apply summary names the plan a dry run wrote, and the plan an apply removed", async () => {
  await inProject(async () => {
    await startManaged();
    await writeFile("package.json", '{ "name": "fixture", "scripts": {} }\n');
    const registry = stubRegistry(new Map([["skill-project-goal", "0.1.0"]]));
    const options = {
      json: true,
      noInstall: true,
      assumeYes: true,
      applyPlan: true,
      approvalDryRun: "dry_run_apply",
    };
    const recipe = { ...buildRecipe("minimal", [], "npm"), ai: [{ id: "skill-project-goal" }] };
    /** @param {import("../src/index.js").ApplyResult} result */
    const texts = (result) => applySummaryLines(result).map(({ text }) => text);

    const dryRun = await applyRecipeObject(recipe, { ...options, dryRun: true }, registry);
    assert.equal(
      texts(dryRun)[0],
      "Calavera apply dry run complete. Calavera wrote only .calavera/tmp/apply-plan.json, which the next apply uses to install the artifact versions shown, and .calavera/tmp/.gitignore, which keeps that folder out of Git.",
    );

    const applied = await applyRecipeObject(recipe, options, registry);
    assert.ok(
      texts(applied).includes(
        "  Removed .calavera/tmp/apply-plan.json, the plan the dry run wrote.",
      ),
    );

    await applyRecipeObject(recipe, { ...options, dryRun: true }, registry);
    const withoutArtifacts = await applyRecipeObject({ ...recipe, ai: [] }, options, registry);
    assert.ok(
      texts(withoutArtifacts).includes(
        "  Removed .calavera/tmp/apply-plan.json, the plan an earlier dry run wrote.",
      ),
    );
    const plainDryRun = await applyRecipeObject(
      { ...recipe, ai: [] },
      { ...options, dryRun: true },
      registry,
    );
    assert.equal(texts(plainDryRun)[0], "Calavera apply dry run complete. No files were changed.");
  });
});

// #1599 named the plan folder's own .gitignore as "the .gitignore", which reads as the project's, and
// which the release rehearsal reports because Files already lists the project's.
for (const force of [false, true]) {
  test(`a dry run with force: ${force} never names the plan folder's .gitignore as the project's`, async () => {
    await inProject(async () => {
      await writeFile("package.json", '{ "name": "fixture", "scripts": {} }\n');
      const recipe = { ...buildRecipe("minimal", [], "npm"), ai: [{ id: "skill-project-goal" }] };
      const { approvalBoundary, result } = await callMcpTool(
        "dry_run_apply",
        { recipe, force },
        stubRegistry(new Map([["skill-project-goal", "0.1.0"]])),
      );
      const output = applySummaryLines(result)
        .map(({ text }) => text)
        .join("\n");

      assert.deepEqual(listingViolations(output, [".gitignore"]), [], output);
      assert.deepEqual(
        listingViolations(approvalBoundary, [".gitignore"]),
        [".gitignore is printed 0 times"],
        approvalBoundary,
      );
    });
  });
}
