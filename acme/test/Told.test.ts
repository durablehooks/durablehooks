/**
 * What Acme has told, in the ledger on SQLite in memory with the committed
 * migrations: a wrong event is untold until marked, and marking it again
 * changes nothing; a state is written whole; the lease is held by one at
 * a time; a telling is kept whole until it is done, and what is all done
 * is forgotten at once; observations are kept, read in the ticks' order
 * and forgotten, again harmlessly; a scenario's untold wrong events are
 * found; and its right events are found from a moment on.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { DateTime, Duration, Effect, Layer } from "effect";
import * as LedgerD1 from "../src/adapters/LedgerD1.ts";
import * as ToldD1 from "../src/adapters/ToldD1.ts";
import { Told } from "../src/application/Told.ts";
import * as Reach from "../src/domain/Reach.ts";
import * as Troubles from "../src/domain/Troubles.ts";
import { at, eventAt, judged, TestDatabase } from "./support.ts";

const noon = at("2026-12-01T12:00:00Z");
const minutes = (count: number) =>
  DateTime.addDuration(noon, Duration.minutes(count));

const Store = Layer.mergeAll(LedgerD1.layer, ToldD1.layer).pipe(
  Layer.provide(TestDatabase),
);

it.effect(
  "a wrong event is untold until it is marked, and marking it again changes nothing",
  () =>
    Effect.gen(function* () {
      const told = yield* Told;
      const wrong = eventAt(noon, 0);
      yield* judged(wrong, "wrong", "the body changed");
      yield* judged(eventAt(noon, 1), "right", null);

      expect(yield* told.untold(10)).toEqual([
        {
          id: wrong.id,
          scenario: "steady",
          finding: "the body changed",
          sentAt: noon,
        },
      ]);
      // Marking again, as a telling made again does, changes nothing.
      yield* told.markTold([wrong.id], minutes(1));
      yield* told.markTold([wrong.id], minutes(2));
      expect(yield* told.untold(10)).toEqual([]);
    }).pipe(Effect.provide(Store)),
);

it.effect("a state is written whole, over whatever is there", () =>
  Effect.gen(function* () {
    const told = yield* Told;
    const down: Reach.ReachState = {
      down: true,
      failing: 3,
      since: noon,
      detail: "no answer ×1",
    };
    yield* told.writeReach("ingest", down);
    yield* told.writeReach("ingest", down);
    expect((yield* told.reach).get("ingest")).toEqual(down);
    yield* told.writeReach("ingest", Reach.reachable);
    expect((yield* told.reach).get("ingest")).toEqual(Reach.reachable);

    const trouble: Troubles.Trouble = {
      wrong: true,
      since: noon,
      lastWrongAt: minutes(2),
      wrongs: 7,
      findings: ["the body changed"],
    };
    yield* told.writeTrouble("steady", trouble);
    expect((yield* told.troubles).get("steady")).toEqual(trouble);
    yield* told.writeTrouble("steady", Troubles.clear);
    expect((yield* told.troubles).get("steady")).toEqual(Troubles.clear);
  }).pipe(Effect.provide(Store)),
);

it.effect(
  "the lease is held by one at a time, given back only by its holder, and lapses",
  () =>
    Effect.gen(function* () {
      const told = yield* Told;
      expect(yield* told.takeLease("a", noon, minutes(3))).toBe(true);
      expect(yield* told.takeLease("b", noon, minutes(3))).toBe(false);
      // Given back by another: still held.
      yield* told.releaseLease("b");
      expect(yield* told.takeLease("b", minutes(1), minutes(4))).toBe(false);
      // Lapsed: taken.
      expect(yield* told.takeLease("b", minutes(3), minutes(6))).toBe(true);
      // The first holder cannot give back the second's.
      yield* told.releaseLease("a");
      expect(yield* told.takeLease("c", minutes(4), minutes(7))).toBe(false);
      yield* told.releaseLease("b");
      expect(yield* told.takeLease("c", minutes(4), minutes(7))).toBe(true);
    }).pipe(Effect.provide(Store)),
);

it.effect(
  "a telling is kept whole, with how far it has got, until it is done",
  () =>
    Effect.gen(function* () {
      const told = yield* Told;
      const changes = {
        told: ["e1", "e2"],
        reach: [{ part: "api" as const, state: Reach.reachable }],
        troubles: [
          {
            scenario: "steady",
            state: {
              wrong: true,
              since: noon,
              lastWrongAt: noon,
              wrongs: 2,
              findings: ["x"],
            },
          },
        ],
        folded: [3, 4],
      };
      const kept = yield* told.record(noon, ["one", "two"], changes);
      expect(kept).toEqual({
        seq: kept.seq,
        at: noon,
        posts: ["one", "two"],
        settled: 0,
        changes,
        applied: false,
      });
      yield* told.applied(kept.seq);
      yield* told.settled(kept.seq, 1);
      const later = yield* told.record(minutes(1), [], {
        told: [],
        reach: [],
        troubles: [],
        folded: [],
      });
      // Neither is all done: one has a post to make, the other its
      // changes.
      yield* told.forgetDone;
      expect(yield* told.tellings).toEqual([
        { ...kept, applied: true, settled: 1 },
        later,
      ]);
      yield* told.settled(kept.seq, 2);
      yield* told.forgetDone;
      expect((yield* told.tellings).map((item) => item.seq)).toEqual([
        later.seq,
      ]);
      yield* told.applied(later.seq);
      yield* told.forgetDone;
      expect(yield* told.tellings).toEqual([]);
    }).pipe(Effect.provide(Store)),
);

it.effect(
  "a scenario's untold wrong events are found, and only untold wrong ones",
  () =>
    Effect.gen(function* () {
      const told = yield* Told;
      yield* judged(eventAt(noon, 0, "retry"), "right", null);
      yield* judged(eventAt(noon, 1, "retry"), "open", null);
      const wrong = eventAt(noon, 0);
      yield* judged(wrong, "wrong", "late");
      expect(yield* told.hasUntold("steady")).toBe(true);
      expect(yield* told.hasUntold("retry")).toBe(false);
      yield* told.markTold([wrong.id], minutes(1));
      expect(yield* told.hasUntold("steady")).toBe(false);
    }).pipe(Effect.provide(Store)),
);

it.effect(
  "observations are kept, read in the ticks' order, and forgotten, harmlessly again",
  () =>
    Effect.gen(function* () {
      const told = yield* Told;
      yield* told.observe([]);
      yield* told.observe([
        {
          part: "ingest",
          at: minutes(1),
          observation: { _tag: "Down", detail: "no answer ×2" },
        },
        { part: "api", at: minutes(1), observation: { _tag: "Up" } },
      ]);
      // A tick that began earlier, kept later.
      yield* told.observe([
        { part: "ingest", at: noon, observation: { _tag: "Up" } },
      ]);
      const kept = yield* told.observations(10);
      expect(
        kept.map(({ part, at, observation }) => ({ part, at, observation })),
      ).toEqual([
        { part: "ingest", at: noon, observation: { _tag: "Up" } },
        {
          part: "ingest",
          at: minutes(1),
          observation: { _tag: "Down", detail: "no answer ×2" },
        },
        { part: "api", at: minutes(1), observation: { _tag: "Up" } },
      ]);
      expect(yield* told.observations(1)).toEqual(kept.slice(0, 1));
      const seqs = kept.slice(0, 2).map((row) => row.seq);
      yield* told.forgetObservations(seqs);
      yield* told.forgetObservations(seqs);
      expect(yield* told.observations(10)).toEqual(kept.slice(2));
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
