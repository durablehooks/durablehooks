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
 * Delivered is the sends the window counted as delivered, of those, every
 * delivery failed now and every one pending now, so a destination that is
 * down never reads as 100%. The counts are of sends, not of distinct
 * deliveries: one replayed after it was delivered counts again. Failed is what is failed now, of what the window
 * saw fail: one replayed and delivered needs nobody, so it is no banner,
 * no Failed and no less Delivered, and Retrying says what is waiting
 * beside it. It never says how many were replayed: the window's failures
 * less those failed still also counts one failed twice and one retention
 * has deleted. Past a thousand failed still (`failedReadCap`) no count of
 * them is known, and the window's failures never stand in: Failed says
 * `1,000+`, Delivered the count delivered with no share, each table the
 * count delivered with no whole, and a banner what failed in the window,
 * in those words. The chart is history: it counts deliveries as
 * they settle, in the counts' five-minute slots, a failure that was
 * replayed since included, and draws nothing retrying:
 * the slots count attempts retried, not deliveries waiting, and a stack of
 * attempts would count one delivery several times, so the chart stays as
 * it was and the banners and the Destinations table say what waits.
 * Destinations and Sources are health tables: each destination's state,
 * last answer, next attempt and share delivered; each source's count, how
 * it stands with verification and the action that puts it right.
 *
 * On the person's own local environment, when the machine that was
 * connected before is not now and routing calls for one (a destination
 * `via: "listen"`), it says when it last was and the command that brings
 * it back (`components/ConnectMachine.ts`, its rules in
 * `domain/Local.ts`). It reads presence for that, and only for that
 * environment: presence is read again the moment the environment's
 * watcher says the listener changed, so the panel gives way as soon as a
 * machine connects. Routing it reads for that too. A machine never
 * connected is Get started's (`pages/setup/`), as is a new environment's
 * first webhook. A new environment (no request kept, no routing, no source
 * and nothing in the window) shows no figures, chart, tables or window,
 * which could only say zero: one panel that links to Get started. Only
 * that: requests are deleted after the plan's retention, which deletes
 * neither routing, sources nor the counts the figures read, so an
 * environment with any of them, and no request kept, is not new. It keeps
 * its window, figures, banners and tables, and while the window is empty
 * offers "Send a webhook" (Get started's step of that name, open again
 * while no request is kept). Whether a request is kept is read apart from
 * the window, so an environment that is only quiet this hour keeps its
 * figures, and says under the title when it last received one.
 *
 * Where billing is on, the workspace's usage has a banner too, from
 * `near` its plan's allowance on (`domain/Usage.ts`): billable deliveries
 * used of it this month, and View usage, which opens Settings' Usage. It
 * comes after everything else that needs a person, since what they must
 * fix comes first; but once webhooks are refused it comes first of all,
 * since nothing is received. A read that failed says nothing here:
 * Settings says it.
 *
 * Each figure is a label, a value and at most one line under it: a
 * comparison with the window before, or the one number that qualifies it
 * (of how many, how many retrying, how many still held, the p95). Where a
 * destination goes, and a source's address, are Connections': the tables
 * here are a glance at health, each with the link to the screen that says
 * the rest.
 */
import {
  type Activity,
  type ActivityStep,
  failedReadCap,
  type SourceActivity,
} from "@durablehooks/delivery/application/Activity";
import type { Window } from "@durablehooks/delivery/domain/Stats";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { DateTime, Schema } from "effect";
import { LinkedMachine } from "@durablehooks/tenancy/domain/LinkedMachine";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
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
import { Code } from "#ui/code";
import { Page, PageHeader } from "#ui/page";
import { Segmented, SegmentedLink } from "#ui/segmented";
import { Stat, Stats } from "#ui/stat";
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
import { ReconnectPanel } from "../../components/ConnectMachine.ts";
import { HealthStatus, LastAnswer } from "../../components/Health.ts";
import { capturedTitle, failureOf, Problem } from "../../components/Parts.ts";
import * as DestinationHealth from "../../domain/DestinationHealth.ts";
import * as Local from "../../domain/Local.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import { BrandMark } from "#ui/brand";
import * as Format from "#lib/format";
import { GetActivity } from "../../queries/GetActivity.ts";
import { ListRequests } from "../../queries/ListRequests.ts";
import * as Icons from "#ui/icons";
import { GetPresence } from "../../queries/GetPresence.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { GetSources } from "../../queries/GetSources.ts";
import * as SourceSetup from "../../domain/SourceSetup.ts";
import * as Usage from "../../domain/Usage.ts";
import { GetWorkspaceUsage } from "../../queries/GetWorkspaceUsage.ts";
import { AppRoute, href, directoryHref } from "../../routes.ts";

const OverviewRoute = AppRoute.subset(["Overview"]);

const windows: ReadonlyArray<{
  readonly window: Window;
  readonly label: string;
  /** The window itself, for a table with nothing in it. */
  readonly span: string;
  readonly before: string;
  readonly chart: string;
}> = [
  {
    window: "1h",
    label: "1h",
    span: "the last hour",
    before: "the hour before",
    chart: "5 minutes",
  },
  {
    window: "24h",
    label: "24h",
    span: "the last day",
    before: "the day before",
    chart: "hour",
  },
  {
    window: "7d",
    label: "7d",
    span: "the last week",
    before: "the week before",
    chart: "6 hours",
  },
];

/**
 * The read of the newest request, whatever the window: whether the
 * environment ever received one, and when it last did. The same arguments
 * as Get started's, so the two share one entry.
 */
const newestArgs = (environmentId: EnvironmentId) => ({
  environmentId,
  since: "all" as const,
  limit: 1,
});

/** Whether routing names anything: a destination, a connection or a source. */
const routes = (routing: AppliedRouting): boolean =>
  Object.keys(routing.definition.destinations).length > 0 ||
  routing.definition.connections.length > 0 ||
  Object.keys(routing.definition.sources ?? {}).length > 0;

/** A window in which nothing came, went or waits. */
const emptyWindow = (activity: Activity): boolean =>
  activity.received === 0 &&
  activity.receivedBefore === 0 &&
  activity.delivered + activity.failed + activity.pending === 0;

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
    /** The environment's workspace; `null` on a stack with sign-in off. */
    workspaceId: Schema.NullOr(WorkspaceId),
  }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    activity: {
      query: GetActivity,
      dropPrevious: true,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        window: props.route.search.window,
      }),
    },
    // Whether anything was ever received, and when last: the window says
    // only what it holds.
    newest: {
      query: ListRequests,
      args: ({ props }) => newestArgs(props.route.params.environmentId),
    },
    // Only for the person's own local environment: who is listening.
    presence: {
      query: GetPresence,
      args: ({ props }) =>
        props.local === null
          ? undefined
          : { environmentId: props.route.params.environmentId },
    },
    // Whether the environment is set up at all, apart from what it
    // received; and on the person's own local environment, whether routing
    // sends anything through a machine.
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
    // Where the workspace stands against its plan: a banner from `near` on.
    usage: {
      query: GetWorkspaceUsage,
      args: ({ props }) =>
        props.workspaceId === null
          ? undefined
          : { workspaceId: props.workspaceId },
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
    const { route, now, local } = h.props;
    const { environmentId } = route.params;
    const { window } = route.search;
    const chosen = windows.find((each) => each.window === window) ??
      windows[1] ?? {
        window: "24h",
        label: "24h",
        span: "the last day",
        before: "the day before",
        chart: "hour",
      };

    /**
     * A link in a card's head to the screen that shows all of it: quieter
     * than the banners' actions, which are what to do first.
     */
    const more = (label: string, to: string) =>
      h.a
        .class(
          buttonVariants({
            variant: "ghost",
            size: "sm",
            class: cn("-mr-1.5 gap-1 text-muted-foreground"),
          }),
        )
        .attr("href", to)
        .children(label, Icons.ShortArrow(h));

    /**
     * The newest request ever received: `null` when there is none, and
     * `undefined` until the read answers, or when it could not be read.
     */
    const newest = AsyncResult.isSuccess(h.queries.newest)
      ? (h.queries.newest.value.items[0] ?? null)
      : undefined;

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
        const alert = DestinationHealth.alertOf(
          destination,
          now,
          retryingMore,
          chosen.span,
        );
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
                      ? "Set secret"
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
      const usage = usageBanner();
      const all =
        usage === undefined
          ? views
          : usage.refused
            ? [usage.view, ...views]
            : [...views, usage.view];
      return all.length === 0
        ? []
        : [AttentionList(h).key("attention").children(all)];
    };

    /**
     * The workspace's usage, from `near` its allowance on: refused first
     * of all, since nothing is received; otherwise after the rest.
     */
    const usageBanner = () => {
      const usage = h.queries.usage;
      if (!AsyncResult.isSuccess(usage) || usage.value.billing === false) {
        return undefined;
      }
      const banner = Usage.bannerOf(usage.value);
      if (banner === undefined) return undefined;
      return {
        refused: usage.value.state === "refused",
        view: AttentionBanner(h, {
          tone: banner.tone,
          title: banner.title,
          text: banner.text,
          actions: h.a
            .class(buttonVariants({ variant: "outline", size: "sm" }))
            .attr(
              "href",
              href(
                AppRoute.Settings({
                  params: { environmentId },
                  search: { section: "usage" },
                }),
              ),
            )
            .children("View usage"),
        })
          .key("usage")
          .attr("data-slot", "usage-alert"),
      };
    };

    /**
     * The figures: each a label, a value and at most one line under it,
     * a comparison or the one number that qualifies it (of how many,
     * how many retrying, how many held now, the p95). A figure with
     * nothing to compare says nothing under it rather than narrate.
     */
    const tiles = (activity: Activity) => {
      const change = Format.change(activity.received, activity.receivedBefore);
      const retrying = activity.destinations.reduce(
        (sum, destination) => sum + destination.retrying,
        0,
      );
      // Every delivery the window delivered, every one failed now and
      // every one pending now: one waiting on a destination that is down is
      // not delivered, and the share says so. One that failed and was
      // replayed and delivered is counted once, delivered. When what is
      // failed still is not known, neither is the whole: the window's
      // failures would count one replayed and delivered twice.
      const failedNow = activity.stillFailed;
      const whole =
        failedNow === null
          ? null
          : activity.delivered + failedNow + activity.pending;
      const heldNow = sourcesNow.reduce(
        (sum, source) => sum + source.heldNow.count,
        0,
      );
      // The backlog held now is said whatever the window held, and after
      // verification was turned off too.
      const withHeld = verifying || activity.held > 0 || heldNow > 0;
      return Stats(h, {
        class: cn(
          "mb-4 tabular-nums",
          withHeld
            ? "grid-cols-6 max-lg:grid-cols-3 max-md:grid-cols-2"
            : "grid-cols-5 max-md:grid-cols-2",
        ),
      }).children(
        Stat(h, {
          label:
            hasSubscribers ||
            activity.sources.some((row) => row.source?.startsWith("@"))
              ? "Events"
              : "Requests received",
          href: href(
            AppRoute.Requests({
              params: route.params,
              search: { since: window },
            }),
          ),
          value: Format.count(activity.received),
          note: change === null ? undefined : `${change} on ${chosen.before}`,
        }),
        Stat(h, {
          label: "Delivered",
          value:
            whole === null
              ? Format.count(activity.delivered)
              : whole === 0
                ? "—"
                : Format.percent(activity.delivered, whole),
          note:
            whole === null || whole === 0
              ? undefined
              : `${Format.count(activity.delivered)} of ${Format.count(whole)}`,
        }),
        Stat(h, {
          label: "Retrying",
          value: Format.count(retrying) + (activity.retryingMore ? "+" : ""),
          note: "Awaiting another attempt",
        }),
        Stat(h, {
          label: "Failed",
          // The window follows failure time. Deliveries filters by creation
          // time, so even the same window would link to a different set.
          // Past the cap, how many is not known, only that it is more;
          // on an answer from before it was counted, not even that.
          value:
            failedNow !== null
              ? Format.count(failedNow)
              : activity.stillFailedMore
                ? `${Format.count(failedReadCap)}+`
                : "—",
          note: "No further retries",
        }),
        withHeld &&
          Stat(h, {
            label: "Held",
            value: Format.count(activity.held),
            // The window's count, and beside it how many are held now,
            // however long ago they came.
            note:
              heldNow > 0
                ? `${Format.count(heldNow)}${sourcesNow.some((source) => source.heldNow.more) ? "+" : ""} still held`
                : undefined,
          }),
        Stat(h, {
          label: "Median response",
          // Two by two below `md`: without Held, the fifth figure fills its row.
          class: cn(!withHeld && "max-md:col-span-2"),
          value:
            activity.responseMillis === null
              ? "—"
              : Format.duration(activity.responseMillis.median),
          note:
            activity.responseMillis === null
              ? undefined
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
            stillFailed: 0,
            retried: 0,
            pending: 0,
            retrying: 0,
          })),
      ];
      // Whether a source is routed is the sources' overview's to say:
      // until it has answered, a source with nothing delivered is said as
      // nothing, never as not routed.
      const sourcesRead = AsyncResult.isSuccess(h.queries.sources);
      const hasRecipients = rows.some((row) => row.source?.startsWith("@"));
      return Card(h, { class: cn("overflow-hidden") })
        .attr("data-slot", "sources")
        .children(
          CardHeader(h).children(
            CardTitle(h).children(
              hasRecipients ? "Sources and recipients" : "Sources",
            ),
            h.span.class(cn("flex-1")),
            more(
              hasRecipients ? "Subscribers" : "Sources",
              directoryHref(
                environmentId,
                hasRecipients ? "subscribers" : "sources",
              ),
            ),
          ),
          rows.length === 0
            ? State(h, { title: `No requests in ${chosen.span}` })
            : Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children(
                      hasRecipients ? "Source or recipient" : "Source",
                    ),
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
                    // What is failed now, not what failed and was replayed
                    // since (`DestinationHealth.failedNow`); `null` when
                    // not known, and then no whole is said.
                    const failedNow = DestinationHealth.failedNow(source);
                    // Settled counts leave out what waits: its own
                    // deliveries pending now are owed too, so a source
                    // whose deliveries are retrying is not all delivered.
                    const owed =
                      failedNow === null
                        ? null
                        : source.delivered +
                          failedNow +
                          Math.max(source.pending, source.retrying);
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
                                    search: {
                                      source: source.source,
                                      origin: source.source.startsWith("@")
                                        ? "outgoing"
                                        : undefined,
                                    },
                                  }),
                                ),
                                class: cn(
                                  "inline-flex items-center gap-2 font-medium",
                                ),
                              }).children(
                                !source.source.startsWith("@") &&
                                  BrandMark(h, {
                                    name: source.source,
                                    title: source.source,
                                    size: "sm",
                                  }),
                                source.source.startsWith("@")
                                  ? "To " + source.source.slice(1)
                                  : source.source,
                              ),
                        ),
                        TableCell(h).children(
                          source.source?.startsWith("@")
                            ? "Outgoing"
                            : verification(source.source),
                        ),
                        [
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
                                      tone: DestinationHealth.mayBeFailed(
                                        source,
                                      )
                                        ? "destructive"
                                        : source.retrying > 0
                                          ? "warning"
                                          : "success",
                                    }),
                                    owed === null
                                      ? Format.count(source.delivered)
                                      : `${Format.count(source.delivered)} of ${Format.count(owed)}`,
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
                                      : source.source?.startsWith("@")
                                        ? Status(h).children("No deliveries")
                                        : routed === 0
                                          ? Status(h, {
                                              class: cn(
                                                "text-muted-foreground",
                                              ),
                                            })
                                              .attr("title", capturedTitle)
                                              .children(
                                                Dot(h, { tone: "none" }),
                                                "Captured",
                                              )
                                          : Status(h).children(
                                              Dot(h, { tone: "warning" }),
                                              "Pending",
                                            ),
                          ),
                        ],
                      );
                  }),
                ),
              ),
        );
    };

    /**
     * Each destination's health (`domain/DestinationHealth.ts`): how it
     * stands, what it last answered, when it is next tried, and how much of
     * what was owed it was delivered. Most in need first. Where each goes
     * is Connections': a glance here names it, no more.
     */
    const destinations = (activity: Activity) =>
      Card(h, { class: cn("overflow-hidden") })
        .attr("data-slot", "destinations")
        .children(
          CardHeader(h).children(
            CardTitle(h).children("Destinations"),
            h.span.class(cn("flex-1")),
            more(
              "Deliveries",
              href(AppRoute.Deliveries({ params: { environmentId } })),
            ),
          ),
          activity.destinations.length === 0
            ? State(h, { title: `No deliveries in ${chosen.span}` })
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
                    const share = DestinationHealth.deliveredOf(destination);
                    return TableRow(h, {
                      link: true,
                      marked: DestinationHealth.needsPerson(state),
                    })
                      .key(destination.destination)
                      .attr("data-destination", destination.destination)
                      .children(
                        // The name takes what room the other columns leave,
                        // and is cut there.
                        TableCell(h, {
                          class: cn("w-full max-w-0 py-2 max-md:max-w-0"),
                        }).children(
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
                            : share.of === null
                              ? Format.count(share.delivered)
                              : `${Format.count(share.delivered)} of ${Format.count(share.of)}`,
                        ),
                      );
                  }),
                ),
              ),
        );

    /**
     * What an environment that never received a webhook shows: what is
     * missing and the link to Get started, which leads to the first one.
     * Its figures could only say zero, so there are none.
     */
    const firstWebhook = () =>
      Card(h, { class: cn("mb-4") })
        .attr("data-slot", "get-started")
        .children(
          State(h, {
            icon: Icons.Webhook(h),
            class: cn("py-12"),
            title: "No webhooks yet",
            text: "Get started with incoming webhooks or open Subscribers to add a subscriber.",
            action: h.a
              .class(buttonVariants({}))
              .attr("href", href(AppRoute.Setup({ params: { environmentId } })))
              .children("Get started"),
          }),
        );

    /** The screen of an environment that is set up or has received. */
    const ordinary = (activity: Activity) => [
      ...banners(activity),
      tiles(activity),
      chart(activity),
      h.div
        .class(cn("grid grid-cols-2 items-start gap-4 max-md:grid-cols-1"))
        .children(sources(activity), destinations(activity)),
    ];

    /**
     * The screen of a new one: what needs a person still comes first
     * (usage refused), then the way to the first webhook.
     */
    const first = (activity: Activity) => [
      ...banners(activity),
      firstWebhook(),
    ];

    /**
     * Whether the environment is new (`true`), or not (`false`), or not
     * known yet (`undefined`). Anything in the window, a request kept, a
     * source or routing settles it as not new, whichever answers first;
     * new needs all of them answered, empty. A read that failed counts as
     * not new: the ordinary screen says no more than the window does.
     */
    const isNew = (activity: Activity): boolean | undefined => {
      const { newest: newestRead, sources: sourcesRead, routing } = h.queries;
      const reads = [
        newestRead as AsyncResult.AsyncResult<unknown, unknown>,
        sourcesRead,
        routing,
      ];
      if (
        !emptyWindow(activity) ||
        reads.some(AsyncResult.isFailure) ||
        (newest !== undefined && newest !== null) ||
        sourcesNow.length > 0 ||
        (AsyncResult.isSuccess(routing) && routes(routing.value))
      ) {
        return false;
      }
      return reads.every(AsyncResult.isSuccess) ? true : undefined;
    };

    const body = (activity: Activity) => {
      const fresh = isNew(activity);
      return fresh === undefined
        ? [Loading(h, { shape: "overview" })]
        : fresh
          ? first(activity)
          : ordinary(activity);
    };

    // A new environment: a window to choose would change nothing.
    const activityNow = AsyncResult.isSuccess(h.queries.activity)
      ? h.queries.activity.value
      : undefined;
    const fresh = activityNow === undefined ? undefined : isNew(activityNow);
    // Set up, with no request kept and nothing in the window: the way to
    // send one, which Get started's step of that name has.
    const hasSubscribers =
      AsyncResult.isSuccess(h.queries.routing) &&
      Object.values(h.queries.routing.value.definition.destinations).some(
        (d) => d.events !== undefined,
      );
    const sendOne =
      !hasSubscribers &&
      fresh === false &&
      newest === null &&
      activityNow !== undefined &&
      emptyWindow(activityNow) &&
      h.a
        .key("send")
        .class(buttonVariants({ variant: "outline", size: "sm" }))
        .attr("href", href(AppRoute.Setup({ params: { environmentId } })))
        .children("Send a webhook");

    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Overview",
        // When the newest webhook came, whatever the window: the first
        // thing to know of an environment come back to.
        meta:
          newest === undefined || newest === null
            ? undefined
            : `Last ${newest.source?.startsWith("@") ? "published" : "received"} ${Format.ago(now, newest.receivedAt)}`,
        actions: [
          sendOne,
          newest &&
            h.a
              .class(buttonVariants({ variant: "outline", size: "sm" }))
              .attr(
                "href",
                href(
                  AppRoute.Requests({
                    params: route.params,
                    search: {
                      request: newest.id,
                      origin: newest.source?.startsWith("@")
                        ? "outgoing"
                        : undefined,
                    },
                  }),
                ),
              )
              .children("Latest webhook"),
          fresh !== true &&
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
        onInitial: () => Loading(h, { shape: "overview" }),
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: activity }) => {
          if (local === null) {
            return body(activity);
          }
          // Who is listening, and whether routing calls for a machine,
          // once both have answered. Only the reconnect panel needs them.
          if (
            AsyncResult.isInitial(h.queries.presence) ||
            AsyncResult.isInitial(h.queries.routing)
          ) {
            return body(activity);
          }
          const connection = Local.connectionOf(
            local.machine,
            AsyncResult.isSuccess(h.queries.presence)
              ? h.queries.presence.value
              : undefined,
          );
          const panel = Local.panelOf({
            whose: "mine",
            connection,
            routing: AsyncResult.isSuccess(h.queries.routing)
              ? h.queries.routing.value
              : undefined,
          });
          return [
            panel._tag === "Reconnect" &&
              connection._tag === "Offline" &&
              ReconnectPanel(h, {
                class: cn("mb-4"),
                text: Local.reconnectText(now, connection),
                command: Local.listenAgainCommand(
                  { signIn: local.signIn, api: local.api },
                  environmentId,
                ),
              }),
            ...body(activity),
          ];
        },
      }),
    );
  },
});

export const OverviewPage = OverviewPageNoDeps.pipe(
  Component.provide([
    GetActivity.layer,
    ListRequests.layer,
    GetPresence.layer,
    GetRouting.layer,
    GetSources.layer,
    ListIssues.layer,
    GetAlerts.layer,
    GetWorkspaceUsage.layer,
  ]),
);
