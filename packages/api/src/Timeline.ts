/**
 * A request's timeline as the API answers it (docs/timeline.md, "The
 * contract"): `GET .../requests/:requestId/timeline` and one attempt whole,
 * `GET .../deliveries/:deliveryId/attempts/:attemptId`.
 *
 * Both are the delivery context's own read models (`RequestTimeline`,
 * and `AttemptDetail`, which the contract answers as it is), worked out
 * there so a client, or an agent reading the API, is told what happened
 * rather than left to infer it. As
 * `Verdicts.ts` does for a request, the check behind each verdict (the
 * request's own, and each check of the Verify stage) is typed here with
 * `Check`'s Schema, which the delivery context keeps as JSON it never
 * reads. Nothing else is reshaped.
 *
 * Who asked for a replay or a check made again (`by`) is a label, as a
 * secret's setter is (`apps/api/src/SetBy.ts`): a member's account
 * identifier, an API key's (`key_...`), or `anyone` with sign-in off. The
 * API answers it as it is kept, and a client words it, as it words
 * `setBy`: a member's identifier is the `userId` of `GET
 * /v1/workspaces/:workspaceId/members`.
 *
 * Additive only: the stages and a lane's steps are tagged unions that
 * grow (a filter, a transform), and a client draws one it does not know
 * by its tag and state alone. For the customer only: the admin contract
 * has no timeline.
 */
import { ReceivedRequestSummary } from "@durablehooks/delivery/domain/ReceivedRequest";
import {
  DeliverStage,
  Lane,
  ReceivedStage,
  RequestTimeline,
  RouteStage,
  VerifyCheck,
  VerifyStage,
} from "@durablehooks/delivery/domain/RequestTimeline";
import { Schema } from "effect";
import { RequestVerification, retype, VerificationField } from "./Verdicts.ts";

/** The request a timeline is of, without its headers or body. */
export class TimelineRequest extends ReceivedRequestSummary.extend<TimelineRequest>(
  "@durablehooks/api/TimelineRequest",
)({ verification: VerificationField }) {}

/** One check of the Verify stage, its verdict's steps typed. */
export const TimelineCheck = Schema.Struct({
  ...VerifyCheck.fields,
  verification: Schema.NullOr(RequestVerification),
});
export type TimelineCheck = typeof TimelineCheck.Type;

/** Whether the sender proved who it is: every check, in order. */
export const TimelineVerifyStage = Schema.TaggedStruct("Verify", {
  ...VerifyStage.fields,
  checks: Schema.Array(TimelineCheck),
});

/** Received, Verify, Route or Deliver; the union grows. */
export const TimelineStage = Schema.Union([
  ReceivedStage,
  TimelineVerifyStage,
  RouteStage,
  DeliverStage,
]);
export type TimelineStage = typeof TimelineStage.Type;

/**
 * Everything that happened to one webhook: the request, its stages in
 * order (Received, Verify, Route, Deliver), and a lane per delivery, in
 * the order they were created. A lane's attempts are summaries: one is
 * read whole with `attempt`.
 */
export class Timeline extends Schema.Class<Timeline>(
  "@durablehooks/api/Timeline",
)({
  request: TimelineRequest,
  stages: Schema.Array(TimelineStage),
  lanes: Schema.Array(Lane),
}) {}

/** A request's timeline as the API answers it. */
export const timelineOf = retype(RequestTimeline, Timeline);
