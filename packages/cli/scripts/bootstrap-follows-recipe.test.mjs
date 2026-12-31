// ADR-0026 (#673, #674): with `--config`, the agent bootstrap that `--init`, `agent-init`, and
// `bootstrap` run installs the base Calavera skill only when that recipe selects `skill-calavera`.
// Without `--config`, it installs the skill as before, whatever `calavera.config.json` says. A
// recipe the bootstrap cannot read stops it before anything is written. A bootstrap that installs
// no skill writes no `.coderabbit.yaml` and no state, leaves an earlier copy alone, still refuses a
// linked folder on its paths, and prints next steps that name the recipe the person gave. Every
// test of a command runs the real CLI.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { nextStepCommands } from "../../../scripts/rehearsal-checks.mjs";
import { agentBootstrap, formatHelp } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import { snapshotDirectory, startManaged } from "./project-snapshot.mjs";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const binPath = fileURLToPath(new URL("../src/index.js", import.meta.url));
const bundledSkill = fileURLToPath(new URL("../src/bootstrap/calavera/SKILL.md", import.meta.url));
const BASE_SKILL = ".agents/skills/calavera";
const STATE = ".calavera/state.json";
const LOCK = ".calavera/artifacts.lock.json";
const CODERABBIT = ".coderabbit.yaml";

// The three names the CLI runs the bootstrap under (`runAgentBootstrap` in src/index.js), and the
// name each one's refusal starts with.
const ENTRY_POINTS = [
  { args: ["--init"], name: "--init" },
  { args: ["agent-init"], name: "agent-init" },
  { args: ["bootstrap"], name: "bootstrap" },
];

/** @param {unknown} value */
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;

const leavesSkillOut = buildRecipe("minimal", [], "npm", [{ id: "skill-project-goal" }]);
const selectsById = buildRecipe("minimal", [], "npm", [{ id: "skill-calavera" }]);
const selectsByLegacyEntry = buildRecipe("minimal", [], "npm", [
  { type: "skill", src: "skills/calavera" },
]);
// No AI items at all, so applying it from a printed next step needs no registry.
const noAi = buildRecipe("minimal", [], "npm");

/**
 * Runs the real CLI in `cwd`. Standard input is not a terminal, so the bootstrap asks nothing.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
function runCli(cwd, args) {
  return new Promise((resolvePromise) => {
    const env = { ...process.env };
    delete env.CI;
    execFile(process.execPath, [binPath, ...args], { cwd, env }, (error, stdout, stderr) => {
      resolvePromise({
        code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
        stdout,
        stderr,
      });
    });
  });
}

/**
 * A new project holding `files`, removed when the handle is disposed.
 *
 * @param {Record<string, string>} [files]
 */
function project(files = { "package.json": json({ name: "bootstrap-recipe" }) }) {
  return createTemporaryFixture("bootstrap-recipe", files);
}

/** @param {string} path */
async function exists(path) {
  return readFile(path).then(
    () => true,
    (error) => (error.code === "EISDIR" ? true : false),
  );
}

/**
 * The `--json` result of a bootstrap, which must succeed.
 *
 * @param {string} cwd
 * @param {string[]} args
 */
async function bootstrapResult(cwd, args) {
  const result = await runCli(cwd, [...args, "--json", "--mcp-harness", "skip"]);
  assert.equal(result.code, 0, result.stderr);
  return JSON.parse(result.stdout);
}

/**
 * The arguments a printed next step passes to Calavera: the words after the runner's
 * `create-project-calavera` or `project-calavera`, without npm's `--` separator, unquoted.
 *
 * @param {string} command
 */
function calaveraArgsOf(command) {
  const words = command.split(/\s+/);
  const start = words.findIndex((word) => /(^|-)project-calavera$/.test(word));
  assert.notEqual(start, -1, command);
  return words
    .slice(start + 1)
    .filter((word) => word !== "--")
    .map((word) => word.replace(/^'(.*)'$/, "$1"));
}

for (const { args } of ENTRY_POINTS) {
  test(`${args.join(" ")} --config with a recipe that leaves the skill out writes no skill, no .coderabbit.yaml, and no state, and lists the skill as skipped`, async () => {
    await using fixture = await project();
    await writeFile(join(fixture.root, "recipe.json"), json(leavesSkillOut));

    const result = await bootstrapResult(fixture.root, [...args, "--config", "recipe.json"]);

    assert.equal(await exists(join(fixture.root, BASE_SKILL)), false);
    assert.equal(await exists(join(fixture.root, CODERABBIT)), false);
    assert.equal(await exists(join(fixture.root, STATE)), false);
    assert.equal(await exists(join(fixture.root, ".calavera")), false);
    assert.deepEqual(
      result.changes.filter((/** @type {{ path: string }} */ { path }) =>
        path.startsWith(BASE_SKILL),
      ),
      [
        {
          type: "skip",
          path: BASE_SKILL,
          reason: "recipe.json does not select skill-calavera.",
        },
      ],
    );
    assert.equal(
      result.changes.some((/** @type {{ path: string }} */ { path }) =>
        [STATE, CODERABBIT].includes(path),
      ),
      false,
    );
  });

  for (const [label, recipe] of [
    ["by ID", selectsById],
    ["through a legacy entry", selectsByLegacyEntry],
  ]) {
    test(`${args.join(" ")} --config with a recipe that selects the skill ${label} installs and records the bundled copy, with no lock entry`, async () => {
      await using fixture = await project();
      await writeFile(join(fixture.root, "recipe.json"), json(recipe));

      await bootstrapResult(fixture.root, [...args, "--config", "recipe.json"]);

      assert.equal(
        await readFile(join(fixture.root, BASE_SKILL, "SKILL.md"), "utf8"),
        await readFile(bundledSkill, "utf8"),
      );
      const state = JSON.parse(await readFile(join(fixture.root, STATE), "utf8"));
      assert.deepEqual(
        state.aiArtifacts.map((/** @type {{ path: string }} */ { path }) => path),
        [BASE_SKILL],
      );
      assert.equal(await exists(join(fixture.root, LOCK)), false);
    });
  }
}

test("--config with a recipe that leaves the skill out names the skipped skill in the summary and the dry run", async () => {
  await using fixture = await project();
  await writeFile(join(fixture.root, "recipe.json"), json(leavesSkillOut));

  for (const [flags, line] of [
    [
      ["--dry-run"],
      "Would skip .agents/skills/calavera: recipe.json does not select skill-calavera.",
    ],
    [[], "Skipped .agents/skills/calavera: recipe.json does not select skill-calavera."],
  ]) {
    const result = await runCli(fixture.root, [
      "--init",
      ...flags,
      "--config",
      "recipe.json",
      "--mcp-harness",
      "skip",
    ]);
    assert.equal(result.code, 0, result.stderr);
    assert.ok(result.stdout.includes(line), result.stdout);
  }
  assert.equal(await exists(join(fixture.root, BASE_SKILL)), false);
});

test("--init without --config installs the skill even when calavera.config.json leaves it out, because the flag decides, not the file", async () => {
  await using fixture = await project();
  await writeFile(join(fixture.root, "calavera.config.json"), json(leavesSkillOut));

  await bootstrapResult(fixture.root, ["--init"]);

  assert.ok(await exists(join(fixture.root, BASE_SKILL, "SKILL.md")));
  assert.ok(await exists(join(fixture.root, STATE)));
});

test("--init --config calavera.config.json follows the recipe, although the value equals the default", async () => {
  await using fixture = await project();
  await writeFile(join(fixture.root, "calavera.config.json"), json(leavesSkillOut));

  const result = await bootstrapResult(fixture.root, [
    "--init",
    "--config",
    "calavera.config.json",
  ]);

  assert.equal(await exists(join(fixture.root, BASE_SKILL)), false);
  assert.ok(
    result.changes.some(
      (/** @type {{ path: string, reason?: string }} */ change) =>
        change.path === BASE_SKILL &&
        change.reason === "calavera.config.json does not select skill-calavera.",
    ),
  );
});

for (const { args, name } of ENTRY_POINTS) {
  for (const dryRun of [false, true]) {
    const flags = dryRun ? ["--dry-run"] : [];

    test(`${[...args, ...flags].join(" ")} --config stops on a missing, malformed, or invalid recipe, names it, and writes nothing`, async () => {
      await using fixture = await project();
      await writeFile(join(fixture.root, "malformed.json"), "{ not json");
      await writeFile(join(fixture.root, "invalid.json"), json({ version: 1, profile: "nope" }));
      const before = await snapshotDirectory(fixture.root);

      for (const [file, problem] of [
        ["missing.json", /could not be read: .*ENOENT/],
        ["malformed.json", /cannot be parsed as JSON: .*line 1, column \d+/],
        ["invalid.json", /is not a valid recipe: .*profile/i],
      ]) {
        const result = await runCli(fixture.root, [
          ...args,
          ...flags,
          "--config",
          file,
          "--mcp-harness",
          "skip",
        ]);

        assert.equal(result.code, 1, result.stdout);
        assert.ok(result.stderr.includes(`${name} refused:`), result.stderr);
        assert.ok(result.stderr.includes(join(fixture.root, file)), result.stderr);
        assert.match(result.stderr, problem);
        assert.match(result.stderr, /No files were changed\./);
        assert.deepEqual(await snapshotDirectory(fixture.root), before);
      }
    });
  }
}

test("the bootstrap's recipe errors keep their cause, except a JSON parse error, whose cause would quote the file", async () => {
  await using fixture = await project();
  await writeFile(join(fixture.root, "malformed.json"), "{ not json");
  await writeFile(join(fixture.root, "invalid.json"), json({ version: 1, profile: "nope" }));
  const previousDirectory = process.cwd();
  process.chdir(fixture.root);
  try {
    /** @param {string} config */
    const failure = (config) =>
      agentBootstrap({ json: true, mcpHarness: "skip", config, configGiven: true }).then(
        () => assert.fail(`${config} did not stop the bootstrap`),
        (/** @type {Error} */ error) => error,
      );

    const unreadable = await failure("missing.json");
    assert.equal(/** @type {NodeJS.ErrnoException} */ (unreadable.cause)?.code, "ENOENT");

    const invalid = await failure("invalid.json");
    assert.ok(invalid.cause instanceof Error);
    assert.match(invalid.cause.message, /profile/i);
    assert.notEqual(invalid.cause, unreadable.cause);

    const malformed = await failure("malformed.json");
    assert.equal(malformed.cause, undefined);
  } finally {
    process.chdir(previousDirectory);
  }
});

for (const edited of [false, true]) {
  test(`--init --config with a recipe that leaves the skill out leaves an earlier recorded copy${edited ? " with local edits" : ""} and the state byte for byte unchanged`, async () => {
    await using fixture = await project();
    await bootstrapResult(fixture.root, ["--init"]);
    // An edited copy would stop a bootstrap that installs the skill, so this case shows that the
    // bootstrap neither reads nor writes a skill the recipe leaves out.
    if (edited) await writeFile(join(fixture.root, BASE_SKILL, "SKILL.md"), "# Edited\n");
    await writeFile(join(fixture.root, "recipe.json"), json(leavesSkillOut));
    const skillBefore = await snapshotDirectory(join(fixture.root, BASE_SKILL));
    const stateBefore = await readFile(join(fixture.root, STATE), "utf8");

    await bootstrapResult(fixture.root, ["--init", "--config", "recipe.json"]);

    assert.deepEqual(await snapshotDirectory(join(fixture.root, BASE_SKILL)), skillBefore);
    assert.equal(await readFile(join(fixture.root, STATE), "utf8"), stateBefore);
  });
}

test("--init --config with a recipe that leaves the skill out leaves an unrecorded folder alone and creates no state", async () => {
  await using fixture = await project();
  await mkdir(join(fixture.root, BASE_SKILL), { recursive: true });
  await writeFile(join(fixture.root, BASE_SKILL, "SKILL.md"), "# My own notes\n");
  await writeFile(join(fixture.root, "recipe.json"), json(leavesSkillOut));
  const skillBefore = await snapshotDirectory(join(fixture.root, BASE_SKILL));

  await bootstrapResult(fixture.root, ["--init", "--config", "recipe.json"]);

  assert.deepEqual(await snapshotDirectory(join(fixture.root, BASE_SKILL)), skillBefore);
  assert.equal(await exists(join(fixture.root, STATE)), false);
});

// Guards Decision 5: an implementation that passes the filtered recipe to the link check drops the
// skill's folder from it.
for (const link of [".agents", ".agents/skills", BASE_SKILL, ".calavera"]) {
  for (const dryRun of [false, true]) {
    test(`--init${dryRun ? " --dry-run" : ""} --config with a recipe that leaves the skill out still refuses a linked ${link}`, async () => {
      await using fixture = await project();
      await using outside = await createTemporaryFixture("bootstrap-recipe-outside", {
        "kept.txt": "kept\n",
      });
      await writeFile(join(fixture.root, "recipe.json"), json(leavesSkillOut));
      await mkdir(dirname(join(fixture.root, link)), { recursive: true });
      await symlink(outside.root, join(fixture.root, link));
      const projectBefore = await snapshotDirectory(fixture.root);
      const outsideBefore = await snapshotDirectory(outside.root);

      const result = await runCli(fixture.root, [
        "--init",
        ...(dryRun ? ["--dry-run"] : []),
        "--config",
        "recipe.json",
        "--mcp-harness",
        "skip",
      ]);

      assert.equal(result.code, 1, result.stdout);
      assert.ok(
        result.stderr.includes(
          `Calavera does not write artifacts through the symbolic link ${link}.`,
        ),
        result.stderr,
      );
      assert.deepEqual(await snapshotDirectory(fixture.root), projectBefore);
      assert.deepEqual(await snapshotDirectory(outside.root), outsideBefore);
    });
  }
}

for (const dryRun of [false, true]) {
  for (const [label, prepare] of [
    [
      "a recorded copy with local edits",
      async (/** @type {string} */ root) => {
        await bootstrapResult(root, ["--init"]);
        await writeFile(join(root, BASE_SKILL, "SKILL.md"), "# Edited\n");
      },
    ],
    [
      "an unrecorded folder that differs from the bundled skill",
      async (/** @type {string} */ root) => {
        await mkdir(join(root, BASE_SKILL), { recursive: true });
        await writeFile(join(root, BASE_SKILL, "SKILL.md"), "# Mine\n");
      },
    ],
  ]) {
    test(`--init${dryRun ? " --dry-run" : ""} --config with a recipe that selects the skill stops over ${label} and changes nothing`, async () => {
      await using fixture = await project();
      await prepare(fixture.root);
      await writeFile(join(fixture.root, "recipe.json"), json(selectsById));
      const before = await snapshotDirectory(fixture.root);

      const result = await runCli(fixture.root, [
        "--init",
        ...(dryRun ? ["--dry-run"] : []),
        "--config",
        "recipe.json",
        "--mcp-harness",
        "skip",
      ]);

      assert.equal(result.code, 1, result.stdout);
      assert.match(
        result.stderr,
        /Refusing to overwrite existing AI artifact: \.agents\/skills\/calavera/,
      );
      assert.deepEqual(await snapshotDirectory(fixture.root), before);
    });
  }
}

/**
 * Bootstraps `cwd` with `--init --config <config>`, returns the printed output, and runs every
 * next-step command it prints in `cwd`, as pasted, each of which must succeed.
 *
 * @param {string} cwd
 * @param {string} config
 */
async function bootstrapAndRunNextSteps(cwd, config) {
  const result = await runCli(cwd, ["--init", "--config", config, "--mcp-harness", "skip"]);
  assert.equal(result.code, 0, result.stderr);
  const commands = nextStepCommands(result.stdout);
  for (const command of commands) {
    const run = await runCli(cwd, calaveraArgsOf(command));
    assert.equal(run.code, 0, `${command}\n${run.stdout}\n${run.stderr}`);
  }
  return { output: result.stdout, commands };
}

test("--init --config with the project's own calavera.config.json prints the steps for a project with a recipe", async () => {
  await using fixture = await project();
  const recipePath = join(fixture.root, "calavera.config.json");
  await writeFile(recipePath, json(noAi));

  const { output, commands } = await bootstrapAndRunNextSteps(
    fixture.root,
    "./calavera.config.json",
  );

  assert.ok(
    output.includes(`Your project has a recipe at ${recipePath}. Calavera has not applied it.`),
    output,
  );
  assert.deepEqual(commands, [
    "npm create project-calavera apply -- --dry-run",
    "npm create project-calavera apply",
  ]);
});

test("--init --config with the project's own recipe named through a linked folder still prints the steps for a project with a recipe", async () => {
  await using fixture = await project();
  await using links = await createTemporaryFixture("bootstrap-recipe-links", {});
  await writeFile(join(fixture.root, "calavera.config.json"), json(noAi));
  await symlink(fixture.root, join(links.root, "project"));

  const { commands } = await bootstrapAndRunNextSteps(
    fixture.root,
    join(links.root, "project", "calavera.config.json"),
  );

  assert.deepEqual(commands, [
    "npm create project-calavera apply -- --dry-run",
    "npm create project-calavera apply",
  ]);
});

test("--init --config with another path inside the project passes that path to apply", async () => {
  await using fixture = await project();
  await mkdir(join(fixture.root, "recipes"));
  await writeFile(join(fixture.root, "recipes", "team.json"), json(noAi));

  const { output, commands } = await bootstrapAndRunNextSteps(fixture.root, "recipes/team.json");

  assert.deepEqual(commands, [
    "npm create project-calavera apply -- --dry-run --config recipes/team.json",
    "npm create project-calavera apply -- --config recipes/team.json",
  ]);
  assert.doesNotMatch(output, /needs a recipe/);
  assert.equal(await exists(join(fixture.root, "calavera.config.json")), false);
});

for (const [label, existing] of [
  ["no calavera.config.json", undefined],
  ["an identical calavera.config.json", json(noAi)],
]) {
  test(`--init --config with a recipe outside the project and ${label} passes the path to apply, which copies it in`, async () => {
    await using fixture = await project();
    await startManaged(fixture.root);
    await using outside = await createTemporaryFixture("bootstrap-recipe-outside", {
      "recipe.json": json(noAi),
    });
    const source = join(outside.root, "recipe.json");
    if (existing !== undefined)
      await writeFile(join(fixture.root, "calavera.config.json"), existing);

    const { commands } = await bootstrapAndRunNextSteps(fixture.root, source);

    assert.deepEqual(commands, [
      `npm create project-calavera apply -- --dry-run --config ${source}`,
      `npm create project-calavera apply -- --config ${source}`,
    ]);
    assert.equal(await readFile(join(fixture.root, "calavera.config.json"), "utf8"), json(noAi));
  });
}

test("--init --config with a recipe outside the project and a different calavera.config.json prints why apply --config would stop and no apply --config command", async () => {
  await using fixture = await project();
  await startManaged(fixture.root);
  await using outside = await createTemporaryFixture("bootstrap-recipe-outside", {
    "recipe.json": json(noAi),
  });
  const source = join(outside.root, "recipe.json");
  const target = join(fixture.root, "calavera.config.json");
  const projectRecipe = json({ ...noAi, scripts: { lint: true } });
  await writeFile(target, projectRecipe);

  const { output, commands } = await bootstrapAndRunNextSteps(fixture.root, source);

  assert.ok(
    output.includes(
      `${target} already exists and differs from ${source}, given with --config, and apply never replaces a project's recipe.`,
    ),
    output,
  );
  assert.deepEqual(commands, [
    "npm create project-calavera apply -- --dry-run",
    "npm create project-calavera apply",
  ]);
  assert.equal(await readFile(target, "utf8"), projectRecipe);
});

test("--init --config with a recipe outside a folder without package.json prints why apply --config would stop and no command", async () => {
  await using fixture = await project({ "README.md": "# No package.json\n" });
  await using outside = await createTemporaryFixture("bootstrap-recipe-outside", {
    "recipe.json": json(noAi),
  });

  const { output, commands } = await bootstrapAndRunNextSteps(
    fixture.root,
    join(outside.root, "recipe.json"),
  );

  assert.ok(
    output.includes(`${fixture.root} has no package.json, so it is not a project root.`),
    output,
  );
  assert.deepEqual(commands, []);
});

for (const [label, prepare] of [
  [
    "a symbolic link",
    (/** @type {string} */ target, /** @type {string} */ source) => symlink(source, target),
  ],
  ["a folder", (/** @type {string} */ target) => mkdir(target)],
]) {
  test(`--init --config with a recipe outside the project and ${label} at calavera.config.json prints why apply --config would stop and no command`, async () => {
    await using fixture = await project();
    await startManaged(fixture.root);
    await using outside = await createTemporaryFixture("bootstrap-recipe-outside", {
      "recipe.json": json(noAi),
    });
    const source = join(outside.root, "recipe.json");
    const target = join(fixture.root, "calavera.config.json");
    await prepare(target, source);

    const { output, commands } = await bootstrapAndRunNextSteps(fixture.root, source);

    assert.ok(output.includes(`${target} is `), output);
    assert.ok(output.includes("not a regular file"), output);
    assert.deepEqual(commands, []);
  });
}

test("the next steps after --init --config use the project's package manager, not the recipe's", async () => {
  await using fixture = await project({
    "package.json": json({ name: "pnpm-project", packageManager: "pnpm@11.28.10" }),
  });
  await writeFile(join(fixture.root, "team.json"), json(noAi));

  const result = await runCli(fixture.root, [
    "--init",
    "--config",
    "team.json",
    "--mcp-harness",
    "skip",
  ]);

  assert.equal(result.code, 0, result.stderr);
  assert.deepEqual(nextStepCommands(result.stdout), [
    "pnpm dlx create-project-calavera apply --dry-run --config team.json",
    "pnpm dlx create-project-calavera apply --config team.json",
  ]);
});

test("a .calavera that is a file stops the bootstrap with a message that names the folder and promises no write", async () => {
  await using fixture = await project();
  await writeFile(join(fixture.root, ".calavera"), "not a folder\n");
  await writeFile(join(fixture.root, "recipe.json"), json(leavesSkillOut));
  const before = await snapshotDirectory(fixture.root);

  const result = await runCli(fixture.root, [
    "--init",
    "--config",
    "recipe.json",
    "--mcp-harness",
    "skip",
  ]);

  assert.equal(result.code, 1, result.stdout);
  assert.match(result.stderr, /\.calavera exists and is not a folder/);
  assert.doesNotMatch(result.stderr, /Cannot write/);
  assert.deepEqual(await snapshotDirectory(fixture.root), before);
});

test("the help states the bootstrap's rule on the agent-init, --init, and --config lines", () => {
  const help = formatHelp();
  assert.match(
    help,
    /^ {2}agent-init {11}Bootstrap agent guidance, MCP notes, and the Calavera skill\n {23}\(with --config, only when the recipe selects skill-calavera\)$/m,
  );
  assert.match(
    help,
    /^ {2}--init {15}Bootstrap agent guidance, MCP notes, and the Calavera skill\n {23}\(with --config, only when the recipe selects skill-calavera\)$/m,
  );
  assert.match(
    help,
    /^ {23}With --init, agent-init, or bootstrap: install the Calavera skill\n {23}only when this recipe selects skill-calavera$/m,
  );
});

/**
 * Runs `agentBootstrap` in-process in `root`, so mutation testing sees the code it runs. The tests
 * above run the real CLI in a child process, which Stryker's coverage cannot attribute.
 *
 * @param {string} root
 * @param {Record<string, unknown>} options
 */
async function bootstrapInProcess(root, options) {
  const previousDirectory = process.cwd();
  process.chdir(root);
  try {
    return await agentBootstrap({ json: true, mcpHarness: "skip", ...options });
  } finally {
    process.chdir(previousDirectory);
  }
}

test("in-process: a recipe that leaves the skill out gets one skip with the reason, and no state or .coderabbit.yaml change", async () => {
  await using fixture = await project();
  await writeFile(join(fixture.root, "team.json"), json(leavesSkillOut));
  // A state from an earlier bootstrap whose text is out of date: a run that installs the skill
  // would update it, and this run leaves it alone.
  await mkdir(join(fixture.root, ".calavera"));
  await writeFile(join(fixture.root, STATE), '{"version":1,"aiArtifacts":[]}');

  for (const dryRun of [true, false]) {
    const result = await bootstrapInProcess(fixture.root, {
      config: "team.json",
      configGiven: true,
      dryRun,
    });

    assert.deepEqual(
      result.changes.filter(({ path }) => [BASE_SKILL, STATE, CODERABBIT].includes(path)),
      [{ type: "skip", path: BASE_SKILL, reason: "team.json does not select skill-calavera." }],
    );
    assert.deepEqual(result.nextSteps, [
      `Your recipe is at ${join(fixture.root, "team.json")}. Calavera has not applied it.`,
      "  Preview it, then apply it after you approve the preview:",
      "    npm create project-calavera apply -- --dry-run --config team.json",
      "    npm create project-calavera apply -- --config team.json",
    ]);
  }
  assert.equal(await readFile(join(fixture.root, STATE), "utf8"), '{"version":1,"aiArtifacts":[]}');
  assert.equal(await exists(join(fixture.root, BASE_SKILL)), false);
  assert.equal(await exists(join(fixture.root, CODERABBIT)), false);
});

test("in-process: a recipe that selects the skill, and no --config at all, install it and update an out-of-date state", async () => {
  for (const options of [{ config: "team.json", configGiven: true }, { configGiven: false }]) {
    await using fixture = await project();
    await writeFile(join(fixture.root, "team.json"), json(selectsById));
    await mkdir(join(fixture.root, ".calavera"));
    await writeFile(join(fixture.root, STATE), '{"version":1,"aiArtifacts":[]}');

    const result = await bootstrapInProcess(fixture.root, options);

    assert.deepEqual(
      result.changes.filter(({ path }) => path === STATE),
      [{ type: "update", path: STATE, reason: "Brought up to date." }],
    );
    assert.ok(result.changes.some(({ path, type }) => path === BASE_SKILL && type === "write"));
    assert.equal(
      result.changes.some(({ reason }) => /does not select/.test(reason ?? "")),
      false,
    );
    assert.ok(await exists(join(fixture.root, BASE_SKILL, "SKILL.md")));
  }
});

test("in-process: the next steps follow each row of ADR-0026's Decision 4 table", async () => {
  await using outside = await createTemporaryFixture("bootstrap-recipe-outside", {
    "recipe.json": json(noAi),
  });
  const source = join(outside.root, "recipe.json");
  // The copy that these rows are about is one of a managed project (ADR-0035, Decision 5).
  const steps = async (
    /** @type {Record<string, string>} */ files,
    /** @type {string} */ config,
    /** @type {(root: string) => Promise<unknown>} */ prepare = async () => {},
  ) => {
    await using fixture = await project(files);
    await startManaged(fixture.root);
    await prepare(fixture.root);
    const { nextSteps } = await bootstrapInProcess(fixture.root, {
      config,
      configGiven: true,
      dryRun: true,
    });
    return { root: fixture.root, nextSteps };
  };
  const packageJSON = { "package.json": json({ name: "rows" }) };
  const heading = `Your recipe is at ${source}. Calavera has not applied it.`;

  const own = await steps(
    { ...packageJSON, "calavera.config.json": json(noAi) },
    "calavera.config.json",
  );
  assert.equal(
    own.nextSteps[0],
    `Your project has a recipe at ${join(own.root, "calavera.config.json")}. Calavera has not applied it.`,
  );

  const copyable = await steps(packageJSON, source);
  assert.deepEqual(copyable.nextSteps, [
    heading,
    `  Preview it, then apply it after you approve the preview. apply copies it into ${join(copyable.root, "calavera.config.json")}:`,
    `    npm create project-calavera apply -- --dry-run --config ${source}`,
    `    npm create project-calavera apply -- --config ${source}`,
  ]);

  const differs = await steps({ ...packageJSON, "calavera.config.json": "{}\n" }, source);
  const target = join(differs.root, "calavera.config.json");
  assert.deepEqual(differs.nextSteps, [
    heading,
    `  Applying it with --config would stop: ${target} already exists and differs from ${source}, given with --config, and apply never replaces a project's recipe.`,
    `  To apply ${source}, replace ${target} with it. To keep the project's recipe, leave ${target} as it is. Either way, preview and apply without --config:`,
    "    npm create project-calavera apply -- --dry-run",
    "    npm create project-calavera apply",
  ]);

  const linked = await steps(packageJSON, source, (root) =>
    symlink(source, join(root, "calavera.config.json")),
  );
  const linkedTarget = join(linked.root, "calavera.config.json");
  assert.deepEqual(linked.nextSteps, [
    heading,
    `  Applying it with --config would stop: ${linkedTarget} is a symbolic link, not a regular file, so apply cannot copy ${source} there without writing somewhere else.`,
    `  Replace ${linkedTarget} with the recipe file itself, or remove it, then preview and apply ${source} with --config.`,
  ]);

  const folder = await steps(packageJSON, source, (root) =>
    mkdir(join(root, "calavera.config.json")),
  );
  assert.match(folder.nextSteps[1], /is a directory or other entry, not a regular file/);

  const noRoot = await steps({ "README.md": "# No package.json\n" }, source);
  assert.deepEqual(noRoot.nextSteps, [
    heading,
    `  Applying it with --config would stop: ${noRoot.root} has no package.json, so it is not a project root. apply --config copies a recipe from outside the project into the project root, which is the current directory and must contain a package.json.`,
    `  Change to the project folder that contains package.json, then preview and apply ${source} with --config from there.`,
  ]);
});

test("in-process: in a project that Calavera does not manage, the next steps name the outside recipe, and nothing at calavera.config.json is in the way", async () => {
  await using outside = await createTemporaryFixture("bootstrap-recipe-outside", {
    "recipe.json": json(noAi),
  });
  const source = join(outside.root, "recipe.json");
  for (const prepare of [
    async () => {},
    (/** @type {string} */ target) => writeFile(target, "{}\n"),
    (/** @type {string} */ target) => symlink(source, target),
    (/** @type {string} */ target) => mkdir(target),
  ]) {
    await using fixture = await project({ "package.json": json({ name: "rows" }) });
    await prepare(join(fixture.root, "calavera.config.json"));
    const { nextSteps } = await bootstrapInProcess(fixture.root, {
      config: source,
      configGiven: true,
      dryRun: true,
    });
    assert.deepEqual(nextSteps, [
      `Your recipe is at ${source}. Calavera has not applied it.`,
      "  Preview it, then apply it after you approve the preview:",
      `    npm create project-calavera apply -- --dry-run --config ${source}`,
      `    npm create project-calavera apply -- --config ${source}`,
    ]);
  }
});

test("in-process: --init and the aliases name themselves and the remedy in a recipe refusal", async () => {
  await using fixture = await project();
  for (const [options, name] of [
    [{ init: true, command: "agent-init" }, "--init"],
    [{ command: "agent-init" }, "agent-init"],
    [{ command: "bootstrap" }, "bootstrap"],
  ]) {
    await assert.rejects(
      bootstrapInProcess(fixture.root, { ...options, config: "missing.json", configGiven: true }),
      (/** @type {Error} */ error) => {
        assert.ok(
          error.message.startsWith(
            `${name} refused: the recipe given with --config, ${join(fixture.root, "missing.json")}, could not be read: `,
          ),
          error.message,
        );
        assert.ok(
          error.message.endsWith(
            `. Fix the recipe, or run ${name} without --config. No files were changed.`,
          ),
          error.message,
        );
        return true;
      },
    );
  }
});
