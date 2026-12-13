/** How deliveries and routing are shown in a terminal. */
import type { DeliveryDetail } from "@durablehooks/delivery/application/DeliveryDetail";
import type { AttemptOutcome } from "@durablehooks/delivery/domain/Attempt";
import {
  type Delivery,
  type DeliveryStatus,
  maxWaitForMachine,
} from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { DateTime } from "effect";
import { excerptText } from "./AttemptFormat.ts";

/**
 * Whether a delivery is waiting for a retry: pending, with a failed attempt
 * behind it that the schedule answered with a wait. A replay starts the
 * schedule again, so one replayed and not yet attempted is merely pending.
 */
export const isRetrying = (
  delivery: Pick<Delivery, "status" | "retries">,
): boolean => delivery.status === "pending" && delivery.retries > 0;

const attemptsText = (count: number): string =>
  `${count} ${count === 1 ? "attempt" : "attempts"}`;

/**
 * What a delivery's status leaves out: when the next attempt is, for one
 * waiting for a retry, and how many attempts it had, for one that failed.
 */
const statusNote = (delivery: Delivery): string | null => {
  if (isRetrying(delivery)) {
    return `retrying, next at ${DateTime.formatIso(delivery.readyAt)}`;
  }
  if (delivery.status === "failed") {
    return `after ${attemptsText(delivery.attemptCount)}`;
  }
  return null;
};

/**
 * One line per delivery: identifier, time, status, response, where to,
 * and what the status leaves out.
 */
export const summaryLine = (delivery: Delivery): string =>
  [
    delivery.id,
    DateTime.formatIso(delivery.createdAt),
    delivery.status.padEnd(9),
    String(delivery.responseStatus ?? "-").padEnd(3),
    `${delivery.destination} (${delivery.url})`,
    statusNote(delivery),
  ]
    .filter((part) => part !== null)
    .join("  ");

/**
 * A delivery as one attempt left it, as `dh tail` says it from the
 * attempt's row (`TailRules.AttemptedDelivery`): `attemptCount` is the
 * attempt's number, `url` where it went, `at` when it was recorded.
 */
export interface Attempted {
  readonly id: DeliveryId;
  readonly requestId: string;
  readonly destination: string;
  readonly url: string;
  readonly status: DeliveryStatus;
  readonly responseStatus: number | null;
  readonly attemptCount: number;
  readonly nextAttemptAt: DateTime.Utc | null;
  readonly at: DateTime.Utc;
}

/**
 * An attempt that failed and will be tried again, as `dh tail` shows it:
 * when it was made, `<--`, `retrying` and the outcome, where it went, the
 * request it carried, and when the next attempt is.
 */
export const retryLine = (delivery: Attempted): string =>
  [
    DateTime.formatIso(delivery.at),
    "<--",
    delivery.id,
    "retrying ",
    String(delivery.responseStatus ?? "-").padEnd(3),
    `${delivery.destination} (${delivery.url})`,
    `for ${delivery.requestId}`,
    `attempt ${delivery.attemptCount} failed${delivery.nextAttemptAt === null ? "" : `, next at ${DateTime.formatIso(delivery.nextAttemptAt)}`}`,
  ].join("  ");

/**
 * A delivery as `dh tail` shows it settling: when, `<--`, its outcome, where
 * the attempt that settled it went, and the request it carried.
 */
export const outcomeLine = (delivery: Attempted): string =>
  [
    DateTime.formatIso(delivery.at),
    "<--",
    delivery.id,
    delivery.status.padEnd(9),
    String(delivery.responseStatus ?? "-").padEnd(3),
    `${delivery.destination} (${delivery.url})`,
    `for ${delivery.requestId}`,
  ].join("  ");

/**
 * A delivery cancelled by hand, as `dh tail` shows it: when, `<--`, the
 * delivery, `cancelled`, the request it carried, and who asked when that
 * was kept. The event names no destination.
 */
export const cancelledLine = (cancelled: {
  readonly deliveryId: DeliveryId;
  readonly requestId: string;
  readonly occurredAt: DateTime.Utc;
  readonly by?: string | undefined;
}): string =>
  [
    DateTime.formatIso(cancelled.occurredAt),
    "<--",
    cancelled.deliveryId,
    "cancelled",
    `for ${cancelled.requestId}`,
    ...(cancelled.by === undefined ? [] : [`by ${cancelled.by}`]),
  ].join("  ");

const outcomeText = (outcome: AttemptOutcome): string => {
  switch (outcome._tag) {
    case "Responded":
      return `${outcome.status}  ${outcome.contentType ?? "-"}`;
    case "Unreachable":
      return `unreachable: ${outcome.reason}`;
    case "TimedOut":
      return `timed out after ${outcome.afterMillis}ms`;
  }
};

/**
 * What `dh listen` prints once a delivery it sent is settled: identifier,
 * status, how long it took, where it went, and what came of it; then, for
 * a webhook from a source that verifies, whether it was verified
 * (`verified`, `failed verification`).
 */
export const sentLine = (sent: {
  readonly deliveryId: DeliveryId;
  readonly status: DeliveryStatus;
  readonly durationMillis: number;
  readonly url: string;
  readonly outcome: AttemptOutcome;
  readonly verified?: string | undefined;
}): string =>
  [
    sent.deliveryId,
    sent.status.padEnd(9),
    `${sent.durationMillis}ms`.padStart(7),
    sent.url,
    outcomeText(sent.outcome),
    ...(sent.verified === undefined ? [] : [sent.verified]),
  ].join("  ");

/**
 * A delivery in full: its line, its request, then each attempt, and the
 * one to come while it is pending. An attempt sent somewhere other than
 * where the delivery goes now says where: its destination has been given
 * a new URL since.
 */
export const detail = ({ delivery, attempts }: DeliveryDetail): string => {
  const lines = [summaryLine(delivery), `request  ${delivery.requestId}`];
  if (attempts.length === 0) {
    lines.push(
      "",
      delivery.dueAt === null
        ? "No attempts yet."
        : delivery.via === "listen"
          ? `No attempts yet: waiting for dh listen (fails at ${DateTime.formatIso(DateTime.addDuration(delivery.createdAt, maxWaitForMachine))})`
          : `No attempts yet (queued again at ${DateTime.formatIso(delivery.dueAt)})`,
    );
  }
  for (const attempt of attempts) {
    const elsewhere =
      attempt.url !== null && attempt.url !== delivery.url
        ? `  sent to ${attempt.url}`
        : "";
    lines.push(
      "",
      `attempt ${attempt.number}  ${DateTime.formatIso(attempt.startedAt)}  ${attempt.durationMillis}ms  ${outcomeText(attempt.outcome)}${elsewhere}`,
    );
    if (attempt.outcome._tag === "Responded") {
      lines.push(excerptText(attempt.outcome.bodyExcerpt));
    }
  }
  const last = attempts.at(-1);
  if (delivery.status === "pending" && last !== undefined) {
    lines.push(
      "",
      isRetrying(delivery)
        ? `attempt ${last.number + 1}  ${DateTime.formatIso(delivery.readyAt)}  next (retry)`
        : `attempt ${last.number + 1}  next (replayed)`,
    );
  }
  return lines.join("\n");
};

/** A destination's own number of retries: `no retries`, `3 retries`. */
const retriesPhrase = (retries: number): string =>
  retries === 0
    ? "no retries"
    : retries === 1
      ? "1 retry"
      : `${retries} retries`;

/**
 * The routing in force: its version, then one line per connection. A
 * destination given its own timeout says so; one without has the default.
 * One sent by the machine running `dh listen` says that too, since its URL
 * is then an address on that machine.
 */
export const routing = (
  applied: AppliedRouting,
  ingestPath: string,
): string => {
  if (applied.appliedAt === null) {
    return "No routing applied: webhooks are stored, not delivered.";
  }
  const lines = [
    `Routing v${applied.version}, applied ${DateTime.formatIso(applied.appliedAt)}`,
  ];
  for (const [name, destination] of Object.entries(
    applied.definition.destinations,
  )) {
    if (destination.events)
      lines.push(
        "",
        "Outgoing " + name + " · " + destination.events.join(", "),
        "  -> " + destination.url,
      );
  }
  if (applied.definition.connections.length === 0 && lines.length === 1) {
    lines.push("", "No connections: webhooks are stored, not delivered.");
  }
  for (const connection of applied.definition.connections) {
    const destination = applied.definition.destinations[connection.destination];
    const timeout =
      destination?.timeoutSeconds === undefined
        ? ""
        : `, timeout ${destination.timeoutSeconds}s`;
    const retries =
      destination?.retries === undefined
        ? ""
        : `, ${retriesPhrase(destination.retries)}`;
    const via = destination?.via === "listen" ? ", via dh listen" : "";
    lines.push(
      "",
      `${ingestPath}/${connection.source}`,
      `  -> ${connection.destination} (${destination?.url ?? "?"}${timeout}${retries}${via})`,
    );
  }
  return lines.join("\n");
};
