// Review of #1432: the bootstrap's own writes change the project as the run goes, so the checks
// before the first write refuse every link whose chain an earlier write could change. These tests
// run `agentBootstrap` in-process, so mutation testing sees the checks;
// agent-bootstrap-linked-files.test.mjs runs the same cases through the real CLI.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { hashAiInstall } from "../src/ai/artifacts.js";
import { agentBootstrap } from "../src/index.js";
import { snapshotDirectory } from "./project-snapshot.mjs";

/**
 * Runs `callback` in a new project folder, `proj`, inside a base folder that also holds what is
 * outside the project, then asserts that the whole base folder is unchanged and restores the
 * working folder.
 *
 * @param {(paths: { base: string, project: string }) => Promise<void>} setup
 * @param {(project: string) => Promise<void>} run
 */
async function assertUnchanged(setup, run) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "calavera-run-order-")));
  const project = join(base, "proj");
  const previousCwd = process.cwd();
  try {
    await mkdir(project);
    await writeFile(join(project, "package.json"), '{ "name": "run-order-probe" }\n');
    await setup({ base, project });
    const before = await snapshotDirectory(base);
    process.chdir(project);
    try {
      await run(project);
    } finally {
      process.chdir(previousCwd);
    }
    assert.deepEqual(await snapshotDirectory(base), before);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
}

/**
 * @param {string} link
 * @param {string} through
 */
function throughRefusal(link, through) {
  return `Calavera does not write through the symbolic link ${link}, because it leads to or through ${through}, which this run writes or creates too, so the run's own writes could change where ${link} leads. Replace ${link} with a real file, or point it at a file that the run does not write, then run the command again.`;
}

for (const dryRun of [false, true]) {
  const options = { dryRun, mcpHarness: /** @type {const} */ ("skip") };

  test(`agentBootstrap ${dryRun ? "--dry-run " : ""}checks CALAVERA.md when it writes AGENTS.md`, async () => {
    await assertUnchanged(
      async ({ base, project }) => {
        await symlink(".coderabbit.yaml", join(project, "AGENTS.md"));
        await symlink(join(base, "evil.md"), join(project, "CALAVERA.md"));
      },
      (project) =>
        assert.rejects(agentBootstrap(options), {
          message: `Calavera does not write through the symbolic link CALAVERA.md, because its target ${join(project, "..", "evil.md")} does not exist and is outside the project, so writing CALAVERA.md would create it there. Replace CALAVERA.md with a real file, or point it at a file inside the project, then run the command again.`,
        }),
    );
  });

  test(`agentBootstrap ${dryRun ? "--dry-run " : ""}refuses an AGENTS.md link to .coderabbit.yaml`, async () => {
    await assertUnchanged(
      ({ project }) => symlink(".coderabbit.yaml", join(project, "AGENTS.md")),
      () =>
        assert.rejects(agentBootstrap(options), {
          message: throughRefusal("AGENTS.md", ".coderabbit.yaml"),
        }),
    );
  });

  test(`agentBootstrap ${dryRun ? "--dry-run " : ""}refuses a state file link to the skill folder it creates`, async () => {
    await assertUnchanged(
      async ({ project }) => {
        await mkdir(join(project, ".agents", "skills"), { recursive: true });
        await mkdir(join(project, ".calavera"));
        await symlink("../.agents/skills/calavera", join(project, ".calavera", "state.json"));
      },
      () =>
        assert.rejects(agentBootstrap(options), {
          message:
            "Calavera does not write through the symbolic link .calavera/state.json, because it leads to ../.agents/skills/calavera, and no file is there (ENOENT). Put that file back, or delete the link, then run the command again.",
        }),
    );
  });

  test(`agentBootstrap ${dryRun ? "--dry-run " : ""}refuses a link inside the skill folder it replaces`, async () => {
    await assertUnchanged(
      async ({ project }) => {
        // A first run installs and records the skill; its `agents` folder then becomes a link,
        // and the state records the edited skill, so the next run plans to copy it again.
        const previousCwd = process.cwd();
        process.chdir(project);
        try {
          await agentBootstrap({ mcpHarness: "skip" });
          const skill = join(".agents", "skills", "calavera");
          await mkdir("docs");
          await writeFile(join("docs", "openai.yaml"), "edited: true\n");
          await rm(join(skill, "agents"), { recursive: true });
          await symlink("../../../docs", join(skill, "agents"));
          const state = JSON.parse(await readFile(join(".calavera", "state.json"), "utf8"));
          for (const artifact of state.aiArtifacts) {
            artifact.hash = await hashAiInstall("skill", skill, artifact.target);
          }
          await writeFile(join(".calavera", "state.json"), JSON.stringify(state));
        } finally {
          process.chdir(previousCwd);
        }
      },
      () =>
        assert.rejects(agentBootstrap(options), {
          message:
            "Calavera does not replace .agents/skills/calavera while it holds the symbolic link .agents/skills/calavera/agents, because the copy removes that link, so a path through it would lead somewhere else partway through the run. Remove .agents/skills/calavera/agents, then run the command again.",
        }),
    );
  });

  // The same link to a file that exists: the run still writes it, so AGENTS.md may not lead there.
  test(`agentBootstrap ${dryRun ? "--dry-run " : ""}refuses an AGENTS.md link to an existing .coderabbit.yaml`, async () => {
    await assertUnchanged(
      async ({ project }) => {
        await writeFile(join(project, ".coderabbit.yaml"), "reviews: {}\n");
        await symlink(".coderabbit.yaml", join(project, "AGENTS.md"));
      },
      () =>
        assert.rejects(agentBootstrap(options), {
          message: throughRefusal("AGENTS.md", ".coderabbit.yaml"),
        }),
    );
  });

  test(`agentBootstrap ${dryRun ? "--dry-run " : ""}names AGENTS.md when it is a folder`, async () => {
    await assertUnchanged(
      ({ project }) => symlink(".", join(project, "AGENTS.md")),
      () =>
        assert.rejects(agentBootstrap(options), (error) => {
          assert.ok(error instanceof Error);
          assert.equal(error.message, "Cannot read AGENTS.md (EISDIR).");
          assert.equal(/** @type {NodeJS.ErrnoException} */ (error.cause).code, "EISDIR");
          return true;
        }),
    );
  });
}

// A link the run only reads, to a file outside the project, still works.
test("agentBootstrap follows an AGENTS.md link outside the project that it only reads", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "calavera-run-order-")));
  const project = join(base, "proj");
  const previousCwd = process.cwd();
  try {
    await mkdir(project);
    await writeFile(join(project, "package.json"), '{ "name": "run-order-probe" }\n');
    await writeFile(
      join(base, "AGENTS.md"),
      "# Root guidance\n\n<!-- calavera-agent-bootstrap:start -->\n\nWhen you work with Calavera, read this file: @CALAVERA.md\n\n<!-- calavera-agent-bootstrap:end -->\n",
    );
    await symlink("../AGENTS.md", join(project, "AGENTS.md"));
    process.chdir(project);
    const result = await agentBootstrap({ mcpHarness: "skip" });
    assert.ok(result.changes.some(({ path }) => path === "CALAVERA.md"));
  } finally {
    process.chdir(previousCwd);
    await rm(base, { recursive: true, force: true });
  }
});

// Only a skill folder that the copy replaces is refused: when the skill is up to date, the run
// does not touch it, so a chain through it keeps working.
test("agentBootstrap follows an AGENTS.md link through a skill folder that is up to date", async () => {
  const base = await realpath(await mkdtemp(join(tmpdir(), "calavera-run-order-")));
  const project = join(base, "proj");
  const previousCwd = process.cwd();
  try {
    await mkdir(project);
    await writeFile(join(project, "package.json"), '{ "name": "run-order-probe" }\n');
    process.chdir(project);
    await agentBootstrap({ mcpHarness: "skip" });
    await mkdir("docs");
    await writeFile(join("docs", "AGENTS.md"), await readFile("AGENTS.md"));
    await rm("AGENTS.md");
    await symlink(".agents/skills/calavera/../../../docs/AGENTS.md", "AGENTS.md");

    const result = await agentBootstrap({ mcpHarness: "skip" });

    assert.deepEqual(
      result.changes.filter(({ type }) => type !== "skip").map(({ path }) => path),
      [],
    );
  } finally {
    process.chdir(previousCwd);
    await rm(base, { recursive: true, force: true });
  }
});
