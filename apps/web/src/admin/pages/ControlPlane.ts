/**
 * Everything an operator sees once signed in: the bar across the top that
 * says this is the control plane and whose session it is, the way out, the
 * tabs, and under them the screen the address names.
 *
 * The bar is the dashboard's, with "Control plane" set beside the mark in
 * the solid badge and the operator's address where the dashboard has a
 * workspace, so that nobody mistakes one for the other: this one acts
 * across every tenant.
 *
 * In the bar is the find: whatever an operator pastes (an identifier, a
 * slug, an ingest URL, a key's hint, a fragment of an address) opens the
 * Find screen for it. What is pasted can be an API key's secret, so it is
 * read from the form as `Redacted`, never kept, and read with the same
 * function the server reads it with (`FindQuery.read`) before it goes
 * anywhere: a secret goes nowhere, not into the address and not to the
 * API, and the bar says so. The field is emptied each time.
 */
import * as FindQuery from "@durablehooks/tenancy/domain/FindQuery";
import { Operator } from "@durablehooks/tenancy/domain/Operator";
import { Command, Component, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Redacted, Schema } from "effect";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Button, buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import { InputGroup, InputIcon } from "#ui/input";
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
import { FindPage } from "./find/FindPage.ts";
import { LogPage } from "./log/LogPage.ts";
import { OperatorsPage } from "./operators/OperatorsPage.ts";
import { OverviewPage } from "./overview/OverviewPage.ts";
import { PeoplePage } from "./people/PeoplePage.ts";
import { PersonPage } from "./people/PersonPage.ts";
import { SecretsKeyPage } from "./secrets-key/SecretsKeyPage.ts";
import { SettingsPage } from "./settings/SettingsPage.ts";
import { SignUpPage } from "./signup/SignUpPage.ts";
import { WorkspacePage } from "./workspaces/WorkspacePage.ts";
import { WorkspacesPage } from "./workspaces/WorkspacesPage.ts";

export const ControlPlaneMessage = UiSchema.TaggedEnum({
  ClickedSignOut: {},
  FailedSignOut: {},
  /** What was pasted into the find: it can be a secret, so it is redacted. */
  SubmittedFind: { text: Schema.Redacted(Schema.String) },
  ClickedDismissFindRefusal: {},
});

/** What the bar says when what was pasted holds an API key's secret. */
export const secretRefused =
  "That looks like an API key. Nothing was looked up. Paste the key's hint (its first nine characters) or its identifier instead.";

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
  ["SecretsKey", "Secrets key"],
  ["Log", "Log"],
  ["Canary", "Canary"],
  ["Settings", "Settings"],
] as const;

export const ControlPlaneNoDeps = Html.component({
  name: "ControlPlane",
  props: Schema.Struct({
    route: ScreenRoute,
    operator: Operator,
    now: Schema.DateTimeUtc,
  }),
  model: Schema.Struct({
    signOutFailed: Schema.Boolean,
    /** Whether the last thing pasted into the find was refused as a secret. */
    findRefused: Schema.Boolean,
    /** How many times the find was sent: a new field each time, empty. */
    finds: Schema.Int,
  }),
  message: ControlPlaneMessage,
  restore: false,
}).make({
  init: () => ({ signOutFailed: false, findRefused: false, finds: 0 }),
  update: {
    ClickedSignOut: ($) =>
      $.evolve({ signOutFailed: false }).run(SignOut.make()),
    FailedSignOut: ($) => $.evolve({ signOutFailed: true }),
    SubmittedFind: ($, { text }) => {
      const query = FindQuery.read(Redacted.value(text));
      const cleared = { finds: $.model.finds + 1 };
      // Only what the text was read as goes into the address: of a pasted
      // ingest URL its path to the slug, never its query or a password.
      const q = FindQuery.sent(query);
      if (q === null) {
        return $.evolve({ ...cleared, findRefused: query._tag === "Secret" });
      }
      return $.evolve({ ...cleared, findRefused: false }).run(
        Router.push(AdminRoute, AdminRoute.Find({ search: { q } })).pipe(
          Command.asNoop,
        ),
      );
    },
    ClickedDismissFindRefusal: ($) => $.evolve({ findRefused: false }),
  },
  view: (h, model) => {
    const { route, operator, now } = h.props;
    const signingOut = h.isRunning(SignOut);

    // Keyed by how many times it was sent, so each find starts empty.
    const find = h.form
      .key(`find:${model.finds}`)
      .attrs({ role: "search", "aria-label": "Find" })
      .attr("data-slot", "find-form")
      .class(cn("flex min-w-0 flex-1 justify-center"))
      .on("submit", ({ entries }) =>
        ControlPlaneMessage.SubmittedFind({
          text: Redacted.make(
            entries.find(([name]) => name === "q")?.[1] ?? "",
          ),
        }),
      )
      .children(
        InputGroup(h, { class: cn("h-8 max-w-100 min-w-0") }).children(
          InputIcon(h).children(Icons.Search(h)),
          h.input
            .class(
              cn(
                "min-w-0 flex-1 px-2 text-sm outline-none placeholder:text-faint-foreground",
              ),
            )
            .attrs({
              name: "q",
              type: "search",
              placeholder: "Find an ID, slug, ingest URL, key hint or email",
              "aria-label": "Find",
              "aria-describedby": model.findRefused
                ? "find-refused"
                : undefined,
              autocomplete: "off",
              spellcheck: "false",
            }),
        ),
        // Enter sends it; a reader is told there is a button too.
        h.button.class(cn("sr-only")).attr("type", "submit").children("Find"),
      );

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
        find,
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
        case "SecretsKey":
          return SecretsKeyPage(h, { key, props: {} });
        case "Log":
          return LogPage(h, { key, props: { route, now } });
        case "Canary":
          return CanaryPage(h, { key, props: { route, now } });
        case "CanaryEvent":
          return CanaryEventPage(h, { key, props: { route, now } });
        case "Settings":
          return SettingsPage(h, { key, props: { now } });
        case "Find":
          return FindPage(h, { key, props: { route } });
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

    return h.div.class(cn("min-h-screen bg-background")).children(
      h.header.children(
        bar,
        model.findRefused &&
          h.div
            .class(
              cn("flex items-start justify-center gap-2 px-5 pb-2 max-sm:px-4"),
            )
            .children(
              h.p
                .class(cn("max-w-100 text-xs text-destructive"))
                .attrs({ id: "find-refused", role: "alert" })
                .attr("data-slot", "find-refused")
                .children(secretRefused),
              Button(h, {
                variant: "ghost",
                size: "sm",
                onPress: ControlPlaneMessage.ClickedDismissFindRefusal(),
              }).children("Dismiss"),
            ),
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
