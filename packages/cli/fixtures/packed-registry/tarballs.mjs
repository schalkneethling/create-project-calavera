// Packs workspace artifacts and serves the tarballs for the registry stand-in in registry.mjs.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export const artifactPackagesRoot = fileURLToPath(new URL("../../../artifacts/", import.meta.url));

/**
 * Packs the artifact in `directory` of packages/artifacts into a folder inside `tarballsRoot`.
 * @param {string} directory
 * @param {string} tarballsRoot
 */
export async function packArtifact(directory, tarballsRoot) {
  const packageRoot = join(artifactPackagesRoot, directory);
  const destination = join(tarballsRoot, directory);
  await mkdir(destination, { recursive: true });
  await execFileAsync("pnpm", ["pack", "--pack-destination", destination], { cwd: packageRoot });
  const name = (await readdir(destination)).find((entry) => entry.endsWith(".tgz"));
  if (!name) throw new Error(`pnpm pack produced no tarball for ${directory}.`);
  const path = join(destination, name);
  const packageJson = JSON.parse(await readFile(join(packageRoot, "package.json"), "utf8"));
  const manifest = JSON.parse(await readFile(join(packageRoot, "calavera-artifact.json"), "utf8"));
  assert.equal(manifest.id, directory, `${directory} manifest id must match its directory`);
  return {
    id: manifest.id,
    packageName: packageJson.name,
    version: packageJson.version,
    path,
    integrity: `sha512-${createHash("sha512")
      .update(await readFile(path))
      .digest("base64")}`,
  };
}

/**
 * Serves each packed tarball at /<artifact id>.tgz on a loopback port, because Calavera fetches
 * artifact tarballs only from https URLs or loopback http URLs, never from a local path (#1194).
 * @param {Map<string, { path: string }>} tarballs
 */
export async function serveTarballs(tarballs) {
  const server = createServer(async (request, response) => {
    const tarball = tarballs.get(request.url?.slice(1, -".tgz".length) ?? "");
    if (!tarball || !request.url?.endsWith(".tgz")) {
      response.writeHead(404).end();
      return;
    }
    try {
      const body = await readFile(tarball.path);
      response.writeHead(200, { "content-type": "application/octet-stream" }).end(body);
    } catch (error) {
      // Close the connection with the cause, so the CLI does not wait for a response until it times out.
      response.destroy(error instanceof Error ? error : new Error(String(error)));
    }
  });
  await new Promise((listening) => server.listen(0, "127.0.0.1", () => listening(undefined)));
  // When a name filter skips every test, Node.js runs `after` before an async `before` ends, so no
  // hook closes the server. It must not keep the process alive then.
  server.unref();
  return server;
}
