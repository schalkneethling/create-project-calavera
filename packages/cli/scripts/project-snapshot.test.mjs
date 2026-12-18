// #1574: tests for the helpers in project-snapshot.mjs that other tests build expected values with.
import assert from "node:assert/strict";
import { cp, mkdtempDisposable } from "node:fs/promises";
import fsPromises from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { artifactForId } from "@schalkneethling/calavera-artifact-core";

import { packageCopyHash } from "../src/package-copies.js";
import { payloadOnlyCopyHash } from "./project-snapshot.mjs";

const ID = "skill-project-goal";

// `payloadOnlyCopyHash` hashes a copy in a temporary folder that `await using` removes when the
// function's scope ends. Returning the hash's promise without `await` ends the scope while the
// hash still reads files, so the folder can be gone before the last read (#1574). Every read here
// waits a moment first, which makes that removal win every time instead of only under load.
test("payloadOnlyCopyHash finishes reading the copy before its temporary folder is removed", async (t) => {
  const artifact = artifactForId(ID);
  assert.ok(artifact);
  await using expectedCopy = await mkdtempDisposable(join(tmpdir(), "calavera-expected-copy-"));
  await cp(
    fileURLToPath(new URL(`../../artifacts/${ID}/${artifact.payload}`, import.meta.url)),
    join(expectedCopy.path, artifact.payload),
    { recursive: true },
  );
  const expected = await packageCopyHash(expectedCopy.path);

  const readFile = fsPromises.readFile;
  t.mock.method(fsPromises, "readFile", async (/** @type {any[]} */ ...args) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    return readFile(...args);
  });
  syncBuiltinESMExports();
  t.after(() => {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  });

  assert.equal(await payloadOnlyCopyHash(ID), expected);
});
