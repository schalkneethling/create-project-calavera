// Issue #1643, ADR-0036 Decisions 3 to 5: the managed lint:types wrapper, scripts/lint-types.mjs,
// the vendored static rules, and the linter configuration beside them. Stand-ins for vite-plus and
// @ast-grep/cli record how the wrapper runs them, so nothing here needs the network.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  chmod,
  cp,
  mkdir,
  mkdtempDisposable,
  readFile,
  realpath,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { STATIC_RULE_PATHS } from "../src/typescript-types-options.js";

const templates = fileURLToPath(new URL("../src/templates/", import.meta.url));
const staticRules = join(templates, "static-rules");
const oxlint = fileURLToPath(new URL("bin/oxlint", import.meta.resolve("oxlint/package.json")));
const source = JSON.parse(await readFile(join(staticRules, "source.json"), "utf8"));
const vendored = Object.keys(source.files).filter((path) => path !== "sgconfig.yml");

/** A program that records its name, arguments, and folder, and exits as the environment says. */
const program = (/** @type {string} */ name) => `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
appendFileSync(process.env.STUB_LOG, JSON.stringify({ name: ${JSON.stringify(name)}, argv: process.argv.slice(2), cwd: process.cwd() }) + "\\n");
if (process.env.STUB_SIGNAL === ${JSON.stringify(name)}) process.kill(process.pid, "SIGKILL");
process.exitCode = (process.env.STUB_FAIL ?? "").split(",").includes(${JSON.stringify(name)}) ? 1 : 0;
`;

/**
 * Installs a stand-in package whose manifest names `bin`, when `contents` gives the program's text.
 *
 * @param {string} root
 * @param {string} packageName
 * @param {string} name
 * @param {string} [contents]
 */
async function installStub(root, packageName, name, contents = program(name)) {
  const directory = join(root, "node_modules", packageName);
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({ name: packageName, version: "0.0.0", bin: { [name]: `./${name}` } }),
  );
  await writeFile(join(directory, name), contents);
  await chmod(join(directory, name), 0o755);
}

/**
 * Runs `callback` in a project that holds the wrapper, the static rules, and the two stand-ins.
 *
 * @param {(project: { root: string, run: (args: string[], options?: { cwd?: string, env?: Record<string, string> }) => Promise<{ status: number | null, stdout: string, stderr: string, calls: { name: string, argv: string[], cwd: string }[] }> }) => Promise<void>} callback
 * @param {{ stubs?: string[] }} [options]
 */
async function inProject(callback, { stubs = ["vp", "ast-grep"] } = {}) {
  await using project = await mkdtempDisposable(join(tmpdir(), "calavera-lint-types-"));
  const root = await realpath(project.path);
  await mkdir(join(root, "scripts"));
  await mkdir(join(root, "src"));
  await cp(join(templates, "lint-types.mjs"), join(root, "scripts/lint-types.mjs"));
  await cp(staticRules, join(root, "static-rules"), { recursive: true });
  await writeFile(join(root, "src/a.ts"), "export const a = 1;\n");
  if (stubs.includes("vp")) await installStub(root, "vite-plus", "vp");
  if (stubs.includes("ast-grep")) await installStub(root, "@ast-grep/cli", "ast-grep");

  let runs = 0;
  await callback({
    root,
    run: async (args, { cwd = root, env = {} } = {}) => {
      const log = join(root, `stub-${(runs += 1)}.log`);
      await writeFile(log, "");
      const { status, stdout, stderr } = spawnSync(
        process.execPath,
        [join(root, "scripts/lint-types.mjs"), ...args],
        { cwd, encoding: "utf8", env: { ...process.env, STUB_LOG: log, ...env } },
      );
      const calls = (await readFile(log, "utf8"))
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line));
      return { status, stdout, stderr, calls };
    },
  });
}

const globs = ["--globs", "!**/node_modules/**", "--globs", "!**/*.d.{ts,mts,cts}"];
const filter =
  "^(no-unvalidated-json-parse|switch-default-hides-new-cases|suppression-needs-reason)(-tsx)?$";
const linterCall = [
  "lint",
  "-c",
  "static-rules/oxlint.json",
  "--no-error-on-unmatched-pattern",
  ...[
    "**/node_modules/**",
    "**/*.d.{ts,mts,cts}",
    ".*",
    "**/*.{js,jsx,mjs,cjs}",
    "**/*.{vue,svelte,astro}",
  ].flatMap((pattern) => ["--ignore-pattern", pattern]),
];
const scanCall = ["scan", "--config", "static-rules/sgconfig.yml"];

test("without --vite-plus, ast-grep runs every rule and the linter does not run", async () => {
  await inProject(async ({ root, run }) => {
    const { status, stderr, calls } = await run([]);
    assert.equal(status, 0, stderr);
    assert.deepEqual(calls, [{ name: "ast-grep", argv: [...scanCall, ...globs, "."], cwd: root }]);
  });
});

test("with --vite-plus, the linter runs with its own configuration and ast-grep with the three rules it lacks", async () => {
  await inProject(async ({ root, run }) => {
    const { status, stderr, calls } = await run(["--vite-plus"]);
    assert.equal(status, 0, stderr);
    assert.deepEqual(calls, [
      { name: "vp", argv: [...linterCall, "."], cwd: root },
      { name: "ast-grep", argv: [...scanCall, "--filter", filter, ...globs, "."], cwd: root },
    ]);
  });
});

test("the --filter keeps exactly the rules, and their copies, that oxlint.json does not cover", async () => {
  const ids = vendored.map((path) => basename(path, ".yml"));
  const kept = [
    "no-unvalidated-json-parse",
    "suppression-needs-reason",
    "switch-default-hides-new-cases",
  ];
  assert.deepEqual(
    ids.filter((id) => new RegExp(filter).test(id)).toSorted(),
    kept.flatMap((id) => [id, `${id}-tsx`]).toSorted(),
  );
});

for (const failing of ["vp", "ast-grep", "vp,ast-grep"]) {
  test(`both tools run, and the script fails, when ${failing} finds something`, async () => {
    await inProject(async ({ run }) => {
      const { status, calls } = await run(["--vite-plus"], { env: { STUB_FAIL: failing } });
      assert.equal(status, 1);
      assert.deepEqual(
        calls.map(({ name }) => name),
        ["vp", "ast-grep"],
      );
    });
  });
}

test("given paths replace the default, relative to the folder the script runs in", async () => {
  await inProject(async ({ root, run }) => {
    await writeFile(join(root, "src/-b.ts"), "");
    await writeFile(join(root, "-c.ts"), "");
    const { calls } = await run(["--vite-plus", "a.ts", "./-b.ts", "../-c.ts"], {
      cwd: join(root, "src"),
    });
    const paths = [join("src", "a.ts"), join("src", "-b.ts"), "./-c.ts"];
    assert.deepEqual(
      calls.map(({ argv, cwd }) => ({ paths: argv.slice(-3), cwd })),
      [
        { paths, cwd: root },
        { paths, cwd: root },
      ],
    );

    const nested = await run([], { cwd: join(root, "src") });
    assert.equal(nested.calls[0].argv.at(-1), "src");
  });
});

test("declaration files and node_modules are left out of the given paths, and nothing left is a pass", async () => {
  await inProject(async ({ root, run }) => {
    const left = ["src/x.d.ts", "src/x.d.mts", "src/x.d.cts", "node_modules/x.ts"];
    for (const path of left) await writeFile(join(root, path), "");

    const none = await run(left);
    assert.deepEqual([none.status, none.calls], [0, []]);
    assert.match(none.stdout, /nothing to check/);

    const { calls } = await run([...left, "src/a.ts"]);
    assert.deepEqual(calls[0].argv.slice(scanCall.length + globs.length), ["src/a.ts"]);
  });
});

test("a path that does not exist, or an option, stops with status 2 before a tool runs", async () => {
  await inProject(async ({ run }) => {
    const missing = await run(["src/a.ts", "src/none.ts"]);
    assert.deepEqual([missing.status, missing.calls], [2, []]);
    assert.match(missing.stderr, /cannot find src\/none\.ts/);

    const option = await run(["--fix"]);
    assert.deepEqual([option.status, option.calls], [2, []]);
    assert.match(option.stderr, /not the option --fix/);
  });
});

test("a path outside the project stops with status 2 before a tool runs, in both modes", async () => {
  await inProject(async ({ root, run }) => {
    await mkdir(join(root, "..data"));
    for (const mode of [[], ["--vite-plus"]]) {
      for (const path of ["..", "../", tmpdir()]) {
        const { status, stderr, calls } = await run([...mode, "src/a.ts", path]);
        assert.deepEqual([status, calls], [2, []], path);
        assert.equal(
          stderr,
          `lint:types checks only files in ${root}, and ${path} is outside it.\n`,
        );
      }
      // Its name starts with two dots, and it is inside.
      assert.equal((await run([...mode, "..data"])).status, 0);
    }
  });
});

test("a tool that is not installed is named, fails the script, and does not stop the other", async () => {
  await inProject(
    async ({ run }) => {
      const { status, stderr, calls } = await run(["--vite-plus"]);
      assert.equal(status, 1);
      assert.match(stderr, /could not run vp: .*vite-plus\/package\.json/);
      assert.deepEqual(
        calls.map(({ name }) => name),
        ["ast-grep"],
      );
    },
    { stubs: ["ast-grep"] },
  );
});

test("a package without the program, and a program stopped by a signal, are named", async () => {
  await inProject(async ({ root, run }) => {
    const stopped = await run([], { env: { STUB_SIGNAL: "ast-grep" } });
    assert.equal(stopped.status, 1);
    assert.match(stopped.stderr, /ast-grep stopped on signal SIGKILL/);

    await writeFile(join(root, "node_modules/@ast-grep/cli/package.json"), "{}");
    const unnamed = await run([]);
    assert.equal(unnamed.status, 1);
    assert.match(unnamed.stderr, /names no ast-grep program/);
  });
});

// The install script of @ast-grep/cli replaces its JavaScript launcher with the program itself.
test(
  "a program that is no script runs directly",
  { skip: process.platform === "win32" },
  async () => {
    await inProject(async ({ root, run }) => {
      const path = join(root, "node_modules/@ast-grep/cli/ast-grep");
      await cp(process.execPath, path);
      // The stand-in is Node.js itself, which runs "scan" as a module relative to the root.
      await writeFile(join(root, "scan"), 'process.stdout.write("ran directly\\n");\n');
      const { status, stdout, stderr } = await run([]);
      assert.equal(status, 0, stderr);
      assert.equal(stdout, "ran directly\n");
    });
  },
);

test("the vendored rules are the pinned source, byte for byte", async () => {
  assert.equal(source.commit, "172b99962f9036bbfcc0a16550ea745f37f5f539");
  assert.equal(vendored.length, 18);
  for (const path of vendored) {
    assert.equal(
      createHash("sha256")
        .update(await readFile(join(staticRules, path)))
        .digest("hex"),
      source.files[path],
      path,
    );
  }
  assert.deepEqual(
    STATIC_RULE_PATHS.filter((path) => path.includes("/rules")).toSorted(),
    vendored.map((path) => `static-rules/${path}`).toSorted(),
  );
});

test("each .tsx rule is its source with the id, the language, and the TypeScript-only lines changed", async () => {
  for (const path of vendored.filter((name) => dirname(name) === "rules")) {
    const id = basename(path, ".yml");
    const rule = await readFile(join(staticRules, path), "utf8");
    const expected = rule
      .split("\n")
      .filter((line) => !/\s#\s*typescript-only\s*$/.test(line))
      .map((line) => (line === `id: ${id}` ? `${line}-tsx` : line))
      .map((line) => (line === "language: TypeScript" ? "language: Tsx" : line))
      .join("\n");
    assert.equal(
      await readFile(join(staticRules, `rules-tsx/${id}-tsx.yml`), "utf8"),
      `# Generated from ${path} by scripts/generate-tsx.ts. Do not edit.\n${expected}`,
    );
  }
});

test("sgconfig.yml names the script, reads both rule folders, and leaves out the source's test folders", async () => {
  const config = await readFile(join(staticRules, "sgconfig.yml"), "utf8");
  assert.match(config, /^#.*lint:types/);
  assert.match(config, /^ruleDirs:\n {2}- rules\n(?: *#.*\n)* {2}- rules-tsx\n$/m);
  assert.doesNotMatch(config, /testConfigs|generate-tsx/);
});

const seed = `const data: unknown = {};
export const a: any = 1;
export const b = [1][0]!;
export const c: string = "x";
// @ts-ignore
export const d = 1;
// @ts-expect-error
export const e = 1;
export const f = data as string;
export const ok = ["a"] as const;
export const ok2 = { a: 1 } satisfies Record<string, number>;
export function g(retries: number = 3) {
  return retries;
}
export class K {
  n: number = 1;
}
debugger;
`;
const seedFindings = [
  "typescript(ban-ts-comment):5",
  "typescript(ban-ts-comment):7",
  "typescript(consistent-type-assertions):9",
  "typescript(no-explicit-any):2",
  "typescript(no-inferrable-types):4",
  "typescript(no-non-null-assertion):3",
];

// The linter in Vite+ is Oxlint. The rehearsal runs the same check with vp and a vite.config.ts.
test("oxlint.json reports each seeded finding once, whatever the project's own lint settings say", async () => {
  await inProject(async ({ root }) => {
    await writeFile(join(root, "src/seed.ts"), seed);
    await writeFile(join(root, "src/seed.tsx"), seed);
    await writeFile(
      join(root, ".oxlintrc.json"),
      JSON.stringify({
        plugins: ["react"],
        ignorePatterns: ["src/**"],
        rules: { "no-debugger": "error", "typescript/no-explicit-any": "off" },
        overrides: [{ files: ["**/*.ts"], rules: { "typescript/ban-ts-comment": "off" } }],
      }),
    );
    const { stdout, stderr } = spawnSync(
      process.execPath,
      [oxlint, ...linterCall.slice(1), "--format", "json", "."],
      { cwd: root, encoding: "utf8" },
    );
    assert.equal(stderr, "");
    /** @type {{ diagnostics: { code: string, filename: string, labels: { span: { line: number } }[] }[] }} */
    const { diagnostics } = JSON.parse(stdout);
    for (const file of ["seed.ts", "seed.tsx"]) {
      assert.deepEqual(
        diagnostics
          .filter(({ filename }) => basename(filename) === file)
          .map(({ code, labels }) => `${code}:${labels[0]?.span.line}`)
          .toSorted(),
        seedFindings,
        file,
      );
    }
  });
});

test("the linter's options leave out declarations, JavaScript, components, hidden folders, and node_modules, and pass with nothing left", async () => {
  await inProject(async ({ root }) => {
    await writeFile(join(root, "src/a.ts"), "export const a = 1;\n");
    for (const path of ["src/x.d.ts", "src/x.js", ".hidden/x.ts", "node_modules/x/x.ts"]) {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), "// @ts-ignore\nexport {};\n");
    }
    for (const name of ["x.vue", "x.svelte"]) {
      await writeFile(
        join(root, "src", name),
        '<script lang="ts">\nexport const a: any = 1;\n</script>\n',
      );
    }
    await writeFile(join(root, "src/x.astro"), "---\nconst a: any = 1;\n---\n");
    const run = (/** @type {string} */ path) =>
      spawnSync(process.execPath, [oxlint, ...linterCall.slice(1), path], {
        cwd: root,
        encoding: "utf8",
      });
    assert.equal(run(".").status, 0, run(".").stdout);
    assert.equal(run("node_modules").status, 0, run("node_modules").stdout);
    await writeFile(join(root, "src/a.ts"), "export const a: any = 1;\n");
    assert.equal(run(".").status, 1);
  });
});

test("the wrapper passes the lint rules that the monorepo template of Vite+ adds", () => {
  const { status, stdout } = spawnSync(
    process.execPath,
    [
      oxlint,
      "-D",
      "curly",
      "-D",
      "unicorn/prefer-native-coercion-functions",
      join(templates, "lint-types.mjs"),
    ],
    { cwd: templates, encoding: "utf8" },
  );
  assert.equal(status, 0, stdout);
});
