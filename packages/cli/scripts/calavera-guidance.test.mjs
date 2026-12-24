// Issue #1603 (ADR-0030, item 5; ADR-0034): the agent guidance lives in CALAVERA.md, and AGENTS.md
// holds only a marked reference to it. The scenarios are in scenarios/1603-calavera-md.feature.
import assert from "node:assert/strict";
import {
  link,
  lstat,
  mkdir,
  mkdtempDisposable,
  readdir,
  readFile,
  readlink,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { execFile } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { executeEject, footprintIn, planEject, selectEjectItems } from "../src/eject.js";
import { agentBootstrap, agentBootstrapTexts, formatHelp, parseArgs } from "../src/index.js";
import { withCreatedAgentsFile } from "../src/state.js";
import { loadProjectFormatter } from "../src/utils/project-formatter.js";
import { guidanceText, epochs } from "./earlier-guidance-fixtures.mjs";
import { snapshotDirectory } from "./project-snapshot.mjs";
import { writeVitePlusFormatter } from "./vite-plus-fixtures.mjs";

const SECTION = `<!-- calavera-agent-bootstrap:start -->

When you work with Calavera, read this file: @CALAVERA.md

<!-- calavera-agent-bootstrap:end -->
`;
const FALLBACK = "AGENTS.calavera.md";
const STATE = ".calavera/state.json";
const MINE = "# My guidance\n\n- Keep tests fast.\n";
const AFTER = "\n# Added later\n\nMore of mine.\n";

const sectionDirectory = new URL("../fixtures/agent-guidance/section/", import.meta.url);
/** Every section an earlier release appended, by the first release that wrote it. */
const earlierSections = await Promise.all(
  (await readdir(sectionDirectory)).map(async (name) => ({
    release: name.replace(/\.md$/, ""),
    text: await readFile(new URL(name, sectionDirectory), "utf8"),
  })),
).then((sections) => sections.filter(({ text }) => text !== SECTION));

/** @type {import("../src/utils/project-formatter.js").ProjectFormatter} */
const unformatted = { description: "no formatter", format: async (_path, text) => text };
const loadFormatter = async () => unformatted;

/** @param {() => Promise<void>} callback */
async function inProject(callback) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-guidance-"));
  const originalDirectory = process.cwd();
  process.chdir(await realpath(project.path));
  try {
    await writeFile("package.json", "{}\n");
    await callback();
  } finally {
    process.chdir(originalDirectory);
  }
}

const bootstrap = (options = {}) => agentBootstrap({ mcpHarness: "skip", ...options });
const read = (/** @type {string} */ path) => readFile(path, "utf8");
const absent = (/** @type {string} */ path) =>
  assert.rejects(lstat(path), { code: "ENOENT" }, path);
/** The text the bootstrap writes into CALAVERA.md, which earlier releases wrote as AGENTS.md. */
const currentGuidance = () => guidanceText(epochs.guidance.at(-1).id);
const changeFor = (result, path) => result.changes.find((change) => change.path === path);

/** Removes everything eject lists, as an interactive approval does. */
async function eject() {
  const plan = await planEject({
    dryRun: false,
    guidance: await agentBootstrapTexts(loadFormatter),
    loadFormatter,
  });
  const outcome = await executeEject(selectEjectItems(plan, { assumeYes: false }).remove);
  assert.deepEqual(outcome.failed, []);
  return plan;
}

test("a project with and without AGENTS.md gets the same CALAVERA.md and section, with no question about guidance", async () => {
  for (const existing of [undefined, MINE]) {
    await inProject(async () => {
      if (existing) await writeFile("AGENTS.md", existing);
      const original = Object.getOwnPropertyDescriptor(process.stdin, "isTTY");
      Object.defineProperty(process.stdin, "isTTY", { value: true, configurable: true });
      /** @type {string[]} */
      const asked = [];
      try {
        await agentBootstrap(
          {},
          {
            ask: {
              guidanceMode: async () => {
                asked.push("guidance");
                return "fallback";
              },
              mcpHarness: async () => "skip",
            },
          },
        );
      } finally {
        if (original) Object.defineProperty(process.stdin, "isTTY", original);
        else delete process.stdin.isTTY;
      }
      assert.deepEqual(asked, []);
      assert.equal(await read("AGENTS.md"), existing ? `${MINE}\n${SECTION}` : SECTION);
      assert.equal(await read("CALAVERA.md"), await currentGuidance());
      await absent(FALLBACK);
    });
  }
});

test("--agents-md is an unknown option, and the help does not name it", () => {
  assert.throws(() => parseArgs(["--init", "--agents-md=append"]), /agents-md/);
  assert.throws(() => parseArgs(["--init", "--agents-md", "fallback"]), /agents-md/);
  assert.doesNotMatch(formatHelp(), /agents-md/);
});

for (const [shape, mine] of [
  ["ends with one line break", MINE],
  ["ends with blank lines", `${MINE}\n\n`],
  ["ends with a lone carriage return", "# Mine\r"],
  ["ends in a line that holds only a carriage return", "# Mine\n\r"],
  ["ends a line with two spaces", "# Mine\n\nA hard break  \n"],
  ["uses Windows line endings", MINE.replaceAll("\n", "\r\n")],
  ["is empty", ""],
  ["ends without a line break", "# Mine"],
  ["uses Windows line endings and ends without one", "# Mine\r\nmore"],
]) {
  test(`the bootstrap and eject keep every byte of an AGENTS.md that ${shape}`, async () => {
    await inProject(async () => {
      await writeFile("AGENTS.md", mine);
      await bootstrap();
      const written = await read("AGENTS.md");
      assert.ok(written.startsWith(mine), JSON.stringify(written));
      assert.ok(written.includes("@CALAVERA.md"), JSON.stringify(written));
      if (mine.includes("\r\n")) assert.doesNotMatch(written, /(?<!\r)\n/);
      await eject();
      assert.equal(await read("AGENTS.md"), mine);
      await absent("CALAVERA.md");
    });
  });
}

test("every release's unedited whole-file AGENTS.md moves to the new shape", async () => {
  for (const { id } of epochs.guidance) {
    for (const eol of ["\n", "\r\n"]) {
      await inProject(async () => {
        await writeFile("AGENTS.md", (await guidanceText(id)).replaceAll("\n", eol));
        const result = await bootstrap();
        assert.equal((await read("AGENTS.md")).replaceAll("\r\n", "\n"), SECTION, id);
        assert.equal(await read("CALAVERA.md"), await currentGuidance(), id);
        assert.equal(changeFor(result, "AGENTS.md")?.type, "update", id);
        assert.equal(JSON.parse(await read(STATE)).createdAgentsFile, true, id);
      });
    }
  }
});

test("every release's unedited section is replaced, and nothing around it changes", async () => {
  assert.ok(earlierSections.length >= 8, "the fixtures hold the released sections");
  for (const { release, text } of earlierSections) {
    for (const eol of ["\n", "\r\n"]) {
      await inProject(async () => {
        const around = (/** @type {string} */ section) =>
          `${MINE}\n${section}${AFTER}`.replaceAll("\n", eol);
        await writeFile("AGENTS.md", around(text));
        const result = await bootstrap();
        assert.equal(await read("AGENTS.md"), around(SECTION), release);
        assert.equal(changeFor(result, "AGENTS.md")?.type, "update", release);
      });
    }
  }
});

test("every release's unedited AGENTS.calavera.md is removed once CALAVERA.md is written", async () => {
  for (const { id } of epochs.guidance) {
    await inProject(async () => {
      await writeFile("AGENTS.md", MINE);
      await writeFile(FALLBACK, await guidanceText(id));
      const before = await snapshotDirectory();

      const dryRun = await bootstrap({ dryRun: true });
      assert.equal(changeFor(dryRun, FALLBACK)?.type, "remove", id);
      assert.deepEqual(await snapshotDirectory(), before, id);

      const result = await bootstrap();
      assert.equal(changeFor(result, FALLBACK)?.type, "remove", id);
      await absent(FALLBACK);
      assert.equal(await read("CALAVERA.md"), await currentGuidance(), id);
      assert.equal(await read("AGENTS.md"), `${MINE}\n${SECTION}`, id);
    });
  }
});

test("an edited AGENTS.calavera.md stays and is reported", async () => {
  await inProject(async () => {
    const edited = `${await currentGuidance()}- Mine.\n`;
    await writeFile(FALLBACK, edited);
    const result = await bootstrap();
    assert.equal(await read(FALLBACK), edited);
    assert.equal(changeFor(result, FALLBACK)?.type, "skip");
  });
});

test("an edited whole-file AGENTS.md keeps every byte, gets the section, and is reported", async () => {
  await inProject(async () => {
    const edited = `${await currentGuidance()}\n- My own rule.\n`;
    await writeFile("AGENTS.md", edited);
    const result = await bootstrap();
    assert.equal(await read("AGENTS.md"), `${edited}\n${SECTION}`);
    assert.ok(
      result.pointers.some((pointer) => pointer.includes("still holds Calavera guidance")),
      JSON.stringify(result.pointers),
    );
  });
});

test("an edited section stays and is reported", async () => {
  await inProject(async () => {
    const edited = `${MINE}\n${earlierSections[0].text.replace("# Calavera", "# Mine, Calavera")}`;
    await writeFile("AGENTS.md", edited);
    const result = await bootstrap();
    assert.equal(await read("AGENTS.md"), edited);
    assert.equal(changeFor(result, "AGENTS.md")?.type, "skip");
    assert.match(changeFor(result, "AGENTS.md")?.reason ?? "", /was edited or reformatted/);
    assert.equal(await read("CALAVERA.md"), await currentGuidance());
    const plan = await eject();
    assert.match(
      plan.reported.find(({ path }) => path === "AGENTS.md")?.reason ?? "",
      /was edited or reformatted/,
    );
    assert.equal(await read("AGENTS.md"), edited);
  });
});

test("a CALAVERA.md that Calavera did not write is not overwritten", async () => {
  await inProject(async () => {
    await writeFile("CALAVERA.md", "# Mine\n");
    const result = await bootstrap();
    assert.equal(await read("CALAVERA.md"), "# Mine\n");
    assert.equal(changeFor(result, "CALAVERA.md")?.type, "skip");
  });
});

test("a broken section marker leaves AGENTS.md and still writes CALAVERA.md", async () => {
  await inProject(async () => {
    const broken = `${MINE}\n<!-- calavera-agent-bootstrap:start -->\n\nHalf a block.\n`;
    await writeFile("AGENTS.md", broken);
    const result = await bootstrap();
    assert.equal(await read("AGENTS.md"), broken);
    assert.match(changeFor(result, "AGENTS.md")?.reason ?? "", /start marker without an end/);
    assert.equal(await read("CALAVERA.md"), await currentGuidance());
  });
});

test("eject removes an AGENTS.md that Calavera created, after a second bootstrap too", async () => {
  await inProject(async () => {
    await bootstrap();
    await bootstrap();
    await eject();
    await absent("AGENTS.md");
    await absent("CALAVERA.md");
  });
});

test("eject keeps the person's lines in an AGENTS.md that Calavera created", async () => {
  await inProject(async () => {
    await bootstrap();
    await writeFile("AGENTS.md", `${await read("AGENTS.md")}${AFTER}`);
    await eject();
    assert.equal(await read("AGENTS.md"), AFTER);
  });
});

test("eject keeps an AGENTS.md that the person made again after deleting Calavera's", async () => {
  await inProject(async () => {
    await bootstrap();
    await writeFile("AGENTS.md", "");
    await bootstrap();
    await eject();
    assert.equal(await read("AGENTS.md"), "");
  });
});

test("a recipe without the base skill writes no state, so eject leaves an empty AGENTS.md", async () => {
  await inProject(async () => {
    await writeFile(
      "recipe.json",
      JSON.stringify({
        version: 1,
        profile: "minimal",
        packageManager: "npm",
        integrations: ["editorconfig"],
        scripts: {},
      }),
    );
    await bootstrap({ config: "recipe.json", configGiven: true });
    await absent(STATE);
    assert.equal(await read("AGENTS.md"), SECTION);
    await eject();
    assert.equal(await read("AGENTS.md"), "");
  });
});

test("eject removes an earlier release's unedited section", async () => {
  for (const { release, text } of earlierSections) {
    await inProject(async () => {
      await writeFile("AGENTS.md", `${MINE}\n${text}`);
      await eject();
      assert.equal(await read("AGENTS.md"), MINE, release);
    });
  }
});

test("an edited CALAVERA.md is listed as edited and removed only after approval", async () => {
  await inProject(async () => {
    await writeFile("CALAVERA.md", `${await currentGuidance()}- Mine.\n`);
    const plan = await planEject({
      dryRun: true,
      guidance: await agentBootstrapTexts(loadFormatter),
      loadFormatter,
    });
    assert.deepEqual(
      plan.items.map(({ path, edits }) => [path, edits]),
      [["CALAVERA.md", "edited"]],
    );
    assert.deepEqual(selectEjectItems(plan, { assumeYes: true }).remove, []);
  });
});

test("CALAVERA.md counts as footprint in another folder", async () => {
  await inProject(async () => {
    await writeFile("CALAVERA.md", await currentGuidance());
    assert.deepEqual(await footprintIn("."), ["CALAVERA.md"]);
  });
});

for (const [shape, before, after] of [
  ["ends without a line break", "# Mine", `# Mine\n${SECTION.trimEnd()}`],
  [
    "uses Windows line endings and ends without one",
    "# Mine\r\nmore",
    `# Mine\r\nmore\r\n${SECTION.trimEnd().replaceAll("\n", "\r\n")}`,
  ],
]) {
  test(`the section goes on the next line, with no line break after it, when AGENTS.md ${shape}`, async () => {
    await inProject(async () => {
      await writeFile("AGENTS.md", before);
      await bootstrap();
      assert.equal(await read("AGENTS.md"), after);
    });
  });
}

test("a broken section marker leaves AGENTS.md and says what to fix before running --init again", async () => {
  await inProject(async () => {
    const broken = `${MINE}\n<!-- calavera-agent-bootstrap:start -->\n`;
    await writeFile("AGENTS.md", broken);
    const change = changeFor(await bootstrap(), "AGENTS.md");
    assert.equal(change.type, "skip");
    assert.match(change.reason, /--init/);
    assert.equal(await read("AGENTS.md"), broken);
  });
});

for (const [shape, ending] of [
  ["a line break", "\n"],
  ["no line break", ""],
]) {
  test(`an earlier section with Windows line endings that ends the file with ${shape} keeps that ending`, async () => {
    await inProject(async () => {
      const crlf = (/** @type {string} */ text) =>
        `${text.trimEnd()}${ending}`.replaceAll("\n", "\r\n");
      await writeFile("AGENTS.md", crlf(earlierSections[0].text));
      await bootstrap();
      assert.equal(await read("AGENTS.md"), crlf(SECTION));
    });
  });
}

test("a new AGENTS.md is reported as written, and an edited CALAVERA.md says how to get the current guidance", async () => {
  await inProject(async () => {
    await writeFile("CALAVERA.md", "# Mine\n");
    await writeFile(FALLBACK, await currentGuidance());
    const result = await bootstrap();
    assert.deepEqual(changeFor(result, "AGENTS.md"), { type: "write", path: "AGENTS.md" });
    assert.match(changeFor(result, "CALAVERA.md").reason, /Remove or rename it and run --init/);
    // The fallback goes only once CALAVERA.md holds its guidance, and the run says it stays.
    assert.deepEqual(changeFor(result, FALLBACK), {
      type: "skip",
      path: FALLBACK,
      reason: "Left, until the current guidance is in a file of its own.",
    });
    assert.equal(await read(FALLBACK), await currentGuidance());
  });
});

test("the removal of an earlier AGENTS.calavera.md says why", async () => {
  await inProject(async () => {
    await writeFile(FALLBACK, await currentGuidance());
    assert.deepEqual(changeFor(await bootstrap(), FALLBACK), {
      type: "remove",
      path: FALLBACK,
      reason: "Its guidance has a file of its own now.",
    });
  });
});

for (const link of ["AGENTS.md", "CALAVERA.md"]) {
  test(`an AGENTS.calavera.md that ${link} links to stays, in a dry run and a real one`, async () => {
    await inProject(async () => {
      await writeFile(FALLBACK, await currentGuidance());
      await symlink(FALLBACK, link);
      for (const dryRun of [true, false]) {
        assert.equal(changeFor(await bootstrap({ dryRun }), FALLBACK).type, "skip");
      }
      assert.equal(await readlink(link), FALLBACK);
      assert.ok((await lstat(FALLBACK)).isFile());
    });
  });
}

test("a CALAVERA.md that the run only reads may not link to a file the run writes", async () => {
  await inProject(async () => {
    await writeFile(".coderabbit.yaml", "reviews: {}\n");
    await symlink(".coderabbit.yaml", "CALAVERA.md");
    await assert.rejects(
      bootstrap(),
      /CALAVERA\.md, because it leads to or through \.coderabbit\.yaml/,
    );
  });
});

for (const [shape, eol] of [
  ["", "\n"],
  [", with Windows line endings,", "\r\n"],
]) {
  test(`a whole AGENTS.md${shape} that holds what this project's formatter gives today becomes the section`, async () => {
    await inProject(async () => {
      await writeFile("package.json", '{ "devDependencies": { "vite-plus": "1.0.0" } }\n');
      await writeVitePlusFormatter(process.cwd());
      await writeFile(
        "node_modules/vite-plus/bin/vp",
        `let text = "";
process.stdin.on("data", (chunk) => (text += chunk));
process.stdin.on("end", () => process.stdout.write(text.replaceAll("\\n- ", "\\n* ")));
`,
      );
      const formatted = (await currentGuidance()).replaceAll("\n- ", "\n* ");
      assert.notEqual(formatted, await currentGuidance());
      await writeFile("AGENTS.md", formatted.replaceAll("\n", eol));

      const result = await bootstrap();

      assert.equal(
        changeFor(result, "AGENTS.md").reason,
        "Replaced the guidance with the marked Calavera section.",
      );
      assert.equal(await read("AGENTS.md"), SECTION.replaceAll("\n", eol));
      assert.equal(await read("CALAVERA.md"), formatted);
    });
  });
}

test("eject removes an AGENTS.md Calavera created when only blank lines are around the section", async () => {
  await inProject(async () => {
    await bootstrap();
    await writeFile("AGENTS.md", `\n\n${SECTION}\n\n`);
    const plan = await eject();
    assert.equal(plan.items.find(({ path }) => path === "AGENTS.md")?.action, "delete");
    await absent("AGENTS.md");
  });
});

test("eject keeps a link at AGENTS.md, although Calavera created the file it replaces", async () => {
  await inProject(async () => {
    await bootstrap();
    await writeFile("guidance.md", SECTION);
    await rm("AGENTS.md");
    await symlink("guidance.md", "AGENTS.md");
    await eject();
    assert.equal(await readlink("AGENTS.md"), "guidance.md");
    assert.equal(await read("guidance.md"), "");
  });
});

test("eject says why an edited CALAVERA.md needs approval", async () => {
  await inProject(async () => {
    await bootstrap();
    await writeFile("CALAVERA.md", "# Mine\n");
    const plan = await planEject({
      dryRun: true,
      guidance: await agentBootstrapTexts(loadFormatter),
      loadFormatter,
    });
    const found = plan.items.find(({ path }) => path === "CALAVERA.md");
    assert.equal(found?.edits, "edited");
    assert.match(JSON.stringify(found), /holds edits or is a file of your own/);
  });
});

test("recording whether Calavera created AGENTS.md keeps the rest of the state, in order", () => {
  const filters = { added: ["!pnpm-lock.yaml"], removed: [] };
  const state = /** @type {const} */ ({ version: 1, aiArtifacts: [], codeRabbitFilters: filters });
  assert.deepEqual(Object.keys(withCreatedAgentsFile(state, true)), [
    "version",
    "aiArtifacts",
    "createdAgentsFile",
    "codeRabbitFilters",
  ]);
  assert.deepEqual(withCreatedAgentsFile(state, true).codeRabbitFilters, filters);
  assert.deepEqual(Object.keys(withCreatedAgentsFile(withCreatedAgentsFile(state, true), false)), [
    "version",
    "aiArtifacts",
    "codeRabbitFilters",
  ]);
  assert.deepEqual(Object.keys(withCreatedAgentsFile({ version: 1 }, false)), ["version"]);
  assert.equal(withCreatedAgentsFile(state, undefined), state);
});

for (const [encoding, bytes] of [
  ["Latin-1", Buffer.from("# Caf\u00e9\n", "latin1")],
  [
    "UTF-16",
    Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from("# Mine\n", "utf16le").swap16()]),
  ],
  ["UTF-16 without a byte order mark", Buffer.from("# Mine\n", "utf16le")],
]) {
  test(`an AGENTS.md saved as ${encoding} is left as it is and reported`, async () => {
    await inProject(async () => {
      await writeFile("AGENTS.md", bytes);
      const change = changeFor(await bootstrap(), "AGENTS.md");
      assert.equal(change.type, "skip");
      assert.match(change.reason, /not UTF-8/);
      assert.deepEqual(await readFile("AGENTS.md"), bytes);
    });
  });
}

test("eject keeps a section in an AGENTS.md that is not UTF-8, byte for byte", async () => {
  await inProject(async () => {
    const bytes = Buffer.concat([Buffer.from("# Caf\u00e9\n\n", "latin1"), Buffer.from(SECTION)]);
    await writeFile("AGENTS.md", bytes);
    const plan = await eject();
    assert.match(plan.reported.find(({ path }) => path === "AGENTS.md")?.reason ?? "", /not UTF-8/);
    assert.deepEqual(await readFile("AGENTS.md"), bytes);
  });
});

for (const [shape, make] of [
  ["AGENTS.md links to CALAVERA.md", () => symlink("CALAVERA.md", "AGENTS.md")],
  ["CALAVERA.md links to AGENTS.md", () => symlink("AGENTS.md", "CALAVERA.md")],
  ["AGENTS.md is a hard link to CALAVERA.md", () => link("CALAVERA.md", "AGENTS.md")],
]) {
  for (const [kind, text] of [
    ["Calavera's", undefined],
    ["the person's", "# My file\n"],
  ]) {
    test(`a run stops before it writes when ${shape}, which holds ${kind} text`, async () => {
      await inProject(async () => {
        const source = shape.startsWith("CALAVERA.md") ? "AGENTS.md" : "CALAVERA.md";
        await writeFile(source, text ?? (await currentGuidance()));
        await make();
        const before = await snapshotDirectory(".");
        for (const dryRun of [true, false]) {
          await assert.rejects(
            bootstrap({ dryRun }),
            /AGENTS\.md and CALAVERA\.md are the same file/,
          );
        }
        assert.deepEqual(await snapshotDirectory("."), before);
      });
    });
  }
}

for (const [shape, make] of [
  ["CLAUDE.md links to", () => symlink(FALLBACK, "CLAUDE.md")],
  ["CLAUDE.md imports", () => writeFile("CLAUDE.md", `@${FALLBACK}\n`)],
  ["AGENTS.md names", () => writeFile("AGENTS.md", `Also read ${FALLBACK}.\n`)],
  [
    ".claude/CLAUDE.md imports",
    async () => {
      await mkdir(".claude");
      await writeFile(".claude/CLAUDE.md", `@../${FALLBACK}\n`);
    },
  ],
]) {
  test(`an AGENTS.calavera.md that ${shape} stays and is reported`, async () => {
    await inProject(async () => {
      await writeFile(FALLBACK, await currentGuidance());
      await make();
      for (const dryRun of [true, false]) {
        const change = changeFor(await bootstrap({ dryRun }), FALLBACK);
        assert.equal(change.type, "skip");
        assert.match(change.reason, /points to it/);
      }
      assert.equal(await read(FALLBACK), await currentGuidance());
    });
  });
}

test("guidance left in AGENTS.md is reported on every run", async () => {
  await inProject(async () => {
    await writeFile("AGENTS.md", `${await currentGuidance()}\nMy own line.\n`);
    for (const run of [1, 2]) {
      const result = await bootstrap();
      assert.ok(
        result.pointers.some((pointer) => pointer.includes("still holds Calavera guidance")),
        `run ${run}: ${JSON.stringify(result.pointers)}`,
      );
    }
  });
});

test("a run that stops after it wrote AGENTS.md has recorded that it created the file", async (t) => {
  if (process.platform === "win32" || process.getuid?.() === 0) {
    t.skip("the file cannot be made unreadable here");
    return;
  }
  await inProject(async () => {
    // Setup notes that cannot be read stop the run after the guidance is written.
    await mkdir(".agents/calavera", { recursive: true });
    await writeFile(".agents/calavera/mcp.md", "notes\n", { mode: 0o000 });
    await assert.rejects(bootstrap(), /mcp\.md/);
    assert.equal(await read("AGENTS.md"), SECTION);
    assert.equal(JSON.parse(await read(STATE)).createdAgentsFile, true);
  });
});

for (const [args, line] of [
  [["--init", "--dry-run"], `Would remove ${FALLBACK}: Its guidance has a file of its own now.`],
  [["--init"], `Removed ${FALLBACK}: Its guidance has a file of its own now.`],
]) {
  test(`${args.join(" ")} prints the removal of an earlier AGENTS.calavera.md`, async () => {
    await inProject(async () => {
      await writeFile(FALLBACK, await currentGuidance());
      const { stdout } = await promisify(execFile)(process.execPath, [
        fileURLToPath(new URL("../src/index.js", import.meta.url)),
        ...args,
        "--yes",
        "--mcp-harness",
        "skip",
      ]);
      assert.ok(stdout.includes(line), stdout);
    });
  });
}

/** Turns the list marks of the guidance into asterisks, as a project's formatter might. */
async function useFormatter() {
  await writeFile("package.json", '{ "devDependencies": { "vite-plus": "1.0.0" } }\n');
  await writeVitePlusFormatter(process.cwd());
  await writeFile(
    "node_modules/vite-plus/bin/vp",
    `let text = "";
process.stdin.on("data", (chunk) => (text += chunk));
process.stdin.on("end", () => process.stdout.write(text.replaceAll("\\n- ", "\\n* ")));
`,
  );
}

/** What this project's formatter gives for the guidance, as a whole file and as a section. */
async function formattedGuidance() {
  const starred = (/** @type {string} */ text) => text.replaceAll("\n- ", "\n* ");
  const { earlierSection } = await agentBootstrapTexts(loadFormatter);
  return { file: starred(await currentGuidance()), section: starred(earlierSection) };
}

for (const [shape, path, existing] of [
  ["section", "AGENTS.md", ({ section }) => `${MINE}\n${section}`],
  ["AGENTS.calavera.md", FALLBACK, ({ file }) => file],
]) {
  test(`the guidance in ${shape} as this project's formatter wrote it moves to the new shape`, async () => {
    await inProject(async () => {
      await useFormatter();
      await writeFile(path, existing(await formattedGuidance()));

      const result = await bootstrap();

      if (shape === "section") {
        assert.equal(
          changeFor(result, "AGENTS.md").reason,
          "Replaced an earlier Calavera section with the current one.",
        );
      }
      assert.equal(await read("AGENTS.md"), shape === "section" ? `${MINE}\n${SECTION}` : SECTION);
      await absent(FALLBACK);
    });
  });
}

test("eject removes a guidance section as this project's formatter wrote it", async () => {
  await inProject(async () => {
    await useFormatter();
    await writeFile("AGENTS.md", `${MINE}\n${(await formattedGuidance()).section}`);
    const vitePlusFormatter = async () => loadProjectFormatter(process.cwd(), "managed");
    const plan = await planEject({
      dryRun: true,
      guidance: await agentBootstrapTexts(vitePlusFormatter),
      loadFormatter: vitePlusFormatter,
    });
    assert.equal(plan.items.find(({ path }) => path === "AGENTS.md")?.edits, "unedited");
  });
});

for (const [shape, held] of [
  ["whole AGENTS.md", () => currentGuidance()],
  ["section", async () => `${MINE}\n${earlierSections[0].text}`],
]) {
  test(`an unedited ${shape} stays while the person's CALAVERA.md leaves the guidance no file to move to`, async () => {
    await inProject(async () => {
      const agents = await held();
      await writeFile("AGENTS.md", agents);
      await writeFile("CALAVERA.md", "# Mine\n");
      for (const dryRun of [true, false]) {
        const result = await bootstrap({ dryRun });
        assert.deepEqual(changeFor(result, "AGENTS.md"), {
          type: "skip",
          path: "AGENTS.md",
          reason: "Left, until the current guidance is in a file of its own.",
        });
        assert.doesNotMatch(result.pointers.join("\n"), /still holds Calavera guidance/);
      }
      assert.equal(await read("AGENTS.md"), agents);
      assert.equal(await read("CALAVERA.md"), "# Mine\n");
    });
  });
}

test("a current CALAVERA.md with Windows line endings is up to date", async () => {
  await inProject(async () => {
    const windows = (await currentGuidance()).replaceAll("\n", "\r\n");
    await writeFile("CALAVERA.md", windows);
    const result = await bootstrap();
    assert.deepEqual(changeFor(result, "CALAVERA.md"), {
      type: "skip",
      path: "CALAVERA.md",
      reason: "Already up to date.",
    });
    assert.equal(await read("CALAVERA.md"), windows);
  });
});

/** A project whose formatter runs `script`, a Node.js program that rewrites stdin to stdout. */
async function useProjectFormatter(script) {
  await writeFile("package.json", '{ "devDependencies": { "vite-plus": "1.0.0" } }\n');
  await writeVitePlusFormatter(process.cwd());
  await writeFile(
    "node_modules/vite-plus/bin/vp",
    `let text = "";
process.stdin.on("data", (chunk) => (text += chunk));
process.stdin.on("end", () => process.stdout.write(${script}));
`,
  );
}

test("a new AGENTS.md keeps the line endings the project's formatter gives", async () => {
  await inProject(async () => {
    await useProjectFormatter('text.replaceAll("\\n", "\\r\\n")');
    await bootstrap();
    assert.equal(await read("AGENTS.md"), SECTION.replaceAll("\n", "\r\n"));
  });
});

for (const [shape, mine] of [
  ["ends with a line break", MINE],
  ["ends without one", "# Mine"],
  ["does not exist", undefined],
]) {
  test(`a formatter that writes no final line break keeps the whole end marker when AGENTS.md ${shape}`, async () => {
    await inProject(async () => {
      await useProjectFormatter('text.replace(/\\n+$/, "")');
      if (mine !== undefined) await writeFile("AGENTS.md", mine);
      await bootstrap();
      const after = await read("AGENTS.md");
      assert.ok(after.includes(SECTION.trimEnd()), JSON.stringify(after));
      assert.equal(changeFor(await bootstrap(), "AGENTS.md").type, "skip");
      await eject();
      if (mine === undefined) await absent("AGENTS.md");
      else assert.equal(await read("AGENTS.md"), mine);
    });
  });
}

test(
  "an AGENTS.calavera.md stays while a file that may point to it cannot be read",
  { skip: process.platform === "win32" || process.getuid?.() === 0 },
  async () => {
    await inProject(async () => {
      await writeFile(FALLBACK, await currentGuidance());
      await writeFile("CLAUDE.md", `@${FALLBACK}\n`, { mode: 0o000 });
      const result = await bootstrap();
      assert.deepEqual(changeFor(result, FALLBACK), {
        type: "skip",
        path: FALLBACK,
        reason: "Left, because CLAUDE.md cannot be read, so it may point to this file.",
      });
      assert.equal(await read(FALLBACK), await currentGuidance());
    });
  },
);

test("an updated section keeps its own line endings, so eject keeps a lone carriage return before it", async () => {
  await inProject(async () => {
    // The person's text ends in a carriage return, and an earlier bootstrap added a line feed.
    const held = `# Mine\r\n${earlierSections[0].text.trimEnd()}`;
    await writeFile("AGENTS.md", held);
    await bootstrap();
    assert.equal(await read("AGENTS.md"), `# Mine\r\n${SECTION.trimEnd()}`);
    await eject();
    assert.equal(await read("AGENTS.md"), "# Mine\r");
  });
});
