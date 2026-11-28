// Issue #643: generated Vite+ projects lint with `lint.options.typeAware: true`, so a script
// Calavera copies into them is checked by Oxlint's type-aware rules. The repository's own
// `oxlint .` run is not type-aware, so a template could gain a warning that only generated projects
// see, as scripts/repository-controls.mjs did with typescript(require-array-sort-compare) and
// typescript(restrict-template-expressions). This test runs every type-aware rule that Oxlint turns
// on by default over the templates.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempDisposable, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

const REPOSITORY_ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const TEMPLATES = fileURLToPath(new URL("../src/templates/", import.meta.url));
const OXLINT = fileURLToPath(new URL("bin/oxlint", import.meta.resolve("oxlint/package.json")));

// A file that breaks the two rules #643 fixed. The rule skips arrays it knows hold strings, so
// the sort takes an untyped parameter, as the template's sorts of parsed JSON did.
const KNOWN_BAD = `export function sorted(values) {
  return [...values].sort();
}
export const text = \`\${() => 1}\`;
`;
const KNOWN_BAD_RULES = [
  "typescript/require-array-sort-compare",
  "typescript/restrict-template-expressions",
];
// Oxlint reports the rule `typescript/require-array-sort-compare` as `typescript(require-array-sort-compare)`.
const KNOWN_BAD_CODES = KNOWN_BAD_RULES.map((rule) => `${rule.replace("/", "(")})`);

// The child must find oxlint-tsgolint from the repository, not from a path set in the shell.
const environment = { ...process.env };
delete environment.OXLINT_TSGOLINT_PATH;

function oxlint(args) {
  const result = spawnSync(process.execPath, [OXLINT, ...args], {
    cwd: REPOSITORY_ROOT,
    encoding: "utf8",
    env: environment,
  });
  assert.equal(result.error, undefined);
  assert.ok(
    result.stdout.trimStart().startsWith("{") || result.stdout.trimStart().startsWith("["),
    `oxlint did not report JSON (status ${result.status}):\n${result.stdout}\n${result.stderr}`,
  );
  return { status: result.status, report: JSON.parse(result.stdout) };
}

test("the templates have no warnings from Oxlint's default type-aware rules", async () => {
  const rules = oxlint(["--rules", "--format", "json"])
    .report.filter((rule) => rule.type_aware && rule.default)
    .map((rule) => `${rule.scope}/${rule.value}`);
  for (const rule of KNOWN_BAD_RULES)
    assert.ok(rules.includes(rule), `${rule} is not on by default`);

  const templates = (await readdir(TEMPLATES)).filter((name) => name.endsWith(".mjs"));
  await using control = await mkdtempDisposable(join(tmpdir(), "calavera-type-aware-lint-"));
  await writeFile(
    join(control.path, "tsconfig.json"),
    JSON.stringify({ compilerOptions: { allowJs: true, strict: true, noEmit: true } }),
  );
  const knownBad = join(control.path, "known-bad.mjs");
  await writeFile(knownBad, KNOWN_BAD);

  const { status, report } = oxlint([
    "--type-aware",
    "-A",
    "all",
    ...rules.flatMap((rule) => ["-D", rule]),
    "--format",
    "json",
    TEMPLATES,
    knownBad,
  ]);

  // Oxlint ignores a rule name it does not know, so the count shows every rule was registered.
  assert.equal(report.number_of_rules, rules.length);
  assert.equal(report.number_of_files, templates.length + 1);
  const found = report.diagnostics.map(({ filename, code, labels }) => ({
    file: resolve(REPOSITORY_ROOT, filename),
    finding: `${filename}:${labels[0]?.span.line}:${labels[0]?.span.column} ${code}`,
    code,
  }));
  // The known-bad file shows that the type-aware rules ran, so an empty result for the templates
  // cannot come from a linter that checked nothing.
  assert.deepEqual(
    found
      .filter(({ file }) => file === resolve(knownBad))
      .map(({ code }) => code)
      .toSorted(),
    KNOWN_BAD_CODES,
  );
  assert.deepEqual(
    found.filter(({ file }) => file !== resolve(knownBad)).map(({ finding }) => finding),
    [],
  );
  assert.equal(status, 1);
});
