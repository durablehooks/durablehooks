/**
 * What happened to an issue, as the change log records it: in the same
 * transaction as the change, so a watcher (`dh tail`, the dashboard) is
 * told an issue opened or was resolved as it happened, and whatever is
 * built on the log later (alerts, which tell a person an issue opened and
 * was resolved) can follow it and never miss one.
 *
 * Each carries identifiers, the destination's name, the kind and the
 * counts, and who acted where a person did: never a body, a header or a
 * destination's URL. Another failed attempt counted in an issue is not an
 * event of its own: its `AttemptRecorded` is in the log already.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { type DateTime, Schema } from "effect";
import { AttemptId } from "./AttemptId.ts";
import { DeliveryId } from "./DeliveryId.ts";
import { type Issue, IssueKind, type Resolution } from "./Issue.ts";
import { IssueId } from "./IssueId.ts";
import { RequestId } from "./RequestId.ts";

/** Which issue an event is about, and the counts it had then. */
const about = {
  issueId: IssueId,
  environmentId: EnvironmentId,
  occurredAt: Schema.DateTimeUtc,
  destination: Schema.String,
  kind: IssueKind,
  attemptsFailed: Schema.Int,
  deliveriesAffected: Schema.Int,
};

const aboutOf = (issue: Issue, occurredAt: DateTime.Utc) => ({
  issueId: issue.id,
  environmentId: issue.environmentId,
  occurredAt,
  destination: issue.destination,
  kind: issue.kind,
  attemptsFailed: issue.attemptsFailed,
  deliveriesAffected: issue.deliveriesAffected,
});

/**
 * A failed attempt opened an issue: its destination had none of its kind
 * that was not resolved. It names the attempt, and the delivery and
 * request it was of.
 */
export class IssueOpened extends Schema.TaggedClass<IssueOpened>()(
  "IssueOpened",
  {
    ...about,
    deliveryId: DeliveryId,
    requestId: RequestId,
    attemptId: AttemptId,
  },
) {
  static of(issue: Issue): IssueOpened {
    return new IssueOpened({
      ...aboutOf(issue, issue.firstSeenAt),
      deliveryId: issue.last.deliveryId,
      requestId: issue.last.requestId,
      attemptId: issue.last.attemptId,
    });
  }
}

/** A person acknowledged an issue: `by` is who, as a label. */
export class IssueAcknowledged extends Schema.TaggedClass<IssueAcknowledged>()(
  "IssueAcknowledged",
  { ...about, by: Schema.String },
) {
  static of(issue: Issue, by: string, at: DateTime.Utc): IssueAcknowledged {
    return new IssueAcknowledged({ ...aboutOf(issue, at), by });
  }
}

/**
 * An issue was resolved: by an attempt to its destination that succeeded,
 * which it names (`deliveryId`, `requestId`; `by` is `null`), or by a
 * person (`by`, as a label; the others `null`).
 */
export class IssueResolved extends Schema.TaggedClass<IssueResolved>()(
  "IssueResolved",
  {
    ...about,
    by: Schema.NullOr(Schema.String),
    deliveryId: Schema.NullOr(DeliveryId),
    requestId: Schema.NullOr(RequestId),
  },
) {
  /** For `issue`, resolved as `resolution` says. */
  static of(issue: Issue, resolution: Resolution): IssueResolved {
    return new IssueResolved({
      ...aboutOf(issue, resolution.at),
      by: resolution._tag === "ByHand" ? resolution.by : null,
      deliveryId:
        resolution._tag === "Delivered" ? resolution.deliveryId : null,
      requestId: resolution._tag === "Delivered" ? resolution.requestId : null,
    });
  }
}

/** Every event of an issue. */
export const IssueEvent = Schema.Union([
  IssueOpened,
  IssueAcknowledged,
  IssueResolved,
]);
export type IssueEvent = typeof IssueEvent.Type;

/** The identifier of the thing an event is about: its issue. */
export const subjectId = (event: IssueEvent): string => event.issueId;
