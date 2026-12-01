// #1239: `refuseFileLinksOutsideProject` follows a file link that leads inside the project and
// refuses one that leads outside it. These tests run in-process, so mutation testing sees them;
// agent-bootstrap-linked-files.test.mjs runs the real CLI for each file the bootstrap writes.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  refuseFileLinksOutsideProject,
  refuseLinksInsideReplacedFolder,
} from "../src/project-file-links.js";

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

// The file system does not pass a file as a folder, whether a name, a `..`, or a trailing
// separator follows it, so neither does the check. On macOS, `realpath` alone would accept
// `CLAUDE.md/..` as the project folder.
test("a target that passes through a file as a folder is refused with ENOTDIR", async () => {
  await inProject(async ({ project }) => {
    await writeFile(join(project, "CLAUDE.md"), "# Guidance\n");
    for (const text of ["CLAUDE.md/../guidance.md", "CLAUDE.md/", "CLAUDE.md/.."]) {
      await rm(join(project, "AGENTS.md"), { force: true });
      await symlink(text, join(project, "AGENTS.md"));
      await assert.rejects(
        refuseFileLinksOutsideProject(["AGENTS.md"]),
        { message: unreachable(`${project}/${text}`, "ENOTDIR"), code: "ENOTDIR" },
        text,
      );
    }
  });
});

test("a relative target that climbs out of the project is refused", async () => {
  await inProject(async ({ project, outside }) => {
    await symlink("../outside/AGENTS.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: `Calavera does not write through the symbolic link AGENTS.md, because its target ${project}/../outside/AGENTS.md, which leads to ${join(outside, "AGENTS.md")}, does not exist and is outside the project, so writing AGENTS.md would create it there. ${REMEDY}`,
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

// A `..` in a target leaves the folder that the file system reached, not the folder that the
// target's text names: after the folder link `sub`, `sub/..` is the parent of the folder that
// `sub` leads to. Collapsing `sub/..` as text would put these targets inside the project.
test("a `..` after a folder link that leads out of the project is refused", async () => {
  await inProject(async ({ project, outside }) => {
    await mkdir(join(outside, "a", "b"), { recursive: true });
    await symlink("../outside/a/b", join(project, "sub"));
    await symlink("sub/../AGENTS.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: `Calavera does not write through the symbolic link AGENTS.md, because its target ${project}/sub/../AGENTS.md, which leads to ${join(outside, "a", "AGENTS.md")}, does not exist and is outside the project, so writing AGENTS.md would create it there. ${REMEDY}`,
    });
  });
});

test("an absolute target with a `..` after a folder link that leads out is refused", async () => {
  await inProject(async ({ project, outside }) => {
    await mkdir(join(outside, "a", "b"), { recursive: true });
    await writeFile(join(outside, "a", "AGENTS.md"), "# Outside\n");
    await symlink(join(outside, "a", "b"), join(project, "sub"));
    const target = `${project}/sub/../AGENTS.md`;
    await symlink(target, join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: `Calavera does not write through the symbolic link AGENTS.md, because its target ${target}, which leads to ${join(outside, "a", "AGENTS.md")}, is outside the project. ${REMEDY}`,
    });
  });
});

// Each hop's `..` is resolved against the real folder that hop reached: the first hop stays
// inside, and the second leaves through another folder link.
test("a chain with a `..` after a folder link at each hop is refused when it ends outside", async () => {
  await inProject(async ({ project, outside }) => {
    await mkdir(join(project, "docs", "deep"), { recursive: true });
    await mkdir(join(outside, "c", "d"), { recursive: true });
    await symlink("docs/deep", join(project, "sub"));
    await symlink("../../outside/c/d", join(project, "docs", "inner"));
    await symlink("inner/../AGENTS.md", join(project, "docs", "hop.md"));
    await symlink("sub/../hop.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: `Calavera does not write through the symbolic link AGENTS.md, because its target ${project}/sub/../hop.md, which leads to ${join(outside, "c", "AGENTS.md")}, does not exist and is outside the project, so writing AGENTS.md would create it there. ${REMEDY}`,
    });
  });
});

// The same `sub/..` that stays inside the project is followed. Collapsing it as text would name
// AGENTS.md itself and report a loop.
test("a `..` after a folder link that stays inside the project is followed", async () => {
  await inProject(async ({ project }) => {
    await mkdir(join(project, "docs", "deep"), { recursive: true });
    await writeFile(join(project, "docs", "AGENTS.md"), "# Guidance\n");
    await symlink("docs/deep", join(project, "sub"));
    await symlink("sub/../AGENTS.md", join(project, "AGENTS.md"));
    await refuseFileLinksOutsideProject(["AGENTS.md"]);
  });
});

/**
 * The message that refuses a link whose chain ends at something other than a file, such as a
 * folder, inside the project.
 *
 * @param {string} target
 * @param {string} destination
 */
function notAFile(target, destination) {
  const where = destination === target ? target : `${target}, which leads to ${destination},`;
  return `Calavera does not write through the symbolic link AGENTS.md, because its target ${where} is not a regular file. ${REMEDY}`;
}

// Writing to a folder fails, so a link to one is refused before anything is written, wherever its
// target names the folder: by name, by a last `.` or `..`, or with a trailing separator.
test("a link to a folder inside the project is refused", async () => {
  await inProject(async ({ project }) => {
    await mkdir(join(project, "docs", "deep"), { recursive: true });
    for (const [text, destination] of [
      ["docs", join(project, "docs")],
      ["docs/", join(project, "docs")],
      ["docs/deep/..", join(project, "docs")],
      ["docs/.", join(project, "docs")],
      [".", project],
    ]) {
      await rm(join(project, "AGENTS.md"), { force: true });
      await symlink(text, join(project, "AGENTS.md"));
      await assert.rejects(
        refuseFileLinksOutsideProject(["AGENTS.md"]),
        { message: notAFile(`${project}/${text}`, destination) },
        text,
      );
    }
  });
});

test("a chain that ends at a folder inside the project is refused and names its end", async () => {
  await inProject(async ({ project }) => {
    await mkdir(join(project, "docs"));
    await symlink("docs", join(project, "guidance.md"));
    await symlink("guidance.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: notAFile(join(project, "guidance.md"), join(project, "docs")),
    });
  });
});

// The refusal keeps the file system's own error, with its system call and path, as its cause.
test("an unreachable link keeps the file system's error as the cause", async () => {
  await inProject(async ({ project }) => {
    await symlink("docs/missing/AGENTS.md", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), (error) => {
      assert.ok(error instanceof Error);
      assert.equal(/** @type {NodeJS.ErrnoException} */ (error).code, "ENOENT");
      const cause = /** @type {NodeJS.ErrnoException} */ (error.cause);
      assert.equal(cause.code, "ENOENT");
      // The walk stops at the first missing folder on the way, as the write would.
      assert.equal(cause.syscall, "lstat");
      assert.equal(cause.path, join(project, "docs"));
      return true;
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

// The file system decides how many links a write follows: 40 on Linux and 32 on macOS. A chain
// shorter than both is followed, and a longer one is refused as a loop.
test("a chain of 30 links inside the project is followed", async () => {
  await inProject(async ({ project }) => {
    await linkChain(project, 30);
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

// The file system counts every link it follows for one write, the folder links inside each
// target as well, so a chain that the check could follow one link at a time can still be too long
// for the write. Here `f2` passes 20 folder links to reach `f1`, and `f1` passes them again.
test("a chain that passes more links than the file system follows is refused as a loop", async () => {
  await inProject(async ({ project }) => {
    await mkdir(join(project, "real"));
    await writeFile(join(project, "real", "end.md"), "# Guidance\n");
    await symlink("real", join(project, "d0"));
    for (let index = 1; index < 20; index += 1) {
      await symlink(`d${index - 1}`, join(project, `d${index}`));
    }
    await symlink("d19/end.md", join(project, "f1"));
    await symlink("d19/../f1", join(project, "f2"));
    await symlink("f2", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"]), {
      message: unreachable(join(project, "f2"), "ELOOP"),
      code: "ELOOP",
    });
  });
});

// Node.js reads a name that is not valid UTF-8 as a different name, so the check would follow a
// different chain than the file system does. Such a name is refused, whether it is a link's
// target or a folder that a link leads to. macOS does not allow such names, so the test skips
// itself where the file system refuses them.
test("a link through a name that is not valid UTF-8 is refused", async (t) => {
  await inProject(async ({ project, outside }) => {
    const invalidName = Buffer.from([0xff]);
    try {
      await mkdir(Buffer.concat([Buffer.from(`${outside}/`), invalidName]));
    } catch (error) {
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== "EILSEQ") throw error;
      t.skip("this file system does not allow names that are not valid UTF-8");
      return;
    }
    await symlink(
      join(outside, "AGENTS.md"),
      Buffer.concat([Buffer.from(`${project}/`), invalidName]),
    );
    await symlink(Buffer.concat([Buffer.from(`${outside}/`), invalidName]), join(project, "sub"));
    for (const target of [invalidName, Buffer.from("sub/AGENTS.md")]) {
      await rm(join(project, "AGENTS.md"), { force: true });
      await symlink(target, join(project, "AGENTS.md"));
      await assert.rejects(
        refuseFileLinksOutsideProject(["AGENTS.md"]),
        {
          message: `Calavera does not write through the symbolic link AGENTS.md, because a name on the way to where it leads is not valid UTF-8, so Calavera cannot check that it stays inside the project. ${REMEDY}`,
          code: "EILSEQ",
        },
        target.toString(),
      );
    }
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
          syscall: "stat",
        });
      } finally {
        await chmod(join(project, "locked"), 0o755);
      }
    });
  },
);

// Review of #1432: a folder on the way to a file the run writes that cannot be searched, such as
// `chmod 000 .codex`, stops the check before anything is written. The message names the file and
// the remedy, and keeps the code and the file system's error, instead of a bare EACCES.
test(
  "a folder on the way that cannot be searched stops the check with the file and a remedy",
  { skip: process.getuid?.() === 0 },
  async () => {
    await inProject(async ({ project }) => {
      await mkdir(join(project, ".codex"));
      await chmod(join(project, ".codex"), 0o000);
      try {
        await assert.rejects(refuseFileLinksOutsideProject([".codex/config.toml"]), (error) => {
          assert.ok(error instanceof Error);
          assert.equal(
            error.message,
            `Calavera cannot check ${join(".codex", "config.toml")} (EACCES), because it cannot search a folder on the way to it. Give your user permission to search that folder, or remove it, then run the command again.`,
          );
          assert.equal(/** @type {{ code?: unknown }} */ (error).code, "EACCES");
          assert.equal(/** @type {{ code?: unknown }} */ (error.cause).code, "EACCES");
          return true;
        });
      } finally {
        await chmod(join(project, ".codex"), 0o755);
      }
    });
  },
);

/**
 * The message that refuses the link `link`, whose chain leads to or through `through`, a path the
 * run writes itself.
 *
 * @param {string} link
 * @param {string} through
 */
function through(link, through) {
  return `Calavera does not write through the symbolic link ${link}, because it leads to or through ${through}, which this run writes or creates too, so the run's own writes could change where ${link} leads. Replace ${link} with a real file, or point it at a file that the run does not write, then run the command again.`;
}

// Review of #1432: with `replacedFolders`, the files are every file the run writes, and a link
// whose chain an earlier write of the run could change is refused.
test("a link to another file the run writes is refused only when the whole run is checked", async () => {
  await inProject(async ({ project }) => {
    await symlink(".coderabbit.yaml", join(project, "AGENTS.md"));
    await refuseFileLinksOutsideProject(["AGENTS.md", ".coderabbit.yaml"]);
    await assert.rejects(
      refuseFileLinksOutsideProject(["AGENTS.md", ".coderabbit.yaml"], { replacedFolders: [] }),
      { message: through("AGENTS.md", ".coderabbit.yaml") },
    );
  });
});

test("a link to a file the run does not write is followed when the whole run is checked", async () => {
  await inProject(async ({ project }) => {
    await writeFile(join(project, "CLAUDE.md"), "# Guidance\n");
    await symlink("CLAUDE.md", join(project, "AGENTS.md"));
    await refuseFileLinksOutsideProject(["AGENTS.md", ".calavera/state.json"], {
      replacedFolders: [".agents/skills/calavera"],
    });
  });
});

test("two links that lead to the same file are refused", async () => {
  await inProject(async ({ project }) => {
    await writeFile(join(project, "CLAUDE.md"), "# Guidance\n");
    await symlink("CLAUDE.md", join(project, "AGENTS.md"));
    await symlink("CLAUDE.md", join(project, ".mcp.json"));
    await assert.rejects(
      refuseFileLinksOutsideProject(["AGENTS.md", ".mcp.json"], { replacedFolders: [] }),
      { message: through("AGENTS.md", "CLAUDE.md") },
    );
  });
});

test("a link that passes another link the run writes is refused", async () => {
  await inProject(async ({ project }) => {
    await writeFile(join(project, "CLAUDE.md"), "# Guidance\n");
    await symlink("CLAUDE.md", join(project, "AGENTS.md"));
    await symlink("AGENTS.md", join(project, "AGENTS.calavera.md"));
    await assert.rejects(
      refuseFileLinksOutsideProject(["AGENTS.calavera.md", "AGENTS.md"], { replacedFolders: [] }),
      { message: through("AGENTS.calavera.md", "AGENTS.md") },
    );
  });
});

test("a link into, through, or to a replaced folder is refused", async () => {
  await inProject(async ({ project }) => {
    const skill = join(project, ".agents", "skills", "calavera");
    await mkdir(join(skill, "agents"), { recursive: true });
    await mkdir(join(project, ".calavera"));
    for (const target of [
      "../.agents/skills/calavera/notes.md",
      "../.agents/skills/calavera/agents/../../../../state.json",
      "../.agents/skills/calavera",
    ]) {
      await rm(join(project, ".calavera", "state.json"), { force: true });
      await symlink(target, join(project, ".calavera", "state.json"));
      await assert.rejects(
        refuseFileLinksOutsideProject([".calavera/state.json"], {
          replacedFolders: [".agents/skills/calavera"],
        }),
        // The last target is a folder, which is refused first, as a link to a folder is.
        target.endsWith("calavera")
          ? { message: /is not a regular file/ }
          : { message: through(".calavera/state.json", ".agents/skills/calavera") },
        target,
      );
    }
  });
});

test("a folder beside a replaced folder whose name starts the same is not refused", async () => {
  await inProject(async ({ project }) => {
    await mkdir(join(project, ".agents", "skills", "calavera-notes"), { recursive: true });
    await symlink(".agents/skills/calavera-notes/AGENTS.md", join(project, "AGENTS.md"));
    await refuseFileLinksOutsideProject(["AGENTS.md"], {
      replacedFolders: [".agents/skills/calavera"],
    });
  });
});

// macOS finds the same entry under any letter case, so the spelling does not hide the file.
test("a link to another file the run writes is refused in any letter case", async () => {
  await inProject(async ({ project }) => {
    await symlink(".CodeRabbit.yaml", join(project, "AGENTS.md"));
    await assert.rejects(
      refuseFileLinksOutsideProject(["AGENTS.md", ".coderabbit.yaml"], { replacedFolders: [] }),
      { message: through("AGENTS.md", ".coderabbit.yaml") },
    );
  });
});

test("a link that the walk follows records the folders a `..` reaches", async () => {
  await inProject(async ({ project }) => {
    await mkdir(join(project, ".agents", "skills", "calavera", "agents"), { recursive: true });
    await mkdir(join(project, "deep", "1"), { recursive: true });
    await symlink(
      "../../../../deep/1",
      join(project, ".agents", "skills", "calavera", "agents", "x"),
    );
    // `x/..` is deep, reached through a link inside the replaced folder.
    await symlink(".agents/skills/calavera/agents/x/../AGENTS.md", join(project, "AGENTS.md"));
    await assert.rejects(
      refuseFileLinksOutsideProject(["AGENTS.md"], {
        replacedFolders: [".agents/skills/calavera"],
      }),
      { message: through("AGENTS.md", ".agents/skills/calavera") },
    );
  });
});

test("a replaced folder that holds no link, or does not exist, is not refused", async () => {
  await inProject(async ({ project }) => {
    await refuseLinksInsideReplacedFolder(".agents/skills/calavera");
    await mkdir(join(project, ".agents", "skills", "calavera", "agents"), { recursive: true });
    await writeFile(join(project, ".agents", "skills", "calavera", "agents", "openai.yaml"), "a\n");
    await refuseLinksInsideReplacedFolder(".agents/skills/calavera");
  });
});

test("a link anywhere inside a replaced folder is refused", async () => {
  await inProject(async ({ project, outside }) => {
    const agents = join(project, ".agents", "skills", "calavera", "agents");
    await mkdir(agents, { recursive: true });
    await symlink(outside, join(agents, "deep"));
    await assert.rejects(refuseLinksInsideReplacedFolder(".agents/skills/calavera"), {
      message:
        "Calavera does not replace .agents/skills/calavera while it holds the symbolic link .agents/skills/calavera/agents/deep, because the copy removes that link, so a path through it would lead somewhere else partway through the run. Remove .agents/skills/calavera/agents/deep, then run the command again.",
    });
  });
});

test("an error other than a missing replaced folder is not hidden", async () => {
  await inProject(async ({ project }) => {
    await mkdir(join(project, ".agents", "skills"), { recursive: true });
    await writeFile(join(project, ".agents", "skills", "calavera"), "a file\n");
    await assert.rejects(refuseLinksInsideReplacedFolder(".agents/skills/calavera"), {
      code: "ENOTDIR",
    });
  });
});

// A file the run only reads may link outside the project, but not to or through a path the run
// writes, because its text decides what the run writes.
test("a link among the files the run reads is refused only when it passes a path the run writes", async () => {
  await inProject(async ({ project, outside }) => {
    await writeFile(join(outside, "AGENTS.md"), "# Root guidance\n");
    await symlink(join(outside, "AGENTS.md"), join(project, "AGENTS.md"));
    await symlink(join(outside, "missing", "x.md"), join(project, "AGENTS.calavera.md"));
    const options = { replacedFolders: [], readFiles: ["AGENTS.md", "AGENTS.calavera.md"] };
    await refuseFileLinksOutsideProject([".coderabbit.yaml"], options);

    await rm(join(project, "AGENTS.md"));
    await symlink(".coderabbit.yaml", join(project, "AGENTS.md"));
    await assert.rejects(refuseFileLinksOutsideProject([".coderabbit.yaml"], options), {
      message: through("AGENTS.md", ".coderabbit.yaml"),
    });
    // A file the run reads that is not a link, or is missing, holds no chain to check.
    await writeFile(join(project, "CLAUDE.md"), "# Guidance\n");
    await refuseFileLinksOutsideProject([".calavera/state.json"], {
      replacedFolders: [],
      readFiles: ["CLAUDE.md", "missing.md"],
    });
    // Without `replacedFolders`, only the files the run writes are checked.
    await refuseFileLinksOutsideProject([".coderabbit.yaml"], { readFiles: ["AGENTS.md"] });
  });
});

// A folder that the run creates on the way to a file it writes is a folder once the run has
// created it, so a link that leads to one is refused, but a chain may pass through one.
test("a link to a folder the run creates is refused, and a chain through one is followed", async () => {
  await inProject(async ({ project }) => {
    await mkdir(join(project, ".agents", "docs"), { recursive: true });
    await symlink(".agents/calavera", join(project, "AGENTS.md"));
    const options = { replacedFolders: [".agents/skills/calavera"] };
    await assert.rejects(
      refuseFileLinksOutsideProject(["AGENTS.md", ".agents/calavera/mcp.md"], options),
      { message: through("AGENTS.md", ".agents/calavera") },
    );
    // .agents exists, so a link to it is refused as a folder; .agents/skills does not yet.
    for (const folder of [".agents/skills"]) {
      await rm(join(project, "AGENTS.md"));
      await symlink(folder, join(project, "AGENTS.md"));
      await assert.rejects(refuseFileLinksOutsideProject(["AGENTS.md"], options), {
        message: through("AGENTS.md", folder),
      });
    }
    await rm(join(project, "AGENTS.md"));
    await symlink(".agents/docs/AGENTS.md", join(project, "AGENTS.md"));
    await refuseFileLinksOutsideProject(["AGENTS.md", ".agents/calavera/mcp.md"], options);
  });
});

test("a file the run writes that is a folder is refused only when the whole run is checked", async () => {
  await inProject(async ({ project }) => {
    await mkdir(join(project, ".agents", "calavera", "mcp.md"), { recursive: true });
    await writeFile(join(project, "AGENTS.md"), "# Guidance\n");
    await refuseFileLinksOutsideProject([".agents/calavera/mcp.md"]);
    await assert.rejects(
      refuseFileLinksOutsideProject(["AGENTS.md", ".agents/calavera/mcp.md"], {
        replacedFolders: [],
      }),
      {
        message:
          "Calavera cannot write .agents/calavera/mcp.md, because it is not a regular file. Move it away, then run the command again.",
      },
    );
  });
});
