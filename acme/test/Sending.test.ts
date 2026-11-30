/**
 * Sending, when ticks overlap or stop midway, against the model of the
 * service on a `TestClock`. Two ticks at once send each event once. An
 * event kept and never recorded as sent is never blamed on the service:
 * judged on what arrived if anything did, sent by a later tick if it is
 * still due, deleted once it is not. And a tick whose sending fails still
 * checks.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  Layer,
  Option,
  Redacted,
  Ref,
} from "effect";
import { TestClock } from "effect/testing";
import * as Budget from "../src/application/Budget.ts";
import * as Checker from "../src/application/Checker.ts";
import { Ledger, LedgerError } from "../src/application/Ledger.ts";
import * as Tick from "../src/application/Tick.ts";
import * as EventIds from "../src/domain/EventIds.ts";
import { deadlineOf } from "../src/domain/Plan.ts";
import { planOf } from "../src/domain/Scenario.ts";
import * as Schedule from "../src/domain/Schedule.ts";
import { Scenarios } from "../src/scenarios/Scenarios.ts";
import { steady } from "../src/scenarios/Steady.ts";
import { at } from "./support.ts";
import { worldOf } from "./World.ts";

const noon = at("2026-11-30T12:00:00Z");

/** Moves the clock, a second at a time, so the model's attempts land on time. */
const pass = (seconds: number) =>
  Effect.gen(function* () {
    for (let elapsed = 0; elapsed < seconds; elapsed++) {
      yield* TestClock.adjust("1 second");
    }
  });

const all = Effect.gen(function* () {
  const ledger = yield* Ledger;
  return (yield* ledger.list({
    limit: 100,
    before: undefined,
    scenario: undefined,
    verdict: undefined,
  })).events;
});

const checkFor = (seconds: number) =>
  Effect.gen(function* () {
    for (let elapsed = 0; elapsed < seconds; elapsed += 5) {
      yield* Checker.run(yield* DateTime.now, yield* Budget.make(40));
      yield* pass(5);
    }
  });

/** A steady event kept at `sentAt` by a tick that then stopped. */
const reserved = (sentAt: DateTime.Utc, n: number) => {
  const plan = planOf(steady, {
    body: "json",
    bodyHash: "",
    waits: [1, 1],
    readApi: false,
  });
  return {
    id: EventIds.make(Schedule.minuteOf(sentAt), steady.name, n),
    scenario: steady.name,
    sentAt,
    deadline: deadlineOf(plan, sentAt),
    plan,
  };
};

it.effect(
  "two ticks at once send each event once",
  () => {
    let sends = 0;
    // Both ticks read what is kept before either keeps anything.
    const meeting = Layer.effect(
      Ledger,
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        const readers = yield* Ref.make(0);
        const both = yield* Deferred.make<void>();
        return Ledger.of({
          ...ledger,
          existing: (ids) =>
            Effect.gen(function* () {
              const found = yield* ledger.existing(ids);
              if ((yield* Ref.updateAndGet(readers, (n) => n + 1)) === 2) {
                yield* Deferred.succeed(both, undefined);
              }
              yield* Deferred.await(both);
              return found;
            }),
        });
      }),
    );
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      const now = yield* DateTime.now;
      const [first, second] = yield* Effect.all(
        [Tick.run(now), Tick.run(now)],
        { concurrency: 2 },
      );
      const events = yield* all;
      expect(events.length).toBeGreaterThan(0);
      expect(first.sent + second.sent).toBe(events.length);
      expect(sends).toBe(events.length);
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [1, 1],
          volume: 1,
          ledger: meeting,
          onSend: () => {
            sends++;
          },
        }),
      ),
      Effect.provideService(Scenarios, [steady]),
    );
  },
  { timeout: 30_000 },
);

it.effect(
  "kept and never sent, still due: a later tick sends it as its own, once its tick is surely over",
  () => {
    let sends = 0;
    return Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      // Two ticks that stopped after keeping an event: one long enough ago,
      // one that may still be sending it.
      const old = reserved(noon, 0);
      const recent = reserved(
        DateTime.addDuration(noon, Duration.seconds(65)),
        0,
      );
      yield* ledger.insert([old, recent]);
      yield* pass(95);
      const now = yield* DateTime.now;
      yield* Tick.run(now);

      const sent = Option.getOrThrow(yield* ledger.find(old.id));
      expect(sent.sentAt).toEqual(now);
      expect(sent.deadline).toEqual(deadlineOf(sent.plan, now));
      expect(sent.ingestStatus).toBe(200);
      const waiting = Option.getOrThrow(yield* ledger.find(recent.id));
      expect(waiting.sentAt).toEqual(recent.sentAt);
      expect(waiting.ingestStatus).toBeNull();

      // Judged from when this tick sent it: delivered at once, right.
      yield* checkFor(60);
      expect(Option.getOrThrow(yield* ledger.find(old.id)).verdict).toBe(
        "right",
      );
      // Each sent once: what was due this minute, and the one taken over.
      expect(sends).toBe((yield* all).length - 1);
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [1, 1],
          volume: 1,
          onSend: () => {
            sends++;
          },
        }),
      ),
      Effect.provideService(Scenarios, [steady]),
    );
  },
  { timeout: 30_000 },
);

it.effect(
  "kept and never sent, no longer due: deleted, never judged",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      const lost = reserved(noon, 0);
      yield* ledger.insert([lost]);
      // Still within the catch-up window: kept, open, not wrong.
      yield* pass(150);
      yield* Checker.run(yield* DateTime.now, yield* Budget.make(40));
      const open = Option.getOrThrow(yield* ledger.find(lost.id));
      expect(open.verdict).toBe("open");
      expect(open.finding).toBeNull();
      // Its minute has left every tick's window: nobody will send it.
      yield* pass(60);
      yield* Checker.run(yield* DateTime.now, yield* Budget.make(40));
      expect(Option.isNone(yield* ledger.find(lost.id))).toBe(true);
    }).pipe(
      Effect.provide(worldOf({ waits: [1, 1], volume: 1 })),
      Effect.provideService(Scenarios, [steady]),
    ),
  { timeout: 30_000 },
);

it.effect(
  "a tick whose sending fails still checks; what it sent is judged on what arrived",
  () => {
    let failing = true;
    const recording = Layer.effect(
      Ledger,
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        return Ledger.of({
          ...ledger,
          recordSends: (sends) =>
            failing
              ? Effect.fail(
                  new LedgerError({
                    operation: "Ledger.recordSends",
                    message: "D1 is down",
                  }),
                )
              : ledger.recordSends(sends),
        });
      }),
    );
    return Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      const first = yield* Tick.run(yield* DateTime.now);
      expect(first.sent).toBe(0);
      expect(first.sendFailed).toBe("Ledger.recordSends: D1 is down");
      // The events it kept and sent were checked all the same, and the
      // fetches it made are counted.
      expect(first.checked).toBeGreaterThan(0);
      expect(first.fetches).toBeGreaterThanOrEqual((yield* all).length);
      expect((yield* ledger.heartbeat).lastCheckedAt).toEqual(noon);

      failing = false;
      yield* checkFor(60);
      const events = yield* all;
      expect(events.length).toBeGreaterThan(0);
      expect(events.filter((event) => event.verdict !== "right")).toEqual([]);
      const one = Option.getOrThrow(
        yield* ledger.find(events[0]?.id ?? EventIds.make(0, "none", 0)),
      );
      expect(one.ingestStatus).toBeNull();
      expect(one.steps?.[0]?.saw).toBe(
        "Acme did not record ingest's answer, but attempts of it arrived.",
      );
    }).pipe(
      Effect.provide(worldOf({ waits: [1, 1], volume: 1, ledger: recording })),
      Effect.provideService(Scenarios, [steady]),
    );
  },
  { timeout: 30_000 },
);

it.effect(
  "a tick with no signing secret sends nothing, keeps nothing, says why, and still checks",
  () => {
    let sends = 0;
    return Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      // An event kept by an earlier tick, due a check.
      const earlier = reserved(noon, 0);
      yield* ledger.insert([earlier]);
      yield* pass(10);
      const tick = yield* Tick.run(yield* DateTime.now);
      expect(tick.sent).toBe(0);
      expect(tick.sendFailed).toBe(
        "Sender.send: Acme has no signing secret: the stack did not bind one. Nothing was sent.",
      );
      expect(sends).toBe(0);
      expect((yield* all).map((event) => event.id)).toEqual([earlier.id]);
      expect(tick.checked).toBe(1);
      expect(
        Option.getOrThrow(yield* ledger.find(earlier.id)).checkedAt,
      ).not.toBeNull();
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [1, 1],
          volume: 1,
          settings: { signingSecret: Redacted.make("") },
          onSend: () => {
            sends++;
          },
        }),
      ),
      Effect.provideService(Scenarios, [steady]),
    );
  },
  { timeout: 30_000 },
);
