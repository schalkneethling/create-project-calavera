// @ts-check
import { createHash } from "node:crypto";

/**
 * `value` as JSON with the keys of every object sorted and no whitespace, so the same recipe gives
 * the same text whatever order its keys arrive in. Array order is kept, because it is part of the
 * recipe. Keys whose value is undefined are left out, as `JSON.stringify` leaves them out.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJSON(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => (item === undefined ? "null" : canonicalJSON(item))).join(",")}]`;
  }
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([, item]) => item !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([key, item]) => `${JSON.stringify(key)}:${canonicalJSON(item)}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * A SHA-256 digest in the form the lock's `integrity` values use: `sha256-` and the digest in
 * base64.
 *
 * @param {string | Buffer} bytes
 */
export function digest(bytes) {
  return `sha256-${createHash("sha256").update(bytes).digest("base64")}`;
}
