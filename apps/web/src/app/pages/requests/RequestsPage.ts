/**
 * The Requests screen: every webhook the environment received, newest
 * first, narrowed by source, by its verdict, by what became of its
 * deliveries, and by time.
 *
 * A row is what it is, how its deliveries stand, and when it arrived.
 * It is marked when its verdict failed and it was delivered anyway
 * (report mode; nothing when it was verified, which is the usual, or not
 * checked) and as a test event when it is one. A held request has no
 * deliveries, and says it is held once, where they would be (`Held`),
 * never "Not routed", and is not marked beside its name. Its identifier and size are the request's own page's, one
 * click away. With none yet, it links to Get started, which connects a
 * source and verifies its first webhook, and says no sentence about it.
 *
 * A row opens its request in a panel beside the list (`#ui/split`), drawn
 * by the request's own page in its panel layout (`RequestPage`), so the
 * person stays where they were. Which request is open is in the address
 * (`request`), with what narrows the list, so a link opens both, Back
 * closes it, and paging and filters keep it; the list's own read leaves it
 * out, so opening one reads only that request. J and K move to the next
 * and previous row (focusing its link, so Enter opens it, and moving the
 * panel when one is open), and Esc closes the panel, only while focus is
 * in the list or the panel and not in a field (`keys`): a key that types
 * a letter is no shortcut anywhere else on the page (WCAG 2.1.4).
 *
 * The search field at the head of the filter bar is the address's `q`, a
 * search of bodies and headers (`SearchQuery.ts` in the delivery context),
 * which the bar's search opens too. The terms it reads as are said back
 * under the bar, and a search the API cannot read says why there. A
 * search reads only so many of the newest requests a call, so a page may
 * be short, or empty, with more to search: it says how many it searched
 * and offers "Search older", which goes on from where it stopped.
 *
 * A row is named by its event type when it says one (`invoice.paid`), its
 * method and path faint beside it, and else by its method and path. The
 * list may show up to three paths into each JSON body as columns of their
 * own (`data.object.amount`), chosen with Columns at the end of the filter
 * bar and kept in the address (`columns`, `domain/Columns.ts`), so a link
 * shows them too; the object reads them for the page's rows only. "Save
 * view", last in the bar, keeps the list as it is narrowed as one of the
 * person's saved views (`components/SaveView.ts`).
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
import * as SearchQuery from "@durablehooks/delivery/domain/SearchQuery";
import { Result } from "effect";
import { buttonVariants } from "#ui/button";
import { Code, Method } from "#ui/code";
import * as Icons from "#ui/icons";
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
import { FilterActions, FilterBar, FilterSearch } from "#ui/filter-bar";
import { TextLink } from "#ui/link";
import { Pager } from "#ui/listing";
import { Split, SplitKeys, SplitList, SplitPanel } from "#ui/split";
import * as Selection from "#lib/selection";
import { ColumnsControl } from "../../components/Columns.ts";
import { SaveViewControl } from "../../components/SaveView.ts";
import { DeliverySummary, failureOf, Problem } from "../../components/Parts.ts";
import { TestMark, VerdictMark } from "../../components/Verification.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import * as Format from "#lib/format";
import * as Columns from "../../domain/Columns.ts";
import * as SavedViews from "../../domain/SavedViews.ts";
import * as Since from "../../domain/Since.ts";
import * as Verdict from "../../domain/Verdict.ts";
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
  /** The panel asked for another request to be opened in its place. */
  OpenedRequest: { requestId: RequestId },
  /** J and K. */
  PressedNext: {},
  PressedPrevious: {},
  SelectedSource: { source: Schema.String },
  SelectedDeliveries: { deliveries: Schema.String },
  SelectedVerification: { verification: Schema.String },
  SelectedSince: { since: Schema.String },
  /** Columns said which paths of the body to show now. */
  ChoseColumns: { columns: Schema.Array(Schema.String) },
  /** The search field was sent. */
  SubmittedSearch: { q: Schema.String },
  /** Focus came into the list or the panel, from elsewhere. */
  EnteredList: {},
  /** Focus left the list and the panel. */
  LeftList: {},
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

/**
 * Whether a row's verdict is marked: one that failed, held or delivered
 * anyway. Verified is the usual, and the Verification filter finds it.
 */
const flagged = (verification: RequestListEntry["verification"]): boolean =>
  Verdict.markOf(verification) !== null &&
  Verdict.markOf(verification) !== "verified";

/**
 * Whether a row is marked beside its name: its verdict is flagged and it
 * is not held, which its Deliveries column says (`Held`) in its place.
 */
const marked = (item: RequestListEntry): boolean =>
  flagged(item.verification) && !item.held;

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

/** A term as a chip says it: what it asks, in a few plain words. */
const termWords = (term: SearchQuery.SearchTerm): string => {
  switch (term._tag) {
    case "Text":
      return `"${term.text}"`;
    case "Field":
      return `${term.path} is ${term.value}`;
    case "Header":
      return `header ${term.name} contains ${term.value}`;
  }
};

/** A term in a sentence, for its tooltip. */
const termMeaning = (term: SearchQuery.SearchTerm): string => {
  switch (term._tag) {
    case "Text":
      return `"${term.text}" anywhere in the body or the headers, any case`;
    case "Field":
      return `The body's field ${term.path} is ${term.value}, as text, a number or true or false`;
    case "Header":
      return `The ${term.name} header contains ${term.value}, any case`;
  }
};

/**
 * A search stopped at its bounds before the oldest request, with less
 * than a page found: there is more to search than to page through.
 */
const stoppedShort = (page: {
  readonly items: ReadonlyArray<{ readonly id: RequestId }>;
  readonly searched?: { readonly until: RequestId | null } | undefined;
}): boolean =>
  page.searched !== undefined &&
  page.searched.until !== null &&
  page.items.at(-1)?.id !== page.searched.until;

/** How many requests a call searched, as a sentence ends. */
const searchedWords = (
  page: { readonly searched?: { readonly rows: number } | undefined },
  before: RequestId | undefined,
): string => {
  const rows = Format.count(page.searched?.rows ?? 0);
  return before === undefined
    ? `the newest ${rows} requests`
    : `${rows} more requests`;
};

export const RequestsPageNoDeps = Html.component({
  name: "RequestsPage",
  props: Schema.Struct({
    route: RequestsRoute,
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
  // The address is the only copy of what narrows the list and of what is
  // open, and the list itself is the query's result. What is left is the
  // row the person last moved to or opened, which J and K go on from, and
  // whether focus is in the list or the panel, where the keys work.
  model: Schema.Struct({
    cursor: Schema.NullOr(RequestId),
    keys: Schema.Boolean,
  }),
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
  init: () => ({ cursor: null, keys: false }),
  // A new choice starts the list from its newest page, and is worth a step
  // of history: Back undoes it. So is opening a request, and closing it;
  // moving the panel to another row is not, by a key or a click, so Back
  // closes it.
  update: {
    // A click is in the list, though a browser may not focus a link it
    // clicks (Safari), so the keys work after it either way.
    ClickedRow: ($, { requestId }) =>
      $.evolve({ cursor: requestId, keys: true }).run(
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
    // A request the panel made (Edit and send) opens in its place, as a
    // step of history: Back returns to the one it was made from.
    OpenedRequest: ($, { requestId }) =>
      $.evolve({ cursor: requestId }).run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { request: requestId },
          { history: "push" },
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
    // Another search is another list, from its newest page.
    SubmittedSearch: ($, { q }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { q: q.trim() === "" ? undefined : q.trim(), before: undefined },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    EnteredList: ($) => ($.model.keys ? $.model : $.evolve({ keys: true })),
    LeftList: ($) => ($.model.keys ? $.evolve({ keys: false }) : $.model),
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
  // Only while focus is in the list or the panel: a letter is typing, or
  // another screen's, anywhere else.
  subscriptions: ({ props, model }) => [
    model.keys &&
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
    const selected = Selection.selected(
      rowsOf(h.queries.page),
      open,
      model.cursor,
    )?.key;
    const q = search.q?.trim() === "" ? undefined : search.q;
    const narrowed =
      q !== undefined ||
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
    // The search as the API will read it, said back under the bar; and,
    // once the API has refused it, why.
    const parsed = q === undefined ? undefined : SearchQuery.parse(q);
    const terms =
      parsed !== undefined && Result.isSuccess(parsed)
        ? parsed.success
        : undefined;
    const failed = AsyncResult.isFailure(h.queries.page)
      ? failureOf(h.queries.page)
      : undefined;
    const refused =
      q !== undefined && failed?.reason === "refused"
        ? failed.message
        : undefined;
    const older = (page: { readonly next: RequestId | null }) =>
      page.next === null
        ? null
        : href(
            AppRoute.Requests({
              params: route.params,
              search: { ...search, before: page.next },
            }),
          );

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
              .attr("data-request", item.id)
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
            (marked(item) || item.test) &&
              h.span
                .class(cn("ml-2 inline-flex gap-1 align-middle"))
                .children(
                  marked(item) && VerdictMark(h, item.verification),
                  item.test && TestMark(h),
                ),
          ),
          columns.map((path) => {
            const value = Columns.cell(path, item.fields[path] ?? null);
            return TableCell(h, {
              class: cn("max-w-48", value.json && "font-mono text-xs"),
            })
              .key(`column:${path}`)
              .attr("title", value.title)
              .children(
                value.empty
                  ? h.span
                      .class(cn("text-faint-foreground"))
                      .attr("aria-label", "None")
                      .children(value.text)
                  : value.faint
                    ? h.span
                        .class(cn("text-faint-foreground"))
                        .children(value.text)
                    : value.text,
              );
          }),
          TableCell(h).children(
            item.held
              ? Status(h)
                  .attr("data-slot", "held")
                  .attr("title", "Failed verification: not delivered")
                  .children(Dot(h, { tone: "destructive" }), "Held")
              : DeliverySummary(h, item.deliveries),
          ),
          TableCell(h, { align: "end", class: cn("text-muted-foreground") })
            .attr("title", Format.moment(item.receivedAt))
            .children(Format.ago(now, item.receivedAt)),
        );

    const list = Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Requests",
      }),
      FilterBar(h).children(
        FilterSearch(h, {
          label: "Search requests, bodies and headers",
          placeholder: "Search bodies and headers: type:invoice.paid, or text",
          value: q,
          clear:
            q === undefined
              ? null
              : href(
                  AppRoute.Requests({
                    params: route.params,
                    search: { ...search, q: undefined, before: undefined },
                  }),
                ),
          onSubmit: (text) => RequestsPageMessage.SubmittedSearch({ q: text }),
        }),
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
          SplitKeys(h, { key: "keys" }),
          ColumnsControl(h, {
            key: "columns",
            props: { chosen: columns },
            onEmit: {
              Chose: ({ columns: chosen }) =>
                RequestsPageMessage.ChoseColumns({ columns: chosen }),
            },
          }),
          SaveViewControl(h, {
            key: "save-view",
            props: {
              environmentId,
              screen: "requests",
              search: SavedViews.searchOf(route),
            },
          }),
        ),
      ),
      // What the search reads as, or why the API could not read it.
      refused !== undefined
        ? h.p
            .attrs({ role: "alert", "data-slot": "search-error" })
            .class(cn("-mt-1 mb-3 text-xs text-destructive"))
            .children(refused)
        : terms !== undefined &&
            h.p
              .attr("data-slot", "search-terms")
              .class(
                cn(
                  "-mt-1 mb-3 flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground",
                ),
              )
              .children(
                "Every one of ",
                terms.map((term, index) =>
                  Code(h)
                    .key(`term:${index}`)
                    .attr("title", termMeaning(term))
                    .children(termWords(term)),
                ),
              ),
      TableFrame(h, { busy: h.queries.page.waiting }).children(
        AsyncResult.match(h.queries.page, {
          onInitial: () => Loading(h, { shape: "table" }),
          onFailure: (failed) =>
            refused !== undefined
              ? State(h, {
                  title: "Nothing was searched",
                  text: "Change the search above.",
                })
              : Problem(h, failureOf(failed)),
          onSuccess: ({ value: page }) =>
            page.items.length === 0
              ? stoppedShort(page)
                ? State(h, {
                    title: `No match in ${searchedWords(page, search.before)}`,
                    action: TextLink(h, { href: older(page) ?? "" })
                      .attr("data-slot", "search-older")
                      .children("Search older"),
                  })
                : narrowed || search.before !== undefined
                  ? State(h, {
                      title: "No requests match",
                      text: "Try a wider choice above.",
                    })
                  : // What is missing, then the way to the first one:
                    // Get started, which connects a source and verifies
                    // what it sends.
                    State(h, {
                      icon: Icons.Inbox(h),
                      title: "No requests yet",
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
                          TableHead(h).children("Deliveries"),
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
                    older: older(page),
                    // A search that stopped short goes on by searching
                    // older requests: the one step on, said once.
                    ...(stoppedShort(page)
                      ? {
                          olderLabel: "Search older",
                          note: `Searched ${searchedWords(page, search.before)}`,
                        }
                      : {}),
                  }),
                ],
        }),
      ),
    );

    // The keys work while focus is anywhere in the list or the panel.
    return Split(h, { open: open !== undefined })
      .on("focusin", ({ within }) =>
        within ? undefined : RequestsPageMessage.EnteredList(),
      )
      .on("focusout", ({ within }) =>
        within ? undefined : RequestsPageMessage.LeftList(),
      )
      .children(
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
                environment: h.props.environment,
                local,
                freshness,
                layout: "panel",
                workspaceId: h.props.workspaceId,
              },
              onEmit: {
                Closed: () => RequestsPageMessage.ClosedRequest(),
                // Edit and send made a request: it opens here in its place.
                Opened: ({ requestId }) =>
                  RequestsPageMessage.OpenedRequest({ requestId }),
              },
            }),
          ),
      );
  },
});

export const RequestsPage = RequestsPageNoDeps.pipe(
  Component.provide([ListRequests.layer, GetRouting.layer]),
);
