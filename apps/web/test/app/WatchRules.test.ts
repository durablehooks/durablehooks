/**
 * What the dashboard does with its watcher's socket, as tables: where it
 * resumes from and when it reads everything again, what each row makes it
 * read, what each close leads to, and how long it waits.
 */
import { describe, expect, test } from "bun:test";
import { Option } from "effect";
import * as WatchRules from "../../src/app/domain/WatchRules.ts";
import {
  attempted,
  checkedAgain,
  listenerChanged,
  received,
  receivedHeld,
  routed,
  secretChanged,
  unknown,
  watching,
} from "./frames.ts";
import { environmentId } from "./fixtures.ts";

const at = (last: number, gap = false): WatchRules.Cursor => ({
  last: Option.some(last),
  gap,
});

const deliveries = { ...WatchRules.nothing, deliveries: true };
const routing = { ...WatchRules.nothing, routing: true };
const presence = { ...WatchRules.nothing, presence: true };
const verification = { ...WatchRules.nothing, verification: true };
/** What polling reads on every third tick: routing and verification too. */
const deliveriesAndRouting = {
  ...deliveries,
  routing: true,
  verification: true,
};

describe("where it connects", () => {
  test.each([
    ["the first time, from now", WatchRules.start, "now"],
    ["again, after the last row seen", at(41), "41"],
    ["again, after the start of a stream with no row yet", at(0), "0"],
  ] as const)("%s", (_, cursor, events) => {
    expect(WatchRules.eventsFrom(cursor)).toBe(events);
  });

  test.each([
    ["http://localhost:4402", "ws://localhost:4402"],
    ["https://durablehooks.dev", "wss://durablehooks.dev"],
  ])("on the page's own origin, %s as %s", (origin, socket) => {
    expect(WatchRules.watchUrl(origin, environmentId, at(7))).toBe(
      `${socket}/v1/environments/${environmentId}/relay?protocol=1&events=7`,
    );
  });
});

describe("what a frame leads to", () => {
  test.each([
    [
      "the first Watching reads everything: rows before it were not sent",
      WatchRules.start,
      watching(7),
      at(7),
      { _tag: "Watching", heartbeatSeconds: 30, reads: WatchRules.everything },
    ],
    [
      "a resume with no gap reads nothing: the rows missed come next",
      at(7),
      watching(7),
      at(7),
      { _tag: "Watching", heartbeatSeconds: 30, reads: WatchRules.nothing },
    ],
    [
      "a resume after a drop reads everything once",
      at(7, true),
      watching(7),
      at(7),
      { _tag: "Watching", heartbeatSeconds: 30, reads: WatchRules.everything },
    ],
    [
      "missed reads everything, and resumes from after",
      at(7),
      watching(900, { missed: true }),
      at(900),
      { _tag: "Watching", heartbeatSeconds: 30, reads: WatchRules.everything },
    ],
    [
      "a request received reads the deliveries",
      at(7),
      received(8),
      at(8),
      { _tag: "Read", reads: deliveries },
    ],
    [
      "a request received with its verdict reads the deliveries",
      at(7),
      receivedHeld(8),
      at(8),
      { _tag: "Read", reads: deliveries },
    ],
    [
      "a held request checked again reads its verdict, the requests and deliveries",
      at(7),
      checkedAgain(8),
      at(8),
      { _tag: "Read", reads: { ...deliveries, verification: true } },
    ],
    [
      "a secret set reads verification",
      at(7),
      secretChanged(8),
      at(8),
      { _tag: "Read", reads: verification },
    ],
    [
      "a secret rolled reads verification",
      at(7),
      secretChanged(8, true),
      at(8),
      { _tag: "Read", reads: verification },
    ],
    [
      "an attempt reads the deliveries",
      at(7),
      attempted(8),
      at(8),
      { _tag: "Read", reads: deliveries },
    ],
    [
      "routing applied reads the routing",
      at(7),
      routed(8),
      at(8),
      { _tag: "Read", reads: routing },
    ],
    [
      "a kind this build does not know reads nothing, and is passed",
      at(7),
      unknown(8),
      at(8),
      { _tag: "Read", reads: WatchRules.nothing },
    ],
    [
      "a change of listener reads presence, and leaves the cursor where it is",
      at(7),
      listenerChanged(),
      at(7),
      { _tag: "Read", reads: presence },
    ],
    [
      "a change of listener before any Watching reads presence too",
      WatchRules.start,
      listenerChanged(),
      WatchRules.start,
      { _tag: "Read", reads: presence },
    ],
    [
      "a row seen before is skipped",
      at(8),
      received(8),
      at(8),
      { _tag: "Skip" },
    ],
    [
      "a row older than one seen is skipped",
      at(9),
      received(8),
      at(9),
      { _tag: "Skip" },
    ],
  ] as const)("%s", (_, cursor, frame, next, step) => {
    expect(WatchRules.onFrame(cursor, frame)).toEqual([next, step]);
  });
});

describe("what a close leads to", () => {
  test.each([
    ["4003, its hour", { _tag: "Closed", code: 4003 }, "none", false],
    ["4005, too many watchers", { _tag: "Closed", code: 4005 }, "slow", true],
    ["never opened", { _tag: "NotOpened" }, "slow", true],
    ["no pong", { _tag: "Silent" }, "quick", true],
    ["1006, cut", { _tag: "Closed", code: 1006 }, "quick", true],
    ["1000, closed", { _tag: "Closed", code: 1000 }, "quick", true],
    ["1011, the server failed", { _tag: "Closed", code: 1011 }, "quick", true],
    ["4001, a listener's", { _tag: "Closed", code: 4001 }, "quick", true],
  ] as const)("%s: connects again", (_, ending, wait, gap) => {
    expect(WatchRules.after(ending)).toEqual({ _tag: "Reconnect", wait });
    expect(WatchRules.afterEnding(at(5), ending)).toEqual(at(5, gap));
  });

  test.each([
    ["4002, a newer protocol", 4002],
    ["1007, a frame not understood", 1007],
    ["1008, a rule broken", 1008],
  ])("%s: stops, for a reload to cure", (_, code) => {
    expect(WatchRules.after({ _tag: "Closed", code })).toEqual({
      _tag: "Stop",
    });
  });

  test("a gap stays until a stream starts", () => {
    expect(
      WatchRules.afterEnding(at(5, true), { _tag: "Closed", code: 4003 }),
    ).toEqual(at(5, true));
  });
});

describe("how long it waits", () => {
  test.each([
    ["at once", "none", 3, 0.5, 0],
    ["a second after a first drop", "quick", 0, 0.5, 1_000],
    ["doubling", "quick", 3, 0.5, 8_000],
    ["never above 30 seconds", "quick", 12, 0.99, 30_000],
    ["less, with the least jitter", "quick", 0, 0, 800],
    ["more, with the most", "quick", 0, 0.999, 1_200],
    ["15 seconds when refused", "slow", 0, 0.5, 15_000],
    ["never above 2 minutes when refused", "slow", 9, 0.5, 120_000],
  ] as const)("%s", (_, wait, failures, jitter, millis) => {
    expect(WatchRules.waitMillis(wait, failures, jitter)).toBe(millis);
  });

  test.each([
    [3, true, 0],
    [3, false, 3],
  ])(
    "after %i failures, a connection that watched (%p) leaves %i",
    (failures, watched, left) => {
      expect(WatchRules.failuresAfter(failures, watched)).toBe(left);
    },
  );
});

describe("one read at a time", () => {
  const reading = (owed: WatchRules.Reads): WatchRules.Reading => ({
    reading: true,
    owed,
  });

  test("idle, what is asked for is read now", () => {
    expect(WatchRules.ask(WatchRules.idle, deliveries)).toEqual({
      state: reading(WatchRules.nothing),
      read: deliveries,
    });
  });

  test("while a read is under way, what is asked for waits, merged", () => {
    const first = WatchRules.ask(reading(WatchRules.nothing), deliveries);
    expect(first).toEqual({
      state: reading(deliveries),
      read: WatchRules.nothing,
    });
    expect(WatchRules.ask(first.state, routing)).toEqual({
      state: reading({ ...deliveries, routing: true }),
      read: WatchRules.nothing,
    });
  });

  test("asked for nothing, nothing changes", () => {
    expect(WatchRules.ask(WatchRules.idle, WatchRules.nothing)).toEqual({
      state: WatchRules.idle,
      read: WatchRules.nothing,
    });
    expect(WatchRules.ask(reading(routing), WatchRules.nothing)).toEqual({
      state: reading(routing),
      read: WatchRules.nothing,
    });
  });

  test("a read that lands with something waiting reads it, and nothing waits", () => {
    expect(WatchRules.landed(reading(WatchRules.everything))).toEqual({
      state: reading(WatchRules.nothing),
      read: WatchRules.everything,
    });
  });

  test("a read that lands with nothing waiting leaves it idle", () => {
    expect(WatchRules.landed(reading(WatchRules.nothing))).toEqual({
      state: WatchRules.idle,
      read: WatchRules.nothing,
    });
  });
});

describe("what polling reads", () => {
  test.each([
    [1, deliveries],
    [2, deliveries],
    [3, deliveriesAndRouting],
    [6, deliveriesAndRouting],
  ])("tick %i", (tick, reads) => {
    expect(WatchRules.pollReads(tick)).toEqual(reads);
  });
});
