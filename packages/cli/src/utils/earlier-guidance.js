// @ts-check
import { createHash } from "node:crypto";

import semver from "semver";

// Issue #830: an agent guidance file that an earlier release wrote is an older template, not a
// local edit, only when its text equals what some release wrote. `--init` cannot ask
// .calavera/state.json, because Calavera records none of these files there, so this module holds
// what every published release wrote, as SHA-256 digests of the text. A digest equals the
// text it names only byte for byte, so a person's edit, even one character, never matches.
//
// The full texts are the fixtures in packages/cli/fixtures/agent-guidance, and
// earlier-guidance-table.test.mjs checks that these digests and those texts agree. They were
// recovered by running each release tag's own `agentBootstrap` in an empty project, once for each
// package manager. `pnpm release:version`, which builds the Version Packages branch, adds the
// version it releases to the last template of each kind, unless a template lists it already
// (#1405). When a template text changes, add the new text to the fixtures and its digest here; the
// test fails until both agree. It also fails when no template lists the version in package.json. A
// new template text lists the release that will publish it: the version the pending changesets
// produce, which the same test computes with Changesets, and it fails when a template lists any
// other unpublished version (#1219). When a later changeset changes that version, rename the
// listed one to match, on main: Changesets regenerates the Version Packages branch, so a commit
// there is lost.
//
// The text a release wrote is the text compared, except that a Windows line ending (`\r\n`) counts
// as the Unix one (`\n`), and the version `.agents/calavera/mcp.md` pins in its launch command is
// replaced with `{{version}}` before hashing. The pin is the one part of that file that changes
// with every release, so the file matches only when its single pinned version is in the `releases`
// list of the template it matches.

/**
 * @typedef {"guidance" | "section" | "mcp"} EarlierGuidanceKind `guidance` is the text of
 *   `CALAVERA.md`, and of the whole-file `AGENTS.md` and `AGENTS.calavera.md` that releases before
 *   ADR-0034 wrote, which are the same text; `section` is the marked section of `AGENTS.md`, from
 *   its start marker to its end marker, without the line break that follows; `mcp` is the text of
 *   `.agents/calavera/mcp.md`.
 */

/**
 * @typedef {object} EarlierTemplate
 * @property {string[]} releases The published versions that wrote this text, oldest first.
 * @property {boolean} [pinned] Whether the text pins the version of the release that wrote it.
 * @property {string[]} sha256 Digests of the normalized text: one for the guidance and for the
 *   section, and one for each package manager (npm, pnpm, Yarn, Bun, in that order) for the setup notes.
 */

const VERSION_PLACEHOLDER = "{{version}}";
const PINNED_VERSION = /create-project-calavera@(\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?)/g;

const GUIDANCE = [
  {
    releases: ["2.0.0", "2.0.1", "2.0.2", "2.0.4"],
    sha256: ["ea0f1f5b7abac11ece92a947dafacd3595f18e5cc0f5ae4f0c9355b235c07f7a"],
  },
  {
    releases: ["2.0.6"],
    sha256: ["a264084656a7564188c579d65bf1a3e875a50a7395aaaee6fac9cf30f5a6fd5d"],
  },
  {
    releases: ["2.1.0"],
    sha256: ["559eb0b17c480d63dddb7e3cdde58b5b6c2cc2b2caa72ff07000f63e5428a853"],
  },
  {
    releases: [
      "2.1.2",
      "2.2.0",
      "2.3.0-next.2",
      "2.3.0-next.3",
      "2.3.0",
      "2.4.0-next.0",
      "2.4.0-next.1",
      "2.4.0",
      "2.5.0",
      "2.6.0",
    ],
    sha256: ["9ed0e264dc9583428c6c5e6be4666e10508186ed76e8f920330f741df608a656"],
  },
  {
    releases: ["3.0.0", "4.0.0", "4.0.1", "4.0.2", "4.1.0", "5.0.0", "5.0.1", "6.0.0"],
    sha256: ["f198c16e05ee0c587754f173d612b9de266751f845c4ce1914a1857d6d29dcb5"],
  },
  {
    releases: ["6.1.0", "6.2.0", "6.2.1", "7.0.0", "7.0.1"],
    sha256: ["c0c6c875f0eb05cbf1dfbce2793a317900407966a65eaf8838e1af4f87d67e00"],
  },
  {
    // ADR-0024 (#613): the guidance says that a dry run writes only `.calavera/apply-plan.json`,
    // and to run `dry_run_apply` again when `apply_recipe` stops on it.
    releases: ["7.1.0", "7.2.0"],
    sha256: ["59efb4a8630fe9d2277ede3566eba3c32b198ad1abc24121024b4bc4f82d9c37"],
  },
  {
    // ADR-0030, Decision 9 (#1599): the plan's path is `.calavera/tmp/apply-plan.json`. ADR-0031
    // (#1600): `force`, and that the plan also records the items it replaces. ADR-0033, Decision 1
    // (#1602): the text says that Calavera generated the file. ADR-0035 (#1604): what an apply removes.
    releases: ["8.0.0", "8.1.0", "8.2.0", "8.3.0"],
    sha256: ["e1c61d0d6c68e6f3e33cc3c1824a8b886c786c6496074de46c02ff4b0fe071f0"],
  },
];

const SECTION = [
  {
    releases: ["2.0.2"],
    sha256: ["d010e56ef924d7da06d12995ddd5db5e2bb741391f0f1456ea1736a3ef908489"],
  },
  {
    releases: ["2.0.4"],
    sha256: ["1f46ff459ecf3016ab0758369f848a38706368dc77477bd3d55d20ad5d2f0af8"],
  },
  {
    releases: ["2.0.6"],
    sha256: ["f46b671d511e55eeb3b2f0b903b8b9861aa30b86d287a5ce81c15d5fe1c3c221"],
  },
  {
    releases: ["2.1.0"],
    sha256: ["f11889d08a636bd7d6435d076e1bdc978000436f15f9dee05a9a6adea8d3f302"],
  },
  {
    releases: [
      "2.1.2",
      "2.2.0",
      "2.3.0-next.2",
      "2.3.0-next.3",
      "2.3.0",
      "2.4.0-next.0",
      "2.4.0-next.1",
      "2.4.0",
      "2.5.0",
      "2.6.0",
    ],
    sha256: ["c5dcbbb8b0b3dc8aa2cc10632e9cc53e9d0e7b2be0e678765be8da805fab04b8"],
  },
  {
    releases: ["3.0.0", "4.0.0", "4.0.1", "4.0.2", "4.1.0", "5.0.0", "5.0.1", "6.0.0"],
    sha256: ["ef039c8080e6864cb2cb2235f7dbd1816369a998ea14328a81879bcf4bdf2705"],
  },
  {
    releases: ["6.1.0", "6.2.0", "6.2.1", "7.0.0", "7.0.1"],
    sha256: ["cccc00be01cd68441ea1f640c88e23c3e04739f735cd5f453c42e1ee7922a479"],
  },
  {
    releases: ["7.1.0", "7.2.0"],
    sha256: ["e549b546f27c3e89f3132a1f6cd89538581b0c32c1eedb467d0f98605676a626"],
  },
  {
    // ADR-0034: the section only points to CALAVERA.md.
    releases: ["8.0.0", "8.1.0", "8.2.0", "8.3.0"],
    sha256: ["2dd24197e03e8f78c35b43aae3960efc8c96cf8f2841e57a9878f12a6ab8ee83"],
  },
];

const MCP = [
  {
    releases: ["2.0.0", "2.0.1", "2.0.2"],
    pinned: false,
    sha256: [
      "0b971eec45d41be7a1dad42cce492959cc5769e27932b1190d10241f99c1eff7",
      "df236004fb11b61872ac0a04732fd4e9e20756f7870755235514a5e3663f6fb9",
      "18dbb560d646dacf2c8191e6fd358b3522f08014150442d7383524fef91a25de",
      "aca0c5b0dee2ae71a85dea84c375e001c39073093141a579641ca0a39bf4306e",
    ],
  },
  {
    releases: ["2.0.4"],
    pinned: false,
    sha256: [
      "dc2776d6d619f63fa0c3d708af13a2b1a222a42167c63af470a138b4bb6642da",
      "c107ad40ffef1a1ad3fd0909638ceb9f8b0543fedfb8e14b1ddcdd7e20c25710",
      "33d43def37dac9c96a86ec900397cd7ee8a39868e5a22e4fe1824b2b2bbd7a97",
      "70bfd77e6b4ecb333225df6986f7e64b816bdcda0a47fa6c367d5a3d040314d2",
    ],
  },
  {
    releases: ["2.0.6"],
    pinned: true,
    sha256: [
      "307e6322b87e01979ebbb0cd046a404c048124bc3a0b3b97252d96f05bb0c64a",
      "7d87d10390eed9949a08bc584be8fdbee87d29f8b20d4c265689ef6a5b5c7869",
      "171e2d898f28f1fe644778048b19971dbb3df3912f9c4da17eb9e9576bfa9ce9",
      "f171d32b447bb750e439c942e19297fbd32b2a1b11f0042cdd64f04b6fdf7d4a",
    ],
  },
  {
    releases: ["2.1.0"],
    pinned: true,
    sha256: [
      "1d353434680b5b5ec2fddf167dfbc8ec572da92d262b8e0a229c6b7accf4c359",
      "11c5a6bdc5eae1dbd2b57bef666b5761bbb874041def782846e44af3d5c59ba2",
      "072bceb6cc082da2aa2da5ffbffff4930fe06e766e0da7f525f7b1df6eb0c0ec",
      "0cbc1ba6edfdfd0d6266e57b9a61c7fba3bce85fcad5f154b129a3f4c0843cf5",
    ],
  },
  {
    releases: ["2.1.2"],
    pinned: true,
    sha256: [
      "ca00396220e57d94335d9e2b0ddefd04fc676fa069909a411ba570004d5a051e",
      "1e3da432479f0925ff8c33de655d7d1f8eab0f0ca526153db93b1f175ef56b2a",
      "3b3f2e03644c45226f231cd5f9b27aa8977d82672a8a935785e254ec4f40dfeb",
      "d61310944860b0bf160e2930b388c9aa91e8ead4542baff90df74fea7b461fc2",
    ],
  },
  {
    releases: [
      "2.2.0",
      "2.3.0-next.2",
      "2.3.0-next.3",
      "2.3.0",
      "2.4.0-next.0",
      "2.4.0-next.1",
      "2.4.0",
      "2.5.0",
      "2.6.0",
    ],
    pinned: true,
    sha256: [
      "e3a320c988af87bbf584d4ab389e8dcaa9f95857d00969c7c34d8d8e8c2278b6",
      "fe239338b1686d84fd215fcee32fb58657e9e4e994276be28903782938816ea8",
      "ff65c64c8e4c0a0a85787c3b908046eae326b72216b8f7cf6b03274a8c6339e8",
      "b43d31a2023899f8a6644c32e84ad15e6bf26ead0e13e905179d90860169753f",
    ],
  },
  {
    releases: ["3.0.0", "4.0.0", "4.0.1", "4.0.2", "4.1.0"],
    pinned: true,
    sha256: [
      "1b37cecd0e5f3a837d46fd4441365ed843b5b4beef5dbe5b22ad39a652ffaf0c",
      "df8fd7e23167bd63e827650eb1a357c823c5d935d651f3ca0bad7873e951e78e",
      "58a5851f49b88ecfda2d3025073e2ee3120b8a0ce917045fcb7f9f4cd0cd61df",
      "0b8f7105b3780ca19a424dd9f536e219db029ae3c6de99a3aaca7527d15bd0a6",
    ],
  },
  {
    releases: ["5.0.0", "5.0.1", "6.0.0", "6.1.0", "6.2.0", "6.2.1"],
    pinned: true,
    sha256: [
      "85efd7663418e9bc17f8f35e2d39bddc5f646a6ca7c317bda2ea8f4a3ed25487",
      "283a830ce25ddaed625310d0040d7d5e68bdd43d338ecc177d0b2f8d45f4053c",
      "80f80a09f6be029303e16fd42691be1f98c01489ff4212aeff2fcc31d3305c7b",
      "8c993d8952d9724aa1c33f5efa2a0a758aeb4ae316bd5dffa2c7f6d9d46e5c37",
    ],
  },
  {
    // #1089: the Cursor entry gains `type: "stdio"`, and #1204 moves the OpenCode entry under
    // `mcp.servers` and says OpenCode 2 is required. 7.0.0 published it (#1219), and 7.0.1 writes
    // the same text (#1403).
    releases: ["7.0.0", "7.0.1"],
    pinned: true,
    sha256: [
      "cb854dca45d3bd995216f0152b352168bd91e08195b6c38ff3cc536f3840ff7e",
      "79fd3d0af94948cb3e174ab1de0823c713955fe7f3bd3b86546212361f2bf030",
      "1ae4c2aa7317c0a811b4733cff4ac221f84a10975460af58abc1fabe762e724e",
      "6cb7f881dd030d62d31109721dbf165777ef626992cecf9fd0d3634815ee0d50",
    ],
  },
  {
    // ADR-0024 (#613) and ADR-0025 (#703): the setup notes say that a dry run writes only
    // `.calavera/apply-plan.json`, to run `dry_run_apply` again when `apply_recipe` stops on it, and
    // to show each script in `keptScripts` with the command that hands it back.
    releases: ["7.1.0", "7.2.0"],
    pinned: true,
    sha256: [
      "2a7de3277f7ae5b56a098e6ddbfdb424caf1d416345fdbd12a546a388785933b",
      "28fbf16e9dbc5402ef644d237cd66b3f922312de0ae11c6ac7ea982104c4d38e",
      "e467e92458dda5e7d9ecf6292455264ea646ca6abd10efdb5eef3c3def16abee",
      "9e427184ff7a0c9272fb0be142a7574879b3535cfdacbf6be3c7f2cbf2c6c560",
    ],
  },
  {
    // ADR-0030, Decision 9 (#1599): the plan's path is `.calavera/tmp/apply-plan.json`. ADR-0031
    // (#1600): `force`, and that the plan also records the items it replaces. ADR-0033, Decision 1
    // (#1602): the text says that Calavera generated the file. ADR-0035 (#1604): what an apply removes.
    releases: ["8.0.0", "8.1.0", "8.2.0", "8.3.0"],
    pinned: true,
    sha256: [
      "2b418cb289120103e89ef84e90731829784ba44ec3eae2017c501de2be0690fb",
      "577a66cd61899901ce1164ee92289231040a97f4df3c1bf1df1b59ec1b19819e",
      "189c493890360108256e6333ca455396512413fff223d4d621646a224607dd72",
      "4cea84591d2282361770d05674659548a5032d22f4e7b03d5b38695583c38d08",
    ],
  },
];

/** @type {Record<EarlierGuidanceKind, EarlierTemplate[]>} */
export const EARLIER_TEMPLATES = { guidance: GUIDANCE, section: SECTION, mcp: MCP };

/**
 * @param {string} text
 * @returns {string}
 */
function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * Replaces the version that `text` pins in `create-project-calavera@<version>` with a placeholder,
 * so two texts that differ only in the pinned release compare equal. `findEarlierGuidance` uses it
 * for the setup notes, and `eject` uses it to compare the `calavera` MCP entries with the launch
 * commands, as ADR-0017 Decision 2 asks.
 *
 * @param {string} text
 * @returns {{ normalized: string, pin: string | undefined } | undefined} The text with its pin
 *   replaced, and the version it pinned, or undefined when no release can have written the text:
 *   it already holds the placeholder.
 */
export function normalizePinnedVersion(text) {
  // The placeholder only stands in for a version inside this module. A text that already holds it
  // was edited: with one pin left as the placeholder, normalizing the others would produce exactly
  // a known text and the edit would be overwritten.
  if (text.includes(VERSION_PLACEHOLDER)) return undefined;
  const pins = new Set([...text.matchAll(PINNED_VERSION)].map((match) => match[1]));
  // A text that pins two different versions was never written by one release: only the first is
  // replaced below, so the other stays in the text and cannot match a text that pins one version.
  const [pin] = pins;
  return {
    normalized:
      pin === undefined
        ? text
        : text.replaceAll(
            `create-project-calavera@${pin}`,
            `create-project-calavera@${VERSION_PLACEHOLDER}`,
          ),
    pin,
  };
}

/**
 * The text with its pinned version replaced, as `normalizePinnedVersion` gives it, only when npm
 * has that version (owner decision of 2026-11-23 on #1219). `--init` and `eject` call it on the
 * `calavera` MCP entry in a harness file, so an entry pinned to any other version, such as a local
 * build's `6.2.1-local.1`, is a local edit. Neither command asks npm; the answer comes from two
 * records the repository already keeps:
 *
 * - The `releases` of the setup-notes templates, the list `findEarlierGuidance` checks for
 *   `.agents/calavera/mcp.md`. It names every published release, but it also names the next
 *   release before it is published, because a new template text lists the release that will
 *   publish it, as 7.0.0 is listed while package.json holds 6.2.1.
 * - `written`, the version this checkout writes, which Changesets sets in package.json. A listed
 *   version newer than it is the next release, which npm does not have yet. A listed version
 *   older than it is taken as published. earlier-guidance-table.test.mjs keeps that true: a
 *   template may name an unpublished version only while it is package.json's own version or the
 *   one the pending changesets produce, so a guess such as 6.3.0, which a major changeset turned
 *   into 7.0.0, fails before it can fall behind package.json. 2.0.3, 2.0.5, and 2.1.1 reached
 *   package.json without being published, and the list names none of them.
 *
 * `written` itself always counts, listed or not, so the entries this checkout writes stay
 * Calavera's. A published CLI always runs a version npm has. A checkout whose version npm does not
 * have yet, such as `main` between the Version Packages merge and the GitHub release that
 * publishes it, also counts an entry pinned to its version that it finds in a project, because
 * that entry is exactly what it writes.
 *
 * Call it on the text found in the project, never on the text Calavera writes: when both sides
 * normalize to undefined they would compare equal.
 *
 * @param {string} text
 * @param {string | undefined} written The version this checkout pins in the entries it writes.
 * @returns {string | undefined} Undefined when the text pins no version, pins one npm does not
 *   have, or holds the placeholder, and when `written` is undefined.
 */
export function normalizePublishedPin(text, written) {
  const pinned = normalizePinnedVersion(text);
  if (pinned === undefined || written === undefined) return undefined;
  const { normalized, pin } = pinned;
  if (pin === undefined) return undefined;
  if (pin === written) return normalized;
  const listed = MCP.some(({ releases }) => releases.includes(pin));
  return listed && semver.lt(pin, written) ? normalized : undefined;
}

/**
 * Finds the earlier Calavera release whose text `text` is.
 *
 * @param {EarlierGuidanceKind} kind
 * @param {string} text The contents of the file in the project.
 * @returns {{ releases: string[], description: string } | undefined} The releases that wrote the
 *   text, and a phrase that names them, such as "5.0.0" or "3.0.0 to 6.0.0". Nothing when the text
 *   is not one a release wrote, which makes it a local edit.
 */
export function findEarlierGuidance(kind, text) {
  const pinned = normalizePinnedVersion(text.replaceAll("\r\n", "\n"));
  if (pinned === undefined) return undefined;
  const { normalized, pin } = pinned;
  const digest = sha256(normalized);

  const template = EARLIER_TEMPLATES[kind].find(
    (earlier) =>
      earlier.sha256.includes(digest) &&
      (pin === undefined ? !earlier.pinned : earlier.releases.includes(pin)),
  );
  if (!template) return undefined;

  const { releases } = template;
  return {
    releases,
    description:
      pin ?? (releases.length === 1 ? `${releases[0]}` : `${releases[0]} to ${releases.at(-1)}`),
  };
}
