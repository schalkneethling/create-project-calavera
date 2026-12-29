// @ts-check
// The typescript-types-rules integration (ADR-0036): where its managed files go, and the vendored
// text of the static rules, a pinned copy that templates/static-rules/source.json records.
import { glob } from "node:fs/promises";

import { readBoundedTemplate } from "./utils/fs.js";

export const TYPESCRIPT_TYPES_RULES_ID = "typescript-types-rules";
export const LINT_TYPES_SCRIPT = "lint:types";
export const LINT_TYPES_WRAPPER_PATH = "scripts/lint-types.mjs";

const RULES = [
  "no-explicit-any",
  "no-inferrable-annotation",
  "no-non-null-assertion",
  "no-ts-ignore",
  "no-type-assertion",
  "no-unvalidated-json-parse",
  "suppression-needs-reason",
  "switch-default-hides-new-cases",
  "ts-expect-error-needs-reason",
];

export const STATIC_RULE_PATHS = Object.freeze([
  "static-rules/sgconfig.yml",
  "static-rules/oxlint.json",
  ...RULES.map((rule) => `static-rules/rules/${rule}.yml`),
  // ast-grep reads .tsx files only with rules of their own.
  ...RULES.map((rule) => `static-rules/rules-tsx/${rule}-tsx.yml`),
]);

const WRAPPER_TEMPLATE = new URL("./templates/lint-types.mjs", import.meta.url);

/** @returns {Record<string, string>} The text of each managed file, by path. */
export function typescriptTypesFiles() {
  return {
    ...Object.fromEntries(
      STATIC_RULE_PATHS.map((path) => [
        path,
        readBoundedTemplate(new URL(`./templates/${path}`, import.meta.url), path),
      ]),
    ),
    [LINT_TYPES_WRAPPER_PATH]: readBoundedTemplate(WRAPPER_TEMPLATE, "Type rules wrapper"),
  };
}

/** @param {string} directory */
export async function hasTypeScriptFiles(directory) {
  const files = glob("**/*.{ts,mts,cts,tsx}", {
    cwd: directory,
    // What lint:types leaves out.
    exclude: ["**/node_modules/**", "**/.*/**", "**/*.d.{ts,mts,cts}"],
  });
  for await (const _file of files) return true;
  return false;
}
