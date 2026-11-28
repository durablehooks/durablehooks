/**
 * The Workspaces screen: every workspace, across every tenant, newest
 * first, narrowed by a fragment of its name. Each row says how big the
 * workspace is and opens it, which is the way to an environment.
 */
import type { WorkspaceSummary } from "@durablehooks/tenancy/domain/WorkspaceSummary";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Pager } from "#ui/listing";
import { Page, PageHeader } from "#ui/page";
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
import { Search } from "../../components/Search.ts";
import { ListWorkspaces } from "../../queries/ListWorkspaces.ts";
import { AdminRoute, href, workspaceHref } from "../../routes.ts";

const WorkspacesRoute = AdminRoute.subset(["Workspaces"]);

export const WorkspacesPageMessage = UiSchema.TaggedEnum({
  SubmittedSearch: { text: Schema.String },
});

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
      args: ({ props }) => ({
        name: props.route.search.name,
        before: props.route.search.before,
      }),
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
          { name: name === "" ? undefined : name, before: undefined },
          { history: "push" },
        ).pipe(Command.asNoop),
      );
    },
  },
  head: () => [Head.title("Workspaces")],
  view: (h) => {
    const { route, now } = h.props;
    const { name, before } = route.search;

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
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(Format.count(workspace.memberCount)),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(Format.count(workspace.environmentCount)),
          TableCell(h, { align: "end", class: cn("text-muted-foreground") })
            .attr("title", Format.moment(workspace.createdAt))
            .children(Format.ago(now, workspace.createdAt)),
        );

    return Page(h).children(
      PageHeader(h, {
        title: "Workspaces",
        description:
          "Every workspace, across every tenant. Open one for its members and environments.",
      }),
      Search(h, {
        label: "Find workspaces by name",
        placeholder: "Part of a workspace's name",
        value: name,
        clear:
          name === undefined
            ? null
            : href(AdminRoute.Workspaces({ search: {} })),
        onSubmit: (text) => WorkspacesPageMessage.SubmittedSearch({ text }),
      }),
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
                          hideBelow: "sm",
                        }).children("Members"),
                        TableHead(h, {
                          align: "end",
                          hideBelow: "sm",
                        }).children("Environments"),
                        TableHead(h, { align: "end" }).children("Created"),
                      ),
                    ),
                    TableBody(h).children(page.items.map(row)),
                  ),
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
    );
  },
});

export const WorkspacesPage = WorkspacesPageNoDeps.pipe(
  Component.provide(ListWorkspaces.layer),
);
