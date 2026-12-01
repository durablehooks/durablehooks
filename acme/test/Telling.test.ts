/**
 * What Acme tells Slack. Through the whole loop against the model of the
 * service (`FakeService.ts`) on a `TestClock`, with a stand-in for Slack
 * that keeps what it is posted, with rounds run as the control plane runs
 * them: a scenario going wrong is told once, and its being right again
 * once; the service out of reach for three rounds is told once, and
 * reachable again once; a tick with nothing open says nothing of it either
 * way, and a round refused by it is heard; a post Slack could not take is
 * told by the next tick; two ticks at once tell it once; a tick whose
 * work fails still keeps what it heard.
 *
 * And `Telling.tell` alone, over the ledger with what it needs put in it,
 * for each race: ticks that overlap; a tick whose work took minutes
 * before it told; a write that fails after Slack took a post, or before
 * it; a Down Slack could not take, with a tick between, and its part back
 * before it was posted; failed ticks that overlap, one unable to take the
 * lease, still told as a Down before the success after them; a Down posted by a tick that could not decide
 * what changed; an hour of rows piled up behind a Down; a scenario wrong
 * again the tick it would have recovered, or with a wrong event past the
 * page of them a tick reads; one no longer sent; a trouble past the
 * findings it keeps; a message too long for Slack; tellings done that
 * cannot be forgotten; and no webhook set.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import {
  DateTime,
  Deferred,
  Duration,
  Effect,
  Fiber,
  Layer,
  Result,
} from "effect";
import { TestClock } from "effect/testing";
import * as LedgerD1 from "../src/adapters/LedgerD1.ts";
import * as ToldD1 from "../src/adapters/ToldD1.ts";
import { Ledger, LedgerError } from "../src/application/Ledger.ts";
import { Slack, SlackError } from "../src/application/Slack.ts";
import * as Run from "../src/application/Run.ts";
import * as Telling from "../src/application/Telling.ts";
import * as Tick from "../src/application/Tick.ts";
import { Told } from "../src/application/Told.ts";
import { maxLength } from "../src/domain/Notice.ts";
import * as Troubles from "../src/domain/Troubles.ts";
import { Scenarios } from "../src/scenarios/Scenarios.ts";
import { steady } from "../src/scenarios/Steady.ts";
import { at, eventAt, judged, TestDatabase, testDatabase } from "./support.ts";
import { worldOf } from "./World.ts";

const noon = at("2026-12-01T12:00:00Z");
const minutes = (count: number) =>
  DateTime.addDuration(noon, Duration.minutes(count));

/** Two moments a post waits on: when it is asked, and when it may answer. */
interface Hold {
  readonly asked: Deferred.Deferred<void>;
  readonly answer: Deferred.Deferred<void>;
}

/**
 * A stand-in for Slack that keeps every post, fails while told to, and
 * holds the next post when told to, until let go.
 */
const standIn = () => {
  const posts: Array<string> = [];
  const state: { failing: number; asked: number; hold: Hold | null } = {
    failing: 0,
    asked: 0,
    hold: null,
  };
  const layer = Layer.succeed(
    Slack,
    Slack.of({
      post: (message) =>
        Effect.gen(function* () {
          state.asked++;
          const hold = state.hold;
          if (hold !== null) {
            state.hold = null;
            yield* Deferred.succeed(hold.asked, undefined);
            yield* Deferred.await(hold.answer);
          }
          if (state.failing > 0) {
            state.failing--;
            return yield* new SlackError({
              status: 503,
              again: true,
              message: "down",
            });
          }
          posts.push(message.text);
          return "posted" as const;
        }),
    }),
  );
  return { posts, state, layer };
};

/** Ticks once, then moves the clock a minute in steps of `step` seconds. */
const tickAndWait = (step: number) =>
  Effect.gen(function* () {
    const result = yield* Tick.run(yield* DateTime.now);
    for (let elapsed = 0; elapsed < 60; elapsed += step) {
      yield* TestClock.adjust(`${step} seconds`);
    }
    return result;
  });

/**
 * Runs a round of every scenario, as the control plane or the deploy asks
 * for one, then ticks and moves the clock a minute as `tickAndWait` does.
 * A round the service cannot be reached for sends nothing, and fails;
 * what it heard is kept all the same.
 */
const roundAndWait = (step: number) =>
  Effect.gen(function* () {
    yield* Effect.result(Run.fire(undefined, yield* DateTime.now));
    return yield* tickAndWait(step);
  });

const matching = (posts: ReadonlyArray<string>, pattern: RegExp) =>
  posts.filter((post) => pattern.test(post));

/** The posts that tell of wrong events. */
const wrongPosts = /^\*Acme: \d+ events? came out wrong\*/;

it.effect(
  "a scenario going wrong is told once, and its being right again once",
  () => {
    const slack = standIn();
    let corrupting = true;
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      // Two rounds' events have their bodies changed on the way.
      yield* roundAndWait(1);
      yield* roundAndWait(1);
      corrupting = false;
      // The second tick told the first round's; the third tells nothing
      // new of the second's.
      yield* roundAndWait(1);
      expect(slack.posts).toHaveLength(1);
      const [wrong] = slack.posts;
      expect(wrong).toBe(
        [
          "*Acme: 1 event came out wrong*, checked by 2026-12-01 12:01 UTC (sent 2026-12-01 12:00 UTC)",
          "• *steady*, 1 event. It expects: Delivered on its first attempt, within seconds of being sent.",
          "    – Intact (steady): attempt 1: the body changed. (1)",
          "Each is on the control plane's Canary tab.",
        ].join("\n"),
      );

      // An hour and more of events coming out right.
      for (let minute = 0; minute < 62; minute++) {
        yield* roundAndWait(30);
      }
      expect(matching(slack.posts, wrongPosts)).toHaveLength(1);
      const recovered = matching(slack.posts, /is right again/);
      expect(recovered).toHaveLength(1);
      // Told at 12:01 (the first round's one) and 12:02 (the second's,
      // counted); right again an hour after the last.
      expect(recovered[0]).toBe(
        [
          "*Acme: steady is right again*, at 2026-12-01 13:02 UTC",
          "• steady: none of its events has come out wrong since 2026-12-01 12:02 UTC, and at least one event sent since came out right; 2 events came out wrong from 2026-12-01 12:01 UTC",
        ].join("\n"),
      );
      // And nothing more is said of it.
      for (let minute = 0; minute < 5; minute++) {
        yield* roundAndWait(30);
      }
      expect(slack.posts).toHaveLength(2);
    }).pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(
        worldOf({
          waits: [1, 1],
          faults: { corrupt: () => corrupting },
          slack: slack.layer,
        }),
      ),
    );
  },
  { timeout: 60_000 },
);

it.effect(
  "the service out of reach is told once, after three rounds, and reachable again once",
  () => {
    const slack = standIn();
    let unreachable = false;
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      yield* roundAndWait(1);
      yield* roundAndWait(1);
      unreachable = true;
      yield* roundAndWait(1);
      yield* roundAndWait(1);
      expect(matching(slack.posts, /cannot reach/)).toEqual([]);
      yield* roundAndWait(1);
      // Ingest takes no webhook, and the API answers no read of the
      // events sent before.
      expect(matching(slack.posts, /cannot reach/)).toEqual([
        [
          "*Acme cannot reach the service*",
          "• ingest: every call failed, 3 times in a row since 2026-12-01 12:02 UTC (last: no answer ×1)",
          "• the API: every call failed, 3 times in a row since 2026-12-01 12:02 UTC (last: no answer ×1)",
        ].join("\n"),
      ]);
      for (let minute = 0; minute < 5; minute++) {
        yield* roundAndWait(1);
      }
      expect(matching(slack.posts, /cannot reach/)).toHaveLength(1);
      expect(matching(slack.posts, /reaches the service again/)).toEqual([]);

      unreachable = false;
      yield* roundAndWait(1);
      yield* roundAndWait(1);
      expect(matching(slack.posts, /reaches the service again/)).toEqual([
        [
          "*Acme reaches the service again*",
          "• ingest: at 2026-12-01 12:10 UTC, after 8 minutes (from 2026-12-01 12:02 UTC)",
          "• the API: at 2026-12-01 12:10 UTC, after 8 minutes (from 2026-12-01 12:02 UTC)",
        ].join("\n"),
      ]);
      expect(matching(slack.posts, /cannot reach/)).toHaveLength(1);
    }).pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(
        worldOf({
          waits: [1, 1],
          faults: { unreachable: () => unreachable },
          slack: slack.layer,
        }),
      ),
    );
  },
  { timeout: 60_000 },
);

it.effect(
  "a tick with nothing open says nothing of the service: only calls made find it out of reach, or back",
  () => {
    const slack = standIn();
    let unreachable = true;
    return Effect.gen(function* () {
      const told = yield* Told;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      // Nothing is open, so no tick calls the service: none is heard.
      for (let minute = 0; minute < 5; minute++) {
        expect((yield* tickAndWait(30)).fetches).toBe(0);
      }
      expect(yield* told.observations(10)).toEqual([]);
      expect(slack.posts).toEqual([]);

      // Three rounds, each refused by an API that does not answer: each
      // is heard, and the tick after the third tells it.
      for (let round = 0; round < 3; round++) {
        yield* roundAndWait(30);
      }
      expect(slack.posts).toEqual([
        [
          "*Acme cannot reach the service*",
          "• the API: every call failed, 3 times in a row since 2026-12-01 12:05 UTC (last: no answer ×1)",
        ].join("\n"),
      ]);

      // The service is back, but no tick calls it: nothing is said.
      unreachable = false;
      for (let minute = 0; minute < 3; minute++) {
        yield* tickAndWait(30);
      }
      expect(slack.posts).toHaveLength(1);
      // A round reaches it, and the tick after says so.
      yield* roundAndWait(30);
      expect(slack.posts.slice(1)).toEqual([
        [
          "*Acme reaches the service again*",
          "• the API: at 2026-12-01 12:11 UTC, after 6 minutes (from 2026-12-01 12:05 UTC)",
        ].join("\n"),
      ]);
    }).pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(
        worldOf({
          waits: [1, 1],
          faults: { unreachable: () => unreachable },
          slack: slack.layer,
        }),
      ),
    );
  },
  { timeout: 60_000 },
);

it.effect(
  "a post Slack could not take is told by the next tick",
  () => {
    const slack = standIn();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      yield* roundAndWait(1);
      slack.state.failing = 1;
      const second = yield* roundAndWait(1);
      expect(second.told).toBe(0);
      expect(slack.state.asked).toBe(1);
      expect(slack.posts).toEqual([]);
      const third = yield* roundAndWait(1);
      expect(third.told).toBe(1);
      // The post as the second tick decided it; the third tick's events
      // say nothing new, and are counted.
      expect(slack.posts).toHaveLength(1);
      expect(slack.posts[0]).toMatch(
        /^\*Acme: 1 event came out wrong\*, checked by 2026-12-01 12:01 UTC \(sent 2026-12-01 12:00 UTC\)/,
      );
      yield* roundAndWait(1);
      expect(slack.posts).toHaveLength(1);
    }).pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(
        worldOf({
          waits: [1, 1],
          faults: { corrupt: () => true },
          slack: slack.layer,
        }),
      ),
    );
  },
  { timeout: 60_000 },
);

it.effect(
  "two ticks at once tell it once",
  () => {
    const slack = standIn();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      yield* roundAndWait(1);
      const now = yield* DateTime.now;
      const both = yield* Effect.all([Tick.run(now), Tick.run(now)], {
        concurrency: 2,
      });
      expect(both.map((tick) => tick.told).sort()).toEqual([0, 1]);
      expect(slack.posts).toHaveLength(1);
    }).pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(
        worldOf({
          waits: [1, 1],
          faults: { corrupt: () => true },
          slack: slack.layer,
        }),
      ),
    );
  },
  { timeout: 60_000 },
);

it.effect(
  "a tick whose work fails still keeps what it heard of the service, and fails with its own error",
  () => {
    let unreachable = false;
    let pruneFails = false;
    const pruning = Layer.effect(
      Ledger,
      Effect.map(Ledger, (ledger) =>
        Ledger.of({
          ...ledger,
          prune: (input) =>
            pruneFails
              ? Effect.fail(
                  new LedgerError({
                    operation: "Ledger.prune",
                    message: "the ledger failed",
                  }),
                )
              : ledger.prune(input),
        }),
      ),
    );
    return Effect.gen(function* () {
      const told = yield* Told;
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      // A round's events are open, and what the round heard is folded in.
      yield* roundAndWait(1);
      expect(yield* told.observations(10)).toEqual([]);

      // The API does not answer the tick's checks, and its prune fails.
      unreachable = true;
      pruneFails = true;
      const failed = yield* Effect.result(Tick.run(yield* DateTime.now));
      expect(Result.isFailure(failed)).toBe(true);
      if (Result.isFailure(failed)) {
        expect(failed.failure).toMatchObject({ operation: "Ledger.prune" });
      }
      expect(
        (yield* told.observations(10)).map((observed) => observed.part),
      ).toEqual(["api"]);
    }).pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(
        worldOf({
          waits: [1, 1],
          faults: { unreachable: () => unreachable },
          ledger: pruning,
        }),
      ),
    );
  },
  { timeout: 60_000 },
);

/** Calls of `Told` that fail, as many times as each is told to. */
interface Breaks {
  settled: number;
  writeTrouble: number;
  rightSince: number;
  forgetDone: number;
}

const unbroken = (): Breaks => ({
  settled: 0,
  writeTrouble: 0,
  rightSince: 0,
  forgetDone: 0,
});

const broken = (operation: string) =>
  Effect.fail(new LedgerError({ operation, message: "the ledger failed" }));

/** The ledger and `Told` on it, with `breaks` failing its calls. */
const storeOf = (breaks: Breaks = unbroken(), database = TestDatabase) =>
  Layer.mergeAll(
    LedgerD1.layer,
    Layer.effect(
      Told,
      Effect.map(Told, (told) =>
        Told.of({
          ...told,
          settled: (seq, count) =>
            breaks.settled > 0
              ? Effect.suspend(() => {
                  breaks.settled--;
                  return broken("Told.settled");
                })
              : told.settled(seq, count),
          writeTrouble: (scenario, trouble) =>
            breaks.writeTrouble > 0
              ? Effect.suspend(() => {
                  breaks.writeTrouble--;
                  return broken("Told.writeTrouble");
                })
              : told.writeTrouble(scenario, trouble),
          rightSince: (scenario, from) =>
            breaks.rightSince > 0
              ? Effect.suspend(() => {
                  breaks.rightSince--;
                  return broken("Told.rightSince");
                })
              : told.rightSince(scenario, from),
          forgetDone: Effect.suspend(() => {
            if (breaks.forgetDone > 0) {
              breaks.forgetDone--;
              return broken("Told.forgetDone");
            }
            return told.forgetDone;
          }),
        }),
      ),
    ).pipe(Layer.provide(ToldD1.layer)),
  ).pipe(Layer.provide(database));

/** Telling alone, with nothing heard of the service. */
const tell = (now: DateTime.Utc) => Telling.tell(now, { ingest: [], api: [] });

const holdNext = (slack: ReturnType<typeof standIn>) =>
  Effect.gen(function* () {
    const hold: Hold = {
      asked: yield* Deferred.make<void>(),
      answer: yield* Deferred.make<void>(),
    };
    slack.state.hold = hold;
    return hold;
  });

/** Runs a test on the ledger, `Told` broken as told, the stand-in, and steady. */
const steadyIn =
  (slack: ReturnType<typeof standIn>, breaks?: Breaks) =>
  <A, E>(effect: Effect.Effect<A, E, Told | Slack | Ledger>) =>
    effect.pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(Layer.merge(storeOf(breaks), slack.layer)),
    );

it.effect(
  "of two ticks at once, the one holding the lease tells; the other tells nothing, and the next tells what came since",
  () => {
    const slack = standIn();
    return Effect.gen(function* () {
      yield* judged(eventAt(noon, 0), "wrong", "the body changed");
      const hold = yield* holdNext(slack);
      const first = yield* Effect.forkChild(tell(minutes(1)));
      yield* Deferred.await(hold.asked);

      // While the first waits on Slack: a new finding, and a second tick.
      yield* judged(eventAt(minutes(1), 0), "wrong", "never arrived");
      const second = yield* tell(
        DateTime.addDuration(minutes(1), Duration.seconds(30)),
      );
      expect(second).toBe(0);
      expect(slack.state.asked).toBe(1);

      yield* Deferred.succeed(hold.answer, undefined);
      expect(yield* Fiber.join(first)).toBe(1);
      expect(yield* tell(minutes(2))).toBe(1);

      expect(slack.posts).toHaveLength(2);
      expect(slack.posts[0]).toContain("the body changed");
      expect(slack.posts[0]).not.toContain("never arrived");
      expect(slack.posts[1]).toContain("1 event, a new finding");
      expect(slack.posts[1]).toContain("never arrived");
      expect(yield* tell(minutes(3))).toBe(0);
    }).pipe(steadyIn(slack));
  },
);

it.effect(
  "the lease runs from when it is taken: a tick whose work took minutes holds it through its telling, and past it",
  () => {
    const slack = standIn();
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      yield* judged(eventAt(noon, 0), "wrong", "the body changed");
      // The tick's work took two and a half minutes before it told.
      yield* TestClock.adjust("150 seconds");
      const hold = yield* holdNext(slack);
      const first = yield* Effect.forkChild(tell(noon));
      yield* Deferred.await(hold.asked);

      // Slack never answers, and the telling is given up at its bound,
      // more than three minutes after the tick began.
      yield* TestClock.adjust("61 seconds");
      expect(yield* Fiber.join(first)).toBe(0);
      // What it began may still be landing: no tick tells yet.
      expect(yield* tell(yield* DateTime.now)).toBe(0);
      expect(slack.state.asked).toBe(1);

      // Once the lease has lapsed, the next tick posts what was decided.
      yield* TestClock.adjust("120 seconds");
      expect(yield* tell(yield* DateTime.now)).toBe(1);
      expect(slack.posts).toHaveLength(1);
      expect(slack.posts[0]).toContain("the body changed");
    }).pipe(steadyIn(slack));
  },
);

it.effect(
  "a write that fails after Slack took a post loses nothing: the post is made again, once, and nothing is counted twice",
  () => {
    const slack = standIn();
    const breaks: Breaks = { ...unbroken(), settled: 1 };
    return Effect.gen(function* () {
      const told = yield* Told;
      yield* judged(eventAt(noon, 0), "wrong", "the body changed");

      const failed = yield* Effect.result(tell(minutes(1)));
      expect(Result.isFailure(failed)).toBe(true);
      expect(slack.posts).toHaveLength(1);
      // Its accounting was kept before it was posted.
      expect((yield* told.troubles).get("steady")?.wrongs).toBe(1);
      expect(yield* told.untold(10)).toEqual([]);

      // The lease was given back: the next tick tells, and posts it again,
      // not knowing Slack took it.
      expect(yield* tell(minutes(2))).toBe(1);
      expect(slack.posts).toHaveLength(2);
      expect(slack.posts[1]).toBe(slack.posts[0] ?? "");
      expect((yield* told.troubles).get("steady")?.wrongs).toBe(1);
      expect(yield* told.tellings).toEqual([]);
      expect(yield* tell(minutes(3))).toBe(0);
      expect(slack.posts).toHaveLength(2);
    }).pipe(steadyIn(slack, breaks));
  },
);

it.effect(
  "a change that could not be made is made by the next tick, before anything is posted",
  () => {
    const slack = standIn();
    const breaks: Breaks = { ...unbroken(), writeTrouble: 1 };
    return Effect.gen(function* () {
      const told = yield* Told;
      yield* judged(eventAt(noon, 0), "wrong", "the body changed");

      // The failed change is logged, and nothing is posted.
      expect(yield* tell(minutes(1))).toBe(0);
      expect(slack.posts).toEqual([]);
      // The event is told, and its count waits in the decision kept.
      expect(yield* told.untold(10)).toEqual([]);
      expect((yield* told.troubles).get("steady")).toBeUndefined();

      expect(yield* tell(minutes(2))).toBe(1);
      expect(slack.posts[0]).toMatch(
        /^\*Acme: 1 event came out wrong\*, checked by 2026-12-01 12:01 UTC/,
      );
      expect((yield* told.troubles).get("steady")?.wrongs).toBe(1);
    }).pipe(steadyIn(slack, breaks));
  },
);

it.effect(
  "tellings all done that cannot be forgotten still count what Slack took, and are forgotten by the next tick",
  () => {
    const slack = standIn();
    const breaks: Breaks = { ...unbroken(), forgetDone: 1 };
    return Effect.gen(function* () {
      const told = yield* Told;
      yield* judged(eventAt(noon, 0), "wrong", "the body changed");

      expect(yield* tell(minutes(1))).toBe(1);
      expect(slack.posts).toHaveLength(1);
      // Settled, so never posted again, but not yet forgotten.
      expect((yield* told.tellings).map((item) => item.settled)).toEqual([1]);

      expect(yield* tell(minutes(2))).toBe(0);
      expect(slack.posts).toHaveLength(1);
      expect(yield* told.tellings).toEqual([]);
    }).pipe(steadyIn(slack, breaks));
  },
);

it.effect(
  "with no webhook set, what was decided is settled, and no post is counted as one Slack took",
  () => {
    const asked: Array<string> = [];
    const disabled = Layer.succeed(
      Slack,
      Slack.of({
        post: (message) =>
          Effect.sync(() => {
            asked.push(message.text);
            return "disabled" as const;
          }),
      }),
    );
    return Effect.gen(function* () {
      const told = yield* Told;
      yield* judged(eventAt(noon, 0), "wrong", "the body changed");

      expect(yield* tell(minutes(1))).toBe(0);
      expect(asked).toHaveLength(1);
      expect(yield* told.untold(10)).toEqual([]);
      expect(yield* told.tellings).toEqual([]);

      expect(yield* tell(minutes(2))).toBe(0);
      expect(asked).toHaveLength(1);
    }).pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(Layer.merge(storeOf(), disabled)),
    );
  },
);

it.effect(
  "a Down Slack could not take is posted by a later tick, with a tick between, and before its Back though the part came back first",
  () => {
    const slack = standIn();
    const down = { ingest: [0], api: [] };
    const up = { ingest: [200], api: [] };
    return Effect.gen(function* () {
      expect(yield* Telling.tell(minutes(0), down)).toBe(0);
      expect(yield* Telling.tell(minutes(1), down)).toBe(0);

      // The third tick down decides it, and Slack cannot take it; a tick
      // runs while it waits.
      const hold = yield* holdNext(slack);
      slack.state.failing = 1;
      const third = yield* Effect.forkChild(Telling.tell(minutes(2), down));
      yield* Deferred.await(hold.asked);
      expect(
        yield* Telling.tell(
          DateTime.addDuration(minutes(2), Duration.seconds(30)),
          down,
        ),
      ).toBe(0);
      yield* Deferred.succeed(hold.answer, undefined);
      expect(yield* Fiber.join(third)).toBe(0);
      expect(slack.posts).toEqual([]);

      // Back before it was ever said down: said down, then back.
      expect(yield* Telling.tell(minutes(3), up)).toBe(2);
      expect(slack.posts).toEqual([
        [
          "*Acme cannot reach the service*",
          "• ingest: every call failed, 3 times in a row since 2026-12-01 12:00 UTC (last: no answer ×1)",
        ].join("\n"),
        [
          "*Acme reaches the service again*",
          "• ingest: at 2026-12-01 12:03 UTC, after 3 minutes (from 2026-12-01 12:00 UTC)",
        ].join("\n"),
      ]);
      expect(yield* Telling.tell(minutes(4), up)).toBe(0);
    }).pipe(steadyIn(slack));
  },
);

it.effect("a Back is never posted while its Down waits for Slack", () => {
  const slack = standIn();
  const down = { ingest: [0], api: [] };
  const up = { ingest: [200], api: [] };
  return Effect.gen(function* () {
    yield* Telling.tell(minutes(0), down);
    yield* Telling.tell(minutes(1), down);
    slack.state.failing = 2;
    expect(yield* Telling.tell(minutes(2), down)).toBe(0);
    // Back now; the Down is tried first, and Slack still cannot take it.
    expect(yield* Telling.tell(minutes(3), up)).toBe(0);
    expect(slack.state.asked).toBe(2);
    expect(slack.posts).toEqual([]);
    expect(yield* Telling.tell(minutes(4), up)).toBe(2);
    expect(slack.posts.map((post) => post.split("\n")[0])).toEqual([
      "*Acme cannot reach the service*",
      "*Acme reaches the service again*",
    ]);
  }).pipe(steadyIn(slack));
});

it.effect(
  "a tick that cannot take the lease still counts: three failed ticks that overlap are told as a Down, before the success after them",
  () => {
    const slack = standIn();
    const down = { ingest: [0], api: [] };
    const up = { ingest: [200], api: [] };
    return Effect.gen(function* () {
      // Tick 1 fails.
      expect(yield* Telling.tell(minutes(0), down)).toBe(0);

      // Tick 2 fails, and holds the lease while it posts something else.
      yield* judged(eventAt(minutes(1), 0), "wrong", "the body changed");
      const hold = yield* holdNext(slack);
      const second = yield* Effect.forkChild(Telling.tell(minutes(1), down));
      yield* Deferred.await(hold.asked);

      // Tick 3 fails, and cannot take the lease.
      expect(yield* Telling.tell(minutes(2), down)).toBe(0);
      expect(slack.state.asked).toBe(1);
      yield* Deferred.succeed(hold.answer, undefined);
      expect(yield* Fiber.join(second)).toBe(1);

      // Tick 4 reaches the service: tick 3's failure is folded in first.
      expect(yield* Telling.tell(minutes(3), up)).toBe(2);
      expect(slack.posts.slice(1)).toEqual([
        [
          "*Acme cannot reach the service*",
          "• ingest: every call failed, 3 times in a row since 2026-12-01 12:00 UTC (last: no answer ×1)",
        ].join("\n"),
        [
          "*Acme reaches the service again*",
          "• ingest: at 2026-12-01 12:03 UTC, after 3 minutes (from 2026-12-01 12:00 UTC)",
        ].join("\n"),
      ]);
      expect(
        yield* Effect.flatMap(Told, (told) => told.observations(10)),
      ).toEqual([]);
      expect(yield* Telling.tell(minutes(4), up)).toBe(0);
      expect(slack.posts).toHaveLength(3);
    }).pipe(steadyIn(slack));
  },
);

/** A scenario in trouble that has had nothing wrong since `minutes(-70)`. */
const quiet = (findings: ReadonlyArray<string>): Troubles.Trouble => ({
  wrong: true,
  since: minutes(-90),
  lastWrongAt: minutes(-70),
  wrongs: 3,
  findings,
});

/** The first line of each post. */
const headings = (posts: ReadonlyArray<string>) =>
  posts.map((post) => post.split("\n")[0]);

it.effect(
  "a Down Slack could not take is posted, and counted, by the next tick, though that tick cannot decide what changed",
  () => {
    const slack = standIn();
    const breaks = unbroken();
    const down = { ingest: [0], api: [] };
    return Effect.gen(function* () {
      const told = yield* Told;
      // A scenario quiet long enough that each tick asks if it is right.
      yield* told.writeTrouble("steady", quiet(["x"]));
      yield* Telling.tell(minutes(0), down);
      yield* Telling.tell(minutes(1), down);
      slack.state.failing = 1;
      expect(yield* Telling.tell(minutes(2), down)).toBe(0);
      expect(slack.posts).toEqual([]);

      // The Down Slack took is counted, though the decision failed.
      breaks.rightSince = 1;
      expect(yield* Telling.tell(minutes(3), down)).toBe(1);
      expect(headings(slack.posts)).toEqual([
        "*Acme cannot reach the service*",
      ]);
      expect(yield* told.tellings).toEqual([]);

      // The next tick decides again, and has nothing more to say.
      expect(yield* Telling.tell(minutes(4), down)).toBe(0);
      expect(slack.posts).toHaveLength(1);
    }).pipe(steadyIn(slack, breaks));
  },
);

it.effect(
  "behind a Down Slack could not take, rows do not pile up, and a backlog of them is forgotten in one statement",
  () => {
    const slack = standIn();
    const statements: Array<string> = [];
    let counting = false;
    const database = testDatabase((statement) => {
      if (counting) {
        statements.push(statement);
      }
    });
    const down = { ingest: [0], api: [] };
    const up = { ingest: [200], api: [] };
    return Effect.gen(function* () {
      const told = yield* Told;
      yield* Telling.tell(minutes(0), down);
      yield* Telling.tell(minutes(1), down);
      // The Down, and an hour of the part still failing: each tick's
      // changes are made and its row forgotten, behind the Down.
      slack.state.failing = 1_000;
      for (let minute = 2; minute < 62; minute++) {
        expect(yield* Telling.tell(minutes(minute), down)).toBe(0);
      }
      expect(yield* told.tellings).toHaveLength(1);
      // A backlog as a ledger that failed to forget them would hold.
      for (let n = 0; n < 100; n++) {
        const row = yield* told.record(minutes(61), [], {
          told: [],
          reach: [],
          troubles: [],
          folded: [],
        });
        yield* told.applied(row.seq);
      }
      expect(yield* told.tellings).toHaveLength(101);

      slack.state.failing = 0;
      counting = true;
      expect(yield* Telling.tell(minutes(62), up)).toBe(2);
      counting = false;
      expect(headings(slack.posts)).toEqual([
        "*Acme cannot reach the service*",
        "*Acme reaches the service again*",
      ]);
      expect(yield* told.tellings).toEqual([]);
      // Well within the 50 queries a Worker on the free plan may make.
      expect(statements.length).toBeLessThan(20);
      expect(
        statements.filter((statement) =>
          /^\s*delete\s+from\s+tellings\b/i.test(statement),
        ),
      ).toHaveLength(1);
    }).pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(Layer.merge(storeOf(unbroken(), database), slack.layer)),
    );
  },
);

it.effect(
  "a scenario with a wrong event untold past the page of them a tick reads is not said to be right again",
  () => {
    const slack = standIn();
    return Effect.gen(function* () {
      const told = yield* Told;
      yield* told.writeTrouble("steady", quiet(["x"]));
      yield* judged(eventAt(minutes(-65), 0), "right", null);
      // A page of another scenario's wrong events comes first.
      for (let minute = 0; minute < Telling.wrongPerTick / 50; minute++) {
        for (let n = 0; n < 50; n++) {
          yield* judged(
            eventAt(minutes(-60 + minute), n, "retired"),
            "wrong",
            "never arrived",
          );
        }
      }
      yield* judged(eventAt(minutes(-1), 0), "wrong", "late");

      yield* tell(noon);
      yield* tell(minutes(1));
      expect(headings(slack.posts)).toEqual([
        `*Acme: ${Telling.wrongPerTick} events came out wrong*, checked by 2026-12-01 12:00 UTC (sent 2026-12-01 11:00 UTC to 11:09 UTC)`,
        "*Acme: 1 event came out wrong*, checked by 2026-12-01 12:01 UTC (sent 2026-12-01 11:59 UTC)",
      ]);
      expect((yield* told.troubles).get("steady")?.wrong).toBe(true);
    }).pipe(steadyIn(slack));
  },
  { timeout: 30_000 },
);

it.effect(
  "a scenario with a wrong event found this tick is not said to be right again, whether or not Slack took the Wrong",
  () => {
    const slack = standIn();
    return Effect.gen(function* () {
      const told = yield* Told;
      yield* told.writeTrouble(
        "steady",
        quiet([Troubles.findingKey("the body changed")]),
      );
      yield* judged(eventAt(minutes(-65), 0), "right", null);
      yield* judged(eventAt(minutes(-1), 0), "wrong", "never arrived");

      slack.state.failing = 1;
      expect(yield* tell(noon)).toBe(0);
      const [kept] = yield* told.tellings;
      expect(kept?.posts).toHaveLength(1);
      expect(kept?.posts[0]).toContain("never arrived");

      expect(yield* tell(minutes(1))).toBe(1);
      expect(yield* tell(minutes(2))).toBe(0);
      expect(
        slack.posts.filter((post) => post.includes("right again")),
      ).toEqual([]);
      expect((yield* told.troubles).get("steady")?.lastWrongAt).toEqual(noon);
    }).pipe(steadyIn(slack));
  },
);

it.effect("a scenario no longer sent is never said to be right again", () => {
  const slack = standIn();
  return Effect.gen(function* () {
    const told = yield* Told;
    for (const scenario of ["retired", "steady"]) {
      yield* told.writeTrouble(scenario, quiet(["x"]));
      yield* judged(eventAt(minutes(-65), 0, scenario), "right", null);
    }
    expect(yield* tell(noon)).toBe(1);
    expect(slack.posts).toHaveLength(1);
    expect(slack.posts[0]).toMatch(/^\*Acme: steady is right again\*/);
    expect((yield* told.troubles).get("retired")?.wrong).toBe(true);
    expect(yield* tell(minutes(1))).toBe(0);
  }).pipe(steadyIn(slack));
});

it.effect(
  "past the findings a trouble keeps, a new finding is counted, never said",
  () => {
    const slack = standIn();
    return Effect.gen(function* () {
      const told = yield* Told;
      const kept = Array.from(
        { length: Troubles.findingsKept },
        (_, n) => `finding ${String.fromCharCode(97 + n)}`,
      );
      yield* told.writeTrouble("steady", {
        ...quiet(kept),
        lastWrongAt: minutes(-1),
      });
      for (const minute of [0, 1]) {
        yield* judged(eventAt(minutes(minute), 0), "wrong", "finding new");
        expect(yield* tell(minutes(minute + 1))).toBe(0);
      }
      expect(slack.posts).toEqual([]);
      const trouble = (yield* told.troubles).get("steady");
      expect(trouble?.wrongs).toBe(5);
      expect(trouble?.findings).toEqual(kept);
    }).pipe(steadyIn(slack));
  },
);

it.effect(
  "a message too long for Slack says the scenarios that fit, and the rest the next tick, each once",
  () => {
    const slack = standIn();
    const names = Array.from({ length: 10 }, (_, n) => `gone-${n}`);
    return Effect.gen(function* () {
      for (const name of names) {
        for (const n of [0, 1, 2]) {
          yield* judged(
            eventAt(noon, n, name),
            "wrong",
            `${"a long finding ".repeat(14)}${String.fromCharCode(97 + n)}`,
          );
        }
      }
      let minute = 1;
      while (
        minute < 10 &&
        (yield* Effect.flatMap(Told, (told) => told.untold(1))).length > 0
      ) {
        yield* tell(minutes(minute));
        minute++;
      }
      expect(slack.posts.length).toBeGreaterThan(1);
      for (const post of slack.posts) {
        expect(post.length).toBeLessThanOrEqual(maxLength);
      }
      const said = slack.posts.flatMap((post) =>
        [...post.matchAll(/^• \*(gone-\d)\*/gm)].map((match) => match[1]),
      );
      expect([...said].sort()).toEqual(names);
    }).pipe(steadyIn(slack));
  },
);
