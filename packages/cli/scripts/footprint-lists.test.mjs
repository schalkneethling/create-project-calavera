// The parts of the cleanup of ADR-0035 (#1604) that need no apply: what the person approves, what a dry
// run shows, and what the cleanup does with a list that one real run does not produce.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  lstat,
  mkdir,
  mkdtempDisposable,
  readdir,
  readFile,
  realpath,
  rename,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";

import { planEject } from "../src/eject.js";
import {
  AFTER_INSTALL,
  cleanUpFootprint,
  footprintNotes,
  isUnfinished,
  listedRemovals,
  plannedRemovals,
  recordWrite,
  removeCalaveraFolder,
} from "../src/footprint-cleanup.js";
import { packageCopyHash } from "../src/package-copies.js";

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
  const [hook] = listedRemovals([
    item({ kind: "hook-script", path: ".vite-hooks/pre-push", contents: "TOKEN=secret\n" }),
  ]);
  assert.equal("contents" in /** @type {object} */ (hook), false, "the text can hold a token");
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

/** @param {string} root */
async function realPlan(root) {
  const [plan] = await planEject([root], {
    words: AFTER_INSTALL,
    sources: {
      mcpLaunchCommands: [],
      guidanceTexts: () => assert.fail("no file here has guidance"),
      loadFormatter: () => assert.fail("no file here is formatted"),
    },
  });
  return plan;
}

/** @param {string} root @param {{ approved?: any[], cache?: boolean, packages?: Map<string, string>, list?: () => Promise<any> }} [input] */
const cleanUp = (root, { approved = [], cache = false, packages = new Map(), list } = {}) =>
  cleanUpFootprint(root, {
    approved,
    writes: { texts: new Map(), packages, cache },
    dryRunCommand: "the dry run",
    list: list ?? (() => realPlan(root)),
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

test("one item that stayed is enough for an unfinished cleanup", () => {
  assert.equal(isUnfinished([{ outcome: "removed" }, { outcome: "kept" }]), true);
  assert.equal(isUnfinished([{ outcome: "failed" }]), true);
  assert.equal(isUnfinished([{ outcome: "removed" }]), false);
  assert.equal(isUnfinished([]), false);
});

test("a write counts as over unseen text until the run writes the file without that text", () => {
  const path = ".coderabbit.yaml";
  /** @param {string} text */
  const seen = (text) =>
    JSON.stringify([["file"], createHash("sha256").update(text).digest("hex")]);
  const listed = [
    item({ kind: "recipe", path: "calavera.config.json", seen: seen("mine") }),
    item({ kind: "coderabbit-config", path, seen: seen("approved") }),
  ];
  /** @param {{ text: string, original?: string }[]} writes @param {EjectItem[]} [items] */
  const afterWrites = (writes, items = listed) => {
    const texts = new Map();
    for (const write of writes) recordWrite(texts, items, { path, ...write });
    return texts.get(path);
  };
  const second = { text: "two", original: "one" };
  assert.deepEqual(afterWrites([{ text: "one" }, second]), {
    text: "two",
    original: undefined,
    overUnseenText: false,
  });
  assert.deepEqual(afterWrites([{ text: "one", original: "approved" }, second]), {
    text: "two",
    original: "approved",
    overUnseenText: false,
  });
  assert.equal(afterWrites([{ text: "one", original: "mine" }, second]).overUnseenText, true);
  assert.equal(afterWrites([{ text: "one" }, { ...second, original: "x" }]).overUnseenText, true);
  assert.equal(
    afterWrites([{ text: "one", original: "mine" }, { text: "two" }]).overUnseenText,
    false,
  );
  const unreadable = [{ ...listed[1], unreadable: "Calavera cannot read it." }];
  assert.equal(
    afterWrites([{ text: "one", original: "approved" }], /** @type {EjectItem[]} */ (unreadable))
      .overUnseenText,
    true,
  );
});

test("a record that the list keeps is kept with its own reason, and a file that cannot be read too", async () => {
  await inFolder(async (root) => {
    await writeFile(STATE, '{ "managed": false }\n');
    await writeFile("calavera.config.json", "{}\n");
    const records = [".calavera/artifacts.lock.json", "calavera.config.json", STATE];
    const { removals } = await cleanUp(root, {
      list: async () => ({
        root,
        items: [item({ kind: "cache", path: CACHE, unreadable: "Calavera cannot read it." })],
        reported: [
          { path: "AGENTS.md", reason: "Another reason." },
          ...records.slice(0, 2).map((path) => ({ path, reason: `Kept: ${path}` })),
        ],
        keptRecords: records,
        kept: [],
        problems: [],
      }),
    });
    assert.deepEqual(
      removals.map(({ kind, path, outcome, reason }) => [kind, path, outcome, reason]),
      [
        ["lock", records[0], "kept", `Kept: ${records[0]}`],
        ["recipe", records[1], "kept", `Kept: ${records[1]}`],
        ["state", STATE, "kept", "It changed while apply was working, so apply kept it."],
        ["cache", CACHE, "kept", "Calavera cannot read it."],
      ],
    );
  });
});

test("a file that a command writes to .calavera/tmp/ during the cleanup does not keep it", async () => {
  await inFolder(async (root) => {
    await writeFile(STATE, '{ "managed": false }\n');
    await mkdir(".calavera/tmp");
    await writeFile(".calavera/tmp/one", "one\n");
    const { removals } = await cleanUp(root, {
      list: async () => {
        const plan = await realPlan(root);
        await writeFile(".calavera/tmp/two", "two\n");
        return { ...plan, items: plan?.items.filter(({ kind }) => kind !== "state") };
      },
    });
    assert.deepEqual(
      removals.map(({ path, outcome }) => [path, outcome]),
      [[".calavera/tmp", "removed"]],
    );
  });
});

test("a link that took the place of what the run wrote is kept, with what it leads to", async () => {
  await inFolder(async (root) => {
    const folder = ".calavera/packages/skill-x/1.0.0";
    await writeFile(STATE, '{ "managed": false }\n');
    await mkdir(folder, { recursive: true });
    await writeFile(join(folder, "package.json"), "{}\n");
    const hash = await packageCopyHash(resolve(folder));
    await mkdir("mine");
    await rename(folder, "mine/package");
    await mkdir("mine/cache");
    // The type is for Windows, where a junction needs no permission.
    await symlink(resolve("mine/package"), folder, "junction");
    await symlink(resolve("mine/cache"), CACHE, "junction");
    const { removals } = await cleanUp(root, { cache: true, packages: new Map([[folder, hash]]) });
    const kept = removals.filter(({ outcome }) => outcome === "kept").map(({ path }) => path);
    assert.deepEqual(kept.sort(), [CACHE, folder, STATE].sort());
    for (const path of [CACHE, folder]) assert.ok((await lstat(path)).isSymbolicLink(), path);
  });
});

test("a folder that took the place of an approved link at .calavera keeps its state", async () => {
  await inFolder(async (root) => {
    await writeFile(STATE, '{ "managed": false }\n');
    const state = plannedRemovals((await realPlan(root))?.items ?? []);
    const approved = [{ kind: "calavera-link", path: ".calavera", digest: "one" }, ...state];
    const { removals } = await cleanUp(root, { approved });
    assert.deepEqual(removals.map(({ path, outcome }) => [path, outcome]).sort(), [
      [".calavera", "kept"],
      [STATE, "kept"],
    ]);
  });
});
