// Review of #1432: `containedProjectWriter` checks each target again just before it writes, so a
// link that appears partway through a run cannot lead a write out of the project, and its refusal
// says what the run had already written. agent-bootstrap-linked-files.test.mjs runs the real CLI.
import assert from "node:assert/strict";
import {
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { buildAiApplyResult } from "../src/ai/artifacts.js";
import { containedProjectWriter } from "../src/contained-project-writer.js";
import { AGENT_BOOTSTRAP_SKILL_RECIPE, agentBootstrapSkillSources } from "../src/index.js";
import { createEmptyState } from "../src/state.js";
import { ProjectWriteRefusal, directProjectWriter } from "../src/utils/project-writer.js";

/**
 * Runs `callback` in a new project folder, with a separate folder outside it, then restores the
 * working folder.
 *
 * @param {(paths: { project: string, outside: string }) => Promise<void>} callback
 */
async function inProject(callback) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "calavera-contained-writer-")));
  const project = join(base, "project");
  const outside = join(base, "outside");
  await mkdir(project);
  await mkdir(outside);
  const previousCwd = process.cwd();
  process.chdir(project);
  try {
    await callback({ project, outside });
  } finally {
    process.chdir(previousCwd);
    await rm(base, { recursive: true, force: true });
  }
}

test("writes and copies files, creating their folders, and replaces a folder", async () => {
  await inProject(async ({ project }) => {
    const writer = containedProjectWriter();
    await writer.writeFile(".calavera/state.json", "{}\n");
    await writeFile(join(project, "source.md"), "# Skill\n");
    await mkdir(join(project, "skill", "old"), { recursive: true });
    await writer.replaceFolder("skill");
    await writer.copyFile(join(project, "source.md"), join(project, "skill", "agents", "a.md"));

    assert.equal(await readFile(join(project, ".calavera", "state.json"), "utf8"), "{}\n");
    assert.deepEqual(await readdir(join(project, "skill")), ["agents"]);
    assert.equal(await readFile(join(project, "skill", "agents", "a.md"), "utf8"), "# Skill\n");
  });
});

test("follows a link to a file inside the project", async () => {
  await inProject(async ({ project }) => {
    await writeFile(join(project, "CLAUDE.md"), "# Old\n");
    await symlink("CLAUDE.md", join(project, "AGENTS.md"));
    await containedProjectWriter().writeFile("AGENTS.md", "# New\n");
    assert.equal(await readFile(join(project, "CLAUDE.md"), "utf8"), "# New\n");
  });
});

test("refuses a link that leads outside the project before anything is written", async () => {
  await inProject(async ({ project, outside }) => {
    const target = join(outside, "state.json");
    await mkdir(join(project, ".calavera"));
    await symlink(target, join(project, ".calavera", "state.json"));
    await assert.rejects(containedProjectWriter().writeFile(".calavera/state.json", "{}\n"), {
      constructor: ProjectWriteRefusal,
      message: `Calavera does not write through the symbolic link .calavera/state.json, because its target ${target} does not exist and is outside the project, so writing .calavera/state.json would create it there. Replace .calavera/state.json with a real file, or point it at a file inside the project, then run the command again. Calavera stopped before it wrote anything.`,
    });
    // A refusal without a file system code gets none either.
    await assert.rejects(
      containedProjectWriter().writeFile(".calavera/state.json", "{}\n"),
      (error) => {
        assert.equal(Object.hasOwn(/** @type {object} */ (error), "code"), false);
        return true;
      },
    );
    assert.deepEqual(await readdir(outside), []);
  });
});

test("names what it already wrote, with a replaced folder once for its files", async () => {
  await inProject(async ({ project, outside }) => {
    const writer = containedProjectWriter();
    await writeFile(join(project, "source.md"), "# Skill\n");
    await writer.replaceFolder(join(project, "skill"));
    await writer.copyFile(join(project, "source.md"), join(project, "skill", "a.md"));
    await writer.writeFile(join(project, "AGENTS.md"), "# Guidance\n");
    await writer.writeFile("AGENTS.md", "# Guidance again\n");
    await writer.copyFile(join(project, "source.md"), "docs/skill.md");
    await symlink(join(outside, "missing", "x.json"), join(project, ".mcp.json"));

    await assert.rejects(writer.writeFile(".mcp.json", "{}\n"), (error) => {
      assert.ok(error instanceof ProjectWriteRefusal);
      assert.ok(
        error.message.endsWith("Calavera stopped after it wrote skill, AGENTS.md, docs/skill.md."),
        error.message,
      );
      // The refusal keeps the code and the error of the check it repeats.
      assert.equal(/** @type {NodeJS.ErrnoException} */ (error).code, "ENOENT");
      assert.match(/** @type {Error} */ (error.cause).message, /symbolic link \.mcp\.json/);
      return true;
    });
  });
});

test("refuses a folder link on the way to a file or a replaced folder", async () => {
  await inProject(async ({ project, outside }) => {
    await symlink(outside, join(project, ".codex"));
    const writer = containedProjectWriter();
    await assert.rejects(writer.writeFile(".codex/config.toml", "a = 1\n"), {
      constructor: ProjectWriteRefusal,
      message: /symbolic link \.codex\. .*Calavera stopped before it wrote anything\.$/,
    });
    await assert.rejects(writer.replaceFolder(".codex/skills"), {
      constructor: ProjectWriteRefusal,
      message: /symbolic link \.codex\. /,
    });
    await assert.rejects(writer.copyFile(join(project, "x"), ".codex/x"), {
      constructor: ProjectWriteRefusal,
    });
    assert.deepEqual(await readdir(outside), []);
  });
});

// The `.coderabbit.yaml` write wraps a file system error in a message that names the file, but a
// refusal from the writer already says what the run wrote, so it is passed through unchanged.
test("buildAiApplyResult passes a refusal of the .coderabbit.yaml write through unchanged", async () => {
  await inProject(async () => {
    const refusal = new ProjectWriteRefusal("refused", new Error("cause"));
    /** @type {import("../src/utils/project-writer.js").ProjectWriter} */
    const writer = {
      ...directProjectWriter,
      writeFile: async () => {
        throw refusal;
      },
    };
    await assert.rejects(
      buildAiApplyResult(
        AGENT_BOOTSTRAP_SKILL_RECIPE,
        { dryRun: false, writer },
        createEmptyState(),
        agentBootstrapSkillSources(),
      ),
      (error) => error === refusal,
    );
  });
});
