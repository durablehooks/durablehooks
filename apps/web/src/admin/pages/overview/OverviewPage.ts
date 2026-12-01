/**
 * The Overview: every tenant at once, where the control plane opens. It
 * reads top to bottom in the order an operator asks: is the service
 * healthy and how much is it doing; how that went over the window; how
 * large the service is; who is busiest and who is failing; and what needs
 * attention, the environments nearest the storage limit and any usage
 * report that could not be recorded.
 *
 * Usage is the ledger's: what environments report, a few minutes behind,
 * and the screen says so once. The directory's sizes are as they are now.
 * The window is in the address, and every workspace it links to opens
 * over the same window, so the numbers an operator followed are the ones
 * they find.
 */
import type {
  OperatorDeadLetter,
  OperatorStorageEntry,
  OperatorUsageOverview,
} from "@durablehooks/api/AdminApi";
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Code } from "#ui/code";
import { TextLink } from "#ui/link";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import { Segmented, SegmentedLink } from "#ui/segmented";
import { Stat, Stats } from "#ui/stat";
import { Loading, State } from "#ui/state";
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
import { failureOf, Problem } from "../../components/Problem.ts";
import {
  StorageUsed,
  UsageChart,
  UsageFigures,
  WorkspaceUsageTable,
} from "../../components/Usage.ts";
import * as Usage from "../../domain/Usage.ts";
import { GetUsageOverview } from "../../queries/GetUsageOverview.ts";
import { UsageTag } from "../../queries/tags.ts";
import { AdminRoute, environmentHref, href } from "../../routes.ts";

const OverviewRoute = AdminRoute.subset(["Overview"]);

export const OverviewPageMessage = UiSchema.TaggedEnum({
  ClickedRetry: {},
});

/** Reads the Overview again, after nothing answered. */
export class ReadUsageAgain extends Command.Service<ReadUsageAgain>()(
  "usage/ReadUsageAgain",
  { invalidates: () => [UsageTag] },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/** "1 workspace", "3 environments". */
const counted = (count: number, one: string, many: string): string =>
  `${Format.count(count)} ${count === 1 ? one : many}`;

/**
 * Whether nothing has ever been reported: no usage in this window or the
 * one before, and no environment has reported its size, which every
 * environment does with its first report.
 */
export const neverReported = (overview: OperatorUsageOverview): boolean =>
  Usage.isEmpty(overview.totals) &&
  Usage.isEmpty(overview.previousTotals) &&
  overview.storage.largest.length === 0 &&
  overview.busiest.length === 0;

export const OverviewPageNoDeps = Html.component({
  name: "OverviewPage",
  props: Schema.Struct({ route: OverviewRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
  message: OverviewPageMessage,
  queries: {
    overview: {
      query: GetUsageOverview,
      args: ({ props }) => ({ window: props.route.search.window }),
    },
  },
}).make({
  init: () => ({}),
  update: {
    ClickedRetry: ($) => $.run(ReadUsageAgain.make()),
  },
  head: () => [Head.title("Overview")],
  view: (h) => {
    const { route, now } = h.props;
    const { window } = route.search;
    const words = Usage.wordsOf(window);

    const tenants = (overview: OperatorUsageOverview) => {
      const { directory, active } = overview;
      return Section(h).children(
        SectionHeader(h, {
          title: "Tenants",
          description: `How many there are now. Active means it counted something in ${words.over}.`,
        }),
        Stats(h, { class: cn("grid-cols-3 max-sm:grid-cols-1") })
          .attr("data-slot", "tenants")
          .children(
            Stat(h, {
              label: "Workspaces",
              value: Format.count(directory.workspaces),
              note: `${Format.count(active.workspaces)} active · ${Format.count(directory.workspacesCreated)} new`,
            }),
            Stat(h, {
              label: "People",
              value: Format.count(directory.people),
              note: `${Format.count(directory.peopleCreated)} new in ${words.over}`,
            }),
            Stat(h, {
              label: "Environments",
              value: Format.count(directory.environments),
              note: `${Format.count(active.environments)} active · ${Format.count(directory.suspendedEnvironments)} suspended`,
            }),
          ),
      );
    };

    const ranked = (
      slot: string,
      title: string,
      description: string,
      rows: OperatorUsageOverview["busiest"],
      empty: string,
    ) =>
      Section(h)
        .attr("data-slot", slot)
        .children(
          SectionHeader(h, { title, description }),
          TableFrame(h).children(
            rows.length === 0
              ? State(h, { title: empty })
              : WorkspaceUsageTable(h, { rows, window }),
          ),
        );

    const storageRow = (limit: number) => (entry: OperatorStorageEntry) => {
      const name = entry.name ?? "Deleted environment";
      return TableRow(h, { link: true })
        .key(entry.environmentId)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              RowLink(h, {
                href: environmentHref(entry.environmentId),
                class: cn(
                  "block truncate",
                  entry.name === null ? "text-muted-foreground" : "font-medium",
                ),
              }).children(name),
              h.div
                .class(cn("truncate text-xs text-muted-foreground"))
                .children(
                  entry.workspaceId === null
                    ? "No workspace"
                    : (entry.workspaceName ?? "Deleted workspace"),
                ),
            ),
          ),
          TableCell(h).children(
            StorageUsed(h, { of: name, bytes: entry.bytes, limit }),
          ),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          })
            .attr("title", Format.moment(entry.readAt))
            .children(Format.ago(now, entry.readAt)),
        );
    };

    const storage = (overview: OperatorUsageOverview) => {
      const { limitBytes, largest } = overview.storage;
      return Section(h).children(
        SectionHeader(h, {
          title: "Storage",
          description: `The environments holding the most, against the ${Format.storage(limitBytes)} one environment may hold.`,
        }),
        TableFrame(h).children(
          largest.length === 0
            ? State(h, {
                title: "No sizes reported yet",
                text: "An environment reports how much it holds with its usage.",
              })
            : Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children("Environment"),
                    TableHead(h).children("Holds"),
                    TableHead(h, { align: "end", hideBelow: "sm" }).children(
                      "Measured",
                    ),
                  ),
                ),
                TableBody(h).children(largest.map(storageRow(limitBytes))),
              ),
        ),
      );
    };

    const deadLetterRow = (letter: OperatorDeadLetter) =>
      TableRow(h)
        .key(letter.id)
        .children(
          TableCell(h, { class: cn("text-muted-foreground") })
            .attr("title", Format.moment(letter.at))
            .children(Format.ago(now, letter.at)),
          TableCell(h, { hideBelow: "sm" }).children(
            letter.environmentId === null
              ? h.span.class(cn("text-muted-foreground")).children("Unknown")
              : TextLink(h, { href: environmentHref(letter.environmentId) })
                  .attr("title", letter.environmentId)
                  .children(
                    Code(h).children(Format.shortId(letter.environmentId)),
                  ),
          ),
          TableCell(h, { class: cn("max-w-130 max-md:max-w-60") })
            .attr("title", letter.reason)
            .children(letter.reason),
        );

    const deadLetters = (overview: OperatorUsageOverview) => {
      const { total, recent } = overview.deadLetters;
      return (
        total > 0 &&
        Section(h)
          .attr("data-slot", "dead-letters")
          .children(
            SectionHeader(h, {
              title: "Reports not recorded",
              description: `${counted(total, "usage report", "usage reports")} could not be recorded. Each environment sends its hours again until they are, so these figures miss those counts only if no later report carried them. A count of failed reports, not of missing usage. The newest:`,
            }),
            TableFrame(h, { class: cn("border-destructive/30") }).children(
              Table(h).children(
                TableHeader(h).children(
                  h.tr.children(
                    TableHead(h).children("When"),
                    TableHead(h, { hideBelow: "sm" }).children("Environment"),
                    TableHead(h).children("Why"),
                  ),
                ),
                TableBody(h).children(recent.map(deadLetterRow)),
              ),
            ),
          )
      );
    };

    const loaded = (overview: OperatorUsageOverview) =>
      neverReported(overview)
        ? [
            TableFrame(h, { class: cn("mb-4") }).children(
              State(h, {
                title: "Nothing has been reported yet",
                text: "Usage shows here a few minutes after an environment receives its first webhook.",
              }),
            ),
            tenants(overview),
            deadLetters(overview),
          ]
        : [
            UsageFigures(h, {
              totals: overview.totals,
              previous: overview.previousTotals,
              words,
            }),
            UsageChart(h, {
              series: overview.series,
              grain: overview.grain,
              words,
            }),
            tenants(overview),
            ranked(
              "busiest",
              "Busiest workspaces",
              `Most received in ${words.over}.`,
              overview.busiest,
              `Nothing was received in ${words.over}`,
            ),
            ranked(
              "failing",
              "Most failed deliveries",
              `The workspaces whose deliveries failed most in ${words.over}.`,
              overview.failing,
              `No delivery failed in ${words.over}`,
            ),
            storage(overview),
            deadLetters(overview),
          ];

    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Overview",
        description:
          "Every tenant at once, from what environments report: a few minutes behind. An environment's own screen is live.",
        actions: Segmented(h, { label: "Window" }).children(
          Usage.windows.map((each) =>
            SegmentedLink(h, {
              href: href(
                AdminRoute.Overview({ search: { window: each.window } }),
              ),
              current: each.window === window,
            })
              .key(each.window)
              .children(each.label),
          ),
        ),
      }),
      AsyncResult.match(h.queries.overview, {
        onInitial: () => Loading(h),
        onFailure: (failed) =>
          TableFrame(h).children(
            Problem(h, failureOf(failed), OverviewPageMessage.ClickedRetry()),
          ),
        onSuccess: ({ value }) => loaded(value),
      }),
    );
  },
});

export const OverviewPage = OverviewPageNoDeps.pipe(
  Component.provide([GetUsageOverview.layer, ReadUsageAgain.layer]),
);
