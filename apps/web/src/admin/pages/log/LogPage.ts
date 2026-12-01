/**
 * The Log screen: everything operators did in the control plane, and every
 * sign-in to it, newest first. Each action is written before it is done,
 * so an action whose end could not be recorded is still here, marked as
 * never having ended: it may or may not have taken effect.
 *
 * It narrows by operator, action and outcome, and by what an action was
 * done to, all in the address: a detail screen's History leads here with
 * its target, and a row's operator or target narrows the list to theirs
 * when followed. The target's own screen is a link in what the list says
 * it is narrowed to. Paging keeps every filter.
 */
import type { OperatorAction } from "@durablehooks/tenancy/domain/OperatorAction";
import { ActionName } from "@durablehooks/tenancy/domain/OperatorAction";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Banner } from "#ui/banner";
import { buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { Filter } from "#ui/filter";
import { TextLink } from "#ui/link";
import { Filters, Pager } from "#ui/listing";
import { Page, PageHeader } from "#ui/page";
import { Segmented, SegmentedLink } from "#ui/segmented";
import { Loading, State } from "#ui/state";
import { Live } from "#ui/status";
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { ActionText, OutcomeStatus } from "../../components/History.ts";
import { failureOf, Problem } from "../../components/Problem.ts";
import * as Actions from "../../domain/Actions.ts";
import { ListLog } from "../../queries/ListLog.ts";
import { ListOperators } from "../../queries/ListOperators.ts";
import { AdminRoute, href } from "../../routes.ts";

const LogRoute = AdminRoute.subset(["Log"]);
type LogRoute = typeof LogRoute.Type;
type LogSearch = LogRoute["search"];

export const LogPageMessage = UiSchema.TaggedEnum({
  PickedOperatorFilter: { value: Schema.String },
  PickedActionFilter: { value: Schema.String },
});

const isActionName = Schema.is(ActionName);

/** The Log with a new search, always from its newest page. */
const logHref = (search: LogSearch): string =>
  href(AdminRoute.Log({ search: { ...search, before: undefined } }));

/** What the list is narrowed to by what an action was done to, if it is. */
const targetOf = (search: LogSearch) =>
  search.targetKind === undefined || search.targetId === undefined
    ? null
    : { kind: search.targetKind, id: search.targetId };

export const LogPageNoDeps = Html.component({
  name: "LogPage",
  props: Schema.Struct({ route: LogRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
  message: LogPageMessage,
  queries: {
    page: {
      query: ListLog,
      args: ({ props }) => {
        const { search } = props.route;
        return {
          before: search.before,
          operator: search.operator,
          action: search.action,
          outcome: search.outcome,
          target: targetOf(search) ?? undefined,
        };
      },
    },
    operators: { query: ListOperators, args: () => ({}) },
  },
}).make({
  init: () => ({}),
  update: {
    PickedOperatorFilter: ($, { value }) =>
      $.run(
        Router.patchSearch(
          AdminRoute,
          $.props.route,
          { operator: value === "" ? undefined : value, before: undefined },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
    PickedActionFilter: ($, { value }) =>
      $.run(
        Router.patchSearch(
          AdminRoute,
          $.props.route,
          {
            action: isActionName(value) ? value : undefined,
            before: undefined,
          },
          { history: "push" },
        ).pipe(Command.asNoop),
      ),
  },
  head: () => [Head.title("Log")],
  view: (h) => {
    const { route, now } = h.props;
    const { search } = route;
    const { before } = search;
    const target = targetOf(search);
    const narrowed =
      search.operator !== undefined ||
      search.action !== undefined ||
      search.outcome !== undefined ||
      target !== null;
    const everything = href(AdminRoute.Log({ search: {} }));

    const row = (entry: OperatorAction) => {
      const named = entry.target === null ? null : Actions.target(entry.target);
      const when = Format.ago(now, entry.at);
      // Following what it was done to narrows the list to that thing.
      const name =
        entry.target === null || named === null
          ? null
          : TextLink(h, {
              href: logHref({
                ...search,
                targetKind: entry.target.kind,
                targetId: entry.target.id,
              }),
            })
              .attr("title", `Only what was done to ${named.name}`)
              .children(Code(h).children(named.name));
      return TableRow(h)
        .key(entry.id)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              h.div
                .class(cn("truncate font-medium"))
                .children(ActionText(h, entry)),
              // The reason is the point of the log: a phone, with no room
              // for its column, shows it here, on a line of its own.
              entry.reason !== null &&
                h.p
                  .class(
                    cn(
                      "line-clamp-3 text-xs whitespace-normal text-foreground sm:hidden",
                    ),
                  )
                  .attr("data-slot", "reason")
                  .children(entry.reason),
              h.div
                .class(cn("truncate text-xs text-muted-foreground"))
                .attr("title", entry.target?.id)
                .children(
                  // A phone has no room for the column of times, so the
                  // time goes here instead, first, where it is never cut.
                  h.span
                    .class(cn("sm:hidden"))
                    .attr("title", Format.moment(entry.at))
                    .children(named === null ? when : `${when} · `),
                  named !== null && [`${named.kind} `, name],
                ),
            ),
          ),
          TableCell(h, {
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(
            TextLink(h, {
              href: logHref({ ...search, operator: entry.operatorEmail }),
              class: cn("text-muted-foreground"),
            })
              .attr("title", `Only what ${entry.operatorEmail} did`)
              .children(entry.operatorEmail),
          ),
          TableCell(h, { hideBelow: "sm", class: cn("text-muted-foreground") })
            .attr("title", entry.reason ?? undefined)
            .children(entry.reason ?? "—"),
          TableCell(h).children(OutcomeStatus(h, entry)),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          })
            .attr("title", Format.moment(entry.at))
            .children(when),
        );
    };

    /** What the list is narrowed to by target, with its screen and a way out. */
    const targetBanner = (shown: {
      readonly kind: string;
      readonly id: string;
    }) => {
      // The log keeps what a thing was called; a row of this page says it.
      const page = AsyncResult.isSuccess(h.queries.page)
        ? h.queries.page.value
        : undefined;
      const label = page?.items.find(
        (entry) =>
          entry.target?.kind === shown.kind && entry.target.id === shown.id,
      )?.target?.label;
      const screen = Actions.targetHref(shown);
      return Banner(h, { class: cn("flex-wrap justify-between gap-2") })
        .attr("role", "status")
        .attr("data-slot", "log-target")
        .children(
          h.span
            .class(cn("min-w-0"))
            .children(
              `Only what was done to ${Actions.kind(shown.kind).toLowerCase()} `,
              screen === null
                ? Code(h).children(label ?? shown.id)
                : TextLink(h, { href: screen }).children(
                    Code(h).children(label ?? shown.id),
                  ),
            ),
          h.a
            .class(buttonVariants({ variant: "ghost", size: "sm" }))
            .attr(
              "href",
              logHref({
                ...search,
                targetKind: undefined,
                targetId: undefined,
              }),
            )
            .attr("aria-label", "Clear what the list is narrowed to")
            .children("Clear"),
        );
    };

    const operators = AsyncResult.isSuccess(h.queries.operators)
      ? h.queries.operators.value.map((each) => each.email)
      : [];
    // A former operator's address, from a link, is still a choice.
    const operatorChoices = [
      ...new Set([
        ...operators,
        ...(search.operator === undefined ? [] : [search.operator]),
      ]),
    ];

    const outcome = (label: string, value: LogSearch["outcome"]) =>
      SegmentedLink(h, {
        href: logHref({ ...search, outcome: value }),
        current: search.outcome === value,
      })
        .key(label)
        .children(label);

    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Log",
        description:
          "Everything done in the control plane, and every sign-in to it. Each action is written before it is done.",
        actions: before === undefined && Live(h),
      }),
      target !== null && targetBanner(target),
      Filters(h).children(
        Segmented(h, {
          label: "Outcome",
          class: cn("max-w-full overflow-x-auto"),
        }).children(
          outcome("All", undefined),
          ...Actions.outcomeOrder.map((each) =>
            outcome(Actions.outcomes[each].text, each),
          ),
        ),
        h.span.class(cn("flex-1")),
        Filter(h, {
          key: "action",
          props: {
            label: "Action",
            value: search.action ?? "",
            choices: [
              { value: "", label: "All" },
              ...Actions.known.map((each) => ({
                value: each.name,
                label: each.text,
              })),
              // One this app does not know, from a link, is still a choice.
              ...(search.action === undefined ||
              Actions.action(search.action).known
                ? []
                : [{ value: search.action, label: search.action }]),
            ],
          },
          onEmit: {
            Picked: ({ value }) => LogPageMessage.PickedActionFilter({ value }),
          },
        }),
        Filter(h, {
          key: "operator",
          props: {
            label: "Operator",
            value: search.operator ?? "",
            choices: [
              { value: "", label: "All" },
              ...operatorChoices.map((email) => ({
                value: email,
                label: email,
              })),
            ],
            // A phone has no room for it, but one that is narrowed by an
            // operator says so, and can be widened again.
            ...(search.operator === undefined
              ? { hideBelow: "sm" as const }
              : {}),
          },
          onEmit: {
            Picked: ({ value }) =>
              LogPageMessage.PickedOperatorFilter({ value }),
          },
        }),
      ),
      TableFrame(h).children(
        AsyncResult.match(h.queries.page, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value: page }) =>
            page.items.length === 0
              ? before !== undefined
                ? State(h, {
                    title: "Nothing older",
                    text: narrowed
                      ? "This is the first of what the list is narrowed to."
                      : "This is the start of the log.",
                    action: h.a
                      .class(buttonVariants({ variant: "outline", size: "sm" }))
                      .attr("href", logHref(search))
                      .children("Back to the newest"),
                  })
                : narrowed
                  ? State(h, {
                      title: "Nothing matches",
                      text: "Nothing in the log is what the list is narrowed to.",
                      action: h.a
                        .class(
                          buttonVariants({ variant: "outline", size: "sm" }),
                        )
                        .attr("href", everything)
                        .children("Show everything"),
                    })
                  : State(h, {
                      title: "Nothing in the log yet",
                      text: "Each sign-in to the control plane, and each change made here, appears here.",
                    })
              : [
                  Table(h).children(
                    TableHeader(h).children(
                      h.tr.children(
                        TableHead(h).children("Action"),
                        TableHead(h, { hideBelow: "md" }).children("Operator"),
                        TableHead(h, { hideBelow: "sm" }).children("Reason"),
                        TableHead(h).children("Outcome"),
                        TableHead(h, {
                          align: "end",
                          hideBelow: "sm",
                        }).children("When"),
                      ),
                    ),
                    TableBody(h).children(page.items.map(row)),
                  ),
                  Pager(h, {
                    newest: before === undefined ? null : logHref(search),
                    older:
                      page.next === null
                        ? null
                        : href(
                            AdminRoute.Log({
                              search: { ...search, before: page.next },
                            }),
                          ),
                  }),
                ],
        }),
      ),
    );
  },
});

export const LogPage = LogPageNoDeps.pipe(
  Component.provide([ListLog.layer, ListOperators.layer]),
);
