/**
 * Deliveries, run for real against SQLite in memory: created with their
 * request, claimed by a dispatcher, retried after a failed attempt, settled.
 */
import { describe, expect } from "bun:test";
import {
  Deliveries,
  DeliveryNotFound,
  type DispatchJob,
} from "@durablehooks/delivery/application/Deliveries";
import { ActivityOverview } from "@durablehooks/delivery/application/Activity";
import { Requests } from "@durablehooks/delivery/application/Requests";
import {
  type AttemptOutcome,
  Responded,
  TimedOut,
  Unreachable,
} from "@durablehooks/delivery/domain/Attempt";
import {
  claimLease,
  type DeliveryTarget,
  type DeliveryVia,
  machineDidNotTake,
  maxRequeueDelay,
  maxWaitForMachine,
  noMachineListening,
  requeueAfter,
} from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { it } from "@durablehooks/testing/it";
import { asc } from "drizzle-orm";
import { DateTime, Duration, Effect, Option, Random, Ref } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { changeLog } from "../src/schema.ts";
import {
  environmentId,
  receiveInput,
  TestLayer,
  TestListeners,
  TestDestinations,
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

const ok = new Responded({
  status: 200,
  contentType: "text/plain",
  bodyExcerpt: new TextEncoder().encode("ok"),
});

/** Receives one request for the targets and returns its first delivery. */
const receiveFor = (...targets: ReadonlyArray<DeliveryTarget>) =>
  Effect.gen(function* () {
    const requests = yield* Requests;
    const received = yield* requests.receive(receiveInput({ targets }));
    const [deliveryId] = received.deliveries;
    if (deliveryId === undefined) {
      return yield* Effect.die(new Error("no delivery was created"));
    }
    return { received, deliveryId };
  });

/**
 * Reports an attempt as its sender would. A sender reports only what it
 * claimed, so this claims the delivery first: a dispatcher with `claim`, a
 * machine with `take`, which gives the oldest it may have. Either does
 * nothing if the delivery is held, done, or the other's.
 */
const attempt = (
  deliveryId: DeliveryId,
  outcome: AttemptOutcome,
  by: DeliveryVia = "dispatch",
) =>
  Effect.gen(function* () {
    const deliveries = yield* Deliveries;
    if (by === "dispatch") {
      yield* deliveries.claim(deliveryId);
    } else {
      yield* deliveries.take;
    }
    return yield* report(deliveryId, outcome, by);
  });

/** Reports an attempt with no claim before it, as a late copy would be. */
const report = (
  deliveryId: DeliveryId,
  outcome: AttemptOutcome,
  by: DeliveryVia = "dispatch",
) =>
  Effect.gen(function* () {
    const deliveries = yield* Deliveries;
    return yield* deliveries.recordAttempt(
      {
        deliveryId,
        startedAt: yield* DateTime.now,
        durationMillis: 42,
        outcome,
      },
      by,
    );
  });

/** The time the environment last asked to be woken at, as ISO text. */
const wakeAt = Effect.gen(function* () {
  const wakeup = yield* TestWakeup;
  return Option.getOrNull(
    Option.map(yield* Ref.get(wakeup.at), DateTime.formatIso),
  );
});

const start = Date.UTC(2026, 10, 26, 12, 0, 0);
const after = (duration: Duration.Input) =>
  new Date(
    start + Duration.toMillis(Duration.fromInputUnsafe(duration)),
  ).toISOString();

describe("Deliveries on SQLite", () => {
  it.effect(
    "a request gets one pending delivery per target, and each is queued",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;

        const { received } = yield* receiveFor(billing, audit);
        const page = yield* deliveries.list({ limit: 10 });

        expect(received.deliveries).toHaveLength(2);
        expect(
          page.items.map((d) => [d.destination, d.url, d.status, d.requestId]),
        ).toEqual([
          [audit.destination, audit.url, "pending", received.request.id],
          [billing.destination, billing.url, "pending", received.request.id],
        ]);
        expect(yield* Ref.get(queue.messages)).toEqual(
          received.deliveries.map((deliveryId) => ({
            environmentId,
            deliveryId,
          })),
        );
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a request with no target is stored and nothing is queued", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const deliveries = yield* Deliveries;
      const queue = yield* TestQueue;

      const received = yield* requests.receive(receiveInput());

      expect(received.deliveries).toEqual([]);
      expect((yield* deliveries.list({ limit: 10 })).items).toEqual([]);
      expect(yield* Ref.get(queue.messages)).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "when the queue is down the webhook is still stored, and its delivery stays pending",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;
        yield* Ref.set(queue.broken, true);

        const { deliveryId } = yield* receiveFor(billing);
        const detail = yield* deliveries.get(deliveryId);

        expect(detail.delivery.status).toBe("pending");
        expect(yield* Ref.get(queue.messages)).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "claiming a pending delivery gives the request to send, byte for byte",
    () =>
      Effect.gen(function* () {
        const requests = yield* Requests;
        const deliveries = yield* Deliveries;
        const body = new Uint8Array([0, 255, 254, 16, 128]);

        const received = yield* requests.receive(
          receiveInput({
            method: "PUT",
            headers: {
              "content-type": "application/octet-stream",
              "content-length": "5",
              host: "ingest.example.com",
              "cf-connecting-ip": "203.0.113.7",
              "stripe-signature": "t=1,v1=abc",
            },
            body,
            targets: [billing],
          }),
        );
        const [deliveryId] = received.deliveries;
        const job = Option.getOrThrow(
          yield* deliveries.claim(deliveryId ?? DeliveryId.make("")),
        );

        expect(job.url).toBe(billing.url);
        expect(job.method).toBe("PUT");
        expect(job.body).toEqual(body);
        expect(job.headers).toEqual({
          "content-type": "application/octet-stream",
          "stripe-signature": "t=1,v1=abc",
          "x-durablehooks-request-id": received.request.id,
          "x-durablehooks-delivery-id": job.deliveryId,
          "x-durablehooks-attempt": "1",
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a delivery keeps the timeout it was created with, and its job carries it",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;

        const { deliveryId } = yield* receiveFor(audit);
        const stored = yield* deliveries.get(deliveryId);
        const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));

        expect(stored.delivery.timeoutSeconds).toBe(5);
        expect(job.timeoutSeconds).toBe(5);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a 2xx response settles the delivery as delivered", () =>
    Effect.gen(function* () {
      const deliveries = yield* Deliveries;
      const { deliveryId } = yield* receiveFor(billing);
      yield* TestClock.setTime(Date.UTC(2026, 10, 26, 12, 0, 0));

      const settled = yield* attempt(deliveryId, ok);
      const detail = yield* deliveries.get(deliveryId);

      expect(settled.status).toBe("delivered");
      expect(detail.delivery.responseStatus).toBe(200);
      expect(
        detail.delivery.completedAt &&
          DateTime.formatIso(detail.delivery.completedAt),
      ).toBe("2026-11-26T12:00:00.000Z");
      expect(detail.attempts).toHaveLength(1);
      expect(detail.attempts[0]?.number).toBe(1);
      expect(detail.attempts[0]?.durationMillis).toBe(42);
      expect(detail.attempts[0]?.outcome).toEqual(ok);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "anything else leaves it pending for a retry, and says why; with no retry left it fails",
    () =>
      Effect.gen(function* () {
        const outcomes: ReadonlyArray<AttemptOutcome> = [
          new Responded({
            status: 500,
            contentType: null,
            bodyExcerpt: new Uint8Array(),
          }),
          new Unreachable({ reason: "connection refused" }),
          new TimedOut({ afterMillis: 30_000 }),
        ];

        for (const [layer, status] of [
          [TestLayer, "pending"],
          [testLayerWith([]), "failed"],
        ] as const) {
          for (const outcome of outcomes) {
            yield* Effect.gen(function* () {
              const deliveries = yield* Deliveries;
              const { deliveryId } = yield* receiveFor(billing);
              const settled = yield* attempt(deliveryId, outcome);
              const detail = yield* deliveries.get(deliveryId);

              expect(settled.status).toBe(status);
              expect(detail.attempts[0]?.outcome).toEqual(outcome);
              expect(settled.responseStatus).toBe(
                outcome._tag === "Responded" ? 500 : null,
              );
            }).pipe(Effect.provide(layer));
          }
        }
      }),
  );

  it.effect(
    "a settled delivery cannot be claimed, and a second report changes nothing",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const { deliveryId } = yield* receiveFor(billing);
        yield* attempt(deliveryId, ok);

        const claimedAgain = yield* deliveries.claim(deliveryId);
        const reportedAgain = yield* attempt(
          deliveryId,
          new Unreachable({ reason: "late duplicate" }),
        );
        const detail = yield* deliveries.get(deliveryId);

        expect(Option.isNone(claimedAgain)).toBe(true);
        expect(reportedAgain.status).toBe("delivered");
        expect(detail.attempts).toHaveLength(1);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("an unknown delivery cannot be claimed, read or reported on", () =>
    Effect.gen(function* () {
      const deliveries = yield* Deliveries;
      const unknown = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

      expect(Option.isNone(yield* deliveries.claim(unknown))).toBe(true);
      expect(yield* deliveries.get(unknown).pipe(Effect.flip)).toBeInstanceOf(
        DeliveryNotFound,
      );
      expect(yield* attempt(unknown, ok).pipe(Effect.flip)).toBeInstanceOf(
        DeliveryNotFound,
      );
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("the change log records the delivery's whole life, in order", () =>
    Effect.gen(function* () {
      const db = yield* Database;
      const { received, deliveryId } = yield* receiveFor(billing);
      yield* attempt(deliveryId, ok);

      const log = yield* db
        .select()
        .from(changeLog)
        .orderBy(asc(changeLog.seq));

      expect(log.map((row) => [row.kind, row.subjectId])).toEqual([
        ["RequestReceived", received.request.id],
        ["DeliveryCreated", deliveryId],
        ["AttemptRecorded", deliveryId],
      ]);
      expect(log[2]?.payload).toMatchObject({
        succeeded: true,
        responseStatus: 200,
        deliveryStatus: "delivered",
        nextAttemptAt: null,
      });
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("The sweep for deliveries left pending", () => {
  it.effect(
    "a delivery whose message was never queued is queued when it falls due",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;
        yield* TestClock.setTime(start);
        yield* Ref.set(queue.broken, true);
        const { deliveryId } = yield* receiveFor(billing);
        yield* Ref.set(queue.broken, false);

        expect(yield* wakeAt).toBe(after(requeueAfter));
        const early = yield* deliveries.sweep;
        yield* TestClock.adjust(requeueAfter);
        const swept = yield* deliveries.sweep;

        expect(early.requeued).toEqual([]);
        expect(swept.requeued).toEqual([deliveryId]);
        expect(yield* Ref.get(queue.messages)).toEqual([
          { environmentId, deliveryId },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a queued delivery is sent like any other, and then left alone",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(billing);
        yield* TestClock.adjust(requeueAfter);
        yield* deliveries.sweep;

        const job = yield* deliveries.claim(deliveryId);
        yield* attempt(deliveryId, ok);
        yield* Ref.set(queue.messages, []);
        yield* TestClock.adjust("1 hour");
        const swept = yield* deliveries.sweep;

        expect(Option.isSome(job)).toBe(true);
        expect(swept.requeued).toEqual([]);
        expect(swept.nextWakeAt).toBeNull();
        expect(yield* Ref.get(queue.messages)).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "while one dispatcher has a delivery, no other can claim it and it is not queued",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(billing);
        yield* Ref.set(queue.messages, []);

        const first = yield* deliveries.claim(deliveryId);
        const second = yield* deliveries.claim(deliveryId);
        yield* TestClock.adjust(requeueAfter);
        const during = yield* deliveries.sweep;

        expect(Option.isSome(first)).toBe(true);
        expect(Option.isNone(second)).toBe(true);
        expect(during.requeued).toEqual([]);
        expect(yield* Ref.get(queue.messages)).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a dispatcher that never reports loses the delivery when its lease runs out",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(billing);
        yield* deliveries.claim(deliveryId);

        yield* TestClock.adjust(claimLease);
        const swept = yield* deliveries.sweep;
        const again = yield* deliveries.claim(deliveryId);

        expect(swept.requeued).toEqual([deliveryId]);
        expect(Option.isSome(again)).toBe(true);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "the wait between two times on the queue doubles, up to a limit",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        yield* receiveFor(billing);

        const waits: Array<number> = [];
        for (let sweeps = 0; sweeps < 8; sweeps++) {
          const before = yield* DateTime.now;
          const wake = Option.getOrThrow(
            yield* Ref.get((yield* TestWakeup).at),
          );
          yield* TestClock.setTime(DateTime.toEpochMillis(wake));
          yield* Ref.set((yield* TestWakeup).at, Option.none());
          const swept = yield* deliveries.sweep;
          expect(swept.requeued).toHaveLength(1);
          waits.push(
            Duration.toSeconds(DateTime.distance(before, yield* DateTime.now)),
          );
        }

        expect(waits).toEqual([30, 30, 60, 120, 240, 480, 900, 900]);
        expect(Duration.toSeconds(maxRequeueDelay)).toBe(900);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "when the queue is down the sweep changes nothing and asks to be woken again",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;
        const wakeup = yield* TestWakeup;
        yield* TestClock.setTime(start);
        yield* Ref.set(queue.broken, true);
        const { deliveryId } = yield* receiveFor(billing);
        yield* TestClock.adjust(requeueAfter);
        yield* Ref.set(wakeup.at, Option.none());

        const down = yield* deliveries.sweep;
        const stillDueAt = (yield* deliveries.get(deliveryId)).delivery.dueAt;
        yield* Ref.set(queue.broken, false);
        yield* TestClock.adjust(requeueAfter);
        const up = yield* deliveries.sweep;

        expect(down.requeued).toEqual([]);
        expect(yield* wakeAt).toBe(after(Duration.times(requeueAfter, 2)));
        expect(stillDueAt && DateTime.formatIso(stillDueAt)).toBe(
          after(requeueAfter),
        );
        expect(up.requeued).toEqual([deliveryId]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a later webhook never pushes an earlier wake-up back, and starting sets it again",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const wakeup = yield* TestWakeup;
        yield* TestClock.setTime(start);
        yield* receiveFor(billing);
        yield* TestClock.adjust("20 seconds");
        yield* receiveFor(billing);

        expect(yield* wakeAt).toBe(after(requeueAfter));

        // As when an instance starts with its wake-up lost.
        yield* Ref.set(wakeup.at, Option.none());
        yield* deliveries.scheduleSweep;

        expect(yield* wakeAt).toBe(after(requeueAfter));
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a sweep takes a bounded batch and comes straight back for the rest",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const requests = yield* Requests;
        yield* TestClock.setTime(start);
        const targets = Array.from({ length: 130 }, (_, index) => ({
          destination: `d${index}`,
          url: billing.url,
          timeoutSeconds: 30,
          via: "dispatch" as const,
        }));
        yield* requests.receive(receiveInput({ targets }));
        yield* TestClock.adjust(requeueAfter);

        const first = yield* deliveries.sweep;
        const second = yield* deliveries.sweep;

        expect(first.requeued).toHaveLength(100);
        expect(first.nextWakeAt && DateTime.formatIso(first.nextWakeAt)).toBe(
          after(requeueAfter),
        );
        expect(second.requeued).toHaveLength(30);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("each time on the queue is in the change log", () =>
    Effect.gen(function* () {
      const db = yield* Database;
      const deliveries = yield* Deliveries;
      yield* TestClock.setTime(start);
      const { deliveryId } = yield* receiveFor(billing);
      yield* TestClock.adjust(requeueAfter);
      yield* deliveries.sweep;

      const log = yield* db
        .select()
        .from(changeLog)
        .orderBy(asc(changeLog.seq));

      expect(log.map((row) => [row.kind, row.subjectId]).at(-1)).toEqual([
        "DeliveryRequeued",
        deliveryId,
      ]);
      expect(log.at(-1)?.payload).toMatchObject({
        nextDueAt: after(Duration.times(requeueAfter, 2)),
      });
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("Deliveries a machine sends", () => {
  it.effect(
    "are stored pending and never queued, beside the dispatcher's in the same request",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;
        yield* TestClock.setTime(start);

        const { received } = yield* receiveFor(mine, billing);
        const mineId = received.deliveries[0]!;
        const billingId = received.deliveries[1]!;
        const forMachine = yield* deliveries.get(mineId);
        const forDispatcher = yield* deliveries.get(billingId);

        expect(forMachine.delivery.via).toBe("listen");
        expect(forMachine.delivery.status).toBe("pending");
        expect(forDispatcher.delivery.via).toBe("dispatch");
        expect(yield* Ref.get(queue.messages)).toEqual([
          { environmentId, deliveryId: billingId },
        ]);
        // The sweep must still come by, for the machine's delivery.
        expect(yield* wakeAt).toBe(after(requeueAfter));
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("cannot be claimed by the dispatcher", () =>
    Effect.gen(function* () {
      const deliveries = yield* Deliveries;
      const { deliveryId } = yield* receiveFor(mine);

      const claimed = yield* deliveries.claim(deliveryId);
      const stored = yield* deliveries.get(deliveryId);

      expect(Option.isNone(claimed)).toBe(true);
      expect(stored.delivery.claimedUntil).toBeNull();
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "when due with no machine, wait until the hour is up, and the change log says so",
    () =>
      Effect.gen(function* () {
        const db = yield* Database;
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(mine);

        yield* TestClock.adjust(requeueAfter);
        const swept = yield* deliveries.sweep;
        const stored = yield* deliveries.get(deliveryId);
        const log = yield* db
          .select()
          .from(changeLog)
          .orderBy(asc(changeLog.seq));

        expect(swept.requeued).toEqual([]);
        expect(swept.waiting).toEqual([deliveryId]);
        expect(swept.givenUp).toEqual([]);
        expect(yield* Ref.get(queue.messages)).toEqual([]);
        expect(stored.delivery.status).toBe("pending");
        expect(
          stored.delivery.dueAt && DateTime.formatIso(stored.delivery.dueAt),
        ).toBe(after(maxWaitForMachine));
        expect(swept.nextWakeAt && DateTime.formatIso(swept.nextWakeAt)).toBe(
          after(maxWaitForMachine),
        );
        expect(log.map((row) => [row.kind, row.subjectId]).at(-1)).toEqual([
          "DeliveryWaitingForMachine",
          deliveryId,
        ]);
        expect(log.at(-1)?.payload).toMatchObject({
          until: after(maxWaitForMachine),
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "fail as unreachable once they have waited an hour, with one attempt",
    () =>
      Effect.gen(function* () {
        const db = yield* Database;
        const deliveries = yield* Deliveries;
        const activity = yield* ActivityOverview;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(mine);
        yield* TestClock.adjust(requeueAfter);
        yield* deliveries.sweep;

        yield* TestClock.setTime(start + Duration.toMillis(maxWaitForMachine));
        const swept = yield* deliveries.sweep;
        const detail = yield* deliveries.get(deliveryId);
        const log = yield* db
          .select()
          .from(changeLog)
          .orderBy(asc(changeLog.seq));
        const day = yield* activity.over("24h");

        expect(swept.givenUp).toEqual([deliveryId]);
        expect(swept.nextWakeAt).toBeNull();
        expect(detail.delivery.status).toBe("failed");
        expect(detail.delivery.attemptCount).toBe(1);
        expect(detail.delivery.lastOutcome).toBe("Unreachable");
        expect(detail.delivery.dueAt).toBeNull();
        expect(detail.attempts).toHaveLength(1);
        expect(detail.attempts[0]?.number).toBe(1);
        expect(detail.attempts[0]?.durationMillis).toBe(0);
        expect(DateTime.formatIso(detail.attempts[0]!.startedAt)).toBe(
          after(maxWaitForMachine),
        );
        expect(detail.attempts[0]?.outcome).toEqual(
          new Unreachable({ reason: noMachineListening }),
        );
        expect(log.at(-1)?.kind).toBe("AttemptRecorded");
        expect(log.at(-1)?.payload).toMatchObject({
          succeeded: false,
          deliveryStatus: "failed",
        });
        expect(day.failed).toBe(1);
        expect(day.pending).toBe(0);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "leave the dispatcher's deliveries to the queue, whether it is up or down",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;
        yield* TestClock.setTime(start);
        const { received } = yield* receiveFor(mine, billing);
        const mineId = received.deliveries[0]!;
        const billingId = received.deliveries[1]!;
        yield* Ref.set(queue.messages, []);
        yield* Ref.set(queue.broken, true);
        yield* TestClock.adjust(requeueAfter);

        const down = yield* deliveries.sweep;
        const billingWhileDown = yield* deliveries.get(billingId);
        yield* Ref.set(queue.broken, false);
        yield* TestClock.adjust(requeueAfter);
        const up = yield* deliveries.sweep;

        expect(down.waiting).toEqual([mineId]);
        expect(down.requeued).toEqual([]);
        expect(down.nextWakeAt && DateTime.formatIso(down.nextWakeAt)).toBe(
          after(Duration.times(requeueAfter, 2)),
        );
        expect(
          billingWhileDown.delivery.dueAt &&
            DateTime.formatIso(billingWhileDown.delivery.dueAt),
        ).toBe(after(requeueAfter));
        expect(up.requeued).toEqual([billingId]);
        expect(up.waiting).toEqual([]);
        expect(yield* Ref.get(queue.messages)).toEqual([
          { environmentId, deliveryId: billingId },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );
});

/** How many nudges the listeners have been sent so far. */
const nudges = Effect.flatMap(TestListeners, (listeners) =>
  Ref.get(listeners.nudges),
);

/** Whether a machine is there to be nudged, from now on. */
const machineListening = (listening: boolean) =>
  Effect.flatMap(TestListeners, (listeners) =>
    Ref.set(listeners.listening, listening),
  );

/** Takes a delivery as a machine does, and returns only its identifier. */
const takeId = Effect.flatMap(Deliveries, (deliveries) =>
  Effect.map(
    deliveries.take,
    Option.map((job) => job.deliveryId),
  ),
);

describe("A machine takes its deliveries", () => {
  it.effect("oldest first, whatever their due times, until none is left", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const first = (yield* receiveFor(mine)).deliveryId;
      yield* TestClock.adjust("1 second");
      const second = (yield* receiveFor(mine)).deliveryId;
      yield* TestClock.adjust("1 second");
      const third = (yield* receiveFor(mine)).deliveryId;

      expect(yield* takeId).toEqual(Option.some(first));
      expect(yield* takeId).toEqual(Option.some(second));
      expect(yield* takeId).toEqual(Option.some(third));
      expect(yield* takeId).toEqual(Option.none());
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "skips one that is held, and gives it again once the claim lapses",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const first = (yield* receiveFor(mine)).deliveryId;
        yield* TestClock.adjust("1 second");
        const second = (yield* receiveFor(mine)).deliveryId;

        expect(yield* takeId).toEqual(Option.some(first));
        const held = yield* deliveries.get(first);
        expect(yield* takeId).toEqual(Option.some(second));
        expect(yield* takeId).toEqual(Option.none());

        yield* TestClock.adjust(Duration.toMillis(claimLease) - 1);
        expect(yield* takeId).toEqual(Option.none());
        yield* TestClock.adjust("1 milli");
        expect(yield* takeId).toEqual(Option.some(first));

        expect(
          held.delivery.claimedUntil &&
            DateTime.formatIso(held.delivery.claimedUntil),
        ).toBe(after(Duration.sum(claimLease, Duration.seconds(1))));
        expect(held.delivery.status).toBe("pending");
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("never gives the dispatcher's, nor a settled one", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      yield* receiveFor(billing);
      const settled = (yield* receiveFor(mine)).deliveryId;
      yield* attempt(settled, ok, "listen");

      expect(yield* takeId).toEqual(Option.none());
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("builds the job exactly as claim builds the dispatcher's", () =>
    Effect.gen(function* () {
      const requests = yield* Requests;
      const deliveries = yield* Deliveries;
      const body = new Uint8Array([0, 255, 254, 16, 128]);
      const received = yield* requests.receive(
        receiveInput({
          method: "PUT",
          headers: {
            "content-type": "application/octet-stream",
            "content-length": "5",
            host: "ingest.example.com",
            "cf-connecting-ip": "203.0.113.7",
            "stripe-signature": "t=1,v1=abc",
          },
          body,
          targets: [mine, billing],
        }),
      );
      const [mineId, billingId] = received.deliveries;

      const taken = Option.getOrThrow(yield* deliveries.take);
      const claimed = Option.getOrThrow(
        yield* deliveries.claim(billingId ?? DeliveryId.make("")),
      );

      expect(taken.deliveryId).toBe(mineId!);
      expect(taken.url).toBe(mine.url);
      expect(taken.timeoutSeconds).toBe(mine.timeoutSeconds);
      expect(taken.headers).toEqual({
        "content-type": "application/octet-stream",
        "stripe-signature": "t=1,v1=abc",
        "x-durablehooks-request-id": received.request.id,
        "x-durablehooks-delivery-id": taken.deliveryId,
        "x-durablehooks-attempt": "1",
      });
      // The same request to send, but for its own delivery and URL.
      const request = (job: DispatchJob) => ({
        requestId: job.requestId,
        timeoutSeconds: job.timeoutSeconds,
        method: job.method,
        body: job.body,
        headers: Object.fromEntries(
          Object.entries(job.headers).filter(
            ([name]) => name !== "x-durablehooks-delivery-id",
          ),
        ),
      });
      expect(request(taken)).toEqual(request(claimed));
      expect(claimed.headers["x-durablehooks-delivery-id"]).toBe(billingId);
      expect(taken.body).toEqual(body);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine's attempt settles its delivery, and the dispatcher's is ignored",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(mine);
        yield* deliveries.take;

        const fromDispatcher = yield* attempt(deliveryId, ok, "dispatch");
        const before = yield* deliveries.get(deliveryId);
        const fromMachine = yield* attempt(deliveryId, ok, "listen");
        const afterwards = yield* deliveries.get(deliveryId);

        expect(fromDispatcher.status).toBe("pending");
        expect(before.attempts).toEqual([]);
        expect(fromMachine.status).toBe("delivered");
        expect(afterwards.attempts).toHaveLength(1);
        expect(afterwards.delivery.claimedUntil).toBeNull();
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a machine's attempt at the dispatcher's delivery is ignored", () =>
    Effect.gen(function* () {
      const deliveries = yield* Deliveries;
      const { deliveryId } = yield* receiveFor(billing);
      yield* deliveries.claim(deliveryId);

      const fromMachine = yield* attempt(deliveryId, ok, "listen");
      const detail = yield* deliveries.get(deliveryId);

      expect(fromMachine.status).toBe("pending");
      expect(detail.attempts).toEqual([]);
      expect((yield* attempt(deliveryId, ok, "dispatch")).status).toBe(
        "delivered",
      );
    }).pipe(Effect.provide(TestLayer)),
  );
});

describe("The machine listening is nudged", () => {
  it.effect("when a webhook gives it a delivery, and only then", () =>
    Effect.gen(function* () {
      yield* receiveFor(billing);
      expect(yield* nudges).toBe(0);
      yield* receiveFor(mine);
      expect(yield* nudges).toBe(1);
      yield* receiveFor(mine, billing, mine);
      expect(yield* nudges).toBe(2);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "once per sweep however many are due; with a machine there each is looked at again as a requeued delivery is",
    () =>
      Effect.gen(function* () {
        const db = yield* Database;
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const { received } = yield* receiveFor(mine, mine, billing);
        const [one, two, forDispatcher] = received.deliveries as [
          DeliveryId,
          DeliveryId,
          DeliveryId,
        ];
        yield* machineListening(true);
        const before = yield* nudges;

        yield* TestClock.adjust(requeueAfter);
        const swept = yield* deliveries.sweep;
        const stored = yield* deliveries.get(one);
        const log = yield* db
          .select()
          .from(changeLog)
          .orderBy(asc(changeLog.seq));

        expect((yield* nudges) - before).toBe(1);
        expect(swept.offered).toEqual([one, two]);
        expect(swept.waiting).toEqual([]);
        expect(swept.requeued).toEqual([forDispatcher]);
        // 30 seconds old, so looked at again 30 seconds on, as requeued.
        expect(
          stored.delivery.dueAt && DateTime.formatIso(stored.delivery.dueAt),
        ).toBe(after(Duration.times(requeueAfter, 2)));
        expect(
          log
            .filter((row) => row.kind === "DeliveryOfferedToMachine")
            .map((row) => [row.subjectId, row.payload]),
        ).toEqual([
          [one, expect.objectContaining({ nextDueAt: after("60 seconds") })],
          [two, expect.objectContaining({ nextDueAt: after("60 seconds") })],
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "with nobody there, each is left until the end of its hour; and nothing is nudged when only the dispatcher's are due",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(mine);
        yield* receiveFor(billing);
        const before = yield* nudges;

        yield* TestClock.adjust(requeueAfter);
        const swept = yield* deliveries.sweep;
        const stored = yield* deliveries.get(deliveryId);
        yield* TestClock.adjust(requeueAfter);
        const onlyDispatcher = yield* deliveries.sweep;

        expect(swept.waiting).toEqual([deliveryId]);
        expect(swept.offered).toEqual([]);
        expect(
          stored.delivery.dueAt && DateTime.formatIso(stored.delivery.dueAt),
        ).toBe(after(maxWaitForMachine));
        expect(onlyDispatcher.requeued).toHaveLength(1);
        expect((yield* nudges) - before).toBe(1);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a machine that is told and never takes it: looked at with doubling waits, never past the hour, then given up saying so",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const wakeup = yield* TestWakeup;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(mine);
        yield* machineListening(true);

        const looks: Array<string> = [];
        let given: ReadonlyArray<DeliveryId> = [];
        for (let sweeps = 0; sweeps < 20 && given.length === 0; sweeps++) {
          const wake = Option.getOrThrow(yield* Ref.get(wakeup.at));
          yield* TestClock.setTime(DateTime.toEpochMillis(wake));
          yield* Ref.set(wakeup.at, Option.none());
          looks.push(DateTime.formatIso(wake));
          given = (yield* deliveries.sweep).givenUp;
        }
        const detail = yield* deliveries.get(deliveryId);

        expect(looks).toEqual([
          after("30 seconds"),
          after("60 seconds"),
          after("2 minutes"),
          after("4 minutes"),
          after("8 minutes"),
          after("16 minutes"),
          after("31 minutes"),
          after("46 minutes"),
          after(maxWaitForMachine),
        ]);
        expect(given).toEqual([deliveryId]);
        expect(detail.attempts[0]?.outcome).toEqual(
          new Unreachable({ reason: machineDidNotTake }),
        );
        expect(detail.delivery.status).toBe("failed");
      }).pipe(Effect.provide(TestLayer)),
  );
});

const serverError = new Responded({
  status: 503,
  contentType: null,
  bodyExcerpt: new Uint8Array(),
});

/** Every jitter drawn is `draw`: a wait of 30 s with 0.5 is 31.5 s. */
const drawing =
  (draw: number) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    Effect.provideService(effect, Random.Random, {
      nextDoubleUnsafe: () => draw,
      nextIntUnsafe: () => 0,
    });

describe("A failed delivery is retried", () => {
  it.effect(
    "it stays pending, ready at the end of the first wait, and the environment asks to be woken then",
    () =>
      Effect.gen(function* () {
        const db = yield* Database;
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(billing);

        const retried = yield* attempt(deliveryId, serverError);
        const detail = yield* deliveries.get(deliveryId);
        const log = yield* db
          .select()
          .from(changeLog)
          .orderBy(asc(changeLog.seq));

        expect(retried.status).toBe("pending");
        expect(retried.completedAt).toBeNull();
        expect(retried.retries).toBe(1);
        expect(DateTime.formatIso(detail.delivery.readyAt)).toBe(
          after("30 seconds"),
        );
        expect(
          detail.delivery.dueAt && DateTime.formatIso(detail.delivery.dueAt),
        ).toBe(after("30 seconds"));
        expect(detail.delivery.claimedUntil).toBeNull();
        expect(detail.delivery.attemptCount).toBe(1);
        expect(detail.delivery.responseStatus).toBe(503);
        expect(detail.attempts.map((each) => each.url)).toEqual([billing.url]);
        expect(yield* wakeAt).toBe(after("30 seconds"));
        expect(log.at(-1)?.payload).toMatchObject({
          succeeded: false,
          deliveryStatus: "pending",
          nextAttemptAt: after("30 seconds"),
        });
      }).pipe(drawing(0), Effect.provide(TestLayer)),
  );

  it.effect("each wait is lengthened by the jitter drawn, up to a tenth", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(start);
      const { deliveryId } = yield* receiveFor(billing);

      const retried = yield* attempt(deliveryId, serverError).pipe(
        drawing(0.5),
      );
      const { deliveryId: other } = yield* receiveFor(billing);
      const real = yield* attempt(other, serverError);

      expect(DateTime.formatIso(retried.readyAt)).toBe(after("31500 millis"));
      // With the real `Random`: somewhere in the tenth after the wait.
      const wait = DateTime.distance(DateTime.makeUnsafe(start), real.readyAt);
      expect(Duration.toMillis(wait)).toBeGreaterThanOrEqual(30_000);
      expect(Duration.toMillis(wait)).toBeLessThan(33_000);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "before it is ready no message sends it; at its time the sweep queues it, and attempt 2 is handed out saying so",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const queue = yield* TestQueue;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(billing);
        yield* attempt(deliveryId, serverError);
        yield* Ref.set(queue.messages, []);

        // A duplicate of the first message, arriving during the wait.
        const early = yield* deliveries.claim(deliveryId);
        yield* TestClock.adjust("29 seconds");
        const sweptEarly = yield* deliveries.sweep;
        const stillEarly = yield* deliveries.claim(deliveryId);
        yield* TestClock.adjust("1 second");
        const swept = yield* deliveries.sweep;
        const job = yield* deliveries.claim(deliveryId);

        expect(Option.isNone(early)).toBe(true);
        expect(sweptEarly.requeued).toEqual([]);
        expect(Option.isNone(stillEarly)).toBe(true);
        expect(swept.requeued).toEqual([deliveryId]);
        expect(yield* Ref.get(queue.messages)).toEqual([
          { environmentId, deliveryId },
        ]);
        expect(Option.getOrThrow(job).headers["x-durablehooks-attempt"]).toBe(
          "2",
        );

        const delivered = yield* report(deliveryId, ok);
        const detail = yield* deliveries.get(deliveryId);
        expect(delivered.status).toBe("delivered");
        expect(delivered.attemptCount).toBe(2);
        expect(detail.attempts.map((each) => each.number)).toEqual([1, 2]);
      }).pipe(drawing(0), Effect.provide(TestLayer)),
  );

  it.effect(
    "when the schedule runs out the delivery fails, with every attempt recorded",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        const wakeup = yield* TestWakeup;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(billing);

        let current = yield* attempt(deliveryId, serverError);
        const readyTimes: Array<string> = [];
        while (current.isPending) {
          readyTimes.push(DateTime.formatIso(current.readyAt));
          const wake = Option.getOrThrow(yield* Ref.get(wakeup.at));
          yield* TestClock.setTime(DateTime.toEpochMillis(wake));
          yield* Ref.set(wakeup.at, Option.none());
          yield* deliveries.sweep;
          current = yield* attempt(deliveryId, serverError);
        }
        const detail = yield* deliveries.get(deliveryId);

        expect(readyTimes).toEqual([after("1 second"), after("3 seconds")]);
        expect(current.status).toBe("failed");
        expect(current.attemptCount).toBe(3);
        expect(current.retries).toBe(2);
        expect(current.dueAt).toBeNull();
        expect(detail.attempts.map((each) => each.number)).toEqual([1, 2, 3]);
        // The wake-up left from the last requeue finds nothing to do.
        yield* TestClock.setTime(
          DateTime.toEpochMillis(Option.getOrThrow(yield* Ref.get(wakeup.at))),
        );
        const last = yield* deliveries.sweep;
        expect(last.requeued).toEqual([]);
        expect(last.nextWakeAt).toBeNull();
      }).pipe(
        drawing(0),
        Effect.provide(
          testLayerWith([Duration.seconds(1), Duration.seconds(2)]),
        ),
      ),
  );

  it.effect(
    "a retry whose message is lost is queued again 30 seconds after it was ready, however old the delivery",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(billing);
        yield* TestClock.adjust("3 hours");
        yield* attempt(deliveryId, serverError);
        const readyAt = DateTime.toEpochMillis(
          (yield* deliveries.get(deliveryId)).delivery.readyAt,
        );

        yield* TestClock.setTime(readyAt);
        yield* deliveries.sweep;
        // That message is lost: nobody claims it.
        const requeuedAt = (yield* deliveries.get(deliveryId)).delivery.dueAt;
        yield* TestClock.setTime(readyAt + 30_000);
        const again = yield* deliveries.sweep;

        expect(requeuedAt && DateTime.toEpochMillis(requeuedAt) - readyAt).toBe(
          30_000,
        );
        expect(again.requeued).toEqual([deliveryId]);
      }).pipe(drawing(0), Effect.provide(TestLayer)),
  );

  it.effect(
    "a late copy of a report already recorded is ignored while the delivery waits",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const { deliveryId } = yield* receiveFor(billing);
        yield* attempt(deliveryId, serverError);

        const copy = yield* report(deliveryId, serverError);
        const detail = yield* deliveries.get(deliveryId);

        expect(copy.attemptCount).toBe(1);
        expect(copy.retries).toBe(1);
        expect(detail.attempts).toHaveLength(1);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a machine's delivery is not: one failed attempt fails it", () =>
    Effect.gen(function* () {
      const deliveries = yield* Deliveries;
      yield* TestClock.setTime(start);
      const { deliveryId } = yield* receiveFor(mine);
      yield* deliveries.take;
      // As a machine reporting after it reconnected, its claim long gone.
      yield* TestClock.adjust("10 minutes");

      const failed = yield* attempt(deliveryId, serverError, "listen");

      expect(failed.status).toBe("failed");
      expect(failed.retries).toBe(0);
      expect(failed.attemptCount).toBe(1);
      expect(Option.isNone(yield* deliveries.take)).toBe(true);
    }).pipe(Effect.provide(TestLayer)),
  );
});

/** Routing has these destinations now, and no others. */
const routingHas = (...targets: ReadonlyArray<DeliveryTarget>) =>
  Effect.flatMap(TestDestinations, (destinations) =>
    Ref.set(
      destinations.current,
      new Map(targets.map((target) => [target.destination, target])),
    ),
  );

/** The change log's kinds, in order, for one subject. */
const logOf = (subjectId: string) =>
  Effect.gen(function* () {
    const db = yield* Database;
    const log = yield* db.select().from(changeLog).orderBy(asc(changeLog.seq));
    return log.filter((row) => row.subjectId === subjectId);
  });

describe("A delivery goes where its destination points when it is sent", () => {
  const moved = {
    ...billing,
    url: "http://localhost:4000/moved",
    timeoutSeconds: 10,
  } satisfies DeliveryTarget;

  it.effect(
    "a retry after the URL changed goes to the new URL, and its attempt records it; the first keeps the old",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        yield* routingHas(billing);
        const { deliveryId } = yield* receiveFor(billing);
        yield* attempt(deliveryId, serverError);

        yield* routingHas(moved);
        yield* TestClock.adjust("1 second");
        const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
        yield* report(deliveryId, ok);
        const detail = yield* deliveries.get(deliveryId);

        expect(job.url).toBe(moved.url);
        expect(job.timeoutSeconds).toBe(10);
        expect(detail.delivery.url).toBe(moved.url);
        expect(detail.delivery.timeoutSeconds).toBe(10);
        expect(detail.attempts.map((each) => each.url)).toEqual([
          billing.url,
          moved.url,
        ]);
      }).pipe(drawing(0), Effect.provide(testLayerWith([Duration.seconds(1)]))),
  );

  it.effect(
    "the change log says where it went before and after; an unchanged destination writes nothing",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        yield* routingHas(billing);
        const unchanged = (yield* receiveFor(billing)).deliveryId;
        const changed = (yield* receiveFor(billing)).deliveryId;
        yield* deliveries.claim(unchanged);
        yield* routingHas(moved);
        yield* deliveries.claim(changed);

        const changedLog = yield* logOf(changed);
        const unchangedLog = yield* logOf(unchanged);

        expect(unchangedLog.map((row) => row.kind)).toEqual([
          "DeliveryCreated",
        ]);
        expect(changedLog.map((row) => row.kind)).toEqual([
          "DeliveryCreated",
          "DeliveryRetargeted",
        ]);
        expect(changedLog.at(-1)?.payload).toMatchObject({
          previousUrl: billing.url,
          url: moved.url,
          previousTimeoutSeconds: 30,
          timeoutSeconds: 10,
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a destination routing no longer has keeps the URL it had; so does one now sent by someone else",
    () =>
      Effect.gen(function* () {
        const deliveries = yield* Deliveries;
        yield* TestClock.setTime(start);
        const removed = (yield* receiveFor(billing)).deliveryId;
        const forMachine = (yield* receiveFor(mine)).deliveryId;

        yield* routingHas();
        const removedJob = yield* deliveries.claim(removed);
        // `mine` is now the dispatcher's, at another URL: who sends a
        // delivery never changes, so the machine's keeps its own.
        yield* routingHas({
          ...mine,
          url: "https://elsewhere.example.com/in",
          via: "dispatch",
        });
        const takenJob = yield* deliveries.take;

        expect(Option.getOrThrow(removedJob).url).toBe(billing.url);
        expect(Option.getOrThrow(takenJob).deliveryId).toBe(forMachine);
        expect(Option.getOrThrow(takenJob).url).toBe(mine.url);
        expect((yield* logOf(removed)).map((row) => row.kind)).toEqual([
          "DeliveryCreated",
        ]);
        expect((yield* logOf(forMachine)).map((row) => row.kind)).toEqual([
          "DeliveryCreated",
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a machine's delivery is retargeted when it is taken", () =>
    Effect.gen(function* () {
      yield* receiveFor(mine);
      yield* routingHas({ ...mine, url: "http://localhost:3001/mine" });

      const job = Option.getOrThrow(
        yield* Effect.flatMap(Deliveries, (deliveries) => deliveries.take),
      );

      expect(job.url).toBe("http://localhost:3001/mine");
    }).pipe(Effect.provide(TestLayer)),
  );
});
