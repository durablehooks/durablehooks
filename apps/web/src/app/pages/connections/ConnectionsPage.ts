/**
 * The Endpoints screen (docs/signatures.md, "The dashboard"): routing
 * first, and how each end of it stands beside it.
 *
 * - The head says which version of routing is in force (it counts every
 *   change, applied with `dh apply` or connected here), copies the command
 *   that applies the config file, and offers **New endpoint**: a dialog
 *   with guided setup for supported providers and a custom source form.
 *   Both merge the new route into the routing in force. On a
 *   member's own local environment on a hosted stack it is added for a
 *   machine (`Setup.viaOf`, as Get started adds it).
 * - **Where webhooks go**: each source routing names, each destination,
 *   and a line for each connection (`#ui/route-map`, `domain/RoutingMap.ts`),
 *   said in words for a screen reader alone. A destination no source is
 *   connected to says so as its badge.
 *   A source says what it sent in the last day; a destination how it
 *   stands (`domain/DestinationHealth.ts`, the Overview's rule and words,
 *   read off the day's activity), how much was delivered and what it last
 *   answered. A route to a destination that needs a person is drawn red
 *   and dashed. A few sources webhooks came from that routing does not
 *   name are drawn after the rest, faint. The map is the day's numbers and
 *   the routes. The tables above it hold the actions.
 * - **Sources**: a table, one source a row: its provider's mark, the
 *   address to give the provider, its standing and its secret (the
 *   provider's, which its webhooks are checked with), and what puts it
 *   right (`SourceSetup.standing`): for one routing does not name,
 *   **Connect**, the same dialog with its source fixed. Each leads to its
 *   own screen.
 * - **Destinations**: a table, one destination a row: its address under
 *   its name, with how it is reached when not as usual (through a
 *   machine, a timeout of its own), and its signing secret (ours, which your app checks a
 *   delivery with: `DestinationSecret`, reveal it, roll it); and below
 *   them, folded, how to verify a delivery in code, with what a delivery
 *   carries (`VerifyInCode`). A destination added here, or with a
 *   connection added here, that the config file does not have yet is
 *   marked **Not in config** (`domain/NotInConfig.ts`), with **Add to
 *   config**, the lines to add (`AddToConfig`).
 *
 * Each fact once: the day's counts and each destination's health are the
 * map's, which sources go where are its lines, and the tables say only
 * what the map does not, beside what acts on it.
 *
 * The two kinds of secret are said apart on purpose: a source's is the
 * provider's, a destination's is Durablehooks'. Changing or removing a
 * destination or a connection, and how a source verifies, are the config
 * file's, applied with `dh apply`; secrets are set here, or from the
 * terminal.
 *
 * Which dialog is open is the Model; nothing typed is (`ConnectForm` reads
 * its form when it is sent). The routing a connect changed is pushed while
 * the page is Live, or read again by what the form's Command invalidates.
 */
import * as Actions from "@durablehooks/routing/domain/Actions";
import { Routes, summary } from "./Routes.ts";
import * as AgentPrompt from "../../domain/AgentPrompt.ts";
import type { DestinationActivity } from "@durablehooks/delivery/application/Activity";
import { SourceOverview, SourcesOverview } from "@durablehooks/api/Sources";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import type { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { AlertDialog } from "@effect/ui-kit";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import {
  AlertDialogBackdrop,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogViewport,
} from "#ui/alert-dialog";
import { Badge, type BadgeVariant } from "#ui/badge";
import { glyphSize, MarkTile } from "#ui/brand";
import { Button } from "#ui/button";
import { Card } from "#ui/card";
import { Code } from "#ui/code";
import * as Icons from "#ui/icons";
import { TextLink } from "#ui/link";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import {
  RouteEnd,
  type RouteLine,
  RouteLines,
  RouteMap,
  RouteSide,
} from "#ui/route-map";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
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
import { BadgeTip } from "#ui/tooltip";
import { FilterBar, FilterSearch } from "#ui/filter-bar";
import { ConnectForm } from "../../components/ConnectForm.ts";
import { CopyButton } from "../../components/CopyButton.ts";
import { failureOf, Problem } from "../../components/Parts.ts";
import { Provider } from "@durablehooks/api/Providers";
import { PresetName } from "@durablehooks/signatures/domain/Presets";
import { providerChoices } from "../setup/ProviderPicker.ts";
import { GetProviders } from "../../queries/GetProviders.ts";
import { ProviderSetup } from "./ProviderForm.ts";
import { SourceMark, ProviderMark } from "../../components/Provider.ts";
import * as DestinationHealth from "../../domain/DestinationHealth.ts";
import * as NotInConfig from "../../domain/NotInConfig.ts";
import * as RoutingCommands from "../../domain/RoutingCommands.ts";
import * as RoutingMap from "../../domain/RoutingMap.ts";
import * as Setup from "../../domain/Setup.ts";
import * as SourceSetup from "../../domain/SourceSetup.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import { GetActivity } from "../../queries/GetActivity.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { GetSources } from "../../queries/GetSources.ts";
import { ListSecrets } from "../../queries/ListSecrets.ts";
import { Sending, subscribersOf } from "../requests/Sending.ts";
import { AppRoute, href } from "../../routes.ts";
import { AddToConfig } from "./AddToConfig.ts";
import { DestinationSecret } from "./DestinationSecret.ts";
import { VerifyInCode } from "./VerifyInCode.ts";

const directoryTitle = (section?: string) =>
  section === "routes"
    ? "Routes"
    : section === "sources"
      ? "Sources"
      : section === "destinations"
        ? "Destinations"
        : section === "subscribers"
          ? "Subscribers"
          : "Endpoints";
const ConnectionsRoute = AppRoute.subset(["Connections"]);

/** A provider that can be set up at the provider (`ProviderForm`). */
const isGuided = Schema.is(Provider);

/** The address without its scheme, as the map writes it. */
const bare = (address: string): string => address.replace(/^https?:\/\//, "");

/**
 * What a delivery carries, besides the request as it arrived: our
 * signature, whether it was verified when its source checks, a
 * provider's signature made fresh for each source that verifies with one
 * that goes stale, and the mark on a test event's.
 */
export const carries = (
  sources: ReadonlyArray<SourceOverview>,
): ReadonlyArray<string> => {
  const verifying = sources.filter((source) => source.verify !== null);
  const fresh = verifying.filter((source) => source.verify?.goesStale === true);
  return [
    "webhook-id, webhook-timestamp, webhook-signature: our signature, with the destination's secret. A sender's own incomplete webhook-* set goes as sent, without ours.",
    ...(verifying.length === 0
      ? []
      : [
          `x-durablehooks-verified: true or false, from ${verifying.map((source) => source.name).join(", ")}.`,
        ]),
    ...fresh.map(
      (source) =>
        `A fresh ${source.verify?.preset?.title ?? source.verify?.scheme ?? ""} signature from ${source.name}, made with its secret at each attempt.`,
    ),
    "x-durablehooks-test: true on test events only.",
  ];
};

/**
 * What a delivery carries, from the sources routing connects to a
 * destination, as far as their overview has been read: until it answers,
 * or when it could not, the lines that depend on it are left out and a
 * line says why.
 */
export const carriesNow = (
  sources: AsyncResult.AsyncResult<SourcesOverview, unknown>,
  connected: ReadonlySet<string>,
): ReadonlyArray<string> =>
  AsyncResult.isSuccess(sources)
    ? carries(
        sources.value.sources.filter((source) => connected.has(source.name)),
      )
    : [
        ...carries([]),
        AsyncResult.isFailure(sources)
          ? "Sources unavailable: x-durablehooks-verified and fresh provider signatures not shown."
          : "Reading sources…",
      ];

/**
 * The sources' overview, each source told whether routing names it by the
 * routing the map is drawn from: the two are read apart, and after
 * `dh apply` one can answer before the other, which would draw a route to
 * a source while its row offered **Add to config**.
 */
export const routedBy = (
  applied: AppliedRouting,
  overview: SourcesOverview,
): SourcesOverview => {
  const routed = RoutingMap.routedOf(applied.definition);
  return new SourcesOverview({
    ...overview,
    sources: overview.sources.map((source) =>
      source.inRouting === routed.has(source.name)
        ? source
        : new SourceOverview({ ...source, inRouting: routed.has(source.name) }),
    ),
  });
};

export const ConnectionsPageMessage = UiSchema.TaggedEnum({
  /** **New endpoint**: the dialog, with a source to type. */
  ClickedAddDestination: {},
  Searched: { text: Schema.String },
  /** A provider of the grid, or `null` for **Any HTTP sender**. */
  ChoseProvider: { provider: Schema.NullOr(PresetName) },
  /** **Connect** on a source routing does not name: the dialog, fixed to it. */
  ClickedConnect: { source: Schema.String },
  ClosedConnect: {},
  /** The form connected: the dialog closes. */
  Connected: {},
  PreparedSource: { source: Schema.String },
});

/** A destination's health as a badge on the map. */
const healthBadge: Readonly<Record<DestinationHealth.State, BadgeVariant>> = {
  Failing: "destructive",
  Failed: "destructive",
  Retrying: "warning",
  Unknown: "warning",
  Healthy: "success",
  Idle: "outline",
};

export const ConnectionsPageNoDeps = Html.component({
  name: "ConnectionsPage",
  props: Schema.Struct({
    route: ConnectionsRoute,
    environment: Schema.optional(Schema.String),
    now: Schema.DateTimeUtc,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
    /** Whether the stack runs with sign-in off, on its developer's machine. */
    local: Schema.Boolean,
    /** How fresh the page is kept: while Live, a command's change is pushed. */
    freshness: WatchRules.Freshness,
    /**
     * How a destination added here is sent: `listen` on a member's own
     * local environment on a hosted stack (`Setup.viaOf`).
     */
    via: Schema.NullOr(Schema.Literal("listen")),
  }),
  model: Schema.Struct({
    /**
     * The connect dialog, when open: its source fixed, or `null` for a
     * field to type it in.
     */
    connecting: Schema.NullOr(
      Schema.Struct({
        source: Schema.NullOr(Schema.String),
        provider: Schema.NullOr(PresetName),
      }),
    ),
  }),
  message: ConnectionsPageMessage,
  // An open dialog is not worth keeping on Back.
  restore: false,
  queries: {
    providers: {
      query: GetProviders,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    routing: {
      query: GetRouting,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    sources: {
      query: GetSources,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    secrets: {
      query: ListSecrets,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    // The destinations' health, over the day the sources' counts cover.
    activity: {
      query: GetActivity,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        window: "24h" as const,
      }),
    },
  },
}).make({
  init: () => ({ connecting: null }),
  update: {
    Searched: ($, { text }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { q: text.trim() || undefined },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    ClickedAddDestination: ($) =>
      $.evolve({ connecting: { source: null, provider: null } }),
    ChoseProvider: ($, { provider }) =>
      $.evolve({ connecting: { source: null, provider } }),
    ClickedConnect: ($, { source }) =>
      $.evolve({ connecting: { source, provider: null } }),
    ClosedConnect: ($) => $.evolve({ connecting: null }),
    Connected: ($) => $.evolve({ connecting: null }),
    PreparedSource: ($, { source }) =>
      $.evolve({ connecting: null }).run(
        Router.push(
          AppRoute,
          AppRoute.Source({
            params: {
              environmentId: $.props.route.params.environmentId,
              source,
            },
          }),
        ).pipe(Command.asNoop),
      ),
  },
  head: ({ props }) => [Head.title(directoryTitle(props.route.search.section))],
  view: (h, model) => {
    const { ingest, local, now, route, via } = h.props;
    const { environmentId } = route.params;
    const { section } = route.search;
    const title = directoryTitle(section);
    const target = { signIn: !local, environmentId };
    const query = route.search.q?.trim().toLowerCase() ?? "";
    const matches = (name: string) => name.toLowerCase().includes(query);
    const directorySearch = () =>
      FilterBar(h).children(
        FilterSearch(h, {
          label: section
            ? "Search " + section
            : "Search endpoints and destinations",
          placeholder: section
            ? "Search " + section
            : "Search by endpoint or destination name",
          value: route.search.q,
          clear: query
            ? href(
                AppRoute.Connections({
                  params: route.params,
                  search: { section },
                }),
              )
            : null,
          onSubmit: (text) => ConnectionsPageMessage.Searched({ text }),
        }),
      );
    const pushed = WatchRules.pushes(h.props.freshness);

    const sourceHref = (source: string, hash = "") =>
      `${href(AppRoute.Source({ params: { environmentId, source } }))}${hash}`;

    /** How each destination stands, once the day's activity is read. */
    const healthOf = (name: string): DestinationActivity | null =>
      AsyncResult.isSuccess(h.queries.activity)
        ? (h.queries.activity.value.destinations.find(
            (each) => each.destination === name,
          ) ?? DestinationHealth.quiet(name))
        : null;

    /**
     * Whether the activity read every pending delivery: when it did not, a
     * destination it lists nothing retrying of may have some all the same,
     * and one it does not list at all is not known to be quiet.
     */
    const retryingMore =
      AsyncResult.isSuccess(h.queries.activity) &&
      h.queries.activity.value.retryingMore;

    /** Its state, by the Overview's rule, once the activity is read. */
    const stateOf = (
      health: DestinationActivity | null,
    ): DestinationHealth.State | null =>
      health === null ? null : DestinationHealth.of(health, retryingMore);

    /** What puts a source right: a link, or **Connect**, which opens the dialog. */
    const fixOf = (source: SourceOverview, fix: SourceSetup.Fix) =>
      fix === "route"
        ? // Drawn as the links beside it are, above the row's link.
          h.button
            .attrs({
              type: "button",
              "aria-label": `Connect ${source.name}`,
            })
            .class(
              cn(
                "relative z-10 font-medium whitespace-nowrap text-foreground underline decoration-input underline-offset-3 transition-colors duration-150 hover:decoration-current",
              ),
            )
            .on("click", () =>
              ConnectionsPageMessage.ClickedConnect({ source: source.name }),
            )
            .children("Connect")
        : TextLink(h, {
            href: sourceHref(source.name, fix === "secret" ? "#secret" : ""),
            class: cn("relative z-10 font-medium whitespace-nowrap"),
          }).children(SourceSetup.fixWords(fix, "whole"));

    // The head.

    // What the version counts is said on hover. Before anything is
    // applied there is no version to name, so there is no badge.
    const versionBadge = (applied: AppliedRouting) =>
      applied.appliedAt !== null &&
      Badge(h)
        .attr(
          "title",
          "Counts every change: applied with dh apply, or connected here",
        )
        .children(
          Icons.File(h, 12),
          `Version ${applied.version} · applied ${Format.ago(now, applied.appliedAt)}`,
        );

    /** **New endpoint**: in the head, or the empty screen's one action. */
    const newConnection = () =>
      Button(h, {
        size: "sm",
        onPress: ConnectionsPageMessage.ClickedAddDestination(),
      })
        .attr("data-slot", "new-connection")
        .children(Icons.Plus(h, 14), "New endpoint");

    const head = (applied: AppliedRouting | undefined, empty = false) =>
      PageHeader(h, {
        title,
        actions: h.div.class(cn("flex flex-wrap items-center gap-2")).children(
          section !== "subscribers" &&
            applied !== undefined &&
            versionBadge(applied),
          section !== "subscribers" &&
            CopyButton(h, {
              key: "setup",
              props: {
                label: "Copy setup for agent",
                caption: "Copy setup for agent",
                text: AgentPrompt.setup(
                  environmentId,
                  section === "destinations" ? "destination" : "receive",
                ),
              },
            }),
          section !== "subscribers" &&
            CopyButton(h, {
              key: "apply",
              props: {
                text: RoutingCommands.apply(target),
                label: "Copy the command that applies the config file",
                caption: "dh apply",
              },
            }),
          section !== "subscribers" &&
            applied !== undefined &&
            !empty &&
            newConnection(),
        ),
      });

    // Where webhooks go.

    /** A destination's tile: the cloud sends it, or a machine does. */
    const destinationMark = (listen: boolean) =>
      MarkTile(h, { size: "sm", class: cn("text-muted-foreground") }).children(
        listen
          ? Icons.Terminal(h, glyphSize("sm"))
          : Icons.Globe(h, glyphSize("sm")),
      );

    /**
     * A source routing names, and what it sent: how it stands is its row
     * in the table below, beside what puts it right.
     */
    const sourceEnd = (
      row: RoutingMap.MapRow,
      overview: SourceOverview | undefined,
    ) =>
      RouteEnd(h)
        .key(row.source)
        .attr("data-route", row.source)
        .children(
          h.div.class(cn("flex min-w-0 items-center gap-2")).children(
            SourceMark(h, overview?.verify ?? null, { size: "sm" }),
            TextLink(h, {
              href: sourceHref(row.source),
              class: cn("truncate font-medium no-underline hover:underline"),
            }).children(row.source),
            h.span.class(cn("flex-1")),
            overview !== undefined &&
              h.span
                .class(cn("text-xs whitespace-nowrap text-muted-foreground"))
                .children(`${Format.count(overview.counts.received)} received`),
          ),
          row.destinations.length === 0 &&
            h.div
              .class(cn("mt-1 text-xs text-muted-foreground"))
              .children("Sent nowhere"),
          // Where it goes, in words, where the lines are not drawn: wrapped,
          // since it is the only place a phone says it.
          row.destinations.length > 0 &&
            h.div
              .class(
                cn(
                  "mt-1 text-xs wrap-break-word text-muted-foreground sm:hidden",
                ),
              )
              .children(
                `To ${row.destinations.map((each) => each.name).join(", ")}`,
              ),
        );

    /**
     * A source routing does not name, which sent webhooks all the same:
     * drawn faint, with no line. How it stands, and **Connect**, are its
     * row's below.
     */
    const unroutedEnd = (overview: SourceOverview) =>
      RouteEnd(h, { look: "faint" })
        .key(`unrouted:${overview.name}`)
        .attr("data-unrouted", overview.name)
        .children(
          h.div
            .class(cn("flex min-w-0 items-center gap-2 text-muted-foreground"))
            .children(
              SourceMark(h, overview.verify, { size: "sm" }),
              TextLink(h, {
                href: sourceHref(overview.name),
                class: cn(
                  "truncate font-medium text-foreground no-underline hover:underline",
                ),
              }).children(overview.name),
              h.span.class(cn("flex-1")),
              h.span
                .class(cn("text-xs whitespace-nowrap"))
                .children(`${Format.count(overview.counts.received)} received`),
            ),
        );

    /**
     * A destination: how it stands, how much was delivered and what it
     * last answered. Where it is, and that a machine sends it, are its
     * row's below; its tile's mark is a terminal for a machine's.
     */
    const destinationEnd = (
      applied: AppliedRouting,
      destination: RoutingMap.MapDestination,
      health: DestinationActivity | null,
      connected: boolean,
    ) => {
      const state = stateOf(health);
      return RouteEnd(h, {
        look:
          state !== null && DestinationHealth.needsPerson(state)
            ? "marked"
            : "default",
      })
        .key(destination.name)
        .attr("data-to", destination.name)
        .children(
          h.div.class(cn("flex min-w-0 items-center gap-2")).children(
            destinationMark(destination.listen),
            TextLink(h, {
              href: href(
                AppRoute.Deliveries({
                  params: { environmentId },
                  search: { destination: destination.name },
                }),
              ),
              class: cn("truncate font-medium no-underline hover:underline"),
            }).children(destination.name),
            h.span.class(cn("flex-1")),
            // No source is connected to it, so nothing is sent there: that
            // is its state, whatever its health would be.
            !connected &&
              Badge(h)
                .attr("data-slot", "not-connected")
                .children("Not connected"),
            connected &&
              state !== null &&
              Badge(h, { variant: healthBadge[state] })
                .attr("data-health", state)
                .children(
                  DestinationHealth.needsPerson(state) &&
                    Icons.TriangleAlert(h, 11),
                  DestinationHealth.label(state),
                ),
          ),
          health !== null &&
            h.div
              .class(cn("mt-1 truncate text-xs"))
              .attr(
                "title",
                health.lastAttempt === null
                  ? undefined
                  : Format.moment(health.lastAttempt.at),
              )
              .children(DestinationHealth.mapLine(health)),
        );
    };

    const mapSection = (
      applied: AppliedRouting,
      overview: SourcesOverview | undefined,
    ) => {
      const rows = RoutingMap.mapOf(applied.definition);
      const destinations = RoutingMap.destinationsOf(applied.definition, rows);
      const unrouted = RoutingMap.unroutedOf(overview?.sources ?? []).flatMap(
        (name) => overview?.sources.find((each) => each.name === name) ?? [],
      );
      const idle = RoutingMap.unconnected(applied.definition);
      const lines: Array<RouteLine> = rows.flatMap((row, from) =>
        row.destinations.map((destination) => {
          const to = destinations.findIndex(
            (each) => each.name === destination.name,
          );
          const state = stateOf(healthOf(destination.name));
          const failing =
            state !== null && DestinationHealth.needsPerson(state);
          const retrying = state === "Retrying";
          return {
            key: `${row.source}>${destination.name}`,
            from,
            to,
            tone: failing ? "destructive" : retrying ? "warning" : "default",
            pattern: failing ? "dashed" : retrying ? "dotted" : "solid",
            attrs: { "data-line": `${row.source} ${destination.name}` },
          };
        }),
      );
      const starts = rows.length + unrouted.length;

      return Section(h)
        .attr("data-slot", "connections")
        .children(
          SectionHeader(h, {
            title: "Where webhooks go",
            actions: h.span
              .class(cn("text-xs text-muted-foreground"))
              .children("Last day"),
          }),
          Card(h, { class: cn("bg-muted p-4") }).children(
            starts === 0 && destinations.length === 0
              ? State(h, {
                  title: "No endpoints",
                  text: "Forward incoming webhooks to your app or local handler.",
                })
              : RouteMap(h).children(
                  RouteSide(h).children(
                    rows.map((row) =>
                      sourceEnd(
                        row,
                        overview?.sources.find(
                          (each) => each.name === row.source,
                        ),
                      ),
                    ),
                    unrouted.map(unroutedEnd),
                  ),
                  RouteLines(h, {
                    start: starts,
                    end: destinations.length,
                    lines,
                  }),
                  RouteSide(h).children(
                    destinations.map((destination) =>
                      destinationEnd(
                        applied,
                        destination,
                        healthOf(destination.name),
                        !idle.includes(destination.name),
                      ),
                    ),
                  ),
                ),
            // The lines are hidden from a screen reader, so the map is said
            // in words for one; on screen the lines say it.
            (rows.length > 0 || idle.length > 0) &&
              h.p
                .attr("data-slot", "routes")
                .class(cn("sr-only"))
                .children(
                  RoutingMap.routesText(rows),
                  idle.length > 0 && rows.length > 0 && " ",
                  idle.length > 0 &&
                    h.span
                      .attr("data-slot", "unconnected")
                      .children(RoutingMap.unconnectedText(idle)),
                ),
            AsyncResult.isFailure(h.queries.activity) &&
              h.p
                .class(cn("mt-3 text-xs text-muted-foreground"))
                .children("Health unavailable"),
          ),
        );
    };

    // Sources.

    /** Its secret, the provider's: which one, or what its absence means. */
    const sourceSecret = (source: SourceOverview) => {
      const state = SourceSetup.secretState(source);
      switch (state._tag) {
        case "Unchecked":
          return null;
        case "Missing":
          return h.span
            .class(
              cn(
                state.mode === "enforce"
                  ? "text-destructive"
                  : "text-muted-foreground",
              ),
            )
            .children(state.text);
        case "Set":
          return h.span
            .class(cn("text-muted-foreground"))
            .attr("title", `Set ${Format.ago(now, state.setAt)}`)
            .children(
              `${state.label} ending `,
              Code(h, { class: cn("text-foreground") }).children(
                state.lastFour,
              ),
            );
      }
    };

    const sourceRow = (source: SourceOverview) => {
      const address = `${ingest}/${source.name}`;
      const standing = SourceSetup.standing(source);
      return TableRow(h, {
        link: true,
        class: cn(
          "max-sm:grid max-sm:grid-cols-2 max-sm:items-center max-sm:border-b max-sm:px-3 max-sm:py-2 max-sm:last:border-b-0",
        ),
      })
        .key(source.name)
        .attr("data-source", source.name)
        .children(
          TableCell(h, {
            class: cn(
              "max-sm:h-auto max-sm:border-0 max-sm:px-0 max-sm:first:pl-0",
            ),
          }).children(
            h.div.class(cn("flex min-w-0 items-center gap-2")).children(
              SourceMark(h, source.verify, { size: "sm" }),
              RowLink(h, {
                href: sourceHref(source.name),
                class: cn("truncate font-medium"),
              }).children(source.name),
            ),
          ),
          TableCell(h, { class: cn("max-w-52 max-lg:hidden") }).children(
            // Above the row's link, so the copy button can be pressed.
            h.div
              .class(
                cn(
                  "relative z-10 flex w-fit max-w-full items-center gap-1.5 font-mono text-xs text-muted-foreground",
                ),
              )
              .children(
                h.span
                  .class(cn("truncate"))
                  .attr("title", address)
                  .children(bare(address)),
                CopyButton(h, {
                  key: `copy-source:${source.name}`,
                  props: {
                    text: address,
                    label: `Copy the address ${source.name} is sent to`,
                  },
                }),
              ),
          ),
          TableCell(h, {
            class: cn(
              "max-w-80 py-2 whitespace-normal max-sm:h-auto max-sm:border-0 max-sm:p-0",
            ),
          }).children(
            h.div.class(cn("leading-snug")).children(
              h.div
                .class(
                  cn("flex flex-wrap items-center gap-1.5 max-sm:justify-end"),
                )
                .children(
                  Status(h, {
                    class: cn(
                      standing.tone === "none" && "text-muted-foreground",
                      standing.tone === "destructive" && "text-destructive",
                    ),
                  }).children(Dot(h, { tone: standing.tone }), standing.label),
                  source.verify?.mode === "report" &&
                    standing.fix !== null &&
                    Badge(h, { variant: "warning" }).children("Report"),
                ),
              source.verify !== null &&
                h.div
                  .class(cn("truncate text-xs max-sm:hidden"))
                  .children(sourceSecret(source)),
            ),
          ),
          TableCell(h, {
            align: "end",
            class: cn(
              "max-sm:col-span-2 max-sm:h-auto max-sm:max-w-none max-sm:border-0 max-sm:px-0 max-sm:pt-2",
            ),
          }).children(
            h.div
              .class(
                cn(
                  "flex items-center justify-end gap-3 max-sm:justify-start max-sm:gap-5",
                ),
              )
              .children(
                standing.fix !== null && fixOf(source, standing.fix),
                TextLink(h, {
                  href: href(
                    AppRoute.Requests({
                      params: route.params,
                      search: { source: source.name },
                    }),
                  ),
                  class: cn("relative z-10 text-xs"),
                })
                  .attr("aria-label", `Activity for ${source.name}`)
                  .children("Activity"),
              ),
          ),
        );
    };

    /** Sources only seen, past the fifty busiest the overview lists. */
    const unlistedSources = (count: number) =>
      `+${Format.count(count)} quieter ${count === 1 ? "source" : "sources"} in the last day`;

    const sourcesHeader = () =>
      section !== "sources" && SectionHeader(h, { title: "Sources" });

    const sourcesSection = (overview: SourcesOverview) => {
      const visible = overview.sources.filter(
        (source) => matches(source.name) || source.destinations.some(matches),
      );
      return Section(h)
        .attr("data-slot", "sources")
        .children(
          sourcesHeader(),
          visible.length === 0
            ? Card(h).children(
                State(h, {
                  title: query ? "No matching sources" : "No sources yet",
                }),
              )
            : TableFrame(h, { class: cn("overflow-x-auto") }).children(
                Table(h, { class: cn("max-sm:block") }).children(
                  TableHeader(h)
                    .class(cn("max-sm:sr-only"))
                    .children(
                      h.tr.children(
                        TableHead(h).children("Source"),
                        TableHead(h, { class: cn("max-lg:hidden") }).children(
                          "Address",
                        ),
                        TableHead(h).children("Verification"),
                        TableHead(h).children(
                          h.span.class(cn("sr-only")).children("Actions"),
                        ),
                      ),
                    ),
                  TableBody(h)
                    .class(cn("max-sm:block"))
                    .children(visible.map(sourceRow)),
                ),
              ),
          overview.unlisted > 0 &&
            h.p
              .attr("data-slot", "unlisted-sources")
              .class(cn("mt-2 text-xs text-muted-foreground"))
              .children(unlistedSources(overview.unlisted)),
        );
    };
    // Destinations.

    const destinationRow = (
      applied: AppliedRouting,
      name: string,
      secrets: ReadonlyArray<SecretSummary> | undefined,
      lookup: "reading" | "failed" | "read",
      notInConfig: NotInConfig.OfDestination | null,
    ) => {
      const destination = applied.definition.destinations[name];
      const listen = destination?.via === "listen";
      const summary =
        secrets?.find(
          (secret) => secret.kind === "destination" && secret.name === name,
        ) ?? null;
      const health = healthOf(name);
      const state = stateOf(health);
      const totals =
        health && !retryingMore ? DestinationHealth.deliveredOf(health) : null;
      const url = Actions.describe(destination?.url ?? "");
      // Where it is, and how it is reached where that is not as usual:
      // which sources go there is the map's lines, and its health the
      // map's badge.
      const facts = [
        destination?.events
          ? "Outgoing · " + destination.events.join(", ")
          : null,
        listen ? "via dh listen" : null,
        destination?.timeoutSeconds === undefined
          ? null
          : `${destination.timeoutSeconds} s to answer`,
        // A machine's delivery is never retried, whatever routing says.
        listen || destination?.retries === undefined
          ? null
          : destination.retries === 0
            ? "no retries"
            : `${destination.retries} ${destination.retries === 1 ? "retry" : "retries"}`,
      ].filter((fact) => fact !== null);
      return TableRow(h, {
        marked: state !== null && DestinationHealth.needsPerson(state),
      })
        .key(
          destination?.events
            ? name + "#" + (applied.endpointGenerations?.[name] ?? 0)
            : name,
        )
        .attrs({ "data-destination": name, id: `destination-${name}` })
        .children(
          TableCell(h, { class: cn("py-2 max-sm:max-w-36") }).children(
            h.div.class(cn("flex min-w-0 items-center gap-2")).children(
              destinationMark(listen),
              h.div.class(cn("min-w-0 leading-snug")).children(
                h.div.class(cn("flex min-w-0 items-center gap-2")).children(
                  TextLink(h, {
                    href: href(
                      AppRoute.Deliveries({
                        params: { environmentId },
                        search: {
                          destination: name,
                          direction:
                            section === "subscribers"
                              ? "outgoing"
                              : section === "destinations"
                                ? "incoming"
                                : undefined,
                        },
                      }),
                    ),
                    class: cn(
                      "block truncate font-medium no-underline hover:underline",
                    ),
                  }).children(name),
                  notInConfig !== null &&
                    h.span.attr("data-slot", "not-in-config").children(
                      BadgeTip(h, {
                        key: `not-in-config:${name}`,
                        props: {
                          text: "Not in config",
                          tip: "Added here: dh apply refuses the config file until it has this too",
                          variant: "warning",
                        },
                      }),
                    ),
                ),
                // The address gives way to the facts, so a long one does
                // not push them out of the row.
                h.div
                  .class(cn("flex min-w-0 text-xs text-muted-foreground"))
                  .children(
                    h.span
                      .class(cn("truncate font-mono"))
                      .attr("title", url)
                      .children(url),
                    facts.length > 0 &&
                      h.span
                        .class(cn("shrink-0 whitespace-pre"))
                        .children(` · ${facts.join(" · ")}`),
                  ),
              ),
            ),
          ),
          TableCell(h, { class: cn("max-sm:px-1") }).children(
            state &&
              Badge(h, { variant: healthBadge[state] }).children(
                DestinationHealth.label(state),
              ),
          ),
          TableCell(h, { hideBelow: "md" }).children(
            health?.lastAttempt
              ? DestinationHealth.lastAnswer(health.lastAttempt)
              : "—",
          ),
          TableCell(h, { hideBelow: "md" }).children(
            totals?.of ? Format.percent(totals.delivered, totals.of) : "—",
          ),
          TableCell(h, {
            class: cn("w-0 max-w-none py-2 whitespace-normal"),
          }).children(
            destination && Actions.internal(destination.url)
              ? TextLink(h, {
                  href: href(
                    AppRoute.Connections({
                      params: { environmentId },
                      search: { section: "routes" },
                    }),
                  ),
                }).children("View route")
              : h.details.class(cn("min-w-20 open:min-w-60")).children(
                  h.summary
                    .class(cn("cursor-pointer text-sm font-medium"))
                    .children("Manage"),
                  DestinationSecret(h, {
                    key: name,
                    props: {
                      environmentId,
                      destination: name,
                      summary,
                      now,
                      lookup,
                      pushed,
                    },
                  }),
                ),
          ),
          TableCell(h, { align: "end", class: cn("py-2") }).children(
            destination &&
              !Actions.internal(destination.url) &&
              CopyButton(h, {
                key: "agent:" + name,
                props: {
                  text: AgentPrompt.endpoint(environmentId, name),
                  label: "Copy setup for agent for " + name,
                },
              }),
            notInConfig !== null &&
              destination !== undefined &&
              AddToConfig(h, {
                key: `add:${name}`,
                props: {
                  environmentId,
                  name,
                  destinations: notInConfig.destination
                    ? [
                        {
                          name,
                          url: destination.url,
                          events: destination.events,
                          ...(destination.timeoutSeconds === undefined
                            ? {}
                            : { timeoutSeconds: destination.timeoutSeconds }),
                          ...(destination.retries === undefined
                            ? {}
                            : { retries: destination.retries }),
                          ...(destination.via === undefined
                            ? {}
                            : { via: destination.via }),
                        },
                      ]
                    : [],
                  sources:
                    applied.added.sources?.filter((s) =>
                      notInConfig.connections.some((c) => c.source === s.name),
                    ) ?? [],
                  connections: notInConfig.connections,
                  local,
                },
              }),
          ),
        );
    };

    const destinationsSection = (
      applied: AppliedRouting,
      sources: AsyncResult.AsyncResult<SourcesOverview, unknown>,
    ) => {
      // Match both ends of a route. Keep the full applied definition for
      // signing, config snippets and writes even when rows are hidden.
      const related = new Set<string>(
        applied.definition.connections
          .filter((c) => matches(c.source))
          .map((c) => c.destination),
      );
      const names = DestinationHealth.ordered(
        Object.keys(applied.definition.destinations)
          .filter(
            (name) =>
              section === undefined ||
              Boolean(applied.definition.destinations[name]?.events) ===
                (section === "subscribers"),
          )
          .filter((name) => matches(name) || related.has(name))
          .sort()
          .map((name) => healthOf(name) ?? DestinationHealth.quiet(name)),
        retryingMore,
      ).map((each) => each.destination);
      const secrets = AsyncResult.isSuccess(h.queries.secrets)
        ? h.queries.secrets.value
        : undefined;
      const lookup = AsyncResult.isSuccess(h.queries.secrets)
        ? "read"
        : AsyncResult.isFailure(h.queries.secrets)
          ? "failed"
          : "reading";
      const connected = new Set<string>(
        applied.definition.connections.map((each) => each.source),
      );
      const notInConfig = NotInConfig.of(applied);
      return Section(h)
        .attr("data-slot", "destinations")
        .children(
          section !== "destinations" &&
            SectionHeader(h, {
              title:
                section === "subscribers"
                  ? "Subscribed endpoints"
                  : "Destinations",
            }),
          names.length === 0
            ? Card(h).children(
                State(h, {
                  title:
                    section === "subscribers"
                      ? query
                        ? "No matching subscribers"
                        : "No subscribers yet"
                      : query
                        ? "No matching destinations"
                        : "No destinations",
                }),
              )
            : TableFrame(h, { class: cn("overflow-x-auto") }).children(
                Table(h).children(
                  TableHeader(h).children(
                    h.tr.children(
                      TableHead(h).children("Destination"),
                      TableHead(h).children("State"),
                      TableHead(h, { hideBelow: "md" }).children(
                        "Last response",
                      ),
                      TableHead(h, { hideBelow: "md" }).children("Delivered"),
                      TableHead(h).children(
                        h.span
                          .class(cn("max-sm:hidden"))
                          .children("Signing secret"),
                        h.span.class(cn("sm:hidden")).children("Secret"),
                      ),
                      TableHead(h).children(
                        h.span.class(cn("sr-only")).children("Actions"),
                      ),
                    ),
                  ),
                  TableBody(h).children(
                    names.map((name) =>
                      destinationRow(
                        applied,
                        name,
                        secrets,
                        lookup,
                        NotInConfig.ofDestination(notInConfig, name),
                      ),
                    ),
                  ),
                ),
              ),
          names.length > 0 &&
            VerifyInCode(h, {
              props: {
                carries: carriesNow(sources, connected),
              },
            }),
        );
    };

    /**
     * The connect dialog: **New endpoint**, with a source to type, or
     * **Connect** for one source. Drawn once routing is read, which the
     * form names its destination by (`Setup.destinationName`).
     */
    const connectDialog = (applied: AppliedRouting) => {
      const source = model.connecting?.source ?? null;
      const provider = model.connecting?.provider ?? null;
      // Polar and GitHub can be set up at the provider; any other preset,
      // and Any HTTP sender, take the connect form, as on Get started.
      const guided =
        provider !== null && isGuided(provider) ? provider : undefined;
      const verify =
        provider !== null ? provider : Setup.verificationFor(applied, source);
      const option = (
        key: string,
        pressed: boolean,
        onPress: typeof ConnectionsPageMessage.Type,
      ) =>
        Button(h, {
          variant: pressed ? "secondary" : "outline",
          class: cn(
            "h-auto min-w-0 justify-start gap-2 px-3 py-2.5 text-left whitespace-normal",
            pressed && "border-foreground",
          ),
          onPress,
        })
          .key(key)
          .attr("aria-pressed", pressed ? "true" : "false")
          .attr("data-provider", key);
      return AlertDialog(h, {
        props: { open: model.connecting !== null },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => ConnectionsPageMessage.ClosedConnect(),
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
                  // Wide enough for the form to stay one row.
                  class: cn(
                    "max-w-2xl overflow-y-auto data-[ending-style]:transition-none",
                  ),
                })
                  .attr("data-slot", "connect-dialog")
                  .children(
                    AlertDialogHeader(h).children(
                      AlertDialogTitle(h, alertDialog).children(
                        source === null ? "New endpoint" : `Connect ${source}`,
                      ),
                    ),
                    guided !== undefined &&
                      Button(h, {
                        variant: "ghost",
                        size: "icon-sm",
                        class: cn("absolute top-4 right-4"),
                        onPress: ConnectionsPageMessage.ClosedConnect(),
                      })
                        .attr("aria-label", "Close")
                        .children(Icons.X(h)),
                    source === null &&
                      h.div
                        .class(cn("grid grid-cols-2 gap-2 sm:grid-cols-4"))
                        .children(
                          option(
                            "other",
                            provider === null,
                            ConnectionsPageMessage.ChoseProvider({
                              provider: null,
                            }),
                          ).children(Icons.Webhook(h, 18), "Any HTTP sender"),
                          providerChoices.map((item) =>
                            option(
                              item.name,
                              provider === item.name,
                              ConnectionsPageMessage.ChoseProvider({
                                provider: item.name,
                              }),
                            ).children(ProviderMark(h, item), item.title),
                          ),
                        ),
                    guided !== undefined
                      ? ProviderSetup(
                          h,
                          {
                            provider: guided,
                            environmentId,
                            via,
                            destinations: Setup.destinationsOf(applied),
                          },
                          local ? undefined : h.queries.providers,
                        )
                      : ConnectForm(h, {
                          key: `connect:${source ?? provider ?? ""}`,
                          props: {
                            environmentId,
                            source,
                            ...(verify === undefined ? {} : { verify }),
                            via,
                            destinations: Setup.destinationsOf(applied),
                            pushed,
                          },
                          onEmit: {
                            Connected: (event) =>
                              event.verify !== undefined ||
                              !matches(event.source)
                                ? ConnectionsPageMessage.PreparedSource({
                                    source: event.source,
                                  })
                                : ConnectionsPageMessage.Connected(),
                          },
                        }),
                    guided === undefined &&
                      AlertDialogFooter(h).children(
                        Button(h, {
                          variant: "outline",
                          onPress: ConnectionsPageMessage.ClosedConnect(),
                        }).children("Cancel"),
                      ),
                  ),
              ),
            ),
          ),
      });
    };

    return Page(h, { width: "full" }).children(
      AsyncResult.match(h.queries.routing, {
        onInitial: () => [head(undefined), Loading(h, { shape: "detail" })],
        onFailure: (failed) => [head(undefined), Problem(h, failureOf(failed))],
        onSuccess: ({ value: applied }) => {
          const sources = AsyncResult.isSuccess(h.queries.sources)
            ? routedBy(applied, h.queries.sources.value)
            : undefined;
          const cancelled =
            route.search.approval === "cancelled" &&
            model.connecting === null &&
            h.p
              .attr("role", "status")
              .class(cn("text-sm text-muted-foreground"))
              .children("Authorization cancelled. No connection was created.");
          if (section === "routes")
            return [
              PageHeader(h, { title }),
              Routes(h, {
                key: environmentId + ":" + applied.version,
                props: {
                  ...summary(applied),
                  environmentId,
                  initial: route.search.q ?? "",
                },
              }),
            ];
          if (section === "subscribers")
            return [
              head(applied),
              Sending(h, {
                key: environmentId + (route.search.draft ?? ""),
                props: {
                  draft: route.search.draft,
                  manage: true,
                  environmentId,
                  environment: h.props.environment ?? environmentId,
                  pushed,
                  subscribers: subscribersOf(applied.definition.destinations),
                },
              }),
              directorySearch(),
              destinationsSection(applied, h.queries.sources),
            ];
          if (section === "destinations")
            return [
              head(applied),
              cancelled,
              directorySearch(),
              destinationsSection(applied, h.queries.sources),
              connectDialog(applied),
            ];
          // Nothing routed and nothing received: one empty state, not an
          // empty map, an empty table of sources and one of destinations.
          const bare =
            RoutingMap.mapOf(applied.definition).length === 0 &&
            Object.values(applied.definition.destinations).every(
              (d) => section === "sources" && d.events !== undefined,
            );
          if (bare && AsyncResult.isInitial(h.queries.sources)) {
            return [head(applied, true), Loading(h, { shape: "detail" })];
          }
          if (
            bare &&
            sources !== undefined &&
            sources.sources.length === 0 &&
            sources.unlisted === 0
          ) {
            return [
              head(applied, true),
              cancelled,
              Card(h)
                .attr("data-slot", "no-connections")
                .children(
                  State(h, {
                    title:
                      section === "sources" ? "No sources" : "No endpoints",
                    text: "Forward incoming webhooks to your app or local handler.",
                    action: newConnection(),
                  }),
                ),
              connectDialog(applied),
            ];
          }
          return [
            head(applied),
            cancelled,
            directorySearch(),
            AsyncResult.match(h.queries.sources, {
              onInitial: () =>
                Section(h).children(
                  sourcesHeader(),
                  Card(h).children(Loading(h, { shape: "table" })),
                ),
              onFailure: (failed) =>
                Section(h).children(
                  sourcesHeader(),
                  Card(h).children(Problem(h, failureOf(failed))),
                ),
              onSuccess: ({ value }) =>
                sourcesSection(routedBy(applied, value)),
            }),
            !section &&
              !bare &&
              destinationsSection(applied, h.queries.sources),
            !bare && !query && mapSection(applied, sources),
            connectDialog(applied),
          ];
        },
      }),
    );
  },
});

export const ConnectionsPage = ConnectionsPageNoDeps.pipe(
  Component.provide([
    GetProviders.layer,
    GetRouting.layer,
    GetSources.layer,
    ListSecrets.layer,
    GetActivity.layer,
  ]),
);
