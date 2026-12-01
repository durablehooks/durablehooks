/**
 * Where Acme sends: the two lookups are each paid for as they start, so a
 * first that fails leaves the second's fetch to the rest of the run, and
 * says why in a sentence.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Effect, Layer } from "effect";
import * as Budget from "../src/application/Budget.ts";
import { Service, ServiceError } from "../src/application/Service.ts";
import { Target } from "../src/application/Target.ts";
import { settingsLayer } from "./support.ts";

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
    send: () => unused,
    deliveries: () => unused,
    replay: () => unused,
  }),
);

it.effect("a first lookup that fails costs one fetch, not two", () =>
  Effect.gen(function* () {
    const target = yield* Target;
    const budget = yield* Budget.make(10);
    const failed = yield* target.base(budget).pipe(Effect.flip);
    expect(failed.message).toBe(
      "Acme could not learn where to send from the service's API: down",
    );
    expect(yield* budget.spent).toBe(1);
  }).pipe(
    Effect.provide(
      Target.layer.pipe(
        Layer.provide(Layer.mergeAll(failingOrigin, settingsLayer())),
      ),
    ),
  ),
);
