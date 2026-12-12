/**
 * The usage meter, run for real against SQLite in memory: what each path
 * that stores something counts, in which hour, and that it agrees with the
 * chart's counts written beside it.
 */
import { describe, expect } from "bun:test";
import { ActivityOverview } from "@durablehooks/delivery/application/ActivityOverview";
import { Deliveries } from "@durablehooks/delivery/application/Deliveries";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Requests } from "@durablehooks/delivery/application/Requests";
import { Sweep } from "@durablehooks/delivery/application/Sweep";
import {
  type AttemptOutcome,
  Responded,
  Unreachable,
} from "@durablehooks/delivery/domain/Attempt";
import {
  type DeliveryTarget,
  type DeliveryVia,
  maxWaitForMachine,
  notSent,
  requeueAfter,
} from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { it } from "@durablehooks/testing/it";
import { asc } from "drizzle-orm";
import { DateTime, Duration, Effect, Option } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { usageHours } from "../src/schema.ts";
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
/** A destination on the machine running `dh listen`. */
const mine = {
  destination: "mine",
  url: "http://localhost:3000/mine",
  timeoutSeconds: 30,
  via: "listen",
} satisfies DeliveryTarget;

const respond = (status: number) =>
  new Responded({
    status,
    contentType: null,
    bodyExcerpt: new Uint8Array(),
  });
const ok = respond(200);
const serverError = respond(503);

const noon = Date.UTC(2026, 10, 30, 12, 0, 0);
const body = new TextEncoder().encode('{"type":"invoice.paid","amount":4200}');

/** Receives one webhook for the targets, and answers its deliveries. */
const receive = (...targets: ReadonlyArray<DeliveryTarget>) =>
  Effect.flatMap(Requests, (requests) =>
    Effect.map(
      requests.receive(receiveInput({ body, targets })),
      (received) => received.deliveries,
    ),
  );

/** Claims a delivery as its sender would, and reports an attempt. */
const attempt = (
  deliveryId: DeliveryId | undefined,
  outcome: AttemptOutcome,
  by: DeliveryVia = "dispatch",
  durationMillis = 42,
) =>
  Effect.gen(function* () {
    if (deliveryId === undefined) {
      return yield* Effect.die(new Error("no delivery was created"));
    }
    const deliveries = yield* Deliveries;
    const claimed = yield* by === "dispatch"
      ? deliveries.claim(deliveryId)
      : deliveries.take;
    return yield* deliveries
      .recordAttempt(
        {
          deliveryId,
          claimId: Option.getOrThrow(claimed).claimId,
          startedAt: yield* DateTime.now,
          durationMillis,
          outcome,
        },
        by,
      )
      .pipe(Effect.map((report) => report.delivery));
  });

/** Every hour of the meter, oldest first, as stored. */
const meter = Effect.gen(function* () {
  const db = yield* Database;
  const rows = yield* db
    .select()
    .from(usageHours)
    .orderBy(asc(usageHours.hour));
  return rows.map((row) => ({
    hour: new Date(row.hour).toISOString(),
    requests: row.requests,
    requestBytes: row.requestBytes,
    attempts: row.attempts,
    relayAttempts: row.relayAttempts,
    delivered: row.delivered,
    failed: row.failed,
    version: row.version,
  }));
});

/** An hour's row with these counts, and nothing else counted. */
const hourOf = (
  hour: string,
  counts: Partial<{
    requests: number;
    requestBytes: number;
    attempts: number;
    relayAttempts: number;
    delivered: number;
    failed: number;
  }>,
  version: number,
) => ({
  hour,
  requests: 0,
  requestBytes: 0,
  attempts: 0,
  relayAttempts: 0,
  delivered: 0,
  failed: 0,
  ...counts,
  version,
});

describe("The usage meter", () => {
  it.effect("counts a webhook stored and the bytes of its body", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon + 5_000);
      yield* receive(billing, audit);
      yield* receive();

      expect(yield* meter).toEqual([
        hourOf(
          "2026-11-30T12:00:00.000Z",
          { requests: 2, requestBytes: 2 * body.byteLength },
          2,
        ),
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("counts a dispatcher's attempt that delivers", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      const [deliveryId] = yield* receive(billing);
      yield* attempt(deliveryId, ok);

      expect(yield* meter).toEqual([
        hourOf(
          "2026-11-30T12:00:00.000Z",
          {
            requests: 1,
            requestBytes: body.byteLength,
            attempts: 1,
            delivered: 1,
          },
          2,
        ),
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "counts a dispatcher's attempt that fails its delivery for good",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const [deliveryId] = yield* receive(billing);
        yield* attempt(deliveryId, serverError);

        expect(yield* meter).toEqual([
          hourOf(
            "2026-11-30T12:00:00.000Z",
            {
              requests: 1,
              requestBytes: body.byteLength,
              attempts: 1,
              failed: 1,
            },
            2,
          ),
        ]);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect(
    "counts an attempt that leaves a retry as an attempt only, and the retry as another",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const [deliveryId] = yield* receive(billing);
        yield* attempt(deliveryId, serverError);
        const first = yield* meter;
        // Past the first wait and its jitter.
        yield* TestClock.adjust("1 minute");
        yield* attempt(deliveryId, ok);

        expect(first).toEqual([
          hourOf(
            "2026-11-30T12:00:00.000Z",
            { requests: 1, requestBytes: body.byteLength, attempts: 1 },
            2,
          ),
        ]);
        expect(yield* meter).toEqual([
          hourOf(
            "2026-11-30T12:00:00.000Z",
            {
              requests: 1,
              requestBytes: body.byteLength,
              attempts: 2,
              delivered: 1,
            },
            3,
          ),
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "counts a machine's attempts as the relay's, one that could not reach its destination included",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const [first] = yield* receive(mine);
        yield* attempt(first, ok, "listen");
        const [second] = yield* receive(mine);
        yield* attempt(
          second,
          new Unreachable({ reason: "connection refused" }),
          "listen",
        );

        expect(yield* meter).toEqual([
          hourOf(
            "2026-11-30T12:00:00.000Z",
            {
              requests: 2,
              requestBytes: 2 * body.byteLength,
              relayAttempts: 2,
              delivered: 1,
              failed: 1,
            },
            4,
          ),
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "counts the sweep giving up a machine's delivery as failed and as no attempt",
    () =>
      Effect.gen(function* () {
        const sweep = yield* Sweep;
        yield* TestClock.setTime(noon);
        yield* receive(mine);
        yield* TestClock.adjust(requeueAfter);
        yield* sweep.run;
        yield* TestClock.setTime(noon + Duration.toMillis(maxWaitForMachine));
        const swept = yield* sweep.run;

        expect(swept.givenUp).toHaveLength(1);
        expect(yield* meter).toEqual([
          hourOf(
            "2026-11-30T12:00:00.000Z",
            { requests: 1, requestBytes: body.byteLength },
            1,
          ),
          hourOf("2026-11-30T13:00:00.000Z", { failed: 1 }, 1),
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "counts a destination the dispatcher refused to send to as failed and as no attempt",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const [deliveryId] = yield* receive(billing);
        yield* attempt(
          deliveryId,
          new Unreachable({ reason: notSent("It is not public.") }),
          "dispatch",
          0,
        );

        expect(yield* meter).toEqual([
          hourOf(
            "2026-11-30T12:00:00.000Z",
            { requests: 1, requestBytes: body.byteLength, failed: 1 },
            2,
          ),
        ]);
      }).pipe(Effect.provide(NoRetries)),
  );

  it.effect("counts the attempt a replay leads to as one more", () =>
    Effect.gen(function* () {
      const replays = yield* Replays;
      yield* TestClock.setTime(noon);
      const [deliveryId] = yield* receive(billing);
      yield* attempt(deliveryId, serverError);
      // A replay is not counted: it sends nothing until it is attempted.
      yield* replays.replay(deliveryId!);
      const replayed = yield* meter;
      yield* attempt(deliveryId, ok);

      expect(replayed).toEqual([
        hourOf(
          "2026-11-30T12:00:00.000Z",
          {
            requests: 1,
            requestBytes: body.byteLength,
            attempts: 1,
            failed: 1,
          },
          2,
        ),
      ]);
      expect(yield* meter).toEqual([
        hourOf(
          "2026-11-30T12:00:00.000Z",
          {
            requests: 1,
            requestBytes: body.byteLength,
            attempts: 2,
            delivered: 1,
            failed: 1,
          },
          3,
        ),
      ]);
    }).pipe(Effect.provide(NoRetries)),
  );

  it.effect("counts each event in the hour it happened in", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon + Duration.toMillis("3599 seconds"));
      const [deliveryId] = yield* receive(billing);
      yield* TestClock.adjust("2 seconds");
      yield* attempt(deliveryId, ok);
      yield* receive();

      expect(yield* meter).toEqual([
        hourOf(
          "2026-11-30T12:00:00.000Z",
          { requests: 1, requestBytes: body.byteLength },
          1,
        ),
        hourOf(
          "2026-11-30T13:00:00.000Z",
          {
            requests: 1,
            requestBytes: body.byteLength,
            attempts: 1,
            delivered: 1,
          },
          2,
        ),
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("agrees with the chart's counts for the same activity", () =>
    Effect.gen(function* () {
      const activity = yield* ActivityOverview;
      yield* TestClock.setTime(noon);
      const [a1, a2] = yield* receive(billing, audit);
      const [b1] = yield* receive(billing);
      const [c1] = yield* receive(mine);
      yield* receive();
      yield* attempt(a1, ok);
      yield* attempt(a2, serverError);
      yield* attempt(b1, serverError);
      yield* attempt(c1, ok, "listen");
      yield* TestClock.adjust("1 minute");
      yield* attempt(a2, serverError);
      yield* attempt(b1, ok);
      yield* TestClock.adjust("2 hours");

      const day = yield* activity.over("24h");
      const rows = yield* meter;
      const sum = (pick: (row: (typeof rows)[number]) => number) =>
        rows.reduce((total, row) => total + pick(row), 0);

      expect(sum((row) => row.requests)).toBe(day.received);
      expect(sum((row) => row.delivered)).toBe(day.delivered);
      expect(sum((row) => row.failed)).toBe(day.failed);
      // Every attempt recorded leaves its delivery delivered, failed or
      // to be retried, and the sweep gave nothing up here.
      expect(sum((row) => row.attempts + row.relayAttempts)).toBe(
        day.delivered + day.failed + day.retried,
      );
      expect(sum((row) => row.relayAttempts)).toBe(1);
      expect(day.received).toBe(4);
      expect(day.retried).toBeGreaterThan(0);
    }).pipe(Effect.provide(TestLayer)),
  );
});
