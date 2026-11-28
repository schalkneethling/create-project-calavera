// Issue #1157: when the project's formatter fails or returns text that does not hold what
// Calavera sent, the error names the file, the kind of failure, and the remedy. It never quotes
// the formatter's output or the text Calavera sent, because vp fmt quotes the file it cannot
// parse, and vite.config.ts can print anything, such as values from .env.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import test from "node:test";

import { formatErrorChain } from "../src/utils/error-chain.js";
import { formatGeneratedText } from "../src/utils/generated-text.js";
import { writeJSON } from "../src/utils/json-rewrite.js";
import { howItEnded, loadProjectFormatter } from "../src/utils/project-formatter.js";
import { createTemporaryFixture, writeVitePlusFormatter } from "./vite-plus-fixtures.mjs";

// Not shaped like any token redactSecrets knows, so only the error handling can keep it out.
const SECRET = "FAKE_SECRET_9f3a7c";

/**
 * Asserts that `error` and everything a debug run would print of it hold no planted secret, and
 * that it has no cause that could carry the formatter's output.
 *
 * @param {unknown} error
 */
function assertQuotesNothing(error) {
  assert.ok(error instanceof Error);
  assert.equal(error.cause, undefined);
  const output = formatErrorChain(error, { CALAVERA_DEBUG: "1" });
  assert.ok(!output.includes("FAKE_SECRE"), `The error quotes the text:\n${output}`);
  return error.message;
}

test("vp fmt that cannot parse the text: the error names the exit code and the remedy, not vp fmt's output", async () => {
  await using project = await createTemporaryFixture("formatter-output-parse", {});
  await writeVitePlusFormatter(project.root);
  const formatter = await loadProjectFormatter(project.root, "managed");

  await assert.rejects(
    formatter.format(".claude/settings.json", `{\n  "token": ${SECRET}\n}\n`),
    (error) => {
      assert.match(
        assertQuotesNothing(error),
        /^vp fmt from vite-plus \S+ could not format \.claude\/settings\.json: it exited with code 2\. Calavera does not show vp fmt's output, because it can quote the file\. Check that vite\.config\.ts loads without errors, which vp fmt --check in the project reports, then run Calavera again\.$/,
      );
      return true;
    },
  );
});

test("vp fmt that fails with its own message: the message is left out, and distinct exit codes stay visible", async () => {
  await using project = await createTemporaryFixture("formatter-output-fail", {});
  await writeVitePlusFormatter(project.root, { failFor: "a.json" });
  const formatter = await loadProjectFormatter(project.root, "managed");

  await assert.rejects(formatter.format("a.json", "{}\n"), (error) => {
    assert.match(assertQuotesNothing(error), /could not format a\.json: it exited with code 2\./);
    assert.ok(!error.message.includes("vp stub"), error.message);
    return true;
  });
});

test("vp fmt that is stopped by a signal: the error names the signal, a different failure from an exit code", async () => {
  await using project = await createTemporaryFixture("formatter-output-signal", {});
  await writeVitePlusFormatter(project.root);
  await writeFile(
    join(project.root, "node_modules/vite-plus/bin/vp"),
    `console.error("API_KEY=${SECRET}");\nprocess.kill(process.pid, "SIGTERM");\n`,
  );
  const formatter = await loadProjectFormatter(project.root, "managed");

  await assert.rejects(formatter.format("a.json", "{}\n"), (error) => {
    assert.match(
      assertQuotesNothing(error),
      /could not format a\.json: it was stopped by the signal SIGTERM\. Calavera does not show/,
    );
    return true;
  });
});

test("vp fmt that never finishes: the error says it was stopped, with no cause that holds its output", async () => {
  await using project = await createTemporaryFixture("formatter-output-hang", {});
  await writeVitePlusFormatter(project.root, { banner: `API_KEY=${SECRET}`, hang: true });
  const formatter = await loadProjectFormatter(project.root, "managed", { timeout: 500 });

  await assert.rejects(formatter.format(".claude/settings.json", "{}\n"), (error) => {
    assert.match(
      assertQuotesNothing(error),
      /did not finish formatting \.claude\/settings\.json within 0\.5 seconds, so Calavera stopped it\./,
    );
    return true;
  });
});

test("vp fmt whose vite.config.ts prints before Markdown: the error says so without quoting either line", async () => {
  await using project = await createTemporaryFixture("formatter-output-markdown", {});
  await writeVitePlusFormatter(project.root, { banner: `API_KEY=${SECRET}` });
  const formatter = await loadProjectFormatter(project.root, "managed");

  await assert.rejects(
    formatGeneratedText("docs/notes.md", `# Notes for ${SECRET}\n`, async () => formatter),
    (error) => {
      assert.match(
        assertQuotesNothing(error),
        /^vp fmt from vite-plus \S+ returned text for docs\/notes\.md that does not start with the first line Calavera sent, so something came before the formatted text, such as output that vite\.config\.ts printed\. Make sure vite\.config\.ts prints nothing when vp fmt loads it, then run Calavera again\.$/,
      );
      return true;
    },
  );
});

test("a formatter that returns only the first line of Markdown is a different failure from stray output", async () => {
  const formatter = { description: "a test formatter", format: async () => "# Notes" };

  await assert.rejects(
    formatGeneratedText("docs/notes.md", `# Notes\n\n${SECRET}\n`, async () => formatter),
    (error) => {
      assert.match(
        assertQuotesNothing(error),
        /^a test formatter returned text for docs\/notes\.md that ends after the first line, so it lost the rest of what Calavera sent\. Calavera writes nothing from it\. /,
      );
      assert.equal(error.kind, "changed-content");
      return true;
    },
  );
});

// #1272: output that vite.config.ts prints after vp fmt has written the formatted text, such as
// from a timer or an exit handler, arrives after it. Output on both sides is reported as output
// before, because that check runs first.
const PRINTED_BEFORE =
  /^a test formatter returned text for docs\/notes\.md that does not start with the first line Calavera sent, so something came before the formatted text, such as output that vite\.config\.ts printed\. Make sure vite\.config\.ts prints nothing when vp fmt loads it, then run Calavera again\.$/;
const PRINTED_AFTER =
  /^a test formatter returned text for docs\/notes\.md that does not end with the formatted text, so something came after it, such as output that vite\.config\.ts printed\. Make sure vite\.config\.ts prints nothing when vp fmt loads it, then run Calavera again\.$/;
for (const [where, before, after, message] of [
  ["after", "", `API_KEY=${SECRET}\n`, PRINTED_AFTER],
  ["after, on the same line as the formatted text ends,", "", `API_KEY=${SECRET}`, PRINTED_AFTER],
  ["before", `API_KEY=${SECRET}\n`, "", PRINTED_BEFORE],
  ["before and after", `API_KEY=${SECRET}\n`, `API_KEY=${SECRET}\n`, PRINTED_BEFORE],
]) {
  test(`a formatter that returns output ${where} the formatted Markdown: the error says so without quoting either`, async () => {
    const formatter = {
      description: "a test formatter",
      format: async (/** @type {string} */ _path, /** @type {string} */ text) =>
        `${before}${text}${after}`,
    };

    await assert.rejects(
      formatGeneratedText("docs/notes.md", `# Notes\n\nFor ${SECRET}.\n`, async () => formatter),
      (error) => {
        assert.match(assertQuotesNothing(error), message);
        assert.equal(error.kind, "printed-output");
        return true;
      },
    );
  });
}

test("a formatter that only reformats Markdown, including to CRLF line endings, returns the formatted text", async () => {
  for (const [lineEnd, endsWithLineEnd] of [
    ["\n", true],
    ["\r\n", true],
    // A formatter that leaves out the final line end, as Oxfmt does when insertFinalNewline is
    // false, holds nothing else, and the text keeps no final line end either.
    ["\n", false],
    ["\r\n", false],
  ]) {
    const formatter = {
      description: "a test formatter",
      format: async (/** @type {string} */ _path, /** @type {string} */ text) => {
        const formatted = text.replaceAll("\n- ", "\n* ").replaceAll("\n", lineEnd);
        return endsWithLineEnd ? formatted : formatted.slice(0, -lineEnd.length);
      },
    };

    assert.equal(
      await formatGeneratedText(
        "docs/notes.md",
        "# Notes\n\n- one\n- two\n",
        async () => formatter,
      ),
      ["# Notes", "", "* one", "* two", ...(endsWithLineEnd ? [""] : [])].join(lineEnd),
    );
  }
});

for (const [what, format] of [
  [
    "drops the end of the text",
    async (/** @type {string} */ _path, /** @type {string} */ text) =>
      text.split("\n", 3).join("\n"),
  ],
  // Keeps the blank line before the last line, so only the last line is missing.
  [
    "drops the last line of the text",
    async (/** @type {string} */ _path, /** @type {string} */ text) =>
      text.replace(/[^\n]*\n$/, "\n"),
  ],
  // Removes the blank line before the last line, so the text's last block runs into it.
  [
    "joins the last line of the text to the block before it",
    async (/** @type {string} */ _path, /** @type {string} */ text) =>
      text.replace(/\n\n([^\n]*\n)$/, "\n$1"),
  ],
]) {
  test(`a formatter that ${what} is a lost-content failure, not stray output`, async () => {
    const formatter = { description: "a test formatter", format };

    await assert.rejects(
      formatGeneratedText("docs/notes.md", `# Notes\n\nFor ${SECRET}.\n`, async () => formatter),
      (error) => {
        assert.match(
          assertQuotesNothing(error),
          /^a test formatter returned text for docs\/notes\.md that does not end the way the text Calavera sent ends, so it lost or changed the end of what Calavera sent\. Calavera writes nothing from it\. /,
        );
        assert.equal(error.kind, "changed-content");
        return true;
      },
    );
  });
}

test("vp fmt whose vite.config.ts prints before JSON: the error says the text is not JSON, without quoting it", async () => {
  await using project = await createTemporaryFixture("formatter-output-json", {});
  await writeVitePlusFormatter(project.root, { banner: `API_KEY=${SECRET}` });
  const formatter = await loadProjectFormatter(project.root, "managed");

  await assert.rejects(
    writeJSON({ token: SECRET }, ".claude/settings.json", formatter),
    (error) => {
      assert.match(
        assertQuotesNothing(error),
        /^vp fmt from vite-plus \S+ returned text for \.claude\/settings\.json that is not JSON, so something came with the formatted text, such as output that vite\.config\.ts printed\. Make sure vite\.config\.ts prints nothing when vp fmt loads it, then run Calavera again\.$/,
      );
      return true;
    },
  );
});

test("a formatter that returns other JSON values is a different failure from stray output", async () => {
  const formatter = { description: "a test formatter", format: async () => '{"token": "other"}\n' };

  await assert.rejects(writeJSON({ token: SECRET }, "a.json", formatter), (error) => {
    assert.match(
      assertQuotesNothing(error),
      /^a test formatter returned text for a\.json that is JSON but holds other values than the ones Calavera sent\. Calavera writes nothing from it\. /,
    );
    return true;
  });
});

// Each way a run can end reads differently, from fields of the execa result that hold no output.
for (const [result, ending] of [
  [{ exitCode: 2 }, "it exited with code 2"],
  [{ signal: "SIGKILL" }, "it was stopped by the signal SIGKILL"],
  [
    { signal: "SIGTERM", isMaxBuffer: true },
    "its output outgrew the buffer, so Calavera stopped it",
  ],
  [{ code: "ENOENT" }, "it did not start (ENOENT)"],
  [{}, "it did not start"],
]) {
  test(`howItEnded reports ${JSON.stringify(result)} as "${ending}"`, () => {
    assert.equal(howItEnded(result), ending);
  });
}
