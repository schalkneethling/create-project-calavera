// @ts-check

/**
 * Issue #1302: `isPathBelow` answers "is this path strictly below that folder, not the folder
 * itself". Before #1302, each caller paired `relative(parent, path) === ""` with `isPathInside`.
 * It follows `isPathInside`'s rule from #1026, so a name that starts with `..` is below the folder,
 * and it only adds that the folder itself is not below it.
 */

import assert from "node:assert/strict";
import { posix, win32 } from "node:path";
import test from "node:test";

import { isPathBelow } from "../src/utils/fs.js";

/** @type {[parent: string, child: string, below: boolean, why: string][]} */
const posixCases = [
  ["/work/project", "/work/project", false, "the folder itself"],
  ["/work/project/", "/work/project", false, "the folder itself, with a trailing separator"],
  [
    "/work/project",
    "/work/project/",
    false,
    "the folder itself, with a trailing separator on the path",
  ],
  ["/work/project", "/work/project/a/..", false, "a path that resolves to the folder itself"],
  ["/work/project", "/work/project/a.json", true, "a file in the folder"],
  ["/work/project", "/work/project/a/b/c.json", true, "a file deeper down"],
  ["/work/project", "/work/project/..recipe.json", true, "a name that starts with `..`"],
  ["/work/project", "/work", false, "the parent folder, whose relative path is `..`"],
  ["/work/project", "/work/other.json", false, "a path whose relative path starts with `../`"],
  ["/work/project", "/work/project-two/a.json", false, "a sibling whose name extends the folder's"],
  ["/work/project", "/work/Project/a.json", false, "a different case on POSIX"],
];

for (const [parent, child, below, why] of posixCases) {
  test(`isPathBelow on POSIX: ${why} is ${below ? "below" : "not below"}`, () => {
    assert.equal(isPathBelow(parent, child, posix), below);
  });
}

/** @type {[parent: string, child: string, below: boolean, why: string][]} */
const windowsCases = [
  ["C:\\work\\project", "C:\\work\\project", false, "the folder itself"],
  ["C:\\work\\project", "c:\\WORK\\Project", false, "the folder itself in another letter case"],
  ["C:\\work\\project", "C:/work/project", false, "the folder itself with forward slashes"],
  [
    "C:\\work\\project\\",
    "C:\\work\\project",
    false,
    "the folder itself, with a trailing separator",
  ],
  [
    "C:\\work\\project",
    "C:\\work\\project\\",
    false,
    "the folder itself, with a trailing separator on the path",
  ],
  ["C:\\work\\project", "C:\\work\\project\\a.json", true, "a file in the folder"],
  ["C:\\work\\project", "c:\\WORK\\Project\\a.json", true, "a file in another letter case"],
  ["C:\\work\\project", "C:\\work\\project\\..recipe.json", true, "a name that starts with `..`"],
  ["C:\\work\\project", "C:\\work", false, "the parent folder"],
  [
    "C:\\work\\project",
    "C:\\work\\other.json",
    false,
    "a path whose relative path starts with `..\\`",
  ],
  ["C:\\work\\project", "D:\\work\\project\\a.json", false, "another drive"],
];

for (const [parent, child, below, why] of windowsCases) {
  test(`isPathBelow on Windows: ${why} is ${below ? "below" : "not below"}`, () => {
    assert.equal(isPathBelow(parent, child, win32), below);
  });
}

test("isPathBelow uses the platform's path rules when none are given", () => {
  assert.equal(isPathBelow(process.cwd(), `${process.cwd()}/a.json`), true);
  assert.equal(isPathBelow(process.cwd(), process.cwd()), false);
});
