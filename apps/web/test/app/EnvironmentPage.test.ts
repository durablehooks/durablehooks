/**
 * The chrome of an environment: the screen that finds the environment and
 * draws the tabs, and the bar across its top, which switches workspaces
 * and environments, finds a request by its identifier and signs out.
 *
 * The count beside the Deliveries tab is of what is failed now, so a
 * failed delivery replayed and delivered leaves it, and the tab agrees
 * with the failed list it leads to. An environment an operator suspended
 * says so above every screen, and nothing is said of one that is not.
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
import { Locator, Story } from "@effect/ui/testing";
import { Effect } from "effect";
import {
  EnvironmentBarMessage,
  EnvironmentBarNoDeps,
  FindRequest,
  SignOut,
} from "../../src/app/components/EnvironmentBar.ts";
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
import {
  GetRequest,
  GetRequestDeliveries,
} from "../../src/app/queries/GetRequest.ts";
import { GetRouting } from "../../src/app/queries/GetRouting.ts";
import { GetSources } from "../../src/app/queries/GetSources.ts";
import { ListSecrets } from "../../src/app/queries/ListSecrets.ts";
import { ListPlaces } from "../../src/app/queries/ListPlaces.ts";
import { ListRequests } from "../../src/app/queries/ListRequests.ts";
import { AppRoute, type EnvironmentRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import {
  deliveryId,
  environment,
  environmentId,
  now,
  presence,
  requestId,
  signedIn,
  workspace,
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

  it.effect("shows a source's screen under the Connections tab", () =>
    Effect.gen(function* () {
      const s = (yield* HtmlScene.make(EnvironmentPageNoDeps, {
        route: AppRoute.Source({ params: { environmentId, source: "stripe" } }),
        viewer: signedIn,
        now,
      })).given(shown);
      s.loaded("addresses", addresses)
        .loaded("places", places)
        .loaded("failed", { count: 0, more: false });
      s.expect(
        HtmlLocator.role("link", { name: "Connections" }),
      ).toHaveAttribute("aria-current", "page");
    }),
  );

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
  const props = { environmentId, viewer: signedIn, places, now, held: false };

  it.effect("names the workspace and the environment, with their menus", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EnvironmentBarNoDeps, props);
      s.keepPending("presence");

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
        now,
        held: false,
      });
      s.keepPending("presence");

      s.expect(Locator.text("Sign-in off")).toExist();
      s.expect(Locator.text("local")).toExist();
      s.expect(HtmlLocator.role("button", { name: /Workspace/ })).toBeAbsent();
      s.expect(HtmlLocator.role("button", { name: /Account/ })).toBeAbsent();
    }),
  );

  it.effect("finds the request a request's identifier names", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(EnvironmentBarNoDeps, props);
      story.keepPending("presence");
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
      story.keepPending("presence");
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
      story.keepPending("presence");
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
      s.keepPending("presence");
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
      story.keepPending("presence");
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
          [GetRequestDeliveries, { environmentId, requestId: requestId(1) }],
          [GetPresence, { environmentId }],
          [ListPlaces, {}],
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
        story
          .subscription(drawn, EnvironmentPageMessage.DrewScreens())
          .expectExact(AwaitFirstReads);
        expect(story.model.reading).toBe(true);
        story.keepPending(AwaitFirstReads);
        story.loaded("failed", none);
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
        story
          .subscription(drawn, EnvironmentPageMessage.DrewScreens())
          .expectExact(AwaitFirstReads);
        story.loaded("failed", none);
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
        story
          .subscription(drawn, EnvironmentPageMessage.DrewScreens())
          .expectExact(AwaitFirstReads);

        // Asking now would restart the first reads in flight: it waits.
        const asked = { ...WatchRules.nothing, deliveries: true };
        story.keepPending(AwaitFirstReads);
        story.subscription(watch, EnvironmentPageMessage.HeardChanges(asked));
        expect(story.pending).toHaveLength(1);
        expect(story.model.owed).toEqual(asked);

        story.loaded("failed", none);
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
        story.loaded("failed", none);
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
      s.expect(HtmlLocator.role("link", { name: "Requests" })).toExist();
    }),
  );

  it.effect(
    "cleared to read again while shown, by a watch begun anew, reads everything once",
    () =>
      Effect.gen(function* () {
        const story = yield* open(Viewer.Local());
        story.loaded("addresses", addresses).loaded("failed", none);
        story
          .subscription(watch, EnvironmentPageMessage.ClearedToRead())
          .expectExact(ReadAgain);
        expect(story.pending[0]!.command.args).toEqual({
          environmentId,
          ...WatchRules.everything,
        });
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        story.loaded("failed", none);
        expect(story.model.reading).toBe(false);
      }),
  );

  it.effect(
    "a change about one request reads that request's page and no other's",
    () =>
      Effect.gen(function* () {
        const story = yield* open(Viewer.Local());
        story.loaded("addresses", addresses).loaded("failed", none);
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
        expect(Query.invalidatesEntry(read, GetRequestDeliveries, own(1))).toBe(
          true,
        );
        expect(Query.invalidatesEntry(read, GetRequestDeliveries, own(2))).toBe(
          false,
        );
        // The lists and counts still are.
        expect(
          Query.invalidatesEntry(read, ListRequests, {
            environmentId,
            since: "24h",
          }),
        ).toBe(true);
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        story.loaded("failed", none);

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
            GetRequestDeliveries,
            own(2),
          ),
        ).toBe(true);
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        story.loaded("failed", none);
      }),
  );

  it.effect(
    "watches only once the environment is found to be the person's",
    () =>
      Effect.gen(function* () {
        const story = yield* open();
        story.loaded("addresses", addresses).loaded("failed", none);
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
        story.loaded("addresses", addresses).loaded("failed", none);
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
      story.loaded("addresses", addresses).loaded("failed", none);

      story
        .subscription(
          watch,
          EnvironmentPageMessage.HeardChanges({
            deliveries: true,
            routing: false,
            presence: false,
            verification: false,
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
      story.loaded("failed", none);
      expect(story.model.reading).toBe(false);

      story
        .subscription(
          watch,
          EnvironmentPageMessage.TickedPoll({
            deliveries: false,
            routing: true,
            presence: false,
            verification: false,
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
        story.loaded("addresses", addresses).loaded("failed", none);
        story
          .subscription(
            watch,
            EnvironmentPageMessage.HeardChanges({
              deliveries: false,
              routing: false,
              presence: false,
              verification: true,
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
        story.loaded("addresses", addresses).loaded("failed", none);

        story
          .subscription(
            watch,
            EnvironmentPageMessage.HeardChanges({
              deliveries: false,
              routing: false,
              presence: true,
              verification: false,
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
        story.loaded("addresses", addresses).loaded("failed", none);
        const heard = (deliveries: boolean, routing: boolean) =>
          EnvironmentPageMessage.HeardChanges({
            deliveries,
            routing,
            presence: false,
            verification: false,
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
            requests: [],
          }),
        );
        expect(story.pending).toHaveLength(1);
        expect(story.model.owed).toEqual({
          deliveries: true,
          routing: true,
          presence: false,
          verification: false,
          requests: [],
        });

        // The first has landed: what waited is read, and nothing waits.
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        story.loaded("failed", none).expectExact(ReadAgain);
        expect(story.pending[0]!.command.args).toEqual({
          environmentId,
          deliveries: true,
          routing: true,
          presence: false,
          verification: false,
          requests: [],
        });
        expect(story.model).toMatchObject({
          reading: true,
          owed: {
            deliveries: false,
            routing: false,
            presence: false,
            verification: false,
            requests: [],
          },
        });

        // That one lands with nothing asked for meanwhile: it is idle, and
        // the next change is read at once.
        story.resolve(ReadAgain, EnvironmentPageMessage.FinishedReading());
        story.loaded("failed", none).expectNone();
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
      HtmlScene.make(EnvironmentBarNoDeps, {
        environmentId: EnvironmentId.EnvironmentId.make(shown),
        viewer: signedIn,
        places,
        now,
        held: false,
      }),
      (s) =>
        s.given(
          { menu: "environments", findError: null, localError: null },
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
        const story = yield* Story.make(EnvironmentBarNoDeps, {
          environmentId,
          viewer: signedIn,
          places: linkedPlaces,
          now,
          held: false,
        });
        story.loaded("presence", { environmentId }, presence(null));
        story.send(
          EnvironmentBarMessage.RequestedOpenMenu({ menu: "environments" }),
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
        const story = yield* Story.make(EnvironmentBarNoDeps, {
          environmentId,
          viewer: signedIn,
          places: linkedPlaces,
          now,
          held: true,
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
        });
        story.loaded("presence", { environmentId }, presence(null));
      }),
  );

  it.effect(
    "with sign-in off, says which machine is listening beside the environment",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EnvironmentBarNoDeps, {
          environmentId: EnvironmentId.local,
          viewer: Viewer.Local(),
          places: [],
          now,
          held: false,
        });
        s.loaded(
          "presence",
          { environmentId: EnvironmentId.local },
          presence(null),
        );
        s.expect(Locator.text("Sign-in off")).toExist();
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
