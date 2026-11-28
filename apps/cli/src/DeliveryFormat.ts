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
import { bodyText } from "./RequestFormat.ts";

/** One line per delivery: identifier, time, status, response, where to. */
export const summaryLine = (delivery: Delivery): string =>
  [
    delivery.id,
    DateTime.formatIso(delivery.createdAt),
    delivery.status.padEnd(9),
    String(delivery.responseStatus ?? "-").padEnd(3),
    `${delivery.destination} (${delivery.url})`,
  ].join("  ");

/**
 * A delivery as `dh tail` shows it settling: when, `<--`, its outcome, where
 * it went, and the request it carried.
 */
export const outcomeLine = (delivery: Delivery): string =>
  [
    DateTime.formatIso(delivery.completedAt ?? delivery.createdAt),
    "<--",
    delivery.id,
    delivery.status.padEnd(9),
    String(delivery.responseStatus ?? "-").padEnd(3),
    `${delivery.destination} (${delivery.url})`,
    `for ${delivery.requestId}`,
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
 * status, how long it took, where it went, and what came of it.
 */
export const sentLine = (sent: {
  readonly deliveryId: DeliveryId;
  readonly status: DeliveryStatus;
  readonly durationMillis: number;
  readonly url: string;
  readonly outcome: AttemptOutcome;
}): string =>
  [
    sent.deliveryId,
    sent.status.padEnd(9),
    `${sent.durationMillis}ms`.padStart(7),
    sent.url,
    outcomeText(sent.outcome),
  ].join("  ");

/** A delivery in full: its line, its request, then each attempt. */
export const detail = ({ delivery, attempts }: DeliveryDetail): string => {
  const lines = [summaryLine(delivery), `request  ${delivery.requestId}`];
  if (attempts.length === 0) {
    lines.push(
      "",
      delivery.dueAt === null
        ? "No attempt yet."
        : delivery.via === "listen"
          ? `No attempt yet. Waiting for a machine running dh listen; fails at ${DateTime.formatIso(DateTime.addDuration(delivery.createdAt, maxWaitForMachine))} if none takes it.`
          : `No attempt yet. Queued again at ${DateTime.formatIso(delivery.dueAt)} if it is still pending.`,
    );
  }
  for (const attempt of attempts) {
    lines.push(
      "",
      `attempt ${attempt.number}  ${DateTime.formatIso(attempt.startedAt)}  ${attempt.durationMillis}ms  ${outcomeText(attempt.outcome)}`,
    );
    if (attempt.outcome._tag === "Responded") {
      lines.push(bodyText(attempt.outcome.bodyExcerpt));
    }
  }
  return lines.join("\n");
};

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
    return "No routing has been applied. Received webhooks are stored and sent nowhere.";
  }
  const lines = [
    `Routing version ${applied.version}, applied ${DateTime.formatIso(applied.appliedAt)}`,
  ];
  if (applied.definition.connections.length === 0) {
    lines.push(
      "",
      "No connections. Received webhooks are stored and sent nowhere.",
    );
  }
  for (const connection of applied.definition.connections) {
    const destination = applied.definition.destinations[connection.destination];
    const timeout =
      destination?.timeoutSeconds === undefined
        ? ""
        : `, timeout ${destination.timeoutSeconds}s`;
    const via = destination?.via === "listen" ? ", via dh listen" : "";
    lines.push(
      "",
      `${ingestPath}/${connection.source}`,
      `  -> ${connection.destination} (${destination?.url ?? "?"}${timeout}${via})`,
    );
  }
  return lines.join("\n");
};
