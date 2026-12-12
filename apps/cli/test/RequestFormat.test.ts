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

  test("a request that says its event type has it after its type, and a list's fields after that, shown as the dashboard shows them", () => {
    const summary = new ReceivedRequest({
      ...request(text("{}")),
      eventType: "invoice.paid",
    }).summary;
    expect(RequestFormat.summaryLine(summary)).toBe(
      "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  2026-11-26T12:00:00.000Z  POST     /stripe  2B  application/json  invoice.paid",
    );
    expect(RequestFormat.arrivalLine(summary)).toBe(
      "2026-11-26T12:00:00.000Z  -->  req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  POST     /stripe  2B  application/json  invoice.paid",
    );
    expect(
      RequestFormat.listLine(
        Object.assign(summary, {
          fields: {
            "data.object.amount": "1200",
            "data.object.customer": '"cus_Qe81"',
            "data.object.discount": "null",
            currency: null,
          },
        }),
      ),
    ).toBe(
      "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  2026-11-26T12:00:00.000Z  POST     /stripe  2B  application/json  invoice.paid  data.object.amount=1200  data.object.customer=cus_Qe81  data.object.discount=null  currency=-",
    );
  });

  test("a field's control characters never reach the terminal", () => {
    // A sender chooses a body's strings, and a terminal obeys an escape
    // sequence or a newline in one.
    const line = RequestFormat.listLine(
      Object.assign(new ReceivedRequest(request(text("{}"))).summary, {
        fields: { note: JSON.stringify("a\u001b[2Jb\nreq_forged\u009bc") },
      }),
    );
    expect(line.endsWith("  note=a\uFFFD[2Jb\uFFFDreq_forged\uFFFDc")).toBe(
      true,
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
      "2026-11-26T12:00:00.000Z  -->  req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  POST     /stripe  2B  application/json  held: No signing secret was configured for this check.",
    );
    expect(
      RequestFormat.detail(request(text("{}"), "", held))
        .split("\n")
        .slice(0, 6),
    ).toEqual([
      "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  2026-11-26T12:00:00.000Z  POST     /stripe  2B  application/json  held",
      "",
      "Verification  held",
      "",
      "",
      "  Not verified as stripe: No signing secret was configured for this check.",
    ]);
  });
});

describe("RequestFormat, after verdicts could be checked again", () => {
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
  const at = DateTime.makeUnsafe("2026-11-26T13:00:00Z");
  const requestId = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

  test("a test event is marked as one after its type", () => {
    const summary = new ReceivedRequest({
      ...request(text("{}")),
      test: true,
    }).summary;
    expect(RequestFormat.summaryLine(summary)).toBe(
      "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  2026-11-26T12:00:00.000Z  POST     /stripe  2B  application/json  test",
    );
  });

  test("a held request in full says how to check it again", () => {
    expect(RequestFormat.detail(request(text("{}"), "", held))).toContain(
      "Fix the secret, then check again: dh requests verify req_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
    );
    expect(RequestFormat.detail(request(text("{}")))).not.toContain(
      "dh requests verify",
    );
  });

  test("a request checked again: verified, released, or still held and why", () => {
    const line = (
      outcome: "verified" | "released" | "held",
      verification: Verification | null,
      deliveries: number,
    ) =>
      RequestFormat.checkedAgainLine({
        requestId,
        occurredAt: at,
        outcome,
        verification,
        deliveries,
      });
    const verified = new Verification({
      status: "verified",
      mode: "enforce",
      reason: null,
      scheme: "stripe",
      check: {},
    });
    expect(line("verified", verified, 1)).toBe(
      "2026-11-26T13:00:00.000Z  -->  req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  checked again: verified (stripe), 1 delivery",
    );
    expect(line("released", null, 2)).toBe(
      "2026-11-26T13:00:00.000Z  -->  req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  checked again: released (source no longer verifies), 2 deliveries",
    );
    expect(line("held", held, 0)).toBe(
      "2026-11-26T13:00:00.000Z  -->  req_01JDK3V8Q2Z5X7W9B4N6M0R1TC  checked again: still held: No signing secret was configured for this check.",
    );
  });

  test("a search's page says how far it searched, and how to go on", () => {
    const id = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
    const line = (item: string) => item;
    expect(
      RequestFormat.searchLines(
        { items: ["a", "b"], next: null, searched: { rows: 12, until: null } },
        line,
        false,
      ),
    ).toBe("a\nb");
    expect(
      RequestFormat.searchLines(
        { items: ["a"], next: id, searched: { rows: 2000, until: id } },
        line,
        false,
      ),
    ).toBe(`a\n\nSearched the newest 2000 requests. More: --before ${id}`);
    expect(
      RequestFormat.searchLines(
        { items: [], next: id, searched: { rows: 2000, until: id } },
        line,
        true,
      ),
    ).toBe(`No matches in 2000 more requests. More: --before ${id}`);
    expect(
      RequestFormat.searchLines(
        { items: [], next: null, searched: { rows: 3, until: null } },
        line,
        false,
      ),
    ).toBe("No requests match.");
  });
});
