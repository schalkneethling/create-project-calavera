// ADR-0024, Decision 8: the shared core, `applyRecipeObject`, writes and reads the apply plan only
// when its caller passes the plan option. This repository test lists every call of it in the CLI
// source, so a new entry point fails here until someone decides whether it passes the option, and
// cannot skip the plan by accident. It reads the source as text, so it lives apart from the tests
// that Stryker runs against instrumented source.
import assert from "node:assert/strict";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

test("every call of applyRecipeObject in the CLI source is a known entry point with its plan choice (ADR-0024, Decision 8)", async () => {
  const sourceRoot = fileURLToPath(new URL("../src/", import.meta.url));
  /** @type {string[]} */
  const calls = [];
  for (const entry of await readdir(sourceRoot, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".js")) continue;
    const path = join(entry.parentPath, entry.name);
    const text = await readFile(path, "utf8");
    for (const match of text.matchAll(/applyRecipeObject\(/g)) {
      const before = text.slice(0, match.index);
      // Skip the definition itself.
      if (/function\s+$/.test(before)) continue;
      const enclosing = [...before.matchAll(/(?:async\s+)?function\s+(\w+)\s*\(/g)].at(-1)?.[1];
      // The call's arguments, up to its matching parenthesis.
      let depth = 0;
      let end = match.index + "applyRecipeObject".length;
      for (; end < text.length; end += 1) {
        if (text[end] === "(") depth += 1;
        if (text[end] === ")" && --depth === 0) break;
      }
      const args = text.slice(match.index, end);
      const choice = /applyPlan: true/.test(args)
        ? "on"
        : /\.\.\.applyOptions\b/.test(args)
          ? "inherited"
          : "off";
      calls.push(`${entry.name} ${enclosing} ${choice}`);
    }
  }

  // A new entry point fails here until someone decides whether it passes the plan option.
  assert.deepEqual(calls.sort(), [
    "index.js applyRecipe on",
    "index.js applyRecipe on",
    // apply-at-ancestor runs the core again in the ancestor's folder with the options it was given.
    "index.js initRecipe off",
    "index.js initRecipe off",
    "index.js resolveManifestChoice inherited",
    "mcp.js applyRecipeTool on",
    "mcp.js dryRunApplyTool on",
  ]);
});
