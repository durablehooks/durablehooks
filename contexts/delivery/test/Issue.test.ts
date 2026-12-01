/**
 * Issues as their rules say: what kind a failure is, what an attempt does
 * to its destination's live issues (opens, counts in, resolves), that a
 * resolved issue is never opened again, that a paused environment opens
 * none, and what a person may do to one.
 */
import { describe, expect, test } from "bun:test";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DateTime, Schema } from "effect";
import {
  Attempt,
  type AttemptOutcome,
  Responded,
  TimedOut,
  Unreachable,
} from "../src/domain/Attempt.ts";
import { AttemptId } from "../src/domain/AttemptId.ts";
import { DeliveryId } from "../src/domain/DeliveryId.ts";
import { Issue, IssueKind, kindOf } from "../src/domain/Issue.ts";
import { IssueId } from "../src/domain/IssueId.ts";
import { afterAttempt, type LiveIssue } from "../src/domain/IssueStep.ts";
import { RequestId } from "../src/domain/RequestId.ts";

const answered = (status: number) =>
  new Responded({ status, contentType: null, bodyExcerpt: new Uint8Array() });

const environmentId = EnvironmentId.make("env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
const at = DateTime.makeUnsafe("2026-12-01T12:00:00Z");
const later = DateTime.makeUnsafe("2026-12-01T12:05:00Z");
const issueId = (n: number) =>
  IssueId.make(`iss_01JDK3V8Q2Z5X7W9B4N6M0R1T${n}`);
const deliveryId = (n: number) =>
  DeliveryId.make(`dlv_01JDK3V8Q2Z5X7W9B4N6M0R1T${n}`);
const requestId = RequestId.make("req_01JDK3V8Q2Z5X7W9B4N6M0R1TC");

const delivery = (n = 1) => ({
  id: deliveryId(n),
  requestId,
  environmentId,
  destination: "billing",
});

const attempt = (outcome: AttemptOutcome, n = 1) =>
  new Attempt({
    id: AttemptId.make(`att_01JDK3V8Q2Z5X7W9B4N6M0R1T${n}`),
    deliveryId: deliveryId(n),
    number: 1,
    url: "https://billing.example.com/hooks",
    startedAt: at,
    durationMillis: 12,
    outcome,
  });

/** What an attempt does, the destination having `live` issues. */
const step = (
  outcome: AttemptOutcome,
  live: ReadonlyArray<LiveIssue> = [],
  options: { readonly paused?: boolean; readonly delivery?: number } = {},
) =>
  afterAttempt({
    live,
    delivery: delivery(options.delivery),
    attempt: attempt(outcome, options.delivery),
    at,
    newId: issueId(9),
    paused: options.paused ?? false,
  });

/** The issue a first 503 opens. */
const opened = (): Issue => {
  const [issue] = step(answered(503)).saved;
  if (issue === undefined) throw new Error("no issue opened");
  return issue;
};

describe("kindOf", () => {
  test("a response's own status, a timeout, or unreachable; a 2xx is none", () => {
    expect(
      [
        answered(200),
        answered(204),
        answered(301),
        answered(404),
        answered(503),
        new TimedOut({ afterMillis: 30_000 }),
        new Unreachable({ reason: "Not sent: not a public address." }),
      ].map(kindOf),
    ).toEqual([null, null, "301", "404", "503", "timeout", "unreachable"]);
  });

  test("a kind is a status or one of two words, and nothing else", () => {
    const is = Schema.is(IssueKind);
    expect(["503", "100", "599", "timeout", "unreachable"].every(is)).toBe(
      true,
    );
    expect(["600", "50", "5033", "Timeout", "", "error"].some(is)).toBe(false);
  });
});

describe("afterAttempt", () => {
  test("a failure with no live issue of its kind opens one, counting itself", () => {
    const result = step(answered(503));
    const [issue] = result.saved;

    expect(issue).toMatchObject({
      id: issueId(9),
      environmentId,
      destination: "billing",
      kind: "503",
      state: "open",
      attemptsFailed: 1,
      deliveriesAffected: 1,
      acknowledged: null,
      resolved: null,
      last: {
        deliveryId: deliveryId(1),
        requestId,
        failure: { _tag: "Responded", status: 503 },
      },
    });
    expect(DateTime.formatIso(issue!.firstSeenAt)).toBe(DateTime.formatIso(at));
    expect(result.counts).toBe(issueId(9));
    expect(result.events.map((event) => event._tag)).toEqual(["IssueOpened"]);
    expect(result.events[0]).toMatchObject({
      issueId: issueId(9),
      destination: "billing",
      kind: "503",
      deliveryId: deliveryId(1),
    });
  });

  test("another failure of its kind counts in it: an attempt, and a delivery once", () => {
    const issue = opened();
    const again = step(answered(503), [{ issue, hasDelivery: true }]);
    const other = step(answered(503), [{ issue, hasDelivery: false }], {
      delivery: 2,
    });

    expect(again.saved[0]).toMatchObject({
      id: issue.id,
      attemptsFailed: 2,
      deliveriesAffected: 1,
    });
    expect(again.counts).toBeNull();
    expect(again.events).toEqual([]);
    expect(other.saved[0]).toMatchObject({
      attemptsFailed: 2,
      deliveriesAffected: 2,
      last: { deliveryId: deliveryId(2) },
    });
    expect(other.counts).toBe(issue.id);
  });

  test("a failure of another kind opens another issue beside it", () => {
    const issue = opened();
    const result = step(new TimedOut({ afterMillis: 30_000 }), [
      { issue, hasDelivery: true },
    ]);

    expect(result.saved.map((each) => [each.id, each.kind])).toEqual([
      [issueId(9), "timeout"],
    ]);
    expect(result.saved[0]?.last.failure).toEqual({
      _tag: "TimedOut",
      afterMillis: 30_000,
    });
    expect(result.events.map((event) => event._tag)).toEqual(["IssueOpened"]);
  });

  test("a success resolves every live issue of its destination, naming itself", () => {
    const first = opened();
    const second = new Issue({
      ...first,
      id: issueId(8),
      kind: "timeout",
    }).acknowledgedBy("usr_1", at);
    const result = step(answered(200), [
      { issue: first, hasDelivery: false },
      { issue: second, hasDelivery: true },
    ]);

    expect(result.saved.map((issue) => issue.state)).toEqual([
      "resolved",
      "resolved",
    ]);
    expect(result.saved[1]?.acknowledged?.by).toBe("usr_1");
    expect(result.saved[0]?.resolved).toMatchObject({
      _tag: "Delivered",
      deliveryId: deliveryId(1),
      requestId,
    });
    expect(result.resolved).toEqual([first.id, issueId(8)]);
    expect(result.counts).toBeNull();
    expect(result.events.map((event) => event._tag)).toEqual([
      "IssueResolved",
      "IssueResolved",
    ]);
    expect(result.events[0]).toMatchObject({
      by: null,
      deliveryId: deliveryId(1),
      attemptsFailed: 1,
    });
  });

  test("a success with nothing live stores nothing", () => {
    expect(step(answered(204))).toEqual({
      saved: [],
      counts: null,
      resolved: [],
      events: [],
    });
  });

  test("a resolved issue is never opened again: the next failure opens a new one", () => {
    // A resolved issue is not live, so it is not among those given.
    const result = step(answered(503), []);
    expect(result.saved[0]?.id).toBe(issueId(9));
    expect(result.saved[0]?.attemptsFailed).toBe(1);
  });

  test("paused, a failure opens nothing, but still counts in an issue open already", () => {
    const issue = opened();
    expect(step(answered(503), [], { paused: true })).toEqual({
      saved: [],
      counts: null,
      resolved: [],
      events: [],
    });
    expect(
      step(answered(503), [{ issue, hasDelivery: true }], { paused: true })
        .saved[0]?.attemptsFailed,
    ).toBe(2);
    expect(
      step(answered(200), [{ issue, hasDelivery: true }], { paused: true })
        .saved[0]?.state,
    ).toBe("resolved");
  });
});

describe("a person's changes", () => {
  test("an open issue is acknowledged once, and stays grouped", () => {
    const issue = opened().acknowledgedBy("usr_1", later);
    expect(issue.state).toBe("acknowledged");
    expect(issue.isLive).toBe(true);
    expect(issue.acknowledged?.by).toBe("usr_1");
    expect(issue.acknowledgedBy("usr_2", later)).toBe(issue);
  });

  test("resolved by hand, it is resolved for good, and nothing more changes it", () => {
    const issue = opened().resolvedWith({
      _tag: "ByHand",
      at: later,
      by: "key_1",
    });
    expect(issue.state).toBe("resolved");
    expect(issue.isLive).toBe(false);
    expect(issue.acknowledgedBy("usr_1", later)).toBe(issue);
    expect(issue.resolvedWith({ _tag: "ByHand", at: later, by: "x" })).toBe(
      issue,
    );
  });
});
