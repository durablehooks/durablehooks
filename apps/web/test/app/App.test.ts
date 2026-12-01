/**
 * The dashboard's root: which screen a viewer is shown at an address. A
 * scene of the root does not draw the screens it picks, so each test reads
 * which one it declared, and with what.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene } from "@effect/ui/testing";
import { Component } from "@effect/ui";
import { Effect } from "effect";
import {
  AppMessage,
  AppNoDeps,
  Forget,
  Identify,
  RecordPage,
} from "../../src/app/App.ts";
import { pageOf } from "../../src/app/domain/Analytics.ts";
import { Viewer } from "../../src/app/domain/Viewer.ts";
import { DevicePage } from "../../src/app/pages/device/DevicePage.ts";
import { EnvironmentPage } from "../../src/app/pages/EnvironmentPage.ts";
import { HomePage } from "../../src/app/pages/home/HomePage.ts";
import { SignInPage } from "../../src/app/pages/signin/SignInPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import { environmentId, now, person, signedIn } from "./fixtures.ts";

/** The address each scene was opened at. */
const openedAt = new WeakMap<object, AppRoute>();

/** The root at an address. Analytics is told nothing yet. */
const open = (route: AppRoute) =>
  HtmlScene.make(AppNoDeps, { route, startedAt: now }).pipe(
    Effect.tap((s) => Effect.sync(() => openedAt.set(s, route))),
  );

type Opened = Effect.Success<ReturnType<typeof open>>;

/**
 * Who is looking, answered for the first time, and what analytics is told
 * of it: who, and with it the page shown, the one the scene was opened at.
 */
const answer = (s: Opened, viewer: Viewer) => {
  const route = openedAt.get(s);
  if (route === undefined) {
    throw new Error("The scene was not opened with `open`.");
  }
  const page = pageOf(route);
  s.loaded("viewer", viewer);
  switch (viewer._tag) {
    case "SignedIn":
      s.resolve(
        Identify.make({ personId: viewer.person.id, page }),
        Component.noop,
      );
      return;
    case "SignedOut":
      s.resolve(Forget.make({ page }), Component.noop);
      return;
    case "Local":
      s.resolve(RecordPage.make({ page }), Component.noop);
      return;
  }
};

const overview = AppRoute.Overview({ params: { environmentId } });

describe("App", () => {
  it.effect("shows nothing until it knows who is looking", () =>
    Effect.sync(() => {
      // Started, not made: the answer never comes, which the end check of
      // a made scene would refuse.
      const s = HtmlScene.start(AppNoDeps, { route: overview, startedAt: now });

      s.expect(Locator.attr("aria-busy", "true")).toExist();
      expect(Scene.children(s.view)).toEqual([]);
    }),
  );

  it.effect("shows someone signed out the way in, wherever they were", () =>
    Effect.gen(function* () {
      const s = yield* open(overview);
      answer(s, Viewer.SignedOut());

      // The address is where they were going: the way in keeps it.
      const [signIn] = Scene.children(s.view, SignInPage);
      expect(signIn?.props).toEqual({ route: overview });
      expect(Scene.children(s.view, EnvironmentPage)).toEqual([]);

      const signUp = yield* open(AppRoute.SignUp({ search: {} }));
      answer(signUp, Viewer.SignedOut());
      expect(Scene.children(signUp.view, SignInPage)[0]?.props).toEqual({
        route: AppRoute.SignUp({ search: {} }),
      });

      // Sent to approve a code, they are told why they are asked to sign in.
      const device = yield* open(
        AppRoute.Device({ search: { user_code: "ABCDEFGH" } }),
      );
      answer(device, Viewer.SignedOut());
      expect(Scene.children(device.view, SignInPage)[0]?.props).toEqual({
        route: AppRoute.Device({ search: { user_code: "ABCDEFGH" } }),
        reason: "Sign in to approve the code from your terminal.",
      });
    }),
  );

  it.effect("shows someone signed in the screen the address names", () =>
    Effect.gen(function* () {
      const s = yield* open(overview);
      answer(s, signedIn);

      const [screen] = Scene.children(s.view, EnvironmentPage);
      expect(screen?.key).toBe(environmentId);
      expect(screen?.props).toMatchObject({
        route: overview,
        viewer: signedIn,
      });

      // The way in has nothing for them: they are taken to their environment.
      for (const wayIn of [
        AppRoute.SignIn({ search: {} }),
        AppRoute.ConfirmEmail({ search: { email: "mara@acme.test" } }),
        AppRoute.ResetPassword({ search: { email: "mara@acme.test" } }),
      ]) {
        const signIn = yield* open(wayIn);
        answer(signIn, signedIn);
        expect(Scene.children(signIn.view, HomePage)).toHaveLength(1);
        expect(Scene.children(signIn.view, SignInPage)).toEqual([]);
      }

      const device = yield* open(
        AppRoute.Device({ search: { user_code: "ABCDEFGH" } }),
      );
      answer(device, signedIn);
      expect(Scene.children(device.view, DevicePage)[0]?.props).toMatchObject({
        email: "mara@acme.test",
      });
    }),
  );

  it.effect("with sign-in off, has no code to approve", () =>
    Effect.gen(function* () {
      const s = yield* open(AppRoute.Device({ search: {} }));
      answer(s, Viewer.Local());

      s.expect(Locator.text("Nothing to approve")).toExist();
      s.expect(
        HtmlLocator.role("link", { name: "Open the dashboard" }),
      ).toHaveAttribute("href", "/");
      expect(Scene.children(s.view, DevicePage)).toEqual([]);
    }),
  );

  it.effect("says there is nothing at an address it does not know", () =>
    Effect.gen(function* () {
      const s = yield* open(AppRoute.NotFound({ params: { "*": "nowhere" } }));
      answer(s, signedIn);

      s.expect(Locator.text("Page not found")).toExist();
      s.expect(
        HtmlLocator.role("link", { name: "Open the dashboard" }),
      ).toExist();
    }),
  );

  it.effect("says so when who is looking could not be asked", () =>
    Effect.gen(function* () {
      const s = yield* open(overview);
      s.loadFailed(
        "viewer",
        new Failure({ reason: "unreachable", message: "Nothing answered." }),
      );

      s.expect(Locator.text("Durablehooks could not be reached")).toExist();
    }),
  );

  it.effect("tells analytics of a new page, not of a new search", () =>
    Effect.gen(function* () {
      const s = yield* open(overview);
      answer(s, signedIn);

      // Another window of the same Overview is the same page.
      s.subscription(
        "@effect/ui/Router",
        AppMessage.ChangedRoute({
          route: AppRoute.Overview({
            params: { environmentId },
            search: { window: "7d" },
          }),
        }),
      );

      const requests = AppRoute.Requests({
        params: { environmentId },
        search: { source: "stripe" },
      });
      s.subscription(
        "@effect/ui/Router",
        AppMessage.ChangedRoute({ route: requests }),
      );
      // Its name and pattern, and nothing of its search.
      s.resolve(
        RecordPage.make({
          page: { route: "Requests", pattern: "/env/:environmentId/requests" },
        }),
        Component.noop,
      );
    }),
  );

  it.effect("tells analytics the page, and nobody, with sign-in off", () =>
    Effect.gen(function* () {
      const s = yield* open(overview);
      s.loaded("viewer", Viewer.Local());
      // The page alone: the scene's end refuses any other Command left
      // running, an `Identify` among them.
      s.resolve(RecordPage.make({ page: pageOf(overview) }), Component.noop);
    }),
  );

  it.effect("tells analytics no page before it knows who is looking", () =>
    Effect.gen(function* () {
      const s = yield* open(overview);
      const requests = AppRoute.Requests({
        params: { environmentId },
        search: {},
      });
      // A new page, and still nothing told: a browser keeps the last
      // person identified, and the page would be recorded as theirs.
      s.keepPending("viewer");
      s.subscription(
        "@effect/ui/Router",
        AppMessage.ChangedRoute({ route: requests }),
      );

      // Then who is looking, and with it the page shown now, in one Command.
      s.loaded("viewer", signedIn);
      s.resolve(
        Identify.make({
          personId: person.id,
          page: pageOf(requests),
        }),
        Component.noop,
      );
    }),
  );

  it.effect("tells analytics who is looking again without the page", () =>
    Effect.gen(function* () {
      const s = yield* open(overview);
      answer(s, Viewer.SignedOut());

      // Signed in on the same page: who, and no second page view.
      s.loaded("viewer", signedIn);
      s.resolve(Identify.make({ personId: person.id }), Component.noop);
    }),
  );
});
