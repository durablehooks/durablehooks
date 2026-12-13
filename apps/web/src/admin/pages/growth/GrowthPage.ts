/** Keep the population and eligible counts beside each result. A day
 * still in progress cannot turn into a zero on the retention screen. */
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Card, CardHeader, CardTitle, CardRow, CardContent } from "#ui/card";
import { Gauge } from "#ui/gauge";
import { Page, PageHeader } from "#ui/page";
import { Loading } from "#ui/state";
import { failureOf, Problem } from "../../components/Problem.ts";
import { GetGrowth } from "../../queries/GetGrowth.ts";

export const GrowthPageNoDeps = Html.component({
  name: "GrowthPage",
  props: Schema.Struct({}),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: { growth: { query: GetGrowth, args: (_) => ({}) } },
}).make({
  init: () => ({}),
  update: {},
  head: () => [Head.title("Growth")],
  view: (h) => {
    const note = (text: string) =>
      h.p.class(cn("text-sm text-muted-foreground")).children(text);
    const heading = (text: string) =>
      CardHeader(h).children(CardTitle(h).children(text));
    const metric = (title: string, value: string, detail: string) =>
      CardRow(h).children(
        h.div
          .class(cn("flex items-baseline justify-between gap-3 text-sm"))
          .children(
            title,
            h.strong
              .class(cn("text-lg font-semibold tabular-nums"))
              .children(value),
          ),
        note(detail),
      );
    const percentageThreshold = 10;
    const ratio = (title: string, n: number, total: number) =>
      CardRow(h).children(
        h.div
          .class(cn("flex items-baseline justify-between gap-2 text-sm"))
          .children(
            title,
            h.strong
              .class(cn("shrink-0 font-semibold tabular-nums"))
              .children(
                total === 0
                  ? "Pending"
                  : `${n} of ${total}${total >= percentageThreshold ? ` · ${Math.round((n / total) * 100)}%` : ""}`,
              ),
          ),
        total >= percentageThreshold &&
          Gauge(h, { label: title, share: n / total, class: cn("mt-2") }),
      );
    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Growth",
        meta: "External workspaces · Last 90 UTC days including today",
      }),
      AsyncResult.match(h.queries.growth, {
        onInitial: () => Loading(h, { shape: "table" }),
        onFailure: (failed) => Problem(h, failureOf(failed)),
        onSuccess: ({ value: g }) =>
          h.div
            .class(cn("grid gap-4"))
            .children(
              note(
                `Signups since ${Format.moment(g.from)} · Updated ${Format.moment(g.asOf)} · Reports can arrive late.`,
              ),
              !g.exclusionsConfigured &&
                note(
                  "Internal exclusions are missing or unresolved. Check workspace IDs before interpreting these counts.",
                ),
              g.newWorkspaces === 0 &&
                note("No new workspaces in this window."),
              h.div
                .class(cn("grid gap-4 lg:grid-cols-2"))
                .children(
                  Card(h).children(
                    heading("Activation"),
                    metric(
                      "New workspaces",
                      String(g.newWorkspaces),
                      "Each workspace counts once across shared environments.",
                    ),
                    ratio(
                      "First verified receipt",
                      g.received,
                      g.newWorkspaces,
                    ),
                    ratio(
                      "First successful delivery",
                      g.activated,
                      g.newWorkspaces,
                    ),
                    metric(
                      "Median time to activation",
                      g.medianHours === null
                        ? "—"
                        : g.medianHours === 0
                          ? "Same hour"
                          : `${g.medianHours} h`,
                      "From signup to the first hosted 2xx for a verified request, by UTC hour.",
                    ),
                  ),
                  Card(h).children(
                    heading("Retention"),
                    ratio("Day 7", g.day7.returned, g.day7.mature),
                    ratio("Day 30", g.day30.returned, g.day30.mature),
                    CardRow(h).children(
                      note(
                        "Another verified receipt on that UTC day after activation. Only workspaces whose full return day has passed qualify.",
                      ),
                    ),
                    metric(
                      "Failures recovered",
                      String(g.recovered),
                      "Verified deliveries that succeeded on an automatic retry.",
                    ),
                  ),
                  Card(h).children(
                    heading("Billing"),
                    ratio("Free to paid", g.converted, g.newWorkspaces),
                    CardRow(h).children(
                      note(
                        "New workspaces with subscription history, including ended subscriptions. Grants do not count.",
                      ),
                    ),
                    metric(
                      "Estimated MRR",
                      `$${g.mrrCents / 100}`,
                      `${g.activePaid} active subscriptions across all signup dates at monthly list price. Excludes overages, discounts and past-due accounts.`,
                    ),
                    metric(
                      "Infrastructure estimate",
                      g.platformBillable === null
                        ? "Unavailable"
                        : g.platformBillable < 250 && g.platformBillable > 0
                          ? "< $0.01"
                          : `$${((g.platformBillable * 40) / 1000000).toFixed(2)}`,
                      "Last 30 complete UTC days across the platform, including internal use. Budgeted at $40 per million reported billable deliveries. Actual spend unavailable.",
                    ),
                  ),
                  Card(h).children(
                    heading("What counts"),
                    CardContent(h, { class: cn("grid gap-3") }).children(
                      note(
                        "A verified signature is evidence of a sender. A hosted 2xx confirms acceptance by the configured destination. Neither proves production use or app ownership.",
                      ),
                      note(
                        "Excludes generated tests, local environments, relay deliveries, operator workspaces, the configured canary and internal IDs. Other synthetic traffic can still count.",
                      ),
                      note(
                        "First observed events only. Earlier traffic and deleted environments are missing. Zero means none observed. Pending means no eligible workspaces. Percentages start at ten.",
                      ),
                      note(
                        "Opt-in browser analytics are separate and never enter these counts.",
                      ),
                    ),
                  ),
                ),
            ),
      }),
    );
  },
});
export const GrowthPage = GrowthPageNoDeps.pipe(
  Component.provide(GetGrowth.layer),
);
