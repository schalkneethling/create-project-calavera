import assert from "node:assert/strict";
import { test } from "node:test";

import { parseRunnerArgs, previewUrl } from "./bombadil.mjs";

test("parseRunnerArgs defaults the time limit to two minutes", () => {
  assert.deepEqual(parseRunnerArgs(["composer"]), { appName: "composer", timeLimit: "2m" });
});

test("parseRunnerArgs accepts --time-limit as a separate value or with =", () => {
  assert.equal(parseRunnerArgs(["baseline-explorer", "--time-limit", "5m"]).timeLimit, "5m");
  assert.equal(parseRunnerArgs(["composer", "--time-limit=30s"]).timeLimit, "30s");
});

test("parseRunnerArgs refuses an unknown or missing app with the usage line", () => {
  assert.throws(() => parseRunnerArgs(["nope"]), /Usage: .*composer\|baseline-explorer/);
  assert.throws(() => parseRunnerArgs([]), /Usage:/);
  assert.throws(() => parseRunnerArgs(["toString"]), /Usage:/);
});

test("parseRunnerArgs refuses a missing time limit value, an invalid one, and unknown flags", () => {
  assert.throws(() => parseRunnerArgs(["composer", "--time-limit"]), /time-limit.*\n.*Usage:/s);
  assert.throws(() => parseRunnerArgs(["composer", "--time-limit", "5"]), /s, m, h, or d/);
  assert.throws(() => parseRunnerArgs(["composer", "--headed"]), /Unknown option.*\n.*Usage:/s);
});

test("previewUrl reads Vite's Local line, with or without color codes", () => {
  assert.equal(previewUrl("  ➜  Local:   http://127.0.0.1:4173/\n"), "http://127.0.0.1:4173/");
  // Vite's colored output when CI is set.
  assert.equal(
    previewUrl(
      "  \x1b[1mLocal\x1b[22m:   \x1b[36mhttp://127.0.0.1:\x1b[1m57660\x1b[22m/\x1b[39m\n",
    ),
    "http://127.0.0.1:57660/",
  );
  assert.equal(previewUrl("> vite preview --host 127.0.0.1 --port 0\n"), undefined);
});

test("parseRunnerArgs refuses a second app name", () => {
  assert.throws(() => parseRunnerArgs(["composer", "baseline-explorer"]), /Usage:/);
});

test("parseRunnerArgs refuses a time limit with anything before or after it", () => {
  assert.throws(() => parseRunnerArgs(["composer", "--time-limit", "5mx"]), /s, m, h, or d/);
  assert.throws(() => parseRunnerArgs(["composer", "--time-limit", "x5m"]), /s, m, h, or d/);
});

test("parseRunnerArgs keeps the parser's error as the cause", () => {
  assert.throws(
    () => parseRunnerArgs(["composer", "--headed"]),
    (error) => error instanceof Error && error.cause instanceof Error,
  );
});

test("parseRunnerArgs refuses a zero time limit, which Bombadil rejects only after the build", () => {
  assert.throws(() => parseRunnerArgs(["composer", "--time-limit", "0s"]), /greater than zero/);
  assert.throws(() => parseRunnerArgs(["composer", "--time-limit", "00m"]), /greater than zero/);
  assert.equal(parseRunnerArgs(["composer", "--time-limit", "10s"]).timeLimit, "10s");
});
