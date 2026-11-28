/**
 * The control plane's root. It holds the address and the time, asks who is
 * looking, and from the three decides what to show: the way in for someone
 * signed out, at whatever address they opened, so that signing in leaves
 * them there; the way out for someone signed in who is not an operator;
 * and otherwise the layout with the screen the address names.
 */
import {
  Command,
  Component,
  Head,
  Router,
  Subscription,
  UiSchema,
} from "@effect/ui";
import { Html, HtmlHead } from "@effect/ui/html";
import { DateTime, Effect, Layer, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Button } from "#ui/button";
import {
  Centered,
  CenteredActions,
  CenteredMark,
  CenteredText,
  CenteredTitle,
} from "#ui/centered";
import { ControlPlane } from "./pages/ControlPlane.ts";
import { SignInPage } from "./pages/signin/SignInPage.ts";
import { GetViewer } from "./queries/GetViewer.ts";
import { SessionTag } from "./queries/tags.ts";
import { AdminRoute } from "./routes.ts";
import { SignIn } from "./services/SignIn.ts";

export const AppMessage = UiSchema.TaggedEnum({
  ChangedRoute: { route: AdminRoute },
  Ticked: { now: Schema.DateTimeUtc },
  ClickedSignOut: {},
  FailedSignOut: {},
});

/** How often the screens' "5s ago" are brought up to date. */
const tick = "5 seconds";

/** Signs out the account that is not an operator's, from the way out. */
export class LeaveAccount extends Command.Service<LeaveAccount>()(
  "session/LeaveAccount",
  {
    success: Schema.Union([AppMessage, Component.Noop]),
    invalidates: () => [SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return () =>
        signIn.signOut.pipe(
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: () => AppMessage.FailedSignOut(),
          }),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}

/** The control plane opens on its first tab. */
const openWorkspaces = Router.replace(
  AdminRoute,
  AdminRoute.Workspaces({ search: {} }),
).pipe(Command.asNoop);

export const AppNoDeps = Html.component({
  name: "App",
  props: Schema.Struct({
    route: AdminRoute,
    /** The time when the page was opened. Later times arrive as ticks. */
    startedAt: Schema.DateTimeUtc,
  }),
  model: Schema.Struct({
    route: AdminRoute,
    now: Schema.DateTimeUtc,
    signOutFailed: Schema.Boolean,
  }),
  message: AppMessage,
  restore: false,
  queries: { viewer: { query: GetViewer, args: () => ({}) } },
}).make({
  init: ($) => {
    const model = {
      route: $.props.route,
      now: $.props.startedAt,
      signOutFailed: false,
    };
    return $.props.route._tag === "Home"
      ? $.set(model).run(openWorkspaces)
      : model;
  },
  update: {
    ChangedRoute: ($, { route }) =>
      route._tag === "Home"
        ? $.evolve({ route }).run(openWorkspaces)
        : $.evolve({ route }),
    Ticked: ($, { now }) => $.evolve({ now }),
    ClickedSignOut: ($) =>
      $.evolve({ signOutFailed: false }).run(LeaveAccount.make()),
    FailedSignOut: ($) => $.evolve({ signOutFailed: true }),
  },
  subscriptions: ({ model }) => [
    Router.subscription(AdminRoute, model.route, (route) =>
      AppMessage.ChangedRoute({ route }),
    ),
    Subscription.make(
      "clock",
      Stream.tick(tick).pipe(
        Stream.mapEffect(() => DateTime.now),
        Stream.map((now) => AppMessage.Ticked({ now })),
      ),
    ),
  ],
  head: () => [
    Head.titleTemplate((title) => `${title} · Control plane · Durablehooks`),
    HtmlHead.lang("en"),
  ],
  view: (h, model) => {
    const { route, now } = model;
    const blank = () =>
      h.div.class(cn("min-h-screen bg-background")).attr("aria-busy", "true");

    return AsyncResult.match(h.queries.viewer, {
      onInitial: blank,
      onFailure: () =>
        Centered(h).children(
          CenteredMark(h),
          CenteredTitle(h).children("The control plane could not be reached"),
          CenteredText(h)
            .attr("role", "alert")
            .children("Check your connection, then reload this page."),
        ),
      onSuccess: ({ value: viewer }) => {
        switch (viewer._tag) {
          case "SignedOut":
            // One way in, kept while the address changes under it.
            return SignInPage(h, { key: "way-in", props: {} });
          case "NotOperator":
            return Centered(h).children(
              CenteredMark(h),
              h.div
                .class(cn("mb-3"))
                .children(
                  Badge(h, { variant: "solid" }).children("Control plane"),
                ),
              CenteredTitle(h).children("This account is not an operator"),
              CenteredText(h).children(
                viewer.email === null
                  ? "You are signed in, but not with an operator's account. Sign out, then sign in with one."
                  : `You are signed in as ${viewer.email}, which is not an operator's account. Sign out, then sign in with one.`,
              ),
              CenteredActions(h).children(
                Button(h, {
                  variant: "outline",
                  size: "lg",
                  loading: h.isRunning(LeaveAccount),
                  onPress: AppMessage.ClickedSignOut(),
                }).children("Sign out"),
                model.signOutFailed &&
                  h.p
                    .class(cn("text-xs text-destructive"))
                    .attr("role", "alert")
                    .children("Signing out did not work. Try again."),
              ),
            );
          case "Operator":
            // Home goes on to Workspaces at once; until it has, nothing.
            return route._tag === "Home"
              ? blank()
              : ControlPlane(h, {
                  key: "control-plane",
                  props: { route, operator: viewer.operator, now },
                });
        }
      },
    });
  },
});

export const App = AppNoDeps.pipe(
  Component.provide([GetViewer.layer, LeaveAccount.layer]),
);
