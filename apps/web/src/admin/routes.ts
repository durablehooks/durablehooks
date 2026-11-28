/**
 * The control plane's addresses, from the root of the admin origin, where
 * the admin Worker serves its app. Every screen is a case here, so a link
 * is printed from a route and never written by hand.
 *
 * What narrows a list (a fragment of a name, the page) is in the address's
 * search, so a link to a list shows the same list, and the back button
 * undoes a filter.
 */
import { OperatorActionId } from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Route } from "@effect/ui";
import { Schema } from "effect";

export const AdminRoute = Route.union({
  /** Where the control plane opens: it goes on to Workspaces. */
  Home: Route.make("/"),
  Workspaces: Route.make("/workspaces", {
    search: {
      /** A fragment of the name, matched without regard to case. */
      name: Schema.optional(Schema.String),
      before: Schema.optional(WorkspaceId),
    },
  }),
  People: Route.make("/people", {
    search: {
      /** A fragment of the address, matched without regard to case. */
      email: Schema.optional(Schema.String),
      before: Schema.optional(UserId),
    },
  }),
  SignUp: Route.make("/sign-up"),
  Log: Route.make("/log", {
    search: { before: Schema.optional(OperatorActionId) },
  }),
  NotFound: Route.make("/*"),
});
export type AdminRoute = typeof AdminRoute.Type;

/** The routes drawn inside the layout: every screen but the way in. */
export const ScreenRoute = AdminRoute.subset([
  "Workspaces",
  "People",
  "SignUp",
  "Log",
  "NotFound",
]);
export type ScreenRoute = typeof ScreenRoute.Type;

/** The address of a route, as a link's `href`. */
export const href = (route: AdminRoute): string => AdminRoute.print(route);
