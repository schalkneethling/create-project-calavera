import assert from "node:assert/strict";
import test from "node:test";

import {
  AGENT_BOOTSTRAP_MARKER,
  AGENT_BOOTSTRAP_SECTION_END,
  AGENT_BOOTSTRAP_SECTION_START,
} from "../src/agent-bootstrap-files.js";
import {
  createAgentBootstrapGuidance,
  createAgentBootstrapGuidanceSection,
} from "../src/agent-guidance.js";

// A project that Vite+ does not manage gets both texts without a formatter pass, so the template
// text is the text written. One blank line separates each marker from the text (#669).
test("CALAVERA.md holds the guidance under its marker, and the section only points to it", () => {
  assert.ok(createAgentBootstrapGuidance().startsWith(`${AGENT_BOOTSTRAP_MARKER}\n\n# `));
  assert.ok(createAgentBootstrapGuidance().endsWith(".\n"));
  assert.ok(!createAgentBootstrapGuidance().endsWith("\n\n"));
  // Nothing follows the path, so an agent that reads `@path` imports gets the file's own name.
  assert.equal(
    createAgentBootstrapGuidanceSection(),
    `${AGENT_BOOTSTRAP_SECTION_START}\n\nWhen you work with Calavera, read this file: @CALAVERA.md\n\n${AGENT_BOOTSTRAP_SECTION_END}\n`,
  );
});
