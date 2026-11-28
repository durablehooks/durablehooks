/**
 * The Log screen: everything operators did in the control plane, and every
 * sign-in to it, newest first. Each action is written before it is done,
 * so an action whose end could not be recorded is still here, marked as
 * never having ended: it may or may not have taken effect.
 */
import type { OperatorAction } from "@durablehooks/tenancy/domain/OperatorAction";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { Pager } from "#ui/listing";
import { Page, PageHeader } from "#ui/page";
import { Loading, State } from "#ui/state";
import { TextLink } from "#ui/link";
import { Dot, Live, Status } from "#ui/status";
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import { failureOf, Problem } from "../../components/Problem.ts";
import * as Actions from "../../domain/Actions.ts";
import { ListLog } from "../../queries/ListLog.ts";
import { AdminRoute, href } from "../../routes.ts";

const LogRoute = AdminRoute.subset(["Log"]);

export const LogPageNoDeps = Html.component({
  name: "LogPage",
  props: Schema.Struct({ route: LogRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    page: {
      query: ListLog,
      args: ({ props }) => ({ before: props.route.search.before }),
    },
  },
}).make({
  init: () => ({}),
  update: {},
  head: () => [Head.title("Log")],
  view: (h) => {
    const { route, now } = h.props;
    const { before } = route.search;

    const row = (entry: OperatorAction) => {
      const action = Actions.action(entry.action);
      const target =
        entry.target === null ? null : Actions.target(entry.target);
      const link =
        entry.target === null ? null : Actions.targetHref(entry.target);
      const outcome = Actions.outcomes[entry.outcome];
      const when = Format.ago(now, entry.at);
      const name =
        target === null
          ? null
          : link === null
            ? Code(h).children(target.name)
            : TextLink(h, { href: link }).children(
                Code(h).children(target.name),
              );
      return TableRow(h)
        .key(entry.id)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              h.div
                .class(cn("truncate font-medium"))
                .children(
                  action.known
                    ? action.text
                    : Code(h)
                        .attr(
                          "title",
                          "An action this page does not know by name",
                        )
                        .children(action.text),
                ),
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
                    .children(target === null ? when : `${when} · `),
                  target !== null && [`${target.kind} `, name],
                ),
            ),
          ),
          TableCell(h, { hideBelow: "md", class: cn("text-muted-foreground") })
            .attr("title", entry.operatorEmail)
            .children(entry.operatorEmail),
          TableCell(h, { hideBelow: "sm", class: cn("text-muted-foreground") })
            .attr("title", entry.reason ?? undefined)
            .children(entry.reason ?? "—"),
          TableCell(h).children(
            Status(h, {
              class: cn(entry.outcome !== "succeeded" && "font-medium"),
            })
              .attr("title", outcome.title)
              .attr("data-outcome", entry.outcome)
              .children(Dot(h, { tone: outcome.tone }), outcome.text),
          ),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          })
            .attr("title", Format.moment(entry.at))
            .children(when),
        );
    };

    return Page(h).children(
      PageHeader(h, {
        title: "Log",
        description:
          "Everything done in the control plane, and every sign-in to it. Each action is written before it is done.",
        actions: before === undefined && Live(h),
      }),
      TableFrame(h).children(
        AsyncResult.match(h.queries.page, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value: page }) =>
            page.items.length === 0
              ? before === undefined
                ? State(h, {
                    title: "Nothing in the log yet",
                    text: "Each sign-in to the control plane, and each change made here, appears here.",
                  })
                : State(h, {
                    title: "Nothing older",
                    text: "This is the start of the log.",
                    action: h.a
                      .class(buttonVariants({ variant: "outline", size: "sm" }))
                      .attr("href", href(AdminRoute.Log({ search: {} })))
                      .children("Back to the newest"),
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
                    newest:
                      before === undefined
                        ? null
                        : href(AdminRoute.Log({ search: {} })),
                    older:
                      page.next === null
                        ? null
                        : href(
                            AdminRoute.Log({ search: { before: page.next } }),
                          ),
                  }),
                ],
        }),
      ),
    );
  },
});

export const LogPage = LogPageNoDeps.pipe(Component.provide(ListLog.layer));
