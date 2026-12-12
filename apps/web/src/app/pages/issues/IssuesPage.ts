/**
 * The Issues screen: each destination's failures of one kind, grouped for
 * as long as they last, the newest opened first, narrowed to a state (open
 * and acknowledged when the address does not say).
 *
 * A row opens its issue in a panel beside the list, as a row of Requests
 * opens a request (`RequestsPage.ts`): the issue is in the address
 * (`issue`), the list's own reads leave it out, and J, K and Esc move and
 * close only while focus is in the list or the panel (`keys`).
 *
 * The head links to the alert settings ("Set up alerts" while nobody is
 * told, `components/AlertsLine.ts`). The panel is the issue's title, its
 * state as a badge (when a live one resolves is its tooltip), the actions,
 * a row each for what it counted, its last failure (a link to the
 * request that failed, with when), and who acknowledged or what resolved
 * it, and a link to its deliveries. A person acknowledges an open issue (it stays grouped, and is
 * still resolved on its own) or resolves a live one by hand, for good. Each
 * is a Command that invalidates nothing while the page is Live
 * (`unlessPushed`): the issue's change is pushed, and read in turn.
 */
import type { Issue } from "@durablehooks/delivery/domain/Issue";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import * as Selection from "#lib/selection";
import { Badge, type BadgeVariant } from "#ui/badge";
import { Button, buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { Detail, Details } from "#ui/details";
import { Filter } from "#ui/filter";
import { FilterActions, FilterBar } from "#ui/filter-bar";
import * as Icons from "#ui/icons";
import { Hint } from "#ui/label";
import { TextLink } from "#ui/link";
import { Pager } from "#ui/listing";
import { Page, PageHeader } from "#ui/page";
import {
  Split,
  SplitKeys,
  SplitList,
  SplitPanel,
  SplitPanelBar,
  SplitPanelBody,
} from "#ui/split";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
import { InfoTip } from "#ui/tooltip";
import {
  opensHere,
  RowLink,
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { CopyButton } from "../../components/CopyButton.ts";
import { failureOf, Problem } from "../../components/Parts.ts";
import * as Issues from "../../domain/Issues.ts";
import { byWhom, type Names, namesMember } from "../../domain/Timeline.ts";
import * as WatchRules from "../../domain/WatchRules.ts";
import { GetIssue } from "../../queries/GetIssue.ts";
import { GetAlerts } from "../../queries/GetAlerts.ts";
import { AlertsLine } from "../../components/AlertsLine.ts";
import { ListIssues } from "../../queries/ListIssues.ts";
import { ListMembers } from "../../queries/ListMembers.ts";
import { IssuesTag, unlessPushed } from "../../queries/tags.ts";
import { AppRoute, href } from "../../routes.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

const IssuesRoute = AppRoute.subset(["Issues"]);
type IssuesRoute = typeof IssuesRoute.Type;

/** A state as the panel's badge: open needs a person, acknowledged is seen. */
const stateBadge: Readonly<Record<Issue["state"], BadgeVariant>> = {
  open: "destructive",
  acknowledged: "warning",
  resolved: "success",
};

export const IssuesPageMessage = UiSchema.TaggedEnum({
  /** A row was clicked: its issue opens beside the list. */
  ClickedRow: { issueId: IssueId },
  /** Esc, or the panel's close. */
  ClosedIssue: {},
  /** J and K. */
  PressedNext: {},
  PressedPrevious: {},
  /** Focus came into the list or the panel, from elsewhere. */
  EnteredList: {},
  /** Focus left the list and the panel. */
  LeftList: {},
  SelectedState: { state: Schema.String },
  ClickedAcknowledge: { issueId: IssueId },
  ClickedResolve: { issueId: IssueId },
  /** Acknowledging or resolving was answered. */
  ChangedIssue: { issueId: IssueId },
  /** Acknowledging or resolving failed, and why. */
  FailedChange: { issueId: IssueId, message: Schema.String },
});

const isShown = Schema.is(Issues.IssuesShown);

/**
 * What the list reads for the address: what narrows it, not the issue
 * open beside it, so opening one is not a new list.
 */
export const listArgs = (route: IssuesRoute) => ({
  environmentId: route.params.environmentId,
  state: Issues.filterOf(route.search.state),
  before: route.search.before,
});

/** The change a person makes to an issue, and who is told it was made. */
const change = {
  environmentId: EnvironmentId,
  issueId: IssueId,
  /** Whether the page is Live: then the change is pushed, and read there. */
  pushed: Schema.Boolean,
};

const answered = (issueId: IssueId) =>
  Effect.match({
    onSuccess: () => IssuesPageMessage.ChangedIssue({ issueId }),
    onFailure: (error: unknown) =>
      IssuesPageMessage.FailedChange({
        issueId,
        message: Failure.from(error).message,
      }),
  });

/**
 * Acknowledges an open issue. Answered as it is when it was acknowledged
 * or resolved meanwhile, which is not a failure.
 */
export class AcknowledgeIssue extends Command.Service<AcknowledgeIssue>()(
  "issues/AcknowledgeIssue",
  {
    args: change,
    success: IssuesPageMessage,
    invalidates: ({ pushed }) => unlessPushed(pushed, [IssuesTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, issueId }) =>
        api.issues
          .acknowledge({ params: { environmentId, issueId } })
          .pipe(answered(issueId));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** Resolves a live issue by hand, for good. */
export class ResolveIssue extends Command.Service<ResolveIssue>()(
  "issues/ResolveIssue",
  {
    args: change,
    success: IssuesPageMessage,
    invalidates: ({ pushed }) => unlessPushed(pushed, [IssuesTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, issueId }) =>
        api.issues
          .resolve({ params: { environmentId, issueId } })
          .pipe(answered(issueId));
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** Each row's link, by its issue, for J and K to move focus to. */
const RowRef = Html.ref("IssueRow", "a");

/** The list itself, where focus goes when the panel closes off the page. */
const ListRef = Html.ref("IssuesList", "table");

type Listed = AsyncResult.AsyncResult<
  { readonly items: ReadonlyArray<Issue> },
  unknown
>;

/** The rows of the page read, as `#lib/selection` moves through them. */
const rowsOf = (page: Listed) =>
  AsyncResult.isSuccess(page)
    ? page.value.items.map((issue) => ({ key: issue.id, opens: issue.id }))
    : [];

/** Moving to a row: its link takes focus, and an open panel follows it. */
const moveTo = (route: IssuesRoute, row: { readonly key: IssueId }) => [
  HtmlCommand.Focus.make({ ref: RowRef.at(row.key) }).pipe(Command.asNoop),
  ...(route.search.issue === undefined
    ? []
    : [
        Router.patchSearch(AppRoute, route, { issue: row.key }).pipe(
          Command.asNoop,
        ),
      ]),
];

const step = (
  $: {
    readonly props: { readonly route: IssuesRoute };
    readonly queries: { readonly page: Listed };
    readonly model: { readonly cursor: IssueId | null };
  },
  by: 1 | -1,
) =>
  Selection.step(
    rowsOf($.queries.page),
    $.props.route.search.issue,
    $.model.cursor,
    by,
  );

export const IssuesPageNoDeps = Html.component({
  name: "IssuesPage",
  props: Schema.Struct({
    route: IssuesRoute,
    now: Schema.DateTimeUtc,
    /** How fresh the environment's screens are kept (`EnvironmentPage`). */
    freshness: WatchRules.Freshness,
    /** The workspace, whose members are named as who acted on an issue. */
    workspaceId: Schema.NullOr(WorkspaceId),
  }),
  model: Schema.Struct({
    /** The row last moved to or opened, which J and K go on from. */
    cursor: Schema.NullOr(IssueId),
    /** Whether focus is in the list or the panel, where J, K and Esc work. */
    keys: Schema.Boolean,
    /** Why the last change to an issue failed, until another is asked. */
    problem: Schema.NullOr(
      Schema.Struct({ issueId: IssueId, message: Schema.String }),
    ),
  }),
  message: IssuesPageMessage,
  queries: {
    page: { query: ListIssues, args: ({ props }) => listArgs(props.route) },
    // Who is told of an issue, said in a line under the title.
    alerts: {
      query: GetAlerts,
      args: ({ props }) => ({
        environmentId: props.route.params.environmentId,
      }),
    },
    issue: {
      query: GetIssue,
      dropPrevious: true,
      args: ({ props }) =>
        props.route.search.issue === undefined
          ? undefined
          : {
              environmentId: props.route.params.environmentId,
              issueId: props.route.search.issue,
            },
    },
    // Only to name who acknowledged or resolved the open issue, when a
    // member did.
    members: {
      query: ListMembers,
      args: ({ props, queries }) => {
        const issue = AsyncResult.isSuccess(queries.issue)
          ? queries.issue.value
          : undefined;
        const labels = [
          issue?.acknowledged?.by ?? null,
          issue?.resolved?._tag === "ByHand" ? issue.resolved.by : null,
        ];
        return props.workspaceId === null || !labels.some(namesMember)
          ? undefined
          : { workspaceId: props.workspaceId };
      },
    },
  },
}).make({
  init: () => ({ cursor: null, keys: false, problem: null }),
  update: {
    // Opening an issue, and closing it, is a step of history; moving the
    // panel to another row is not, so Back closes it.
    ClickedRow: ($, { issueId }) =>
      $.evolve({ cursor: issueId, keys: true }).run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { issue: issueId },
          {
            history:
              $.props.route.search.issue === undefined ? "push" : "replace",
          },
        ).pipe(Command.asNoop),
      ),
    EnteredList: ($) => ($.model.keys ? $.model : $.evolve({ keys: true })),
    LeftList: ($) => ($.model.keys ? $.evolve({ keys: false }) : $.model),
    ClosedIssue: ($) => {
      const open = $.props.route.search.issue;
      if (open === undefined) {
        return $.model;
      }
      const row = Selection.selected(
        rowsOf($.queries.page),
        open,
        $.model.cursor,
      );
      return $.evolve({ cursor: row?.key ?? $.model.cursor }).run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { issue: undefined },
          { history: "push" },
        ).pipe(Command.asNoop),
        HtmlCommand.Focus.make({
          ref: row === undefined ? ListRef : RowRef.at(row.key),
        }).pipe(Command.asNoop),
      );
    },
    PressedNext: ($) => {
      const next = step($, 1);
      return next === undefined
        ? $.model
        : $.evolve({ cursor: next.key }).run(...moveTo($.props.route, next));
    },
    PressedPrevious: ($) => {
      const next = step($, -1);
      return next === undefined
        ? $.model
        : $.evolve({ cursor: next.key }).run(...moveTo($.props.route, next));
    },
    SelectedState: ($, { state }) =>
      $.run(
        Router.patchSearch(
          AppRoute,
          $.props.route,
          { state: isShown(state) ? state : undefined, before: undefined },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    ClickedAcknowledge: ($, { issueId }) =>
      $.evolve({ problem: null }).run(
        AcknowledgeIssue.make({
          environmentId: $.props.route.params.environmentId,
          issueId,
          pushed: WatchRules.pushes($.props.freshness),
        }),
      ),
    ClickedResolve: ($, { issueId }) =>
      $.evolve({ problem: null }).run(
        ResolveIssue.make({
          environmentId: $.props.route.params.environmentId,
          issueId,
          pushed: WatchRules.pushes($.props.freshness),
        }),
      ),
    ChangedIssue: ($) => $.model,
    FailedChange: ($, { issueId, message }) =>
      $.evolve({ problem: { issueId, message } }),
  },
  head: () => [Head.title("Issues")],
  // Only while focus is in the list or the panel, as on Requests.
  subscriptions: ({ props, model }) => [
    model.keys &&
      HtmlSubscription.shortcuts([
        { key: "j", message: IssuesPageMessage.PressedNext() },
        { key: "k", message: IssuesPageMessage.PressedPrevious() },
        ...(props.route.search.issue === undefined
          ? []
          : [{ key: "Escape", message: IssuesPageMessage.ClosedIssue() }]),
      ]),
  ],
  view: (h, model) => {
    const { route, now } = h.props;
    const { environmentId } = route.params;
    const { search } = route;
    const open = search.issue;
    const wide = open === undefined;
    const selected =
      open === undefined
        ? undefined
        : Selection.selected(rowsOf(h.queries.page), open, model.cursor)?.key;
    const names: Names = new Map(
      AsyncResult.isSuccess(h.queries.members)
        ? h.queries.members.value.map((member) => [member.userId, member.name])
        : [],
    );

    /** An issue's state, as a dot and a word. */
    const state = (issue: Issue) =>
      Status(h).children(
        Dot(h, { tone: Issues.stateTone(issue.state) }),
        Issues.stateLabel(issue.state),
      );

    const row = (issue: Issue) =>
      TableRow(h, { link: true, selected: issue.id === selected })
        .key(issue.id)
        .children(
          TableCell(h).children(
            RowLink(h, {
              href: href(
                AppRoute.Issues({
                  params: route.params,
                  search: { ...search, issue: issue.id },
                }),
              ),
              current: issue.id === selected,
            })
              .ref(RowRef.at(issue.id))
              .on(
                "click",
                (click) =>
                  opensHere(click)
                    ? IssuesPageMessage.ClickedRow({ issueId: issue.id })
                    : undefined,
                { preventDefault: true },
              )
              .attr(
                "aria-label",
                `${Issues.stateLabel(issue.state).toLowerCase()} issue: ${issue.destination}, ${Issues.kindLabel(issue.kind)}`,
              )
              .children(state(issue)),
          ),
          TableCell(h, { class: cn("font-medium") }).children(
            issue.destination,
          ),
          TableCell(h).children(Issues.kindLabel(issue.kind)),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground", !wide && "hidden"),
          }).children(Format.count(issue.attemptsFailed)),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground", !wide && "hidden"),
          }).children(Format.count(issue.deliveriesAffected)),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground", !wide && "hidden"),
          })
            .attr("title", Format.moment(issue.firstSeenAt))
            .children(Format.ago(now, issue.firstSeenAt)),
          TableCell(h, { align: "end", class: cn("text-muted-foreground") })
            .attr("title", Format.moment(issue.lastSeenAt))
            .children(Format.ago(now, issue.lastSeenAt)),
        );

    const empty = () =>
      search.before !== undefined || search.state !== "live"
        ? State(h, {
            title: "No issues match",
            text: "Try another state above.",
          })
        : State(h, { title: "No open issues" });

    const list = Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Issues",
        // Whether anyone is told of one, and the way to change it.
        actions: AlertsLine(h, {
          environmentId: route.params.environmentId,
          view: AsyncResult.isSuccess(h.queries.alerts)
            ? h.queries.alerts.value
            : undefined,
        }),
      }),
      FilterBar(h).children(
        Filter(h, {
          key: "state",
          props: {
            label: "State",
            value: search.state,
            defaultValue: "live",
            choices: Issues.shownLabels.map(([value, label]) => ({
              value,
              label,
            })),
          },
          onEmit: {
            Picked: ({ value }) =>
              IssuesPageMessage.SelectedState({ state: value }),
          },
        }),
        FilterActions(h).children(SplitKeys(h, { key: "keys" })),
      ),
      TableFrame(h, { busy: h.queries.page.waiting }).children(
        AsyncResult.match(h.queries.page, {
          onInitial: () => Loading(h, { shape: "table" }),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value: page }) =>
            page.items.length === 0
              ? empty()
              : [
                  Table(h)
                    .ref(ListRef)
                    .attr("tabindex", "-1")
                    .children(
                      TableHeader(h).children(
                        h.tr.children(
                          TableHead(h).children("State"),
                          TableHead(h).children("Destination"),
                          TableHead(h).children("Issue"),
                          TableHead(h, {
                            align: "end",
                            hideBelow: "md",
                            class: cn(!wide && "hidden"),
                          }).children("Attempts"),
                          TableHead(h, {
                            align: "end",
                            hideBelow: "md",
                            class: cn(!wide && "hidden"),
                          }).children("Deliveries"),
                          TableHead(h, {
                            align: "end",
                            hideBelow: "sm",
                            class: cn(!wide && "hidden"),
                          }).children("First seen"),
                          TableHead(h, { align: "end" }).children("Last seen"),
                        ),
                      ),
                      TableBody(h).children(page.items.map(row)),
                    ),
                  Pager(h, {
                    newest:
                      search.before === undefined
                        ? null
                        : href(
                            AppRoute.Issues({
                              params: route.params,
                              search: { ...search, before: undefined },
                            }),
                          ),
                    older:
                      page.next === null
                        ? null
                        : href(
                            AppRoute.Issues({
                              params: route.params,
                              search: { ...search, before: page.next },
                            }),
                          ),
                  }),
                ],
        }),
      ),
    );

    /**
     * Who acknowledged it and when, and what resolved it, as rows of its
     * details: the state itself is the badge.
     */
    const standing = (issue: Issue) => {
      const resolved = issue.resolved;
      const acknowledged = issue.acknowledged;
      return [
        acknowledged !== null &&
          Detail(h, {
            label: "Acknowledged",
            value: `${Format.ago(now, acknowledged.at)}${byWhom(acknowledged.by, names)}`,
            title: Format.moment(acknowledged.at),
          }).key("acknowledged"),
        resolved !== null &&
          Detail(h, {
            label: "Resolved",
            value:
              resolved._tag === "Delivered"
                ? `${Format.ago(now, resolved.at)} · a delivery succeeded`
                : `${Format.ago(now, resolved.at)} · by hand${byWhom(resolved.by, names)}`,
            title: Format.moment(resolved.at),
          }).key("resolved"),
      ];
    };

    const link = (label: string, to: string, slot: string) =>
      h.a
        .class(buttonVariants({ variant: "outline", size: "sm" }))
        .attrs({ href: to, "data-slot": slot })
        .children(label);

    const details = (issue: Issue) => {
      const acknowledging = h.isRunning(AcknowledgeIssue);
      const resolving = h.isRunning(ResolveIssue);
      const problem =
        model.problem !== null && model.problem.issueId === issue.id
          ? model.problem.message
          : null;
      return [
        h.h2
          .class(cn("text-lg font-semibold tracking-tight"))
          .children(`${issue.destination}: ${Issues.kindLabel(issue.kind)}`),
        // Its state as a badge; a live one says on asking what ends it.
        h.div.class(cn("mt-1.5 flex items-center gap-1")).children(
          Badge(h, { variant: stateBadge[issue.state] })
            .attr("data-slot", "issue-state")
            .children(Issues.stateLabel(issue.state)),
          issue.isLive &&
            InfoTip(h, {
              key: "resolves",
              props: {
                text: "Resolves on the next successful delivery",
                label: "When it resolves",
              },
            }),
        ),
        issue.isLive &&
          h.div.class(cn("mt-4 flex flex-wrap items-center gap-2")).children(
            issue.state === "open" &&
              Button(h, {
                variant: "outline",
                size: "sm",
                loading: acknowledging,
                onPress: IssuesPageMessage.ClickedAcknowledge({
                  issueId: issue.id,
                }),
              }).children(acknowledging ? "Acknowledging…" : "Acknowledge"),
            Button(h, {
              size: "sm",
              loading: resolving,
              onPress: IssuesPageMessage.ClickedResolve({
                issueId: issue.id,
              }),
            }).children(resolving ? "Resolving…" : "Resolve"),
          ),
        problem !== null &&
          Hint(h, { tone: "destructive", class: cn("mt-2") })
            .attr("role", "alert")
            .children(problem),
        Details(h, { class: cn("mt-5") }).children(
          // What it last answered, and when: a link to the request whose
          // attempt it was, in Requests' panel.
          Detail(h, {
            label: "Last response",
            value: TextLink(h, {
              href: href(
                AppRoute.Requests({
                  params: { environmentId },
                  search: { request: issue.last.requestId },
                }),
              ),
            })
              .attrs({
                "data-slot": "issue-request",
                title: Format.moment(issue.lastSeenAt),
              })
              .children(
                `${Issues.failureText(issue.last.failure)} · ${Format.ago(now, issue.lastSeenAt)}`,
              ),
          }),
          Detail(h, {
            label: "Failed attempts",
            value: Format.count(issue.attemptsFailed),
          }),
          Detail(h, {
            label: "Deliveries affected",
            value: Format.count(issue.deliveriesAffected),
          }),
          Detail(h, {
            label: "First seen",
            value: Format.ago(now, issue.firstSeenAt),
            title: Format.moment(issue.firstSeenAt),
          }),
          ...standing(issue),
        ),
        h.div.class(cn("mt-4 flex flex-wrap items-center gap-2")).children(
          link(
            "View deliveries",
            href(
              AppRoute.Deliveries({
                params: { environmentId },
                search: { destination: issue.destination },
              }),
            ),
            "issue-deliveries",
          ),
        ),
      ];
    };

    const panel = (issueId: IssueId) =>
      SplitPanel(h, { label: "The issue" }).children(
        SplitPanelBar(h).children(
          Code(h, { class: cn("min-w-0 truncate text-muted-foreground") })
            .attr("title", issueId)
            .children(issueId),
          CopyButton(h, {
            key: "id",
            props: { text: issueId, label: "Copy the identifier" },
          }),
          h.span.class(cn("flex-1")),
          Button(h, {
            variant: "ghost",
            size: "icon-sm",
            onPress: IssuesPageMessage.ClosedIssue(),
          })
            .attrs({ "aria-label": "Close", title: "Close (Esc)" })
            .children(Icons.X(h, 16)),
        ),
        SplitPanelBody(h).children(
          AsyncResult.match(h.queries.issue, {
            onInitial: () => Loading(h, { shape: "detail" }),
            onFailure: (failed) => Problem(h, failureOf(failed)),
            onSuccess: ({ value }) => details(value),
          }),
        ),
      );

    // The keys work while focus is anywhere in the list or the panel.
    return Split(h, { open: open !== undefined })
      .on("focusin", ({ within }) =>
        within ? undefined : IssuesPageMessage.EnteredList(),
      )
      .on("focusout", ({ within }) =>
        within ? undefined : IssuesPageMessage.LeftList(),
      )
      .children(
        SplitList(h, { open: open !== undefined }).children(list),
        open !== undefined && panel(open),
      );
  },
});

export const IssuesPage = IssuesPageNoDeps.pipe(
  Component.provide([
    ListIssues.layer,
    GetIssue.layer,
    GetAlerts.layer,
    ListMembers.layer,
    AcknowledgeIssue.layer,
    ResolveIssue.layer,
  ]),
);
