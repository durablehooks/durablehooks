/**
 * How issues are shown in a terminal: a line per issue in a list, one in
 * full, and the lines `dh tail` prints as one opens and is resolved.
 */
import type { Issue, IssueFailure } from "@durablehooks/delivery/domain/Issue";
import type {
  IssueOpened,
  IssueResolved,
} from "@durablehooks/delivery/domain/IssueEvent";
import { DateTime } from "effect";

/** An issue's kind in a few words: `503`, `timed out`, `could not connect`. */
export const kindText = (kind: string): string =>
  kind === "timeout"
    ? "timed out"
    : kind === "unreachable"
      ? "could not connect"
      : kind;

const plural = (count: number, one: string, many: string): string =>
  `${count} ${count === 1 ? one : many}`;

/** How much it counted: `12 attempts, 4 deliveries`. */
export const countsText = (counts: {
  readonly attemptsFailed: number;
  readonly deliveriesAffected: number;
}): string =>
  `${plural(counts.attemptsFailed, "attempt", "attempts")}, ${plural(counts.deliveriesAffected, "delivery", "deliveries")}`;

/**
 * One line per issue: identifier, state, destination, kind, how much it
 * counted, and when it was last seen.
 */
export const summaryLine = (issue: Issue): string =>
  [
    issue.id,
    issue.state.padEnd(12),
    issue.destination,
    kindText(issue.kind),
    countsText(issue),
    `last ${DateTime.formatIso(issue.lastSeenAt)}`,
  ].join("  ");

const failureText = (failure: IssueFailure): string => {
  switch (failure._tag) {
    case "Responded":
      return `answered ${failure.status}`;
    case "TimedOut":
      return `timed out after ${failure.afterMillis}ms`;
    case "Unreachable":
      return `could not connect: ${failure.reason}`;
  }
};

/** An issue in full: its line, then when, its last failure, and how it stands. */
export const detail = (issue: Issue): string => {
  const lines = [
    summaryLine(issue),
    `first seen  ${DateTime.formatIso(issue.firstSeenAt)}`,
    `last seen   ${DateTime.formatIso(issue.lastSeenAt)}`,
    `last        ${failureText(issue.last.failure)}, ${issue.last.deliveryId} (attempt ${issue.last.attemptId}) for ${issue.last.requestId}`,
  ];
  if (issue.acknowledged !== null) {
    lines.push(
      `acknowledged  ${DateTime.formatIso(issue.acknowledged.at)} by ${issue.acknowledged.by}`,
    );
  }
  const resolved = issue.resolved;
  if (resolved !== null) {
    lines.push(
      resolved._tag === "Delivered"
        ? `resolved  ${DateTime.formatIso(resolved.at)} by ${resolved.deliveryId}, which was delivered`
        : `resolved  ${DateTime.formatIso(resolved.at)} by hand, by ${resolved.by}`,
    );
  }
  return lines.join("\n");
};

/**
 * An issue opening, as `dh tail` shows it: when, `!!`, the issue, where,
 * what kind, and the delivery whose attempt opened it.
 */
export const openedLine = (event: IssueOpened): string =>
  [
    DateTime.formatIso(event.occurredAt),
    "!! ",
    event.issueId,
    "issue opened  ",
    event.destination,
    kindText(event.kind),
    `by ${event.deliveryId}`,
  ].join("  ");

/**
 * An issue resolved, as `dh tail` shows it: when, `ok`, the issue, where,
 * what kind, what resolved it, and what it had counted.
 */
export const resolvedLine = (event: IssueResolved): string =>
  [
    DateTime.formatIso(event.occurredAt),
    "ok ",
    event.issueId,
    "issue resolved",
    event.destination,
    kindText(event.kind),
    event.deliveryId === null
      ? `by hand, by ${event.by ?? "someone"}`
      : `by ${event.deliveryId}, delivered`,
    `after ${countsText(event)}`,
  ].join("  ");
