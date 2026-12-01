/**
 * The People screen: everyone with an account, across every tenant, newest
 * first, narrowed by a fragment of the address. Each row says how many
 * workspaces the person is in, when they were last active, as accurately
 * as that is known, and whether their account is disabled; it opens the
 * person.
 */
import type { Person } from "@durablehooks/tenancy/domain/Person";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { FilterBar, FilterSearch } from "#ui/filter-bar";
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
import { DisabledBadge } from "../../components/Marks.ts";
import { failureOf, Problem } from "../../components/Problem.ts";
import { lastActive, lastActiveMeans } from "../../domain/People.ts";
import { ListPeople } from "../../queries/ListPeople.ts";
import { AdminRoute, href, personHref } from "../../routes.ts";

const PeopleRoute = AdminRoute.subset(["People"]);

export const PeoplePageMessage = UiSchema.TaggedEnum({
  SubmittedSearch: { text: Schema.String },
});

export const PeoplePageNoDeps = Html.component({
  name: "PeoplePage",
  props: Schema.Struct({ route: PeopleRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
  message: PeoplePageMessage,
  queries: {
    page: {
      query: ListPeople,
      args: ({ props }) => ({
        email: props.route.search.email,
        before: props.route.search.before,
      }),
    },
  },
}).make({
  init: () => ({}),
  update: {
    SubmittedSearch: ($, { text }) => {
      const email = text.trim();
      return $.run(
        Router.patchSearch(
          AdminRoute,
          $.props.route,
          { email: email === "" ? undefined : email, before: undefined },
          { history: "push" },
        ).pipe(Command.asNoop),
      );
    },
  },
  head: () => [Head.title("People")],
  view: (h) => {
    const { route, now } = h.props;
    const { email, before } = route.search;

    const row = (person: Person) =>
      TableRow(h, { link: true })
        .key(person.id)
        .attr("data-disabled", person.disabledAt === null ? undefined : "")
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              h.div.class(cn("flex min-w-0 items-center gap-1.5")).children(
                RowLink(h, {
                  href: personHref(person.id),
                  class: cn("truncate font-medium"),
                })
                  .attr("title", person.email)
                  .children(person.email),
                person.disabledAt !== null && DisabledBadge(h),
              ),
              h.div
                .class(cn("truncate text-xs text-muted-foreground"))
                .children(
                  person.name,
                  // A phone has no room for the column of last active.
                  h.span
                    .class(cn("sm:hidden"))
                    .children(` · ${lastActive(now, person.lastActiveAt)}`),
                ),
            ),
          ),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(Format.count(person.workspaceCount)),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          })
            .attr(
              "title",
              person.lastActiveAt === null
                ? undefined
                : Format.moment(person.lastActiveAt),
            )
            .children(lastActive(now, person.lastActiveAt)),
          TableCell(h, { align: "end", class: cn("text-muted-foreground") })
            .attr("title", Format.moment(person.createdAt))
            .children(Format.ago(now, person.createdAt)),
        );

    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "People",
        description:
          "Everyone with an account, across every tenant. Open one for their workspaces and sessions.",
      }),
      FilterBar(h).children(
        FilterSearch(h, {
          label: "Find people by address",
          placeholder: "Part of an email address",
          value: email,
          clear:
            email === undefined
              ? null
              : href(AdminRoute.People({ search: {} })),
          onSubmit: (text) => PeoplePageMessage.SubmittedSearch({ text }),
        }),
      ),
      TableFrame(h).children(
        AsyncResult.match(h.queries.page, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value: page }) =>
            page.items.length === 0
              ? email !== undefined
                ? State(h, {
                    title: "Nobody matches",
                    text: `No account's address has "${email}" in it.`,
                  })
                : before !== undefined
                  ? State(h, {
                      title: "Nobody older",
                      text: "This is the first account there was.",
                    })
                  : State(h, {
                      title: "Nobody has an account yet",
                      text: "People appear here once they sign up.",
                    })
              : [
                  Table(h).children(
                    TableHeader(h).children(
                      h.tr.children(
                        TableHead(h).children("Person"),
                        TableHead(h, {
                          align: "end",
                          hideBelow: "sm",
                        }).children("Workspaces"),
                        TableHead(h, { align: "end", hideBelow: "sm" })
                          .attr("title", lastActiveMeans)
                          .children("Last active"),
                        TableHead(h, { align: "end" }).children("Joined"),
                      ),
                    ),
                    TableBody(h).children(page.items.map(row)),
                  ),
                  Pager(h, {
                    newest:
                      before === undefined
                        ? null
                        : href(AdminRoute.People({ search: { email } })),
                    older:
                      page.next === null
                        ? null
                        : href(
                            AdminRoute.People({
                              search: { email, before: page.next },
                            }),
                          ),
                  }),
                ],
        }),
      ),
    );
  },
});

export const PeoplePage = PeoplePageNoDeps.pipe(
  Component.provide(ListPeople.layer),
);
