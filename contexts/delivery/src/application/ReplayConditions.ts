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
 */
import { DateTime, Schema } from "effect";
import {
  type Delivery,
  type DeliveryTarget,
  DeliveryStatus,
  DeliveryVia,
} from "../domain/Delivery.ts";
import { DeliveryId } from "../domain/DeliveryId.ts";
import type { ReceivedRequestSummary } from "../domain/ReceivedRequest.ts";

/**
 * What routing says now of how sources are checked, as far as a replay
 * needs it: the sources whose failed checks are held (`enforce`). Absent
 * or empty: none enforces, as for a host that gives no policy.
 */
export const ReplayPolicy = Schema.Struct({
  enforced: Schema.Array(Schema.String),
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

/** A delivery as a person was shown it: its status and how many attempts. */
export const DeliveryExpectation = Schema.Struct({
  status: DeliveryStatus,
  attemptCount: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
});
export type DeliveryExpectation = typeof DeliveryExpectation.Type;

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
 * the same destinations, none more and none fewer, each with the same
 * delivery in the same state, or still none.
 */
export const firstChanged = (
  targets: ReadonlyArray<Pick<DeliveryTarget, "destination">>,
  owned: ReadonlyArray<Delivery>,
  expected: ReadonlyArray<TargetExpectation>,
): string | undefined => {
  const names = new Set(targets.map((target) => target.destination));
  if (
    names.size !== expected.length ||
    expected.some((each) => !names.has(each.destination))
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
  /** `null`: the replay creates the request's first delivery there. */
  delivery: Schema.NullOr(
    Schema.Struct({
      id: DeliveryId,
      ...DeliveryExpectation.fields,
      /**
       * When a pending delivery's next attempt is due, if later than now:
       * a retry the replay brings forward.
       */
      nextAttemptAt: Schema.NullOr(Schema.DateTimeUtc),
    }),
  ),
}) {}

/** Why a request would not be replayed at all. */
export const ReplayRefusal = Schema.Literals(["held", "unverified"]);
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
        : null,
    targets: input.targets.map((target) => {
      const found = input.owned.find(
        (delivery) => delivery.destination === target.destination,
      );
      return new ReplayTarget({
        destination: target.destination,
        via: target.via,
        origin: originOf(target.url),
        delivery:
          found === undefined
            ? null
            : {
                id: found.id,
                status: found.status,
                attemptCount: found.attemptCount,
                nextAttemptAt:
                  found.isPending &&
                  DateTime.isGreaterThan(found.readyAt, input.now)
                    ? found.readyAt
                    : null,
              },
      });
    }),
  });
