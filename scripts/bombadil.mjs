// Builds one of the repository's UI apps, serves the build with `vite preview`, and runs Bombadil's
// property-based exploration against it (#1486).
//
//   node scripts/bombadil.mjs composer [--time-limit 2m]
//
// The preview server listens on a port the operating system picks (`--port 0`), the same as the
// Playwright configurations, so concurrent runs in other worktrees never reach this server. The
// exit code is Bombadil's: 0 when the time limit passes with no violation, 2 on a property
// violation, 1 on any other error. Ctrl+C exits with 130 and SIGTERM with 143, after the build,
// the preview server, Bombadil, and Bombadil's Chrome have exited.
import { execFileSync, spawn } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs, stripVTControlCharacters } from "node:util";

const apps = {
  composer: { filter: "@calavera/composer", spec: "bombadil/composer.spec.ts" },
  "baseline-explorer": {
    filter: "@calavera/baseline-explorer",
    spec: "bombadil/baseline-explorer.spec.ts",
  },
};

/** How long `vite preview` may take to print its URL before the run fails. */
const PREVIEW_TIMEOUT_MILLIS = 30_000;

/** How long processes may take to exit after SIGTERM before they receive SIGKILL. */
const SHUTDOWN_GRACE_MILLIS = 10_000;

const usage = `Usage: node scripts/bombadil.mjs <${Object.keys(apps).join("|")}> [--time-limit 2m]`;

/**
 * Validates the arguments before anything is built. Throws with the usage line for an unknown
 * app, an unknown flag, or a time limit that is not a positive number with an s, m, h, or d
 * suffix.
 * @param {string[]} argv
 */
export function parseRunnerArgs(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: { "time-limit": { type: "string", default: "2m" } },
    });
  } catch (error) {
    throw new Error(`${error instanceof Error ? error.message : String(error)}\n${usage}`, {
      cause: error,
    });
  }
  const [appName, ...extra] = parsed.positionals;
  if (appName === undefined || !Object.hasOwn(apps, appName) || extra.length > 0) {
    throw new Error(usage);
  }
  const timeLimit = parsed.values["time-limit"];
  if (!/^\d+[smhd]$/.test(timeLimit)) {
    throw new Error(`--time-limit must be a number with s, m, h, or d, such as 5m.\n${usage}`);
  }
  if (Number.parseInt(timeLimit, 10) === 0) {
    throw new Error(`--time-limit must be greater than zero.\n${usage}`);
  }
  return { appName: /** @type {keyof typeof apps} */ (appName), timeLimit };
}

/**
 * Returns the URL in Vite's "Local:" line, or undefined while it has not been printed. Color codes
 * are removed first, because Vite colors the line when CI or FORCE_COLOR is set.
 * @param {string} output
 */
export function previewUrl(output) {
  return stripVTControlCharacters(output).match(/Local:\s+(http:\/\/127\.0\.0\.1:\d+\/)/)?.[1];
}

/**
 * Starts `vite preview` in its own process group and resolves with its URL once Vite prints it.
 * @param {string} filter
 */
function startPreview(filter) {
  const server = spawn("pnpm", ["--filter", filter, "preview", "--port", "0"], {
    detached: true,
    env: { ...process.env, NO_COLOR: "1" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  /** @type {Promise<string>} */
  const url = new Promise((resolve, reject) => {
    const timer = setTimeout(
      () =>
        reject(
          new Error(
            `vite preview printed no URL within ${PREVIEW_TIMEOUT_MILLIS / 1000} seconds.\n${output}`,
          ),
        ),
      PREVIEW_TIMEOUT_MILLIS,
    );
    const onData = (/** @type {Buffer} */ chunk) => {
      output += chunk.toString();
      const found = previewUrl(output);
      if (found) {
        clearTimeout(timer);
        resolve(found);
      }
    };
    server.stdout.on("data", onData);
    server.stderr.on("data", onData);
    server.on("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    server.on("exit", (code) => {
      clearTimeout(timer);
      reject(
        new Error(`vite preview exited with code ${code} before it printed a URL.\n${output}`),
      );
    });
  });
  return { server, url };
}

/**
 * Starts a command in its own process group, which the runner signals on shutdown. The Bombadil
 * wrapper runs its binary in the same group, so the binary receives the signal directly. pnpm moves
 * the scripts it runs into new groups and forwards the signal to them.
 * @param {string} command
 * @param {string[]} args
 */
function start(command, args) {
  return spawn(command, args, { detached: true, stdio: "inherit" });
}

/**
 * Resolves with the child's exit code, or 1 when a signal ended it.
 * @param {import("node:child_process").ChildProcess} child
 * @returns {Promise<number>}
 */
function exitCode(child) {
  return new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
}

/**
 * Lists every process below `rootPid`, with its command line, from `ps`. macOS and Linux, the
 * platforms Bombadil supports, both provide it. Chrome starts its own process group below
 * Bombadil, so signaling the runner's children does not reach it, and once a parent exits, its
 * children no longer show as descendants. Take this list before signaling.
 * @param {number} rootPid
 */
export function descendantProcesses(rootPid) {
  const output = execFileSync("ps", ["-A", "-o", "pid=,ppid=,args="], { encoding: "utf8" });
  /** @type {Map<number, { pid: number, command: string }[]>} */
  const children = new Map();
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\d+)\s(.*)$/);
    if (!match) continue;
    const [, pid, ppid, command] = match;
    const siblings = children.get(Number(ppid)) ?? [];
    siblings.push({ pid: Number(pid), command: command.trim() });
    children.set(Number(ppid), siblings);
  }
  const found = [];
  const queue = [rootPid];
  while (queue.length > 0) {
    for (const child of children.get(/** @type {number} */ (queue.shift())) ?? []) {
      found.push(child);
      queue.push(child.pid);
    }
  }
  return found;
}

/** @param {number} pid */
export function isRunning(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM: the process exists but belongs to another user.
    return /** @type {NodeJS.ErrnoException} */ (error).code === "EPERM";
  }
}

/**
 * Sends a signal to a process or process group, ignoring one that has already exited.
 * @param {number} pid A process ID, or a negative process group ID.
 * @param {NodeJS.Signals} signal
 */
function sendSignal(pid, signal) {
  try {
    process.kill(pid, signal);
  } catch (error) {
    if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ESRCH") throw error;
  }
}

/**
 * Resolves with the processes still running when they have all exited or the time is up.
 * @param {{ pid: number, command: string }[]} processes
 * @param {number} millis
 */
async function waitForExit(processes, millis) {
  const deadline = Date.now() + millis;
  let running = processes.filter(({ pid }) => isRunning(pid));
  while (running.length > 0 && Date.now() < deadline) {
    await delay(100);
    running = running.filter(({ pid }) => isRunning(pid));
  }
  return running;
}

/**
 * Stops every process the runner started and waits until they have exited: each child's process
 * group receives its stop signal, and anything still running after the grace period receives
 * SIGKILL.
 * @param {Map<import("node:child_process").ChildProcess, NodeJS.Signals>} children Each child
 *   with the signal that stops it.
 */
async function stopAll(children) {
  const processes = descendantProcesses(process.pid).filter(
    ({ command }) => !/^ps\b/.test(command),
  );
  for (const [child, stopSignal] of children) {
    if (child.pid !== undefined && child.exitCode === null && child.signalCode === null) {
      sendSignal(-child.pid, stopSignal);
    }
  }
  const running = await waitForExit(processes, SHUTDOWN_GRACE_MILLIS);
  if (running.length === 0) return;
  process.stderr.write(
    `Sending SIGKILL to ${running.length} processes still running ${SHUTDOWN_GRACE_MILLIS / 1000} seconds after the stop signal:\n${running.map(({ pid, command }) => `  ${pid} ${command}`).join("\n")}\n`,
  );
  for (const { pid } of running) sendSignal(pid, "SIGKILL");
  await waitForExit(running, 2_000);
}

async function main() {
  let options;
  try {
    options = parseRunnerArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
  const app = apps[options.appName];

  /** @type {Map<import("node:child_process").ChildProcess, NodeJS.Signals>} */
  const children = new Map();
  /** @type {Promise<void> | undefined} */
  let stopping;
  const stop = () => (stopping ??= stopAll(children));
  /** @type {number | undefined} */
  let signalExitCode;
  // Every child runs in its own process group, so the terminal's Ctrl+C reaches only the runner.
  // Stop them all, and wait for them, before exiting with the conventional code of the signal the
  // runner received. A second signal while stopping is ignored, because stopAll ends with SIGKILL.
  for (const [name, code] of /** @type {const} */ ([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ])) {
    process.on(name, () => {
      signalExitCode ??= code;
      void stop().then(() => process.exit(signalExitCode));
    });
  }

  try {
    const build = start("pnpm", ["--filter", app.filter, "build"]);
    children.set(build, "SIGTERM");
    const buildCode = await exitCode(build);
    if (buildCode !== 0) return signalExitCode ?? buildCode;

    const traces = join("bombadil", "traces");
    await mkdir(traces, { recursive: true });
    if (signalExitCode !== undefined) return signalExitCode;

    const preview = startPreview(app.filter);
    children.set(preview.server, "SIGTERM");
    const url = await preview.url;
    if (signalExitCode !== undefined) return signalExitCode;

    // The package's bin script, not `pnpm exec`, so no pnpm process sits between the runner's
    // signal and the Bombadil binary.
    const bombadil = start(join("node_modules", ".bin", "bombadil"), [
      "browser",
      "test",
      "--headless",
      "--exit-on-violation",
      "--time-limit",
      options.timeLimit,
      "--output-path",
      join(traces, `${options.appName}.bin`),
      "--output-path-overwrite",
      url,
      app.spec,
    ]);
    // WORKAROUND(@antithesishq/bombadil): on SIGTERM the binary exits and leaves Chrome running; on SIGINT it closes Chrome and prints the reproduce command | upstream: https://github.com/antithesishq/bombadil/issues/551 | remove-when: Bombadil closes Chrome on SIGTERM
    children.set(bombadil, "SIGINT");
    return await exitCode(bombadil);
  } catch (error) {
    // Stopping the preview server makes its URL promise reject; that is not an error to report.
    if (signalExitCode !== undefined) return signalExitCode;
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    return 1;
  } finally {
    await stop();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const code = await main();
  process.exit(code);
}
