// @ts-check

// The files the bootstrap (`--init`) writes its agent guidance and MCP setup notes to, and the
// markers it puts in the guidance. The bootstrap writes them and `eject` removes them (ADR-0017,
// Decision 2), so both read them from here.

/** The guidance, a whole file of Calavera's own (ADR-0034). */
export const AGENT_BOOTSTRAP_CALAVERA_FILE = "CALAVERA.md";
/** The project's own file, which gets one marked section that points to `CALAVERA.md`. */
export const AGENT_BOOTSTRAP_GUIDANCE_FILE = "AGENTS.md";
/**
 * Where releases before ADR-0034 wrote the guidance beside an existing `AGENTS.md`. Nothing writes
 * it now; the bootstrap and `eject` remove one that an earlier release left.
 */
export const AGENT_BOOTSTRAP_FALLBACK_GUIDANCE_FILE = "AGENTS.calavera.md";
export const AGENT_BOOTSTRAP_MCP_FILE = ".agents/calavera/mcp.md";
/**
 * The first line of `CALAVERA.md`, and of the whole-file `AGENTS.md` and `AGENTS.calavera.md` that
 * earlier releases wrote.
 */
export const AGENT_BOOTSTRAP_MARKER = "<!-- calavera-agent-bootstrap -->";
/** The markers around the section in `AGENTS.md`. */
export const AGENT_BOOTSTRAP_SECTION_START = "<!-- calavera-agent-bootstrap:start -->";
export const AGENT_BOOTSTRAP_SECTION_END = "<!-- calavera-agent-bootstrap:end -->";
/** The section of `AGENTS.md` as `findMarkedBlock` looks for it. */
export const AGENT_BOOTSTRAP_SECTION_BLOCK = {
  start: AGENT_BOOTSTRAP_SECTION_START,
  end: AGENT_BOOTSTRAP_SECTION_END,
  names: ["calavera-agent-bootstrap:start", "calavera-agent-bootstrap:end"],
  label: "the Calavera guidance section",
};
