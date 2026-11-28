/**
 * The People screen: every account, across every tenant. Not built yet;
 * this placeholder holds its place in the navigation and its route
 * (`AdminRoute.People`, with `email` and `before` in the search), and is
 * replaced by the screen itself.
 */
import { Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { Page, PageHeader } from "#ui/page";
import { State } from "#ui/state";
import { TableFrame } from "#ui/table";
import { AdminRoute } from "../../routes.ts";

const PeopleRoute = AdminRoute.subset(["People"]);

export const PeoplePage = Html.component({
  name: "PeoplePage",
  props: Schema.Struct({ route: PeopleRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: {},
  head: () => [Head.title("People")],
  view: (h) =>
    Page(h).children(
      PageHeader(h, {
        title: "People",
        description: "Every account, in every workspace.",
      }),
      TableFrame(h).children(
        State(h, {
          title: "Not built yet",
          text: "This screen will list every account, with its workspaces and sessions, and let an operator sign a person out, or disable and enable an account.",
        }),
      ),
    ),
});
