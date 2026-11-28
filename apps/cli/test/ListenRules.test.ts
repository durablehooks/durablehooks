import { describe, expect, test } from "bun:test";
import { ListenerId } from "@durablehooks/api/ListenerId";
import * as Relay from "@durablehooks/api/Relay";
import { Option } from "effect";
import * as Listen from "../src/Listen.ts";
import * as ListenRules from "../src/ListenRules.ts";

const welcomed: ListenRules.Connection = {
  ...ListenRules.fresh,
  welcomed: true,
};
const superseded: ListenRules.Connection = {
  welcomed: true,
  supersededBy: Option.some("desk"),
};
const closed = (code: number): ListenRules.Ending => ({
  _tag: "Closed",
  code,
  reason: "",
});

describe("ListenRules.after", () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      ListenRules.Connection,
      ListenRules.Ending,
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
    const waiting = new Relay.Waiting({});
    expect(ListenRules.onFrame(welcomed, waiting)).toEqual([
      welcomed,
      { _tag: "Deliveries", frame: waiting },
    ]);
  });
});

describe("ListenRules.backoffMillis", () => {
  test("starts at a second and doubles to 30, jittered within 20%", () => {
    const low = [0, 1, 2, 3, 4, 5, 6].map((n) =>
      ListenRules.backoffMillis(n, 0),
    );
    const middle = [0, 1, 2, 3, 4, 5, 6].map((n) =>
      ListenRules.backoffMillis(n, 0.5),
    );
    const high = [0, 1, 2, 3, 4, 5, 6].map((n) =>
      ListenRules.backoffMillis(n, 0.999),
    );
    expect(middle).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(low).toEqual([800, 1600, 3200, 6400, 12800, 25600, 30000]);
    expect(high.every((wait) => wait <= 30000)).toBe(true);
    expect(high[0]).toBe(1200);
    expect(ListenRules.backoffMillis(1000, 0.5)).toBe(30000);
  });
});

describe("ListenRules.stopMessage", () => {
  test("names the machine that took over", () => {
    expect(
      ListenRules.stopMessage({
        _tag: "Superseded",
        machine: Option.some("desk"),
      }),
    ).toContain("desk is listening to this environment now");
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
