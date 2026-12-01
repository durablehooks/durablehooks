/**
 * What Acme tells Slack, through the whole loop against the model of the
 * service (`FakeService.ts`) on a `TestClock`, with a stand-in for Slack
 * that keeps what it is posted: a scenario going wrong is told once, and
 * its being right again once; the service out of reach for three ticks is
 * told once, and reachable again once; a post Slack could not take is
 * told by the next tick; two ticks at once tell it once.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { Slack, SlackError } from "../src/application/Slack.ts";
import * as Tick from "../src/application/Tick.ts";
import { Scenarios } from "../src/scenarios/Scenarios.ts";
import { steady } from "../src/scenarios/Steady.ts";
import { at } from "./support.ts";
import { worldOf } from "./World.ts";

const noon = at("2026-12-01T12:00:00Z");

/** A stand-in for Slack that keeps every post, and fails while told to. */
const standIn = () => {
  const posts: Array<string> = [];
  const state = { failing: 0, asked: 0 };
  const layer = Layer.succeed(
    Slack,
    Slack.of({
      post: (message) =>
        Effect.suspend(() => {
          state.asked++;
          if (state.failing > 0) {
            state.failing--;
            return Effect.fail(
              new SlackError({ status: 503, again: true, message: "down" }),
            );
          }
          posts.push(message.text);
          return Effect.void;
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
      // Two ticks' events have their bodies changed on the way.
      yield* tickAndWait(1);
      yield* tickAndWait(1);
      corrupting = false;
      // The second tick told the first tick's; the third tells nothing
      // new of the second's.
      yield* tickAndWait(1);
      expect(slack.posts).toHaveLength(1);
      const [wrong] = slack.posts;
      // The first tick sends what was due in the two minutes before too.
      expect(wrong).toBe(
        [
          "*Acme: 18 events came out wrong*, checked by 2026-12-01 12:01 UTC (sent 2026-12-01 12:00 UTC)",
          "• *steady*, 18 events. It expects: Delivered on its first attempt, within seconds of being sent.",
          "    – Intact (steady): attempt 1: the body changed. (18)",
          "Each is on the control plane's Canary tab.",
        ].join("\n"),
      );

      // An hour and more of events coming out right.
      for (let minute = 0; minute < 62; minute++) {
        yield* tickAndWait(30);
      }
      expect(matching(slack.posts, wrongPosts)).toHaveLength(1);
      const recovered = matching(slack.posts, /is right again/);
      expect(recovered).toHaveLength(1);
      // Told at 12:01 (the first tick's 18) and 12:02 (the second's 6,
      // counted); right again an hour after the last.
      expect(recovered[0]).toBe(
        [
          "*Acme: steady is right again*, at 2026-12-01 13:02 UTC",
          "• steady: none of its events has come out wrong since 2026-12-01 12:02 UTC, and those sent since have come out right; 24 events came out wrong from 2026-12-01 12:01 UTC",
        ].join("\n"),
      );
      // And nothing more is said of it.
      for (let minute = 0; minute < 5; minute++) {
        yield* tickAndWait(30);
      }
      expect(slack.posts).toHaveLength(2);
    }).pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(
        worldOf({
          waits: [1, 1],
          volume: 1,
          faults: { corrupt: () => corrupting },
          slack: slack.layer,
        }),
      ),
    );
  },
  { timeout: 60_000 },
);

it.effect(
  "the service out of reach is told once, after three ticks, and reachable again once",
  () => {
    const slack = standIn();
    let unreachable = false;
    return Effect.gen(function* () {
      yield* TestClock.setTime(DateTime.toEpochMillis(noon));
      yield* tickAndWait(1);
      yield* tickAndWait(1);
      unreachable = true;
      yield* tickAndWait(1);
      yield* tickAndWait(1);
      expect(matching(slack.posts, /cannot reach/)).toEqual([]);
      yield* tickAndWait(1);
      // Ingest takes no webhook, and the API answers no read of the
      // events sent before.
      expect(matching(slack.posts, /cannot reach/)).toEqual([
        [
          "*Acme cannot reach the service*",
          "• ingest: every call failed, 3 ticks in a row since 2026-12-01 12:02 UTC (last: no answer ×6)",
          "• the API: every call failed, 3 ticks in a row since 2026-12-01 12:02 UTC (last: no answer ×1)",
        ].join("\n"),
      ]);
      for (let minute = 0; minute < 5; minute++) {
        yield* tickAndWait(1);
      }
      expect(matching(slack.posts, /cannot reach/)).toHaveLength(1);
      expect(matching(slack.posts, /reaches the service again/)).toEqual([]);

      unreachable = false;
      yield* tickAndWait(1);
      yield* tickAndWait(1);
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
          volume: 1,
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
      yield* tickAndWait(1);
      slack.state.failing = 1;
      const second = yield* tickAndWait(1);
      expect(second.told).toBe(0);
      expect(slack.state.asked).toBe(1);
      expect(slack.posts).toEqual([]);
      const third = yield* tickAndWait(1);
      expect(third.told).toBe(1);
      // The first tick's events and the second's, told as one.
      expect(slack.posts).toHaveLength(1);
      expect(slack.posts[0]).toMatch(
        /^\*Acme: 24 events came out wrong\*, checked by 2026-12-01 12:02 UTC \(sent 2026-12-01 12:00 UTC to 12:01 UTC\)/,
      );
      yield* tickAndWait(1);
      expect(slack.posts).toHaveLength(1);
    }).pipe(
      Effect.provideService(Scenarios, [steady]),
      Effect.provide(
        worldOf({
          waits: [1, 1],
          volume: 1,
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
      yield* tickAndWait(1);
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
          volume: 1,
          faults: { corrupt: () => true },
          slack: slack.layer,
        }),
      ),
    );
  },
  { timeout: 60_000 },
);
