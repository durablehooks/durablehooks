/**
 * The Requests screen: every webhook the environment received, newest
 * first, narrowed by source, by what became of its deliveries, and by time.
 */
import {
  DeliveriesFilter,
  type RequestListItem,
} from "@durablehooks/delivery/application/Requests";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Chip, Pager } from "../../components/Listing.ts";
import {
  DeliverySummary,
  Empty,
  failureOf,
  Loading,
  Problem,
} from "../../components/Parts.ts";
import * as Format from "../../domain/Format.ts";
import * as Since from "../../domain/Since.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { ListRequests } from "../../queries/ListRequests.ts";
import { AppRoute, href } from "../../routes.ts";

const RequestsRoute = AppRoute.subset(["Requests"]);

export const RequestsPageMessage = UiSchema.TaggedEnum({
  SelectedSource: { source: Schema.String },
  SelectedDeliveries: { deliveries: Schema.String },
  SelectedSince: { since: Schema.String },
});

const isDeliveriesFilter = Schema.is(DeliveriesFilter);
const isSince = Schema.is(Since.Since);

const deliveriesChoices = [
  { value: "", label: "Any" },
  { value: "failed", label: "Failed" },
  { value: "pending", label: "Pending" },
  { value: "none", label: "Not routed" },
];

export const RequestsPageNoDeps = Html.component({
  name: "RequestsPage",
  props: Schema.Struct({ route: RequestsRoute, now: Schema.DateTimeUtc }),
  // The address is the only copy of what narrows the list, and the list
  // itself is the query's result: there is nothing left to keep.
  model: Schema.Struct({}),
  message: RequestsPageMessage,
  queries: {
    page: {
      query: ListRequests,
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
  },
}).make({
  init: () => ({}),
  // A new choice starts the list from its newest page, and is worth a step
  // of history: Back undoes it.
  update: {
    SelectedSource: ($, { source }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { source: source === "" ? undefined : source, before: undefined },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    SelectedDeliveries: ($, { deliveries }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          {
            deliveries: isDeliveriesFilter(deliveries) ? deliveries : undefined,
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
  head: () => [Head.title("Requests")],
  view: (h) => {
    const { route, now } = h.props;
    const { environmentId } = route.params;
    const { search } = route;
    const narrowed =
      search.source !== undefined ||
      search.deliveries !== undefined ||
      search.since !== "all";

    // The sources routing names, and the one the address names, which may
    // no longer be routed anywhere.
    const sources = new Set<string>(
      AsyncResult.isSuccess(h.queries.routing)
        ? h.queries.routing.value.definition.connections.map(
            (connection) => connection.source,
          )
        : [],
    );
    if (search.source !== undefined) sources.add(search.source);

    const row = (item: RequestListItem) =>
      h.tr
        .key(item.id)
        .class("link")
        .children(
          h.td.children(
            h.a
              .class("rowlink")
              .attr(
                "href",
                href(
                  AppRoute.Request({
                    params: { environmentId, requestId: item.id },
                  }),
                ),
              )
              .children(
                h.span.class("method").children(item.method),
                item.query === "" ? item.path : `${item.path}?${item.query}`,
              ),
          ),
          h.td.class("mono muted opt").children(Format.shortId(item.id)),
          h.td.children(DeliverySummary(h, item.deliveries)),
          h.td.class("r muted opt2").children(Format.bytes(item.bodySize)),
          h.td
            .class("r muted")
            .attr("title", Format.moment(item.receivedAt))
            .children(Format.ago(now, item.receivedAt)),
        );

    return h.div.class("page").children(
      h.div
        .class("head")
        .children(
          h.div.children(
            h.h1.children("Requests"),
            h.p.children(
              "Every webhook this environment received, as it arrived.",
            ),
          ),
          h.span.class("spacer"),
          search.before === undefined &&
            h.span.class("live").children(h.span.class("pulse"), "Live"),
        ),
      h.div.class("filters").children(
        Chip(h, {
          label: "Source",
          value: search.source ?? "",
          choices: [
            { value: "", label: "All" },
            ...[...sources].sort().map((source) => ({
              value: source,
              label: source,
            })),
          ],
          onChange: (source) => RequestsPageMessage.SelectedSource({ source }),
        }),
        Chip(h, {
          label: "Deliveries",
          value: search.deliveries ?? "",
          choices: deliveriesChoices,
          onChange: (deliveries) =>
            RequestsPageMessage.SelectedDeliveries({ deliveries }),
        }),
        Chip(h, {
          label: "Received",
          value: search.since,
          choices: Since.Since.literals.map((since) => ({
            value: since,
            label: Since.labels[since],
          })),
          onChange: (since) => RequestsPageMessage.SelectedSince({ since }),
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
                ? Empty(h, "No requests match", "Try a wider choice above.")
                : Empty(
                    h,
                    "No requests yet",
                    "A webhook sent to this environment's ingest address shows here within a few seconds.",
                  )
              : [
                  h.table.children(
                    h.thead.children(
                      h.tr.children(
                        h.th.children("Request"),
                        h.th.class("opt").children("Identifier"),
                        h.th.children("Deliveries"),
                        h.th.class("r opt2").children("Size"),
                        h.th.class("r").children("Received"),
                      ),
                    ),
                    h.tbody.children(page.items.map(row)),
                  ),
                  Pager(h, {
                    newest:
                      search.before === undefined
                        ? null
                        : href(
                            AppRoute.Requests({
                              params: route.params,
                              search: { ...search, before: undefined },
                            }),
                          ),
                    older:
                      page.next === null
                        ? null
                        : href(
                            AppRoute.Requests({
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

export const RequestsPage = RequestsPageNoDeps.pipe(
  Component.provide([ListRequests.layer, GetRouting.layer]),
);
