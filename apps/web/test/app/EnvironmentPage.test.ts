/**
 * The chrome of an environment: the screen that finds the environment and
 * draws the sidebar's links to its screens and the strip's "Live", and the
 * frame around it (`EnvironmentShell`), whose sidebar switches workspaces
 * and environments and signs out, whose strip finds a request by its
 * identifier, and which folds on a narrow window behind a button.
 *
 * The count on a recovery shortcut is of what is failed now, so a failed
 * delivery replayed and delivered leaves it, and the sidebar agrees with
 * the failed list it leads to. An environment an operator suspended says
 * so above every screen, and nothing is said of one that is not.
 *
 * The page holds the environment's watcher once it knows the environment
 * is the person's, keeps how fresh it says the screens are, and turns
 * what it says into reads of what a change touched. The environment menu
 * groups what is hosted apart from what a machine has linked, and says
 * of a linked one whether its machine is online, or when it last
 * connected.
 */
import { describe, expect } from "bun:test";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { Component, Query, Router, Subscription } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { HtmlCommand } from "@effect/ui/html";
import { Locator, Story } from "@effect/ui/testing";
import { Effect } from "effect";
import {
  EnvironmentShellMessage,
  EnvironmentShellNoDeps,
  FindRequest,
  SignOut,
} from "../../src/app/components/EnvironmentShell.ts";
import { Viewer } from "../../src/app/domain/Viewer.ts";
import * as WatchRules from "../../src/app/domain/WatchRules.ts";
import {
  EnvironmentPageMessage,
  EnvironmentPageNoDeps,
  AwaitFirstReads,
  OpenScreens,
  ReadAgain,
} from "../../src/app/pages/EnvironmentPage.ts";
import { CountDeliveries } from "../../src/app/queries/CountDeliveries.ts";
import { GetPresence } from "../../src/app/queries/GetPresence.ts";
import { GetRequest } from "../../src/app/queries/GetRequest.ts";
import { GetRouting } from "../../src/app/queries/GetRouting.ts";
import { GetTimeline } from "../../src/app/queries/GetTimeline.ts";
import { GetSources } from "../../src/app/queries/GetSources.ts";
import { ListSecrets } from "../../src/app/queries/ListSecrets.ts";
import { ListIssues, liveArgs } from "../../src/app/queries/ListIssues.ts";
import { ListPlaces } from "../../src/app/queries/ListPlaces.ts";
import { ListRequests } from "../../src/app/queries/ListRequests.ts";
import { AppRoute, type EnvironmentRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import {
  delivery,
  deliveryId,
  environment,
  environmentId,
  now,
  presence,
  requestId,
  signedIn,
  workspace,
  noIssues,
  issue,
  issues,
} from "./fixtures.ts";

const addresses = {
  ingest: "https://in.acme.test",
  api: "https://api.acme.test",
};
const production = environment();
const staging = environment({
  id: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TD",
  slug: "s7d2kq0vx9ab",
  name: "staging",
});
const places = [
  { workspace: workspace(), environments: [production, staging] },
  { workspace: workspace("ws_2", "Side project"), environments: [] },
];

/** One delivery delivered, ever: setting up is done, and Get started gone. */
const setUp = { items: [delivery(1, { status: "delivered" })], next: null };

/** The page with its screens shown, as once the watcher cleared them. */
const shown = <M extends { readonly open: boolean }>(model: M): M => ({
  ...model,
  open: true,
});

describe("EnvironmentPage", () => {
  // Its screens shown: the watcher has cleared them to read.
  const open = (viewer: Viewer = signedIn) =>
    Effect.map(
      HtmlScene.make(EnvironmentPageNoDeps, {
        route: AppRoute.Overview({ params: { environmentId } }),
        viewer,
        now,
      }),
      (s) => s.given(shown),
    );

  const none = { count: 0, more: false };

  it.effect("shows a source's screen under Endpoints in the sidebar", () =>
    Effect.gen(function* () {
      const s = (yield* HtmlScene.make(EnvironmentPageNoDeps, {
        route: AppRoute.Source({ params: { environmentId, source: "stripe" } }),
        viewer: signedIn,
        now,
      })).given(shown);
      s.loaded("addresses", addresses)
        .loaded("places", places)
        .loaded("failed", { count: 0, more: false })
        .loaded("issues", noIssues)
        .loaded("delivered", setUp);
      s.expect(HtmlLocator.role("link", { name: "Endpoints" })).toHaveAttribute(
        "aria-current",
        "page",
      );
    }),
  );

  describe("Get started in the sidebar", () => {
    const atSetup = Effect.map(
      HtmlScene.make(EnvironmentPageNoDeps, {
        route: AppRoute.Setup({ params: { environmentId } }),
        viewer: signedIn,
        now,
      }),
      (s) =>
        s
          .given(shown)
          .loaded("addresses", addresses)
          .loaded("places", places)
          .loaded("failed", none)
          .loaded("issues", noIssues),
    );

    it.effect("is current on its screen, until a delivery is delivered", () =>
      Effect.gen(function* () {
        const s = (yield* atSetup).loaded("delivered", {
          items: [],
          next: null,
        });
        expect(
          s.queryInfo.find(({ name }) => name === "delivered")?.args,
        ).toEqual({
          environmentId,
          since: "all",
          limit: 1,
          status: "delivered",
        });
        s.expect(
          HtmlLocator.role("link", { name: "Get started" }),
        ).toHaveAttributes({
          href: `/env/${environmentId}/setup`,
          "aria-current": "page",
        });
        s.expect(
          HtmlLocator.role("link", { name: "Settings" }),
        ).toHaveAttribute("aria-current", false);
      }),
    );

    it.effect("is gone once one is, and its screen is under Settings", () =>
      Effect.gen(function* () {
        const s = (yield* atSetup).loaded("delivered", setUp);
        s.expect(
          HtmlLocator.role("link", { name: "Get started" }),
        ).toBeAbsent();
        s.expect(
          HtmlLocator.role("link", { name: "Settings" }),
        ).toHaveAttribute("aria-current", "page");
      }),
    );

    it.effect("is not drawn before it is known", () =>
      Effect.gen(function* () {
        const s = (yield* atSetup).keepPending("delivered");
        s.expect(
          HtmlLocator.role("link", { name: "Get started" }),
        ).toBeAbsent();
      }),
    );
  });

  it.effect(
    "draws the screens in the sidebar, Settings at its foot, and marks the one shown",
    () =>
      Effect.gen(function* () {
        const s = (yield* HtmlScene.make(EnvironmentPageNoDeps, {
          route: AppRoute.Settings({ params: { environmentId } }),
          viewer: signedIn,
          now,
        })).given(shown);
        s.loaded("addresses", addresses)
          .loaded("places", places)
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);

        // Activity opens at the address
        // every link to the list already made keeps.
        for (const [name, path] of [
          ["Activity", "/requests"],
          ["Sending", "/requests?origin=outgoing"],
          ["Overview", ""],
          ["Endpoints", "/connections"],
        ] as const) {
          s.expect(HtmlLocator.role("link", { name })).toHaveAttributes({
            href: `/env/${environmentId}${path}`,
            "aria-current": false,
          });
        }
        s.expect(
          HtmlLocator.role("link", { name: "Settings" }),
        ).toHaveAttributes({
          href: `/env/${environmentId}/settings`,
          "aria-current": "page",
        });
      }),
  );

  it.effect(
    "says Live in the strip over the screens a change reaches, and what is true otherwise",
    () =>
      Effect.gen(function* () {
        const at = (
          route: EnvironmentRoute,
          freshness: WatchRules.Freshness = "live",
        ) =>
          Effect.map(
            HtmlScene.make(EnvironmentPageNoDeps, {
              route,
              viewer: signedIn,
              now,
            }),
            (s) =>
              s
                .given((model) => ({ ...model, open: true, freshness }))
                .loaded("addresses", addresses)
                .loaded("places", places)
                .loaded("failed", none)
                .loaded("issues", noIssues)
                .loaded("delivered", setUp),
          );
        const params = { environmentId };

        const pushed = yield* at(AppRoute.Overview({ params }));
        pushed
          .expect(Locator.attr("data-live", "true"))
          .toHaveAttribute("aria-live", "polite");
        pushed.expect(Locator.text("Live")).toExist();

        const polled = yield* at(AppRoute.Overview({ params }), "polling");
        polled.expect(Locator.text("Live")).toBeAbsent();
        polled
          .expect(Locator.attr("data-live", "false"))
          .toHaveText("Refreshing every 5s");

        const outdated = yield* at(AppRoute.Overview({ params }), "reload");
        outdated
          .expect(Locator.attr("data-live", "false"))
          .toHaveText("Refreshing every 5s · Reload for live");

        const newest = yield* at(AppRoute.Requests({ params }));
        newest.expect(Locator.text("Live")).toExist();

        // Connections and a source's page read health a change reaches.
        for (const route of [
          AppRoute.Connections({ params }),
          AppRoute.Source({ params: { environmentId, source: "stripe" } }),
        ]) {
          const s = yield* at(route);
          s.expect(Locator.text("Live")).toExist();
        }

        // An older page of a list is not kept up to date, one thing's page
        // says nothing of it, and Settings reads nothing a change carries.
        for (const route of [
          AppRoute.Requests({ params, search: { before: requestId(1) } }),
          AppRoute.Deliveries({ params, search: { before: deliveryId(1) } }),
          AppRoute.Request({
            params: { environmentId, requestId: requestId(1) },
          }),
          AppRoute.Settings({ params }),
        ]) {
          const s = yield* at(route);
          s.expect(Locator.attr("data-live")).toBeAbsent();
        }
      }),
  );

  it.effect(
    "counts the issues open or acknowledged now beside Issues, and none once they are resolved",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("addresses", addresses)
          .loaded("places", places)
          .loaded("failed", none)
          .loaded(
            "issues",
            issues(
              issue(1),
              issue(2, { state: "acknowledged" }),
              issue(3, { state: "resolved" }),
            ),
          );

        s.expect(
          HtmlLocator.role("link", { name: "Issues 2 open" }),
        ).toHaveAttribute("href", `/env/${environmentId}/issues`);
        s.expect(Locator.attr("data-slot", "issues-badge")).toHaveText(
          "2 open",
        );

        s.loaded("issues", {
          items: [],
          next: null,
          live: { count: 100, more: true },
        });
        s.expect(
          HtmlLocator.role("link", { name: "Issues 100+ open" }),
        ).toExist();

        s.loaded("issues", noIssues).loaded("delivered", setUp);
        s.expect(HtmlLocator.role("link", { name: "Issues" })).toExist();
        s.expect(Locator.attr("data-slot", "issues-badge")).toBeAbsent();
      }),
  );

  it.effect("counts the deliveries failed now on a recovery shortcut", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("addresses", addresses)
        .loaded("places", places)
        .loaded("failed", { count: 40, more: false })
        .loaded("issues", noIssues)
        .loaded("delivered", setUp);

      // The count has a space of its own, so a screen reader does not
      // hear "Deliveries40 failed".
      s.expect(
        HtmlLocator.role("link", { name: "Deliveries 40 failed" }),
      ).toHaveAttribute(
        "href",
        `/env/${environmentId}/deliveries?status=failed`,
      );
      s.expect(HtmlLocator.role("link", { name: "Overview" })).toHaveAttribute(
        "aria-current",
        "page",
      );

      // Past the count's cap, it does not claim a number it does not know.
      s.loaded("failed", { count: 100, more: true })
        .loaded("issues", noIssues)
        .loaded("delivered", setUp);
      s.expect(
        HtmlLocator.role("link", { name: "Deliveries 100+ failed" }),
      ).toExist();

      // Replayed and delivered, they are no longer failed.
      s.loaded("failed", none)
        .loaded("issues", noIssues)
        .loaded("delivered", setUp);
      s.expect(HtmlLocator.role("link", { name: "Deliveries" })).toBeAbsent();
      s.expect(Locator.text("failed")).toBeAbsent();
    }),
  );

  it.effect("names no count before it is read, or when nothing failed", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("addresses", addresses).loaded("places", places);
      s.expect(HtmlLocator.role("link", { name: "Deliveries" })).toBeAbsent();

      s.loaded("failed", none)
        .loaded("issues", noIssues)
        .loaded("delivered", setUp);

      s.expect(HtmlLocator.role("link", { name: "Deliveries" })).toBeAbsent();
      s.expect(Locator.text("failed")).toBeAbsent();
    }),
  );

  it.effect("says so when the environment is not among the person's", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("addresses", addresses)
        .loaded("places", [places[1]!])
        .loaded("failed", none)
        .loaded("issues", noIssues)
        .loaded("delivered", setUp);

      s.expect(HtmlLocator.role("alert")).toHaveText(/No such environment/);
      s.expect(
        HtmlLocator.role("link", { name: "Open your environment" }),
      ).toHaveAttribute("href", "/");
    }),
  );

  it.effect("says why, when the workspaces could not be read", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("addresses", addresses)
        .loadFailed(
          "places",
          new Failure({ reason: "forbidden", message: "Not yours." }),
        )
        .loaded("failed", none)
        .loaded("issues", noIssues)
        .loaded("delivered", setUp);

      s.expect(HtmlLocator.role("alert")).toHaveText(/You do not have access/);
    }),
  );

  it.effect(
    "says, above every screen, that a suspended environment is suspended and what that means",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("addresses", addresses)
          .loaded("places", [
            {
              workspace: workspace(),
              environments: [
                environment({ suspendedAt: "2026-11-27T10:00:00.000Z" }),
              ],
            },
          ])
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);

        s.expect(Locator.attr("data-slot", "suspended-banner")).toHaveText(
          /This environment is suspended.*Not receiving webhooks or sending deliveries.*Contact support/,
        );
        s.expect(HtmlLocator.role("status")).toHaveText(
          /This environment is suspended/,
        );
      }),
  );

  it.effect("says nothing of it on an environment that is not suspended", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("addresses", addresses)
        .loaded("places", places)
        .loaded("failed", none)
        .loaded("issues", noIssues)
        .loaded("delivered", setUp);

      s.expect(Locator.attr("data-slot", "suspended-banner")).toBeAbsent();
      s.expect(Locator.text("suspended")).toBeAbsent();
    }),
  );

  it.effect("with sign-in off, looks nothing up", () =>
    Effect.gen(function* () {
      const s = yield* open(Viewer.Local());
      s.loaded("addresses", addresses)
        .loaded("failed", none)
        .loaded("issues", noIssues)
        .loaded("delivered", setUp);

      s.expect(Locator.text("No such environment")).toBeAbsent();
      s.expect(Locator.text("Loading…")).toBeAbsent();
    }),
  );
});

describe("EnvironmentShell", () => {
  const props = {
    environmentId,
    viewer: signedIn,
    places,
    now,
    held: false,
    path: "/env",
  };

  it.effect("names the workspace and the environment, with their menus", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EnvironmentShellNoDeps, props);
      s.keepPending("presence");

      s.expect(
        HtmlLocator.role("button", { name: "Workspace: Acme" }),
      ).toExist();
      s.expect(
        HtmlLocator.role("button", { name: "Environment: production" }),
      ).toExist();
      // The account at the foot: the person's initials and name.
      s.expect(
        HtmlLocator.role("button", { name: "Account: mara@acme.test" }),
      ).toHaveText(/^ML.*Mara/);
      // Docs opens in a tab of its own, and says so.
      s.expect(
        HtmlLocator.role("link", { name: "Docs (opens in a new tab)" }),
      ).toHaveAttribute("target", "_blank");
      s.expect(Locator.text("Sign-in off")).toBeAbsent();
    }),
  );

  it.effect("with sign-in off, names the local environment and no more", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EnvironmentShellNoDeps, {
        environmentId: EnvironmentId.local,
        viewer: Viewer.Local(),
        places: [],
        now,
        held: false,
        path: "/env",
      });
      s.keepPending("presence");

      // That sign-in is off is said on hover, and in Settings.
      s.expect(Locator.attr("data-slot", "stack-environment")).toHaveText(
        "local",
      );
      s.expect(Locator.attr("data-slot", "stack-environment")).toHaveAttribute(
        "title",
        "Sign-in off",
      );
      s.expect(Locator.text("Sign-in off")).toBeAbsent();
      s.expect(HtmlLocator.role("button", { name: /Workspace/ })).toBeAbsent();
      s.expect(HtmlLocator.role("button", { name: /Account/ })).toBeAbsent();
    }),
  );

  it.effect(
    "folds behind a button on a narrow window, which says whether it is open, and closes on another screen",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(EnvironmentShellNoDeps, props);
        story.keepPending("presence");
        story.send(EnvironmentShellMessage.ClickedSidebarToggle());
        expect(story.model.navOpenAt).toBe("/env");
        story.send(EnvironmentShellMessage.ClickedSidebarToggle());
        expect(story.model.navOpenAt).toBeNull();

        const toggle = HtmlLocator.role("button", { name: "Menu" });
        const shut = yield* HtmlScene.make(EnvironmentShellNoDeps, props);
        shut.keepPending("presence");
        shut.expect(toggle).toHaveAttributes({
          "aria-expanded": "false",
          "aria-controls": "environment-sidebar",
        });
        shut.click(toggle);
        shut.expect(toggle).toHaveAttribute("aria-expanded", "true");

        // Opened at one address, it is shut at the next: following a link
        // in it closes it.
        const moved = yield* HtmlScene.make(EnvironmentShellNoDeps, {
          ...props,
          path: `/env/${environmentId}/requests`,
        });
        moved.given({
          menu: null,
          findError: null,
          localError: null,
          navOpenAt: "/env",
        });
        moved.keepPending("presence");
        moved.expect(toggle).toHaveAttribute("aria-expanded", "false");
      }),
  );

  it.effect(
    "finds the request a request's identifier names, beside the list",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(EnvironmentShellNoDeps, props);
        story.keepPending("presence");
        story
          .send(
            EnvironmentShellMessage.SubmittedFind({
              text: `  ${requestId(1)} `,
            }),
          )
          .expectExact(FindRequest);
        expect(story.pending[0]?.command.args).toEqual({
          environmentId,
          id: requestId(1),
        });
        story
          .resolve(
            FindRequest,
            EnvironmentShellMessage.SucceededFind({ requestId: requestId(1) }),
          )
          .expectExact(Router.Push);
        expect(story.pending[0]?.command.args).toMatchObject({
          route: AppRoute.Requests({
            params: { environmentId },
            search: { request: requestId(1) },
          }),
        });
        story.resolve(Router.Push, "navigated");
        expect(story.model.findError).toBeNull();
      }),
  );

  it.effect("asks the API about a delivery's, and says what it found", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(EnvironmentShellNoDeps, props);
      story.keepPending("presence");
      story
        .send(EnvironmentShellMessage.SubmittedFind({ text: deliveryId(2) }))
        .expectExact(FindRequest);
      expect(story.pending[0]?.command.args).toMatchObject({
        id: deliveryId(2),
      });
      story.resolve(
        FindRequest,
        EnvironmentShellMessage.FailedFind({
          message: "No delivery with that identifier in this environment.",
        }),
      );
      expect(story.model.findError).toBe(
        "No delivery with that identifier in this environment.",
      );
    }),
  );

  it.effect(
    "opens Requests searching for anything else, keeping what narrows the list shown",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(EnvironmentShellNoDeps, props);
        story.keepPending("presence");
        story
          .send(
            EnvironmentShellMessage.SubmittedFind({
              text: "  type:invoice.paid acme ",
            }),
          )
          .expectExact(Router.Push);
        expect(story.pending[0]?.command.args).toMatchObject({
          route: AppRoute.Requests({
            params: { environmentId },
            search: { q: "type:invoice.paid acme" },
          }),
        });
        story.resolve(Router.Push, "navigated");

        // On Requests, its filters stay; its search, page and panel go.
        const listed = yield* Story.make(EnvironmentShellNoDeps, {
          ...props,
          requests: AppRoute.Requests({
            params: { environmentId },
            search: {
              source: "stripe",
              q: "old",
              before: requestId(9),
              request: requestId(8),
            },
          }),
        });
        listed.keepPending("presence");
        listed.send(EnvironmentShellMessage.SubmittedFind({ text: "new" }));
        expect(listed.pending[0]?.command.args).toMatchObject({
          route: {
            search: {
              source: "stripe",
              q: "new",
              before: undefined,
              request: undefined,
            },
          },
        });
        listed.resolve(Router.Push, "navigated");

        // An empty box is not a question: it clears what was said.
        story.send(EnvironmentShellMessage.SubmittedFind({ text: "   " }));
        story.expectNone();
        expect(story.model.findError).toBeNull();
      }),
  );

  it.effect("reads the box when it is submitted, and ⌘K focuses it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EnvironmentShellNoDeps, props);
      s.keepPending("presence");
      s.expect(
        HtmlLocator.role("searchbox", {
          name: "Search requests, bodies and headers",
        }),
      ).toHaveAttribute("aria-keyshortcuts", "Meta+K Control+K");
      s.fire(HtmlLocator.role("search"), "submit", {
        entries: [["id", "status:paid"]],
      });
      s.expectExact(Router.Push);
      s.resolve(Router.Push, "navigated");

      // From anywhere, a field included, and with either key.
      s.fireDocument("keydown", { key: "k", meta: true, editable: true })
        .expectDefaultPrevented()
        .expectExact(HtmlCommand.Focus);
      expect(s.pending[0]?.command.args).toMatchObject({
        ref: { key: "StripSearch" },
      });
      s.resolve(HtmlCommand.Focus, { found: true });
      s.fireDocument("keydown", { key: "k", ctrl: true }).expectExact(
        HtmlCommand.Focus,
      );
      s.resolve(HtmlCommand.Focus, { found: true });
      // A plain k is not it.
      s.fireDocument("keydown", { key: "k" }).expectIgnored();
    }),
  );

  it.effect(
    "over Activity the bar has no search and leaves ⌘K to the list's own",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EnvironmentShellNoDeps, {
          ...props,
          requests: AppRoute.Requests({ params: { environmentId } }),
        });
        s.keepPending("presence");
        s.expect(HtmlLocator.role("searchbox")).toBeAbsent();
        s.fireDocument("keydown", { key: "k", meta: true }).expectIgnored();
        // The mark opens the environment's webhooks, as the dashboard does.
        s.expect(
          HtmlLocator.role("link", { name: "Activity" }),
        ).toHaveAttribute("href", `/env/${environmentId}/requests`);
      }),
  );

  it.effect(
    "a keyboard's first stop skips to the screen, past the bar and the sidebar",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EnvironmentShellNoDeps, props);
        s.keepPending("presence");
        s.expect(Locator.tag("main")).toHaveAttribute("tabindex", "-1");
        s.click(HtmlLocator.role("button", { name: "Skip to content" }));
        s.expectExact(HtmlCommand.Focus);
        expect(s.pending[0]?.command.args).toMatchObject({
          ref: { key: "EnvironmentMain" },
        });
        s.resolve(HtmlCommand.Focus, { found: true });
      }),
  );

  it.effect("keeps one menu open at a time, and signs out", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(EnvironmentShellNoDeps, props);
      story.keepPending("presence");
      story.send(
        EnvironmentShellMessage.RequestedOpenMenu({ menu: "workspaces" }),
      );
      story.send(
        EnvironmentShellMessage.RequestedOpenMenu({ menu: "environments" }),
      );
      // The first menu's close comes after the second has opened.
      story.send(
        EnvironmentShellMessage.RequestedCloseMenu({ menu: "workspaces" }),
      );
      expect(story.model.menu).toBe("environments");

      story.send(EnvironmentShellMessage.ClickedSignOut()).expectExact(SignOut);
      story.resolve(SignOut, EnvironmentShellMessage.FailedSignOut());
    }),
  );
});

describe("EnvironmentPage, watching the environment", () => {
  const watch = Subscription.keyOf("watch", environmentId);
  const drawn = Subscription.keyOf("drawn", environmentId);
  const none = { count: 0, more: false };

  /** Mounted, its screens held for the watcher. */
  const mounted = (
    viewer: Viewer = signedIn,
    route: EnvironmentRoute = AppRoute.Requests({ params: { environmentId } }),
  ) => Story.make(EnvironmentPageNoDeps, { route, viewer, now });

  /** Its screens shown: the watcher has cleared them to read. */
  const open = (viewer: Viewer = signedIn) =>
    Effect.map(mounted(viewer), (story) => story.given(shown));

  it.effect(
    "holds the screens, the count and presence, until the watcher clears them to read, then shows them with everything stale, read once",
    () =>
      Effect.gen(function* () {
        const story = yield* mounted(Viewer.Local());
        story.loaded("addresses", addresses);
        // Nothing of the environment is read before the stream begins.
        expect(
          story.queryInfo.find(({ name }) => name === "failed")?.args,
        ).toBeUndefined();
        expect(story.model.open).toBe(false);

        story
          .subscription(
            watch,
            EnvironmentPageMessage.ChangedFreshness({ freshness: "live" }),
          )
          .subscription(watch, EnvironmentPageMessage.ClearedToRead())
          .expectExact(OpenScreens);
        // Still held: what the cache kept is marked stale first, while
        // nothing shows it, so showing it reads it once.
        expect(story.model.open).toBe(false);
        const opening = story.pending[0]!.command;
        const list = { environmentId, since: "24h" } as const;
        for (const [query, args] of [
          [ListRequests, list],
          [CountDeliveries, { ...list, status: "failed" }],
          [GetRouting, { environmentId }],
          [GetSources, { environmentId }],
          [GetRequest, { environmentId, requestId: requestId(1) }],
          [GetTimeline, { environmentId, requestId: requestId(1) }],
          [GetPresence, { environmentId }],
          [ListPlaces, {}],
          [ListIssues, liveArgs(environmentId)],
        ] as const) {
          expect(Query.invalidatesEntry(opening, query, args as never)).toBe(
            true,
          );
        }
        story.resolve(OpenScreens, EnvironmentPageMessage.OpenedScreens());
        expect(story.model.open).toBe(true);
        // The screens and the count read now, as they are shown, and those
        // first reads are a read under way; nothing asks to read them a
        // second time.
        // Drawn once the addresses have answered, as they have here: the
        // first reads' window starts with them.
        story.keepPending("failed");
        story.keepPending("issues").keepPending("delivered");
        story
          .subscription(drawn, EnvironmentPageMessage.DrewScreens())
          .expectExact(AwaitFirstReads);
        expect(story.model.reading).toBe(true);
        story.keepPending(AwaitFirstReads);
        story
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
        story.resolve(
          AwaitFirstReads,
          EnvironmentPageMessage.FinishedReading(),
        );
        story.expectNone();
        expect(story.model.reading).toBe(false);
      }),
  );

  it.effect(
    "the first reads' window starts when the screens are drawn, which waits for the addresses, not when they open",
    () =>
      Effect.gen(function* () {
        const story = yield* mounted(Viewer.Local());
        story.keepPending("addresses");
        story
          .subscription(watch, EnvironmentPageMessage.ClearedToRead())
          .expectExact(OpenScreens);
        story.resolve(OpenScreens, EnvironmentPageMessage.OpenedScreens());
        // Open, and under way, but nothing is drawn while the API has not
        // said where ingest is: no window yet, however long that takes.
        expect(story.model).toMatchObject({ open: true, reading: true });
        expect(story.subscriptions).not.toContain(drawn);
        story.expectNone();

        story.loaded("addresses", addresses);
        expect(story.subscriptions).toContain(drawn);
        story.keepPending("failed");
        story.keepPending("issues").keepPending("delivered");
        story
          .subscription(drawn, EnvironmentPageMessage.DrewScreens())
          .expectExact(AwaitFirstReads);
        story
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
        story.resolve(
          AwaitFirstReads,
          EnvironmentPageMessage.FinishedReading(),
        );
        story.expectNone();
        expect(story.model.reading).toBe(false);
      }),
  );

  it.effect(
    "a change pushed while the screens' first reads are under way waits for them, and is read after",
    () =>
      Effect.gen(function* () {
        const story = yield* mounted(Viewer.Local());
        story.loaded("addresses", addresses);
        story
          .subscription(watch, EnvironmentPageMessage.ClearedToRead())
          .expectExact(OpenScreens);
        story.resolve(OpenScreens, EnvironmentPageMessage.OpenedScreens());
        // Drawn once the addresses have answered, as they have here: the
        // first reads' window starts with them.
        story.keepPending("failed");
        story.keepPending("issues").keepPending("delivered");
        story
          .subscription(drawn, EnvironmentPageMessage.DrewScreens())
          .expectExact(AwaitFirstReads);

        // Asking now would restart the first reads in flight: it waits.
        const asked = { ...WatchRules.nothing, deliveries: true };
        story.keepPending(AwaitFirstReads);
        story.subscription(watch, EnvironmentPageMessage.HeardChanges(asked));
        expect(story.pending).toHaveLength(1);
        expect(story.model.owed).toEqual(asked);

        story
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
        story.resolve(
          AwaitFirstReads,
          EnvironmentPageMessage.FinishedReading(),
        );
        story.expectExact(ReadAgain);
        expect(story.pending[0]!.command.args).toEqual({
          environmentId,
          ...asked,
        });
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        story
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
        expect(story.model.reading).toBe(false);
      }),
  );

  it.effect("shows Loading, not a screen, while it holds them", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EnvironmentPageNoDeps, {
        route: AppRoute.Requests({ params: { environmentId } }),
        viewer: Viewer.Local(),
        now,
      });
      s.loaded("addresses", addresses);
      s.expect(Locator.text("Loading…")).toExist();
      s.expect(HtmlLocator.role("link", { name: "Activity" })).toExist();
    }),
  );

  it.effect(
    "cleared to read again while shown, by a watch begun anew, reads everything once",
    () =>
      Effect.gen(function* () {
        const story = yield* open(Viewer.Local());
        story
          .loaded("addresses", addresses)
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
        story
          .subscription(watch, EnvironmentPageMessage.ClearedToRead())
          .expectExact(ReadAgain);
        expect(story.pending[0]!.command.args).toEqual({
          environmentId,
          ...WatchRules.everything,
        });
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        story
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
        expect(story.model.reading).toBe(false);
      }),
  );

  it.effect(
    "a change about one request reads that request's page and no other's",
    () =>
      Effect.gen(function* () {
        const story = yield* open(Viewer.Local());
        story
          .loaded("addresses", addresses)
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
        story
          .subscription(
            watch,
            EnvironmentPageMessage.HeardChanges({
              ...WatchRules.nothing,
              deliveries: true,
              requests: [requestId(1)],
            }),
          )
          .expectExact(ReadAgain);
        const read = story.pending[0]!.command;
        const own = (n: number) => ({ environmentId, requestId: requestId(n) });
        expect(Query.invalidatesEntry(read, GetTimeline, own(1))).toBe(true);
        expect(Query.invalidatesEntry(read, GetTimeline, own(2))).toBe(false);
        // The lists and counts still are.
        expect(
          Query.invalidatesEntry(read, ListRequests, {
            environmentId,
            since: "24h",
          }),
        ).toBe(true);
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        story
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);

        // One that cannot say whose reads every request's page.
        story
          .subscription(
            watch,
            EnvironmentPageMessage.HeardChanges({
              ...WatchRules.nothing,
              deliveries: true,
              requests: "all",
            }),
          )
          .expectExact(ReadAgain);
        expect(
          Query.invalidatesEntry(
            story.pending[0]!.command,
            GetTimeline,
            own(2),
          ),
        ).toBe(true);
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        story
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
      }),
  );

  it.effect(
    "watches only once the environment is found to be the person's",
    () =>
      Effect.gen(function* () {
        const story = yield* open();
        story
          .loaded("addresses", addresses)
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
        expect(() =>
          story.subscription(
            watch,
            EnvironmentPageMessage.ChangedFreshness({ freshness: "live" }),
          ),
        ).toThrow();

        story.loaded("places", places);
        story.subscription(
          watch,
          EnvironmentPageMessage.ChangedFreshness({ freshness: "live" }),
        );
        expect(story.model.freshness).toBe("live");
      }),
  );

  it.effect("never watches an environment that is not the person's", () =>
    Effect.gen(function* () {
      const story = yield* open();
      story
        .loaded("addresses", addresses)
        .loaded("failed", none)
        .loaded("issues", noIssues)
        .loaded("delivered", setUp)
        .loaded("places", [places[1]!]);
      expect(() =>
        story.subscription(
          watch,
          EnvironmentPageMessage.ChangedFreshness({ freshness: "live" }),
        ),
      ).toThrow();
    }),
  );

  it.effect(
    "with sign-in off, watches at once, and keeps how fresh the screens are",
    () =>
      Effect.gen(function* () {
        const story = yield* open(Viewer.Local());
        story
          .loaded("addresses", addresses)
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
        // Asking, until the socket says otherwise.
        expect(story.model.freshness).toBe("polling");

        story.subscription(
          watch,
          EnvironmentPageMessage.ChangedFreshness({ freshness: "live" }),
        );
        expect(story.model.freshness).toBe("live");
        story.subscription(
          watch,
          EnvironmentPageMessage.ChangedFreshness({ freshness: "polling" }),
        );
        expect(story.model.freshness).toBe("polling");
        story.subscription(
          watch,
          EnvironmentPageMessage.ChangedFreshness({ freshness: "reload" }),
        );
        expect(story.model.freshness).toBe("reload");
      }),
  );

  it.effect("reads again what a change touched, and only that", () =>
    Effect.gen(function* () {
      const story = yield* open(Viewer.Local());
      story
        .loaded("addresses", addresses)
        .loaded("failed", none)
        .loaded("issues", noIssues)
        .loaded("delivered", setUp);

      story
        .subscription(
          watch,
          EnvironmentPageMessage.HeardChanges({
            deliveries: true,
            routing: false,
            presence: false,
            verification: false,
            issues: false,
            requests: [],
          }),
        )
        .expectExact(ReadAgain);
      const deliveries = story.pending[0]!.command;
      expect(deliveries.args).toEqual({
        environmentId,
        deliveries: true,
        routing: false,
        presence: false,
        verification: false,
        issues: false,
        requests: [],
      });
      const list = { environmentId, since: "24h" } as const;
      expect(Query.invalidatesEntry(deliveries, ListRequests, list)).toBe(true);
      expect(
        Query.invalidatesEntry(deliveries, CountDeliveries, {
          ...list,
          status: "failed",
        }),
      ).toBe(true);
      expect(
        Query.invalidatesEntry(deliveries, GetRouting, { environmentId }),
      ).toBe(false);
      // It is answered once what it invalidated here has been read: the
      // count beside the Deliveries tab is this page's own.
      story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
      expect(story.model.reading).toBe(true);
      story
        .loaded("failed", none)
        .loaded("issues", noIssues)
        .loaded("delivered", setUp);
      expect(story.model.reading).toBe(false);

      story
        .subscription(
          watch,
          EnvironmentPageMessage.TickedPoll({
            deliveries: false,
            routing: true,
            presence: false,
            verification: false,
            issues: false,
            requests: [],
          }),
        )
        .expectExact(ReadAgain);
      const routing = story.pending[0]!.command;
      expect(
        Query.invalidatesEntry(routing, GetRouting, { environmentId }),
      ).toBe(true);
      expect(Query.invalidatesEntry(routing, ListRequests, list)).toBe(false);
      story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
    }),
  );

  it.effect(
    "reads what verification says again when a secret changes or a request is checked again",
    () =>
      Effect.gen(function* () {
        const story = yield* open(Viewer.Local());
        story
          .loaded("addresses", addresses)
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
        story
          .subscription(
            watch,
            EnvironmentPageMessage.HeardChanges({
              deliveries: false,
              routing: false,
              presence: false,
              verification: true,
              issues: false,
              requests: [],
            }),
          )
          .expectExact(ReadAgain);
        const read = story.pending[0]!.command;
        expect(
          Query.invalidatesEntry(read, GetSources, { environmentId }),
        ).toBe(true);
        expect(
          Query.invalidatesEntry(read, ListSecrets, { environmentId }),
        ).toBe(true);
        expect(
          Query.invalidatesEntry(read, GetRequest, {
            environmentId,
            requestId: requestId(1),
          }),
        ).toBe(true);
        expect(
          Query.invalidatesEntry(read, GetRouting, { environmentId }),
        ).toBe(false);
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
      }),
  );

  it.effect(
    "reads who is listening again, for this environment only, when the listener changed",
    () =>
      Effect.gen(function* () {
        const story = yield* open(Viewer.Local());
        story
          .loaded("addresses", addresses)
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);

        story
          .subscription(
            watch,
            EnvironmentPageMessage.HeardChanges({
              deliveries: false,
              routing: false,
              presence: true,
              verification: false,
              issues: false,
              requests: [],
            }),
          )
          .expectExact(ReadAgain);
        const read = story.pending[0]!.command;
        expect(
          Query.invalidatesEntry(read, GetPresence, { environmentId }),
        ).toBe(true);
        expect(
          Query.invalidatesEntry(read, GetPresence, {
            environmentId: EnvironmentId.EnvironmentId.make(
              "env_01JDK3V8Q2Z5X7W9B4N6M0R1TD",
            ),
          }),
        ).toBe(false);
        expect(Query.invalidatesEntry(read, ListPlaces, {})).toBe(true);
        expect(
          Query.invalidatesEntry(read, ListRequests, {
            environmentId,
            since: "24h",
          }),
        ).toBe(false);
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
      }),
  );

  it.effect(
    "asks for one read at a time: what changes meanwhile is read when it lands",
    () =>
      Effect.gen(function* () {
        const story = yield* open(Viewer.Local());
        story
          .loaded("addresses", addresses)
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp);
        const heard = (deliveries: boolean, routing: boolean) =>
          EnvironmentPageMessage.HeardChanges({
            deliveries,
            routing,
            presence: false,
            verification: false,
            issues: false,
            requests: [],
          });

        story.subscription(watch, heard(true, false)).expectExact(ReadAgain);
        expect(story.model.reading).toBe(true);
        // Asking again now would start the read in flight over, so these
        // wait, as one read of everything they touched.
        story.keepPending(ReadAgain);
        story.subscription(watch, heard(true, false));
        story.subscription(
          watch,
          EnvironmentPageMessage.TickedPoll({
            deliveries: false,
            routing: true,
            presence: false,
            verification: false,
            issues: false,
            requests: [],
          }),
        );
        expect(story.pending).toHaveLength(1);
        expect(story.model.owed).toEqual({
          deliveries: true,
          routing: true,
          presence: false,
          verification: false,
          issues: false,
          requests: [],
        });

        // The first has landed: what waited is read, and nothing waits.
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        story
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp)
          .expectExact(ReadAgain);
        expect(story.pending[0]!.command.args).toEqual({
          environmentId,
          deliveries: true,
          routing: true,
          presence: false,
          verification: false,
          issues: false,
          requests: [],
        });
        expect(story.model).toMatchObject({
          reading: true,
          owed: {
            deliveries: false,
            routing: false,
            presence: false,
            verification: false,
            issues: false,
            requests: [],
          },
        });

        // That one lands with nothing asked for meanwhile: it is idle, and
        // the next change is read at once.
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        story
          .loaded("failed", none)
          .loaded("issues", noIssues)
          .loaded("delivered", setUp)
          .expectNone();
        expect(story.model.reading).toBe(false);
        story.subscription(watch, heard(false, true)).expectExact(ReadAgain);
        // Routing is no query of this page's own, so nothing here is
        // waited for.
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        expect(story.model.reading).toBe(false);
      }),
  );
});

describe("the environment menu", () => {
  const machine = {
    name: "Mara's MacBook",
    connectedAt: "2026-11-27T09:00:00.000Z",
  };
  const local = environment({
    id: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TE",
    slug: "r4c4k5x7w9ab",
    name: "local",
    machine,
  });
  const linkedPlaces = [
    { workspace: workspace(), environments: [production, staging, local] },
  ];

  const opened = (
    shown: string,
    places: typeof linkedPlaces,
    answers: ReadonlyArray<{
      readonly environmentId: string;
      readonly presence: ReturnType<typeof presence>;
    }>,
  ) =>
    Effect.map(
      HtmlScene.make(EnvironmentShellNoDeps, {
        environmentId: EnvironmentId.EnvironmentId.make(shown),
        viewer: signedIn,
        places,
        now,
        held: false,
        path: "/env",
      }),
      (s) =>
        s.given(
          {
            menu: "environments",
            findError: null,
            localError: null,
            navOpenAt: null,
          },
          {
            presence: answers.map((answer) => ({
              args: {
                environmentId: EnvironmentId.EnvironmentId.make(
                  answer.environmentId,
                ),
              },
              value: answer.presence,
            })),
          },
        ),
    );

  const group = (name: string) => HtmlLocator.role("group", { name });

  it.effect(
    "lists the shared environments as hosted, and offers the person's own local one first under Linked, before it is made",
    () =>
      Effect.gen(function* () {
        const s = yield* opened(environmentId, places, [
          { environmentId, presence: presence(null) },
        ]);
        s.expect(group("Hosted")).toHaveText(/production.*staging/);
        s.expect(group("Linked from a machine")).toHaveText(
          "Linked from a machinelocalnot connected",
        );
        s.expect(Locator.text("online")).toBeAbsent();
      }),
  );

  it.effect(
    "groups one a machine linked under its machine's name, and says it is online",
    () =>
      Effect.gen(function* () {
        const s = yield* opened(environmentId, linkedPlaces, [
          { environmentId, presence: presence(null) },
          {
            environmentId: local.id,
            presence: presence({ machine: "Mara's MacBook", online: true }),
          },
        ]);
        s.expect(group("Hosted")).toHaveText(
          "Hostedproductionp561ts4k0ercstagings7d2kq0vx9ab",
        );
        s.expect(group("Linked from a machine")).toHaveText(
          /^Linked from a machinelocalnot connectedlocalMara's MacBookonline$/,
        );
      }),
  );

  it.effect(
    "never shows a linked machine that is not listening as online, but when it last connected",
    () =>
      Effect.gen(function* () {
        const s = yield* opened(environmentId, linkedPlaces, [
          { environmentId, presence: presence(null) },
          { environmentId: local.id, presence: presence(null) },
        ]);
        // Its name and when it was last there, and nothing else: not
        // online, and not who listened from it.
        s.expect(group("Linked from a machine")).toHaveText(
          "Linked from a machinelocalnot connectedlocalMara's MacBooklast connected 3h ago",
        );
        s.expect(Locator.text("online")).toBeAbsent();
      }),
  );

  it.effect(
    "says so of a linked machine still connected but no longer heard from",
    () =>
      Effect.gen(function* () {
        const s = yield* opened(environmentId, linkedPlaces, [
          { environmentId, presence: presence(null) },
          {
            environmentId: local.id,
            presence: presence({
              machine: "Mara's MacBook",
              online: false,
              connectedAt: "2026-11-27T11:30:00.000Z",
            }),
          },
        ]);
        s.expect(group("Linked from a machine")).toHaveText(
          /last connected 30m ago/,
        );
        s.expect(Locator.text("online")).toBeAbsent();
      }),
  );

  it.effect(
    "asks the presence of the environment shown, and of the linked ones only while the menu is open",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(EnvironmentShellNoDeps, {
          environmentId,
          viewer: signedIn,
          places: linkedPlaces,
          now,
          held: false,
          path: "/env",
        });
        story.loaded("presence", { environmentId }, presence(null));
        story.send(
          EnvironmentShellMessage.RequestedOpenMenu({ menu: "environments" }),
        );
        // Only now is the linked one asked; the hosted one never is.
        story.loaded(
          "presence",
          { environmentId: EnvironmentId.EnvironmentId.make(local.id) },
          presence(null),
        );
        expect(() =>
          story.loaded(
            "presence",
            { environmentId: EnvironmentId.EnvironmentId.make(staging.id) },
            presence(null),
          ),
        ).toThrow();
      }),
  );

  it.effect(
    "asks no presence while the page holds its reads for the watcher",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(EnvironmentShellNoDeps, {
          environmentId,
          viewer: signedIn,
          places: linkedPlaces,
          now,
          held: true,
          path: "/env",
        });
        expect(() =>
          story.loaded("presence", { environmentId }, presence(null)),
        ).toThrow();
        story.props({
          environmentId,
          viewer: signedIn,
          places: linkedPlaces,
          now,
          held: false,
          path: "/env",
        });
        story.loaded("presence", { environmentId }, presence(null));
      }),
  );

  it.effect(
    "with sign-in off, says which machine is listening beside the environment",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EnvironmentShellNoDeps, {
          environmentId: EnvironmentId.local,
          viewer: Viewer.Local(),
          places: [],
          now,
          held: false,
          path: "/env",
        });
        s.loaded(
          "presence",
          { environmentId: EnvironmentId.local },
          presence(null),
        );
        s.expect(Locator.attr("data-slot", "stack-environment")).toExist();
        s.expect(Locator.text("online")).toBeAbsent();

        s.loaded(
          "presence",
          { environmentId: EnvironmentId.local },
          presence({ machine: "build-box", online: true }),
        );
        s.expect(Locator.text("build-box")).toExist();
        s.expect(Locator.text("online")).toExist();
      }),
  );
});
