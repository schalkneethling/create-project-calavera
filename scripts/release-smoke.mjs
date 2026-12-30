// The smoke test that `release:publish` runs on the packages it has just published (#1661).
//
// A smoke test that runs only after a publish goes out of date unnoticed: its first failure is in a
// release. release-smoke.test.mjs therefore runs smokePublishedArtifacts of release-orchestrator.mjs,
// which calls these functions, in `pnpm quality` against the workspace CLI. A new step must go
// through smokePublishedArtifacts too, and start commands only with the function it is given.
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";

/**
 * Starts the CLI with `args`, in `cwd` when it is given, and throws when it fails.
 * @typedef {(args: string[], options?: { cwd?: string }) => unknown} RunCli
 */

/** @param {string} path @param {unknown} value */
function writeJson(path, value) {
  return writeFile(path, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Checks that the CLI starts.
 * @param {RunCli} runCli
 */
export async function smokeCliHelp(runCli) {
  await runCli(["--help"]);
}

/**
 * Installs one artifact into a disposable project with `artifacts install`, and checks that the
 * project's lock names the expected version.
 * @param {{ id: string, version: string, channel: string }} artifact
 * @param {RunCli} runCli
 */
export async function smokeArtifactInstall({ id, version, channel }, runCli) {
  const directory = await mkdtemp(join(tmpdir(), "calavera-release-smoke-"));
  try {
    await writeJson(join(directory, "package.json"), { name: basename(directory), private: true });
    await writeJson(join(directory, "calavera.config.json"), {
      version: 1,
      profile: "minimal",
      packageManager: "npm",
      integrations: [],
      ai: [{ id }],
      scripts: {},
    });
    // `artifacts install` works only in a project that Calavera manages. `--managed --new` would also
    // run `vp create`, so this records the mode as that command does.
    await mkdir(join(directory, ".calavera"));
    await writeJson(join(directory, ".calavera", "state.json"), { version: 1, managed: true });
    await runCli(["artifacts", "install", "--tag", channel, "--yes"], { cwd: directory });
    const lock = JSON.parse(
      await readFile(join(directory, ".calavera", "artifacts.lock.json"), "utf8"),
    );
    const installed = lock.artifacts.find((/** @type {{ id: string }} */ entry) => entry.id === id);
    if (installed?.version !== version) {
      throw new Error(
        `The release smoke test installed ${id} ${installed?.version ?? "nothing"} instead of ${version}.`,
      );
    }
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
