/**
 * The Usage section of Settings: the workspace's plan and what it used in
 * the period (docs/billing.md, "What a workspace sees"). Its head is the
 * plan's name as a badge and the period's days; then billable deliveries
 * against the allowance, with a gauge and, from `near` on, a badge of where
 * that stands; the plan's other limits as a list; and each environment's
 * share of the period.
 *
 * It is a view of the usage answer Settings already read, with nothing to
 * keep, so it is a function and not a component: Settings draws it only
 * when the answer says billing is on. Nothing here changes a plan, and
 * there is nothing to upgrade to yet, so it offers no action.
 */
import type { PlanUsage } from "@durablehooks/api/Billing";
import type { Html } from "@effect/ui/html";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Badge } from "#ui/badge";
import { Detail, Details } from "#ui/details";
import { Gauge } from "#ui/gauge";
import { Section, SectionHeader } from "#ui/page";
import { State } from "#ui/state";
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { InfoTip } from "#ui/tooltip";
import * as Usage from "../../domain/Usage.ts";

export const UsageSection = <Msg>(h: Html.H<Msg>, usage: PlanUsage) => {
  const { plan } = usage;
  const tone = Usage.toneOf(usage.state);
  const badge = Usage.stateBadge(usage);

  const figure = h.div
    .attr("data-slot", "usage-figure")
    .class(cn("mb-4 rounded-lg border bg-card px-4 pt-3.5 pb-4"))
    .children(
      h.div
        .class(cn("flex items-center gap-1 text-xs text-muted-foreground"))
        .children(
          "Billable deliveries",
          InfoTip(h, {
            key: "unit",
            props: { text: Usage.unitTip, label: "About billable deliveries" },
          }),
        ),
      h.div
        .class(cn("mt-0.5 flex flex-wrap items-baseline gap-x-2 gap-y-1"))
        .children(
          h.span
            .attr("data-slot", "usage-used")
            .class(cn("text-2xl font-semibold tracking-tight"))
            .children(Format.count(usage.used)),
          h.span
            .class(cn("text-muted-foreground"))
            .children(`of ${Format.count(plan.allowance)}`),
          badge !== undefined &&
            Badge(h, {
              variant: tone === "destructive" ? "destructive" : "warning",
              class: cn("self-center"),
            })
              .attr("data-slot", "usage-state")
              .children(badge),
        ),
      Gauge(h, {
        label: "Billable deliveries of the allowance",
        share: Usage.shareOf(usage),
        tone,
        class: cn("mt-3"),
      }),
    );

  const limits = Details(h, { class: cn("mb-4") }).children(
    Detail(h, {
      label: "History kept",
      value: Usage.daysText(plan.historyDays),
    }),
    Detail(h, {
      label: "Environments allowed",
      value: Usage.limitText(plan.environments),
    }),
    Detail(h, {
      label: "Members allowed",
      value: Usage.limitText(plan.members),
    }),
    Detail(h, {
      label: "Retries allowed",
      value: Format.count(plan.maxRetries),
    }),
  );

  const environments = TableFrame(h)
    .attr("data-slot", "usage-environments")
    .children(
      usage.environments.length === 0
        ? State(h, { title: "No environments" })
        : Table(h).children(
            TableHeader(h).children(
              h.tr.children(
                TableHead(h).children("Environment"),
                TableHead(h, { align: "end" }).children("Billable deliveries"),
                TableHead(h, { align: "end" }).children("Share"),
              ),
            ),
            TableBody(h).children(
              usage.environments.map((environment) =>
                TableRow(h)
                  .key(environment.id)
                  .children(
                    TableCell(h, { class: cn("font-medium") }).children(
                      environment.name,
                    ),
                    TableCell(h, {
                      align: "end",
                      class: cn("tabular-nums"),
                    }).children(Format.count(environment.used)),
                    TableCell(h, {
                      align: "end",
                      class: cn("text-muted-foreground tabular-nums"),
                    }).children(
                      // Nothing used yet is no share of anything.
                      usage.used === 0
                        ? "—"
                        : Format.percent(environment.used, usage.used),
                    ),
                  ),
              ),
            ),
          ),
    );

  return Section(h).children(
    SectionHeader(h, {
      title: "Usage",
      beside: Badge(h)
        .attr("data-slot", "plan")
        .children(Usage.planTitle(plan.name)),
      meta: Usage.periodText(usage.period),
    }),
    figure,
    limits,
    environments,
  );
};
