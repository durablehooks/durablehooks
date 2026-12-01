/**
 * What Acme has told, in the ledger on SQLite in memory with the committed
 * migrations: a wrong event is claimed once and given back only by the
 * claim that took it; a state is written only over the revision it was
 * read at; and a scenario's right events are found from a moment on.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { DateTime, Duration, Effect, Layer } from "effect";
import * as LedgerD1 from "../src/adapters/LedgerD1.ts";
import * as ToldD1 from "../src/adapters/ToldD1.ts";
import {
  type Checked,
  Ledger,
  type NewEvent,
} from "../src/application/Ledger.ts";
import { Told } from "../src/application/Told.ts";
import type { CanaryVerdict } from "@durablehooks/api/Canary";
import * as EventIds from "../src/domain/EventIds.ts";
import { deadlineOf } from "../src/domain/Plan.ts";
import * as Reach from "../src/domain/Reach.ts";
import { planOf } from "../src/domain/Scenario.ts";
import * as Schedule from "../src/domain/Schedule.ts";
import * as Troubles from "../src/domain/Troubles.ts";
import { steady } from "../src/scenarios/Steady.ts";
import { at, TestDatabase } from "./support.ts";

const noon = at("2026-12-01T12:00:00Z");
const minutes = (count: number) =>
  DateTime.addDuration(noon, Duration.minutes(count));

const Store = Layer.mergeAll(LedgerD1.layer, ToldD1.layer).pipe(
  Layer.provide(TestDatabase),
);

const eventAt = (sentAt: DateTime.Utc, n: number): NewEvent => {
  const plan = planOf(steady, {
    body: "json",
    bodyHash: "aaaa",
    waits: [30],
    readApi: true,
  });
  return {
    id: EventIds.make(Schedule.minuteOf(sentAt), steady.name, n),
    scenario: steady.name,
    sentAt,
    deadline: deadlineOf(plan, sentAt),
    plan,
  };
};

/** Keeps an event, checked as `verdict` with `finding`. */
const judged = (
  event: NewEvent,
  verdict: CanaryVerdict,
  finding: string | null,
) =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    yield* ledger.insert([event]);
    const checked: Checked = {
      id: event.id,
      sentAt: event.sentAt,
      revision: 0,
      verdict,
      finding,
      steps: [],
      checkedAt: event.sentAt,
      nextCheckAt: event.sentAt,
      said: null,
      replayedAt: null,
      replayError: null,
      firstAttemptMillis: null,
      repeats: 0,
    };
    yield* ledger.save([checked]);
  });

it.effect(
  "a wrong event is claimed once, and given back only by its claim",
  () =>
    Effect.gen(function* () {
      const told = yield* Told;
      const wrong = eventAt(noon, 0);
      yield* judged(wrong, "wrong", "the body changed");
      yield* judged(eventAt(noon, 1), "right", null);

      const first = yield* told.claimWrong(minutes(1), 10);
      expect(first).toEqual([
        {
          id: wrong.id,
          scenario: "steady",
          finding: "the body changed",
          sentAt: noon,
        },
      ]);
      expect(yield* told.claimWrong(minutes(1), 10)).toEqual([]);

      // Given back by another claim's moment: nothing.
      yield* told.releaseWrong([wrong.id], minutes(2));
      expect(yield* told.claimWrong(minutes(3), 10)).toEqual([]);
      // By its own: claimed again, by the next.
      yield* told.releaseWrong([wrong.id], minutes(1));
      expect((yield* told.claimWrong(minutes(4), 10)).map((e) => e.id)).toEqual(
        [wrong.id],
      );
    }).pipe(Effect.provide(Store)),
);

it.effect("a state is written only over the revision it was read at", () =>
  Effect.gen(function* () {
    const told = yield* Told;
    const down: Reach.ReachState = {
      down: true,
      failing: 3,
      since: noon,
      detail: "no answer ×1",
    };
    const written = yield* told.writeReach("ingest", down, null);
    expect(written).toEqual({ state: down, revision: 1 });
    // Another tick that read nothing kept loses.
    expect(yield* told.writeReach("ingest", Reach.reachable, null)).toBeNull();
    expect((yield* told.reach).get("ingest")).toEqual(written ?? undefined);
    expect(yield* told.writeReach("ingest", Reach.reachable, 1)).toEqual({
      state: Reach.reachable,
      revision: 2,
    });

    const trouble: Troubles.Trouble = {
      wrong: true,
      since: noon,
      lastWrongAt: minutes(2),
      wrongs: 7,
      findings: ["the body changed"],
    };
    expect(yield* told.writeTrouble("steady", trouble, null)).toEqual({
      state: trouble,
      revision: 1,
    });
    expect(yield* told.writeTrouble("steady", Troubles.clear, 5)).toBeNull();
    expect((yield* told.troubles).get("steady")?.state).toEqual(trouble);
  }).pipe(Effect.provide(Store)),
);

it.effect("a scenario's right events are found from a moment on", () =>
  Effect.gen(function* () {
    const told = yield* Told;
    yield* judged(eventAt(noon, 0), "right", null);
    yield* judged(eventAt(minutes(5), 0), "wrong", "late");
    yield* judged(eventAt(minutes(6), 0), "open", null);
    expect(yield* told.rightSince("steady", noon)).toBe(true);
    expect(yield* told.rightSince("steady", minutes(1))).toBe(false);
    yield* judged(eventAt(minutes(7), 0), "right", null);
    expect(yield* told.rightSince("steady", minutes(1))).toBe(true);
    expect(yield* told.rightSince("retry", noon)).toBe(false);
  }).pipe(Effect.provide(Store)),
);
