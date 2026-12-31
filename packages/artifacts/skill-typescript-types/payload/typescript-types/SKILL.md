---
name: typescript-types
description: Use whenever you write or change TypeScript, even for a small task. Give the code you add precise types at its own surface even when the surrounding code is loosely typed. Use literal unions and branded ids instead of plain strings, discriminated unions instead of bags of optional fields, one `as const` source of truth per set of values, exhaustive switches that end in `never`, and `unknown` plus validation for parsed or external data. Do not reach for `any`, `as` or `!` to silence the compiler.
---

# Make the compiler do the checking

The goal is that a wrong value, a mixed-up id or a forgotten case fails `tsc`, not a test or production. When the code around you is well typed, follow its patterns. When it is loosely typed, do not copy the looseness into new code: every function, type and parameter you add gets a precise type, even if the task did not ask for one. The examples assume `strict` and `noUncheckedIndexedAccess`. Because Node.js runs `.ts` by stripping types, they use no `enum`, `namespace` or constructor parameter properties.

## Types that admit only valid values

If only some strings are valid, the type should say which ones. If fields only exist together, model each state as its own shape. A bag like `{ status: string; paidAt?: Date; refundedAt?: Date }` accepts "refunded but never paid"; a discriminated union cannot express it.

```ts
type Payment =
  | { status: "pending" }
  | { status: "paid"; paidAt: Date }
  | { status: "refunded"; paidAt: Date; refundedAt: Date };

// A function that only makes sense for one state says so.
type PaidPayment = Extract<Payment, { status: "paid" }>;
function refund(p: PaidPayment): Date {
  return p.paidAt; // passing a plain Payment is a compile error
}
```

Ids that are all `string` are interchangeable to the compiler, so passing an order id where a user id belongs compiles. A brand makes them distinct. The one `as` lives in the function that checks the value.

```ts
type UserId = string & { readonly __brand: "UserId" };
type OrderId = string & { readonly __brand: "OrderId" };

function toOrderId(raw: string): OrderId {
  if (!/^ord_[a-z0-9]+$/.test(raw)) throw new TypeError(`Invalid order id: ${raw}`);
  return raw as OrderId; // the only place this cast is allowed
}
// loadUser(orderId) and loadUser("u_1") are now both compile errors.
```

## Keep the information the caller already gave you

Do not widen a precise type away. A function that returns one of three plans should return `Plan`, not `string`. A lookup keyed by a name should tie the key to its value type with a generic, so the payload is checked against the name the caller passed.

```ts
type Events = {
  signup: { userId: UserId };
  refund: { orderId: OrderId; cents: number };
};

function emit<E extends keyof Events>(name: E, payload: Events[E]): void {
  console.log(name, payload);
}
// emit("refund", { userId }) is a compile error: refund needs orderId and cents.
```

Prefer `satisfies` over a type annotation on constant data. `const x: Record<string, number> = {...}` throws away the keys you wrote, while `satisfies` checks the shape and keeps them.

## One source of truth for a set of values

Write the list of values once and derive the type from it, so the runtime list, the type and the guard cannot drift apart. Tables keyed by that type use `satisfies Record<Plan, ...>`, so adding a value to the list makes every table that lacks it fail to compile, and a typo in a key fails too.

```ts
export const PLANS = ["free", "pro", "team"] as const;
export type Plan = (typeof PLANS)[number]; // "free" | "pro" | "team"

export function isPlan(value: string): value is Plan {
  return PLANS.some((plan) => plan === value);
}

const PRICE_CENTS = { free: 0, pro: 1200, team: 4800 } satisfies Record<Plan, number>;

function price(plan: Plan): number {
  return PRICE_CENTS[plan]; // number, no fallback needed
}
```

Compare `Record<string, number>`: every lookup is `number | undefined`, which invites `?? 0`, and that fallback quietly prices a misspelled or newly added plan at zero. If you need named constants where other code would use an `enum`, use an object with `as const` and derive the type with `(typeof Obj)[keyof typeof Obj]`.

## Closed sets: adding a case must break the build

When code branches on a union, make the compiler prove that every case is handled. Then adding a variant later fails at each place that must make a decision, instead of falling into a default nobody reviewed.

```ts
function assertNever(value: never): never {
  throw new Error(`Unhandled case: ${JSON.stringify(value)}`);
}

function describe(p: Payment): string {
  switch (p.status) {
    case "pending":
      return "Awaiting payment";
    case "paid":
      return `Paid on ${p.paidAt.toISOString()}`;
    case "refunded":
      return `Refunded on ${p.refundedAt.toISOString()}`;
    default:
      return assertNever(p); // a new status makes this line fail to compile
  }
}
```

A `default: return "Unknown"` compiles forever and hides every future case, so avoid it for closed unions. If a mapping is pure data, `Record<Payment["status"], string>` gives the same guarantee without a switch.

## Data crossing a trust boundary

`JSON.parse`, `fetch` responses, environment variables, files, query strings and message payloads have no type until you check them. Give them `unknown` and turn them into your types in one parsing function. `JSON.parse(text) as Order` only tells the compiler to stop looking; the bad data then fails far from its source. If the project already uses a validation library (zod, valibot and similar), use it instead of hand-written checks.

```ts
type Order = { id: OrderId; plan: Plan; cents: number };

function parseOrder(data: unknown): Order {
  if (typeof data !== "object" || data === null) throw new TypeError("order: expected an object");
  if (!("id" in data) || typeof data.id !== "string") throw new TypeError("order.id: expected a string");
  if (!("plan" in data) || typeof data.plan !== "string" || !isPlan(data.plan)) {
    throw new TypeError("order.plan: unknown plan");
  }
  if (!("cents" in data) || typeof data.cents !== "number" || !Number.isInteger(data.cents)) {
    throw new TypeError("order.cents: expected an integer");
  }
  return { id: toOrderId(data.id), plan: data.plan, cents: data.cents };
}
```

## Why `any`, `as` and `!` hide the problem

Each one replaces a check with a claim. `any` switches checking off for the value and everything it touches, so errors spread silently. `as` asserts a type the compiler could not prove, and it keeps compiling after the code changes and the claim becomes false. `!` asserts "not undefined" with no runtime check. When the compiler objects, it is usually right: narrow the value instead (`typeof`, `in`, a type guard, an explicit `undefined` check) or fix the type that is too wide.

```ts
function firstOrder(orders: readonly Order[]): Order {
  const first = orders[0]; // Order | undefined under noUncheckedIndexedAccess
  if (first === undefined) throw new Error("No orders");
  return first;
}
```

`as` is acceptable in a small, named place that has just verified the value, like `toOrderId` above. `as const` is not a cast and is always fine.

## Working in a loosely typed codebase

- Type the new code properly at its own surface: its parameters, return types and data shapes. Where it meets old code that hands you a plain `string`, convert at that seam with a guard or parser (`isPlan`, `toOrderId`) rather than widening your new types to match.
- Do not rewrite unrelated old code, and stay within the task's scope. Leave the signature of an existing exported function as it is unless the task asks you to change it, even when your new code calls it and its types are loose. Narrowing a parameter from `any` or `string` to a precise type is a breaking change: callers outside the files you can see stop compiling. Pass your precise value to the loose function, keep the narrowing inside your new code, and name the loose signature in your summary (file, function, and the type it should have) so someone can decide to fix it on purpose.
- You may tighten an existing function that is not exported when the task touches it and every caller still compiles.
- Keep existing behaviour and tests working. A stricter type should reject invalid input at compile time, not change what valid input does at runtime.

## Self-check before finishing

1. Run the project's type check (`tsc --noEmit` or its script) and its tests.
2. If the project has static rules, run them (for ast-grep: `ast-grep scan`, with the project's config). Lines you added or edited must have no findings. Fix the code instead of silencing a rule; a suppression needs a reason.
3. For each union you branch on, ask: if someone adds a case tomorrow, does every place that needs a decision fail to compile? Look for `default` branches and `?? fallback` lookups that would swallow it.
4. For each new `string` or `number` parameter or field, ask whether only some values are valid, or whether it could be confused with another id. If so, use a union or a brand.
5. Check that external data enters through a parser that takes `unknown`, not through `as`.
