/**
 * Checking again and test events, as the API answers them: the delivery
 * context's answers with each check typed, an answer read from a server
 * as it encodes it, and a test event's answer, which carries the verdict
 * and never a header it was signed with.
 */
import { describe, expect, test } from "bun:test";
import { Received } from "@durablehooks/delivery/application/Requests";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { ReceivedRequestSummary } from "@durablehooks/delivery/domain/ReceivedRequest";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Verification } from "@durablehooks/delivery/domain/Verification";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Check, failed } from "@durablehooks/signatures/domain/Check";
import { NoSecret } from "@durablehooks/signatures/domain/FailureReason";
import { DateTime, Effect, Schema } from "effect";
import { checkOf, checksOf, RequestChecks } from "../src/CheckAgain.ts";
import { receivedOf, TestEventReceived } from "../src/TestEvents.ts";

const requestId = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const deliveryId = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const noSecret = new Verification({
  status: "failed",
  mode: "enforce",
  reason: "NoSecret",
  scheme: "stripe",
  check: Schema.encodeSync(Schema.toCodecJson(Check))(
    failed([], new NoSecret()),
  ),
});

describe("checkOf", () => {
  test("types the check of what one check again did", () => {
    const check = Effect.runSync(
      checkOf({
        requestId,
        source: "stripe",
        outcome: "held",
        verification: noSecret,
        deliveries: [],
      }),
    );
    expect(check.verification?.check).toBeInstanceOf(Check);
    expect(check.verification?.check.verdict).toMatchObject({
      _tag: "Failed",
      reason: { _tag: "NoSecret" },
    });
  });

  test("a batch reads back from its JSON", () => {
    const batch = Effect.runSync(
      checksOf({
        checked: [
          {
            requestId,
            source: null,
            outcome: "released",
            verification: null,
            deliveries: [deliveryId],
          },
        ],
        next: requestId,
      }),
    );
    const codec = Schema.toCodecJson(RequestChecks);
    expect(
      Schema.decodeUnknownSync(codec)(Schema.encodeSync(codec)(batch)),
    ).toEqual(batch);
  });
});

describe("receivedOf", () => {
  test("says the request, whether held, its verdict and deliveries, and the fault", () => {
    const received = new Received({
      request: new ReceivedRequestSummary({
        id: requestId,
        environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
        receivedAt: DateTime.makeUnsafe("2026-12-01T12:00:00Z"),
        method: "POST",
        path: "/stripe",
        query: "",
        source: "stripe",
        contentType: "application/json",
        bodySize: 2,
        verification: noSecret,
        test: true,
      }),
      deliveries: [],
    });
    const answer = Effect.runSync(receivedOf(received, "unsigned"));
    expect(answer).toBeInstanceOf(TestEventReceived);
    expect(answer).toMatchObject({
      id: requestId,
      held: true,
      fault: "unsigned",
      deliveries: [],
      verification: { reason: "NoSecret" },
    });
    const json = Schema.encodeSync(Schema.toCodecJson(TestEventReceived))(
      answer,
    ) as Record<string, unknown>;
    expect(Object.keys(json).sort()).toEqual([
      "deliveries",
      "fault",
      "held",
      "id",
      "receivedAt",
      "verification",
    ]);
  });
});
