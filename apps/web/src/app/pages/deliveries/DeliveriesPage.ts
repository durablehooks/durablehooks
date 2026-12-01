/**
 * The Deliveries screen: each request once per destination it was sent to,
 * newest first, narrowed by state, by destination and by time.
 *
 * It is where failed deliveries are replayed in bulk: the ones the list's
 * destination and time name, whatever state it shows, once the person has
 * said yes to how many and where.
 */
import {
  countCap,
  type DeliveryCount,
} from "@durablehooks/delivery/application/DeliveryCount";
import type { ReplayedBatch } from "@durablehooks/delivery/application/ReplayedBatch";
import {
  type Delivery,
  DeliveryStatus as Statuses,
} from "@durablehooks/delivery/domain/Delivery";
import type { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { AlertDialog } from "@effect/ui-kit";
import { DateTime, Effect, Layer, Result, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import {
  AlertDialogBackdrop,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogViewport,
} from "#ui/alert-dialog";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { Button, buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import * as Icons from "#ui/icons";
import { Hint } from "#ui/label";
import { Page, PageHeader } from "#ui/page";
import { Loading, State } from "#ui/state";
import {
  RowLink,
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { Filter } from "#ui/filter";
import { FilterBar } from "#ui/filter-bar";
import { Pager } from "#ui/listing";
import {
  DeliveryStatus,
  failureOf,
  Problem,
  Response,
} from "../../components/Parts.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import * as Format from "#lib/format";
import * as DeliveryState from "../../domain/DeliveryState.ts";
import * as Since from "../../domain/Since.ts";
import { CountDeliveries } from "../../queries/CountDeliveries.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { ListDeliveries } from "../../queries/ListDeliveries.ts";
import { DeliveriesTag, RequestTag, unlessPushed } from "../../queries/tags.ts";
import { AppRoute, href } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

const DeliveriesRoute = AppRoute.subset(["Deliveries"]);

export const DeliveriesPageMessage = UiSchema.TaggedEnum({
  SelectedStatus: { status: Schema.String },
  SelectedDestination: { destination: Schema.String },
  SelectedSince: { since: Schema.String },
  ClickedReplayFailed: {},
  CancelledReplayFailed: {},
  ClickedConfirmReplayFailed: {},
  SucceededReplayFailed: { replayed: Schema.Int },
  /** A batch failed after `replayed` deliveries had been replayed. */
  FailedReplayFailed: { replayed: Schema.Int, message: Schema.String },
});

const isSince = Schema.is(Since.Since);
const isStatus = Schema.is(Statuses);

/**
 * Replays every batch a bulk replay has, one after the other: each call is
 * given the last one's `next`, until it is `null`. Gives how many were
 * replayed, and the failure that stopped it, if one did, with how many had
 * been replayed by then.
 */
export const replayEveryBatch = <E>(
  batch: (before: DeliveryId | undefined) => Effect.Effect<ReplayedBatch, E>,
): Effect.Effect<number, { readonly replayed: number; readonly error: E }> =>
  Effect.gen(function* () {
    let replayed = 0;
    let before: DeliveryId | undefined;
    while (true) {
      const result = yield* Effect.result(batch(before));
      if (Result.isFailure(result)) {
        return yield* Effect.fail({ replayed, error: result.failure });
      }
      replayed += result.success.replayed.length;
      if (result.success.next === null) return replayed;
      before = result.success.next;
    }
  });

/**
 * Replays the failed deliveries to `destination` (or to every destination)
 * created in `since`, batch after batch, and says how many. While the page
 * is Live (`pushed`) the replays are pushed to it, and read there in turn,
 * so it invalidates nothing; otherwise the lists, and every request's own
 * page, since it cannot say whose deliveries it replayed.
 */
export class ReplayFailed extends Command.Service<ReplayFailed>()(
  "deliveries/ReplayFailed",
  {
    args: {
      environmentId: EnvironmentId,
      destination: Schema.optional(Schema.String),
      since: Since.Since,
      pushed: Schema.Boolean,
    },
    success: DeliveriesPageMessage,
    invalidates: ({ pushed }) =>
      unlessPushed(pushed, [DeliveriesTag, RequestTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, destination, since }) =>
        Effect.flatMap(DateTime.now, (now) =>
          replayEveryBatch((before) =>
            api.deliveries.replayMatching({
              params: { environmentId },
              payload: {
                status: "failed",
                destination,
                since: Since.start(since, now),
                before,
              },
            }),
          ),
        ).pipe(
          Effect.match({
            onSuccess: (replayed) =>
              DeliveriesPageMessage.SucceededReplayFailed({ replayed }),
            onFailure: ({ replayed, error }) =>
              DeliveriesPageMessage.FailedReplayFailed({
                replayed,
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export const DeliveriesPageNoDeps = Html.component({
  name: "DeliveriesPage",
  props: Schema.Struct({
    route: DeliveriesRoute,
    now: Schema.DateTimeUtc,
    /** How fresh the environment's screens are kept (`EnvironmentPage`). */
    freshness: WatchRules.Freshness,
  }),
  model: Schema.Struct({
    /** The person has asked to replay the failed ones, and not yet answered. */
    confirming: Schema.Boolean,
    /** What the last bulk replay did, until another is asked for. */
    outcome: Schema.NullOr(
      Schema.Struct({
        replayed: Schema.Int,
        error: Schema.NullOr(Schema.String),
      }),
    ),
  }),
  message: DeliveriesPageMessage,
  queries: {
    page: {
      query: ListDeliveries,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        ...props.route.search,
      }),
    },
    routing: {
      query: GetRouting,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    // How many are failed now under the list's own destination and time,
    // whatever state it shows: the count beside "Failed", and how many a
    // bulk replay would replay.
    failed: {
      query: CountDeliveries,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        status: "failed" as const,
        destination: props.route.search.destination,
        since: props.route.search.since,
      }),
    },
    // The count beside "Pending", narrowed the same way.
    pending: {
      query: CountDeliveries,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        status: "pending" as const,
        destination: props.route.search.destination,
        since: props.route.search.since,
      }),
    },
  },
}).make({
  init: () => ({ confirming: false, outcome: null }),
  update: {
    ClickedReplayFailed: ($) => $.evolve({ confirming: true, outcome: null }),
    CancelledReplayFailed: ($) => $.evolve({ confirming: false }),
    ClickedConfirmReplayFailed: ($) =>
      $.model.confirming
        ? $.evolve({ confirming: false }).run(
            ReplayFailed.make({
              environmentId: $.props.route.params.environmentId,
              destination: $.props.route.search.destination,
              since: $.props.route.search.since,
              pushed: WatchRules.pushes($.props.freshness),
            }),
          )
        : $.model,
    SucceededReplayFailed: ($, { replayed }) =>
      $.evolve({ outcome: { replayed, error: null } }),
    FailedReplayFailed: ($, { replayed, message }) =>
      $.evolve({ outcome: { replayed, error: message } }),
    SelectedStatus: ($, { status }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { status: isStatus(status) ? status : undefined, before: undefined },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    SelectedDestination: ($, { destination }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          {
            destination: destination === "" ? undefined : destination,
            before: undefined,
          },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    SelectedSince: ($, { since }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { since: isSince(since) ? since : undefined, before: undefined },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
  },
  head: () => [Head.title("Deliveries")],
  view: (h, model) => {
    const { route, now } = h.props;
    const { environmentId } = route.params;
    const { search } = route;
    const narrowed =
      search.status !== undefined ||
      search.destination !== undefined ||
      search.since !== "all";
    // Each count agrees with the list its link leads to: the same state,
    // destination and time, and the deliveries in it now.
    const failed = AsyncResult.isSuccess(h.queries.failed)
      ? h.queries.failed.value
      : undefined;
    const pending = AsyncResult.isSuccess(h.queries.pending)
      ? h.queries.pending.value
      : undefined;

    const destinations = new Set<string>(
      AsyncResult.isSuccess(h.queries.routing)
        ? Object.keys(h.queries.routing.value.definition.destinations)
        : [],
    );
    if (search.destination !== undefined) destinations.add(search.destination);

    // A state's choice, with how many are in it now when there are any.
    const state = (
      label: string,
      status: Delivery["status"] | "",
      counted?: DeliveryCount,
    ) => ({
      value: status,
      label,
      ...(counted !== undefined && counted.count > 0
        ? { count: Format.capped(counted) }
        : {}),
    });

    const row = (delivery: Delivery) => {
      const state = DeliveryState.of(delivery, now);
      return TableRow(h, { link: true })
        .key(delivery.id)
        .children(
          TableCell(h).children(
            RowLink(h, {
              href: href(
                AppRoute.Request({
                  params: { environmentId, requestId: delivery.requestId },
                }),
              ),
            })
              .attr(
                "aria-label",
                `${DeliveryState.label(state).toLowerCase()} delivery to ${delivery.destination}`,
              )
              .children(DeliveryStatus(h, state, now)),
          ),
          TableCell(h, { class: cn("font-medium") }).children(
            delivery.destination,
          ),
          TableCell(h, { hideBelow: "sm" }).children(
            delivery.source !== null && Badge(h).children(delivery.source),
            " ",
            Code(h, { class: cn("text-muted-foreground") }).children(
              Format.shortId(delivery.requestId),
            ),
          ),
          TableCell(h).children(Response(h, delivery)),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(String(delivery.attemptCount)),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(
            delivery.lastDurationMillis === null
              ? "—"
              : Format.duration(delivery.lastDurationMillis),
          ),
          TableCell(h, { align: "end", class: cn("text-muted-foreground") })
            .attr("title", Format.moment(delivery.createdAt))
            .children(Format.ago(now, delivery.createdAt)),
        );
    };

    // How many failed deliveries a bulk replay would reach: exact up to the
    // count's cap, and "100+" past it. Nothing to replay, no button.
    const failedCount =
      failed === undefined || failed.count === 0 ? null : Format.capped(failed);
    const exact = failed !== undefined && !failed.more;
    const replaying = h.isRunning(ReplayFailed);
    const where =
      search.destination === undefined
        ? "every destination"
        : search.destination;
    const when =
      search.since === "all"
        ? ""
        : `, created in the ${Since.labels[search.since].toLowerCase()}`;

    const replayButton =
      (failedCount !== null || replaying) &&
      Button(h, {
        variant: "outline",
        loading: replaying,
        onPress: DeliveriesPageMessage.ClickedReplayFailed(),
      }).children(
        Icons.Replay(h),
        replaying ? "Replaying…" : `Replay ${failedCount ?? ""} failed`,
      );

    const confirmation = AlertDialog(h, {
      props: { open: model.confirming },
      onEmit: {
        RequestedOpen: () => undefined,
        RequestedClose: () => DeliveriesPageMessage.CancelledReplayFailed(),
        Settled: () => undefined,
      },
      view: (alertDialog) =>
        h.div.children(
          alertDialog.portal(h.dialog)?.children(
            AlertDialogBackdrop(h, alertDialog, {
              class: cn("data-[ending-style]:transition-none"),
            }),
            AlertDialogViewport(h, alertDialog).children(
              AlertDialogPopup(h, alertDialog, {
                size: "sm",
                class: cn("data-[ending-style]:transition-none"),
              }).children(
                AlertDialogHeader(h).children(
                  AlertDialogTitle(h, alertDialog).children(
                    exact
                      ? `Replay ${failedCount ?? ""} failed ${failed.count === 1 ? "delivery" : "deliveries"} to ${where}?`
                      : `Replay every failed delivery to ${where}?`,
                  ),
                  AlertDialogDescription(h, alertDialog).children(
                    exact
                      ? `Each is attempted again now${when}, as another attempt of its own, at the URL its destination has today.`
                      : `More than ${countCap} match${when}. Each is attempted again now, as another attempt of its own, at the URL its destination has today.`,
                  ),
                ),
                AlertDialogFooter(h).children(
                  // Focus starts on the answer that changes nothing.
                  alertDialog
                    .initialFocus(
                      alertDialog.close(
                        h.button.class(buttonVariants({ variant: "outline" })),
                      ),
                    )
                    .children("Cancel"),
                  Button(h, {
                    onPress: DeliveriesPageMessage.ClickedConfirmReplayFailed(),
                  }).children(
                    exact ? `Replay ${failedCount ?? ""}` : "Replay all",
                  ),
                ),
              ),
            ),
          ),
        ),
    });

    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Deliveries",
        description: "Each request, once per destination it was sent to.",
        actions: replayButton,
      }),
      model.outcome !== null &&
        (model.outcome.error === null
          ? Banner(h, { variant: "success" })
              .attr("role", "status")
              .children(
                model.outcome.replayed === 0
                  ? "No failed deliveries were left to replay."
                  : `Replayed ${Format.count(model.outcome.replayed)} failed ${model.outcome.replayed === 1 ? "delivery" : "deliveries"}.`,
              )
          : Hint(h, { tone: "destructive", class: cn("mb-3") })
              .attr("role", "alert")
              .children(
                model.outcome.replayed === 0
                  ? model.outcome.error
                  : `Replayed ${Format.count(model.outcome.replayed)}, then stopped: ${model.outcome.error}`,
              )),
      confirmation,
      FilterBar(h).children(
        Filter(h, {
          key: "status",
          props: {
            label: "State",
            value: search.status ?? "",
            choices: [
              state("All", ""),
              state("Failed", "failed", failed),
              state("Pending", "pending", pending),
              state("Delivered", "delivered"),
            ],
          },
          onEmit: {
            Picked: ({ value }) =>
              DeliveriesPageMessage.SelectedStatus({ status: value }),
          },
        }),
        Filter(h, {
          key: "destination",
          props: {
            label: "Destination",
            value: search.destination ?? "",
            choices: [
              { value: "", label: "All" },
              ...[...destinations].sort().map((destination) => ({
                value: destination,
                label: destination,
              })),
            ],
          },
          onEmit: {
            Picked: ({ value }) =>
              DeliveriesPageMessage.SelectedDestination({
                destination: value,
              }),
          },
        }),
        Filter(h, {
          key: "since",
          props: {
            label: "Created",
            value: search.since,
            defaultValue: "all",
            choices: Since.Since.literals.map((since) => ({
              value: since,
              label: Since.labels[since],
            })),
          },
          onEmit: {
            Picked: ({ value }) =>
              DeliveriesPageMessage.SelectedSince({ since: value }),
          },
        }),
      ),
      TableFrame(h).children(
        AsyncResult.match(h.queries.page, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value: page }) =>
            page.items.length === 0
              ? narrowed || search.before !== undefined
                ? State(h, {
                    title: "No deliveries match",
                    text: "Try a wider choice above.",
                  })
                : State(h, {
                    title: "No deliveries yet",
                    text: "A delivery is made for each destination a request's source is connected to.",
                  })
              : [
                  Table(h).children(
                    TableHeader(h).children(
                      h.tr.children(
                        TableHead(h).children("Status"),
                        TableHead(h).children("Destination"),
                        TableHead(h, { hideBelow: "sm" }).children("Request"),
                        TableHead(h).children("Response"),
                        TableHead(h, {
                          align: "end",
                          hideBelow: "md",
                        }).children("Attempts"),
                        TableHead(h, {
                          align: "end",
                          hideBelow: "md",
                        }).children("Took"),
                        TableHead(h, { align: "end" }).children("Created"),
                      ),
                    ),
                    TableBody(h).children(page.items.map(row)),
                  ),
                  Pager(h, {
                    newest:
                      search.before === undefined
                        ? null
                        : href(
                            AppRoute.Deliveries({
                              params: route.params,
                              search: { ...search, before: undefined },
                            }),
                          ),
                    older:
                      page.next === null
                        ? null
                        : href(
                            AppRoute.Deliveries({
                              params: route.params,
                              search: { ...search, before: page.next },
                            }),
                          ),
                  }),
                ],
        }),
      ),
    );
  },
});

export const DeliveriesPage = DeliveriesPageNoDeps.pipe(
  Component.provide([
    ListDeliveries.layer,
    GetRouting.layer,
    CountDeliveries.layer,
    ReplayFailed.layer,
  ]),
);
