/**
 * The chrome of an environment: the screen that finds the environment and
 * draws the tabs, and the bar across its top, which switches workspaces
 * and environments, finds a request by its identifier and signs out.
 *
 * The count beside the Deliveries tab is of what is failed now, so a
 * failed delivery replayed and delivered leaves it, and the tab agrees
 * with the failed list it leads to. An environment an operator suspended
 * says so above every screen, and nothing is said of one that is not.
 */
import { describe, expect } from "bun:test";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Effect } from "effect";
import {
  EnvironmentBarMessage,
  EnvironmentBarNoDeps,
  FindRequest,
  SignOut,
} from "../../src/app/components/EnvironmentBar.ts";
import { Viewer } from "../../src/app/domain/Viewer.ts";
import { EnvironmentPageNoDeps } from "../../src/app/pages/EnvironmentPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import {
  deliveryId,
  environment,
  environmentId,
  now,
  requestId,
  signedIn,
  workspace,
} from "./fixtures.ts";

const addresses = { ingest: "https://in.acme.test" };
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

describe("EnvironmentPage", () => {
  const open = (viewer: Viewer = signedIn) =>
    HtmlScene.make(EnvironmentPageNoDeps, {
      route: AppRoute.Overview({ params: { environmentId } }),
      viewer,
      now,
    });

  const none = { count: 0, more: false };

  it.effect("counts the deliveries failed now beside the Deliveries tab", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("addresses", addresses)
        .loaded("places", places)
        .loaded("failed", { count: 40, more: false });

      // The count has a space of its own, so a screen reader does not
      // hear "Deliveries40 failed".
      s.expect(
        HtmlLocator.role("link", { name: "Deliveries 40 failed" }),
      ).toHaveAttribute("href", `/env/${environmentId}/deliveries`);
      s.expect(HtmlLocator.role("link", { name: "Overview" })).toHaveAttribute(
        "aria-current",
        "page",
      );

      // Past the count's cap, it does not claim a number it does not know.
      s.loaded("failed", { count: 100, more: true });
      s.expect(
        HtmlLocator.role("link", { name: "Deliveries 100+ failed" }),
      ).toExist();

      // Replayed and delivered, they are no longer failed.
      s.loaded("failed", none);
      s.expect(HtmlLocator.role("link", { name: "Deliveries" })).toExist();
      s.expect(Locator.text("failed")).toBeAbsent();
    }),
  );

  it.effect("names no count before it is read, or when nothing failed", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("addresses", addresses).loaded("places", places);
      s.expect(HtmlLocator.role("link", { name: "Deliveries" })).toExist();

      s.loaded("failed", none);

      s.expect(HtmlLocator.role("link", { name: "Deliveries" })).toExist();
      s.expect(Locator.text("failed")).toBeAbsent();
    }),
  );

  it.effect("says so when the environment is not among the person's", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("addresses", addresses)
        .loaded("places", [places[1]!])
        .loaded("failed", none);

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
        .loaded("failed", none);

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
          .loaded("failed", none);

        s.expect(Locator.attr("data-slot", "suspended-banner")).toHaveText(
          /This environment is suspended.*not receiving webhooks or sending deliveries.*can still be read.*Contact support/,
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
        .loaded("failed", none);

      s.expect(Locator.attr("data-slot", "suspended-banner")).toBeAbsent();
      s.expect(Locator.text("suspended")).toBeAbsent();
    }),
  );

  it.effect("with sign-in off, looks nothing up", () =>
    Effect.gen(function* () {
      const s = yield* open(Viewer.Local());
      s.loaded("addresses", addresses).loaded("failed", none);

      s.expect(Locator.text("No such environment")).toBeAbsent();
      s.expect(Locator.text("Loading…")).toBeAbsent();
    }),
  );
});

describe("EnvironmentBar", () => {
  const props = { environmentId, viewer: signedIn, places };

  it.effect("names the workspace and the environment, with their menus", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EnvironmentBarNoDeps, props);

      s.expect(
        HtmlLocator.role("button", { name: "Workspace: Acme" }),
      ).toExist();
      s.expect(
        HtmlLocator.role("button", { name: "Environment: production" }),
      ).toExist();
      s.expect(
        HtmlLocator.role("button", { name: "Account: mara@acme.test" }),
      ).toHaveText("ML");
      s.expect(Locator.text("Sign-in off")).toBeAbsent();
    }),
  );

  it.effect("with sign-in off, names the local environment and no more", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EnvironmentBarNoDeps, {
        environmentId: EnvironmentId.local,
        viewer: Viewer.Local(),
        places: [],
      });

      s.expect(Locator.text("Sign-in off")).toExist();
      s.expect(Locator.text("local")).toExist();
      s.expect(HtmlLocator.role("button", { name: /Workspace/ })).toBeAbsent();
      s.expect(HtmlLocator.role("button", { name: /Account/ })).toBeAbsent();
    }),
  );

  it.effect("finds the request a request's identifier names", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(EnvironmentBarNoDeps, props);
      story
        .send(
          EnvironmentBarMessage.SubmittedFind({ text: `  ${requestId(1)} ` }),
        )
        .expectExact(FindRequest);
      expect(story.pending[0]?.command.args).toEqual({
        environmentId,
        id: requestId(1),
      });
      story
        .resolve(
          FindRequest,
          EnvironmentBarMessage.SucceededFind({ requestId: requestId(1) }),
        )
        .expectExact(Router.Push);
      expect(story.pending[0]?.command.args).toMatchObject({
        route: AppRoute.Request({
          params: { environmentId, requestId: requestId(1) },
        }),
      });
      story.resolve(Router.Push, "navigated");
      expect(story.model.findError).toBeNull();
    }),
  );

  it.effect("asks the API about a delivery's, and says what it found", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(EnvironmentBarNoDeps, props);
      story
        .send(EnvironmentBarMessage.SubmittedFind({ text: deliveryId(2) }))
        .expectExact(FindRequest);
      expect(story.pending[0]?.command.args).toMatchObject({
        id: deliveryId(2),
      });
      story.resolve(
        FindRequest,
        EnvironmentBarMessage.FailedFind({
          message: "No delivery with that identifier in this environment.",
        }),
      );
      expect(story.model.findError).toBe(
        "No delivery with that identifier in this environment.",
      );
    }),
  );

  it.effect("says what it takes, without asking, to anything else", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(EnvironmentBarNoDeps, props);
      story.send(EnvironmentBarMessage.SubmittedFind({ text: "stripe" }));
      story.expectNone();
      expect(story.model.findError).toMatch(/req_…\) or a delivery's \(dlv_…/);

      // An empty box is not a question: it clears what was said.
      story.send(EnvironmentBarMessage.SubmittedFind({ text: "   " }));
      story.expectNone();
      expect(story.model.findError).toBeNull();
    }),
  );

  it.effect("reads the box when it is submitted, and shows what it said", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EnvironmentBarNoDeps, props);
      s.fire(HtmlLocator.role("search"), "submit", {
        entries: [["id", "nonsense"]],
      });
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "Paste a request's identifier (req_…) or a delivery's (dlv_…).",
      );
    }),
  );

  it.effect("keeps one menu open at a time, and signs out", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(EnvironmentBarNoDeps, props);
      story.send(
        EnvironmentBarMessage.RequestedOpenMenu({ menu: "workspaces" }),
      );
      story.send(
        EnvironmentBarMessage.RequestedOpenMenu({ menu: "environments" }),
      );
      // The first menu's close comes after the second has opened.
      story.send(
        EnvironmentBarMessage.RequestedCloseMenu({ menu: "workspaces" }),
      );
      expect(story.model.menu).toBe("environments");

      story.send(EnvironmentBarMessage.ClickedSignOut()).expectExact(SignOut);
      story.resolve(SignOut, EnvironmentBarMessage.FailedSignOut());
    }),
  );
});
