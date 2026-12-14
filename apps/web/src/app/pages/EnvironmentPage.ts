/**
 * Everything that shows one environment: the frame around it
 * (`components/EnvironmentShell.ts`: the bar across the top with the
 * switchers and the search, the sidebar under it with the screens' links),
 * and in it
 * the screen the address names. It finds the environment among the
 * person's workspaces, and says so when it is not there. One an operator
 * suspended says so above every screen. The links and their counts, and
 * the screen's "Live" in the bar, are drawn here and passed to the frame,
 * since this is what knows the route and reads the counts; and under
 * them the person's saved views (`SavedViewsNav`).
 *
 * It holds the environment's watcher (`services/Watcher.ts`) for as long
 * as the environment is shown, whichever screen is open: one socket per
 * environment, not one per list, closed when the environment is left or
 * the person signs out, since then this is no longer drawn. What the
 * watcher says becomes reads: a change makes everything it touches read
 * again through the queries' tags (`ReadAgain`), so filters, pages and
 * counts stay right, and how fresh that keeps the screens is passed to
 * each, and said as "Live" in the bar over a list that is kept so.
 *
 * It asks for one read at a time: a change that arrives while a read is
 * under way is read when that one lands (`FinishedReading`), because
 * asking sooner restarts the read in flight, and a list slower than the
 * changes would never be brought up to date. For the same reason a
 * command on a screen invalidates nothing of what it changes while the
 * page is Live (`unlessPushed` in `queries/tags.ts`): the change is
 * pushed, and read here, in turn.
 *
 * It holds the screens (and its own count, and the sidebar's presence) until
 * the watcher says they may read (`ClearedToRead`): once the stream has
 * begun, or when it could not be had, or after a second at most
 * (`WatchRules.holdMillis`). What a screen read before the stream began
 * could miss a row written in between, and would have to be read again
 * the moment it began. Held, every read starts after it: the page marks
 * everything stale while nothing shows it (`OpenScreens`), so what the
 * cache kept from an earlier visit is read too, then shows the screens,
 * and each query is read once. Their first reads count as a read under
 * way (`AwaitFirstReads`, for at most `WatchRules.firstReadsMillis`), so a
 * change pushed while they run waits for them. Only the places, which
 * find the environment before there is a watcher, are read twice.
 *
 * That freshness is kept in the Model, with whether a read is under way
 * and what waits for it, and whether the screens are shown yet, though
 * the Model is otherwise
 * what the person did. It is not fetched data, and not part of the
 * address: it is what this page's own Subscription reported about the
 * socket this page holds, and it ends with the page. Kept here, the
 * devtools show each change of it, and a story can drive it. It is not
 * restored: after Back, the socket is a new one, and the screens wait for
 * it again.
 *
 * A stack with sign-in off has one environment and no accounts, so there
 * it shows the environment the address names, and looks nothing up.
 */
import type { Addresses } from "@durablehooks/api/Api";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import type { Environment } from "@durablehooks/tenancy/domain/Environment";
import { Command, Component, Router, Subscription, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Duration, Effect, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import { Page } from "#ui/page";
import { SidebarItem, SidebarSection } from "#ui/sidebar";
import { Loading, State } from "#ui/state";
import { Dot } from "#ui/status";
import { EnvironmentShell } from "../components/EnvironmentShell.ts";
import { SavedViewsNav } from "../components/SavedViewsNav.ts";
import { failureOf, Freshness, Problem } from "../components/Parts.ts";

import * as Issues from "../domain/Issues.ts";
import * as Local from "../domain/Local.ts";
import * as Setup from "../domain/Setup.ts";
import { Viewer } from "../domain/Viewer.ts";
import * as WatchRules from "../domain/WatchRules.ts";

import { GetAddresses } from "../queries/GetAddresses.ts";
import { ListRequests } from "../queries/ListRequests.ts";
import { GetRouting } from "../queries/GetRouting.ts";
import { GetPresence } from "../queries/GetPresence.ts";
import { requestOwn } from "../queries/GetTimeline.ts";
import { ListDeliveries } from "../queries/ListDeliveries.ts";
import { CountDeliveries } from "../queries/CountDeliveries.ts";
import { ListIssues, liveArgs } from "../queries/ListIssues.ts";
import { find, ListPlaces } from "../queries/ListPlaces.ts";
import {
  DeliveriesTag,
  IssuesTag,
  PlacesTag,
  RoutingTag,
  VerificationTag,
} from "../queries/tags.ts";
import {
  AppRoute,
  EnvironmentRoute,
  href,
  directoryHref,
  sendingHref,
} from "../routes.ts";
import { ConnectionsPage } from "./connections/ConnectionsPage.ts";
import { DeliveriesPage } from "./deliveries/DeliveriesPage.ts";
import { IssuesPage } from "./issues/IssuesPage.ts";
import { OverviewPage } from "./overview/OverviewPage.ts";
import { RequestPage } from "./requests/RequestPage.ts";
import { RequestsPage } from "./requests/RequestsPage.ts";
import { GetSources } from "../queries/GetSources.ts";
import { SettingsPage } from "./settings/SettingsPage.ts";
import { deliveredArgs, SetupPage } from "./setup/SetupPage.ts";
import { SourcePage } from "./sources/SourcePage.ts";
import { type Signal, Watcher } from "../services/Watcher.ts";

/** Overview and Issues span both directions. */
const screens = {
  overview: { tag: "Overview", label: "Overview", icon: Icons.LayoutDashboard },

  issues: { tag: "Issues", label: "Issues", icon: Icons.TriangleAlert },
} as const;
type Screen = (typeof screens)[keyof typeof screens];

/**
 * The screen of the sidebar a route is under: a request's own page is
 * under Requests, a source's under Connections. Get started is its own
 * item while setting up is not done, and under Settings, whose side list
 * links to it, once it is.
 */
const screenOf = (
  route: EnvironmentRoute,
  setUp: boolean,
): Screen["tag"] | "Requests" | "Connections" | "Setup" | "Settings" =>
  route._tag === "Request" || route._tag === "Deliveries"
    ? "Requests"
    : route._tag === "Source"
      ? "Connections"
      : route._tag === "Setup"
        ? setUp
          ? "Settings"
          : "Setup"
        : route._tag;

/**
 * Whether the bar says how fresh the screen is kept: over every screen
 * whose reads a change reaches (the Overview, Connections and a source's
 * page, whose health is pushed), and over the first page of a list. An
 * older page of a list is not kept up to date; Settings reads nothing the
 * change log carries; and a single request's page says nothing of it.
 */
const saysFreshness = (route: EnvironmentRoute): boolean => {
  switch (route._tag) {
    case "Setup":
    case "Overview":
    case "Connections":
    case "Source":
      return true;
    case "Requests":
    case "Deliveries":
    case "Issues":
      return route.search.before === undefined;
    default:
      return false;
  }
};

/**
 * What the reads a change asks for say: which tags to read again, whether
 * to read who is listening, and which requests' own pages.
 */
const reads = WatchRules.Reads.fields;

export const EnvironmentPageMessage = UiSchema.TaggedEnum({
  /** The watcher says how fresh the screens are kept now. */
  ChangedFreshness: { freshness: WatchRules.Freshness },
  /**
   * The watcher says the screens may read: its stream has begun, or could
   * not be had, or took too long. Once per watch.
   */
  ClearedToRead: {},
  /** What the cache held of this environment is stale: show the screens. */
  OpenedScreens: {},
  /**
   * The screens are drawn, which waits for the API to say where ingest
   * is, and their first reads have begun.
   */
  DrewScreens: {},
  /**
   * The read of one delivered delivery answered: once one has been,
   * setting up is done for the page's life.
   */
  ChangedDelivered: {},
  /** Something happened in the environment: read what it touched. */
  HeardChanges: reads,
  /**
   * Nothing is pushed, and it is time to ask again. Every few seconds, so
   * the devtools leave it out (`DevTools.ts`).
   */
  TickedPoll: reads,
  /**
   * The reads `ReadAgain` asked for have landed, or took too long to wait
   * for. One for every read, so the devtools leave it out too.
   */
  FinishedReading: {},
});
type EnvironmentPageMessage = typeof EnvironmentPageMessage.Type;

/** What reading these again invalidates. */
const targetsOf = (
  environmentId: EnvironmentId.EnvironmentId,
  {
    deliveries,
    routing,
    presence,
    verification,
    issues,
    requests,
  }: WatchRules.Reads,
) => [
  ...(deliveries ? [DeliveriesTag] : []),
  ...(issues ? [IssuesTag] : []),
  // Only the pages of the requests the changes were about.
  ...requestOwn(environmentId, requests),
  ...(routing ? [RoutingTag] : []),
  ...(verification ? [VerificationTag] : []),
  // This environment's presence only: the menu may hold others'. And
  // the directory, which remembers the machine once it has connected:
  // read before it ever had, the list would still say none had, and a
  // machine that leaves would read as never connected.
  ...(presence ? [GetPresence.entry({ environmentId }), PlacesTag] : []),
];

/**
 * Reads again what a change touched, on every screen that shows it: its
 * body does nothing, and its run invalidates the tags. It is issued with
 * `Command.afterRefetch`, so `FinishedReading` arrives when those reads
 * have landed: the page asks for one read at a time
 * (`WatchRules.ask`), because asking again restarts a read in flight.
 */
export class ReadAgain extends Command.Service<ReadAgain>()(
  "environment/ReadAgain",
  {
    args: { environmentId: EnvironmentId.EnvironmentId, ...reads },
    success: EnvironmentPageMessage,
    invalidates: ({ environmentId, ...asked }) =>
      targetsOf(environmentId, asked),
  },
) {
  static readonly layer = this.toLayer(() =>
    Effect.succeed(EnvironmentPageMessage.FinishedReading()),
  );
}

/**
 * Marks everything of the environment stale while no screen shows it, so
 * the screens, shown once it is done (`OpenedScreens`), read each query
 * once, after the stream began: a query nobody watches is only marked, and
 * one the cache kept from an earlier visit is read as it is shown, not
 * served as it was. The places are shown already, and are read again: they
 * say which machine has connected, which nothing pushed while they were
 * read before the stream. It waits for nothing.
 */
export class OpenScreens extends Command.Service<OpenScreens>()(
  "environment/OpenScreens",
  {
    args: { environmentId: EnvironmentId.EnvironmentId },
    success: EnvironmentPageMessage,
    invalidates: ({ environmentId }) =>
      targetsOf(environmentId, WatchRules.everything),
  },
) {
  static readonly layer = this.toLayer(() =>
    Effect.succeed(EnvironmentPageMessage.OpenedScreens()),
  );
}

/**
 * The screens' first reads, just drawn, as a read under way: answered with
 * `FinishedReading` once they are taken to have landed
 * (`WatchRules.firstReadsMillis`, counted from `DrewScreens`, when the
 * screens are drawn and their reads begin, not from when they were
 * opened), so a change pushed meanwhile waits in
 * `owed`, and is read after them rather than restarting them. It reads
 * nothing itself, and invalidates nothing.
 */
export class AwaitFirstReads extends Command.Service<AwaitFirstReads>()(
  "environment/AwaitFirstReads",
  {
    args: { environmentId: EnvironmentId.EnvironmentId },
    success: EnvironmentPageMessage,
  },
) {
  static readonly layer = this.toLayer(() =>
    Effect.as(
      Effect.sleep(Duration.millis(WatchRules.firstReadsMillis)),
      EnvironmentPageMessage.FinishedReading(),
    ),
  );
}

/** `ReadAgain`, answered once what it invalidated has been read. */
const readAgain = (
  environmentId: EnvironmentId.EnvironmentId,
  asked: WatchRules.Reads,
) =>
  ReadAgain.make({ environmentId, ...asked }).pipe(
    Command.afterRefetch(WatchRules.readWithin),
  );

const toMessage = (signal: Signal): EnvironmentPageMessage => {
  switch (signal._tag) {
    case "Freshness":
      return EnvironmentPageMessage.ChangedFreshness({
        freshness: signal.freshness,
      });
    case "Ready":
      return EnvironmentPageMessage.ClearedToRead();
    case "Pushed":
      return EnvironmentPageMessage.HeardChanges(signal.reads);
    case "Polled":
      return EnvironmentPageMessage.TickedPoll(signal.reads);
  }
};

/**
 * The page and its prefetch use the same ingest address. `capture` is the
 * same, only when it can be trusted: the API said where ingest is, and the
 * environment's slug is known (or the stack has sign-in off, where its
 * address is its own). The capture URL is built on it, and not shown
 * without it.
 */
const addressOf = (
  environmentId: EnvironmentId.EnvironmentId,
  here: ReturnType<typeof find>,
  addresses: AsyncResult.AsyncResult<Addresses, unknown>,
  local: boolean,
) => {
  const address =
    here?.environment.slug ??
    (environmentId === EnvironmentId.local ? "local" : environmentId);
  const origin = AsyncResult.isSuccess(addresses) ? addresses.value.ingest : "";
  const ingest = `${origin}/in/${address}`;
  const known =
    AsyncResult.isSuccess(addresses) &&
    origin !== "" &&
    (local || here !== undefined);
  return { address, ingest, capture: known ? ingest : null };
};

/**
 * The environment's name, which a replay names as where it goes: with
 * sign-in off, the one environment the stack has.
 */
const nameOf = (here: ReturnType<typeof find>): string =>
  here?.environment.name ?? "local";

const lists = AppRoute.subset(["Requests", "Deliveries"]);

export const EnvironmentPageNoDeps = Html.component({
  name: "EnvironmentPage",
  props: Schema.Struct({
    route: EnvironmentRoute,
    viewer: Viewer,
    now: Schema.DateTimeUtc,
  }),
  model: Schema.Struct({
    freshness: WatchRules.Freshness,
    /** A read is under way: what is asked for meanwhile waits in `owed`. */
    reading: Schema.Boolean,
    owed: WatchRules.Reads,
    /**
     * The screens are shown, and read: only once the watcher said they
     * may (`ClearedToRead`) and the page has marked what the cache held
     * stale (`OpenedScreens`).
     */
    open: Schema.Boolean,
    /**
     * A delivery was ever delivered: setting up is done, and Get started
     * leaves the sidebar. Once seen, kept for the page's life, so a read
     * that failed later does not bring it back.
     */
    setUp: Schema.Boolean,
  }),
  message: EnvironmentPageMessage,
  restore: (model) => ({
    ...model,
    ...WatchRules.idle,
    freshness: "polling" as const,
    open: false,
  }),
  queries: {
    // Where ingest is served, which begins every address shown here.
    addresses: { query: GetAddresses, args: (_) => ({}) },
    places: {
      query: ListPlaces,
      args: ({ props }) => (props.viewer._tag === "SignedIn" ? {} : undefined),
    },
    // For the count beside Issues: those open or acknowledged now. The
    // Overview reads the same entry for its banners' issues. Held with
    // the screens.
    issues: {
      query: ListIssues,
      args: ({ props, model }) =>
        model.open ? liveArgs(props.route.params.environmentId) : undefined,
    },
    // Whether setting up is done: one delivered delivery, ever. Get
    // started reads the same entry. Held with the screens. It is read
    // again with the deliveries even once it has said yes: one row, and
    // the read a change waits on (`ReadAgain`) stays the same either way.
    delivered: {
      query: ListDeliveries,
      args: ({ props, model }) =>
        model.open
          ? deliveredArgs(props.route.params.environmentId)
          : undefined,
      onChange: (result) =>
        AsyncResult.isSuccess(result) && result.value.items.length > 0
          ? EnvironmentPageMessage.ChangedDelivered()
          : undefined,
    },
  },
}).make({
  init: () => ({
    ...WatchRules.idle,
    freshness: "polling" as const,
    open: false,
    setUp: false,
  }),
  update: {
    ChangedDelivered: ($) => $.evolve({ setUp: true }),
    ChangedFreshness: ($, { freshness }) => $.evolve({ freshness }),
    ClearedToRead: ($) => {
      if (!$.model.open) {
        return $.run(
          OpenScreens.make({
            environmentId: $.props.route.params.environmentId,
          }),
        );
      }
      // Shown already, by an earlier watch of this page: what they read
      // may be from before this one's stream began.
      const { state, read } = WatchRules.ask($.model, WatchRules.everything);
      return WatchRules.isNothing(read)
        ? $.evolve(state)
        : $.evolve(state).run(
            readAgain($.props.route.params.environmentId, read),
          );
    },
    // The screens are shown, and their first reads are under way, as
    // `ReadAgain`'s are, so a change pushed meanwhile waits for them. The
    // window of those reads starts when they do (`DrewScreens`).
    OpenedScreens: ($) =>
      $.evolve({ open: true, reading: true, owed: WatchRules.nothing }),
    DrewScreens: ($) =>
      $.run(
        AwaitFirstReads.make({
          environmentId: $.props.route.params.environmentId,
        }),
      ),
    HeardChanges: ($, { _tag: _, ...asked }) => {
      const { state, read } = WatchRules.ask($.model, asked);
      return WatchRules.isNothing(read)
        ? $.evolve(state)
        : $.evolve(state).run(
            readAgain($.props.route.params.environmentId, read),
          );
    },
    TickedPoll: ($, { _tag: _, ...asked }) => {
      const { state, read } = WatchRules.ask($.model, asked);
      return WatchRules.isNothing(read)
        ? $.evolve(state)
        : $.evolve(state).run(
            readAgain($.props.route.params.environmentId, read),
          );
    },
    FinishedReading: ($) => {
      const { state, read } = WatchRules.landed($.model);
      return WatchRules.isNothing(read)
        ? $.evolve(state)
        : $.evolve(state).run(
            readAgain($.props.route.params.environmentId, read),
          );
    },
  },
  // The watcher runs while an environment is shown: with sign-in off,
  // always, and otherwise once it is found to be the person's. A socket to
  // someone else's would only be refused.
  subscriptions: ({ model, props, queries }) => {
    const { environmentId } = props.route.params;
    // The screens are drawn once they are open and the API has said where
    // ingest is, which every screen shows: their first reads begin then,
    // and the window `AwaitFirstReads` gives them with it, however long
    // the addresses took. Said once per opening.
    const drawn = model.open && !AsyncResult.isInitial(queries.addresses);
    const local = props.viewer._tag !== "SignedIn";
    const here =
      !local && AsyncResult.isSuccess(queries.places)
        ? find(queries.places.value, environmentId)
        : undefined;
    const shown = local || here !== undefined;
    const where = addressOf(environmentId, here, queries.addresses, local);
    const list = {
      now: props.now,
      ingest: where.ingest,
      environment: nameOf(here),
      local,
      freshness: model.freshness,
      workspaceId: here?.place.workspace.id ?? null,
    };
    return [
      // Hover, keyboard focus or touch may warm an ordinary list only in
      // the environment whose stream has already cleared it to read.
      // Opening a payload, searching bodies and projecting fields wait
      // for actual navigation.
      drawn &&
        shown &&
        Router.prefetch(lists, {
          Requests: (route) =>
            route.params.environmentId === environmentId &&
            route.search.request === undefined &&
            route.search.q === undefined &&
            route.search.columns === undefined
              ? [
                  Router.page(RequestsPage, {
                    ...list,
                    capture: where.capture,
                    route,
                  }),
                ]
              : [],
          Deliveries: (route) =>
            route.params.environmentId === environmentId &&
            route.search.request === undefined
              ? [Router.page(DeliveriesPage, { ...list, route })]
              : [],
        }),
      shown &&
        Subscription.make("watch", environmentId, (id) =>
          Stream.unwrap(
            Effect.gen(function* () {
              const watcher = yield* Watcher;
              return watcher.watch(id);
            }),
          ).pipe(Stream.map(toMessage)),
        ),
      drawn &&
        Subscription.make("drawn", environmentId, () =>
          Stream.make(EnvironmentPageMessage.DrewScreens()),
        ),
    ];
  },
  view: (h, model) => {
    const { freshness } = model;
    const { route, viewer, now } = h.props;
    const { environmentId } = route.params;
    const local = viewer._tag !== "SignedIn";
    const places = AsyncResult.isSuccess(h.queries.places)
      ? h.queries.places.value
      : [];
    const here = local ? undefined : find(places, environmentId);
    const liveIssues = AsyncResult.isSuccess(h.queries.issues)
      ? Issues.badgeText(h.queries.issues.value.live)
      : undefined;
    const { address, ingest, capture } = addressOf(
      environmentId,
      here,
      h.queries.addresses,
      local,
    );
    // What the Overview needs to say how to connect a machine, when this
    // is the person's own local environment: every one, with sign-in off.
    const api = AsyncResult.isSuccess(h.queries.addresses)
      ? h.queries.addresses.value.api
      : null;
    const own = local
      ? { signIn: false, slug: address, machine: null, api }
      : here !== undefined &&
          viewer._tag === "SignedIn" &&
          Local.whose(here.environment, viewer.person.id) === "mine"
        ? {
            signIn: true,
            slug: here.environment.slug,
            machine: here.environment.machine,
            api,
          }
        : null;

    const sending =
      (route._tag === "Requests" && route.search.origin === "outgoing") ||
      (route._tag === "Deliveries" && route.search.direction === "outgoing");
    const current = screenOf(route, model.setUp);
    // Get started, first, until a delivery was ever delivered: only once
    // the read has said none was, so it does not flash on an environment
    // long set up.
    const settingUp =
      !model.setUp &&
      AsyncResult.isSuccess(h.queries.delivered) &&
      h.queries.delivered.value.items.length === 0;
    const item = ({ tag, label, icon }: Screen) =>
      SidebarItem(h, {
        href: href(AppRoute[tag]({ params: { environmentId } })),
        label,
        current: current === tag,
        icon: icon(h),
        trailing:
          tag === "Issues" && liveIssues !== undefined
            ? Badge(h, { variant: "destructive" })
                .attr("data-slot", "issues-badge")
                .children(
                  liveIssues,
                  h.span.class(cn("sr-only")).children(" open"),
                )
            : undefined,
      }).key(tag);
    const nav = SidebarSection(h).children(
      item(screens.overview),
      SidebarItem(h, {
        href: href(AppRoute.Requests({ params: { environmentId } })),
        label: "Activity",
        icon: Icons.History(h),
        current:
          (route._tag === "Requests" && route.search.origin === undefined) ||
          (route._tag === "Deliveries" && route.search.direction === undefined),
      }).key("activity"),
      item(screens.issues),
    );
    const directory = (
      section: "sources" | "destinations" | "subscribers" | "routes",
      label: string,
      icon: typeof Icons.Route,
    ) =>
      SidebarItem(h, {
        href: directoryHref(environmentId, section),
        label,
        icon: icon(h),
        current:
          current === "Connections" &&
          (route._tag === "Connections"
            ? (route.search.section ?? "sources")
            : "sources") === section,
      }).key(section);
    const send = SidebarSection(h, { heading: "Send" }).children(
      SidebarItem(h, {
        href: sendingHref(environmentId),
        label: "Outgoing events",
        icon: Icons.Send(h),
        current: sending,
      }).key("outgoing"),
      directory("subscribers", "Subscribers", Icons.Globe),
    );
    const receive = SidebarSection(h, { heading: "Receive" }).children(
      SidebarItem(h, {
        href: href(
          AppRoute.Requests({
            params: { environmentId },
            search: { origin: "incoming" },
          }),
        ),
        label: "Incoming events",
        icon: Icons.Inbox(h),
        current:
          (route._tag === "Requests" &&
            route.search.origin !== undefined &&
            !sending) ||
          (route._tag === "Deliveries" &&
            route.search.direction === "incoming"),
      }).key("incoming"),
      directory("sources", "Sources", Icons.Webhook),
      directory("destinations", "Destinations", Icons.Route),
      settingUp &&
        SidebarItem(h, {
          href: href(AppRoute.Setup({ params: { environmentId } })),
          label: "Get started",
          current: current === "Setup",
          icon: Icons.CirclePlay(h),
        })
          .key("Setup")
          .attr("data-slot", "get-started"),
    );
    // The person's own saved views of this environment's lists, once the
    // environment is known to be theirs to reach.
    const views =
      (local || here !== undefined) &&
      SavedViewsNav(h, { key: environmentId, props: { route } });
    const settings = SidebarItem(h, {
      href: href(AppRoute.Settings({ params: { environmentId } })),
      label: "Settings",
      current: current === "Settings",
      icon: Icons.SlidersHorizontal(h),
    });

    // Who replayed is named from the workspace's members, which a stack
    // with sign-in off does not have.
    const workspaceId = here?.place.workspace.id ?? null;
    // Get started offers the person's own local environment only from a
    // shared one: not from theirs, not from another member's, and not with
    // sign-in off, where the one environment is local already.
    const offersLocal =
      here !== undefined &&
      viewer._tag === "SignedIn" &&
      Local.whose(here.environment, viewer.person.id) === "shared";

    const pending = () =>
      Page(h, { width: "full" }).children(
        Loading(h, {
          shape:
            route._tag === "Overview"
              ? "overview"
              : route._tag === "Requests" ||
                  route._tag === "Deliveries" ||
                  route._tag === "Issues"
                ? "table"
                : "detail",
        }),
      );

    const environment = nameOf(here);
    const screen = () => {
      // Held until the watcher says the screens may read.
      if (!model.open) {
        return pending();
      }
      // Keyed by the address without its search, so another request or tab
      // is a fresh screen and a new filter updates the one that is there.
      const key = AppRoute.printPath(route);
      switch (route._tag) {
        case "Setup":
          return SetupPage(h, {
            key,
            props: {
              route,
              now,
              ingest,
              freshness,
              signIn: !local,
              local: own,
              localWorkspace: offersLocal ? here.place.workspace.id : undefined,
            },
          });
        case "Overview":
          return OverviewPage(h, {
            key,
            props: { route, now, ingest, freshness, local: own, workspaceId },
          });
        // A list keeps its key while a request opens beside it and closes
        // (`?request=`): the list is not read again, only the request.
        case "Requests":
          return RequestsPage(h, {
            key,
            props: {
              route,
              now,
              ingest,
              capture,
              singleEnvironment:
                places.length === 1 && here?.place.environments.length === 1,
              localWorkspace: offersLocal ? here.place.workspace.id : undefined,
              environment,
              local,
              freshness,
              workspaceId,
            },
          });
        case "Request":
          return RequestPage(h, {
            key,
            props: {
              route,
              now,
              ingest,
              environment,
              local,
              freshness,
              layout: "page",
              workspaceId,
            },
          });
        case "Deliveries":
          return DeliveriesPage(h, {
            key: key + "-" + route.search.direction,
            props: {
              route,
              now,
              ingest,
              environment,
              local,
              freshness,
              workspaceId,
            },
          });
        case "Issues":
          return IssuesPage(h, {
            key,
            props: { route, now, freshness, workspaceId },
          });
        case "Source":
          return SourcePage(h, {
            key,
            props: { route, now, ingest, local, freshness },
          });
        case "Connections":
          return ConnectionsPage(h, {
            key: key + "-" + route.search.section,
            props: {
              environment,
              route,
              now,
              ingest,
              local,
              freshness,
              via: Setup.viaOf(own),
            },
          });
        case "Settings":
          return SettingsPage(h, {
            key,
            props: {
              route,
              now,
              ingest,
              place:
                here === undefined
                  ? null
                  : {
                      workspace: here.place.workspace,
                      environment: here.environment,
                      environments: here.place.environments,
                    },
              viewerId: viewer._tag === "SignedIn" ? viewer.person.id : null,
            },
          });
      }
    };

    /**
     * Said above every screen of an environment an operator suspended: what
     * it means for the person, and who to ask. Nothing on the screens
     * under it changes: what the environment holds can still be read.
     */
    const suspended = (environment: Environment) =>
      environment.suspendedAt !== null &&
      Page(h, { width: "full", class: cn("pb-0 max-md:pb-0") }).children(
        Banner(h, { variant: "warning", class: cn("mb-0 items-start") })
          .attr("role", "status")
          .attr("data-slot", "suspended-banner")
          .children(
            Dot(h, { tone: "warning", class: cn("mt-1.5") }),
            h.div
              .class(cn("min-w-0 flex-1"))
              .children(
                h.strong
                  .class(cn("font-medium"))
                  .children("This environment is suspended"),
                h.p
                  .class(cn("mt-0.5 text-muted-foreground"))
                  .children(
                    "Not receiving webhooks or sending deliveries. Contact support to resume it.",
                  ),
              ),
          ),
      );

    return EnvironmentShell(h, {
      props: {
        environmentId,
        viewer,
        places,
        now,
        held: !model.open,
        path: AppRoute.printPath(route),
        requests: route._tag === "Requests" ? route : undefined,
      },
      slots: {
        nav: [
          nav,
          receive,
          send,
          SidebarSection(h, { heading: "Automate" }).children(
            directory("routes", "Routes", Icons.Route),
          ),
          views,
        ],
        settings,
        status: saysFreshness(route) && Freshness(h, freshness),
        // Every screen shows an address to post to: it waits for the API
        // to say where ingest is, so none is shown without its host.
        content: AsyncResult.isInitial(h.queries.addresses)
          ? pending()
          : local
            ? screen()
            : AsyncResult.match(h.queries.places, {
                onInitial: pending,
                onFailure: (failed) =>
                  Page(h, { width: "full" }).children(
                    Problem(h, failureOf(failed)),
                  ),
                onSuccess: () =>
                  here === undefined
                    ? Page(h, { width: "full" }).children(
                        State(h, {
                          alert: true,
                          title: "No such environment",
                          text: "It does not exist, or you do not have access to it.",
                          action: h.a
                            .class(
                              buttonVariants({
                                variant: "outline",
                                size: "sm",
                              }),
                            )
                            .attr("href", href(AppRoute.Home()))
                            .children("Open your environment"),
                        }),
                      )
                    : [suspended(here.environment), screen()],
              }),
      },
    });
  },
});

export const EnvironmentPage = EnvironmentPageNoDeps.pipe(
  Component.provide([
    GetAddresses.layer,
    ListPlaces.layer,
    ListRequests.layer,
    GetRouting.layer,
    // Webhooks' Source filter, read as its list is prefetched.
    GetSources.layer,

    CountDeliveries.layer,
    ListIssues.layer,
    ListDeliveries.layer,
    ReadAgain.layer,
    OpenScreens.layer,
    AwaitFirstReads.layer,
    Watcher.layer,
  ]),
);
