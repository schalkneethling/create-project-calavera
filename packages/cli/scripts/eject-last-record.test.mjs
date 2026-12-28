// @ts-check
// Issue #1601, ADR-0032: `eject` deletes its last record, the state, else the lock, else the
// recipe, only when every other removal succeeded, whatever the item. A run that stops partway
// therefore always leaves a record, and a second `eject` finishes. For each kind of item, a test
// here makes its removal fail. scenarios/1601-eject-last-record.feature describes the behavior.
import assert from "node:assert/strict";
import fsPromises, {
  lstat,
  mkdir,
  mkdtempDisposable,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";

import { artifactForId } from "@schalkneethling/calavera-artifact-core";
import { hashArtifactPayload } from "@schalkneethling/calavera-artifact-core/registry";

import { hashAiInstall } from "../src/ai/artifacts.js";
import { APPLY_PLAN_PATH } from "../src/apply-plan.js";
import { STEP_ORDER } from "../src/eject.js";
import { executeEject, planEject, onlyFolder } from "./eject-one-folder.mjs";
import { ejectSummaryLines } from "../src/eject-summary.js";
import { agentBootstrapTexts, ejectProject, parseArgs } from "../src/index.js";
import { deriveProjectPhase } from "../src/project-phase.js";
import { snapshotDirectory } from "./project-snapshot.mjs";

const RECIPE = "calavera.config.json";
const STATE = ".calavera/state.json";
const LOCK = ".calavera/artifacts.lock.json";
const SKILL = ".agents/skills/calavera";
// Where a release before #1599 wrote the apply plan.
const EARLIER_PLAN = ".calavera/apply-plan.json";
const PACKAGE_ID = "skill-project-goal";
const HOOK = ".vite-hooks/pre-commit";
const LOCK_LEFTOVER =
  ".calavera/artifact-transaction.lock.4242.00000000-0000-4000-8000-000000000000.tmp";
const STATE_LEFTOVER = ".calavera/state.json.4242.00000000-0000-4000-8000-000000000000.tmp";
const EMPTY_FOLDER = ".calavera/packages/skill-empty";
const PACKAGE_ROOT = `.calavera/packages/${PACKAGE_ID}/0.1.0`;
const CACHE_BLOCK =
  "# calavera:artifact-cache:start\n.calavera/cache/\n# calavera:artifact-cache:end\n";
const OTHER_SERVER = { command: "node", args: ["server.js"] };

const guidance = await agentBootstrapTexts(async () => ({
  description: "no formatter",
  format: async (/** @type {string} */ _path, /** @type {string} */ text) => text,
}));
const CODE_RABBIT = await readFile(
  new URL("../fixtures/coderabbit/created-2.5.0.yaml", import.meta.url),
  "utf8",
);

/** @param {string} path */
const exists = (path) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/** @param {string} path @param {string} text */
async function write(path, text) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

/** @param {unknown} value */
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

/** @param {() => Promise<void>} callback */
async function inProject(callback) {
  await using holder = await mkdtempDisposable(join(tmpdir(), "calavera-eject-last-record-"));
  const originalDirectory = process.cwd();
  process.chdir(await realpath(holder.path));
  try {
    await writeFile("package.json", "{}\n");
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

/**
 * Writes one item of every kind `eject` removes, with the records in `records`. `AGENTS.md` holds
 * either the whole-file guidance or the marked section, because one file cannot hold both.
 *
 * @param {{ records: string[], section?: boolean }} options
 */
async function writeFootprint({ records, section = false }) {
  const payload = /** @type {{ payload: string }} */ (artifactForId(PACKAGE_ID)).payload;
  await write(`${PACKAGE_ROOT}/${payload}/SKILL.md`, "# Project goal\n");
  await write(`${SKILL}/SKILL.md`, "# Calavera\n");
  await write(".calavera/cache/npm/index", "cache\n");
  await write(".calavera/.transactions/old/file", "x\n");
  await write(APPLY_PLAN_PATH, "{}\n");
  await write(".calavera/tmp/.gitignore", "*\n");
  await write(EARLIER_PLAN, "{}\n");
  await write(".gitignore", `node_modules/\n${CACHE_BLOCK}`);
  await write("AGENTS.md", section ? `# Mine\n\n${guidance.section}` : guidance.file);
  await write("CALAVERA.md", guidance.file);
  await write("AGENTS.calavera.md", guidance.file);
  await write(".agents/calavera/mcp.md", guidance.mcp[0] ?? "");
  await write(
    ".mcp.json",
    json({ mcpServers: { other: OTHER_SERVER, calavera: guidance.mcpLaunchCommands[0] } }),
  );
  await write(".coderabbit.yaml", CODE_RABBIT);
  await write(HOOK, "vp check\n# calavera:guard:start\nnode guard.mjs\n# calavera:guard:end\n");
  await write(LOCK_LEFTOVER, "");
  await write(STATE_LEFTOVER, "{");
  await mkdir(EMPTY_FOLDER, { recursive: true });
  if (records.includes(RECIPE)) await write(RECIPE, '{ "profile": "minimal" }\n');
  if (records.includes(LOCK)) {
    await write(
      LOCK,
      json({
        schemaVersion: 1,
        artifacts: [
          {
            id: PACKAGE_ID,
            version: "0.1.0",
            payloadHash: await hashArtifactPayload(`${PACKAGE_ROOT}/${payload}`),
          },
        ],
      }),
    );
  }
  if (records.includes(STATE)) {
    await write(
      STATE,
      json({
        version: 1,
        integrations: [],
        files: [],
        managedFiles: [],
        aiArtifacts: [
          {
            type: "skill",
            name: "calavera",
            source: "skills/calavera",
            path: SKILL,
            hash: await hashAiInstall("skill", SKILL),
          },
        ],
        aiWiring: [],
        gitignoreBlocks: [{ integration: "artifact-cache", lines: [".calavera/cache/"] }],
      }),
    );
  }
}

/** @param {{ beforeApproval?: () => Promise<void> }} [options] */
const ejectApproved = ({ beforeApproval } = {}) =>
  ejectProject(parseArgs(["eject"]), {
    interactive: true,
    show: () => {},
    confirm: async () => {
      await beforeApproval?.();
      return true;
    },
  });

/** @param {string[]} [args] */
const eject = (args = []) => ejectProject(parseArgs(["eject", ...args]), { interactive: false });

const phase = async () => (await deriveProjectPhase({ config: RECIPE })).phase;

/**
 * Runs `callback` while every delete, move, or write of `path` fails. Only that path fails, so the
 * test knows which removal stopped, and it needs no file permissions, which root ignores.
 *
 * @template T
 * @param {import("node:test").TestContext} t
 * @param {string} path
 * @param {() => Promise<T>} callback
 */
async function whileRefusing(t, path, callback) {
  const refused = resolve(path);
  const mocks = /** @type {const} */ (["rm", "unlink", "rmdir", "rename", "writeFile"]).map(
    (name) => {
      const original = /** @type {Function} */ (fsPromises[name]);
      return t.mock.method(fsPromises, name, (/** @type {any[]} */ ...args) =>
        resolve(String(args[0])) === refused
          ? Promise.reject(Object.assign(new Error(`EACCES: refused, ${name}`), { code: "EACCES" }))
          : original(...args),
      );
    },
  );
  syncBuiltinESMExports();
  try {
    return await callback();
  } finally {
    for (const mocked of mocks) mocked.mock.restore();
    syncBuiltinESMExports();
  }
}

/**
 * Runs `callback` while the final removal of `.calavera/tmp/` fails, which `eject` does with `rmdir`
 * after it staged a package folder there.
 *
 * @template T
 * @param {import("node:test").TestContext} t
 * @param {() => Promise<T>} callback
 */
async function whileKeepingTemporaryFolder(t, callback) {
  const original = fsPromises.rmdir;
  const mocked = t.mock.method(fsPromises, "rmdir", (/** @type {any[]} */ ...args) =>
    resolve(args[0]) === resolve(".calavera/tmp")
      ? Promise.reject(Object.assign(new Error("EPERM: refused, rmdir"), { code: "EPERM" }))
      : original(args[0]),
  );
  syncBuiltinESMExports();
  try {
    return await callback();
  } finally {
    mocked.mock.restore();
    syncBuiltinESMExports();
  }
}

/** Runs `eject` again with nothing refused, and checks that it removes the whole footprint. */
async function assertSecondRunFinishes() {
  const second = await ejectApproved();
  assert.equal(second.status, "ejected", second.message);
  assert.equal(await exists(".calavera"), false);
  assert.equal(await exists(RECIPE), false);
  assert.equal((await eject(["--dry-run"])).status, "nothing-to-do");
  assert.equal(await readFile(".gitignore", "utf8"), "node_modules/\n");
  assert.equal(await readFile(HOOK, "utf8"), "vp check\nnode guard.mjs\n");
  assert.equal(await phase(), "unmanaged");
}

/**
 * A case for each kind of item, keyed by the kind. A second path of the same kind names its `kind`.
 *
 * @type {Record<string, { path: string, kind?: string, section?: boolean, dependent?: string[] }>}
 */
const KINDS = {
  cache: { path: ".calavera/cache", dependent: [".gitignore"] },
  transient: { path: ".calavera/.transactions" },
  "temporary folder": { path: ".calavera/tmp", kind: "transient" },
  "apply-plan": { path: APPLY_PLAN_PATH },
  "earlier apply-plan": { path: EARLIER_PLAN, kind: "apply-plan" },
  "base-skill": { path: SKILL },
  gitignore: { path: ".gitignore" },
  "hook-script": { path: HOOK },
  "transaction-lock": { path: LOCK_LEFTOVER },
  "state-leftover": { path: STATE_LEFTOVER },
  "empty-folder": { path: EMPTY_FOLDER },
  "package-folder": { path: PACKAGE_ROOT, dependent: [LOCK] },
  "guidance-file": { path: "AGENTS.md" },
  "guidance-section": { path: "AGENTS.md", section: true },
  "calavera-guidance": { path: "CALAVERA.md" },
  "fallback-guidance": { path: "AGENTS.calavera.md" },
  "mcp-notes": { path: ".agents/calavera/mcp.md" },
  "mcp-entry": { path: ".mcp.json" },
  "coderabbit-config": { path: ".coderabbit.yaml" },
};

/** The records a project can hold, with the last record `eject` deletes first in each list. */
const RECORDS = [[STATE, LOCK, RECIPE], [LOCK, RECIPE], [RECIPE]];

test("the cases cover every kind of item eject removes", async () => {
  /** @type {Set<string>} */
  const kinds = new Set();
  for (const section of [false, true]) {
    await inProject(async () => {
      await writeFootprint({ records: [STATE, LOCK, RECIPE], section });
      for (const { kind } of onlyFolder(await eject(["--dry-run"])).items) kinds.add(kind);
    });
  }
  // STEP_ORDER names every kind the type allows, so a new kind fails here until it has a case. A
  // linked .calavera takes the place of everything in it, so it has a test of its own.
  const all = Object.keys(STEP_ORDER)
    .filter((kind) => kind !== "calavera-link")
    .sort();
  assert.deepEqual([...kinds].sort(), all);
  const cases = Object.entries(KINDS).map(([name, { kind = name }]) => kind);
  assert.deepEqual([...new Set([...cases, "lock", "recipe", "state"])].sort(), all);
});

// ADR-0034: only the state records that Calavera created AGENTS.md, so it has to outlive the
// removal that uses the record.
for (const { name, refused } of [
  { name: "AGENTS.md", refused: "AGENTS.md" },
  { name: "another item", refused: "CALAVERA.md" },
]) {
  test(`when removing ${name} fails, a second eject still leaves no empty AGENTS.md`, async (t) => {
    await inProject(async () => {
      await writeFootprint({ records: [STATE] });
      await write("AGENTS.md", guidance.section);
      const state = JSON.parse(await readFile(STATE, "utf8"));
      await write(STATE, json({ ...state, createdAgentsFile: true }));

      const first = await whileRefusing(t, refused, () => ejectApproved());

      assert.equal(first.status, "failed");
      assert.equal(await exists(STATE), true);
      assert.equal(await exists("AGENTS.md"), refused === "AGENTS.md");
      assert.equal((await ejectApproved()).status, "ejected");
      assert.equal(await exists("AGENTS.md"), false);
    });
  });
}

for (const records of RECORDS) {
  const [last = ""] = records;
  for (const [name, { path, kind = name, section, dependent = [] }] of Object.entries(KINDS)) {
    test(`when removing the ${name} fails, ${last} stays as the last record, and a second eject finishes`, async (t) => {
      await inProject(async () => {
        await writeFootprint({ records, section });
        const result = await whileRefusing(t, path, () => ejectApproved());
        assert.equal(result.status, "failed");
        /** @param {string} outcome */
        const pathsWith = (outcome) =>
          onlyFolder(result)
            .items.filter((item) => item.outcome === outcome)
            .map((item) => item.path);
        assert.deepEqual(pathsWith("failed"), [path]);
        assert.equal(
          onlyFolder(result).items.find((item) => item.outcome === "failed")?.kind,
          kind,
        );
        assert.deepEqual(
          pathsWith("skipped").sort(),
          [
            ...new Set([
              last,
              ...dependent.filter((item) => item !== LOCK || records.includes(LOCK)),
            ]),
          ].sort(),
        );
        assert.equal(await exists(last), true, `${last} stays`);
        // Only the lock depends on a package folder; any other record stays as the last record.
        assert.match(
          onlyFolder(result).items.find((item) => item.path === last)?.error ?? "",
          last === LOCK && kind === "package-folder"
            ? /because removing the package-folder item it depends on failed/
            : /because another item could not be removed/,
        );
        // The failed removal stops nothing else, so every record but the kept ones is gone.
        for (const record of records) {
          assert.equal(await exists(record), pathsWith("skipped").includes(record), record);
        }
        await assertSecondRunFinishes();
      });
    });
  }
}

// Staging a package folder creates `.calavera/tmp/` again after its item was removed, so its final
// removal comes late. It still goes before the last record.
for (const records of RECORDS) {
  for (const listed of [true, false]) {
    const [last = ""] = records;
    test(`when the final removal of a .calavera/tmp the list ${listed ? "shows" : "does not show"} fails, ${last} stays, and a second eject finishes`, async (t) => {
      await inProject(async () => {
        await writeFootprint({ records });
        if (!listed) await rm(".calavera/tmp", { recursive: true });
        const result = await whileKeepingTemporaryFolder(t, () => ejectApproved());
        assert.equal(result.status, "failed");
        const kept = onlyFolder(result).items.filter(({ outcome }) => outcome !== "removed");
        assert.deepEqual(
          kept.map(({ path, outcome }) => `${path} ${outcome}`).sort(),
          [".calavera/tmp failed", `${last} skipped`].sort(),
        );
        const removed = onlyFolder(result).items.length - kept.length;
        assert.match(
          result.message,
          new RegExp(`^Removed ${removed} items\\. 2 items could not be removed`),
        );
        const { error, ...folder } =
          onlyFolder(result).items.find((i) => i.path === ".calavera/tmp") ?? {};
        assert.match(error ?? "", /EPERM/);
        assert.deepEqual(folder, {
          kind: "transient",
          path: ".calavera/tmp",
          action: "delete",
          edits: "not-checked",
          outcome: "failed",
        });
        assert.equal(await exists(last), true);
        await assertSecondRunFinishes();
      });
    });
  }
}

test("a .calavera/tmp whose two removals both fail is one failure", async (t) => {
  await inProject(async () => {
    await writeFootprint({ records: [STATE, LOCK, RECIPE] });
    const plan = await planEject({
      guidance,
      loadFormatter: async () => ({
        description: "no formatter",
        format: async (/** @type {string} */ _path, /** @type {string} */ text) => text,
      }),
      dryRun: false,
    });
    const outcome = await whileRefusing(t, ".calavera/tmp", () =>
      whileKeepingTemporaryFolder(t, () => executeEject(plan.items)),
    );
    assert.deepEqual(
      outcome.failed.map(({ item }) => item.path),
      [".calavera/tmp"],
    );
    assert.equal(await exists(STATE), true);
  });
});

for (const { records, path, last } of [
  { records: [STATE, LOCK, RECIPE], path: LOCK, last: STATE },
  { records: [STATE, LOCK, RECIPE], path: RECIPE, last: STATE },
  { records: [LOCK, RECIPE], path: RECIPE, last: LOCK },
  // The last record's own removal fails, so it stays without any other item failing.
  { records: [STATE, LOCK, RECIPE], path: STATE, last: STATE },
  { records: [LOCK, RECIPE], path: LOCK, last: LOCK },
  { records: [RECIPE], path: RECIPE, last: RECIPE },
]) {
  test(`with ${records.join(", ")}, when removing ${path} fails, ${last} stays, and a second eject finishes`, async (t) => {
    await inProject(async () => {
      await writeFootprint({ records });
      const result = await whileRefusing(t, path, () => ejectApproved());
      assert.equal(result.status, "failed");
      assert.equal(await exists(path), true);
      assert.equal(await exists(last), true);
      const kept = onlyFolder(result).items.filter(({ outcome }) => outcome !== "removed");
      assert.deepEqual(kept.map((item) => item.path).sort(), [...new Set([path, last])].sort());
      await assertSecondRunFinishes();
    });
  });
}

test("the last record says why it stays, and the summary prints it", async (t) => {
  await inProject(async () => {
    await writeFootprint({ records: [STATE, LOCK, RECIPE] });
    const result = await whileRefusing(t, "AGENTS.md", () => ejectApproved());
    const reason =
      "Kept as the record of what is left, because another item could not be removed. Run eject again once that is fixed.";
    assert.equal(onlyFolder(result).items.find(({ kind }) => kind === "state")?.error, reason);
    assert.match(
      result.message,
      /\. 2 items could not be removed; each one says why below\. Fix the cause, then run eject again\.$/,
    );
    const text = ejectSummaryLines(result)
      .map((line) => line.text)
      .join("\n");
    assert.ok(text.includes(`Skipped:\n  ${STATE}: ${reason}`), text);
  });
});

test("the last record stays in a --yes run too", async (t) => {
  for (const records of [
    [STATE, LOCK],
    [STATE, LOCK, RECIPE],
  ]) {
    await inProject(async () => {
      await writeFootprint({ records });
      await rm(".calavera/packages", { recursive: true });
      const result = await whileRefusing(t, ".agents/calavera/mcp.md", () => eject(["--yes"]));
      assert.equal(result.status, "failed");
      assert.equal(await exists(STATE), true);
      await assertSecondRunFinishes();
    });
  }
});

test("a state the person deletes during the approval is not the last record, so the lock stays", async (t) => {
  await inProject(async () => {
    await writeFootprint({ records: [STATE, LOCK, RECIPE] });
    const result = await whileRefusing(t, "AGENTS.calavera.md", () =>
      ejectApproved({
        beforeApproval: () => fsPromises.unlink(STATE),
      }),
    );
    assert.equal(result.status, "failed");
    assert.equal(await exists(LOCK), true);
    await assertSecondRunFinishes();
  });
});

test("a .gitignore that leads out of the project does not change which record stays", async (t) => {
  await using outside = await mkdtempDisposable(join(tmpdir(), "calavera-eject-outside-"));
  await inProject(async () => {
    await writeFootprint({ records: [STATE, LOCK, RECIPE] });
    const target = join(outside.path, "gitignore");
    await writeFile(target, "node_modules/\n");
    await rm(".gitignore");
    await symlink(target, ".gitignore");
    const result = await whileRefusing(t, "AGENTS.md", () => ejectApproved());
    assert.equal(result.status, "failed");
    assert.deepEqual(onlyFolder(result).reported, []);
    assert.equal(await exists(STATE), true);
    await assertSecondRunFinishes();
  });
});

test("a block an earlier eject left does not change which record stays, and stays itself", async (t) => {
  // The project was ejected by an earlier release, set up again, and is ejected before an apply.
  const earlier =
    "# calavera:ejected:start\n# create-project-calavera eject removed Calavera's records from this project.\n# calavera:ejected:end\n";
  await inProject(async () => {
    await writeFootprint({ records: [STATE, LOCK, RECIPE] });
    await writeFile(".gitignore", `${earlier}${CACHE_BLOCK}`);
    const result = await whileRefusing(t, "AGENTS.md", () => ejectApproved());
    assert.equal(result.status, "failed");
    assert.equal(await exists(STATE), true);
    assert.equal((await ejectApproved()).status, "ejected");
    assert.equal(await exists(".calavera"), false);
    assert.equal(await readFile(".gitignore", "utf8"), earlier);
  });
});

test("a finished eject adds nothing to .gitignore, and a second run changes nothing", async () => {
  await inProject(async () => {
    await writeFootprint({ records: [STATE, LOCK, RECIPE] });
    const result = await ejectApproved();
    assert.equal(result.status, "ejected");
    assert.equal("ejectedBlock" in result, false);
    assert.equal(await readFile(".gitignore", "utf8"), "node_modules/\n");
    assert.equal(await phase(), "unmanaged");
    const before = await snapshotDirectory();
    assert.equal((await eject(["--yes"])).status, "nothing-to-do");
    assert.deepEqual(await snapshotDirectory(), before);
  });
  await inProject(async () => {
    await writeFootprint({ records: [RECIPE] });
    await rm(".gitignore");
    assert.equal((await ejectApproved()).status, "ejected");
    assert.equal(await exists(".gitignore"), false, "eject creates no .gitignore");
  });
});
