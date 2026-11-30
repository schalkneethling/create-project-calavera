// #1239: `refuseFileLinksOutsideProject` follows a file link that leads inside the project and
// refuses one that leads outside it. These tests run in-process, so mutation testing sees them;
// agent-bootstrap-linked-files.test.mjs runs the real CLI for each file the bootstrap writes.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { refuseFileLinksOutsideProject } from "../src/project-file-links.js";

/**
 * Runs `callback` in a new project folder, with a separate folder outside it, then restores the
 * working folder.
 *
 * @param {(paths: { project: string, outside: string }) => Promise<void>} callback
 */
async function inProject(callback) {
  const base = await realpath(await mkdtemp(join(tmpdir(), "calavera-file-links-")));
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

const REMEDY =
  "Replace AGENTS.md with a real file, or point it at a file inside the project, then run the command again.";

test("a file that is not a link, or a missing file, is not refused", async () => {
  await inProject(async ({ project }) => {
    await writeFile(join(project, "AGENTS.md"), "# Guidance\n");
    await refuseFileLinksOutsideProject(["AGENTS.md", "missing.md", ".calavera/state.json"]);
  });
});

test("a file below a file where a folder should be is not refused", async () => {
  await inProject(async ({ project }) => {
    await writeFile(join(project, ".codex"), "not a folder\n");
    await refuseFileLinksOutsideProject([".codex/config.toml"]);
  });
});

test("a link to an existing file inside the project is followed", async () => {
  await inProject(async ({ project }) => {
    await writeFile(join(project, "CLAUDE.md"), "# Guidance\n");
    await symlink("CLAUDE.md", join(project, "AGENTS.md"));
    await refuseFileLinksOutsideProject(["AGENTS.md"]);
  });
});

test("a link to a missing file inside the project is followed", async () => {
  await inProject(async ({ project }) => {
    await mkdir(join(project, "docs"));
    await symlink("docs/AGENTS.md", join(project, "AGENTS.md"));
    await refuseFileLinksOutsideProject(["AGENTS.md"]);
  });
});

test("a chain of links that stays inside the project is followed", async () => {
  await inProject(async ({ project }) => {
    await writeFile(join(project, "CLAUDE.md"), "# Guidance\n");
    await symlink("CLAUDE.md", join(project, "guidance.md"));
    await symlink("guidance.md", join(project, "AGENTS.md"));
    await refuseFileLinksOutsideProject(["AGENTS.md"]);
  });
});

test("a link to an existing file outside the project is refused", async () => {
  await inProject(async ({ project, outside }) => {
    const target = join(outside, "AGENTS.md");
    await writeFile(target, "# Outside\n");
    await symlink(target, join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: `Calavera does not write through the symbolic link AGENTS.md, because its target ${target} is outside the project. ${REMEDY}`,
    });
  });
});

test("a link to a missing file outside the project is refused", async () => {
  await inProject(async ({ project, outside }) => {
    const target = join(outside, "AGENTS.md");
    await symlink(target, join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: `Calavera does not write through the symbolic link AGENTS.md, because its target ${target} does not exist and is outside the project, so writing AGENTS.md would create it there. ${REMEDY}`,
    });
  });
});

/**
 * The message that refuses a link the write could not follow.
 *
 * @param {string} target
 * @param {string} code
 */
function unreachable(target, code) {
  return `Calavera does not write through the symbolic link AGENTS.md, because its target ${target} does not lead to a file, or to a folder where Calavera could create one (${code}). ${REMEDY}`;
}

// The write does not create folders, so a link to a file in a missing folder would make it fail,
// wherever the folder would be.
test("a link to a missing file in a missing folder is refused, inside the project or not", async () => {
  await inProject(async ({ project, outside }) => {
    for (const target of [
      join(outside, "missing", "AGENTS.md"),
      join(project, "docs", "AGENTS.md"),
    ]) {
      await rm(join(project, "AGENTS.md"), { force: true });
      await symlink(target, join(project, "AGENTS.md"));
      await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
        message: unreachable(target, "ENOENT"),
        code: "ENOENT",
      });
    }
  });
});

test("a link to a file below a dangling folder link is refused", async () => {
  await inProject(async ({ project, outside }) => {
    await symlink(join(outside, "missing"), join(project, "sub"));
    await symlink("sub/AGENTS.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: unreachable(join(project, "sub", "AGENTS.md"), "ENOENT"),
    });
  });
});

test("a link to a file below a folder link that loops is refused", async () => {
  await inProject(async ({ project }) => {
    await symlink("loop", join(project, "loop"));
    await symlink("loop/AGENTS.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: unreachable(join(project, "loop", "AGENTS.md"), "ELOOP"),
      code: "ELOOP",
    });
  });
});

test("a link to a file below a file is refused", async () => {
  await inProject(async ({ project }) => {
    await writeFile(join(project, "CLAUDE.md"), "# Guidance\n");
    await symlink("CLAUDE.md/AGENTS.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: unreachable(join(project, "CLAUDE.md", "AGENTS.md"), "ENOTDIR"),
      code: "ENOTDIR",
    });
  });
});

test("a relative target that climbs out of the project is refused", async () => {
  await inProject(async ({ project, outside }) => {
    await symlink("../outside/AGENTS.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: `Calavera does not write through the symbolic link AGENTS.md, because its target ${join(outside, "AGENTS.md")} does not exist and is outside the project, so writing AGENTS.md would create it there. ${REMEDY}`,
    });
  });
});

test("a chain that leaves the project through an existing file is refused and names its end", async () => {
  await inProject(async ({ project, outside }) => {
    const destination = join(outside, "AGENTS.md");
    await writeFile(destination, "# Outside\n");
    await symlink(destination, join(project, "guidance.md"));
    await symlink("guidance.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: `Calavera does not write through the symbolic link AGENTS.md, because its target ${join(project, "guidance.md")}, which leads to ${destination}, is outside the project. ${REMEDY}`,
    });
  });
});

// The second link's target is relative, so it must be resolved against the real folder of that
// link, which is outside the project, not against the project.
test("a chain resolves each relative target against the real folder of its own link", async () => {
  await inProject(async ({ project, outside }) => {
    await writeFile(join(project, "CLAUDE.md"), "# Inside\n");
    await writeFile(join(outside, "CLAUDE.md"), "# Outside\n");
    await symlink("CLAUDE.md", join(outside, "guidance.md"));
    await symlink(outside, join(project, "docs"));
    await symlink("docs/guidance.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: `Calavera does not write through the symbolic link AGENTS.md, because its target ${join(project, "docs", "guidance.md")}, which leads to ${join(outside, "CLAUDE.md")}, is outside the project. ${REMEDY}`,
    });
  });
});

test("a link that loops is refused with ELOOP", async () => {
  await inProject(async ({ project }) => {
    await symlink("AGENTS.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: unreachable(join(project, "AGENTS.md"), "ELOOP"),
      code: "ELOOP",
    });
  });
});

/**
 * Links AGENTS.md to a chain of `links` links in total, AGENTS.md included, that ends at a file.
 *
 * @param {string} project
 * @param {number} links
 */
async function linkChain(project, links) {
  await writeFile(join(project, "link-0.md"), "# Guidance\n");
  for (let index = 1; index < links; index += 1) {
    await symlink(`link-${index - 1}.md`, join(project, `link-${index}.md`));
  }
  await symlink(`link-${links - 1}.md`, join(project, "AGENTS.md"));
}

// The check follows at most 40 links, as Linux does (MAXSYMLINKS), and counts a longer chain as a
// loop.
test("a chain of 40 links inside the project is followed", async () => {
  await inProject(async ({ project }) => {
    await linkChain(project, 40);
    await refuseFileLinksOutsideProject(["AGENTS.md"]);
  });
});

test("a chain of 41 links is refused as a loop", async () => {
  await inProject(async ({ project }) => {
    await linkChain(project, 41);
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: unreachable(join(project, "link-40.md"), "ELOOP"),
      code: "ELOOP",
    });
  });
});

test("every file is checked, not only the first", async () => {
  await inProject(async ({ project, outside }) => {
    await writeFile(join(project, "AGENTS.md"), "# Guidance\n");
    await symlink(join(outside, "state.json"), join(project, "state.json"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md", "state.json"]), {
      message: /symbolic link state\.json/,
    });
  });
});

test("an error other than a missing entry while checking a file is not hidden", async () => {
  await inProject(async ({ project }) => {
    await writeFile(join(project, "AGENTS.md"), "# Guidance\n");
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md\0"]), {
      code: "ERR_INVALID_ARG_VALUE",
    });
  });
});

// Only the codes that mean the write could not follow the chain are refused as unreachable. Any
// other error, such as a folder on the way that cannot be searched, keeps its own code, so the
// failure stays diagnosable. A process with root rights searches any folder, so the test skips
// itself there.
test(
  "an error other than an unreachable chain while following a link is not hidden",
  { skip: process.getuid?.() === 0 },
  async () => {
    await inProject(async ({ project }) => {
      await mkdir(join(project, "locked"));
      await symlink("locked/AGENTS.md", join(project, "AGENTS.md"));
      await chmod(join(project, "locked"), 0o000);
      try {
        await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
          code: "EACCES",
          syscall: "lstat",
        });
      } finally {
        await chmod(join(project, "locked"), 0o755);
      }
    });
  },
);
