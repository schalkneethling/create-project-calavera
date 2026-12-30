// Runs the smoke test of `release:publish` on every pull request, against the workspace CLI and a
// packed workspace artifact, so a change that breaks it fails before a release does (#1661).
// `node` starts the CLI instead of `npx`, without its version checks and this computer's npm
// settings, and the registry stand-in answers with the packed artifact instead of npm. So this
// cannot find a problem in npx, in the npm registry, or in the published CLI package.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { packArtifact, serveTarballs } from "../packages/cli/fixtures/packed-registry/tarballs.mjs";
import { npxSmokeArgs, smokePublishedArtifacts } from "./release-orchestrator.mjs";
import { smokeArtifactInstall } from "./release-smoke.mjs";
import { temporaryFolder } from "./temporary-folder.mjs";

const execFileAsync = promisify(execFile);
const cliPath = fileURLToPath(new URL("../packages/cli/src/index.js", import.meta.url));
const packedRegistryPreload = new URL(
  "../packages/cli/fixtures/packed-registry/register.mjs",
  import.meta.url,
).href;
const testEnvironment = new URL("../packages/cli/scripts/test-environment.mjs", import.meta.url)
  .href;

// Any artifact will do, except one that needs a CLI version that is not released yet, because the
// workspace CLI still reports the last released version.
const ARTIFACT = "skill-release-with-confidence";

/** @type {Awaited<ReturnType<typeof packArtifact>>} */
let packed;
/** @type {import("node:http").Server | undefined} */
let server;
/** @type {NodeJS.ProcessEnv} */
let env;

const folder = await temporaryFolder({ after }, "calavera-release-smoke-test-");

before(async () => {
  packed = await packArtifact(ARTIFACT, folder);
  server = await serveTarballs(new Map([[ARTIFACT, packed]]));
  const { port } = /** @type {import("node:net").AddressInfo} */ (server.address());
  env = {
    // Leave out the npm settings of this computer and of the pnpm process that runs the tests.
    ...Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !/^npm_config_/i.test(name)),
    ),
    npm_config_userconfig: join(folder, "missing.npmrc"),
    CALAVERA_PACKED_ARTIFACTS: JSON.stringify({
      [ARTIFACT]: { ...packed, url: `http://127.0.0.1:${port}/${ARTIFACT}.tgz` },
    }),
  };
});

after(() => new Promise((closed) => (server ? server.close(closed) : closed(undefined))));

/** @type {import("./release-smoke.mjs").RunCli} */
const runCli = (args, { cwd } = {}) =>
  execFileAsync(
    process.execPath,
    ["--import", testEnvironment, "--import", packedRegistryPreload, cliPath, ...args],
    { cwd, env, timeout: 60_000 },
  );

test("the smoke test of release:publish passes with the workspace CLI and a packed artifact", async () => {
  const cli = { name: "create-project-calavera", version: "1.0.0" };
  const npxArgs = npxSmokeArgs(cli, [cli.name]);
  /** @type {string[][]} */
  const ran = [];
  await smokePublishedArtifacts(
    {
      packages: [
        { ...cli, path: "packages/cli", channel: "latest", published: false },
        {
          name: packed.packageName,
          version: packed.version,
          path: `packages/artifacts/${ARTIFACT}`,
          channel: "latest",
          published: false,
        },
      ],
    },
    (command, args, options) => {
      assert.equal(command, "npx");
      assert.deepEqual(args.slice(0, npxArgs.length), npxArgs);
      const cliArgs = args.slice(npxArgs.length);
      ran.push(cliArgs);
      return runCli(cliArgs, options);
    },
  );
  assert.deepEqual(ran, [["--help"], ["artifacts", "install", "--tag", "latest", "--yes"]]);
});

test("the release smoke test fails when another version than the released one is installed", () =>
  assert.rejects(
    smokeArtifactInstall({ id: ARTIFACT, version: "999.0.0", channel: "latest" }, runCli),
    {
      message: `The release smoke test installed ${ARTIFACT} ${packed.version} instead of 999.0.0.`,
    },
  ));
