/**
 * Everything an operator sees once signed in, in the frame the dashboard
 * is drawn in (`#ui/sidebar`): the bar across the top that says this is
 * the control plane and holds the find; under it the sidebar with the
 * screens, and whose session it is with the way out at its foot; beside
 * that the screen the address names.
 *
 * The bar is the dashboard's, with "Control plane" set after the mark in
 * the solid badge where the dashboard has its workspace and environment,
 * and the sidebar has the operator's address where the dashboard has an
 * account, so that nobody mistakes one for the other: this one acts across
 * every tenant. Below `md` the bar wraps as the dashboard's does: the mark,
 * the badge and a menu button stay on its first line, the find takes a
 * line of its own, and the sidebar opens under it from the menu button for
 * the address it was opened at (`navOpenAt`), so following any link
 * closes it.
 *
 * In the bar is the find: whatever an operator pastes (an identifier, a
 * slug, an ingest URL, a key's hint, a fragment of an address) opens the
 * Find screen for it. What is pasted can be an API key's secret, so it is
 * read from the form as `Redacted`, never kept, and read with the same
 * function the server reads it with (`FindQuery.read`) before it goes
 * anywhere: a secret goes nowhere, not into the address and not to the
 * API, and the strip says so. The field is emptied each time.
 */
import * as FindQuery from "@durablehooks/tenancy/domain/FindQuery";
import { Operator } from "@durablehooks/tenancy/domain/Operator";
import { Command, Component, Router, UiSchema } from "@effect/ui";
import { Html, HtmlCommand, HtmlSubscription } from "@effect/ui/html";
import { Effect, Layer, Redacted, Schema } from "effect";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Button, buttonVariants } from "#ui/button";
import * as Icons from "#ui/icons";
import { InputGroup, InputIcon } from "#ui/input";
import { MarkIcon, markVariants } from "#ui/logo";
import { Page } from "#ui/page";
import {
  Shell,
  ShellBar,
  shellBarRow,
  ShellBarSlash,
  ShellBarSpacer,
  ShellBody,
  ShellMain,
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarItem,
  SidebarNav,
  SidebarSection,
  SidebarToggle,
  sidebarToggleRef,
} from "#ui/sidebar";
import { State } from "#ui/state";
import { ListPeople } from "../queries/ListPeople.ts";
import { ListWorkspaces } from "../queries/ListWorkspaces.ts";
import { ListWorkspacesUsage } from "../queries/ListWorkspacesUsage.ts";
import { RankWorkspaces } from "../queries/RankWorkspaces.ts";
import { SessionTag } from "../queries/tags.ts";
import { AdminRoute, href, ScreenRoute, sidebarItemOf } from "../routes.ts";
import { SignIn } from "../services/SignIn.ts";
import { CanaryEventPage } from "./canary/CanaryEventPage.ts";
import { CanaryPage } from "./canary/CanaryPage.ts";
import { EnvironmentPage } from "./environments/EnvironmentPage.ts";
import { FindPage } from "./find/FindPage.ts";
import { LogPage } from "./log/LogPage.ts";
import { OperatorsPage } from "./operators/OperatorsPage.ts";
import { GrowthPage } from "./growth/GrowthPage.ts";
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
  /** Pressed the folded sidebar's menu button, on a narrow window. */
  ClickedSidebarToggle: {},
  /** Pressed Escape while the folded sidebar was open. */
  PressedCloseSidebar: {},
});

/** What the strip says when what was pasted holds an API key's secret. */
export const secretRefused =
  "That looks like an API key. Nothing was looked up. Paste the key's hint (its first nine characters) or its identifier.";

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

/** A screen the sidebar lists: one of the lists, or a screen of its own. */
type Screen = NonNullable<ReturnType<typeof sidebarItemOf>>;

/**
 * The sidebar's screens, in groups, in the order an operator works down
 * them: the Overview; the tenants, and who may become one; the service
 * itself. Settings is at the foot, as it is in the dashboard.
 */
export const sections: ReadonlyArray<{
  readonly heading?: string;
  readonly screens: ReadonlyArray<readonly [Screen, string]>;
}> = [
  {
    screens: [
      ["Overview", "Overview"],
      ["Growth", "Growth"],
    ],
  },
  {
    heading: "Directory",
    screens: [
      ["Workspaces", "Workspaces"],
      ["People", "People"],
      ["SignUp", "Sign-up"],
    ],
  },
  {
    heading: "Service",
    screens: [
      ["Canary", "Canary"],
      ["Log", "Log"],
      ["SecretsKey", "Secrets key"],
      ["Operators", "Operators"],
    ],
  },
];

/** Each screen's icon in the sidebar. */
const iconOf = <Msg>(h: Html.H<Msg>, screen: Screen) => {
  switch (screen) {
    case "Growth":
      return Icons.ChartGantt(h);
    case "Overview":
      return Icons.LayoutDashboard(h);
    case "Workspaces":
      return Icons.Building(h, 16);
    case "People":
      return Icons.Users(h, 16);
    case "SignUp":
      return Icons.UserPlus(h);
    case "Canary":
      return Icons.Bird(h);
    case "Log":
      return Icons.History(h, 16);
    case "SecretsKey":
      return Icons.KeyRound(h);
    case "Operators":
      return Icons.ShieldUser(h);
    case "Settings":
      return Icons.SlidersHorizontal(h);
  }
};

/** Where a screen of the sidebar opens: a list with nothing narrowed. */
const screenHref = (screen: Screen): string =>
  href(
    screen === "Overview" ||
      screen === "Workspaces" ||
      screen === "People" ||
      screen === "Log" ||
      screen === "Canary"
      ? AdminRoute[screen]({ search: {} })
      : AdminRoute[screen](),
  );

/** The element the folded sidebar's button opens. */
const contentId = "control-plane-sidebar";

/** The folded bar's menu button, which Escape gives focus back to. */
const ToggleRef = sidebarToggleRef("ControlPlaneSidebarToggle");

const directories = AdminRoute.subset(["People", "Workspaces"]);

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
    /**
     * Where the folded sidebar was opened, on a narrow window: open while
     * that is the address shown, so moving to another screen closes it.
     */
    navOpenAt: Schema.NullOr(Schema.String),
  }),
  message: ControlPlaneMessage,
  restore: false,
}).make({
  init: () => ({
    signOutFailed: false,
    findRefused: false,
    finds: 0,
    navOpenAt: null,
  }),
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
    ClickedSidebarToggle: ($) => {
      const path = AdminRoute.printPath($.props.route);
      return $.evolve({ navOpenAt: $.model.navOpenAt === path ? null : path });
    },
    PressedCloseSidebar: ($) =>
      $.evolve({ navOpenAt: null }).run(
        HtmlCommand.Focus.make({ ref: ToggleRef }).pipe(Command.asNoop),
      ),
  },
  // Escape closes the folded sidebar while it is open.
  subscriptions: ({ model, props }) => [
    // Only the two directories. No account details or operator actions
    // are fetched by moving the pointer over a row.
    Router.prefetch(directories, {
      People: (route) => [Router.page(PeoplePage, { route, now: props.now })],
      Workspaces: (route) => [
        Router.page(WorkspacesPage, { route, now: props.now }),
      ],
    }),
    model.navOpenAt !== null &&
      model.navOpenAt === AdminRoute.printPath(props.route) &&
      HtmlSubscription.shortcuts([
        {
          key: "Escape",
          whileTyping: true,
          message: ControlPlaneMessage.PressedCloseSidebar(),
        },
      ]),
  ],
  view: (h, model) => {
    const { route, operator, now } = h.props;
    const signingOut = h.isRunning(SignOut);

    // Keyed by how many times it was sent, so each find starts empty.
    const find = h.form
      .key(`find:${model.finds}`)
      .attrs({ role: "search", "aria-label": "Find" })
      .attr("data-slot", "find-form")
      .class(cn("min-w-0 md:w-96", shellBarRow))
      .on("submit", ({ entries }) =>
        ControlPlaneMessage.SubmittedFind({
          text: Redacted.make(
            entries.find(([name]) => name === "q")?.[1] ?? "",
          ),
        }),
      )
      .children(
        InputGroup(h, {
          class: cn("h-8 min-w-0 bg-background shadow-none"),
        }).children(
          InputIcon(h).children(Icons.Search(h)),
          h.input
            .class(
              cn(
                "min-w-0 flex-1 px-2 outline-none placeholder:text-faint-foreground",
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

    // A workspace, an environment or a person keeps its list current.
    const current = sidebarItemOf(route);
    const item = (screen: Screen, label: string) =>
      SidebarItem(h, {
        href: screenHref(screen),
        label,
        current: current === screen,
        icon: iconOf(h, screen),
      }).key(screen);

    const open =
      model.navOpenAt !== null &&
      model.navOpenAt === AdminRoute.printPath(route);

    const bar = ShellBar(h).children(
      h.a
        .class(markVariants())
        .attrs({
          href: href(AdminRoute.Overview({ search: {} })),
          "aria-label": "Durablehooks control plane",
        })
        .children(MarkIcon(h)),
      ShellBarSlash(h),
      // A phone keeps only the badge.
      h.span
        .class(cn("px-1 font-semibold tracking-tight max-sm:hidden"))
        .children("Durablehooks"),
      Badge(h, { variant: "solid" }).children("Control plane"),
      ShellBarSpacer(h),
      find,
      SidebarToggle(h, {
        open,
        controls: contentId,
        onPress: ControlPlaneMessage.ClickedSidebarToggle(),
        ref: ToggleRef,
      }),
    );

    const sidebar = Sidebar(h).children(
      SidebarContent(h, { id: contentId, open }).children(
        SidebarNav(h, { label: "Control plane", class: cn("flex-1") }).children(
          sections.map(({ heading, screens }) =>
            SidebarSection(h, { heading })
              .key(heading ?? "start")
              .children(screens.map(([screen, label]) => item(screen, label))),
          ),
          SidebarFooter(h).children(item("Settings", "Settings")),
        ),
        h.div.class(cn("flex flex-col gap-2 px-2")).children(
          h.div
            .class(cn("min-w-0"))
            .children(
              h.div
                .class(cn("text-2xs text-faint-foreground"))
                .children("Signed in as"),
              h.div
                .class(cn("truncate"))
                .attr("data-slot", "operator")
                .attr("title", operator.email)
                .children(operator.email),
            ),
          Button(h, {
            variant: "outline",
            size: "sm",
            loading: signingOut,
            onPress: ControlPlaneMessage.ClickedSignOut(),
          }).children(signingOut ? "Signing out…" : "Sign out"),
          model.signOutFailed &&
            h.p
              .class(cn("text-xs text-destructive"))
              .attr("role", "alert")
              .children("Signing out did not work. Try again."),
        ),
      ),
    );

    const screen = () => {
      // Keyed by the address without its search, so another screen is a
      // fresh one and a new page of a list updates the one that is there.
      const key = AdminRoute.printPath(route);
      switch (route._tag) {
        case "Growth":
          return GrowthPage(h, { key, props: {} });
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
          return CanaryEventPage(h, {
            key,
            props: { route, now, layout: "page" },
          });
        case "Settings":
          return SettingsPage(h, { key, props: { now } });
        case "Find":
          return FindPage(h, { key, props: { route } });
        case "NotFound":
          return Page(h, { width: "full" }).children(
            State(h, {
              title: "Page not found",
              action: h.a
                .class(buttonVariants({ variant: "outline", size: "sm" }))
                .attr("href", href(AdminRoute.Overview({ search: {} })))
                .children("Open the Overview"),
            }),
          );
      }
    };

    return Shell(h).children(
      bar,
      ShellBody(h).children(
        sidebar,
        ShellMain(h).children(
          model.findRefused &&
            h.div
              .class(cn("flex items-start gap-2 px-8 pt-2 max-md:px-4"))
              .children(
                h.p
                  .class(cn("max-w-md text-xs text-destructive"))
                  .attrs({ id: "find-refused", role: "alert" })
                  .attr("data-slot", "find-refused")
                  .children(secretRefused),
                Button(h, {
                  variant: "ghost",
                  size: "sm",
                  onPress: ControlPlaneMessage.ClickedDismissFindRefusal(),
                }).children("Dismiss"),
              ),
          h.main.children(screen()),
        ),
      ),
    );
  },
});

export const ControlPlane = ControlPlaneNoDeps.pipe(
  Component.provide([
    SignOut.layer,
    ListPeople.layer,
    ListWorkspaces.layer,
    ListWorkspacesUsage.layer,
    RankWorkspaces.layer,
  ]),
);
