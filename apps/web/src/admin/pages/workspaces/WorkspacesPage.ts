/**
 * The Workspaces screen: every workspace, across every tenant, newest
 * first, narrowed by a fragment of its name; or ordered by usage instead,
 * the busiest first. Each row says how big the workspace is and how much
 * it did, and opens it, which is the way to an environment.
 *
 * Newest first is the directory's page, drawn as soon as it is read. Its
 * usage is a second read, for that page's workspaces over one window
 * (`listWindow`, named in the column headings), whose numbers fill in when
 * they arrive and stay dashes, with a line saying why, if they cannot be
 * read. Busiest first is the ledger's ranking by what was received over
 * the same window: a workspace that received nothing is not in it, so a
 * name does not narrow it, and it is not paged.
 */
import {
  defaultDirectoryPageSize,
  type OperatorWorkspaceUsage,
} from "@durablehooks/api/AdminApi";
import type { WorkspaceSummary } from "@durablehooks/tenancy/domain/WorkspaceSummary";
import type { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { CardFooter } from "#ui/card";
import { FilterBar, FilterSearch } from "#ui/filter-bar";
import { Pager } from "#ui/listing";
import { Page, PageHeader } from "#ui/page";
import { Segmented, SegmentedLink } from "#ui/segmented";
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
  Unread,
  UsageUnread,
  WorkspaceUsageTable,
} from "../../components/Usage.ts";
import * as Usage from "../../domain/Usage.ts";
import { ListWorkspaces } from "../../queries/ListWorkspaces.ts";
import { ListWorkspacesUsage } from "../../queries/ListWorkspacesUsage.ts";
import { RankWorkspaces } from "../../queries/RankWorkspaces.ts";
import { AdminRoute, href, workspaceHref } from "../../routes.ts";

const WorkspacesRoute = AdminRoute.subset(["Workspaces"]);

export const WorkspacesPageMessage = UiSchema.TaggedEnum({
  SubmittedSearch: { text: Schema.String },
});

/** The window the list's usage covers, in both orders. */
export const listWindow: UsageWindow = "7d";

/** How many workspaces Busiest shows: a page's worth. */
export const busiestShown = defaultDirectoryPageSize;

/** "1 member", "3 environments". */
export const counted = (count: number, one: string, many: string): string =>
  `${Format.count(count)} ${count === 1 ? one : many}`;

export const WorkspacesPageNoDeps = Html.component({
  name: "WorkspacesPage",
  props: Schema.Struct({ route: WorkspacesRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
  message: WorkspacesPageMessage,
  queries: {
    page: {
      query: ListWorkspaces,
      args: ({ props }) =>
        props.route.search.order === "busiest"
          ? undefined
          : {
              name: props.route.search.name,
              before: props.route.search.before,
            },
    },
    // The page's usage, once the page is read: the list does not wait for it.
    usage: {
      query: ListWorkspacesUsage,
      args: ({ queries }) =>
        AsyncResult.isSuccess(queries.page) &&
        queries.page.value.items.length > 0
          ? {
              window: listWindow,
              ids: queries.page.value.items.map((workspace) => workspace.id),
            }
          : undefined,
    },
    busiest: {
      query: RankWorkspaces,
      args: ({ props }) =>
        props.route.search.order === "busiest"
          ? { window: listWindow, rank: "requests", limit: busiestShown }
          : undefined,
    },
  },
}).make({
  init: () => ({}),
  update: {
    SubmittedSearch: ($, { text }) => {
      const name = text.trim();
      return $.run(
        Router.patchSearch(
          AdminRoute,
          $.props.route,
          {
            order: undefined,
            name: name === "" ? undefined : name,
            before: undefined,
          },
          { history: "push" },
        ).pipe(Command.asNoop),
      );
    },
  },
  head: () => [Head.title("Workspaces")],
  view: (h) => {
    const { route, now } = h.props;
    const { name, before, order } = route.search;
    const busiest = order === "busiest";
    const words = Usage.wordsOf(listWindow);

    // Each workspace's usage, once it has been read for this page.
    const usage = new Map<string, OperatorWorkspaceUsage>(
      AsyncResult.isSuccess(h.queries.usage) && !h.queries.usage.waiting
        ? h.queries.usage.value.workspaces.flatMap((each) =>
            each.workspaceId === null
              ? []
              : [[each.workspaceId, each] as const],
          )
        : [],
    );
    const usageCell = (
      workspace: WorkspaceSummary,
      read: (meters: Usage.Meters) => number,
      alarming: boolean,
    ) => {
      const found = usage.get(workspace.id);
      if (found === undefined) return Unread(h);
      const count = read(found.meters);
      return h.span
        .class(
          cn(
            count === 0
              ? "text-muted-foreground"
              : alarming && "font-medium text-destructive",
          ),
        )
        .children(Format.count(count));
    };

    const row = (workspace: WorkspaceSummary) =>
      TableRow(h, { link: true })
        .key(workspace.id)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              RowLink(h, {
                href: workspaceHref(workspace.id),
                class: cn("block truncate font-medium"),
              })
                .attr("title", workspace.name)
                .children(workspace.name),
              // A phone has no room for the columns of counts.
              h.div
                .class(cn("truncate text-xs text-muted-foreground sm:hidden"))
                .children(
                  `${counted(workspace.memberCount, "member", "members")} · ${counted(workspace.environmentCount, "environment", "environments")}`,
                ),
            ),
          ),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(Format.count(workspace.memberCount)),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(Format.count(workspace.environmentCount)),
          TableCell(h, { align: "end" }).children(
            usageCell(workspace, Usage.received, false),
          ),
          TableCell(h, { align: "end", hideBelow: "sm" }).children(
            usageCell(workspace, Usage.failed, true),
          ),
          TableCell(h, { align: "end", class: cn("text-muted-foreground") })
            .attr("title", Format.moment(workspace.createdAt))
            .children(Format.ago(now, workspace.createdAt)),
        );

    const newest = () => [
      FilterBar(h).children(
        FilterSearch(h, {
          label: "Find workspaces by name",
          placeholder: "Part of a workspace's name",
          value: name,
          clear:
            name === undefined
              ? null
              : href(AdminRoute.Workspaces({ search: {} })),
          onSubmit: (text) => WorkspacesPageMessage.SubmittedSearch({ text }),
        }),
      ),
      TableFrame(h).children(
        AsyncResult.match(h.queries.page, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value: page }) =>
            page.items.length === 0
              ? name !== undefined
                ? State(h, {
                    title: "No workspace matches",
                    text: `No workspace's name has "${name}" in it.`,
                  })
                : before !== undefined
                  ? State(h, {
                      title: "Nothing older",
                      text: "This is the first workspace there was.",
                    })
                  : State(h, {
                      title: "No workspaces yet",
                      text: "A workspace is made when someone signs up and logs in for the first time.",
                    })
              : [
                  Table(h).children(
                    TableHeader(h).children(
                      h.tr.children(
                        TableHead(h).children("Workspace"),
                        TableHead(h, {
                          align: "end",
                          hideBelow: "md",
                        }).children("Members"),
                        TableHead(h, {
                          align: "end",
                          hideBelow: "sm",
                        }).children("Environments"),
                        TableHead(h, { align: "end" }).children(
                          `Received, ${words.label}`,
                        ),
                        TableHead(h, {
                          align: "end",
                          hideBelow: "sm",
                        }).children(`Failed, ${words.label}`),
                        TableHead(h, { align: "end" }).children("Created"),
                      ),
                    ),
                    TableBody(h).children(page.items.map(row)),
                  ),
                  AsyncResult.isFailure(h.queries.usage) &&
                    UsageUnread(h, failureOf(h.queries.usage)),
                  Pager(h, {
                    newest:
                      before === undefined
                        ? null
                        : href(AdminRoute.Workspaces({ search: { name } })),
                    older:
                      page.next === null
                        ? null
                        : href(
                            AdminRoute.Workspaces({
                              search: { name, before: page.next },
                            }),
                          ),
                  }),
                ],
        }),
      ),
    ];

    const ranked = () =>
      TableFrame(h).children(
        AsyncResult.match(h.queries.busiest, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value }) =>
            value.workspaces.length === 0
              ? State(h, {
                  title: `Nothing was received in ${words.over}`,
                  text: "A workspace is listed here once one of its environments receives a webhook.",
                })
              : [
                  WorkspaceUsageTable(h, {
                    rows: value.workspaces,
                    window: listWindow,
                  }),
                  CardFooter(h, { class: cn("rounded-none") }).children(
                    `Most received first, in ${words.over}: at most ${Format.count(busiestShown)}. A workspace that received nothing is not listed.`,
                  ),
                ],
        }),
      );

    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Workspaces",
        description: busiest
          ? `The workspaces that received the most in ${words.over}, from what their environments report.`
          : "Every workspace, across every tenant. Open one for its members, environments and usage.",
        actions: Segmented(h, { label: "Order" }).children(
          SegmentedLink(h, {
            href: href(AdminRoute.Workspaces({ search: {} })),
            current: !busiest,
          })
            .key("newest")
            .children("Newest"),
          SegmentedLink(h, {
            href: href(AdminRoute.Workspaces({ search: { order: "busiest" } })),
            current: busiest,
          })
            .key("busiest")
            .children("Busiest"),
        ),
      }),
      busiest ? ranked() : newest(),
    );
  },
});

export const WorkspacesPage = WorkspacesPageNoDeps.pipe(
  Component.provide([
    ListWorkspaces.layer,
    ListWorkspacesUsage.layer,
    RankWorkspaces.layer,
  ]),
);
