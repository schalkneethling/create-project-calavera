// @ts-check
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

/**
 * @param {string | Buffer} value
 * @returns {string}
 */
export function textHash(value) {
  return createHash("sha256").update(value).digest("hex").slice(0, 7);
}

/**
 * @param {string} directory
 * @returns {Promise<string[]>}
 */
export async function collectFiles(directory) {
  const files = [];
  const entries = await readdir(directory, { withFileTypes: true });

  for (const entry of entries) {
    const path = join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...(await collectFiles(path)));
    } else if (entry.isFile()) {
      files.push(path);
    }
  }

  return files;
}

/**
 * @param {string} path
 * @returns {Promise<string>}
 */
export async function hashFile(path) {
  return createHash("sha256")
    .update(await readFile(path))
    .digest("hex")
    .slice(0, 7);
}

/**
 * @param {string} path
 * @returns {Promise<string>}
 */
export async function hashDirectory(path) {
  const files = (await collectFiles(path)).sort();
  const hash = createHash("sha256");

  for (const file of files) {
    hash.update(relative(path, file));
    hash.update("\0");
    hash.update(await readFile(file));
    hash.update("\0");
  }

  return hash.digest("hex").slice(0, 7);
}

/**
 * The entries of a folder that `hashDirectory` does not cover, because it hashes only regular files:
 * symbolic links, which are not followed, and empty folders. Calavera installs neither in a skill, so
 * in an installed skill each one was added later. A caller that deletes the folder when its hash
 * matches a record has to check these too (#1684; ADR-0038, Decision 4).
 *
 * @param {string} path The folder, relative to `root`, with `/` between its parts.
 * @param {string} [root]
 * @returns {Promise<string[]>} Sorted paths that start with `path`.
 */
export async function entriesOutsideHash(path, root = ".") {
  /** @type {string[]} */
  const outside = [];
  const entries = await readdir(resolve(root, path), { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = `${path}/${entry.name}`;
    if (entry.isSymbolicLink()) {
      outside.push(entryPath);
    } else if (entry.isDirectory()) {
      const inside = await entriesOutsideHash(entryPath, root);
      if ((await readdir(resolve(root, entryPath))).length === 0) outside.push(entryPath);
      outside.push(...inside);
    }
  }
  return outside.sort();
}
