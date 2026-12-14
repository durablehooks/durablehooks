---
name: effect-idioms
description: Use when writing, refactoring or reviewing Effect 4 TypeScript in Durablehooks. Choose combinators, collection operations and domain types that make absence, failures and state transitions clear.
metadata:
  internal: "true"
---

# Effect idioms

Start with the caller's contract. Read the Effect section of AGENTS.md and
`repos/effect/LLMS.md`. Check unfamiliar signatures in the pinned
`repos/effect/packages/effect/src/`. Follow local import conventions,
including `Array as Arr` where already used.

Apply these preferences to the change at hand. In review, show the specific
simplification or the invalid state a type would rule out. Leave unrelated
code alone.

## Keep absence visible

Use `Option` for a lookup that may miss. Map the value while it is present.
Convert once where a contract asks for `null`, `undefined` or zero or one
items, with `Option.getOrNull`, `Option.getOrUndefined` or `Option.toArray`.

For example, the meter's dead letter stores a nullable environment ID.
The decoder in `apps/meter/src/Batches.ts` already returns an Option.

```ts
const environmentId = pipe(
  environmentOf(message.body),
  Option.map((named) => named.environmentId),
  Option.getOrNull,
);
```

Keep `Option.match` when the branches make different decisions. A missing
listener might defer delivery while a present one receives it. Check for
nested absence too. Mapping a present setting whose value is `undefined`
and calling `Option.toArray` yields `[undefined]`, which differs from `[]`.

## Let the collection operation say what survives

- Prefer `Arr.findFirst` for a lookup and `Arr.isReadonlyArrayNonEmpty`
  when the next step needs proof of a head.
- For a lookup returning an Option, `pipe(rows, Arr.map(lookup), Arr.getSomes)`
  keeps the hits in order. In Effect 4, `Arr.filterMap` takes a function
  returning a Result. Use it only when discarding failures is intentional.
  Keep `flatMap` when one input can produce several items.
- Separate selection and transformation when each has a domain name.
  Keep a single pass when splitting it would repeat a lookup or scan
  beyond a bound.

For example, in `contexts/signatures/src/domain/SecretSummary.ts`, group
by both kind and name. A group is non-empty but may have lost its current
secret during a read. `Arr.findFirst` can express that second condition.
Omit the group if it has no current secret. Preserve the ordering of both
summaries and previous versions. Group iteration order alone cannot
promise either.

## Sequence work in its own type

Use a direct call for a single operation and a pipe for a chain of
transformations. For dependent reads, bind each result with `yield*` in
`Effect.gen` or a named `Effect.fn`. Use `Option.gen` when any missing value
ends the computation and `Result.gen` when the first failure explains why.
`Effect.fromResult` carries a Result's error into the failure channel.

Keep independent work's concurrency, transaction boundaries and retry
scope intact. For example, the meter records a batch before settling
environments with bounded concurrency. A loop yielding each settle would
silently serialize those calls.

## Put decisions in the domain

- Name the rule that decides a transition. Keep a single collection of
  cases and derive lookups and lists from it, as the signatures registry
  does for presets.
- Model mutually exclusive phases as tagged variants. Put the fields
  each phase needs on that variant. Give failures separate tags when
  callers can act on them differently. Preserve the existing wire shape.
- Prefer an existing domain guard for a single question. For a full
  dispatch, use the union's matcher or `Match.tagsExhaustive` so adding a
  variant requires a decision. Keep a clear, type-checked exhaustive
  switch. For an open protocol, spell out the fallback.

Check the observable cases affected by the change using AGENTS.md's
verification guide. If a recurring mistake can be detected precisely,
use the make-it-impossible skill to give it a check.

Inspired by [Effect Traits](https://github.com/devinjameson/effect-traits).
