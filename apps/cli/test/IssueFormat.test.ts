/**
 * How `dh issues` says an issue: a line in a list, and one in full, with
 * how it was acknowledged and resolved.
 */
import { describe, expect, test } from "bun:test";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Issue } from "@durablehooks/delivery/domain/Issue";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime } from "effect";
import * as IssueFormat from "../src/IssueFormat.ts";

const at = DateTime.makeUnsafe("2026-12-01T12:00:00Z");
const later = DateTime.makeUnsafe("2026-12-01T12:30:00Z");
const deliveryId = DeliveryId.make("dlv_01JDK3V8Q2Z5X7W9B4N6M0R101");

const issue = new Issue({
  id: IssueId.make("iss_01JDK3V8Q2Z5X7W9B4N6M0R101"),
  environmentId: EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC"),
  destination: "billing",
  kind: "503",
  state: "open",
  firstSeenAt: at,
  lastSeenAt: later,
  attemptsFailed: 12,
  deliveriesAffected: 4,
  last: {
    deliveryId,
    requestId: RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R101"),
    attemptId: AttemptId.make("att_01JDK3V8Q2Z5X7W9B4N6M0R101"),
    failure: { _tag: "Responded", status: 503 },
  },
  acknowledged: null,
  resolved: null,
});

describe("IssueFormat", () => {
  test("a kind in words: the status as it is, the others said", () => {
    expect(["503", "timeout", "unreachable"].map(IssueFormat.kindText)).toEqual(
      ["503", "timed out", "could not connect"],
    );
  });

  test("a line per issue", () => {
    expect(IssueFormat.summaryLine(issue)).toBe(
      "iss_01JDK3V8Q2Z5X7W9B4N6M0R101  open          billing  503  12 attempts, 4 deliveries  last 2026-12-01T12:30:00.000Z",
    );
  });

  test("in full, with who acknowledged it and what resolved it", () => {
    const resolved = issue.acknowledgedBy("usr_1", later).resolvedWith({
      _tag: "Delivered",
      at: later,
      deliveryId,
      requestId: issue.last.requestId,
      attemptId: issue.last.attemptId,
    });
    expect(IssueFormat.detail(resolved).split("\n").slice(1)).toEqual([
      "first seen  2026-12-01T12:00:00.000Z",
      "last seen   2026-12-01T12:30:00.000Z",
      `last        answered 503, ${deliveryId} (attempt att_01JDK3V8Q2Z5X7W9B4N6M0R101) for req_01JDK3V8Q2Z5X7W9B4N6M0R101`,
      "acknowledged  2026-12-01T12:30:00.000Z by usr_1",
      `resolved  2026-12-01T12:30:00.000Z by ${deliveryId}, which was delivered`,
    ]);
  });
});
