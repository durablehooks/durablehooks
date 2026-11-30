/**
 * Replaying, when checks overlap or stop midway, against the model of the
 * service on a `TestClock`. Two checks at once replay an event once. A
 * replay asked for and whose outcome is not known (no answer, a 503, a
 * 304, the tick stopped) is never asked for again, and never blamed on the
 * service: judged on its attempt if one
 * arrives, not judged if none does. And the replayed attempt's window
 * opens when the replay is asked for, not when the tick began.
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
  Ref,
} from "effect";
import { TestClock } from "effect/testing";
import * as Budget from "../src/application/Budget.ts";
import * as Checker from "../src/application/Checker.ts";
import { Ledger, LedgerError } from "../src/application/Ledger.ts";
import * as Tick from "../src/application/Tick.ts";
import type { Faults } from "./FakeService.ts";
import { replay } from "../src/scenarios/Replay.ts";
import { Scenarios } from "../src/scenarios/Scenarios.ts";
import { at, nth } from "./support.ts";
import { worldOf } from "./World.ts";

const noon = at("2026-11-30T12:00:00Z");

/** Moves the clock, a second at a time, so the model's attempts land on time. */
const pass = (seconds: number) =>
  Effect.gen(function* () {
    for (let elapsed = 0; elapsed < seconds; elapsed++) {
      yield* TestClock.adjust("1 second");
    }
  });

const checkFor = (seconds: number, every = 5) =>
  Effect.gen(function* () {
    for (let elapsed = 0; elapsed < seconds; elapsed += every) {
      yield* Checker.run(yield* DateTime.now, yield* Budget.make(40));
      yield* pass(every);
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

/** The `replay` scenario's events of this minute and the two before, sent at noon and delivered. */
const sentAndDelivered = Effect.gen(function* () {
  yield* TestClock.setTime(DateTime.toEpochMillis(noon));
  const tick = yield* Tick.run(yield* DateTime.now);
  expect(tick.sent).toBeGreaterThan(0);
  yield* pass(10);
  return tick.sent;
});

const world = (options: {
  readonly onReplay: () => void;
  readonly beforeRead?: () => Effect.Effect<void>;
  readonly faults?: Faults;
  readonly ledger?: Layer.Layer<Ledger, never, Ledger>;
}) =>
  worldOf({
    waits: [1, 1],
    volume: 60,
    onReplay: options.onReplay,
    ...(options.faults === undefined ? {} : { faults: options.faults }),
    ...(options.ledger === undefined ? {} : { ledger: options.ledger }),
    ...(options.beforeRead === undefined
      ? {}
      : { beforeRead: options.beforeRead }),
  });

it.effect(
  "two checks at once replay each event once",
  () => {
    let replays = 0;
    // Both checks have read the API for every event, and found each
    // delivered, before either asks for a replay.
    let hold: Effect.Effect<void> = Effect.void;
    return Effect.gen(function* () {
      const sent = yield* sentAndDelivered;
      const readers = yield* Ref.make(0);
      const everyRead = yield* Deferred.make<void>();
      hold = Effect.gen(function* () {
        if ((yield* Ref.updateAndGet(readers, (n) => n + 1)) === 2 * sent) {
          yield* Deferred.succeed(everyRead, undefined);
        }
        yield* Deferred.await(everyRead);
      });
      const now = yield* DateTime.now;
      yield* Effect.all(
        [
          Checker.run(now, yield* Budget.make(40)),
          Checker.run(now, yield* Budget.make(40)),
        ],
        { concurrency: 2 },
      );
      hold = Effect.void;
      expect(yield* Ref.get(readers)).toBe(2 * sent);
      expect(replays).toBe(sent);
      yield* checkFor(120);
      expect(replays).toBe(sent);
      const events = yield* all;
      // Every event sent is still kept, so every one is judged below.
      expect(events).toHaveLength(sent);
      expect(events.filter((event) => event.verdict !== "right")).toEqual([]);
    }).pipe(
      Effect.provide(
        world({
          onReplay: () => {
            replays++;
          },
          beforeRead: () => hold,
        }),
      ),
      Effect.provideService(Scenarios, [replay]),
    );
  },
  { timeout: 30_000 },
);

it.effect(
  "a replay whose outcome the tick did not keep is never asked for again, and is judged on the attempt that arrived",
  () => {
    let replays = 0;
    let failing = false;
    const stopping = Layer.effect(
      Ledger,
      Effect.gen(function* () {
        const ledger = yield* Ledger;
        return Ledger.of({
          ...ledger,
          save: (checks) =>
            failing
              ? Effect.fail(
                  new LedgerError({
                    operation: "Ledger.save",
                    message: "D1 is down",
                  }),
                )
              : ledger.save(checks),
        });
      }),
    );
    return Effect.gen(function* () {
      const ledger = yield* Ledger;
      const sent = yield* sentAndDelivered;
      failing = true;
      // The check replays, and its save fails: the tick stops there.
      const stopped = yield* Checker.run(
        yield* DateTime.now,
        yield* Budget.make(40),
      ).pipe(Effect.result);
      expect(stopped._tag).toBe("Failure");
      expect(replays).toBe(sent);
      failing = false;
      yield* checkFor(120);
      expect(replays).toBe(sent);
      const events = yield* all;
      expect(events).toHaveLength(sent);
      expect(events.filter((event) => event.verdict !== "right")).toEqual([]);
      const one = Option.getOrThrow(yield* ledger.find(nth(events, 0).id));
      expect(one.replayedAt).toBeNull();
      expect(one.steps?.find((step) => step.name === "Replay")?.saw).toBe(
        "Acme kept no answer to its replay that says whether it was made, but the replayed attempt arrived.",
      );
    }).pipe(
      Effect.provide(
        world({
          onReplay: () => {
            replays++;
          },
          ledger: stopping,
        }),
      ),
      Effect.provideService(Scenarios, [replay]),
    );
  },
  { timeout: 30_000 },
);

for (const answered of [
  "unanswered",
  "answered 503",
  "answered 304",
] as const) {
  for (const made of ["made", "not made"] as const) {
    it.effect(
      `a replay ${answered} (${made}) keeps its claim: never asked for again, and never the service's fault`,
      () => {
        let replays = 0;
        return Effect.gen(function* () {
          const sent = yield* sentAndDelivered;
          // Past the time an unanswered replay's attempt is waited for.
          yield* checkFor(15 * 60, 30);
          expect(replays).toBe(sent);
          const events = yield* all;
          expect(events).toHaveLength(sent);
          expect(events.filter((event) => event.verdict !== "right")).toEqual(
            [],
          );
          const ledger = yield* Ledger;
          const one = Option.getOrThrow(yield* ledger.find(nth(events, 0).id));
          expect(one.replayClaimedAt).not.toBeNull();
          expect([one.replayedAt, one.replayError]).toEqual([null, null]);
          expect(one.steps?.find((step) => step.name === "Replay")?.saw).toBe(
            made === "made"
              ? "Acme kept no answer to its replay that says whether it was made, but the replayed attempt arrived."
              : "Acme kept no answer to its replay that says whether it was made, and no replayed attempt arrived: the replay is not judged.",
          );
          // Judged on the replayed attempt, when one arrived.
          expect(
            one.steps
              ?.filter((step) => step.name === "Attempt 2")
              .map((step) => step.verdict),
          ).toEqual(made === "made" ? ["right"] : []);
        }).pipe(
          Effect.provide(
            world({
              onReplay: () => {
                replays++;
              },
              faults:
                answered === "unanswered"
                  ? { replayUnanswered: made }
                  : answered === "answered 304"
                    ? { replayUnavailable: made, replayStatus: 304 }
                    : { replayUnavailable: made },
            }),
          ),
          Effect.provideService(Scenarios, [replay]),
        );
      },
      { timeout: 60_000 },
    );
  }
}

it.effect(
  "the replayed attempt's window opens when the replay is asked for, not when the tick began",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* sentAndDelivered;
      // A tick that began a while ago, and only now comes to the replay.
      const began = DateTime.subtractDuration(
        yield* DateTime.now,
        Duration.seconds(5),
      );
      yield* Checker.run(began, yield* Budget.make(40));
      const events = yield* all;
      expect(events.length).toBeGreaterThan(0);
      for (const event of events) {
        const stored = Option.getOrThrow(yield* ledger.find(event.id));
        expect(stored.replayedAt).toEqual(DateTime.add(noon, { seconds: 10 }));
      }
    }).pipe(
      Effect.provide(world({ onReplay: () => {} })),
      Effect.provideService(Scenarios, [replay]),
    ),
  { timeout: 30_000 },
);
