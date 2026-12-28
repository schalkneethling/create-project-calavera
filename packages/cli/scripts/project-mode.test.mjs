// @ts-check
// Issue #1604, ADR-0035, Decisions 1, 2, and 9: whether Calavera manages a project. A wrong "not
// managed" makes a later apply delete a project's records, so each rule has a row of its own.
import assert from "node:assert/strict";
import { chmod, mkdir, mkdtempDisposable, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import test from "node:test";

import { findProjectMode } from "../src/project-mode.js";
import { normalizeState } from "../src/state.js";
import { findProjectFolders } from "../src/workspace-folders.js";

const STATE = ".calavera/state.json";
const LOCK = ".calavera/artifacts.lock.json";
const JOURNAL = ".calavera/artifact-transaction.json";

const MANAGED = { managed: true };
const NOT_MANAGED = { managed: false };
/** What `--init` records in a project that no apply ran in. */
const BASE_SKILL = {
  type: "skill",
  name: "calavera",
  source: "skills/calavera",
  path: ".agents/skills/calavera",
  hash: "a",
};
const CODE_REVIEW = {
  type: "skill",
  name: "code-review",
  source: "skills/code-review",
  path: ".agents/skills/code-review",
  hash: "debe05a",
};
const LOCK_WITH_ENTRY = { schemaVersion: 1, artifacts: [{ id: "skill-code-review" }] };
const EMPTY_LOCK = { schemaVersion: 1, artifacts: [] };
/** Why this system has no file that a test can make unreadable, or an empty string. */
const NO_PERMISSIONS =
  process.platform === "win32" || process.getuid?.() === 0 ? "needs POSIX permissions" : "";
const HALF_FILE = '{ "version": 1,';

/**
 * Creates `files` in a new folder, a string as it is and anything else as JSON, and calls `callback`
 * with the folder's real path.
 *
 * @param {Record<string, unknown>} files
 * @param {(root: string) => Promise<void>} callback
 */
async function inProject(files, callback) {
  await using holder = await mkdtempDisposable(join(tmpdir(), "calavera-project-mode-"));
  const root = await realpath(holder.path);
  for (const [path, contents] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(
      join(root, path),
      typeof contents === "string" ? contents : JSON.stringify(contents),
    );
  }
  await callback(root);
}

/**
 * The mode as one line, `mode (reason) folder`, with the folder relative to `root`.
 *
 * @param {string} root
 * @param {string} [start]
 * @param {{ createsManifest?: boolean }} [options]
 */
async function modeOf(root, start = ".", options) {
  const { mode, reason, directory } = await findProjectMode(join(root, start), options);
  return `${mode} (${reason}) ${relative(root, directory) || "."}`;
}

/** @type {[name: string, files: Record<string, unknown>, expected: string][]} */
const FOLDERS = [
  ["nothing of Calavera's", { "package.json": {} }, "not-managed (no-record)"],
  ["a recipe alone", { "calavera.config.json": {} }, "not-managed (no-record)"],
  [
    "a pending transaction beside a recorded mode",
    { [JOURNAL]: {}, [STATE]: MANAGED },
    "unknown (pending-transaction)",
  ],
  ["a state that is half a file", { [STATE]: HALF_FILE }, "unknown (unreadable)"],
  ["an empty state file", { [STATE]: "" }, "unknown (unreadable)"],
  ["a state that is not an object", { [STATE]: "null" }, "unknown (unreadable)"],
  ["a mode that is not a boolean", { [STATE]: { managed: "yes" } }, "unknown (unreadable)"],
  ["a recorded true", { [STATE]: MANAGED }, "managed (recorded)"],
  [
    "a recorded true with a lock that holds a merge conflict",
    { [STATE]: MANAGED, [LOCK]: "<<<<<<< HEAD" },
    "managed (recorded)",
  ],
  [
    "a recorded false, although a failed run left a profile, tooling, and a lock entry",
    {
      [STATE]: { ...NOT_MANAGED, profile: "minimal", integrations: ["editorconfig"] },
      [LOCK]: LOCK_WITH_ENTRY,
    },
    "not-managed (recorded)",
  ],
  ["a profile", { [STATE]: { profile: "minimal" } }, "managed (profile)"],
  ["an integration", { [STATE]: { integrations: ["varlock"] } }, "managed (tooling)"],
  [
    "a managed file",
    { [STATE]: { managedFiles: [{ path: ".editorconfig" }] } },
    "managed (tooling)",
  ],
  [
    "a managed file in the list of an early release",
    { [STATE]: { files: ["a"] } },
    "managed (tooling)",
  ],
  [
    "an artifact beside the base skill",
    { [STATE]: { aiArtifacts: [BASE_SKILL, CODE_REVIEW] } },
    "managed (tooling)",
  ],
  [
    "a bootstrap alone",
    { [STATE]: { aiArtifacts: [BASE_SKILL] }, "calavera.config.json": {} },
    "not-managed (no-record)",
  ],
  [
    "a bootstrap alone on Windows",
    { [STATE]: { aiArtifacts: [{ ...BASE_SKILL, path: ".agents\\skills\\calavera" }] } },
    "not-managed (no-record)",
  ],
  ["a lock that cannot be parsed", { [LOCK]: HALF_FILE }, "unknown (unreadable)"],
  ["a lock without a list", { [LOCK]: { artifacts: {} } }, "unknown (unreadable)"],
  ["a lock that is not an object", { [LOCK]: "null" }, "unknown (unreadable)"],
  ["a lock with an entry", { [LOCK]: LOCK_WITH_ENTRY }, "managed (lock-entry)"],
  [
    "a bootstrap and a lock with an entry",
    { [STATE]: { aiArtifacts: [BASE_SKILL] }, [LOCK]: LOCK_WITH_ENTRY },
    "managed (lock-entry)",
  ],
  [
    "a lock with an entry that apply would refuse",
    { [LOCK]: { schemaVersion: 1, artifacts: [{}] } },
    "managed (lock-entry)",
  ],
  ["an empty lock", { [LOCK]: EMPTY_LOCK }, "not-managed (no-record)"],
];

for (const [name, files, expected] of FOLDERS) {
  test(`a folder with ${name} is ${expected}`, async () => {
    await inProject(files, async (root) => {
      assert.equal(await modeOf(root), `${expected} .`);
    });
  });
}

for (const path of [STATE, LOCK, JOURNAL]) {
  test(`a dangling link at ${path} is not a missing file`, async () => {
    await inProject({ "package.json": {} }, async (root) => {
      await mkdir(join(root, ".calavera"));
      await symlink("nowhere.json", join(root, path));
      const reason = path === JOURNAL ? "pending-transaction" : "unreadable";
      assert.equal(await modeOf(root), `unknown (${reason}) .`);
    });
  });
}

test("the cause of an unknown mode names the lock or the link that cannot be read", async () => {
  await inProject({ [LOCK]: { artifacts: {} } }, async (root) => {
    const { cause } = await findProjectMode(root);
    assert.match(String(cause), /artifacts\.lock\.json is not a valid artifact lock/);
  });
  await inProject({ "package.json": {}, "elsewhere/state.json": MANAGED }, async (root) => {
    await symlink("elsewhere", join(root, ".calavera"));
    const { cause } = await findProjectMode(root);
    assert.match(String(cause), /\.calavera is a symbolic link/);
  });
});

test("a state without read permission leaves the mode unknown, and keeps the cause", async (t) => {
  if (NO_PERMISSIONS) return t.skip(NO_PERMISSIONS);
  await inProject({ [STATE]: MANAGED }, async (root) => {
    await chmod(join(root, STATE), 0o000);
    const { cause } = await findProjectMode(root);
    assert.equal(/** @type {NodeJS.ErrnoException} */ (cause).code, "EACCES");
    assert.equal(await modeOf(root), "unknown (unreadable) .");
  });
});

test("Calavera reads no mode through a link at .calavera", async () => {
  await inProject({ "elsewhere/state.json": MANAGED }, async (root) => {
    await symlink("elsewhere", join(root, ".calavera"));
    assert.equal(await modeOf(root), "unknown (unreadable) .");
  });
});

// ADR-0035, Decision 9. The first two states are what the releases wrote, copied from a run of each.
/** @type {[name: string, files: Record<string, unknown>, expected: string][]} */
const EARLIER_RELEASES = [
  [
    "2.0.6 with a recipe that names no profile",
    {
      [STATE]: {
        version: 1,
        integrations: ["editorconfig"],
        files: [".editorconfig"],
        managedFiles: [{ path: ".editorconfig", hash: "3a15156" }],
        aiArtifacts: [],
      },
    },
    "managed (tooling)",
  ],
  [
    "2.4.0 with a recipe that selects only an artifact in the src form",
    {
      [STATE]: {
        version: 1,
        integrations: [],
        files: [],
        managedFiles: [],
        aiArtifacts: [CODE_REVIEW],
      },
    },
    "managed (tooling)",
  ],
  [
    "2.4.0 with a recipe that selects only the base skill",
    {
      [STATE]: {
        version: 1,
        integrations: [],
        files: [],
        managedFiles: [],
        aiArtifacts: [BASE_SKILL],
      },
    },
    "not-managed (no-record)",
  ],
  [
    "7.2.0 whose artifact was installed, deselected, and dropped from the lock",
    { [STATE]: { version: 1, aiArtifacts: [CODE_REVIEW] }, [LOCK]: EMPTY_LOCK },
    "managed (tooling)",
  ],
  [
    "7.2.0, which eject --yes left with its lock",
    { [LOCK]: LOCK_WITH_ENTRY },
    "managed (lock-entry)",
  ],
  [
    "7.2.0 in a clone without the state and the lock",
    { "calavera.config.json": {} },
    "not-managed (no-record)",
  ],
];

for (const [name, files, expected] of EARLIER_RELEASES) {
  test(`a project from ${name} is ${expected}`, async () => {
    await inProject(files, async (root) => {
      assert.equal(await modeOf(root), `${expected} .`);
    });
  });
}

/** A workspace with the members `packages/a` and `packages/b`. */
const WORKSPACE = {
  "package.json": { workspaces: ["packages/*"] },
  "packages/a/package.json": {},
  "packages/b/package.json": {},
};

/** @type {[name: string, files: Record<string, unknown>, start: string, expected: string][]} */
const WORKSPACES = [
  ["no record", {}, ".", "not-managed (no-record) ."],
  ["a managed member", { [`packages/b/${STATE}`]: MANAGED }, ".", "managed (recorded) packages/b"],
  [
    "a managed member, from the other member",
    { [`packages/b/${STATE}`]: MANAGED },
    "packages/a",
    "managed (recorded) packages/b",
  ],
  ["a managed root", { [STATE]: MANAGED }, "packages/a", "managed (recorded) ."],
  [
    "a managed member beside a recorded false in the run's folder",
    { [STATE]: NOT_MANAGED, [`packages/a/${STATE}`]: MANAGED },
    ".",
    "managed (recorded) packages/a",
  ],
  [
    "a managed member beside one that cannot be read",
    { [`packages/a/${LOCK}`]: HALF_FILE, [`packages/b/${STATE}`]: MANAGED },
    ".",
    "managed (recorded) packages/b",
  ],
  [
    "a managed member beside a pending transaction in the run's folder",
    { [JOURNAL]: {}, [`packages/b/${STATE}`]: MANAGED },
    ".",
    "managed (recorded) packages/b",
  ],
  [
    "a member whose lock cannot be read",
    { [`packages/a/${LOCK}`]: HALF_FILE },
    ".",
    "unknown (unreadable) packages/a",
  ],
  [
    "a member with a pending transaction",
    { [`packages/a/${JOURNAL}`]: {} },
    "packages/b",
    "unknown (pending-transaction) packages/a",
  ],
  [
    "a managed folder that no pattern names",
    { [`examples/demo/${STATE}`]: MANAGED, "examples/demo/package.json": {} },
    ".",
    "not-managed (no-record) .",
  ],
  [
    "a managed submodule",
    { "packages/a/.git": "gitdir: ../../.git/modules/a", [`packages/a/${STATE}`]: MANAGED },
    ".",
    "not-managed (no-record) .",
  ],
  [
    "a pnpm-workspace.yaml that does not parse",
    { "pnpm-workspace.yaml": "packages: [" },
    ".",
    "unknown (unreadable) .",
  ],
  [
    "a pnpm-workspace.yaml that does not parse, above a managed folder",
    { "pnpm-workspace.yaml": "packages: [", [`packages/a/${STATE}`]: MANAGED },
    "packages/a",
    "managed (recorded) packages/a",
  ],
];

for (const [name, files, start, expected] of WORKSPACES) {
  test(`a workspace with ${name} is ${expected}`, async () => {
    await inProject({ ...WORKSPACE, ".git/HEAD": "", ...files }, async (root) => {
      assert.equal(await modeOf(root, start), expected);
    });
  });
}

test("a linked .calavera in a member leaves the mode of the workspace unknown", async () => {
  await inProject({ ...WORKSPACE, "elsewhere/x": "" }, async (root) => {
    await symlink("../../elsewhere", join(root, "packages/a/.calavera"));
    assert.equal(await modeOf(root), "unknown (unreadable) packages/a");
  });
});

for (const [folder, mode] of /** @type {const} */ ([
  ["packages/b", 0o000],
  ["packages/b", 0o444],
  ["packages", 0o000],
  ["packages", 0o111],
  // Its names can be listed, but nothing below it can be reached.
  ["packages", 0o444],
])) {
  test(`a workspace with ${folder} at mode ${mode.toString(8).padStart(3, "0")} is unknown, because a managed member can be in it`, async (t) => {
    if (NO_PERMISSIONS) return t.skip(NO_PERMISSIONS);
    await inProject({ ...WORKSPACE, [`packages/b/${STATE}`]: MANAGED }, async (root) => {
      const path = join(root, folder);
      await chmod(path, mode);
      try {
        assert.equal(await modeOf(root), "unknown (unreadable) .");
        const { cause } = await findProjectMode(root);
        assert.ok(cause instanceof Error);
        assert.ok(cause.message.includes(`${path} cannot be read`), cause.message);
        assert.equal(/** @type {NodeJS.ErrnoException} */ (cause.cause).code, "EACCES");
      } finally {
        await chmod(path, 0o755);
      }
    });
  });
}

test("a folder in the middle of a pattern that can be listed but not entered is the one that is named", async (t) => {
  if (NO_PERMISSIONS) return t.skip(NO_PERMISSIONS);
  const files = {
    "package.json": { workspaces: ["groups/*/apps/*"] },
    "groups/one/apps/a/package.json": {},
    [`groups/one/apps/a/${STATE}`]: MANAGED,
    "groups/two/apps/b/package.json": {},
  };
  await inProject(files, async (root) => {
    for (const locked of ["groups", "groups/one", "groups/one/apps"]) {
      const path = join(root, locked);
      await chmod(path, 0o444);
      try {
        const { unreadableFolders } = await findProjectFolders(root);
        assert.deepEqual(
          unreadableFolders.map(({ message }) => message.match(/because (.+) cannot be read/)?.[1]),
          [path],
        );
        assert.equal(await modeOf(root), "unknown (unreadable) .");
      } finally {
        await chmod(path, 0o755);
      }
    }
  });
});

test("a member whose repository cannot be told makes the mode unknown, and is no member", async (t) => {
  if (NO_PERMISSIONS) return t.skip(NO_PERMISSIONS);
  const files = { ...WORKSPACE, "locked/git": "", [`packages/b/${STATE}`]: MANAGED };
  await inProject(files, async (root) => {
    await symlink("../../locked/git", join(root, "packages/b/.git"));
    await chmod(join(root, "locked"), 0o000);
    try {
      const { folders, unreadableFolders } = await findProjectFolders(root);
      assert.deepEqual(folders, [join(root, "packages/a"), root]);
      assert.deepEqual(
        unreadableFolders.map(({ cause }) => /** @type {NodeJS.ErrnoException} */ (cause).code),
        ["EACCES"],
      );
      assert.equal(await modeOf(root), "unknown (unreadable) .");
    } finally {
      await chmod(join(root, "locked"), 0o755);
    }
  });
});

test("a folder whose own repository cannot be told has an unknown mode, and the cause names the path", async (t) => {
  if (NO_PERMISSIONS) return t.skip(NO_PERMISSIONS);
  await inProject({ "project/package.json": {}, "locked/git": "" }, async (top) => {
    await symlink("../locked/git", join(top, "project/.git"));
    await chmod(join(top, "locked"), 0o000);
    try {
      const { mode, reason, directory, cause } = await findProjectMode(join(top, "project"));
      assert.deepEqual(
        { mode, reason, directory },
        { mode: "unknown", reason: "unreadable", directory: join(top, "project") },
      );
      assert.match(/** @type {Error} */ (cause).message, /^EACCES.*project\/\.git/);
    } finally {
      await chmod(join(top, "locked"), 0o755);
    }
  });
});

/** @type {[name: string, start: string, locked: string, files: Record<string, unknown>][]} */
const FOLDERS_THAT_HIDE_NO_MEMBER = [
  [
    "in a clone that has a repository of its own",
    ".",
    "packages/clone/locked",
    {
      "package.json": { workspaces: ["packages/*/*"] },
      ".git/HEAD": "",
      "packages/clone/.git/HEAD": "",
      "packages/clone/locked/package.json": {},
    },
  ],
  [
    "of a workspace above that does not list the project",
    "standalone",
    "packages/locked",
    {
      "package.json": { workspaces: ["packages/*"] },
      "packages/locked/package.json": {},
      "standalone/package.json": {},
    },
  ],
];

// Review of pull request 1624.
for (const [name, start, locked, files] of FOLDERS_THAT_HIDE_NO_MEMBER) {
  test(`an unreadable folder ${name} changes nothing`, async (t) => {
    if (NO_PERMISSIONS) return t.skip(NO_PERMISSIONS);
    await inProject(files, async (root) => {
      await chmod(join(root, locked), 0o000);
      try {
        assert.equal(await modeOf(root, start), `not-managed (no-record) ${start}`);
      } finally {
        await chmod(join(root, locked), 0o755);
      }
    });
  });
}

test("an unreadable folder on the way from a workspace above to the project counts", async (t) => {
  if (NO_PERMISSIONS) return t.skip(NO_PERMISSIONS);
  const files = { "package.json": { workspaces: ["packages/*"] }, "packages/a/package.json": {} };
  await inProject(files, async (root) => {
    // It can be entered but not listed, so the search from the workspace root does not see the project.
    await chmod(join(root, "packages"), 0o111);
    try {
      assert.equal(await modeOf(root, "packages/a"), "unknown (unreadable) packages/a");
    } finally {
      await chmod(join(root, "packages"), 0o755);
    }
  });
});

test("an unreadable folder counts too when the pattern names it in braces", async (t) => {
  if (NO_PERMISSIONS) return t.skip(NO_PERMISSIONS);
  const files = {
    ...WORKSPACE,
    "package.json": { workspaces: ["{apps/{x,y},packages/b}"] },
    [`packages/b/${STATE}`]: MANAGED,
  };
  await inProject(files, async (root) => {
    assert.equal(await modeOf(root), "managed (recorded) packages/b");
    await chmod(join(root, "packages"), 0o000);
    try {
      assert.equal(await modeOf(root), "unknown (unreadable) .");
    } finally {
      await chmod(join(root, "packages"), 0o755);
    }
  });
});

test("an unreadable folder outside the workspace root changes nothing, although a pattern names it", async (t) => {
  if (NO_PERMISSIONS) return t.skip(NO_PERMISSIONS);
  const files = {
    "root/package.json": { workspaces: ["../beside", "linked/*"] },
    "beside/package.json": {},
    "elsewhere/x/package.json": {},
  };
  await inProject(files, async (top) => {
    await symlink("../elsewhere", join(top, "root/linked"));
    const paths = [join(top, "beside"), join(top, "elsewhere/x")];
    for (const path of paths) await chmod(path, 0o000);
    try {
      assert.equal(await modeOf(top, "root"), "not-managed (no-record) root");
    } finally {
      for (const path of paths) await chmod(path, 0o755);
    }
  });
});

test("an unreadable file, and an unreadable folder that is excluded or that no pattern reaches, change nothing", async (t) => {
  if (NO_PERMISSIONS) return t.skip(NO_PERMISSIONS);
  const files = {
    ...WORKSPACE,
    "package.json": { workspaces: ["packages/*", "!packages/b"] },
    "data/x": "",
    "packages/notes.txt": "",
  };
  await inProject(files, async (root) => {
    const paths = [join(root, "packages/b"), join(root, "data"), join(root, "packages/notes.txt")];
    for (const path of paths) await chmod(path, 0o000);
    try {
      assert.equal(await modeOf(root), "not-managed (no-record) .");
    } finally {
      for (const path of paths) await chmod(path, 0o755);
    }
  });
});

test("a workspace file that cannot be parsed is the cause of an unknown mode", async () => {
  await inProject({ "pnpm-workspace.yaml": "packages: [" }, async (root) => {
    const { cause } = await findProjectMode(root);
    assert.match(String(cause), /pnpm-workspace\.yaml cannot be read or parsed/);
  });
});

test("a folder that gets its package.json from the run belongs to the workspace that matches it", async () => {
  await inProject({ ...WORKSPACE, [STATE]: MANAGED }, async (root) => {
    await mkdir(join(root, "packages/new"));
    assert.equal(await modeOf(root, "packages/new"), "not-managed (no-record) packages/new");
    assert.equal(
      await modeOf(root, "packages/new", { createsManifest: true }),
      "managed (recorded) .",
    );
  });
});

test("the state keeps a recorded mode, and refuses one that is not a boolean", () => {
  for (const managed of [true, false, undefined]) {
    assert.equal(normalizeState({ managed }).managed, managed);
  }
  for (const managed of ["yes", null, 1, {}]) {
    assert.throws(
      () => normalizeState({ managed }),
      /managed in \.calavera\/state\.json must be true or false\. Restore the file/,
    );
  }
});
