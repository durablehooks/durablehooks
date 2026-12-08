/**
 * Usage as the control plane draws it, the same on the Overview, a
 * workspace and an environment: a row of figures, each against the window
 * before; a chart of deliveries per step; what a row shows when the
 * ledger had nothing to say; and the quiet line that says usage could not
 * be read where the rest of a screen could.
 *
 * The words come from `domain/Usage.ts`, the look from `#ui/*`.
 */
import type {
  OperatorUsageStep,
  OperatorWorkspaceUsage,
} from "@durablehooks/api/AdminApi";
import type { Grain } from "@durablehooks/usage/domain/UsageRange";
import type { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import type { Html } from "@effect/ui/html";
import { DateTime } from "effect";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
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
import { Gauge } from "#ui/gauge";
import { Stat, Stats } from "#ui/stat";
import { State } from "#ui/state";
import {
  RowLink,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { Trend, type TrendTone } from "#ui/trend";
import * as Usage from "../domain/Usage.ts";
import { workspaceHref } from "../routes.ts";
import type { Failure } from "../services/Failure.ts";

/**
 * How a count moved against the window before, as the note under a
 * figure: the change alone, with what it is against for a pointer that
 * rests on it, and nothing when there was nothing either time. `rising`
 * says what more of it means: more failures is bad news, more traffic is
 * neither.
 */
export const Moved = <M>(
  h: Html.H<M>,
  options: {
    readonly now: number;
    readonly before: number;
    readonly words: Usage.WindowWords;
    readonly rising: "bad" | "neutral";
  },
) => {
  const comparison = Usage.compare(options.now, options.before);
  const short = Usage.comparisonShort(comparison);
  if (short === null) return undefined;
  const direction = Usage.directionOf(comparison);
  const tone: TrendTone =
    options.rising === "neutral" || direction === "flat"
      ? "neutral"
      : direction === "up"
        ? "bad"
        : "good";
  return Trend(h, { direction, tone })
    .attr("title", Usage.comparisonText(comparison, options.words.before))
    .children(short);
};

/**
 * The figures of a window: received, delivered, failed, the share failed,
 * and attempts, each against the window before but the share. Webhooks
 * held by verification are not among those received: where any were, the
 * note under Received says how many in place of the comparison, since a
 * tenant whose webhooks are all being held receives nothing. Of attempts,
 * those machines made are said for a pointer that rests on the figure.
 */
export const UsageFigures = <M>(
  h: Html.H<M>,
  options: {
    readonly totals: Usage.Meters;
    readonly previous: Usage.Meters;
    readonly words: Usage.WindowWords;
    readonly class?: string | undefined;
  },
) => {
  const { totals, previous, words } = options;
  const settled = Usage.settled(totals);
  const share = Usage.shareFailed(totals);
  const relay = Usage.relayAttempts(totals);
  const held = Usage.held(totals);
  const figure = (
    label: string,
    read: (meters: Usage.Meters) => number,
    rising: "bad" | "neutral",
  ) =>
    Stat(h, {
      label,
      value: Format.count(read(totals)),
      note: Moved(h, {
        now: read(totals),
        before: read(previous),
        words,
        rising,
      }),
    });
  return Stats(h, {
    class: cn("mb-4 grid-cols-5 max-md:grid-cols-2", options.class),
  })
    .attr("data-slot", "usage-figures")
    .children(
      held === 0
        ? figure("Received", Usage.received, "neutral")
        : Stat(h, {
            label: "Received",
            value: Format.count(Usage.received(totals)),
            note: h.span
              .class(cn("text-destructive"))
              .attrs({
                "data-slot": "usage-held",
                title: "Failed verification: stored, not delivered",
              })
              .children(`${Format.count(held)} held`),
          }),
      figure("Delivered", Usage.delivered, "neutral"),
      figure("Failed", Usage.failed, "bad"),
      Stat(h, {
        label: "Share failed",
        value: share ?? "—",
      }).attr(
        "title",
        settled === 0 ? undefined : `Of ${Format.count(settled)} settled`,
      ),
      Stat(h, {
        label: "Attempts",
        class: cn("max-md:col-span-2"),
        value: Format.count(Usage.attempts(totals)),
        note: Moved(h, {
          now: Usage.attempts(totals),
          before: Usage.attempts(previous),
          words,
          rising: "neutral",
        }),
      }).attr(
        "title",
        relay === 0
          ? undefined
          : `${Format.count(relay)} by machines listening`,
      ),
    );
};

/**
 * Deliveries per step of a window, delivered under failed. A window with
 * nothing settled says so in the chart's place, rather than drawing an
 * empty axis.
 */
export const UsageChart = <M>(
  h: Html.H<M>,
  options: {
    readonly series: ReadonlyArray<OperatorUsageStep>;
    readonly grain: Grain;
    readonly words: Usage.WindowWords;
    readonly class?: string | undefined;
  },
) => {
  const { series, grain, words } = options;
  const title = `Deliveries per ${words.step}`;
  const top = chartCeiling(
    Math.max(0, ...series.map((step) => Usage.settled(step.meters))),
  );
  const marks = [0, 0.25, 0.5, 0.75].map(
    (at) => series[Math.floor(at * series.length)],
  );
  const empty = series.every((step) => Usage.settled(step.meters) === 0);
  return Card(h, { class: cn("mb-4", options.class) }).children(
    CardHeader(h).children(
      CardTitle(h).children(title),
      ChartLegend(h).children(
        ChartLegendItem(h, { tone: "default", label: "Delivered" }),
        ChartLegendItem(h, { tone: "destructive", label: "Failed" }),
      ),
    ),
    empty
      ? State(h, { title: `Nothing settled in ${words.over}` })
      : Chart(h, { class: cn("p-4") }).children(
          ChartYAxis(h).children(
            h.span.children(Format.compact(top)),
            h.span.children(Format.compact(top / 2)),
            h.span.children("0"),
          ),
          ChartBars(h, { label: title }).children(
            series.map((step) => {
              const delivered = Usage.delivered(step.meters);
              const failed = Usage.failed(step.meters);
              return ChartBar(h, {
                label: `${Usage.stepLabel(grain, step.start)}${grain === "hour" ? " UTC" : ""}: ${Format.count(delivered)} delivered, ${Format.count(failed)} failed`,
              })
                .key(DateTime.formatIso(step.start))
                .children(
                  failed > 0 &&
                    ChartSegment(h, {
                      tone: "destructive",
                      share: chartShare(failed, top),
                    }),
                  delivered > 0 &&
                    ChartSegment(h, {
                      tone: "default",
                      share: chartShare(delivered, top),
                    }),
                );
            }),
          ),
          ChartXAxis(h).children(
            marks.map(
              (step, index) =>
                step !== undefined &&
                h.span
                  .key(String(index))
                  .class(cn(index % 2 === 1 && "max-sm:hidden"))
                  .children(Usage.stepLabel(grain, step.start)),
            ),
            h.span.children(grain === "hour" ? "Now" : "Today"),
          ),
        ),
  );
};

/** How full a database is: the bar, and the figures beside it. */
export const StorageUsed = <M>(
  h: Html.H<M>,
  options: {
    /** Whose database, for a screen reader: "production". */
    readonly of: string;
    readonly bytes: number;
    readonly limit: number;
    readonly class?: string | undefined;
  },
) => {
  const share = Usage.storageShare(options.bytes, options.limit);
  return h.span
    .class(cn("flex min-w-0 items-center gap-2.5", options.class))
    .children(
      Gauge(h, {
        label: `Storage of ${options.of}`,
        share,
        tone: Usage.storageTone(share),
        class: cn("w-24 shrink-0 max-sm:w-14"),
      }),
      h.span
        .class(cn("truncate whitespace-nowrap"))
        .attr("title", Usage.storagePercent(options.bytes, options.limit))
        .children(Usage.storageText(options.bytes, options.limit)),
    );
};

/** A count in a table cell before its usage has been read, or when it could not be. */
export const Unread = <M>(h: Html.H<M>) =>
  h.span
    .class(cn("text-faint-foreground"))
    .attr("title", "Usage has not been read")
    .children("—");

/**
 * The one quiet line under a table whose numbers could not be read, where
 * the rest of the table could: the table stays, its numbers are dashes.
 */
export const UsageUnread = <M>(h: Html.H<M>, failure: Failure | undefined) =>
  h.p
    .attrs({ role: "status", "data-slot": "usage-unread" })
    .class(cn("border-t px-4 py-2.5 text-xs text-muted-foreground"))
    .children(
      `Usage could not be read. ${failure?.message ?? "Reload the page to try again."}`,
    );

/**
 * Workspaces by their usage over a window, as the Overview ranks them and
 * the Workspaces list orders them by what they received: each row opens
 * its workspace over the same window. A workspace the directory no longer
 * has, and the environments no workspace is known for, are said as that
 * (what each is, for a pointer that rests on it), and lead nowhere: there
 * is no screen of theirs to open. `label`, where the screen does not say
 * the window elsewhere, names it in the headings: "Received, 7d".
 */
export const WorkspaceUsageTable = <M>(
  h: Html.H<M>,
  options: {
    readonly rows: ReadonlyArray<OperatorWorkspaceUsage>;
    readonly window: UsageWindow;
    readonly label?: string | undefined;
  },
) => {
  const headed = (heading: string) =>
    options.label === undefined ? heading : `${heading}, ${options.label}`;
  const row = (usage: OperatorWorkspaceUsage) => {
    const linked = usage.workspaceId !== null && usage.name !== null;
    const failed = Usage.failed(usage.meters);
    const name =
      usage.workspaceId === null
        ? h.div
            .class(cn("truncate text-muted-foreground"))
            .attrs({
              "data-slot": "no-workspace",
              title: "Environments no workspace is known for",
            })
            .children("No workspace")
        : usage.name === null
          ? h.div
              .class(cn("truncate text-muted-foreground"))
              .attrs({
                "data-slot": "deleted-workspace",
                title: usage.workspaceId,
              })
              .children("Deleted workspace")
          : RowLink(h, {
              href: workspaceHref(usage.workspaceId, options.window),
              class: cn("block truncate font-medium"),
            })
              .attr("title", usage.name)
              .children(usage.name);
    return TableRow(h, { link: linked })
      .key(usage.workspaceId ?? "none")
      .children(
        TableCell(h, { class: cn("py-2") }).children(name),
        TableCell(h, { align: "end" }).children(
          Format.count(Usage.received(usage.meters)),
        ),
        TableCell(h, {
          align: "end",
          class: cn(
            failed > 0
              ? "font-medium text-destructive"
              : "text-muted-foreground",
          ),
        }).children(Format.count(failed)),
        TableCell(h, {
          align: "end",
          hideBelow: "sm",
          class: cn("text-muted-foreground"),
        }).children(Usage.shareFailed(usage.meters) ?? "—"),
        TableCell(h, {
          align: "end",
          hideBelow: "md",
          class: cn("text-muted-foreground"),
        }).children(Format.count(usage.activeEnvironments)),
      );
  };
  return Table(h).children(
    TableHeader(h).children(
      h.tr.children(
        TableHead(h).children("Workspace"),
        TableHead(h, { align: "end" }).children(headed("Received")),
        TableHead(h, { align: "end" }).children(headed("Failed")),
        TableHead(h, { align: "end", hideBelow: "sm" }).children(
          "Share failed",
        ),
        TableHead(h, { align: "end", hideBelow: "md" }).children(
          "Active environments",
        ),
      ),
    ),
    TableBody(h).children(options.rows.map(row)),
  );
};
