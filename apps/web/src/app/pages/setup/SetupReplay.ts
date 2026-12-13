/** Recovery for a single failed delivery. The parent keys this component
 * by delivery ID, so a live update cannot transfer a confirmation to the
 * next webhook. No replay is performed by opening this control.
 *
 * The question says where the replay goes as the service decides it when
 * the attempt is handed out (`Deliveries.retarget`, docs/definition.md):
 * the destination's URL then, or, if routing has dropped the destination
 * or moved it to the other sender, the URL the delivery last had. It
 * names the destination, never a URL.
 *
 * It replays only the failure shown: the delivery's attempts as shown are
 * sent with it, and if another tab or `dh` has replayed it meanwhile the
 * environment refuses it, sending nothing, and says so here. */
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import { Code } from "#ui/code";
import { Hint } from "#ui/label";
import { requestOwn } from "../../queries/GetTimeline.ts";
import { DeliveriesTag } from "../../queries/tags.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

export const ReplayMessage = UiSchema.TaggedEnum({
  ClickedReplay: {},
  ClickedCancel: {},
  Confirmed: {},
  Replayed: {},
  Failed: { message: Schema.String },
});

const ids = {
  environmentId: EnvironmentId,
  requestId: RequestId,
  deliveryId: DeliveryId,
  /** How many attempts the failed delivery had as shown. */
  attempts: Schema.Int,
};
export class RetryDelivery extends Command.Service<RetryDelivery>()(
  "setup/RetryDelivery",
  {
    args: ids,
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
      return ({ environmentId, deliveryId, attempts }) =>
        api.deliveries
          .replay({
            params: { environmentId, deliveryId },
            payload: { expect: { status: "failed", attemptCount: attempts } },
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

export const SetupReplayNoDeps = Html.component({
  name: "SetupReplay",
  props: Schema.Struct({ ...ids, destination: Schema.String }),
  model: Schema.Struct({
    confirm: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: ReplayMessage,
  restore: false,
}).make({
  init: () => ({ confirm: false, error: null }),
  update: {
    ClickedReplay: ($) => $.evolve({ confirm: true, error: null }),
    ClickedCancel: ($) => $.evolve({ confirm: false }),
    Confirmed: ($) => {
      if (!$.model.confirm) return $.model;
      const { environmentId, requestId, deliveryId, attempts } = $.props;
      return $.evolve({ confirm: false }).run(
        RetryDelivery.make({ environmentId, requestId, deliveryId, attempts }),
      );
    },
    Replayed: ($) => $.evolve({ confirm: false, error: null }),
    Failed: ($, { message }) => $.evolve({ confirm: false, error: message }),
  },
  view: (h, model) =>
    h.div
      .class(cn("mt-3 flex flex-wrap items-center gap-2 text-sm"))
      .attr("data-slot", "replay-failed")
      .children(
        model.confirm &&
          h.p
            .class(cn("basis-full"))
            .attr("data-slot", "replay-question")
            .children(
              "Replay to ",
              Code(h).children(h.props.destination),
              " in ",
              Code(h)
                .class(cn("wrap-anywhere"))
                .children(h.props.environmentId),
              "? Sent to its current URL, or its last one if ",
              h.props.destination,
              " was removed or moved to or from dh listen. Your app may repeat an action.",
            ),
        Button(h, {
          size: "sm",
          loading: h.isRunning(RetryDelivery),
          onPress: model.confirm
            ? ReplayMessage.Confirmed()
            : ReplayMessage.ClickedReplay(),
        }).children(model.confirm ? "Confirm replay" : "Replay delivery"),
        model.confirm &&
          Button(h, {
            variant: "outline",
            size: "sm",
            onPress: ReplayMessage.ClickedCancel(),
          }).children("Cancel"),
        model.error &&
          Hint(h, { tone: "destructive" })
            .attr("role", "alert")
            .children(model.error),
      ),
});
export const SetupReplay = SetupReplayNoDeps.pipe(
  Component.provide(RetryDelivery.layer),
);
