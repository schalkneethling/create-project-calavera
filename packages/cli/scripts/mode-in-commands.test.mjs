// ADR-0035, Decisions 4, 7, and 8 (#1604): what each command and tool does in a project that Calavera
// manages, in one that it does not manage, and in one where it cannot tell. project-mode.test.mjs
// covers how the mode is found, and footprint-cleanup.test.mjs what apply removes at its end.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtempDisposable,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { runArtifactCommand } from "../src/artifact-lifecycle.js";
import { applyRecipeObject } from "../src/index.js";
import { callMcpTool } from "../src/mcp.js";
import { readRecipeText } from "../src/mode-stops.js";
import { buildRecipe } from "../src/recipe.js";
import { textHash } from "../src/utils/hash.js";
import { isCalaveraMcpEntry, pinsUnpublishedVersion } from "../src/utils/mcp-config.js";
import { stubRegistry } from "./artifact-registry-stub.mjs";
import {
  APPLY_PLAN_PATH,
  TRANSIENT_IGNORE_PATH,
  snapshotDirectory,
  startManaged,
} from "./project-snapshot.mjs";

const cliPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const RECIPE = "calavera.config.json";
const STATE = ".calavera/state.json";
const GOAL = "skill-project-goal";
/** A folder of the workspace whose state cannot be read, so it could be managed. */
const BROKEN = join("packages/a", STATE);

/** @param {unknown} value */
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const recipe = buildRecipe("minimal", ["editorconfig", "knip"], "npm");
const withSkill = { ...recipe, ai: [{ id: GOAL }] };
const registry = () => stubRegistry(new Map([[GOAL, "0.1.0"]]));

/** @param {string} path */
const exists = (path) =>
  lstat(path).then(
    () => true,
    () => false,
  );

/**
 * Runs `callback` in a new project that holds `files`. A path that starts with `../` is beside it.
 *
 * @param {Record<string, string>} files
 * @param {(root: string) => Promise<void>} callback
 */
async function inProject(files, callback) {
  await using outer = await mkdtempDisposable(join(tmpdir(), "calavera-mode-"));
  const root = join(await realpath(outer.path), "project");
  await mkdir(root);
  const originalDirectory = process.cwd();
  process.chdir(root);
  try {
    const all = { "package.json": json({ name: "mode", scripts: {} }), ...files };
    for (const [path, contents] of Object.entries(all)) {
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, contents);
    }
    await callback(root);
  } finally {
    process.chdir(originalDirectory);
  }
}

const UNKNOWN = {
  "package.json": json({ name: "root", workspaces: ["packages/*"], scripts: {} }),
  "packages/a/package.json": json({ name: "a" }),
  [BROKEN]: "{ cut off",
};

/** @param {string[]} args */
function cli(...args) {
  const { status, stdout, stderr } = spawnSync(process.execPath, [cliPath, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { status, stdout, output: `${stdout}${stderr}` };
}

const ONLY_IN_MANAGED = [
  ["update", "--yes"],
  ["update", "--dry-run"],
  ["artifacts", "install"],
  ["artifacts", "install", "--dry-run"],
  ["artifacts", "update", "--all"],
  ["artifacts", "update", "--all", "--dry-run"],
  ["artifacts", "update", GOAL],
  ["artifacts", "migrate"],
  ["artifacts", "migrate", "--dry-run"],
];

for (const args of ONLY_IN_MANAGED) {
  const name = args.filter((arg) => arg !== "--yes").join(" ");
  test(`${name} stops in a project that Calavera does not manage, and names apply and --managed --new`, async () => {
    await inProject({ [RECIPE]: json(withSkill) }, async () => {
      const before = await snapshotDirectory();
      const { status, output } = cli(...args);
      assert.equal(status, 1, output);
      const command = args[0] === "update" ? "update" : args.slice(0, 2).join(" ");
      assert.ok(
        output.includes(
          `${command} works only in a project that Calavera manages, and Calavera does not manage this one, so it stopped before writing anything.`,
        ),
        output,
      );
      assert.match(output, /run npm create project-calavera apply -- --dry-run, and then apply/);
      assert.match(output, /with --managed --new/);
      assert.deepEqual(await snapshotDirectory(), before);
    });
  });
}

for (const args of [
  ...ONLY_IN_MANAGED,
  ["apply", "--yes"],
  ["apply", "--dry-run"],
  ["init", "--apply", "--yes"],
  ["init", "--apply", "--yes", "--dry-run"],
  ["--init", "--yes", "--mcp-harness", "skip"],
  ["clean", "--yes"],
  ["clean", "--dry-run"],
]) {
  test(`${args.join(" ")} stops when Calavera cannot tell whether it manages the project`, async () => {
    // init has no recipe to compare with, so the first thing it could write is the recipe.
    const files = args[0] === "init" ? UNKNOWN : { ...UNKNOWN, [RECIPE]: json(withSkill) };
    await inProject(files, async (root) => {
      const before = await snapshotDirectory();
      const { status, output } = cli(...args);
      assert.equal(status, 1, output);
      assert.match(output, /stopped before writing anything/);
      assert.match(output, /cannot tell whether it manages this project/);
      assert.ok(output.includes(join(root, "packages/a")), output);
      assert.match(output, /Do not delete a state or a lock file instead/);
      assert.match(output, /and then \S.* again\./);
      assert.deepEqual(await snapshotDirectory(), before);
    });
  });
}

test("init writes only the recipe, also when Calavera cannot tell whether it manages the project", async () => {
  await inProject(UNKNOWN, async () => {
    const before = await snapshotDirectory();
    assert.equal(cli("init", "--yes").status, 0);
    const { [RECIPE]: written, ...rest } = await snapshotDirectory();
    assert.ok(written);
    assert.deepEqual(rest, before);
  });
});

test("the tools that apply stop when Calavera cannot tell whether it manages the project", async () => {
  await inProject(UNKNOWN, async () => {
    const before = await snapshotDirectory();
    for (const tool of ["dry_run_apply", "apply_recipe"]) {
      await assert.rejects(
        callMcpTool(tool, { recipe: withSkill }, registry()),
        /stopped before writing anything.*cannot tell whether it manages this project/s,
      );
    }
    assert.deepEqual(await snapshotDirectory(), before);
  });
});

test("inspect_project and artifact_status report the mode, and the folder that decided it", async () => {
  const report = async () => {
    const inspected = await callMcpTool("inspect_project", { recipe });
    const status = await callMcpTool("artifact_status", {});
    for (const key of ["managed", "managedBy"]) assert.equal(status[key], inspected[key], key);
    return {
      managed: inspected.managed,
      managedBy: inspected.managedBy,
      warnings: inspected.findings
        .filter((/** @type {{ kind: string }} */ { kind }) => kind === "project-mode-unknown")
        .map((/** @type {{ severity: string }} */ { severity }) => severity),
    };
  };
  await inProject({ [RECIPE]: json(recipe) }, async () => {
    assert.deepEqual(await report(), { managed: false, managedBy: undefined, warnings: [] });
    await startManaged();
    assert.deepEqual(await report(), { managed: true, managedBy: undefined, warnings: [] });
  });
  await inProject({ ...UNKNOWN, [RECIPE]: json(recipe) }, async (root) => {
    assert.deepEqual(await report(), {
      managed: null,
      managedBy: undefined,
      warnings: ["warning"],
    });
    await writeFile(BROKEN, json({ version: 1, managed: true }));
    assert.deepEqual(await report(), {
      managed: true,
      managedBy: join(root, "packages/a"),
      warnings: [],
    });
  });
});

test("--check-updates writes into the project only when Calavera manages it", async () => {
  const applied = { version: 1, profile: "minimal" };
  for (const [name, files, writes] of /** @type {[string, Record<string, string>, boolean][]} */ ([
    ["managed", { [STATE]: json(applied) }, true],
    ["an unfinished run", { [STATE]: json({ ...applied, managed: false }) }, false],
    ["unknown", UNKNOWN, false],
  ])) {
    for (const artifactAction of ["status", "doctor"]) {
      await inProject({ [RECIPE]: json(withSkill), ...files }, async () => {
        const before = await snapshotDirectory();
        const options = { config: RECIPE, dryRun: false, checkUpdates: true, artifactAction };
        const { artifacts } = await runArtifactCommand(
          /** @type {any} */ (options),
          /** @type {any} */ (registry()),
        );
        assert.equal(artifacts[0]?.latestVersion, "0.1.0", name);
        const after = await snapshotDirectory();
        if (writes) assert.ok(Object.hasOwn(after, ".gitignore"), name);
        else assert.deepEqual(after, before, name);
      });
    }
  }
});

test("a new project through the CLI: the tooling stays, and everything of Calavera's goes", async () => {
  await inProject({ "AGENTS.md": "# Mine\n" }, async () => {
    for (const args of [
      ["--init", "--yes", "--mcp-harness", "claude-code"],
      ["init", "--yes", "--integrations", "editorconfig,knip"],
    ]) {
      const { status, output } = cli(...args);
      assert.equal(status, 0, output);
    }
    const before = await snapshotDirectory();
    const preview = cli("apply", "--dry-run", "--no-install");
    assert.equal(preview.status, 0, preview.output);
    const paths = [RECIPE, "CALAVERA.md", "AGENTS.md", ".mcp.json", STATE];
    const [, cleanup = ""] = preview.stdout.split("\nCleanup:\n");
    for (const path of paths) assert.ok(cleanup.includes(path), `${path} in:\n${cleanup}`);
    const afterPreview = await snapshotDirectory();
    for (const path of Object.keys(afterPreview)) {
      if (path.startsWith(".calavera/tmp/")) delete afterPreview[path];
    }
    assert.deepEqual(afterPreview, before);
    assert.match(preview.stdout, /Would write \.editorconfig$/m, "Calavera owns no file here");

    assert.match(cleanup, /apply removes only Calavera's text from this file/);

    // The plan holds what the preview listed, so apply asks nothing more.
    const applied = cli("apply", "--no-install", "--json");
    assert.equal(applied.status, 0, applied.output);
    const result = JSON.parse(applied.stdout);
    assert.equal(result.managed, false);
    assert.deepEqual(
      result.removals
        .filter((/** @type {{ action?: string }} */ { action }) => action === "edit")
        .map((/** @type {{ path: string }} */ { path }) => path),
      ["AGENTS.md", ".mcp.json"],
      "these files stay, without Calavera's text",
    );
    for (const path of [RECIPE, "CALAVERA.md", ".calavera", ".agents/skills/calavera"]) {
      assert.equal(await exists(path), false, path);
    }
    assert.equal(await readFile("AGENTS.md", "utf8"), "# Mine\n");
    assert.deepEqual(JSON.parse(await readFile(".mcp.json", "utf8")), {});
    for (const path of [".editorconfig", "knip.json"]) assert.ok(await exists(path), path);
    assert.equal(JSON.parse(await readFile("package.json", "utf8")).scripts.knip, "knip");
    assert.equal(cli("eject", "--dry-run", "--json").status, 0);

    // The recipe is gone, so the next run says why and what to do, and not only ENOENT.
    for (const args of [
      ["apply"],
      ["apply", "--dry-run"],
      ["update"],
      ["artifacts", "install"],
      ["artifacts", "migrate"],
    ]) {
      const { status, output } = cli(...args);
      assert.equal(status, 1);
      assert.match(output, /There is no recipe at .*calavera\.config\.json/, args.join(" "));
      assert.match(output, /apply removes the recipe when it is done, and the tooling stays/);
      assert.match(output, /npm create project-calavera init/);
    }
  });
});

test("a project that an earlier release applied stays managed through apply and update", async () => {
  await inProject(
    { [RECIPE]: json(recipe), [STATE]: json({ version: 1, profile: "minimal" }) },
    async () => {
      for (const command of ["apply", "update"]) {
        const { status, output, stdout } = cli(command, "--yes", "--no-install", "--json");
        assert.equal(status, 0, output);
        assert.equal(JSON.parse(stdout).managed, true);
        assert.equal(JSON.parse(await readFile(STATE, "utf8")).managed, true);
        assert.ok(await exists(RECIPE));
      }
    },
  );
});

/** Makes a file of Calavera's that the cleanup cannot read, and so keeps. */
async function withUnreadableGuidance(
  /** @type {Record<string, string>} */ files,
  /** @type {() => Promise<void>} */ callback,
) {
  await inProject({ ...files, "CALAVERA.md": "# Calavera\n" }, async () => {
    await chmod("CALAVERA.md", 0o000);
    try {
      await callback();
    } finally {
      await chmod("CALAVERA.md", 0o644);
    }
  });
}

const needsModes = { skip: process.platform === "win32" || process.getuid?.() === 0 };

test(
  "a cleanup that is not finished ends apply and init --apply with status 1, after the tooling is installed",
  needsModes,
  async () => {
    for (const args of [["apply"], ["init", "--apply", "--integrations", "editorconfig,knip"]]) {
      // init composes the recipe itself.
      const files = args[0] === "apply" ? { [RECIPE]: json(recipe) } : {};
      await withUnreadableGuidance(files, async () => {
        const run = cli(...args, "--yes", "--no-install");
        assert.equal(run.status, 1, run.output);
        assert.match(run.output, /tooling is in place, but the cleanup is not finished/);
        assert.match(run.output, /CALAVERA\.md/);
        assert.ok(await exists(".editorconfig"));
        assert.equal(JSON.parse(await readFile(STATE, "utf8")).managed, false);
      });
    }
  },
);

test(
  "apply_recipe returns what an unfinished cleanup kept, and tells the caller to show it",
  needsModes,
  async () => {
    await withUnreadableGuidance({}, async () => {
      await callMcpTool("dry_run_apply", { recipe });
      const { approvalBoundary, result, configWritten } = await callMcpTool("apply_recipe", {
        recipe,
        noInstall: true,
      });
      assert.equal(configWritten, null);
      assert.deepEqual(
        result.removals
          .filter((/** @type {{ outcome: string }} */ { outcome }) => outcome !== "removed")
          .map((/** @type {{ path: string }} */ { path }) => path)
          .sort(),
        [STATE, "CALAVERA.md"],
      );
      assert.match(approvalBoundary, /not finished/);
      assert.match(approvalBoundary, /show the user each entry in removals that is kept or failed/);
    });
  },
);

test("an artifact that cannot be installed names a dry run that works in this project", async () => {
  const mine = { ".agents/skills/project-goal/SKILL.md": "my own skill\n" };
  await inProject(mine, async () => {
    const run = () => callMcpTool("dry_run_apply", { recipe: withSkill }, registry());
    await assert.rejects(run, (/** @type {Error} */ error) => {
      assert.match(error.message, /Review the install with dry_run_apply\./);
      assert.doesNotMatch(error.message, /artifacts install/);
      return true;
    });
    await startManaged();
    await assert.rejects(
      run,
      /Review the install with create-project-calavera artifacts install --dry-run\./,
    );
  });
});

test("an approval of the other mode stops apply before it writes anything", async () => {
  await inProject({}, async () => {
    const before = await snapshotDirectory();
    await assert.rejects(
      applyRecipeObject(structuredClone(recipe), {
        json: true,
        noInstall: true,
        assumeYes: true,
        approvedManaged: true,
        approvedRemovals: [],
      }),
      /dry run was made when Calavera managed this project, and it does not manage it now/,
    );
    assert.deepEqual(await snapshotDirectory(), before);
  });

  // A plan names the folder that made the workspace managed.
  const workspace = { ...UNKNOWN, [BROKEN]: json({ version: 1, managed: false }) };
  await inProject({ ...workspace, [RECIPE]: json(recipe) }, async (root) => {
    assert.equal(cli("apply", "--dry-run").status, 0);
    await writeFile(BROKEN, json({ version: 1, managed: true }));
    const { status, output } = cli("apply", "--no-install");
    assert.equal(status, 1);
    assert.ok(
      output.includes(`because it manages ${join(root, "packages/a")} in the same workspace`),
      output,
    );
  });
});

test("apply --tool reads a recipe outside a project that Calavera does not manage, and copies nothing", async () => {
  const outside = json(buildRecipe("minimal", ["editorconfig"], "npm"));
  await inProject({ "../team.json": outside, [RECIPE]: json(recipe) }, async () => {
    // A different recipe in the project would stop a managed project here.
    const run = cli(
      "apply",
      "--config",
      "../team.json",
      "--tool",
      "knip",
      "--yes",
      "--no-install",
      "--json",
    );
    assert.equal(run.status, 0, run.output);
    assert.deepEqual(JSON.parse(run.stdout).recipe.integrations, ["editorconfig", "knip"]);
    assert.ok(await exists("knip.json"));
    assert.equal(await exists(RECIPE), false, "the recipe in the project goes like any other");
    assert.equal(await readFile("../team.json", "utf8"), outside);
  });
});

test("clean in a project that Calavera does not manage removes a leftover plan, and nothing that the state lists", async () => {
  const listed = { path: ".editorconfig", hash: textHash("root = true\n") };
  await inProject(
    {
      [STATE]: json({ version: 1, managed: false, managedFiles: [listed] }),
      ".editorconfig": "root = true\n",
      ".calavera/apply-plan.json": "{}\n",
    },
    async () => {
      const { ".calavera/apply-plan.json": plan, ...rest } = await snapshotDirectory();
      assert.ok(plan);
      const { status, output } = cli("clean", "--yes");
      assert.equal(status, 0, output);
      assert.match(output, /Calavera does not manage this project/);
      assert.deepEqual(await snapshotDirectory(), rest);
    },
  );
});

test("an artifact operation that stopped in another folder of the workspace names that folder and the command", async () => {
  const { [BROKEN]: _state, ...workspace } = UNKNOWN;
  const pending = {
    ...workspace,
    [RECIPE]: json(recipe),
    "packages/a/.calavera/artifact-transaction.json": json({ version: 1 }),
  };
  await inProject(pending, async (root) => {
    const before = await snapshotDirectory();
    for (const args of [
      ["apply", "--yes"],
      ["update", "--yes"],
    ]) {
      const { status, output } = cli(...args);
      assert.equal(status, 1, output);
      assert.ok(
        output.includes(`an artifact operation stopped partway in ${join(root, "packages/a")}.`),
        output,
      );
      assert.match(output, /Run npm create project-calavera artifacts status in that folder/);
    }
    assert.deepEqual(await snapshotDirectory(), before);
  });
});

// apply_recipe takes the recipe as an object and writes it to `config`, so that path can name a file
// that is no recipe, which the cleanup would then delete as the recipe that the run wrote.
test("the tools that apply never write the recipe over a file that is not a recipe", async () => {
  const mine = '{ "compilerOptions": { "strict": true } }\n';
  await inProject({ "tsconfig.json": mine, "docs/data.json": "[]\n" }, async () => {
    const before = await snapshotDirectory();
    for (const config of ["tsconfig.json", "docs/data.json"]) {
      for (const tool of ["dry_run_apply", "apply_recipe"]) {
        await assert.rejects(
          callMcpTool(tool, { recipe, config }),
          (/** @type {Error} */ error) => {
            assert.ok(error.message.includes(`${config} is there and is not a Calavera recipe`));
            assert.match(error.message, /stopped before writing anything/);
            assert.match(error.message, /writeConfig: false/);
            return true;
          },
        );
      }
    }
    assert.deepEqual(await snapshotDirectory(), before);

    // Without the write, or at a path that is free, the same recipe applies.
    const input = { recipe, noInstall: true };
    await callMcpTool("apply_recipe", { ...input, config: "tsconfig.json", writeConfig: false });
    await callMcpTool("apply_recipe", { ...input, config: "docs/new.json" });
    assert.equal(await readFile("tsconfig.json", "utf8"), mine);
    assert.equal(await exists("docs/new.json"), false);
  });

  // A recipe that is there may be written over, once a dry run listed it. So may a default recipe
  // that cannot be read, because apply removes calavera.config.json by its name.
  const team = { version: recipe.version, integrations: ["editorconfig"] };
  const onlyAi = { version: recipe.version, ai: [] };
  for (const [config, there] of /** @type {[string, string][]} */ ([
    ["recipes/team.json", json(team)],
    ["recipes/ai.json", json(onlyAi)],
    [RECIPE, "{}\n"],
  ])) {
    await inProject({ [config]: there }, async () => {
      const { result } = await callMcpTool("dry_run_apply", { recipe, config });
      assert.deepEqual(
        result.removals.map((/** @type {{ path: string }} */ { path }) => path),
        [config],
      );
      await callMcpTool("apply_recipe", { recipe, config, noInstall: true });
      assert.equal(await exists(config), false);
      assert.ok(await exists(".editorconfig"));
    });
  }
});

test("a kept script names a command only while the recipe that it reads is there", async () => {
  const mine = json({ name: "mode", scripts: { knip: "own knip" } });
  const byHand = /To use Calavera's value, change the script in package\.json yourself\.$/;
  /** @param {{ projectInspection?: any, findings?: any }} result */
  const message = ({ projectInspection, findings = projectInspection.findings }) =>
    findings.find(
      (/** @type {{ kind: string }} */ { kind }) => kind === "project-owned-package-script",
    ).message;
  const run = (/** @type {string[]} */ ...args) =>
    message(JSON.parse(cli("apply", "--no-install", "--json", ...args).stdout));

  await inProject({ "package.json": mine }, async () => {
    assert.match(message(await callMcpTool("inspect_project", { recipe })), byHand);
    // apply_recipe removes the recipe that it writes, so none is left to read afterward.
    assert.match(message((await callMcpTool("dry_run_apply", { recipe })).result), byHand);
  });
  await inProject({ "package.json": mine, [RECIPE]: json(recipe) }, async () => {
    const command = /npm create project-calavera apply -- --dry-run --force/;
    assert.match(message(await callMcpTool("inspect_project", { recipe })), command);
    assert.match(run("--dry-run"), command);
    assert.match(run("--yes"), byHand);
  });
  // A recipe outside the project stays, so the command works after the apply too.
  await inProject({ "package.json": mine, "../team.json": json(recipe) }, async () => {
    const command = /apply -- --dry-run --force --config \.\.\/team\.json/;
    assert.match(run("--dry-run", "--config", "../team.json"), command);
    assert.match(run("--yes", "--config", "../team.json"), command);
  });
});

test("inspect_project takes the mode of the workspace in a folder without a package.json", async () => {
  const root = {
    "../package.json": json({ name: "root", workspaces: ["project"] }),
    [`../${STATE}`]: json({ version: 1, managed: true }),
  };
  await inProject(root, async () => {
    await rm("package.json");
    // The package.json that apply creates makes the folder a member.
    assert.equal((await callMcpTool("inspect_project", { recipe })).managed, true);
  });
});

test("apply names Calavera's files at the root of the repository only when Calavera does not manage it", async () => {
  const root = {
    "../.git/HEAD": "ref: refs/heads/main\n",
    "../package.json": json({ name: "root" }),
    "../calavera.config.json": json(recipe),
  };
  for (const managed of [true, false]) {
    const state = managed ? { [`../${STATE}`]: json({ version: 1, managed }) } : {};
    await inProject({ ...root, ...state, [RECIPE]: json(recipe) }, async () => {
      const { output } = cli("apply", "--dry-run");
      assert.equal(/Left for you/.test(output), !managed, output);
      if (!managed) {
        assert.match(
          output,
          /Left for you: "\.\."\. Calavera's files are here too: calavera\.config/,
        );
        assert.match(output, /run eject in "\.\." to remove them\./);
      }
    });
  }
});

test("the dry run names the folder that makes the workspace managed", async () => {
  const files = { ...UNKNOWN, [BROKEN]: json({ version: 1, profile: "minimal" }) };
  await inProject({ ...files, [RECIPE]: json(recipe) }, async () => {
    const { output } = cli("apply", "--dry-run");
    assert.match(
      output,
      /Calavera manages this project, because it manages packages\/a, and one workspace has one mode\./,
    );
  });

  // From a folder below, the root is named by its relative path, which is quoted.
  const root = {
    "../package.json": json({ name: "root", workspaces: ["project"] }),
    [`../${STATE}`]: json({ version: 1, managed: true }),
  };
  await inProject({ ...root, [RECIPE]: json(recipe) }, async () => {
    assert.match(cli("apply", "--dry-run").output, /because it manages "\.\.", and one/);
  });
});

test("inspect_project says that apply stops only when apply cannot settle the mode itself", async () => {
  const journal = json({ version: 1 });
  const message = async () => {
    const { findings } = await callMcpTool("inspect_project", { recipe });
    return findings.find(
      (/** @type {{ kind: string }} */ { kind }) => kind === "project-mode-unknown",
    ).message;
  };
  await inProject(
    { [RECIPE]: json(recipe), ".calavera/artifact-transaction.json": journal },
    async () => {
      // apply rolls back an operation that stopped in its own folder.
      assert.doesNotMatch(await message(), /apply stops/);
    },
  );
  const elsewhere = {
    "package.json": UNKNOWN["package.json"],
    "packages/a/package.json": UNKNOWN["packages/a/package.json"],
    "packages/a/.calavera/artifact-transaction.json": journal,
  };
  for (const files of [UNKNOWN, elsewhere]) {
    await inProject(files, async () => {
      assert.match(await message(), /Until then, apply stops before it writes anything/);
    });
  }
});

test("update says to run update again when Calavera cannot tell whether it manages the project", async () => {
  await inProject({ ...UNKNOWN, [RECIPE]: json(recipe) }, async () => {
    assert.match(cli("update", "--yes").output, /and then run update again\./);
    assert.match(cli("apply", "--yes").output, /and then apply again\./);
  });
});

test("artifacts status and doctor say to apply after the dry run, because the dry run installs nothing", async () => {
  await inProject({ [RECIPE]: json(withSkill) }, async () => {
    const dryRun = "npm create project-calavera apply -- --dry-run";
    assert.ok(cli("artifacts", "status").output.includes(`Install: ${dryRun}, and then apply`));
    assert.ok(
      cli("artifacts", "doctor").output.includes(`Run ${dryRun}, and then apply, to install it.`),
    );
  });
});

test("a stop for a missing approval does not blame the artifacts of the recipe", async () => {
  await inProject({ [RECIPE]: json(recipe) }, async () => {
    await assert.rejects(
      callMcpTool("apply_recipe", { recipe: withSkill, noInstall: true }, registry()),
      (/** @type {Error} */ error) => {
        assert.match(error.message, /no dry run showed what it would remove/);
        assert.doesNotMatch(error.message, /artifacts cannot be applied/);
        return true;
      },
    );
  });
});

test(
  "a recipe with another name that cannot be removed is named in the eject command",
  needsModes,
  async () => {
    await inProject({ "recipes/team.json": json(recipe) }, async () => {
      await chmod("recipes", 0o555);
      let output;
      try {
        ({ output } = cli("apply", "--config", "recipes/team.json", "--yes", "--no-install"));
      } finally {
        await chmod("recipes", 0o755);
      }
      const eject = "eject -- --config recipes/team.json";
      assert.equal(
        output.split("To have eject remove it").length,
        2,
        "only the recipe needs --config",
      );
      assert.ok(output.includes(`npm create project-calavera ${eject}`), output);
      assert.equal(cli("eject", "--config", "recipes/team.json", "--yes").status, 0);
      assert.equal(await exists("recipes/team.json"), false);
      assert.equal(await exists(".calavera"), false);
    });
  },
);

test("the dry run of a managed project says that Calavera manages it, and another one says that it does not", async () => {
  await inProject(
    { [RECIPE]: json(recipe), [STATE]: json({ version: 1, managed: true }) },
    async () => {
      assert.match(cli("apply", "--dry-run").output, /^ +Calavera manages this project\.$/m);
    },
  );
  await inProject({ [RECIPE]: json(recipe) }, async () => {
    const { output } = cli("apply", "--dry-run");
    assert.doesNotMatch(output, /Calavera manages this project/);
    assert.match(output, /Calavera does not manage this project/);
  });
});

test("--init in a folder without a package.json takes the mode of the workspace it creates a member of", async () => {
  const root = {
    "../package.json": json({ name: "root", workspaces: ["project"] }),
    [`../${STATE}`]: json({ version: 1, managed: true }),
  };
  await inProject(root, async () => {
    await rm("package.json");
    assert.equal(cli("--init", "--yes", "--mcp-harness", "skip").status, 0);
    assert.equal(JSON.parse(await readFile(STATE, "utf8")).managed, true);
  });
});

test("update in a project that Calavera does not manage names the recipe that --config gave", async () => {
  await inProject({ "recipes/team.json": json(recipe) }, async () => {
    const { output } = cli("update", "--config", "recipes/team.json");
    assert.match(output, /apply -- --dry-run --config recipes\/team\.json, and then apply/);
  });
});

test("the summary tells a file that is gone from one that lost only Calavera's text", async () => {
  await inProject({ [RECIPE]: json(recipe) }, async () => {
    assert.equal(cli("--init", "--yes", "--mcp-harness", "claude-code").status, 0);
    const { output } = cli("apply", "--yes", "--no-install");
    const [, edited] = /Removed only Calavera's text from (.*)$/m.exec(output) ?? [];
    const [, whole = ""] = /^ +Removed (calavera\.config\.json.*)$/m.exec(output) ?? [];
    assert.equal(edited, ".mcp.json", output);
    assert.ok(whole.includes("CALAVERA.md"), output);
    assert.ok(!whole.includes(".mcp.json"), output);
  });
});

test("artifacts status and doctor say what a folder without records, or with those of an unfinished run, needs", async () => {
  const lines = () => [cli("artifacts", "status").output, cli("doctor").output];
  const unfinished = { [STATE]: json({ version: 1, managed: false }) };
  for (const [files, expected] of /** @type {[Record<string, string>, RegExp][]} */ ([
    [{}, /exists here, so Calavera does not manage this project\. That is expected after an apply/],
    [UNKNOWN, /exists here\. Calavera cannot tell .* and then run this command again\./],
    [
      { ...UNKNOWN, [BROKEN]: json({ version: 1, managed: true }) },
      /exists here, but Calavera manages .*packages\/a in the same workspace\. Run this command there/,
    ],
    [unfinished, /an apply did not finish here.* Run npm create project-calavera eject to remove/],
    [
      { ...unfinished, [RECIPE]: json(recipe) },
      /Run npm create project-calavera apply -- --dry-run and then apply to finish it, or run npm create project-calavera eject/,
    ],
  ])) {
    await inProject(files, async () => {
      for (const output of lines()) assert.match(output, expected);
    });
  }
});

test("the approval boundary and configWritten of the tools follow the mode", async () => {
  const removes = /removes Calavera's own files.*Show the user every entry in removals/;
  await inProject({ [RECIPE]: json(recipe) }, async () => {
    const { approvalBoundary } = await callMcpTool("dry_run_apply", { recipe });
    assert.match(approvalBoundary, removes);
    assert.match(
      approvalBoundary,
      /which records the artifact versions it resolved and the items apply_recipe removes, and/,
    );
    const applied = await callMcpTool("apply_recipe", { recipe, noInstall: true });
    assert.equal(applied.configWritten, null);
  });
  await inProject({}, async () => {
    // Nothing is there to approve, and apply_recipe still removes what it writes.
    const { approvalBoundary } = await callMcpTool("dry_run_apply", { recipe });
    assert.match(approvalBoundary, /removes Calavera's own files, those it writes itself included/);
    assert.doesNotMatch(approvalBoundary, /every entry in removals/);
  });
  await inProject({}, async () => {
    await startManaged();
    const { approvalBoundary } = await callMcpTool("dry_run_apply", { recipe });
    assert.doesNotMatch(approvalBoundary, /removes/);
    const input = { recipe, noInstall: true };
    assert.equal((await callMcpTool("apply_recipe", input)).configWritten, resolve(RECIPE));
    const unwritten = await callMcpTool("apply_recipe", { ...input, writeConfig: false });
    assert.equal(unwritten.configWritten, null);
  });
});

test("the stops about a recipe that is missing and a mode that is unknown keep the cause", async () => {
  await inProject({}, async () => {
    await assert.rejects(readRecipeText(RECIPE), (/** @type {any} */ { cause }) => {
      assert.equal(cause.code, "ENOENT");
      return true;
    });
  });
  await inProject(UNKNOWN, async () => {
    await assert.rejects(
      callMcpTool("dry_run_apply", { recipe }),
      (/** @type {Error} */ { cause }) => cause instanceof Error,
    );
  });
});

test("artifacts status and doctor name no command that stops while the mode is unknown", async () => {
  await inProject({ ...UNKNOWN, [RECIPE]: json(withSkill) }, async () => {
    for (const command of [["artifacts", "status"], ["artifacts", "doctor"], ["doctor"]]) {
      const { output } = cli(...command);
      assert.match(output, /Calavera cannot tell whether it manages this project/, output);
      assert.match(output, /and then run this command again\./, output);
      assert.doesNotMatch(output, /calavera (artifacts (install|update)|apply)\b/, output);
    }
    const { artifacts } = JSON.parse(cli("artifacts", "status", "--json").stdout);
    assert.deepEqual(
      artifacts.map((/** @type {any} */ { id, installCommand }) => [id, installCommand]),
      [[GOAL, null]],
    );
  });

  // An edited managed file, and an output without a record: apply can neither write the first again
  // nor check the second, so no report says to remove a file or to run a dry run.
  const skill = ".agents/skills/project-goal";
  const edited = {
    ...UNKNOWN,
    [RECIPE]: json(withSkill),
    [STATE]: json({
      version: 1,
      managed: false,
      managedFiles: [{ path: ".editorconfig", hash: textHash("root = true\n") }],
    }),
    ".editorconfig": "root = false\n",
    [join(skill, "SKILL.md")]: "mine\n",
  };
  await inProject(edited, async () => {
    for (const command of [["artifacts", "status"], ["artifacts", "doctor"], ["doctor"]]) {
      for (const flags of [[], ["--json"]]) {
        const { output } = cli(...command, ...flags);
        assert.ok(output.includes(`${skill} already exists without a state record`), output);
        assert.match(output, /To keep your file, rename or move it/, output);
        assert.doesNotMatch(output, /--dry-run|--force|remove the file/, output);
        assert.doesNotMatch(output, /calavera (artifacts (install|update)|apply)\b/, output);
      }
    }
    assert.match(
      cli("doctor").output,
      /\.editorconfig differs from what the state records.* Leave the file as it is until Calavera can tell whether it manages this project\./,
    );
    // The control: once the mode is known, the same files get the remedies that work there.
    await writeFile(BROKEN, json({ version: 1, managed: false }));
    const { output: known } = cli("doctor");
    assert.match(known, /remove the file so that .* apply writes it again/, known);
    assert.match(known, /apply -- --dry-run to see whether apply accepts it/, known);
  });

  // The remedy for a leftover lock, which deletes it, does not fit: the project can be managed.
  const files = {
    ...UNKNOWN,
    [RECIPE]: json(withSkill),
    [STATE]: json({ version: 1, managed: false }),
    ".calavera/artifacts.lock.json": json({ version: 1, artifacts: [{ id: GOAL }] }),
  };
  await inProject(files, async () => {
    const { output } = cli("artifacts", "status");
    assert.match(output, /Restore the lock from version control\.$/m, output);
    assert.doesNotMatch(output, /Delete that file|artifacts install/, output);
  });
});

test(
  "a recipe outside the project does not need the one inside it, which apply would not replace",
  needsModes,
  async () => {
    const files = { "../team.json": json(recipe), [RECIPE]: json(recipe) };
    await inProject(files, async () => {
      await chmod(RECIPE, 0o000);
      try {
        const { status, output } = cli("apply", "--config", "../team.json", "--dry-run");
        assert.equal(status, 0, output);
        const init = cli("--init", "--yes", "--mcp-harness", "skip", "--config", "../team.json");
        assert.equal(init.status, 0, init.output);
        assert.match(init.output, /apply -- --dry-run --config \.\.\/team\.json/);
      } finally {
        await chmod(RECIPE, 0o644);
      }
    });
  },
);

test("dry_run_apply with an artifact writes only its plan in a project that Calavera does not manage", async () => {
  await inProject({ [RECIPE]: json(withSkill), "AGENTS.md": "# Mine\n" }, async () => {
    const before = await snapshotDirectory();
    const { result } = await callMcpTool("dry_run_apply", { recipe: withSkill }, registry());
    assert.equal(result.managed, false);
    const after = await snapshotDirectory();
    const plan = JSON.parse(await readFile(APPLY_PLAN_PATH, "utf8"));
    assert.deepEqual(
      plan.artifacts.map((/** @type {{ id: string }} */ { id }) => id),
      [GOAL],
    );
    assert.deepEqual(
      plan.removals.map((/** @type {{ path: string }} */ { path }) => path),
      [RECIPE],
    );
    assert.equal(await readFile(TRANSIENT_IGNORE_PATH, "utf8"), "*\n");
    for (const path of [".calavera/", ".calavera/tmp/", APPLY_PLAN_PATH, TRANSIENT_IGNORE_PATH]) {
      assert.ok(Object.hasOwn(after, path), path);
      delete after[path];
    }
    assert.deepEqual(after, before);
  });
});

test("only the project's own missing recipe gets the words about the cleanup", async () => {
  await inProject({}, async () => {
    assert.match(cli("apply", "--dry-run").output, /There is no recipe at/);
    const { output } = cli("apply", "--dry-run", "--config", `recipes/${RECIPE}`);
    assert.match(output, /ENOENT/);
    assert.doesNotMatch(output, /There is no recipe at/);
  });
});

test("init --apply --no-install ends with the command that installs the packages", async () => {
  await inProject({}, async () => {
    const { status, output } = cli("init", "--yes", "--tool", "knip", "--apply", "--no-install");
    assert.equal(status, 0, output);
    assert.match(output, /Next:\s+Install the development dependencies with: npm install .*knip/);
    assert.ok(output.lastIndexOf("\nNext:") > output.lastIndexOf("\nCleanup:"), output);
  });
});

test("an MCP entry nested too deep to compare is a local edit, not a crash", async () => {
  const depth = 200_000;
  const text = `{"mcpServers":{"calavera":{"command":"npx","x":${"[".repeat(depth)}${"]".repeat(depth)}}}}`;
  const entry = JSON.parse(text).mcpServers.calavera;
  // JSON.stringify throws a RangeError for it on Node.js 24, and not on every later version.
  assert.equal(isCalaveraMcpEntry(entry, [{ command: "npx" }]), false);
  assert.equal(pinsUnpublishedVersion(entry, [{ command: "npx" }]), false);
});
