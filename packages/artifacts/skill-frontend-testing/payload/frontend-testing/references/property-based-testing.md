# Property-Based Testing

A property is a rule that must hold for every input, or for every state a page reaches. A tool generates the inputs or the states, checks the rule on each, and reports the first one that breaks it. This reference covers two tools: [fast-check](https://fast-check.dev/), a library that runs inside the project's own tests, and [Bombadil](https://antithesishq.github.io/bombadil/), which explores a running web page with random clicks, typing, scrolling, and navigation.

A property that passes proves nothing until you have seen it fail. Most of this reference is about writing a property that can fail, and showing that it does.

The examples were checked against fast-check 5.0.1 and `@antithesishq/bombadil` 0.8.1, in a project made with `vp create vite:application` (vite-plus 1.2.0, Vitest 5.0.4, Node.js 26). Check the installed package before you use an API that is not shown here.

## When a property beats a list of examples

A property adds the most when an independent program can say what the right answer is (see [Start with an oracle](#start-with-an-oracle)), or when the input space is too large to choose cases by hand, such as any string, any list of options, or any sequence of clicks.

A property does not replace example tests. In one measurement, mutation testing with Stryker ran against an options parser that had both kinds of tests, across 268 mutants:

| Tests                   | Mutants killed |
| ----------------------- | -------------- |
| Properties alone        | 148            |
| Example tests alone     | 211            |
| Properties and examples | 214            |

The properties alone missed the refusal messages, because their generators produced only accepted values for most fields, so no property ever read those messages. Added to the example tests, the properties killed seven mutants the examples missed. Keep the example tests for the acceptance criteria and the exact messages a person reads, and add properties for the rules that must hold across all inputs.

Do not write a property when the only way to state the rule is to repeat the implementation. A test that computes its expected value with the code under test is circular validation, which the main skill file warns against, and generating more inputs does not fix it.

## Start with an oracle

An oracle is an independent way to know the right answer. The strongest properties compare the code with one:

- **Another implementation of the same rule.** The platform often has one. A function that builds a form-encoded query string can be compared with `URLSearchParams`, as the starter properties below do.
- **Another program.** A model of how a runtime reads a file can be compared with the runtime itself. This is how a property found a real bug: a model of how Bun reads `.env` values, compared with Bun itself, disagreed on the first generated case, on values such as a tab inside double quotes.
- **A round trip.** Parsing what the code serialized returns the original value, or normalizing a normalized value returns the same value.

Weaker rules, such as "the result is never empty" or "the function never throws", catch crashes but not wrong answers. Use them when no oracle exists, and say in the test that the rule is partial.

## Generators that reach the case under test

A generator, which fast-check calls an arbitrary, decides which inputs a property sees. A property can only find a bug that its generator reaches, and a generator that rarely reaches it passes most runs.

Know what the default produces. `fc.string()` produces printable ASCII only, because its default `unit` is `"grapheme-ascii"`. `fc.string({ unit: "binary" })` produces any code point, which sounds stronger, but it almost never produces ASCII: in 10,000 samples, none held any of the characters `!'()~`, while about 2,200 samples from `fc.string()` did. A property for a query string encoder that used only `unit: "binary"` caught an encoder that leaves `!` unescaped in 1 of 20 runs, while `fc.string()` caught it in 20 of 20. Neither unit alone reaches both kinds of input, so the starter properties below mix them with `fc.oneof(fc.string(), fc.string({ unit: "binary" }))`, which also caught it in 20 of 20 and adds the code points beyond ASCII that `fc.string()` never produces.

Build values from the allowed parts, so that only the rule under test can refuse them. A property that checked "a repository with more than one slash is refused" first joined random strings with slashes. Random parts nearly always held an empty part or a character outside the allowed set, which refused the value for another reason, so the property caught a parser that accepted `a/b/c` in only 2 of 20 runs. Building each part from the allowed characters, with `fc.string({ unit: fc.constantFrom(...ALLOWED), minLength: 1 })`, made it catch that parser in each of three runs.

Measure a generator before you trust it. `fc.statistics` runs a generator and prints how often each label you assign occurs. The percentages vary with the seed; one run printed:

```javascript
import * as fc from "fast-check";

const statistics = await fc.statistics(
  fc.oneof(fc.string(), fc.string({ unit: "binary" })),
  (text) => (/[!'()~]/.test(text) ? "form-reserved" : "other"),
  { numRuns: 1000 },
);
fc.logStatistics(statistics);
// other..........89.80%
// form-reserved..10.20%
```

With fast-check 4, `fc.statistics` prints the percentages itself, and there is no `fc.logStatistics`.

If the case under test is rare or absent, change the generator, not the number of runs.

## Break the code on purpose

Before you trust a property, make it fail once, in two ways:

1. **Break the code.** Introduce the bug the property claims to catch, such as removing one step of the encoding, and run the property several times. It should fail every run. If it fails only some runs, the generator rarely reaches the case.
2. **Break the property.** Assert something false, such as an expected value without the encoding. It should fail on the first few cases. If it passes, the property is not checking what it claims, for example because the value it reads is always empty.

Two mistakes make a property pass without checking anything, and this step catches both. Inside `fc.property`, assert with `expect` or `assert`, which throw on failure, or `return` a boolean: a predicate with a block body and no `return` returns `undefined`, which fast-check counts as a pass. Write `await fc.assert(...)` inside an `async` test. Since fast-check 5, `fc.assert` returns a promise even when the predicate is synchronous, and a test that does not await it can finish before the property fails.

Then restore both, and confirm that the property passes again. Do this once for each property, and say in the pull request what you broke and what the property reported.

These checks find real mistakes. A property that checked a page header passed against a page that never loaded its data, because the static markup already held placeholder text and the property only checked that the text was not empty.

## Starter property for Vitest

The module under test serializes name and value pairs as an `application/x-www-form-urlencoded` query string:

```typescript
// src/query.ts
// Characters that encodeURIComponent leaves alone but the form encoding escapes.
const FORM_RESERVED = /[!'()~]/g;

const encode = (text: string) =>
  encodeURIComponent(text)
    .replace(FORM_RESERVED, (character) => `%${character.charCodeAt(0).toString(16).toUpperCase()}`)
    .replace(/%20/g, "+");

/** Serializes name and value pairs as an application/x-www-form-urlencoded query string. */
export function toQueryString(pairs: Array<[string, string]>): string {
  return pairs.map(([name, value]) => `${encode(name)}=${encode(value)}`).join("&");
}
```

Import fast-check as a namespace, with `import * as fc from "fast-check"`. fast-check 5 has no default export, so `import fc from "fast-check"` fails the type check with "has no default export". The namespace import also works with fast-check 4.

The property calls `fc.assert` inside the runner's own `test`. `fc.assert` rejects when the property fails, so the runner reports a failed test with no plugin, as long as the test awaits it. In a project that Vite+ manages, import `test` and `expect` from `vite-plus/test`, and run the file with `vp test`:

```typescript
// src/query.test.ts
import * as fc from "fast-check";
import { expect, test } from "vite-plus/test";

import { toQueryString } from "./query.ts";

// fc.string() produces printable ASCII only, and unit "binary" almost never produces ASCII,
// so mix both to reach punctuation and code points beyond ASCII.
const text = fc.oneof(fc.string(), fc.string({ unit: "binary" }));
const pairs = fc.array(fc.tuple(text, text));

test("toQueryString matches URLSearchParams for any name and value pairs", async () => {
  await fc.assert(
    fc.property(pairs, (input) => {
      // The oracle: the platform's own implementation of the same encoding.
      expect(toQueryString(input)).toBe(new URLSearchParams(input).toString());
    }),
  );
});
```

In a project that Vite+ does not manage, import `test` and `expect` from `vitest` instead, and run the file with `vitest run`, through the package manager or a `test` script. Leave the `.ts` extension off the import of the module under test: TypeScript rejects it (error TS5097) unless `allowImportingTsExtensions` is set, which a default `create-next-app` project does not set, so `next build` fails. With `moduleResolution` set to `nodenext`, write `./query.js` instead. The rest of the file is the same:

```typescript
// src/query.test.ts, without Vite+
import * as fc from "fast-check";
import { expect, test } from "vitest";

import { toQueryString } from "./query";
```

Both forms were checked: the `vite-plus/test` form in the `vp create vite:application` project, and the `vitest` form in a `create-next-app` project (Next.js 16.5.3, TypeScript 5.9.3, Vitest 5.1.2), where it also passed `tsc --noEmit` and `next build`. In each, the property passes. With the `FORM_RESERVED` replacement removed from `encode`, it failed in 20 of 20 runs. With the expected value replaced by the unencoded pairs, it failed on the first case.

`@fast-check/vitest` offers `test.prop`, which wraps Vitest's `test`. With `@fast-check/vitest` 0.6.1 and Bun 1.4.5, it fails under Bun, because the install leaves two copies of Vitest and `@fast-check/vitest` registers its tests with the copy that is not running. Plain `fast-check` imports no test runner, so it works under every package manager. Use `fc.assert` inside `test` unless the project already uses `@fast-check/vitest` and does not use Bun.

## Starter property for `node:test`

The same property, for a project whose tests run with `node --test`. Node.js runs the TypeScript file directly, so the import names the `.ts` file. If the project type-checks its test files, set `allowImportingTsExtensions` in `tsconfig.json`, which TypeScript allows only with `noEmit` or a similar option:

```typescript
// test/query.test.ts
import assert from "node:assert/strict";
import test from "node:test";

import * as fc from "fast-check";

import { toQueryString } from "../src/query.ts";

// fc.string() produces printable ASCII only, and unit "binary" almost never produces ASCII,
// so mix both to reach punctuation and code points beyond ASCII.
const text = fc.oneof(fc.string(), fc.string({ unit: "binary" }));
const pairs = fc.array(fc.tuple(text, text));

test("toQueryString matches URLSearchParams for any name and value pairs", async () => {
  await fc.assert(
    fc.property(pairs, (input) => {
      // The oracle: the platform's own implementation of the same encoding.
      assert.equal(toQueryString(input), new URLSearchParams(input).toString());
    }),
  );
});
```

Checked in the `create-next-app` project with Node.js 26.15.1: it passes, fails in 20 of 20 runs against the broken encoder, and fails on the first case with the false expected value. That project needed `allowImportingTsExtensions` to type-check this file.

Each runner collects the other's `*.test.ts` files by default and fails on them: Vitest reports "No test suite found" for a `node:test` file, and `node --test` reports "Vitest failed to find the current suite" for a Vitest file. In a project that runs both, keep each runner's files out of the other's patterns, for example with Vitest's `include` and explicit patterns for `node --test`.

## Reading and replaying a failure

When the encoder above is broken, `vp test` prints:

```text
Error: Property failed after 2 tests
{ seed: -788693094, path: "1:3:4:3", endOnFailure: true }
Counterexample: [[["","!"]]]
Shrunk 3 time(s)
...
Caused by: AssertionError: expected '=!' to be '=%21' // Object.is equality
```

Read it from the top:

- **`Property failed after 2 tests`**: the second generated input broke the rule.
- **`seed`**: the starting point of the random generator for this run. Each run picks a new seed, so the next run generates different inputs.
- **`path`**: the index of the first failing input, then the shrinking steps from it to the counterexample. In `1:3:4:3`, the `1` is the second input, and the three steps after it match `Shrunk 3 time(s)`. Together with the seed, it leads straight to the counterexample.
- **`Counterexample`**: the smallest input fast-check found that still fails, after shrinking. The outer array holds the property's arguments, so `[["","!"]]` is one pair with an empty name and the value `!`.
- **`Caused by`**: the assertion inside the property, with the expected and actual values.

Start from the counterexample: it is usually small enough to show the bug at a glance. Add it as an example test when it marks a case a person should read about.

To replay the failure, pass the printed object as the second argument to `fc.assert`:

```typescript
await fc.assert(
  fc.property(pairs, (input) => {
    expect(toQueryString(input)).toBe(new URLSearchParams(input).toString());
  }),
  { seed: -788693094, path: "1:3:4:3", endOnFailure: true },
);
```

The replay fails on its first test with the same counterexample, as long as the generators have not changed. Remove the seed and the path once the bug is fixed, because a fixed seed makes every later run check the same inputs.

## Where slow oracle properties go

A property that calls only code in the test process, with fast-check's default of 100 runs, takes milliseconds, so it belongs in the project's ordinary test run. A property whose oracle starts another program, such as a shell, a runtime, or a browser, is slow and needs that program installed. Put it in its own files and its own script, not in the default run.

For example, name such files `*.oracle.ts`, which neither Vitest nor `node --test` collects by default, and add a script that runs them:

```json
{
  "scripts": {
    "test:oracles": "node --test \"oracles/*.oracle.ts\""
  }
}
```

Pass the pattern, not only the folder. `node --test oracles/` found none of the `*.oracle.ts` files, reported 0 tests, and exited with code 0, so a script written that way passes while it checks nothing. Quote the pattern, so that `node` expands it rather than the shell.

A separate script can also afford more runs. Pass `{ numRuns: 1000 }` or more as the second argument to `fc.assert` in those files.

## Bombadil: properties over a running page

Bombadil drives Chrome through a built and served app, checks properties in every state it reaches, and stops at the time limit, or at the first violation when `--exit-on-violation` is passed. Without a specification file, it checks four default properties: no uncaught exceptions, no unhandled promise rejections, no console errors, and no HTTP 4xx or 5xx responses. Those defaults alone found an uncaught error that a Playwright suite had missed.

Bombadil runs on macOS on Apple silicon and on Linux on x64 and arm64, and drives the Chrome installed on the machine. A run is random and takes minutes, so it does not belong in a quality gate or a pull request check: a pass means only that this run found nothing.

### A specification

A specification is a TypeScript file whose exports are properties and action generators. Bombadil refuses to start when the file exports no action generator, so re-export the defaults, which include both the default properties and `defaultActions`. This specification is for the counter button in the `vp create vite:application` template:

```typescript
// bombadil/spec.ts
import { always } from "@antithesishq/bombadil";
import { extract } from "@antithesishq/bombadil/browser";

// Keep Bombadil's default properties and actions.
export * from "@antithesishq/bombadil/browser/defaults";

// Read the counter's label from the page in every state Bombadil reaches.
const counterLabel = extract(
  (state) => state.document.querySelector("#counter")?.textContent ?? null,
);

/** The counter always shows "Count is" followed by a whole number. */
export const counterShowsACount = always(() => /^Count is \d+$/.test(counterLabel.current ?? ""));
```

`extract` reads data from the page in each state, and its `current` value holds what it read in the state being checked. `always` states a rule for every state. `eventually(...).within(5, "seconds")` states a rule that must become true within a time limit, and `always(eventually(...).within(...))` requires that after every state. A missing element counts as a failure here, because `""` does not match the pattern, so removing the button breaks the property rather than skipping it.

Random actions rarely produce a specific value, such as a valid entry in a text field. To reach one, export a custom action created with `registerCustomAction` from `@antithesishq/bombadil/browser`, and mix it with the defaults through `weighted`.

### Running and breaking it

Build the app, serve the build, and pass the URL. If the project has a `test:explore` script, use it, because it does all three and stops the server afterward. Otherwise, run `vp build`, start `vp preview --host 127.0.0.1 --port <port> --strictPort`, and run the following. Bind to `127.0.0.1`, because the preview server's default host, `localhost`, can resolve to the IPv6 address `::1` only, and Bombadil then cannot connect to `127.0.0.1`:

```bash
bombadil browser test --headless --exit-on-violation --time-limit 2m --output-path bombadil/traces/explore.bin --output-path-overwrite http://127.0.0.1:<port>/ bombadil/spec.ts
```

The folder that `--output-path` names must exist. Keep `--exit-on-violation`: without it, a rule that stays broken is reported again for every later state. The run exits with code 0 when the time limit passes with no violation, 2 on a violation, and 1 on any other error.

Break each property on purpose, as with fast-check. In the scratch project, the specification above passed a 20-second run. Changing its pattern to `/^Count is [0-2]$/` failed within a second, and so did breaking the app so that a click shows `Count is NaN`:

```text
counterShowsACount was violated:

as of 00:00.000, it should always be the case that () => /^Count is \d+$/.test(counterLabel.current ?? ""), however at 00:00.049, counterLabel = Count is NaN
```

### Reading and replaying a violation

The message names the property, the time of the violating state, and the value each `extract` read in that state. The log above it lists the actions that led there. The trace file holds every state with a screenshot; open it with `bombadil browser inspect bombadil/traces/explore.bin`.

At the end of the run, Bombadil prints a command with `--reproduce <trace file>`, which replays the recorded actions instead of exploring. The command names the URL of the run, including the port, so serve the same build on that port, again with `--host 127.0.0.1`, before running it. A replay of the broken counter above reported the same violation.

## Checklist

- [ ] Each property compares with an oracle, or says in the test why it states a weaker rule
- [ ] Each generator reaches the case under test, measured with `fc.statistics` when in doubt
- [ ] Each property failed once against broken code and once as a false assertion, and passed again after both were restored
- [ ] `fc.assert` runs inside the runner's own `test`, with no seed or path left in place after a fix
- [ ] Each predicate asserts or returns a boolean, and each `fc.assert` is awaited
- [ ] Properties whose oracle starts another program run in a separate script whose pattern matches its files
- [ ] Bombadil specifications re-export the defaults and run outside the quality gate
