/**
 * The Deliveries screen: each request once per destination it was sent to,
 * newest first, narrowed by state, by destination and by time.
 */
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Chip, Pager } from "../../components/Listing.ts";
import {
  Empty,
  failureOf,
  Loading,
  Problem,
  Response,
  Status,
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
      h.a
        .key(label)
        .attr(
          "href",
          href(
            AppRoute.Deliveries({
              params: route.params,
              search: { ...search, status, before: undefined },
            }),
          ),
        )
        .attr("aria-current", search.status === status ? "true" : undefined)
        .children(
          label,
          // A space of its own, so the link is read "Failed 40".
          count !== undefined && count > 0 && " ",
          count !== undefined &&
            count > 0 &&
            h.span.class("faint").children(Format.compact(count)),
        );

    const row = (delivery: Delivery) =>
      h.tr
        .key(delivery.id)
        .class("link")
        .children(
          h.td.children(
            h.a
              .class("rowlink")
              .attr(
                "href",
                href(
                  AppRoute.Request({
                    params: { environmentId, requestId: delivery.requestId },
                  }),
                ),
              )
              .attr(
                "aria-label",
                `${delivery.status} delivery to ${delivery.destination}`,
              )
              .children(Status(h, delivery.status)),
          ),
          h.td.class("strong").children(delivery.destination),
          h.td
            .class("opt2")
            .children(
              delivery.source !== null &&
                h.span.class("tag").children(delivery.source),
              " ",
              h.span
                .class("mono muted")
                .children(Format.shortId(delivery.requestId)),
            ),
          h.td.children(Response(h, delivery)),
          h.td.class("r muted opt").children(String(delivery.attemptCount)),
          h.td
            .class("r muted opt")
            .children(
              delivery.lastDurationMillis === null
                ? "—"
                : Format.duration(delivery.lastDurationMillis),
            ),
          h.td
            .class("r muted")
            .attr("title", Format.moment(delivery.createdAt))
            .children(Format.ago(now, delivery.createdAt)),
        );

    return h.div.class("page").children(
      h.div
        .class("head")
        .children(
          h.div.children(
            h.h1.children("Deliveries"),
            h.p.children("Each request, once per destination it was sent to."),
          ),
          h.span.class("spacer"),
          search.before === undefined &&
            h.span.class("live").children(h.span.class("pulse"), "Live"),
        ),
      h.div.class("filters").children(
        h.div
          .class("seg")
          .attrs({ role: "group", "aria-label": "State" })
          .children(
            state("All", undefined),
            state("Failed", "failed", day?.failed),
            state("Pending", "pending", day?.pending),
            state("Delivered", "delivered"),
          ),
        h.span.class("spacer"),
        Chip(h, {
          label: "Destination",
          value: search.destination ?? "",
          choices: [
            { value: "", label: "All" },
            ...[...destinations].sort().map((destination) => ({
              value: destination,
              label: destination,
            })),
          ],
          onChange: (destination) =>
            DeliveriesPageMessage.SelectedDestination({ destination }),
        }),
        Chip(h, {
          label: "Created",
          value: search.since,
          choices: Since.Since.literals.map((since) => ({
            value: since,
            label: Since.labels[since],
          })),
          onChange: (since) => DeliveriesPageMessage.SelectedSince({ since }),
          className: "opt2",
        }),
      ),
      h.div.class("tablewrap").children(
        AsyncResult.match(h.queries.page, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value: page }) =>
            page.items.length === 0
              ? narrowed || search.before !== undefined
                ? Empty(h, "No deliveries match", "Try a wider choice above.")
                : Empty(
                    h,
                    "No deliveries yet",
                    "A delivery is made for each destination a request's source is connected to.",
                  )
              : [
                  h.table.children(
                    h.thead.children(
                      h.tr.children(
                        h.th.children("Status"),
                        h.th.children("Destination"),
                        h.th.class("opt2").children("Request"),
                        h.th.children("Response"),
                        h.th.class("r opt").children("Attempts"),
                        h.th.class("r opt").children("Took"),
                        h.th.class("r").children("Created"),
                      ),
                    ),
                    h.tbody.children(page.items.map(row)),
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
