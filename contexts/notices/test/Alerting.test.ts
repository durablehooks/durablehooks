/**
 * Saying what the checks found: a new finding is posted and recorded; one
 * still true is quiet until its cool-down has passed, then said with since
 * when; a state that clears is said to be over and forgotten; one Slack
 * could not take now is not recorded, so the next run says it; and nothing
 * is said when what was said before cannot be read.
 */
import { describe, expect } from "bun:test";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { DateTime, Effect, Exit, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { Alerting, type CheckRun } from "../src/application/Alerting.ts";
import { Announcer } from "../src/application/Announcer.ts";
import { CooldownRepository } from "../src/application/CooldownRepository.ts";
import { SlackUnavailable } from "../src/application/Slack.ts";
import { CooldownEntry } from "../src/domain/Cooldown.ts";
import {
  CanaryDown,
  OperatorListUnreadable,
  SignUpBurst,
} from "../src/domain/Found.ts";
import type { Notice } from "../src/domain/Notice.ts";

const start = DateTime.makeUnsafe("2026-12-01T10:10:00Z");

const burst = new SignUpBurst({
  domain: "example.com",
  count: 7,
  from: DateTime.makeUnsafe("2026-12-01T09:00:00Z"),
  until: DateTime.makeUnsafe("2026-12-01T10:00:00Z"),
});

const silent = new CanaryDown({
  state: "silent",
  lastCheckedAt: null,
  message: null,
});

/**
 * Alerting over an in-memory table and an announcer that records what it
 * posts, or fails as Slack would when `slackDown` is set.
 */
const setup = Effect.gen(function* () {
  const table = yield* Ref.make(new Map<string, CooldownEntry>());
  const posted = yield* Ref.make<ReadonlyArray<Notice>>([]);
  const slackDown = yield* Ref.make(false);
  const unreadable = yield* Ref.make(false);

  const repository = CooldownRepository.of({
    list: Effect.gen(function* () {
      if (yield* Ref.get(unreadable)) {
        return yield* new PersistenceError({
          operation: "CooldownRepository.list",
          cause: "down",
        });
      }
      return [...(yield* Ref.get(table)).values()];
    }),
    said: ({ key, check, at }) =>
      Ref.update(table, (entries) => {
        const before = entries.get(key);
        return new Map(entries).set(
          key,
          new CooldownEntry({
            key,
            check,
            firstAt: before?.firstAt ?? at,
            lastAt: at,
          }),
        );
      }),
    forget: (keys) =>
      Ref.update(table, (entries) => {
        const next = new Map(entries);
        for (const key of keys) next.delete(key);
        return next;
      }),
  });

  const announcer = Announcer.of({
    retryRetirements: Effect.void,
    announce: (notice) =>
      Effect.gen(function* () {
        if (yield* Ref.get(slackDown)) {
          return yield* new SlackUnavailable({
            status: 503,
            retryAfterSeconds: null,
            reason: "down",
          });
        }
        yield* Ref.update(posted, (all) => [...all, notice]);
      }),
  });

  const alerting = yield* Effect.provide(
    Effect.gen(function* () {
      return yield* Alerting;
    }),
    Alerting.layer.pipe(
      Layer.provide(Layer.succeed(CooldownRepository, repository)),
      Layer.provide(Layer.succeed(Announcer, announcer)),
    ),
  );
  yield* TestClock.setTime(DateTime.toEpochMillis(start));
  return { alerting, table, posted, slackDown, unreadable };
});

const run = (found: CheckRun["found"], ran: CheckRun["ran"]) => ({
  found,
  ran,
});

describe("Alerting.raise", () => {
  it.effect("posts a new finding and records it as said", () =>
    Effect.gen(function* () {
      const { alerting, table, posted } = yield* setup;
      const raised = yield* alerting.raise(run([burst], ["sign-up-burst"]));
      expect(raised.said).toEqual(["sign-up-burst:example.com"]);
      const [notice] = yield* Ref.get(posted);
      expect(notice?._tag).toBe("Finding");
      expect(notice?._tag === "Finding" && notice.since).toBeNull();
      const entry = (yield* Ref.get(table)).get("sign-up-burst:example.com");
      expect(entry?.check).toBe("sign-up-burst");
      expect(entry?.lastAt).toEqual(start);
    }),
  );

  it.effect(
    "says one still true again only after its cool-down, with since when",
    () =>
      Effect.gen(function* () {
        const { alerting, posted } = yield* setup;
        yield* alerting.raise(run([burst], ["sign-up-burst"]));
        yield* TestClock.adjust("5 hours");
        yield* alerting.raise(run([burst], ["sign-up-burst"]));
        expect(yield* Ref.get(posted)).toHaveLength(1);
        yield* TestClock.adjust("1 hour");
        yield* alerting.raise(run([burst], ["sign-up-burst"]));
        const all = yield* Ref.get(posted);
        expect(all).toHaveLength(2);
        const again = all[1];
        expect(again?._tag === "Finding" && again.since).toEqual(start);
      }),
  );

  it.effect(
    "says a state is over when its check no longer finds it, and forgets it",
    () =>
      Effect.gen(function* () {
        const { alerting, table, posted } = yield* setup;
        yield* alerting.raise(
          run(
            [new OperatorListUnreadable({}), silent],
            ["operators", "canary"],
          ),
        );
        yield* TestClock.adjust("10 minutes");
        const raised = yield* alerting.raise(
          run([silent], ["operators", "canary"]),
        );
        expect(raised.recovered).toEqual(["operators"]);
        const last = (yield* Ref.get(posted)).at(-1);
        expect(last?._tag).toBe("Recovered");
        expect(last?._tag === "Recovered" && last.since).toEqual(start);
        expect([...(yield* Ref.get(table)).keys()]).toEqual(["canary"]);
      }),
  );

  it.effect("a check that did not run says nothing is over", () =>
    Effect.gen(function* () {
      const { alerting, posted } = yield* setup;
      yield* alerting.raise(run([silent], ["canary"]));
      yield* TestClock.adjust("10 minutes");
      yield* alerting.raise(run([], []));
      expect(yield* Ref.get(posted)).toHaveLength(1);
    }),
  );

  it.effect(
    "one Slack could not take now is not recorded, so the next run says it",
    () =>
      Effect.gen(function* () {
        const { alerting, table, posted, slackDown } = yield* setup;
        yield* Ref.set(slackDown, true);
        const raised = yield* alerting.raise(run([silent], ["canary"]));
        expect(raised.said).toEqual([]);
        expect((yield* Ref.get(table)).size).toBe(0);

        yield* Ref.set(slackDown, false);
        yield* TestClock.adjust("5 minutes");
        yield* alerting.raise(run([silent], ["canary"]));
        expect(yield* Ref.get(posted)).toHaveLength(1);
      }),
  );

  it.effect("says nothing when what was said before cannot be read", () =>
    Effect.gen(function* () {
      const { alerting, posted, unreadable } = yield* setup;
      yield* Ref.set(unreadable, true);
      const exit = yield* Effect.exit(
        alerting.raise(run([silent], ["canary"])),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      expect(yield* Ref.get(posted)).toHaveLength(0);
    }),
  );
});
