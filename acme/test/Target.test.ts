/**
 * Where Acme sends: the two lookups are each paid for as they start, so a
 * first that fails leaves the second's fetch to the rest of the tick.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Layer, Option } from "effect";
import * as Budget from "../src/application/Budget.ts";
import { Service, ServiceError } from "../src/application/Service.ts";
import { Target } from "../src/application/Target.ts";
import { Crypto, NoDestinationSecrets, settingsLayer } from "./support.ts";

const unused = Effect.die("not asked for here");

const failingOrigin = Layer.succeed(
  Service,
  Service.of({
    ingestOrigin: Effect.fail(
      new ServiceError({
        operation: "addresses",
        status: 503,
        message: "down",
      }),
    ),
    address: Effect.succeed("acme-slug"),
    routing: unused,
    applyRouting: () => unused,
    secrets: unused,
    setSourceSecret: () => unused,
    destinationSecret: () => unused,
    request: () => unused,
    send: () => unused,
    deliveries: () => unused,
    replay: () => unused,
  }),
);

it.effect("a first lookup that fails costs one fetch, not two", () =>
  Effect.gen(function* () {
    const target = yield* Target;
    const budget = yield* Budget.make(10);
    expect(Option.isNone(yield* target.base(budget))).toBe(true);
    expect(yield* budget.spent).toBe(1);
  }).pipe(
    Effect.provide(
      Target.layer.pipe(
        Layer.provide(
          Layer.mergeAll(
            failingOrigin,
            settingsLayer(),
            NoDestinationSecrets,
            Crypto,
          ),
        ),
      ),
    ),
  ),
);
