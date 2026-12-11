/**
 * The `billable` usage meter, run for real against SQLite in memory
 * (docs/billing.md, "The unit"): a webhook received or released counts its
 * deliveries, or one if it has none, times its body's 64 KiB chunks; a
 * delivery a replay creates counts its webhook's chunks; held webhooks
 * until released, test events and reopening count nothing. Each is counted
 * in the upsert that counts `deliveries`, so it writes no row of its own
 * (`RowsWritten.test.ts` holds that).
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
  /** The body's size in bytes: small unless said. */
  readonly bytes?: number;
}) =>
  Effect.flatMap(Effect.service(Requests), (requests) =>
    requests.receive(
      receiveInput({
        targets: input.targets,
        verification: input.verification ?? null,
        test: input.test ?? false,
        ...(input.bytes === undefined
          ? {}
          : { body: new Uint8Array(input.bytes).fill(97) }),
      }),
    ),
  );

/** Each hour's `billable` and `deliveries`, as stored. */
const counted = Effect.gen(function* () {
  const db = yield* Database;
  const rows = yield* db
    .select()
    .from(usageHours)
    .orderBy(asc(usageHours.hour));
  return rows.map((row) => ({
    hour: new Date(row.hour).toISOString(),
    billable: row.billable,
    deliveries: row.deliveries,
  }));
});

const kib = 1024;

describe("The billable meter", () => {
  it.effect("a webhook to two destinations counts two, in one row", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      yield* receive({ targets: [billing, audit] });
      expect(yield* counted).toEqual([
        { hour: "2026-12-11T12:00:00.000Z", billable: 2, deliveries: 2 },
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a webhook routed nowhere counts once", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      yield* receive({ targets: [] });
      expect(yield* counted).toEqual([
        { hour: "2026-12-11T12:00:00.000Z", billable: 1, deliveries: 0 },
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "each 64 KiB of body past the first counts once more, per delivery",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        // Exactly 64 KiB: one chunk.
        yield* receive({ targets: [billing], bytes: 64 * kib });
        // One byte past it: two, to each of two destinations.
        yield* receive({ targets: [billing, audit], bytes: 64 * kib + 1 });
        // An empty body is still one.
        yield* receive({ targets: [billing], bytes: 0 });
        expect(yield* counted).toEqual([
          {
            hour: "2026-12-11T12:00:00.000Z",
            billable: 1 + 2 * 2 + 1,
            deliveries: 4,
          },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a test event counts nothing", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      yield* receive({ targets: [billing, audit], test: true });
      expect(yield* counted).toEqual([]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a held webhook counts nothing; released, it counts in the hour it was released",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const received = yield* receive({
          targets: [billing],
          verification: held,
          bytes: 100 * kib,
        });
        expect(yield* counted).toEqual([
          { hour: "2026-12-11T12:00:00.000Z", billable: 0, deliveries: 0 },
        ]);

        yield* TestClock.adjust("2 hours");
        yield* (yield* Rechecks).checkAgain(received.request.id, () =>
          Effect.succeed({ verification: verified, targets: [billing, audit] }),
        );
        expect(yield* counted).toEqual([
          { hour: "2026-12-11T12:00:00.000Z", billable: 0, deliveries: 0 },
          { hour: "2026-12-11T14:00:00.000Z", billable: 4, deliveries: 2 },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect("a held webhook released to nowhere counts once", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      const received = yield* receive({ targets: [], verification: held });
      yield* (yield* Rechecks).checkAgain(received.request.id, () =>
        Effect.succeed({ verification: verified, targets: [] }),
      );
      expect(yield* counted).toEqual([
        { hour: "2026-12-11T12:00:00.000Z", billable: 1, deliveries: 0 },
      ]);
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
        { hour: "2026-12-11T12:00:00.000Z", billable: 1, deliveries: 1 },
      ]);
    }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a delivery a replay creates counts its webhook's chunks, then",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const received = yield* receive({
          targets: [billing],
          bytes: 200 * kib,
        });
        yield* TestClock.adjust("1 hour");
        yield* (yield* Replays).replayRequest({
          id: received.request.id,
          targets: [billing, audit],
        });
        expect(yield* counted).toEqual([
          { hour: "2026-12-11T12:00:00.000Z", billable: 4, deliveries: 1 },
          { hour: "2026-12-11T13:00:00.000Z", billable: 4, deliveries: 1 },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a replay creating deliveries for a test event counts nothing",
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
