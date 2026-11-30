/**
 * The rules `dh listen` and `dh tail` share for their relay sockets, as
 * tables: what a close means when neither command gives it a meaning of
 * its own, the backoff, which failures of the call before a connection are
 * waited out, and the relay's address.
 */
import { describe, expect, test } from "bun:test";
import { ServiceUnavailable, Unauthorized } from "@durablehooks/api/Api";
import { HttpClientError, HttpClientRequest } from "effect/http";
import * as RelayRules from "../src/RelayRules.ts";

const closed = (code: number): RelayRules.Ending => ({
  _tag: "Closed",
  code,
  reason: "",
});

describe("RelayRules.afterClose", () => {
  const cases: ReadonlyArray<
    readonly [
      string,
      RelayRules.Ending,
      RelayRules.Next<RelayRules.ProtocolStop>,
    ]
  > = [
    [
      "4002 stops: update dh",
      closed(4002),
      { _tag: "Stop", stop: { _tag: "Outdated" } },
    ],
    [
      "1007, a frame it could not read, stops: update dh",
      closed(1007),
      { _tag: "Stop", stop: { _tag: "Unreadable", code: 1007 } },
    ],
    [
      "1008 stops the same way",
      closed(1008),
      { _tag: "Stop", stop: { _tag: "Unreadable", code: 1008 } },
    ],
    [
      "4003 connects again at once",
      closed(4003),
      { _tag: "Reconnect", at: "once" },
    ],
    [
      "1000 connects again, backing off",
      closed(1000),
      { _tag: "Reconnect", at: "backoff" },
    ],
    [
      "a cut (1006) connects again, backing off",
      closed(1006),
      { _tag: "Reconnect", at: "backoff" },
    ],
    [
      "a code it does not know connects again, backing off",
      closed(4999),
      { _tag: "Reconnect", at: "backoff" },
    ],
    [
      "no pong connects again, backing off",
      { _tag: "Silent" },
      { _tag: "Reconnect", at: "backoff" },
    ],
    [
      "a socket that never opened connects again, backing off",
      { _tag: "NotOpened", why: "Failed to connect" },
      { _tag: "Reconnect", at: "backoff" },
    ],
  ];
  for (const [name, ending, expected] of cases) {
    test(name, () => {
      expect(RelayRules.afterClose(ending)).toEqual(expected);
    });
  }
});

describe("RelayRules.protocolStopMessage", () => {
  test("names the command to run again", () => {
    expect(RelayRules.protocolStopMessage({ _tag: "Outdated" }, "tail")).toBe(
      "This environment speaks a newer relay protocol than this dh. Update dh, then run `dh tail` again.",
    );
    expect(
      RelayRules.protocolStopMessage(
        { _tag: "Unreadable", code: 1007 },
        "listen",
      ),
    ).toBe(
      "The environment could not read what this dh sent (closed with 1007), so it has stopped. Update dh, then run `dh listen` again.",
    );
  });
});

describe("RelayRules.endingText", () => {
  test("says how a connection ended", () => {
    expect(RelayRules.endingText(closed(1006))).toBe("closed with 1006");
    expect(RelayRules.endingText({ _tag: "Silent" })).toBe(
      "no answer to the heartbeat",
    );
    expect(
      RelayRules.endingText({
        _tag: "NotOpened",
        why: "the API did not answer",
      }),
    ).toBe("the API did not answer");
  });
});

describe("RelayRules.backoffMillis", () => {
  test("starts at a second and doubles to 30, jittered within 20%", () => {
    const low = [0, 1, 2, 3, 4, 5, 6].map((n) =>
      RelayRules.backoffMillis(n, 0),
    );
    const middle = [0, 1, 2, 3, 4, 5, 6].map((n) =>
      RelayRules.backoffMillis(n, 0.5),
    );
    const high = [0, 1, 2, 3, 4, 5, 6].map((n) =>
      RelayRules.backoffMillis(n, 0.999),
    );
    expect(middle).toEqual([1000, 2000, 4000, 8000, 16000, 30000, 30000]);
    expect(low).toEqual([800, 1600, 3200, 6400, 12800, 25600, 30000]);
    expect(high.every((wait) => wait <= 30000)).toBe(true);
    expect(high[0]).toBe(1200);
    expect(RelayRules.backoffMillis(1000, 0.5)).toBe(30000);
  });
});

describe("RelayRules.failuresAfter", () => {
  const cases: ReadonlyArray<readonly [string, number, boolean, number]> = [
    ["a connection never answered keeps the count", 3, false, 3],
    ["an answered one starts it over", 3, true, 0],
  ];
  for (const [name, failures, answered, expected] of cases) {
    test(name, () => {
      expect(RelayRules.failuresAfter(failures, answered)).toBe(expected);
    });
  }
});

describe("RelayRules.isPassing", () => {
  const request = HttpClientRequest.get("http://localhost:4401/v1/whoami");
  const cases: ReadonlyArray<readonly [string, unknown, boolean]> = [
    ["a 503", new ServiceUnavailable({ message: "busy" }), true],
    [
      "nothing answered",
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.TransportError({ request }),
      }),
      true,
    ],
    [
      "a request that could not be encoded",
      new HttpClientError.HttpClientError({
        reason: new HttpClientError.EncodeError({ request }),
      }),
      false,
    ],
    ["a refused credential", new Unauthorized({ message: "no" }), false],
    ["anything else", new Error("boom"), false],
  ];
  for (const [name, error, expected] of cases) {
    test(name, () => {
      expect(RelayRules.isPassing(error)).toBe(expected);
    });
  }
});

describe("RelayRules.relayUrl", () => {
  test("is the API's address as ws or wss, with the query", () => {
    expect(
      RelayRules.relayUrl("https://api.example.com", "env_1", {
        protocol: "1",
        events: "now",
      }),
    ).toBe(
      "wss://api.example.com/v1/environments/env_1/relay?protocol=1&events=now",
    );
    expect(
      RelayRules.relayUrl("http://localhost:4401", "env_1", { protocol: "1" }),
    ).toBe("ws://localhost:4401/v1/environments/env_1/relay?protocol=1");
  });
});
