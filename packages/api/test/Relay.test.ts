/**
 * The relay's frames as text and back, the heartbeat, and the `Connect`
 * and `Watch` queries: the codec `dh`, the dashboard and the environment
 * object share. And `eventOf`, which reads a watcher's `Change` as an
 * event this build knows, or as none.
 */
import { describe, expect, test } from "bun:test";
import { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import {
  DeliveryEvent,
  RequestCheckedAgain,
} from "@durablehooks/delivery/domain/DeliveryEvent";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { DateTime, Option, Schema } from "effect";
import * as Relay from "../src/Relay.ts";

const deliveryId = DeliveryId.make("dlv_01M8F0TE5CYABT9AWXMDS4RYV2");

const down: ReadonlyArray<Relay.Down> = [
  new Relay.Welcome({ heartbeatSeconds: 30, reconnectWithinSeconds: 3600 }),
  new Relay.Waiting({}),
  new Relay.Job({
    job: new DispatchJob({
      deliveryId,
      requestId: RequestId.make("req_01M8F0TE5CYABT9AWXMDS4RYV2"),
      url: "http://localhost:3000/hooks",
      timeoutSeconds: 10,
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: new Uint8Array([0, 255, 1]),
    }),
  }),
  new Relay.Nothing({}),
  new Relay.Settled({ deliveryId, status: "delivered" }),
  new Relay.Forgotten({ deliveryId }),
  new Relay.Superseded({ machine: "Mara's MacBook" }),
];

const up: ReadonlyArray<Relay.Up> = [
  new Relay.Take({}),
  new Relay.Outcome({
    deliveryId,
    durationMillis: 12,
    outcome: new Responded({
      status: 200,
      contentType: "text/plain",
      bodyExcerpt: new Uint8Array([111, 107]),
    }),
  }),
];

describe("Relay frames", () => {
  for (const frame of down) {
    test(`${frame._tag} goes down as text and comes back the same`, () => {
      const text = Schema.encodeSync(Relay.DownFrame)(frame);
      expect(typeof text).toBe("string");
      expect(Schema.decodeUnknownSync(Relay.DownFrame)(text)).toEqual(frame);
    });
  }
  for (const frame of up) {
    test(`${frame._tag} goes up as text and comes back the same`, () => {
      const text = Schema.encodeSync(Relay.UpFrame)(frame);
      expect(Schema.decodeUnknownSync(Relay.UpFrame)(text)).toEqual(frame);
    });
  }

  test("an outcome that took less than no time, from a wall clock that stepped back, reads as taking none", () => {
    const text = JSON.stringify({
      _tag: "Outcome",
      deliveryId,
      durationMillis: -40,
      outcome: { _tag: "Unreachable", reason: "connection refused" },
    });
    const frame = Schema.decodeUnknownSync(Relay.UpFrame)(text);

    expect(frame).toMatchObject({ _tag: "Outcome", durationMillis: 0 });
  });

  test("an outcome with its response's headers reads, and one from a dh listen before them reads without", () => {
    const responded = {
      _tag: "Responded",
      status: 200,
      contentType: "text/plain",
      bodyExcerpt: "b2s=",
    };
    const withHeaders = Schema.decodeUnknownSync(Relay.UpFrame)(
      JSON.stringify({
        _tag: "Outcome",
        deliveryId,
        durationMillis: 12,
        outcome: {
          ...responded,
          headers: {
            headers: [
              { name: "x-request-id", value: "abc" },
              { name: "set-cookie", value: null },
            ],
            cut: false,
          },
        },
      }),
    );
    const without = Schema.decodeUnknownSync(Relay.UpFrame)(
      JSON.stringify({
        _tag: "Outcome",
        deliveryId,
        durationMillis: 12,
        outcome: responded,
      }),
    );

    expect(withHeaders).toMatchObject({
      outcome: {
        headers: {
          headers: [
            { name: "x-request-id", value: "abc" },
            { name: "set-cookie", value: null },
          ],
          cut: false,
        },
      },
    });
    expect(without._tag === "Outcome" && "headers" in without.outcome).toBe(
      false,
    );
  });

  test("the heartbeat is not a frame", () => {
    expect(
      Option.isNone(Schema.decodeUnknownOption(Relay.DownFrame)(Relay.pong)),
    ).toBe(true);
    expect(
      Option.isNone(Schema.decodeUnknownOption(Relay.UpFrame)(Relay.ping)),
    ).toBe(true);
  });

  test("the Connect query takes protocol 1 only", () => {
    const connect = Schema.decodeUnknownOption(Relay.Connect);
    const query = {
      listener: "lsn_01M8F0TE5CYABT9AWXMDS4RYV2",
      machine: "desk",
    };
    expect(Option.isSome(connect({ ...query, protocol: "1" }))).toBe(true);
    expect(Option.isSome(connect({ ...query, protocol: "2" }))).toBe(false);
    expect(
      Option.isSome(connect({ ...query, protocol: "1", listener: "lsn_x" })),
    ).toBe(false);
  });
});

const at = DateTime.makeUnsafe(Date.UTC(2026, 10, 30, 9, 0, 0));

const attemptRecorded = {
  _tag: "AttemptRecorded",
  attemptId: "att_01M8F0TE5CYABT9AWXMDS4RYV2",
  deliveryId,
  environmentId: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
  occurredAt: "2026-11-30T09:00:00.000Z",
  number: 1,
  succeeded: true,
  responseStatus: 200,
  deliveryStatus: "delivered",
};

/** A request received, as a row written before it carried the summary's rest. */
const requestReceivedBefore = {
  _tag: "RequestReceived",
  requestId: "req_01M8F0TE5CYABT9AWXMDS4RYV2",
  environmentId: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
  occurredAt: "2026-11-30T09:00:00.000Z",
  method: "POST",
  path: "/stripe",
  bodySize: 2,
};

/** The same, as written since. */
const requestReceived = {
  ...requestReceivedBefore,
  query: "a=1",
  source: "stripe",
  contentType: null,
};

const change = (kind: string, payload: Schema.Json) =>
  new Relay.Change({
    sequence: 7,
    occurredAt: at,
    kind,
    subjectId: deliveryId,
    payload,
  });

describe("a watcher's frames", () => {
  const frames: ReadonlyArray<Relay.WatchDown> = [
    new Relay.Watching({
      heartbeatSeconds: 30,
      reconnectWithinSeconds: 3600,
      after: 6,
      missed: false,
    }),
    change("AttemptRecorded", attemptRecorded),
  ];
  for (const frame of frames) {
    test(`${frame._tag} goes down as text and comes back the same`, () => {
      const text = Schema.encodeSync(Relay.WatchFrame)(frame);
      expect(Schema.decodeUnknownSync(Relay.WatchFrame)(text)).toEqual(frame);
    });
  }

  test("a change of a kind nobody here knows still decodes, as data", () => {
    const text = JSON.stringify({
      _tag: "Change",
      sequence: 8,
      occurredAt: "2026-11-30T09:00:00.000Z",
      kind: "DeliveryTeleported",
      subjectId: deliveryId,
      payload: { _tag: "DeliveryTeleported", to: "the moon" },
    });
    const frame = Schema.decodeUnknownSync(Relay.WatchFrame)(text);

    expect(frame).toMatchObject({ _tag: "Change", kind: "DeliveryTeleported" });
  });

  test("a listener's frames and a watcher's are apart", () => {
    const watching = Schema.encodeSync(Relay.WatchFrame)(frames[0]!);
    const welcome = Schema.encodeSync(Relay.DownFrame)(down[0]!);

    expect(
      Option.isNone(Schema.decodeUnknownOption(Relay.DownFrame)(watching)),
    ).toBe(true);
    expect(
      Option.isNone(Schema.decodeUnknownOption(Relay.WatchFrame)(welcome)),
    ).toBe(true);
  });

  test("the Watch query takes now or a sequence that is a whole number", () => {
    const watch = Schema.decodeUnknownOption(Relay.Watch);
    const events = (value: string) =>
      Option.map(watch({ protocol: "1", events: value }), (q) => q.events);

    expect(events("now")).toEqual(Option.some("now"));
    expect(events("0")).toEqual(Option.some(0));
    expect(events("42")).toEqual(Option.some(42));
    for (const bad of ["-1", "1.5", "later", "", " 3", "0x10", "1e2", "007"]) {
      expect(Option.isNone(events(bad))).toBe(true);
    }
    expect(Option.isNone(watch({ protocol: "2", events: "now" }))).toBe(true);
  });
});

describe("eventOf", () => {
  test("reads a held request checked again; a build from before it skips it", () => {
    const checked = {
      _tag: "RequestCheckedAgain",
      requestId: "req_01M8F0TE5CYABT9AWXMDS4RYV2",
      environmentId: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
      occurredAt: "2026-11-30T09:00:00.000Z",
      source: "stripe",
      outcome: "released",
      verification: null,
      deliveries: 1,
    };
    expect(
      Option.getOrThrow(Relay.eventOf(change("RequestCheckedAgain", checked))),
    ).toMatchObject({ _tag: "RequestCheckedAgain", outcome: "released" });
    // As a build that knows only the kinds before it reads the row.
    const before = Schema.decodeUnknownOption(
      Schema.toCodecJson(
        Schema.Union(
          DeliveryEvent.members.filter(
            (member) => member !== RequestCheckedAgain,
          ),
        ),
      ),
    );
    expect(Option.isNone(before(checked))).toBe(true);
  });

  test("reads a change as the event it carries", () => {
    const event = Relay.eventOf(change("AttemptRecorded", attemptRecorded));

    expect(Option.getOrThrow(event)).toMatchObject({
      _tag: "AttemptRecorded",
      deliveryId,
      deliveryStatus: "delivered",
    });
  });

  test("reads an event written before a field was added", () => {
    // `nextAttemptAt` was added with retries; the log is never rewritten.
    expect(
      Option.isSome(Relay.eventOf(change("AttemptRecorded", attemptRecorded))),
    ).toBe(true);
    expect(
      Option.isSome(
        Relay.eventOf(
          change("AttemptRecorded", {
            ...attemptRecorded,
            nextAttemptAt: null,
          }),
        ),
      ),
    ).toBe(true);
  });

  test("reads a request received with the summary's rest, and one written before it", () => {
    const now = Option.getOrThrow(
      Relay.eventOf(change("RequestReceived", requestReceived)),
    );
    const before = Option.getOrThrow(
      Relay.eventOf(change("RequestReceived", requestReceivedBefore)),
    );

    expect(now).toMatchObject({
      _tag: "RequestReceived",
      query: "a=1",
      source: "stripe",
      contentType: null,
    });
    expect(before._tag).toBe("RequestReceived");
    expect(before).not.toHaveProperty("query");
    expect(before).not.toHaveProperty("source");
    expect(before).not.toHaveProperty("contentType");
  });

  test("reads a request received with its verdict, and one written before verdicts as having none", () => {
    const judged = Option.getOrThrow(
      Relay.eventOf(
        change("RequestReceived", {
          ...requestReceived,
          verification: {
            status: "failed",
            mode: "enforce",
            reason: "NoMatch",
            scheme: "stripe",
            check: { steps: [], verdict: { _tag: "Failed" } },
          },
          test: false,
        }),
      ),
    );
    const before = Option.getOrThrow(
      Relay.eventOf(change("RequestReceived", requestReceived)),
    );

    if (
      judged._tag !== "RequestReceived" ||
      before._tag !== "RequestReceived"
    ) {
      throw new Error("not a request received");
    }
    expect(Option.getOrThrow(judged.summary).held).toBe(true);
    expect(Option.getOrThrow(before.summary).verification).toBeNull();
    expect(Option.getOrThrow(before.summary).test).toBe(false);
  });

  test("reads routing applied whole as it was written before, and a version made by connecting", () => {
    const applied = {
      _tag: "RoutingApplied",
      environmentId: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
      version: 1,
      occurredAt: "2026-11-30T09:00:00.000Z",
      definition: {
        destinations: { app: { url: "https://app.example.com/webhooks" } },
        connections: [{ source: "hello", destination: "app" }],
      },
    };
    const before = Option.getOrThrow(
      Relay.eventOf(change("RoutingApplied", applied)),
    );
    const connected = Option.getOrThrow(
      Relay.eventOf(
        change("RoutingApplied", {
          ...applied,
          version: 2,
          connected: { source: "hello", destination: "app" },
          by: "usr_1",
        }),
      ),
    );

    expect(before).toMatchObject({ _tag: "RoutingApplied", version: 1 });
    expect(before).not.toHaveProperty("connected");
    expect(before).not.toHaveProperty("by");
    expect(connected).toMatchObject({
      _tag: "RoutingApplied",
      version: 2,
      connected: { source: "hello", destination: "app" },
      by: "usr_1",
    });
  });

  test("reads a secret's events, which name it by its last four", () => {
    const set = Relay.eventOf(
      change("SecretSet", {
        _tag: "SecretSet",
        kind: "source",
        name: "stripe",
        lastFour: "1111",
        occurredAt: "2026-11-30T12:00:00.000Z",
      }),
    );

    expect(Option.getOrThrow(set)).toMatchObject({
      _tag: "SecretSet",
      name: "stripe",
      lastFour: "1111",
    });
  });

  test("says none for a kind it does not know, a payload that does not read, or one that is not its kind", () => {
    expect(
      Relay.eventOf(
        change("DeliveryTeleported", { _tag: "DeliveryTeleported" }),
      ),
    ).toEqual(Option.none());
    expect(
      Relay.eventOf(change("AttemptRecorded", { _tag: "AttemptRecorded" })),
    ).toEqual(Option.none());
    expect(Relay.eventOf(change("RequestReceived", attemptRecorded))).toEqual(
      Option.none(),
    );
  });
});
