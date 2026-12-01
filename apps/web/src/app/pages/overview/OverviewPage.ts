/**
 * The Overview screen: what needs a person first, then what the
 * environment received and delivered over the last hour, day or week, and
 * how each destination and source stands.
 *
 * It says what is wrong before any figure. A destination that is failing
 * now (its deliveries retrying, its last attempt not a success) or whose
 * deliveries ran out of retries leads the page with a banner: a title,
 * and a line of facts (what it last answered and when, how many retry and
 * when the next attempt is, how many failed), with links to them
 * (`domain/DestinationHealth.ts` holds the rule), and to its live issue
 * when it has one ("Open issue", read from the entry the sidebar's count
 * reads). A source that verifies with no secret, or from which everything
 * fails verification, has a banner too. Failing destinations come first,
 * then those sources, then lost deliveries; more than two destinations
 * are one banner. The first destination's banner also links to the alert
 * settings, "Set up alerts" while nobody is told
 * (`components/AlertsLine.ts`). Held webhooks are a figure of their own
 * (stored, failed verification, given no delivery), with how many are
 * held now.
 *
 * Delivered is a share of every delivery the window settled and every one
 * pending now, so a destination that is down never reads as 100%; Failed
 * says what is retrying beside it. The chart counts deliveries as they
 * settle, in the counts' five-minute slots, and draws nothing retrying:
 * the slots count attempts retried, not deliveries waiting, and a stack of
 * attempts would count one delivery several times, so the chart stays as
 * it was and the banners and the Destinations table say what waits.
 * Destinations and Sources are health tables: each destination's state,
 * last answer, next attempt and share delivered; each source's count, how
 * it stands with verification and the action that puts it right.
 *
 * On the person's own local environment it also says how to connect a
 * machine, while none is listening and routing calls for one: a
 * destination `via: "listen"`, or no connections yet. Routing that sends
 * everything straight to its destinations needs no machine, and then
 * nothing is said of one (`components/ConnectMachine.ts`, its rules in
 * `domain/Local.ts`). Where one is called for: the steps, as the screen's
 * only content while nothing has been received either, or above the rest
 * once something has; and for a machine that was connected before, when
 * it last was and the command that brings it back. It reads presence for
 * that, and only for that environment: presence is read again the moment
 * the environment's watcher says the listener changed, so the steps give
 * way to the ordinary screen as soon as a machine connects. Routing it
 * reads for every environment, for where each destination goes.
 */
import type {
  Activity,
  ActivityStep,
  SourceActivity,
} from "@durablehooks/delivery/application/Activity";
import type { Window } from "@durablehooks/delivery/domain/Stats";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { DateTime, Schema } from "effect";
import { LinkedMachine } from "@durablehooks/tenancy/domain/LinkedMachine";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { buttonVariants } from "#ui/button";
import { Card, CardHeader, CardTitle } from "#ui/card";
import {
  Chart,
  ChartBar,
  ChartBars,
  ChartLegend,
  ChartLegendItem,
  ChartSegment,
  ChartXAxis,
  ChartYAxis,
  chartCeiling,
  chartShare,
} from "#ui/chart";
import { AttentionBanner, AttentionList } from "#ui/attention";
import * as Issues from "../../domain/Issues.ts";
import { GetAlerts } from "../../queries/GetAlerts.ts";
import { AlertsLine } from "../../components/AlertsLine.ts";
import { ListIssues, liveArgs } from "../../queries/ListIssues.ts";
import { Code, CodeBlock } from "#ui/code";
import { Page, PageHeader } from "#ui/page";
import { Segmented, SegmentedLink } from "#ui/segmented";
import { Stat, Stats } from "#ui/stat";
import { InfoTip } from "#ui/tooltip";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
import {
  RowLink,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { ReconnectPanel, SetupPanel } from "../../components/ConnectMachine.ts";
import { CopyButton } from "../../components/CopyButton.ts";
import { HealthStatus, LastAnswer } from "../../components/Health.ts";
import { failureOf, Problem } from "../../components/Parts.ts";
import * as DestinationHealth from "../../domain/DestinationHealth.ts";
import * as Local from "../../domain/Local.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import * as Format from "#lib/format";
import { GetActivity } from "../../queries/GetActivity.ts";
import { GetPresence } from "../../queries/GetPresence.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { GetSources } from "../../queries/GetSources.ts";
import * as SourceSetup from "../../domain/SourceSetup.ts";
import { AppRoute, href } from "../../routes.ts";

const OverviewRoute = AppRoute.subset(["Overview"]);

const windows: ReadonlyArray<{
  readonly window: Window;
  readonly label: string;
  readonly before: string;
  readonly chart: string;
}> = [
  {
    window: "1h",
    label: "1h",
    before: "the hour before",
    chart: "5 minutes",
  },
  {
    window: "24h",
    label: "24h",
    before: "the day before",
    chart: "hour",
  },
  {
    window: "7d",
    label: "7d",
    before: "the week before",
    chart: "6 hours",
  },
];

/** When a bar starts, as the axis and a bar's label say it. */
const stepLabel = (window: Window, step: ActivityStep): string =>
  window === "7d"
    ? `${Format.day(step.at).split(" ").slice(0, 2).join(" ")}, ${Format.hour(step.at)}`
    : Format.hour(step.at);

export const OverviewPageNoDeps = Html.component({
  name: "OverviewPage",
  props: Schema.Struct({
    route: OverviewRoute,
    now: Schema.DateTimeUtc,
    /** Where this environment's webhooks are sent, without the source. */
    ingest: Schema.String,
    /** How fresh the environment's screens are kept (`EnvironmentPage`). */
    freshness: WatchRules.Freshness,
    /**
     * Set when this is the person's own local environment (every
     * environment, with sign-in off): what connecting a machine to it
     * needs. `null` for any other.
     */
    local: Schema.NullOr(
      Schema.Struct({
        /** False on a stack with sign-in off. */
        signIn: Schema.Boolean,
        /** What `dh use` is given: its ingest address's slug. */
        slug: Schema.String,
        /** The machine the directory remembers, if any. */
        machine: Schema.NullOr(LinkedMachine),
        /** The API's own address for `dh login --api-url`, if known. */
        api: Schema.NullOr(Schema.String),
      }),
    ),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    activity: {
      query: GetActivity,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        window: props.route.search.window,
      }),
    },
    // Only for the person's own local environment: who is listening.
    presence: {
      query: GetPresence,
      args: ({ props }) =>
        props.local === null
          ? undefined
          : { environmentId: props.route.params.environmentId },
    },
    // Where each destination goes, for its row; and on the person's own
    // local environment, whether routing sends anything through a machine.
    routing: {
      query: GetRouting,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    // The live issues, so a failing destination's banner can open its own:
    // the entry the sidebar's count reads.
    issues: {
      query: ListIssues,
      args: ({ props }) => liveArgs(props.route.params.environmentId),
    },
    // Who is told when a destination fails: said under its banner.
    alerts: {
      query: GetAlerts,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    // How its sources verify: whether held webhooks are worth a figure, and
    // what needs a banner.
    sources: {
      query: GetSources,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
  },
}).make({
  init: () => ({}),
  update: {},
  head: () => [Head.title("Overview")],
  view: (h) => {
    const { route, now, ingest, local } = h.props;
    const { environmentId } = route.params;
    const { window } = route.search;
    const chosen = windows.find((each) => each.window === window) ??
      windows[1] ?? {
        window: "24h",
        label: "24h",
        before: "the day before",
        chart: "hour",
      };

    /** A link in a card's head to the screen that shows all of it. */
    const more = buttonVariants({ variant: "outline", size: "sm" });

    const sourcesNow = AsyncResult.isSuccess(h.queries.sources)
      ? h.queries.sources.value.sources
      : [];
    const verifying = sourcesNow.some((source) => source.verify !== null);

    /** A link a banner offers, to the deliveries it is about. */
    const deliveriesLink = (
      action: DestinationHealth.Action,
      primary: boolean,
    ) =>
      h.a
        .key(action.label)
        .class(
          buttonVariants({
            variant: primary ? "default" : "outline",
            size: "sm",
          }),
        )
        .attr(
          "href",
          href(
            AppRoute.Deliveries({
              params: { environmentId },
              search: {
                status: action.status,
                ...(action.destination === null
                  ? {}
                  : { destination: action.destination }),
              },
            }),
          ),
        )
        .children(action.label);

    const liveIssues = AsyncResult.isSuccess(h.queries.issues)
      ? h.queries.issues.value.items
      : [];

    /** The link to a destination's live issue, when it has one. */
    const issueLink = (destination: string) => {
      const issue = Issues.issueFor(liveIssues, destination);
      return (
        issue !== undefined &&
        h.a
          .key("issue")
          .class(buttonVariants({ variant: "outline", size: "sm" }))
          .attrs({
            href: href(
              AppRoute.Issues({
                params: { environmentId },
                search: { issue: issue.id },
              }),
            ),
            "data-slot": "open-issue",
          })
          .children("Open issue")
      );
    };

    /**
     * A banner for one destination (`destination`) or several (`null`):
     * its links to the deliveries, and for one, its live issue.
     */
    const destinationBanner = (
      alert: DestinationHealth.Alert,
      key: string,
      destination: string | null,
      withAlerts: boolean,
    ) => {
      // Whether anyone is told, on the first banner alone: a link, not a
      // sentence.
      const alerts =
        withAlerts &&
        AlertsLine(h, {
          environmentId,
          view: AsyncResult.isSuccess(h.queries.alerts)
            ? h.queries.alerts.value
            : undefined,
        });
      return AttentionBanner(h, {
        title: alert.title,
        text: alert.text,
        actions: [
          ...alert.actions.map((action, index) =>
            deliveriesLink(action, index === 0),
          ),
          destination !== null && issueLink(destination),
          alerts === false ? false : alerts.key("alerts"),
        ],
      })
        .key(`destination:${key}`)
        .attr("data-slot", "destination-alert");
    };

    /**
     * What needs a person, most first: a destination failing now, a
     * source whose every webhook is held (no secret, or every one failing
     * verification), then deliveries that ran out of retries. Held
     * webhooks are a figure of their own, not a banner. Two destinations
     * are said apart; more, in one banner that names them.
     */
    const banners = (activity: Activity) => {
      const { retryingMore } = activity;
      const needing = DestinationHealth.ordered(
        activity.destinations,
        retryingMore,
      ).filter((destination) =>
        DestinationHealth.needsPerson(
          DestinationHealth.of(destination, retryingMore),
        ),
      );
      const destinationAlerts = needing.flatMap((destination) => {
        const alert = DestinationHealth.alertOf(destination, now, retryingMore);
        return alert === undefined
          ? []
          : [
              {
                state: DestinationHealth.of(destination, retryingMore),
                destination: destination.destination,
                alert,
              },
            ];
      });
      // The first destination banner shown says whether anyone is told:
      // the first failing one, else the first that failed.
      const failingFirst = [
        ...destinationAlerts.filter((each) => each.state === "Failing"),
        ...destinationAlerts.filter((each) => each.state === "Failed"),
      ];
      const viewOf = (each: (typeof destinationAlerts)[number]) =>
        destinationBanner(
          each.alert,
          each.destination,
          each.destination,
          each === failingFirst[0],
        );
      const sourceAlerts = sourcesNow.flatMap((source) => {
        const alert = SourceSetup.alertOf(source);
        return alert === undefined || alert._tag === "Held"
          ? []
          : [
              AttentionBanner(h, {
                title:
                  alert._tag === "Unsecured"
                    ? `${source.name} has no secret`
                    : `${source.name} fails verification`,
                text: SourceSetup.alertText(source, alert),
                actions: h.a
                  .class(buttonVariants({ size: "sm" }))
                  .attr(
                    "href",
                    href(
                      AppRoute.Source({
                        params: { environmentId, source: source.name },
                      }),
                    ),
                  )
                  .children(
                    alert._tag === "Unsecured"
                      ? "Set its secret"
                      : `Open ${source.name}`,
                  ),
              })
                .key(`source:${source.name}`)
                .attr("data-slot", "source-alert"),
            ];
      });
      const views =
        destinationAlerts.length > DestinationHealth.alertsApart
          ? [
              destinationBanner(
                DestinationHealth.alertOfSeveral(needing),
                "several",
                null,
                true,
              ),
              ...sourceAlerts,
            ]
          : [
              ...destinationAlerts
                .filter((each) => each.state === "Failing")
                .map(viewOf),
              ...sourceAlerts,
              ...destinationAlerts
                .filter((each) => each.state === "Failed")
                .map(viewOf),
            ];
      return views.length === 0
        ? []
        : [AttentionList(h).key("attention").children(views)];
    };

    const tiles = (activity: Activity) => {
      const change = Format.change(activity.received, activity.receivedBefore);
      const failing = activity.destinations.filter(
        (destination) => destination.failed > 0,
      ).length;
      const retrying = activity.destinations.reduce(
        (sum, destination) => sum + destination.retrying,
        0,
      );
      const retryingWords =
        retrying === 0
          ? null
          : `${Format.count(retrying)}${activity.retryingMore ? "+" : ""} retrying`;
      // Owed an attempt now and not yet tried: pending, not retrying. Only
      // when every pending delivery was read is the difference that;
      // otherwise some of it may be retrying too, and only the whole that
      // waits is known.
      const pendingWords = activity.retryingMore
        ? `${Format.count(activity.pending)} pending in all`
        : activity.pending - retrying > 0
          ? `${Format.count(activity.pending - retrying)} pending`
          : null;
      // Every delivery the window settled, and every one pending now: one
      // waiting on a destination that is down is not delivered, and the
      // share says so.
      const whole = activity.delivered + activity.failed + activity.pending;
      const retried =
        activity.retried === 0
          ? null
          : `${Format.count(activity.retried)} ${activity.retried === 1 ? "attempt" : "attempts"} retried`;
      const heldNow = sourcesNow.reduce(
        (sum, source) => sum + source.heldNow.count,
        0,
      );
      // The backlog held now is said whatever the window held, and after
      // verification was turned off too.
      const withHeld = verifying || activity.held > 0 || heldNow > 0;
      return Stats(h, {
        class: cn("mb-4", withHeld && "grid-cols-5 max-md:grid-cols-2"),
      }).children(
        Stat(h, {
          label: "Requests received",
          value: Format.count(activity.received),
          note:
            change === null
              ? `None in ${chosen.before}`
              : `${change} on ${chosen.before}`,
        }),
        Stat(h, {
          label: "Delivered",
          value: whole === 0 ? "—" : Format.percent(activity.delivered, whole),
          note:
            whole === 0
              ? "No deliveries"
              : [
                  `${Format.count(activity.delivered)} of ${Format.count(whole)}`,
                  retryingWords,
                  pendingWords,
                ]
                  .filter((part) => typeof part === "string")
                  .join(" · "),
        }),
        Stat(h, {
          label: "Failed",
          value: Format.count(activity.failed),
          note:
            [
              activity.failed > 0 &&
                `across ${failing} ${failing === 1 ? "destination" : "destinations"}`,
              retryingWords ?? retried,
            ]
              .filter((part) => typeof part === "string")
              .join(" · ") || "Nothing failed",
        }),
        withHeld &&
          Stat(h, {
            label: "Held",
            value: Format.count(activity.held),
            class: cn("max-md:col-span-2"),
            // The window's count, and beside it how many are held now,
            // however long ago they came.
            note:
              heldNow > 0
                ? `${Format.count(heldNow)}${sourcesNow.some((source) => source.heldNow.more) ? "+" : ""} still held`
                : "None still held",
          }),
        Stat(h, {
          label: "Median response",
          value:
            activity.responseMillis === null
              ? "—"
              : Format.duration(activity.responseMillis.median),
          note:
            activity.responseMillis === null
              ? "No attempts made"
              : `p95 ${Format.duration(activity.responseMillis.p95)}`,
        }),
      );
    };

    const chart = (activity: Activity) => {
      const top = chartCeiling(
        Math.max(
          0,
          ...activity.steps.map((step) => step.delivered + step.failed),
        ),
      );
      const share = (count: number) => chartShare(count, top);
      const { steps } = activity;
      const marks = [0, 0.25, 0.5, 0.75].map(
        (at) => steps[Math.floor(at * steps.length)],
      );
      const title = `Deliveries per ${chosen.chart}`;
      return Card(h, { class: cn("mb-4") }).children(
        CardHeader(h).children(
          CardTitle(h).children(title),
          ChartLegend(h).children(
            ChartLegendItem(h, { tone: "default", label: "Delivered" }),
            ChartLegendItem(h, { tone: "destructive", label: "Failed" }),
          ),
        ),
        Chart(h, { class: cn("p-4") }).children(
          ChartYAxis(h).children(
            h.span.children(Format.compact(top)),
            h.span.children(Format.compact(top / 2)),
            h.span.children("0"),
          ),
          ChartBars(h, { label: title }).children(
            steps.map((step) =>
              ChartBar(h, {
                // Held webhooks are requests, not deliveries, so they are
                // not drawn in a bar of deliveries: the bar says them.
                label: `${stepLabel(window, step)} UTC: ${Format.count(step.delivered)} delivered, ${Format.count(step.failed)} failed${step.held > 0 ? `, ${Format.count(step.held)} held by verification` : ""}`,
              })
                .key(DateTime.formatIso(step.at))
                .children(
                  step.failed > 0 &&
                    ChartSegment(h, {
                      tone: "destructive",
                      share: share(step.failed),
                    }),
                  step.delivered > 0 &&
                    ChartSegment(h, {
                      tone: "default",
                      share: share(step.delivered),
                    }),
                ),
            ),
          ),
          ChartXAxis(h).children(
            marks.map(
              (step, index) =>
                step !== undefined &&
                h.span
                  .key(String(index))
                  .class(cn(index % 2 === 1 && "max-sm:hidden"))
                  .children(stepLabel(window, step)),
            ),
            h.span.children("Now"),
          ),
        ),
      );
    };

    /**
     * How a source stands with verification, and the action that puts it
     * right, from what the sources' overview says of it. `undefined` when
     * that has not answered, or for requests whose path named no source.
     */
    const verification = (name: string | null) => {
      const source =
        name === null
          ? undefined
          : sourcesNow.find((each) => each.name === name);
      if (source === undefined) {
        return h.span.class(cn("text-faint-foreground")).children("—");
      }
      const open = (label: string) =>
        h.a
          .class(cn("relative z-10 font-medium"))
          .attr(
            "href",
            href(
              AppRoute.Source({
                params: { environmentId, source: source.name },
              }),
            ),
          )
          .children(label);
      const { tone, label, fix } = SourceSetup.standing(source);
      return Status(h, {
        class: cn(tone === "none" && "text-muted-foreground"),
      }).children(
        Dot(h, { tone }),
        label,
        // Routing is changed from Connections, which says how.
        fix !== null &&
          fix !== "route" && [
            h.span.class(cn("text-muted-foreground")).children(" · "),
            open(SourceSetup.fixWords(fix, "short")),
          ],
      );
    };

    /**
     * Each source: what it sent in the window, how it stands with
     * verification, and how much of it was delivered. Every source the
     * window counted, the busiest first, then any other routing names or
     * the sources' overview lists, by name.
     */
    const sources = (activity: Activity) => {
      const counted = new Set(activity.sources.map((each) => each.source));
      const rows: ReadonlyArray<SourceActivity> = [
        ...activity.sources,
        ...sourcesNow
          .filter((each) => !counted.has(each.name))
          .map((each) => ({
            source: each.name,
            received: 0,
            held: 0,
            delivered: 0,
            failed: 0,
            retried: 0,
            pending: 0,
            retrying: 0,
          })),
      ];
      // Whether a source is routed is the sources' overview's to say:
      // until it has answered, a source with nothing delivered is said as
      // nothing, never as not routed.
      const sourcesRead = AsyncResult.isSuccess(h.queries.sources);
      return Card(h, { class: cn("overflow-hidden") })
        .attr("data-slot", "sources")
        .children(
          CardHeader(h).children(
            CardTitle(h).children("Sources"),
            h.span.class(cn("flex-1")),
            h.a
              .class(more)
              .attr(
                "href",
                href(AppRoute.Connections({ params: { environmentId } })),
              )
              .children("Connections"),
          ),
          rows.length === 0
            ? State(h, { title: "No sources yet" })
            : Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children("Source"),
                    TableHead(h).children("Verification"),
                    TableHead(h, { align: "end", hideBelow: "sm" }).children(
                      "Received",
                    ),
                    TableHead(h, { align: "end" }).children("Delivered"),
                  ),
                ),
                TableBody(h).children(
                  rows.map((source) => {
                    const settled = source.delivered + source.failed;
                    // Settled counts leave out what waits: its own
                    // deliveries pending now are owed too, so a source
                    // whose deliveries are retrying is not all delivered.
                    const owed =
                      settled + Math.max(source.pending, source.retrying);
                    const routed =
                      sourcesNow.find((each) => each.name === source.source)
                        ?.destinations.length ?? 0;
                    return TableRow(h, { link: source.source !== null })
                      .key(source.source ?? "")
                      .attr("data-source", source.source ?? "")
                      .children(
                        TableCell(h).children(
                          source.source === null
                            ? h.span
                                .class(cn("text-muted-foreground"))
                                .children("No source")
                            : RowLink(h, {
                                href: href(
                                  AppRoute.Requests({
                                    params: { environmentId },
                                    search: { source: source.source },
                                  }),
                                ),
                                class: cn("font-medium"),
                              }).children(source.source),
                        ),
                        TableCell(h).children(verification(source.source)),
                        TableCell(h, {
                          align: "end",
                          hideBelow: "sm",
                          class: cn("text-muted-foreground"),
                        }).children(
                          Code(h).children(Format.count(source.received)),
                        ),
                        TableCell(h, { align: "end" }).children(
                          settled > 0
                            ? Status(h)
                                .attr(
                                  "title",
                                  source.retrying === 0
                                    ? undefined
                                    : `${Format.count(source.retrying)}${activity.retryingMore ? "+" : ""} retrying`,
                                )
                                .children(
                                  Dot(h, {
                                    tone:
                                      source.failed > 0
                                        ? "destructive"
                                        : source.retrying > 0
                                          ? "warning"
                                          : "success",
                                  }),
                                  `${Format.count(source.delivered)} of ${Format.count(owed)}`,
                                )
                            : // Held webhooks were routed, and given no delivery.
                              source.held > 0
                              ? Status(h).children(
                                  Dot(h, { tone: "destructive" }),
                                  `${Format.count(source.held)} held`,
                                )
                              : source.retried > 0 || source.retrying > 0
                                ? Status(h).children(
                                    Dot(h, { tone: "warning" }),
                                    "Retrying",
                                  )
                                : source.pending > 0
                                  ? Status(h).children(
                                      Dot(h, { tone: "warning" }),
                                      "Pending",
                                    )
                                  : source.received === 0 || !sourcesRead
                                    ? h.span
                                        .class(cn("text-faint-foreground"))
                                        .children("—")
                                    : routed === 0
                                      ? Status(h, {
                                          class: cn("text-faint-foreground"),
                                        }).children(
                                          Dot(h, { tone: "none" }),
                                          "Not routed",
                                        )
                                      : Status(h).children(
                                          Dot(h, { tone: "warning" }),
                                          "Pending",
                                        ),
                        ),
                      );
                  }),
                ),
              ),
        );
    };

    /** Where a destination's deliveries go, from routing: its URL's host. */
    const whereTo = (name: string): string | null => {
      const routing = AsyncResult.isSuccess(h.queries.routing)
        ? h.queries.routing.value.definition
        : undefined;
      const destination =
        routing !== undefined && Object.hasOwn(routing.destinations, name)
          ? routing.destinations[name]
          : undefined;
      if (destination === undefined) return null;
      if (destination.via === "listen") return "Your machine";
      try {
        const url = new URL(destination.url);
        return `${url.host}${url.pathname === "/" ? "" : url.pathname}`;
      } catch {
        return destination.url;
      }
    };

    /**
     * Each destination's health (`domain/DestinationHealth.ts`): how it
     * stands, what it last answered, when it is next tried, and how much of
     * what was owed it was delivered. Most in need first.
     */
    const destinations = (activity: Activity) =>
      Card(h, { class: cn("overflow-hidden") })
        .attr("data-slot", "destinations")
        .children(
          CardHeader(h).children(
            CardTitle(h).children("Destinations"),
            h.span.class(cn("flex-1")),
            h.a
              .class(more)
              .attr(
                "href",
                href(AppRoute.Deliveries({ params: { environmentId } })),
              )
              .children("Deliveries"),
          ),
          activity.destinations.length === 0
            ? State(h, { title: "No deliveries yet" })
            : Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children("Destination"),
                    TableHead(h).children("State"),
                    TableHead(h, { hideBelow: "sm" }).children("Last response"),
                    TableHead(h, { align: "end" }).children("Delivered"),
                  ),
                ),
                TableBody(h).children(
                  DestinationHealth.ordered(
                    activity.destinations,
                    activity.retryingMore,
                  ).map((destination) => {
                    const state = DestinationHealth.of(
                      destination,
                      activity.retryingMore,
                    );
                    const where = whereTo(destination.destination);
                    const share = DestinationHealth.deliveredOf(destination);
                    return TableRow(h, {
                      link: true,
                      marked: DestinationHealth.needsPerson(state),
                    })
                      .key(destination.destination)
                      .attr("data-destination", destination.destination)
                      .children(
                        // The name and address take what room the other
                        // columns leave, and are cut there: a long URL
                        // never pushes the table past its card.
                        TableCell(h, {
                          class: cn("w-full max-w-0 py-2 max-md:max-w-0"),
                        }).children(
                          h.div.class(cn("min-w-0 leading-snug")).children(
                            RowLink(h, {
                              href: href(
                                AppRoute.Deliveries({
                                  params: { environmentId },
                                  search: {
                                    destination: destination.destination,
                                  },
                                }),
                              ),
                              class: cn("block truncate font-medium"),
                            }).children(destination.destination),
                            where !== null &&
                              h.div
                                .class(
                                  cn("truncate text-xs text-muted-foreground"),
                                )
                                .children(where),
                          ),
                        ),
                        TableCell(h).children(HealthStatus(h, state)),
                        TableCell(h, {
                          hideBelow: "sm",
                          class: cn("max-w-48 py-2"),
                        }).children(LastAnswer(h, destination, now)),
                        TableCell(h, {
                          align: "end",
                          class: cn("whitespace-nowrap"),
                        }).children(
                          share.of === 0
                            ? h.span
                                .class(cn("text-faint-foreground"))
                                .children("—")
                            : `${Format.count(share.delivered)} of ${Format.count(share.of)}`,
                        ),
                      );
                  }),
                ),
              ),
        );

    /** What a new environment shows: how to send it its first webhook. */
    const firstWebhook = () => {
      const command = `curl -X POST ${ingest}/hello \\\n  -H 'content-type: application/json' \\\n  -d '{"hello":"world"}'`;
      // What is missing and the one thing that fills it; how a path names
      // its source is said on asking.
      return Card(h, { class: cn("mb-4") }).children(
        CardHeader(h).children(
          CardTitle(h).children("Send your first webhook"),
          InfoTip(h, {
            key: "first-tip",
            props: {
              text: "The first part of the path names the source",
              label: "About the address",
            },
          }),
          h.span.class(cn("flex-1")),
          CopyButton(h, {
            key: "first",
            props: { text: command, label: "Copy the command" },
          }),
        ),
        CodeBlock(h).children(command),
      );
    };

    /** The screen as every environment has it. */
    const ordinary = (activity: Activity, empty: boolean) => [
      ...banners(activity),
      tiles(activity),
      empty ? firstWebhook() : chart(activity),
      h.div
        .class(cn("grid grid-cols-2 items-start gap-4 max-md:grid-cols-1"))
        .children(destinations(activity), sources(activity)),
    ];

    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Overview",
        actions: [
          Segmented(h, { label: "Window" }).children(
            windows.map((each) =>
              SegmentedLink(h, {
                href: href(
                  AppRoute.Overview({
                    params: route.params,
                    search: { window: each.window },
                  }),
                ),
                current: each.window === window,
              })
                .key(each.window)
                .children(each.label),
            ),
          ),
        ],
      }),
      AsyncResult.match(h.queries.activity, {
        onInitial: () => Loading(h),
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: activity }) => {
          const empty =
            activity.received === 0 &&
            activity.receivedBefore === 0 &&
            activity.delivered + activity.failed + activity.pending === 0;
          if (local === null) {
            return ordinary(activity, empty);
          }
          // Who is listening, and whether routing calls for a machine,
          // once both have answered: until then nothing is said, rather
          // than "not connected", or the steps routing does not need, for
          // a moment.
          if (
            AsyncResult.isInitial(h.queries.presence) ||
            AsyncResult.isInitial(h.queries.routing)
          ) {
            return Loading(h);
          }
          const connection = Local.connectionOf(
            local.machine,
            AsyncResult.isSuccess(h.queries.presence)
              ? h.queries.presence.value
              : undefined,
          );
          const routing = AsyncResult.isSuccess(h.queries.routing)
            ? h.queries.routing.value
            : undefined;
          const panel = Local.panelOf({
            whose: "mine",
            connection,
            received: !empty,
            routing,
          });
          const stack = { signIn: local.signIn, api: local.api };
          switch (panel._tag) {
            case "None":
              return ordinary(activity, empty);
            case "Reconnect":
              return [
                connection._tag === "Offline" &&
                  ReconnectPanel(h, {
                    class: cn("mb-4"),
                    text: Local.reconnectText(now, connection),
                    command: Local.listenAgainCommand(stack, environmentId),
                  }),
                ...ordinary(activity, empty),
              ];
            case "Setup": {
              const setup = SetupPanel(h, {
                class: cn("mb-4"),
                signIn: local.signIn,
                steps: Local.steps({
                  stack,
                  environment: { id: environmentId, slug: local.slug },
                  ingest,
                  routing,
                  online: false,
                }),
              });
              return panel.alone
                ? setup
                : [setup, ...ordinary(activity, empty)];
            }
          }
        },
      }),
    );
  },
});

export const OverviewPage = OverviewPageNoDeps.pipe(
  Component.provide([
    GetActivity.layer,
    GetPresence.layer,
    GetRouting.layer,
    GetSources.layer,
    ListIssues.layer,
    GetAlerts.layer,
  ]),
);
