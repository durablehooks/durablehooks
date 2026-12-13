/**
 * Adds to an environment's usage meter. The repositories that store
 * requests and attempts call these inside the transaction that stores the
 * change, beside `StatsRows`, so a count and the thing it counts are
 * written together or not at all.
 *
 * Each is one statement: insert the hour's row, or add to it if it is
 * there, and move its `version` on by one. So a row's version goes up once
 * per event counted, and a report of it at a version is a total that later
 * counts can only replace.
 */
import {
  type Delivery,
  sentNothing,
} from "@durablehooks/delivery/domain/Delivery";
import type { Attempt } from "@durablehooks/delivery/domain/Attempt";
import type {
  ReceivedRequest,
  ReceivedRequestSummary,
} from "@durablehooks/delivery/domain/ReceivedRequest";
import * as Billable from "@durablehooks/usage/domain/Billable";
import * as Hour from "@durablehooks/usage/domain/Hour";
import { sql } from "drizzle-orm";
import type { DateTime } from "effect";
import { usageHours } from "./schema.ts";

/** The columns a count adds to: every meter's. */
type MeterColumn =
  | "verifiedReceipts"
  | "verifiedDispatches"
  | "verifiedRecoveries"
  | "requests"
  | "requestBytes"
  | "deliveries"
  | "billable"
  | "attempts"
  | "relayAttempts"
  | "delivered"
  | "failed"
  | "requestsRejected";

/** One upsert adding `counts` to the hour `at` falls in. */
const add = (
  at: DateTime.Utc,
  counts: Partial<Record<MeterColumn, number>>,
) => {
  const set: Record<string, unknown> = {
    version: sql`${usageHours.version} + 1`,
  };
  for (const [column, count] of Object.entries(counts) as Array<
    [MeterColumn, number]
  >) {
    set[column] = sql`${usageHours[column]} + ${count}`;
  }
  return {
    values: { hour: Hour.millisOf(at), version: 1, ...counts },
    onConflict: { target: usageHours.hour, set },
  };
};

/** `deliveries` added only when there are some, so a count reads as one. */
const created = (count: number) => (count > 0 ? { deliveries: count } : {});

// A source can collect before routing exists. A relay-only route, even
// in a shared environment, is evidence only of local development.
const hosted = (owed: readonly Delivery[]) =>
  owed.length === 0 || owed.some((d) => d.isDispatched);

/**
 * A request stored: one more, and its body's bytes, in the hour it came,
 * the deliveries it was given (`owed`), and what it counts on `billable`
 * (`Billable.ofWebhook`), in the same upsert, so a webhook writes one row
 * of usage however many destinations it goes to. One held by verification
 * is counted apart, as rejected, and not as a request, its bytes or
 * billable, so billing can leave it out (docs/signatures.md); it is given
 * no delivery. One that failed under `report` was delivered, and counts
 * as any other.
 *
 * A test event (`dh trigger`, **Send test event**) is sent by Durablehooks
 * itself, so none of its request's meters is counted, its deliveries
 * included: `undefined`, and nothing is written. What delivering it sends
 * is counted as any attempt.
 */
export const requestStored = (
  request: ReceivedRequest,
  owed: readonly Delivery[],
) =>
  request.test
    ? undefined
    : add(
        request.receivedAt,
        request.held
          ? { requestsRejected: 1 }
          : {
              ...(request.verification?.status === "verified" && hosted(owed)
                ? { verifiedReceipts: 1 }
                : {}),
              requests: 1,
              requestBytes: request.body.byteLength,
              ...created(owed.length),
              billable: Billable.ofWebhook(
                request.body.byteLength,
                owed.length,
              ),
            },
      );

/**
 * A held request released when it was checked again: delivered now, so
 * counted now, at `at`, as one request, its bytes, the deliveries it is
 * given (`owed`) and what those count on `billable`, as a request not held
 * is when it arrives. Its
 * `requests_rejected`, counted when it arrived, stays: it was held then. A
 * test event's is not counted.
 */
export const requestReleased = (
  request: ReceivedRequestSummary,
  at: DateTime.Utc,
  owed: readonly Delivery[],
  verified: boolean,
) =>
  request.test
    ? undefined
    : add(at, {
        ...(verified && hosted(owed) ? { verifiedReceipts: 1 } : {}),
        requests: 1,
        requestBytes: request.bodySize,
        ...created(owed.length),
        billable: Billable.ofWebhook(request.bodySize, owed.length),
      });

/**
 * Deliveries a replay created, for requests that had none to a
 * destination routing has connected since, counted in the hour they were
 * created (`at`), with what they count on `billable` (each its request's
 * chunks, `Billable.ofCreated`, summed by the caller). Both leave out a
 * test event's. A replay that only reopens deliveries creates none, and
 * writes nothing here: `undefined`.
 */
export const deliveriesCreated = (
  at: DateTime.Utc,
  count: number,
  billable: number,
) => (count > 0 ? add(at, { deliveries: count, billable }) : undefined);

/**
 * An attempt recorded, counted in the hour it was recorded in, the moment
 * the chart's counts use: delivered or failed if it settled the delivery,
 * and the attempt itself, a machine's or the dispatcher's by who sends the
 * delivery. The sweep giving up a machine's delivery nobody took is
 * recorded as an attempt too, and counts as failed and as no attempt:
 * nothing was sent.
 */
export const attemptRecorded = (
  delivery: Delivery,
  attempt: Attempt,
  at: DateTime.Utc,
  verifiedDispatch: boolean,
) =>
  add(at, {
    ...(verifiedDispatch
      ? {
          verifiedDispatches: 1,
          ...(delivery.retries > 0 ? { verifiedRecoveries: 1 } : {}),
        }
      : {}),
    ...(delivery.status === "delivered" ? { delivered: 1 } : {}),
    ...(delivery.status === "failed" ? { failed: 1 } : {}),
    ...(sentNothing(delivery, attempt)
      ? {}
      : delivery.isDispatched
        ? { attempts: 1 }
        : { relayAttempts: 1 }),
  });
