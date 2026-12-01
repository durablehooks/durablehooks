/**
 * The dashboard's root: which screen a viewer is shown at an address. A
 * scene of the root does not draw the screens it picks, so each test reads
 * which one it declared, and with what.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene } from "@effect/ui/testing";
import { Effect } from "effect";
import { AppNoDeps } from "../../src/app/App.ts";
import { Viewer } from "../../src/app/domain/Viewer.ts";
import { DevicePage } from "../../src/app/pages/device/DevicePage.ts";
import { EnvironmentPage } from "../../src/app/pages/EnvironmentPage.ts";
import { HomePage } from "../../src/app/pages/home/HomePage.ts";
import { SignInPage } from "../../src/app/pages/signin/SignInPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import { environmentId, now, signedIn } from "./fixtures.ts";

const open = (route: AppRoute) =>
  HtmlScene.make(AppNoDeps, { route, startedAt: now });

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
      s.loaded("viewer", Viewer.SignedOut());

      // The address is where they were going: the way in keeps it.
      const [signIn] = Scene.children(s.view, SignInPage);
      expect(signIn?.props).toEqual({ route: overview });
      expect(Scene.children(s.view, EnvironmentPage)).toEqual([]);

      const signUp = yield* open(AppRoute.SignUp({ search: {} }));
      signUp.loaded("viewer", Viewer.SignedOut());
      expect(Scene.children(signUp.view, SignInPage)[0]?.props).toEqual({
        route: AppRoute.SignUp({ search: {} }),
      });

      // Sent to approve a code, they are told why they are asked to sign in.
      const device = yield* open(
        AppRoute.Device({ search: { user_code: "ABCDEFGH" } }),
      );
      device.loaded("viewer", Viewer.SignedOut());
      expect(Scene.children(device.view, SignInPage)[0]?.props).toEqual({
        route: AppRoute.Device({ search: { user_code: "ABCDEFGH" } }),
        reason: "Sign in to approve the code from your terminal.",
      });
    }),
  );

  it.effect("shows someone signed in the screen the address names", () =>
    Effect.gen(function* () {
      const s = yield* open(overview);
      s.loaded("viewer", signedIn);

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
        signIn.loaded("viewer", signedIn);
        expect(Scene.children(signIn.view, HomePage)).toHaveLength(1);
        expect(Scene.children(signIn.view, SignInPage)).toEqual([]);
      }

      const device = yield* open(
        AppRoute.Device({ search: { user_code: "ABCDEFGH" } }),
      );
      device.loaded("viewer", signedIn);
      expect(Scene.children(device.view, DevicePage)[0]?.props).toMatchObject({
        email: "mara@acme.test",
      });
    }),
  );

  it.effect("with sign-in off, has no code to approve", () =>
    Effect.gen(function* () {
      const s = yield* open(AppRoute.Device({ search: {} }));
      s.loaded("viewer", Viewer.Local());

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
      s.loaded("viewer", signedIn);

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
});
