/**
 * An issue is a destination's failures of one kind, grouped, for as long as
 * they last: every attempt to `billing` answered 503 since the first one is
 * one issue, not a thousand failed attempts. It is what a person is told
 * needs them, and what they acknowledge and resolve.
 *
 * Its kind is how the attempts failed, as finely as is worth telling apart
 * (`kindOf`): the exact status a destination answered with (`503`), or
 * `timeout`, or `unreachable` (no answer could be had: refused,
 * unresolvable, a URL the cloud does not send to, a machine's delivery no
 * machine took). A destination has at most one issue of each kind that is
 * not resolved at a time.
 *
 * It is open from its first failed attempt, acknowledged once a person
 * says they have seen it (it stays grouped, and counted), and resolved
 * either on its own, by the next attempt to its destination that
 * succeeds, or by a person. A resolved issue is never opened again: the
 * next failure of its kind opens a new one. What opens, counts and
 * resolves issues as attempts are recorded is `IssueStep.ts`.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { type DateTime, Schema } from "effect";
import {
  type AttemptOutcome,
  DurationMillis,
  ResponseStatus,
  succeeded,
} from "./Attempt.ts";
import { AttemptId } from "./AttemptId.ts";
import { DeliveryId } from "./DeliveryId.ts";
import { IssueId } from "./IssueId.ts";
import { RequestId } from "./RequestId.ts";

/**
 * How an issue's attempts failed: a status a destination answered with,
 * as its three digits (`503`), `timeout`, or `unreachable`.
 */
export const IssueKind = Schema.String.check(
  Schema.isPattern(/^(?:[1-5][0-9]{2}|timeout|unreachable)$/, {
    message: 'Expected a status such as "503", "timeout" or "unreachable"',
  }),
);
export type IssueKind = typeof IssueKind.Type;

/**
 * The kind of failure an outcome is, or `null` for one that succeeded. A
 * response that is not a 2xx is a failure of its own status, whatever it
 * is: a redirect is not followed, so a 301 is a failure too.
 */
export const kindOf = (outcome: AttemptOutcome): IssueKind | null => {
  if (succeeded(outcome)) {
    return null;
  }
  switch (outcome._tag) {
    case "Responded":
      return String(outcome.status);
    case "TimedOut":
      return "timeout";
    case "Unreachable":
      return "unreachable";
  }
};

/**
 * Where an issue stands: `open` until a person acknowledges it or it is
 * resolved, `acknowledged` once seen (still grouped and counted, and still
 * resolved on its own), `resolved` for good.
 */
export const IssueState = Schema.Literals(["open", "acknowledged", "resolved"]);
export type IssueState = typeof IssueState.Type;

/**
 * What a failed attempt came to, as an issue keeps its last: the status,
 * how long it was waited for, or why no answer could be had. Never the
 * response's body or headers: the attempt it names keeps those.
 */
export const IssueFailure = Schema.Union([
  Schema.TaggedStruct("Responded", { status: ResponseStatus }),
  Schema.TaggedStruct("TimedOut", { afterMillis: DurationMillis }),
  Schema.TaggedStruct("Unreachable", { reason: Schema.String }),
]);
export type IssueFailure = typeof IssueFailure.Type;

/** The failure an outcome that did not succeed is, as an issue keeps it. */
export const failureOf = (outcome: AttemptOutcome): IssueFailure => {
  switch (outcome._tag) {
    case "Responded":
      return { _tag: "Responded", status: outcome.status };
    case "TimedOut":
      return { _tag: "TimedOut", afterMillis: outcome.afterMillis };
    case "Unreachable":
      return { _tag: "Unreachable", reason: outcome.reason };
  }
};

/**
 * The last failed attempt an issue counted: what it came to, and the
 * delivery, request and attempt it was, so a person can open them.
 */
export const LastFailure = Schema.Struct({
  deliveryId: DeliveryId,
  requestId: RequestId,
  attemptId: AttemptId,
  failure: IssueFailure,
});
export type LastFailure = typeof LastFailure.Type;

/**
 * Who acknowledged an issue, and when: a label of the caller, as a
 * secret's setter is labelled (an account's identifier, an API key's, or
 * `anyone` with sign-in off). A label only, which nothing checks.
 */
export const Acknowledgement = Schema.Struct({
  at: Schema.DateTimeUtc,
  by: Schema.String,
});
export type Acknowledgement = typeof Acknowledgement.Type;

/**
 * How an issue was resolved: on its own, by an attempt to its destination
 * that succeeded (`Delivered`, naming it), or by a person (`ByHand`,
 * labelled as an acknowledgement is).
 */
export const Resolution = Schema.Union([
  Schema.TaggedStruct("Delivered", {
    at: Schema.DateTimeUtc,
    deliveryId: DeliveryId,
    requestId: RequestId,
    attemptId: AttemptId,
  }),
  Schema.TaggedStruct("ByHand", {
    at: Schema.DateTimeUtc,
    by: Schema.String,
  }),
]);
export type Resolution = typeof Resolution.Type;

/** A count of an issue's: at least one, since its first failure opened it. */
const Count = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

export class Issue extends Schema.Class<Issue>("@durablehooks/delivery/Issue")({
  id: IssueId,
  environmentId: EnvironmentId,
  /** The destination's name, as routing names it. */
  destination: Schema.String,
  kind: IssueKind,
  state: IssueState,
  /** When its first failed attempt was recorded: when it opened. */
  firstSeenAt: Schema.DateTimeUtc,
  /** When its last failed attempt was recorded. */
  lastSeenAt: Schema.DateTimeUtc,
  /** How many attempts failed this way while it lasted. */
  attemptsFailed: Count,
  /** How many deliveries those attempts were of, each counted once. */
  deliveriesAffected: Count,
  last: LastFailure,
  /** `null` until a person acknowledges it. */
  acknowledged: Schema.NullOr(Acknowledgement),
  /** `null` until it is resolved. */
  resolved: Schema.NullOr(Resolution),
}) {
  /** Not resolved: open or acknowledged, so still grouping its failures. */
  get isLive(): boolean {
    return this.state !== "resolved";
  }

  /**
   * Another failed attempt of its kind counted: `newDelivery` when it was
   * of a delivery none of its attempts were of before.
   */
  failedAgain(
    last: LastFailure,
    at: DateTime.Utc,
    newDelivery: boolean,
  ): Issue {
    return new Issue({
      ...this,
      lastSeenAt: at,
      attemptsFailed: this.attemptsFailed + 1,
      deliveriesAffected: this.deliveriesAffected + (newDelivery ? 1 : 0),
      last,
    });
  }

  /**
   * Acknowledged by `by` at `at`. Only an open issue is: one already
   * acknowledged, or resolved, is answered as it is.
   */
  acknowledgedBy(by: string, at: DateTime.Utc): Issue {
    if (this.state !== "open") {
      return this;
    }
    return new Issue({
      ...this,
      state: "acknowledged",
      acknowledged: { at, by },
    });
  }

  /** Resolved as `resolution` says. One already resolved stays as it was. */
  resolvedWith(resolution: Resolution): Issue {
    if (!this.isLive) {
      return this;
    }
    return new Issue({ ...this, state: "resolved", resolved: resolution });
  }
}
