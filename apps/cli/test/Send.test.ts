import { describe, expect, test } from "bun:test";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { DateTime, Result } from "effect";
import * as Send from "../src/Send.ts";

const requestId = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const first = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const second = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TD");

const failure = <A>(result: Result.Result<A, Send.SendUsage>) =>
  Result.isFailure(result) ? result.failure.message : undefined;

describe("Send.header", () => {
  test("a name and a value, the name lower-cased and both trimmed", () => {
    expect(Send.header("Stripe-Signature:  t=1,v1=abc ")).toEqual(
      Result.succeed(["stripe-signature", "t=1,v1=abc"] as const),
    );
  });

  test("the value keeps any colons after the first", () => {
    expect(Send.header("x-at: 12:00:00")).toEqual(
      Result.succeed(["x-at", "12:00:00"] as const),
    );
  });

  test("an empty value is a value", () => {
    expect(Send.header("x-empty:")).toEqual(
      Result.succeed(["x-empty", ""] as const),
    );
  });

  test("a value with a line break or another control character is refused, and not repeated", () => {
    for (const value of [
      "push\r\nx-evil: 1",
      "push\nx",
      "a\u0000b",
      "\u001b[31m",
    ]) {
      const message = failure(Send.header("x-github-event: " + value));
      expect(message).toBe(
        "-H x-github-event: a header's value cannot hold a line break or another control character.",
      );
    }
    // A tab is allowed in a field's value.
    expect(Send.header("x-tab: a\tb")).toEqual(
      Result.succeed(["x-tab", "a\tb"] as const),
    );
  });

  test("a refused header is repeated with its control characters escaped", () => {
    expect(failure(Send.header("bad name\u001b[2J"))).toContain(
      "Got: bad name\\u001b[2J",
    );
  });

  for (const text of ["no colon", ": no name", "two words: value"]) {
    test(`refuses ${JSON.stringify(text)}`, () => {
      expect(failure(Send.header(text))).toContain('"name: value"');
    });
  }
});

describe("Send.headers", () => {
  test("a later header replaces an earlier one of the same name", () => {
    expect(Send.headers(["X-Tag: one", "x-other: kept", "x-tag: two"])).toEqual(
      Result.succeed({ "x-tag": "two", "x-other": "kept" }),
    );
  });

  test("one bad header refuses them all", () => {
    expect(failure(Send.headers(["x-ok: yes", "broken"]))).toContain("broken");
  });
});

describe("Send.bodySource", () => {
  const cases = [
    [undefined, { _tag: "Sample" }],
    ["-", { _tag: "Stdin" }],
    ["@payload.json", { _tag: "File", path: "payload.json" }],
    ['{"a":1}', { _tag: "Text", text: '{"a":1}' }],
    // A lone @ is the text "@", as curl would not read a file without a name.
    ["@", { _tag: "Text", text: "@" }],
    ["", { _tag: "Text", text: "" }],
  ] as const;
  for (const [data, expected] of cases) {
    test(`-d ${JSON.stringify(data)}`, () => {
      expect(Send.bodySource(data)).toEqual(expected);
    });
  }
});

describe("Send.sample", () => {
  test("is JSON that says what it is, for which source, and when", () => {
    const at = DateTime.makeUnsafe("2026-11-28T12:00:00Z");
    expect(JSON.parse(Send.sample("stripe", at))).toEqual({
      type: "durablehooks.test",
      source: "stripe",
      sentAt: "2026-11-28T12:00:00.000Z",
    });
  });
});

describe("Send.contentTypeOf", () => {
  test("JSON unless a header says otherwise", () => {
    expect(Send.contentTypeOf({})).toBe("application/json");
    expect(Send.contentTypeOf({ "content-type": "text/plain" })).toBe(
      "text/plain",
    );
  });
});

describe("Send.accepted", () => {
  test("names the request and each delivery, in rows", () => {
    expect(
      Send.accepted({ id: requestId, deliveries: [first, second] }, "stripe"),
    ).toBe(
      [
        `Received    ${requestId}`,
        `Deliveries  ${first}`,
        `            ${second}`,
      ].join("\n"),
    );
  });

  test("says when the source is connected to nothing", () => {
    expect(Send.accepted({ id: requestId, deliveries: [] }, "github")).toBe(
      [
        `Received    ${requestId}`,
        "Deliveries  none (github is not routed)",
      ].join("\n"),
    );
  });

  test("says a webhook was verified, as which scheme, in the line it prints", () => {
    const verified = new Verification({
      status: "verified",
      mode: "enforce",
      reason: null,
      scheme: "stripe",
      check: {},
    });
    expect(
      Send.accepted({ id: requestId, deliveries: [first] }, "stripe", verified),
    ).toBe(
      [
        `Received    ${requestId}  verified (stripe)`,
        `Deliveries  ${first}`,
      ].join("\n"),
    );
    expect(
      Send.accepted({ id: requestId, deliveries: [] }, "stripe", verified),
    ).toContain(`Received    ${requestId}  verified (stripe)\n`);
  });

  test("says one that failed under report was delivered anyway, and why", () => {
    const failed = new Verification({
      status: "failed",
      mode: "report",
      reason: "NoSecret",
      scheme: "github",
      check: {
        steps: [],
        verdict: { _tag: "Failed", reason: { _tag: "NoSecret" } },
      },
    });
    expect(
      Send.accepted({ id: requestId, deliveries: [first] }, "github", failed),
    ).toBe(
      [
        `Received    ${requestId}  failed (report mode)`,
        "Reason      No signing secret was configured for this check.",
        `Deliveries  ${first}`,
      ].join("\n"),
    );
  });
});
