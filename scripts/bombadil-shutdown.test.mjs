// Starts a real exploration and stops the runner with SIGINT or SIGTERM, then checks that the preview server,
// Bombadil, and Bombadil's Chrome have all exited by the time the runner does (#1488). It needs
// Chrome and a build, so it runs with `pnpm test:explore:shutdown`, not in `pnpm quality`.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";

import { descendantProcesses, isRunning } from "./bombadil.mjs";

const roles = {
  preview: /vite(\.js)?["']? preview/,
  bombadil: /bombadil-(darwin|linux)-/,
  chrome: /chrom/i,
};

for (const [signal, expectedCode] of /** @type {const} */ ([
  ["SIGINT", 130],
  ["SIGTERM", 143],
])) {
  test(`${signal} stops the preview server, Bombadil, and Chrome before the runner exits`, async (t) => {
    const runner = spawn(
      process.execPath,
      ["scripts/bombadil.mjs", "baseline-explorer", "--time-limit", "2m"],
      { stdio: "ignore" },
    );
    const exited = once(runner, "exit");
    t.after(() => runner.kill("SIGKILL"));
    assert.ok(runner.pid !== undefined);

    // Chrome starts after the build and the preview server, so wait for it and a few helpers.
    /** @type {{ pid: number, command: string }[]} */
    let processes = [];
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      processes = descendantProcesses(runner.pid);
      if (processes.filter(({ command }) => roles.chrome.test(command)).length >= 3) break;
      await delay(250);
    }
    // Let Bombadil start exploring, so the signal arrives mid-run.
    await delay(3_000);
    processes = descendantProcesses(runner.pid);
    for (const [role, pattern] of Object.entries(roles)) {
      assert.ok(
        processes.some(({ command }) => pattern.test(command)),
        `a ${role} process runs below the runner`,
      );
    }

    runner.kill(signal);
    const [code] = await exited;
    assert.equal(code, expectedCode);
    const survivors = processes.filter(({ pid }) => isRunning(pid));
    assert.deepEqual(survivors, [], "no process the runner started outlives it");
  });
}
