// Applies the project's recipe, in a project that Calavera does not manage, and stops the way a killed
// process does, with SIGKILL, right before the file-system call named on the command line touches the
// given path. footprint-cleanup.test.mjs runs it.
import fsPromises, { readFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { resolve } from "node:path";

import { applyRecipeObject } from "../src/index.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";

const [name, target, ...ids] = process.argv.slice(2);
if ((name !== "unlink" && name !== "rename") || target === undefined) {
  throw new Error("Usage: killed-apply-child.mjs <unlink|rename> <path> <artifact id>...");
}
const recipe = JSON.parse(await readFile("calavera.config.json", "utf8"));
const original = /** @type {(...args: any[]) => Promise<void>} */ (fsPromises[name]);
Object.assign(fsPromises, {
  [name]: async (/** @type {any[]} */ ...args) => {
    // The path that changes: the only one of `unlink`, and the second one of `rename`.
    if (resolve(String(args[name === "unlink" ? 0 : 1])) === resolve(target)) {
      process.kill(process.pid, "SIGKILL");
      // The signal arrives on its own time, and nothing may happen until then.
      await new Promise(() => {});
    }
    return original(...args);
  },
});
syncBuiltinESMExports();

const options = { json: true, noInstall: true, assumeYes: true, managed: false };
await applyRecipeObject(recipe, options, stubRegistry(new Map(ids.map((id) => [id, "0.1.0"]))));
