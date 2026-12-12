/**
 * A paused environment, run for real against SQLite in memory: it accepts
 * nothing and sends nothing, still answers reads, and sends what it holds
 * once it is resumed. Nothing is sent by any path while it is paused: not
 * a retry whose wait is over, and not a replay, which is stored and waits.
 */
import type { ClaimId } from "@durablehooks/delivery/domain/ClaimId";
import { describe, expect } from "bun:test";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { DeliveryReads } from "@durablehooks/delivery/application/DeliveryReads";
import { EnvironmentPaused } from "@durablehooks/delivery/application/EnvironmentPaused";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Sweep } from "@durablehooks/delivery/application/Sweep";
import {
  type AttemptOutcome,
  Responded,
} from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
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
  testLayerWith,
} from "./support.ts";

const billing = {
  destination: "billing",
  url: "http://localhost:3000/webhooks",
  timeoutSeconds: 30,
  via: "dispatch",
} satisfies DeliveryTarget;
const audit = {
  destination: "audit",
  url: "https://audit.example.com/in",
  timeoutSeconds: 5,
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

const ok = new Responded({
  status: 200,
  contentType: null,
  bodyExcerpt: new Uint8Array(),
});
const serverError = new Responded({
  status: 503,
  contentType: null,
  bodyExcerpt: new Uint8Array(),
});

/** Reports an attempt at a delivery the dispatcher has claimed. */
const report = (
  deliveryId: DeliveryId,
  outcome: AttemptOutcome,
  claimId: ClaimId | undefined,
) =>
  Effect.gen(function* () {
    const deliveries = yield* Deliveries;
    return yield* deliveries
      .recordAttempt(
        {
          deliveryId,
          claimId,
          startedAt: yield* DateTime.now,
          durationMillis: 12,
          outcome,
        },
        "dispatch",
      )
      .pipe(Effect.map((report) => report.delivery));
  });

/** Claims a delivery as the dispatcher would, and reports an attempt. */
const attempt = (deliveryId: DeliveryId, outcome: AttemptOutcome) =>
  Effect.gen(function* () {
    const deliveries = yield* Deliveries;
    const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
    return yield* report(deliveryId, outcome, job.claimId);
  });

/** What the queue was given, and empties it. */
const queued = Effect.gen(function* () {
  const queue = yield* TestQueue;
  const messages = yield* Ref.get(queue.messages);
  yield* Ref.set(queue.messages, []);
  return messages.map((message) => message.deliveryId);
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
        const pauses = yield* Pauses;
        yield* TestClock.setTime(start);

        const before = yield* pauses.pausedSince;
        const first = yield* pauses.pause;
        yield* TestClock.adjust("1 hour");
        const second = yield* pauses.pause;

        expect(Option.isNone(before)).toBe(true);
        expect(DateTime.toEpochMillis(first)).toBe(start);
        expect(DateTime.toEpochMillis(second)).toBe(start);
        expect(
          Option.map(yield* pauses.pausedSince, DateTime.toEpochMillis),
        ).toEqual(Option.some(start));
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a webhook is refused and nothing of it is stored", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const pauses = yield* Pauses;
      const queue = yield* TestQueue;
      const db = yield* Database;
      yield* TestClock.setTime(start);
      yield* pauses.pause;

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
        const pauses = yield* Pauses;
        const sweep = yield* Sweep;
        const reads = yield* DeliveryReads;
        const queue = yield* TestQueue;
        yield* TestClock.setTime(start);
        const deliveryId = yield* receiveFor(billing);
        yield* Ref.set(queue.messages, []);
        expect(yield* wakeAt).not.toBeNull();

        yield* pauses.pause;
        const afterPause = yield* wakeAt;
        const claimed = yield* deliveries.claim(deliveryId);
        yield* TestClock.adjust(requeueAfter);
        const swept = yield* sweep.run;
        yield* sweep.schedule;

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
        expect((yield* reads.get(deliveryId)).delivery.status).toBe("pending");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine is given nothing and nudged by nobody, nothing of its is failed, and it is nudged on resume",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const pauses = yield* Pauses;
        const sweep = yield* Sweep;
        const listeners = yield* TestListeners;
        yield* TestClock.setTime(start);
        yield* Ref.set(listeners.listening, true);
        const deliveryId = yield* receiveFor(mine);
        const nudgedOnReceive = yield* Ref.get(listeners.nudges);

        yield* pauses.pause;
        const taken = yield* deliveries.take;
        yield* TestClock.adjust(maxWaitForMachine);
        yield* TestClock.adjust("1 minute");
        const swept = yield* sweep.run;

        const nudgedWhilePaused = yield* Ref.get(listeners.nudges);
        yield* pauses.resume;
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
        const pauses = yield* Pauses;
        const reads = yield* DeliveryReads;
        yield* TestClock.setTime(start);
        const deliveryId = yield* receiveFor(billing);
        const job = yield* deliveries.claim(deliveryId);
        yield* pauses.pause;

        const { delivery: settled } = yield* deliveries.recordAttempt(
          {
            deliveryId,
            claimId: Option.getOrThrow(job).claimId,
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
        expect((yield* reads.list({ limit: 10 })).items).toHaveLength(1);
      }).pipe(Effect.provide(TestLayer)),
  );
});

describe("Retries and replays while paused", () => {
  it.effect(
    "a retry whose wait ends while paused is not sent, and goes out on resume",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const pauses = yield* Pauses;
        const sweep = yield* Sweep;
        yield* TestClock.setTime(start);
        const deliveryId = yield* receiveFor(billing);
        const waiting = yield* attempt(deliveryId, serverError);
        yield* queued;
        expect(waiting.status).toBe("pending");

        yield* pauses.pause;
        yield* TestClock.setTime(DateTime.toEpochMillis(waiting.readyAt));
        yield* TestClock.adjust("1 hour");
        const swept = yield* sweep.run;
        const claimed = yield* deliveries.claim(deliveryId);

        expect(swept.requeued).toEqual([]);
        expect(Option.isNone(claimed)).toBe(true);
        expect(yield* queued).toEqual([]);
        expect(yield* wakeAt).toBeNull();

        yield* pauses.resume;
        const now = DateTime.formatIso(yield* DateTime.now);
        expect(yield* wakeAt).toBe(now);
        expect((yield* sweep.run).requeued).toEqual([deliveryId]);
        expect(yield* queued).toEqual([deliveryId]);
        expect(Option.isSome(yield* deliveries.claim(deliveryId))).toBe(true);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "an attempt that fails while paused is scheduled for a retry, but asks for no wake-up until resume",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const pauses = yield* Pauses;
        yield* TestClock.setTime(start);
        const deliveryId = yield* receiveFor(billing);
        const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
        yield* pauses.pause;

        const waiting = yield* report(deliveryId, serverError, job.claimId);

        expect(waiting.status).toBe("pending");
        expect(waiting.attemptCount).toBe(1);
        expect(yield* wakeAt).toBeNull();

        yield* pauses.resume;
        expect(yield* wakeAt).toBe(DateTime.formatIso(waiting.readyAt));
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a delivery replayed while paused is stored but sent to nobody, and goes out at once on resume",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const pauses = yield* Pauses;
        const sweep = yield* Sweep;
        const replays = yield* Replays;
        const listeners = yield* TestListeners;
        yield* TestClock.setTime(start);
        const deliveryId = yield* receiveFor(billing);
        yield* attempt(deliveryId, ok);
        yield* queued;
        yield* pauses.pause;
        const nudges = yield* Ref.get(listeners.nudges);

        const replayed = yield* replays.replay(deliveryId);
        const claimed = yield* deliveries.claim(deliveryId);
        const swept = yield* sweep.run;

        expect(replayed.status).toBe("pending");
        expect(Option.isNone(claimed)).toBe(true);
        expect(swept.requeued).toEqual([]);
        expect(yield* queued).toEqual([]);
        expect(yield* Ref.get(listeners.nudges)).toBe(nudges);
        expect(yield* wakeAt).toBeNull();

        // Resumed a moment later: it is due at once, not a check later.
        yield* TestClock.adjust("1 second");
        yield* pauses.resume;
        expect(yield* wakeAt).toBe(DateTime.formatIso(yield* DateTime.now));
        expect((yield* sweep.run).requeued).toEqual([deliveryId]);
        expect(yield* queued).toEqual([deliveryId]);
        expect(Option.isSome(yield* deliveries.claim(deliveryId))).toBe(true);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "failed deliveries and a request replayed while paused wait too, a new destination's among them",
    () =>
      Effect.gen(function* () {
        const pauses = yield* Pauses;
        const sweep = yield* Sweep;
        const replays = yield* Replays;
        const requests = yield* Requests;
        yield* TestClock.setTime(start);
        const received = yield* requests.receive(
          receiveInput({ targets: [billing] }),
        );
        const [billed] = received.deliveries;
        if (billed === undefined) {
          return yield* Effect.die(new Error("no delivery was created"));
        }
        // No retries: the one failed attempt fails it.
        yield* attempt(billed, serverError);
        yield* queued;
        yield* pauses.pause;

        const matching = yield* replays.replayMatching({ status: "failed" });
        const replayed = yield* replays.replayRequest({
          id: received.request.id,
          targets: [billing, audit],
        });

        expect(matching.replayed).toEqual([billed]);
        expect(replayed.map((delivery) => delivery.destination)).toEqual([
          "billing",
          "audit",
        ]);
        expect(replayed.map((delivery) => delivery.status)).toEqual([
          "pending",
          "pending",
        ]);
        expect(yield* queued).toEqual([]);
        expect(yield* wakeAt).toBeNull();

        yield* pauses.resume;
        const swept = yield* sweep.run;
        expect([...swept.requeued].sort()).toEqual(
          replayed.map((delivery) => delivery.id).sort(),
        );
        expect((yield* queued).length).toBe(2);
      }).pipe(Effect.provide(testLayerWith([]))),
  );

  it.effect(
    "a machine's delivery replayed while paused is not offered, and the machine is nudged on resume",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const pauses = yield* Pauses;
        const replays = yield* Replays;
        const listeners = yield* TestListeners;
        yield* TestClock.setTime(start);
        yield* Ref.set(listeners.listening, true);
        const deliveryId = yield* receiveFor(mine);
        const job = yield* deliveries.take;
        yield* deliveries.recordAttempt(
          {
            deliveryId,
            claimId: Option.getOrThrow(job).claimId,
            startedAt: yield* DateTime.now,
            durationMillis: 12,
            outcome: ok,
          },
          "listen",
        );
        yield* pauses.pause;
        const nudges = yield* Ref.get(listeners.nudges);

        yield* replays.replay(deliveryId);
        const taken = yield* deliveries.take;

        expect(Option.isNone(taken)).toBe(true);
        expect(yield* Ref.get(listeners.nudges)).toBe(nudges);

        yield* pauses.resume;
        expect(yield* Ref.get(listeners.nudges)).toBe(nudges + 1);
        expect(
          Option.map(yield* deliveries.take, (job) => job.deliveryId),
        ).toEqual(Option.some(deliveryId));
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
        const pauses = yield* Pauses;
        const sweep = yield* Sweep;
        const queue = yield* TestQueue;
        yield* TestClock.setTime(start);
        const deliveryId = yield* receiveFor(billing);
        yield* Ref.set(queue.messages, []);
        yield* pauses.pause;
        yield* TestClock.adjust("1 hour");

        yield* pauses.resume;
        const wake = yield* wakeAt;
        const swept = yield* sweep.run;
        const accepted = yield* requests.receive(receiveInput());

        expect(Option.isNone(yield* pauses.pausedSince)).toBe(true);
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
      const pauses = yield* Pauses;

      yield* pauses.resume;
      yield* pauses.resume;

      expect(Option.isNone(yield* pauses.pausedSince)).toBe(true);
      expect(yield* wakeAt).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );
});
