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
  test("names the request and each delivery, and how to follow them", () => {
    expect(
      Send.accepted({ id: requestId, deliveries: [first, second] }, "stripe"),
    ).toBe(
      [
        `Received as ${requestId}, with 2 deliveries:`,
        `  ${first}`,
        `  ${second}`,
        "",
        "`dh tail` shows each outcome as it happens; `dh deliveries get <id>` shows one in full.",
      ].join("\n"),
    );
    expect(
      Send.accepted({ id: requestId, deliveries: [first] }, "stripe"),
    ).toContain("with 1 delivery:");
  });

  test("says when the source is connected to nothing", () => {
    expect(Send.accepted({ id: requestId, deliveries: [] }, "github")).toBe(
      [
        `Received as ${requestId}.`,
        "No connection sends github anywhere: it is stored and sent nowhere. `dh routing` shows the routing.",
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
    ).toContain(
      `Received as ${requestId}, verified (stripe), with 1 delivery:`,
    );
    expect(
      Send.accepted({ id: requestId, deliveries: [] }, "stripe", verified),
    ).toContain(`Received as ${requestId}, verified (stripe).`);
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
        `Received as ${requestId}, with 1 delivery:`,
        `  ${first}`,
        "It failed verification as github, and was delivered anyway: the source reports, and does not enforce.",
        "  x  The source verifies and has no secret.",
        "",
        "`dh tail` shows each outcome as it happens; `dh deliveries get <id>` shows one in full.",
      ].join("\n"),
    );
  });
});
