/**
 * The Workspaces screen: every workspace, across every tenant. Not built yet;
 * this placeholder holds its place in the navigation and its route
 * (`AdminRoute.Workspaces`, with `name` and `before` in the search), and is
 * replaced by the screen itself.
 */
import { Head } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { Page, PageHeader } from "#ui/page";
import { State } from "#ui/state";
import { TableFrame } from "#ui/table";
import { AdminRoute } from "../../routes.ts";

const WorkspacesRoute = AdminRoute.subset(["Workspaces"]);

export const WorkspacesPage = Html.component({
  name: "WorkspacesPage",
  props: Schema.Struct({ route: WorkspacesRoute, now: Schema.DateTimeUtc }),
  model: Schema.Struct({}),
  message: Schema.Never,
}).make({
  init: () => ({}),
  update: {},
  head: () => [Head.title("Workspaces")],
  view: (h) =>
    Page(h).children(
      PageHeader(h, {
        title: "Workspaces",
        description: "Every workspace, with its members and environments.",
      }),
      TableFrame(h).children(
        State(h, {
          title: "Not built yet",
          text: "This screen will list every workspace, its members and its environments, and open an environment to suspend, resume or delete it.",
        }),
      ),
    ),
});
