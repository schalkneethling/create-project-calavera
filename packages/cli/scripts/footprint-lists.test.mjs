// The parts of the cleanup of ADR-0035 (#1604) that need no apply: what the person approves, what a dry
// run shows, and what the cleanup does with a list that one real run does not produce.
import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, readdir, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { planEject } from "../src/eject.js";
import {
  AFTER_INSTALL,
  cleanUpFootprint,
  footprintNotes,
  listedRemovals,
  plannedRemovals,
  removeCalaveraFolder,
} from "../src/footprint-cleanup.js";

/** @typedef {import("../src/eject.js").EjectItem} EjectItem */

const STATE = ".calavera/state.json";
const CACHE = ".calavera/cache";
const LOCK = ".calavera/artifact-transaction.lock";

/** @param {(root: string) => Promise<void>} callback */
async function inFolder(callback) {
  await using outer = await mkdtempDisposable(join(tmpdir(), "calavera-footprint-"));
  const root = await realpath(outer.path);
  const originalDirectory = process.cwd();
  process.chdir(root);
  try {
    await mkdir(".calavera");
    await callback(root);
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @param {Partial<EjectItem> & Pick<EjectItem, "kind" | "path">} item @returns {EjectItem} */
const item = (values) => ({ action: "delete", edits: "unedited", seen: "sha256-seen", ...values });

const ITEMS = [
  item({ kind: "recipe", path: "calavera.config.json" }),
  item({ kind: "transient", path: ".calavera/tmp", reason: "It holds mine.txt." }),
  item({ kind: "transient", path: ".calavera/.staging/old" }),
  item({ kind: "apply-plan", path: ".calavera/tmp/apply-plan.json" }),
  item({ kind: "empty-folder", path: ".calavera" }),
  item({ kind: "empty-folder", path: ".agents/calavera" }),
  item({ kind: "cache", path: CACHE, unreadable: "Calavera cannot read it." }),
];

test("the person approves every item but the ones that change by themselves or cannot be read", () => {
  assert.deepEqual(
    plannedRemovals(ITEMS).map(({ path }) => path),
    ["calavera.config.json", ".calavera/.staging/old", ".agents/calavera"],
  );
});

test("the dry run shows a digest for what is approved, and says what stays", () => {
  const listed = listedRemovals(ITEMS);
  assert.deepEqual(
    listed.map(({ path, outcome, digest }) => [path, outcome, digest !== undefined]),
    [
      ["calavera.config.json", "planned", true],
      [".calavera/tmp", "planned", false],
      [".calavera/.staging/old", "planned", true],
      [".calavera", "planned", false],
      [".agents/calavera", "planned", true],
      [CACHE, "kept", false],
    ],
  );
  assert.equal(listed.at(-1)?.reason, "Calavera cannot read it.");
  assert.equal("digest" in /** @type {object} */ (listed[1]), false);
  assert.deepEqual(
    listedRemovals([item({ kind: "transient", path: ".calavera/tmp" })]),
    [],
    "a folder with only Calavera's own files is not named",
  );
});

test("the notes name what stays and what cannot be parsed, but no record, which is in the removals", () => {
  const record = { path: STATE, reason: "It is a folder." };
  const filter = { path: ".coderabbit.yaml", reason: "The filter stays." };
  assert.deepEqual(
    footprintNotes({
      reported: [record, filter],
      keptRecords: [STATE],
      problems: [{ path: ".mcp.json", reason: "It is cut off", remedy: "Repair it" }],
      kept: [".calavera/mine.txt"],
    }),
    [
      filter,
      { path: ".mcp.json", reason: "It is cut off. Repair it, then run eject." },
      {
        path: ".calavera/mine.txt",
        reason: "Calavera does not name it, so apply keeps it and the folder that holds it.",
      },
    ],
  );
});

/** @param {string} root @param {{ approved?: any[], cache?: boolean, list?: () => Promise<any> }} [input] */
const cleanUp = (root, { approved = [], cache = false, list } = {}) =>
  cleanUpFootprint(root, {
    approved,
    writes: { texts: new Map(), packages: new Map(), cache },
    dryRunCommand: "the dry run",
    list:
      list ??
      (async () => {
        const [plan] = await planEject([root], {
          words: AFTER_INSTALL,
          sources: {
            mcpLaunchCommands: [],
            guidanceTexts: () => assert.fail("no file here has guidance"),
            loadFormatter: () => assert.fail("no file here is formatted"),
          },
        });
        return plan;
      }),
  });

for (const [cache, expected] of /** @type {const} */ ([
  [true, "removed"],
  [false, "kept"],
])) {
  test(`a cache that appeared is ${expected} when the run ${cache ? "wrote" : "did not write"} one`, async () => {
    await inFolder(async (root) => {
      await writeFile(STATE, '{ "managed": false }\n');
      await mkdir(CACHE);
      await writeFile(join(CACHE, "index"), "text\n");
      const { removals } = await cleanUp(root, { cache });
      const found = removals.find(({ path }) => path === CACHE);
      assert.equal(found?.outcome, expected);
      if (!cache) assert.match(found?.reason ?? "", /appeared while apply was working/);
      assert.equal((await readdir(".calavera")).includes("cache"), !cache);
    });
  });
}

test("when Calavera cannot tell the mode anymore, everything stays and the cause is named", async () => {
  await inFolder(async (root) => {
    await writeFile(STATE, "{ cut off");
    const approved = [
      { kind: "state", path: STATE, digest: "one" },
      { kind: "recipe", path: "calavera.config.json", digest: "two" },
    ];
    const { removals, notes } = await cleanUp(root, {
      approved,
      list: () => assert.fail("no list without a mode"),
    });
    assert.deepEqual(
      removals.map(({ kind, path, outcome }) => [kind, path, outcome]),
      [
        ["recipe", "calavera.config.json", "kept"],
        ["state", STATE, "kept"],
      ],
    );
    assert.deepEqual(notes, []);
    assert.match(
      removals[0]?.reason ?? "",
      /^Calavera cannot tell anymore whether it manages .+ \(.+\), so apply removed nothing and kept its records\. Run the dry run to see/s,
    );
    assert.equal(removals[1]?.reason, removals[0]?.reason);
    assert.equal(await readFile(STATE, "utf8"), "{ cut off");
  });
});

test(".calavera/ goes when it is empty, and stays without a word while another command uses it", async () => {
  await inFolder(async () => {
    assert.equal(await removeCalaveraFolder(), undefined);
    assert.equal(await removeCalaveraFolder(), undefined, "it is gone already");
    for (const contents of ['{ "pid": 1 }\n', "{ cut off"]) {
      await mkdir(".calavera", { recursive: true });
      await writeFile(LOCK, contents);
      assert.equal(await removeCalaveraFolder(), undefined);
      assert.equal(await readFile(LOCK, "utf8"), contents);
    }
    await writeFile(LOCK, JSON.stringify({ pid: process.pid }));
    const own = await removeCalaveraFolder();
    assert.deepEqual([own?.kind, own?.path, own?.outcome], ["transaction-lock", LOCK, "failed"]);
    assert.match(own?.reason ?? "", /Delete \.calavera yourself\./);
    await writeFile(".calavera/mine.txt", "mine\n");
    assert.equal(await removeCalaveraFolder(), undefined);
  });
});
