/**
 * Verdicts the dashboard's tests share: a Stripe check that passed, one
 * for each reason a check fails, one matched by the previous secret, and
 * requests that carry them, as the API answers them.
 */
import { RequestCheck } from "@durablehooks/api/CheckAgain";
import { TestEventReceived } from "@durablehooks/api/TestEvents";
import { RequestDetail, RequestVerification } from "@durablehooks/api/Verdicts";
import * as Check from "@durablehooks/signatures/domain/Check";
import {
  MalformedHeader,
  NoSecret,
  type FailureReason,
} from "@durablehooks/signatures/domain/FailureReason";
import { KeyLabel } from "@durablehooks/signatures/domain/KeyLabel";
import { DateTime } from "effect";
import { deliveryId, environmentId, requestId } from "./fixtures.ts";

export const arrived = DateTime.makeUnsafe("2026-11-27T11:59:19Z");
const arrivedSeconds = Math.floor(DateTime.toEpochMillis(arrived) / 1000);

export const current = new KeyLabel({ lastFour: "9f2c", standing: "current" });
export const previous = new KeyLabel({
  lastFour: "1a2b",
  standing: "previous",
});

const found = new Check.HeaderFound({
  header: "stripe-signature",
  passed: true,
});
const read = new Check.HeaderRead({
  header: "stripe-signature",
  reading: "signature",
  passed: true,
  count: 1,
});
const within = (differenceSeconds: number) =>
  Check.timestamp({
    header: "stripe-signature",
    signedSeconds: arrivedSeconds - differenceSeconds,
    at: arrived,
    toleranceSeconds: 300,
  });

/** A Stripe check matched by `key`. */
export const passed = (key: KeyLabel = current) =>
  Check.matched(
    [found, read, within(2).step],
    "signature",
    key === current ? [current] : [current, previous],
    key,
  );

/** A Stripe check that failed for each reason there is. */
export const failures: Readonly<Record<FailureReason["_tag"], Check.Check>> = {
  NoSecret: Check.noSecret,
  MissingHeader: Check.missing([], "stripe-signature"),
  MalformedHeader: Check.failed(
    [
      found,
      new Check.HeaderRead({
        header: "stripe-signature",
        reading: "timestamp",
        passed: false,
      }),
    ],
    new MalformedHeader({
      header: "stripe-signature",
      problem: "it has no t= field",
    }),
  ),
  TimestampOutside: (() => {
    const { step, outside } = within(600);
    return Check.failed([found, read, step], outside ?? new NoSecret());
  })(),
  NoMatch: Check.matched(
    [found, read, within(2).step],
    "signature",
    [current, previous],
    undefined,
  ),
};

/** A verdict on `check`, under `mode`. */
export const verdict = (
  check: Check.Check,
  mode: "enforce" | "report" = "enforce",
  scheme = "stripe",
) =>
  new RequestVerification({
    status: check.verified ? "verified" : "failed",
    mode,
    reason: check.verdict._tag === "Failed" ? check.verdict.reason._tag : null,
    scheme,
    check,
  });

/** A request from stripe with `verification`, and whether it is a test. */
export const checkedRequest = (
  verification: RequestVerification | null,
  test = false,
) =>
  new RequestDetail({
    id: requestId(1),
    environmentId,
    receivedAt: arrived,
    method: "POST",
    path: "/stripe",
    query: "",
    source: "stripe",
    headers: {
      "content-type": "application/json",
      "stripe-signature":
        "t=1795769959,v1=5257a869e7ecebeda32affa62cdca3fa51cad7e77a0e56ff536d0ce8e108d8bd",
    },
    body: new TextEncoder().encode('{"type":"invoice.paid"}'),
    verification,
    test,
  });

/** What checking request 1 again came to. */
export const checkedAgain = (
  outcome: RequestCheck["outcome"],
  verification: RequestVerification | null,
  deliveries = 0,
) =>
  new RequestCheck({
    requestId: requestId(1),
    source: "stripe",
    outcome,
    verification,
    deliveries: Array.from({ length: deliveries }, (_, index) =>
      deliveryId(index + 1),
    ),
  });

/** A test event received as request 7. */
export const testEvent = (
  verification: RequestVerification | null,
  fault: TestEventReceived["fault"] = null,
) =>
  new TestEventReceived({
    id: requestId(7),
    receivedAt: arrived,
    held: verification !== null && verification.held,
    verification,
    deliveries:
      verification === null || !verification.held ? [deliveryId(7)] : [],
    fault,
  });
