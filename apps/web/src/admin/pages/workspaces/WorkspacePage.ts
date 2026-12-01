/**
 * One workspace: what it did over a window, its environments, each of
 * which opens the screen an operator acts on, with a clear mark on one
 * that is suspended, and its members, each of which opens that person,
 * with the marks an account is judged by: when they were last active, no
 * more precisely than that is known, and whether an operator disabled
 * them.
 *
 * It reads twice, and neither waits for the other: the directory (the
 * workspace, its environments and members, as they are now) and the
 * ledger (its usage over the window in the address, a few minutes
 * behind). Its usage comes first, as the answer to "is this tenant
 * healthy", then the environments, each with its own share of it.
 *
 * An environment that was deleted is no longer in the directory, but the
 * ledger keeps what it counted, so one with usage in the window is listed
 * after the others, marked deleted. Its row opens its address all the
 * same: there the directory says it is gone, and the ledger still shows
 * what it used, which is what an operator asking about it needs.
 */
import type {
  OperatorWorkspaceEnvironmentUsage,
  OperatorWorkspaceUsageDetail,
} from "@durablehooks/api/AdminApi";
import type { EnvironmentEntry } from "@durablehooks/tenancy/domain/EnvironmentEntry";
import type { WorkspaceMemberEntry } from "@durablehooks/tenancy/domain/WorkspaceMemberEntry";
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { TextLink } from "#ui/link";
import { Dot } from "#ui/status";
import {
  Breadcrumb,
  BreadcrumbCurrent,
  BreadcrumbLink,
  BreadcrumbSeparator,
} from "#ui/breadcrumb";
import { buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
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
import { DisabledBadge, SuspendedBadge } from "../../components/Marks.ts";
import { failureOf, Problem } from "../../components/Problem.ts";
import {
  Unread,
  UsageChart,
  UsageFigures,
  UsageUnread,
} from "../../components/Usage.ts";
import { lastActive, lastActiveMeans } from "../../domain/People.ts";
import * as Usage from "../../domain/Usage.ts";
import { GetWorkspace } from "../../queries/GetWorkspace.ts";
import { GetWorkspaceUsage } from "../../queries/GetWorkspaceUsage.ts";
import { UsageTag } from "../../queries/tags.ts";
import { AdminRoute, environmentHref, href, personHref } from "../../routes.ts";
import { counted } from "./WorkspacesPage.ts";

const WorkspaceRoute = AdminRoute.subset(["Workspace"]);

export const WorkspacePageMessage = UiSchema.TaggedEnum({
  ClickedRetryUsage: {},
});

/** Reads the workspace's usage again, after nothing answered. */
export class ReadWorkspaceUsageAgain extends Command.Service<ReadWorkspaceUsageAgain>()(
  "usage/ReadWorkspaceUsageAgain",
  { invalidates: () => [UsageTag] },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

/**
 * The environments the ledger holds for a workspace that the directory no
 * longer does: deleted ones, in the order the ledger gives them.
 */
export const deletedEnvironments = (
  listed: ReadonlyArray<EnvironmentEntry>,
  usage: ReadonlyArray<OperatorWorkspaceEnvironmentUsage>,
): ReadonlyArray<OperatorWorkspaceEnvironmentUsage> => {
  const known = new Set<string>(listed.map((environment) => environment.id));
  return usage.filter((environment) => !known.has(environment.environmentId));
};

export const WorkspacePageNoDeps = Html.component({
  name: "WorkspacePage",
  props: Schema.Struct({ route: WorkspaceRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
  message: WorkspacePageMessage,
  queries: {
    workspace: {
      query: GetWorkspace,
      args: ({ props }) => ({ workspaceId: props.route.params.workspaceId }),
    },
    usage: {
      query: GetWorkspaceUsage,
      args: ({ props }) => ({
        workspaceId: props.route.params.workspaceId,
        window: props.route.search.window,
      }),
    },
  },
}).make({
  init: () => ({}),
  update: {
    ClickedRetryUsage: ($) => $.run(ReadWorkspaceUsageAgain.make()),
  },
  head: ({ queries }) => [
    Head.title(
      AsyncResult.isSuccess(queries.workspace)
        ? queries.workspace.value.workspace.name
        : "Workspace",
    ),
  ],
  view: (h) => {
    const { route, now } = h.props;
    const { window } = route.search;
    const words = Usage.wordsOf(window);
    const list = href(AdminRoute.Workspaces({ search: {} }));

    // The usage of the window asked for, once it is read for that window.
    const usage: OperatorWorkspaceUsageDetail | undefined =
      AsyncResult.isSuccess(h.queries.usage) && !h.queries.usage.waiting
        ? h.queries.usage.value
        : undefined;
    const usageOf = new Map<string, OperatorWorkspaceEnvironmentUsage>(
      (usage?.environments ?? []).map((each) => [each.environmentId, each]),
    );

    const crumbs = (current: string) =>
      Breadcrumb(h).children(
        BreadcrumbLink(h, { href: list }).children("Workspaces"),
        BreadcrumbSeparator(h),
        BreadcrumbCurrent(h).children(current),
      );

    /** The cells an environment's usage fills, in the order of the heads. */
    const usageCells = (
      found: OperatorWorkspaceEnvironmentUsage | undefined,
    ) => {
      if (usage === undefined) {
        return [
          TableCell(h, { align: "end" }).children(Unread(h)),
          TableCell(h, { align: "end", hideBelow: "sm" }).children(Unread(h)),
          TableCell(h, { align: "end", hideBelow: "md" }).children(Unread(h)),
          TableCell(h, { align: "end", hideBelow: "sm" }).children(Unread(h)),
        ];
      }
      const meters = found?.meters ?? {};
      const failed = Usage.failed(meters);
      const storage = found?.storage ?? null;
      const lastReportAt = found?.lastReportAt ?? null;
      return [
        TableCell(h, {
          align: "end",
          class: cn(Usage.received(meters) === 0 && "text-muted-foreground"),
        })
          .attr("data-slot", "received")
          .children(Format.count(Usage.received(meters))),
        TableCell(h, {
          align: "end",
          hideBelow: "sm",
          class: cn(
            failed > 0
              ? "font-medium text-destructive"
              : "text-muted-foreground",
          ),
        }).children(Format.count(failed)),
        TableCell(h, {
          align: "end",
          hideBelow: "md",
          class: cn("text-muted-foreground"),
        })
          .attr(
            "title",
            storage === null
              ? undefined
              : `${Usage.storageText(storage.bytes, Usage.storageLimitBytes)}, measured ${Format.moment(storage.readAt)}`,
          )
          .children(storage === null ? "—" : Format.storage(storage.bytes)),
        TableCell(h, {
          align: "end",
          hideBelow: "sm",
          class: cn("text-muted-foreground"),
        })
          .attr(
            "title",
            lastReportAt === null ? undefined : Format.moment(lastReportAt),
          )
          .children(
            lastReportAt === null ? "Never" : Format.ago(now, lastReportAt),
          ),
      ];
    };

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
                .class(cn("truncate text-xs text-muted-foreground md:hidden"))
                .children(Code(h).children(environment.slug)),
            ),
          ),
          TableCell(h, {
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(Code(h).children(environment.slug)),
          ...usageCells(usageOf.get(environment.id)),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          })
            .attr("title", Format.moment(environment.createdAt))
            .children(Format.day(environment.createdAt)),
        );

    const deletedRow = (environment: OperatorWorkspaceEnvironmentUsage) =>
      TableRow(h, { link: true })
        .key(environment.environmentId)
        .attr("data-deleted", "")
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              h.div.class(cn("flex min-w-0 items-center gap-1.5")).children(
                RowLink(h, {
                  href: environmentHref(environment.environmentId),
                  class: cn("truncate text-muted-foreground"),
                })
                  .attr("title", environment.environmentId)
                  .children(
                    Code(h).children(Format.shortId(environment.environmentId)),
                  ),
                Badge(h).attr("data-slot", "deleted").children("Deleted"),
              ),
              h.div
                .class(cn("truncate text-xs text-muted-foreground md:hidden"))
                .children(
                  environment.finalReportAt === null
                    ? "No longer in the directory"
                    : `Deleted ${Format.day(environment.finalReportAt)}`,
                ),
            ),
          ),
          TableCell(h, {
            hideBelow: "md",
            class: cn("text-faint-foreground"),
          }).children("—"),
          ...usageCells(environment),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          })
            .attr(
              "title",
              environment.finalReportAt === null
                ? undefined
                : Format.moment(environment.finalReportAt),
            )
            .children(
              environment.finalReportAt === null
                ? "Deleted"
                : `Deleted ${Format.day(environment.finalReportAt)}`,
            ),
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

    const usageSection = () =>
      Section(h)
        .attr("data-slot", "usage")
        .children(
          SectionHeader(h, {
            title: "Usage",
            description: `What its environments reported over ${words.over}, a few minutes behind.`,
            actions: Segmented(h, { label: "Window" }).children(
              Usage.windows.map((each) =>
                SegmentedLink(h, {
                  href: href(
                    AdminRoute.Workspace({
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
          }),
          AsyncResult.match(h.queries.usage, {
            onInitial: () => TableFrame(h).children(Loading(h)),
            onFailure: (failed) =>
              TableFrame(h).children(
                Problem(
                  h,
                  failureOf(failed),
                  WorkspacePageMessage.ClickedRetryUsage(),
                ),
              ),
            onSuccess: ({ value }) => [
              UsageFigures(h, {
                totals: value.totals,
                previous: value.previousTotals,
                words,
              }),
              UsageChart(h, {
                series: value.series,
                grain: value.grain,
                words,
                class: cn("mb-0"),
              }),
            ],
          }),
        );

    return Page(h, { width: "full" }).children(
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
          const suspendedOnes = detail.environments.filter(
            (environment) => environment.suspendedAt !== null,
          );
          const suspended = suspendedOnes.length;
          const deleted =
            usage === undefined
              ? []
              : deletedEnvironments(detail.environments, usage.environments);
          return [
            crumbs(workspace.name),
            PageHeader(h, {
              title: workspace.name,
              description: `Created ${Format.day(workspace.createdAt)} (${Format.ago(now, workspace.createdAt)}) · ${counted(workspace.memberCount, "member", "members")} · ${counted(workspace.environmentCount, "environment", "environments")}`,
            }),
            // What an operator did to it comes before its figures: a
            // suspended environment takes nothing until it is resumed.
            suspended > 0 &&
              Banner(h, { variant: "destructive", class: cn("items-start") })
                .attrs({ role: "status", "data-slot": "suspended-banner" })
                .children(
                  Dot(h, { tone: "destructive", class: cn("mt-1.5") }),
                  h.div.class(cn("min-w-0 flex-1")).children(
                    h.strong
                      .class(cn("font-semibold"))
                      .children(
                        `${counted(suspended, "environment is", "environments are")} suspended`,
                      ),
                    h.p.class(cn("mt-0.5 text-muted-foreground")).children(
                      "Webhooks to it are refused and nothing is sent until it is resumed: ",
                      ...suspendedOnes.flatMap((environment, index) => [
                        index > 0 ? ", " : "",
                        TextLink(h, {
                          href: environmentHref(environment.id),
                        })
                          .key(environment.id)
                          .children(environment.name),
                      ]),
                      ".",
                    ),
                  ),
                ),
            usageSection(),
            Section(h).children(
              SectionHeader(h, {
                title: "Environments",
                description:
                  "Open one to see its activity, or to suspend, resume or delete it.",
              }),
              TableFrame(h).children(
                detail.environments.length === 0 && deleted.length === 0
                  ? State(h, {
                      title: "No environments",
                      text: "This workspace has none yet.",
                    })
                  : [
                      Table(h).children(
                        TableHeader(h).children(
                          h.tr.children(
                            TableHead(h).children("Environment"),
                            TableHead(h, { hideBelow: "md" }).children("Slug"),
                            TableHead(h, { align: "end" }).children(
                              `Received, ${words.label}`,
                            ),
                            TableHead(h, {
                              align: "end",
                              hideBelow: "sm",
                            }).children(`Failed, ${words.label}`),
                            TableHead(h, {
                              align: "end",
                              hideBelow: "md",
                            }).children("Storage"),
                            TableHead(h, {
                              align: "end",
                              hideBelow: "sm",
                            }).children("Last report"),
                            TableHead(h, {
                              align: "end",
                              hideBelow: "md",
                            }).children("Created"),
                          ),
                        ),
                        TableBody(h).children(
                          detail.environments.map(environmentRow),
                          deleted.map(deletedRow),
                        ),
                      ),
                      AsyncResult.isFailure(h.queries.usage) &&
                        UsageUnread(h, failureOf(h.queries.usage)),
                    ],
              ),
              deleted.length > 0 &&
                h.p
                  .class(cn("mt-2 text-xs text-muted-foreground"))
                  .children(
                    `${counted(deleted.length, "deleted environment still has", "deleted environments still have")} usage in ${words.over}. The ledger keeps what each counted after it is gone; open one to see it.`,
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
  Component.provide([
    GetWorkspace.layer,
    GetWorkspaceUsage.layer,
    ReadWorkspaceUsageAgain.layer,
  ]),
);
