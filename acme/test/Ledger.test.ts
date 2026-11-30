/**
 * The ledger on SQLite in memory, with the committed migrations: the same
 * statements D1 runs. Events are kept before they are sent, arrivals are
 * one per attempt with repeats counted, the checker reads only what is due,
 * the list pages by `before`, the report counts by hour, and old events
 * are pruned by verdict.
 */
import { expect } from "bun:test";
import { CanaryEventId, CanaryStep } from "@durablehooks/api/Canary";
import { it } from "@durablehooks/testing/it";
import { DateTime, Duration, Effect, Option } from "effect";
import { Ledger, type NewEvent } from "../src/application/Ledger.ts";
import { Arrival } from "../src/domain/Arrival.ts";
import * as EventIds from "../src/domain/EventIds.ts";
import { deadlineOf } from "../src/domain/Plan.ts";
import { Said } from "../src/domain/Said.ts";
import { planOf, type Scenario } from "../src/domain/Scenario.ts";
import * as Schedule from "../src/domain/Schedule.ts";
import { retry } from "../src/scenarios/Retry.ts";
import { steady } from "../src/scenarios/Steady.ts";
import { at, nth, TestLedger } from "./support.ts";

const noon = at("2026-11-30T12:00:00Z");
const plus = (moment: DateTime.Utc, seconds: number) =>
  DateTime.addDuration(moment, Duration.seconds(seconds));

const eventAt = (scenario: Scenario, sentAt: DateTime.Utc, n = 0): NewEvent => {
  const plan = planOf(scenario, {
    body: "json",
    bodyHash: "aaaa",
    waits: [30],
    readApi: true,
  });
  return {
    id: EventIds.make(Schedule.minuteOf(sentAt), scenario.name, n),
    scenario: scenario.name,
    sentAt,
    deadline: deadlineOf(plan, sentAt),
    plan,
  };
};

const arrival = (attempt: number, arrivedAt: DateTime.Utc) =>
  new Arrival({
    receiver: "retry",
    deliveryId: "dlv_1",
    requestId: "req_1",
    attempt,
    arrivedAt,
    bodyHash: "aaaa",
    signatureOk: true,
    missingHeaders: ["x-acme-event"],
    hopArrived: false,
    answeredStatus: 500,
    answeredDelaySeconds: 0,
    repeats: 0,
  });

it.effect(
  "keeps an event before it is sent, and how ingest answered after",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const event = eventAt(retry, noon);
      yield* ledger.insert([event]);
      // A second tick in the same minute keeps nothing twice.
      yield* ledger.insert([event]);
      expect([
        ...(yield* ledger.existing([event.id, CanaryEventId.make("x")])),
      ]).toEqual([event.id]);
      const kept = Option.getOrThrow(yield* ledger.find(event.id));
      expect(kept.verdict).toBe("open");
      expect(kept.ingestStatus).toBeNull();
      expect(kept.plan).toEqual(event.plan);

      yield* ledger.recordSends([
        {
          id: event.id,
          ingestStatus: 200,
          ingestError: null,
          requestId: "req_1",
          deliveryIds: ["dlv_1"],
        },
      ]);
      const sent = Option.getOrThrow(yield* ledger.find(event.id));
      expect(sent.ingestStatus).toBe(200);
      expect(sent.requestId).toBe("req_1");
      expect(sent.deliveryIds).toEqual(["dlv_1"]);
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "an arrival is kept once, its repeats counted, and makes its event due",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const event = eventAt(retry, noon);
      yield* ledger.insert([event]);
      yield* ledger.save([
        {
          id: event.id,
          verdict: "open",
          finding: null,
          steps: [],
          checkedAt: plus(noon, 1),
          nextCheckAt: plus(noon, 3600),
          said: null,
          replayedAt: null,
          replayError: null,
          firstAttemptMillis: null,
          repeats: 0,
        },
      ]);
      expect(yield* ledger.due(plus(noon, 10), 10)).toHaveLength(0);

      yield* ledger.arrive(event.id, arrival(1, plus(noon, 2)));
      yield* ledger.arrive(event.id, arrival(1, plus(noon, 3)));
      yield* ledger.arrive(event.id, arrival(2, plus(noon, 40)));
      const kept = (yield* ledger.arrivals([event.id])).get(event.id) ?? [];
      expect(kept.map((one) => [one.attempt, one.repeats])).toEqual([
        [1, 1],
        [2, 0],
      ]);
      expect(kept[0]?.missingHeaders).toEqual(["x-acme-event"]);
      expect(kept[0]?.arrivedAt).toEqual(plus(noon, 2));

      const due = yield* ledger.due(plus(noon, 10), 10);
      expect(due.map((one) => one.id)).toEqual([event.id]);
    }).pipe(Effect.provide(TestLedger)),
);

it.effect("saves a check whole: steps, the API's account, the replay", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const event = eventAt(retry, noon);
    yield* ledger.insert([event]);
    const step = new CanaryStep({
      name: "Attempt 1",
      destination: "retry",
      expected: "Arrives, and is answered 500.",
      expectedFrom: noon,
      expectedBy: plus(noon, 45),
      saw: "Arrived, answered 500.",
      sawAt: plus(noon, 2),
      said: "Responded 500.",
      verdict: "right",
      finding: null,
    });
    const said = new Said({ readAt: 5, deliveries: [] });
    yield* ledger.save([
      {
        id: event.id,
        verdict: "wrong",
        finding: "Attempt 2 (retry): 94 s late.",
        steps: [step],
        checkedAt: plus(noon, 200),
        nextCheckAt: plus(noon, 200),
        said,
        replayedAt: plus(noon, 100),
        replayError: null,
        firstAttemptMillis: 2000,
        repeats: 3,
      },
    ]);
    const kept = Option.getOrThrow(yield* ledger.find(event.id));
    expect(kept.verdict).toBe("wrong");
    expect(kept.finding).toBe("Attempt 2 (retry): 94 s late.");
    expect(kept.steps).toEqual([step]);
    expect(kept.said).toEqual(said);
    expect(kept.replayedAt).toEqual(plus(noon, 100));
    expect(kept.checkedAt).toEqual(plus(noon, 200));
    // Closed: an arrival no longer makes it due.
    yield* ledger.arrive(event.id, arrival(3, plus(noon, 300)));
    expect(yield* ledger.due(plus(noon, 400), 10)).toHaveLength(0);
  }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "lists events newest first, a page at a time, narrowed as asked",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const events = Array.from({ length: 5 }, (_, minute) =>
        eventAt(minute % 2 === 0 ? steady : retry, plus(noon, minute * 60)),
      );
      yield* ledger.insert(events);
      const first = yield* ledger.list({
        limit: 2,
        before: undefined,
        scenario: undefined,
        verdict: undefined,
      });
      expect(first.events.map((one) => one.id)).toEqual([
        nth(events, 4).id,
        nth(events, 3).id,
      ]);
      expect(first.more).toBe(true);
      const second = yield* ledger.list({
        limit: 2,
        before: nth(first.events, 1).id,
        scenario: undefined,
        verdict: undefined,
      });
      expect(second.events.map((one) => one.id)).toEqual([
        nth(events, 2).id,
        nth(events, 1).id,
      ]);
      const last = yield* ledger.list({
        limit: 2,
        before: nth(second.events, 1).id,
        scenario: undefined,
        verdict: undefined,
      });
      expect(last.events.map((one) => one.id)).toEqual([nth(events, 0).id]);
      expect(last.more).toBe(false);
      const retries = yield* ledger.list({
        limit: 10,
        before: undefined,
        scenario: "retry",
        verdict: "open",
      });
      expect(retries.events.map((one) => one.id)).toEqual([
        nth(events, 3).id,
        nth(events, 1).id,
      ]);
      expect(
        (yield* ledger.list({
          limit: 10,
          before: undefined,
          scenario: undefined,
          verdict: "wrong",
        })).events,
      ).toHaveLength(0);
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "counts the window by scenario, hour and verdict, with first-attempt times",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const events = [
        eventAt(steady, at("2026-11-30T10:59:00Z")),
        eventAt(steady, at("2026-11-30T11:10:00Z")),
        eventAt(steady, at("2026-11-30T11:20:00Z")),
        eventAt(retry, at("2026-11-30T11:30:00Z")),
        eventAt(steady, at("2026-11-29T09:00:00Z")),
      ];
      yield* ledger.insert(events);
      const close = (
        index: number,
        verdict: "right" | "wrong",
        first: number,
        repeats: number,
      ) => ({
        id: nth(events, index).id,
        verdict,
        finding: null,
        steps: [],
        checkedAt: noon,
        nextCheckAt: noon,
        said: null,
        replayedAt: null,
        replayError: null,
        firstAttemptMillis: first,
        repeats,
      });
      yield* ledger.save([
        close(0, "right", 100, 0),
        close(1, "wrong", 300, 2),
        close(2, "right", 200, 0),
      ]);
      const window = yield* ledger.window(at("2026-11-29T12:00:00Z"), noon);
      const counts = window.counts
        .map(
          (count) =>
            `${count.scenario} ${DateTime.formatIso(count.hour)} ${count.verdict} ${count.count} ${count.repeats}`,
        )
        .sort();
      expect(counts).toEqual([
        "retry 2026-11-30T11:00:00.000Z open 1 0",
        "steady 2026-11-30T10:00:00.000Z right 1 0",
        "steady 2026-11-30T11:00:00.000Z right 1 0",
        "steady 2026-11-30T11:00:00.000Z wrong 1 2",
      ]);
      expect(window.firstAttemptMillis).toEqual({ median: 200, p99: 300 });
      const empty = yield* ledger.window(
        at("2026-11-01T00:00:00Z"),
        at("2026-11-02T00:00:00Z"),
      );
      expect(empty).toEqual({ counts: [], firstAttemptMillis: null });
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "prunes right events after a week and wrong ones after 90 days, with their arrivals",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const old = at("2026-11-01T12:00:00Z");
      const events = [
        eventAt(steady, old, 0),
        eventAt(steady, old, 1),
        eventAt(steady, old, 2),
        eventAt(steady, noon, 0),
      ];
      yield* ledger.insert(events);
      const close = (index: number, verdict: "right" | "wrong") => ({
        id: nth(events, index).id,
        verdict,
        finding: null,
        steps: [],
        checkedAt: noon,
        nextCheckAt: noon,
        said: null,
        replayedAt: null,
        replayError: null,
        firstAttemptMillis: null,
        repeats: 0,
      });
      yield* ledger.save([
        close(0, "right"),
        close(1, "wrong"),
        close(3, "right"),
      ]);
      yield* ledger.arrive(nth(events, 0).id, arrival(1, old));
      const minute = Schedule.minuteOf(noon);
      const pruned = yield* ledger.prune({
        rightBefore: EventIds.before(minute - 7 * 24 * 60),
        wrongBefore: EventIds.before(minute - 90 * 24 * 60),
        limit: 50,
      });
      expect(pruned).toBe(1);
      const left = yield* ledger.existing(events.map((event) => event.id));
      expect([...left].sort()).toEqual(
        [nth(events, 1).id, nth(events, 2).id, nth(events, 3).id].sort(),
      );
      expect((yield* ledger.arrivals([nth(events, 0).id])).size).toBe(0);
    }).pipe(Effect.provide(TestLedger)),
);

it.effect("remembers when it last sent and checked", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    expect(yield* ledger.heartbeat).toEqual({
      lastSentAt: null,
      lastCheckedAt: null,
    });
    yield* ledger.beat("sent", noon);
    yield* ledger.beat("sent", plus(noon, 60));
    yield* ledger.beat("checked", plus(noon, 61));
    expect(yield* ledger.heartbeat).toEqual({
      lastSentAt: plus(noon, 60),
      lastCheckedAt: plus(noon, 61),
    });
  }).pipe(Effect.provide(TestLedger)),
);
