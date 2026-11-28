import { describe, expect, test } from "bun:test";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Option, Result } from "effect";
import { summaryLine } from "../src/DeliveryFormat.ts";
import * as Replay from "../src/Replay.ts";

const deliveryId = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const none = {
  id: Option.none<DeliveryId>(),
  failed: false,
  destination: Option.none<string>(),
  since: Option.none<string>(),
};

const usage = (result: Result.Result<unknown, Replay.ReplayUsage>) =>
  Result.isFailure(result) ? result.failure.message : null;

describe("dh deliveries replay", () => {
  test("a delivery named is replayed on its own", () => {
    expect(Replay.choose({ ...none, id: Option.some(deliveryId) })).toEqual(
      Result.succeed({ _tag: "One", id: deliveryId }),
    );
  });

  test("--failed replays the failed ones, narrowed as asked", () => {
    expect(
      Replay.choose({
        ...none,
        failed: true,
        destination: Option.some("billing"),
        since: Option.some("24h"),
      }),
    ).toEqual(
      Result.succeed({
        _tag: "Failed",
        destination: Option.some("billing"),
        since: Option.some("24h"),
      }),
    );
  });

  test("neither is refused, saying what to give", () => {
    expect(usage(Replay.choose(none))).toContain(
      "dh deliveries replay --failed",
    );
    // Narrowing alone is not a form.
    expect(
      usage(Replay.choose({ ...none, destination: Option.some("billing") })),
    ).toContain("Say what to replay");
  });

  test("both are refused, and so is narrowing a single delivery", () => {
    const one = { ...none, id: Option.some(deliveryId) };
    expect(usage(Replay.choose({ ...one, failed: true }))).toContain(
      "not both",
    );
    expect(
      usage(Replay.choose({ ...one, since: Option.some("1h") })),
    ).toContain("narrow --failed");
  });

  test("says how many were replayed", () => {
    expect(Replay.replayedCount(0)).toBe("No failed deliveries to replay.");
    expect(Replay.replayedCount(1)).toBe("Replayed 1 failed delivery.");
    expect(Replay.replayedCount(130)).toBe("Replayed 130 failed deliveries.");
  });
});

describe("dh requests replay", () => {
  const at = DateTime.makeUnsafe("2026-11-26T12:00:00Z");
  const delivery = new Delivery({
    id: deliveryId,
    environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
    source: "stripe",
    destination: "app",
    url: "http://localhost:3000/hooks",
    timeoutSeconds: 30,
    status: "pending",
    createdAt: at,
    completedAt: null,
    readyAt: at,
    attemptCount: 0,
    retries: 0,
    lastOutcome: null,
    lastDurationMillis: null,
    responseStatus: null,
    dueAt: DateTime.addDuration(at, "30 seconds"),
    claimedUntil: null,
  });

  test("shows each delivery it was replayed to", () => {
    expect(Replay.requestReplayed([delivery], Option.none())).toBe(
      summaryLine(delivery),
    );
  });

  test("with none, says routing sends the source nowhere, or not there", () => {
    expect(Replay.requestReplayed([], Option.none())).toContain(
      "routing sends this request's source nowhere",
    );
    expect(Replay.requestReplayed([], Option.some("billing"))).toBe(
      "Nothing replayed: routing does not send this request's source to billing.",
    );
  });
});
