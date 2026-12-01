/**
 * Where Acme sends: the two lookups are each paid for as they start, so a
 * first that fails leaves the second's fetch to the rest of the run, and
 * says why in a sentence.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Deferred, Effect, Fiber, Layer, Redacted, Ref } from "effect";
import { TestClock } from "effect/testing";
import * as Budget from "../src/application/Budget.ts";
import { DestinationSecrets } from "../src/application/DestinationSecrets.ts";
import { Service, ServiceError } from "../src/application/Service.ts";
import { Target } from "../src/application/Target.ts";
import { RoutingDocument } from "../src/domain/Routing.ts";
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
    const failed = yield* target.base(budget).pipe(Effect.flip);
    expect(failed.message).toBe(
      "Acme could not learn where to send from the service's API: down",
    );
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

it.effect(
  "a run whose routing fell back to unsigned while it readied secrets is not ready",
  () =>
    Effect.gen(function* () {
      const listing = yield* Deferred.make<void>();
      const listed = yield* Deferred.make<void>();
      const applied = yield* Ref.make(0);
      const service = Layer.succeed(
        Service,
        Service.of({
          ingestOrigin: unused,
          address: unused,
          // Never what Acme wants, so each read applies it again.
          routing: Effect.succeed(
            new RoutingDocument({ destinations: {}, connections: [] }),
          ),
          applyRouting: (routing) =>
            Ref.getAndUpdate(applied, (count) => count + 1).pipe(
              Effect.flatMap((count) =>
                count === 1
                  ? Effect.fail(
                      new ServiceError({
                        operation: "applyRouting",
                        status: 400,
                        message: "sources refused",
                      }),
                    )
                  : Effect.succeed(routing),
              ),
            ),
          secrets: Deferred.succeed(listed, undefined).pipe(
            Effect.andThen(Deferred.await(listing)),
            Effect.as([]),
          ),
          setSourceSecret: () => Effect.void,
          destinationSecret: () => Effect.succeed(Redacted.make("whsec_x")),
          request: () => unused,
          send: () => unused,
          deliveries: () => unused,
          replay: () => unused,
        }),
      );
      const readiness = yield* Effect.gen(function* () {
        const target = yield* Target;
        expect(yield* target.routing(yield* Budget.make(10))).toBe("applied");
        const fiber = yield* Effect.forkChild(
          target.verifying(yield* Budget.make(10)),
        );
        yield* Deferred.await(listed);
        // Another run, past the routing kept: refused with sources, so
        // applied without them.
        yield* TestClock.adjust("11 minutes");
        expect(yield* target.routing(yield* Budget.make(10))).toBe("applied");
        yield* Deferred.succeed(listing, undefined);
        return yield* Fiber.join(fiber);
      }).pipe(
        Effect.provide(
          Target.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                service,
                settingsLayer(),
                DestinationSecrets.layer.pipe(Layer.provide(service)),
                Crypto,
              ),
            ),
          ),
        ),
      );
      expect(readiness._tag).toBe("Unavailable");
    }),
);
