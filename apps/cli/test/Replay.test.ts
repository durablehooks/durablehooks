import { describe, expect, test } from "bun:test";
import { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import {
  ReplayPlan,
  ReplayTarget,
} from "@durablehooks/delivery/application/ReplayConditions";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Option, Result } from "effect";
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
      "--failed for every failed one",
    );
    // Narrowing alone is not a form.
    expect(
      usage(Replay.choose({ ...none, destination: Option.some("billing") })),
    ).toContain("Which delivery?");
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
    expect(Replay.replayedCount(1)).toBe("Replayed 1 failed delivery");
    expect(Replay.replayedCount(130)).toBe("Replayed 130 failed deliveries");
  });

  test("says how many it left failed because their source now verifies", () => {
    expect(Replay.replayedCount(0, 2)).toBe(
      "Replayed 0 failed deliveries. Left 2 failed: their source now enforces verification and they were never verified.",
    );
    expect(Replay.replayedCount(1, 1)).toMatch(
      /^Replayed 1 failed delivery\. Left 1 failed:/,
    );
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

  const check = "dh requests deliveries req_01JDK3V8Q2Z5X7W9B4N6M0R1TC -e env";

  test("shows each delivery it was replayed to, and how to read the results", () => {
    expect(Replay.requestReplayed([delivery], Option.none(), check)).toBe(
      [
        "Replay accepted.",
        `${deliveryId} to app: pending, attempt 1 next`,
        `Check the results: ${check}`,
      ].join("\n"),
    );
  });

  test("with none, says routing sends the source nowhere, or not there", () => {
    expect(Replay.requestReplayed([], Option.none(), check)).toContain(
      "the request's source is not routed.",
    );
    expect(Replay.requestReplayed([], Option.some("billing"), check)).toBe(
      "Nothing replayed: the request's source is not routed to billing.",
    );
  });
});

describe("a replay accepted", () => {
  const at = DateTime.makeUnsafe("2026-11-26T12:00:00Z");
  /** Reopened after one attempt that got a 500: what the API answers. */
  const reopened = (
    fields: Partial<ConstructorParameters<typeof Delivery>[0]> = {},
  ) =>
    new Delivery({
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
      attemptCount: 1,
      retries: 0,
      lastOutcome: "Responded",
      lastDurationMillis: 12,
      responseStatus: 500,
      dueAt: at,
      claimedUntil: null,
      ...fields,
    });
  const check = `dh deliveries get ${deliveryId} -e env_x`;

  test("says the last status is from before the replay, and how to read the new one", () => {
    expect(Replay.accepted(reopened(), check)).toBe(
      [
        `Replay accepted. ${deliveryId} to app: pending, attempt 2 next; before the replay, attempt 1 got 500`,
        `Check the result: ${check}`,
      ].join("\n"),
    );
  });

  test("an attempt that got no answer is said as such", () => {
    expect(
      Replay.acceptedLine(
        reopened({
          attemptCount: 3,
          lastOutcome: "TimedOut",
          responseStatus: null,
        }),
      ),
    ).toBe(
      `${deliveryId} to app: pending, attempt 4 next; before the replay, attempt 3 timed out`,
    );
    expect(
      Replay.acceptedLine(
        reopened({ lastOutcome: "Unreachable", responseStatus: null }),
      ),
    ).toContain("attempt 1 could not reach it");
  });

  test("one sent by dh listen says it waits for it", () => {
    expect(Replay.acceptedLine(reopened({ via: "listen" }))).toBe(
      `${deliveryId} to app: pending, attempt 2 next, waiting for dh listen; before the replay, attempt 1 got 500`,
    );
  });

  test("one found settled says how, as its own result", () => {
    expect(
      Replay.acceptedLine(
        reopened({
          status: "delivered",
          responseStatus: 200,
          attemptCount: 2,
          completedAt: at,
          dueAt: null,
        }),
      ),
    ).toBe(`${deliveryId} to app: delivered (200)`);
  });
});

describe("dh requests replay --dry-run", () => {
  const target = (
    destination: string,
    delivery: ReplayTarget["delivery"],
    via: ReplayTarget["via"] = "dispatch",
  ) =>
    new ReplayTarget({
      destination,
      via,
      origin: via === "dispatch" ? `https://${destination}.example.com` : "",
      delivery,
    });
  const plan = (
    targets: ReadonlyArray<ReplayTarget>,
    refusal: ReplayPlan["refusal"] = null,
  ) => new ReplayPlan({ routingVersion: 3, refusal, targets });

  test("names each destination, how it is reached, and what it does there, and sends nothing", () => {
    expect(
      Replay.requestPlanned(
        plan([
          target("analytics", {
            id: deliveryId,
            status: "delivered",
            attemptCount: 1,
            nextAttemptAt: null,
          }),
          target("app", null, "listen"),
        ]),
        Option.none(),
      ),
    ).toBe(
      [
        "Would replay to 2 destinations now:",
        "  analytics  https://analytics.example.com  delivered before: its handler runs again",
        "  app        via dh listen                  first delivery",
        "Nothing was sent.",
      ].join("\n"),
    );
  });

  test("says why it would not replay, or that it would go nowhere", () => {
    expect(
      Replay.requestPlanned(
        plan([target("app", null)], "unverified"),
        Option.none(),
      ),
    ).toMatch(/now enforces signature verification/);
    expect(Replay.requestPlanned(plan([], "held"), Option.none())).toMatch(
      /held/,
    );
    expect(Replay.requestPlanned(plan([]), Option.some("app"))).toBe(
      "Would replay nowhere: the request's source is not routed to app.",
    );
  });
});
