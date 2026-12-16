// @ts-check
// The bombadil integration (ADR-0027): the dry-run findings that tell the person, before apply,
// where Bombadil runs and whether the project has a page to explore.
import { lstat } from "node:fs/promises";
import { join } from "node:path";

import { platformLabels } from "./catalog.js";

export const BOMBADIL_ID = "bombadil";

/** Joins items as a sentence lists them: "a", "a and b", or "a, b, and c". */
const sentenceList = new Intl.ListFormat("en", { type: "conjunction" });

/** @param {string} path */
async function isFile(path) {
  try {
    return (await lstat(path)).isFile();
  } catch {
    return false;
  }
}

/**
 * The dry-run findings for the bombadil integration. An info finding names the platforms the
 * catalog entry lists and the Chrome requirement; it does not stop, because a recipe applied on
 * another platform can still run on a Linux CI machine or a colleague's Mac (Decision 5). A
 * warning says that the project has no `index.html` at its root; it does not stop either, because
 * a Vite config can name another entry (Decision 2).
 *
 * @param {{ id: string, platforms?: string[], standaloneScript?: string }} integration
 * @param {string} directory
 * @returns {Promise<import("./index.js").ProjectInspectionFinding[]>}
 */
export async function bombadilFindings({ id, platforms = [], standaloneScript }, directory) {
  /** @type {import("./index.js").ProjectInspectionFinding[]} */
  const findings = [
    {
      severity: "info",
      kind: "supported-platforms",
      message: `${id} runs on ${sentenceList.format(platforms.map((platform) => platformLabels[/** @type {keyof typeof platformLabels} */ (platform)] ?? platform))}, and drives the Chrome installed on the machine. Apply writes it on any platform, but on another platform ${standaloneScript} stops with "bombadil: unsupported platform".`,
    },
  ];
  if (!(await isFile(join(directory, "index.html")))) {
    findings.push({
      severity: "warning",
      kind: "no-index-html",
      message: `This project has no index.html at its root, so ${id} may have no page to explore: ${standaloneScript} builds the project with vp build and serves the build with vp preview. A project whose Vite config names another entry can ignore this warning.`,
    });
  }
  return findings;
}
