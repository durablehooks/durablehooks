/**
 * The Deliveries screen: each request once per destination it was sent to,
 * newest first, narrowed by state, by destination and by time.
 *
 * It is where failed deliveries are replayed in bulk: the ones the list's
 * destination and time name, whatever state it shows, once the person has
 * said yes to how many and where.
 *
 * A row opens its request in a panel beside the list, as a row of
 * Requests does (`RequestsPage.ts`): the request is in the address
 * (`request`), the list's own reads leave it out, and J, K and Esc move
 * and close as they do there, only while focus is in the list or the
 * panel (`keys`). A row is a delivery, so two rows may open
 * the same request; the row last moved to or opened (`cursor`, a
 * delivery and its request) tells them apart, and the panel opens on that
 * delivery. The cursor names its request so the panel stays on it when
 * the list is read again without its row: Replay delivery on a row of
 * Failed takes the row out of the list, and the panel, with what it was
 * doing and where focus was, must not be swapped for another.
 *
 * A row is how the delivery stands, where it went, which request it is,
 * what answered last and how many attempts it took; how long an attempt
 * took is the attempt's own detail, in the panel.
 *
 * "Save view", at the end of the filter bar, keeps the list as it is
 * narrowed as one of the person's saved views (`components/SaveView.ts`).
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
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html";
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
  opensHere,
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
import { FilterActions, FilterBar } from "#ui/filter-bar";
import { Pager } from "#ui/listing";
import { Split, SplitKeys, SplitList, SplitPanel } from "#ui/split";
import * as Selection from "#lib/selection";
import { SaveViewControl } from "../../components/SaveView.ts";
import {
  DeliveryStatus,
  failureOf,
  Problem,
  Response,
} from "../../components/Parts.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import * as Format from "#lib/format";
import * as DeliveryState from "../../domain/DeliveryState.ts";
import * as SavedViews from "../../domain/SavedViews.ts";
import * as Since from "../../domain/Since.ts";
import { CountDeliveries } from "../../queries/CountDeliveries.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { ListDeliveries } from "../../queries/ListDeliveries.ts";
import { DeliveriesTag, RequestTag, unlessPushed } from "../../queries/tags.ts";
import { AppRoute, href } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";
import { RequestPage } from "../requests/RequestPage.ts";

const DeliveriesRoute = AppRoute.subset(["Deliveries"]);

export const DeliveriesPageMessage = UiSchema.TaggedEnum({
  /** A row was clicked: its request opens beside the list. */
  ClickedRow: { deliveryId: DeliveryId, requestId: RequestId },
  /** Esc, or the panel's close. */
  ClosedRequest: {},
  /** The panel asked for another request to be opened in its place. */
  OpenedRequest: { requestId: RequestId },
  /** J and K. */
  PressedNext: {},
  PressedPrevious: {},
  /** Focus came into the list or the panel, from elsewhere. */
  EnteredList: {},
  /** Focus left the list and the panel. */
  LeftList: {},
  SelectedStatus: { status: Schema.String },
  SelectedDestination: { destination: Schema.String },
  SelectedSince: { since: Schema.String },
  ClickedReplayFailed: {},
  CancelledReplayFailed: {},
  ClickedConfirmReplayFailed: {},
  /**
   * Every batch replayed: how many, and how many were left failed because
   * the environment would not replay them (`withheld`: never verified
   * under a source that enforces now; `moved`: their destination was
   * removed from routing or moved to or from `dh listen`).
   */
  SucceededReplayFailed: {
    replayed: Schema.Int,
    withheld: Schema.Int,
    moved: Schema.Int,
  },
  /** A batch failed after `replayed` deliveries had been replayed. */
  FailedReplayFailed: { replayed: Schema.Int, message: Schema.String },
});

const isSince = Schema.is(Since.Since);
const isStatus = Schema.is(Statuses);

/**
 * What the list reads for the address: everything that narrows it, and
 * not the request open beside it, so opening one is not a new list and
 * reads only that request.
 */
export const listArgs = (route: typeof DeliveriesRoute.Type) => {
  const { request: _, ...narrowed } = route.search;
  return { environmentId: route.params.environmentId, ...narrowed };
};

/** Each row's link, by its delivery, for J and K to move focus to. */
const RowRef = Html.ref("DeliveryRow", "a");

/**
 * The list itself, where focus goes back to when the panel closes and no
 * row of the request is on the page shown (paging keeps a request open).
 */
const ListRef = Html.ref("DeliveriesList", "table");

type Listed = AsyncResult.AsyncResult<
  { readonly items: ReadonlyArray<Delivery> },
  unknown
>;

/** The row last moved to or opened, and the request it opens. */
const Cursor = Schema.Struct({ deliveryId: DeliveryId, requestId: RequestId });
type Cursor = typeof Cursor.Type;

const cursorAt = (row: {
  readonly key: DeliveryId;
  readonly opens: RequestId;
}): Cursor => ({ deliveryId: row.key, requestId: row.opens });

/** The rows of the page read, as `#lib/selection` moves through them. */
const rowsOf = (page: Listed) =>
  AsyncResult.isSuccess(page)
    ? page.value.items.map((delivery) => ({
        key: delivery.id,
        opens: delivery.requestId,
      }))
    : [];

/**
 * The delivery the panel shows for `open`: the cursor's, while it is of
 * that request, whether or not its row is still listed; else the first row
 * of the request on the page.
 */
const shownOf = (
  page: Listed,
  open: RequestId | undefined,
  cursor: Cursor | null,
): DeliveryId | undefined =>
  open === undefined
    ? undefined
    : cursor !== null && cursor.requestId === open
      ? cursor.deliveryId
      : Selection.selected(rowsOf(page), open, null)?.key;

/**
 * Moving to a row: its link takes focus, which scrolls it into view and
 * makes Enter open it, and an open panel shows its request instead, in
 * the same step of history.
 */
const moveTo = (
  route: typeof DeliveriesRoute.Type,
  row: { readonly key: DeliveryId; readonly opens: RequestId },
) => [
  HtmlCommand.Focus.make({ ref: RowRef.at(row.key) }).pipe(Command.asNoop),
  ...(route.search.request === undefined
    ? []
    : [
        Router.patchSearch(AppRoute, route, { request: row.opens }).pipe(
          Command.asNoop,
        ),
      ]),
];

/** What every batch of a bulk replay came to, counted. */
export interface ReplayedCounts {
  readonly replayed: number;
  /** Left failed: never verified under a source that enforces now. */
  readonly withheld: number;
  /** Left failed: their destination was removed or moved to the other sender. */
  readonly moved: number;
}

/**
 * Replays every batch a bulk replay has, one after the other: each call is
 * given the last one's `next`, until it is `null`. Gives how many were
 * replayed and how many were left failed, and the failure that stopped
 * it, if one did, with how many had been replayed by then.
 */
export const replayEveryBatch = <E>(
  batch: (before: DeliveryId | undefined) => Effect.Effect<ReplayedBatch, E>,
): Effect.Effect<
  ReplayedCounts,
  { readonly replayed: number; readonly error: E }
> =>
  Effect.gen(function* () {
    let replayed = 0;
    let withheld = 0;
    let moved = 0;
    let before: DeliveryId | undefined;
    while (true) {
      const result = yield* Effect.result(batch(before));
      if (Result.isFailure(result)) {
        return yield* Effect.fail({ replayed, error: result.failure });
      }
      replayed += result.success.replayed.length;
      withheld += result.success.withheld.length;
      moved += result.success.moved.length;
      if (result.success.next === null) return { replayed, withheld, moved };
      before = result.success.next;
    }
  });

/** What a bulk replay that ran to its end says. */
export const replayedWords = (counts: ReplayedCounts): string =>
  [
    counts.replayed === 0 && counts.withheld === 0 && counts.moved === 0
      ? "No failed deliveries were left to replay."
      : `Replayed ${Format.count(counts.replayed)} failed ${counts.replayed === 1 ? "delivery" : "deliveries"}.`,
    counts.withheld === 0
      ? undefined
      : `${Format.count(counts.withheld)} left failed: their source now enforces signature verification and they were never verified.`,
    counts.moved === 0
      ? undefined
      : `${Format.count(counts.moved)} left failed: their destination was removed from routing or moved to or from dh listen, so a replay would reach the old address.`,
  ]
    .filter((line) => line !== undefined)
    .join(" ");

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
            onSuccess: (counts) =>
              DeliveriesPageMessage.SucceededReplayFailed(counts),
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
    /** Where this environment's webhooks are sent, for the panel's cURL. */
    ingest: Schema.String,
    /** The environment's name, which the panel's Replay request names. */
    environment: Schema.String,
    /** Whether the stack runs with sign-in off, for the panel's commands. */
    local: Schema.Boolean,
    /** How fresh the environment's screens are kept (`EnvironmentPage`). */
    freshness: WatchRules.Freshness,
    /** The workspace, whose members the panel names as who replayed. */
    workspaceId: Schema.NullOr(WorkspaceId),
  }),
  model: Schema.Struct({
    /**
     * The row last moved to or opened, which J and K go on from, and the
     * request it opens, so the panel keeps its delivery when the row has
     * left the list.
     */
    cursor: Schema.NullOr(Cursor),
    /** Whether focus is in the list or the panel, where J, K and Esc work. */
    keys: Schema.Boolean,
    /** The person has asked to replay the failed ones, and not yet answered. */
    confirming: Schema.Boolean,
    /** What the last bulk replay did, until another is asked for. */
    outcome: Schema.NullOr(
      Schema.Struct({
        replayed: Schema.Int,
        /** Left failed, the environment refusing them (`ReplayedCounts`). */
        withheld: Schema.Int,
        moved: Schema.Int,
        error: Schema.NullOr(Schema.String),
      }),
    ),
  }),
  message: DeliveriesPageMessage,
  queries: {
    page: {
      query: ListDeliveries,
      args: ({ props }) => listArgs(props.route),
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
      dropPrevious: true,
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
      dropPrevious: true,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        status: "pending" as const,
        destination: props.route.search.destination,
        since: props.route.search.since,
      }),
    },
  },
}).make({
  init: () => ({
    cursor: null,
    keys: false,
    confirming: false,
    outcome: null,
  }),
  update: {
    // Opening a request, and closing it, is a step of history; moving the
    // panel to another row is not, by a key or a click, so Back closes it.
    // A click is in the list, though a browser may not focus a link it
    // clicks (Safari), so the keys work after it either way.
    ClickedRow: ($, { deliveryId, requestId }) =>
      $.evolve({ cursor: { deliveryId, requestId }, keys: true }).run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { request: requestId },
          {
            history:
              $.props.route.search.request === undefined ? "push" : "replace",
          },
        ).pipe(Command.asNoop),
      ),
    // Focus coming in is also where a panel the address opened is first
    // used: its delivery, so far the first row of its request, becomes the
    // cursor's, so a re-read that drops the row leaves the panel on it.
    EnteredList: ($) => {
      const open = $.props.route.search.request;
      const shown = shownOf($.queries.page, open, $.model.cursor);
      const cursor =
        open !== undefined &&
        shown !== undefined &&
        $.model.cursor?.requestId !== open
          ? { deliveryId: shown, requestId: open }
          : $.model.cursor;
      return $.model.keys && cursor === $.model.cursor
        ? $.model
        : $.evolve({ keys: true, cursor });
    },
    LeftList: ($) => ($.model.keys ? $.evolve({ keys: false }) : $.model),
    // A request the panel made (Edit and send) opens in its place, as a
    // step of history: Back returns to the one it was made from.
    OpenedRequest: ($, { requestId }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { request: requestId },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    ClosedRequest: ($) => {
      const open = $.props.route.search.request;
      // The row of the delivery the panel showed, if it is still listed.
      const shown = shownOf($.queries.page, open, $.model.cursor);
      const row = rowsOf($.queries.page).find((each) => each.key === shown);
      return open === undefined
        ? $.model
        : $.evolve({
            cursor: row === undefined ? $.model.cursor : cursorAt(row),
          }).run(
            Router.patchSearch(
              AppRoute,
              $.props.route,
              { request: undefined },
              { history: "push" },
            ).pipe(Command.asNoop),
            // Back on its row, so Enter opens it again; or, paged away
            // from it or replayed out of the list, on the list, never on
            // nothing.
            HtmlCommand.Focus.make({
              ref: row === undefined ? ListRef : RowRef.at(row.key),
            }).pipe(Command.asNoop),
          );
    },
    PressedNext: ($) => {
      const next = Selection.step(
        rowsOf($.queries.page),
        $.props.route.search.request,
        $.model.cursor?.deliveryId ?? null,
        1,
      );
      return next === undefined
        ? $.model
        : $.evolve({ cursor: cursorAt(next) }).run(
            ...moveTo($.props.route, next),
          );
    },
    PressedPrevious: ($) => {
      const next = Selection.step(
        rowsOf($.queries.page),
        $.props.route.search.request,
        $.model.cursor?.deliveryId ?? null,
        -1,
      );
      return next === undefined
        ? $.model
        : $.evolve({ cursor: cursorAt(next) }).run(
            ...moveTo($.props.route, next),
          );
    },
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
    SucceededReplayFailed: ($, { replayed, withheld, moved }) =>
      $.evolve({ outcome: { replayed, withheld, moved, error: null } }),
    FailedReplayFailed: ($, { replayed, message }) =>
      $.evolve({
        outcome: { replayed, withheld: 0, moved: 0, error: message },
      }),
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
  // Only while focus is in the list or the panel, as on Requests.
  subscriptions: ({ props, model }) => [
    model.keys &&
      HtmlSubscription.shortcuts([
        { key: "j", message: DeliveriesPageMessage.PressedNext() },
        { key: "k", message: DeliveriesPageMessage.PressedPrevious() },
        ...(props.route.search.request === undefined
          ? []
          : [
              {
                key: "Escape",
                message: DeliveriesPageMessage.ClosedRequest(),
              },
            ]),
      ]),
  ],
  view: (h, model) => {
    const { route, now, ingest, local, freshness } = h.props;
    const { environmentId } = route.params;
    const { search } = route;
    const open = search.request;
    // With a request open beside it, the list has room for fewer columns.
    const wide = open === undefined;
    // The panel's delivery, and the row marked as it when it is listed.
    const selected = shownOf(h.queries.page, open, model.cursor);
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
      return TableRow(h, { link: true, selected: delivery.id === selected })
        .key(delivery.id)
        .children(
          TableCell(h).children(
            // Its address opens the list with the request beside it, in a
            // tab of its own too; a plain click opens it here, quietly.
            RowLink(h, {
              href: href(
                AppRoute.Deliveries({
                  params: route.params,
                  search: { ...search, request: delivery.requestId },
                }),
              ),
              current: delivery.id === selected,
            })
              .ref(RowRef.at(delivery.id))
              .on(
                "click",
                (click) =>
                  opensHere(click)
                    ? DeliveriesPageMessage.ClickedRow({
                        deliveryId: delivery.id,
                        requestId: delivery.requestId,
                      })
                    : undefined,
                { preventDefault: true },
              )
              .attr(
                "aria-label",
                `${DeliveryState.label(state).toLowerCase()} delivery to ${delivery.destination}`,
              )
              .children(DeliveryStatus(h, state, now)),
          ),
          TableCell(h, { class: cn("font-medium") }).children(
            delivery.destination,
          ),
          TableCell(h, {
            hideBelow: "sm",
            class: cn(!wide && "hidden"),
          }).children(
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
            class: cn("text-muted-foreground", !wide && "hidden"),
          }).children(String(delivery.attemptCount)),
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
    const created =
      search.since === "all"
        ? ""
        : `Created in the ${Since.labels[search.since].toLowerCase()}. `;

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
          alertDialog.portal(h.div)?.children(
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
                    `${exact ? "" : `More than ${countCap} match. `}${created}Each is sent again now, to its destination's current URL.`,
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

    const list = Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Deliveries",
        actions: replayButton,
      }),
      model.outcome !== null &&
        (model.outcome.error === null
          ? // Some left failed is not all done: said as a warning.
            Banner(h, {
              variant:
                model.outcome.withheld + model.outcome.moved === 0
                  ? "success"
                  : "warning",
            })
              .attr("role", "status")
              .children(replayedWords(model.outcome))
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
              state("Cancelled", "cancelled"),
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
        FilterActions(h).children(
          SplitKeys(h, { key: "keys" }),
          SaveViewControl(h, {
            key: "save-view",
            props: {
              environmentId: route.params.environmentId,
              screen: "deliveries",
              search: SavedViews.searchOf(route),
            },
          }),
        ),
      ),
      TableFrame(h, { busy: h.queries.page.waiting }).children(
        AsyncResult.match(h.queries.page, {
          onInitial: () => Loading(h, { shape: "table" }),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value: page }) =>
            page.items.length === 0
              ? narrowed || search.before !== undefined
                ? State(h, {
                    title: "No deliveries match",
                    text: "Try a wider choice above.",
                  })
                : // None ever: nothing was received, or nothing routed,
                  // which Get started connects.
                  State(h, {
                    icon: Icons.Send(h),
                    title: "No deliveries yet",
                    action: h.a
                      .class(buttonVariants({ size: "sm" }))
                      .attr(
                        "href",
                        href(
                          AppRoute.Setup({
                            params: { environmentId },
                          }),
                        ),
                      )
                      .children("Get started"),
                  })
              : [
                  Table(h)
                    .ref(ListRef)
                    .attr("tabindex", "-1")
                    .children(
                      TableHeader(h).children(
                        h.tr.children(
                          TableHead(h).children("Status"),
                          TableHead(h).children("Destination"),
                          TableHead(h, {
                            hideBelow: "sm",
                            class: cn(!wide && "hidden"),
                          }).children("Request"),
                          TableHead(h).children("Response"),
                          TableHead(h, {
                            align: "end",
                            hideBelow: "md",
                            class: cn(!wide && "hidden"),
                          }).children("Attempts"),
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

    // The keys work while focus is anywhere in the list or the panel.
    return Split(h, { open: open !== undefined })
      .on("focusin", ({ within }) =>
        within ? undefined : DeliveriesPageMessage.EnteredList(),
      )
      .on("focusout", ({ within }) =>
        within ? undefined : DeliveriesPageMessage.LeftList(),
      )
      .children(
        SplitList(h, { open: open !== undefined }).children(list),
        open !== undefined &&
          SplitPanel(h, { label: "The request" }).children(
            // Keyed by the row: another request, or another delivery of
            // this one, is a fresh panel, opened on that row's delivery.
            // The same delivery read again without its row is not
            // (`shownOf`).
            RequestPage(h, {
              key: `${open}:${selected ?? ""}`,
              props: {
                route: AppRoute.Request({
                  params: { environmentId, requestId: open },
                }),
                delivery: selected,
                now,
                ingest,
                environment: h.props.environment,
                local,
                freshness,
                layout: "panel",
                workspaceId: h.props.workspaceId,
              },
              onEmit: {
                Closed: () => DeliveriesPageMessage.ClosedRequest(),
                // Edit and send made a request: it opens here in its place.
                Opened: ({ requestId }) =>
                  DeliveriesPageMessage.OpenedRequest({ requestId }),
              },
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
