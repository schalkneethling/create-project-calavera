// ADR-0025, Decisions 3 to 6: the classification apply and inspection share, tested without a
// project so each rule has a fast check. package-script-ownership.test.mjs runs the same rules
// through the real CLI.
import assert from "node:assert/strict";
import test from "node:test";

import {
  classifyPackageScripts,
  nextPackageScriptRecords,
  projectOwnedScriptFinding,
} from "../src/package-script-ownership.js";

const lintCommands = new Set(["npm run lint", "pnpm lint", "yarn lint", "bun run lint"]);

/** @param {Partial<Parameters<typeof classifyPackageScripts>[0]>} input */
function classify(input) {
  return classifyPackageScripts({
    planned: { knip: "knip" },
    current: {},
    records: {},
    force: false,
    provenEarlierValue: () => false,
    lintCommands,
    planDefinesLint: false,
    removesLint: false,
    ...input,
  });
}

const calavera = (/** @type {string} */ calaveraValue) => ({ owner: "calavera", calaveraValue });
const project = (/** @type {string} */ calaveraValue) => ({ owner: "project", calaveraValue });

test("a name the project does not define, or that holds Calavera's value, is written and recorded as Calavera's", () => {
  for (const [current, records] of [
    [{}, {}],
    [{ knip: "knip" }, {}],
    [{ knip: "knip" }, { knip: project("knip") }],
    [{ knip: "knip" }, { knip: calavera("knip --old") }],
  ]) {
    const result = classify({ current, records });
    assert.deepEqual(result.written, { knip: "knip" });
    assert.deepEqual(result.records, { knip: calavera("knip") });
    assert.deepEqual(result.named, []);
    assert.deepEqual(result.overwritten, []);
  }
});

test("with no record, another value is the person's, unless the state proves Calavera wrote it", () => {
  const kept = classify({ current: { knip: "knip --production" } });
  assert.deepEqual(kept.written, {});
  assert.deepEqual(kept.records, { knip: project("knip") });
  assert.deepEqual(kept.named, [
    { script: "knip", value: "knip --production", calaveraValue: "knip" },
  ]);

  /** @type {Array<[string, unknown]>} */
  const asked = [];
  const proven = classify({
    current: { knip: "knip --old" },
    provenEarlierValue: (script, value) => {
      asked.push([script, value]);
      return true;
    },
  });
  assert.deepEqual(asked, [["knip", "knip --old"]]);
  assert.deepEqual(proven.written, { knip: "knip" });
  assert.deepEqual(proven.named, []);
});

test("a calavera record keeps the script Calavera's while the project holds the recorded value, and the person's once edited", () => {
  const unchanged = classify({
    planned: { knip: "knip --new" },
    current: { knip: "knip" },
    records: { knip: calavera("knip") },
  });
  assert.deepEqual(unchanged.written, { knip: "knip --new" });
  assert.deepEqual(unchanged.records, { knip: calavera("knip --new") });

  const edited = classify({
    current: { knip: "knip --x" },
    records: { knip: calavera("knip --y") },
  });
  assert.deepEqual(edited.written, {});
  assert.deepEqual(edited.records, { knip: project("knip") });
  assert.equal(edited.named.length, 1);

  // An entry without a value counts as edited, which fails safe.
  const noValue = classify({
    current: { knip: "knip --x" },
    records: { knip: { owner: "calavera" } },
  });
  assert.deepEqual(noValue.written, {});
  assert.equal(noValue.named.length, 1);
});

test("a project record stays the person's, named again only when Calavera's value changed", () => {
  const quiet = classify({ current: { knip: "own" }, records: { knip: project("knip") } });
  assert.deepEqual(quiet.written, {});
  assert.deepEqual(quiet.named, []);
  assert.deepEqual(quiet.records, { knip: project("knip") });

  const changed = classify({ current: { knip: "own" }, records: { knip: project("knip --old") } });
  assert.deepEqual(changed.named, [{ script: "knip", value: "own", calaveraValue: "knip" }]);
  assert.deepEqual(changed.records, { knip: project("knip") });

  const withoutValue = classify({
    current: { knip: "own" },
    records: { knip: { owner: "project" } },
  });
  assert.equal(withoutValue.named.length, 1);
});

test("force writes Calavera's value over every script that would be kept, named or not, and reports it instead of naming it", () => {
  const forced = classify({
    planned: { knip: "knip", quality: "q" },
    current: { knip: "own", quality: 42 },
    // knip is one a plain run keeps without naming it again.
    records: { knip: project("knip") },
    force: true,
  });
  assert.deepEqual(forced.written, { knip: "knip", quality: "q" });
  assert.deepEqual(forced.records, { knip: calavera("knip"), quality: calavera("q") });
  assert.deepEqual(forced.overwritten, [
    { script: "knip", value: "own", calaveraValue: "knip" },
    { script: "quality", value: 42, calaveraValue: "q" },
  ]);
  assert.deepEqual(forced.named, []);

  assert.deepEqual(classify({ current: { knip: "knip" }, force: true }).overwritten, []);
});

test("a kept quality that runs lint while the plan defines none says so, and is named again when this run removes lint", () => {
  const planned = { quality: "npm run lint:styles && npm run knip" };
  const value = "npm run knip &&  pnpm lint ";
  const records = { quality: project(planned.quality) };

  const removing = classify({ planned, current: { quality: value }, records, removesLint: true });
  assert.deepEqual([...removing.runsMissingLint], ["quality"]);
  assert.equal(removing.named.length, 1);

  const alreadyGone = classify({ planned, current: { quality: value }, records });
  assert.deepEqual([...alreadyGone.runsMissingLint], ["quality"]);
  assert.deepEqual(alreadyGone.named, []);

  const lintStays = classify({
    planned,
    current: { quality: value },
    records,
    planDefinesLint: true,
    removesLint: true,
  });
  assert.deepEqual([...lintStays.runsMissingLint], []);
  assert.deepEqual(lintStays.named, []);

  for (const other of ["npm run lint:styles", 42, "npm run linter"]) {
    assert.deepEqual(
      [...classify({ planned, current: { quality: other }, records }).runsMissingLint],
      [],
    );
  }
  // Only quality gets the sentence.
  const knip = classify({
    planned: { knip: "knip" },
    current: { knip: "npm run lint" },
    removesLint: true,
  });
  assert.deepEqual([...knip.runsMissingLint], []);
});

test("the record after apply keeps the plan's entries, and updates or drops the others", () => {
  const next = nextPackageScriptRecords(
    {
      knip: calavera("knip --old"),
      quality: calavera("npm run a && npm run b"),
      edited: calavera("x"),
      own: project("y"),
      gone: calavera("z"),
    },
    { knip: calavera("knip") },
    { quality: "npm run a && npm run b", edited: "x --mine", own: "mine", knip: "knip" },
  );
  assert.deepEqual(next, {
    knip: calavera("knip"),
    quality: calavera("npm run a && npm run b"),
    edited: { owner: "project" },
    own: project("y"),
  });
});

test("the finding quotes each value and names the dry run that shows the replacement", () => {
  assert.deepEqual(
    projectOwnedScriptFinding(
      { script: "knip", value: "own\u001b", calaveraValue: "knip" },
      false,
      "cmd",
    ),
    {
      severity: "warning",
      kind: "project-owned-package-script",
      path: "package.json",
      script: "knip",
      message:
        'package.json script knip is "own\\u001b", not Calavera\'s "knip", so Calavera keeps it as your own script. To replace it with Calavera\'s value, run: `cmd`. It lists everything `--force` would replace, not only this script.',
    },
  );
  assert.equal(
    projectOwnedScriptFinding({ script: "quality", value: 42, calaveraValue: "q" }, true, "cmd")
      .message,
    'package.json script quality is 42, not Calavera\'s "q", so Calavera keeps it as your own script. It runs "lint", which package.json no longer defines after this apply, so quality fails until you replace it. To replace it with Calavera\'s value, run: `cmd`. It lists everything `--force` would replace, not only this script.',
  );
});
