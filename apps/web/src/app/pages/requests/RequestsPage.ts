/**
 * The Requests screen: every webhook the environment received, newest
 * first, narrowed by source, by its verdict, by what became of its
 * deliveries, and by time.
 *
 * Each row is marked with its verdict (verified, held, or failed and
 * delivered anyway; nothing when it was not checked) and as a test event
 * when it is one. A held request has no deliveries, and says it is held
 * where they would be, never "Not routed".
 *
 * A row opens its request in a panel beside the list (`#ui/split`), drawn
 * by the request's own page in its panel layout (`RequestPage`), so the
 * person stays where they were. Which request is open is in the address
 * (`request`), with what narrows the list, so a link opens both, Back
 * closes it, and paging and filters keep it; the list's own read leaves it
 * out, so opening one reads only that request. J and K move to the next
 * and previous row (focusing its link, so Enter opens it, and moving the
 * panel when one is open), and Esc closes the panel, while focus is not in
 * a field.
 *
 * A row is named by its event type when it says one (`invoice.paid`), its
 * method and path faint beside it, and else by its method and path. The
 * list may show up to three paths into each JSON body as columns of their
 * own (`data.object.amount`), chosen with Columns at the end of the filter
 * bar and kept in the address (`columns`, `domain/Columns.ts`), so a link
 * shows them too; the object reads them for the page's rows only.
 */
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import type { RequestListEntry } from "@durablehooks/api/Verdicts";
import { VerificationFilter } from "@durablehooks/delivery/domain/Verification";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Code, Method } from "#ui/code";
import { Page, PageHeader } from "#ui/page";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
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
import { ColumnsControl } from "../../components/Columns.ts";
import { DeliverySummary, failureOf, Problem } from "../../components/Parts.ts";
import { TestMark, VerdictMark } from "../../components/Verification.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import * as Format from "#lib/format";
import * as Columns from "../../domain/Columns.ts";
import * as Since from "../../domain/Since.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { ListRequests } from "../../queries/ListRequests.ts";
import { AppRoute, href } from "../../routes.ts";
import { cn } from "#lib/cn";
import { RequestPage } from "./RequestPage.ts";

const RequestsRoute = AppRoute.subset(["Requests"]);

export const RequestsPageMessage = UiSchema.TaggedEnum({
  /** A row was clicked: its request opens beside the list. */
  ClickedRow: { requestId: RequestId },
  /** Esc, or the panel's close. */
  ClosedRequest: {},
  /** J and K. */
  PressedNext: {},
  PressedPrevious: {},
  SelectedSource: { source: Schema.String },
  SelectedDeliveries: { deliveries: Schema.String },
  SelectedVerification: { verification: Schema.String },
  SelectedSince: { since: Schema.String },
  /** Columns said which paths of the body to show now. */
  ChoseColumns: { columns: Schema.Array(Schema.String) },
});

/**
 * What the list reads for the address: everything that narrows it, and
 * not the request open beside it, so opening one is not a new list and
 * reads only that request.
 */
export const listArgs = (route: typeof RequestsRoute.Type) => {
  const { request: _, columns, ...narrowed } = route.search;
  return {
    environmentId: route.params.environmentId,
    ...narrowed,
    // As read, so an address written differently is the same list.
    columns: Columns.inAddress(Columns.chosen(columns)),
  };
};

/** Each row's link, by its request, for J and K to move focus to. */
const RowRef = Html.ref("RequestRow", "a");

/**
 * The list itself, where focus goes back to when the panel closes and the
 * request's row is not on the page shown (paging keeps a request open).
 */
const ListRef = Html.ref("RequestsList", "table");

const isDeliveriesFilter = Schema.is(DeliveriesFilter);
const isVerificationFilter = Schema.is(VerificationFilter);

const verificationChoices = [
  { value: "", label: "Any" },
  { value: "verified", label: "Verified" },
  { value: "failed", label: "Failed" },
  { value: "none", label: "Not checked" },
];
const isSince = Schema.is(Since.Since);

const deliveriesChoices = [
  { value: "", label: "Any" },
  { value: "failed", label: "Failed" },
  { value: "pending", label: "Pending" },
  { value: "none", label: "Not routed" },
];

/** The rows of the page read, as `#lib/selection` moves through them. */
const rowsOf = (
  page: AsyncResult.AsyncResult<
    { readonly items: ReadonlyArray<RequestListEntry> },
    unknown
  >,
): ReadonlyArray<{ readonly key: RequestId; readonly opens: RequestId }> =>
  AsyncResult.isSuccess(page)
    ? page.value.items.map((item) => ({ key: item.id, opens: item.id }))
    : [];

type Listed = Parameters<typeof rowsOf>[0];

/** The request J (`1`) or K (`-1`) moves to, if there is a row to move to. */
const stepFrom = (
  route: typeof RequestsRoute.Type,
  page: Listed,
  cursor: RequestId | null,
  by: 1 | -1,
): RequestId | undefined => {
  const next = Selection.step(rowsOf(page), route.search.request, cursor, by);
  return next?.opens;
};

/**
 * Moving to a row: its link takes focus, which scrolls it into view and
 * makes Enter open it, and an open panel shows its request instead, in
 * the same step of history.
 */
const moveTo = (route: typeof RequestsRoute.Type, requestId: RequestId) => [
  HtmlCommand.Focus.make({ ref: RowRef.at(requestId) }).pipe(Command.asNoop),
  ...(route.search.request === undefined
    ? []
    : [
        Router.patchSearch(AppRoute, route, { request: requestId }).pipe(
          Command.asNoop,
        ),
      ]),
];

export const RequestsPageNoDeps = Html.component({
  name: "RequestsPage",
  props: Schema.Struct({
    route: RequestsRoute,
    now: Schema.DateTimeUtc,
    /** Where this environment's webhooks are sent, for the panel's cURL. */
    ingest: Schema.String,
    /** Whether the stack runs with sign-in off, for the panel's commands. */
    local: Schema.Boolean,
    /** How fresh the environment's screens are kept (`EnvironmentPage`). */
    freshness: WatchRules.Freshness,
    /** The workspace, whose members the panel names as who replayed. */
    workspaceId: Schema.NullOr(WorkspaceId),
  }),
  // The address is the only copy of what narrows the list and of what is
  // open, and the list itself is the query's result. What is left is the
  // row the person last moved to or opened, which J and K go on from.
  model: Schema.Struct({ cursor: Schema.NullOr(RequestId) }),
  message: RequestsPageMessage,
  queries: {
    page: {
      query: ListRequests,
      args: ({ props }) => listArgs(props.route),
    },
    routing: {
      query: GetRouting,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
  },
}).make({
  init: () => ({ cursor: null }),
  // A new choice starts the list from its newest page, and is worth a step
  // of history: Back undoes it. So is opening a request, and closing it;
  // moving the panel to another row is not, by a key or a click, so Back
  // closes it.
  update: {
    ClickedRow: ($, { requestId }) =>
      $.evolve({ cursor: requestId }).run(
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
    ClosedRequest: ($) => {
      const open = $.props.route.search.request;
      const shown = AsyncResult.isSuccess($.queries.page)
        ? $.queries.page.value.items.some((item) => item.id === open)
        : false;
      return open === undefined
        ? $.model
        : $.evolve({ cursor: open }).run(
            Router.patchSearch(
              AppRoute,
              $.props.route,
              { request: undefined },
              { history: "push" },
            ).pipe(Command.asNoop),
            // Back on its row, so Enter opens it again; or, paged away
            // from it, on the list, never on nothing.
            HtmlCommand.Focus.make({
              ref: shown ? RowRef.at(open) : ListRef,
            }).pipe(Command.asNoop),
          );
    },
    PressedNext: ($) => {
      const next = stepFrom($.props.route, $.queries.page, $.model.cursor, 1);
      return next === undefined
        ? $.model
        : $.evolve({ cursor: next }).run(...moveTo($.props.route, next));
    },
    PressedPrevious: ($) => {
      const next = stepFrom($.props.route, $.queries.page, $.model.cursor, -1);
      return next === undefined
        ? $.model
        : $.evolve({ cursor: next }).run(...moveTo($.props.route, next));
    },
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
    SelectedVerification: ($, { verification }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          {
            verification: isVerificationFilter(verification)
              ? verification
              : undefined,
            before: undefined,
          },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    // Another column is the same list shown differently: the page stays.
    ChoseColumns: ($, { columns }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { columns: Columns.inAddress(Columns.chosen(columns.join(","))) },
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
  subscriptions: ({ props }) => [
    HtmlSubscription.shortcuts([
      { key: "j", message: RequestsPageMessage.PressedNext() },
      { key: "k", message: RequestsPageMessage.PressedPrevious() },
      ...(props.route.search.request === undefined
        ? []
        : [{ key: "Escape", message: RequestsPageMessage.ClosedRequest() }]),
    ]),
  ],
  view: (h, model) => {
    const { route, now, ingest, local, freshness } = h.props;
    const { environmentId } = route.params;
    const { search } = route;
    const open = search.request;
    // With a request open beside it, the list has room for fewer columns.
    const wide = open === undefined;
    const selected = Selection.selected(
      rowsOf(h.queries.page),
      open,
      model.cursor,
    )?.key;
    const narrowed =
      search.source !== undefined ||
      search.deliveries !== undefined ||
      search.verification !== undefined ||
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
    const columns = Columns.chosen(search.columns);

    const row = (item: RequestListEntry) =>
      TableRow(h, {
        link: true,
        selected: open !== undefined && item.id === selected,
      })
        .key(item.id)
        .children(
          TableCell(h).children(
            // Its address opens the list with the request beside it, in a
            // tab of its own too; a plain click opens it here, quietly.
            RowLink(h, {
              href: href(
                AppRoute.Requests({
                  params: route.params,
                  search: { ...search, request: item.id },
                }),
              ),
              current: item.id === open,
            })
              .ref(RowRef.at(item.id))
              .on(
                "click",
                (click) =>
                  opensHere(click)
                    ? RequestsPageMessage.ClickedRow({ requestId: item.id })
                    : undefined,
                { preventDefault: true },
              )
              .children(
                item.eventType === null
                  ? [
                      Method(h).children(item.method),
                      item.query === ""
                        ? item.path
                        : `${item.path}?${item.query}`,
                    ]
                  : [
                      h.span
                        .attr("data-slot", "event-type")
                        .class(cn("font-medium"))
                        .children(item.eventType),
                      // A space of its own, so it is read apart.
                      " ",
                      h.span
                        .class(
                          cn("ml-1 font-mono text-xs text-muted-foreground"),
                        )
                        .children(`${item.method} ${item.path}`),
                    ],
              ),
            (item.verification !== null || item.test) &&
              h.span
                .class(cn("ml-2 inline-flex gap-1 align-middle"))
                .children(
                  VerdictMark(h, item.verification),
                  item.test && TestMark(h),
                ),
          ),
          columns.map((path) => {
            const value = item.fields[path] ?? null;
            return TableCell(h, { class: cn("max-w-48 font-mono text-xs") })
              .key(`column:${path}`)
              .attr("title", value ?? `Nothing at ${path}`)
              .children(
                value ??
                  h.span
                    .class(cn("text-faint-foreground"))
                    .attr("aria-label", "None")
                    .children("–"),
              );
          }),
          TableCell(h, {
            hideBelow: "md",
            class: cn("text-muted-foreground", !wide && "hidden"),
          }).children(Code(h).children(Format.shortId(item.id))),
          TableCell(h).children(
            item.held
              ? Status(h)
                  .attr("title", "Failed verification: not delivered")
                  .children(Dot(h, { tone: "destructive" }), "Not delivered")
              : DeliverySummary(h, item.deliveries),
          ),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground", !wide && "hidden"),
          }).children(Format.bytes(item.bodySize)),
          TableCell(h, { align: "end", class: cn("text-muted-foreground") })
            .attr("title", Format.moment(item.receivedAt))
            .children(Format.ago(now, item.receivedAt)),
        );

    const list = Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Requests",
        description: "Every webhook this environment received, as it arrived.",
      }),
      FilterBar(h).children(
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
          key: "verification",
          props: {
            label: "Verification",
            value: search.verification ?? "",
            choices: verificationChoices,
          },
          onEmit: {
            Picked: ({ value }) =>
              RequestsPageMessage.SelectedVerification({ verification: value }),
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
            defaultValue: "all",
            choices: Since.Since.literals.map((since) => ({
              value: since,
              label: Since.labels[since],
            })),
          },
          onEmit: {
            Picked: ({ value }) =>
              RequestsPageMessage.SelectedSince({ since: value }),
          },
        }),
        FilterActions(h).children(
          ColumnsControl(h, {
            key: "columns",
            props: { chosen: columns },
            onEmit: {
              Chose: ({ columns: chosen }) =>
                RequestsPageMessage.ChoseColumns({ columns: chosen }),
            },
          }),
        ),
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
                  Table(h)
                    .ref(ListRef)
                    .attr("tabindex", "-1")
                    .children(
                      TableHeader(h).children(
                        h.tr.children(
                          TableHead(h).children("Request"),
                          columns.map((path) =>
                            TableHead(h)
                              .key(`column:${path}`)
                              .children(
                                h.code
                                  .class(cn("font-mono text-xs"))
                                  .children(path),
                              ),
                          ),
                          TableHead(h, {
                            hideBelow: "md",
                            class: cn(!wide && "hidden"),
                          }).children("Identifier"),
                          TableHead(h).children("Deliveries"),
                          TableHead(h, {
                            align: "end",
                            hideBelow: "sm",
                            class: cn(!wide && "hidden"),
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
      AsyncResult.isSuccess(h.queries.page) &&
        h.queries.page.value.items.length > 0 &&
        SplitKeys(h),
    );

    return Split(h, { open: open !== undefined }).children(
      SplitList(h, { open: open !== undefined }).children(list),
      open !== undefined &&
        SplitPanel(h, { label: "The request" }).children(
          // Keyed by the request: another row is a fresh panel, with
          // nothing of what was done to the last.
          RequestPage(h, {
            key: open,
            props: {
              route: AppRoute.Request({
                params: { environmentId, requestId: open },
              }),
              now,
              ingest,
              local,
              freshness,
              layout: "panel",
              workspaceId: h.props.workspaceId,
            },
            onEmit: { Closed: () => RequestsPageMessage.ClosedRequest() },
          }),
        ),
    );
  },
});

export const RequestsPage = RequestsPageNoDeps.pipe(
  Component.provide([ListRequests.layer, GetRouting.layer]),
);
