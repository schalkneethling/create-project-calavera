// @ts-check
import { readFile, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

import { fileExists } from "../utils/fs.js";
import { isNotEmptyString } from "../utils/guards.js";
import { collectFiles, hashDirectory, hashFile, textHash } from "../utils/hash.js";
import { BOOTSTRAP_SKILL_ID } from "./catalog.js";
import {
  assertOverwriteKind,
  fileOverwrite,
  folderOverwrite,
  overwriteRefusal,
} from "../overwrites.js";
import { ProjectWriteRefusal, directProjectWriter } from "../utils/project-writer.js";
import { normalizeAiItems } from "./recipe-items.js";

/**
 * @typedef {import("../state.js").CalaveraState} CalaveraState
 * @typedef {import("../utils/project-writer.js").ProjectWriter} ProjectWriter
 *
 * @typedef {"skill" | "hook" | "agent"} AiArtifactType
 *
 * @typedef {object} ResolvedAiArtifact
 * @property {string} id The catalog ID, also for a legacy entry, which `source` names by its legacy
 *   path. The lock, and the wiring records apply writes for an entry that names an ID, name an
 *   artifact by this ID (#1119).
 * @property {number} index
 * @property {string} sourcePath
 * @property {string} source
 * @property {string} name
 * @property {AiArtifactType} type
 * @property {string} path
 * @property {string} [target]
 *
 * @typedef {object} AiArtifactState
 * @property {AiArtifactType} type
 * @property {string} name
 * @property {string} source
 * @property {string} path
 * @property {string} hash
 * @property {string} [target]
 *
 * @typedef {{ type: string, path: string, category?: "ai", aiType?: AiArtifactType, name?: string, reason?: string, action?: "write" | "update", ownership?: "project", leftOutFilters?: string[] }} AiChange
 *
 * @typedef {import("../state.js").CodeRabbitFilterRecord} CodeRabbitFilterRecord
 */

const AI_HOOK_FILES = Object.freeze(["hook.mjs", "settings-fragment.json"]);
const CODEX_AGENT_TARGET = "codex";
export const CODE_RABBIT_CONFIG_PATH = ".coderabbit.yaml";
// The filter that keeps Calavera's extracted artifact packages out of reviews. `eject` reports it
// in a `.coderabbit.yaml` that Calavera did not create, because the packages go with `eject`.
export const CODE_RABBIT_PACKAGES_FILTER = "!.calavera/packages/**";
const CODE_RABBIT_SKILL_FILTERS = Object.freeze([
  "!.claude/skills/**",
  "!.agents/skills/**",
  "!.agents/agents/claude-code/**",
  CODE_RABBIT_PACKAGES_FILTER,
  "!pnpm-lock.yaml",
]);
// The first line of every `.coderabbit.yaml` Calavera creates whole. Adding filters to an existing
// file never adds it, so `eject` recognizes a file Calavera created by it (ADR-0017, Decision 2).
export const CODE_RABBIT_CONFIG_FIRST_LINE =
  "# CodeRabbit configuration — https://docs.coderabbit.ai/reference/yaml-template";
const CODE_RABBIT_SKILL_CONFIG = `${CODE_RABBIT_CONFIG_FIRST_LINE}
#
# The skill, agent, and package directories below contain vendored AI-agent
# artifacts copied from upstream packages. Findings in those files belong
# upstream, so excluding them keeps reviews focused on project code.

reviews:
  path_filters:
    - "!.claude/skills/**"
    - "!.agents/skills/**"
    - "!.agents/agents/claude-code/**"
    - "!.calavera/packages/**"
    - "!pnpm-lock.yaml"
`;

/**
 * The sentence that names the filters apply leaves out of `.coderabbit.yaml` because Calavera added
 * them earlier and the project removed them (#1408). The apply summary prints it under the file's
 * line, and the bootstrap after it.
 *
 * @param {string[]} filters
 * @param {boolean} dryRun
 */
export function leftOutFiltersSentence(filters, dryRun) {
  const quoted = filters.map((filter) => JSON.stringify(filter)).join(", ");
  const noun = filters.length === 1 ? "path filter" : "path filters";
  return `${dryRun ? "Would leave out" : "Left out"} the ${noun} ${quoted}, which Calavera added earlier and the project removed.`;
}

/**
 * The record of the filters Calavera added to a project-owned `.coderabbit.yaml` after this run
 * (#1408). `added` gains `addedNow`; `removed` lists each added filter the file no longer holds. A
 * recorded filter this release no longer adds keeps its earlier place in `removed`, because the
 * file is not compared with it.
 *
 * @param {CodeRabbitFilterRecord} previous
 * @param {Set<string>} held The filters in the file after this run.
 * @param {string[]} addedNow
 * @returns {CodeRabbitFilterRecord}
 */
function nextCodeRabbitFilterRecord(previous, held, addedNow) {
  const added = [
    ...previous.added,
    ...addedNow.filter((filter) => !previous.added.includes(filter)),
  ];
  const removed = added.filter((filter) =>
    CODE_RABBIT_SKILL_FILTERS.includes(filter)
      ? !held.has(filter)
      : previous.removed.includes(filter),
  );
  return { added, removed };
}

/**
 * The change the skill filters need in `.coderabbit.yaml`: unchanged when the file already holds
 * every one of them, apart from those Calavera added earlier and the project removed (#1408).
 * `record` is the record of added filters the state keeps after this run, and `leftOutFilters` the
 * removed filters this run names, those the previous record did not list as removed yet. `original` is
 * the text that the filters were merged into.
 *
 * @param {CodeRabbitFilterRecord} previousRecord
 * @returns {Promise<({ contents: string, original?: string, type: "write" | "update" } | { type: "unchanged" }) & { record: CodeRabbitFilterRecord, leftOutFilters: string[] }>}
 */
async function planCodeRabbitSkillConfig(previousRecord) {
  if (!(await fileExists(CODE_RABBIT_CONFIG_PATH))) {
    // A file Calavera creates whole holds every filter, so none is left out. Its filters are not
    // recorded as added (#1408 covers a file the project owns), but an earlier record is kept.
    return {
      contents: CODE_RABBIT_SKILL_CONFIG,
      type: "write",
      record: nextCodeRabbitFilterRecord(previousRecord, new Set(CODE_RABBIT_SKILL_FILTERS), []),
      leftOutFilters: [],
    };
  }

  const { LineCounter, isMap, isScalar, isSeq, parseDocument, visit } = await import("yaml");
  let current;
  try {
    current = await readFile(CODE_RABBIT_CONFIG_PATH, "utf8");
  } catch (error) {
    // A file system error names the path and the code, never the file's text.
    const code = /** @type {NodeJS.ErrnoException} */ (error).code ?? "unknown error";
    throw new Error(`Cannot update ${CODE_RABBIT_CONFIG_PATH}: cannot read it (${code}).`, {
      cause: error,
    });
  }
  const lineCounter = new LineCounter();
  const document = parseDocument(current, { lineCounter });

  if (document.errors.length > 0) {
    // The parser's message quotes the lines around each error, so only the position and the
    // parser's code reach the output (#1083).
    const positions = document.errors.map(({ code, linePos }) => {
      const start = linePos?.[0];
      return start ? `line ${start.line}, column ${start.col} (${code})` : `${code} (no position)`;
    });
    throw new Error(
      `Cannot update ${CODE_RABBIT_CONFIG_PATH}: it is not valid YAML at ${positions.join("; ")}.`,
    );
  }
  // An empty file has no contents, and `set` makes it a mapping. A top-level list or scalar
  // makes `set` throw a message that does not name the file (#1083).
  if (document.contents !== null && !isMap(document.contents)) {
    throw new Error(`Cannot update ${CODE_RABBIT_CONFIG_PATH}: the top level must be a mapping.`);
  }

  // `set` stores a plain JavaScript value as is, so new collections go through
  // `createNode`; otherwise `isMap` and `isSeq` reject them (#1068).
  if (document.get("reviews", true) === undefined) {
    document.set("reviews", document.createNode({}));
  }
  const reviews = document.get("reviews", true);
  if (!isMap(reviews)) {
    throw new Error(`Cannot update ${CODE_RABBIT_CONFIG_PATH}: reviews must be a mapping.`);
  }

  if (
    reviews.get("path_filters", true) === undefined &&
    CODE_RABBIT_SKILL_FILTERS.every((filter) => previousRecord.added.includes(filter))
  ) {
    // #1408: the project removed the list, and with it every filter Calavera added, so apply adds
    // none and creates no list. The merge key check below is for a list apply would create.
    const record = nextCodeRabbitFilterRecord(previousRecord, new Set(), []);
    const leftOutFilters = record.removed.filter(
      (filter) => !previousRecord.removed.includes(filter),
    );
    return { type: "unchanged", record, leftOutFilters };
  }
  if (reviews.get("path_filters", true) === undefined) {
    // A local `path_filters` list would replace the list that `<<` merges in.
    // `yaml` exports no merge-key check, so this mirrors the test in its merge
    // tag (`yaml/dist/schema/yaml-1.1/merge.js`): a plain `<<` key holds the
    // string "<<", while `!!merge <<`, `<<` under `%YAML 1.1`, and `? !!merge`
    // hold Symbol(<<).
    const isMergeKey = (/** @type {unknown} */ value) =>
      value === "<<" || (typeof value === "symbol" && value.description === "<<");
    if (reviews.items.some(({ key }) => isScalar(key) && isMergeKey(key.value))) {
      throw new Error(
        `Cannot update ${CODE_RABBIT_CONFIG_PATH}: reviews uses a \`<<\` merge key, so a new path_filters list would replace the merged one. Add path_filters to reviews yourself, then run apply again.`,
      );
    }
    // An empty `reviews: {}` is written in flow style; switch it to block style
    // so the filters are written as a list, not on one line.
    if (reviews.items.length === 0) reviews.flow = false;
    reviews.set("path_filters", document.createNode([]));
  }
  const pathFilters = reviews.get("path_filters", true);
  if (!isSeq(pathFilters)) {
    throw new Error(
      `Cannot update ${CODE_RABBIT_CONFIG_PATH}: reviews.path_filters must be an array.`,
    );
  }

  const existingFilters = new Set(pathFilters.toJSON().map(String));
  // #1408: a filter Calavera added earlier that the file lacks was removed by the project, so it is
  // the project's edit, and apply leaves it out. Every other missing filter is added.
  const missingFilters = CODE_RABBIT_SKILL_FILTERS.filter(
    (filter) => !existingFilters.has(filter) && !previousRecord.added.includes(filter),
  );
  const record = nextCodeRabbitFilterRecord(
    previousRecord,
    new Set([...existingFilters, ...missingFilters]),
    missingFilters,
  );
  const leftOutFilters = record.removed.filter(
    (filter) => !previousRecord.removed.includes(filter),
  );
  // An alias shares the anchored node, so every alias of an anchored `reviews`
  // mapping or `path_filters` list would gain the filters too.
  const anchored = [
    { label: "reviews", node: reviews },
    { label: "reviews.path_filters", node: pathFilters },
  ].find(({ node }) => node.anchor);
  if (missingFilters.length > 0 && anchored) {
    // The anchor name is file text, so the message gives where the anchored value starts. With
    // default options, the parsed node keeps no position for the anchor itself (#1083). Only a
    // parsed node has an anchor, so it always has a range.
    const { line, col } = lineCounter.linePos(anchored.node.range?.[0] ?? 0);
    throw new Error(
      `Cannot update ${CODE_RABBIT_CONFIG_PATH}: ${anchored.label}, which starts at line ${line}, column ${col}, has an anchor, so its aliases would change too. Add these to reviews.path_filters yourself, then run apply again: ${missingFilters.join(", ")}`,
    );
  }
  // A file that already holds every filter, apart from those the project removed (#1408), is left
  // as it is, because writing it again would change text the person wrote, such as mixed line
  // endings or spacing (#1083). A new `reviews` or `path_filters` is created only when apply adds
  // a filter, so it never reaches this return.
  if (missingFilters.length === 0) return { type: "unchanged", record, leftOutFilters };

  // `parseDocument` accepts an alias whose anchor is missing or comes later, but `toString`
  // throws a message that quotes the alias name and does not name the file (#1083).
  /** @type {string[]} */
  const unresolvedAliases = [];
  visit(document, {
    Alias: (_key, node) => {
      if (node.resolve(document) === undefined && node.range) {
        const { line, col } = lineCounter.linePos(node.range[0]);
        unresolvedAliases.push(`line ${line}, column ${col}`);
      }
    },
  });
  if (unresolvedAliases.length > 0) {
    throw new Error(
      `Cannot update ${CODE_RABBIT_CONFIG_PATH}: an alias has no anchor before it at ${unresolvedAliases.join("; ")}.`,
    );
  }
  for (const filter of missingFilters) pathFilters.add(filter);

  // `toString` writes `\n` line endings and drops a byte order mark, so a file that uses Windows
  // line endings gets them back on every line, and a file that starts with a byte order mark keeps
  // it (#1083).
  let written;
  try {
    written = document.toString({ lineWidth: 0 });
  } catch (error) {
    // The writer's messages quote anchor and alias names from the file, so only the error's
    // type reaches the output, and the error is not kept as the cause (#1083).
    const type = error instanceof Error ? error.name : typeof error;
    throw new Error(`Cannot update ${CODE_RABBIT_CONFIG_PATH}: the YAML writer failed (${type}).`);
  }
  const lineEndings = current.includes("\r\n") ? written.replaceAll("\n", "\r\n") : written;
  const contents = current.startsWith("\uFEFF") ? `\uFEFF${lineEndings}` : lineEndings;
  return { contents, original: current, type: "update", record, leftOutFilters };
}

/**
 * @param {ResolvedAiArtifact} artifact
 * @returns {boolean}
 */
function isCodexAgentArtifact(artifact) {
  return artifact.type === "agent" && artifact.target === CODEX_AGENT_TARGET;
}

/**
 * @param {string} value
 * @returns {string}
 */
function tomlString(value) {
  return JSON.stringify(value);
}

/**
 * @param {string} frontmatter
 * @returns {Record<string, string>}
 */
function parseSimpleFrontmatter(frontmatter) {
  /** @type {Record<string, string>} */
  const fields = {};

  for (const line of frontmatter.split("\n")) {
    const separatorIndex = line.indexOf(":");

    if (separatorIndex <= 0) {
      continue;
    }

    const key = line.slice(0, separatorIndex).trim();
    const value = line.slice(separatorIndex + 1).trim();

    if (key) {
      fields[key] = value;
    }
  }

  return fields;
}

/**
 * @param {string} markdown
 * @returns {{ frontmatter: Record<string, string>, body: string }}
 */
function parseAgentMarkdown(markdown) {
  const normalized = markdown.replaceAll("\r\n", "\n");

  if (!normalized.startsWith("---\n")) {
    throw new Error("Agent Markdown must start with YAML frontmatter.");
  }

  const closingMarker = normalized.indexOf("\n---\n", 4);

  if (closingMarker === -1) {
    throw new Error("Agent Markdown must include closing YAML frontmatter.");
  }

  return {
    frontmatter: parseSimpleFrontmatter(normalized.slice(4, closingMarker)),
    body: normalized.slice(closingMarker + "\n---\n".length).trim(),
  };
}

/**
 * @param {string} markdown
 * @returns {string}
 */
export function createCodexAgentToml(markdown) {
  const { frontmatter, body } = parseAgentMarkdown(markdown);
  const name = frontmatter.name;
  const description = frontmatter.description;

  if (!isNotEmptyString(name) || !isNotEmptyString(description) || !isNotEmptyString(body)) {
    throw new Error(
      "Codex agent adapter requires source Markdown with name, description, and body instructions.",
    );
  }

  const lines = [
    "# Generated by create-project-calavera from a bundled Markdown agent.",
    "# Source model metadata is omitted because Codex custom agents use Codex model IDs.",
    `name = ${tomlString(name)}`,
    `description = ${tomlString(description)}`,
    `developer_instructions = ${tomlString(body)}`,
  ];

  return `${lines.join("\n")}\n`;
}

/**
 * @param {{ catalogId: string, src: string }} item
 * @param {Map<string, string>} sourcePaths
 */
function resolveAiSourcePath(item, sourcePaths) {
  return sourcePaths.get(item.catalogId) ?? sourcePaths.get(item.src) ?? item.src;
}

/**
 * @param {AiArtifactType} type
 * @param {string} sourcePath
 * @param {number} index
 * @returns {string}
 */
function inferAiSourceName(type, sourcePath, index) {
  if (type === "agent") {
    if (!sourcePath.endsWith(".md")) {
      throw new Error(
        `AI item at index ${index} agent source must point to a Markdown file: ${sourcePath}.`,
      );
    }

    return basename(sourcePath, ".md");
  }

  return basename(sourcePath);
}

/**
 * @param {AiArtifactType} type
 * @param {string} name
 * @param {string | undefined} target
 * @returns {string}
 */
function aiInstallPath(type, name, target) {
  if (type === "skill") {
    return join(AI_OUTPUT_FOLDERS.skill, name);
  }

  if (!target) {
    throw new Error(`AI ${type} items require an output target.`);
  }

  if (type === "hook") {
    return join(AI_OUTPUT_FOLDERS.hook, target, `${name}.mjs`);
  }

  if (target === CODEX_AGENT_TARGET) {
    return join(AI_OUTPUT_FOLDERS.codexAgent, `${name}.toml`);
  }

  return join(AI_OUTPUT_FOLDERS.agent, target, `${name}.md`);
}

/** The project folders `aiInstallPath` installs into; every AI artifact output lies below one. */
const AI_OUTPUT_FOLDERS = Object.freeze({
  skill: ".agents/skills",
  hook: ".agents/hooks",
  agent: ".agents/agents",
  codexAgent: ".codex/agents",
});

/**
 * The base Calavera skill, which the `--init` bootstrap installs and records without a lock entry,
 * without `--config` or when the recipe given with it selects `skill-calavera` (ADR-0026), and
 * which `skill-calavera` installs to when a recipe selects it. `eject` removes it, and the phase
 * function reads it to tell a bootstrapped project (ADR-0020, Decision 2).
 */
export const BASE_SKILL_PATH = `${AI_OUTPUT_FOLDERS.skill}/calavera`;

/**
 * Whether the recipe selects the base Calavera skill, through an ID entry or a legacy entry that
 * resolves to it (ADR-0026, Decision 1).
 *
 * @param {{ ai?: unknown }} recipe A validated recipe.
 */
export function recipeSelectsBootstrapSkill(recipe) {
  return normalizeAiItems(recipe.ai).some(({ catalogId }) => catalogId === BOOTSTRAP_SKILL_ID);
}

/**
 * The recipe without the base skill, or the same object when it does not select it.
 *
 * @template {{ ai?: unknown }} Recipe
 * @param {Recipe} recipe A validated recipe.
 * @returns {Recipe}
 */
export function withoutBaseSkill(recipe) {
  if (!Array.isArray(recipe.ai) || !recipeSelectsBootstrapSkill(recipe)) return recipe;
  const ids = normalizeAiItems(recipe.ai).map(({ catalogId }) => catalogId);
  return { ...recipe, ai: recipe.ai.filter((_item, index) => ids[index] !== BOOTSTRAP_SKILL_ID) };
}

/**
 * ADR-0026, Decision 7: the note `apply` adds when the recipe does not select the base skill and
 * the state records a folder that is still there. `apply` keeps the files and the record, because
 * only `eject` removes the base skill (ADR-0017). It is a note, not a change, so a second dry run
 * still reports no change (#617). It names the recipe, not a path, because the MCP tools apply a
 * recipe that no file holds, and it starts with a word, not a command, so nothing reads it as a
 * step to run.
 *
 * @param {{ ai?: unknown }} recipe A validated recipe.
 * @param {CalaveraState} previousState
 * @returns {Promise<string[]>}
 */
export async function keptBaseSkillNotes(recipe, previousState) {
  if (
    recipeSelectsBootstrapSkill(recipe) ||
    stateAiArtifactForPath(previousState, BASE_SKILL_PATH) === undefined ||
    !(await fileExists(BASE_SKILL_PATH))
  ) {
    return [];
  }
  return [
    `${BASE_SKILL_PATH} stays: the recipe does not select ${BOOTSTRAP_SKILL_ID}, and only eject removes the base Calavera skill and its record.`,
  ];
}

/**
 * The project folders AI artifact outputs, and so the artifact transaction's AI targets, lie
 * strictly below (#1193).
 */
export const AI_ARTIFACT_OUTPUT_FOLDERS = Object.freeze(Object.values(AI_OUTPUT_FOLDERS));

/**
 * @param {string} hookPath
 * @returns {string}
 */
function hookSettingsInstallPath(hookPath) {
  return join(dirname(hookPath), `${basename(hookPath, ".mjs")}.settings-fragment.json`);
}

/**
 * @param {{ type: AiArtifactType, path: string }} artifact
 * @returns {string[]}
 */
export function aiArtifactOutputPaths(artifact) {
  return artifact.type === "hook"
    ? [artifact.path, hookSettingsInstallPath(artifact.path)]
    : [artifact.path];
}

/**
 * @param {string} directory
 * @returns {Promise<string>}
 */
async function hashHookDirectory(directory) {
  const hashes = await Promise.all(
    AI_HOOK_FILES.map((fileName) => hashFile(join(directory, fileName))),
  );
  return hashes.join(".");
}

/**
 * @param {string} hookPath
 * @returns {Promise<string>}
 */
async function hashHookInstall(hookPath) {
  const settingsPath = hookSettingsInstallPath(hookPath);
  const hashes = [await hashFile(hookPath)];

  if (await fileExists(settingsPath)) {
    hashes.push(await hashFile(settingsPath));
  }

  return hashes.join(".");
}

/**
 * @param {AiArtifactType} type
 * @param {string} sourcePath
 * @param {number} index
 */
export async function assertAiSourceExists(type, sourcePath, index) {
  let sourceStats;

  try {
    sourceStats = await stat(sourcePath);
  } catch {
    throw new Error(`AI item at index ${index} references missing ${type} source: ${sourcePath}.`);
  }

  const isExpectedKind = type === "agent" ? sourceStats.isFile() : sourceStats.isDirectory();

  if (!isExpectedKind) {
    throw new Error(
      `AI item at index ${index} expected ${type} source "${sourcePath}" to be a ${type === "agent" ? "file" : "directory"}.`,
    );
  }
}

/**
 * @param {AiArtifactType} type
 * @param {string} sourcePath
 * @param {string | undefined} target
 * @returns {Promise<string>}
 */
async function hashAiSource(type, sourcePath, target) {
  if (type === "skill") {
    return hashDirectory(sourcePath);
  }

  if (type === "hook") {
    return hashHookDirectory(sourcePath);
  }

  if (target === CODEX_AGENT_TARGET) {
    return textHash(createCodexAgentToml(await readFile(sourcePath, "utf8")));
  }

  return hashFile(sourcePath);
}

/**
 * The hash `apply` records for each output of an artifact, in the order of
 * `aiArtifactOutputPaths`, computed from the package's payload. A hook has two outputs, the script
 * and its settings fragment; every other type has one. An output matches its package when
 * `hashAiInstall` of the installed path equals the hash at the same position.
 *
 * @param {AiArtifactType} type
 * @param {string} sourcePath The payload path of the extracted package.
 * @param {string | undefined} target
 * @returns {Promise<string[]>}
 */
export async function aiOutputSourceHashes(type, sourcePath, target) {
  return type === "hook"
    ? Promise.all([
        hashFile(join(sourcePath, "hook.mjs")),
        hashFile(join(sourcePath, "settings-fragment.json")),
      ])
    : [await hashAiSource(type, sourcePath, target)];
}

/**
 * @param {AiArtifactType} type
 * @param {string} installPath
 * @param {string} [target]
 * @returns {Promise<string>}
 */
export async function hashAiInstall(type, installPath, target) {
  if (type === "skill") {
    return hashDirectory(installPath);
  }

  if (type === "hook") {
    return hashFile(installPath);
  }

  if (target === CODEX_AGENT_TARGET) {
    return textHash(await readFile(installPath, "utf8"));
  }

  return hashFile(installPath);
}

/**
 * @param {{ ai?: unknown }} recipe
 * @returns {ResolvedAiArtifact[]}
 */
export function resolveAiArtifacts(recipe, sourcePaths = new Map()) {
  /** @type {Map<string, ResolvedAiArtifact>} */
  const deduped = new Map();

  for (const [index, item] of normalizeAiItems(recipe.ai).entries()) {
    const { type, target } = item;
    const sourcePath = resolveAiSourcePath(item, sourcePaths);
    const name = inferAiSourceName(type, item.src, index);
    const key = [type, target, name].filter(Boolean).join(":");

    if (!deduped.has(key)) {
      deduped.set(key, {
        id: item.catalogId,
        index,
        sourcePath,
        source: item.id ?? item.src,
        name,
        target,
        type,
        path: aiInstallPath(type, name, target),
      });
    }
  }

  return [...deduped.values()];
}

/**
 * @param {CalaveraState} state
 * @param {string} path
 * @returns {AiArtifactState | undefined}
 */
function stateAiArtifactForPath(state, path) {
  return state.aiArtifacts.find((artifact) => artifact.path === path);
}

/**
 * Copies the files of a skill directory, the same files `hashDirectory` hashes, one at a time.
 * Not `fs.promises.cp`, because Yarn 2 and later serve Calavera from a zip archive, and Yarn's
 * Plug'n'Play `fs` patch does not cover `cp`: Node's directory copy then looks the zip path up on
 * the real file system and fails with ENOTDIR (#939). A skill source holds no symbolic links to
 * leave out: recipe sources are catalog entries, pacote's extract drops links from registry
 * payloads, and the bundled skill holds regular files only.
 *
 * @param {string} source
 * @param {string} target
 * @param {ProjectWriter} writer
 */
async function copySkillDirectory(source, target, writer) {
  // Created again up front, as `cp` did, so a skill without files still installs as a directory.
  await writer.replaceFolder(target);
  for (const file of await collectFiles(source)) {
    await writer.copyFile(file, join(target, relative(source, file)));
  }
}

/**
 * @param {ResolvedAiArtifact} artifact
 * @param {string | undefined} outputRoot
 * @param {ProjectWriter} writer
 * @param {() => Promise<void>} [beforeSettings] Runs between the two writes of a hook, so the
 *   settings fragment is checked right before it is written too.
 */
async function copyAiArtifact(artifact, outputRoot, writer, beforeSettings) {
  const installPath = outputRoot ? resolve(outputRoot, artifact.path) : resolve(artifact.path);

  if (artifact.type === "skill") {
    await copySkillDirectory(artifact.sourcePath, installPath, writer);
    return;
  }

  if (artifact.type === "hook") {
    await writer.writeFile(installPath, await readFile(join(artifact.sourcePath, "hook.mjs")));
    await beforeSettings?.();
    await writer.writeFile(
      hookSettingsInstallPath(installPath),
      await readFile(join(artifact.sourcePath, "settings-fragment.json")),
    );

    return;
  }

  if (isCodexAgentArtifact(artifact)) {
    await writer.writeFile(
      installPath,
      createCodexAgentToml(await readFile(artifact.sourcePath, "utf8")),
    );
    return;
  }

  await writer.writeFile(installPath, await readFile(artifact.sourcePath));
}

/**
 * Why apply does not write over the output at `path`, or undefined when it may: the output is
 * missing, equals its source, or is as an earlier run recorded it.
 *
 * @param {ResolvedAiArtifact} artifact
 * @param {string} path
 * @param {string} sourceHash
 * @param {CalaveraState} previousState
 * @returns {Promise<{ reason: "edited" | "unrecorded", refusal: string } | undefined>}
 */
async function unsafeAiWrite(artifact, path, sourceHash, previousState) {
  if (!(await fileExists(path))) {
    return undefined;
  }

  const installedHash = await hashAiInstall(artifact.type, path, artifact.target);

  if (installedHash === sourceHash) {
    return undefined;
  }

  const stateArtifact = stateAiArtifactForPath(previousState, path);

  if (stateArtifact?.hash === installedHash) {
    return undefined;
  }

  if (
    artifact.type === "hook" &&
    path === artifact.path &&
    stateArtifact?.hash === (await hashHookInstall(artifact.path))
  ) {
    return undefined;
  }

  const why = stateArtifact
    ? `It appears to have local edits (installed=${installedHash}, state=${stateArtifact.hash}).`
    : "It is not recorded as Calavera-managed.";

  return {
    reason: stateArtifact ? "edited" : "unrecorded",
    refusal: `Refusing to overwrite existing AI artifact: ${path}. ${why}`,
  };
}

/**
 * What `--force` replaces at `path`, an output `unsafeAiWrite` refuses, with the text
 * `copyAiArtifact` writes there.
 *
 * @param {ResolvedAiArtifact} artifact
 * @param {string} path
 * @param {"edited" | "unrecorded"} reason
 * @param {boolean} replacesLink
 */
async function aiOverwrite(artifact, path, reason, replacesLink) {
  if (artifact.type === "skill") {
    /** @type {Map<string, Buffer>} */
    const replacement = new Map();
    for (const file of await collectFiles(artifact.sourcePath)) {
      const name = relative(artifact.sourcePath, file).split(sep).join("/");
      replacement.set(name, await readFile(file));
    }
    return folderOverwrite({ path, reason, replacement });
  }
  const replacement =
    artifact.type === "hook"
      ? await readFile(
          join(artifact.sourcePath, path === artifact.path ? "hook.mjs" : "settings-fragment.json"),
        )
      : isCodexAgentArtifact(artifact)
        ? createCodexAgentToml(await readFile(artifact.sourcePath, "utf8"))
        : await readFile(artifact.sourcePath);
  return fileOverwrite({ kind: "ai-artifact", path, reason, replacement, replacesLink });
}

/**
 * @param {{ ai?: unknown }} recipe
 * @param {{ dryRun: boolean, outputRoot?: string, writer?: ProjectWriter, overwrites?: import("../overwrites.js").AiOverwritePolicy }} options `writer`
 *   writes the files, `directProjectWriter` unless the caller checks each write itself, as the
 *   agent bootstrap does (review of #1432). `overwrites` decides what happens to an output that
 *   differs from its package and its record, which is refused without it (ADR-0031).
 * @param {CalaveraState} previousState
 * @returns {Promise<{ artifacts: AiArtifactState[], changes: AiChange[], pointers: string[], codeRabbitFilters: CodeRabbitFilterRecord | undefined, codeRabbitWrite: { text: string, original?: string } | undefined }>}
 *   `codeRabbitFilters` is the record of the filters Calavera added to `.coderabbit.yaml` after
 *   this run, for the state, and undefined when the run plans no `.coderabbit.yaml` (#1408).
 */
export async function buildAiApplyResult(recipe, options, previousState, sourcePaths = new Map()) {
  const artifacts = resolveAiArtifacts(recipe, sourcePaths);
  const writer = options.writer ?? directProjectWriter;
  const { overwrites } = options;
  const codeRabbitPlan = artifacts.some(({ type }) => type === "skill")
    ? await planCodeRabbitSkillConfig(previousState.codeRabbitFilters ?? { added: [], removed: [] })
    : undefined;
  /** @type {AiChange[]} */
  const changes = [];
  /** @type {AiArtifactState[]} */
  const stateArtifacts = [];
  /** @type {Set<string>} */
  const pointerSet = new Set();

  for (const artifact of artifacts) {
    await assertAiSourceExists(artifact.type, artifact.sourcePath, artifact.index);
    const outputPaths = aiArtifactOutputPaths(artifact);
    const sourceHashes = await aiOutputSourceHashes(
      artifact.type,
      artifact.sourcePath,
      artifact.target,
    );
    let needsWrite = false;
    /**
     * Whether the output at `path` already matches its source. An output apply may not replace is
     * refused, and `visit` gets the overwrite of one it may.
     *
     * @param {string} path
     * @param {string} sourceHash
     */
    const checkOutput = async (path, sourceHash) => {
      const exists = await fileExists(path);
      if (exists && overwrites) {
        await assertOverwriteKind(path, artifact.type === "skill" ? "folder" : "file");
      }
      const upToDate =
        exists && (await hashAiInstall(artifact.type, path, artifact.target)) === sourceHash;
      const unsafe = upToDate
        ? undefined
        : await unsafeAiWrite(artifact, path, sourceHash, previousState);
      if (unsafe && !overwrites?.force) {
        throw overwrites
          ? overwriteRefusal(unsafe.refusal, overwrites.commands)
          : new Error(unsafe.refusal);
      }
      overwrites?.visit(
        path,
        unsafe &&
          (await aiOverwrite(artifact, path, unsafe.reason, overwrites.replacesLink(artifact.id))),
      );
      return upToDate;
    };

    for (const [outputIndex, path] of outputPaths.entries()) {
      const sourceHash = sourceHashes[outputIndex];
      if (!sourceHash) {
        throw new Error(`Missing source hash for AI artifact output: ${path}.`);
      }
      stateArtifacts.push({
        type: artifact.type,
        name: artifact.name,
        source: artifact.source,
        target: artifact.target,
        path,
        hash: sourceHash,
      });
      const upToDate = await checkOutput(path, sourceHash);
      needsWrite ||= !upToDate;
      // #956: an output that already matches its source is recorded too, so a re-run names it.
      changes.push({
        type: upToDate ? "unchanged" : "write",
        path,
        category: "ai",
        aiType: artifact.type,
        name: artifact.name,
      });
    }

    if (needsWrite && !options.dryRun) {
      const [, settingsPath] = outputPaths;
      const settingsHash = sourceHashes[1];
      const { written } = overwrites?.force ? overwrites : {};
      await copyAiArtifact(
        artifact,
        options.outputRoot,
        writer,
        written && settingsPath && settingsHash
          ? async () => {
              written([artifact.path]);
              await checkOutput(settingsPath, settingsHash);
            }
          : undefined,
      );
      overwrites?.written?.(outputPaths);
    }

    if (artifact.type === "skill") {
      pointerSet.add("Installed skills are available under .agents/skills/.");
    }

    if (artifact.type === "hook") {
      pointerSet.add(
        `Hook scripts for ${artifact.target} are installed under .agents/hooks/${artifact.target}/. Review bundled settings-fragment.json files before wiring them into agent settings.`,
      );
    }

    if (artifact.type === "agent") {
      pointerSet.add(
        isCodexAgentArtifact(artifact)
          ? "Codex custom agent files are installed under .codex/agents/."
          : `Agent files for ${artifact.target} are installed under .agents/agents/${artifact.target}/ in their original Markdown/frontmatter format.`,
      );
    }
  }

  // #1408: the filters this run leaves out are named once, on the run that first finds them removed.
  const leftOut =
    codeRabbitPlan && codeRabbitPlan.leftOutFilters.length > 0
      ? { leftOutFilters: codeRabbitPlan.leftOutFilters }
      : {};
  if (codeRabbitPlan?.type === "unchanged") {
    // #956: the file already holds every filter, so a re-run names it unchanged.
    changes.push({
      type: "unchanged",
      path: CODE_RABBIT_CONFIG_PATH,
      ownership: "project",
      ...leftOut,
    });
  } else if (codeRabbitPlan) {
    changes.push({
      type: codeRabbitPlan.type,
      path: CODE_RABBIT_CONFIG_PATH,
      action: codeRabbitPlan.type,
      ownership: "project",
      ...leftOut,
    });
    if (!options.dryRun) {
      const configPath = options.outputRoot
        ? resolve(options.outputRoot, CODE_RABBIT_CONFIG_PATH)
        : resolve(CODE_RABBIT_CONFIG_PATH);
      await overwrites?.beforeSharedWrite?.(CODE_RABBIT_CONFIG_PATH);
      try {
        await writer.writeFile(configPath, codeRabbitPlan.contents);
      } catch (error) {
        // The writer's own refusal already names the file and what the run wrote before it.
        if (error instanceof ProjectWriteRefusal) throw error;
        // A file system error names the path and the code, never the file's text (#1083).
        const code = /** @type {NodeJS.ErrnoException} */ (error).code ?? "unknown error";
        throw new Error(`Cannot update ${CODE_RABBIT_CONFIG_PATH}: cannot write it (${code}).`, {
          cause: error,
        });
      }
    }
  }

  return {
    artifacts: stateArtifacts,
    changes,
    pointers: [...pointerSet],
    codeRabbitFilters: codeRabbitPlan?.record,
    codeRabbitWrite:
      codeRabbitPlan === undefined || codeRabbitPlan.type === "unchanged"
        ? undefined
        : { text: codeRabbitPlan.contents, original: codeRabbitPlan.original },
  };
}
