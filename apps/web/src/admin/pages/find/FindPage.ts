/**
 * What was pasted into the find, and what it names. One thing found
 * is opened at once, in place of this screen in the history, so Back
 * returns to where the operator was; several are listed by kind, each a
 * link; none says so, and what can be pasted.
 *
 * The text is in the address (`q`), and is read with the same function the
 * server reads it with (`FindQuery.read`) before anything is asked: text
 * holding an API key's secret, which the find never sends here but a link
 * made by hand could, is refused and asked of nobody.
 */
import type {
  EnvironmentHit,
  EnvironmentMatch,
  FindHit,
  PersonHit,
  WorkspaceHit,
} from "@durablehooks/tenancy/application/Find";
import * as FindQuery from "@durablehooks/tenancy/domain/FindQuery";
import { Command, Component, Head, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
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
import { failureOf, Problem } from "../../components/Problem.ts";
import { FindInDirectory } from "../../queries/FindInDirectory.ts";
import { AdminRoute, href } from "../../routes.ts";

const FindRoute = AdminRoute.subset(["Find"]);

export const FindPageMessage = UiSchema.TaggedEnum({
  /** What the find answered changed: one thing found is opened. */
  ChangedHits: {},
});

/** What can be pasted, said where nothing was found or nothing was asked. */
export const pastable =
  "Paste an environment's identifier or slug, an ingest URL, an API key's identifier or hint, a workspace's name or identifier, or part of a person's address.";

/** Said for text that holds an API key's secret. */
export const secretText =
  "Nothing was looked up. Paste the key's hint (its first nine characters) or its identifier instead.";

/** What of an environment the pasted text was. */
const matches: Readonly<Record<EnvironmentMatch, string>> = {
  id: "Its identifier",
  slug: "Its slug",
  "ingest-address": "Its ingest address",
  key: "One of its API keys",
};

/** Where a hit's own screen is. */
const routeOf = (hit: FindHit): AdminRoute => {
  switch (hit._tag) {
    case "Environment":
      return AdminRoute.Environment({
        params: { environmentId: hit.environmentId },
        search: {},
      });
    case "Person":
      return AdminRoute.Person({ params: { userId: hit.userId } });
    case "Workspace":
      return AdminRoute.Workspace({ params: { workspaceId: hit.workspaceId } });
  }
};

/**
 * The text to ask about, or `null` when nothing should be asked: only what
 * the address's text was read as, as the find sends it, so an address made
 * by hand with a whole ingest URL in it sends the API no more of it.
 */
const askable = (q: string | undefined): string | null =>
  FindQuery.sent(FindQuery.read(q ?? ""));

export const FindPageNoDeps = Html.component({
  name: "FindPage",
  props: Schema.Struct({ route: FindRoute }),
  model: Schema.Struct({}),
  message: FindPageMessage,
  queries: {
    found: {
      query: FindInDirectory,
      args: ({ props }) => {
        const q = askable(props.route.search.q);
        return q === null ? undefined : { q };
      },
      onChange: () => FindPageMessage.ChangedHits(),
    },
  },
}).make({
  init: () => ({}),
  update: {
    ChangedHits: ($) => {
      const { found } = $.queries;
      if (!AsyncResult.isSuccess(found) || found.waiting) {
        return $.model;
      }
      const [only, ...others] = found.value.hits;
      return only === undefined || others.length > 0
        ? $.model
        : $.run(Router.replace(AdminRoute, routeOf(only)).pipe(Command.asNoop));
    },
  },
  head: () => [Head.title("Find")],
  view: (h) => {
    const q = (h.props.route.search.q ?? "").trim();
    const reading = FindQuery.read(q)._tag;

    const environmentRow = (hit: EnvironmentHit) =>
      TableRow(h, { link: true })
        .key(hit.environmentId)
        .children(
          TableCell(h, { class: cn("py-2") }).children(
            h.div.class(cn("min-w-0 leading-snug")).children(
              RowLink(h, {
                href: href(routeOf(hit)),
                class: cn("truncate font-medium"),
              }).children(hit.name),
              h.div
                .class(cn("truncate text-xs text-muted-foreground sm:hidden"))
                .children(hit.workspaceName ?? "Its workspace is gone"),
            ),
          ),
          TableCell(h, { class: cn("text-muted-foreground") }).children(
            Code(h).children(hit.slug),
          ),
          TableCell(h, {
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(hit.workspaceName ?? "Its workspace is gone"),
          TableCell(h, {
            align: "end",
            hideBelow: "md",
            class: cn("text-muted-foreground"),
          }).children(matches[hit.matched]),
        );

    const personRow = (hit: PersonHit) =>
      TableRow(h, { link: true })
        .key(hit.userId)
        .children(
          TableCell(h).children(
            RowLink(h, {
              href: href(routeOf(hit)),
              class: cn("truncate font-medium"),
            })
              .attr("title", hit.email)
              .children(hit.email),
          ),
          TableCell(h, {
            align: "end",
            class: cn("text-muted-foreground"),
          }).children(hit.name),
        );

    const workspaceRow = (hit: WorkspaceHit) =>
      TableRow(h, { link: true })
        .key(hit.workspaceId)
        .children(
          TableCell(h).children(
            RowLink(h, {
              href: href(routeOf(hit)),
              class: cn("truncate font-medium"),
            }).children(hit.name),
          ),
          TableCell(h, {
            align: "end",
            hideBelow: "sm",
            class: cn("text-muted-foreground"),
          }).children(Code(h).children(hit.workspaceId)),
        );

    const group = <A, R extends ReturnType<typeof personRow>>(
      title: string,
      hits: ReadonlyArray<A>,
      head: ReadonlyArray<
        readonly [string, "start" | "end", "sm" | "md" | undefined]
      >,
      row: (hit: A) => R,
    ) =>
      hits.length > 0 &&
      Section(h)
        .key(title)
        .children(
          SectionHeader(h, { title }),
          TableFrame(h).children(
            Table(h).children(
              TableHeader(h).children(
                h.tr.children(
                  head.map(([label, align, hideBelow]) =>
                    TableHead(h, { align, hideBelow })
                      .key(label)
                      .children(label),
                  ),
                ),
              ),
              TableBody(h).children(hits.map(row)),
            ),
          ),
        );

    const listed = (hits: ReadonlyArray<FindHit>) => {
      const environments = hits.filter(
        (hit): hit is EnvironmentHit => hit._tag === "Environment",
      );
      const people = hits.filter(
        (hit): hit is PersonHit => hit._tag === "Person",
      );
      const workspaces = hits.filter(
        (hit): hit is WorkspaceHit => hit._tag === "Workspace",
      );
      return [
        group(
          "Environments",
          environments,
          [
            ["Environment", "start", undefined],
            ["Slug", "start", undefined],
            ["Workspace", "start", "sm"],
            ["Matched", "end", "md"],
          ],
          environmentRow,
        ),
        group(
          "People",
          people,
          [
            ["Address", "start", undefined],
            ["Name", "end", undefined],
          ],
          personRow,
        ),
        group(
          "Workspaces",
          workspaces,
          [
            ["Workspace", "start", undefined],
            ["Identifier", "end", "sm"],
          ],
          workspaceRow,
        ),
      ];
    };

    const body = () => {
      if (reading === "Secret") {
        return TableFrame(h).children(
          State(h, {
            alert: true,
            title: "That looks like an API key",
            text: secretText,
          }),
        );
      }
      if (reading === "Empty") {
        return TableFrame(h).children(
          State(h, { title: "Nothing to find", text: pastable }),
        );
      }
      return AsyncResult.match(h.queries.found, {
        onInitial: () => TableFrame(h).children(Loading(h)),
        onFailure: (failed) =>
          TableFrame(h).children(Problem(h, failureOf(failed))),
        onSuccess: ({ value }) =>
          value.hits.length === 0
            ? TableFrame(h).children(
                State(h, { title: "Nothing found", text: pastable }),
              )
            : value.hits.length === 1
              ? // Opened at once: this shows only until it is.
                TableFrame(h).children(Loading(h, { label: "Opening…" }))
              : listed(value.hits),
      });
    };

    return Page(h, { width: "full" }).children(
      PageHeader(h, {
        title: "Find",
        description:
          reading === "Secret" || reading === "Empty"
            ? undefined
            : `What "${q}" names.`,
      }),
      body(),
    );
  },
});

export const FindPage = FindPageNoDeps.pipe(
  Component.provide(FindInDirectory.layer),
);
