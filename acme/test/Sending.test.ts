/**
 * Sending, when runs overlap or stop midway, against the model of the
 * service on a `TestClock`. Two runs at once each send their own events,
 * named apart, each once. An event whose answer from ingest Acme lost is
 * never submitted again (ingest does not deduplicate) and never blamed on
 * the service: judged on what arrived if anything did, however late, and
 * otherwise open to its deadline and then forgotten. An event ingest gave
 * no answer to at all is not sent again either: judged on what arrived,
 * and wrong if nothing did, which is what an outage looks like. And a run
 * that cannot send leaves the ticks checking.
 */
import { expect } from "bun:test";
import { CanaryEventId } from "@durablehooks/api/Canary";
import { it } from "@durablehooks/testing/it";
import { DateTime, Duration, Effect, Layer, Option, Redacted } from "effect";
import { TestClock } from "effect/testing";
import * as Budget from "../src/application/Budget.ts";
import * as Checker from "../src/application/Checker.ts";
import { Ledger, LedgerError } from "../src/application/Ledger.ts";
import * as Run from "../src/application/Run.ts";
import * as Tick from "../src/application/Tick.ts";
import * as EventIds from "../src/domain/EventIds.ts";
import { deadlineOf } from "../src/domain/Plan.ts";
import { acmeEventHeader, planOf } from "../src/domain/Scenario.ts";
import type * as Webhook from "../src/domain/Webhook.ts";
import { Scenarios } from "../src/scenarios/Scenarios.ts";
import { steady } from "../src/scenarios/Steady.ts";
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

/** A steady event kept at `sentAt` by a run that then stopped. */
const reserved = (sentAt: DateTime.Utc, n: number) => {
  const plan = planOf(steady, {
    body: "json",
    bodyHash: "",
    waits: [1, 1],
    readApi: false,
  });
  return {
    id: EventIds.make(EventIds.minuteOf(sentAt), steady.name, `kept${n}`),
    scenario: steady.name,
    sentAt,
    deadline: deadlineOf(plan, sentAt),
    plan,
  };
};

/** How many times ingest was sent each event: each send is a request. */
const submissions = () => {
  const counts = new Map<string, number>();
  return {
    counts,
    onSend: (_: string, webhook: Webhook.Webhook) => {
      const id = webhook.headers[acmeEventHeader] ?? "";
      counts.set(id, (counts.get(id) ?? 0) + 1);
    },
  };
};

/** A run at `now`, which fails if it sent nothing. */
const fire = Effect.fnUntraced(function* () {
  return yield* Run.fire(undefined, yield* DateTime.now);
});

it.effect(
  "two runs at once, in the same minute: each sends its own events, named apart, each once",
  () => {
    const sent = submissions();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      const now = yield* DateTime.now;
      const [first, second] = yield* Effect.all(
        [Run.fire(undefined, now), Run.fire(undefined, now)],
        { concurrency: 2 },
      );
      const ids = [...first.events, ...second.events].map((event) => event.id);
      expect(first.events.map((event) => event.scenario)).toEqual(["steady"]);
      expect(second.events.map((event) => event.scenario)).toEqual(["steady"]);
      expect(new Set(ids).size).toBe(2);
      for (const id of ids) {
        expect(id.startsWith("20261130T1200Z-steady-")).toBe(true);
      }
      expect((yield* all).map((event) => event.id).sort()).toEqual(
        [...ids].sort(),
      );
      expect(Object.fromEntries(sent.counts)).toEqual(
        Object.fromEntries(ids.map((id) => [id, 1])),
      );
    }).pipe(
      Effect.provide(worldOf({ waits: [1, 1], onSend: sent.onSend })),
      Effect.provideService(Scenarios, [steady]),
    );
  },
  { timeout: 30_000 },
);

/**
 * The ledger with `recordSends` failing while `failing()` says so: ingest
 * stored what was sent, and Acme lost its answers.
 */
const losingAnswers = (failing: () => boolean) =>
  Layer.effect(
    Ledger,
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      return Ledger.of({
        ...ledger,
        recordSends: (sends) =>
          failing()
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

/** A run and a tick once a minute, `count` times, a second at a time. */
const runs = (count: number) =>
  Effect.gen(function* () {
    for (let index = 0; index < count; index++) {
      yield* fire();
      yield* Tick.run(yield* DateTime.now);
      yield* pass(60);
    }
  });

for (const variant of [
  { name: "on time, so right", delaySeconds: 0 },
  // Past 90 seconds, and past the runs after its own.
  { name: "200 s late, so wrong for its lateness", delaySeconds: 200 },
]) {
  it.effect(
    `ingest's answers lost, the first attempt ${variant.name}: each event submitted once, and judged on what arrived`,
    () => {
      const sent = submissions();
      let firstRun = true;
      return Effect.gen(function* () {
        const ledger = yield* Ledger;
        yield* TestClock.setTime(DateTime.toEpochMillis(noon));
        const first = yield* fire().pipe(Effect.flip);
        expect(first).toMatchObject({
          _tag: "LedgerError",
          operation: "Ledger.recordSends",
          message: "D1 is down",
        });
        const lost = [...sent.counts.keys()];
        expect(lost.length).toBeGreaterThan(0);
        // Every first attempt of the first run's events has been made by now.
        yield* pass(5);
        firstRun = false;
        yield* pass(55);
        // Three more runs, and the ticks: none sends a lost event again.
        yield* runs(3);
        yield* checkFor(60);

        for (const id of lost) {
          expect(sent.counts.get(id)).toBe(1);
          const event = Option.getOrThrow(
            yield* ledger.find(CanaryEventId.make(id)),
          );
          expect(event.sentAt).toEqual(noon);
          expect(event.ingestStatus).toBeNull();
          expect(event.steps?.[0]?.saw).toBe(
            "Acme did not record ingest's answer, but attempts of it arrived.",
          );
          if (variant.delaySeconds === 0) {
            expect([event.verdict, event.finding]).toEqual(["right", null]);
          } else {
            expect(event.verdict).toBe("wrong");
            // Measured from when it was kept: the lateness is the service's.
            expect(event.finding).toMatch(
              /^Attempt 1 \(steady\): 1[56]\d s late\.$/,
            );
          }
        }
        // Nothing was submitted twice, the later runs' events included.
        expect([...sent.counts.values()].every((count) => count === 1)).toBe(
          true,
        );
      }).pipe(
        Effect.provide(
          worldOf({
            waits: [1, 1],
            ledger: losingAnswers(() => firstRun),
            onSend: sent.onSend,
            faults: {
              delaySeconds: (_, attempt) =>
                firstRun && attempt === 1 ? variant.delaySeconds : 0,
            },
          }),
        ),
        Effect.provideService(Scenarios, [steady]),
      );
    },
    { timeout: 30_000 },
  );
}

it.effect(
  "ingest's answers lost and nothing arrived: open to the deadline, then forgotten, never wrong and never submitted again",
  () => {
    const sent = submissions();
    let firstRun = true;
    return Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      yield* fire().pipe(Effect.flip);
      const lost = [...sent.counts.keys()].map((id) => CanaryEventId.make(id));
      expect(lost.length).toBeGreaterThan(0);
      yield* pass(5);
      firstRun = false;
      yield* pass(55);
      // Runs after it: none sends one again.
      yield* runs(4);
      // The lost events share a plan, so a deadline; if not, the earliest
      // and the latest of theirs.
      const deadlines: Array<number> = [];
      for (const id of lost) {
        deadlines.push(
          DateTime.toEpochMillis(
            Option.getOrThrow(yield* ledger.find(id)).deadline,
          ),
        );
      }
      const deadline = DateTime.makeUnsafe(Math.min(...deadlines));

      // Checked once a minute, up to a second before the deadline: open,
      // and nothing said against the service.
      for (;;) {
        const now = yield* DateTime.now;
        yield* Checker.run(now, yield* Budget.make(40));
        const left =
          DateTime.toEpochMillis(deadline) - DateTime.toEpochMillis(now);
        if (left <= 1000) {
          break;
        }
        yield* TestClock.adjust(Duration.millis(Math.min(60_000, left - 1000)));
      }
      for (const id of lost) {
        const open = Option.getOrThrow(yield* ledger.find(id));
        expect([open.verdict, open.finding]).toEqual(["open", null]);
      }

      // At the deadline: forgotten, and the log says why.
      yield* TestClock.adjust(
        Duration.millis(
          Math.max(...deadlines) - DateTime.toEpochMillis(yield* DateTime.now),
        ),
      );
      yield* Checker.run(yield* DateTime.now, yield* Budget.make(40));
      for (const id of lost) {
        expect(Option.isNone(yield* ledger.find(id))).toBe(true);
        expect(sent.counts.get(id)).toBe(1);
      }
      // A later run does not send them either.
      yield* runs(1);
      for (const id of lost) {
        expect(sent.counts.get(id)).toBe(1);
      }
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [1, 1],
          ledger: losingAnswers(() => firstRun),
          onSend: sent.onSend,
          // Ingest stored them, and the service never delivered them.
          faults: { drop: () => firstRun },
        }),
      ),
      Effect.provideService(Scenarios, [steady]),
    );
  },
  { timeout: 30_000 },
);

it.effect(
  "ingest gives no answer and stored it: each event submitted once, and judged on what arrived",
  () => {
    const sent = submissions();
    return Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      yield* fire();
      const silent = [...sent.counts.keys()].map((id) =>
        CanaryEventId.make(id),
      );
      expect(silent.length).toBeGreaterThan(0);
      yield* checkFor(60);
      for (const id of silent) {
        expect(sent.counts.get(id)).toBe(1);
        const event = Option.getOrThrow(yield* ledger.find(id));
        expect(event.ingestStatus).toBe(0);
        expect([event.verdict, event.finding]).toEqual(["right", null]);
        expect(event.steps?.[0]?.saw).toBe(
          "Ingest did not answer (the connection closed before an answer), but attempts of it arrived.",
        );
      }
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [1, 1],
          onSend: sent.onSend,
          faults: { ingestUnanswered: "stored" },
        }),
      ),
      Effect.provideService(Scenarios, [steady]),
    );
  },
  { timeout: 30_000 },
);

it.effect(
  "an outage, every send unanswered and nothing arriving: each event submitted once, open while a first attempt may come, then wrong, never forgotten",
  () => {
    const sent = submissions();
    return Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      // A run and a tick a minute for a quarter of an hour: each run sends
      // its own.
      for (let minute = 0; minute < 15; minute++) {
        yield* fire();
        yield* Tick.run(yield* DateTime.now);
        if (minute === 5) {
          // The first run's events, five minutes on: still waited for.
          for (const event of yield* all) {
            if (
              DateTime.toEpochMillis(event.sentAt) ===
              DateTime.toEpochMillis(noon)
            ) {
              expect([event.verdict, event.finding]).toEqual(["open", null]);
            }
          }
        }
        yield* TestClock.adjust("1 minute");
      }
      const first = (yield* all).filter(
        (event) =>
          DateTime.toEpochMillis(event.sentAt) === DateTime.toEpochMillis(noon),
      );
      expect(first.length).toBeGreaterThan(0);
      for (const event of first) {
        expect([event.verdict, event.finding]).toEqual([
          "wrong",
          "Sent: ingest did not answer, and nothing arrived.",
        ]);
      }
      // Past every deadline: still kept, still wrong, and nothing was
      // submitted twice.
      const deadline = Option.getOrThrow(
        yield* ledger.find(nth(first, 0).id),
      ).deadline;
      yield* TestClock.adjust(
        Duration.millis(
          DateTime.toEpochMillis(deadline) -
            DateTime.toEpochMillis(yield* DateTime.now) +
            60_000,
        ),
      );
      yield* Tick.run(yield* DateTime.now);
      for (const event of first) {
        const kept = Option.getOrThrow(yield* ledger.find(event.id));
        expect(kept.verdict).toBe("wrong");
      }
      expect(sent.counts.size).toBeGreaterThan(first.length);
      expect([...sent.counts.values()].every((count) => count === 1)).toBe(
        true,
      );
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [1, 1],
          onSend: sent.onSend,
          faults: { ingestUnanswered: "not stored" },
        }),
      ),
      Effect.provideService(Scenarios, [steady]),
    );
  },
  { timeout: 30_000 },
);

it.effect(
  "ingest's answer lost: an attempt that arrives a second before the deadline still finds its event",
  () => {
    let firstRun = true;
    let delaySeconds = 0;
    return Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      yield* fire().pipe(Effect.flip);
      const [event] = yield* all;
      const kept = Option.getOrThrow(
        yield* ledger.find(event?.id ?? EventIds.make(0, "none", "x")),
      );
      firstRun = false;
      // The model makes the first attempt a second after the send.
      const arriveAt = DateTime.toEpochMillis(kept.deadline) - 1000;
      delaySeconds = (arriveAt - DateTime.toEpochMillis(noon)) / 1000 - 1;
      yield* pass(5);
      // To shortly before it arrives in large steps, then a second at a time.
      yield* TestClock.adjust(
        Duration.millis(arriveAt - DateTime.toEpochMillis(noon) - 15_000),
      );
      yield* pass(9);
      expect((yield* ledger.arrivals([kept.id])).size).toBe(0);
      yield* pass(1);

      const arrived = (yield* ledger.arrivals([kept.id])).get(kept.id) ?? [];
      expect(
        arrived.map((one) => DateTime.toEpochMillis(one.arrivedAt)),
      ).toEqual([arriveAt]);
      // Taken, and answered as the scenario says, not as a stranger.
      expect(arrived.map((one) => one.answeredStatus)).toEqual([200]);
      // Judged on it at the deadline, not forgotten: it is very late.
      yield* pass(1);
      yield* Checker.run(yield* DateTime.now, yield* Budget.make(40));
      const judged = Option.getOrThrow(yield* ledger.find(kept.id));
      expect(
        DateTime.toEpochMillis(yield* DateTime.now),
      ).toBeGreaterThanOrEqual(DateTime.toEpochMillis(kept.deadline));
      expect(judged.verdict).toBe("wrong");
      expect(judged.finding).toMatch(/^Attempt 1 \(steady\): \d+ s late\.$/);
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [1, 1],
          ledger: losingAnswers(() => firstRun),
          faults: {
            delaySeconds: (_, attempt) => (attempt === 1 ? delaySeconds : 0),
          },
        }),
      ),
      Effect.provideService(Scenarios, [steady]),
    );
  },
  { timeout: 30_000 },
);

it.effect(
  "a run whose answers cannot be recorded says so; the ticks still check, and what it sent is judged on what arrived",
  () => {
    let failing = true;
    return Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      const failed = yield* fire().pipe(Effect.flip);
      expect(failed).toMatchObject({
        _tag: "LedgerError",
        operation: "Ledger.recordSends",
      });
      // The event it kept and sent is checked all the same.
      const tick = yield* Tick.run(yield* DateTime.now);
      expect(tick.checked).toBe(1);
      expect((yield* ledger.heartbeat).lastCheckedAt).toEqual(noon);

      failing = false;
      yield* checkFor(60);
      const events = yield* all;
      expect(events).toHaveLength(1);
      expect(events.filter((event) => event.verdict !== "right")).toEqual([]);
      const one = Option.getOrThrow(yield* ledger.find(nth(events, 0).id));
      expect(one.ingestStatus).toBeNull();
      expect(one.steps?.[0]?.saw).toBe(
        "Acme did not record ingest's answer, but attempts of it arrived.",
      );
    }).pipe(
      Effect.provide(
        worldOf({ waits: [1, 1], ledger: losingAnswers(() => failing) }),
      ),
      Effect.provideService(Scenarios, [steady]),
    );
  },
  { timeout: 30_000 },
);

it.effect(
  "a run with no signing secret sends nothing, keeps nothing and says why; a tick still checks",
  () => {
    let sends = 0;
    return Effect.gen(function* () {
      const ledger = yield* Ledger;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      // An event kept by an earlier run, due a check.
      const earlier = reserved(noon, 0);
      yield* ledger.insert([earlier]);
      yield* pass(10);
      const refused = yield* fire().pipe(Effect.flip);
      expect(refused).toMatchObject({
        _tag: "CannotSend",
        message:
          "Acme has no signing secret: the stack did not bind one. Nothing was sent.",
      });
      expect(sends).toBe(0);
      expect((yield* all).map((event) => event.id)).toEqual([earlier.id]);
      const tick = yield* Tick.run(yield* DateTime.now);
      expect(tick.checked).toBe(1);
      expect(
        Option.getOrThrow(yield* ledger.find(earlier.id)).checkedAt,
      ).not.toBeNull();
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [1, 1],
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
