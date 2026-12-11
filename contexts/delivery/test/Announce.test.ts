/**
 * `Announce` on ports given by hand, for the one case real storage will not
 * produce on demand: the pause that cannot be read. The rest of what it
 * does is tested through the use cases that end in it, in
 * `adapters/sqlite/test`.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { describe, expect } from "bun:test";
import { DateTime, Effect, Layer, Option, Ref } from "effect";
import * as Announce from "../src/application/Announce.ts";
import { DispatchQueue } from "../src/application/DispatchQueue.ts";
import { Listeners } from "../src/application/Listeners.ts";
import { PauseRepository } from "../src/application/PauseRepository.ts";
import { Wakeup } from "../src/application/Wakeup.ts";
import { Delivery } from "../src/domain/Delivery.ts";
import { DeliveryId } from "../src/domain/DeliveryId.ts";
import { RequestId } from "../src/domain/RequestId.ts";

const createdAt = DateTime.makeUnsafe("2026-01-15T10:30:00.000Z");

const owed = (via: "dispatch" | "listen") =>
  Delivery.create({
    id: DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    source: "stripe",
    target: {
      destination: "billing",
      url: "https://example.com/hooks",
      timeoutSeconds: 30,
      via,
    },
    at: createdAt,
  });

/** What an announce told whom, with a pause read that answers `pause`. */
const told = (
  delivery: Delivery,
  pause: PauseRepository["Service"]["pausedSince"],
) =>
  Effect.gen(function* () {
    const queued = yield* Ref.make(0);
    const nudges = yield* Ref.make(0);
    const wake = yield* Ref.make(Option.none<DateTime.Utc>());
    const announce = yield* Announce.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.succeed(
            DispatchQueue,
            DispatchQueue.of({
              enqueue: (messages) =>
                Ref.update(queued, (count) => count + messages.length),
            }),
          ),
          Layer.succeed(
            Listeners,
            Listeners.of({
              nudge: Ref.update(nudges, (count) => count + 1).pipe(
                Effect.as(true),
              ),
            }),
          ),
          Layer.succeed(
            Wakeup,
            Wakeup.of({
              noLaterThan: (time) => Ref.set(wake, Option.some(time)),
              cancel: Ref.set(wake, Option.none()),
            }),
          ),
          Layer.succeed(
            PauseRepository,
            PauseRepository.of({
              pausedSince: pause,
              pause: (at) => Effect.succeed(at),
              resume: Effect.void,
            }),
          ),
        ),
      ),
    );
    yield* announce([delivery]);
    return {
      queued: yield* Ref.get(queued),
      nudges: yield* Ref.get(nudges),
      wake: Option.map(yield* Ref.get(wake), DateTime.toEpochMillis),
    };
  });

const unread = Effect.fail(
  new PersistenceError({
    operation: "PauseRepository.pausedSince",
    cause: new Error("storage did not answer"),
  }),
);

describe("Announce", () => {
  it.effect("tells the queue and asks to be woken when it is due", () =>
    Effect.gen(function* () {
      const delivery = owed("dispatch");
      expect(yield* told(delivery, Effect.succeed(Option.none()))).toEqual({
        queued: 1,
        nudges: 0,
        wake: Option.map(
          Option.fromNullishOr(delivery.dueAt),
          DateTime.toEpochMillis,
        ),
      });
    }),
  );

  it.effect("paused, tells nobody and asks for no wake-up", () =>
    Effect.gen(function* () {
      expect(
        yield* told(owed("dispatch"), Effect.succeed(Option.some(createdAt))),
      ).toEqual({ queued: 0, nudges: 0, wake: Option.none() });
    }),
  );

  // The deliveries are left to the sweep, and the sweep runs only when the
  // environment is woken: with no wake-up asked for, a delivery stored in
  // an environment that is not paused would wait for some other call.
  it.effect(
    "with a pause it cannot read, tells no sender but still asks to be woken",
    () =>
      Effect.gen(function* () {
        const delivery = owed("dispatch");
        expect(yield* told(delivery, unread)).toEqual({
          queued: 0,
          nudges: 0,
          wake: Option.map(
            Option.fromNullishOr(delivery.dueAt),
            DateTime.toEpochMillis,
          ),
        });
        const machines = owed("listen");
        expect(yield* told(machines, unread)).toEqual({
          queued: 0,
          nudges: 0,
          wake: Option.map(
            Option.fromNullishOr(machines.dueAt),
            DateTime.toEpochMillis,
          ),
        });
      }),
  );
});
