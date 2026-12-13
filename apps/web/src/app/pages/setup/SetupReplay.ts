/** Recovery for a single failed delivery. The parent keys this component
 * by delivery ID, so a live update cannot transfer a confirmation to the
 * next webhook. No replay is performed by opening this control.
 *
 * Pressing Replay delivery reads where the replay would go now
 * (`GET .../deliveries/:id/replay`) before asking anything: who sends it
 * and its origin (never a path or query), and whether its destination
 * kept its name and points to another address than its last attempt went
 * to, which the question says, since another handler gets it. A delivery
 * the environment would refuse (never verified under a source that
 * enforces, or whose destination routing removed or moved to or from
 * `dh listen`, so it would go to its old address) is not asked about: the
 * refusal is said instead.
 *
 * It replays only what was shown: the delivery's status and attempts as
 * the environment counts them, and the routing version its recipient was
 * read under, are sent with it. If either changed since (another tab or
 * `dh` replayed it, routing was applied) the environment refuses it,
 * sending nothing, and says so here. A delivery that changed between the
 * press and the read is not asked about either. Focus moves to Cancel
 * when the question opens, so a second Enter on the same button never
 * confirms what the first only asked. */
import { DeliveryReplayPlan } from "@durablehooks/delivery/application/ReplayConditions";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html, HtmlCommand } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import { Code } from "#ui/code";
import { Hint } from "#ui/label";
import * as ReplayWords from "../../domain/ReplayPlan.ts";
import { requestOwn } from "../../queries/GetTimeline.ts";
import { DeliveriesTag } from "../../queries/tags.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

export const ReplayMessage = UiSchema.TaggedEnum({
  ClickedReplay: {},
  Planned: { plan: DeliveryReplayPlan },
  PlanFailed: { message: Schema.String },
  ClickedCancel: {},
  Confirmed: {},
  Replayed: {},
  Failed: { message: Schema.String },
});

const ids = {
  environmentId: EnvironmentId,
  requestId: RequestId,
  deliveryId: DeliveryId,
  /**
   * How many attempts the failed delivery had as shown, as the
   * environment counts them (`Delivery.attemptCount`).
   */
  attempts: Schema.Int,
};

/** Where a replay of the delivery would go now, read for its question. */
export class PlanRetry extends Command.Service<PlanRetry>()("setup/PlanRetry", {
  args: { environmentId: EnvironmentId, deliveryId: DeliveryId },
  success: ReplayMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, deliveryId }) =>
        api.deliveries
          .replayPlan({ params: { environmentId, deliveryId } })
          .pipe(
            Effect.match({
              onSuccess: (plan) => ReplayMessage.Planned({ plan }),
              onFailure: (error) =>
                ReplayMessage.PlanFailed({
                  message: Failure.from(error).message,
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export class RetryDelivery extends Command.Service<RetryDelivery>()(
  "setup/RetryDelivery",
  {
    args: { ...ids, routingVersion: Schema.Int },
    success: ReplayMessage,
    invalidates: ({ environmentId, requestId }) => [
      DeliveriesTag,
      ...requestOwn(environmentId, [requestId]),
    ],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, deliveryId, attempts, routingVersion }) =>
        api.deliveries
          .replay({
            params: { environmentId, deliveryId },
            payload: {
              expect: {
                status: "failed",
                attemptCount: attempts,
                routingVersion,
              },
            },
          })
          .pipe(
            Effect.match({
              onSuccess: () => ReplayMessage.Replayed(),
              onFailure: (error) =>
                ReplayMessage.Failed({ message: Failure.from(error).message }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** The question's Cancel, where focus goes when it opens. */
const CancelRef = Html.ref("SetupReplayCancel", "button");

export const SetupReplayNoDeps = Html.component({
  name: "SetupReplay",
  props: Schema.Struct({ ...ids, destination: Schema.String }),
  model: Schema.Struct({
    /** The attempt count at the press, while reading the recipient. */
    reading: Schema.NullOr(Schema.Int),
    /** The question, while it is asked: what was read, as shown. */
    plan: Schema.NullOr(DeliveryReplayPlan),
    error: Schema.NullOr(Schema.String),
  }),
  message: ReplayMessage,
  restore: false,
}).make({
  init: () => ({ reading: null, plan: null, error: null }),
  update: {
    ClickedReplay: ($) =>
      $.model.reading !== null || $.model.plan !== null
        ? $.model
        : $.evolve({ reading: $.props.attempts, error: null }).run(
            PlanRetry.make({
              environmentId: $.props.environmentId,
              deliveryId: $.props.deliveryId,
            }),
          ),
    // Asked only while it is as shown and would be replayed; otherwise
    // why is said, and nothing is asked.
    Planned: ($, { plan }) => {
      if ($.model.reading === null) return $.model;
      const refused = ReplayWords.deliveryRefusalWords(plan);
      if (refused !== undefined) {
        return $.evolve({ reading: null, error: refused });
      }
      if (
        $.model.reading !== $.props.attempts ||
        !ReplayWords.sameAsShown(plan, {
          status: "failed",
          attemptCount: $.props.attempts,
        })
      ) {
        return $.evolve({
          reading: null,
          error: ReplayWords.changedSinceWords,
        });
      }
      return $.evolve({ reading: null, plan }).run(
        HtmlCommand.Focus.make({ ref: CancelRef.at($.props.deliveryId) }).pipe(
          Command.asNoop,
        ),
      );
    },
    PlanFailed: ($, { message }) => $.evolve({ reading: null, error: message }),
    ClickedCancel: ($) => $.evolve({ plan: null }),
    Confirmed: ($) => {
      const plan = $.model.plan;
      if (plan === null) return $.model;
      const { environmentId, requestId, deliveryId, attempts } = $.props;
      if (
        plan.delivery.id !== deliveryId ||
        plan.delivery.attemptCount !== attempts
      ) {
        return $.evolve({ plan: null, error: ReplayWords.changedSinceWords });
      }
      return $.evolve({ plan: null }).run(
        RetryDelivery.make({
          environmentId,
          requestId,
          deliveryId,
          attempts: plan.delivery.attemptCount,
          routingVersion: plan.routingVersion,
        }),
      );
    },
    Replayed: ($) => $.evolve({ plan: null, error: null }),
    Failed: ($, { message }) => $.evolve({ plan: null, error: message }),
  },
  view: (h, model) => {
    const plan = model.plan;
    return h.div
      .class(cn("mt-3 flex flex-wrap items-center gap-2 text-sm"))
      .attr("data-slot", "replay-failed")
      .children(
        plan !== null &&
          h.p
            .class(cn("basis-full"))
            .attr("data-slot", "replay-question")
            .children(
              "Replay to ",
              Code(h).children(plan.destination),
              " in ",
              Code(h)
                .class(cn("wrap-anywhere"))
                .children(h.props.environmentId),
              "? Sent ",
              plan.via === "listen" ? "via dh listen" : "to ",
              plan.via === "listen"
                ? ""
                : Code(h).class(cn("wrap-anywhere")).children(plan.origin),
              ". Your app may repeat an action.",
            ),
        plan !== null &&
          plan.addressChanged &&
          h.p
            .class(cn("basis-full font-medium text-warning"))
            .attr("data-slot", "address-changed")
            .children(
              `${plan.destination} points to a different address than its last attempt: the replay goes to the new one.`,
            ),
        Button(h, {
          size: "sm",
          loading: model.reading !== null || h.isRunning(RetryDelivery),
          onPress:
            plan !== null
              ? ReplayMessage.Confirmed()
              : ReplayMessage.ClickedReplay(),
        }).children(plan !== null ? "Confirm replay" : "Replay delivery"),
        plan !== null &&
          Button(h, {
            element: h.button.ref(CancelRef.at(h.props.deliveryId)),
            variant: "outline",
            size: "sm",
            onPress: ReplayMessage.ClickedCancel(),
          }).children("Cancel"),
        model.error &&
          Hint(h, { tone: "destructive" })
            .attr("role", "alert")
            .children(model.error),
      );
  },
});
export const SetupReplay = SetupReplayNoDeps.pipe(
  Component.provide([PlanRetry.layer, RetryDelivery.layer]),
);
