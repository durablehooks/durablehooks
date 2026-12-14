/**
 * The dashboard's addresses, relative to `/app`, where the web Worker
 * serves it. Every screen is a case here, so a link is printed from a route
 * and never written by hand.
 *
 * What narrows a list (its source, its state, how far back it goes, the
 * page) is in the address's search, so a link to a list shows the same
 * list, and the back button undoes a filter. So is the request a list has
 * open in its panel (`request`): a link opens the list and the panel
 * together, Back closes it, and paging and filters keep it.
 */
import {
  Direction,
  RequestOrigin,
} from "@durablehooks/delivery/domain/RequestOrigin";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { DeliveriesFilter } from "@durablehooks/delivery/domain/DeliveriesFilter";
import { DeliveryStatus } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { IssueId } from "@durablehooks/delivery/domain/IssueId";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { Window } from "@durablehooks/delivery/domain/Stats";
import { VerificationFilter } from "@durablehooks/delivery/domain/Verification";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { InvitationId } from "@durablehooks/tenancy/domain/Invitation";
import { Route } from "@effect/ui";
import { Effect, Schema } from "effect";
import { IssuesShown } from "./domain/Issues.ts";
import { Way } from "./domain/Setup.ts";
import { Since } from "./domain/Since.ts";

/** The path the web Worker serves the dashboard under. */
export const base = "/app";

const environment = { environmentId: EnvironmentId };

/** How far back a list goes when its address does not say. */
const anyTime = Since.pipe(
  Schema.withDecodingDefaultKey(Effect.succeed("all" as const)),
);

export const SettingsSection = Schema.Literals([
  "general",
  "members",
  "keys",
  "environments",
  /** The workspace's plan and what it used: only where billing is on. */
  "usage",
  /** Who is told when one of the environment's destinations fails. */
  "alerts",
  /** The person's own passkeys, not the environment's or the workspace's. */
  "passkeys",
]);
export type SettingsSection = typeof SettingsSection.Type;

/** A stage of a request's timeline that can be chosen. */
export const TimelineStep = Schema.Literals(["verify", "route"]);
export type TimelineStep = typeof TimelineStep.Type;

export const AppRoute = Route.union({
  Home: Route.make("/"),
  SignIn: Route.make("/sign-in", {
    search: {
      /** Set after a reset, so the form says the new password is in place. */
      password: Schema.optional(Schema.Literal("changed")),
    },
  }),
  SignUp: Route.make("/sign-up", {
    search: {
      /**
       * The address an operator let sign up, from the link in its mail:
       * the form starts with it, on a deployment that sends mail.
       */
      email: Schema.optional(Schema.String),
    },
  }),
  /**
   * The code that confirms an address, on a deployment that sends mail.
   * The address it went to is in the search, so a reload keeps the step;
   * the code never is.
   */
  ConfirmEmail: Route.make("/sign-in/confirm", {
    search: { email: Schema.optional(Schema.String) },
  }),
  /** Asking for a code to set a new password, by mail. */
  ForgotPassword: Route.make("/sign-in/forgot-password"),
  /** The code and a new password, for the address the code went to. */
  ResetPassword: Route.make("/sign-in/reset-password", {
    search: { email: Schema.optional(Schema.String) },
  }),
  /**
   * One invitation to a workspace, as the link in its mail opens it, with
   * the address it went to, which is no secret: the mail went there.
   */
  Invitation: Route.make("/invitations/:invitationId", {
    params: { invitationId: InvitationId },
    search: { email: Schema.optional(Schema.String) },
  }),
  /** Where `dh login` sends a person to approve its code. */
  Device: Route.make("/device", {
    search: { user_code: Schema.optional(Schema.String) },
  }),
  /**
   * Get started: from a new environment to its first delivered webhook.
   * How the first webhook is sent is in the address (`way`), and for a
   * provider, which (`provider`, a preset's name). With no `way` the screen
   * goes on from where the environment is (the provider picker before
   * anything arrived, the steps after); `way=provider` asks for the picker
   * itself, as Activity’s Guided setup does in an environment already
   * set up.
   */
  Setup: Route.make("/env/:environmentId/setup", {
    params: environment,
    search: {
      way: Schema.optional(Way),
      provider: Schema.optional(Schema.String),
    },
  }),
  Overview: Route.make("/env/:environmentId", {
    params: environment,
    search: {
      window: Window.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("24h" as const)),
      ),
    },
  }),
  Requests: Route.make("/env/:environmentId/requests", {
    params: environment,
    search: {
      source: Schema.optional(Schema.String),
      origin: Schema.optional(RequestOrigin),
      deliveries: Schema.optional(DeliveriesFilter),
      /** By verdict: verified, failed (held or delivered anyway), not checked. */
      verification: Schema.optional(VerificationFilter),
      since: anyTime,
      before: Schema.optional(RequestId),
      /** The request open in the panel beside the list. */
      request: Schema.optional(RequestId),
      /**
       * Paths into each JSON body, shown as columns, separated by commas
       * (`domain/Columns.ts`): `data.object.amount,type`.
       */
      columns: Schema.optional(Schema.String),
      /**
       * A search of bodies and headers (`SearchQuery.ts` in the delivery
       * context), as typed: the API reads it, and says why it does not.
       */
      q: Schema.optional(Schema.String),
    },
  }),
  /**
   * One request on a page of its own, as the panel beside a list shows it,
   * and what is chosen on its timeline: a stage (`step`) or an attempt, so
   * a link opens on it. Neither chooses the first thing that went wrong,
   * or else the last attempt. The panel keeps its choice to itself, and
   * hands it to this address when it is opened on its own page.
   */
  Request: Route.make("/env/:environmentId/requests/:requestId", {
    params: { ...environment, requestId: RequestId },
    search: {
      step: Schema.optional(TimelineStep),
      attempt: Schema.optional(AttemptId),
    },
  }),
  Deliveries: Route.make("/env/:environmentId/deliveries", {
    params: environment,
    search: {
      status: Schema.optional(DeliveryStatus),
      direction: Schema.optional(Direction),
      destination: Schema.optional(Schema.String),
      since: anyTime,
      before: Schema.optional(DeliveryId),
      /** The request open in the panel beside the list: a row's request. */
      request: Schema.optional(RequestId),
    },
  }),
  /**
   * The environment's issues, narrowed to a state (`live`, open and
   * acknowledged, when the address does not say), and the one open in the
   * panel beside the list (`issue`).
   */
  Issues: Route.make("/env/:environmentId/issues", {
    params: environment,
    search: {
      state: IssuesShown.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("live" as const)),
      ),
      before: Schema.optional(IssueId),
      /** The issue open in the panel beside the list. */
      issue: Schema.optional(IssueId),
    },
  }),
  Connections: Route.make("/env/:environmentId/connections", {
    params: environment,
    search: {
      section: Schema.optional(
        Schema.Literals(["sources", "destinations", "subscribers", "routes"]),
      ),
      draft: Schema.optional(Schema.Literal("invoice.paid")),
      approval: Schema.optional(Schema.Literal("cancelled")),
      q: Schema.optional(Schema.String),
    },
  }),
  /**
   * One source: how its provider is connected, its secret, test events,
   * and what it has held. Opened from Connections, and shown under it.
   */
  Source: Route.make("/env/:environmentId/sources/:source", {
    params: { ...environment, source: Schema.String },
  }),
  Settings: Route.make("/env/:environmentId/settings", {
    params: environment,
    search: {
      section: SettingsSection.pipe(
        Schema.withDecodingDefaultKey(Effect.succeed("general" as const)),
      ),
    },
  }),
  NotFound: Route.make("/*"),
});
export type AppRoute = typeof AppRoute.Type;

/** The routes that show one environment: everything inside the chrome. */
export const EnvironmentRoute = AppRoute.subset([
  "Setup",
  "Overview",
  "Requests",
  "Request",
  "Deliveries",
  "Issues",
  "Connections",
  "Source",
  "Settings",
]);
export type EnvironmentRoute = typeof EnvironmentRoute.Type;

/** The address of a route, as a link's `href`. */
export const href = (route: AppRoute): string => AppRoute.print(route);

/** Sending is the outgoing Activity history, including existing bookmarks. */
export const sendingHref = (environmentId: EnvironmentId) =>
  href(
    AppRoute.Requests({
      params: { environmentId },
      search: { origin: "outgoing" },
    }),
  );

export const directoryHref = (
  environmentId: EnvironmentId,
  section: "sources" | "destinations" | "subscribers" | "routes",
) =>
  href(
    AppRoute.Connections({ params: { environmentId }, search: { section } }),
  );
