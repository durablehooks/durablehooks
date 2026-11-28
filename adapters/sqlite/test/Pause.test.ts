/**
 * A paused environment, run for real against SQLite in memory: it accepts
 * nothing and sends nothing, still answers reads, and sends what it holds
 * once it is resumed.
 */
import { describe, expect } from "bun:test";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import {
  EnvironmentPaused,
  Requests,
} from "@durablehooks/delivery/application/Requests";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import {
  type DeliveryTarget,
  maxWaitForMachine,
  requeueAfter,
} from "@durablehooks/delivery/domain/Delivery";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Option, Ref } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { requests as requestsTable } from "../src/schema.ts";
import {
  environmentId,
  receiveInput,
  TestLayer,
  TestListeners,
  TestQueue,
  TestWakeup,
} from "./support.ts";

const billing = {
  destination: "billing",
  url: "http://localhost:3000/webhooks",
  timeoutSeconds: 30,
  via: "dispatch",
} satisfies DeliveryTarget;
/** A destination on the machine running `dh listen`. */
const mine = {
  destination: "mine",
  url: "http://localhost:3000/mine",
  timeoutSeconds: 30,
  via: "listen",
} satisfies DeliveryTarget;

const start = Date.UTC(2026, 10, 28, 12, 0, 0);

/** Receives one request for the targets and returns its first delivery. */
const receiveFor = (...targets: ReadonlyArray<DeliveryTarget>) =>
  Effect.gen(function* () {
    const requests = yield* Requests;
    const received = yield* requests.receive(receiveInput({ targets }));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) {
      return yield* Effect.die(new Error("no delivery was created"));
    }
    return deliveryId;
  });

/** The time the environment last asked to be woken at, as ISO text. */
const wakeAt = Effect.gen(function* () {
  const wakeup = yield* TestWakeup;
  return Option.getOrNull(
    Option.map(yield* Ref.get(wakeup.at), DateTime.formatIso),
  );
});

describe("Pausing an environment", () => {
  it.effect(
    "it is paused from the first time asked, however often it is asked",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);

        const before = yield* deliveries.pausedSince;
        const first = yield* deliveries.pause;
        yield* TestClock.adjust("1 hour");
        const second = yield* deliveries.pause;

        expect(Option.isNone(before)).toBe(true);
        expect(DateTime.toEpochMillis(first)).toBe(start);
        expect(DateTime.toEpochMillis(second)).toBe(start);
        expect(
          Option.map(yield* deliveries.pausedSince, DateTime.toEpochMillis),
        ).toEqual(Option.some(start));
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a webhook is refused and nothing of it is stored", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const deliveries = yield* Deliveries;
      const queue = yield* TestQueue;
      const db = yield* Database;
      yield* TestClock.setTime(start);
      yield* deliveries.pause;

      const refused = yield* requests
        .receive(receiveInput({ targets: [billing] }))
        .pipe(Effect.flip);

      expect(refused).toBeInstanceOf(EnvironmentPaused);
      expect(yield* db.select().from(requestsTable)).toEqual([]);
      expect(yield* Ref.get(queue.messages)).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a pending delivery cannot be claimed, and the sweep does nothing and keeps no wake-up",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;
        yield* TestClock.setTime(start);
        const deliveryId = yield* receiveFor(billing);
        yield* Ref.set(queue.messages, []);
        expect(yield* wakeAt).not.toBeNull();

        yield* deliveries.pause;
        const afterPause = yield* wakeAt;
        const claimed = yield* deliveries.claim(deliveryId);
        yield* TestClock.adjust(requeueAfter);
        const swept = yield* deliveries.sweep;
        yield* deliveries.scheduleSweep;

        expect(afterPause).toBeNull();
        expect(Option.isNone(claimed)).toBe(true);
        expect(swept).toMatchObject({
          requeued: [],
          waiting: [],
          offered: [],
          givenUp: [],
          nextWakeAt: null,
        });
        expect(yield* Ref.get(queue.messages)).toEqual([]);
        expect(yield* wakeAt).toBeNull();
        expect((yield* deliveries.get(deliveryId)).delivery.status).toBe(
          "pending",
        );
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine is given nothing and nudged by nobody, nothing of its is failed, and it is nudged on resume",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const listeners = yield* TestListeners;
        yield* TestClock.setTime(start);
        yield* Ref.set(listeners.listening, true);
        const deliveryId = yield* receiveFor(mine);
        const nudgedOnReceive = yield* Ref.get(listeners.nudges);

        yield* deliveries.pause;
        const taken = yield* deliveries.take;
        yield* TestClock.adjust(maxWaitForMachine);
        yield* TestClock.adjust("1 minute");
        const swept = yield* deliveries.sweep;

        const nudgedWhilePaused = yield* Ref.get(listeners.nudges);
        yield* deliveries.resume;
        const takenAfter = yield* deliveries.take;

        expect(Option.isNone(taken)).toBe(true);
        expect(swept.givenUp).toEqual([]);
        expect(swept.offered).toEqual([]);
        expect(nudgedWhilePaused).toBe(nudgedOnReceive);
        expect(yield* Ref.get(listeners.nudges)).toBe(nudgedOnReceive + 1);
        expect(Option.map(takenAfter, (job) => job.deliveryId)).toEqual(
          Option.some(deliveryId),
        );
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "what it holds can still be read, and an attempt under way is recorded",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const deliveryId = yield* receiveFor(billing);
        const job = yield* deliveries.claim(deliveryId);
        yield* deliveries.pause;

        const settled = yield* deliveries.recordAttempt(
          {
            deliveryId,
            startedAt: yield* DateTime.now,
            durationMillis: 12,
            outcome: new Responded({
              status: 200,
              contentType: null,
              bodyExcerpt: new Uint8Array(),
            }),
          },
          "dispatch",
        );

        expect(Option.isSome(job)).toBe(true);
        expect(settled.status).toBe("delivered");
        expect((yield* requests.list({ limit: 10 })).items).toHaveLength(1);
        expect((yield* deliveries.list({ limit: 10 })).items).toHaveLength(1);
      }).pipe(Effect.provide(TestLayer)),
  );
});

describe("Resuming an environment", () => {
  it.effect(
    "it accepts webhooks again, and wakes at once for what fell due while paused",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;
        yield* TestClock.setTime(start);
        const deliveryId = yield* receiveFor(billing);
        yield* Ref.set(queue.messages, []);
        yield* deliveries.pause;
        yield* TestClock.adjust("1 hour");

        yield* deliveries.resume;
        const wake = yield* wakeAt;
        const swept = yield* deliveries.sweep;
        const accepted = yield* requests.receive(receiveInput());

        expect(Option.isNone(yield* deliveries.pausedSince)).toBe(true);
        expect(wake).toBe(new Date(start + 3_600_000).toISOString());
        expect(swept.requeued).toEqual([deliveryId]);
        expect(yield* Ref.get(queue.messages)).toEqual([
          { environmentId, deliveryId },
        ]);
        expect(Option.isSome(yield* deliveries.claim(deliveryId))).toBe(true);
        expect(accepted.request.id).toBeDefined();
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("resuming one that is not paused is harmless", () =>
    Effect.gen(function* () {
      const deliveries = yield* Deliveries;

      yield* deliveries.resume;
      yield* deliveries.resume;

      expect(Option.isNone(yield* deliveries.pausedSince)).toBe(true);
      expect(yield* wakeAt).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );
});
