/**
 * One workspace: its environments, each of which opens the screen an
 * operator acts on, with a clear mark on one that is suspended, and its
 * members, each of which opens that person, with the marks an account is
 * judged by: when they were last active, no more precisely than that is
 * known, and whether an operator disabled them.
 *
 * Environments come first: they are what an operator comes here for.
 */
import type { EnvironmentEntry } from "@durablehooks/tenancy/domain/EnvironmentEntry";
import type { WorkspaceMemberEntry } from "@durablehooks/tenancy/domain/WorkspaceMemberEntry";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import {
  Breadcrumb,
  BreadcrumbCurrent,
  BreadcrumbLink,
  BreadcrumbSeparator,
} from "#ui/breadcrumb";
import { buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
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
import { DisabledBadge, SuspendedBadge } from "../../components/Marks.ts";
import { failureOf, Problem } from "../../components/Problem.ts";
import { lastActive, lastActiveMeans } from "../../domain/People.ts";
import { GetWorkspace } from "../../queries/GetWorkspace.ts";
import { AdminRoute, environmentHref, href, personHref } from "../../routes.ts";
import { counted } from "./WorkspacesPage.ts";

const WorkspaceRoute = AdminRoute.subset(["Workspace"]);

export const WorkspacePageNoDeps = Html.component({
  name: "WorkspacePage",
  props: Schema.Struct({ route: WorkspaceRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    workspace: {
      query: GetWorkspace,
      args: ({ props }) => ({ workspaceId: props.route.params.workspaceId }),
    },
  },
}).make({
  init: () => ({}),
  update: {},
  head: ({ queries }) => [
    Head.title(
      AsyncResult.isSuccess(queries.workspace)
        ? queries.workspace.value.workspace.name
        : "Workspace",
    ),
  ],
  view: (h) => {
    const { now } = h.props;
    const list = href(AdminRoute.Workspaces({ search: {} }));

    const crumbs = (current: string) =>
      Breadcrumb(h).children(
        BreadcrumbLink(h, { href: list }).children("Workspaces"),
        BreadcrumbSeparator(h),
        BreadcrumbCurrent(h).children(current),
      );

    const environmentRow = (environment: EnvironmentEntry) =>
      TableRow(h, { link: true })
        .key(environment.id)
        .attr(
          "data-suspended",
          environment.suspendedAt === null ? undefined : "",
        )
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              h.div.class(cn("flex min-w-0 items-center gap-1.5")).children(
                RowLink(h, {
                  href: environmentHref(environment.id),
                  class: cn("truncate font-medium"),
                }).children(environment.name),
                environment.suspendedAt !== null && SuspendedBadge(h),
              ),
              h.div
                .class(cn("truncate text-xs text-muted-foreground sm:hidden"))
                .children(Code(h).children(environment.slug)),
            ),
          ),
          TableCell(h, {
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(Code(h).children(environment.slug)),
          TableCell(h, {
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(Code(h).children(environment.id)),
          TableCell(h, { align: "end", class: cn("text-muted-foreground") })
            .attr("title", Format.moment(environment.createdAt))
            .children(Format.day(environment.createdAt)),
        );

    const memberRow = (member: WorkspaceMemberEntry) =>
      TableRow(h, { link: true })
        .key(member.userId)
        .attr("data-disabled", member.disabledAt === null ? undefined : "")
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              h.div.class(cn("flex min-w-0 items-center gap-1.5")).children(
                RowLink(h, {
                  href: personHref(member.userId),
                  class: cn("truncate font-medium"),
                })
                  .attr("title", member.email)
                  .children(member.email),
                member.disabledAt !== null && DisabledBadge(h),
              ),
              // A phone has no room for the column of last active.
              h.div
                .class(cn("truncate text-xs text-muted-foreground sm:hidden"))
                .children(lastActive(now, member.lastActiveAt)),
            ),
          ),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          })
            .attr(
              "title",
              member.lastActiveAt === null
                ? undefined
                : Format.moment(member.lastActiveAt),
            )
            .children(lastActive(now, member.lastActiveAt)),
          TableCell(h, {
            align: "end",
            class: cn("text-muted-foreground capitalize"),
          }).children(member.role),
        );

    return Page(h).children(
      AsyncResult.match(h.queries.workspace, {
        onInitial: () => [crumbs("Workspace"), Loading(h)],
        onFailure: (failed) => {
          const failure = failureOf(failed);
          return [
            crumbs("Workspace"),
            TableFrame(h).children(
              failure?.reason === "not-found"
                ? State(h, {
                    alert: true,
                    title: "No such workspace",
                    text: "It does not exist, or it was deleted.",
                    action: h.a
                      .class(buttonVariants({ variant: "outline", size: "sm" }))
                      .attr("href", list)
                      .children("Open Workspaces"),
                  })
                : Problem(h, failure),
            ),
          ];
        },
        onSuccess: ({ value: detail }) => {
          const { workspace } = detail;
          const suspended = detail.environments.filter(
            (environment) => environment.suspendedAt !== null,
          ).length;
          return [
            crumbs(workspace.name),
            PageHeader(h, {
              title: workspace.name,
              description: `Created ${Format.day(workspace.createdAt)} (${Format.ago(now, workspace.createdAt)}) · ${counted(workspace.memberCount, "member", "members")} · ${counted(workspace.environmentCount, "environment", "environments")}`,
            }),
            Section(h).children(
              SectionHeader(h, {
                title: "Environments",
                description:
                  suspended === 0
                    ? "Each has its own webhook data, keys and ingest address. Open one to see its activity, or to suspend or delete it."
                    : `${counted(suspended, "environment is", "environments are")} suspended. Open one to see its activity, or to resume it.`,
              }),
              TableFrame(h).children(
                detail.environments.length === 0
                  ? State(h, {
                      title: "No environments",
                      text: "This workspace has none yet.",
                    })
                  : Table(h).children(
                      TableHeader(h).children(
                        h.tr.children(
                          TableHead(h).children("Environment"),
                          TableHead(h, { hideBelow: "sm" }).children("Slug"),
                          TableHead(h, { hideBelow: "md" }).children(
                            "Identifier",
                          ),
                          TableHead(h, { align: "end" }).children("Created"),
                        ),
                      ),
                      TableBody(h).children(
                        detail.environments.map(environmentRow),
                      ),
                    ),
              ),
            ),
            Section(h).children(
              SectionHeader(h, {
                title: "Members",
                description: "In the order they joined.",
              }),
              TableFrame(h).children(
                detail.members.length === 0
                  ? State(h, {
                      title: "No members",
                      text: "Nobody is in this workspace.",
                    })
                  : Table(h).children(
                      TableHeader(h).children(
                        h.tr.children(
                          TableHead(h).children("Address"),
                          TableHead(h, { align: "end", hideBelow: "sm" })
                            .attr("title", lastActiveMeans)
                            .children("Last active"),
                          TableHead(h, { align: "end" }).children("Role"),
                        ),
                      ),
                      TableBody(h).children(detail.members.map(memberRow)),
                    ),
              ),
            ),
          ];
        },
      }),
    );
  },
});

export const WorkspacePage = WorkspacePageNoDeps.pipe(
  Component.provide(GetWorkspace.layer),
);
