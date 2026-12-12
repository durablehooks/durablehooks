/**
 * Saying errors: a new signature is posted once and recorded as said; one
 * seen again while its row is live is only counted; one silent past its
 * cool-down is new again; a flood is one message; a post Slack would not
 * take gives its claims up and fails, so the batch comes round again and
 * says them, and so does a claim that fails, for those made before it; and the hourly roll-up says what was counted, sets it back,
 * keeps it when Slack is down, and forgets what stopped. The roll-up
 * replies in each error's thread, one reply per thread, and posts those
 * with none in one message of their own; a post Slack does not take
 * leaves only its own counts; and an error forgotten forgets its thread.
 */
import { describe, expect } from "bun:test";
import { PersistenceError } from "@durablehooks/kernel/PersistenceError";
import { it } from "@durablehooks/testing/it";
import { DateTime, Duration, Effect, Exit, Layer, Ref } from "effect";
import { TestClock } from "effect/testing";
import { Announcer } from "../src/application/Announcer.ts";
import { ErrorAlerts } from "../src/application/ErrorAlerts.ts";
import { ErrorCooldowns } from "../src/application/ErrorCooldowns.ts";
import { SlackUnavailable } from "../src/application/Slack.ts";
import {
  ErrorEntry,
  ErrorGroup,
  floodLimit,
  groupsOf,
  keyOf,
} from "../src/domain/ErrorGroups.ts";
import { ErrorSample } from "../src/domain/ErrorTrace.ts";
import type { Notice } from "../src/domain/Notice.ts";
import { SlackMessage } from "../src/domain/SlackMessage.ts";
import { SlackRef } from "../src/domain/SlackRef.ts";
import { errorKey } from "../src/domain/Threading.ts";
import * as MemoryThreads from "./MemoryThreads.ts";

const start = DateTime.makeUnsafe("2026-12-01T10:00:00Z");

const sample = (message: string, worker = "api") =>
  new ErrorSample({ worker, kind: "HTTP 503", where: "GET /v1/x", message });

/** One group of `count` errors with this message. */
const seenTimes = (message: string, count: number): ReadonlyArray<ErrorGroup> =>
  groupsOf(Array.from({ length: count }, () => sample(message)));

/**
 * ErrorAlerts over an in-memory table that behaves as the D1 rows do, and
 * an announcer that records what it posts, or fails as Slack would.
 */
const setup = Effect.gen(function* () {
  const table = yield* Ref.make(new Map<string, ErrorEntry>());
  const posted = yield* Ref.make<ReadonlyArray<Notice>>([]);
  const slackDown = yield* Ref.make(false);
  /** Which notices Slack does not take now, beside all while it is down. */
  const refuse = yield* Ref.make<(notice: Notice) => boolean>(() => false);
  /** The keys whose claim fails, as a database that cannot answer. */
  const claimFails = yield* Ref.make<ReadonlySet<string>>(new Set());
  const ms = DateTime.toEpochMillis;

  const rows = ErrorCooldowns.of({
    claim: ({ key, sample, count, at, staleBefore }) =>
      Effect.flatMap(Ref.get(claimFails), (failing) =>
        failing.has(key)
          ? Effect.fail(
              new PersistenceError({
                operation: "ErrorCooldowns.claim",
                cause: "down",
              }),
            )
          : Ref.modify(table, (entries) => {
              const before = entries.get(key);
              if (
                before !== undefined &&
                ms(before.seenAt) >= ms(staleBefore)
              ) {
                return [false, entries];
              }
              return [
                true,
                new Map(entries).set(
                  key,
                  new ErrorEntry({
                    key,
                    sample,
                    firstAt: at,
                    lastAt: at,
                    seenAt: at,
                    pending: count,
                  }),
                ),
              ];
            }),
      ),
    count: ({ key, count, at }) =>
      Ref.update(table, (entries) => {
        const before = entries.get(key);
        return before === undefined
          ? entries
          : new Map(entries).set(
              key,
              new ErrorEntry({
                ...before,
                pending: before.pending + count,
                seenAt: at,
              }),
            );
      }),
    said: ({ counts, at }) =>
      Ref.update(table, (entries) => {
        const next = new Map(entries);
        for (const { key, count } of counts) {
          const before = next.get(key);
          if (before !== undefined) {
            next.set(
              key,
              new ErrorEntry({
                ...before,
                pending: Math.max(before.pending - count, 0),
                lastAt: at,
              }),
            );
          }
        }
        return next;
      }),
    release: ({ key, at, count }) =>
      Ref.update(table, (entries) => {
        const before = entries.get(key);
        if (
          before === undefined ||
          ms(before.firstAt) !== ms(at) ||
          ms(before.lastAt) !== ms(at) ||
          before.pending !== count
        ) {
          return entries;
        }
        const next = new Map(entries);
        next.delete(key);
        return next;
      }),
    list: Effect.map(Ref.get(table), (entries) => [...entries.values()]),
    forget: ({ keys, before }) =>
      Ref.update(table, (entries) => {
        const next = new Map(entries);
        for (const key of keys) {
          const entry = next.get(key);
          if (
            entry !== undefined &&
            entry.pending === 0 &&
            ms(entry.seenAt) < ms(before)
          ) {
            next.delete(key);
          }
        }
        return next;
      }),
  });

  const announcer = Announcer.of({
    retryRetirements: Effect.void,
    announce: (notice) =>
      Effect.gen(function* () {
        if ((yield* Ref.get(slackDown)) || (yield* Ref.get(refuse))(notice)) {
          return yield* new SlackUnavailable({
            status: 503,
            retryAfterSeconds: null,
            reason: "down",
          });
        }
        yield* Ref.update(posted, (all) => [...all, notice]);
      }),
  });

  const threads = yield* MemoryThreads.make;
  const alerts = yield* Effect.provide(
    Effect.gen(function* () {
      return yield* ErrorAlerts;
    }),
    ErrorAlerts.layer.pipe(
      Layer.provide(Layer.succeed(ErrorCooldowns, rows)),
      Layer.provide(Layer.succeed(Announcer, announcer)),
      Layer.provide(threads.layer),
    ),
  );
  yield* TestClock.setTime(DateTime.toEpochMillis(start));
  return { alerts, table, posted, slackDown, refuse, claimFails, threads };
});

const pendingOf = (table: Map<string, ErrorEntry>, group: ErrorGroup) =>
  table.get(keyOf(group.signature))?.pending;

describe("errors seen", () => {
  it.effect(
    "a new error is posted once, with its count, then only counted",
    () =>
      Effect.gen(function* () {
        const { alerts, table, posted } = yield* setup;
        const [group] = seenTimes("a store was unavailable", 3);
        if (group === undefined) return yield* Effect.die("no group");

        const first = yield* alerts.seen([group]);
        expect(first).toEqual({ said: [group.signature], counted: [] });
        const [notice] = yield* Ref.get(posted);
        expect(notice?._tag).toBe("NewErrors");
        expect(notice?._tag === "NewErrors" && notice.groups[0]?.count).toBe(3);
        // What was said is no longer pending.
        expect(pendingOf(yield* Ref.get(table), group)).toBe(0);

        yield* TestClock.adjust(Duration.minutes(5));
        const again = yield* alerts.seen([group]);
        expect(again).toEqual({ said: [], counted: [group.signature] });
        expect(yield* Ref.get(posted)).toHaveLength(1);
        expect(pendingOf(yield* Ref.get(table), group)).toBe(3);
      }),
  );

  it.effect("an error silent past its cool-down is new again", () =>
    Effect.gen(function* () {
      const { alerts, posted } = yield* setup;
      const groups = seenTimes("boom", 1);
      yield* alerts.seen(groups);
      yield* TestClock.adjust(Duration.hours(7));
      yield* alerts.seen(groups);
      expect((yield* Ref.get(posted)).map((notice) => notice._tag)).toEqual([
        "NewErrors",
        "NewErrors",
      ]);
    }),
  );

  it.effect("many new at once are one message, the rest counted in it", () =>
    Effect.gen(function* () {
      const { alerts, table, posted } = yield* setup;
      const groups = groupsOf(
        Array.from({ length: floodLimit + 3 }, (_, n) =>
          sample(`error number ${"x".repeat(n)}`),
        ),
        100,
      );
      const result = yield* alerts.seen(groups);
      expect(result.said).toHaveLength(floodLimit + 3);
      const notices = yield* Ref.get(posted);
      expect(notices).toHaveLength(1);
      const [flood] = notices;
      expect(flood?._tag === "NewErrors" && flood.more).toBe(3);
      // Every one of them was said, the ones only counted in "and 3 more"
      // too.
      for (const group of groups) {
        expect(pendingOf(yield* Ref.get(table), group)).toBe(0);
      }
    }),
  );

  it.effect(
    "a post Slack would not take gives its claims up, so the batch's next delivery says them",
    () =>
      Effect.gen(function* () {
        const { alerts, table, posted, slackDown } = yield* setup;
        const groups = [...seenTimes("first", 1), ...seenTimes("second", 1)];
        yield* Ref.set(slackDown, true);
        const exit = yield* Effect.exit(alerts.seen(groups));
        expect(Exit.isFailure(exit)).toBe(true);
        expect((yield* Ref.get(table)).size).toBe(0);

        yield* Ref.set(slackDown, false);
        yield* TestClock.adjust(Duration.seconds(15));
        const result = yield* alerts.seen(groups);
        expect(result.said).toHaveLength(2);
        expect(yield* Ref.get(posted)).toHaveLength(2);
      }),
  );
});

describe("a claim that fails", () => {
  it.effect(
    "gives up the claims already made, so the batch's next delivery says them as new",
    () =>
      Effect.gen(function* () {
        const { alerts, table, posted, claimFails } = yield* setup;
        const first = seenTimes("first", 1);
        const second = seenTimes("second", 1);
        const [secondGroup] = second;
        if (secondGroup === undefined) {
          throw new Error("no group");
        }
        yield* Ref.set(claimFails, new Set([keyOf(secondGroup.signature)]));
        const exit = yield* Effect.exit(alerts.seen([...first, ...second]));
        expect(Exit.isFailure(exit)).toBe(true);
        expect((yield* Ref.get(table)).size).toBe(0);
        expect(yield* Ref.get(posted)).toEqual([]);

        yield* Ref.set(claimFails, new Set());
        yield* TestClock.adjust(Duration.seconds(15));
        const result = yield* alerts.seen([...first, ...second]);
        expect(result.said).toHaveLength(2);
        expect(result.counted).toEqual([]);
      }),
  );
});

describe("the roll-up", () => {
  it.effect(
    "says what kept happening in one message, and sets the counts back",
    () =>
      Effect.gen(function* () {
        const { alerts, table, posted } = yield* setup;
        const [busy] = seenTimes("busy", 1);
        const [quiet] = seenTimes("quiet", 1);
        if (busy === undefined || quiet === undefined) {
          return yield* Effect.die("no groups");
        }
        yield* alerts.seen([busy, quiet]);
        yield* alerts.seen([new ErrorGroup({ ...busy, count: 214 })]);
        yield* TestClock.adjust(Duration.hours(1));

        const rolled = yield* alerts.rollUp;
        expect(rolled.said).toEqual([busy.signature]);
        const last = (yield* Ref.get(posted)).at(-1);
        expect(last?._tag).toBe("ErrorsRolledUp");
        expect(last?._tag === "ErrorsRolledUp" && last.groups[0]?.count).toBe(
          214,
        );
        expect(pendingOf(yield* Ref.get(table), busy)).toBe(0);

        // Nothing more happened: the next roll-up says nothing.
        yield* TestClock.adjust(Duration.hours(1));
        expect((yield* alerts.rollUp).said).toEqual([]);
      }),
  );

  it.effect("keeps the counts for the next hour when Slack is down", () =>
    Effect.gen(function* () {
      const { alerts, table, slackDown } = yield* setup;
      const [group] = seenTimes("again", 1);
      if (group === undefined) return yield* Effect.die("no group");
      yield* alerts.seen([group]);
      yield* alerts.seen([group]);
      yield* Ref.set(slackDown, true);
      expect((yield* alerts.rollUp).said).toEqual([]);
      expect(pendingOf(yield* Ref.get(table), group)).toBe(1);
    }),
  );

  it.effect(
    "forgets an error silent for its cool-down, so it is new the next time",
    () =>
      Effect.gen(function* () {
        const { alerts, table, posted } = yield* setup;
        const groups = seenTimes("gone quiet", 1);
        yield* alerts.seen(groups);
        yield* TestClock.adjust(Duration.hours(7));
        const rolled = yield* alerts.rollUp;
        expect(rolled.forgotten).toHaveLength(1);
        expect((yield* Ref.get(table)).size).toBe(0);
        yield* alerts.seen(groups);
        expect(yield* Ref.get(posted)).toHaveLength(2);
      }),
  );
});

/** A thread's first message, kept as the announcer keeps one. */
const openThread = (
  threads: Effect.Success<typeof MemoryThreads.make>,
  signatures: ReadonlyArray<string>,
  ts: string,
) =>
  threads.service.open({
    keys: signatures.map(errorKey),
    ref: new SlackRef({ channel: "C0ALERTS01", ts }),
    message: new SlackMessage({ text: "New error", blocks: [] }),
    notes: [],
    at: start,
  });

describe("the roll-up, by thread", () => {
  it.effect(
    "replies once in each thread, and says those with none in a message of their own",
    () =>
      Effect.gen(function* () {
        const { alerts, table, posted, threads } = yield* setup;
        const [a] = seenTimes("a", 1);
        const [b] = seenTimes("b", 1);
        const [c] = seenTimes("c", 1);
        const [d] = seenTimes("d", 1);
        if (!a || !b || !c || !d) return yield* Effect.die("no groups");
        yield* alerts.seen([a, b, c, d]);
        yield* Ref.set(posted, []);
        // a alone in one thread, b and c under one flood's message, d in none.
        yield* openThread(threads, [a.signature], "1.000001");
        yield* openThread(threads, [b.signature, c.signature], "1.000002");
        yield* alerts.seen([
          new ErrorGroup({ ...a, count: 5 }),
          new ErrorGroup({ ...b, count: 4 }),
          new ErrorGroup({ ...c, count: 3 }),
          new ErrorGroup({ ...d, count: 2 }),
        ]);
        yield* TestClock.adjust(Duration.hours(1));

        const rolled = yield* alerts.rollUp;
        expect([...rolled.said].sort()).toEqual(
          [a, b, c, d].map((group) => group.signature).sort(),
        );
        const posts = (yield* Ref.get(posted)).flatMap((notice) =>
          notice._tag === "ErrorsRolledUp" ? [notice] : [],
        );
        expect(
          posts.map((post) => [
            post.thread,
            post.groups.map((group) => group.count),
          ]),
        ).toEqual([
          [errorKey(a.signature), [5]],
          [errorKey(b.signature), [4, 3]],
          [undefined, [2]],
        ]);
        for (const group of [a, b, c, d]) {
          expect(pendingOf(yield* Ref.get(table), group)).toBe(0);
        }
      }),
  );

  it.effect(
    "a reply Slack does not take keeps only its own counts for the next hour",
    () =>
      Effect.gen(function* () {
        const { alerts, table, threads, refuse } = yield* setup;
        const [a] = seenTimes("a", 1);
        const [b] = seenTimes("b", 1);
        if (!a || !b) return yield* Effect.die("no groups");
        yield* alerts.seen([a, b]);
        yield* openThread(threads, [a.signature], "1.000001");
        yield* alerts.seen([a, b]);
        yield* TestClock.adjust(Duration.hours(1));

        // a's reply is taken; the message of b's is not.
        yield* Ref.set(
          refuse,
          (notice) =>
            notice._tag === "ErrorsRolledUp" && notice.thread === undefined,
        );
        const rolled = yield* alerts.rollUp;
        expect(rolled.said).toEqual([a.signature]);
        expect(pendingOf(yield* Ref.get(table), a)).toBe(0);
        expect(pendingOf(yield* Ref.get(table), b)).toBe(1);
      }),
  );

  it.effect(
    "threads that cannot be looked up leave the roll-up as one message of its own",
    () =>
      Effect.gen(function* () {
        const { alerts, posted, threads } = yield* setup;
        const [a] = seenTimes("a", 1);
        if (!a) return yield* Effect.die("no group");
        yield* alerts.seen([a]);
        yield* openThread(threads, [a.signature], "1.000001");
        yield* alerts.seen([a]);
        yield* Ref.set(threads.failing, new Set(["findMany"] as const));
        yield* TestClock.adjust(Duration.hours(1));

        expect((yield* alerts.rollUp).said).toEqual([a.signature]);
        const last = (yield* Ref.get(posted)).at(-1);
        expect(last?._tag === "ErrorsRolledUp" && last.thread).toBeUndefined();
      }),
  );

  it.effect("an error forgotten forgets its thread", () =>
    Effect.gen(function* () {
      const { alerts, threads } = yield* setup;
      const [a] = seenTimes("a", 1);
      if (!a) return yield* Effect.die("no group");
      yield* alerts.seen([a]);
      yield* openThread(threads, [a.signature], "1.000001");
      yield* TestClock.adjust(Duration.hours(7));

      expect((yield* alerts.rollUp).forgotten).toEqual([keyOf(a.signature)]);
      expect((yield* Ref.get(threads.rows)).size).toBe(0);
    }),
  );
});
