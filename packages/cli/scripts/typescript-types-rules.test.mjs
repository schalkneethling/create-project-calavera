// Issue #1643, ADR-0036: the typescript-types-rules integration installs @ast-grep/cli, writes the
// static rules and the lint:types wrapper as managed files, and adds the lint:types script. The
// dry run shows the build approval and warns about existing TypeScript files. Every install runs a
// stand-in, so nothing here needs the network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { appendFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { integrationCatalog } from "../src/catalog.js";
import { STATIC_RULE_PATHS } from "../src/typescript-types-options.js";
import { buildRecipe } from "../src/recipe.js";
import { startManaged } from "./project-snapshot.mjs";
import {
  createTemporaryFixture,
  json,
  readStubInvocations,
  writePackageManagerStubs,
  writeVitePlusStub,
} from "./vite-plus-fixtures.mjs";

const cliPath = fileURLToPath(new URL("../bin/create-project-calavera.js", import.meta.url));
const ID = "typescript-types-rules";
const APPROVAL = "--allow-build=@ast-grep/cli";

/**
 * Runs `callback` in a managed project whose installs go to stand-ins.
 *
 * @param {{ vitePlus?: boolean, packageManager?: "npm" | "pnpm" | "yarn" | "bun", integrations?: string[], manifest?: object, files?: Record<string, string> }} setup
 * @param {(project: { root: string, cli: (...args: string[]) => { status: number | null, stdout: string, stderr: string }, dryRun: () => any, installs: () => Promise<string[][]> }) => Promise<void>} callback
 */
async function inProject(
  { vitePlus = false, packageManager = "pnpm", integrations = [ID], manifest = {}, files = {} },
  callback,
) {
  await using fixture = await createTemporaryFixture("type-rules", {
    "project/package.json": json({
      name: "types",
      packageManager: `${packageManager}@${{ npm: "11.21.3", pnpm: "11.28.10", yarn: "4.19.0", bun: "1.4.5" }[packageManager]}`,
      ...(vitePlus ? { devDependencies: { "vite-plus": "1.12.0" } } : {}),
      ...manifest,
    }),
    "project/calavera.config.json": json(buildRecipe("default", integrations, packageManager)),
    ...Object.fromEntries(Object.entries(files).map(([path, text]) => [`project/${path}`, text])),
  });
  const root = join(fixture.root, "project");
  const log = join(fixture.root, "installs.log");
  await writeFile(log, "");
  await mkdir(join(root, ".git"));
  await startManaged(root);
  await writePackageManagerStubs(join(fixture.root, "bin"));
  if (vitePlus) await writeVitePlusStub(root, { logPath: log });

  /** @param {string[]} args */
  const cli = (...args) =>
    spawnSync(process.execPath, [cliPath, ...args], {
      cwd: root,
      encoding: "utf8",
      env: {
        ...process.env,
        PATH: `${join(fixture.root, "bin")}${delimiter}${process.env.PATH ?? ""}`,
        STUB_LOG: log,
      },
    });
  await callback({
    root,
    cli,
    dryRun: () => {
      const { status, stdout, stderr } = cli("apply", "--dry-run", "--json");
      assert.equal(status, 0, stderr);
      return JSON.parse(stdout);
    },
    installs: async () =>
      (await readStubInvocations(log))
        .map(({ argv }) => argv)
        .filter(([verb]) => verb !== "--version"),
  });
}

/** @param {any} result */
const existingFiles = (result) =>
  result.projectInspection.findings.filter(
    (/** @type {{ kind: string }} */ { kind }) => kind === "existing-typescript-files",
  );

test("the entry is optional, applies in any project, and approves the install script of a dependency", () => {
  const entry = integrationCatalog.find(({ id }) => id === ID);
  assert.equal(entry?.status, "optional");
  assert.equal(entry?.minimumCliVersion, "8.1.0");
  assert.equal(entry?.requiresVitePlus, undefined);
  assert.equal(entry?.appliesAt, undefined);
  assert.deepEqual(entry?.dependencies, ["@ast-grep/cli"]);
  for (const { id, allowBuilds = [], dependencies } of integrationCatalog) {
    assert.deepEqual(
      allowBuilds.filter((name) => !dependencies.includes(name)),
      [],
      id,
    );
  }
});

for (const vitePlus of [false, true]) {
  test(`apply ${vitePlus ? "with" : "without"} Vite+ writes the rules, the wrapper, and lint:types, and installs with the approval the dry run showed`, async () => {
    await inProject({ vitePlus }, async ({ root, cli, dryRun, installs }) => {
      const command = vitePlus
        ? `vp add -D ${APPROVAL} @ast-grep/cli`
        : `pnpm add --save-dev ${APPROVAL} @ast-grep/cli`;
      assert.equal(dryRun().installCommand, command);
      assert.match(
        cli("apply", "--dry-run").stdout,
        new RegExp(`^ {2}Install command: ${command}$`, "m"),
      );
      assert.deepEqual(await installs(), []);

      const applied = cli("apply", "--yes");
      assert.equal(applied.status, 0, applied.stderr);
      assert.deepEqual(await installs(), [command.split(" ").slice(1)]);

      const { scripts } = JSON.parse(await readFile(join(root, "package.json"), "utf8"));
      assert.equal(
        scripts["lint:types"],
        `node scripts/lint-types.mjs${vitePlus ? " --vite-plus" : ""}`,
      );
      for (const path of STATIC_RULE_PATHS.filter((name) => !name.endsWith(".json"))) {
        assert.equal(
          await readFile(join(root, path), "utf8"),
          await readFile(new URL(`../src/templates/${path}`, import.meta.url), "utf8"),
          path,
        );
      }
      assert.deepEqual(
        JSON.parse(await readFile(join(root, "static-rules/oxlint.json"), "utf8")),
        JSON.parse(
          await readFile(
            new URL("../src/templates/static-rules/oxlint.json", import.meta.url),
            "utf8",
          ),
        ),
      );
    });
  });

  for (const packageManager of /** @type {const} */ (["npm", "yarn", "bun"])) {
    test(`${packageManager} ${vitePlus ? "with" : "without"} Vite+ gets no --allow-build, which it does not know`, async () => {
      await inProject({ vitePlus, packageManager }, async ({ dryRun }) => {
        const { installCommand } = dryRun();
        assert.match(installCommand, /@ast-grep\/cli$/);
        assert.doesNotMatch(installCommand, /allow-build/);
      });
    });
  }
}

test("a recipe without the integration approves no build", async () => {
  await inProject({ integrations: ["knip"] }, async ({ dryRun }) => {
    assert.equal(dryRun().installCommand, "pnpm add --save-dev knip");
  });
});

test("a failed install names the command with the approval", async () => {
  await inProject({ vitePlus: true }, async ({ root, cli }) => {
    await writeVitePlusStub(root, { logPath: join(root, "vp.log"), exitCode: 1 });
    const { status, stderr } = cli("apply", "--yes");
    assert.equal(status, 1);
    assert.match(stderr, new RegExp(`Install command: .* add -D ${APPROVAL} @ast-grep/cli`));
  });
});

test("the dry run warns about existing TypeScript files, with quality only when quality runs lint:types", async () => {
  const files = { "src/a.tsx": "export {};\n" };
  await inProject({ integrations: [ID, "knip"], files }, async ({ cli, dryRun }) => {
    assert.deepEqual(existingFiles(dryRun()), [
      {
        severity: "warning",
        kind: "existing-typescript-files",
        path: "package.json",
        script: "lint:types",
        message:
          "This project has TypeScript files. lint:types checks all of them, so lint:types, and quality with it, may fail until existing findings are addressed. After apply, run `pnpm lint:types` to list them.",
      },
    ]);
    assert.match(
      cli("apply", "--dry-run").stdout,
      /Inspection warning: This project has TypeScript/,
    );

    // Once the script is there, the person has seen the findings.
    assert.equal(cli("apply", "--yes").status, 0);
    assert.deepEqual(existingFiles(dryRun()), []);
  });
  // quality would only be an alias of lint:types here, so there is none.
  await inProject({ files }, async ({ dryRun }) => {
    assert.match(existingFiles(dryRun())[0].message, /checks all of them, so it may fail until/);
  });
});

test("no warning without TypeScript files that lint:types checks, or when lint:types is the person's own", async () => {
  const files = {
    "src/a.js": "",
    "src/a.d.ts": "",
    ".hidden/a.ts": "",
    "node_modules/x/a.ts": "",
  };
  await inProject({ files }, async ({ dryRun }) => {
    assert.deepEqual(existingFiles(dryRun()), []);
  });
  await inProject(
    { files: { "a.ts": "" }, manifest: { scripts: { "lint:types": "tsc" } } },
    async ({ dryRun }) => {
      assert.deepEqual(existingFiles(dryRun()), []);
    },
  );
});

test("doctor reports a missing rule file and a changed .tsx copy", async () => {
  await inProject({}, async ({ root, cli }) => {
    assert.equal(cli("apply", "--yes").status, 0);
    await rm(join(root, "static-rules/rules/no-explicit-any.yml"));
    await appendFile(join(root, "static-rules/rules-tsx/no-ts-ignore-tsx.yml"), "# edited\n");

    const messages = JSON.parse(cli("doctor", "--json").stdout)
      .issues.filter((/** @type {{ check: string }} */ { check }) => check === "managed-file")
      .map((/** @type {{ message: string }} */ { message }) => message);
    assert.equal(messages.length, 2, messages.join("\n"));
    assert.match(messages[0], /static-rules\/rules\/no-explicit-any\.yml, and it does not exist/);
    assert.match(messages[1], /static-rules\/rules-tsx\/no-ts-ignore-tsx\.yml differs/);
  });
});

const APPROVAL_NOTE =
  "pnpm records in its settings, pnpm-workspace.yaml or package.json, that the install script of @ast-grep/cli may run.";
const WORKSPACE = "pnpm-workspace.yaml";

test("the dry run says where pnpm records the approval, and when Calavera formats that file", async () => {
  await inProject({ vitePlus: true }, async ({ cli, dryRun }) => {
    const note = `${APPROVAL_NOTE} Calavera then formats a pnpm-workspace.yaml that this changes, if Vite+ manages the folder it is in and the file was in the formatter's shape before.`;
    assert.ok(dryRun().installNotes.includes(note));
    assert.ok(cli("apply", "--dry-run").stdout.includes(note));
  });
  await inProject({}, async ({ dryRun }) => {
    assert.ok(dryRun().installNotes.includes(APPROVAL_NOTE));
  });
  await inProject({ packageManager: "npm" }, async ({ dryRun }) => {
    assert.ok(
      !dryRun().installNotes.some((/** @type {string} */ note) => note.includes("may run")),
    );
  });
});

test("apply leaves the file that records the approval in the formatter's shape", async () => {
  await inProject({ vitePlus: true }, async ({ root, cli }) => {
    const { status, stderr, stdout } = cli("apply", "--yes");
    assert.equal(status, 0, stderr);
    assert.doesNotMatch(stdout, /build approval/);
    assert.match(stdout, /^ *Updated pnpm-workspace\.yaml$/m);
    assert.equal(
      await readFile(join(root, WORKSPACE), "utf8"),
      'allowBuilds:\n  "@ast-grep/cli": true\n',
    );
  });
});

test("apply from a workspace member formats the file of the root with the root's formatter settings", async () => {
  await using fixture = await createTemporaryFixture("type-rules-member", {
    "package.json": json({
      name: "root",
      packageManager: "pnpm@11.28.10",
      devDependencies: { "vite-plus": "1.12.0" },
    }),
    [WORKSPACE]: "packages:\n    - packages/*\n",
    ".oxfmtrc.json": json({ tabWidth: 4 }),
    "packages/a/package.json": json({ name: "a", devDependencies: { "vite-plus": "1.12.0" } }),
    "packages/a/.oxfmtrc.json": json({ tabWidth: 2 }),
    "packages/a/calavera.config.json": json(buildRecipe("default", [ID], "pnpm")),
  });
  await mkdir(join(fixture.root, ".git"));
  await writeVitePlusStub(fixture.root, { logPath: join(fixture.root, "vp.log") });
  const { status, stdout, stderr } = spawnSync(process.execPath, [cliPath, "apply", "--yes"], {
    cwd: join(fixture.root, "packages/a"),
    encoding: "utf8",
    // pnpm writes to the root's file, and the stand-in to its working folder.
    env: { ...process.env, VP_STUB_WORKSPACE_FILE: join(fixture.root, WORKSPACE) },
  });
  assert.equal(status, 0, stderr);
  assert.match(stdout, /^ *Updated \.\.\/\.\.\/pnpm-workspace\.yaml$/m);
  assert.equal(
    await readFile(join(fixture.root, WORKSPACE), "utf8"),
    'packages:\n    - packages/*\nallowBuilds:\n    "@ast-grep/cli": true\n',
  );
});

test("a file that apply cannot format is a warning, and the apply succeeds", async () => {
  await inProject({ vitePlus: true }, async ({ root, cli }) => {
    process.env.VP_STUB_FMT_FAIL_FOR = WORKSPACE;
    try {
      const { status, stdout, stderr } = cli("apply", "--yes");
      assert.equal(status, 0, stderr);
      assert.match(
        stdout,
        /Inspection warning: The install recorded a build approval in pnpm-workspace\.yaml, and Calavera could not format that file, so vp check may report it\. Run vp fmt pnpm-workspace\.yaml/,
      );
      assert.match(await readFile(join(root, WORKSPACE), "utf8"), /'@ast-grep\/cli'/);
    } finally {
      delete process.env.VP_STUB_FMT_FAIL_FOR;
    }
  });
});

test("an install that fails after pnpm recorded the approval still leaves the file in shape", async () => {
  await inProject({ vitePlus: true }, async ({ root, cli }) => {
    process.env.VP_STUB_ADD_FAILS_AFTER_WRITE = "1";
    try {
      const { status, stderr } = cli("apply", "--yes");
      assert.equal(status, 1);
      assert.match(stderr, /Already written: .*, pnpm-workspace\.yaml/);
      assert.match(await readFile(join(root, WORKSPACE), "utf8"), /"@ast-grep\/cli"/);
    } finally {
      delete process.env.VP_STUB_ADD_FAILS_AFTER_WRITE;
    }
  });
});

test("an install that fails names an approval file that apply could not format", async () => {
  await inProject({ vitePlus: true }, async ({ cli }) => {
    process.env.VP_STUB_ADD_FAILS_AFTER_WRITE = "1";
    process.env.VP_STUB_FMT_FAIL_FOR = WORKSPACE;
    try {
      const { status, stderr } = cli("apply", "--yes");
      assert.equal(status, 1);
      assert.match(stderr, /Calavera could not format that file, so vp check may report it/);
      assert.doesNotMatch(stderr, /Already written: .*pnpm-workspace\.yaml/);
    } finally {
      delete process.env.VP_STUB_ADD_FAILS_AFTER_WRITE;
      delete process.env.VP_STUB_FMT_FAIL_FOR;
    }
  });
});

test("without Vite+, the pnpm that runs in the project decides whether it gets the approval", async () => {
  await inProject({}, async ({ root, dryRun }) => {
    const pnpm = join(root, "../bin/pnpm");
    for (const [version, command] of [
      ["9.15.9", "pnpm add --save-dev @ast-grep/cli"],
      ["10.4.0", `pnpm add --save-dev ${APPROVAL} @ast-grep/cli`],
    ]) {
      await writeFile(pnpm, `#!/usr/bin/env node\nconsole.log(${JSON.stringify(version)});\n`);
      assert.equal(dryRun().installCommand, command);
    }
  });
});
