// A registry stand-in for CLI subprocesses, configured by the JSON file that
// CALAVERA_STUB_REGISTRY names. The file is read again on every request, so a test can move a tag,
// or change the bytes a mirror serves, between two CLI invocations. It serves the workspace
// payload of each artifact, as scripts/artifact-registry-stub.mjs does in process, including the
// files a package's `files` list leaves out of the published tarball (#1413):
//
// - `releases`: the version each artifact's tag names, keyed by artifact ID.
// - `integrity`: the integrity every resolution reports.
// - `pinnedIntegrity`: when set, the integrity a request that names an exact version gets instead,
//   as a mirror that serves other bytes for a version would.
// - `unavailable`: `id@version` pairs the registry no longer serves.
// - `origin`: the registry's origin.
// - `appendOnResolve`: when set, `{ path, text }`: each resolution first appends `text` to the file
//   at `path`, as a person saving an edit while apply installs artifacts would (#1568).
import { appendFile, cp, mkdir, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { artifactForId } from "@schalkneethling/calavera-artifact-core";
import { hashArtifactPayload } from "@schalkneethling/calavera-artifact-core/registry";

export * from "@schalkneethling/calavera-artifact-core/registry";

const artifactPackagesRoot = fileURLToPath(new URL("../../../artifacts/", import.meta.url));

async function settings() {
  const path = process.env.CALAVERA_STUB_REGISTRY;
  if (!path) throw new Error("CALAVERA_STUB_REGISTRY names no stub registry settings file.");
  return JSON.parse(await readFile(path, "utf8"));
}

/** @param {{ id: string, tag?: "latest" | "next", version?: string, cache: string, offline?: boolean }} request */
export async function resolveArtifactPackage(request) {
  const artifact = artifactForId(request.id);
  if (!artifact) throw new Error(`Unknown Calavera artifact: ${request.id}.`);
  const stub = await settings();
  if (stub.appendOnResolve) {
    await appendFile(stub.appendOnResolve.path, stub.appendOnResolve.text);
  }
  const version = request.version ?? stub.releases?.[request.id];
  if (!version) throw new Error(`No release for ${request.id}.`);
  if ((stub.unavailable ?? []).includes(`${request.id}@${version}`)) {
    throw Object.assign(
      new Error(`No matching version found for ${artifact.packageName}@${version}.`),
      {
        code: "ETARGET",
      },
    );
  }
  const origin = stub.origin ?? "https://registry.example";
  return {
    artifact,
    packageName: artifact.packageName,
    version,
    resolved: `${origin}/${request.id}-${version}.tgz`,
    integrity: (request.version && stub.pinnedIntegrity) || stub.integrity,
    tag: request.tag ?? "latest",
    cache: request.cache,
    offline: request.offline ?? false,
    registry: { origin, source: "stub", setting: null },
    warnings: [],
    repository: null,
  };
}

/**
 * @param {{ artifact: { id: string } }} resolution
 * @param {string} destination
 */
export async function extractArtifactPackage(resolution, destination) {
  const artifact = artifactForId(resolution.artifact.id);
  if (!artifact) throw new Error(`Unknown Calavera artifact: ${resolution.artifact.id}.`);
  const payloadPath = join(destination, artifact.payload);
  await mkdir(dirname(payloadPath), { recursive: true });
  await cp(join(artifactPackagesRoot, artifact.id, artifact.payload), payloadPath, {
    recursive: true,
  });
  return {
    manifest: { type: artifact.type, payload: artifact.payload },
    payloadPath,
    payloadHash: await hashArtifactPayload(payloadPath),
  };
}
