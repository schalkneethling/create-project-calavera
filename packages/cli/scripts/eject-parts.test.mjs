// @ts-check
// Issue #1602, ADR-0033, Decision 10: the parts of `eject` that another command calls. The cleanup of
// a not-managed apply (#1604) lists one folder and removes its items item by item, so the list returns a file
// it cannot check instead of stopping, and both take the command's own words from the caller.
import assert from "node:assert/strict";
import {
  chmod,
  mkdir,
  mkdtempDisposable,
  readFile,
  realpath,
  rm,
  readlink,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { CODE_RABBIT_PACKAGES_FILTER } from "../src/ai/artifacts.js";
import { AGENT_BOOTSTRAP_MARKER } from "../src/agent-bootstrap-files.js";
import { changedItems, EJECT_WORDS, planEject, removeItems } from "../src/eject.js";
import { agentBootstrapTexts, ejectProject, parseArgs } from "../src/index.js";
import { snapshotDirectory } from "./project-snapshot.mjs";

const loadFormatter = async () => ({
  description: "no formatter",
  format: async (/** @type {string} */ _path, /** @type {string} */ text) => text,
});
const guidance = await agentBootstrapTexts(loadFormatter);
const { mcpLaunchCommands } = guidance;
const sources = { mcpLaunchCommands, guidanceTexts: async () => guidance, loadFormatter };
const APPLY_WORDS = {
  command: "apply",
  stopped: "apply stopped before writing anything",
  again: "run the last step",
};
const MCP_ENTRY = `${JSON.stringify({ mcpServers: { calavera: mcpLaunchCommands[0] } })}\n`;
const needsModes = {
  skip: process.platform === "win32" || process.getuid?.() === 0 ? "needs POSIX modes" : false,
};

/** @param {string} path @param {string} text */
async function write(path, text) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, text);
}

/** @param {(root: string, outside: string) => Promise<void>} callback */
async function inProject(callback) {
  await using holder = await mkdtempDisposable(join(tmpdir(), "calavera-parts-"));
  const base = await realpath(holder.path);
  const root = join(base, "project");
  const originalDirectory = process.cwd();
  await mkdir(join(base, "outside"));
  await mkdir(root);
  process.chdir(root);
  try {
    await writeFile("package.json", "{}\n");
    await callback(root, join(base, "outside"));
  } finally {
    process.chdir(originalDirectory);
  }
}

/** @param {string} root @param {import("../src/eject.js").CommandWords} [words] */
async function listOne(root, words = APPLY_WORDS) {
  const [plan] = await planEject([root], { sources, words });
  assert.ok(plan);
  return plan;
}

/** @type {[string, string, RegExp][]} */
const BROKEN = [
  [".mcp.json", '{ "mcpServers": { "a": { "env": { "T": "SECRET" ', /cannot be parsed as JSON/],
  [".cursor/mcp.json", "{ SECRET", /cannot be parsed as JSON/],
  ["opencode.json", "{ SECRET", /cannot be parsed as JSON/],
  [".codex/config.toml", 'token = "SECRET', /cannot be parsed as TOML/],
];

test("a harness file that cannot be parsed is returned with a remedy, and the rest is listed", async () => {
  for (const [path, text, reason] of BROKEN) {
    await inProject(async (root) => {
      await write("calavera.config.json", "{}\n");
      await write(path, text);
      if (path !== ".mcp.json") await write(".mcp.json", MCP_ENTRY);
      const plan = await listOne(root);
      assert.deepEqual(
        plan.problems.map((problem) => problem.path),
        [path],
      );
      const [problem] = plan.problems;
      assert.match(problem?.reason ?? "", reason);
      assert.match(problem?.remedy ?? "", /^Correct the file/);
      assert.ok(problem?.cause instanceof Error);
      assert.doesNotMatch(`${problem.reason} ${problem.cause.message}`, /SECRET/);
      assert.deepEqual(
        plan.items.map((item) => item.path),
        ["calavera.config.json", ...(path === ".mcp.json" ? [] : [".mcp.json"])],
      );
    });
  }
});

test(
  "a harness file that cannot be read is returned too, and eject stops for it",
  needsModes,
  async () => {
    await inProject(async (root) => {
      await write("calavera.config.json", "{}\n");
      await write(".mcp.json", MCP_ENTRY);
      const before = await snapshotDirectory(".");
      await chmod(".mcp.json", 0o000);
      try {
        const plan = await listOne(root);
        assert.deepEqual(
          plan.problems.map(({ path, reason, remedy }) => ({ path, reason, remedy })),
          [
            {
              path: ".mcp.json",
              reason: ".mcp.json cannot be read (EACCES)",
              remedy: "Fix the permission",
            },
          ],
        );
        await assert.rejects(
          ejectProject(parseArgs(["eject", "--yes"]), { interactive: false }),
          (/** @type {NodeJS.ErrnoException} */ error) => {
            assert.equal(
              error.message,
              "eject stopped before removing anything: .mcp.json cannot be read (EACCES). Fix the permission, then run eject again.",
            );
            assert.equal(/** @type {NodeJS.ErrnoException} */ (error.cause).code, "EACCES");
            return true;
          },
        );
      } finally {
        await chmod(".mcp.json", 0o644);
      }
      assert.deepEqual(await snapshotDirectory("."), before);
    });
  },
);

test("each item can be compared and removed on its own", async () => {
  await inProject(async (root) => {
    await write("calavera.config.json", "{}\n");
    await write("CALAVERA.md", guidance.file);
    const { items } = await listOne(root);
    await writeFile("CALAVERA.md", "# Mine\n");
    assert.deepEqual(await changedItems({ root, items }), ["CALAVERA.md"]);
    const unchanged = items.filter(({ path }) => path !== "CALAVERA.md");
    const outcome = await removeItems({ root, items: unchanged }, APPLY_WORDS);
    assert.deepEqual(
      outcome.removed.map(({ path }) => path),
      ["calavera.config.json"],
    );
    assert.equal(await readFile("CALAVERA.md", "utf8"), "# Mine\n");
  });
});

test("removing one item leaves the empty folders that hold no item of it", async () => {
  await inProject(async (root) => {
    await write("calavera.config.json", "{}\n");
    for (const path of [".calavera/packages", ".agents/calavera"]) {
      await mkdir(path, { recursive: true });
    }
    const items = (await listOne(root)).items.filter(({ kind }) => kind === "recipe");
    await removeItems({ root, items }, APPLY_WORDS);
    assert.deepEqual(Object.keys(await snapshotDirectory(".")).toSorted(), [
      ".agents/",
      ".agents/calavera/",
      ".calavera/",
      ".calavera/packages/",
      "package.json",
    ]);
  });
});

test("an item whose folder the person deleted after the list counts as removed", async () => {
  await inProject(async (root) => {
    await write(".agents/calavera/mcp.md", "# Edited\n");
    const { items } = await listOne(root);
    await rm(".agents", { recursive: true });
    const outcome = await removeItems({ root, items }, APPLY_WORDS);
    assert.deepEqual(
      outcome.removed.map(({ path }) => path),
      [".agents/calavera/mcp.md"],
    );
    assert.deepEqual(outcome.failed, []);
  });
});

test("a file saved after the check, while other items go, is not deleted", async () => {
  await inProject(async (root) => {
    await write("CALAVERA.md", guidance.file);
    await write(".calavera/state.json", "{}\n");
    const { items } = await listOne(root);
    await writeFile("CALAVERA.md", "# Mine\n");
    const { failed, skipped } = await removeItems({ root, items }, APPLY_WORDS);
    assert.deepEqual(
      failed.map(({ item, error }) => [item.path, error.message]),
      [["CALAVERA.md", "CALAVERA.md changed after apply listed it."]],
    );
    assert.deepEqual(
      skipped.map(({ item }) => item.path),
      [".calavera/state.json"],
    );
    assert.equal(await readFile("CALAVERA.md", "utf8"), "# Mine\n");
  });
});

test("a link goes although an earlier step changed or removed the file it leads to", async () => {
  await inProject(async (root) => {
    await write("AGENTS.md", `# Mine\n\n${guidance.section}`);
    await symlink("AGENTS.md", "CALAVERA.md");
    const { items } = await listOne(root);
    const link = items.find(({ path }) => path === "CALAVERA.md");
    assert.ok(link);
    const changes = [() => writeFile("AGENTS.md", "# Mine\n"), () => rm("AGENTS.md")];
    for (const change of changes) {
      await change();
      const { failed } = await removeItems({ root, items: [link] }, APPLY_WORDS);
      assert.deepEqual(failed, []);
      await assert.rejects(readlink("CALAVERA.md"), { code: "ENOENT" });
      await symlink("AGENTS.md", "CALAVERA.md");
    }
  });
});

test("an edit through a link stops when the file it leads to changed", async () => {
  await inProject(async (root) => {
    await write("docs/agents.md", `# Mine\n\n${guidance.section}`);
    await symlink("docs/agents.md", "AGENTS.md");
    const { items } = await listOne(root);
    const saved = `# Mine\n\n${guidance.section}late\n`;
    await writeFile("docs/agents.md", saved);
    const { failed } = await removeItems({ root, items }, APPLY_WORDS);
    assert.deepEqual(
      failed.map(({ item }) => [item.path, item.action]),
      [["AGENTS.md", "edit"]],
    );
    assert.equal(await readFile("docs/agents.md", "utf8"), saved);
  });
});

test("a link that leads elsewhere since the list stays", async () => {
  await inProject(async (root) => {
    await write("one.md", guidance.file);
    await write("two.md", guidance.file);
    await symlink("one.md", "CALAVERA.md");
    const { items } = await listOne(root);
    await rm("CALAVERA.md");
    await symlink("two.md", "CALAVERA.md");
    const { failed } = await removeItems({ root, items }, APPLY_WORDS);
    assert.deepEqual(
      failed.map(({ item }) => item.path),
      ["CALAVERA.md"],
    );
  });
});

test("the lock goes when the caller keeps the state, which is record enough", async () => {
  await inProject(async (root) => {
    await write(".calavera/state.json", "{}\n");
    await write(".calavera/artifacts.lock.json", "{}\n");
    const { items } = await listOne(root);
    const state = items.filter(({ kind }) => kind === "state");
    const others = items.filter(({ kind }) => kind !== "state");
    const { removed, skipped } = await removeItems({ root, items: others }, APPLY_WORDS, state);
    assert.deepEqual(
      removed.map(({ path }) => path),
      [".calavera/artifacts.lock.json"],
    );
    assert.deepEqual(skipped, []);
  });
});

test("a harness file that is not UTF-8 is reported and never planned", async () => {
  await inProject(async (root) => {
    // In Latin-1, "é" is the single byte E9, which is not valid UTF-8.
    await writeFile(
      ".mcp.json",
      JSON.stringify({ name: "é", mcpServers: { calavera: mcpLaunchCommands[0] } }),
      "latin1",
    );
    await mkdir(".codex");
    await writeFile(
      ".codex/config.toml",
      'name = "é"\n[mcp_servers.calavera]\nargs = ["create-project-calavera-mcp"]\n',
      "latin1",
    );
    const { items, reported, problems } = await listOne(root);
    assert.deepEqual([items, problems], [[], []]);
    assert.deepEqual(reported.map(({ path }) => path).toSorted(), [
      ".codex/config.toml",
      ".mcp.json",
    ]);
    for (const { reason } of reported) assert.match(reason, /is not UTF-8 text/);
  });
});

test(
  "a path that cannot be inspected stops the list in the caller's words",
  needsModes,
  async () => {
    await inProject(async (root) => {
      await write(".agents/skills/calavera/SKILL.md", "# Skill\n");
      await chmod(".agents/skills", 0o000);
      try {
        await assert.rejects(
          listOne(root),
          /^Error: apply stopped before writing anything, because it cannot read everything it would remove: EACCES.*\. Fix the permission, then run the last step\.$/,
        );
      } finally {
        await chmod(".agents/skills", 0o755);
      }
    });
  },
);

/**
 * Projects that together make the list and the removal give each of their reasons.
 *
 * @type {Record<string, (outside: string) => Promise<void>>}
 */
const PROJECTS = {
  "edited files": async () => {
    await write(".agents/skills/calavera/SKILL.md", "# Edited\n");
    await write(".calavera/state.json", "{}\n");
    await write(".calavera/packages/skill-x/1.0.0/package.json", "{}\n");
    await write(".calavera/tmp/mine.md", "mine\n");
    await write(".calavera/artifact-transaction.lock", "x\n");
    await write("AGENTS.md", `# Mine\n\n${guidance.section.replace("CALAVERA.md", "it")}`);
    for (const path of ["CALAVERA.md", "AGENTS.calavera.md", ".agents/calavera/mcp.md"]) {
      await write(path, "# Edited\n");
    }
    await write(
      ".gitignore",
      "# calavera:artifact-cache:start\n.calavera/cache/\n# calavera:artifact-cache:end\n# calavera:x:start\n",
    );
    await write(".vite-hooks/pre-commit", "# calavera:y:start\nrun\n# calavera:y:end\n");
    await write(".mcp.json", MCP_ENTRY);
    await write(".cursor/mcp.json", '{ "mcpServers": { "calavera": { "command": "mine" } } }\n');
    await write("opencode.json", '// mine\n{ "mcp": { "servers": { "calavera": {} } } }\n');
    await write(".codex/config.toml", '[mcp_servers.calavera]\ncommand = "mine"\n');
    await write(".coderabbit.yaml", `x:\n  - "${CODE_RABBIT_PACKAGES_FILTER}"\n`);
  },
  "whole-file guidance with changes": () =>
    write("AGENTS.md", `${AGENT_BOOTSTRAP_MARKER}\n# Changed\n`),
  "a guidance marker in the person's file": () =>
    write("AGENTS.md", `# Mine\n${AGENT_BOOTSTRAP_MARKER}\n`),
  "files that are not UTF-8": async () => {
    const latin = Buffer.from([0xe9, 0x0a]);
    await writeFile("AGENTS.md", Buffer.concat([Buffer.from(guidance.section), latin]));
    await writeFile(".mcp.json", Buffer.concat([Buffer.from(MCP_ENTRY), latin]));
    await writeFile(
      ".gitignore",
      Buffer.concat([Buffer.from("# calavera:x:start\n# calavera:x:end\n"), latin]),
    );
  },
  "links that lead out": async (outside) => {
    await write(join(outside, "AGENTS.md"), `# Mine\n\n${guidance.section}`);
    await write(join(outside, ".mcp.json"), MCP_ENTRY);
    await write(join(outside, ".gitignore"), "# calavera:x:start\n# calavera:x:end\n");
    await write(join(outside, "agents/skills/calavera/SKILL.md"), "# Skill\n");
    for (const name of ["AGENTS.md", ".mcp.json", ".gitignore"]) {
      await symlink(join(outside, name), name);
    }
    await symlink(join(outside, "agents"), ".agents");
    await symlink(outside, ".calavera");
    await symlink(join(outside, "AGENTS.md"), "CALAVERA.md");
  },
  "folders in place of files": async () => {
    for (const path of [
      ".calavera/state.json",
      ".calavera/tmp/apply-plan.json",
      "calavera.config.json",
      "CALAVERA.md",
      ".coderabbit.yaml",
    ]) {
      await mkdir(path, { recursive: true });
    }
    await mkdir(".calavera/cache/clone/.git", { recursive: true });
  },
  "one file behind two paths": async () => {
    await write("shared.json", MCP_ENTRY);
    await mkdir(".cursor");
    await symlink("shared.json", ".mcp.json");
    await symlink("../.mcp.json", ".cursor/mcp.json");
    await write("both.md", `# Mine\n\n${guidance.section}\n# calavera:x:start\n# calavera:x:end\n`);
    await symlink("both.md", "AGENTS.md");
    await symlink("both.md", ".gitignore");
  },
};

for (const [name, build] of Object.entries(PROJECTS)) {
  test(`the list and the removal speak for the command that calls them: ${name}`, async () => {
    await inProject(async (root, outside) => {
      await build(outside);
      /** @param {import("../src/eject.js").CommandWords} words */
      const textsOf = async (words) => {
        const { items, reported } = await listOne(root, words);
        return [
          ...items.flatMap(({ reason, note }) => [reason, note]),
          ...reported.map(({ reason }) => reason),
        ].filter((text) => text !== undefined);
      };
      const texts = await textsOf(APPLY_WORDS);
      assert.ok(texts.length > 0);
      assert.doesNotMatch(texts.join("\n"), /\beject/i);
      // The same reasons, so nothing but the command's words differs.
      assert.deepEqual(
        (await textsOf(EJECT_WORDS)).map((text) => text.replaceAll("eject", "apply")),
        texts,
      );
    });
  });
}

test("a stop and a removal that fails speak for the command that calls them", async () => {
  await inProject(async (root) => {
    await write("AGENTS.md", `${guidance.section.split("\n")[0]}\n`);
    await assert.rejects(listOne(root), (/** @type {Error} */ error) => {
      assert.match(error.message, /^apply stopped before writing anything: AGENTS\.md/);
      assert.match(error.message, /, and run the last step\.$/);
      assert.doesNotMatch(error.message, /run apply/);
      assert.doesNotMatch(error.message, /\beject/i);
      return true;
    });
    await writeFile("AGENTS.md", "# Mine\n");
    for (const [text, reason] of /** @type {const} */ ([
      ["# calavera:artifact-cache:start\n", /artifact-cache/],
      [
        "# calavera:artifact-cache:start\n# calavera:x:start\n# calavera:artifact-cache:end\n",
        /another block/,
      ],
    ])) {
      await writeFile(".gitignore", text);
      await assert.rejects(listOne(root), (/** @type {Error} */ error) => {
        assert.match(error.message, /^apply stopped before writing anything: /);
        assert.match(error.message, reason);
        assert.match(error.message, /, and run the last step\.$/);
        assert.doesNotMatch(error.message, /\beject/i);
        return true;
      });
    }
  });

  await inProject(async (root) => {
    await write(".calavera/state.json", "{}\n");
    await write(".calavera/artifacts.lock.json", "{}\n");
    await write(".calavera/packages/skill-x/1.0.0/package.json", "{}\n");
    const { items } = await listOne(root);
    // Package folders are staged in this folder, so a file there makes their removal fail.
    await writeFile(".calavera/tmp", "mine\n");
    const { failed, skipped } = await removeItems({ root, items }, APPLY_WORDS);
    const texts = [
      ...failed.map(({ error }) => error.message),
      ...skipped.map(({ reason }) => reason),
    ];
    assert.deepEqual(
      skipped.map(({ item }) => item.path),
      [".calavera/artifacts.lock.json", ".calavera/state.json"],
    );
    assert.equal(failed.length, 1);
    for (const text of texts) {
      assert.doesNotMatch(text, /\beject/i);
      assert.match(text, /run the last step/i);
      assert.doesNotMatch(text, /the next apply|run apply/);
    }
  });
});

test("the list returns the lines of an unedited section also when the whole AGENTS.md goes", async () => {
  await inProject(async (root) => {
    await write("AGENTS.md", guidance.section);
    await write(".calavera/state.json", `${JSON.stringify({ createdAgentsFile: true })}\n`);
    const section = async () => {
      const { items } = await listOne(root);
      const found = items.find(({ kind }) => kind === "guidance-section");
      assert.ok(found);
      return found;
    };
    const whole = await section();
    assert.equal(whole.action, "delete");
    assert.equal(whole.edits, "unedited");
    assert.deepEqual(whole.removedLines, guidance.section.trimEnd().split("\n").slice(1, -1));

    // A line the person adds changes the action, and not the lines of the section.
    await write("AGENTS.md", `# Mine\n\n${guidance.section}`);
    const edit = await section();
    assert.equal(edit.action, "edit");
    assert.deepEqual(edit.removedLines, whole.removedLines);
    // The check of eject itself still compares the whole file.
    assert.deepEqual(await changedItems({ root, items: [whole] }), ["AGENTS.md"]);
  });
});

test("eject shows no lines of an unedited section when the whole AGENTS.md goes", async () => {
  await inProject(async () => {
    await write("AGENTS.md", guidance.section);
    await write(".calavera/state.json", `${JSON.stringify({ createdAgentsFile: true })}\n`);
    const result = await ejectProject(parseArgs(["eject", "--dry-run"]), { interactive: false });
    const shown = result.folders[0]?.items.find(({ path }) => path === "AGENTS.md");
    assert.equal(shown?.action, "delete");
    assert.equal(Object.hasOwn(shown, "removedLines"), false);
  });
});
