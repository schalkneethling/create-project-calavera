// Issue #1292: when formatting an error chain throws, the CLI falls back to the error's own
// message. That text is redacted, as the MCP server's fallback already is (mcp.js), and a failure
// of the redaction itself still prints a fixed message rather than nothing.
import assert from "node:assert/strict";
import test from "node:test";

import { errorText } from "../src/index.js";
import { fallbackErrorText, formatErrorChain } from "../src/utils/error-chain.js";

// Fake secrets in shapes the redaction step recognizes. None is a real credential.
const envSecret = "s3cr3t-value-from-the-environment";
const githubToken = `ghp_${"Z9y8X7w6V5".repeat(4).slice(0, 36)}`;

/**
 * An error whose cause chain is deep enough to overflow the call stack of the recursive chain
 * walk, so `formatErrorChain` throws for it.
 *
 * @param {string} message
 */
function unformattableError(message) {
  let error = new Error("innermost cause");
  for (let depth = 0; depth < 20_000; depth += 1) {
    error = new Error(`level ${depth}`, { cause: error });
  }
  error.message = message;
  return error;
}

test("the CLI's fallback error text is redacted when the chain cannot be formatted", () => {
  const env = { NPM_TOKEN: envSecret };
  const error = unformattableError(`registry refused ${envSecret} and ${githubToken}`);

  // The precondition: this error takes the fallback path, not the formatted one.
  assert.throws(() => formatErrorChain(error, env), RangeError);
  assert.equal(errorText(error, env), "registry refused [redacted] and [redacted]");
});

test("the CLI's fallback removes terminal control sequences before it redacts, as the formatted chain does", () => {
  // A reset sequence inside the token splits it for the redaction patterns, but a terminal does
  // not show the sequence, so the reader would see the whole token.
  const splitToken = `${githubToken.slice(0, 14)}\u001b[0m${githubToken.slice(14)}`;
  const error = unformattableError(`registry refused \u001b[31m${splitToken}`);

  // The precondition: this error takes the fallback path, not the formatted one.
  assert.throws(() => formatErrorChain(error, {}), RangeError);
  assert.equal(errorText(error, {}), "registry refused [redacted]");
});

test("the CLI's fallback prints a fixed message when the redaction itself fails", () => {
  const env = {
    get NPM_TOKEN() {
      throw new Error("the environment could not be read");
    },
  };
  const error = unformattableError(`registry refused ${envSecret}`);

  assert.equal(errorText(error, env), "Calavera stopped with an error it could not display.");
});

test("the CLI's fallback prints a fixed message when the error's own message cannot be read", () => {
  const error = unformattableError("unused");
  Object.defineProperty(error, "message", {
    get() {
      throw new Error("the message could not be read");
    },
  });

  // The precondition: this error takes the fallback path, not the formatted one.
  assert.throws(() => formatErrorChain(error, {}), RangeError);
  // fallbackErrorText guards the read itself, because the MCP server's fallback has no guard of
  // its own around the redaction that follows it.
  assert.equal(fallbackErrorText(error), "Calavera stopped with an error it could not display.");
  assert.equal(errorText(error, {}), "Calavera stopped with an error it could not display.");
});
