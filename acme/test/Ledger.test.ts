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
import { sql } from "drizzle-orm";
import { DateTime, Duration, Effect, Layer, Option } from "effect";
import * as LedgerD1 from "../src/adapters/LedgerD1.ts";
import { LedgerDatabase } from "../src/adapters/LedgerDatabase.ts";
import {
  Ledger,
  type NewEvent,
  type StoredEvent,
} from "../src/application/Ledger.ts";
import { Arrival, ArrivedSignatures } from "../src/domain/Arrival.ts";
import { check } from "../src/domain/Check.ts";
import * as EventIds from "../src/domain/EventIds.ts";
import { deadlineOf } from "../src/domain/Plan.ts";
import { Said } from "../src/domain/Said.ts";
import { planOf, type Scenario } from "../src/domain/Scenario.ts";
import { replay } from "../src/scenarios/Replay.ts";
import { retry } from "../src/scenarios/Retry.ts";
import { steady } from "../src/scenarios/Steady.ts";
import { verified } from "../src/scenarios/Verified.ts";
import { at, nth, TestLedger, testDatabase } from "./support.ts";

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
    id: EventIds.make(EventIds.minuteOf(sentAt), scenario.name, `e${n}`),
    scenario: scenario.name,
    sentAt,
    deadline: deadlineOf(plan, sentAt),
    plan,
  };
};

/** Which of these events the ledger keeps. */
const keptOf = (ids: ReadonlyArray<CanaryEventId>) =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const found: Array<CanaryEventId> = [];
    for (const id of ids) {
      if (Option.isSome(yield* ledger.find(id))) {
        found.push(id);
      }
    }
    return found;
  });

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
      expect([...(yield* ledger.insert([event]))]).toEqual([event.id]);
      // Kept again under the same name: nothing is kept twice.
      expect([...(yield* ledger.insert([event]))]).toEqual([]);
      expect(yield* keptOf([event.id, CanaryEventId.make("x")])).toEqual([
        event.id,
      ]);
      const kept = Option.getOrThrow(yield* ledger.find(event.id));
      expect(kept.verdict).toBe("open");
      expect(kept.ingestStatus).toBeNull();
      expect(kept.plan).toEqual(event.plan);

      yield* ledger.recordSends([
        {
          id: event.id,
          sentAt: noon,
          ingestStatus: 200,
          ingestError: null,
          ingestAnswer: "read" as const,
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
          sentAt: event.sentAt,
          revision: 0,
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
        sentAt: event.sentAt,
        revision: 0,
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
        sentAt: nth(events, index).sentAt,
        revision: 0,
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
        sentAt: nth(events, index).sentAt,
        revision: 0,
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
      // An arrival before its event closed: after, it would open it again.
      yield* ledger.arrive(nth(events, 0).id, arrival(1, old));
      yield* ledger.save([
        { ...close(0, "right"), revision: 1 },
        close(1, "wrong"),
        close(3, "right"),
      ]);
      const minute = EventIds.minuteOf(noon);
      const pruned = yield* ledger.prune({
        rightBefore: EventIds.before(minute - 7 * 24 * 60),
        wrongBefore: EventIds.before(minute - 90 * 24 * 60),
        limit: 50,
      });
      expect(pruned).toBe(1);
      const left = yield* keptOf(events.map((event) => event.id));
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
      notes: new Map(),
    });
    yield* ledger.beat("sent", noon);
    yield* ledger.beat("sent", plus(noon, 60));
    yield* ledger.beat("checked", plus(noon, 61));
    expect(yield* ledger.heartbeat).toEqual({
      lastSentAt: plus(noon, 60),
      lastCheckedAt: plus(noon, 61),
      notes: new Map(),
    });
  }).pipe(Effect.provide(TestLedger)),
);

it.effect("keeps why a scenario is not sent, and forgets it once it is", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    yield* ledger.note(["verified", "forged"], "Not sent: why.", noon);
    expect((yield* ledger.heartbeat).notes).toEqual(
      new Map([
        ["verified", "Not sent: why."],
        ["forged", "Not sent: why."],
      ]),
    );
    yield* ledger.note(["verified", "forged"], null, plus(noon, 60));
    expect((yield* ledger.heartbeat).notes).toEqual(new Map());
  }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "keeps what an attempt's signatures came to, and an arrival without them as it was",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const event = eventAt(verified, noon);
      yield* ledger.insert([event]);
      const signatures = new ArrivedSignatures({
        providerTimestamp: 1_700_000_000,
        providerMatches: true,
        webhookId: "dlv_1",
        webhookTimestamp: 1_700_000_001,
        ours: "verifies",
        verified: "true",
      });
      yield* ledger.arrive(
        event.id,
        new Arrival({ ...arrival(1, plus(noon, 2)), signatures }),
      );
      yield* ledger.arrive(event.id, arrival(2, plus(noon, 40)));
      const kept = nth([...(yield* ledger.arrivals([event.id])).values()], 0);
      const byAttempt = new Map(kept.map((one) => [one.attempt, one]));
      expect(byAttempt.get(1)?.signatures).toEqual(signatures);
      expect(byAttempt.get(2)?.signatures).toBeUndefined();
    }).pipe(Effect.provide(TestLedger)),
);

/** A check of an event, saved with the revision it read. */
const checkOf = (
  event: NewEvent,
  revision: number,
  verdict: "open" | "right" | "wrong",
  checkedAt: DateTime.Utc,
) => ({
  id: event.id,
  sentAt: event.sentAt,
  revision,
  verdict,
  finding: verdict === "wrong" ? "Attempt 1 (retry): never arrived." : null,
  steps: [],
  checkedAt,
  nextCheckAt: plus(checkedAt, 3600),
  said: null,
  replayedAt: null,
  replayError: null,
  firstAttemptMillis: null,
  repeats: 0,
});

it.effect("an event is kept by one call only, and says so", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const event = eventAt(retry, noon);
    const other = eventAt(steady, noon);
    expect([...(yield* ledger.insert([event]))]).toEqual([event.id]);
    // Kept again with a new one: only the new one is this call's to send.
    expect([...(yield* ledger.insert([event, other]))]).toEqual([other.id]);
  }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "an attempt that arrives while a check runs is not lost: the check is not saved over it",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const event = eventAt(retry, noon);
      yield* ledger.insert([event]);
      const [read] = yield* ledger.due(plus(noon, 10), 10);
      expect(read?.revision).toBe(0);
      // It arrives after the check read the event and its arrivals.
      yield* ledger.arrive(event.id, arrival(1, plus(noon, 11)));
      yield* ledger.save([checkOf(event, 0, "right", plus(noon, 10))]);
      const kept = Option.getOrThrow(yield* ledger.find(event.id));
      expect(kept.verdict).toBe("open");
      expect(kept.checkedAt).toBeNull();
      // And it is due at once, to be checked with the attempt.
      expect(
        (yield* ledger.due(plus(noon, 12), 10)).map((one) => one.id),
      ).toEqual([event.id]);
      // A check that read it with the attempt is saved.
      yield* ledger.save([checkOf(event, 1, "right", plus(noon, 12))]);
      expect(Option.getOrThrow(yield* ledger.find(event.id)).verdict).toBe(
        "right",
      );
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "a check that read an older revision never overwrites a verdict, but keeps a replay it made, and opens a right event again to judge it",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const event = eventAt(retry, noon);
      yield* ledger.insert([event]);
      yield* ledger.save([checkOf(event, 0, "right", plus(noon, 10))]);
      // A check that overlapped it, and read the event as it was.
      yield* ledger.save([
        {
          ...checkOf(event, 0, "wrong", plus(noon, 11)),
          replayedAt: plus(noon, 11),
        },
      ]);
      const kept = Option.getOrThrow(yield* ledger.find(event.id));
      // Its verdict is not saved; the replay it kept is judged next.
      expect(kept.verdict).toBe("open");
      expect(kept.finding).toBeNull();
      expect(kept.checkedAt).toEqual(plus(noon, 10));
      expect(kept.revision).toBe(2);
      expect(
        (yield* ledger.due(plus(noon, 11), 10)).map((one) => one.id),
      ).toEqual([event.id]);
      // The replay was made: it is never asked for again.
      expect(kept.replayedAt).toEqual(plus(noon, 11));
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "an attempt after an event came out right opens it again; after wrong it stays wrong",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const right = eventAt(retry, noon, 0);
      const wrong = eventAt(retry, noon, 1);
      yield* ledger.insert([right, wrong]);
      yield* ledger.save([
        checkOf(right, 0, "right", plus(noon, 60)),
        checkOf(wrong, 0, "wrong", plus(noon, 60)),
      ]);
      expect(yield* ledger.due(plus(noon, 120), 10)).toHaveLength(0);
      yield* ledger.arrive(right.id, arrival(2, plus(noon, 300)));
      yield* ledger.arrive(wrong.id, arrival(2, plus(noon, 300)));
      const due = yield* ledger.due(plus(noon, 300), 10);
      expect(due.map((one) => [one.id, one.verdict])).toEqual([
        [right.id, "open"],
      ]);
      expect(Option.getOrThrow(yield* ledger.find(wrong.id)).verdict).toBe(
        "wrong",
      );
    }).pipe(Effect.provide(TestLedger)),
);

it.effect("an arrival for an event no longer kept is not kept either", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const event = eventAt(retry, noon);
    yield* ledger.arrive(event.id, arrival(1, plus(noon, 2)));
    expect((yield* ledger.arrivals([event.id])).size).toBe(0);
  }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "an event kept and never answered is forgotten only as it was read, never with an answer or an arrival",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const event = eventAt(steady, noon);
      const arrived = eventAt(steady, noon, 1);
      const answered = eventAt(steady, noon, 2);
      yield* ledger.insert([event, arrived, answered]);
      yield* ledger.arrive(arrived.id, arrival(1, plus(noon, 5)));
      yield* ledger.recordSends([
        {
          id: answered.id,
          sentAt: noon,
          ingestStatus: 200,
          ingestError: null,
          ingestAnswer: "read" as const,
          requestId: "req_1",
          deliveryIds: ["dlv_1"],
        },
      ]);
      // Not as it was read: another keeping of the same id.
      yield* ledger.forget([{ id: event.id, sentAt: plus(noon, 120) }]);
      // With an arrival or an answer: it was sent.
      yield* ledger.forget([
        { id: arrived.id, sentAt: noon },
        { id: answered.id, sentAt: noon },
      ]);
      expect(
        [...(yield* keptOf([event.id, arrived.id, answered.id]))].sort(),
      ).toEqual([event.id, arrived.id, answered.id].sort());
      yield* ledger.forget([{ id: event.id, sentAt: noon }]);
      expect(Option.isNone(yield* ledger.find(event.id))).toBe(true);
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "an answer is kept only over the keeping it answers, not over the same id kept again",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const first = eventAt(steady, noon);
      yield* ledger.insert([first]);
      // Forgotten unsent, and kept again under the same name.
      yield* ledger.forget([{ id: first.id, sentAt: noon }]);
      const later = plus(noon, 60);
      yield* ledger.insert([
        { ...first, sentAt: later, deadline: plus(later, 600) },
      ]);
      const answer = (sentAt: DateTime.Utc, requestId: string) => ({
        id: first.id,
        sentAt,
        ingestStatus: 200,
        ingestError: null,
        ingestAnswer: "read" as const,
        requestId,
        deliveryIds: [],
      });
      yield* ledger.recordSends([answer(noon, "req_old")]);
      expect(Option.getOrThrow(yield* ledger.find(first.id)).requestId).toBe(
        null,
      );
      yield* ledger.recordSends([answer(later, "req_new")]);
      expect(Option.getOrThrow(yield* ledger.find(first.id)).requestId).toBe(
        "req_new",
      );
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "an arrival advances its event in the statement that keeps it: a check saved right after is not saved over it",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const db = yield* LedgerDatabase;
      const event = eventAt(retry, noon);
      yield* ledger.insert([event]);
      const [read] = yield* ledger.due(plus(noon, 10), 10);
      expect(read?.revision).toBe(0);
      // The arrival's one statement, and nothing after it: a check saved
      // next finds its event already moved on.
      yield* db.run(
        sql`insert into arrivals (event_id, receiver, delivery_id, attempt, arrived_at, body_hash,
            signature_ok, missing_headers, hop_arrived, answered_status, answered_delay_seconds)
          values (${event.id}, 'retry', 'dlv_1', 1, ${DateTime.toEpochMillis(plus(noon, 11))}, 'aaaa',
            1, '[]', 0, 500, 0)`,
      );
      yield* ledger.save([checkOf(event, 0, "wrong", plus(noon, 12))]);
      const kept = Option.getOrThrow(yield* ledger.find(event.id));
      expect(kept.verdict).toBe("open");
      expect(kept.revision).toBe(1);
      expect(
        (yield* ledger.due(plus(noon, 12), 10)).map((one) => one.id),
      ).toEqual([event.id]);

      // A repeat counted is the same: it opens an event that came out right.
      yield* ledger.save([checkOf(event, 1, "right", plus(noon, 13))]);
      expect(Option.getOrThrow(yield* ledger.find(event.id)).verdict).toBe(
        "right",
      );
      yield* db.run(
        sql`update arrivals set repeats = repeats + 1 where event_id = ${event.id}`,
      );
      const repeated = Option.getOrThrow(yield* ledger.find(event.id));
      expect([repeated.verdict, repeated.revision]).toEqual(["open", 3]);
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "a check of an event is never saved over another event of the same id",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const first = eventAt(steady, noon);
      yield* ledger.insert([first]);
      const [read] = yield* ledger.due(plus(noon, 10), 10);
      expect(read?.sentAt).toEqual(noon);
      // Forgotten, and kept again under the same name.
      yield* ledger.forget([{ id: first.id, sentAt: noon }]);
      const again = {
        ...first,
        sentAt: plus(noon, 120),
        deadline: plus(noon, 720),
      };
      yield* ledger.insert([again]);
      yield* ledger.save([checkOf(first, 0, "wrong", plus(noon, 130))]);
      const kept = Option.getOrThrow(yield* ledger.find(first.id));
      expect(kept.sentAt).toEqual(plus(noon, 120));
      expect(kept.verdict).toBe("open");
      expect(kept.checkedAt).toBeNull();
      expect(kept.revision).toBe(0);
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "a replay kept by a check that read an older revision counts the revision up: a check that read it before is not saved over it",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const event = eventAt(retry, noon);
      yield* ledger.insert([event]);
      yield* ledger.arrive(event.id, arrival(1, plus(noon, 2)));
      // Read before the replay was kept, with the arrival: revision 1.
      const [before] = yield* ledger.due(plus(noon, 10), 10);
      expect(before?.revision).toBe(1);
      // A check that read revision 0 keeps the replay it made.
      yield* ledger.save([
        {
          ...checkOf(event, 0, "open", plus(noon, 11)),
          replayedAt: plus(noon, 11),
        },
      ]);
      const replayed = Option.getOrThrow(yield* ledger.find(event.id));
      expect(replayed.replayedAt).toEqual(plus(noon, 11));
      expect(replayed.revision).toBe(2);
      // The check that read it unreplayed is not saved: it reads it again.
      yield* ledger.save([checkOf(event, 1, "wrong", plus(noon, 12))]);
      const kept = Option.getOrThrow(yield* ledger.find(event.id));
      expect(kept.verdict).toBe("open");
      expect(kept.replayedAt).toEqual(plus(noon, 11));
      expect(
        (yield* ledger.due(plus(noon, 12), 10)).map((one) => one.id),
      ).toEqual([event.id]);
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "a replay is claimed by one check only, as it read the event, and never again, whatever the check saves",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const event = eventAt(retry, noon);
      yield* ledger.insert([event]);
      const claim = (revision: number, seconds: number) =>
        ledger.claimReplay({
          id: event.id,
          sentAt: noon,
          revision,
          at: plus(noon, seconds),
        });
      const won = yield* claim(0, 10);
      expect(Option.getOrThrow(won)).toBe(1);
      // A second check, that read the same revision: not its to ask for.
      expect(Option.isNone(yield* claim(0, 10))).toBe(true);
      expect(Option.isNone(yield* claim(1, 10))).toBe(true);
      expect(
        Option.getOrThrow(yield* ledger.find(event.id)).replayClaimedAt,
      ).toEqual(plus(noon, 10));
      // Its outcome not known (no answer, or a 5xx): the check saves with
      // no outcome, and the claim stays.
      yield* ledger.save([checkOf(event, 1, "open", plus(noon, 11))]);
      const unknown = Option.getOrThrow(yield* ledger.find(event.id));
      expect(unknown.replayClaimedAt).toEqual(plus(noon, 10));
      expect(unknown.revision).toBe(2);
      expect(Option.isNone(yield* claim(2, 70))).toBe(true);
      // Once made, never claimed again either.
      yield* ledger.save([
        {
          ...checkOf(event, 2, "open", plus(noon, 71)),
          replayedAt: plus(noon, 70),
        },
      ]);
      const made = Option.getOrThrow(yield* ledger.find(event.id));
      expect(Option.isNone(yield* claim(made.revision, 130))).toBe(true);
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "pruning is one statement: what it picks is what it deletes, with its arrivals, and an event opened again is kept",
  () => {
    // Every statement the database executes, as it executes it.
    const executed: Array<string> = [];
    let counting = false;
    const counted = testDatabase((statement) => {
      if (counting) {
        executed.push(statement);
      }
    });
    return Effect.gen(function* () {
      const ledger = yield* Ledger;
      const old = at("2026-11-01T12:00:00Z");
      const pruned = eventAt(steady, old, 0);
      const reopened = eventAt(steady, old, 1);
      yield* ledger.insert([pruned, reopened]);
      yield* ledger.arrive(pruned.id, arrival(1, old));
      yield* ledger.arrive(reopened.id, arrival(1, old));
      yield* ledger.save([
        checkOf(pruned, 1, "right", old),
        checkOf(reopened, 1, "right", old),
      ]);
      // An attempt arrives for one before the prune: it is open again.
      yield* ledger.arrive(reopened.id, arrival(2, plus(old, 60)));
      counting = true;
      const count = yield* ledger.prune({
        rightBefore: EventIds.before(EventIds.minuteOf(noon) - 7 * 24 * 60),
        wrongBefore: EventIds.before(EventIds.minuteOf(noon) - 90 * 24 * 60),
        limit: 50,
      });
      counting = false;
      expect(executed).toHaveLength(1);
      expect(executed[0]).toMatch(/^delete from events/);
      expect(count).toBe(1);
      expect(Option.isNone(yield* ledger.find(pruned.id))).toBe(true);
      expect((yield* ledger.arrivals([pruned.id])).size).toBe(0);
      expect(Option.getOrThrow(yield* ledger.find(reopened.id)).verdict).toBe(
        "open",
      );
      expect(
        (yield* ledger.arrivals([reopened.id])).get(reopened.id),
      ).toHaveLength(2);
    }).pipe(Effect.provide(LedgerD1.layer.pipe(Layer.provide(counted))));
  },
);

/** What the checker gives the check of an event as it is kept. */
const judged = (
  stored: StoredEvent,
  arrivals: ReadonlyArray<Arrival>,
  now: DateTime.Utc,
) =>
  check({
    event: {
      sentAt: stored.sentAt,
      deadline: stored.deadline,
      plan: stored.plan,
      ingestStatus: stored.ingestStatus,
      ingestError: stored.ingestError,
      ingestAnswer: stored.ingestAnswer,
      requestId: stored.requestId,
      deliveryIds: stored.deliveryIds,
      replayedAt: stored.replayedAt,
      replayClaimedAt: stored.replayClaimedAt,
      replayError: stored.replayError,
    },
    arrivals,
    said: stored.said,
    now,
  });

/** An unsampled event of `scenario`, and its first attempt, answered 200. */
const unsampled = (scenario: Scenario, n = 0) => {
  const plan = planOf(scenario, {
    body: "json",
    bodyHash: "aaaa",
    waits: [30],
    readApi: false,
  });
  const event: NewEvent = {
    id: EventIds.make(EventIds.minuteOf(noon), scenario.name, `e${n}`),
    scenario: scenario.name,
    sentAt: noon,
    deadline: deadlineOf(plan, noon),
    plan,
  };
  const first = new Arrival({
    ...arrival(1, plus(noon, 2)),
    receiver: scenario.name,
    missingHeaders: [],
    answeredStatus: 200,
  });
  return { event, first };
};

it.effect(
  "ingest's answer recorded after its event came out right opens it again: a malformed 200 is judged wrong, a good one right again",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const malformed = unsampled(steady, 0);
      const good = unsampled(steady, 1);
      yield* ledger.insert([malformed.event, good.event]);
      for (const { event, first } of [malformed, good]) {
        yield* ledger.arrive(event.id, first);
        // Checked on its attempt, before ingest's answer was recorded.
        const read = Option.getOrThrow(yield* ledger.find(event.id));
        expect(read.ingestStatus).toBeNull();
        const result = judged(read, [first], plus(noon, 10));
        expect(result.verdict).toBe("right");
        yield* ledger.save([
          { ...checkOf(event, read.revision, "right", plus(noon, 10)) },
        ]);
      }
      expect(yield* ledger.due(plus(noon, 11), 10)).toHaveLength(0);

      yield* ledger.recordSends([
        {
          id: malformed.event.id,
          sentAt: noon,
          ingestStatus: 200,
          ingestError: "its answer was not the request it stored",
          ingestAnswer: "malformed" as const,
          requestId: null,
          deliveryIds: null,
        },
        {
          id: good.event.id,
          sentAt: noon,
          ingestStatus: 200,
          ingestError: null,
          ingestAnswer: "read" as const,
          requestId: "req_1",
          deliveryIds: ["dlv_1"],
        },
      ]);
      const due = yield* ledger.due(plus(noon, 11), 10);
      expect(due.map((one) => one.verdict)).toEqual(["open", "open"]);
      expect(due.map((one) => one.id).sort()).toEqual(
        [malformed.event.id, good.event.id].sort(),
      );

      const wrong = judged(
        Option.getOrThrow(yield* ledger.find(malformed.event.id)),
        [malformed.first],
        plus(noon, 12),
      );
      expect(wrong.verdict).toBe("wrong");
      expect(wrong.finding).toBe(
        "Sent: ingest answered 200 without the request it stored.",
      );
      const right = judged(
        Option.getOrThrow(yield* ledger.find(good.event.id)),
        [good.first],
        plus(noon, 12),
      );
      expect(right.verdict).toBe("right");
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "a replay refusal saved after another check closed its event right opens it again, to be judged, and the claim stays",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const { event, first } = unsampled(replay);
      yield* ledger.insert([event]);
      yield* ledger.recordSends([
        {
          id: event.id,
          sentAt: noon,
          ingestStatus: 200,
          ingestError: null,
          ingestAnswer: "read" as const,
          requestId: "req_1",
          deliveryIds: ["dlv_1"],
        },
      ]);
      yield* ledger.arrive(event.id, first);
      const read = Option.getOrThrow(yield* ledger.find(event.id));
      const claimed = Option.getOrThrow(
        yield* ledger.claimReplay({
          id: event.id,
          sentAt: noon,
          revision: read.revision,
          at: plus(noon, 30),
        }),
      );
      // An overlapping check read the claim and closed the event first.
      yield* ledger.save([checkOf(event, claimed, "right", plus(noon, 31))]);
      // Then the refusal comes back, saved over what its check read.
      yield* ledger.save([
        {
          ...checkOf(event, claimed, "wrong", plus(noon, 32)),
          replayError: "You do not have access to this environment.",
        },
      ]);
      const kept = Option.getOrThrow(yield* ledger.find(event.id));
      expect(kept.verdict).toBe("open");
      expect(kept.replayError).toBe(
        "You do not have access to this environment.",
      );
      expect(kept.replayClaimedAt).toEqual(plus(noon, 30));
      expect(
        (yield* ledger.due(plus(noon, 32), 10)).map((one) => one.id),
      ).toEqual([event.id]);
      // Never asked for again.
      expect(
        Option.isNone(
          yield* ledger.claimReplay({
            id: event.id,
            sentAt: noon,
            revision: kept.revision,
            at: plus(noon, 33),
          }),
        ),
      ).toBe(true);
      const result = judged(kept, [first], plus(noon, 33));
      expect(result.verdict).toBe("wrong");
      expect(result.finding).toBe("Replay (replay): the replay was refused.");
      expect(result.needsReplay).toBeNull();
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "the API's account saved after its event came out right opens it again, if it is newer than the one kept",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const event = eventAt(retry, noon);
      yield* ledger.insert([event]);
      yield* ledger.save([
        {
          ...checkOf(event, 0, "right", plus(noon, 10)),
          said: new Said({ readAt: 2000, deliveries: [] }),
        },
      ]);
      // An older account, from a check that overlapped: nothing to judge.
      yield* ledger.save([
        {
          ...checkOf(event, 0, "right", plus(noon, 11)),
          said: new Said({ readAt: 1000, deliveries: [] }),
        },
      ]);
      expect(Option.getOrThrow(yield* ledger.find(event.id)).verdict).toBe(
        "right",
      );
      // A newer one, which the verdict did not see: judged next.
      const newer = new Said({ readAt: 3000, deliveries: [] });
      yield* ledger.save([
        { ...checkOf(event, 0, "wrong", plus(noon, 12)), said: newer },
      ]);
      const kept = Option.getOrThrow(yield* ledger.find(event.id));
      expect(kept.verdict).toBe("open");
      expect(kept.said).toEqual(newer);
      expect(
        (yield* ledger.due(plus(noon, 12), 10)).map((one) => one.id),
      ).toEqual([event.id]);
    }).pipe(Effect.provide(TestLedger)),
);

it.effect(
  "a stale check's newer account on an open event counts its revision up and makes it due, so a check that read it without that account is not saved",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const event = eventAt(retry, noon);
      yield* ledger.insert([event]);
      // A check saves an account read at 1000, and the event stays open.
      yield* ledger.save([
        {
          ...checkOf(event, 0, "open", plus(noon, 10)),
          said: new Said({ readAt: 1000, deliveries: [] }),
        },
      ]);
      const read = Option.getOrThrow(yield* ledger.find(event.id));
      expect(read.revision).toBe(1);
      // A check that overlapped it saves a newer account: its verdict is
      // not saved, but the account is, and it is a change a check reads.
      const newer = new Said({ readAt: 2000, deliveries: [] });
      yield* ledger.save([
        { ...checkOf(event, 0, "right", plus(noon, 11)), said: newer },
      ]);
      const after = Option.getOrThrow(yield* ledger.find(event.id));
      expect(after.verdict).toBe("open");
      expect(after.said).toEqual(newer);
      expect(after.revision).toBe(2);
      expect(
        (yield* ledger.due(plus(noon, 11), 10)).map((one) => one.id),
      ).toEqual([event.id]);
      // The check that read the event before that account is not saved.
      yield* ledger.save([
        checkOf(event, read.revision, "wrong", plus(noon, 12)),
      ]);
      const kept = Option.getOrThrow(yield* ledger.find(event.id));
      expect(kept.verdict).toBe("open");
      expect(kept.said).toEqual(newer);
      // An older or equal account from a stale check changes nothing.
      for (const readAt of [1500, 2000]) {
        yield* ledger.save([
          {
            ...checkOf(event, 0, "right", plus(noon, 13)),
            said: new Said({ readAt, deliveries: [] }),
          },
        ]);
        const same = Option.getOrThrow(yield* ledger.find(event.id));
        expect(same.revision).toBe(2);
        expect(same.said).toEqual(newer);
      }
      // A current check saving the account it read is saved as ever.
      yield* ledger.save([
        {
          ...checkOf(event, 2, "right", plus(noon, 14)),
          said: new Said({ readAt: 3000, deliveries: [] }),
        },
      ]);
      const saved = Option.getOrThrow(yield* ledger.find(event.id));
      expect(saved.verdict).toBe("right");
      expect(saved.revision).toBe(3);
    }).pipe(Effect.provide(TestLedger)),
);
