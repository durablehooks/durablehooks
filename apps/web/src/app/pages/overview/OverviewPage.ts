/**
 * The Overview screen: what the environment received and delivered over
 * the last hour, day or week, what needs attention, where it all came
 * from, and where it went.
 *
 * A destination that is down shows here as soon as its attempts are
 * retried, not only a day later, when its deliveries run out of retries
 * and fail. The chart counts deliveries as they settle and leaves retried
 * attempts out: they are attempts, not deliveries, and a stack of the two
 * would count one delivery several times.
 *
 * Where a source verifies, held webhooks (stored, failed verification,
 * given no delivery) are a figure of their own beside the others, with
 * how many are held now; the chart, which counts deliveries, names them in
 * each bar's words and draws none. A source that verifies with no secret,
 * or everything from which failed verification in the last day, has a
 * banner above everything, which leads to its screen.
 *
 * On the person's own local environment it also says how to connect a
 * machine, while none is listening and routing calls for one: a
 * destination `via: "listen"`, or no connections yet. Routing that sends
 * everything straight to its destinations needs no machine, and then
 * nothing is said of one (`components/ConnectMachine.ts`, its rules in
 * `domain/Local.ts`). Where one is called for: the steps, as the screen's
 * only content while nothing has been received either, or above the rest
 * once something has; and for a machine that was connected before, when
 * it last was and the command that brings it back. It reads presence and
 * routing for that, and only for that environment: presence is read again
 * the moment the environment's watcher says the listener changed, so the
 * steps give way to the ordinary screen as soon as a machine connects.
 */
import type {
  Activity,
  ActivityStep,
} from "@durablehooks/delivery/application/Activity";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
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
import { Code, CodeBlock } from "#ui/code";
import { Page, PageHeader } from "#ui/page";
import { Segmented, SegmentedLink } from "#ui/segmented";
import { Stat, Stats } from "#ui/stat";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
import { RowLink, Table, TableBody, TableCell, TableRow } from "#ui/table";
import { ReconnectPanel, SetupPanel } from "../../components/ConnectMachine.ts";
import { CopyButton } from "../../components/CopyButton.ts";
import {
  failureOf,
  Freshness,
  Problem,
  Response,
  stateTones,
} from "../../components/Parts.ts";
import * as Local from "../../domain/Local.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import * as Format from "#lib/format";
import { GetActivity } from "../../queries/GetActivity.ts";
import { GetPresence } from "../../queries/GetPresence.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { GetSources } from "../../queries/GetSources.ts";
import { ListDeliveries } from "../../queries/ListDeliveries.ts";
import * as SourceSetup from "../../domain/SourceSetup.ts";
import { Banner } from "#ui/banner";
import { AppRoute, href } from "../../routes.ts";

const OverviewRoute = AppRoute.subset(["Overview"]);

const windows: ReadonlyArray<{
  readonly window: Window;
  readonly label: string;
  readonly before: string;
  readonly chart: string;
}> = [
  { window: "1h", label: "1h", before: "the hour before", chart: "5 minutes" },
  { window: "24h", label: "24h", before: "the day before", chart: "hour" },
  { window: "7d", label: "7d", before: "the week before", chart: "6 hours" },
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
    failed: {
      query: ListDeliveries,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
        status: "failed" as const,
        since: props.route.search.window,
        limit: 5,
      }),
    },
    // Only for the person's own local environment: who is listening, and
    // whether routing sends anything through a machine.
    presence: {
      query: GetPresence,
      args: ({ props }) =>
        props.local === null
          ? undefined
          : { environmentId: props.route.params.environmentId },
    },
    routing: {
      query: GetRouting,
      args: ({ props }) =>
        props.local === null
          ? undefined
          : { environmentId: props.route.params.environmentId },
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
    const chosen = windows.find((each) => each.window === window) ?? windows[1];

    /** A link in a card's head to the screen that shows all of it. */
    const more = buttonVariants({ variant: "outline", size: "sm" });

    const sourcesNow = AsyncResult.isSuccess(h.queries.sources)
      ? h.queries.sources.value.sources
      : [];
    const verifying = sourcesNow.some((source) => source.verify !== null);

    /**
     * A banner for each source that needs a person now: one that verifies
     * with no secret, or everything from which fails verification. Each
     * leads to the source's screen, where it is put right.
     */
    const alerts = () =>
      sourcesNow.flatMap((source) => {
        const alert = SourceSetup.alertOf(source);
        return alert === undefined || alert._tag === "Held"
          ? []
          : [
              Banner(h, { variant: "destructive", class: cn("items-start") })
                .key(source.name)
                .attrs({ role: "status", "data-slot": "source-alert" })
                .children(
                  Dot(h, { tone: "destructive", class: cn("mt-1.5") }),
                  h.span
                    .class(cn("min-w-0 flex-1"))
                    .children(SourceSetup.alertText(source, alert)),
                  h.a
                    .class(
                      buttonVariants({
                        variant: "outline",
                        size: "sm",
                        class: cn("-my-1"),
                      }),
                    )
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
                ),
            ];
      });

    const tiles = (activity: Activity) => {
      const settled = activity.delivered + activity.failed;
      const change = Format.change(activity.received, activity.receivedBefore);
      const failing = activity.destinations.filter(
        (destination) => destination.failed > 0,
      ).length;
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
              ? `None in ${chosen?.before ?? "the time before"}`
              : `${change} on ${chosen?.before ?? "the time before"}`,
        }),
        Stat(h, {
          label: "Delivered",
          value:
            settled === 0 ? "—" : Format.percent(activity.delivered, settled),
          note:
            settled === 0
              ? "No deliveries settled"
              : `${Format.count(activity.delivered)} of ${Format.count(settled)} deliveries`,
        }),
        Stat(h, {
          label: "Failed",
          value: Format.count(activity.failed),
          note:
            activity.failed === 0
              ? (retried ??
                (activity.pending > 0
                  ? `${Format.count(activity.pending)} pending now`
                  : "Nothing failed"))
              : [
                  `across ${failing} ${failing === 1 ? "destination" : "destinations"}`,
                  retried,
                ]
                  .filter((part) => part !== null)
                  .join(" · "),
        }),
        withHeld &&
          Stat(h, {
            label: "Held",
            value: Format.count(activity.held),
            class: cn("max-md:col-span-2"),
            note:
              heldNow > 0
                ? `${Format.count(heldNow)}${sourcesNow.some((source) => source.heldNow.more) ? "+" : ""} held now, to check again`
                : activity.held === 0
                  ? // A webhook failed in report mode is delivered, not held.
                    "No webhooks held in this window"
                  : "Failed verification, not delivered",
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
      const title = `Deliveries per ${chosen?.chart ?? "step"}`;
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

    const attention = () =>
      Card(h, { class: cn("overflow-hidden") }).children(
        CardHeader(h).children(
          CardTitle(h).children("Needs attention"),
          h.span.class(cn("flex-1")),
          h.a
            .class(more)
            .attr(
              "href",
              href(
                AppRoute.Deliveries({
                  params: { environmentId },
                  search: { status: "failed" },
                }),
              ),
            )
            .children("View all failed"),
        ),
        AsyncResult.match(h.queries.failed, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value: page }) =>
            page.items.length === 0
              ? State(h, {
                  title: "Nothing failed",
                  text: "Every delivery was accepted.",
                })
              : Table(h).children(
                  TableBody(h).children(
                    page.items.map((delivery: Delivery) =>
                      TableRow(h, { link: true })
                        .key(delivery.id)
                        .children(
                          TableCell(h).children(
                            RowLink(h, {
                              href: href(
                                AppRoute.Request({
                                  params: {
                                    environmentId,
                                    requestId: delivery.requestId,
                                  },
                                }),
                              ),
                              class: cn(
                                "inline-flex items-center gap-1.5 font-medium",
                              ),
                            }).children(
                              Dot(h, { tone: "destructive" }),
                              delivery.destination,
                            ),
                          ),
                          TableCell(h).children(Response(h, delivery)),
                          TableCell(h, {
                            align: "end",
                            class: cn("text-muted-foreground"),
                          }).children(Format.ago(now, delivery.createdAt)),
                        ),
                    ),
                  ),
                ),
        }),
      );

    const sources = (activity: Activity) =>
      Card(h, { class: cn("overflow-hidden") }).children(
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
        activity.sources.length === 0
          ? State(h, { title: "No sources yet" })
          : Table(h).children(
              TableBody(h).children(
                activity.sources.map((source) => {
                  const settled = source.delivered + source.failed;
                  return TableRow(h, { link: source.source !== null })
                    .key(source.source ?? "")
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
                      TableCell(h, {
                        align: "end",
                        class: cn("text-muted-foreground"),
                      }).children(
                        Code(h).children(Format.count(source.received)),
                      ),
                      TableCell(h, { align: "end" }).children(
                        // Held webhooks were routed, and given no delivery.
                        settled === 0 && source.held > 0
                          ? Status(h).children(
                              Dot(h, { tone: "destructive" }),
                              `${Format.count(source.held)} held`,
                            )
                          : settled === 0
                            ? Status(h, {
                                class: cn("text-faint-foreground"),
                              }).children(
                                Dot(h, { tone: "none" }),
                                "Not routed",
                              )
                            : Status(h).children(
                                Dot(h, {
                                  tone:
                                    source.failed > 0
                                      ? "destructive"
                                      : "success",
                                }),
                                Format.percent(source.delivered, settled),
                              ),
                      ),
                    );
                }),
              ),
            ),
      );

    /**
     * Where deliveries went: each destination's share delivered, what
     * failed, and what is being retried, which is how a destination that
     * is down shows before its deliveries fail.
     */
    const destinations = (activity: Activity) =>
      Card(h, { class: cn("overflow-hidden") }).children(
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
              TableBody(h).children(
                activity.destinations.map((destination) => {
                  const settled = destination.delivered + destination.failed;
                  const quiet = (count: number, word: string) =>
                    TableCell(h, {
                      align: "end",
                      class: cn(
                        count === 0
                          ? "text-faint-foreground"
                          : "text-muted-foreground",
                      ),
                    }).children(`${Format.count(count)} ${word}`);
                  return TableRow(h, { link: true })
                    .key(destination.destination)
                    .children(
                      TableCell(h).children(
                        RowLink(h, {
                          href: href(
                            AppRoute.Deliveries({
                              params: { environmentId },
                              search: {
                                destination: destination.destination,
                              },
                            }),
                          ),
                          class: cn("font-medium"),
                        }).children(destination.destination),
                      ),
                      quiet(destination.retried, "retried"),
                      quiet(destination.failed, "failed"),
                      TableCell(h, { align: "end" }).children(
                        settled === 0
                          ? Status(h, {
                              class: cn("text-muted-foreground"),
                            }).children(
                              Dot(h, { tone: stateTones.Retrying }),
                              destination.retried > 0 ? "Retrying" : "Pending",
                            )
                          : Status(h).children(
                              Dot(h, {
                                tone:
                                  destination.failed > 0
                                    ? stateTones.Failed
                                    : destination.retried > 0
                                      ? stateTones.Retrying
                                      : stateTones.Delivered,
                              }),
                              Format.percent(destination.delivered, settled),
                            ),
                      ),
                    );
                }),
              ),
            ),
      );

    /** What a new environment shows: how to send it its first webhook. */
    const firstWebhook = () => {
      const command = `curl -X POST ${ingest}/hello \\\n  -H 'content-type: application/json' \\\n  -d '{"hello":"world"}'`;
      return Card(h, { class: cn("mb-4") }).children(
        CardHeader(h).children(
          CardTitle(h).children("Send your first webhook"),
          h.span.class(cn("flex-1")),
          CopyButton(h, {
            key: "first",
            props: { text: command, label: "Copy the command" },
          }),
        ),
        CodeBlock(h).children(command),
        h.p
          .class(cn("px-4 pb-4 text-muted-foreground"))
          .children(
            "Anything posted under this address is stored and shown here. The first part of the path names the source, and Connections says where each source is sent.",
          ),
      );
    };

    /** The screen as every environment has it. */
    const ordinary = (activity: Activity, empty: boolean) => [
      ...alerts(),
      tiles(activity),
      empty ? firstWebhook() : chart(activity),
      h.div
        .class(cn("grid grid-cols-2 items-start gap-4 max-md:grid-cols-1"))
        .children(
          attention(),
          h.div
            .class(cn("flex min-w-0 flex-col gap-4"))
            .children(sources(activity), destinations(activity)),
        ),
    ];

    return Page(h).children(
      PageHeader(h, {
        title: "Overview",
        actions: [
          Freshness(h, h.props.freshness),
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
    ListDeliveries.layer,
    GetPresence.layer,
    GetRouting.layer,
    GetSources.layer,
  ]),
);
