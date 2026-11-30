/**
 * The Requests screen: every webhook the environment received, newest
 * first, narrowed by source, by what became of its deliveries, and by time.
 */
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import type { RequestListItem } from "@durablehooks/delivery/application/RequestPage";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Code, Method } from "#ui/code";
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
import { Filter } from "../../components/Filter.ts";
import { Filters, Pager } from "#ui/listing";
import {
  DeliverySummary,
  failureOf,
  Freshness,
  Problem,
} from "../../components/Parts.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import * as Format from "#lib/format";
import * as Since from "../../domain/Since.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { ListRequests } from "../../queries/ListRequests.ts";
import { AppRoute, href } from "../../routes.ts";
import { cn } from "#lib/cn";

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
  props: Schema.Struct({
    route: RequestsRoute,
    now: Schema.DateTimeUtc,
    /** How fresh the environment's screens are kept (`EnvironmentPage`). */
    freshness: WatchRules.Freshness,
  }),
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
      TableRow(h, { link: true })
        .key(item.id)
        .children(
          TableCell(h).children(
            RowLink(h, {
              href: href(
                AppRoute.Request({
                  params: { environmentId, requestId: item.id },
                }),
              ),
            }).children(
              Method(h).children(item.method),
              item.query === "" ? item.path : `${item.path}?${item.query}`,
            ),
          ),
          TableCell(h, {
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(Code(h).children(Format.shortId(item.id))),
          TableCell(h).children(DeliverySummary(h, item.deliveries)),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(Format.bytes(item.bodySize)),
          TableCell(h, { align: "end", class: cn("text-muted-foreground") })
            .attr("title", Format.moment(item.receivedAt))
            .children(Format.ago(now, item.receivedAt)),
        );

    return Page(h).children(
      PageHeader(h, {
        title: "Requests",
        description: "Every webhook this environment received, as it arrived.",
        actions: search.before === undefined && Freshness(h, h.props.freshness),
      }),
      Filters(h).children(
        Filter(h, {
          key: "source",
          props: {
            label: "Source",
            value: search.source ?? "",
            choices: [
              { value: "", label: "All" },
              ...[...sources].sort().map((source) => ({
                value: source,
                label: source,
              })),
            ],
          },
          onEmit: {
            Picked: ({ value }) =>
              RequestsPageMessage.SelectedSource({ source: value }),
          },
        }),
        Filter(h, {
          key: "deliveries",
          props: {
            label: "Deliveries",
            value: search.deliveries ?? "",
            choices: deliveriesChoices,
          },
          onEmit: {
            Picked: ({ value }) =>
              RequestsPageMessage.SelectedDeliveries({ deliveries: value }),
          },
        }),
        Filter(h, {
          key: "since",
          props: {
            label: "Received",
            value: search.since,
            choices: Since.Since.literals.map((since) => ({
              value: since,
              label: Since.labels[since],
            })),
            hideBelow: "sm",
          },
          onEmit: {
            Picked: ({ value }) =>
              RequestsPageMessage.SelectedSince({ since: value }),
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
                    title: "No requests match",
                    text: "Try a wider choice above.",
                  })
                : State(h, {
                    title: "No requests yet",
                    text: "A webhook sent to this environment's ingest address shows here within a few seconds.",
                  })
              : [
                  Table(h).children(
                    TableHeader(h).children(
                      h.tr.children(
                        TableHead(h).children("Request"),
                        TableHead(h, { hideBelow: "md" }).children(
                          "Identifier",
                        ),
                        TableHead(h).children("Deliveries"),
                        TableHead(h, {
                          align: "end",
                          hideBelow: "sm",
                        }).children("Size"),
                        TableHead(h, { align: "end" }).children("Received"),
                      ),
                    ),
                    TableBody(h).children(page.items.map(row)),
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
