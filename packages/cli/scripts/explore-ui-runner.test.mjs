// Issue #1497, ADR-0027 Decision 4: the managed runner that test:explore runs. The unit tests
// cover its argument parsing and the URL it reads from Vite's "Local:" line. The run tests copy
// the template into a temporary project as scripts/explore-ui.mjs and put stand-ins for vp and
// bombadil on PATH, as the package manager does when it runs a script, so they show what the
// runner starts, in which order, and that the preview server is stopped on every exit path,
// without a build, a server, or Chrome.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, copyFile, mkdir, readFile, writeFile } from "node:fs/promises";
import { delimiter, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { integrationCatalog } from "../src/catalog.js";
import {
  descendantProcesses,
  isRunning as runnerIsRunning,
  parseRunnerArgs,
  previewUrl,
  SUPPORTED_PLATFORMS,
} from "../src/templates/explore-ui.mjs";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const template = new URL("../src/templates/explore-ui.mjs", import.meta.url);

test("parseRunnerArgs defaults the time limit to two minutes", () => {
  assert.deepEqual(parseRunnerArgs([]), { timeLimit: "2m" });
});

test("parseRunnerArgs accepts a positive time limit in seconds, minutes, hours, or days", () => {
  for (const timeLimit of ["30s", "5m", "1h", "2d"]) {
    assert.deepEqual(parseRunnerArgs(["--time-limit", timeLimit]), { timeLimit });
    assert.deepEqual(parseRunnerArgs([`--time-limit=${timeLimit}`]), { timeLimit });
  }
});

test("parseRunnerArgs rejects a time limit without a unit, with another unit, or of zero", () => {
  for (const [timeLimit, message] of [
    ["5", /--time-limit must be a number with s, m, h, or d, such as 5m\./],
    ["5 m", /--time-limit must be a number with s, m, h, or d/],
    ["1.5m", /--time-limit must be a number with s, m, h, or d/],
    ["5w", /--time-limit must be a number with s, m, h, or d/],
    ["-1m", /--time-limit must be a number with s, m, h, or d/],
    ["0s", /--time-limit must be greater than zero\./],
    ["00m", /--time-limit must be greater than zero\./],
  ]) {
    assert.throws(() => parseRunnerArgs([`--time-limit=${timeLimit}`]), message, timeLimit);
  }
});

test("parseRunnerArgs rejects an unknown flag and a positional argument, with the usage line", () => {
  for (const argv of [["--headed"], ["composer"], ["--time-limit"]]) {
    assert.throws(
      () => parseRunnerArgs(argv),
      /Usage: vp run test:explore \[--time-limit 2m\]/,
      argv.join(" "),
    );
  }
});

test("previewUrl keeps the whole URL from Vite's Local line, base path included", () => {
  assert.equal(
    previewUrl("\n  ➜  Local:   http://127.0.0.1:4173/\n  ➜  press h + enter to show help\n"),
    "http://127.0.0.1:4173/",
  );
  assert.equal(
    previewUrl("  ➜  Local:   http://127.0.0.1:51234/app/\n"),
    "http://127.0.0.1:51234/app/",
  );
  assert.equal(
    previewUrl("  ➜  Local:   http://127.0.0.1:51234/nested/base/path/\n"),
    "http://127.0.0.1:51234/nested/base/path/",
  );
});

test("previewUrl accepts an https URL, which preview.https serves", () => {
  assert.equal(
    previewUrl("  ➜  Local:   https://127.0.0.1:4173/app/\n"),
    "https://127.0.0.1:4173/app/",
  );
});

test("previewUrl removes color codes before it reads the line", () => {
  assert.equal(
    previewUrl(
      "  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://127.0.0.1:\u001b[1m4173\u001b[22m/app/\u001b[39m\n",
    ),
    "http://127.0.0.1:4173/app/",
  );
});

test("previewUrl returns undefined until Vite prints the Local line in full", () => {
  assert.equal(previewUrl(""), undefined);
  assert.equal(previewUrl("vite v8.0.0 building for production...\n"), undefined);
  // A chunk that ends inside the URL: the line is complete only with its line break.
  assert.equal(previewUrl("  ➜  Local:   http://127.0.0.1:4173/ap"), undefined);
  assert.equal(previewUrl("  ➜  Network: use --host to expose\n"), undefined);
});

/**
 * The stand-in for vp. `build` exits with VP_STUB_BUILD_EXIT. `preview` prints VP_STUB_PREVIEW_LINE
 * and keeps running, as a server does, until a signal ends it; with VP_STUB_PREVIEW_EXIT it exits
 * with that code after printing instead. Each call records its argv, working directory, and
 * process ID as one JSON line in VP_STUB_LOG.
 */
const vpStub = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
const argv = process.argv.slice(2);
appendFileSync(process.env.VP_STUB_LOG, JSON.stringify({ argv, cwd: process.cwd(), pid: process.pid }) + "\\n");
if (argv[0] === "build") {
  if (process.env.VP_STUB_BUILD_HANG === "1") setInterval(() => {}, 60_000);
  else process.exit(Number(process.env.VP_STUB_BUILD_EXIT ?? "0"));
} else
if (argv[0] === "preview") {
  process.stdout.write(process.env.VP_STUB_PREVIEW_LINE ?? "");
  if (process.env.VP_STUB_PREVIEW_EXIT !== undefined) {
    process.exit(Number(process.env.VP_STUB_PREVIEW_EXIT));
  }
  setInterval(() => {}, 60_000);
} else {
  process.exit(9);
}
`;

/**
 * The stand-in for the Bombadil bin. It records its argv, working directory, and process ID as one
 * JSON line in BOMBADIL_STUB_LOG, then exits with BOMBADIL_STUB_EXIT, or keeps running until a
 * signal ends it when BOMBADIL_STUB_HANG is set. It records each SIGINT or SIGTERM it receives
 * as a line { signal } before it exits.
 */
const bombadilStub = `#!/usr/bin/env node
const { appendFileSync } = require("node:fs");
appendFileSync(process.env.BOMBADIL_STUB_LOG, JSON.stringify({ argv: process.argv.slice(2), cwd: process.cwd(), pid: process.pid }) + "\\n");
for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    appendFileSync(process.env.BOMBADIL_STUB_LOG, JSON.stringify({ signal }) + "\\n");
    process.exit(1);
  });
}
if (process.env.BOMBADIL_STUB_HANG === "1") {
  setInterval(() => {}, 60_000);
} else {
  process.exit(Number(process.env.BOMBADIL_STUB_EXIT ?? "0"));
}
`;

/**
 * A temporary project with the runner at scripts/explore-ui.mjs and the stand-ins in a bin folder
 * outside it.
 *
 * @param {Record<string, string>} [files]
 */
async function runnerProject(files = {}) {
  const fixture = await createTemporaryFixture("explore-ui", {});
  const project = join(fixture.root, "project");
  const bin = join(fixture.root, "bin");
  await mkdir(join(project, "scripts"), { recursive: true });
  await mkdir(bin);
  await copyFile(template, join(project, "scripts/explore-ui.mjs"));
  for (const [name, source] of [
    ["vp", vpStub],
    ["bombadil", bombadilStub],
  ]) {
    await writeFile(join(bin, name), source);
    await chmod(join(bin, name), 0o755);
  }
  for (const [path, contents] of Object.entries({
    "package.json": `${JSON.stringify({ name: "app", private: true, type: "module" }, null, 2)}\n`,
    ...files,
  })) {
    await mkdir(join(project, path, ".."), { recursive: true });
    await writeFile(join(project, path), contents);
  }
  return {
    root: fixture.root,
    project,
    bin,
    vpLog: join(fixture.root, "vp.log"),
    bombadilLog: join(fixture.root, "bombadil.log"),
    [Symbol.asyncDispose]: () => fixture[Symbol.asyncDispose](),
  };
}

/** @param {string} path */
async function readLog(path) {
  try {
    return (await readFile(path, "utf8"))
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line));
  } catch {
    return [];
  }
}

/** @param {number} pid */
function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Starts the runner from a working directory other than the project, so the test shows that it
 * runs every command in the project whatever the directory it starts from.
 *
 * @param {Awaited<ReturnType<typeof runnerProject>>} project
 * @param {string[]} args
 * @param {Record<string, string>} [env]
 */
function startRunner(project, args, env = {}) {
  const child = spawn(
    process.execPath,
    [join(project.project, "scripts/explore-ui.mjs"), ...args],
    {
      cwd: project.root,
      env: {
        ...process.env,
        PATH: `${project.bin}${delimiter}${process.env.PATH}`,
        VP_STUB_LOG: project.vpLog,
        BOMBADIL_STUB_LOG: project.bombadilLog,
        VP_STUB_PREVIEW_LINE: "\n  ➜  Local:   http://127.0.0.1:43210/app/\n",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => (stdout += chunk));
  child.stderr.on("data", (chunk) => (stderr += chunk));
  /** @type {Promise<{ code: number | null, stdout: string, stderr: string }>} */
  const done = new Promise((resolve) =>
    child.on("exit", (code) => resolve({ code, stdout, stderr })),
  );
  return { child, done };
}

/** @param {Awaited<ReturnType<typeof runnerProject>>} project */
async function assertPreviewStopped(project) {
  const preview = (await readLog(project.vpLog)).find(({ argv }) => argv[0] === "preview");
  assert.ok(preview, "vp preview was not started");
  assert.equal(isRunning(preview.pid), false, "the preview server is still running");
}

test("a run builds, serves on a port the system picks, explores the whole Local URL, and exits with Bombadil's code", async () => {
  await using project = await runnerProject();

  const { code, stderr } = await startRunner(project, ["--time-limit", "30s"], {
    BOMBADIL_STUB_EXIT: "2",
  }).done;

  assert.equal(code, 2, stderr);
  assert.deepEqual(
    (await readLog(project.vpLog)).map(({ argv, cwd }) => ({ argv, cwd })),
    [
      { argv: ["build"], cwd: project.project },
      { argv: ["preview", "--host", "127.0.0.1", "--port", "0"], cwd: project.project },
    ],
  );
  assert.deepEqual(
    (await readLog(project.bombadilLog)).map(({ argv, cwd }) => ({ argv, cwd })),
    [
      {
        argv: [
          "browser",
          "test",
          "--headless",
          "--exit-on-violation",
          "--time-limit",
          "30s",
          "--output-path",
          join("bombadil", "traces", "explore.bin"),
          "--output-path-overwrite",
          "http://127.0.0.1:43210/app/",
        ],
        cwd: project.project,
      },
    ],
  );
  await readFile(join(project.project, "bombadil/traces"), "utf8").catch((error) =>
    assert.equal(error.code, "EISDIR", "bombadil/traces/ was not created"),
  );
  await assertPreviewStopped(project);
});

test("a run passes bombadil/spec.ts when the project has it, and exits 0 when Bombadil does", async () => {
  await using project = await runnerProject({
    "bombadil/spec.ts": 'export * from "@antithesishq/bombadil/browser/defaults";\n',
  });

  const { code, stderr } = await startRunner(project, []).done;

  assert.equal(code, 0, stderr);
  const [{ argv }] = await readLog(project.bombadilLog);
  assert.deepEqual(argv.slice(-2), ["http://127.0.0.1:43210/app/", join("bombadil", "spec.ts")]);
  assert.deepEqual(argv.slice(4, 6), ["--time-limit", "2m"]);
  await assertPreviewStopped(project);
});

test("invalid arguments stop the run with code 1 before anything is built", async () => {
  await using project = await runnerProject();

  const { code, stderr } = await startRunner(project, ["--time-limit", "0m"]).done;

  assert.equal(code, 1);
  assert.match(stderr, /--time-limit must be greater than zero\./);
  assert.deepEqual(await readLog(project.vpLog), []);
  assert.deepEqual(await readLog(project.bombadilLog), []);
});

test("a failed build stops the run with code 1, even when vp build exits with Bombadil's violation code", async () => {
  await using project = await runnerProject();

  const { code, stderr } = await startRunner(project, [], { VP_STUB_BUILD_EXIT: "2" }).done;

  assert.equal(code, 1);
  assert.match(stderr, /vp build exited with code 2/);
  assert.deepEqual(
    (await readLog(project.vpLog)).map(({ argv }) => argv),
    [["build"]],
  );
  assert.deepEqual(await readLog(project.bombadilLog), []);
});

test("a preview that exits before it prints a URL stops the run with code 1 and Vite's output", async () => {
  await using project = await runnerProject();

  const { code, stderr } = await startRunner(project, [], {
    VP_STUB_PREVIEW_LINE: "error when starting preview server: port in use\n",
    VP_STUB_PREVIEW_EXIT: "1",
  }).done;

  assert.equal(code, 1);
  assert.match(stderr, /vp preview exited with code 1 before it printed a URL/);
  assert.match(stderr, /error when starting preview server: port in use/);
  assert.deepEqual(await readLog(project.bombadilLog), []);
});

test("SIGTERM during exploration stops Bombadil and the preview server, then exits with 143", async () => {
  await using project = await runnerProject();
  const runner = startRunner(project, [], { BOMBADIL_STUB_HANG: "1" });

  const deadline = Date.now() + 20_000;
  while ((await readLog(project.bombadilLog)).length === 0) {
    assert.ok(Date.now() < deadline, "Bombadil did not start within 20 seconds");
    await delay(50);
  }
  runner.child.kill("SIGTERM");
  const { code, stderr } = await runner.done;

  assert.equal(code, 143, stderr);
  const [bombadil, ...signals] = await readLog(project.bombadilLog);
  assert.equal(isRunning(bombadil.pid), false, "Bombadil is still running");
  // SIGINT, not SIGTERM: the template's WORKAROUND for Bombadil leaving Chrome running on SIGTERM.
  assert.deepEqual(signals, [{ signal: "SIGINT" }]);
  await assertPreviewStopped(project);
});

/**
 * Waits until `path` records at least one invocation.
 *
 * @param {string} path
 * @param {string} name
 */
async function waitForStart(path, name) {
  const deadline = Date.now() + 20_000;
  while ((await readLog(path)).length === 0) {
    assert.ok(Date.now() < deadline, `${name} did not start within 20 seconds`);
    await delay(50);
  }
}

test("Ctrl+C during exploration sends Bombadil SIGINT, stops the preview server, and exits with 130", async () => {
  await using project = await runnerProject();
  const runner = startRunner(project, [], { BOMBADIL_STUB_HANG: "1" });

  await waitForStart(project.bombadilLog, "Bombadil");
  runner.child.kill("SIGINT");
  const { code, stderr } = await runner.done;

  assert.equal(code, 130, stderr);
  const [, ...signals] = await readLog(project.bombadilLog);
  assert.deepEqual(signals, [{ signal: "SIGINT" }]);
  await assertPreviewStopped(project);
});

test("Ctrl+C during the build stops the build, starts nothing else, and exits with 130", async () => {
  await using project = await runnerProject();
  const runner = startRunner(project, [], { VP_STUB_BUILD_HANG: "1" });

  await waitForStart(project.vpLog, "vp build");
  runner.child.kill("SIGINT");
  const { code, stderr } = await runner.done;

  assert.equal(code, 130, stderr);
  const calls = await readLog(project.vpLog);
  assert.deepEqual(
    calls.map(({ argv }) => argv),
    [["build"]],
  );
  assert.equal(isRunning(calls[0].pid), false, "vp build is still running");
  assert.deepEqual(await readLog(project.bombadilLog), []);
});

test("on a platform Bombadil has no binary for, the run stops with code 1 before anything is built", async () => {
  await using project = await runnerProject();
  // Node.js reads NODE_OPTIONS in the runner's own process, so the runner sees macOS on Intel.
  const preload = `data:text/javascript,${encodeURIComponent('Object.defineProperty(process, "platform", { value: "darwin" }); Object.defineProperty(process, "arch", { value: "x64" });')}`;

  const { code, stderr } = await startRunner(project, [], {
    NODE_OPTIONS: `--import=${preload}`,
  }).done;

  assert.equal(code, 1);
  assert.match(
    stderr,
    /^bombadil: unsupported platform darwin-x64\. Bombadil runs on darwin-arm64, linux-x64, linux-arm64\.$/m,
  );
  assert.deepEqual(await readLog(project.vpLog), []);
});

test("the runner checks the platforms the catalog entry lists", () => {
  assert.deepEqual(
    [...SUPPORTED_PLATFORMS],
    integrationCatalog.find(({ id }) => id === "bombadil")?.platforms,
  );
});

test("descendantProcesses lists grandchildren with their command lines, and isRunning follows them", async (t) => {
  const shell = spawn("sh", ["-c", "sleep 30 & wait"], { stdio: "ignore" });
  t.after(() => shell.kill("SIGKILL"));
  /** @type {{ pid: number, command: string } | undefined} */
  let sleeper;
  for (let attempt = 0; attempt < 50 && sleeper === undefined; attempt += 1) {
    await delay(20);
    sleeper = descendantProcesses(process.pid).find(({ command }) => command === "sleep 30");
  }
  assert.ok(sleeper, "the grandchild sleep process is listed");
  assert.ok(descendantProcesses(process.pid).some(({ pid }) => pid === shell.pid));
  assert.equal(runnerIsRunning(sleeper.pid), true);

  process.kill(sleeper.pid, "SIGKILL");
  await once(shell, "exit");
  assert.equal(runnerIsRunning(sleeper.pid), false);
});
