/**
 * Runs, against the model of the service on a `TestClock`: a run sends one
 * event of each scenario asked for (of every one when none is named), after
 * confirming the routing; one naming a scenario Acme does not have sends
 * nothing; two in a minute never name an event alike; one that cannot
 * confirm the routing sends nothing and says why; `verified` and `forged`
 * are sent as any other, once their sources are readied. And a tick sends
 * nothing: with nothing open it does not reach the service at all.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import { Ledger } from "../src/application/Ledger.ts";
import * as Run from "../src/application/Run.ts";
import * as Tick from "../src/application/Tick.ts";
import { all as scenarios } from "../src/scenarios/Scenarios.ts";
import { at } from "./support.ts";
import { worldOf } from "./World.ts";

const noon = at("2026-11-30T12:00:00Z");

const kept = Effect.gen(function* () {
  const ledger = yield* Ledger;
  return (yield* ledger.list({
    limit: 100,
    before: undefined,
    scenario: undefined,
    verdict: undefined,
  })).events;
});

/** The service's methods called, in order: each is a fetch. */
const recording = () => {
  const calls: Array<string> = [];
  return { calls, onCall: (method: string) => calls.push(method) };
};

it.effect(
  "a round: one event of every scenario, sent after the routing is applied",
  () => {
    const service = recording();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      const run = yield* Run.fire(undefined, yield* DateTime.now);
      expect(run.events.map((event) => event.scenario)).toEqual(
        scenarios.map((scenario) => scenario.name),
      );
      expect(run.unsent).toBeNull();
      expect(run.routing).toBe("applied");
      expect(run.sentAt).toEqual(noon);
      for (const event of run.events) {
        expect(event.id.startsWith(`20261130T1200Z-${event.scenario}-`)).toBe(
          true,
        );
      }
      // The routing first, then where to send, then the verifying
      // sources' secrets (set, as none are yet) and the destination's
      // signing secret, then one send each.
      expect(service.calls.slice(0, 8)).toEqual([
        "routing",
        "applyRouting",
        "ingestOrigin",
        "address",
        "secrets",
        "setSourceSecret",
        "setSourceSecret",
        "destinationSecret",
      ]);
      expect(service.calls.slice(8)).toEqual(scenarios.map(() => "send"));
      expect(run.fetches).toBe(service.calls.length);
      expect(
        (yield* kept).map((event) => [event.scenario, event.verdict]).sort(),
      ).toEqual(scenarios.map((scenario) => [scenario.name, "open"]).sort());
      const ledger = yield* Ledger;
      expect((yield* ledger.heartbeat).lastSentAt).toEqual(noon);
    }).pipe(Effect.provide(worldOf({ waits: [1, 1], onCall: service.onCall })));
  },
  { timeout: 30_000 },
);

it.effect(
  "one scenario: one event of it, and nothing else; a name given twice is sent once",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      const run = yield* Run.fire(["retry", "retry"], yield* DateTime.now);
      expect(run.events.map((event) => event.scenario)).toEqual(["retry"]);
      expect((yield* kept).map((event) => event.id)).toEqual(
        run.events.map((event) => event.id),
      );
      // An empty list is a round.
      const round = yield* Run.fire([], yield* DateTime.now);
      expect(round.events).toHaveLength(scenarios.length);
    }).pipe(Effect.provide(worldOf({ waits: [1, 1] }))),
  { timeout: 30_000 },
);

it.effect(
  "one verifying scenario: its source is readied, and one event of it alone is sent",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      for (const name of ["verified", "forged"]) {
        const run = yield* Run.fire([name], yield* DateTime.now);
        expect(run.events.map((event) => event.scenario)).toEqual([name]);
        expect(run.unsent).toBeNull();
      }
      const ledger = yield* Ledger;
      // Ready, so nothing is noted beside them.
      expect((yield* ledger.heartbeat).notes.size).toBe(0);
    }).pipe(Effect.provide(worldOf({ waits: [1, 1] }))),
  { timeout: 30_000 },
);

it.effect(
  "a scenario Acme does not have: nothing sent, nothing kept, the service not asked",
  () => {
    const service = recording();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      const refused = yield* Run.fire(
        ["retry", "nope"],
        yield* DateTime.now,
      ).pipe(Effect.flip);
      expect(refused._tag).toBe("UnknownScenario");
      if (refused._tag !== "UnknownScenario") return;
      expect(refused.names).toEqual(["nope"]);
      expect(refused.message).toBe(
        'Acme has no scenario named "nope", so it sent nothing. Its scenarios are steady, fan-out, intact, retry, outage, timeout, exhausted, replay, verified and forged.',
      );
      expect(yield* kept).toEqual([]);
      expect(service.calls).toEqual([]);
    }).pipe(Effect.provide(worldOf({ waits: [1, 1], onCall: service.onCall })));
  },
);

it.effect(
  "two runs in one minute: every event named apart, and the routing confirmed once",
  () => {
    const service = recording();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      const first = yield* Run.fire(undefined, yield* DateTime.now);
      yield* TestClock.adjust("20 seconds");
      const second = yield* Run.fire(undefined, yield* DateTime.now);
      expect(second.routing).toBe("confirmed");
      const ids = [...first.events, ...second.events].map((event) => event.id);
      expect(new Set(ids).size).toBe(2 * scenarios.length);
      expect((yield* kept).length).toBe(2 * scenarios.length);
      // The second spent its fetches on sending alone.
      expect(second.fetches).toBe(scenarios.length);
      expect(service.calls.filter((call) => call === "routing")).toHaveLength(
        1,
      );
    }).pipe(Effect.provide(worldOf({ waits: [1, 1], onCall: service.onCall })));
  },
  { timeout: 30_000 },
);

it.effect(
  "a budget too small for a round: what it could pay for is sent, and the rest is named",
  () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      const run = yield* Run.fire(undefined, yield* DateTime.now);
      // Two for the routing, two for where to send, four to send with:
      // none left over to ready the verifying sources with, so those two
      // are left out, and say whose failing that is.
      expect(run.events.map((event) => event.scenario)).toEqual(
        scenarios.slice(0, 4).map((scenario) => scenario.name),
      );
      expect(run.unsent).toBe(
        "Acme did not send verified and forged: Acme could not set up its verifying sources, which is Acme's failing, not the service's (its fetches for this run ran out first). Acme could not start sending outage, timeout, exhausted and replay within its fetch budget or in time.",
      );
      expect(yield* kept).toHaveLength(4);
    }).pipe(
      Effect.provide(worldOf({ waits: [1, 1], settings: { fetchBudget: 8 } })),
    ),
  { timeout: 30_000 },
);

it.effect(
  "routing that cannot be confirmed: nothing sent, nothing kept, and why",
  () => {
    const service = recording();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      const refused = yield* Run.fire(undefined, yield* DateTime.now).pipe(
        Effect.flip,
      );
      expect(refused).toMatchObject({
        _tag: "CannotSend",
        message:
          "Acme could not read its routing from the service's API: The service is unavailable. Nothing was sent.",
      });
      expect(service.calls).toEqual(["routing"]);
      expect(yield* kept).toEqual([]);
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [1, 1],
          faults: { routingUnavailable: true },
          onCall: service.onCall,
        }),
      ),
    );
  },
);

it.effect(
  "a tick sends nothing, and with nothing open does not reach the service; it still says it checked",
  () => {
    const service = recording();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      for (let minute = 0; minute < 3; minute++) {
        const tick = yield* Tick.run(yield* DateTime.now);
        expect(tick).toEqual({ checked: 0, pruned: 0, fetches: 0, told: 0 });
        yield* TestClock.adjust("1 minute");
      }
      expect(service.calls).toEqual([]);
      expect(yield* kept).toEqual([]);
      const ledger = yield* Ledger;
      expect(yield* ledger.heartbeat).toEqual({
        lastSentAt: null,
        lastCheckedAt: DateTime.makeUnsafe(
          DateTime.toEpochMillis(noon) + 2 * 60_000,
        ),
        notes: new Map(),
      });
    }).pipe(Effect.provide(worldOf({ waits: [1, 1], onCall: service.onCall })));
  },
);
