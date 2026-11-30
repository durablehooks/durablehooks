/**
 * The control plane's addresses, from the root of the admin origin, where
 * the admin Worker serves its app. Every screen is a case here, so a link
 * is printed from a route and never written by hand.
 *
 * What narrows a list (a fragment of a name, a state, an operator, the
 * page) is in the address's search, so a link to a list shows the same
 * list, and the back button undoes a filter. So is the window an
 * environment's activity covers, the window of usage the Overview and a
 * workspace show, the order of the Workspaces list, and what was pasted
 * into the find: never an API key's secret, which the bar refuses before it
 * gets here.
 */
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import {
  ActionName,
  OperatorActionId,
  Outcome,
  TargetKind,
} from "@durablehooks/tenancy/domain/OperatorAction";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { UsageWindow } from "@durablehooks/usage/domain/UsageWindow";
import { Route } from "@effect/ui";
import { Effect, Schema } from "effect";

/** A window of usage, with the one a screen shows when none is asked for. */
const usageWindow = (fallback: UsageWindow) =>
  UsageWindow.pipe(Schema.withDecodingDefaultKey(Effect.succeed(fallback)));

/** How the Workspaces list is ordered: newest first, or most received first. */
export const WorkspacesOrder = Schema.Literals(["newest", "busiest"]);
export type WorkspacesOrder = typeof WorkspacesOrder.Type;

export const AdminRoute = Route.union({
  /** Where the control plane opens: every tenant at once. */
  Overview: Route.make("/", {
    search: {
      /** What the usage covers: a day, as the API's own default. */
      window: usageWindow("24h"),
    },
  }),
  Workspaces: Route.make("/workspaces", {
    search: {
      /** Newest first when not given. A name narrows only that order. */
      order: Schema.optional(WorkspacesOrder),
      /** A fragment of the name, matched without regard to case. */
      name: Schema.optional(Schema.String),
      before: Schema.optional(WorkspaceId),
    },
  }),
  Workspace: Route.make("/workspaces/:workspaceId", {
    params: { workspaceId: WorkspaceId },
    search: {
      /** What its usage covers: the week the Workspaces list counts. */
      window: usageWindow("7d"),
    },
  }),
  Environment: Route.make("/environments/:environmentId", {
    params: { environmentId: EnvironmentId },
    search: {
      /** What the activity covers: the API's own default when not given. */
      window: Window.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("24h" as const)),
      ),
      /** Its deliveries in one state only. */
      status: Schema.optional(DeliveryStatus),
      /** The page of its deliveries: those older than this one. */
      before: Schema.optional(DeliveryId),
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
    search: {
      before: Schema.optional(OperatorActionId),
      /** One operator's address. */
      operator: Schema.optional(Schema.String),
      action: Schema.optional(ActionName),
      outcome: Schema.optional(Outcome),
      /** What it was done to: with `targetId`, or ignored. */
      targetKind: Schema.optional(TargetKind),
      targetId: Schema.optional(Schema.String),
    },
  }),
  /** What was pasted into the bar's find. */
  Find: Route.make("/find", {
    search: { q: Schema.optional(Schema.String) },
  }),
  NotFound: Route.make("/*"),
});
export type AdminRoute = typeof AdminRoute.Type;

/** The routes drawn inside the layout: every screen but the way in. */
export const ScreenRoute = AdminRoute.subset([
  "Overview",
  "Workspaces",
  "Workspace",
  "Environment",
  "People",
  "Person",
  "SignUp",
  "Operators",
  "Log",
  "Find",
  "NotFound",
]);
export type ScreenRoute = typeof ScreenRoute.Type;

/** The address of a route, as a link's `href`. */
export const href = (route: AdminRoute): string => AdminRoute.print(route);

/**
 * The tab a screen is under: a workspace or an environment is under
 * Workspaces. What was found is under none: it can be anything.
 */
export const tabOf = (
  route: ScreenRoute,
):
  | "Overview"
  | "Workspaces"
  | "People"
  | "SignUp"
  | "Operators"
  | "Log"
  | null => {
  switch (route._tag) {
    case "Overview":
      return "Overview";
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
    case "Find":
    case "NotFound":
      return null;
  }
};

/**
 * A link to a workspace's screen, its usage over `window` when given, so
 * a row read over one window opens on the same numbers.
 */
export const workspaceHref = (
  workspaceId: WorkspaceId,
  window?: UsageWindow,
): string =>
  href(
    window === undefined
      ? AdminRoute.Workspace({ params: { workspaceId } })
      : AdminRoute.Workspace({ params: { workspaceId }, search: { window } }),
  );

/** A link to an environment's screen, over the API's default window. */
export const environmentHref = (environmentId: EnvironmentId): string =>
  href(AdminRoute.Environment({ params: { environmentId } }));

/** A link to a person's screen. */
export const personHref = (userId: UserId): string =>
  href(AdminRoute.Person({ params: { userId } }));

/** A link to the Log, narrowed to what was done to one thing. */
export const historyHref = (target: {
  readonly kind: string;
  readonly id: string;
}): string =>
  href(
    AdminRoute.Log({
      search: { targetKind: target.kind, targetId: target.id },
    }),
  );
