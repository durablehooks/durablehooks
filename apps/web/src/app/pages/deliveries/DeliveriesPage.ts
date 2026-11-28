/**
 * The Deliveries screen: each request once per destination it was sent to,
 * newest first, narrowed by state, by destination and by time.
 *
 * It is where failed deliveries are replayed in bulk: the ones the list's
 * destination and time name, whatever state it shows, once the person has
 * said yes to how many and where.
 */
import type { ReplayedBatch } from "@durablehooks/delivery/application/Deliveries";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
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
import { Segmented, SegmentedLink } from "#ui/segmented";
import { Loading, State } from "#ui/state";
import { Live } from "#ui/status";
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
import { Filter } from "../../components/Filter.ts";
import { Filters, Pager } from "../../components/Listing.ts";
import {
  DeliveryStatus,
  failureOf,
  Problem,
  Response,
} from "../../components/Parts.ts";
import * as DeliveryState from "../../domain/DeliveryState.ts";
import * as Format from "../../domain/Format.ts";
import * as Since from "../../domain/Since.ts";
import { GetActivity } from "../../queries/GetActivity.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { ListDeliveries } from "../../queries/ListDeliveries.ts";
import { DeliveriesTag } from "../../queries/tags.ts";
import { AppRoute, href } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

const DeliveriesRoute = AppRoute.subset(["Deliveries"]);

export const DeliveriesPageMessage = UiSchema.TaggedEnum({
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

/**
 * How many failed deliveries the screen reads to say how many a bulk replay
 * would replay: one batch of the API's, and the most a page may hold. Past
 * it, the screen says "100+" rather than a number it does not know.
 */
export const countedFailed = 100;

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
 * created in `since`, batch after batch, and says how many.
 */
export class ReplayFailed extends Command.Service<ReplayFailed>()(
  "deliveries/ReplayFailed",
  {
    args: {
      environmentId: EnvironmentId,
      destination: Schema.optional(Schema.String),
      since: Since.Since,
    },
    success: DeliveriesPageMessage,
    invalidates: () => [DeliveriesTag],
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
  props: Schema.Struct({ route: DeliveriesRoute, now: Schema.DateTimeUtc }),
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
    // The failed deliveries a bulk replay would replay: the list's own
    // destination and time, whatever state it shows.
    failed: {
      query: ListDeliveries,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        status: "failed" as const,
        destination: props.route.search.destination,
        since: props.route.search.since,
        limit: countedFailed,
      }),
    },
    // For the counts beside "Failed" and "Pending".
    day: {
      query: GetActivity,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        window: "24h" as const,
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
            }),
          )
        : $.model,
    SucceededReplayFailed: ($, { replayed }) =>
      $.evolve({ outcome: { replayed, error: null } }),
    FailedReplayFailed: ($, { replayed, message }) =>
      $.evolve({ outcome: { replayed, error: message } }),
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
    const day = AsyncResult.isSuccess(h.queries.day)
      ? h.queries.day.value
      : undefined;

    const destinations = new Set<string>(
      AsyncResult.isSuccess(h.queries.routing)
        ? Object.keys(h.queries.routing.value.definition.destinations)
        : [],
    );
    if (search.destination !== undefined) destinations.add(search.destination);

    const state = (
      label: string,
      status: Delivery["status"] | undefined,
      count?: number,
    ) =>
      SegmentedLink(h, {
        href: href(
          AppRoute.Deliveries({
            params: route.params,
            search: { ...search, status, before: undefined },
          }),
        ),
        current: search.status === status,
      })
        .key(label)
        .children(
          label,
          // A space of its own, so the link is read "Failed 40".
          count !== undefined && count > 0 && " ",
          count !== undefined &&
            count > 0 &&
            h.span
              .class(cn("font-normal text-faint-foreground"))
              .children(Format.compact(count)),
        );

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
          TableCell(h, { class: "font-medium" }).children(delivery.destination),
          TableCell(h, { hideBelow: "sm" }).children(
            delivery.source !== null && Badge(h).children(delivery.source),
            " ",
            Code(h, { class: "text-muted-foreground" }).children(
              Format.shortId(delivery.requestId),
            ),
          ),
          TableCell(h).children(Response(h, delivery)),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: "text-muted-foreground",
          }).children(String(delivery.attemptCount)),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: "text-muted-foreground",
          }).children(
            delivery.lastDurationMillis === null
              ? "—"
              : Format.duration(delivery.lastDurationMillis),
          ),
          TableCell(h, { align: "end", class: "text-muted-foreground" })
            .attr("title", Format.moment(delivery.createdAt))
            .children(Format.ago(now, delivery.createdAt)),
        );
    };

    // How many failed deliveries a bulk replay would reach: exact up to a
    // batch, and "100+" past it. Nothing to replay, no button.
    const failed = AsyncResult.isSuccess(h.queries.failed)
      ? h.queries.failed.value
      : undefined;
    const failedCount =
      failed === undefined || failed.items.length === 0
        ? null
        : failed.next === null
          ? Format.count(failed.items.length)
          : `${countedFailed}+`;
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
              class: "data-[ending-style]:transition-none",
            }),
            AlertDialogViewport(h, alertDialog).children(
              AlertDialogPopup(h, alertDialog, {
                size: "sm",
                class: "data-[ending-style]:transition-none",
              }).children(
                AlertDialogHeader(h).children(
                  AlertDialogTitle(h, alertDialog).children(
                    failed?.next === null
                      ? `Replay ${failedCount ?? ""} failed ${failed.items.length === 1 ? "delivery" : "deliveries"} to ${where}?`
                      : `Replay every failed delivery to ${where}?`,
                  ),
                  AlertDialogDescription(h, alertDialog).children(
                    failed?.next === null
                      ? `Each is attempted again now${when}, as another attempt of its own, at the URL its destination has today.`
                      : `More than ${countedFailed} match${when}. Each is attempted again now, as another attempt of its own, at the URL its destination has today.`,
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
                    failed?.next === null
                      ? `Replay ${failedCount ?? ""}`
                      : "Replay all",
                  ),
                ),
              ),
            ),
          ),
        ),
    });

    return Page(h).children(
      PageHeader(h, {
        title: "Deliveries",
        description: "Each request, once per destination it was sent to.",
        actions: [search.before === undefined && Live(h), replayButton],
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
          : Hint(h, { tone: "destructive", class: "mb-3" })
              .attr("role", "alert")
              .children(
                model.outcome.replayed === 0
                  ? model.outcome.error
                  : `Replayed ${Format.count(model.outcome.replayed)}, then stopped: ${model.outcome.error}`,
              )),
      confirmation,
      Filters(h).children(
        Segmented(h, { label: "State" }).children(
          state("All", undefined),
          state("Failed", "failed", day?.failed),
          state("Pending", "pending", day?.pending),
          state("Delivered", "delivered"),
        ),
        h.span.class(cn("flex-1")),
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
            choices: Since.Since.literals.map((since) => ({
              value: since,
              label: Since.labels[since],
            })),
            hideBelow: "sm",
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
    GetActivity.layer,
    ReplayFailed.layer,
  ]),
);
