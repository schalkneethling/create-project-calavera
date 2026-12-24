import { isUtf8 } from "node:buffer";

/**
 * Whether `bytes` are UTF-8 text that survives a read and a write. UTF-16 without a byte order mark
 * passes as UTF-8, and its NUL bytes give it away.
 *
 * @param {Buffer} bytes
 */
export function isUtf8Text(bytes) {
  return isUtf8(bytes) && !bytes.includes(0);
}
