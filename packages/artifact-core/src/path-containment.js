// @ts-check
import nodePath from "node:path";

/**
 * Whether `child` is `parent` itself or lies below it, compared by name: links are not resolved,
 * so a caller that must see through links resolves them first. `relative` normalizes its result,
 * so a path outside is `..`, starts with `..` and a separator, or stays absolute when it is on
 * another Windows drive. A name that only starts with `..`, such as `..payload`, is inside
 * (owner decision on #1026).
 *
 * This is a line-for-line copy of `isPathInside` in `packages/cli/src/utils/fs.js`. artifact-core
 * must not import the CLI, and exporting the helper from artifact-core would add to its published
 * API, so each package keeps its own copy (#1301). Change both together:
 * `packages/cli/scripts/path-containment.test.mjs` runs its cases against both copies, so it fails
 * when they answer any case in its table differently.
 *
 * @param {string} parent
 * @param {string} child
 * @param {Pick<typeof nodePath, "relative" | "isAbsolute" | "sep">} [pathRules] The platform's
 *   path rules; tests pass `posix` or `win32`.
 */
export function isPathInside(parent, child, pathRules = nodePath) {
  const fromParent = pathRules.relative(parent, child);
  return (
    fromParent !== ".." &&
    !fromParent.startsWith(`..${pathRules.sep}`) &&
    !pathRules.isAbsolute(fromParent)
  );
}
