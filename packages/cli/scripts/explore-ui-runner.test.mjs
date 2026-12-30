// Issue #1497, ADR-0027 Decision 4, and issue #1660, ADR-0037 Decision 3: the managed runner that
// test:explore runs, with vp and with the commands a recipe records. The unit tests
// cover its argument parsing and the URL it reads from Vite's "Local:" line. The run tests copy
// the template into a temporary project as scripts/explore-ui.mjs and put stand-ins for vp and
// bombadil on PATH, as the package manager does when it runs a script, so they show what the
// runner starts, in which order, and that the preview server is stopped on every exit path,
// without a build, a server, or Chrome.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, readFile, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { delimiter, join } from "node:path";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

import { integrationCatalog } from "../src/catalog.js";
import { plannedManagedFiles } from "../src/managed-file-plans.js";
import {
  descendantProcesses,
  isRunning as runnerIsRunning,
  parseRunnerArgs,
  previewUrl,
  SUPPORTED_PLATFORMS,
} from "../src/templates/explore-ui.mjs";
import { createTemporaryFixture } from "./vite-plus-fixtures.mjs";

const bombadilEntry = integrationCatalog.filter(({ id }) => id === "bombadil");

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
 * outside it. The runner is the file apply writes for a recipe that records `commands` in
 * integrationOptions.bombadil, or none.
 *
 * @param {Record<string, string>} [files]
 * @param {{ build?: string[], serve: string[], path?: string }} [commands]
 */
async function runnerProject(files = {}, commands) {
  const fixture = await createTemporaryFixture("explore-ui", {});
  const project = join(fixture.root, "project");
  const bin = join(fixture.root, "bin");
  await mkdir(join(project, "scripts"), { recursive: true });
  await mkdir(bin);
  const [runner] = plannedManagedFiles(
    /** @type {any} */ (bombadilEntry),
    commands ? { bombadil: commands } : {},
  );
  assert.ok(runner);
  await writeFile(join(project, runner.path), runner.contents);
  for (const [name, source] of [
    ["vp", vpStub],
    ["app", appStub],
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
    appLog: join(fixture.root, "app.log"),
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
        APP_STUB_LOG: project.appLog,
        BOMBADIL_STUB_LOG: project.bombadilLog,
        VP_STUB_PREVIEW_LINE: "\n  ➜  Local:   http://127.0.0.1:43210/app/\n",
        ...env,
      },
      stdio: ["ignore", "pipe", "pipe"],
      // A runner that should have stopped fails its test instead of holding the suite open. On
      // SIGTERM it stops what it started.
      timeout: 60_000,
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

// Issue #1660, ADR-0037 Decisions 2 and 3: with commands from integrationOptions.bombadil, the
// runner calls them instead of vp. appStub stands in for the project's own build tool and server.

/**
 * The stand-in for the project's own tool. Each call records its argv, working directory, and
 * process ID as one JSON line in APP_STUB_LOG. `build` exits with APP_STUB_BUILD_EXIT. Any other
 * call serves on the port after `--port`: it prints APP_STUB_OUTPUT, exits with APP_STUB_EXIT when
 * that is set, and otherwise answers each request with APP_STUB_STATUS. With APP_STUB_SILENT it
 * accepts connections and never answers. With APP_STUB_LATE_EXIT it exits with that code once
 * Bombadil has started. With APP_STUB_BACKGROUND it leaves a process in the background and exits,
 * as a server that detaches does. With APP_STUB_ORPHAN it stays in the foreground, but starts a
 * worker that ignores SIGTERM through a process that then exits, and serves once the worker runs.
 */
const appStub = `#!/usr/bin/env node
const { appendFileSync, existsSync, readFileSync } = require("node:fs");
const { spawn } = require("node:child_process");
const { createServer } = require("node:http");
const argv = process.argv.slice(2);
const log = (entry) => appendFileSync(process.env.APP_STUB_LOG, JSON.stringify(entry) + "\\n");
log({ argv, cwd: process.cwd(), pid: process.pid });
const env = process.env;
if (argv[0] === "build") {
  process.exit(Number(env.APP_STUB_BUILD_EXIT ?? "0"));
} else {
  process.stdout.write(env.APP_STUB_OUTPUT ?? "");
  if (env.APP_STUB_BACKGROUND === "1") {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 60_000)"], { stdio: "ignore" });
    log({ background: child.pid });
    child.unref();
    process.exit(0);
  }
  if (env.APP_STUB_EXIT !== undefined) process.exit(Number(env.APP_STUB_EXIT));
  if (env.APP_STUB_ORPHAN === "1") {
    const worker = 'process.on("SIGTERM", () => {}); setInterval(() => {}, 60_000); require("node:fs").appendFileSync(process.env.APP_STUB_LOG, JSON.stringify({ orphan: process.pid }) + String.fromCharCode(10));';
    const parent = 'require("node:child_process").spawn(process.execPath, ["-e", process.env.APP_STUB_WORKER], { stdio: "ignore" }).unref();';
    spawn(process.execPath, ["-e", parent], { stdio: "ignore", env: { ...env, APP_STUB_WORKER: worker } });
    while (!readFileSync(env.APP_STUB_LOG, "utf8").includes('"orphan"')) {
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20);
    }
  }
  const port = Number(argv[argv.indexOf("--port") + 1]);
  createServer((request, response) => {
    log({ request: request.url });
    if (env.APP_STUB_SILENT === "1") return;
    response.writeHead(Number(env.APP_STUB_STATUS ?? "200"));
    response.end("ok");
  }).listen(port, "127.0.0.1");
  if (env.APP_STUB_LATE_EXIT !== undefined) {
    setInterval(() => {
      if (!existsSync(env.BOMBADIL_STUB_LOG)) return;
      process.stderr.write("the server crashed\\n");
      process.exit(Number(env.APP_STUB_LATE_EXIT));
    }, 50);
  }
}
`;

const serveCommand = ["app", "start", "--hostname", "127.0.0.1", "--port", "{port}"];

/** @param {Awaited<ReturnType<typeof runnerProject>>} project */
async function assertServerStopped(project) {
  const server = (await readLog(project.appLog)).find(({ argv }) => argv?.[0] === "start");
  assert.ok(server, "the recorded serve command was not started");
  assert.equal(isRunning(server.pid), false, "the server is still running");
  return server;
}

test("with recorded commands, a run builds, serves on a free port, explores the path, and never calls vp", async () => {
  await using project = await runnerProject(
    {},
    { build: ["app", "build", "--production"], serve: serveCommand, path: "/docs/" },
  );

  const { code, stdout, stderr } = await startRunner(project, ["--time-limit", "30s"], {
    BOMBADIL_STUB_EXIT: "2",
  }).done;

  assert.equal(code, 2, stderr);
  assert.deepEqual(await readLog(project.vpLog), []);
  const [build, server, ...requests] = await readLog(project.appLog);
  assert.deepEqual(build.argv, ["build", "--production"]);
  assert.equal(build.cwd, project.project);
  assert.equal(server.cwd, project.project);
  const port = server.argv.at(-1);
  assert.match(port, /^\d+$/);
  assert.deepEqual(server.argv, ["start", "--hostname", "127.0.0.1", "--port", port]);
  assert.deepEqual(requests, [{ request: "/docs/" }]);
  const url = `http://127.0.0.1:${port}/docs/`;
  assert.match(stdout, new RegExp(`^Exploring ${url} for 30s`, "m"));
  const [{ argv }] = await readLog(project.bombadilLog);
  assert.equal(argv.at(-1), url);
  await assertServerStopped(project);
});

test("with only serve recorded, a run builds nothing and explores /", async () => {
  await using project = await runnerProject({}, { serve: serveCommand });

  const { code, stderr } = await startRunner(project, []).done;

  assert.equal(code, 0, stderr);
  const [server, ...requests] = await readLog(project.appLog);
  assert.equal(server.argv[0], "start");
  assert.deepEqual(requests, [{ request: "/" }]);
  assert.deepEqual(await readLog(project.vpLog), []);
  await assertServerStopped(project);
});

test("a recorded argument with spaces and shell characters arrives unchanged, because no shell runs", async () => {
  const strange = `a  b; $HOME \`id\` $(id) * "q" 'r' \\ & | > x`;
  await using project = await runnerProject(
    {},
    { build: ["app", "build", strange], serve: ["app", "start", strange, "--port", "{port}"] },
  );

  const { code, stderr } = await startRunner(project, []).done;

  assert.equal(code, 0, stderr);
  const [build, server] = await readLog(project.appLog);
  assert.deepEqual(build.argv, ["build", strange]);
  assert.equal(server.argv[1], strange);
});

test("every {port} in the serve command is the same free port", async () => {
  await using project = await runnerProject(
    {},
    { serve: ["app", "start", "--url=http://127.0.0.1:{port}/?p={port}", "--port", "{port}"] },
  );

  const { code, stderr } = await startRunner(project, []).done;

  assert.equal(code, 0, stderr);
  const [{ argv }] = await readLog(project.appLog);
  const port = argv.at(-1);
  assert.equal(argv[1], `--url=http://127.0.0.1:${port}/?p=${port}`);
});

test("a failed recorded build stops the run with code 1 and names the command", async () => {
  await using project = await runnerProject({}, { build: ["app", "build"], serve: serveCommand });

  const { code, stderr } = await startRunner(project, [], { APP_STUB_BUILD_EXIT: "2" }).done;

  assert.equal(code, 1);
  assert.match(stderr, /^app build exited with code 2, so there is nothing to explore\.$/m);
  assert.equal((await readLog(project.appLog)).length, 1, "the server was started");
  assert.deepEqual(await readLog(project.bombadilLog), []);
});

test("a recorded command that does not exist stops the run with code 1 and names it", async () => {
  await using project = await runnerProject({}, { serve: ["no-such-command", "{port}"] });

  const { code, stderr } = await startRunner(project, []).done;

  assert.equal(code, 1);
  assert.match(stderr, /no-such-command/);
  assert.match(stderr, /ENOENT/);
  assert.deepEqual(await readLog(project.bombadilLog), []);
});

test("a recorded server that exits before it answers stops the run with code 1 and its output", async () => {
  await using project = await runnerProject({}, { serve: serveCommand });

  const { code, stderr } = await startRunner(project, [], {
    APP_STUB_OUTPUT: "error: unknown option '--no-such-flag'\n",
    APP_STUB_EXIT: "2",
  }).done;

  assert.equal(code, 1);
  assert.match(stderr, /app start --hostname 127\.0\.0\.1 --port \d+ exited with code 2/);
  assert.match(stderr, /error: unknown option '--no-such-flag'/);
  assert.doesNotMatch(stderr, /foreground/);
  assert.deepEqual(await readLog(project.bombadilLog), []);
});

test("a recorded server that exits during the exploration stops the run with code 1, not Bombadil's code", async () => {
  await using project = await runnerProject({}, { serve: serveCommand });

  const { code, stderr } = await startRunner(project, [], {
    APP_STUB_LATE_EXIT: "3",
    BOMBADIL_STUB_HANG: "1",
  }).done;

  assert.equal(code, 1);
  assert.match(stderr, /exited with code 3/);
  assert.match(stderr, /the server crashed/);
  const [bombadil] = await readLog(project.bombadilLog);
  assert.equal(isRunning(bombadil.pid), false, "Bombadil is still running");
});

test("a recorded server that never answers stops the run after 60 seconds, with its output", async () => {
  await using project = await runnerProject({}, { serve: serveCommand });
  // The runner's own clock for the wait runs 50 times as fast, so the test does not take a minute.
  const preload = `data:text/javascript,${encodeURIComponent("const timeout = AbortSignal.timeout; AbortSignal.timeout = (millis) => timeout.call(AbortSignal, millis / 50);")}`;

  const { code, stderr } = await startRunner(project, [], {
    APP_STUB_SILENT: "1",
    APP_STUB_OUTPUT: "starting\n",
    NODE_OPTIONS: `--import=${preload}`,
  }).done;

  assert.equal(code, 1);
  assert.match(
    stderr,
    /did not answer http:\/\/127\.0\.0\.1:\d+\/ within 60 seconds\. Check that it listens on 127\.0\.0\.1 and on the port that replaces \{port\}\./,
  );
  assert.match(stderr, /^starting$/m);
  assert.deepEqual(await readLog(project.bombadilLog), []);
  await assertServerStopped(project);
});

test("an error status counts as an answer, because Bombadil reports it", async () => {
  await using project = await runnerProject({}, { serve: serveCommand });

  const { code, stderr } = await startRunner(project, [], {
    APP_STUB_STATUS: "500",
    BOMBADIL_STUB_EXIT: "2",
  }).done;

  assert.equal(code, 2, stderr);
  assert.equal((await readLog(project.bombadilLog)).length, 1);
});

test("the readiness request goes to the server, not to a proxy from the environment", async () => {
  await using project = await runnerProject({}, { serve: serveCommand });
  let proxied = 0;
  // As a proxy does for an address it cannot reach.
  const proxy = createServer((_request, response) => {
    proxied += 1;
    response.writeHead(502).end();
  });
  await new Promise((resolve) => proxy.listen(0, "127.0.0.1", () => resolve(undefined)));
  const { port } = /** @type {import("node:net").AddressInfo} */ (proxy.address());

  try {
    const { code, stderr } = await startRunner(project, [], {
      NODE_USE_ENV_PROXY: "1",
      HTTP_PROXY: `http://127.0.0.1:${port}`,
      http_proxy: `http://127.0.0.1:${port}`,
      NO_PROXY: "",
      no_proxy: "",
    }).done;

    assert.equal(code, 0, stderr);
    assert.equal(proxied, 0, "the proxy received the readiness request");
    const [, ...requests] = await readLog(project.appLog);
    assert.deepEqual(requests, [{ request: "/" }]);
  } finally {
    proxy.close();
  }
});

test("a command that exited and left nothing behind receives no signal, because its number can be reused", async () => {
  await using project = await runnerProject({}, { build: ["app", "build"], serve: serveCommand });
  const signalLog = join(project.root, "signals.log");
  // Records each signal the runner sends in SIGNAL_LOG. Signal 0 only checks whether a process
  // exists.
  const preload = `data:text/javascript,${encodeURIComponent('import { appendFileSync } from "node:fs"; const kill = process.kill; process.kill = (pid, signal) => { if (signal !== 0) appendFileSync(process.env.SIGNAL_LOG, JSON.stringify({ pid, signal }) + "\\n"); return kill.call(process, pid, signal); };')}`;

  const { code, stderr } = await startRunner(project, [], {
    NODE_OPTIONS: `--import=${preload}`,
    SIGNAL_LOG: signalLog,
  }).done;

  assert.equal(code, 0, stderr);
  const [build, server] = await readLog(project.appLog);
  assert.deepEqual(build.argv, ["build"]);
  assert.deepEqual(await readLog(signalLog), [{ pid: -server.pid, signal: "SIGTERM" }]);
  await assertServerStopped(project);
});

test("a serve command that exits and leaves a process in the background fails, and that process is stopped", async () => {
  await using project = await runnerProject({}, { serve: serveCommand });

  const { code, stderr } = await startRunner(project, [], { APP_STUB_BACKGROUND: "1" }).done;

  assert.equal(code, 1);
  assert.match(stderr, /exited with code 0/);
  assert.match(stderr, /The serve command must stay in the foreground/);
  const { background } = (await readLog(project.appLog)).find((entry) => entry.background);
  assert.equal(isRunning(background), false, "the background process is still running");
});

test("a worker that a foreground server lost track of, and that ignores SIGTERM, is stopped too", async (t) => {
  await using project = await runnerProject({}, { serve: serveCommand });
  // The runner's grace period runs 10 times as fast, so the test does not take 10 seconds.
  const preload = `data:text/javascript,${encodeURIComponent("const now = Date.now; const start = now(); Date.now = () => start + (now() - start) * 10;")}`;

  const { code, stderr } = await startRunner(project, [], {
    APP_STUB_ORPHAN: "1",
    NODE_OPTIONS: `--import=${preload}`,
  }).done;

  const { orphan } = (await readLog(project.appLog)).find((entry) => entry.orphan);
  t.after(() => {
    if (isRunning(orphan)) process.kill(orphan, "SIGKILL");
  });
  assert.equal(code, 0, stderr);
  assert.equal(isRunning(orphan), false, "the worker is still running");
  assert.match(stderr, /Sending SIGKILL to 1 processes still running/);
  await assertServerStopped(project);
});

for (const [signal, expected] of /** @type {const} */ ([
  ["SIGINT", 130],
  ["SIGTERM", 143],
])) {
  test(`${signal} stops a recorded server while the runner waits for it and while Bombadil explores`, async () => {
    for (const phase of ["wait", "explore"]) {
      await using project = await runnerProject({}, { serve: serveCommand });
      const runner = startRunner(
        project,
        [],
        phase === "wait" ? { APP_STUB_SILENT: "1" } : { BOMBADIL_STUB_HANG: "1" },
      );

      if (phase === "wait") await waitForStart(project.appLog, "the server");
      else await waitForStart(project.bombadilLog, "Bombadil");
      runner.child.kill(signal);
      const { code, stderr } = await runner.done;

      assert.equal(code, expected, `${phase}: ${stderr}`);
      await assertServerStopped(project);
      const [bombadil] = await readLog(project.bombadilLog);
      assert.equal(bombadil !== undefined, phase === "explore");
      if (bombadil) assert.equal(isRunning(bombadil.pid), false, "Bombadil is still running");
    }
  });
}

test("the usage line names vp only when the runner uses it", async () => {
  await using project = await runnerProject({}, { serve: serveCommand });

  const { code, stderr } = await startRunner(project, ["--headed"]).done;

  assert.equal(code, 1);
  assert.match(stderr, /^Usage: test:explore \[--time-limit 2m\]$/m);
  assert.deepEqual(await readLog(project.appLog), []);
});
