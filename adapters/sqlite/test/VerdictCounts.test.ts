/**
 * What verdicts count, run for real against SQLite in memory: a held
 * webhook in the overview's figures and chart beside the ones it already
 * had, each source's verdicts over a day and its last failure, and the
 * usage meter, on which a held webhook is rejected and not a request.
 * Also that a paused environment refuses before anything else is done.
 */
import { describe, expect } from "bun:test";
import { ActivityOverview } from "@durablehooks/delivery/application/ActivityOverview";
import { Pauses } from "@durablehooks/delivery/application/Pauses";
import { Requests } from "@durablehooks/delivery/application/Requests";
import type { DeliveryTarget } from "@durablehooks/delivery/domain/Delivery";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { it } from "@durablehooks/testing/it";
import { asc } from "drizzle-orm";
import { DateTime, Effect, Exit } from "effect";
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

const noon = Date.UTC(2026, 11, 1, 12, 0, 0);
const body = new TextEncoder().encode('{"type":"invoice.paid"}');

const check = { steps: [], verdict: { _tag: "Failed" } };

const verified = new Verification({
  status: "verified",
  mode: "enforce",
  reason: null,
  scheme: "stripe",
  check,
});

const failed = (mode: "enforce" | "report", reason = "NoMatch") =>
  new Verification({ status: "failed", mode, reason, scheme: "stripe", check });

/** Receives one webhook from a source with a verdict, a second apart. */
const receive = (source: string, verification: Verification | null) =>
  Effect.gen(function* () {
    const requests = yield* Requests;
    const received = yield* requests.receive(
      receiveInput({
        path: `/${source}`,
        source,
        targets: [billing],
        verification,
        body,
      }),
    );
    yield* TestClock.adjust("1 second");
    return received;
  });

describe("Held webhooks in the overview", () => {
  it.effect(
    "a held webhook is received and held; verified and unchecked ones are received alone",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        yield* receive("stripe", verified);
        yield* receive("stripe", failed("enforce"));
        yield* receive("stripe", failed("report"));
        yield* receive("linear", null);
        yield* TestClock.adjust("2 hours");
        yield* receive("stripe", failed("enforce"));

        const day = yield* (yield* ActivityOverview).over("24h");

        // Received stays every webhook stored; held is a part of it.
        expect(day.received).toBe(5);
        expect(day.held).toBe(2);
        expect(
          day.steps
            .filter((step) => step.held > 0)
            .map((step) => [DateTime.formatIso(step.at), step.held]),
        ).toEqual([
          ["2026-12-01T12:00:00.000Z", 1],
          ["2026-12-01T14:00:00.000Z", 1],
        ]);
        expect(
          day.sources.map((source) => [
            source.source,
            source.received,
            source.held,
          ]),
        ).toEqual([
          ["stripe", 4, 2],
          ["linear", 1, 0],
        ]);
        // Nothing was delivered or failed: the figures that were there
        // before keep their meaning.
        expect(day.delivered).toBe(0);
        expect(day.failed).toBe(0);
        // The held ones were given no delivery; the others one each.
        expect(day.pending).toBe(3);
      }).pipe(Effect.provide(TestLayer)),
  );
});

describe("A source's verdicts over a day", () => {
  it.effect(
    "counts each verdict by source, names the sources asked about, and says when each last failed",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        yield* receive("stripe", verified);
        yield* receive("stripe", verified);
        yield* receive("stripe", failed("report", "TimestampOutside"));
        const last = yield* receive("stripe", failed("enforce"));
        yield* receive("stripe", null);
        yield* receive("linear", null);

        const verdicts = yield* (yield* ActivityOverview).verdicts([
          "github",
          "stripe",
        ]);

        expect(DateTime.formatIso(verdicts.until)).toBe(
          "2026-12-01T13:00:00.000Z",
        );
        expect(verdicts.sources).toEqual([
          {
            source: "github",
            received: 0,
            verified: 0,
            failed: 0,
            held: 0,
            unchecked: 0,
            lastFailure: null,
            heldNow: { count: 0, more: false },
            heldFromSender: { count: 0, more: false },
          },
          {
            source: "linear",
            received: 1,
            verified: 0,
            failed: 0,
            held: 0,
            unchecked: 1,
            lastFailure: null,
            heldNow: { count: 0, more: false },
            heldFromSender: { count: 0, more: false },
          },
          {
            source: "stripe",
            received: 5,
            verified: 2,
            failed: 2,
            held: 1,
            unchecked: 1,
            lastFailure: {
              requestId: last.request.id,
              at: last.request.receivedAt,
              reason: "NoMatch",
              held: true,
            },
            heldNow: { count: 1, more: false },
            heldFromSender: { count: 1, more: false },
          },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "a failure before the day is still the last one; its counts are not in the day",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        const old = yield* receive("stripe", failed("report", "NoSecret"));
        yield* TestClock.adjust("3 days");
        yield* receive("stripe", verified);

        const verdicts = yield* (yield* ActivityOverview).verdicts([]);

        expect(verdicts.sources).toHaveLength(1);
        expect(verdicts.sources[0]).toMatchObject({
          source: "stripe",
          received: 1,
          verified: 1,
          failed: 0,
          lastFailure: {
            requestId: old.request.id,
            reason: "NoSecret",
            held: false,
          },
        });
      }).pipe(Effect.provide(TestLayer)),
  );

  it.effect(
    "sources only seen are listed up to fifty, the busiest first, and the rest only counted; named ones always",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        // Anybody can post to any name: 55 a sender chose, one of them
        // busier than the rest, and a quiet one routing names.
        for (let index = 1; index <= 55; index++) {
          yield* receive(`a${index}`, null);
        }
        yield* receive("a55", null);
        yield* receive("a55", failed("enforce"));

        const verdicts = yield* (yield* ActivityOverview).verdicts([
          "stripe",
          "a3",
        ]);
        const names = verdicts.sources.map((entry) => entry.source);

        // The two named, and fifty of the 54 others.
        expect(names).toHaveLength(52);
        expect(verdicts.unlisted).toBe(4);
        expect(names).toContain("stripe");
        expect(names).toContain("a3");
        // The busiest is among them, with its last failure and held count.
        expect(
          verdicts.sources.find((entry) => entry.source === "a55"),
        ).toMatchObject({
          received: 3,
          heldNow: { count: 1, more: false },
          lastFailure: { reason: "NoMatch", held: true },
        });
        // Still by name.
        expect([...names].sort()).toEqual(names);
      }).pipe(Effect.provide(TestLayer)),
  );
});

describe("Held webhooks on the usage meter", () => {
  it.effect(
    "a held webhook is rejected, not a request; one failed under report is a request",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(noon);
        yield* receive("stripe", failed("enforce"));
        yield* receive("stripe", failed("report"));
        yield* receive("stripe", verified);

        const db = yield* Database;
        const rows = yield* db
          .select()
          .from(usageHours)
          .orderBy(asc(usageHours.hour));

        expect(
          rows.map((row) => ({
            requests: row.requests,
            requestBytes: row.requestBytes,
            requestsRejected: row.requestsRejected,
            version: row.version,
          })),
        ).toEqual([
          {
            requests: 2,
            requestBytes: 2 * body.byteLength,
            requestsRejected: 1,
            version: 3,
          },
        ]);
      }).pipe(Effect.provide(TestLayer)),
  );
});

describe("A paused environment", () => {
  it.effect("is not accepting, and accepts again once resumed", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(noon);
      const requests = yield* Requests;
      const pauses = yield* Pauses;

      yield* requests.accepting({ test: false });
      yield* pauses.pause;
      const refused = yield* Effect.exit(requests.accepting({ test: false }));
      yield* pauses.resume;

      expect(Exit.isFailure(refused)).toBe(true);
      expect(JSON.stringify(refused)).toContain("EnvironmentPaused");
      yield* requests.accepting({ test: false });
    }).pipe(Effect.provide(TestLayer)),
  );
});
