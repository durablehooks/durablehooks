import { describe, expect, test } from "bun:test";
import { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { DateTime } from "effect";
import * as RequestFormat from "../src/RequestFormat.ts";

const request = (
  body: Uint8Array,
  query = "",
  verification: Verification | null = null,
) =>
  new ReceivedRequest({
    verification,
    id: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    receivedAt: DateTime.makeUnsafe("2026-11-26T12:00:00Z"),
    method: "POST",
    path: "/stripe",
    query,
    source: "stripe",
    headers: { "x-b": "2", "content-type": "application/json", "x-a": "1" },
    body,
  });

const text = (value: string) => new TextEncoder().encode(value);

describe("RequestFormat", () => {
  test("a summary line has the identifier, time, method, path, size and type", () => {
    expect(RequestFormat.summaryLine(request(text("{}"), "a=1").summary)).toBe(
      "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  2026-11-26T12:00:00.000Z  POST     /stripe?a=1  2B  application/json",
    );
  });

  test("an arrival line has the time, an arrow in, then the summary", () => {
    expect(RequestFormat.arrivalLine(request(text("{}"), "a=1").summary)).toBe(
      "2026-11-26T12:00:00.000Z  -->  req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  POST     /stripe?a=1  2B  application/json",
    );
  });

  test("the detail lists headers in name order, then the body", () => {
    expect(
      RequestFormat.detail(request(text('{"ok":true}'))).split("\n"),
    ).toEqual([
      "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  2026-11-26T12:00:00.000Z  POST     /stripe  11B  application/json",
      "",
      "content-type: application/json",
      "x-a: 1",
      "x-b: 2",
      "",
      '{"ok":true}',
    ]);
  });

  test("a body that is not text is described, not printed", () => {
    expect(RequestFormat.bodyText(new Uint8Array([0, 255, 254]))).toBe(
      "(3 bytes, not text; use --json for base64)",
    );
    expect(RequestFormat.bodyText(new Uint8Array())).toBe("(empty)");
  });

  test("a request checked says its verdict after its line, and its check in full", () => {
    const held = new Verification({
      status: "failed",
      mode: "enforce",
      reason: "NoSecret",
      scheme: "stripe",
      check: {
        steps: [],
        verdict: { _tag: "Failed", reason: { _tag: "NoSecret" } },
      },
    });
    const summary = request(text("{}"), "", held).summary;
    expect(RequestFormat.summaryLine(summary)).toBe(
      "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  2026-11-26T12:00:00.000Z  POST     /stripe  2B  application/json  held",
    );
    expect(RequestFormat.arrivalLine(summary)).toBe(
      "2026-11-26T12:00:00.000Z  -->  req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  POST     /stripe  2B  application/json  held: The source verifies and has no secret.",
    );
    expect(
      RequestFormat.detail(request(text("{}"), "", held))
        .split("\n")
        .slice(0, 6),
    ).toEqual([
      "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  2026-11-26T12:00:00.000Z  POST     /stripe  2B  application/json  held",
      "",
      "Verification: held, not delivered, because it failed.",
      "",
      "",
      "  Not verified as stripe. The source verifies and has no secret.",
    ]);
  });
});
