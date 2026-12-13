/**
 * What a replay must find before it stores or sends anything, and what a
 * person is shown before they confirm one.
 *
 * **Who may be replayed.** Everything about a replay is read now: where
 * routing sends the source, the URL and timeout a delivery is sent with
 * (`Deliveries.retarget`), the signature it carries. So is the source's
 * check. A request is replayed only if the check routing gives its source
 * now would let it in by the verdict it was stored with: a source that
 * does not verify, or only reports, lets every request through; one that
 * enforces lets through only a request that was verified when it arrived
 * (or checked again since). A verdict is never made up after the fact: a
 * request stored unchecked, or failed under `report`, stays as it came,
 * and is refused (`RequestUnverified`), whether the replay would reopen a
 * delivery it had or create one to a destination it never had. A request
 * verified then stays verified when the source's secret rolls, since the
 * secret it was checked with is not read again. The host reads routing,
 * as it does a request's targets, and gives the sources that enforce now
 * (`ReplayPolicy`); this context never reads routing.
 *
 * **What was shown.** A caller that showed a person what a replay would do
 * may say so (`TargetExpectation`, `DeliveryExpectation`): each delivery's
 * status and attempts as shown, and for a request, the destinations it
 * showed. The replay is refused (`ReplayStale`) if any of it changed, so
 * a confirmation never covers a destination added since, or a delivery
 * another tab or `dh` replayed meanwhile. The host compares the routing
 * version itself. This guards the moment a replay is stored, not what
 * happens after: the attempt goes where routing points when it is handed
 * out, as every attempt does.
 *
 * **Where it would go.** An attempt follows routing only while routing
 * still has its destination with the sender the delivery was made for
 * (`Deliveries.retarget`). A replay whose delivery would not, because
 * routing removed the destination or moved it to the other sender, would
 * reach an address nobody is shown, so it is refused (`DestinationMoved`)
 * whoever asks; automatic retries are left as they are. One that would
 * follow routing to another address than its last attempt went to says
 * so (`addressChanged`), so a person confirms the new handler on purpose.
 * The host gives every destination routing has with the policy, as it
 * gives the enforcing sources.
 */
import { DateTime, Schema } from "effect";
import {
  type Delivery,
  DeliveryStatus,
  DeliveryTarget,
  DeliveryVia,
} from "../domain/Delivery.ts";
import { DeliveryId } from "../domain/DeliveryId.ts";
import type { ReceivedRequestSummary } from "../domain/ReceivedRequest.ts";
import type { MovedReason } from "./DestinationMoved.ts";

/**
 * What routing says now, as far as a replay needs it: the sources whose
 * failed checks are held (`enforce`), and every destination it has. Empty
 * `enforced`: none enforces, as for a host that gives no policy.
 */
export const ReplayPolicy = Schema.Struct({
  enforced: Schema.Array(Schema.String),
  /**
   * Every destination routing has now, read with `enforced`: where a
   * delivery's replay would go (`recipientOf`). Absent: not given, so
   * where a delivery goes is not checked, as by a test that routes
   * nothing. The environment always gives it.
   */
  destinations: Schema.optionalKey(Schema.Array(DeliveryTarget)),
});
export type ReplayPolicy = typeof ReplayPolicy.Type;

/** No source enforces verification. */
export const noPolicy: ReplayPolicy = { enforced: [] };

/**
 * The source a request would be refused by now, if any: its source
 * enforces verification and the request was not verified. A held request
 * is refused for that first (`RequestHeld`), so is not asked here.
 */
export const refusedBy = (
  request: Pick<ReceivedRequestSummary, "source" | "verification">,
  policy: ReplayPolicy,
): string | undefined =>
  request.source !== null &&
  policy.enforced.includes(request.source) &&
  request.verification?.status !== "verified"
    ? request.source
    : undefined;

/**
 * A delivery as a person was shown it: its status and how many attempts
 * it has had, as the environment counts them (`Delivery.attemptCount`),
 * not as many as a timeline draws.
 */
export const DeliveryExpectation = Schema.Struct({
  status: DeliveryStatus,
  attemptCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type DeliveryExpectation = typeof DeliveryExpectation.Type;

/**
 * What a person confirmed of one delivery's replay: the delivery as shown,
 * and, when they were shown where it would go (`DeliveryReplayPlan`), the
 * routing version that was read under. The host compares the version.
 * Without one they reviewed only its last attempt, so it is replayed only
 * to the address that attempt went to (`ReplayStale`, `address`).
 */
export const DeliveryReplayExpectation = Schema.Struct({
  ...DeliveryExpectation.fields,
  routingVersion: Schema.optionalKey(Schema.Int),
});
export type DeliveryReplayExpectation = typeof DeliveryReplayExpectation.Type;

/** Whether a delivery is still as it was shown. */
export const unchanged = (
  delivery: Pick<Delivery, "status" | "attemptCount">,
  expected: DeliveryExpectation,
): boolean =>
  delivery.status === expected.status &&
  delivery.attemptCount === expected.attemptCount;

/**
 * One destination a request replay was shown going to: the delivery it
 * had there, as shown, or `null` when the replay was to create its first.
 */
export const TargetExpectation = Schema.Struct({
  destination: Schema.String,
  delivery: Schema.NullOr(
    Schema.Struct({ id: DeliveryId, ...DeliveryExpectation.fields }),
  ),
});
export type TargetExpectation = typeof TargetExpectation.Type;

/**
 * The destination whose delivery is not as shown, or `""` when the
 * destinations themselves differ, or `undefined` when all is as shown:
 * the same destinations, one for one, none more, none fewer and none
 * twice, each with the same delivery in the same state, or still none.
 */
export const firstChanged = (
  targets: ReadonlyArray<Pick<DeliveryTarget, "destination">>,
  owned: ReadonlyArray<Delivery>,
  expected: ReadonlyArray<TargetExpectation>,
): string | undefined => {
  const names = new Set(targets.map((target) => target.destination));
  const shown = new Set(expected.map((each) => each.destination));
  // Sets, sized against both lists: `[a, a]` never stands for `[a, b]`.
  if (
    names.size !== targets.length ||
    shown.size !== expected.length ||
    names.size !== shown.size ||
    [...shown].some((name) => !names.has(name))
  ) {
    return "";
  }
  for (const each of expected) {
    const found = owned.find(
      (delivery) => delivery.destination === each.destination,
    );
    const same =
      each.delivery === null
        ? found === undefined
        : found !== undefined &&
          found.id === each.delivery.id &&
          unchanged(found, each.delivery);
    if (!same) return each.destination;
  }
  return undefined;
};

/**
 * What a person confirmed of a request's replay: the version of routing
 * they were shown it under, and each destination with its delivery as
 * shown. The host compares the version; `firstChanged` the rest.
 */
export const RequestExpectation = Schema.Struct({
  routingVersion: Schema.Int,
  targets: Schema.Array(TargetExpectation),
});
export type RequestExpectation = typeof RequestExpectation.Type;

/** What to send back to confirm a plan exactly as it was shown. */
export const expectationOf = (plan: ReplayPlan): RequestExpectation => ({
  routingVersion: plan.routingVersion,
  targets: plan.targets.map((target) => ({
    destination: target.destination,
    delivery:
      target.delivery === null
        ? null
        : {
            id: target.delivery.id,
            status: target.delivery.status,
            attemptCount: target.delivery.attemptCount,
          },
  })),
});

/**
 * Where a URL is, without what may be secret in it: its scheme, host and
 * port. No path, query, fragment or credentials, any of which may carry
 * a token.
 */
export const originOf = (url: string): string =>
  URL.canParse(url) ? new URL(url).origin : "";

/**
 * Where replaying a delivery would send it, given what routing has for
 * its destination now (`current`, `undefined` when routing has none):
 *
 * - `Follows`: routing has it with the same sender, so the attempt goes to
 *   routing's address (`Deliveries.retarget`); `addressChanged` when that
 *   is not the address its last attempt went to (or, unattempted, the one
 *   it was made with).
 * - `Moved`: routing removed it, or has the other sender take it, so the
 *   attempt would go to the address the delivery had: refused.
 */
export type Recipient =
  | {
      readonly _tag: "Follows";
      readonly url: string;
      readonly addressChanged: boolean;
    }
  | { readonly _tag: "Moved"; readonly reason: MovedReason };

export const recipientOf = (
  delivery: Pick<Delivery, "via" | "url">,
  current: Pick<DeliveryTarget, "via" | "url"> | undefined,
): Recipient =>
  current === undefined
    ? { _tag: "Moved", reason: "removed" }
    : current.via !== delivery.via
      ? { _tag: "Moved", reason: "moved" }
      : {
          _tag: "Follows",
          url: current.url,
          addressChanged: current.url !== delivery.url,
        };

/**
 * What routing has for a destination now, from the policy the host gave:
 * `undefined` when routing has none of that name, and `"unknown"` when
 * the host gave no destinations, so where it goes is not checked.
 */
export const currentOf = (
  policy: ReplayPolicy,
  destination: string,
): DeliveryTarget | undefined | "unknown" =>
  policy.destinations === undefined
    ? "unknown"
    : policy.destinations.find((each) => each.destination === destination);

/**
 * One destination a request replay would go to now, as a person is shown
 * it before confirming: its name, who sends it (`listen`: a machine
 * running `dh listen`), where it is without its path or query, and the
 * delivery the request has there already, if any.
 */
export class ReplayTarget extends Schema.Class<ReplayTarget>(
  "@durablehooks/delivery/ReplayTarget",
)({
  destination: Schema.String,
  via: DeliveryVia,
  origin: Schema.String,
  /**
   * The delivery there was last sent to another address than routing's
   * now (same name, new URL): the replay reaches another handler.
   */
  addressChanged: Schema.Boolean,
  /** `null`: the replay creates the request's first delivery there. */
  delivery: Schema.NullOr(
    Schema.Struct({
      id: DeliveryId,
      ...DeliveryExpectation.fields,
      /**
       * Who sends the delivery, fixed when it was made: when it is not
       * `via` above, routing moved the destination to the other sender
       * since, and the request is refused (`moved`).
       */
      via: DeliveryVia,
      /**
       * When a pending delivery's next attempt is due, if later than now:
       * a retry the replay brings forward.
       */
      nextAttemptAt: Schema.NullOr(Schema.DateTimeUtc),
    }),
  ),
}) {}

/**
 * Why a replay would not be made at all: the request is held, or was
 * never verified and its source enforces now; or a delivery would not
 * follow routing, its destination having moved to the other sender
 * (`moved`) or, for one delivery, been removed (`removed`).
 */
export const ReplayRefusal = Schema.Literals([
  "held",
  "unverified",
  "moved",
  "removed",
]);
export type ReplayRefusal = typeof ReplayRefusal.Type;

/**
 * What replaying a request would do now: where it would go, and whether
 * it would be refused. Nothing is stored to answer it.
 */
export class ReplayPlan extends Schema.Class<ReplayPlan>(
  "@durablehooks/delivery/ReplayPlan",
)({
  /**
   * The version of routing the targets were read from, as the host gave
   * it: what a confirmation sends back (`RequestExpectation`).
   */
  routingVersion: Schema.Int,
  refusal: Schema.NullOr(ReplayRefusal),
  targets: Schema.Array(ReplayTarget),
}) {}

/** A request's replay as it would be at `now`, from what was read. */
/** When a pending delivery's next attempt is due, if later than `now`. */
const dueLater = (delivery: Delivery, now: DateTime.Utc) =>
  delivery.isPending && DateTime.isGreaterThan(delivery.readyAt, now)
    ? delivery.readyAt
    : null;

/**
 * The first of a request's targets whose delivery there would not follow
 * routing, being for the other sender: a request replay reopens it, so
 * would send it to the address it had.
 */
export const firstMoved = (
  targets: ReadonlyArray<Pick<DeliveryTarget, "destination" | "via">>,
  owned: ReadonlyArray<Delivery>,
): Delivery | undefined =>
  targets.flatMap((target) =>
    owned.filter(
      (delivery) =>
        delivery.destination === target.destination &&
        delivery.via !== target.via,
    ),
  )[0];

export const planOf = (input: {
  readonly routingVersion: number;
  readonly request: ReceivedRequestSummary;
  readonly targets: ReadonlyArray<DeliveryTarget>;
  readonly owned: ReadonlyArray<Delivery>;
  readonly policy: ReplayPolicy;
  readonly now: DateTime.Utc;
}): ReplayPlan =>
  new ReplayPlan({
    routingVersion: input.routingVersion,
    refusal: input.request.held
      ? "held"
      : refusedBy(input.request, input.policy) !== undefined
        ? "unverified"
        : firstMoved(input.targets, input.owned) !== undefined
          ? "moved"
          : null,
    targets: input.targets.map((target) => {
      const found = input.owned.find(
        (delivery) => delivery.destination === target.destination,
      );
      return new ReplayTarget({
        destination: target.destination,
        via: target.via,
        origin: originOf(target.url),
        addressChanged:
          found !== undefined &&
          found.via === target.via &&
          found.url !== target.url,
        delivery:
          found === undefined
            ? null
            : {
                id: found.id,
                status: found.status,
                attemptCount: found.attemptCount,
                via: found.via,
                nextAttemptAt: dueLater(found, input.now),
              },
      });
    }),
  });

/**
 * What replaying one delivery would do now, for a person to confirm: who
 * sends it and where (an origin at most), whether that is another address
 * than its last attempt went to, the delivery as it is, and whether it
 * would be refused. Nothing is stored to answer it.
 */
export class DeliveryReplayPlan extends Schema.Class<DeliveryReplayPlan>(
  "@durablehooks/delivery/DeliveryReplayPlan",
)({
  /** What a confirmation sends back (`DeliveryReplayExpectation`). */
  routingVersion: Schema.Int,
  refusal: Schema.NullOr(ReplayRefusal),
  destination: Schema.String,
  /** Who sends it: fixed when it was made. */
  via: DeliveryVia,
  /**
   * Where the replay would go, without path, query or credentials:
   * routing's address now, or, when it is refused for not following
   * routing, the address it had.
   */
  origin: Schema.String,
  /** That is not the address its last attempt went to. */
  addressChanged: Schema.Boolean,
  delivery: Schema.Struct({
    id: DeliveryId,
    ...DeliveryExpectation.fields,
    nextAttemptAt: Schema.NullOr(Schema.DateTimeUtc),
  }),
}) {}

/**
 * One delivery's replay as it would be at `now`: `unverified` is the
 * source refusing its request (`refusedBy`, asked by the caller), and
 * `current` routing's answer for its destination (`currentOf`).
 */
export const deliveryPlanOf = (input: {
  readonly routingVersion: number;
  readonly delivery: Delivery;
  readonly unverified: boolean;
  readonly current: DeliveryTarget | undefined | "unknown";
  readonly now: DateTime.Utc;
}): DeliveryReplayPlan => {
  const { delivery } = input;
  const recipient: Recipient =
    input.current === "unknown"
      ? { _tag: "Follows", url: delivery.url, addressChanged: false }
      : recipientOf(delivery, input.current);
  return new DeliveryReplayPlan({
    routingVersion: input.routingVersion,
    refusal: input.unverified
      ? "unverified"
      : recipient._tag === "Moved"
        ? recipient.reason
        : null,
    destination: delivery.destination,
    via: delivery.via,
    origin: originOf(
      recipient._tag === "Follows" ? recipient.url : delivery.url,
    ),
    addressChanged:
      recipient._tag === "Follows" ? recipient.addressChanged : false,
    delivery: {
      id: delivery.id,
      status: delivery.status,
      attemptCount: delivery.attemptCount,
      nextAttemptAt: dueLater(delivery, input.now),
    },
  });
};
