/**
 * The `deliveries` usage meter, run for real against SQLite in memory: a
 * delivery is counted once, in the hour it was created, whichever way it
 * was created (a webhook received, a held one released, a replay to a
 * destination connected since), and never for a test event; reopening a
 * delivery creates none.
 */
import { describe, expect } from "bun:test";
import { Rechecks } from "@durablehooks/delivery/application/Rechecks";
import { Replays } from "@durablehooks/delivery/application/Replays";
import { Requests } from "@durablehooks/delivery/application/Requests";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { it } from "@durablehooks/testing/it";
import { asc } from "drizzle-orm";
import { Effect } from "effect";
import { TestClock } from "effect/testing";
import { Database } from "../src/Database.ts";
import { usageHours } from "../src/schema.ts";
import { receiveInput, testLayerWith } from "./support.ts";

/** Retries off: nothing here waits on one. */
const TestLayer = testLayerWith([]);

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

const noon = Date.UTC(2026, 11, 11, 12, 0, 0);

const held = new Verification({
  status: "failed",
  mode: "enforce",
  reason: "NoMatch",
  scheme: "stripe",
  check: {
    steps: [],
    verdict: { _tag: "Failed", reason: { _tag: "NoMatch" } },
  },
});

const verified = new Verification({
  status: "verified",
  mode: "enforce",
  reason: null,
  scheme: "stripe",
  check: { steps: [], verdict: { _tag: "Verified" } },
});

const receive = (input: {
  readonly targets: ReadonlyArray<DeliveryTarget>;
  readonly verification?: Verification | null;
  readonly test?: boolean;
}) =>
  Effect.flatMap(Effect.service(Requests), (requests) =>
    requests.receive(
      receiveInput({
        targets: input.targets,
        verification: input.verification ?? null,
        test: input.test ?? false,
      }),
    ),
  );

/** Each hour's `deliveries`, as stored. */
const counted = Effect.gen(function* () {
  const db = yield* Database;
  const rows = yield* db
    .select()
    .from(usageHours)
    .orderBy(asc(usageHours.hour));
  return rows.map((row) => ({
    hour: new Date(row.hour).toISOString(),
    deliveries: row.deliveries,
  }));
});

describe("The deliveries meter", () => {
  it.effect("a webhook to two destinations counts two, in one row", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      yield* receive({ targets: [billing, audit] });
      expect(yield* counted).toEqual([
        { hour: "2026-12-11T12:00:00.000Z", deliveries: 2 },
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a webhook routed nowhere counts none", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      yield* receive({ targets: [] });
      expect(yield* counted).toEqual([
        { hour: "2026-12-11T12:00:00.000Z", deliveries: 0 },
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a test event's deliveries count none", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      yield* receive({ targets: [billing, audit], test: true });
      expect(yield* counted).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a held webhook counts none; released, its deliveries count in the hour it was released",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const received = yield* receive({
          targets: [billing],
          verification: held,
        });
        expect(yield* counted).toEqual([
          { hour: "2026-12-11T12:00:00.000Z", deliveries: 0 },
        ]);

        yield* TestClock.adjust("2 hours");
        yield* (yield* Rechecks).checkAgain(received.request.id, () =>
          Effect.succeed({ verification: verified, targets: [billing, audit] }),
        );
        expect(yield* counted).toEqual([
          { hour: "2026-12-11T12:00:00.000Z", deliveries: 0 },
          { hour: "2026-12-11T14:00:00.000Z", deliveries: 2 },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a held test event released counts none", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      const received = yield* receive({
        targets: [billing],
        verification: held,
        test: true,
      });
      yield* (yield* Rechecks).checkAgain(received.request.id, () =>
        Effect.succeed({ verification: verified, targets: [billing] }),
      );
      expect(yield* counted).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("replaying a delivery, or a request to it, counts nothing", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      const received = yield* receive({ targets: [billing] });
      const replays = yield* Replays;
      yield* TestClock.adjust("1 hour");
      yield* replays.replay(received.deliveries[0]!);
      yield* replays.replayRequest({
        id: received.request.id,
        targets: [billing],
      });
      expect(yield* counted).toEqual([
        { hour: "2026-12-11T12:00:00.000Z", deliveries: 1 },
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "replaying a request after a destination was connected counts the one it creates, then",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const received = yield* receive({ targets: [billing] });
        yield* TestClock.adjust("1 hour");
        yield* (yield* Replays).replayRequest({
          id: received.request.id,
          targets: [billing, audit],
        });
        expect(yield* counted).toEqual([
          { hour: "2026-12-11T12:00:00.000Z", deliveries: 1 },
          { hour: "2026-12-11T13:00:00.000Z", deliveries: 1 },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "replaying a test event after a destination was connected counts nothing",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const received = yield* receive({ targets: [billing], test: true });
        yield* (yield* Replays).replayRequest({
          id: received.request.id,
          targets: [billing, audit],
        });
        expect(yield* counted).toEqual([]);
      }).pipe(Effect.provide(TestLayer)),
  );
});
