import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));

export function generatedFormatPaths(changedPaths) {
  return [
    ...new Set(
      changedPaths.filter((path) => [".json", ".md", ".yaml", ".yml"].includes(extname(path))),
    ),
  ].sort();
}

function captureGitPaths(rootDir, args) {
  const output = execFileSync("git", args, {
    cwd: rootDir,
    encoding: "utf8",
  });
  return output.split("\n").filter(Boolean);
}

function capturePendingPaths(rootDir) {
  return [
    ...captureGitPaths(rootDir, ["diff", "--name-only", "--diff-filter=ACMR"]),
    ...captureGitPaths(rootDir, ["ls-files", "--others", "--exclude-standard"]),
  ];
}

function captureIgnoredPackages(rootDir) {
  const config = JSON.parse(readFileSync(join(rootDir, ".changeset", "config.json"), "utf8"));
  const ignoredPackages = new Set(config.ignore ?? []);

  return captureGitPaths(rootDir, ["ls-files", "--", ":(glob)**/package.json"])
    .map((manifestPath) => {
      const manifestContents = readFileSync(join(rootDir, manifestPath));
      const manifest = JSON.parse(manifestContents);
      const changelogPath = join(dirname(manifestPath), "CHANGELOG.md");

      return {
        name: manifest.name,
        manifestPath,
        manifestContents,
        changelogPath,
        changelogContents: existsSync(join(rootDir, changelogPath))
          ? readFileSync(join(rootDir, changelogPath))
          : undefined,
      };
    })
    .filter(({ name }) => ignoredPackages.has(name));
}

function restoreIgnoredPackages(rootDir, packages) {
  for (const { manifestPath, manifestContents, changelogPath, changelogContents } of packages) {
    writeFileSync(join(rootDir, manifestPath), manifestContents);

    if (changelogContents === undefined) {
      if (existsSync(join(rootDir, changelogPath))) {
        unlinkSync(join(rootDir, changelogPath));
      }
    } else {
      writeFileSync(join(rootDir, changelogPath), changelogContents);
    }
  }
}

const cliManifest = "packages/cli/package.json";
const guidanceEpochs = "packages/cli/fixtures/agent-guidance/epochs.json";
const guidanceTable = "packages/cli/src/utils/earlier-guidance.js";

function listInEpochs(contents, version) {
  const epochs = JSON.parse(contents);
  for (const kind of ["guidance", "section", "mcp"]) {
    const templates = epochs[kind];
    if (!templates?.at(-1)?.releases) {
      throw new Error(`${guidanceEpochs}: found no releases list in "${kind}"`);
    }
    if (!templates.some(({ releases }) => releases.includes(version))) {
      templates.at(-1).releases.push(version);
    }
  }
  return `${JSON.stringify(epochs, null, 2)}\n`;
}

function listInTable(contents, version) {
  return ["GUIDANCE", "SECTION", "MCP"].reduce((source, name) => {
    const start = source.indexOf(`const ${name} = [\n`);
    const end = source.indexOf("\n];\n", start);
    const templates = start === -1 || end === -1 ? "" : source.slice(start, end);
    const lastReleases = templates.lastIndexOf("releases: [");
    if (lastReleases === -1) {
      throw new Error(`${guidanceTable}: found no releases list in "${name}"`);
    }
    if (templates.includes(`"${version}"`)) return source;
    const listEnd = start + templates.indexOf("]", lastReleases);
    // A list on several lines already ends with a comma. The formatter tidies the result.
    const separator = source.slice(0, listEnd).trimEnd().endsWith(",") ? "" : ",";
    return `${source.slice(0, listEnd)}${separator} "${version}"${source.slice(listEnd)}`;
  }, contents);
}

/**
 * Lists the CLI's version in the earlier-guidance table, which names the releases that wrote each
 * agent guidance text, so that nobody has to do it by hand for every release (#1405). A version no
 * template lists goes to the last one, the text this checkout writes. A version some template
 * lists stays where it is. earlier-guidance-table.test.mjs checks the result: it fails when the
 * last template is not the text this checkout writes, or when the version is missing.
 *
 * @returns {string[]} The files it changed.
 */
function listReleasedVersion(rootDir) {
  if (!existsSync(join(rootDir, cliManifest))) return [];
  const { version } = JSON.parse(readFileSync(join(rootDir, cliManifest), "utf8"));
  // Both results are ready before either file is written, so a failure changes neither.
  const changes = [
    [guidanceEpochs, listInEpochs],
    [guidanceTable, listInTable],
  ].map(([path, list]) => {
    const contents = readFileSync(join(rootDir, path), "utf8");
    return { path, contents, listed: list(contents, version) };
  });
  const changed = changes.filter(({ contents, listed }) => contents !== listed);
  for (const { path, listed } of changed) writeFileSync(join(rootDir, path), listed);
  return changed.map(({ path }) => path);
}

export function versionPackages(options = {}) {
  const rootDir = options.rootDir ?? root;
  const changesetBin = options.changesetBin ?? join(root, "node_modules", ".bin", "changeset");
  const formatterBin = options.formatterBin ?? join(root, "node_modules", ".bin", "oxfmt");
  const commandStdio = options.commandStdio ?? "inherit";

  const pathsBeforeVersioning = new Map(
    capturePendingPaths(rootDir).map((path) => [path, readFileSync(join(rootDir, path))]),
  );
  const ignoredPackages = captureIgnoredPackages(rootDir);
  try {
    execFileSync(changesetBin, ["version"], { cwd: rootDir, stdio: commandStdio });
  } finally {
    restoreIgnoredPackages(rootDir, ignoredPackages);
  }

  const listedPaths = listReleasedVersion(rootDir);

  const generatedPaths = capturePendingPaths(rootDir).filter((path) => {
    const previousContents = pathsBeforeVersioning.get(path);
    return (
      previousContents === undefined || !previousContents.equals(readFileSync(join(rootDir, path)))
    );
  });
  const formatPaths = [
    ...new Set([...generatedFormatPaths(generatedPaths), ...listedPaths]),
  ].filter((path) => existsSync(join(rootDir, path)));

  if (formatPaths.length > 0) {
    execFileSync(formatterBin, ["--write", ...formatPaths], {
      cwd: rootDir,
      stdio: commandStdio,
    });
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  versionPackages();
}
