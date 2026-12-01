/**
 * The whole loop against an in-memory model of the service
 * (`FakeService.ts`), on a `TestClock`: runs send, the model delivers to
 * Acme's receivers and retries, ticks check and read the API back and
 * replay. Each scenario comes out right when the model does as the service
 * documents, and a model that drops, delays or corrupts an attempt makes
 * the event wrong with the matching finding.
 */
import { expect } from "bun:test";
import type { CanaryEventSummary } from "@durablehooks/api/Canary";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import * as Budget from "../src/application/Budget.ts";
import * as Checker from "../src/application/Checker.ts";
import { Ledger } from "../src/application/Ledger.ts";
import * as Report from "../src/application/Report.ts";
import * as Run from "../src/application/Run.ts";
import { Service } from "../src/application/Service.ts";
import * as Tick from "../src/application/Tick.ts";
import { documentedSeconds } from "../src/domain/RetryWaits.ts";
import type { Scenario } from "../src/domain/Scenario.ts";
import { exhausted } from "../src/scenarios/Exhausted.ts";
import { fanOut } from "../src/scenarios/FanOut.ts";
import { forged } from "../src/scenarios/Forged.ts";
import { outage } from "../src/scenarios/Outage.ts";
import { replay } from "../src/scenarios/Replay.ts";
import { retry } from "../src/scenarios/Retry.ts";
import { Scenarios } from "../src/scenarios/Scenarios.ts";
import { steady } from "../src/scenarios/Steady.ts";
import { timeout } from "../src/scenarios/Timeout.ts";
import { verified } from "../src/scenarios/Verified.ts";
import type { SignatureFaults } from "./FakeService.ts";
import { at } from "./support.ts";
import { worldOf } from "./World.ts";

/** Moves the clock a minute, in steps, so the model's attempts land on time. */
const minute = (step: number) =>
  Effect.gen(function* () {
    for (let elapsed = 0; elapsed < 60; elapsed += step) {
      yield* TestClock.adjust(`${step} seconds`);
    }
  });

/**
 * A run and a tick each minute for `sending` minutes, then only checks for
 * `settling` more, and gives every event the ledger keeps. Given `runs`, a
 * run that sends nothing is put there with every other run's answer, and
 * the loop goes on; without it, such a run fails the loop.
 */
const loop = (options: {
  readonly scenarios: ReadonlyArray<Scenario>;
  readonly sending: number;
  readonly settling: number;
  readonly startAt?: string;
  readonly step?: number;
  readonly runs?: Array<Run.RunResult | Run.CannotSend>;
}) =>
  Effect.gen(function* () {
    if (options.startAt !== undefined) {
      yield* TestClock.setTime(DateTime.toEpochMillis(at(options.startAt)));
    }
    for (let index = 0; index < options.sending; index++) {
      const fired = Run.fire(undefined, yield* DateTime.now);
      const { runs } = options;
      if (runs === undefined) {
        yield* fired;
      } else {
        runs.push(
          yield* fired.pipe(
            Effect.catchTag("CannotSend", (error) => Effect.succeed(error)),
          ),
        );
      }
      yield* Tick.run(yield* DateTime.now);
      yield* minute(options.step ?? 1);
    }
    for (let index = 0; index < options.settling; index++) {
      yield* Checker.run(yield* DateTime.now, yield* Budget.make(40));
      yield* minute(options.step ?? 5);
    }
    yield* Checker.run(yield* DateTime.now, yield* Budget.make(40));
    const ledger = yield* Ledger;
    const page = yield* ledger.list({
      limit: 100,
      before: undefined,
      scenario: undefined,
      verdict: undefined,
    });
    return page.events;
  }).pipe(Effect.provideService(Scenarios, options.scenarios));

const verdicts = (events: ReadonlyArray<CanaryEventSummary>) =>
  events.map(
    (event) =>
      `${event.scenario} ${event.verdict}${event.finding === null ? "" : `: ${event.finding}`}`,
  );

const allRight = (events: ReadonlyArray<CanaryEventSummary>, count: number) => {
  expect(verdicts(events).filter((line) => !line.endsWith(" right"))).toEqual(
    [],
  );
  expect(events.length).toBe(count);
};

it.effect(
  "steady: every event delivered at once, and the API says so",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [steady],
        sending: 2,
        settling: 2,
      });
      allRight(events, 2);
    }).pipe(Effect.provide(worldOf({ waits: [1, 1] }))),
  { timeout: 30_000 },
);

it.effect(
  "fan-out: three deliveries for each event, one to each destination",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [fanOut],
        sending: 3,
        settling: 2,
      });
      allRight(events, 3);
    }).pipe(Effect.provide(worldOf({ waits: [1, 1] }))),
  { timeout: 30_000 },
);

it.effect(
  "retry: retried after each documented wait, delivered on the third attempt",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [retry],
        sending: 3,
        settling: 5,
      });
      allRight(events, 3);
    }).pipe(Effect.provide(worldOf({ waits: [30, 120] }))),
  { timeout: 30_000 },
);

it.effect(
  "timeout: the first attempt timed out and retried",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [timeout],
        sending: 2,
        settling: 3,
      });
      allRight(events, 2);
    }).pipe(Effect.provide(worldOf({ waits: [30, 120] }))),
  { timeout: 30_000 },
);

it.effect(
  "outage: sent during the outage, delivered once it is over",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [outage],
        startAt: "2026-11-30T02:57:00Z",
        sending: 8,
        settling: 50,
      });
      allRight(events, 8);
    }).pipe(Effect.provide(worldOf({ waits: documentedSeconds }))),
  { timeout: 60_000 },
);

it.effect(
  "exhausted: every attempt the schedule has, then failed",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [exhausted],
        sending: 2,
        settling: 3,
      });
      allRight(events, 2);
    }).pipe(Effect.provide(worldOf({ waits: [5, 10] }))),
  { timeout: 30_000 },
);

it.effect(
  "replay: replayed through the API once delivered, one more attempt arrives",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [replay],
        sending: 2,
        settling: 4,
      });
      allRight(events, 2);
    }).pipe(Effect.provide(worldOf({ waits: [1, 1] }))),
  { timeout: 30_000 },
);

it.effect(
  "a service that drops a retry makes the event wrong: it never arrived",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [retry],
        sending: 1,
        settling: 13,
      });
      expect(events.length).toBeGreaterThan(0);
      expect(new Set(verdicts(events))).toEqual(
        new Set(["retry wrong: Attempt 2 (retry): never arrived."]),
      );
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [30, 120],
          faults: { drop: (_, attempt) => attempt === 2 },
        }),
      ),
    ),
  { timeout: 30_000 },
);

it.effect(
  "a service that sends a retry late makes the event wrong: so many seconds late",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [retry],
        sending: 1,
        settling: 8,
      });
      expect(events.length).toBeGreaterThan(0);
      for (const line of verdicts(events)) {
        expect(line).toMatch(
          /^retry wrong: Attempt 2 \(retry\): 1[45]\d s late\.$/,
        );
      }
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [30, 120],
          faults: { delaySeconds: (_, attempt) => (attempt === 2 ? 200 : 0) },
        }),
      ),
    ),
  { timeout: 30_000 },
);

it.effect(
  "a service that changes a body makes the event wrong: the body changed",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [steady],
        sending: 1,
        settling: 2,
      });
      expect(new Set(verdicts(events))).toEqual(
        new Set([
          "steady wrong: Intact (steady): attempt 1: the body changed.",
        ]),
      );
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [1, 1],
          faults: { corrupt: () => true },
        }),
      ),
    ),
  { timeout: 30_000 },
);

it.effect(
  "a service that makes an attempt after one succeeded: the event, right, is opened again and wrong",
  () =>
    Effect.gen(function* () {
      yield* Run.fire(undefined, yield* DateTime.now);
      yield* minute(1);
      yield* Checker.run(yield* DateTime.now, yield* Budget.make(40));
      yield* minute(1);
      yield* Checker.run(yield* DateTime.now, yield* Budget.make(40));
      const ledger = yield* Ledger;
      const page = () =>
        ledger
          .list({
            limit: 100,
            before: undefined,
            scenario: undefined,
            verdict: undefined,
          })
          .pipe(Effect.map((found) => found.events));
      // Delivered once, and judged right.
      const before = yield* page();
      expect(before.length).toBeGreaterThan(0);
      allRight(before, 1);
      // The unexpected attempts arrive four minutes after the first.
      for (let index = 0; index < 4; index++) {
        yield* minute(1);
        yield* Checker.run(yield* DateTime.now, yield* Budget.make(40));
      }
      expect(new Set(verdicts(yield* page()))).toEqual(
        new Set([
          "steady wrong: Attempt 2 (steady): should not have been made.",
        ]),
      );
    }).pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(
        worldOf({
          waits: [1, 1],
          faults: { againAfterSeconds: () => 240 },
        }),
      ),
    ),
  { timeout: 30_000 },
);

it.effect(
  "verified: verified, retried, and each attempt signed fresh by Stripe's rules and the service's own",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [verified],
        sending: 2,
        settling: 5,
      });
      allRight(events, 2);
    }).pipe(Effect.provide(worldOf({ waits: [30, 120] }))),
  { timeout: 30_000 },
);

it.effect(
  "forged: answered 401, held, and nothing delivered by its deadline",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [forged],
        sending: 2,
        // Right only once its deadline has passed with nothing delivered.
        settling: 17,
      });
      allRight(events, 2);
    }).pipe(Effect.provide(worldOf({ waits: [30, 120] }))),
  { timeout: 30_000 },
);

/** Verified events under a service that gets their signatures wrong. */
const signedWrong = (faults: SignatureFaults) =>
  loop({ scenarios: [verified], sending: 1, settling: 8 }).pipe(
    Effect.provide(
      worldOf({ waits: [30, 120], faults: { signatures: faults } }),
    ),
  );

const findings = (events: ReadonlyArray<CanaryEventSummary>) => {
  expect(events.length).toBeGreaterThan(0);
  return new Set(verdicts(events));
};

it.effect(
  "a forged webhook delivered is said in as many words",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [forged],
        sending: 1,
        settling: 4,
      });
      expect(findings(events)).toEqual(
        new Set([
          "forged wrong: Sent: a forged webhook was accepted and delivered, though its signature does not match its body.",
        ]),
      );
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [30, 120],
          faults: { signatures: { forged: "delivered" } },
        }),
      ),
    ),
  { timeout: 30_000 },
);

it.effect(
  "a forged webhook answered 200 is wrong, though it was held",
  () =>
    Effect.gen(function* () {
      const events = yield* loop({
        scenarios: [forged],
        sending: 1,
        settling: 4,
      });
      expect(findings(events)).toEqual(
        new Set([
          "forged wrong: Sent: ingest accepted a forged webhook, answering 200 where it must hold it and answer 401.",
        ]),
      );
    }).pipe(
      Effect.provide(
        worldOf({
          waits: [30, 120],
          faults: { signatures: { forged: "accepted" } },
        }),
      ),
    ),
  { timeout: 30_000 },
);

it.effect(
  "a verified webhook's retry carrying the Stripe signature as it was sent is wrong",
  () =>
    Effect.gen(function* () {
      expect(findings(yield* signedWrong({ stale: true }))).toEqual(
        new Set([
          "verified wrong: Signed (verified): attempt 2: its Stripe-Signature carries the time of attempt 1, not its own.",
        ]),
      );
    }),
  { timeout: 30_000 },
);

it.effect(
  "a retry carrying the first attempt's signatures and times is wrong",
  () =>
    Effect.gen(function* () {
      expect(findings(yield* signedWrong({ reuseFirst: true }))).toEqual(
        new Set([
          "verified wrong: Signed (verified): attempt 2: its Stripe-Signature carries the time of attempt 1, not its own.",
        ]),
      );
    }),
  { timeout: 30_000 },
);

it.effect(
  "a delivery without the service's signature, or with one that does not verify, is wrong",
  () =>
    Effect.gen(function* () {
      expect(findings(yield* signedWrong({ oursMissing: true }))).toEqual(
        new Set([
          "verified wrong: Signed (verified): attempt 1: webhook-id, webhook-timestamp or webhook-signature did not arrive.",
        ]),
      );
      expect(findings(yield* signedWrong({ oursWrong: true }))).toEqual(
        new Set([
          "verified wrong: Signed (verified): attempt 1: its webhook-signature does not verify with the destination's signing secret.",
        ]),
      );
    }),
  { timeout: 30_000 },
);

it.effect(
  "a delivery that does not say it was verified is wrong",
  () =>
    Effect.gen(function* () {
      expect(findings(yield* signedWrong({ verifiedMissing: true }))).toEqual(
        new Set([
          "verified wrong: Signed (verified): attempt 1: x-durablehooks-verified did not arrive.",
        ]),
      );
    }),
  { timeout: 30_000 },
);

it.effect(
  "a destination's secret rolled after Acme read it is read again, never blamed on the service",
  () =>
    Effect.gen(function* () {
      const events = yield* signedWrong({ rolled: true });
      expect(events.length).toBeGreaterThan(0);
      expect(verdicts(events).filter((line) => line.includes("wrong"))).toEqual(
        [],
      );
    }),
  { timeout: 30_000 },
);

/** Runs of every scenario given, against a service that is behind. */
const behind = (options: {
  readonly before?: boolean;
  readonly refuseSources?: boolean;
  readonly refuseRouting?: { readonly status: number; readonly times: number };
  readonly sending?: number;
  readonly scenarios?: ReadonlyArray<Scenario>;
}) =>
  Effect.gen(function* () {
    const runs: Array<Run.RunResult | Run.CannotSend> = [];
    const events = yield* loop({
      scenarios: options.scenarios ?? [steady, verified, forged],
      sending: options.sending ?? 3,
      settling: 2,
      runs,
    });
    const ledger = yield* Ledger;
    const report = yield* Report.report(yield* DateTime.now);
    return {
      events,
      /** What each run answered: what it left out, or why it sent nothing. */
      said: runs.map((run) =>
        "message" in run ? `refused: ${run.message}` : run.unsent,
      ),
      routing: yield* (yield* Service).routing,
      notes: (yield* ledger.heartbeat).notes,
      expects: new Map(
        report.scenarios.map((scenario) => [scenario.name, scenario.expects]),
      ),
    };
  }).pipe(
    Effect.provide(
      worldOf({
        waits: [1, 1],
        ...(options.before === undefined ? {} : { before: options.before }),
        ...(options.refuseSources === undefined
          ? {}
          : { refuseSources: options.refuseSources }),
        ...(options.refuseRouting === undefined
          ? {}
          : { refuseRouting: options.refuseRouting }),
      }),
    ),
  );

it.effect(
  "against a service from before sources verified, the two are not sent, the report says why, and the others are judged as ever",
  () =>
    Effect.gen(function* () {
      const { events, notes, expects, said } = yield* behind({
        before: true,
      });
      // Only steady's, and all right: nothing of the two is judged.
      expect(new Set(events.map((event) => event.scenario))).toEqual(
        new Set(["steady"]),
      );
      allRight(events, 3);
      const reason =
        "not yet available on this service, which does not verify sources' signatures (it applied Acme's routing without its sources' `verify`)";
      // Each run sent steady's, and said why it left the two out.
      expect(said).toEqual(
        Array.from(
          { length: 3 },
          () => `Acme did not send verified and forged: ${reason}.`,
        ),
      );
      const note = `Not sent: ${reason}.`;
      expect(notes.get("verified")).toBe(note);
      expect(notes.get("forged")).toBe(note);
      expect(notes.get("steady")).toBeUndefined();
      expect(expects.get("verified")).toStartWith(note);
      expect(expects.get("steady")).toBe(steady.expects);
    }),
  { timeout: 30_000 },
);

it.effect(
  "against a service that refuses routing with sources, every other scenario's routing is applied and they are sent",
  () =>
    Effect.gen(function* () {
      const { events, notes } = yield* behind({ refuseSources: true });
      expect(new Set(events.map((event) => event.scenario))).toEqual(
        new Set(["steady"]),
      );
      allRight(events, 3);
      expect(notes.get("forged")).toBe(
        "Not sent: not yet available on this service, which does not verify sources' signatures (applying routing with sources that verify was answered 400: The routing could not be read).",
      );
    }),
  { timeout: 30_000 },
);

for (const status of [401, 429]) {
  it.effect(
    `routing refused once with a ${status} is Acme's setup failing: nothing is applied without the verifying sources, and the next run applies them all`,
    () =>
      Effect.gen(function* () {
        const { events, notes, routing, said } = yield* behind({
          refuseRouting: { status, times: 1 },
          sending: 3,
          scenarios: [verified, forged],
        });
        // The first run sent nothing, and said it was Acme's routing; the
        // next two sent both.
        expect(said).toEqual([
          "refused: Acme could not apply its routing through the service's API: Not now. Nothing was sent.",
          null,
          null,
        ]);
        // Never applied without `verified`'s and `forged`'s sources.
        expect(Object.keys(routing.sources ?? {}).length).toBeGreaterThan(0);
        // Each scenario sent once its routing was in force, and judged.
        expect(new Set(events.map((event) => event.scenario))).toEqual(
          new Set(["verified", "forged"]),
        );
        expect(events.length).toBe(4);
        expect(events.some((event) => event.verdict === "wrong")).toBe(false);
        for (const note of notes.values()) {
          expect(note).not.toContain("not yet available on this service");
        }
      }),
    { timeout: 30_000 },
  );
}

it.effect(
  "a run of only the verifying scenarios, against a service that is behind, sends nothing and says why",
  () =>
    Effect.gen(function* () {
      const refused = yield* Run.fire(["verified"], yield* DateTime.now).pipe(
        Effect.flip,
      );
      expect(refused._tag).toBe("CannotSend");
      expect(refused.message).toBe(
        "Acme did not send verified: not yet available on this service, which does not verify sources' signatures (it applied Acme's routing without its sources' `verify`). Nothing was sent.",
      );
      const ledger = yield* Ledger;
      const page = yield* ledger.list({
        limit: 100,
        before: undefined,
        scenario: undefined,
        verdict: undefined,
      });
      expect(page.events).toEqual([]);
      // A round still sends the rest.
      const round = yield* Run.fire(undefined, yield* DateTime.now);
      expect(round.events.map((event) => event.scenario)).toEqual(["steady"]);
    }).pipe(
      Effect.provideService(Scenarios, [steady, verified, forged]),
      Effect.provide(worldOf({ waits: [1, 1], before: true })),
    ),
  { timeout: 30_000 },
);
