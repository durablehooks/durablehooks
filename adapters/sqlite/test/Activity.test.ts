/**
 * The overview's counts, run for real against SQLite in memory: kept as
 * requests arrive, attempts are recorded and deliveries settle, and read
 * back over a window.
 */
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { describe, expect } from "bun:test";
import { ActivityOverview } from "@durablehooks/delivery/application/ActivityOverview";
import { DeliveryRepository } from "@durablehooks/delivery/application/DeliveryRepository";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import { it } from "@durablehooks/testing/it";
import { DateTime, Duration, Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import { receiveInput, TestLayer, testLayerWith } from "./support.ts";

/** Every failed attempt fails its delivery: nothing is retried. */
const NoRetries = testLayerWith([]);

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

const receive = (source: string, ...targets: ReadonlyArray<DeliveryTarget>) =>
  Effect.flatMap(Requests, (requests) =>
    requests.receive(receiveInput({ path: `/${source}`, source, targets })),
  );

const settle = (
  deliveryId: DeliveryId | undefined,
  status: number,
  durationMillis: number,
  startedAt?: DateTime.Utc,
) =>
  Effect.gen(function* () {
    if (deliveryId === undefined) {
      return yield* Effect.die(new Error("no delivery was created"));
    }
    const deliveries = yield* Deliveries;
    // As a dispatcher does: it reports only what it claimed.
    const job = Option.getOrThrow(yield* deliveries.claim(deliveryId));
    return yield* deliveries
      .recordAttempt(
        {
          deliveryId,
          claimId: job.claimId,
          startedAt: startedAt ?? (yield* DateTime.now),
          durationMillis,
          outcome: new Responded({
            status,
            contentType: null,
            bodyExcerpt: new Uint8Array(),
          }),
        },
        "dispatch",
      )
      .pipe(Effect.map((report) => report.delivery));
  });

const noon = Date.UTC(2026, 10, 26, 12, 0, 0);

describe("Activity on SQLite", () => {
  it.effect("an environment that received nothing has an empty day", () =>
    Effect.gen(function* () {
      const activity = yield* ActivityOverview;
      yield* TestClock.setTime(noon);

      const day = yield* activity.over("24h");

      expect(day.received).toBe(0);
      expect(day.delivered).toBe(0);
      expect(day.failed).toBe(0);
      expect(day.retried).toBe(0);
      expect(day.pending).toBe(0);
      expect(day.responseMillis).toBeNull();
      expect(day.steps).toHaveLength(24);
      expect(day.sources).toEqual([]);
      expect(day.destinations).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("counts what was received, delivered, failed and is pending", () =>
    Effect.gen(function* () {
      // With retries off, so a failed attempt fails its delivery.
      const activity = yield* ActivityOverview;
      yield* TestClock.setTime(noon);
      const first = yield* receive("stripe", billing, audit);
      const second = yield* receive("stripe", billing);
      yield* receive("clerk", billing);
      yield* receive("linear");
      yield* settle(first.deliveries[0], 200, 120);
      yield* settle(first.deliveries[1], 204, 130);
      yield* settle(second.deliveries[0], 500, 140);

      const day = yield* activity.over("24h");

      expect(day.received).toBe(4);
      expect(day.delivered).toBe(2);
      expect(day.failed).toBe(1);
      expect(day.retried).toBe(0);
      expect(day.pending).toBe(1);
      // clerk's one delivery is pending, not yet tried.
      expect(day.sources).toEqual([
        {
          source: "stripe",
          received: 2,
          held: 0,
          delivered: 2,
          failed: 1,
          retried: 0,
          pending: 0,
          retrying: 0,
        },
        {
          source: "clerk",
          received: 1,
          held: 0,
          delivered: 0,
          failed: 0,
          retried: 0,
          pending: 1,
          retrying: 0,
        },
        {
          source: "linear",
          received: 1,
          held: 0,
          delivered: 0,
          failed: 0,
          retried: 0,
          pending: 0,
          retrying: 0,
        },
      ]);
      // billing's newest delivery is not tried yet (clerk's), and is in
      // what it is owed; its last answer is the latest attempt made to
      // it, the 500 that failed.
      expect(day.destinations).toEqual([
        {
          destination: "billing",
          delivered: 1,
          failed: 1,
          retried: 0,
          pending: 1,
          retrying: 0,
          nextAttemptAt: null,
          lastAttempt: {
            at: DateTime.makeUnsafe(noon),
            durationMillis: 140,
            outcome: "Responded",
            status: 500,
          },
        },
        {
          destination: "audit",
          delivered: 1,
          failed: 0,
          retried: 0,
          pending: 0,
          retrying: 0,
          nextAttemptAt: null,
          lastAttempt: {
            at: DateTime.makeUnsafe(noon),
            durationMillis: 130,
            outcome: "Responded",
            status: 204,
          },
        },
      ]);
      expect(day.retryingMore).toBe(false);
      // All three attempts took between 100 and 150 ms.
      expect(day.responseMillis?.median).toBeGreaterThan(100);
      expect(day.responseMillis?.p95).toBeLessThanOrEqual(150);
    }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "an attempt that leaves its delivery to be retried counts as retried, and every attempt's duration counts",
    () =>
      Effect.gen(function* () {
        const activity = yield* ActivityOverview;
        yield* TestClock.setTime(noon);
        const received = yield* receive("stripe", billing);
        const deliveryId = received.deliveries[0];
        // Past each wait and its jitter, so each claim finds it ready.
        yield* settle(deliveryId, 500, 20);
        yield* TestClock.adjust("1 minute");
        yield* settle(deliveryId, 503, 30);
        yield* TestClock.adjust("3 minutes");
        yield* settle(deliveryId, 200, 2000);

        const day = yield* activity.over("24h");

        expect(day.retried).toBe(2);
        expect(day.delivered).toBe(1);
        expect(day.failed).toBe(0);
        expect(day.pending).toBe(0);
        expect(day.sources).toEqual([
          {
            source: "stripe",
            received: 1,
            held: 0,
            delivered: 1,
            failed: 0,
            retried: 2,
            pending: 0,
            retrying: 0,
          },
        ]);
        expect(day.destinations).toEqual([
          {
            destination: "billing",
            delivered: 1,
            failed: 0,
            retried: 2,
            pending: 0,
            retrying: 0,
            nextAttemptAt: null,
            lastAttempt: {
              at: DateTime.makeUnsafe(noon + 4 * 60_000),
              durationMillis: 2000,
              outcome: "Responded",
              status: 200,
            },
          },
        ]);
        expect(day.steps.find((step) => step.retried > 0)).toMatchObject({
          retried: 2,
          delivered: 1,
        });
        // Three attempts: two quick, one of two seconds.
        expect(day.responseMillis?.median).toBeLessThanOrEqual(50);
        expect(day.responseMillis?.p95).toBeGreaterThan(1500);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "lists destinations most failed first, then most retried, so one being retried is not last",
    () =>
      Effect.gen(function* () {
        const activity = yield* ActivityOverview;
        yield* TestClock.setTime(noon);
        const crm = {
          ...billing,
          destination: "crm",
          url: "https://crm.example.com/in",
        } satisfies DeliveryTarget;
        // audit is delivered, billing waits for a retry, crm has failed:
        // in the order of their names, the one being retried would be
        // after the one with nothing wrong.
        const toAudit = yield* receive("stripe", audit);
        yield* settle(toAudit.deliveries[0], 200, 10);
        const toBilling = yield* receive("stripe", billing);
        yield* settle(toBilling.deliveries[0], 503, 10);
        const toCrm = yield* receive("stripe", crm);
        yield* settle(toCrm.deliveries[0], 500, 10);
        yield* TestClock.adjust("1 minute");
        yield* settle(toCrm.deliveries[0], 500, 10);
        yield* TestClock.adjust("3 minutes");
        yield* settle(toCrm.deliveries[0], 500, 10);

        const day = yield* activity.over("24h");

        expect(
          day.destinations.map(
            ({ destination, failed, retried, retrying }) => ({
              destination,
              failed,
              retried,
              retrying,
            }),
          ),
        ).toEqual([
          { destination: "crm", failed: 1, retried: 2, retrying: 0 },
          { destination: "billing", failed: 0, retried: 1, retrying: 1 },
          { destination: "audit", failed: 0, retried: 0, retrying: 0 },
        ]);
      }).pipe(
        Effect.provide(
          testLayerWith([Duration.seconds(30), Duration.minutes(2)]),
        ),
      ),
  );

  it.effect("puts each settlement in the step it happened in", () =>
    Effect.gen(function* () {
      // With retries off, so the 500 fails its delivery at once.
      const activity = yield* ActivityOverview;
      yield* TestClock.setTime(noon);
      const early = yield* receive("stripe", billing);
      yield* settle(early.deliveries[0], 200, 50);
      yield* TestClock.adjust("2 hours");
      const late = yield* receive("stripe", billing);
      yield* settle(late.deliveries[0], 500, 50);

      const day = yield* activity.over("24h");
      const settled = day.steps.filter(
        (step) => step.delivered + step.failed > 0,
      );

      expect(DateTime.formatIso(day.until)).toBe("2026-11-26T15:00:00.000Z");
      expect(
        settled.map((step) => [
          DateTime.formatIso(step.at),
          step.delivered,
          step.failed,
        ]),
      ).toEqual([
        ["2026-11-26T12:00:00.000Z", 1, 0],
        ["2026-11-26T14:00:00.000Z", 0, 1],
      ]);
      expect(day.steps.at(-1)?.at).toEqual(
        DateTime.makeUnsafe("2026-11-26T14:00:00.000Z"),
      );
    }).pipe(Effect.provide(NoRetries)),
  );

  it.effect("leaves out what happened before the window", () =>
    Effect.gen(function* () {
      const activity = yield* ActivityOverview;
      yield* TestClock.setTime(noon);
      const old = yield* receive("stripe", billing);
      yield* settle(old.deliveries[0], 200, 50);
      yield* receive("stripe");
      yield* TestClock.adjust("90 minutes");
      yield* receive("github");

      const hour = yield* activity.over("1h");
      const day = yield* activity.over("24h");

      expect(hour.received).toBe(1);
      // The hour before this one is when the first two arrived.
      expect(hour.receivedBefore).toBe(2);
      expect(hour.delivered).toBe(0);
      expect(hour.sources.map((each) => each.source)).toEqual(["github"]);
      expect(hour.steps).toHaveLength(12);
      expect(day.received).toBe(3);
      expect(day.delivered).toBe(1);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("compares a window with the one before it", () =>
    Effect.gen(function* () {
      const activity = yield* ActivityOverview;
      yield* TestClock.setTime(noon);
      yield* receive("stripe");
      yield* receive("stripe");
      yield* TestClock.adjust("1 hour");
      yield* receive("stripe");

      const hour = yield* activity.over("1h");

      expect(hour.received).toBe(1);
      expect(hour.receivedBefore).toBe(2);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a request whose path names no source is counted without one", () =>
    Effect.gen(function* () {
      const activity = yield* ActivityOverview;
      const requests = yield* Requests;
      yield* TestClock.setTime(noon);
      yield* requests.receive(receiveInput({ path: "/", source: null }));

      const day = yield* activity.over("24h");

      expect(day.sources).toEqual([
        {
          source: null,
          received: 1,
          held: 0,
          delivered: 0,
          failed: 0,
          retried: 0,
          pending: 0,
          retrying: 0,
        },
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );
  it.effect(
    "a destination that is down says how many deliveries are retrying, when the next attempt is, and what it last answered, whatever the window",
    () =>
      Effect.gen(function* () {
        const activity = yield* ActivityOverview;
        yield* TestClock.setTime(noon);
        const first = yield* receive("stripe", billing, audit);
        yield* settle(first.deliveries[0], 503, 15);
        yield* settle(first.deliveries[1], 200, 10);
        yield* TestClock.adjust("10 minutes");
        const second = yield* receive("stripe", billing);
        yield* settle(second.deliveries[0], 503, 25);

        const now = yield* activity.over("1h");
        const billingNow = now.destinations.find(
          (each) => each.destination === "billing",
        );
        expect(billingNow).toMatchObject({
          pending: 2,
          retrying: 2,
          retried: 2,
          lastAttempt: {
            at: DateTime.makeUnsafe(noon + 10 * 60_000),
            durationMillis: 25,
            outcome: "Responded",
            status: 503,
          },
        });
        // The first waits from noon, the second from ten minutes after:
        // the first is tried again first, three hours on and jittered.
        const next = billingNow?.nextAttemptAt;
        expect(next).not.toBeNull();
        expect(
          next === null || next === undefined
            ? 0
            : DateTime.toEpochMillis(next) - noon,
        ).toBeGreaterThanOrEqual(3 * 3_600_000);
        // Retrying first: it comes before audit, which is fine.
        expect(now.destinations.map((each) => each.destination)).toEqual([
          "billing",
          "audit",
        ]);

        // Two hours on, nothing of billing is in the last hour's counts,
        // and it is still listed, still retrying.
        yield* TestClock.adjust("2 hours");
        const later = yield* activity.over("1h");
        expect(later.destinations).toEqual([
          expect.objectContaining({
            destination: "billing",
            delivered: 0,
            failed: 0,
            retried: 0,
            retrying: 2,
          }),
        ]);
        // So is stripe, whose deliveries they are.
        expect(later.sources).toEqual([
          expect.objectContaining({
            source: "stripe",
            received: 0,
            pending: 2,
            retrying: 2,
          }),
        ]);
      }).pipe(Effect.provide(testLayerWith([Duration.hours(3)]))),
  );

  it.effect(
    "counts retrying among only the pending deliveries it was asked to read, and says there were more",
    () =>
      Effect.gen(function* () {
        const repository = yield* DeliveryRepository;
        yield* TestClock.setTime(noon);
        const first = yield* receive("stripe", billing);
        yield* settle(first.deliveries[0], 503, 15);
        yield* receive("stripe", billing);
        yield* receive("stripe", billing);

        const all = yield* repository.pendingByDestination(10);
        expect(all.more).toBe(false);
        expect(all.rows).toEqual([
          expect.objectContaining({
            destination: "billing",
            source: "stripe",
            pending: 3,
            retrying: 1,
          }),
        ]);
        // The two not yet tried are due now, before the retry: read only
        // them, and nothing retrying is counted, with more to read.
        const two = yield* repository.pendingByDestination(2);
        expect(two.more).toBe(true);
        expect(two.rows).toEqual([
          {
            destination: "billing",
            source: "stripe",
            pending: 2,
            retrying: 0,
            nextAttemptAt: null,
          },
        ]);
      }).pipe(Effect.provide(testLayerWith([Duration.hours(3)]))),
  );
  it.effect(
    "a destination's last answer is its latest attempt, though an older delivery's: one tried again after a newer one was delivered",
    () =>
      Effect.gen(function* () {
        const activity = yield* ActivityOverview;
        yield* TestClock.setTime(noon);
        const older = yield* receive("stripe", billing);
        yield* settle(older.deliveries[0], 503, 15);
        yield* TestClock.adjust("30 seconds");
        const newer = yield* receive("stripe", billing);
        yield* settle(newer.deliveries[0], 200, 10);
        // Past its wait: the older one is tried again, and refused again.
        yield* TestClock.adjust("2 minutes");
        yield* settle(older.deliveries[0], 503, 20);

        const day = yield* activity.over("24h");
        expect(day.destinations).toEqual([
          expect.objectContaining({
            destination: "billing",
            delivered: 1,
            pending: 1,
            retrying: 1,
            lastAttempt: {
              at: DateTime.makeUnsafe(noon + 150_000),
              durationMillis: 20,
              outcome: "Responded",
              status: 503,
            },
          }),
        ]);
      }).pipe(
        Effect.provide(
          testLayerWith([Duration.minutes(1), Duration.minutes(30)]),
        ),
      ),
  );

  it.effect(
    "a destination that answers again says so on the first delivery tried again, before the newest one is",
    () =>
      Effect.gen(function* () {
        const activity = yield* ActivityOverview;
        yield* TestClock.setTime(noon);
        const older = yield* receive("stripe", billing);
        yield* settle(older.deliveries[0], 503, 15);
        yield* TestClock.adjust("30 seconds");
        const newer = yield* receive("stripe", billing);
        yield* settle(newer.deliveries[0], 503, 15);
        // The older one's wait is over first, and it is delivered; the
        // newer one still waits.
        yield* TestClock.adjust("70 seconds");
        yield* settle(older.deliveries[0], 200, 9);

        const day = yield* activity.over("24h");
        expect(day.destinations).toEqual([
          expect.objectContaining({
            destination: "billing",
            delivered: 1,
            pending: 1,
            retrying: 1,
            lastAttempt: {
              at: DateTime.makeUnsafe(noon + 100_000),
              durationMillis: 9,
              outcome: "Responded",
              status: 200,
            },
          }),
        ]);
      }).pipe(
        Effect.provide(
          testLayerWith([Duration.minutes(1), Duration.minutes(30)]),
        ),
      ),
  );
  it.effect(
    "an attempt that started earlier, though recorded later, is not the last answer",
    () =>
      Effect.gen(function* () {
        const activity = yield* ActivityOverview;
        yield* TestClock.setTime(noon + 60_000);
        const quick = yield* receive("stripe", billing);
        const slow = yield* receive("stripe", billing);
        yield* settle(quick.deliveries[0], 200, 5);
        // Started a minute before, and took that long to fail.
        yield* settle(
          slow.deliveries[0],
          500,
          60_000,
          DateTime.makeUnsafe(noon),
        );

        const day = yield* activity.over("24h");
        expect(day.destinations[0]?.lastAttempt).toEqual({
          at: DateTime.makeUnsafe(noon + 60_000),
          durationMillis: 5,
          outcome: "Responded",
          status: 200,
        });
      }).pipe(Effect.provide(NoRetries)),
  );
});
