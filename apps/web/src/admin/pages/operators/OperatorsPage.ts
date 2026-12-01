/**
 * The Operators screen: who may use the control plane, as the service reads
 * it now. Read-only, and the one place the list can be seen.
 *
 * The list is the `DURABLEHOOKS_OPERATORS` secret in the account's Secrets
 * Store, which Cloudflare keeps and will not show back, so whoever runs the
 * service could otherwise not tell who is on it. It is set by running the
 * bootstrap stack (`bun run bootstrap`) with the whole list, never here,
 * and an edit made in the Cloudflare dashboard is not undone by it until
 * it runs with a different list.
 * The screen says so above the list, with how soon a change applies. Each
 * address says whether an account has been made with it, and opens that
 * person; an address with none yet is still an operator's, and may sign
 * up. The operator looking is marked, so they can see the list is the one
 * that let them in.
 */
import type { OperatorAddress } from "@durablehooks/tenancy/domain/OperatorAddress";
import { Component, Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { Code } from "#ui/code";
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
import { DisabledBadge } from "../../components/Marks.ts";
import { failureOf, Problem } from "../../components/Problem.ts";
import { lastActive, lastActiveMeans } from "../../domain/People.ts";
import { ListOperators } from "../../queries/ListOperators.ts";
import { personHref } from "../../routes.ts";

/** The secret the list is, as Cloudflare names it. */
export const secretName = "DURABLEHOOKS_OPERATORS";

/** What sets the list, with the whole list in `secretName`. */
const bootstrapCommand = "bun run bootstrap";

export const OperatorsPageNoDeps = Html.component({
  name: "OperatorsPage",
  props: Schema.Struct({ now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
  message: Schema.Never,
  queries: {
    operators: { query: ListOperators, args: () => ({}) },
  },
}).make({
  init: () => ({}),
  update: {},
  head: () => [Head.title("Operators")],
  view: (h) => {
    const { now } = h.props;

    /** A name in a sentence: the secret, the store. */
    const named = (text: string) =>
      Code(h, { class: cn("font-medium text-foreground") }).children(text);

    const row = (entry: OperatorAddress) => {
      const { person } = entry;
      return TableRow(h, { link: person !== null })
        .key(entry.email)
        .attr("data-you", entry.you ? "" : undefined)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              h.div.class(cn("flex min-w-0 items-center gap-1.5")).children(
                person === null
                  ? h.span
                      .class(cn("truncate font-medium"))
                      .attr("title", entry.email)
                      .children(entry.email)
                  : RowLink(h, {
                      href: personHref(person.id),
                      class: cn("truncate font-medium"),
                    })
                      .attr("title", entry.email)
                      .children(entry.email),
                entry.you &&
                  Badge(h)
                    .attr("data-slot", "you")
                    .attr("title", "The operator signed in here")
                    .children("You"),
                person !== null &&
                  person.disabledAt !== null &&
                  DisabledBadge(h),
              ),
              h.div
                .class(
                  cn(
                    "text-xs text-muted-foreground",
                    // What no account means is said in full, on a phone too.
                    person === null ? "whitespace-normal" : "truncate",
                  ),
                )
                .children(
                  person === null
                    ? "No account yet. This address may sign up, and its account will be an operator's."
                    : [
                        person.name,
                        // A phone has no room for the column of last active.
                        h.span
                          .class(cn("sm:hidden"))
                          .children(
                            ` · ${lastActive(now, person.lastActiveAt)}`,
                          ),
                      ],
                ),
            ),
          ),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          })
            .attr(
              "title",
              person === null || person.lastActiveAt === null
                ? undefined
                : Format.moment(person.lastActiveAt),
            )
            .children(
              person === null ? "" : lastActive(now, person.lastActiveAt),
            ),
          TableCell(h, { align: "end", class: cn("text-muted-foreground") })
            .attr(
              "title",
              person === null ? undefined : Format.moment(person.createdAt),
            )
            .children(
              person === null
                ? h.span
                    .class(cn("text-faint-foreground"))
                    .children("No account")
                : Format.ago(now, person.createdAt),
            ),
        );
    };

    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Operators",
        description:
          "Who may use the control plane. Read-only: the list is kept in Cloudflare.",
      }),
      Banner(h, { class: cn("block") })
        .attr("data-slot", "where")
        .children(
          h.p.children(
            "This list is the ",
            named(secretName),
            " secret in the account's Secrets Store, which Cloudflare does not show back. It is set by running ",
            named(bootstrapCommand),
            " with the whole list in ",
            named(secretName),
            ": it cannot be changed here. Change it only that way: an edit made in the Cloudflare dashboard stays until the bootstrap runs with a different list.",
          ),
          h.p
            .class(cn("mt-1"))
            .children(
              "A change applies within about 30 seconds, with no deploy. An address taken off loses the control plane then; one added may sign up and use it.",
            ),
        ),
      TableFrame(h).children(
        AsyncResult.match(h.queries.operators, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value }) =>
            value.length === 0
              ? State(h, {
                  title: "Nobody is an operator",
                  text: `The list is empty, so nobody can use the control plane. Run ${bootstrapCommand} with an address in ${secretName}.`,
                })
              : Table(h).children(
                  TableHeader(h).children(
                    h.tr.children(
                      TableHead(h).children("Address"),
                      TableHead(h, { align: "end", hideBelow: "sm" })
                        .attr("title", lastActiveMeans)
                        .children("Last active"),
                      TableHead(h, { align: "end" }).children("Joined"),
                    ),
                  ),
                  TableBody(h).children(value.map(row)),
                ),
        }),
      ),
    );
  },
});

export const OperatorsPage = OperatorsPageNoDeps.pipe(
  Component.provide(ListOperators.layer),
);
