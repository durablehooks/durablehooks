/**
 * The Deliveries screen: each request once per destination it was sent to,
 * newest first, narrowed by state, by destination and by time.
 */
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Code } from "#ui/code";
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
import * as Format from "../../domain/Format.ts";
import * as Since from "../../domain/Since.ts";
import { GetActivity } from "../../queries/GetActivity.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { ListDeliveries } from "../../queries/ListDeliveries.ts";
import { AppRoute, href } from "../../routes.ts";

const DeliveriesRoute = AppRoute.subset(["Deliveries"]);

export const DeliveriesPageMessage = UiSchema.TaggedEnum({
  SelectedDestination: { destination: Schema.String },
  SelectedSince: { since: Schema.String },
});

const isSince = Schema.is(Since.Since);

export const DeliveriesPageNoDeps = Html.component({
  name: "DeliveriesPage",
  props: Schema.Struct({ route: DeliveriesRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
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
  init: () => ({}),
  update: {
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
  view: (h) => {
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

    const row = (delivery: Delivery) =>
      TableRow(h, { link: true })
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
                `${delivery.status} delivery to ${delivery.destination}`,
              )
              .children(DeliveryStatus(h, delivery.status)),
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

    return Page(h).children(
      PageHeader(h, {
        title: "Deliveries",
        description: "Each request, once per destination it was sent to.",
        actions: search.before === undefined && Live(h),
      }),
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
  ]),
);
