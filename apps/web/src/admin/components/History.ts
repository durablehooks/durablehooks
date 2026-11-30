/**
 * What operators did to one thing, newest first: the environment's or the
 * person's own rows of the operator log, under its screen, so an operator
 * deciding what to do sees what was done before and why. Each row is worded
 * as the Log words it (`domain/Actions.ts`), with who, when, the reason and
 * how it ended, and the section leads to the Log narrowed to the same thing,
 * where the rest of it is.
 *
 * It draws what a `ListLog` query of the screen's answered: the screen asks
 * it, with the tag of the log, so a change made on the screen is here at
 * once.
 */
import type { OperatorLogPage } from "@durablehooks/tenancy/application/OperatorLog";
import type { OperatorAction } from "@durablehooks/tenancy/domain/OperatorAction";
import type { Html } from "@effect/ui/html";
import type { DateTime } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import { Section, SectionHeader } from "#ui/page";
import { Loading, State } from "#ui/state";
import { Dot, Status } from "#ui/status";
import {
  Table,
  TableBody,
  TableCell,
  TableFrame,
  TableHead,
  TableHeader,
  TableRow,
} from "#ui/table";
import * as Actions from "../domain/Actions.ts";
import type { Failure } from "../services/Failure.ts";
import { failureOf, Problem } from "./Problem.ts";

/** How many rows of its history a detail screen shows. */
export const historyLength = 10;

/** How an action ended, as a dot and a word, the same on every screen. */
export const OutcomeStatus = <M>(h: Html.H<M>, entry: OperatorAction) => {
  const outcome = Actions.outcomes[entry.outcome];
  return Status(h, {
    class: cn(entry.outcome !== "succeeded" && "font-medium"),
  })
    .attr("title", outcome.title)
    .attr("data-outcome", entry.outcome)
    .children(Dot(h, { tone: outcome.tone }), outcome.text);
};

/** An action's phrase, or its name as the server gave it if this app does not know it. */
export const ActionText = <M>(h: Html.H<M>, entry: OperatorAction) => {
  const action = Actions.action(entry.action);
  return action.known
    ? action.text
    : Code(h)
        .attr("title", "An action this page does not know by name")
        .children(action.text);
};

export const History = <M>(
  h: Html.H<M>,
  options: {
    readonly result: AsyncResult.AsyncResult<OperatorLogPage, Failure>;
    readonly now: DateTime.Utc;
    /** The Log, narrowed to this thing. */
    readonly log: string;
    /** What the thing is, in a word: "environment", "person". */
    readonly noun: string;
  },
) => {
  const { now } = options;

  const row = (entry: OperatorAction) => {
    const when = Format.ago(now, entry.at);
    return TableRow(h)
      .key(entry.id)
      .children(
        TableCell(h, { class: cn("py-2") }).children(
          h.div
            .class(cn("min-w-0 leading-snug"))
            .children(
              h.div
                .class(cn("truncate font-medium"))
                .children(ActionText(h, entry)),
              entry.reason !== null &&
                h.p
                  .class(cn("line-clamp-3 text-xs whitespace-normal"))
                  .attr("data-slot", "reason")
                  .children(entry.reason),
              h.div
                .class(cn("truncate text-xs text-muted-foreground md:hidden"))
                .children(entry.operatorEmail),
            ),
        ),
        TableCell(h, { hideBelow: "md", class: cn("text-muted-foreground") })
          .attr("title", entry.operatorEmail)
          .children(entry.operatorEmail),
        TableCell(h).children(OutcomeStatus(h, entry)),
        TableCell(h, { align: "end", class: cn("text-muted-foreground") })
          .attr("title", Format.moment(entry.at))
          .children(when),
      );
  };

  return Section(h)
    .attr("data-slot", "history")
    .children(
      SectionHeader(h, {
        title: "History",
        description: `What operators did to this ${options.noun}, newest first, and why.`,
        actions: h.a
          .class(buttonVariants({ variant: "outline", size: "sm" }))
          .attr("href", options.log)
          .children("Open in the Log"),
      }),
      TableFrame(h).children(
        AsyncResult.match(options.result, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value: page }) =>
            page.items.length === 0
              ? State(h, {
                  title: "Nothing done to it yet",
                  text: `No operator has acted on this ${options.noun}.`,
                })
              : Table(h).children(
                  TableHeader(h).children(
                    h.tr.children(
                      TableHead(h).children("Action"),
                      TableHead(h, { hideBelow: "md" }).children("Operator"),
                      TableHead(h).children("Outcome"),
                      TableHead(h, { align: "end" }).children("When"),
                    ),
                  ),
                  TableBody(h).children(page.items.map(row)),
                ),
        }),
      ),
    );
};
