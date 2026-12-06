// Builds one of the repository's UI apps, serves the build with `vite preview`, and runs Bombadil's
// property-based exploration against it (#1486).
//
//   node scripts/bombadil.mjs composer [--time-limit 2m]
//
// The preview server listens on a port the operating system picks (`--port 0`), the same as the
// Playwright configurations, so concurrent runs in other worktrees never reach this server. The
// exit code is Bombadil's: 0 when the time limit passes with no violation, 2 on a property
// violation, 1 on any other error. Ctrl+C exits with 130 and SIGTERM with 143, after stopping the
// preview server and Bombadil.
import { spawn } from "node:child_process";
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
 * Starts `vite preview` and resolves with its URL once Vite prints it. The server runs in its own
 * process group, so stopping it also stops the Vite process that pnpm starts.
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
  const stop = () => {
    if (server.exitCode !== null || server.signalCode !== null || server.pid === undefined) return;
    try {
      process.kill(-server.pid, "SIGTERM");
    } catch (error) {
      // ESRCH: the group exited between the check and the kill, which is the state we want.
      if (/** @type {NodeJS.ErrnoException} */ (error).code !== "ESRCH") throw error;
    }
  };
  return { url, stop };
}

/**
 * @param {string} command
 * @param {string[]} args
 * @param {(child: import("node:child_process").ChildProcess) => void} [onSpawn]
 * @returns {Promise<number>}
 */
function run(command, args, onSpawn) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { stdio: "inherit" });
    onSpawn?.(child);
    child.on("error", reject);
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
  });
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

  const buildCode = await run("pnpm", ["--filter", app.filter, "build"]);
  if (buildCode !== 0) return buildCode;

  const traces = join("bombadil", "traces");
  await mkdir(traces, { recursive: true });

  const preview = startPreview(app.filter);
  /** @type {import("node:child_process").ChildProcess | undefined} */
  let bombadil;
  // The preview server is in its own process group, so the terminal's Ctrl+C never reaches it.
  // Stop it, and Bombadil, before exiting with the signal's conventional code.
  for (const [signal, code] of /** @type {const} */ ([
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ])) {
    process.once(signal, () => {
      preview.stop();
      bombadil?.kill(signal);
      process.exit(code);
    });
  }

  try {
    const url = await preview.url;
    return await run(
      "pnpm",
      [
        "exec",
        "bombadil",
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
      ],
      (child) => {
        bombadil = child;
      },
    );
  } catch (error) {
    process.stderr.write(
      `${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
    );
    return 1;
  } finally {
    preview.stop();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(await main());
}
