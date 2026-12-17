// ADR-0029, Decision 1: Calavera formats a file of an artifact package copy only when it can check,
// for that file's type, that `vp fmt`'s output holds the formatted file and nothing that
// vite.config.ts printed. These cases run the Vite+ stand-in, which hands `vp fmt` to this
// repository's Oxfmt and, with `loadsConfig`, imports the project's vite.config.ts first, as Vite+
// does, so whatever that file prints reaches the output.
import assert from "node:assert/strict";
import { mkdir, mkdtempDisposable, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  copyFileKind,
  formatCopyFile,
  formatPackageCopy,
  packageCopyHash,
} from "../src/package-copies.js";
import { FormatterFailure } from "../src/utils/formatter-failure.js";
import { loadProjectFormatter } from "../src/utils/project-formatter.js";
import { writeVitePlusFormatter } from "./vite-plus-fixtures.mjs";

const TARGET = ".calavera/packages/skill-example/1.0.0";
const SETTINGS = { semi: false, singleQuote: true };

/**
 * A Vite+ project with the stand-in, `settings` in `.oxfmtrc.json`, and `viteConfig` as its
 * vite.config.ts, which the stand-in imports before it formats.
 *
 * @param {{ settings?: object, viteConfig?: string }} options
 */
async function project({ settings = SETTINGS, viteConfig = "export default {};\n" } = {}) {
  const directory = await mkdtempDisposable(join(tmpdir(), "calavera-package-copies-"));
  const root = await realpath(directory.path);
  await writeFile(join(root, "package.json"), '{ "name": "fixture", "type": "module" }\n');
  await writeFile(join(root, ".oxfmtrc.json"), `${JSON.stringify(settings)}\n`);
  await writeFile(join(root, "vite.config.ts"), viteConfig);
  await writeVitePlusFormatter(root, { loadsConfig: true });
  return {
    root,
    formatter: await loadProjectFormatter(root, "managed"),
    [Symbol.asyncDispose]: () => directory[Symbol.asyncDispose](),
  };
}

// Each checked type, with text the settings above change.
const samples = {
  "agents/openai.yaml": 'interface:\n  display_name:   "Example"\n',
  "scripts/run.mjs": 'const name = "x";\nconsole.log( name );\n',
  "scripts/types.mts": 'export const name: string = "x";\n',
  "references/tokens.css": "a{color:red}\n",
  "SKILL.md": "# Example\n\n* item\n",
  "package.json": '{\n  "name": "x",\n  "version": "1.0.0"\n}',
};

test("formatCopyFile returns what vp fmt prints for each checked type, under settings other than Oxfmt's defaults", async () => {
  await using fixture = await project();
  for (const [file, text] of Object.entries(samples)) {
    const path = `${TARGET}/${file}`;
    const direct = await fixture.formatter.format(path, text);
    assert.notEqual(direct, text, `${file}: the settings change the sample`);
    assert.equal(await formatCopyFile(path, text, fixture.formatter), direct, file);
  }
});

test("formatCopyFile keeps a shebang and Markdown front matter as the first line, where no comment may come before them", async () => {
  await using fixture = await project();
  const script = `#!/usr/bin/env node\nconst name = "x";\n`;
  const skill = `---\nname: example\ndescription: An example.\n---\n\n# Example\n\n* item\n`;
  for (const [file, text] of [
    ["scripts/guard.mjs", script],
    ["SKILL.md", skill],
  ]) {
    const path = `${TARGET}/${file}`;
    const formatted = await formatCopyFile(path, text, fixture.formatter);
    assert.equal(formatted, await fixture.formatter.format(path, text), file);
    assert.equal(formatted.split("\n", 1)[0], text.split("\n", 1)[0], file);
  }
});

for (const [when, viteConfig] of [
  ["when it loads", 'console.log("dotenv: loaded 3 variables");\nexport default {};\n'],
  [
    "from an exit handler",
    'process.on("exit", () => console.log("goodbye"));\nexport default {};\n',
  ],
]) {
  for (const file of ["agents/openai.yaml", "scripts/run.mjs", "references/tokens.css"]) {
    test(`formatCopyFile refuses ${file} when vite.config.ts prints a line ${when}, and quotes nothing`, async () => {
      await using fixture = await project({ viteConfig });
      await assert.rejects(
        formatCopyFile(`${TARGET}/${file}`, samples[file], fixture.formatter),
        (/** @type {unknown} */ error) => {
          assert.ok(error instanceof FormatterFailure);
          assert.equal(error.kind, "printed-output");
          assert.doesNotMatch(error.message, /dotenv|goodbye|color|display_name|console/);
          return true;
        },
      );
    });
  }
}

test("formatCopyFile refuses output that lost the end of what Calavera sent", async () => {
  const formatter = {
    description: "a test formatter",
    format: async (/** @type {string} */ _path, /** @type {string} */ text) =>
      text.split("\n").slice(0, 2).join("\n"),
  };
  await assert.rejects(
    formatCopyFile(`${TARGET}/agents/openai.yaml`, "a: 1\nb: 2\nc: 3\n", formatter),
    (/** @type {unknown} */ error) =>
      error instanceof FormatterFailure && error.kind === "changed-content",
  );
});

test("copyFileKind formats the types Calavera can check, names the other types Oxfmt formats, and skips what Oxfmt does not visit", () => {
  assert.deepEqual(
    ["a.json", "a.md", "a.yaml", "a.yml", "a.js", "a.mjs", "a.mts", "a.ts", "a.css"].map(
      copyFileKind,
    ),
    Array(9).fill("checked"),
  );
  assert.deepEqual(["a.toml", "a.html", "a.jsonc"].map(copyFileKind), Array(3).fill("unchecked"));
  assert.deepEqual(["LICENSE", "a.sh", "a.txt"].map(copyFileKind), Array(3).fill("skipped"));
});

test("formatPackageCopy formats a staged copy in place, keeps every other file byte-exact, and names each file vp check may report", async () => {
  await using fixture = await project();
  const stage = join(fixture.root, "stage");
  const files = {
    ...samples,
    LICENSE: "MIT  License\n",
    "scripts/run.sh": "echo   hi\n",
    "config.toml": "a   =   1\n",
  };
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(stage, file, ".."), { recursive: true });
    await writeFile(join(stage, file), text);
  }
  const hashBefore = await packageCopyHash(stage);

  const result = await formatPackageCopy(stage, TARGET, fixture.formatter);

  assert.equal(result.changed, true);
  assert.deepEqual(result.unchecked, [`${TARGET}/config.toml`]);
  for (const file of ["LICENSE", "scripts/run.sh", "config.toml"]) {
    assert.equal(await readFile(join(stage, file), "utf8"), files[file], file);
  }
  for (const file of Object.keys(samples)) {
    assert.equal(
      await readFile(join(stage, file), "utf8"),
      await fixture.formatter.format(`${TARGET}/${file}`, files[file]),
      file,
    );
  }
  assert.notEqual(await packageCopyHash(stage), hashBefore);
});

test("formatPackageCopy leaves a copy as it is for a formatter that does not format copies, such as a project without Vite+", async () => {
  await using fixture = await project();
  const stage = join(fixture.root, "stage");
  await mkdir(stage);
  await writeFile(join(stage, "package.json"), '{"name":"x"}');
  const result = await formatPackageCopy(stage, TARGET, {
    description: "no formatter",
    format: async (_path, text) => text,
  });
  assert.deepEqual(result, { changed: false, unchecked: [] });
  assert.equal(await readFile(join(stage, "package.json"), "utf8"), '{"name":"x"}');
});

test("the formatter's outOfShape lists only the requested files vp fmt would change, ignores other printed lines, and fails when vp fmt fails", async () => {
  await using fixture = await project({
    viteConfig: `console.log(${JSON.stringify(`${TARGET}/elsewhere.json`)});\nexport default {};\n`,
  });
  const copies = /** @type {NonNullable<typeof fixture.formatter.copies>} */ (
    fixture.formatter.copies
  );
  await mkdir(join(fixture.root, TARGET), { recursive: true });
  await writeFile(join(fixture.root, TARGET, "package.json"), '{"name":"x"}');
  await writeFile(join(fixture.root, TARGET, "ok.json"), '{ "name": "x" }\n');
  assert.deepEqual(await copies.outOfShape([`${TARGET}/package.json`, `${TARGET}/ok.json`]), [
    `${TARGET}/package.json`,
  ]);
  assert.deepEqual(await copies.outOfShape([`${TARGET}/ok.json`]), []);
  assert.deepEqual(await copies.outOfShape([]), []);

  await writeFile(join(fixture.root, "vite.config.ts"), "throw new Error('broken');\n");
  await assert.rejects(
    copies.outOfShape([`${TARGET}/ok.json`]),
    (/** @type {unknown} */ error) => error instanceof FormatterFailure && error.kind === "failed",
  );
});

test("the formatter's inputs change with vite.config.ts and .editorconfig, and not otherwise", async () => {
  await using fixture = await project();
  const copies = /** @type {NonNullable<typeof fixture.formatter.copies>} */ (
    fixture.formatter.copies
  );
  const first = await copies.inputs();
  assert.equal(await copies.inputs(), first);
  await writeFile(join(fixture.root, ".editorconfig"), "root = true\n");
  const second = await copies.inputs();
  assert.notEqual(second, first);
  await writeFile(join(fixture.root, "vite.config.ts"), "export default { fmt: {} };\n");
  assert.notEqual(await copies.inputs(), second);
});

test("the formatter's inputs change with an .editorconfig in a folder above the project, and not when the project moves", async () => {
  await using outer = await mkdtempDisposable(join(tmpdir(), "calavera-package-copies-outer-"));
  const parent = await realpath(outer.path);
  /** @param {string} name */
  const inputsAt = async (name) => {
    const root = join(parent, name);
    await mkdir(root);
    await writeFile(join(root, "package.json"), '{ "name": "fixture", "type": "module" }\n');
    await writeFile(join(root, "vite.config.ts"), "export default {};\n");
    await writeVitePlusFormatter(root);
    const formatter = await loadProjectFormatter(root, "managed");
    return /** @type {NonNullable<typeof formatter.copies>} */ (formatter.copies).inputs();
  };
  const first = await inputsAt("first");
  assert.equal(await inputsAt("second"), first, "a project in another folder has other inputs");
  // An EditorConfig file in a parent folder applies to the project as well.
  await writeFile(join(parent, ".editorconfig"), "[*]\nindent_size = 4\n");
  assert.notEqual(await inputsAt("third"), first);
});
