/**
 * `dh tail`'s rules, as tables: which row prints what and which needs a
 * read first, the line a row prints byte for byte the one the API's request
 * gives, where tail resumes,
 * a row it has had and a kind it does not know skipped, what an attempt
 * prints from the delivery as read, and what each close means.
 */
import { describe, expect, test } from "bun:test";
import * as Relay from "@durablehooks/api/Relay";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import {
  AttemptRecorded,
  DeliveryCancelled,
  DeliveryCreated,
  DeliveryEvent,
  RequestCheckedAgain,
  RequestReceived,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import {
  IssueAcknowledged,
  IssueEvent,
  IssueOpened,
  IssueResolved,
} from "@durablehooks/delivery/domain/IssueEvent";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import {
  SecretEvent,
  SecretRemoved,
  SecretRolled,
  SecretSet,
} from "@durablehooks/signatures/domain/SecretEvent";
import { DateTime, Option, Schema } from "effect";
import type * as RelayRules from "../src/RelayRules.ts";
import * as DeliveryFormat from "../src/DeliveryFormat.ts";
import * as IssueFormat from "../src/IssueFormat.ts";
import * as RequestFormat from "../src/RequestFormat.ts";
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

/** As an older server wrote it: without `query`, `source`, `contentType`. */
const received = new RequestReceived({
  requestId,
  environmentId,
  occurredAt: at,
  method: "POST",
  path: "/stripe",
  bodySize: 2,
});
/** As it is written now, carrying the whole summary. */
const receivedWhole = new RequestReceived({
  ...received,
  query: "a=1",
  source: "stripe",
  contentType: "application/json",
});
const wholeSummary = Option.getOrThrow(receivedWhole.summary);
/** Held: failed verification under `enforce`, carried whole on the row. */
const receivedHeld = new RequestReceived({
  ...receivedWhole,
  verification: new Verification({
    status: "failed",
    mode: "enforce",
    reason: "NoMatch",
    scheme: "stripe",
    check: { steps: [], verdict: { _tag: "Failed" } },
  }),
  test: false,
});
const heldSummary = Option.getOrThrow(receivedHeld.summary);

/** A held request checked again: still held, and why. */
const checkedHeld = new RequestCheckedAgain({
  requestId,
  environmentId,
  occurredAt: at,
  source: "stripe",
  outcome: "held",
  verification: receivedHeld.verification ?? null,
  deliveries: 0,
});
/** Released when checked again: its source no longer verifies. */
const checkedReleased = new RequestCheckedAgain({
  ...checkedHeld,
  outcome: "released",
  verification: null,
  deliveries: 2,
});

const encodeSecretEvent = Schema.encodeSync(Schema.toCodecJson(SecretEvent));

/** Row `sequence`, carrying a secret's event. */
const secretChange = (sequence: number, event: SecretEvent) =>
  new Relay.Change({
    sequence,
    occurredAt: at,
    kind: event._tag,
    subjectId: `source/${event.name}`,
    payload: encodeSecretEvent(event),
  });

const secretEvents: ReadonlyArray<SecretEvent> = [
  new SecretSet({
    kind: "source",
    name: "stripe",
    lastFour: "1111",
    occurredAt: at,
  }),
  new SecretRolled({
    kind: "destination",
    name: "app",
    lastFour: "2222",
    previousLastFour: "1111",
    previousUntil: at,
    occurredAt: at,
  }),
  new SecretRemoved({
    kind: "source",
    name: "stripe",
    lastFour: "2222",
    occurredAt: at,
  }),
];
const encodeIssueEvent = Schema.encodeSync(Schema.toCodecJson(IssueEvent));

/** Row `sequence`, carrying an issue's event. */
const issueChange = (sequence: number, event: IssueEvent) =>
  new Relay.Change({
    sequence,
    occurredAt: at,
    kind: event._tag,
    subjectId: event.issueId,
    payload: encodeIssueEvent(event),
  });

const issueAbout = {
  issueId: IssueId.make("iss_01JDK3V8Q2Z5X7W9B4N6M0R101"),
  environmentId,
  occurredAt: at,
  destination: "billing",
  kind: "503",
  attemptsFailed: 1,
  deliveriesAffected: 1,
};
const issueOpened = new IssueOpened({
  ...issueAbout,
  deliveryId,
  requestId,
  attemptId: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R101"),
});
const issueResolved = new IssueResolved({
  ...issueAbout,
  kind: "timeout",
  attemptsFailed: 12,
  deliveriesAffected: 4,
  by: null,
  deliveryId,
  requestId,
});
const issueResolvedByHand = new IssueResolved({
  ...issueAbout,
  kind: "unreachable",
  by: "usr_1",
  deliveryId: null,
  requestId: null,
});
const issueAcknowledged = new IssueAcknowledged({
  ...issueAbout,
  by: "usr_1",
});

const created = new DeliveryCreated({
  deliveryId,
  environmentId,
  requestId,
  occurredAt: at,
  destination: "app",
  url: "http://localhost:3000/hooks",
});
const cancelledByHand = new DeliveryCancelled({
  deliveryId,
  environmentId,
  requestId,
  occurredAt: at,
  attempts: 2,
  by: "usr_1",
});
const cancelledByKey = new DeliveryCancelled({
  deliveryId,
  environmentId,
  requestId,
  occurredAt: at,
  attempts: 0,
});

const later = DateTime.makeUnsafe("2026-11-28T12:00:30Z");

/**
 * An attempt's row as the object writes it now: where it went included.
 * `before` gives one written before it carried that, or the request.
 */
const attempt = (
  number: number,
  deliveryStatus: Delivery["status"],
  before?: "where" | "request",
) =>
  new AttemptRecorded({
    attemptId: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R101"),
    deliveryId,
    ...(before === "request" ? {} : { requestId }),
    environmentId,
    occurredAt: at,
    number,
    succeeded: deliveryStatus === "delivered",
    responseStatus: deliveryStatus === "delivered" ? 200 : 500,
    deliveryStatus,
    ...(before === undefined
      ? { destination: "app", url: "http://localhost:3000/hooks" }
      : {}),
    nextAttemptAt: deliveryStatus === "pending" ? later : null,
  });

/** The delivery as attempt `number` left it, as tail prints it. */
const attemptedAs = (
  number: number,
  status: Delivery["status"],
  url = "http://localhost:3000/hooks",
): TailRules.AttemptedDelivery => ({
  id: deliveryId,
  requestId,
  destination: "app",
  url,
  status,
  responseStatus: status === "delivered" ? 200 : 500,
  attemptCount: number,
  nextAttemptAt: status === "pending" ? later : null,
  at,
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
      "a request received is printed from the row, with nothing read",
      cursorAt(41),
      change(42, receivedWhole),
      cursorAt(42),
      { _tag: "Print", event: { _tag: "Received", request: wholeSummary } },
    ],
    [
      "a request received with its verdict is printed from the row, verdict and all",
      cursorAt(41),
      change(42, receivedHeld),
      cursorAt(42),
      { _tag: "Print", event: { _tag: "Received", request: heldSummary } },
    ],
    [
      "a request checked again and still held is printed from the row, verdict and all",
      cursorAt(41),
      change(42, checkedHeld),
      cursorAt(42),
      {
        _tag: "Print",
        event: {
          _tag: "CheckedAgain",
          requestId,
          occurredAt: at,
          source: "stripe",
          outcome: "held",
          verification: checkedHeld.verification,
          deliveries: 0,
        },
      },
    ],
    [
      "a request checked again and released is printed from the row",
      cursorAt(41),
      change(42, checkedReleased),
      cursorAt(42),
      {
        _tag: "Print",
        event: {
          _tag: "CheckedAgain",
          requestId,
          occurredAt: at,
          source: "stripe",
          outcome: "released",
          verification: null,
          deliveries: 2,
        },
      },
    ],
    ...secretEvents.map(
      (event) =>
        [
          `a secret's ${event._tag} prints nothing and moves the cursor on`,
          cursorAt(41),
          secretChange(42, event),
          cursorAt(42),
          { _tag: "Skip" },
        ] as const,
    ),
    [
      "an issue opening is printed from the row",
      cursorAt(41),
      issueChange(42, issueOpened),
      cursorAt(42),
      { _tag: "Print", event: issueOpened },
    ],
    [
      "an issue resolved is printed from the row",
      cursorAt(41),
      issueChange(42, issueResolved),
      cursorAt(42),
      { _tag: "Print", event: issueResolved },
    ],
    [
      "a delivery cancelled is printed from the row",
      cursorAt(41),
      change(42, cancelledByHand),
      cursorAt(42),
      { _tag: "Print", event: cancelledByHand },
    ],
    [
      "an issue acknowledged prints nothing and moves the cursor on",
      cursorAt(41),
      issueChange(42, issueAcknowledged),
      cursorAt(42),
      { _tag: "Skip" },
    ],
    [
      "a request received by an older server is read, then shown",
      cursorAt(41),
      change(42, received),
      cursorAt(42),
      { _tag: "Show", show: { _tag: "Request", requestId } },
    ],
    [
      "an attempt that leaves the delivery pending is printed as a retry, from its row",
      cursorAt(41),
      change(42, attempt(1, "pending")),
      cursorAt(42),
      {
        _tag: "Print",
        event: { _tag: "Retrying", delivery: attemptedAs(1, "pending") },
      },
    ],
    [
      "an attempt that delivers is printed settling it, from its row",
      cursorAt(41),
      change(42, attempt(1, "delivered")),
      cursorAt(42),
      {
        _tag: "Print",
        event: { _tag: "Settled", delivery: attemptedAs(1, "delivered") },
      },
    ],
    [
      "an attempt that fails it for good is printed settling it, from its row",
      cursorAt(41),
      change(42, attempt(3, "failed")),
      cursorAt(42),
      {
        _tag: "Print",
        event: { _tag: "Settled", delivery: attemptedAs(3, "failed") },
      },
    ],
    [
      "an attempt from before its row said where it went is read for that",
      cursorAt(41),
      change(42, attempt(2, "pending", "where")),
      cursorAt(42),
      {
        _tag: "Show",
        show: { _tag: "Attempt", attempt: attempt(2, "pending", "where") },
      },
    ],
    [
      "an attempt from before its row named its request is read for that",
      cursorAt(41),
      change(42, attempt(1, "delivered", "request")),
      cursorAt(42),
      {
        _tag: "Show",
        show: { _tag: "Attempt", attempt: attempt(1, "delivered", "request") },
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
      "a change of listener prints nothing and leaves the cursor where it is",
      cursorAt(41),
      new Relay.ListenerChanged({}),
      cursorAt(41),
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

describe("TailRules.toStep: which rows need a read", () => {
  const without = (
    field: "query" | "source" | "contentType",
  ): RequestReceived => {
    const { [field]: _, ...rest } = receivedWhole;
    return new RequestReceived(rest);
  };
  const cases: ReadonlyArray<
    readonly [string, DeliveryEvent, TailRules.Step["_tag"]]
  > = [
    [
      "a request received with the whole summary prints",
      receivedWhole,
      "Print",
    ],
    [
      "one whose source and content type are null still prints",
      new RequestReceived({
        ...received,
        query: "",
        source: null,
        contentType: null,
      }),
      "Print",
    ],
    ["one with none of the three is read", received, "Show"],
    ["one without query is read", without("query"), "Show"],
    ["one without source is read", without("source"), "Show"],
    ["one without contentType is read", without("contentType"), "Show"],
    ["an attempt prints from its row", attempt(1, "delivered"), "Print"],
    [
      "an attempt from before its row said where it went is read",
      attempt(1, "delivered", "where"),
      "Show",
    ],
    ["a delivery created prints nothing", created, "Skip"],
  ];
  for (const [name, event, expected] of cases) {
    test(name, () => {
      expect(TailRules.toStep(change(1, event))._tag).toBe(expected);
    });
  }
});

describe("a request's line, from the row and from the API", () => {
  const encodeTail = Schema.encodeSync(Schema.toCodecJson(TailRules.TailEvent));
  const requestCodec = Schema.toCodecJson(ReceivedRequest);
  const request = (
    query: string,
    source: string | null,
    headers: Record<string, string>,
  ) =>
    new ReceivedRequest({
      id: requestId,
      environmentId,
      receivedAt: DateTime.makeUnsafe("2026-11-28T12:00:00.123Z"),
      method: "PUT",
      path: "/stripe/events",
      query,
      source,
      headers,
      body: new TextEncoder().encode('{"type":"invoice.paid"}'),
    });
  const cases: ReadonlyArray<readonly [string, ReceivedRequest]> = [
    [
      "with a query, a source and a content type",
      request("a=1&b=2", "stripe", {
        "content-type": "application/json; charset=utf-8",
        "x-signature": "abc",
      }),
    ],
    ["with none of them", request("", null, {})],
  ];
  for (const [name, original] of cases) {
    test(`${name}, is the same byte for byte`, () => {
      // From the API: the request as its Schema encodes it, read by dh.
      const fromApi = TailRules.received(
        Schema.decodeUnknownSync(requestCodec)(
          JSON.parse(JSON.stringify(Schema.encodeSync(requestCodec)(original))),
        ),
      );
      // From the row: the event as the log stores it, sent as a frame.
      const frame = Schema.decodeUnknownSync(Relay.WatchFrame)(
        Schema.encodeSync(Relay.WatchFrame)(
          change(9, RequestReceived.of(original)),
        ),
      );
      const [, step] = TailRules.onFrame(TailRules.start, frame);
      if (step._tag !== "Print") throw new Error(`Not printed: ${step._tag}`);
      const fromRow = step.event;

      expect(JSON.stringify(encodeTail(fromRow))).toBe(
        JSON.stringify(encodeTail(fromApi)),
      );
      if (fromRow._tag !== "Received" || fromApi._tag !== "Received") {
        throw new Error("Not a request's line");
      }
      expect(RequestFormat.arrivalLine(fromRow.request)).toBe(
        RequestFormat.arrivalLine(fromApi.request),
      );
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
  // An older row is read for where its attempt went, and the read comes
  // after the row was written: the delivery may have moved on by then
  // (with retries 20 ms apart, under load it always has). The attempt
  // happened all the same, and is printed as its row says it.
  const show = (row: AttemptRecorded) =>
    ({ _tag: "Attempt", attempt: row }) as const;
  const cases: ReadonlyArray<
    readonly [string, AttemptRecorded, Delivery, TailRules.TailEvent]
  > = [
    [
      "a retry read as it left the delivery is Retrying",
      attempt(1, "pending", "where"),
      delivery("pending", 1),
      { _tag: "Retrying", delivery: attemptedAs(1, "pending") },
    ],
    [
      "a settling attempt read as it left the delivery is Settled",
      attempt(1, "delivered", "where"),
      delivery("delivered", 1),
      { _tag: "Settled", delivery: attemptedAs(1, "delivered") },
    ],
    [
      "a retry read after the next attempt is still printed as a retry",
      attempt(1, "pending", "where"),
      delivery("pending", 2),
      { _tag: "Retrying", delivery: attemptedAs(1, "pending") },
    ],
    [
      "a retry read after the delivery settled is still printed as a retry",
      attempt(2, "pending", "where"),
      delivery("delivered", 3),
      { _tag: "Retrying", delivery: attemptedAs(2, "pending") },
    ],
    [
      "an outcome read after a replay and another attempt is still printed",
      attempt(1, "delivered", "where"),
      delivery("delivered", 2),
      { _tag: "Settled", delivery: attemptedAs(1, "delivered") },
    ],
    [
      "an outcome read after a replay, with no attempt yet, is still printed",
      attempt(1, "failed", "where"),
      delivery("pending", 1),
      { _tag: "Settled", delivery: attemptedAs(1, "failed") },
    ],
    [
      "a row with no request takes it from the delivery",
      attempt(1, "delivered", "request"),
      delivery("delivered", 1),
      { _tag: "Settled", delivery: attemptedAs(1, "delivered") },
    ],
  ];
  for (const [name, row, read, expected] of cases) {
    test(name, () => {
      expect(TailRules.attempted(show(row), read)).toEqual(expected);
    });
  }

  test("where the row says the attempt went wins over the delivery's now", () => {
    const row = new AttemptRecorded({
      ...attempt(1, "pending"),
      requestId,
      destination: "app",
      url: "http://localhost:3000/old",
    });
    expect(TailRules.attempted(show(row), delivery("pending", 2))).toEqual({
      _tag: "Retrying",
      delivery: attemptedAs(1, "pending", "http://localhost:3000/old"),
    });
  });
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
      `the most watchers it allows (${Relay.watcherLimit})`,
    );
  });

  test("the protocol's stops say to update dh and run dh tail again", () => {
    expect(TailRules.stopMessage({ _tag: "Outdated" })).toContain(
      "Update dh, then run dh tail again.",
    );
    expect(TailRules.stopMessage({ _tag: "Unreadable", code: 1007 })).toContain(
      "Update dh, then run dh tail again.",
    );
  });
});

describe("a cancelled delivery's line in dh tail", () => {
  test("with who cancelled it, and without", () => {
    expect(DeliveryFormat.cancelledLine(cancelledByHand)).toBe(
      `2026-11-28T12:00:00.000Z  <--  ${deliveryId}  cancelled  for ${requestId}  by usr_1`,
    );
    expect(DeliveryFormat.cancelledLine(cancelledByKey)).toBe(
      `2026-11-28T12:00:00.000Z  <--  ${deliveryId}  cancelled  for ${requestId}`,
    );
  });

  test("a dh from before cancelling skips its row: a kind it does not know", () => {
    const unknown = new Relay.Change({
      ...change(42, cancelledByHand),
      kind: "DeliveryWithdrawn",
    });
    expect(TailRules.toStep(unknown)._tag).toBe("Skip");
  });
});

describe("an issue's lines in dh tail", () => {
  test("opened, resolved by a delivery, and resolved by hand", () => {
    expect(IssueFormat.openedLine(issueOpened)).toBe(
      `2026-11-28T12:00:00.000Z  !!   iss_01JDK3V8Q2Z5X7W9B4N6M0R101  issue opened    billing  503  by ${deliveryId}`,
    );
    expect(IssueFormat.resolvedLine(issueResolved)).toBe(
      `2026-11-28T12:00:00.000Z  ok   iss_01JDK3V8Q2Z5X7W9B4N6M0R101  issue resolved  billing  timed out  by ${deliveryId}, delivered  after 12 attempts, 4 deliveries`,
    );
    expect(IssueFormat.resolvedLine(issueResolvedByHand)).toBe(
      "2026-11-28T12:00:00.000Z  ok   iss_01JDK3V8Q2Z5X7W9B4N6M0R101  issue resolved  billing  could not connect  by hand, by usr_1  after 1 attempt, 1 delivery",
    );
  });

  test("a dh from before issues skips their rows: they are kinds it does not know", () => {
    const unknown = new Relay.Change({
      ...issueChange(42, issueOpened),
      kind: "IssueReopened",
    });
    expect(TailRules.toStep(unknown)).toEqual({ _tag: "Skip" });
  });
});
