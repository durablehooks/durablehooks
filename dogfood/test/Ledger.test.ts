/**
 * The ledger on SQLite in memory, with the committed migrations: the same
 * statements D1 runs. A notification is posted by one claim at a time, a
 * claim lapses after its lease, a failed post gives it back, a sent one
 * stays sent, only the holder of a claim settles it, and a thread keeps
 * its first message.
 */
import { expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Context, Duration, Effect, Layer, Option } from "effect";
import { TestClock } from "effect/testing";
import { type Claim, Ledger, lease, Thread } from "@durablehooks/slack/Ledger";
import * as Memory from "./Memory.ts";

const key = JSON.stringify(["acme/widgets", "push:abc"]);
const other = JSON.stringify(["acme/widgets", "push:def"]);
const threadKey = JSON.stringify(["acme/widgets", "C123", "run:42"]);

/** The token of a claim taken, failing the test if it was not. */
const tokenOf = (claim: Claim) => {
  if (typeof claim === "string") {
    throw new Error(`expected a claim, got ${claim}`);
  }
  return claim.token;
};

const parent = new Thread({ ts: "2.000", attempt: 2, recovered: false });
const opened = { kind: "root", thread: parent } as const;
const almost = Duration.subtract(lease, Duration.millis(1));

it.effect("one claim at a time posts a notification", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const first = tokenOf(yield* ledger.claim(key));
    expect(yield* ledger.claim(key)).toBe("busy");
    // Another notification is its own claim.
    expect(tokenOf(yield* ledger.claim(other))).not.toBe(first);
  }).pipe(Effect.provide(Memory.layer)),
);

it.effect("a claim is held for its lease, then taken over", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const first = tokenOf(yield* ledger.claim(key));
    yield* TestClock.adjust(almost);
    expect(yield* ledger.claim(key)).toBe("busy");
    yield* TestClock.adjust(Duration.millis(1));
    const second = tokenOf(yield* ledger.claim(key));
    expect(second).not.toBe(first);
    // The new holder has a lease of its own.
    yield* TestClock.adjust(almost);
    expect(yield* ledger.claim(key)).toBe("busy");
  }).pipe(Effect.provide(Memory.layer)),
);

it.effect("a released claim can be claimed again at once", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const first = tokenOf(yield* ledger.claim(key));
    yield* ledger.release(key, first);
    const second = tokenOf(yield* ledger.claim(key));
    expect(second).not.toBe(first);
  }).pipe(Effect.provide(Memory.layer)),
);

it.effect("a sent notification stays sent", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const token = tokenOf(yield* ledger.claim(key));
    yield* ledger.sent(key, token);
    expect(yield* ledger.claim(key)).toBe("sent");
    // Long past its lease, and after a late release, it is still sent.
    yield* TestClock.adjust(Duration.times(lease, 10));
    yield* ledger.release(key, token);
    expect(yield* ledger.claim(key)).toBe("sent");
  }).pipe(Effect.provide(Memory.layer)),
);

it.effect("a lost claim settles nothing", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const lost = tokenOf(yield* ledger.claim(key, threadKey));
    yield* TestClock.adjust(lease);
    const holder = tokenOf(yield* ledger.claim(key, threadKey));

    // The first holder finishes late: its release and its send are ignored.
    yield* ledger.release(key, lost);
    expect(yield* ledger.claim(key, threadKey)).toBe("busy");
    yield* ledger.sent(key, lost, opened);
    expect(yield* ledger.claim(key, threadKey)).toBe("busy");
    expect(yield* ledger.thread(threadKey)).toEqual(Option.none());

    // The holder's own send counts.
    yield* ledger.sent(key, holder, opened);
    expect(yield* ledger.claim(key, threadKey)).toBe("sent");
    expect(yield* ledger.thread(threadKey)).toEqual(Option.some(parent));
  }).pipe(Effect.provide(Memory.layer)),
);

it.effect("a lapsed claim nobody took is still its holder's to send", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const token = tokenOf(yield* ledger.claim(key));
    yield* TestClock.adjust(Duration.times(lease, 2));
    yield* ledger.sent(key, token);
    expect(yield* ledger.claim(key, threadKey)).toBe("sent");
  }).pipe(Effect.provide(Memory.layer)),
);

it.effect(
  "a thread lease blocks other notifications until release, expiry or settlement",
  () =>
    Effect.gen(function* () {
      const ledger = yield* Ledger;
      const first = tokenOf(yield* ledger.claim(key, threadKey));
      expect(yield* ledger.claim(other, threadKey)).toBe("busy");
      yield* ledger.release(key, first);
      tokenOf(yield* ledger.claim(other, threadKey));
      yield* TestClock.adjust(lease);
      const second = tokenOf(yield* ledger.claim(key, threadKey));
      yield* ledger.sent(key, second, opened);
      const reply = tokenOf(yield* ledger.claim(other, threadKey));
      expect(yield* ledger.thread(threadKey)).toEqual(Option.some(parent));
      yield* ledger.sent(other, reply, {
        kind: "reply",
        thread: new Thread({ ...parent, attempt: 3, recovered: true }),
      });
      yield* ledger.forget(threadKey, "stale");
      expect(Option.getOrThrow(yield* ledger.thread(threadKey)).attempt).toBe(
        3,
      );
      yield* ledger.forget(threadKey, parent.ts);
      expect(yield* ledger.thread(threadKey)).toEqual(Option.none());
      expect(yield* ledger.claim(other, threadKey)).toBe("sent");
    }).pipe(Effect.provide(Memory.layer)),
);

it.effect("a late reply stays sent without restoring a deleted parent", () =>
  Effect.gen(function* () {
    const ledger = yield* Ledger;
    const root = tokenOf(yield* ledger.claim(key, threadKey));
    yield* ledger.sent(key, root, opened);
    const delayed = tokenOf(yield* ledger.claim(other, threadKey));
    yield* TestClock.adjust(lease);
    const next = "next";
    const rejected = tokenOf(yield* ledger.claim(next, threadKey));
    yield* ledger.forget(threadKey, parent.ts);
    yield* ledger.release(next, rejected);
    yield* ledger.sent(other, delayed, { kind: "reply", thread: parent });
    expect(yield* ledger.claim(other, threadKey)).toBe("sent");
    expect(yield* ledger.thread(threadKey)).toEqual(Option.none());
  }).pipe(Effect.provide(Memory.layer)),
);

it.live("each layer built is a ledger of its own", () =>
  Effect.gen(function* () {
    const one = Context.get(yield* Layer.build(Memory.layer), Ledger);
    const two = Context.get(yield* Layer.build(Memory.layer), Ledger);
    tokenOf(yield* one.claim(key));
    tokenOf(yield* two.claim(key));
  }),
);
