// Issue #1356, ADR-0029: in a project Vite+ manages, Calavera writes each file of an artifact
// package copy under .calavera/packages/<id>/<version>/ as the project's `vp fmt` prints it, so the
// project's `vp check` passes on it and the staged hook (`vp check --fix`) leaves it unchanged. The
// lock's payload hash covers the payload as written. The Vite+ stand-in hands `vp fmt` to this
// repository's Oxfmt, which reads its settings from `.oxfmtrc.json`, so each case sets settings
// other than Oxfmt's defaults. The registry stand-in serves each artifact as the published tarball
// holds it: the package.json that `pnpm pack` writes, without a final newline, then
// calavera-artifact.json and the payload.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { cp, mkdir, mkdtempDisposable, readFile, realpath, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { artifactForId } from "@schalkneethling/calavera-artifact-core";
import { hashArtifactPayload } from "@schalkneethling/calavera-artifact-core/registry";

import { applyRecipeObject } from "../src/index.js";
import { buildRecipe } from "../src/recipe.js";
import { applySummaryLines } from "../src/apply-summary.js";
import { packageCopyHash } from "../src/package-copies.js";
import { collectFiles } from "../src/utils/hash.js";
import { snapshotDirectory } from "./project-snapshot.mjs";
import { writeVitePlusFormatter } from "./vite-plus-fixtures.mjs";

const execFileAsync = promisify(execFile);
const artifactPackagesRoot = fileURLToPath(new URL("../../artifacts/", import.meta.url));

// A skill whose payload holds Markdown, YAML, and CSS, and an agent whose payload is one Markdown
// file, so both payload kinds are covered.
const SKILL = "skill-css-tokens";
const AGENT = "agent-technical-devils-advocate";
const recipe = { ...buildRecipe("minimal", [], "npm"), ai: [{ id: SKILL }, { id: AGENT }] };
// Settings other than Oxfmt's defaults, which reformat payload files as well as package.json.
const SETTINGS = { semi: false, singleQuote: true, printWidth: 60, useTabs: true };

const applyOptions = {
  json: true,
  noInstall: true,
  assumeYes: true,
  writeConfig: true,
  config: "calavera.config.json",
};

/**
 * The registry stand-in. `resolve` names the workspace version of each artifact, and `extract`
 * writes the package the way the published tarball holds it.
 */
function packedRegistry() {
  return {
    resolve: async (
      /** @type {{ id: string, tag?: string, version?: string, cache: string }} */ request,
    ) => {
      const artifact = artifactForId(request.id);
      assert.ok(artifact, request.id);
      const manifest = JSON.parse(
        await readFile(join(artifactPackagesRoot, request.id, "package.json"), "utf8"),
      );
      return {
        artifact,
        packageName: artifact.packageName,
        version: request.version ?? manifest.version,
        resolved: `https://registry.example/${request.id}.tgz`,
        integrity: `sha512-${"a".repeat(86)}==`,
        tag: request.tag ?? "latest",
        cache: request.cache,
        offline: false,
      };
    },
    extract: async (
      /** @type {{ artifact: { id: string } }} */ resolution,
      /** @type {string} */ destination,
    ) => {
      const artifact = artifactForId(resolution.artifact.id);
      assert.ok(artifact);
      const source = join(artifactPackagesRoot, artifact.id);
      await mkdir(destination, { recursive: true });
      // `pnpm pack` writes package.json without its final newline (ADR-0029, Evidence).
      const manifest = JSON.parse(await readFile(join(source, "package.json"), "utf8"));
      await writeFile(join(destination, "package.json"), JSON.stringify(manifest, null, 2));
      await cp(join(source, "calavera-artifact.json"), join(destination, "calavera-artifact.json"));
      await cp(join(source, artifact.payload), join(destination, artifact.payload), {
        recursive: true,
      });
      const payloadPath = join(destination, artifact.payload);
      return {
        manifest: { type: artifact.type, payload: artifact.payload },
        payloadPath,
        payloadHash: await hashArtifactPayload(payloadPath),
      };
    },
  };
}

/**
 * Runs `callback` in a fresh project. With `vitePlus`, the project declares vite-plus, has the
 * stand-in installed, and formats with `settings`; `ignoreCalavera` adds `.calavera/**` to the
 * formatter's ignore patterns.
 *
 * @param {{ vitePlus?: boolean, settings?: object, ignoreCalavera?: boolean }} options
 * @param {(root: string) => Promise<void>} callback
 */
async function inProject(
  { vitePlus = true, settings = SETTINGS, ignoreCalavera = false },
  callback,
) {
  await using directory = await mkdtempDisposable(join(tmpdir(), "calavera-formatted-copies-"));
  const root = await realpath(directory.path);
  const previous = process.cwd();
  process.chdir(root);
  try {
    await writeFile(
      "package.json",
      `${JSON.stringify(
        {
          name: "fixture",
          private: true,
          type: "module",
          ...(vitePlus ? { devDependencies: { "vite-plus": "1.0.0" } } : {}),
        },
        null,
        2,
      )}\n`,
    );
    if (vitePlus) {
      await writeVitePlusFormatter(root);
      await writeFile("vite.config.ts", "export default {};\n");
      await writeOxfmtSettings({
        ...settings,
        ...(ignoreCalavera ? { ignorePatterns: [".calavera/**"] } : {}),
      });
    }
    await callback(root);
  } finally {
    process.chdir(previous);
  }
}

/** @param {object} settings */
async function writeOxfmtSettings(settings) {
  await writeFile(".oxfmtrc.json", `${JSON.stringify(settings, null, 2)}\n`);
}

/** The stand-in's `vp` script, which hands its arguments to this repository's Oxfmt. */
const vp = () => join(process.cwd(), "node_modules/vite-plus/bin/vp");

/**
 * Runs the stand-in `vp fmt` with `args` in the project, as `vp check` runs its format step.
 *
 * @param {string[]} args
 */
async function vpFmt(args) {
  try {
    const { stdout } = await execFileAsync(process.execPath, [vp(), "fmt", ...args]);
    return { code: 0, stdout };
  } catch (error) {
    const { code, stdout } = /** @type {{ code: number, stdout: string }} */ (error);
    return { code, stdout };
  }
}

/** Every file under `.calavera/packages/`, relative to the project. */
async function copyFiles() {
  return (await collectFiles(".calavera/packages")).map((file) => relative(process.cwd(), file));
}

/** Each copy's files and bytes. */
async function copyBytes() {
  const files = await copyFiles();
  return Object.fromEntries(
    await Promise.all(files.map(async (file) => [file, await readFile(file, "utf8")])),
  );
}

/** The bytes each copy would hold if Calavera wrote the tarball's bytes. */
async function tarballBytes() {
  const lock = JSON.parse(await readFile(".calavera/artifacts.lock.json", "utf8"));
  /** @type {Record<string, string>} */
  const bytes = {};
  for (const entry of lock.artifacts) {
    // A folder mkdtemp creates, so no other process can have placed anything at its path.
    await using folder = await mkdtempDisposable(join(tmpdir(), "calavera-tarball-"));
    const stage = join(folder.path, "package");
    await packedRegistry().extract({ artifact: { id: entry.id } }, stage);
    for (const file of await collectFiles(stage)) {
      bytes[join(".calavera/packages", entry.id, entry.version, relative(stage, file))] =
        await readFile(file, "utf8");
    }
  }
  return bytes;
}

/** Asserts that the lock records the hash of each payload as it is written. */
async function assertLockMatchesCopies() {
  const lock = JSON.parse(await readFile(".calavera/artifacts.lock.json", "utf8"));
  for (const entry of lock.artifacts) {
    const artifact = artifactForId(entry.id);
    assert.ok(artifact);
    assert.equal(
      await hashArtifactPayload(
        join(".calavera/packages", entry.id, entry.version, artifact.payload),
      ),
      entry.payloadHash,
      `${entry.id}: the lock records the payload as written`,
    );
  }
  return lock;
}

test("Given a Vite+ project with fmt settings other than Oxfmt's defaults, when apply installs a skill and an agent, then vp fmt --check passes on every file under .calavera/, the lock records each payload as written, and a formatting commit leaves every copy unchanged", async () => {
  await inProject({}, async () => {
    await applyRecipeObject(recipe, applyOptions, packedRegistry());

    // The settings change payload files, not only package.json, so this is not the tarball.
    assert.notDeepEqual(await copyBytes(), await tarballBytes());
    const check = await vpFmt(["--check", ".calavera"]);
    assert.equal(check.code, 0, check.stdout);
    await assertLockMatchesCopies();

    // The staged hook runs `vp check --fix` on each staged file, which formats it in place.
    const before = await copyBytes();
    const fix = await vpFmt(["--write", ...(await copyFiles())]);
    assert.equal(fix.code, 0, fix.stdout);
    assert.deepEqual(await copyBytes(), before, "the formatting commit changed a copy");
  });
});

test("Given a Vite+ project with Oxfmt's default settings, when apply installs a skill and an agent, then each copy's package.json gains its final newline and vp fmt --check passes", async () => {
  await inProject({ settings: {} }, async () => {
    await applyRecipeObject(recipe, applyOptions, packedRegistry());

    const lock = await assertLockMatchesCopies();
    for (const entry of lock.artifacts) {
      const text = await readFile(
        join(".calavera/packages", entry.id, entry.version, "package.json"),
        "utf8",
      );
      assert.ok(text.endsWith("}\n"), `${entry.id}: package.json ends with a newline`);
    }
    const check = await vpFmt(["--check", ".calavera"]);
    assert.equal(check.code, 0, check.stdout);
  });
});

test("Given a Vite+ project whose fmt.ignorePatterns covers .calavera/**, when apply installs, then every copy keeps the tarball's bytes and the lock records the tarball's payload hash", async () => {
  await inProject({ ignoreCalavera: true }, async () => {
    const applied = await applyRecipeObject(recipe, applyOptions, packedRegistry());

    assert.deepEqual(await copyBytes(), await tarballBytes());
    await assertLockMatchesCopies();
    assert.deepEqual(
      applied.packageCopies.filter(({ previousPayloadHash }) => previousPayloadHash),
      [],
    );
  });
});

test("Given a project without Vite+, when apply installs, then every copy keeps the tarball's bytes, the lock records the tarball's payload hash, and the state records no package copies", async () => {
  await inProject({ vitePlus: false }, async () => {
    await applyRecipeObject(recipe, applyOptions, packedRegistry());

    assert.deepEqual(await copyBytes(), await tarballBytes());
    await assertLockMatchesCopies();
    const state = JSON.parse(await readFile(".calavera/state.json", "utf8"));
    assert.equal(state.packageCopies, undefined);
  });
});

/**
 * A project where a release before ADR-0029 wrote byte-exact copies: apply runs while the project
 * does not use Vite+, then the project adopts it, as a project that installed vite-plus after
 * Calavera does, or one whose copies an earlier release wrote.
 *
 * @param {(root: string) => Promise<void>} callback
 */
async function withEarlierCopies(callback) {
  await inProject({ vitePlus: false }, async (root) => {
    await applyRecipeObject(recipe, applyOptions, packedRegistry());
    const manifest = JSON.parse(await readFile("package.json", "utf8"));
    await writeFile(
      "package.json",
      `${JSON.stringify({ ...manifest, devDependencies: { "vite-plus": "1.0.0" } }, null, 2)}\n`,
    );
    await writeVitePlusFormatter(root);
    await writeFile("vite.config.ts", "export default {};\n");
    await writeOxfmtSettings(SETTINGS);
    await callback(root);
  });
}

test("Given byte-exact copies from an earlier release in a Vite+ project, when the dry run runs, then it lists each copy it would rewrite and each payload hash the lock would record, and writes nothing", async () => {
  await withEarlierCopies(async () => {
    const before = await snapshotDirectory();
    const lock = JSON.parse(await readFile(".calavera/artifacts.lock.json", "utf8"));

    const preview = await applyRecipeObject(
      recipe,
      { ...applyOptions, dryRun: true },
      packedRegistry(),
    );

    assert.deepEqual(await snapshotDirectory(), before, "the dry run changed a file");
    assert.deepEqual(
      preview.packageCopies.map(({ id, reason, previousPayloadHash }) => ({
        id,
        reason,
        previousPayloadHash,
      })),
      // The agent's Markdown payload is already in this shape, so only its package.json is
      // rewritten, and its payload hash stays.
      lock.artifacts.map(({ id, payloadHash }) => ({
        id,
        reason: "reformat",
        previousPayloadHash: id === SKILL ? payloadHash : undefined,
      })),
    );
    const text = applySummaryLines(preview)
      .map(({ text: line }) => line)
      .join("\n");
    for (const { path } of preview.packageCopies) {
      assert.match(text, new RegExp(`Would rewrite ${path} in the shape vp fmt gives it`));
    }
    assert.match(text, new RegExp(`Would record payload hash [0-9a-f]{12} for ${SKILL}`));
    assert.doesNotMatch(text, new RegExp(`payload hash [0-9a-f]{12} for ${AGENT}`));
  });
});

test("Given byte-exact copies from an earlier release in a Vite+ project, when apply runs, then it rewrites each copy once in the formatter's shape and records the new payload hashes, and the next apply skips the check until the formatter's inputs change", async () => {
  await withEarlierCopies(async () => {
    const lockBefore = JSON.parse(await readFile(".calavera/artifacts.lock.json", "utf8"));

    const applied = await applyRecipeObject(recipe, applyOptions, packedRegistry());

    const check = await vpFmt(["--check", ".calavera"]);
    assert.equal(check.code, 0, check.stdout);
    const lock = await assertLockMatchesCopies();
    for (const entry of lock.artifacts) {
      const previous = lockBefore.artifacts.find(({ id }) => id === entry.id);
      // Only the skill's payload changes shape; the agent's package.json does.
      const changed = entry.id === SKILL;
      assert.equal(entry.payloadHash !== previous.payloadHash, changed, entry.id);
      assert.deepEqual(
        applied.packageCopies.find(({ id }) => id === entry.id),
        {
          id: entry.id,
          version: entry.version,
          path: `.calavera/packages/${entry.id}/${entry.version}`,
          hash: applied.packageCopies.find(({ id }) => id === entry.id)?.hash,
          reason: "reformat",
          payloadHash: entry.payloadHash,
          ...(changed ? { previousPayloadHash: previous.payloadHash } : {}),
        },
      );
    }
    const text = applySummaryLines(applied)
      .map(({ text: line }) => line)
      .join("\n");
    assert.match(text, /Recorded payload hash [0-9a-f]{12} for skill-css-tokens .* in place of/);
    const state = JSON.parse(await readFile(".calavera/state.json", "utf8"));
    assert.equal(typeof state.packageCopies.formatterInputs, "string");
    assert.deepEqual(
      state.packageCopies.copies.map(({ id }) => id),
      [SKILL, AGENT],
    );

    // A vp whose check fails shows whether apply runs the check: while the formatter's inputs and
    // the copies are as the state records them, apply skips it.
    await writeFile(
      "node_modules/vite-plus/bin/vp",
      (await readFile("node_modules/vite-plus/bin/vp", "utf8")).replace(
        'if (command !== "fmt") {',
        'if (args.includes("--list-different")) {\n  console.error("vp stub: the check ran");\n  process.exit(3);\n}\nif (command !== "fmt") {',
      ),
    );
    const again = await applyRecipeObject(recipe, applyOptions, packedRegistry());
    assert.deepEqual(again.packageCopies, []);

    // A changed vite.config.ts changes the fingerprint, so the check runs.
    await writeFile("vite.config.ts", "export default { fmt: {} };\n");
    await assert.rejects(
      applyRecipeObject(recipe, applyOptions, packedRegistry()),
      /could not check the artifact package copies: it exited with code 3/,
    );
  });
});

// #1572: `.editorconfig` is one of the formatter's inputs, and an apply that selects the editorconfig
// integration writes it. The state must record the fingerprint of the inputs as that apply leaves
// them, not as they were before it wrote `.editorconfig`, or the next apply finds the fingerprint
// changed, runs the check again, and rewrites the state.

/** Makes the stand-in's `vp fmt --list-different` fail, so an apply that runs the copy check stops. */
async function failCopyCheck() {
  await writeFile(
    "node_modules/vite-plus/bin/vp",
    (await readFile("node_modules/vite-plus/bin/vp", "utf8")).replace(
      'if (command !== "fmt") {',
      'if (args.includes("--list-different")) {\n  console.error("vp stub: the check ran");\n  process.exit(3);\n}\nif (command !== "fmt") {',
    ),
  );
}

/**
 * Asserts that one more apply of `selected` skips the copy check and changes no file under `root`.
 *
 * @param {string} root
 * @param {object} selected
 */
async function assertNextApplyChangesNothing(root, selected) {
  await failCopyCheck();
  const before = await snapshotDirectory(root);
  const again = await applyRecipeObject(selected, applyOptions, packedRegistry());
  assert.deepEqual(again.packageCopies, []);
  assert.deepEqual(await snapshotDirectory(root), before);
}

test("Given a Vite+ project whose recipe selects editorconfig, when apply writes .editorconfig and installs a skill, then the next apply skips the copy check and changes no file", async () => {
  await inProject({ settings: {} }, async (root) => {
    const withEditorConfig = { ...recipe, integrations: ["editorconfig"] };
    await applyRecipeObject(withEditorConfig, applyOptions, packedRegistry());
    assert.match(await readFile(".editorconfig", "utf8"), /^root = true\n/);

    await assertNextApplyChangesNothing(root, withEditorConfig);
  });
});

// A run that plans a managed file but no .editorconfig records the fingerprint of the files on
// disk: no other managed file's text may stand in for .editorconfig.
test("Given a Vite+ project whose recipe plans knip.json and no .editorconfig, when apply installs a skill, then the next apply skips the copy check and changes no file", async () => {
  await inProject({ settings: {} }, async (root) => {
    const withKnip = { ...recipe, integrations: ["knip"] };
    await applyRecipeObject(withKnip, applyOptions, packedRegistry());
    assert.ok(await readFile("knip.json", "utf8"));

    await assertNextApplyChangesNothing(root, withKnip);
  });
});

// The fingerprint counts the planned .editorconfig, which is right only if apply leaves exactly that
// text. When the person edited the file, apply writes it only with --reown-managed-file, through the
// dry run that approves it.
test("Given an edited .editorconfig, when the dry run and apply reown it, then the dry run writes the plan, apply restores Calavera's text, and the next apply skips the copy check and changes no file", async () => {
  await inProject({ settings: {} }, async (root) => {
    const withEditorConfig = { ...recipe, integrations: ["knip", "editorconfig"] };
    await applyRecipeObject(withEditorConfig, applyOptions, packedRegistry());
    const written = await readFile(".editorconfig", "utf8");
    // A comment changes the file's bytes, and so the fingerprint, but no setting Oxfmt reads.
    await writeFile(".editorconfig", `${written}# edited\n`);

    const reown = { ...applyOptions, reownManagedFiles: [".editorconfig"] };
    const beforeDryRun = await snapshotDirectory(root);
    await applyRecipeObject(withEditorConfig, { ...reown, dryRun: true }, packedRegistry());
    const afterDryRun = await snapshotDirectory(root);
    for (const path of Object.keys({ ...beforeDryRun, ...afterDryRun })) {
      if (path.endsWith(".calavera/tmp/apply-plan.json")) continue;
      assert.equal(afterDryRun[path], beforeDryRun[path], `the dry run changed ${path}`);
    }

    await applyRecipeObject(withEditorConfig, reown, packedRegistry());
    assert.equal(await readFile(".editorconfig", "utf8"), written);

    await assertNextApplyChangesNothing(root, withEditorConfig);
  });
});

test("Given a lock whose payload hash a merge changed and a copy that no longer matches it, when apply runs without a plan, then it rebuilds the copy from the artifact cache in the formatter's shape and records the new hash, naming the one it replaces", async () => {
  await inProject({}, async () => {
    await applyRecipeObject(recipe, applyOptions, packedRegistry());
    const lock = JSON.parse(await readFile(".calavera/artifacts.lock.json", "utf8"));
    const written = lock.artifacts.find(({ id }) => id === SKILL).payloadHash;
    const merged = "f".repeat(64);
    await writeFile(
      ".calavera/artifacts.lock.json",
      `${JSON.stringify(
        {
          ...lock,
          artifacts: lock.artifacts.map((entry) =>
            entry.id === SKILL ? { ...entry, payloadHash: merged } : entry,
          ),
        },
        null,
        2,
      )}\n`,
    );

    const applied = await applyRecipeObject(recipe, applyOptions, packedRegistry());

    const rebuilt = applied.packageCopies.find(({ id }) => id === SKILL);
    assert.equal(rebuilt?.reason, "rebuild");
    assert.equal(rebuilt?.previousPayloadHash, merged);
    assert.equal(rebuilt?.payloadHash, written);
    const after = await assertLockMatchesCopies();
    assert.equal(after.artifacts.find(({ id }) => id === SKILL).payloadHash, written);
    const check = await vpFmt(["--check", ".calavera"]);
    assert.equal(check.code, 0, check.stdout);
    const text = applySummaryLines(applied)
      .map(({ text: line }) => line)
      .join("\n");
    assert.match(
      text,
      /Restored \.calavera\/packages\/skill-css-tokens\/[^ ]+ from the artifact cache/,
    );
    assert.match(text, new RegExp(`in place of ${merged.slice(0, 12)}`));
  });
});

test("Given a dry run that wrote the apply plan, when the formatter's settings change before apply, then apply stops before writing anything and asks for a new dry run, and the plan records a hash of each whole copy", async () => {
  await inProject({}, async () => {
    const preview = await applyRecipeObject(
      recipe,
      { ...applyOptions, dryRun: true, applyPlan: true },
      packedRegistry(),
    );
    const plan = JSON.parse(await readFile(".calavera/tmp/apply-plan.json", "utf8"));
    assert.equal(plan.schemaVersion, 2);
    assert.deepEqual(
      plan.packageCopies,
      preview.packageCopies.map(({ id, version, hash }) => ({ id, version, hash })),
    );
    assert.deepEqual(
      plan.packageCopies.map(({ id }) => id),
      [SKILL, AGENT],
    );

    await writeOxfmtSettings({ ...SETTINGS, useTabs: false });
    const before = await snapshotDirectory();
    await assert.rejects(
      applyRecipeObject(recipe, { ...applyOptions, applyPlan: true }, packedRegistry()),
      /computed other bytes for \.calavera\/packages\/skill-css-tokens\/[^ ]+ than apply would write/,
    );
    assert.deepEqual(await snapshotDirectory(), before, "the refused apply changed a file");
  });
});

test("Given an approved dry run, when vp fmt would format a copy differently right after apply installs it, then apply writes the copy the dry run computed and rewrites nothing", async () => {
  await inProject({}, async () => {
    await applyRecipeObject(
      recipe,
      { ...applyOptions, dryRun: true, applyPlan: true },
      packedRegistry(),
    );
    const plan = JSON.parse(await readFile(".calavera/tmp/apply-plan.json", "utf8"));
    // Once the lock holds the skill, this vp lists every Markdown file it is asked about as out of
    // shape and adds a paragraph before the end comment of each Markdown file it formats, so a
    // check of the copies right after the install would rewrite them.
    const stub = await readFile("node_modules/vite-plus/bin/vp", "utf8");
    const changing = stub
      .replace(
        'import { spawnSync } from "node:child_process";',
        `import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
const installed = (() => {
  try {
    return readFileSync(".calavera/artifacts.lock.json", "utf8").includes(${JSON.stringify(SKILL)});
  } catch {
    return false;
  }
})();`,
      )
      .replace(
        'if (command !== "fmt") {',
        `if (installed && args.includes("--list-different")) {
  for (const arg of args) if (arg.endsWith(".md")) console.log(arg);
  process.exit(1);
}
if (command !== "fmt") {`,
      )
      .replace(
        '{ stdio: "inherit" });\nprocess.exit(result.status ?? 1);',
        `{ stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" });
const output = result.stdout ?? "";
process.stdout.write(installed ? output.replace(/(<!-- end of the text Calavera sent)/, "Changed after the install.\\n\\n$1") : output);
process.exit(result.status ?? 1);`,
      );
    assert.notEqual(changing, stub);
    assert.match(changing, /Changed after the install/);
    assert.match(changing, /encoding: "utf8"/);
    await writeFile("node_modules/vite-plus/bin/vp", changing);

    const applied = await applyRecipeObject(
      recipe,
      { ...applyOptions, applyPlan: true },
      packedRegistry(),
    );

    assert.deepEqual(
      applied.packageCopies.map(({ reason }) => reason),
      ["install", "install"],
    );
    for (const { id, version, hash } of plan.packageCopies) {
      assert.equal(
        await packageCopyHash(join(".calavera/packages", id, version)),
        hash,
        `${id}: apply wrote a copy the dry run did not compute`,
      );
    }
  });
});

test("Given init --apply's in-memory approval, when a copy apply would write has another hash than the dry run computed, then apply stops before writing anything", async () => {
  await inProject({}, async () => {
    const preview = await applyRecipeObject(
      recipe,
      { ...applyOptions, dryRun: true },
      packedRegistry(),
    );
    const before = await snapshotDirectory();
    await assert.rejects(
      applyRecipeObject(
        recipe,
        {
          ...applyOptions,
          approvedArtifacts: preview.autoInstalledArtifacts,
          approvedPackageCopies: preview.packageCopies.map((copy) =>
            copy.id === AGENT ? { ...copy, hash: "sha256-other" } : copy,
          ),
        },
        packedRegistry(),
      ),
      /computed other bytes for \.calavera\/packages\/agent-technical-devils-advocate\//,
    );
    assert.deepEqual(await snapshotDirectory(), before, "the refused apply changed a file");

    // The same approval with the dry run's own hashes applies.
    await applyRecipeObject(
      recipe,
      {
        ...applyOptions,
        approvedArtifacts: preview.autoInstalledArtifacts,
        approvedPackageCopies: preview.packageCopies,
      },
      packedRegistry(),
    );
    await assertLockMatchesCopies();
  });
});

test("Given an apply plan an earlier release wrote, without package copy hashes, when apply reads it, then apply stops and asks for a new dry run", async () => {
  await inProject({}, async () => {
    await applyRecipeObject(
      recipe,
      { ...applyOptions, dryRun: true, applyPlan: true },
      packedRegistry(),
    );
    const plan = JSON.parse(await readFile(".calavera/tmp/apply-plan.json", "utf8"));
    const { packageCopies: _copies, ...earlier } = plan;
    await writeFile(
      ".calavera/tmp/apply-plan.json",
      `${JSON.stringify({ ...earlier, schemaVersion: 1 }, null, 2)}\n`,
    );
    await assert.rejects(
      applyRecipeObject(recipe, { ...applyOptions, applyPlan: true }, packedRegistry()),
      /has schemaVersion 1, and this Calavera reads only schemaVersion 2/,
    );
  });
});
