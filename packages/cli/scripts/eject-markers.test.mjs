// @ts-check
// Issue #1602, ADR-0033, Decision 6: which lines `eject` removes from `.gitignore` and from the Git
// hook scripts, and which it keeps.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtempDisposable, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { EJECT_WORDS } from "../src/eject.js";
import { hookScriptPaths, planMarkers } from "../src/eject-markers.js";

/**
 * Plans the marker lines of a project that holds `files`.
 *
 * @param {Record<string, string | Buffer>} files
 * @param {{ leadsOut?: boolean, cacheEdit?: string, prepare?: (root: string) => Promise<void> }} [options]
 */
async function plan(files, { leadsOut = false, cacheEdit, prepare } = {}) {
  await using holder = await mkdtempDisposable(join(tmpdir(), "calavera-eject-markers-"));
  const root = await realpath(holder.path);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  await prepare?.(root);
  const parts = await planMarkers(root, {
    leadsOut: async () => leadsOut,
    cacheEdit: () => cacheEdit,
    words: EJECT_WORDS,
  });
  return {
    items: parts.flatMap(({ items = [] }) => items),
    reported: parts.flatMap(({ reported = [] }) => reported),
    away: parts.flatMap(({ away = [] }) => away),
  };
}

const block = (/** @type {string} */ id, /** @type {string} */ lines, eol = "\n") =>
  `# calavera:${id}:start${eol}${lines}${eol}# calavera:${id}:end${eol}`;

test("only the marker lines go, and every other line keeps its bytes", async () => {
  /** @type {[string, string, string][]} */
  const cases = [
    ["Unix line endings", `a\n${block("x", "b")}c\n`, "a\nb\nc\n"],
    ["Windows line endings", `a\r\n${block("x", "b", "\r\n")}c\r\n`, "a\r\nb\r\nc\r\n"],
    ["no line break at the end", `a\n${block("x", "b").trimEnd()}`, "a\nb\n"],
    ["a line after it without a line break", `${block("x", "b")}c`, "b\nc"],
    ["two blocks", `${block("x", "b")}\n${block("y", "d\ne")}`, "b\n\nd\ne\n"],
    ["the artifact-cache block", `a\n${block("artifact-cache", ".calavera/cache/")}c\n`, "a\nc\n"],
    [
      "an ejected block beside it",
      `${block("ejected", "z")}${block("x", "b")}`,
      `${block("ejected", "z")}b\n`,
    ],
  ];
  for (const [name, text, contents] of cases) {
    const { items, reported } = await plan({ ".gitignore": text });
    assert.equal(items.length, 1, name);
    assert.equal(items[0]?.action, "edit", name);
    assert.equal(items[0]?.contents, contents, name);
    assert.deepEqual(reported, [], name);
  }
});

test("one item lists every line that goes from a file", async () => {
  const { items } = await plan({
    ".gitignore": `${block("x", "b")}${block("artifact-cache", ".calavera/cache/")}`,
  });
  assert.deepEqual(items[0]?.removedLines, [
    "# calavera:x:start",
    "# calavera:x:end",
    "# calavera:artifact-cache:start",
    ".calavera/cache/",
    "# calavera:artifact-cache:end",
  ]);
  assert.match(items[0]?.note ?? "", /between the markers of x stay/);

  // In the order of the file, without the carriage returns, whichever block holds the other.
  const nested = `# calavera:x:start\n${block("artifact-cache", "c/")}# calavera:x:end\n`;
  const { items: inOrder } = await plan({ ".gitignore": nested.replaceAll("\n", "\r\n") });
  assert.deepEqual(inOrder[0]?.removedLines, nested.trimEnd().split("\n"));
});

test("an item says what stays and why, and says nothing it does not need", async () => {
  const stay = (/** @type {string} */ ids) =>
    `The lines between the markers of ${ids} stay, because the tooling needs them.`;
  /** @type {[Record<string, string>, string | undefined][]} */
  const cases = [
    [{ ".gitignore": `${block("x", "b")}${block("y", "c")}` }, stay("x, y")],
    [{ ".gitignore": `a\n${block("artifact-cache", "c/")}` }, undefined],
    [
      { ".gitignore": block("x", "") },
      `${stay("x")} Nothing else is in the file, so eject deletes it.`,
    ],
  ];
  for (const [files, note] of cases) {
    // Only a file with an artifact-cache block has a record to compare.
    const hasCache = files[".gitignore"]?.includes("artifact-cache");
    const { items } = await plan(files, hasCache ? {} : { cacheEdit: "Not asked." });
    assert.equal(items[0]?.note, note);
    assert.equal(items[0]?.edits, "unedited");
    assert.equal("reason" in (items[0] ?? {}), false);
    assert.equal("note" in (items[0] ?? {}), note !== undefined);
  }
});

test("the artifact-cache markers in a hook script are marker lines like any other", async () => {
  const { items } = await plan({ ".vite-hooks/pre-commit": block("artifact-cache", "b") });
  assert.equal(items[0]?.kind, "hook-script");
  assert.equal(items[0]?.contents, "b\n");
});

test("a hook script that holds only markers becomes empty", async () => {
  const { items } = await plan({
    ".vite-hooks/pre-commit": "# calavera:x:start\n# calavera:x:end",
  });
  assert.equal(items[0]?.contents, "");
});

test(
  "a .vite-hooks that is a file holds no scripts, and one eject cannot read stops it",
  { skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs POSIX modes" : false },
  async () => {
    assert.deepEqual((await plan({ ".vite-hooks": block("x", "b") })).items, []);
    await using holder = await mkdtempDisposable(join(tmpdir(), "calavera-eject-markers-"));
    const hooks = join(holder.path, ".vite-hooks");
    await mkdir(hooks);
    await chmod(hooks, 0o000);
    try {
      await assert.rejects(hookScriptPaths(holder.path), { code: "EACCES" });
    } finally {
      await chmod(hooks, 0o700);
    }
  },
);

test("a .gitignore that is blank without Calavera's text is deleted, but not a hook script or a link", async () => {
  const cache = block("artifact-cache", ".calavera/cache/");
  const own = await plan({ ".gitignore": `\n${cache}\n` });
  assert.equal(own.items[0]?.action, "delete");
  assert.match(own.items[0]?.note ?? "", /eject deletes it/);
  const linked = await plan(
    { shared: cache },
    { prepare: (root) => symlink("shared", join(root, ".gitignore")) },
  );
  assert.equal(linked.items[0]?.action, "edit");
  const hook = await plan({ ".vite-hooks/pre-commit": "# calavera:x:start\n# calavera:x:end\n" });
  assert.equal(hook.items[0]?.action, "edit");
});

test("an edited artifact-cache block is marked, and still goes", async () => {
  const { items } = await plan(
    { ".gitignore": `a\n${block("artifact-cache", "mine/")}` },
    { cacheEdit: "It was edited." },
  );
  assert.equal(items[0]?.edits, "edited");
  assert.equal(items[0]?.reason, "It was edited.");
  assert.equal(items[0]?.contents, "a\n");
});

test("a broken block keeps every line and is reported with the lines to delete by hand", async () => {
  /** @type {[string, RegExp][]} */
  const cases = [
    ["a\n# calavera:x:start\nb\n", /Delete the marker on line 2 yourself/],
    [`${block("x", "b")}# calavera:x:end\n`, /Delete the marker on lines 1, 3 and 4 yourself/],
    ["# calavera:x:start extra\nb\n# calavera:x:end\n", /on lines 1 and 3 yourself/],
  ];
  for (const [text, remedy] of cases) {
    const { items, reported } = await plan({ ".vite-hooks/pre-push": text });
    assert.deepEqual(items, [], text);
    assert.equal(reported.length, 1, text);
    assert.match(reported[0]?.reason ?? "", remedy);
  }
  // An intact block in the same file still loses its markers.
  const both = await plan({ ".gitignore": `# calavera:x:start\nb\n${block("y", "c")}` });
  assert.equal(both.items[0]?.contents, "# calavera:x:start\nb\nc\n");
  assert.equal(both.reported.length, 1);
});

test("a broken artifact-cache block, or another marker inside it, stops eject", async () => {
  await assert.rejects(
    plan({ ".gitignore": "# calavera:artifact-cache:start\nb\n" }),
    /^Error: eject stopped before removing anything: /,
  );
  await assert.rejects(
    plan({
      ".gitignore":
        "# calavera:x:start\n# calavera:artifact-cache:start\nb\n# calavera:x:end\n# calavera:artifact-cache:end\n",
    }),
    /line 4 is a marker of another block inside the Calavera block for artifact-cache/,
  );
});

test("a file that is not UTF-8 is reported with its marker lines and never rewritten", async () => {
  // The markers of an earlier ejected block are plain text, so their lines are not named.
  const text = `${block("x", "b")}${block("ejected", "z")}`;
  const bytes = Buffer.concat([Buffer.from([0xff, 0x0a]), Buffer.from(text)]);
  const { items, reported } = await plan({ ".vite-hooks/pre-commit": bytes });
  assert.deepEqual(items, []);
  assert.match(
    reported[0]?.reason ?? "",
    /is not UTF-8 text.*Delete the Calavera markers on lines 2 and 4/,
  );
});

test("a file that leads out of the folder is left for the folder it leads to", async () => {
  const { items, reported, away } = await plan(
    {
      ".gitignore": `${block("x", "b")}${block("ejected", "z")}`,
      ".vite-hooks/pre-commit": block("x", "b"),
    },
    { leadsOut: true },
  );
  assert.deepEqual([items, reported], [[], []]);
  assert.deepEqual(
    away.map(({ path }) => path),
    [".gitignore", ".vite-hooks/pre-commit"],
  );
  assert.match(
    away[0]?.reason ?? "",
    /^\.gitignore leads outside the project folder .* Delete the markers on lines 1 and 3, and/,
  );
});

test("a .gitignore that is a folder or a link to nothing, and files without markers, hold nothing", async () => {
  const nothing = { items: [], reported: [], away: [] };
  assert.deepEqual(await plan({ ".gitignore/file": block("x", "b") }), nothing);
  assert.deepEqual(
    await plan({}, { prepare: (root) => symlink("missing", join(root, ".gitignore")) }),
    nothing,
  );
  assert.deepEqual(
    await plan({
      ".gitignore": block("ejected", "z"),
      ".vite-hooks/pre-commit": "vp staged\n",
      ".vite-hooks/_/pre-commit": block("x", "b"),
      ".vite-hooks/post-commit": Buffer.from([0xff, 0x0a]),
    }),
    nothing,
  );
});
