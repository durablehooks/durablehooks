/**
 * `dh tail`'s rules, as tables: which row prints what, where tail resumes,
 * a row it has had and a kind it does not know skipped, what an attempt
 * prints from the delivery as read, and what each close means.
 */
import { describe, expect, test } from "bun:test";
import * as Relay from "@durablehooks/api/Relay";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import {
  AttemptRecorded,
  DeliveryCreated,
  DeliveryEvent,
  RequestReceived,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Option, Schema } from "effect";
import type * as RelayRules from "../src/RelayRules.ts";
import * as TailRules from "../src/TailRules.ts";

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const requestId = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R101");
const deliveryId = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R101");
const at = DateTime.makeUnsafe("2026-11-28T12:00:00Z");

const encodeEvent = Schema.encodeSync(Schema.toCodecJson(DeliveryEvent));

/** Row `sequence` of the change log, carrying `event`. */
const change = (sequence: number, event: DeliveryEvent) =>
  new Relay.Change({
    sequence,
    occurredAt: at,
    kind: event._tag,
    subjectId: "subject",
    payload: encodeEvent(event) as Schema.Json,
  });

const received = new RequestReceived({
  requestId,
  environmentId,
  occurredAt: at,
  method: "POST",
  path: "/stripe",
  bodySize: 2,
});
const created = new DeliveryCreated({
  deliveryId,
  environmentId,
  requestId,
  occurredAt: at,
  destination: "app",
  url: "http://localhost:3000/hooks",
});
const attempt = (number: number, deliveryStatus: Delivery["status"]) =>
  new AttemptRecorded({
    attemptId: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R101"),
    deliveryId,
    environmentId,
    occurredAt: at,
    number,
    succeeded: deliveryStatus === "delivered",
    responseStatus: deliveryStatus === "delivered" ? 200 : 500,
    deliveryStatus,
    nextAttemptAt: deliveryStatus === "pending" ? at : null,
  });

const watching = (after: number, missed = false) =>
  new Relay.Watching({
    heartbeatSeconds: 30,
    reconnectWithinSeconds: 3600,
    after,
    missed,
  });

const cursorAt = (last: number): TailRules.Cursor => ({
  last: Option.some(last),
});

describe("TailRules.onFrame", () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      TailRules.Cursor,
      Relay.WatchDown,
      TailRules.Cursor,
      TailRules.Step,
    ]
  > = [
    [
      "Watching starts the stream after its row, and gives the heartbeat",
      TailRules.start,
      watching(41),
      cursorAt(41),
      { _tag: "Watching", heartbeatSeconds: 30, missed: false },
    ],
    [
      "Watching that says missed resumes where it says, even below the last seen",
      cursorAt(900),
      watching(12, true),
      cursorAt(12),
      { _tag: "Watching", heartbeatSeconds: 30, missed: true },
    ],
    [
      "a request received is read and shown",
      cursorAt(41),
      change(42, received),
      cursorAt(42),
      { _tag: "Show", show: { _tag: "Request", requestId } },
    ],
    [
      "an attempt that leaves the delivery pending is a retry to show",
      cursorAt(41),
      change(42, attempt(1, "pending")),
      cursorAt(42),
      {
        _tag: "Show",
        show: { _tag: "Attempt", deliveryId, number: 1, settled: false },
      },
    ],
    [
      "an attempt that delivers settles it",
      cursorAt(41),
      change(42, attempt(1, "delivered")),
      cursorAt(42),
      {
        _tag: "Show",
        show: { _tag: "Attempt", deliveryId, number: 1, settled: true },
      },
    ],
    [
      "an attempt that fails it for good settles it",
      cursorAt(41),
      change(42, attempt(3, "failed")),
      cursorAt(42),
      {
        _tag: "Show",
        show: { _tag: "Attempt", deliveryId, number: 3, settled: true },
      },
    ],
    [
      "a kind that prints nothing moves the cursor on",
      cursorAt(41),
      change(42, created),
      cursorAt(42),
      { _tag: "Skip" },
    ],
    [
      "a kind this build does not know is skipped, never failed on",
      cursorAt(41),
      new Relay.Change({
        sequence: 42,
        occurredAt: at,
        kind: "DeliveryTeleported",
        subjectId: deliveryId,
        payload: { _tag: "DeliveryTeleported", deliveryId },
      }),
      cursorAt(42),
      { _tag: "Skip" },
    ],
    [
      "a payload that is not the kind it says is skipped",
      cursorAt(41),
      new Relay.Change({
        sequence: 42,
        occurredAt: at,
        kind: "AttemptRecorded",
        subjectId: requestId,
        payload: encodeEvent(received) as Schema.Json,
      }),
      cursorAt(42),
      { _tag: "Skip" },
    ],
    [
      "a row seen before is skipped",
      cursorAt(42),
      change(42, received),
      cursorAt(42),
      { _tag: "Skip" },
    ],
    [
      "a row before the last seen is skipped",
      cursorAt(42),
      change(40, received),
      cursorAt(42),
      { _tag: "Skip" },
    ],
    [
      "a row before any Watching is taken",
      TailRules.start,
      change(7, received),
      cursorAt(7),
      { _tag: "Show", show: { _tag: "Request", requestId } },
    ],
  ];
  for (const [name, cursor, frame, nextCursor, step] of cases) {
    test(name, () => {
      expect(TailRules.onFrame(cursor, frame)).toEqual([nextCursor, step]);
    });
  }
});

describe("TailRules.eventsFrom", () => {
  test("from now at first, then after the last row seen", () => {
    expect(TailRules.eventsFrom(TailRules.start)).toBe("now");
    expect(TailRules.eventsFrom(cursorAt(0))).toBe("0");
    expect(TailRules.eventsFrom(cursorAt(1234))).toBe("1234");
  });

  test("resumes after the row Watching named when no Change has come", () => {
    const [cursor] = TailRules.onFrame(TailRules.start, watching(77));
    expect(TailRules.eventsFrom(cursor)).toBe("77");
  });
});

const delivery = (status: Delivery["status"], attemptCount: number): Delivery =>
  new Delivery({
    id: deliveryId,
    environmentId,
    requestId,
    source: "stripe",
    destination: "app",
    url: "http://localhost:3000/hooks",
    timeoutSeconds: 30,
    status,
    createdAt: at,
    completedAt: status === "pending" ? null : at,
    readyAt: at,
    attemptCount,
    retries: 0,
    lastOutcome: "Responded",
    lastDurationMillis: 12,
    responseStatus: status === "delivered" ? 200 : 500,
    dueAt: status === "pending" ? at : null,
    claimedUntil: null,
  });

describe("TailRules.attempted", () => {
  const retry = (number: number) =>
    ({ _tag: "Attempt", deliveryId, number, settled: false }) as const;
  const settle = (number: number) =>
    ({ _tag: "Attempt", deliveryId, number, settled: true }) as const;
  const cases: ReadonlyArray<
    readonly [
      string,
      Extract<TailRules.Show, { _tag: "Attempt" }>,
      Delivery,
      Option.Option<TailRules.TailEvent["_tag"]>,
    ]
  > = [
    [
      "a retry read as it left it is Retrying",
      retry(1),
      delivery("pending", 1),
      Option.some("Retrying"),
    ],
    [
      "a settling attempt read as it left it is Settled",
      settle(1),
      delivery("delivered", 1),
      Option.some("Settled"),
    ],
    [
      "the last retry failing is Settled",
      settle(3),
      delivery("failed", 3),
      Option.some("Settled"),
    ],
    [
      "a retry read after the next attempt prints nothing: that one will",
      retry(1),
      delivery("pending", 2),
      Option.none(),
    ],
    [
      "a retry read after the delivery settled prints nothing: that will",
      retry(2),
      delivery("delivered", 3),
      Option.none(),
    ],
    [
      "an outcome read after a replay and another attempt prints nothing",
      settle(1),
      delivery("delivered", 2),
      Option.none(),
    ],
    [
      "an outcome read after a replay, with no attempt yet, prints nothing",
      settle(1),
      delivery("pending", 1),
      Option.none(),
    ],
  ];
  for (const [name, show, read, expected] of cases) {
    test(name, () => {
      const event = TailRules.attempted(show, read);
      expect(Option.map(event, (each) => each._tag)).toEqual(expected);
      if (Option.isSome(event) && event.value._tag !== "Received") {
        expect(event.value.delivery).toBe(read);
      }
    });
  }
});

describe("TailRules.after", () => {
  const closed = (code: number): RelayRules.Ending => ({
    _tag: "Closed",
    code,
    reason: "",
  });
  const cases: ReadonlyArray<
    readonly [string, RelayRules.Ending, RelayRules.Next<TailRules.Stop>]
  > = [
    [
      "4005, the environment's watchers are full, stops",
      closed(4005),
      { _tag: "Stop", stop: { _tag: "Full" } },
    ],
    [
      "4003 connects again at once",
      closed(4003),
      { _tag: "Reconnect", at: "once" },
    ],
    [
      "4002 stops: update dh",
      closed(4002),
      { _tag: "Stop", stop: { _tag: "Outdated" } },
    ],
    [
      "1007 stops: update dh",
      closed(1007),
      { _tag: "Stop", stop: { _tag: "Unreadable", code: 1007 } },
    ],
    [
      "1008 stops: update dh",
      closed(1008),
      { _tag: "Stop", stop: { _tag: "Unreadable", code: 1008 } },
    ],
    [
      "a listener's 4001 means nothing to a watcher: backing off",
      closed(4001),
      { _tag: "Reconnect", at: "backoff" },
    ],
    [
      "a cut connects again, backing off",
      closed(1006),
      { _tag: "Reconnect", at: "backoff" },
    ],
    [
      "no pong connects again, backing off",
      { _tag: "Silent" },
      { _tag: "Reconnect", at: "backoff" },
    ],
  ];
  for (const [name, ending, expected] of cases) {
    test(name, () => {
      expect(TailRules.after(ending)).toEqual(expected);
    });
  }
});

describe("TailRules.stopMessage", () => {
  test("a full environment says how many it allows", () => {
    expect(TailRules.stopMessage({ _tag: "Full" })).toContain(
      `as many times as it allows (${Relay.watcherLimit})`,
    );
  });

  test("the protocol's stops say to update dh and run dh tail again", () => {
    expect(TailRules.stopMessage({ _tag: "Outdated" })).toContain(
      "Update dh, then run `dh tail` again.",
    );
    expect(TailRules.stopMessage({ _tag: "Unreadable", code: 1007 })).toContain(
      "Update dh, then run `dh tail` again.",
    );
  });
});
