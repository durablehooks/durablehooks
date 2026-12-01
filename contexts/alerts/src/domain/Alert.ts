/**
 * An alert: what a tenant is told of one of an environment's issues, and
 * the message that carries it off the environment to be sent.
 *
 * An issue is the delivery context's (a destination's failures of one kind,
 * grouped). This context does not import that one: the environment object,
 * which hosts both, tells it of an issue in these terms (`AlertIssue`,
 * `IssueChange`), and it keeps only what an alert says: identifiers, the
 * destination's name, the kind, the counts and when it started. Never a
 * webhook's body or headers, a destination's address, or a secret.
 *
 * An alert says an issue opened (`Opened`: one, or several of one
 * destination held back by the rate rule and told together), that one was
 * resolved (`Resolved`, on its own by a delivery or by a person), or is a
 * test a person asked for (`Test`).
 *
 * A message carries one alert by one channel (`AlertMessage`), so a
 * webhook that is down and tried again never sends the mail again, nor
 * the other way round. It names the environment, which the sender reads
 * the rest by: who to mail, and the webhook's address, asked of the
 * environment at send time and never carried on the queue.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Schema } from "effect";
import { AlertId } from "./AlertId.ts";
import { Channel } from "./AlertSettings.ts";

/**
 * How an issue's attempts failed, as the delivery context writes it: a
 * status (`503`), `timeout` or `unreachable`.
 */
export const IssueKind = Schema.String.check(
  Schema.isPattern(/^(?:[1-5][0-9]{2}|timeout|unreachable)$/, {
    message: 'Expected a status such as "503", "timeout" or "unreachable"',
  }),
);
export type IssueKind = typeof IssueKind.Type;

/** An issue, as an alert says it. */
export const AlertIssue = Schema.Struct({
  /** The issue's identifier, as the delivery context made it. */
  issueId: Schema.String,
  /** The destination's name, as routing names it. */
  destination: Schema.String,
  kind: IssueKind,
  attemptsFailed: Schema.Int,
  deliveriesAffected: Schema.Int,
  /** When its first failed attempt was recorded. */
  startedAt: Schema.DateTimeUtc,
});
export type AlertIssue = typeof AlertIssue.Type;

/**
 * Issues of one destination that opened: one as it opened, or several
 * told together once the rate rule let them be (`RateRule.ts`), each as it
 * stood then.
 */
export const Opened = Schema.TaggedStruct("Opened", {
  issues: Schema.NonEmptyArray(AlertIssue),
});
export type Opened = typeof Opened.Type;

/**
 * An issue whose opening was alerted was resolved: by an attempt to its
 * destination that succeeded, or by a person (`byHand`).
 */
export const Resolved = Schema.TaggedStruct("Resolved", {
  issue: AlertIssue,
  resolvedAt: Schema.DateTimeUtc,
  byHand: Schema.Boolean,
});
export type Resolved = typeof Resolved.Type;

/** A test a person asked for, sent the way every alert is. */
export const Test = Schema.TaggedStruct("Test", {});
export type Test = typeof Test.Type;

export const Alert = Schema.Union([Opened, Resolved, Test]);
export type Alert = typeof Alert.Type;

/** One alert, by one channel, as it crosses the queue. */
export class AlertMessage extends Schema.Class<AlertMessage>(
  "@durablehooks/alerts/AlertMessage",
)({
  id: AlertId,
  environmentId: EnvironmentId,
  channel: Channel,
  /** When the alert was made. */
  at: Schema.DateTimeUtc,
  alert: Alert,
}) {}

/**
 * What the environment tells this context of an issue: that it opened, or
 * was resolved. Acknowledging one is not told: it sends no alert.
 */
export const IssueChange = Schema.Union([
  Schema.TaggedStruct("IssueOpened", { issue: AlertIssue }),
  Schema.TaggedStruct("IssueResolved", {
    issue: AlertIssue,
    resolvedAt: Schema.DateTimeUtc,
    byHand: Schema.Boolean,
  }),
]);
export type IssueChange = typeof IssueChange.Type;
