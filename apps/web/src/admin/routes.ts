/**
 * The control plane's addresses, from the root of the admin origin, where
 * the admin Worker serves its app. Every screen is a case here, so a link
 * is printed from a route and never written by hand.
 *
 * What narrows a list (a fragment of a name, the page) is in the address's
 * search, so a link to a list shows the same list, and the back button
 * undoes a filter. So is the window an environment's activity covers, and
 * which of the canary's events are listed.
 */
import { CanaryEventId } from "@durablehooks/api/Canary";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { OperatorActionId } from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Route } from "@effect/ui";
import { Effect, Schema } from "effect";

/**
 * Which of the canary's events its screen lists, by verdict. Left out, the
 * wrong ones: they are what an operator comes to the screen for. `all`
 * narrows nothing.
 */
export const CanaryListVerdict = Schema.Literals([
  "wrong",
  "open",
  "right",
  "all",
]);
export type CanaryListVerdict = typeof CanaryListVerdict.Type;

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
  Workspace: Route.make("/workspaces/:workspaceId", {
    params: { workspaceId: WorkspaceId },
  }),
  Environment: Route.make("/environments/:environmentId", {
    params: { environmentId: EnvironmentId },
    search: {
      /** What the activity covers: the API's own default when not given. */
      window: Window.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("24h" as const)),
      ),
    },
  }),
  People: Route.make("/people", {
    search: {
      /** A fragment of the address, matched without regard to case. */
      email: Schema.optional(Schema.String),
      before: Schema.optional(UserId),
    },
  }),
  Person: Route.make("/people/:userId", {
    params: { userId: UserId },
  }),
  SignUp: Route.make("/sign-up"),
  Operators: Route.make("/operators"),
  Log: Route.make("/log", {
    search: { before: Schema.optional(OperatorActionId) },
  }),
  Canary: Route.make("/canary", {
    search: {
      /** A scenario's name: only its events are listed. */
      scenario: Schema.optional(Schema.String),
      verdict: Schema.optional(CanaryListVerdict),
      before: Schema.optional(CanaryEventId),
    },
  }),
  CanaryEvent: Route.make("/canary/events/:eventId", {
    params: { eventId: CanaryEventId },
  }),
  NotFound: Route.make("/*"),
});
export type AdminRoute = typeof AdminRoute.Type;

/** The routes drawn inside the layout: every screen but the way in. */
export const ScreenRoute = AdminRoute.subset([
  "Workspaces",
  "Workspace",
  "Environment",
  "People",
  "Person",
  "SignUp",
  "Operators",
  "Log",
  "Canary",
  "CanaryEvent",
  "NotFound",
]);
export type ScreenRoute = typeof ScreenRoute.Type;

/** The address of a route, as a link's `href`. */
export const href = (route: AdminRoute): string => AdminRoute.print(route);

/**
 * The tab a screen is under: a workspace or an environment is under
 * Workspaces, one of the canary's events under Canary.
 */
export const tabOf = (
  route: ScreenRoute,
):
  | "Workspaces"
  | "People"
  | "SignUp"
  | "Operators"
  | "Log"
  | "Canary"
  | null => {
  switch (route._tag) {
    case "Workspaces":
    case "Workspace":
    case "Environment":
      return "Workspaces";
    case "People":
    case "Person":
      return "People";
    case "SignUp":
    case "Operators":
    case "Log":
      return route._tag;
    case "Canary":
    case "CanaryEvent":
      return "Canary";
    case "NotFound":
      return null;
  }
};

/** A link to a workspace's screen. */
export const workspaceHref = (workspaceId: WorkspaceId): string =>
  href(AdminRoute.Workspace({ params: { workspaceId } }));

/** A link to an environment's screen, over the API's default window. */
export const environmentHref = (environmentId: EnvironmentId): string =>
  href(AdminRoute.Environment({ params: { environmentId } }));

/** A link to a person's screen. */
export const personHref = (userId: UserId): string =>
  href(AdminRoute.Person({ params: { userId } }));

/** A link to one of the canary's events. */
export const canaryEventHref = (eventId: CanaryEventId): string =>
  href(AdminRoute.CanaryEvent({ params: { eventId } }));
