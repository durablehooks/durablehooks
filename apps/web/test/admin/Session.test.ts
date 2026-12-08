/**
 * Who gets in, and what they are shown around the screens: the way in, the
 * way out for an account that is not an operator's, the layout and its
 * navigation, and how the API's failures are named. Each is given what its
 * query would have had, and sent what a person would do.
 */
import { describe, expect } from "bun:test";
import { OperatorSignInMethods } from "@durablehooks/api/AdminApi";
import { CanaryEventId } from "@durablehooks/api/Canary";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Effect, Redacted } from "effect";
import { AppMessage, AppNoDeps, LeaveAccount } from "../../src/admin/App.ts";
import { Viewer } from "../../src/admin/domain/Viewer.ts";
import {
  ControlPlaneMessage,
  ControlPlaneNoDeps,
  SignOut,
} from "../../src/admin/pages/ControlPlane.ts";
import {
  refusal,
  refused,
  SignInPageMessage,
  SignInPageNoDeps,
  SubmitCredentials,
} from "../../src/admin/pages/signin/SignInPage.ts";
import { AdminRoute } from "../../src/admin/routes.ts";
import * as Failure from "../../src/admin/services/Failure.ts";
import { SignInRefused } from "../../src/admin/services/SignIn.ts";
import { now, operator } from "./fixtures.ts";

const passkeysOff = new OperatorSignInMethods({ passkeys: false });

describe("SignInPage", () => {
  it.effect("sends the address and the password, redacted", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SignInPageNoDeps, {});
      story.loaded("methods", passkeysOff);
      story
        .send(
          SignInPageMessage.SubmittedForm({
            email: "operator@example.test",
            password: Redacted.make("correct horse"),
          }),
        )
        .expectExact(SubmitCredentials);
      const args = story.pending[0]?.command.args as
        { readonly email: string; readonly password: unknown } | undefined;
      expect(args?.email).toBe("operator@example.test");
      expect(Redacted.isRedacted(args?.password)).toBe(true);
      story.resolve(
        SubmitCredentials,
        SignInPageMessage.FailedSignIn({ message: refused }),
      );
      // Nothing typed is kept: only what went wrong.
      expect(story.model).toEqual({ error: refused, passkeyError: null });
    }),
  );

  it.effect(
    "says one thing to a wrong password and to someone who is not an operator",
    () =>
      Effect.sync(() => {
        // The admin Worker answers both as Better Auth answers a wrong password.
        expect(refusal(new SignInRefused({ status: 401 }))).toBe(refused);
        expect(refusal(new SignInRefused({ status: 403 }))).toBe(refused);
        expect(refusal(new SignInRefused({ status: 0 }))).toMatch(
          /could not be reached/,
        );
        expect(refusal(new SignInRefused({ status: 429 }))).toMatch(/Too many/);
        expect(refusal(new SignInRefused({ status: 503 }))).toMatch(
          /not working just now/,
        );
      }),
  );

  it.effect(
    "says it is the control plane, and offers no way to make an account",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignInPageNoDeps, {});
        s.loaded("methods", passkeysOff);

        // The title says it is the control plane; no badge says it again.
        s.expect(Locator.text("Sign in to the control plane")).toExist();
        s.expect(Locator.text("Control plane")).toBeAbsent();
        s.expect(HtmlLocator.label("Email")).toExist();
        s.expect(HtmlLocator.label("Password")).toExist();
        s.expect(HtmlLocator.label("Name")).toBeAbsent();
        s.expect(Locator.text("Create an account")).toBeAbsent();

        s.fire(Locator.tag("form"), "submit", {
          entries: [
            ["email", "operator@example.test"],
            ["password", "wrong"],
          ],
        }).expectExact(SubmitCredentials);
        s.resolve(
          SubmitCredentials,
          SignInPageMessage.FailedSignIn({ message: refused }),
        );
        s.expect(HtmlLocator.role("alert")).toHaveText(refused);
      }),
  );
});

describe("App", () => {
  const open = (route: AdminRoute) =>
    HtmlScene.make(AppNoDeps, { route, startedAt: now });

  it.effect("shows the way in at whatever address was opened", () =>
    Effect.gen(function* () {
      const s = yield* open(AdminRoute.Log({ search: {} }));
      s.keepPending("viewer");
      s.expect(Locator.attr("aria-busy", "true")).toExist();

      const signedOut = yield* open(AdminRoute.Log({ search: {} }));
      signedOut.loaded("viewer", Viewer.SignedOut());
      // The way in is its own component, kept while the address changes.
      expect(signedOut.root).toMatchObject({ _tag: "Child", key: "way-in" });
    }),
  );

  it.effect("shows an account that is not an operator's only the way out", () =>
    Effect.gen(function* () {
      const s = yield* open(AdminRoute.SignUp());
      s.loaded("viewer", Viewer.NotOperator({ email: "tenant@example.test" }));

      s.expect(Locator.text("This account is not an operator")).toExist();
      // Who is in, and the one thing to do, which its button says.
      s.expect(Locator.text("Signed in as tenant@example.test")).toExist();
      s.expect(Locator.text("Sign out, then")).toBeAbsent();

      s.click(HtmlLocator.role("button", { name: "Sign out" })).expectExact(
        LeaveAccount,
      );
      s.resolve(LeaveAccount, AppMessage.FailedSignOut());
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "Signing out did not work. Try again.",
      );
    }),
  );

  it.effect(
    "shows an operator the screen the address names, in the layout",
    () =>
      Effect.gen(function* () {
        const s = yield* open(AdminRoute.SignUp());
        s.loaded("viewer", Viewer.Operator({ operator }));

        expect(s.root).toMatchObject({
          _tag: "Child",
          key: "control-plane",
          props: {
            route: { _tag: "SignUp" },
            operator: { email: operator.email },
          },
        });
      }),
  );

  it.effect("opens on the Overview at the root, going nowhere else", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(AppNoDeps, {
        route: AdminRoute.Overview({ search: {} }),
        startedAt: now,
      });
      // Nothing is asked of the router: the root is the Overview's address.
      expect(story.pending).toEqual([]);
      story.loaded("viewer", Viewer.Operator({ operator }));

      const s = yield* open(AdminRoute.Overview({ search: {} }));
      s.loaded("viewer", Viewer.Operator({ operator }));
      expect(s.root).toMatchObject({
        _tag: "Child",
        key: "control-plane",
        props: { route: { _tag: "Overview", search: { window: "24h" } } },
      });
    }),
  );

  it.effect("says so when nothing answered", () =>
    Effect.gen(function* () {
      const s = yield* open(AdminRoute.Log({ search: {} }));
      s.loadFailed(
        "viewer",
        new Failure.Failure({ reason: "unreachable", message: "x" }),
      );

      s.expect(
        Locator.text("The control plane could not be reached"),
      ).toExist();
    }),
  );
});

describe("ControlPlane", () => {
  const open = (
    route: Parameters<typeof ControlPlaneNoDeps>[1]["props"]["route"],
  ) => HtmlScene.make(ControlPlaneNoDeps, { route, operator, now });

  it.effect(
    "says it is the control plane, whose session it is, and where to go",
    () =>
      Effect.gen(function* () {
        const s = yield* open(AdminRoute.Log({ search: {} }));

        s.expect(Locator.text("Control plane")).toExist();
        s.expect(Locator.attr("data-slot", "operator")).toHaveText(
          "operator@example.test",
        );
        s.expect(HtmlLocator.role("button", { name: "Sign out" })).toExist();
        const nav = HtmlLocator.role("navigation", { name: "Control plane" });
        s.expect(nav).toExist();
        // The screens, in the sidebar's groups, Settings at its foot.
        for (const [name, address] of [
          ["Overview", "/"],
          ["Workspaces", "/workspaces"],
          ["People", "/people"],
          ["Sign-up", "/sign-up"],
          ["Canary", "/canary"],
          ["Log", "/log"],
          ["Secrets key", "/secrets-key"],
          ["Operators", "/operators"],
          ["Settings", "/settings"],
        ] as const) {
          s.expect(HtmlLocator.role("link", { name })).toHaveAttribute(
            "href",
            address,
          );
        }
        for (const heading of ["Directory", "Service"]) {
          s.expect(HtmlLocator.role("heading", { name: heading })).toExist();
        }
        s.expect(HtmlLocator.role("link", { name: "Log" })).toHaveAttribute(
          "aria-current",
          "page",
        );
        s.expect(Locator.attr("aria-current", "page")).toHaveCount(1);
        // The find is in the strip over the screen, not in the sidebar.
        s.expect(
          Locator.inside(
            Locator.tag("aside"),
            Locator.attr("data-slot", "find-form"),
          ),
        ).toHaveCount(0);
        s.expect(Locator.attr("data-slot", "find-form")).toExist();
      }),
  );

  it.effect(
    "keeps a list current in the sidebar on the screens it opens, and shows them",
    () =>
      Effect.gen(function* () {
        for (const [route, screen, path] of [
          [
            AdminRoute.Workspace({
              params: { workspaceId: WorkspaceId.make("wsp_acme") },
            }),
            "Workspaces",
            "/workspaces/wsp_acme",
          ],
          [
            AdminRoute.Environment({
              params: {
                environmentId: EnvironmentId.make(
                  "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
                ),
              },
            }),
            "Workspaces",
            "/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
          ],
          [
            AdminRoute.Person({ params: { userId: UserId.make("usr_mara") } }),
            "People",
            "/people/usr_mara",
          ],
          [
            AdminRoute.CanaryEvent({
              params: { eventId: CanaryEventId.make("evt_01JE4Q017M") },
            }),
            "Canary",
            "/canary/events/evt_01JE4Q017M",
          ],
          [
            AdminRoute.Canary({ search: { scenario: "retry" } }),
            "Canary",
            "/canary",
          ],
        ] as const) {
          const s = yield* open(route);
          s.expect(HtmlLocator.role("link", { name: screen })).toHaveAttribute(
            "aria-current",
            "page",
          );
          s.expect(Locator.attr("aria-current", "page")).toHaveCount(1);
          // The screen itself is a child, keyed by the address's path.
          expect(s.get(Locator.tag("main"))).toMatchObject({
            children: [{ _tag: "Child", key: path, props: { route } }],
          });
        }

        // Settings, at the sidebar's foot, is current on its own screen,
        // which is given the time.
        const settings = yield* open(AdminRoute.Settings());
        settings
          .expect(HtmlLocator.role("link", { name: "Settings" }))
          .toHaveAttribute("aria-current", "page");
        expect(settings.get(Locator.tag("main"))).toMatchObject({
          children: [{ _tag: "Child", key: "/settings", props: { now } }],
        });

        // What was found can be anything: nothing is current.
        const found = yield* open(AdminRoute.Find({ search: { q: "acme" } }));
        found.expect(Locator.attr("aria-current", "page")).toHaveCount(0);
      }),
  );

  it.effect(
    "folds the sidebar on a narrow window, open only at the address it was opened at",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(ControlPlaneNoDeps, {
          route: AdminRoute.Log({ search: {} }),
          operator,
          now,
        });
        story.send(ControlPlaneMessage.ClickedSidebarToggle());
        expect(story.model.navOpenAt).toBe("/log");
        story.send(ControlPlaneMessage.ClickedSidebarToggle());
        expect(story.model.navOpenAt).toBe(null);

        // The button says what it opens and whether it is open.
        const s = yield* open(AdminRoute.Log({ search: {} }));
        const toggle = HtmlLocator.role("button", { name: "Menu" });
        s.expect(toggle).toHaveAttribute("aria-expanded", "false");
        s.expect(toggle).toHaveAttribute(
          "aria-controls",
          "control-plane-sidebar",
        );
        s.click(toggle);
        s.expect(toggle).toHaveAttribute("aria-expanded", "true");
      }),
  );

  it.effect("signs out from the sidebar, and says so if it did not work", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(ControlPlaneNoDeps, {
        route: AdminRoute.Log({ search: {} }),
        operator,
        now,
      });
      story.send(ControlPlaneMessage.ClickedSignOut()).expectExact(SignOut);
      story.resolve(SignOut, ControlPlaneMessage.FailedSignOut());
      expect(story.model.signOutFailed).toBe(true);
    }),
  );

  it.effect("says plainly that an address leads nowhere", () =>
    Effect.gen(function* () {
      const s = yield* open(
        AdminRoute.NotFound({ params: { "*": "nowhere" } }),
      );

      s.expect(Locator.text("Page not found")).toExist();
      s.expect(
        HtmlLocator.role("link", { name: "Open the Overview" }),
      ).toHaveAttribute("href", "/");
    }),
  );
});

describe("Failure", () => {
  it.effect(
    "names each refusal of the admin API, in its own words when it has some",
    () =>
      Effect.sync(() => {
        const of = (error: object) => Failure.from(error);
        expect(of({ _tag: "Unauthorized", message: "Sign in." }).reason).toBe(
          "signed-out",
        );
        expect(
          of({
            _tag: "Forbidden",
            message: "This account is not an operator.",
          }),
        ).toMatchObject({
          reason: "forbidden",
          message: "This account is not an operator.",
        });
        expect(of({ _tag: "PersonNotFound", userId: "usr_1" })).toMatchObject({
          reason: "not-found",
          message: "This does not exist, or no longer does.",
        });
        expect(
          of({
            _tag: "OperatorAccount",
            userId: "usr_1",
            message: "An operator.",
          }),
        ).toMatchObject({ reason: "conflict", message: "An operator." });
        expect(
          of({ _tag: "ServiceUnavailable", message: "Try again." }),
        ).toMatchObject({ reason: "unreachable", message: "Try again." });
        // A dropped connection says nothing a person can act on.
        expect(
          of({ _tag: "HttpClientError", message: "fetch failed: ECONNRESET" }),
        ).toMatchObject({
          reason: "unreachable",
          message: "The control plane could not be reached. Try again.",
        });
      }),
  );
});
