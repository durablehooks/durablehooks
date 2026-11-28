/**
 * The Overview screen: what the environment received and delivered over
 * the last hour, day or week, what needs attention, and where it all came
 * from.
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
import { AsyncResult } from "effect/reactivity";
import { CopyButton } from "../../components/CopyButton.ts";
import {
  Dot,
  Empty,
  failureOf,
  Loading,
  Problem,
  Response,
} from "../../components/Parts.ts";
import * as Format from "../../domain/Format.ts";
import { GetActivity } from "../../queries/GetActivity.ts";
import { ListDeliveries } from "../../queries/ListDeliveries.ts";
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

/**
 * A round number at or above the tallest bar, so the axis reads in steps a
 * person would choose: 1, 2, 5, 10, 20, 50 and so on.
 */
const ceiling = (tallest: number): number => {
  if (tallest <= 4) return 4;
  const magnitude = 10 ** Math.floor(Math.log10(tallest));
  for (const step of [1, 2, 4, 5, 10]) {
    if (tallest <= step * magnitude) return step * magnitude;
  }
  return 10 * magnitude;
};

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
  },
}).make({
  init: () => ({}),
  update: {},
  head: () => [Head.title("Overview")],
  view: (h) => {
    const { route, now, ingest } = h.props;
    const { environmentId } = route.params;
    const { window } = route.search;
    const chosen = windows.find((each) => each.window === window) ?? windows[1];

    const tiles = (activity: Activity) => {
      const settled = activity.delivered + activity.failed;
      const change = Format.change(activity.received, activity.receivedBefore);
      const failing = activity.destinations.filter(
        (destination) => destination.failed > 0,
      ).length;
      return h.div
        .class("tiles")
        .children(
          h.div
            .class("tile")
            .children(
              h.label.children("Requests received"),
              h.strong.children(Format.count(activity.received)),
              h.span.children(
                change === null
                  ? `None in ${chosen?.before ?? "the time before"}`
                  : `${change} on ${chosen?.before ?? "the time before"}`,
              ),
            ),
          h.div
            .class("tile")
            .children(
              h.label.children("Delivered"),
              h.strong.children(
                settled === 0
                  ? "—"
                  : Format.percent(activity.delivered, settled),
              ),
              h.span.children(
                settled === 0
                  ? "No deliveries settled"
                  : `${Format.count(activity.delivered)} of ${Format.count(settled)} deliveries`,
              ),
            ),
          h.div
            .class("tile")
            .children(
              h.label.children("Failed"),
              h.strong.children(Format.count(activity.failed)),
              h.span.children(
                activity.failed === 0
                  ? activity.pending > 0
                    ? `${Format.count(activity.pending)} pending now`
                    : "Nothing failed"
                  : `across ${failing} ${failing === 1 ? "destination" : "destinations"}`,
              ),
            ),
          h.div
            .class("tile")
            .children(
              h.label.children("Median response"),
              h.strong.children(
                activity.responseMillis === null
                  ? "—"
                  : Format.duration(activity.responseMillis.median),
              ),
              h.span.children(
                activity.responseMillis === null
                  ? "No attempts made"
                  : `p95 ${Format.duration(activity.responseMillis.p95)}`,
              ),
            ),
        );
    };

    const chart = (activity: Activity) => {
      const top = ceiling(
        Math.max(
          0,
          ...activity.steps.map((step) => step.delivered + step.failed),
        ),
      );
      const share = (count: number) => `${((count / top) * 100).toFixed(2)}%`;
      const { steps } = activity;
      const marks = [0, 0.25, 0.5, 0.75].map(
        (at) => steps[Math.floor(at * steps.length)],
      );
      return h.section.class("card chartcard").children(
        h.header.children(
          h.h2.children(`Deliveries per ${chosen?.chart ?? "step"}`),
          h.div
            .class("legend")
            .children(
              h.span.children(h.i.class("delivered"), "Delivered"),
              h.span.children(h.i.class("failed"), "Failed"),
            ),
        ),
        h.div.class("chart").children(
          h.div.class("plot").children(
            h.div
              .class("yaxis")
              .attr("aria-hidden", "true")
              .children(
                h.span.children(Format.compact(top)),
                h.span.children(Format.compact(top / 2)),
                h.span.children("0"),
              ),
            h.ol
              .class("bars")
              .attr("aria-label", `Deliveries per ${chosen?.chart ?? "step"}`)
              .children(
                steps.map((step) => {
                  const label = `${stepLabel(window, step)} UTC: ${Format.count(step.delivered)} delivered, ${Format.count(step.failed)} failed`;
                  return h.li
                    .key(DateTime.formatIso(step.at))
                    .class("bar")
                    .attrs({ title: label, "aria-label": label })
                    .children(
                      step.failed > 0 &&
                        h.i.class("f").style({ height: share(step.failed) }),
                      step.delivered > 0 &&
                        h.i.style({ height: share(step.delivered) }),
                    );
                }),
              ),
            h.div
              .class("xaxis")
              .attr("aria-hidden", "true")
              .children(
                marks.map(
                  (step, index) =>
                    step !== undefined &&
                    h.span
                      .key(String(index))
                      .class(index % 2 === 1 && "opt2")
                      .children(stepLabel(window, step)),
                ),
                h.span.children("Now"),
              ),
          ),
        ),
      );
    };

    const attention = () =>
      h.section.class("card").children(
        h.header.children(
          h.h2.children("Needs attention"),
          h.span.class("spacer"),
          h.a
            .class("btn sm")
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
              ? Empty(h, "Nothing failed", "Every delivery was accepted.")
              : h.table.children(
                  h.tbody.children(
                    page.items.map((delivery: Delivery) =>
                      h.tr
                        .key(delivery.id)
                        .class("link")
                        .children(
                          h.td.children(
                            h.a
                              .class("rowlink st")
                              .attr(
                                "href",
                                href(
                                  AppRoute.Request({
                                    params: {
                                      environmentId,
                                      requestId: delivery.requestId,
                                    },
                                  }),
                                ),
                              )
                              .children(
                                Dot(h, "failed"),
                                h.b
                                  .class("strong")
                                  .children(delivery.destination),
                              ),
                          ),
                          h.td.children(Response(h, delivery)),
                          h.td
                            .class("r muted")
                            .children(Format.ago(now, delivery.createdAt)),
                        ),
                    ),
                  ),
                ),
        }),
      );

    const sources = (activity: Activity) =>
      h.section.class("card").children(
        h.header.children(
          h.h2.children("Sources"),
          h.span.class("spacer"),
          h.a
            .class("btn sm")
            .attr(
              "href",
              href(AppRoute.Connections({ params: { environmentId } })),
            )
            .children("Connections"),
        ),
        activity.sources.length === 0
          ? Empty(h, "No sources yet")
          : h.table.children(
              h.tbody.children(
                activity.sources.map((source) => {
                  const settled = source.delivered + source.failed;
                  return h.tr
                    .key(source.source ?? "")
                    .class(source.source !== null && "link")
                    .children(
                      h.td.children(
                        source.source === null
                          ? h.span.class("muted").children("No source")
                          : h.a
                              .class("rowlink strong")
                              .attr(
                                "href",
                                href(
                                  AppRoute.Requests({
                                    params: { environmentId },
                                    search: { source: source.source },
                                  }),
                                ),
                              )
                              .children(source.source),
                      ),
                      h.td
                        .class("r mono muted")
                        .children(Format.count(source.received)),
                      h.td
                        .class("r")
                        .children(
                          settled === 0
                            ? h.span
                                .class("st faint")
                                .children(Dot(h, "none"), "Not routed")
                            : h.span
                                .class("st")
                                .children(
                                  Dot(
                                    h,
                                    source.failed > 0 ? "failed" : "delivered",
                                  ),
                                  Format.percent(source.delivered, settled),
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
      return h.section.class("card chartcard").children(
        h.header.children(
          h.h2.children("Send your first webhook"),
          h.span.class("spacer"),
          CopyButton(h, {
            key: "first",
            props: { text: command, label: "Copy the command" },
          }),
        ),
        h.pre.children(command),
        h.p
          .class("state left")
          .children(
            "Anything posted under this address is stored and shown here. The first part of the path names the source, and Connections says where each source is sent.",
          ),
      );
    };

    return h.div.class("page").children(
      h.div.class("head").children(
        h.div.children(h.h1.children("Overview")),
        h.span.class("spacer"),
        h.span.class("live").children(h.span.class("pulse"), "Live"),
        h.div
          .class("seg")
          .attrs({ role: "group", "aria-label": "Window" })
          .children(
            windows.map((each) =>
              h.a
                .key(each.window)
                .attr(
                  "href",
                  href(
                    AppRoute.Overview({
                      params: route.params,
                      search: { window: each.window },
                    }),
                  ),
                )
                .attr(
                  "aria-current",
                  each.window === window ? "true" : undefined,
                )
                .children(each.label),
            ),
          ),
      ),
      AsyncResult.match(h.queries.activity, {
        onInitial: () => Loading(h),
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: activity }) => [
          tiles(activity),
          activity.received === 0 &&
          activity.receivedBefore === 0 &&
          activity.delivered + activity.failed + activity.pending === 0
            ? firstWebhook()
            : chart(activity),
          h.div.class("grid2").children(attention(), sources(activity)),
        ],
      }),
    );
  },
});

export const OverviewPage = OverviewPageNoDeps.pipe(
  Component.provide([GetActivity.layer, ListDeliveries.layer]),
);
