/**
 * The Connections screen (docs/signatures.md, "The dashboard"): routing
 * first, and how each end of it stands beside it.
 *
 * - The head says where routing comes from (the config file, `dh apply`),
 *   which version is applied, and copies the command that applies it.
 * - **Where webhooks go**: each source routing names, each destination,
 *   and a line for each connection (`#ui/route-map`, `domain/RoutingMap.ts`).
 *   A source says what it sent in the last day and how it stands with
 *   verification, with what puts it right (`SourceSetup.standing`); a
 *   destination how it stands (`domain/DestinationHealth.ts`, the
 *   Overview's rule and words, read off the day's activity) and what it
 *   last answered. A route to a destination that needs a person is drawn
 *   red and dashed. A few sources webhooks came from that routing does not
 *   name are drawn after the rest, faint, with **Add to config**.
 * - **Sources**, incoming: a table, one source a row: its provider's mark,
 *   the address to give the provider, its standing and its secret (the
 *   provider's, which its webhooks are checked with), the day's count and
 *   how many are held, and what puts it right. Each leads to its own
 *   screen.
 * - **Destinations**, outgoing: a table, one destination a row: its
 *   address, its health and last answer, and its signing secret (ours,
 *   which your app checks a delivery with: `DestinationSecret`, reveal it,
 *   roll it); and below them, folded, how to verify a delivery in code,
 *   with what a delivery carries (`VerifyInCode`).
 *
 * The two kinds of secret are said apart on purpose: a source's is the
 * provider's, a destination's is Durablehooks'. Routing itself is
 * read-only here: it is applied from a config file with `dh apply`, and so
 * is how a source verifies. **Add to config** says what to write
 * (`AddToConfig`); secrets are set here, or from the terminal.
 */
import type { DestinationActivity } from "@durablehooks/delivery/application/Activity";
import { SourceOverview, SourcesOverview } from "@durablehooks/api/Sources";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import type { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Badge, type BadgeVariant } from "#ui/badge";
import { glyphSize, MarkTile } from "#ui/brand";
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
import { CopyButton } from "../../components/CopyButton.ts";
import { HealthStatus, LastAnswer } from "../../components/Health.ts";
import { failureOf, Problem } from "../../components/Parts.ts";
import { SourceMark } from "../../components/Provider.ts";
import * as DestinationHealth from "../../domain/DestinationHealth.ts";
import * as RoutingCommands from "../../domain/RoutingCommands.ts";
import * as RoutingMap from "../../domain/RoutingMap.ts";
import * as SourceSetup from "../../domain/SourceSetup.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import { GetActivity } from "../../queries/GetActivity.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { GetSources } from "../../queries/GetSources.ts";
import { ListSecrets } from "../../queries/ListSecrets.ts";
import { AppRoute, href } from "../../routes.ts";
import { AddToConfig } from "./AddToConfig.ts";
import { DestinationSecret } from "./DestinationSecret.ts";
import { docsPage, VerifyInCode } from "./VerifyInCode.ts";

const ConnectionsRoute = AppRoute.subset(["Connections"]);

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
    "webhook-id, webhook-timestamp and webhook-signature: our signature, with the destination's secret, unless the sender sent webhook-* headers of its own (above).",
    ...(verifying.length === 0
      ? []
      : [
          `x-durablehooks-verified: true or false, from ${verifying.map((source) => source.name).join(", ")}, which ${verifying.length === 1 ? "verifies" : "verify"}.`,
        ]),
    ...fresh.map(
      (source) =>
        `A fresh ${source.verify?.preset?.title ?? source.verify?.scheme ?? ""} signature on what ${source.name} verified, made with ${source.name}'s own secret at every attempt.`,
    ),
    "x-durablehooks-test: true on a test event's deliveries, and on no other.",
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
          ? "The sources could not be read just now, so whether they add x-durablehooks-verified or a provider's fresh signature is not said here."
          : "The sources are still being read, so whether they add x-durablehooks-verified or a provider's fresh signature is not said yet.",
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
    now: Schema.DateTimeUtc,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
    /** Whether the stack runs with sign-in off, on its developer's machine. */
    local: Schema.Boolean,
    /** How fresh the page is kept: while Live, a command's change is pushed. */
    freshness: WatchRules.Freshness,
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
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
  init: () => ({}),
  update: {},
  head: () => [Head.title("Connections")],
  view: (h) => {
    const { ingest, local, now, route } = h.props;
    const { environmentId } = route.params;
    const target = { signIn: !local, environmentId };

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

    /** What puts a source right, as a link, or the dialog that says it. */
    const fixOf = (
      source: SourceOverview,
      fix: SourceSetup.Fix,
      room: "short" | "whole",
      destinations: ReadonlyArray<string>,
    ) =>
      fix === "route"
        ? AddToConfig(h, {
            key: `add:${room}:${source.name}`,
            props: {
              environmentId,
              source: source.name,
              destinations,
              local,
            },
          })
        : TextLink(h, {
            href: sourceHref(source.name, fix === "secret" ? "#secret" : ""),
            class: cn("relative z-10 font-medium whitespace-nowrap"),
          }).children(SourceSetup.fixWords(fix, room));

    // The head.

    const versionBadge = (applied: AppliedRouting) =>
      Badge(h).children(
        Icons.File(h, 12),
        applied.appliedAt === null
          ? "Nothing applied yet"
          : `Version ${applied.version} · applied ${Format.ago(now, applied.appliedAt)}`,
      );

    const head = (applied: AppliedRouting | undefined) =>
      PageHeader(h, {
        title: "Connections",
        description: local
          ? "From durablehooks.config.ts: edit it, then run dh apply."
          : "Routing is read-only here: it is applied with dh apply and an API key.",
        actions: h.div.class(cn("flex flex-wrap items-center gap-2")).children(
          applied !== undefined && versionBadge(applied),
          CopyButton(h, {
            key: "apply",
            props: {
              text: RoutingCommands.apply(target),
              label: "Copy the command that applies the config file",
              caption: "dh apply",
            },
          }),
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

    /** A source routing names: what it sent, and how it stands. */
    const sourceEnd = (
      row: RoutingMap.MapRow,
      overview: SourceOverview | undefined,
    ) => {
      const standing =
        overview === undefined ? undefined : SourceSetup.standing(overview);
      return RouteEnd(h)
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
          h.div
            .class(cn("mt-1 flex min-w-0 items-center gap-1.5 text-xs"))
            .children(
              overview !== undefined &&
                standing !== undefined &&
                Status(h, {
                  class: cn(
                    "min-w-0",
                    standing.tone === "none" && "text-muted-foreground",
                    standing.tone === "destructive" && "text-destructive",
                  ),
                }).children(
                  Dot(h, { tone: standing.tone }),
                  h.span.class(cn("truncate")).children(
                    // Verified, it says how; otherwise what is wrong.
                    standing.tone === "success"
                      ? SourceSetup.mapCaption(overview.verify)
                      : standing.label,
                  ),
                ),
              overview !== undefined &&
                standing?.fix !== null &&
                standing?.fix !== undefined &&
                h.span.class(cn("text-muted-foreground")).children("·"),
              overview !== undefined &&
                standing?.fix !== null &&
                standing?.fix !== undefined &&
                fixOf(overview, standing.fix, "short", []),
              row.destinations.length === 0 &&
                h.span
                  .class(cn("whitespace-nowrap text-muted-foreground"))
                  .children("· sent nowhere"),
            ),
          // Where it goes, in words, where the lines are not drawn.
          row.destinations.length > 0 &&
            h.div
              .class(
                cn("mt-1 truncate text-xs text-muted-foreground sm:hidden"),
              )
              .children(
                `To ${row.destinations.map((each) => each.name).join(", ")}`,
              ),
        );
    };

    /** A source routing does not name, which sent webhooks all the same. */
    const unroutedEnd = (
      overview: SourceOverview,
      destinations: ReadonlyArray<string>,
    ) =>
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
              h.span
                .class(cn("text-xs whitespace-nowrap"))
                .children("not in routing"),
            ),
          h.div
            .class(
              cn(
                "mt-1 flex items-center gap-1.5 text-xs text-muted-foreground",
              ),
            )
            .children(
              `${Format.count(overview.counts.received)} received`,
              h.span.children("·"),
              fixOf(overview, "route", "short", destinations),
            ),
        );

    /** A destination: where it is, how it stands, what it last answered. */
    const destinationEnd = (
      applied: AppliedRouting,
      destination: RoutingMap.MapDestination,
      health: DestinationActivity | null,
    ) => {
      const url = applied.definition.destinations[destination.name]?.url ?? "";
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
            state !== null &&
              Badge(h, { variant: healthBadge[state] })
                .attr("data-health", state)
                .children(
                  DestinationHealth.needsPerson(state) &&
                    Icons.TriangleAlert(h, 11),
                  DestinationHealth.label(state),
                ),
          ),
          h.div
            .class(cn("mt-1 truncate font-mono text-xs text-muted-foreground"))
            .attr("title", url)
            .children(
              destination.listen ? `via dh listen · ${bare(url)}` : bare(url),
            ),
          health !== null &&
            h.div
              .class(cn("mt-0.5 truncate text-xs"))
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
      const names = Object.keys(applied.definition.destinations);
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
                  title: "No connections",
                  text: "Received webhooks are stored and sent nowhere until a connection names a destination for their source.",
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
                    unrouted.map((source) => unroutedEnd(source, names)),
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
                      ),
                    ),
                  ),
                ),
            (rows.length > 0 || idle.length > 0) &&
              h.p
                .attr("data-slot", "routes")
                .class(cn("mt-3 text-xs text-muted-foreground"))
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
                .class(cn("mt-1 text-xs text-muted-foreground"))
                .children(
                  "How each destination stands could not be read just now.",
                ),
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

    const sourceRow = (
      source: SourceOverview,
      destinations: ReadonlyArray<string>,
    ) => {
      const address = `${ingest}/${source.name}`;
      const standing = SourceSetup.standing(source);
      const { counts } = source;
      return TableRow(h, { link: true })
        .key(source.name)
        .attr("data-source", source.name)
        .children(
          TableCell(h).children(
            h.div.class(cn("flex min-w-0 items-center gap-2")).children(
              SourceMark(h, source.verify, { size: "sm" }),
              RowLink(h, {
                href: sourceHref(source.name),
                class: cn("truncate font-medium"),
              }).children(source.name),
            ),
          ),
          TableCell(h, { hideBelow: "md", class: cn("max-w-64") }).children(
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
            class: cn("max-w-80 py-2 whitespace-normal"),
          }).children(
            h.div.class(cn("leading-snug")).children(
              h.div.class(cn("flex flex-wrap items-center gap-1.5")).children(
                Status(h, {
                  class: cn(
                    standing.tone === "none" && "text-muted-foreground",
                    standing.tone === "destructive" && "text-destructive",
                  ),
                }).children(Dot(h, { tone: standing.tone }), standing.label),
                source.verify?.mode === "report" &&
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
            hideBelow: "sm",
            class: cn("py-2"),
          }).children(
            h.div
              .class(cn("leading-snug"))
              .children(
                h.div.children(Code(h).children(Format.count(counts.received))),
                source.verify !== null &&
                  h.div
                    .class(
                      cn("text-xs whitespace-nowrap text-muted-foreground"),
                    )
                    .children(
                      `${Format.count(counts.verified)} verified`,
                      counts.failed > 0 && [
                        " · ",
                        h.span
                          .class(cn("text-destructive"))
                          .children(`${Format.count(counts.failed)} failed`),
                      ],
                    ),
              ),
          ),
          TableCell(h, { align: "end", hideBelow: "sm" })
            .attr("data-slot", "held")
            .children(
              source.heldNow.count > 0
                ? h.span
                    .class(cn("font-medium text-destructive"))
                    .children(SourceSetup.heldCount(source))
                : h.span.class(cn("text-faint-foreground")).children("0"),
            ),
          TableCell(h, { align: "end" }).children(
            standing.fix !== null &&
              fixOf(source, standing.fix, "whole", destinations),
          ),
        );
    };

    /** Sources only seen, past the fifty busiest the overview lists. */
    const unlistedSources = (count: number) =>
      `And ${Format.count(count)} more ${count === 1 ? "source" : "sources"} webhooks came from in the last day, quieter than these.`;

    const incoming = Badge(h).children(Icons.ArrowDownLeft(h, 12), "Incoming");
    const outgoing = Badge(h).children(Icons.ArrowUpRight(h, 12), "Outgoing");

    const sourcesHeader = (description: boolean) =>
      SectionHeader(h, {
        title: "Sources",
        beside: incoming,
        description: description
          ? "Where providers send webhooks. A source's secret is the provider's own."
          : undefined,
      });

    const sourcesSection = (
      overview: SourcesOverview,
      destinations: ReadonlyArray<string>,
    ) =>
      Section(h)
        .attr("data-slot", "sources")
        .children(
          sourcesHeader(true),
          overview.sources.length === 0
            ? Card(h).children(
                State(h, {
                  title: "No sources yet",
                  text: "A source is named by routing, or by the first part of the path a webhook is posted to.",
                }),
              )
            : TableFrame(h, { class: cn("overflow-x-auto") }).children(
                Table(h).children(
                  TableHeader(h).children(
                    h.tr.children(
                      TableHead(h).children("Source"),
                      TableHead(h, { hideBelow: "md" }).children("Address"),
                      TableHead(h).children("Verification"),
                      TableHead(h, { align: "end", hideBelow: "sm" }).children(
                        "Last day",
                      ),
                      TableHead(h, { align: "end", hideBelow: "sm" }).children(
                        "Held",
                      ),
                      TableHead(h).children(
                        h.span.class(cn("sr-only")).children("Actions"),
                      ),
                    ),
                  ),
                  TableBody(h).children(
                    overview.sources.map((source) =>
                      sourceRow(source, destinations),
                    ),
                  ),
                ),
              ),
          overview.unlisted > 0 &&
            h.p
              .attr("data-slot", "unlisted-sources")
              .class(cn("mt-2 text-xs text-muted-foreground"))
              .children(unlistedSources(overview.unlisted)),
        );

    // Destinations.

    const destinationRow = (
      applied: AppliedRouting,
      name: string,
      secrets: ReadonlyArray<SecretSummary> | undefined,
      lookup: "reading" | "failed" | "read",
    ) => {
      const destination = applied.definition.destinations[name];
      const listen = destination?.via === "listen";
      const from = applied.definition.connections
        .filter((connection) => connection.destination === name)
        .map((connection) => connection.source as string);
      const summary =
        secrets?.find(
          (secret) => secret.kind === "destination" && secret.name === name,
        ) ?? null;
      const health = healthOf(name);
      const state = stateOf(health);
      const facts = [
        from.length === 0 ? "from no source" : `from ${from.join(", ")}`,
        listen ? "via dh listen" : null,
        destination?.timeoutSeconds === undefined
          ? null
          : `${destination.timeoutSeconds} s to answer`,
      ].filter((fact) => fact !== null);
      return TableRow(h, {
        marked: state !== null && DestinationHealth.needsPerson(state),
      })
        .key(name)
        .attr("data-destination", name)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("flex min-w-0 items-center gap-2")).children(
              destinationMark(listen),
              h.div.class(cn("min-w-0 leading-snug")).children(
                TextLink(h, {
                  href: href(
                    AppRoute.Deliveries({
                      params: { environmentId },
                      search: { destination: name },
                    }),
                  ),
                  class: cn(
                    "block truncate font-medium no-underline hover:underline",
                  ),
                }).children(name),
                h.div
                  .class(cn("truncate text-xs text-muted-foreground"))
                  .children(facts.join(" · ")),
              ),
            ),
          ),
          TableCell(h, {
            hideBelow: "md",
            class: cn("max-w-64 font-mono text-xs text-muted-foreground"),
          })
            .attr("title", destination?.url ?? "")
            .children(destination?.url ?? "?"),
          TableCell(h, { hideBelow: "sm", class: cn("py-2") }).children(
            health === null || state === null
              ? h.span.class(cn("text-faint-foreground")).children("—")
              : h.div
                  .class(cn("leading-snug"))
                  .children(
                    HealthStatus(h, state),
                    health.lastAttempt !== null &&
                      h.div
                        .class(
                          cn("text-xs text-muted-foreground max-sm:hidden"),
                        )
                        .children(LastAnswer(h, health, now)),
                  ),
          ),
          TableCell(h, {
            class: cn("w-0 max-w-none py-2 whitespace-normal"),
          }).children(
            h.div.class(cn("w-64 max-sm:w-44")).children(
              DestinationSecret(h, {
                key: name,
                props: {
                  environmentId,
                  destination: name,
                  summary,
                  now,
                  lookup,
                  pushed: WatchRules.pushes(h.props.freshness),
                },
              }),
            ),
          ),
        );
    };

    const destinationsSection = (
      applied: AppliedRouting,
      sources: AsyncResult.AsyncResult<SourcesOverview, unknown>,
    ) => {
      const names = DestinationHealth.ordered(
        Object.keys(applied.definition.destinations)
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
      return Section(h)
        .attr("data-slot", "destinations")
        .children(
          SectionHeader(h, {
            title: "Destinations",
            beside: outgoing,
            description: h.span.children(
              "Each delivery is signed with its destination's Durablehooks signing secret. ",
              TextLink(h, { href: docsPage }).children(
                "Verify it in your code",
              ),
            ),
          }),
          names.length === 0
            ? Card(h).children(
                State(h, {
                  title: "No destinations",
                  text: "A destination is named in the config file, with the address its webhooks are delivered to.",
                }),
              )
            : TableFrame(h, { class: cn("overflow-x-auto") }).children(
                Table(h).children(
                  TableHeader(h).children(
                    h.tr.children(
                      TableHead(h).children("Destination"),
                      TableHead(h, { hideBelow: "md" }).children("Address"),
                      TableHead(h, { hideBelow: "sm" }).children("Health"),
                      TableHead(h).children("Durablehooks signing secret"),
                    ),
                  ),
                  TableBody(h).children(
                    names.map((name) =>
                      destinationRow(applied, name, secrets, lookup),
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

    return Page(h, { width: "full" }).children(
      AsyncResult.match(h.queries.routing, {
        onInitial: () => [head(undefined), Loading(h)],
        onFailure: (failed) => [head(undefined), Problem(h, failureOf(failed))],
        onSuccess: ({ value: applied }) => {
          const sources = AsyncResult.isSuccess(h.queries.sources)
            ? routedBy(applied, h.queries.sources.value)
            : undefined;
          const names = Object.keys(applied.definition.destinations);
          return [
            head(applied),
            mapSection(applied, sources),
            AsyncResult.match(h.queries.sources, {
              onInitial: () =>
                Section(h).children(
                  sourcesHeader(false),
                  Card(h).children(Loading(h)),
                ),
              onFailure: (failed) =>
                Section(h).children(
                  sourcesHeader(false),
                  Card(h).children(Problem(h, failureOf(failed))),
                ),
              onSuccess: ({ value }) =>
                sourcesSection(routedBy(applied, value), names),
            }),
            destinationsSection(applied, h.queries.sources),
          ];
        },
      }),
    );
  },
});

export const ConnectionsPage = ConnectionsPageNoDeps.pipe(
  Component.provide([
    GetRouting.layer,
    GetSources.layer,
    ListSecrets.layer,
    GetActivity.layer,
  ]),
);
