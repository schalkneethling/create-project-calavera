/** The label the Composer and agents show for each integration `status`. */
export const integrationStatusLabels = Object.freeze({
  recommended: "Recommended",
  optional: "Optional",
  "framework-specific": "Framework-specific",
  experimental: "Experimental",
});

/**
 * The name the dry run gives each Node.js `platform-arch` pair an integration's `platforms` lists
 * (ADR-0027 Decision 5). The keys are the values of `${process.platform}-${process.arch}`.
 */
export const platformLabels = Object.freeze({
  "darwin-arm64": "macOS on Apple silicon",
  "linux-x64": "Linux on x64",
  "linux-arm64": "Linux on arm64",
});

/** Joins items as a sentence lists them: "a", "a and b", or "a, b, and c". */
const sentenceList = new Intl.ListFormat("en", { type: "conjunction" });

/**
 * The platforms an integration's `platforms` lists, named and joined as a sentence lists them, so
 * the dry-run finding and the notes in the Composer and the MCP descriptions name them alike.
 *
 * @param {string[]} platforms
 */
export function platformSentence(platforms) {
  return sentenceList.format(
    platforms.map(
      (platform) =>
        platformLabels[/** @type {keyof typeof platformLabels} */ (platform)] ?? platform,
    ),
  );
}

/**
 * The JavaScript and TypeScript toolchain integrations ADR-0002 to ADR-0006 removed from the
 * catalog, each with what Vite+ provides in its place and the ADR that removed it. A recipe written
 * before the removals can still name them, and `doctor` warns about each one in any project: with
 * the Vite+ detection signal in a project Vite+ manages (#431), and with the ADR elsewhere (#1082).
 */
export const removedToolchainIntegrations = Object.freeze(
  [
    // ADR-0002: Oxlint and its fourteen plugin packs.
    ...[
      "oxlint",
      "oxlint-eslint",
      "oxlint-typescript",
      "oxlint-unicorn",
      "oxlint-oxc",
      "oxlint-import",
      "oxlint-react",
      "oxlint-jsx-a11y",
      "oxlint-node",
      "oxlint-promise",
      "oxlint-vitest",
      "oxlint-jest",
      "oxlint-nextjs",
      "oxlint-vue",
      "oxlint-jsdoc",
    ].map((id) => ({ id, provides: "linting", adr: "ADR-0002" })),
    // ADR-0003: Oxfmt.
    { id: "oxfmt", provides: "formatting", adr: "ADR-0003" },
    // ADR-0004: TypeScript configuration.
    { id: "typescript", provides: "type-checking", adr: "ADR-0004" },
    // ADR-0005: the ESLint flat config and the eleven entries that include it.
    ...[
      "eslint",
      "typescript-eslint",
      "eslint-config-prettier",
      "eslint-react",
      "eslint-jsx-a11y",
      "eslint-import",
      "eslint-n",
      "eslint-promise",
      "eslint-unicorn",
      "eslint-sonarjs",
      "eslint-vitest",
      "eslint-jest",
    ].map((id) => ({ id, provides: "linting", adr: "ADR-0005" })),
    // ADR-0006: Prettier and its three plugins.
    ...["prettier", "prettier-tailwind", "prettier-svelte", "prettier-astro"].map((id) => ({
      id,
      provides: "formatting",
      adr: "ADR-0006",
    })),
  ].map((entry) => Object.freeze(entry)),
);

export const integrationCatalog = [
  {
    id: "editorconfig",
    label: "EditorConfig",
    summary:
      "EditorConfig defines a standard configuration file so editors and IDEs apply the same indentation, charset, and line-ending rules.",
    homepage: "https://editorconfig.org",
    group: "Project consistency",
    platform: "generic",
    status: "recommended",
    dependencies: [],
  },
  {
    id: "knip",
    label: "Knip",
    summary:
      "Knip finds and helps remove unused dependencies, exports, and files in JavaScript and TypeScript projects.",
    homepage: "https://knip.dev",
    group: "Unused code",
    platform: "knip",
    status: "optional",
    minimumCliVersion: "2.3.0",
    dependencies: ["knip"],
  },
  {
    id: "html-validate",
    label: "HTML Validate",
    summary:
      "HTML Validate is an offline HTML5 validator and linter that checks markup validity without uploading code to an external service.",
    homepage: "https://html-validate.org",
    group: "HTML",
    platform: "html-validate",
    status: "optional",
    minimumCliVersion: "2.3.0",
    // integrationOptions["html-validate"] arrived later than the integration (#644).
    optionsMinimumCliVersion: "4.2.0",
    dependencies: ["html-validate"],
    htmlValidate: {
      extends: ["html-validate:recommended", "html-validate:document"],
      rules: {},
    },
    // ADR-0016: the lines of the managed .htmlvalidateignore. Another integration's lines follow.
    // .claude/worktrees/ holds agent worktrees, which are full checkouts of other branches. Their
    // files belong to those branches, so this project's lint run must not report their errors.
    ignore: {
      htmlValidateIgnore: ["node_modules/", "dist/", "coverage/", ".claude/worktrees/"],
    },
  },
  {
    id: "varlock",
    label: "Varlock",
    summary:
      "Varlock manages environment variables through a declarative schema so AI agents and tools see requirements without accessing secret values.",
    homepage: "https://varlock.dev",
    group: "Environment variables",
    platform: "varlock",
    status: "optional",
    minimumCliVersion: "2.3.0",
    dependencies: ["varlock"],
  },
  {
    id: "github-repository-controls",
    label: "GitHub repository controls",
    summary:
      "Generates a version-controlled GitHub repository policy and an administration script to manage and audit repository settings.",
    homepage:
      "https://github.com/schalkneethling/create-project-calavera#github-repository-controls",
    group: "Repository governance",
    platform: "github",
    status: "optional",
    // GitHub reads .github/ only at the repository root (#550).
    appliesAt: "repository-root",
    minimumCliVersion: "2.5.0",
    dependencies: [],
  },
  {
    id: "stryker",
    label: "Stryker mutation testing",
    summary:
      "Stryker makes small changes to the source code and reports each change that the project's Vitest or node:test tests do not detect.",
    homepage: "https://stryker-mutator.io",
    group: "Mutation testing",
    platform: "stryker",
    status: "optional",
    minimumCliVersion: "6.2.0",
    // ADR-0014 Decision 3: a mutation run takes minutes, so quality never runs this script. The
    // Composer and the MCP descriptions name it from here; apply writes it in index.js, and
    // integration-notes.test.mjs fails if the two names differ.
    standaloneScript: "test:mutation",
    // ADR-0014 Decision 2: Stryker runs the project's own tests, and Calavera offers it only in a
    // project that Vite+ manages (ADR-0009), so apply stops where it does not delegate to Vite+.
    // ADR-0027 Decision 2 moved the stop to requiresVitePlus; runsProjectTests still makes the dry
    // run warn when no file matches the test files of the selected runner.
    requiresVitePlus: true,
    runsProjectTests: true,
    // Owner decision of 2026-11-09 on #734: a workspace root has no tests of its own for Stryker
    // to run, so the integration applies in a single-package project or in a workspace member.
    appliesAt: "package",
    // The selected test runner's plugin is installed with core. Each runner plugin declares the
    // exact core version as a peer dependency, and one install of both resolves them to the same
    // release.
    dependencies: ["@stryker-mutator/core"],
    // integrationOptions.stryker.testRunner chooses one of these by id; the first is the default.
    // strykerTestRunner is the value of Stryker's testRunner option, and testFiles are the files
    // the runner reads when the project names none.
    testRunners: [
      {
        id: "vitest",
        label: "Vitest",
        strykerTestRunner: "vitest",
        dependencies: ["@stryker-mutator/vitest-runner"],
        // Vitest's default include, as vitest 5.1.0 defines it (dist/config.cjs).
        testFiles: ["**/*.{test,spec}.?(c|m)[jt]s?(x)"],
      },
      {
        // #736, owner decision of 2026-11-10: for a project that Vite+ manages and that tests
        // with node:test. The tap runner measures coverage per test file, inside that file's own
        // process (ADR-0014, Resolutions).
        id: "node:test",
        label: "node:test",
        strykerTestRunner: "tap",
        dependencies: ["@stryker-mutator/tap-runner"],
        // The files node --test runs when it is given no paths, in Node.js 24 and 26
        // (https://nodejs.org/docs/latest-v24.x/api/test.html#running-tests-from-the-command-line),
        // with the TypeScript patterns, because both strip types by default.
        testFiles: [
          "**/{*.test,*-test,*_test,test-*,test}.{cjs,mjs,js,cts,mts,ts}",
          "**/test/**/*.{cjs,mjs,js,cts,mts,ts}",
        ],
      },
    ],
    // ADR-0016: Stryker writes its sandboxes to .stryker-tmp/ and leaves it behind after a failed
    // run, and writes its HTML report to reports/mutation/. vp check formats both and html-validate
    // lints the report unless they are ignored.
    ignore: {
      gitignore: [".stryker-tmp/", "reports/mutation/"],
      htmlValidateIgnore: ["reports/mutation/"],
    },
    // #880, ADR-0014: the runner declares the exact core version as a peer dependency, so a pull
    // request that bumps one of them alone cannot install. The managed .github/dependabot.yml
    // puts both in one group.
    dependabotGroups: {
      npm: { stryker: { patterns: ["@stryker-mutator/*"] } },
    },
  },
  {
    id: "bombadil",
    label: "Bombadil",
    summary:
      "Bombadil explores a running app in Chrome with random actions and reports any state that breaks a property, such as an uncaught error.",
    homepage: "https://github.com/antithesishq/bombadil",
    group: "Property-based UI testing",
    platform: "bombadil",
    // ADR-0027 Decision 6: Bombadil is before 1.0, and its specification API may change between
    // minor versions.
    status: "experimental",
    minimumCliVersion: "7.2.0",
    // ADR-0027 Decision 3: a run takes minutes and is random, so quality never runs this script.
    // Apply writes it in index.js.
    standaloneScript: "test:explore",
    // ADR-0027 Decision 2: the managed runner, scripts/explore-ui.mjs, builds the app with vp build
    // and serves it with vp preview, so apply stops where it does not delegate to Vite+. The reason
    // completes the stop's "because" clause.
    requiresVitePlus: true,
    vitePlusReason: "its runner builds the app with vp build and serves it with vp preview",
    // A workspace root serves no app of its own, so the integration applies in a single-package
    // project or in a workspace member.
    appliesAt: "package",
    // ADR-0027 Decision 5: the keys the package's bin/bombadil.js maps to a binary in 0.8.1. On any
    // other platform the bin prints "bombadil: unsupported platform" and exits with code 1.
    platforms: ["darwin-arm64", "linux-x64", "linux-arm64"],
    dependencies: ["@antithesishq/bombadil"],
    // ADR-0016: the runner writes each run's trace to bombadil/traces/explore.bin.
    ignore: {
      gitignore: ["bombadil/traces/"],
    },
  },
  {
    id: "fast-check",
    label: "fast-check",
    summary:
      "fast-check checks a rule that a test states on generated inputs, and shrinks any failing input to a minimal one that still fails.",
    homepage: "https://fast-check.dev",
    group: "Property-based testing",
    platform: "fast-check",
    // ADR-0028 Decision 6: fast-check is well past 1.0.
    status: "optional",
    minimumCliVersion: "7.2.0",
    // ADR-0028 Decision 2: Calavera offers fast-check only in a project that Vite+ manages
    // (ADR-0009), so apply stops where it does not delegate to Vite+. The entry gives no
    // vitePlusReason, so the stop gives ADR-0009's reason, and it does not declare
    // runsProjectTests, because fast-check has no runner of its own whose test files the dry run
    // could look for.
    requiresVitePlus: true,
    // A workspace root has no tests of its own, so the integration applies in a single-package
    // project or in a workspace member.
    appliesAt: "package",
    // ADR-0028 Decision 3: fast-check imports no test runner, so one package serves Vitest and
    // node:test alike, and the entry has no testRunners list. Decisions 4 and 5: no script, no
    // configuration, and no starter file.
    dependencies: ["fast-check"],
  },
  {
    id: "typescript-types-rules",
    label: "TypeScript type rules",
    summary:
      "Static rules that flag weak types the compiler accepts, such as any, non-null assertions, and unvalidated JSON.",
    homepage: "https://github.com/schalkneethling/skills-autoresearch-typescript",
    group: "TypeScript types",
    platform: "ast-grep",
    // ADR-0036 Decision 9.
    status: "optional",
    minimumCliVersion: "8.1.0",
    // ADR-0036 Decision 8: the script also checks the code that is already there, so the dry run and
    // the notes say that it may fail. quality runs it.
    existingCodeScript: "lint:types",
    dependencies: ["@ast-grep/cli"],
    // ADR-0036 Decision 7: the dependencies whose install script pnpm may run.
    allowBuilds: ["@ast-grep/cli"],
  },
  {
    id: "react-doctor",
    label: "React Doctor",
    summary:
      "React Doctor deterministically scans a React codebase for issues in state, effects, performance, security, accessibility, and architecture.",
    homepage: "https://github.com/millionco/react-doctor#readme",
    group: "React best practices",
    platform: "react-doctor",
    status: "framework-specific",
    dependencies: ["react-doctor"],
  },
  {
    id: "stylelint",
    label: "Stylelint",
    summary: "Stylelint is a CSS linter that catches errors and enforces coding conventions.",
    homepage: "https://stylelint.io",
    group: "CSS linting",
    platform: "stylelint",
    status: "recommended",
    dependencies: ["stylelint"],
  },
  {
    id: "stylelint-standard",
    label: "Stylelint standard config",
    summary:
      "stylelint-config-standard is a shareable Stylelint configuration that enforces modern, standard CSS conventions.",
    homepage: "https://github.com/stylelint/stylelint-config-standard",
    group: "CSS linting",
    platform: "stylelint-config",
    status: "recommended",
    dependencies: ["stylelint-config-standard"],
    includes: ["stylelint"],
    stylelint: {
      extends: ["stylelint-config-standard"],
    },
  },
  {
    id: "stylelint-order",
    label: "CSS property ordering",
    summary:
      "stylelint-order adds Stylelint rules that enforce a consistent order for CSS properties and other declaration content.",
    homepage: "https://github.com/hudochenkov/stylelint-order",
    group: "CSS property ordering",
    platform: "stylelint-plugin",
    status: "optional",
    dependencies: ["stylelint-order"],
    includes: ["stylelint"],
    stylelint: {
      plugins: ["stylelint-order"],
      rules: {
        "order/properties-alphabetical-order": true,
      },
    },
  },
  {
    id: "stylelint-baseline",
    label: "CSS Baseline",
    summary:
      "stylelint-plugin-use-baseline flags CSS features in Stylelint that lack the configured level of Baseline browser support.",
    homepage: "https://github.com/ryo-manba/stylelint-plugin-use-baseline#readme",
    group: "CSS Baseline",
    platform: "stylelint-plugin",
    status: "recommended",
    dependencies: ["stylelint-plugin-use-baseline"],
    includes: ["stylelint"],
    stylelint: {
      plugins: ["stylelint-plugin-use-baseline"],
      rules: {
        "plugin/use-baseline": true,
      },
    },
  },
  {
    id: "stylelint-scss",
    label: "SCSS support",
    summary:
      "stylelint-scss adds SCSS-specific linting rules to Stylelint for Sass syntax beyond plain CSS.",
    homepage: "https://github.com/stylelint-scss/stylelint-scss#readme",
    group: "CSS linting",
    platform: "stylelint-plugin",
    status: "framework-specific",
    dependencies: ["stylelint-scss", "stylelint-config-standard-scss"],
    includes: ["stylelint"],
    stylelint: {
      extends: ["stylelint-config-standard-scss"],
      plugins: ["stylelint-scss"],
    },
  },
  {
    id: "stylelint-stylistic",
    label: "Stylelint stylistic rules",
    summary:
      "@stylistic/stylelint-config restores the stylistic formatting rules that Stylelint removed from its standard configuration.",
    homepage: "https://github.com/stylelint-stylistic/stylelint-config#readme",
    group: "CSS linting",
    platform: "stylelint-config",
    status: "optional",
    dependencies: ["@stylistic/stylelint-config"],
    includes: ["stylelint"],
    stylelint: {
      extends: ["@stylistic/stylelint-config"],
    },
  },
  {
    id: "stylelint-logical-css",
    label: "Logical CSS",
    summary:
      "stylelint-plugin-logical-css enforces logical CSS properties, values, and units so layouts adapt to writing mode and text direction.",
    homepage: "https://github.com/yuschick/stylelint-plugin-logical-css",
    group: "CSS logical properties",
    platform: "stylelint-plugin",
    status: "optional",
    minimumCliVersion: "2.3.0",
    dependencies: ["stylelint-plugin-logical-css"],
    includes: ["stylelint"],
    stylelint: {
      extends: ["stylelint-plugin-logical-css/configs/recommended"],
      plugins: ["stylelint-plugin-logical-css"],
    },
  },
  {
    id: "css-property-type-validator",
    label: "CSS property type validation",
    summary:
      "Validates CSS custom property @property registrations and their usage within Stylelint, flagging type mismatches and unresolved references.",
    homepage: "https://github.com/schalkneethling/css-property-type-validator#readme",
    group: "CSS property type validation",
    platform: "stylelint-plugin",
    status: "experimental",
    dependencies: ["@schalkneethling/stylelint-plugin-css-property-type-validator"],
    includes: ["stylelint"],
    stylelint: {
      plugins: ["@schalkneethling/stylelint-plugin-css-property-type-validator"],
      rules: {
        "css-property-type-validator/valid-property-types": true,
      },
    },
  },
];
