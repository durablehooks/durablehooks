/**
 * Everything an operator sees once signed in: the bar across the top that
 * says this is the control plane and whose session it is, the way out, the
 * tabs, and under them the screen the address names.
 *
 * The bar is the dashboard's, with "Control plane" set beside the mark in
 * the solid badge and the operator's address where the dashboard has a
 * workspace, so that nobody mistakes one for the other: this one acts
 * across every tenant.
 */
import { Operator } from "@durablehooks/tenancy/domain/Operator";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Button, buttonVariants } from "#ui/button";
import { MarkIcon, markVariants } from "#ui/logo";
import { TabNav, TabNavLink } from "#ui/nav";
import { Page } from "#ui/page";
import { State } from "#ui/state";
import { SessionTag } from "../queries/tags.ts";
import { AdminRoute, href, ScreenRoute, tabOf } from "../routes.ts";
import { SignIn } from "../services/SignIn.ts";
import { CanaryEventPage } from "./canary/CanaryEventPage.ts";
import { CanaryPage } from "./canary/CanaryPage.ts";
import { EnvironmentPage } from "./environments/EnvironmentPage.ts";
import { LogPage } from "./log/LogPage.ts";
import { OperatorsPage } from "./operators/OperatorsPage.ts";
import { OverviewPage } from "./overview/OverviewPage.ts";
import { PeoplePage } from "./people/PeoplePage.ts";
import { PersonPage } from "./people/PersonPage.ts";
import { SignUpPage } from "./signup/SignUpPage.ts";
import { WorkspacePage } from "./workspaces/WorkspacePage.ts";
import { WorkspacesPage } from "./workspaces/WorkspacesPage.ts";

export const ControlPlaneMessage = UiSchema.TaggedEnum({
  ClickedSignOut: {},
  FailedSignOut: {},
});

export class SignOut extends Command.Service<SignOut>()("session/SignOut", {
  success: Schema.Union([ControlPlaneMessage, Component.Noop]),
  invalidates: () => [SessionTag],
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return () =>
        signIn.signOut.pipe(
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: () => ControlPlaneMessage.FailedSignOut(),
          }),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}

/** The tabs, in the order an operator works down them. */
export const tabs = [
  ["Overview", "Overview"],
  ["Workspaces", "Workspaces"],
  ["People", "People"],
  ["SignUp", "Sign-up"],
  ["Operators", "Operators"],
  ["Log", "Log"],
  ["Canary", "Canary"],
] as const;

export const ControlPlaneNoDeps = Html.component({
  name: "ControlPlane",
  props: Schema.Struct({
    route: ScreenRoute,
    operator: Operator,
    now: Schema.DateTimeUtc,
  }),
  model: Schema.Struct({ signOutFailed: Schema.Boolean }),
  message: ControlPlaneMessage,
  restore: false,
}).make({
  init: () => ({ signOutFailed: false }),
  update: {
    ClickedSignOut: ($) =>
      $.evolve({ signOutFailed: false }).run(SignOut.make()),
    FailedSignOut: ($) => $.evolve({ signOutFailed: true }),
  },
  view: (h, model) => {
    const { route, operator, now } = h.props;
    const signingOut = h.isRunning(SignOut);

    const bar = h.div
      .class(cn("flex h-13 items-center gap-2.5 px-5 max-sm:gap-2 max-sm:px-4"))
      .children(
        h.a
          .class(markVariants())
          .attrs({
            href: href(AdminRoute.Overview({ search: {} })),
            "aria-label": "Durablehooks control plane",
          })
          .children(MarkIcon(h)),
        h.span
          .class(cn("font-semibold tracking-tight max-sm:hidden"))
          .children("Durablehooks"),
        Badge(h, { variant: "solid" }).children("Control plane"),
        h.span.class(cn("flex-1")),
        h.span
          .class(cn("truncate text-muted-foreground max-sm:hidden"))
          .attr("data-slot", "operator")
          .attr("title", "Signed in as this operator")
          .children(operator.email),
        Button(h, {
          variant: "outline",
          size: "sm",
          loading: signingOut,
          onPress: ControlPlaneMessage.ClickedSignOut(),
        }).children(signingOut ? "Signing out…" : "Sign out"),
      );

    const nav = TabNav(h, { label: "Control plane" }).children(
      tabs.map(([tag, label]) =>
        TabNavLink(h, {
          href: href(
            tag === "Overview" ||
              tag === "Workspaces" ||
              tag === "People" ||
              tag === "Log" ||
              tag === "Canary"
              ? AdminRoute[tag]({ search: {} })
              : AdminRoute[tag](),
          ),
          // A workspace, an environment or a person keeps its list's tab.
          current: tabOf(route) === tag,
        })
          .key(tag)
          .children(label),
      ),
    );

    const screen = () => {
      // Keyed by the address without its search, so another tab is a fresh
      // screen and a new page of a list updates the one that is there.
      const key = AdminRoute.printPath(route);
      switch (route._tag) {
        case "Overview":
          return OverviewPage(h, { key, props: { route, now } });
        case "Workspaces":
          return WorkspacesPage(h, { key, props: { route, now } });
        case "Workspace":
          return WorkspacePage(h, { key, props: { route, now } });
        case "Environment":
          return EnvironmentPage(h, { key, props: { route, now } });
        case "People":
          return PeoplePage(h, { key, props: { route, now } });
        case "Person":
          return PersonPage(h, { key, props: { route, now } });
        case "SignUp":
          return SignUpPage(h, { key, props: { now } });
        case "Operators":
          return OperatorsPage(h, { key, props: { now } });
        case "Log":
          return LogPage(h, { key, props: { route, now } });
        case "Canary":
          return CanaryPage(h, { key, props: { route, now } });
        case "CanaryEvent":
          return CanaryEventPage(h, { key, props: { route, now } });
        case "NotFound":
          return Page(h).children(
            State(h, {
              title: "Page not found",
              text: "There is nothing at this address in the control plane.",
              action: h.a
                .class(buttonVariants({ variant: "outline", size: "sm" }))
                .attr("href", href(AdminRoute.Overview({ search: {} })))
                .children("Open the Overview"),
            }),
          );
      }
    };

    return h.div
      .class(cn("min-h-screen bg-background"))
      .children(
        h.header.children(
          bar,
          model.signOutFailed &&
            h.p
              .class(cn("px-5 pb-2 text-right text-xs text-destructive"))
              .attr("role", "alert")
              .children("Signing out did not work. Try again."),
          nav,
        ),
        h.main.children(screen()),
      );
  },
});

export const ControlPlane = ControlPlaneNoDeps.pipe(
  Component.provide(SignOut.layer),
);
