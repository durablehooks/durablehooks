/**
 * The Connections screen (docs/signatures.md, "The dashboard"), from the
 * whole to its parts:
 *
 * - **Where webhooks go**: which source is delivered to which destination,
 *   as a map with no addresses (`domain/RoutingMap.ts`), under a line that
 *   says where routing comes from (the config file, `dh apply`) and which
 *   version is applied.
 * - **Sources**, incoming: where providers send webhooks. Each with its
 *   provider's mark, its ingest address, how it verifies and in which
 *   mode, its secret (the provider's, which its webhooks are checked
 *   with), the day's verdicts and how many are held now; each leads to its
 *   own screen.
 * - **Destinations**, outgoing: where webhooks are delivered. Each with its
 *   address, which sources it is sent from, what its deliveries carry, and
 *   its signing secret (ours, which your app checks a delivery with:
 *   `DestinationSecret`, reveal it, roll it); and below them, folded, how
 *   to verify a delivery in code (`VerifyInCode`).
 *
 * The two kinds of secret are said apart on purpose: a source's is the
 * provider's, a destination's is Durablehooks'. Routing itself is
 * read-only here: it is applied from a config file with `dh apply`, and so
 * is how a source verifies. Secrets are set here, or from the terminal.
 */
import type {
  SourceOverview,
  SourcesOverview,
} from "@durablehooks/api/Sources";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import type { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Badge } from "#ui/badge";
import { glyphSize, MarkTile } from "#ui/brand";
import { Card, CardRow } from "#ui/card";
import { Code } from "#ui/code";
import { Disclosure, DisclosureSummary } from "#ui/disclosure";
import {
  Flow,
  FlowAddress,
  FlowArrow,
  FlowChip,
  FlowName,
  FlowSide,
} from "#ui/flow";
import * as Icons from "#ui/icons";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
import { CopyButton } from "../../components/CopyButton.ts";
import { failureOf, Problem } from "../../components/Parts.ts";
import { SourceMark } from "../../components/Provider.ts";
import * as RoutingMap from "../../domain/RoutingMap.ts";
import * as SourceSetup from "../../domain/SourceSetup.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { GetSources } from "../../queries/GetSources.ts";
import { ListSecrets } from "../../queries/ListSecrets.ts";
import { AppRoute, href } from "../../routes.ts";
import { DestinationSecret } from "./DestinationSecret.ts";
import { VerifyInCode } from "./VerifyInCode.ts";

const ConnectionsRoute = AppRoute.subset(["Connections"]);

/** The address without its scheme, as the mockup writes it. */
const bare = (address: string): string => address.replace(/^https?:\/\//, "");

/**
 * What a destination's deliveries carry, besides the request as it
 * arrived: our signature (never in place of a sender's own `webhook-*`),
 * whether it was verified when its source checks, a provider's signature
 * made fresh for each source that verifies with one that goes stale, and
 * the mark on a test event's.
 */
export const carries = (
  sources: ReadonlyArray<SourceOverview>,
): ReadonlyArray<string> => {
  const verifying = sources.filter((source) => source.verify !== null);
  const fresh = verifying.filter((source) => source.verify?.goesStale === true);
  return [
    "webhook-id, webhook-timestamp and webhook-signature: our signature, with this destination's secret. A sender's own webhook-* headers that are not Standard Webhooks' go as sent instead, without ours.",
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
  },
}).make({
  init: () => ({}),
  update: {},
  head: () => [Head.title("Connections")],
  view: (h) => {
    const { ingest, local, now, route } = h.props;
    const { environmentId } = route.params;

    /** A file or a command, named in a sentence. */
    const named = (text: string) =>
      Code(h, { class: cn("font-medium text-foreground") }).children(text);

    /** Where routing comes from, under the map's title. */
    const provenance = local
      ? [
          "From ",
          named("durablehooks.config.ts"),
          ": edit the file and run ",
          named("dh apply"),
          ".",
        ]
      : [
          "Routing is read-only here for now: set it from a config file with ",
          named("dh apply"),
          " and an API key for this environment.",
        ];

    const versionBadge = (applied: AppliedRouting) =>
      Badge(h).children(
        Icons.File(h, 12),
        applied.appliedAt === null
          ? "Nothing applied yet"
          : `Version ${applied.version} · applied ${Format.ago(now, applied.appliedAt)}`,
      );

    // Where webhooks go.

    /** A destination's tile: the cloud sends it, or a machine does. */
    const destinationMark = (listen: boolean, size: "sm" | "md") =>
      MarkTile(h, { size, class: cn("text-muted-foreground") }).children(
        listen
          ? Icons.Terminal(h, glyphSize(size))
          : Icons.Globe(h, glyphSize(size)),
      );

    const mapRow = (
      row: RoutingMap.MapRow,
      /** The source's overview, once it is read: how it verifies. */
      overview: SourceOverview | undefined,
    ) =>
      Flow(h, { sides: "narrow" })
        .key(row.source)
        .attr("data-route", row.source)
        .children(
          FlowSide(h, {
            class: cn("flex items-center gap-2.5 py-2.5"),
          }).children(
            SourceMark(h, overview?.verify ?? null, { size: "md" }),
            h.div
              .class(cn("min-w-0"))
              .children(
                h.div.class(cn("truncate font-medium")).children(row.source),
                overview !== undefined &&
                  h.div
                    .class(cn("truncate text-xs text-muted-foreground"))
                    .children(SourceSetup.mapCaption(overview.verify)),
              ),
          ),
          FlowArrow(h),
          FlowSide(h, {
            class: cn(
              "flex flex-wrap content-center items-center gap-1.5 py-2.5 max-sm:pt-0 max-sm:pl-13.5",
            ),
          }).children(
            row.destinations.length === 0
              ? h.span
                  .class(cn("text-xs text-muted-foreground"))
                  .children("Sent nowhere: stored, and delivered to nobody")
              : row.destinations.map((destination) =>
                  FlowChip(h)
                    .key(destination.name)
                    .attr("data-to", destination.name)
                    .children(
                      destination.listen
                        ? Icons.Terminal(h, 13)
                        : Icons.Globe(h, 13),
                      h.span.class(cn("truncate")).children(destination.name),
                      destination.listen &&
                        h.span
                          .class(
                            cn("text-xs font-normal text-muted-foreground"),
                          )
                          .children("via dh listen"),
                    ),
                ),
          ),
        );

    const mapSection = (
      applied: AppliedRouting,
      overview: SourcesOverview | undefined,
    ) => {
      const rows = RoutingMap.mapOf(applied.definition);
      const idle = RoutingMap.unconnected(applied.definition);
      return Section(h)
        .attr("data-slot", "connections")
        .children(
          SectionHeader(h, {
            title: "Where webhooks go",
            description: h.span.children(provenance),
            actions: versionBadge(applied),
          }),
          Card(h, { class: cn("overflow-hidden") }).children(
            rows.length === 0
              ? State(h, {
                  title: "No connections",
                  text: "Received webhooks are stored and sent nowhere until a connection names a destination for their source.",
                })
              : rows.map((row) =>
                  mapRow(
                    row,
                    overview?.sources.find(
                      (source) => source.name === row.source,
                    ),
                  ),
                ),
          ),
          idle.length > 0 &&
            h.p
              .attr("data-slot", "unconnected")
              .class(cn("mt-2 text-xs text-muted-foreground"))
              .children(RoutingMap.unconnectedText(idle)),
        );
    };

    // Sources.

    /** Its secret, the provider's: which one, or what its absence means. */
    const sourceSecret = (source: SourceOverview) => {
      const state = SourceSetup.secretState(source);
      switch (state._tag) {
        case "Unchecked":
          return h.span.class(cn("text-muted-foreground")).children(state.text);
        case "Missing":
          // It may wrap, rather than lose what it says.
          return h.span
            .class(
              cn(
                "inline-flex items-center gap-1.5",
                state.mode === "enforce"
                  ? "text-destructive"
                  : "text-foreground",
              ),
            )
            .children(
              Dot(h, {
                tone: state.mode === "enforce" ? "destructive" : "warning",
              }),
              state.text,
            );
        case "Set":
          return h.span
            .class(cn("text-muted-foreground"))
            .attr("title", Format.moment(state.setAt))
            .children(
              `${state.label} ending `,
              Code(h, { class: cn("text-foreground") }).children(
                state.lastFour,
              ),
              `, set ${Format.ago(now, state.setAt)}`,
            );
      }
    };

    const sourceRow = (source: SourceOverview) => {
      const address = `${ingest}/${source.name}`;
      const verify = source.verify;
      const alert = SourceSetup.alertOf(source);
      return CardRow(h, {
        class: cn(
          "relative grid grid-cols-3 items-center gap-x-6 gap-y-2 hover:bg-muted max-md:grid-cols-1",
        ),
      })
        .key(source.name)
        .attr("data-source", source.name)
        .children(
          h.div.class(cn("flex min-w-0 items-center gap-3")).children(
            SourceMark(h, verify, { size: "md" }),
            h.div.class(cn("min-w-0")).children(
              h.div.class(cn("flex items-center gap-2")).children(
                h.a
                  .class(
                    cn(
                      "font-medium no-underline after:absolute after:inset-0 hover:underline",
                    ),
                  )
                  .attr(
                    "href",
                    href(
                      AppRoute.Source({
                        params: { environmentId, source: source.name },
                      }),
                    ),
                  )
                  .children(source.name),
                !source.inRouting &&
                  Badge(h)
                    .attr(
                      "title",
                      "Routing does not name it: webhooks came from it in the last day.",
                    )
                    .children("Not in routing"),
              ),
              // Above the row's link, so the copy button can be pressed.
              FlowAddress(h, {
                class: cn("relative z-10 w-fit max-w-full"),
              }).children(
                h.span.attr("title", address).children(bare(address)),
                CopyButton(h, {
                  key: `copy-source:${source.name}`,
                  props: {
                    text: address,
                    label: `Copy the address ${source.name} is sent to`,
                  },
                }),
              ),
            ),
          ),
          h.div
            .class(cn("min-w-0 text-xs max-md:pl-10"))
            .children(
              h.div
                .class(cn("flex flex-wrap items-center gap-1.5"))
                .children(
                  verify === null
                    ? h.span
                        .class(cn("text-muted-foreground"))
                        .children("Does not verify")
                    : [
                        Status(h).children(
                          Icons.ShieldCheck(h, 13),
                          SourceSetup.verifyWords(verify),
                        ),
                        verify.mode === "report" &&
                          Badge(h, { variant: "warning" }).children("Report"),
                      ],
                ),
              h.div.class(cn("mt-0.5")).children(sourceSecret(source)),
            ),
          h.div
            .class(
              cn(
                "flex items-center justify-end gap-3 text-xs whitespace-nowrap text-muted-foreground max-md:justify-start max-md:pl-10",
              ),
            )
            .children(
              verify === null
                ? `${Format.count(source.counts.received)} today`
                : [
                    h.span.children(
                      `${Format.count(source.counts.verified)} verified`,
                    ),
                    h.span
                      .class(cn(source.counts.failed > 0 && "text-destructive"))
                      .children(`${Format.count(source.counts.failed)} failed`),
                  ],
              alert?._tag === "Held" &&
                Badge(h, { variant: "destructive" }).children(
                  `${SourceSetup.heldCount(source)} held`,
                ),
              h.span
                .attr("aria-hidden", "true")
                .class(cn("text-faint-foreground max-md:hidden"))
                .children(Icons.ShortArrow(h)),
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
          ? "Providers send webhooks to these addresses. A source's secret is the provider's own: every webhook from it is checked with it. Counts are of the last day."
          : undefined,
      });

    const sourcesSection = (overview: SourcesOverview) =>
      Section(h)
        .attr("data-slot", "sources")
        .children(
          sourcesHeader(true),
          Card(h, { class: cn("overflow-hidden") }).children(
            overview.sources.length === 0
              ? State(h, {
                  title: "No sources yet",
                  text: "A source is named by routing, or by the first part of the path a webhook is posted to.",
                })
              : overview.sources.map(sourceRow),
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
      /** `null` when the sources could not be read. */
      sources: ReadonlyArray<SourceOverview> | null,
      secrets: ReadonlyArray<SecretSummary> | undefined,
      lookup: "reading" | "failed" | "read",
    ) => {
      const destination = applied.definition.destinations[name];
      const listen = destination?.via === "listen";
      const from = applied.definition.connections
        .filter((connection) => connection.destination === name)
        .map((connection) => connection.source as string);
      const fromSources = (sources ?? []).filter((source) =>
        from.includes(source.name),
      );
      const summary =
        secrets?.find(
          (secret) => secret.kind === "destination" && secret.name === name,
        ) ?? null;
      return CardRow(h, { class: cn("flex flex-col gap-3") })
        .key(name)
        .attr("data-destination", name)
        .children(
          h.div
            .class(cn("grid grid-cols-2 gap-x-6 gap-y-3 max-md:grid-cols-1"))
            .children(
              h.div.class(cn("flex min-w-0 gap-3")).children(
                destinationMark(listen, "md"),
                h.div.class(cn("min-w-0")).children(
                  FlowName(h).children(
                    name,
                    listen ? Badge(h).children("via dh listen") : null,
                    destination?.timeoutSeconds !== undefined &&
                      h.span
                        .class(cn("text-xs font-normal text-muted-foreground"))
                        .children(`${destination.timeoutSeconds} s to answer`),
                  ),
                  FlowAddress(h).children(
                    h.span
                      .attr("title", destination?.url ?? "")
                      .children(destination?.url ?? "?"),
                  ),
                  h.p.class(cn("mt-1 text-xs text-muted-foreground")).children(
                    from.length === 0
                      ? "No source is connected to it: nothing is sent here."
                      : [
                          "Sent from ",
                          ...from.flatMap((source, index) => [
                            index > 0 ? ", " : "",
                            h.a
                              .key(source)
                              .class(cn("text-foreground"))
                              .attr(
                                "href",
                                href(
                                  AppRoute.Source({
                                    params: { environmentId, source },
                                  }),
                                ),
                              )
                              .children(source),
                          ]),
                          listen
                            ? ", by the machine running dh listen."
                            : ", from the cloud.",
                        ],
                  ),
                ),
              ),
              h.div.class(cn("min-w-0 max-md:pl-10")).children(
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
          Disclosure(h, { class: cn("pl-10") }).children(
            DisclosureSummary(h).children("What its deliveries carry"),
            h.ul
              .class(
                cn("mt-1.5 flex flex-col gap-1 pl-4 text-muted-foreground"),
              )
              .children(
                carries(fromSources).map((line) =>
                  h.li.key(line).class(cn("list-disc")).children(line),
                ),
                // Without its sources, whether they verify is not known.
                sources === null &&
                  from.length > 0 &&
                  h.li
                    .key("sources-unread")
                    .class(cn("list-disc"))
                    .children(
                      "Its sources could not be read just now, so whether they add x-durablehooks-verified or a provider's fresh signature is not said here.",
                    ),
              ),
          ),
        );
    };

    const destinationsSection = (
      applied: AppliedRouting,
      sources: ReadonlyArray<SourceOverview> | null,
    ) => {
      const names = Object.keys(applied.definition.destinations).sort();
      const secrets = AsyncResult.isSuccess(h.queries.secrets)
        ? h.queries.secrets.value
        : undefined;
      const lookup = AsyncResult.isSuccess(h.queries.secrets)
        ? "read"
        : AsyncResult.isFailure(h.queries.secrets)
          ? "failed"
          : "reading";
      return Section(h)
        .attr("data-slot", "destinations")
        .children(
          SectionHeader(h, {
            title: "Destinations",
            beside: outgoing,
            description:
              "Webhooks are delivered to these addresses. Each delivery is signed with its destination's own signing secret, so your app can check it came from Durablehooks.",
          }),
          Card(h, { class: cn("overflow-hidden") }).children(
            names.length === 0
              ? State(h, {
                  title: "No destinations",
                  text: "A destination is named in the config file, with the address its webhooks are delivered to.",
                })
              : names.map((name) =>
                  destinationRow(applied, name, sources, secrets, lookup),
                ),
          ),
          names.length > 0 && VerifyInCode(h, { props: {} }),
        );
    };

    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Connections",
        description: "Where webhooks come from, and where they go.",
      }),
      AsyncResult.match(h.queries.routing, {
        onInitial: () => Loading(h),
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: applied }) => {
          const sources = AsyncResult.isSuccess(h.queries.sources)
            ? h.queries.sources.value
            : undefined;
          return [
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
              onSuccess: ({ value }) => sourcesSection(value),
            }),
            destinationsSection(
              applied,
              AsyncResult.isFailure(h.queries.sources)
                ? null
                : (sources?.sources ?? []),
            ),
          ];
        },
      }),
    );
  },
});

export const ConnectionsPage = ConnectionsPageNoDeps.pipe(
  Component.provide([GetRouting.layer, GetSources.layer, ListSecrets.layer]),
);
