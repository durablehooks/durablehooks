/**
 * Saved views in the dashboard: what of a list's address a view keeps and
 * the address it opens (`domain/SavedViews.ts`); "Save view" in a filter
 * bar, disabled at a list's defaults; and the sidebar's section, which
 * lists the person's views as links, marks the one shown, and renames,
 * updates and removes one, asking first.
 */
import { describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import {
  SavedView,
  SavedViewId,
  SavedViewOwner,
} from "@durablehooks/tenancy/domain/SavedView";
import { HtmlCommand } from "@effect/ui/html";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Effect } from "effect";
import {
  SaveView,
  SaveViewControlNoDeps,
  SaveViewMessage,
} from "../../src/app/components/SaveView.ts";
import {
  RemoveSavedView,
  RenameSavedView,
  SavedViewsNavMessage,
  SavedViewsNavNoDeps,
  UpdateSavedView,
} from "../../src/app/components/SavedViewsNav.ts";
import * as SavedViews from "../../src/app/domain/SavedViews.ts";
import { AppRoute, href } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import { environmentId, now } from "./fixtures.ts";

const requests = (
  search: Partial<Extract<AppRoute, { _tag: "Requests" }>["search"]> = {},
) =>
  AppRoute.Requests({
    params: { environmentId },
    search: { since: "all", ...search },
  });

const deliveries = (
  search: Partial<Extract<AppRoute, { _tag: "Deliveries" }>["search"]> = {},
) =>
  AppRoute.Deliveries({
    params: { environmentId },
    search: { since: "all", ...search },
  });

const view = (
  index: number,
  name: string,
  screen: "requests" | "deliveries",
  search: Record<string, string>,
) =>
  new SavedView({
    id: SavedViewId.make(`view_01JDK3V8Q2Z5X7W9B4N6M0R1T${index}`),
    environmentId,
    owner: SavedViewOwner.make("user_1"),
    name,
    screen,
    search,
    createdAt: now,
    updatedAt: now,
  });

const heldStripe = view(1, "Held from Stripe", "requests", {
  source: "stripe",
  verification: "failed",
});
const failedApp = view(2, "Failed to app", "deliveries", {
  status: "failed",
  destination: "app",
});

describe("SavedViews", () => {
  test("a list keeps what narrows it, and never its page or open request", () => {
    expect(
      SavedViews.searchOf(
        requests({
          source: "stripe",
          since: "24h",
          columns: "type, type,data.object.amount",
          q: "  amount:100 ",
          before: "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC" as never,
          request: "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC" as never,
        }),
      ),
    ).toEqual({
      source: "stripe",
      since: "24h",
      columns: "type,data.object.amount",
      q: "amount:100",
    });
    expect(SavedViews.searchOf(deliveries({ status: "failed" }))).toEqual({
      status: "failed",
    });
    // At its defaults there is nothing to keep.
    expect(SavedViews.atDefaults(requests())).toBe(true);
    expect(SavedViews.atDefaults(requests({ q: "  " }))).toBe(true);
    expect(SavedViews.atDefaults(deliveries({ destination: "app" }))).toBe(
      false,
    );
    expect(
      SavedViews.searchOf(AppRoute.Connections({ params: { environmentId } })),
    ).toEqual({});
  });

  test("a view opens its list as it was saved, leaving out what no longer reads", () => {
    expect(href(SavedViews.routeOf(environmentId, heldStripe))).toBe(
      href(requests({ source: "stripe", verification: "failed" })),
    );
    expect(href(SavedViews.routeOf(environmentId, failedApp))).toBe(
      href(deliveries({ status: "failed", destination: "app" })),
    );
    expect(
      href(
        SavedViews.routeOf(environmentId, {
          screen: "deliveries",
          search: { status: "lost", since: "forever", destination: "app" },
        }),
      ),
    ).toBe(href(deliveries({ destination: "app" })));
  });

  test("a view is current on its list as saved, at any page, and can be updated otherwise", () => {
    const shown = requests({ source: "stripe", verification: "failed" });
    expect(SavedViews.isCurrent(heldStripe, shown)).toBe(true);
    expect(
      SavedViews.isCurrent(heldStripe, {
        ...shown,
        search: {
          ...shown.search,
          before: "req_01JDK3V8Q2Z5X7W9B4N6M0R1TC" as never,
        },
      }),
    ).toBe(true);
    expect(SavedViews.canUpdate(heldStripe, shown)).toBe(false);

    const narrower = requests({
      source: "stripe",
      verification: "failed",
      since: "1h",
    });
    expect(SavedViews.isCurrent(heldStripe, narrower)).toBe(false);
    expect(SavedViews.canUpdate(heldStripe, narrower)).toBe(true);
    // Another list is never its own, nor updated to.
    expect(SavedViews.isCurrent(heldStripe, deliveries())).toBe(false);
    expect(SavedViews.canUpdate(heldStripe, deliveries())).toBe(false);
  });
});

describe("Save view", () => {
  const props = {
    environmentId,
    screen: "requests" as const,
    search: { source: "stripe" },
  };

  it.effect("is disabled while the list is at its defaults", () =>
    Effect.gen(function* () {
      const narrowed = yield* HtmlScene.make(SaveViewControlNoDeps, props);
      narrowed
        .expect(HtmlLocator.role("button", { name: "Save view" }))
        .toHaveAttribute("disabled", false);
      const plain = yield* HtmlScene.make(SaveViewControlNoDeps, {
        ...props,
        search: {},
      });
      plain
        .expect(HtmlLocator.role("button", { name: "Save view" }))
        .toHaveAttribute("disabled");
    }),
  );

  it.effect("saves the list under the name typed, trimmed, and closes", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SaveViewControlNoDeps, props);
      story
        .send(SaveViewMessage.RequestedOpen())
        .send(SaveViewMessage.SubmittedName({ name: "  Stripe  " }))
        .expectExact(SaveView);
      expect(story.pending[0]?.command.args).toEqual({
        environmentId,
        name: "Stripe",
        screen: "requests",
        search: { source: "stripe" },
      });
      story.resolve(SaveView, SaveViewMessage.SavedView({ name: "Stripe" }));
      expect(story.model).toEqual({
        open: false,
        error: null,
        saved: "Stripe",
        count: 1,
      });
    }),
  );

  it.effect("refuses an empty name, and says why the API refused one", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SaveViewControlNoDeps, props);
      story
        .send(SaveViewMessage.RequestedOpen())
        .send(SaveViewMessage.SubmittedName({ name: "  " }));
      story.expectNone();
      expect(story.model.error).toBe("Give the view a name.");

      story
        .send(SaveViewMessage.SubmittedName({ name: "x" }))
        .expectExact(SaveView);
      story.resolve(
        SaveView,
        SaveViewMessage.FailedSaveView({
          message: "You have 50 saved views in this environment",
        }),
      );
      expect(story.model).toMatchObject({
        open: true,
        error: "You have 50 saved views in this environment",
      });
    }),
  );
});

describe("Saved views in the sidebar", () => {
  it.effect("lists the person's views as links, and marks the one shown", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SavedViewsNavNoDeps, {
        route: requests({ source: "stripe", verification: "failed" }),
      });
      s.loaded("views", [heldStripe, failedApp]);

      s.expect(Locator.text("Saved views")).toExist();
      s.expect(
        HtmlLocator.role("link", { name: "Held from Stripe" }),
      ).toHaveAttributes({
        href: href(requests({ source: "stripe", verification: "failed" })),
        "aria-current": "page",
      });
      s.expect(
        HtmlLocator.role("link", { name: "Failed to app" }),
      ).toHaveAttributes({
        href: href(deliveries({ status: "failed", destination: "app" })),
        "aria-current": false,
      });
      s.expect(
        HtmlLocator.role("button", { name: "More for the view Failed to app" }),
      ).toExist();
    }),
  );

  it.effect("draws nothing while there are none", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SavedViewsNavNoDeps, {
        route: requests(),
      });
      s.loaded("views", []);
      s.expect(Locator.text("Saved views")).toBeAbsent();
    }),
  );

  it.effect("says in a line when they cannot be read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SavedViewsNavNoDeps, {
        route: requests(),
      });
      s.loadFailed(
        "views",
        new Failure({ reason: "unreachable", message: "Try again." }),
      );
      s.expect(Locator.text("Your saved views could not be read.")).toExist();
    }),
  );

  it.effect("renames one, with its field focused, refusing an empty name", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SavedViewsNavNoDeps, {
        route: requests(),
      });
      story.loaded("views", [heldStripe]);
      story.send(
        SavedViewsNavMessage.PickedAction({
          id: heldStripe.id,
          action: "rename",
        }),
      );
      expect(story.model.renaming).toBe(heldStripe.id);
      story.resolve(HtmlCommand.Focus, { found: true });

      story.send(SavedViewsNavMessage.SubmittedRename({ name: "" }));
      expect(story.model.error).toBe("Give the view a name.");
      story.expectNone();

      story
        .send(SavedViewsNavMessage.SubmittedRename({ name: " Stripe held " }))
        .expectExact(RenameSavedView);
      expect(story.pending[0]?.command.args).toEqual({
        environmentId,
        viewId: heldStripe.id,
        name: "Stripe held",
      });
      expect(story.model.renaming).toBeNull();
      story.resolve(
        RenameSavedView,
        SavedViewsNavMessage.CompletedChange({ message: null }),
      );
    }),
  );

  it.effect("updates a view to what its own list shows now", () =>
    Effect.gen(function* () {
      const shown = requests({ source: "stripe", since: "1h" });
      const story = yield* Story.make(SavedViewsNavNoDeps, { route: shown });
      story.loaded("views", [heldStripe]);
      story
        .send(
          SavedViewsNavMessage.PickedAction({
            id: heldStripe.id,
            action: "update",
          }),
        )
        .expectExact(UpdateSavedView);
      expect(story.pending[0]?.command.args).toEqual({
        environmentId,
        viewId: heldStripe.id,
        search: { source: "stripe", since: "1h" },
      });
      story.resolve(
        UpdateSavedView,
        SavedViewsNavMessage.CompletedChange({ message: null }),
      );
      expect(story.model.error).toBeNull();
    }),
  );

  it.effect("asks before it removes one, and says why a removal failed", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SavedViewsNavNoDeps, {
        route: requests(),
      });
      s.loaded("views", [failedApp]);
      s.expect(HtmlLocator.role("alertdialog")).toBeAbsent();

      const story = yield* Story.make(SavedViewsNavNoDeps, {
        route: requests(),
      });
      story.loaded("views", [failedApp]);
      story.send(
        SavedViewsNavMessage.PickedAction({
          id: failedApp.id,
          action: "remove",
        }),
      );
      story.expectNone();
      expect(story.model.removing).toBe(failedApp.id);
      story
        .send(SavedViewsNavMessage.ClickedConfirmRemove())
        .expectExact(RemoveSavedView);
      expect(story.pending[0]?.command.args).toEqual({
        environmentId,
        viewId: failedApp.id,
      });
      story.resolve(
        RemoveSavedView,
        SavedViewsNavMessage.CompletedChange({
          message: "This does not exist in this environment.",
        }),
      );
      expect(story.model).toMatchObject({
        removing: null,
        error: "This does not exist in this environment.",
      });

      // Cancelled, nothing is asked.
      story.send(
        SavedViewsNavMessage.PickedAction({
          id: failedApp.id,
          action: "remove",
        }),
      );
      story.send(SavedViewsNavMessage.CancelledRemove()).expectNone();
      expect(story.model.removing).toBeNull();
    }),
  );
});
