/**
 * Issues in words, as the Issues screen, the sidebar and the Overview say
 * them: a kind as the request timeline and the Overview say an answer
 * ("503 Service Unavailable", "Timed out", "Could not connect"), a state
 * with its tone, the last failure in a sentence, which issue a banner
 * links to, and the badge's count. Pure, so each is a row in a table.
 */
import {
  IssueFilter,
  type LiveIssues,
} from "@durablehooks/delivery/application/IssuePage";
import type {
  Issue,
  IssueFailure,
  IssueState,
} from "@durablehooks/delivery/domain/Issue";
import { Schema } from "effect";
import * as Format from "#lib/format";
import type { Tone } from "#ui/status";

/**
 * What the Issues screen shows: a state the API narrows to, or `all`.
 * Its address says `live` (open and acknowledged) when it says nothing.
 */
export const IssuesShown = Schema.Literals([...IssueFilter.literals, "all"]);
export type IssuesShown = typeof IssuesShown.Type;

/** The words for each choice of the State filter, in its order. */
export const shownLabels: ReadonlyArray<readonly [IssuesShown, string]> = [
  ["live", "Open and acknowledged"],
  ["open", "Open"],
  ["acknowledged", "Acknowledged"],
  ["resolved", "Resolved"],
  ["all", "All"],
];

/** The API's narrowing for what is shown: nothing for `all`. */
export const filterOf = (shown: IssuesShown): IssueFilter | undefined =>
  shown === "all" ? undefined : shown;

/**
 * A kind in words, as an answer is said on the timeline and the
 * Overview: the status and HTTP's words for it, `Timed out`, or `Could
 * not connect`. A status HTTP gives no words is its number alone.
 */
export const kindLabel = (kind: string): string => {
  if (kind === "timeout") return "Timed out";
  if (kind === "unreachable") return "Could not connect";
  const words = Format.reason(Number(kind));
  return words === "" ? kind : `${kind} ${words}`;
};

/** A state in a word, as the list's column says it. */
export const stateLabel = (state: IssueState): string => {
  switch (state) {
    case "open":
      return "Open";
    case "acknowledged":
      return "Acknowledged";
    case "resolved":
      return "Resolved";
  }
};

/** The dot beside it: open needs a person, acknowledged is seen. */
export const stateTone = (state: IssueState): Tone => {
  switch (state) {
    case "open":
      return "destructive";
    case "acknowledged":
      return "warning";
    case "resolved":
      return "success";
  }
};

/**
 * The last failure, as a key/value row's value: `503 Service Unavailable`,
 * `Timed out after 30.0 s`, `Could not connect: connection refused`.
 */
export const failureText = (failure: IssueFailure): string => {
  switch (failure._tag) {
    case "Responded":
      return kindLabel(String(failure.status));
    case "TimedOut":
      return `Timed out after ${Format.duration(failure.afterMillis)}`;
    case "Unreachable":
      return `Could not connect: ${failure.reason}`;
  }
};

/** How much an issue counted: `12 attempts · 4 deliveries`. */
export const countsText = (issue: {
  readonly attemptsFailed: number;
  readonly deliveriesAffected: number;
}): string =>
  `${Format.count(issue.attemptsFailed)} ${issue.attemptsFailed === 1 ? "attempt" : "attempts"} · ${Format.count(issue.deliveriesAffected)} ${issue.deliveriesAffected === 1 ? "delivery" : "deliveries"}`;

/**
 * The issue a banner about `destination` opens: of its live issues, an
 * open one before an acknowledged one, the newest first. `undefined` when
 * it has none. `issues` is newest first, as the API lists them.
 */
export const issueFor = (
  issues: ReadonlyArray<Issue>,
  destination: string,
): Issue | undefined => {
  const live = issues.filter(
    (issue) => issue.destination === destination && issue.isLive,
  );
  return live.find((issue) => issue.state === "open") ?? live[0];
};

/** The sidebar's badge: how many are live, `100+` past the count's cap. */
export const badgeText = (live: LiveIssues): string | undefined =>
  live.count === 0 ? undefined : Format.capped(live);
