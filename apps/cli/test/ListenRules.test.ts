import { describe, expect, test } from "bun:test";
import { ListenerId } from "@durablehooks/delivery/domain/ListenerId";
import * as Relay from "@durablehooks/api/Relay";
import { DispatchJob } from "@durablehooks/delivery/application/DispatchJob";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import { ClaimId } from "@durablehooks/delivery/domain/ClaimId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Option } from "effect";
import * as Listen from "../src/Listen.ts";
import * as ListenRules from "../src/ListenRules.ts";
import * as RelayRules from "../src/RelayRules.ts";

const welcomed: ListenRules.Connection = {
  ...ListenRules.fresh,
  welcomed: true,
};
const superseded: ListenRules.Connection = {
  welcomed: true,
  supersededBy: Option.some("desk"),
};
const closed = (code: number): RelayRules.Ending => ({
  _tag: "Closed",
  code,
  reason: "",
});

describe("ListenRules.after", () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      ListenRules.Connection,
      RelayRules.Ending,
      ListenRules.Next,
    ]
  > = [
    [
      "4001 after Superseded stops, naming the machine",
      superseded,
      closed(4001),
      {
        _tag: "Stop",
        stop: { _tag: "Superseded", machine: Option.some("desk") },
      },
    ],
    [
      "Superseded and then a cut still stops",
      superseded,
      closed(1006),
      {
        _tag: "Stop",
        stop: { _tag: "Superseded", machine: Option.some("desk") },
      },
    ],
    [
      "4001 without Superseded stops too",
      welcomed,
      closed(4001),
      { _tag: "Stop", stop: { _tag: "Superseded", machine: Option.none() } },
    ],
    [
      "4002 stops: update dh",
      ListenRules.fresh,
      closed(4002),
      { _tag: "Stop", stop: { _tag: "Outdated" } },
    ],
    [
      "4004 on its own socket stops",
      welcomed,
      closed(4004),
      { _tag: "Stop", stop: { _tag: "Duplicate" } },
    ],
    [
      "1007, a frame it could not read, stops: update dh",
      welcomed,
      closed(1007),
      { _tag: "Stop", stop: { _tag: "Unreadable", code: 1007 } },
    ],
    [
      "1008 stops the same way",
      welcomed,
      closed(1008),
      { _tag: "Stop", stop: { _tag: "Unreadable", code: 1008 } },
    ],
    [
      "4003 connects again at once",
      welcomed,
      closed(4003),
      { _tag: "Reconnect", at: "once" },
    ],
    [
      "1000 connects again, backing off",
      welcomed,
      closed(1000),
      { _tag: "Reconnect", at: "backoff" },
    ],
    [
      "a cut (1006) connects again, backing off",
      welcomed,
      closed(1006),
      { _tag: "Reconnect", at: "backoff" },
    ],
    [
      "no pong connects again, backing off",
      welcomed,
      { _tag: "Silent" },
      { _tag: "Reconnect", at: "backoff" },
    ],
    [
      "a socket that never opened connects again, backing off",
      ListenRules.fresh,
      { _tag: "NotOpened", why: "Failed to connect" },
      { _tag: "Reconnect", at: "backoff" },
    ],
  ];
  for (const [name, connection, ending, expected] of cases) {
    test(name, () => {
      expect(ListenRules.after(connection, ending)).toEqual(expected);
    });
  }
});

describe("ListenRules.onFrame", () => {
  test("Welcome marks the connection welcomed and gives the heartbeat", () => {
    expect(
      ListenRules.onFrame(
        ListenRules.fresh,
        new Relay.Welcome({
          heartbeatSeconds: 30,
          reconnectWithinSeconds: 3600,
        }),
      ),
    ).toEqual([welcomed, { _tag: "Welcomed", heartbeatSeconds: 30 }]);
  });

  test("Superseded remembers who took over", () => {
    expect(
      ListenRules.onFrame(welcomed, new Relay.Superseded({ machine: "desk" })),
    ).toEqual([superseded, { _tag: "Superseded", machine: "desk" }]);
  });

  test("frames about deliveries are handed on untouched", () => {
    const deliveryId = DeliveryId.make("dlv_01M8F0TE5CYABT9AWXMDS4RYV2");
    for (const frame of [
      new Relay.Waiting({}),
      new Relay.Nothing({}),
      new Relay.Settled({ deliveryId, status: "delivered" }),
      new Relay.Forgotten({ deliveryId }),
    ]) {
      expect(ListenRules.onFrame(welcomed, frame)).toEqual([
        welcomed,
        { _tag: "Deliveries", frame },
      ]);
    }
  });
});

describe("ListenRules.stopMessage", () => {
  test("names the machine that took over", () => {
    expect(
      ListenRules.stopMessage({
        _tag: "Superseded",
        machine: Option.some("desk"),
      }),
    ).toContain("Stopped: desk took over listening.");
  });
});

describe("ListenRules.stopMessage, for a frame not read", () => {
  test("says to update dh", () => {
    expect(ListenRules.stopMessage({ _tag: "Unreadable", code: 1007 })).toBe(
      "Stopped: the environment could not read what dh sent (closed with 1007). Update dh, then run dh listen again.",
    );
  });
});

describe("Listen.relayUrl", () => {
  const listener = ListenerId.make("lsn_01M8F0TE5CYABT9AWXMDS4RYV2");
  test("is the API's address as ws or wss, with the query", () => {
    expect(
      Listen.relayUrl({
        apiUrl: "https://api.example.com",
        environmentId: "env_01M8F0TE5CYABT9AWXMDS4RYV2",
        listener,
        machine: "Mara's MacBook",
      }),
    ).toBe(
      "wss://api.example.com/v1/environments/env_01M8F0TE5CYABT9AWXMDS4RYV2/relay?protocol=1&listener=lsn_01M8F0TE5CYABT9AWXMDS4RYV2&machine=Mara%27s+MacBook",
    );
    expect(
      Listen.relayUrl({
        apiUrl: "http://localhost:4401",
        environmentId: "env_01M8F0TE5CYABT9AWXMDS4RYV2",
        listener,
        machine: "m",
      }),
    ).toStartWith("ws://localhost:4401/v1/");
  });
});

const idOf = (n: number) =>
  DeliveryId.make(`dlv_01M8F0TE5CYABT9AWXMDS4RYV${n}`);
const jobFor = (n: number) =>
  new DispatchJob({
    deliveryId: idOf(n),
    requestId: RequestId.make("req_01M8F0TE5CYABT9AWXMDS4RYV2"),
    url: `http://localhost:3000/hooks/${n}`,
    timeoutSeconds: 10,
    method: "POST",
    headers: {},
    body: new Uint8Array(),
  });
const reportFor = (n: number): ListenRules.Report => ({
  outcome: new Relay.Outcome({
    deliveryId: idOf(n),
    durationMillis: 12,
    outcome: new Responded({
      status: 200,
      contentType: null,
      bodyExcerpt: new Uint8Array(),
    }),
  }),
  url: `http://localhost:3000/hooks/${n}`,
  verified: "unchecked",
});
const takes = (count: number): ReadonlyArray<ListenRules.Action> =>
  Array.from({ length: count }, () => ({
    _tag: "Send",
    frame: new Relay.Take({ claims: true }),
  }));
const hands = (
  overrides: Partial<ListenRules.Hands> = {},
): ListenRules.Hands => ({
  ...ListenRules.empty,
  connected: true,
  ...overrides,
});
const frame = (
  value: ListenRules.DeliveryFrame,
): ListenRules.DeliveryEvent => ({ _tag: "Frame", frame: value });
const unanswered = (...ns: ReadonlyArray<number>) =>
  new Map(ns.map((n) => [idOf(n), reportFor(n)] as const));

describe("ListenRules.onDelivery", () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      ListenRules.Hands,
      ListenRules.DeliveryEvent,
      ListenRules.Hands,
      ReadonlyArray<ListenRules.Action>,
    ]
  > = [
    [
      "welcomed: asks for six",
      ListenRules.empty,
      { _tag: "Connected" },
      hands({ asking: 6 }),
      takes(6),
    ],
    [
      "welcomed again: sends every unanswered outcome first, then asks for what room is left",
      {
        ...ListenRules.empty,
        running: 2,
        idle: true,
        unanswered: unanswered(1, 2),
      },
      { _tag: "Connected" },
      hands({ asking: 4, running: 2, unanswered: unanswered(1, 2) }),
      [
        { _tag: "Send", frame: reportFor(1).outcome },
        { _tag: "Send", frame: reportFor(2).outcome },
        ...takes(4),
      ],
    ],
    [
      "Waiting: asks only for the room left",
      hands({ asking: 2, running: 3 }),
      frame(new Relay.Waiting({})),
      hands({ asking: 3, running: 3 }),
      takes(1),
    ],
    [
      "Waiting with six in hand: asks for nothing",
      hands({ asking: 1, running: 5 }),
      frame(new Relay.Waiting({})),
      hands({ asking: 1, running: 5 }),
      [],
    ],
    [
      "Waiting after Nothing: asks again",
      hands({ idle: true }),
      frame(new Relay.Waiting({})),
      hands({ asking: 6 }),
      takes(6),
    ],
    [
      "Job: runs it, and it is in hand as a request now",
      hands({ asking: 6 }),
      frame(new Relay.Job({ job: jobFor(1) })),
      hands({ asking: 5, running: 1 }),
      [{ _tag: "Run", job: jobFor(1) }],
    ],
    [
      "Nothing: stops asking",
      hands({ asking: 3, running: 1 }),
      frame(new Relay.Nothing({})),
      hands({ asking: 2, running: 1, idle: true }),
      [],
    ],
    [
      "a request finishes: its outcome is sent and kept until answered",
      hands({ running: 2 }),
      { _tag: "Finished", report: reportFor(1) },
      hands({ running: 1, unanswered: unanswered(1) }),
      [{ _tag: "Send", frame: reportFor(1).outcome }],
    ],
    [
      "a request finishes with no connection: its outcome waits for the next",
      { ...ListenRules.empty, running: 1 },
      { _tag: "Finished", report: reportFor(1) },
      { ...ListenRules.empty, unanswered: unanswered(1) },
      [],
    ],
    [
      "Settled: says so, forgets the outcome, and asks again",
      hands({ asking: 0, running: 5, unanswered: unanswered(1) }),
      frame(new Relay.Settled({ deliveryId: idOf(1), status: "delivered" })),
      hands({ asking: 1, running: 5 }),
      [
        { _tag: "Settled", report: reportFor(1), status: "delivered" },
        ...takes(1),
      ],
    ],
    [
      "Settled while idle: says so, and does not ask",
      hands({ idle: true, unanswered: unanswered(1) }),
      frame(new Relay.Settled({ deliveryId: idOf(1), status: "failed" })),
      hands({ idle: true }),
      [{ _tag: "Settled", report: reportFor(1), status: "failed" }],
    ],
    [
      "Settled a second time for an outcome sent twice: says nothing more",
      hands({ asking: 6 }),
      frame(new Relay.Settled({ deliveryId: idOf(1), status: "delivered" })),
      hands({ asking: 6 }),
      [],
    ],
    [
      "Forgotten: forgets the outcome, says so, and asks again",
      hands({ asking: 5, unanswered: unanswered(1, 2) }),
      frame(new Relay.Forgotten({ deliveryId: idOf(2) })),
      hands({ asking: 6, unanswered: unanswered(1) }),
      [{ _tag: "Forgotten", deliveryId: idOf(2) }, ...takes(1)],
    ],
    [
      "the connection ends: takes are gone with it, requests and outcomes are not",
      hands({ asking: 3, running: 2, idle: true, unanswered: unanswered(1) }),
      { _tag: "Disconnected" },
      {
        ...ListenRules.empty,
        running: 2,
        idle: true,
        unanswered: unanswered(1),
      },
      [],
    ],
  ];
  for (const [name, before, event, after, actions] of cases) {
    test(name, () => {
      expect(ListenRules.onDelivery(before, event)).toEqual([after, actions]);
    });
  }

  test("never more than six in hand, however the frames come", () => {
    let current = ListenRules.empty;
    const step = (event: ListenRules.DeliveryEvent) => {
      const [next] = ListenRules.onDelivery(current, event);
      current = next;
      expect(current.asking + current.running).toBeLessThanOrEqual(
        ListenRules.maxInHand,
      );
    };
    step({ _tag: "Connected" });
    for (let n = 1; n <= 6; n++) step(frame(new Relay.Job({ job: jobFor(n) })));
    step(frame(new Relay.Waiting({})));
    step(frame(new Relay.Waiting({})));
    step({ _tag: "Finished", report: reportFor(1) });
    step(frame(new Relay.Waiting({})));
    step(
      frame(new Relay.Settled({ deliveryId: idOf(1), status: "delivered" })),
    );
    expect(current).toMatchObject({ asking: 1, running: 5 });
    expect(ListenRules.maxInHand).toBe(6);
  });
});

test("a delayed acknowledgement drops only that claim across a reconnect", () => {
  const first = ClaimId.make("clm_01M8F0TE5CYABT9AWXMDS4RYV1");
  const second = ClaimId.make("clm_01M8F0TE5CYABT9AWXMDS4RYV2");
  const finished = (claimId: ClaimId): ListenRules.DeliveryEvent => {
    const report = reportFor(1);
    return {
      _tag: "Finished",
      report: {
        ...report,
        outcome: new Relay.Outcome({ ...report.outcome, claimId }),
      },
    };
  };
  const [one] = ListenRules.onDelivery(ListenRules.empty, finished(first));
  const [both] = ListenRules.onDelivery(one, finished(second));
  const [connected, sent] = ListenRules.onDelivery(both, { _tag: "Connected" });
  expect(sent.slice(0, 2)).toMatchObject([
    { _tag: "Send", frame: { _tag: "Outcome", claimId: first } },
    { _tag: "Send", frame: { _tag: "Outcome", claimId: second } },
  ]);
  const late = frame(
    new Relay.Settled({
      deliveryId: idOf(1),
      claimId: first,
      ignored: true,
      status: "pending",
    }),
  );
  const [current, actions] = ListenRules.onDelivery(connected, late);
  expect(actions).toEqual([{ _tag: "Ignored", deliveryId: idOf(1) }]);
  expect(ListenRules.onDelivery(current, late)[1]).toEqual([]);
  const [, accepted] = ListenRules.onDelivery(
    current,
    frame(
      new Relay.Settled({
        deliveryId: idOf(1),
        claimId: second,
        status: "delivered",
      }),
    ),
  );
  expect(accepted).toMatchObject([
    { _tag: "Settled", report: { outcome: { claimId: second } } },
  ]);
});

test("a failed delivery says nothing retries it, and the replay to run once fixed", () => {
  expect(
    ListenRules.failedNext("dh deliveries replay dlv_01 -e env_x --local"),
  ).toBe(
    "No automatic retry through dh listen. Once fixed: dh deliveries replay dlv_01 -e env_x --local",
  );
});
