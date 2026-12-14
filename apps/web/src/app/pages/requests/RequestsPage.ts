/**
 * The Activity screen (the Requests route, `/env/:id/requests`, whose
 * address is kept for every link and saved view already made): every
 * webhook the environment received, newest first, narrowed by source, by
 * its verdict, by what became of its deliveries, and by time. It is where
 * the dashboard opens an environment (`HomePage`, the switchers).
 *
 * Its head offers the environment's capture URL
 * (`components/CaptureAddress.ts`): a source routing gives no handler or
 * check, chosen as `dh inbox` chooses it, to post to before anything is
 * set up. It is marked **Capture only**, since what is sent there is kept
 * and shown and goes nowhere. With nothing received yet, the list is
 * that URL's `curl`, for JSON and for text, and the way to connect a
 * provider, and no filters: there is nothing to narrow.
 *
 * A row is what it is, its marks, its status and when it arrived. It is
 * marked when its verdict failed and it was delivered anyway (report
 * mode; nothing when it was verified, which is the usual, or not checked)
 * and as a test event when it is one, the marks kept whole however long
 * its path. Its status is one of four: **Captured** (kept, no handler:
 * routing sent it nowhere), **Held** (failed its check, sent nowhere,
 * and not marked beside its name), or how its deliveries stand, failed,
 * pending or delivered. Its identifier and size are the request's own
 * page's, one click away. Below `md` a row keeps its name, marks, status
 * and time, and the payload columns move under its name.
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
 * The search field at the head of the filter bar is the screen's one
 * search: the bar over the screens has none here, and ⌘K or Ctrl+K puts
 * focus in this one instead. A request's or a delivery's identifier
 * opens its request beside the list (`FindRequest`, as the bar does);
 * anything else is the address's `q`, a search of bodies and headers
 * (`SearchQuery.ts` in the delivery context), which the bar's search on
 * other screens opens too. The terms it reads as are said back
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
import * as AgentPrompt from "../../domain/AgentPrompt.ts";
import { CopyButton } from "../../components/CopyButton.ts";
import { EventVolume } from "./EventVolume.ts";
import { RequestOrigin } from "@durablehooks/delivery/domain/RequestOrigin";
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import * as CaptureSource from "@durablehooks/routing/domain/CaptureSource";
import type { RequestListEntry } from "@durablehooks/api/Verdicts";
import { VerificationFilter } from "@durablehooks/delivery/domain/Verification";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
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
import {
  FilterActions,
  FilterBar,
  FilterSearch,
  filterSearchRef,
} from "#ui/filter-bar";
import { TextLink } from "#ui/link";
import { Pager } from "#ui/listing";
import { Split, SplitKeys, SplitList, SplitPanel } from "#ui/split";
import * as Selection from "#lib/selection";
import { Address } from "@durablehooks/api/GuestInbox";
import { KeepInbox } from "../../components/KeepInbox.ts";
import { ActivitySwitch } from "../../components/ActivitySwitch.ts";
import {
  CaptureAddress,
  captureCommands,
  captureOf,
} from "../../components/CaptureAddress.ts";
import { CliCommands } from "../../components/CliCommands.ts";
import { ColumnsControl } from "../../components/Columns.ts";
import { Copyable } from "../../components/Copyable.ts";
import { requestOf } from "../../components/EnvironmentShell.ts";
import { SaveViewControl } from "../../components/SaveView.ts";
import { BrandMark } from "#ui/brand";
import * as DeliveryState from "../../domain/DeliveryState.ts";
import {
  DeliveryStatus,
  Response,
  DeliverySummary,
  failureOf,
  Problem,
} from "../../components/Parts.ts";
import { TestMark, VerdictMark } from "../../components/Verification.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import * as Format from "#lib/format";
import * as Columns from "../../domain/Columns.ts";
import * as Identifier from "../../domain/Identifier.ts";
import * as RoutingCommands from "../../domain/RoutingCommands.ts";
import * as SavedViews from "../../domain/SavedViews.ts";
import * as Since from "../../domain/Since.ts";
import * as Verdict from "../../domain/Verdict.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { GetSources } from "../../queries/GetSources.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import { ListRequests } from "../../queries/ListRequests.ts";
import { AppRoute, href, sendingHref } from "../../routes.ts";
import { cn } from "#lib/cn";
import { SetupTarget } from "../setup/SetupTarget.ts";
import { setupLink } from "../setup/ProviderPicker.ts";
import { Sending, subscribersOf } from "./Sending.ts";
import { RequestPage } from "./RequestPage.ts";

const RequestsRoute = AppRoute.subset(["Requests"]);

export const RequestsPageMessage = UiSchema.TaggedEnum({
  /** A row was clicked: its request opens beside the list. */
  ClickedRow: { requestId: RequestId },
  /** Esc, or the panel's close. */
  ClosedRequest: {},
  PreferredCapture: { address: Address },
  /** The panel asked for another request to be opened in its place. */
  OpenedRequest: { requestId: RequestId },
  /** J and K. */
  PressedNext: {},
  PressedPrevious: {},
  SelectedOrigin: { origin: Schema.String },
  SelectedSource: { source: Schema.String },
  SelectedDeliveries: { deliveries: Schema.String },
  SelectedVerification: { verification: Schema.String },
  SelectedSince: { since: Schema.String },
  /** Columns said which paths of the body to show now. */
  ChoseColumns: { columns: Schema.Array(Schema.String) },
  /** The search field was sent. */
  SubmittedSearch: { q: Schema.String },
  /** ⌘K or Ctrl+K, from anywhere on the screen. */
  PressedSearch: {},
  /** An identifier sent to the search led to this request. */
  SucceededFind: { requestId: RequestId },
  FailedFind: { message: Schema.String },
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
 * Opens the request an identifier sent to the search leads to, as the
 * bar's search does on the other screens (`requestOf`).
 */
export class FindRequest extends Command.Service<FindRequest>()(
  "requests/FindFromList",
  {
    args: {
      environmentId: EnvironmentId,
      id: Identifier.Identifier,
    },
    success: RequestsPageMessage,
    mode: "switch",
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, id }) =>
        requestOf(api, environmentId, id).pipe(
          Effect.match({
            onSuccess: (requestId) =>
              RequestsPageMessage.SucceededFind({ requestId }),
            onFailure: (message) => RequestsPageMessage.FailedFind({ message }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** The search field, which ⌘K focuses. */
const SearchRef = filterSearchRef("RequestsSearch");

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

// `none` is every request given no delivery: a held one as well as a
// captured one, so it is said as what it asks, not as **Captured**.
const deliveriesChoices = [
  { value: "", label: "Any" },
  { value: "failed", label: "Failed" },
  { value: "pending", label: "Pending" },
  { value: "none", label: "No deliveries" },
];

/**
 * The sources the Source filter offers: each name routing gives a meaning
 * to, each a webhook came from in the last day (`sources`, which counts
 * captured ones too), each a row on the page names, and the one the
 * address names. Only names, as ingest read them off the first segment of
 * a path: never a body, a header or what was typed.
 */
export const sourceChoices = (input: {
  readonly routing: AppliedRouting | undefined;
  readonly seen: ReadonlyArray<string>;
  readonly rows: ReadonlyArray<{ readonly source: string | null }>;
  readonly chosen: string | undefined;
}): ReadonlyArray<string> => {
  const names = new Set<string>(input.seen);
  if (input.routing !== undefined) {
    for (const [name, destination] of Object.entries(
      input.routing.definition.destinations,
    )) {
      if (destination.events) names.add("@" + name.split(".")[0]);
    }
    for (const name of CaptureSource.takenIn(input.routing.definition)) {
      names.add(name);
    }
  }
  for (const row of input.rows) {
    if (row.source !== null) names.add(row.source);
  }
  if (input.chosen !== undefined) names.add(input.chosen);
  return [...names].sort();
};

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
    /**
     * The same, only once the API has said where ingest is and the
     * environment is found: the capture URL is built on it, and is not
     * shown without it.
     */
    capture: Schema.NullOr(Schema.String),
    singleEnvironment: Schema.optional(Schema.Boolean),
    localWorkspace: Schema.optional(WorkspaceId),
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
    preferred: Schema.NullOr(Address),
    cursor: Schema.NullOr(RequestId),
    keys: Schema.Boolean,
    /** What the search said of the identifier it was last sent. */
    findError: Schema.NullOr(Schema.String),
  }),
  message: RequestsPageMessage,
  queries: {
    page: {
      query: ListRequests,
      args: ({ props }) => listArgs(props.route),
    },
    // The capture URL is chosen from it: never from another
    // environment's routing kept while this one's is read.
    routing: {
      query: GetRouting,
      dropPrevious: true,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    // The sources webhooks came from lately, for the Source filter: a
    // captured one is named nowhere in routing.
    seen: {
      query: GetSources,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
  },
}).make({
  init: () => ({ preferred: null, cursor: null, keys: false, findError: null }),
  // A new choice starts the list from its newest page, and is worth a step
  // of history: Back undoes it. So is opening a request, and closing it;
  // moving the panel to another row is not, by a key or a click, so Back
  // closes it.
  update: {
    PreferredCapture: ($, { address }) => $.evolve({ preferred: address }),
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
    SelectedOrigin: ($, { origin }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          {
            origin: Schema.is(RequestOrigin)(origin) ? origin : undefined,
            verification:
              origin === "outgoing"
                ? undefined
                : $.props.route.search.verification,
            before: undefined,
            source: undefined,
          },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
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
    // An identifier finds its request; anything else is another search,
    // another list, from its newest page.
    SubmittedSearch: ($, { q }) => {
      const id = Identifier.read(q);
      return id !== undefined
        ? $.evolve({ findError: null }).run(
            FindRequest.make({
              environmentId: $.props.route.params.environmentId,
              id,
            }),
          )
        : $.evolve({ findError: null }).run(
            Router.patchSearch(
              AppRoute,
              $.props.route,
              { q: q.trim() === "" ? undefined : q.trim(), before: undefined },
              { history: "push" },
            ).pipe(Command.asNoop),
          );
    },
    PressedSearch: ($) =>
      $.run(HtmlCommand.Focus.make({ ref: SearchRef }).pipe(Command.asNoop)),
    // Beside the list, as a row of it opens, so J and K go on from it;
    // and focus leaves the field for its row (or the list, when it is on
    // another page), so Esc closes it and J and K move on from it.
    SucceededFind: ($, { requestId }) => {
      const shown = AsyncResult.isSuccess($.queries.page)
        ? $.queries.page.value.items.some((item) => item.id === requestId)
        : false;
      return $.evolve({ cursor: requestId, findError: null }).run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { request: requestId },
          { history: "push" },
        ).pipe(Command.asNoop),
        HtmlCommand.Focus.make({
          ref: shown ? RowRef.at(requestId) : ListRef,
        }).pipe(Command.asNoop),
      );
    },
    FailedFind: ($, { message }) => $.evolve({ findError: message }),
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
  head: ({ props }) => [
    Head.title(
      props.route.search.origin === "outgoing"
        ? "Outgoing events"
        : props.route.search.origin
          ? "Incoming events"
          : "Activity",
    ),
  ],
  // ⌘K or Ctrl+K wherever focus is, a field included: it types nothing.
  // The letters only while focus is in the list or the panel: a letter is
  // typing, or another screen's, anywhere else. Esc closes an open request
  // wherever focus is but in a field, where it is the field's own (a search
  // field clears), or a dialog, which takes it first: it types nothing, and
  // focus may be on nothing at all, as when a phone's list is hidden under
  // the request its row opened.
  subscriptions: ({ props, model }) => [
    HtmlSubscription.shortcuts([
      {
        key: "k",
        mod: true,
        whileTyping: true,
        message: RequestsPageMessage.PressedSearch(),
      },
      ...(model.keys
        ? [
            { key: "j", message: RequestsPageMessage.PressedNext() },
            { key: "k", message: RequestsPageMessage.PressedPrevious() },
          ]
        : []),
      ...(props.route.search.request === undefined
        ? []
        : [{ key: "Escape", message: RequestsPageMessage.ClosedRequest() }]),
    ]),
  ],
  view: (h, model) => {
    const { route, now, ingest, local, freshness } = h.props;
    const { environmentId } = route.params;
    const { search } = route;
    const sending = search.origin === "outgoing";
    const open = search.request;
    // With a request open beside it, the list has room for fewer columns.
    const selected = Selection.selected(
      rowsOf(h.queries.page),
      open,
      model.cursor,
    )?.key;
    const q = search.q?.trim() === "" ? undefined : search.q;
    const narrowed =
      search.origin === "sender" ||
      search.origin === "test" ||
      q !== undefined ||
      search.source !== undefined ||
      search.deliveries !== undefined ||
      search.verification !== undefined ||
      search.since !== "all";

    const sources = sourceChoices({
      routing: AsyncResult.isSuccess(h.queries.routing)
        ? h.queries.routing.value
        : undefined,
      seen: AsyncResult.isSuccess(h.queries.seen)
        ? h.queries.seen.value.sources.map((source) => source.name)
        : [],
      rows: AsyncResult.isSuccess(h.queries.page)
        ? h.queries.page.value.items
        : [],
      chosen: search.source,
    });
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

    const status = (item: RequestListEntry) =>
      item.source?.startsWith("@") &&
      Object.values(item.deliveries).every((count) => count === 0)
        ? Status(h).children("No subscribers")
        : item.held
          ? Status(h)
              .attr("data-slot", "held")
              .attr("title", "Failed verification: not delivered")
              .children(Dot(h, { tone: "destructive" }), "Held")
          : item.singleDelivery
            ? DeliveryStatus(h, DeliveryState.of(item.singleDelivery, now), now)
            : DeliverySummary(h, item.deliveries, { brief: true });
    const received = (item: RequestListEntry) =>
      h.span
        .attr("title", Format.moment(item.receivedAt))
        .children(Format.ago(now, item.receivedAt));
    const description = (item: RequestListEntry, path: string) =>
      item.source?.startsWith("@")
        ? "Outgoing to " + item.source.slice(1)
        : item.method + " " + path;
    const where = (item: RequestListEntry) =>
      item.query === "" ? item.path : `${item.path}?${item.query}`;

    // Two layouts of one row, chosen by the list's own width (`@2xl`), not
    // the window's: a request open beside it narrows it as a phone does.
    // Wide, a dense table: the name with its path faint beside it, a cell
    // per chosen field, the status and the time. Narrow, the first cell
    // holds it all, stacked: the name, its marks and the time; the method
    // and path, and the status; then each chosen field, wrapping, so none
    // is cut away. The other cells are hidden then (and the copies here
    // when wide), so a reader meets each once.
    const row = (item: RequestListEntry) =>
      TableRow(h, {
        link: true,
        selected: open !== undefined && item.id === selected,
      })
        .key(item.id)
        .children(
          // It takes the room the others leave, and cuts its name short
          // before a mark is pushed out of sight. The cell's own narrow cap
          // (`max-md:max-w-48`) would hold it wider than a phone leaves.
          TableCell(h, {
            class: cn(
              "w-full max-w-0 max-md:max-w-0 @max-2xl:h-auto @max-2xl:py-2 @max-2xl:pr-4",
            ),
          }).children(
            h.div.class(cn("flex min-w-0 items-center gap-2")).children(
              item.source &&
                !item.source.startsWith("@") &&
                BrandMark(h, {
                  name: item.verification?.scheme ?? item.source,
                  title: item.source,
                  size: "sm",
                }),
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
                class: cn("min-w-0 truncate"),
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
                        Method(h, { class: cn("mr-1") }).children(item.method),
                        // A space of its own, so it is read apart.
                        " ",
                        where(item),
                      ]
                    : [
                        h.span
                          .attr("data-slot", "event-type")
                          .class(cn("font-medium"))
                          .children(item.eventType),
                        // Beside the name when wide; on a line of its own
                        // under it when narrow, below.
                        h.span.class(cn("@max-2xl:hidden")).children(
                          // A space of its own, so it is read apart.
                          " ",
                          h.span
                            .class(
                              cn(
                                "ml-1 font-mono text-xs text-muted-foreground",
                              ),
                            )
                            .children(description(item, item.path)),
                        ),
                      ],
                ),
              (marked(item) || item.test) &&
                h.span
                  .class(cn("inline-flex shrink-0 gap-1"))
                  .children(
                    marked(item) && VerdictMark(h, item.verification),
                    item.test && TestMark(h),
                  ),
              h.span
                .attr("data-slot", "row-received")
                .class(
                  cn(
                    "ml-auto shrink-0 pl-1 text-xs text-muted-foreground @2xl:hidden",
                  ),
                )
                .children(received(item)),
            ),
            h.div
              .attr("data-slot", "row-meta")
              .class(
                cn(
                  "mt-0.5 flex min-w-0 items-center gap-3 text-xs @2xl:hidden",
                ),
              )
              .children(
                h.span
                  .class(
                    cn(
                      "min-w-0 flex-1 truncate font-mono text-muted-foreground",
                    ),
                  )
                  .children(
                    item.eventType === null
                      ? null
                      : description(item, where(item)),
                  ),
                h.span.class(cn("shrink-0")).children(status(item)),
              ),
            columns.length > 0 &&
              h.dl
                .attr("data-slot", "row-columns")
                .class(
                  cn(
                    "mt-0.5 flex min-w-0 flex-wrap gap-x-3 font-mono text-2xs @2xl:hidden",
                  ),
                )
                .children(
                  columns.map((path) => {
                    const value = Columns.cell(path, item.fields[path] ?? null);
                    return h.div
                      .key(`field:${path}`)
                      .class(cn("flex max-w-full min-w-0 gap-1"))
                      .attr("title", value.title)
                      .children(
                        h.dt
                          .class(cn("shrink-0 text-muted-foreground"))
                          .children(path),
                        h.dd
                          .class(
                            cn(
                              "min-w-0 truncate",
                              (value.empty || value.faint) &&
                                "text-faint-foreground",
                            ),
                          )
                          .attr("aria-label", value.empty ? "None" : undefined)
                          .children(value.text),
                      );
                  }),
                ),
          ),
          columns.map((path) => {
            const value = Columns.cell(path, item.fields[path] ?? null);
            return TableCell(h, {
              class: cn(
                "max-w-40 @max-2xl:hidden",
                value.json && "font-mono text-xs",
              ),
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
          columns.length === 0 && [
            TableCell(h, { class: cn("@max-4xl:hidden max-w-36") }).children(
              item.singleDelivery?.destination ?? "—",
            ),
            TableCell(h, { class: cn("@max-4xl:hidden") }).children(
              item.singleDelivery ? Response(h, item.singleDelivery) : "—",
            ),
            TableCell(h, {
              class: cn("@max-5xl:hidden tabular-nums"),
            }).children(
              item.singleDelivery?.lastDurationMillis == null
                ? "—"
                : Format.duration(item.singleDelivery.lastDurationMillis),
            ),
          ],
          TableCell(h, { class: cn("max-w-none @max-2xl:hidden") }).children(
            status(item),
          ),
          TableCell(h, {
            align: "end",
            class: cn("max-w-none text-muted-foreground @max-2xl:hidden"),
          }).children(received(item)),
        );

    const capture = captureOf(
      h.props.capture,
      h.queries.routing,
      model.preferred,
    );
    const target = { signIn: !local, environmentId };
    // A handler needs no preset. Guided setup is a separate choice.
    const setup = setupLink(environmentId, "provider", "other");
    // Nothing received, and nothing narrowed: no list to narrow either.
    const fresh =
      AsyncResult.isSuccess(h.queries.page) &&
      h.queries.page.value.items.length === 0 &&
      !narrowed &&
      search.before === undefined;

    /**
     * The empty list: an invitation to send to the capture URL, said once
     * (the head leaves it out), what becomes of what is sent, a `curl` to
     * send one, the way to connect a provider instead, and the same URL
     * from the terminal.
     */
    const definition = AsyncResult.isSuccess(h.queries.routing)
      ? h.queries.routing.value.definition
      : undefined;
    const subscribersOnly =
      definition !== undefined &&
      definition.connections.length === 0 &&
      Object.keys(definition.sources ?? {}).length === 0 &&
      Object.values(definition.destinations).some(
        (d) => d.events !== undefined,
      );
    const firstWebhook = () =>
      h.div
        .attr("data-slot", "first-webhook")
        .class(cn("px-6 py-9 max-md:px-4 max-md:py-6"))
        .children(
          h.div
            .class(
              cn(
                "mx-auto grid max-w-2xl gap-5 rounded-xl border bg-card p-7 shadow-sm max-md:p-4",
              ),
            )
            .children(
              subscribersOnly &&
                h.div
                  .class(
                    cn(
                      "flex flex-wrap items-center justify-between gap-2 border-b pb-4",
                    ),
                  )
                  .children(
                    h.h2
                      .class(cn("font-medium"))
                      .children("Your subscribers are ready"),
                    h.a
                      .class(buttonVariants({ size: "sm" }))
                      .attr("href", sendingHref(environmentId))
                      .children("Publish an event"),
                  ),
              h.div.children(
                h.h2
                  .class(cn("flex items-center gap-2 font-medium"))
                  .children(
                    h.span
                      .class(cn("text-muted-foreground"))
                      .attr("aria-hidden", "true")
                      .children(Icons.Inbox(h)),
                    "Send a webhook to this URL",
                  ),
                h.p
                  .class(cn("mt-1 text-muted-foreground"))
                  .children(
                    "Requests appear here. Nothing is forwarded until you choose a handler.",
                  ),
              ),
              CaptureAddress(h, capture, { class: cn("md:max-w-none") }),
              capture._tag === "Ready" &&
                Copyable(h, {
                  key: "first-curl",
                  text: captureCommands(capture.url).json,
                  label: "Copy the command that sends a webhook",
                  class: cn("mt-0"),
                }),
              h.div.class(cn("flex flex-wrap items-center gap-3")).children(
                h.a
                  .class(buttonVariants({ variant: "default" }))
                  .attrs({ href: setup, "data-slot": "setup-forwarding" })
                  .children("Set up forwarding"),
                h.a
                  .class(buttonVariants({ variant: "ghost", size: "sm" }))
                  .attrs({
                    href: setupLink(environmentId, "provider"),
                    "data-slot": "connect-provider",
                  })
                  .children("Guided setup"),
                !subscribersOnly &&
                  h.a
                    .class(buttonVariants({ variant: "ghost", size: "sm" }))
                    .attr("href", sendingHref(environmentId))
                    .children("Send webhooks to customers"),
                h.props.localWorkspace === undefined &&
                  h.a
                    .class(buttonVariants({ variant: "ghost", size: "sm" }))
                    .attr("href", "/docs/local-development")
                    .children(Icons.Terminal(h, 14), "Develop locally"),
              ),
              h.props.localWorkspace !== undefined &&
                SetupTarget(h, {
                  props: {
                    workspaceId: h.props.localWorkspace,
                    provider: "other",
                  },
                }),
              CliCommands(h, {
                class: cn("mt-1"),
                commands: [
                  {
                    key: "inbox",
                    text: RoutingCommands.inbox(target),
                    label: "Copy the command that prints the capture URL",
                  },
                ],
              }),
            ),
        );

    // While loading we don't yet know which setup actions belong in the
    // header. Avoid briefly replacing Guided setup with a different link.
    const showActions =
      !sending && !fresh && !AsyncResult.isInitial(h.queries.page);
    const list = Page(h, { width: "full" }).children(
      // One row on a phone, or beside an open request, for the title and
      // Set up forwarding, and the capture URL under them; one row when
      // wide. With nothing received, the URL is the list's, not said twice.
      PageHeader(h, {
        title: sending
          ? "Outgoing events"
          : search.origin
            ? "Incoming events"
            : "Activity",
        beside: ActivitySwitch(h, route),
        class: cn("max-md:gap-y-2"),
        actions: [
          !sending &&
            open === undefined &&
            CopyButton(h, {
              key: "receive-setup",
              props: {
                label: "Copy setup for agent",
                caption: "Copy setup for agent",
                text: AgentPrompt.setup(environmentId, "receive"),
              },
            }),
          showActions &&
            CaptureAddress(h, capture, {
              class: cn(
                "max-md:order-last",
                open !== undefined && "order-last",
              ),
            }),
          showActions &&
            h.a
              .class(buttonVariants({ variant: "ghost", size: "sm" }))
              .attrs({ href: setup, "data-slot": "setup-forwarding" })
              .children("Set up forwarding"),
        ],
      }),
      sending &&
        open === undefined &&
        AsyncResult.match(h.queries.routing, {
          onInitial: () => Loading(h, { shape: "table" }),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value }) =>
            Sending(h, {
              key: environmentId,
              props: {
                environmentId,
                environment: h.props.environment,
                pushed: WatchRules.pushes(freshness),
                manage: false,
                subscribers: subscribersOf(value.definition.destinations),
              },
            }),
        }),
      !sending &&
        !local &&
        KeepInbox(h, {
          key: environmentId,
          props: {
            environmentId,
            environment: h.props.environment,
            single: h.props.singleEnvironment === true,
          },
          onEmit: {
            Preferred: ({ address }) =>
              RequestsPageMessage.PreferredCapture({ address }),
          },
        }),
      !fresh &&
        FilterBar(h).children(
          FilterSearch(h, {
            label: "Search webhooks, bodies and headers",
            placeholder: "Search, or paste a req_ or dlv_ ID",
            ref: SearchRef,
            keyshortcuts: "Meta+K Control+K",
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
            onSubmit: (text) =>
              RequestsPageMessage.SubmittedSearch({ q: text }),
          }),
          Filter(h, {
            key: "origin",
            props: {
              label: "Origin",
              value: search.origin ?? "",
              choices: [
                { value: "", label: "All" },
                { value: "incoming", label: "Incoming" },
                { value: "sender", label: "From senders" },
                { value: "outgoing", label: "Outgoing" },
                { value: "test", label: "Test" },
              ],
            },
            onEmit: {
              Picked: ({ value }) =>
                RequestsPageMessage.SelectedOrigin({ origin: value }),
            },
          }),
          Filter(h, {
            key: "source",
            props: {
              label: search.origin === "outgoing" ? "Recipient" : "Source",
              value: search.source ?? "",
              choices: [
                { value: "", label: "All" },
                ...sources
                  .filter(
                    (source) =>
                      !search.origin ||
                      source.startsWith("@") === (search.origin === "outgoing"),
                  )
                  .map((source) => ({
                    value: source,
                    label: source.startsWith("@")
                      ? "To " + source.slice(1)
                      : source,
                  })),
              ],
            },
            onEmit: {
              Picked: ({ value }) =>
                RequestsPageMessage.SelectedSource({ source: value }),
            },
          }),
          (!sending || search.verification !== undefined) &&
            Filter(h, {
              key: "verification",
              props: {
                label: "Verification",
                value: search.verification ?? "",
                choices: verificationChoices,
              },
              onEmit: {
                Picked: ({ value }) =>
                  RequestsPageMessage.SelectedVerification({
                    verification: value,
                  }),
              },
            }),
          Filter(h, {
            key: "deliveries",
            props: {
              label: "Outcome",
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
              label: "Time",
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
      // Why an identifier found nothing; what the search reads as, or why
      // the API could not read it.
      model.findError !== null
        ? h.p
            .attrs({ role: "alert", "data-slot": "search-error" })
            .class(cn("-mt-1 mb-3 text-xs text-destructive"))
            .children(model.findError)
        : refused !== undefined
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
      open === undefined &&
        AsyncResult.isSuccess(h.queries.page) &&
        EventVolume(h, h.queries.page.value.items),
      // The list's own width, not the window's, decides whether the
      // columns fit: a request open beside it narrows it as a phone does.
      TableFrame(h, {
        busy: h.queries.page.waiting,
        class: cn("@container"),
      }).children(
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
                : sending && fresh
                  ? State(h, {
                      title: "No outgoing events yet",
                      text: "Your first event will appear here.",
                    })
                  : narrowed || search.before !== undefined
                    ? State(h, {
                        title: "No webhooks match",
                        text: "Try a wider choice above.",
                      })
                    : firstWebhook()
              : [
                  Table(h)
                    .ref(ListRef)
                    .attr("tabindex", "-1")
                    .children(
                      TableHeader(h).children(
                        h.tr.children(
                          TableHead(h).children(sending ? "Event" : "Webhook"),
                          columns.map((path) =>
                            TableHead(h, { class: cn("@max-2xl:hidden") })
                              .key(`column:${path}`)
                              .children(
                                h.code
                                  .class(cn("font-mono text-xs"))
                                  .children(path),
                              ),
                          ),
                          columns.length === 0 && [
                            TableHead(h, {
                              class: cn("@max-4xl:hidden"),
                            }).children("Destination"),
                            TableHead(h, {
                              class: cn("@max-4xl:hidden"),
                            }).children("Last response"),
                            TableHead(h, {
                              class: cn("@max-5xl:hidden"),
                            }).children("Latency"),
                          ],
                          TableHead(h, {
                            class: cn("@max-2xl:hidden"),
                          }).children("Status"),
                          TableHead(h, {
                            align: "end",
                            class: cn("@max-2xl:hidden"),
                          }).children("Time"),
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
  Component.provide([
    ListRequests.layer,
    GetRouting.layer,
    GetSources.layer,
    FindRequest.layer,
  ]),
);
