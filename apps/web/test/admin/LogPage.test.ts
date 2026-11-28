/**
 * The Log screen and the words it reads the log with. It is given the
 * pages its query would have had, and asked what it shows.
 */
import { describe, expect } from "bun:test";
import { ActionName } from "@durablehooks/tenancy/domain/OperatorAction";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator } from "@effect/ui/testing";
import { Effect } from "effect";
import * as Actions from "../../src/admin/domain/Actions.ts";
import { LogPageNoDeps } from "../../src/admin/pages/log/LogPage.ts";
import { AdminRoute } from "../../src/admin/routes.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import { actionId, entry, now } from "./fixtures.ts";

const open = (before?: ReturnType<typeof actionId>) =>
  HtmlScene.make(LogPageNoDeps, {
    route: AdminRoute.Log({ search: before === undefined ? {} : { before } }),
    now,
  });

describe("Actions", () => {
  it.effect(
    "reads each action the server names, and shows one it does not know as named",
    () =>
      Effect.sync(() => {
        expect(Actions.action("environment.suspend")).toEqual({
          text: "Suspend an environment",
          known: true,
        });
        expect(Actions.action("person.disable").text).toBe(
          "Disable an account",
        );
        expect(Actions.action("operator.sign-in").text).toBe("Sign in");
        expect(Actions.action("billing.refund")).toEqual({
          text: "billing.refund",
          known: false,
        });
      }),
  );

  it.effect(
    "names each action the server records, and never as done: its outcome says that",
    () =>
      Effect.sync(() => {
        const phrases = Object.fromEntries(
          [
            "operator.sign-in",
            "sign-up.allow",
            "sign-up.disallow",
            "person.end-sessions",
            "person.disable",
            "person.enable",
            "api-key.revoke",
            "environment.suspend",
            "environment.resume",
            "environment.delete",
          ].map((name) => [name, Actions.action(name)]),
        );
        expect(phrases).toEqual({
          "operator.sign-in": { text: "Sign in", known: true },
          "sign-up.allow": { text: "Allow an address to sign up", known: true },
          "sign-up.disallow": {
            text: "Stop an address signing up",
            known: true,
          },
          "person.end-sessions": {
            text: "End a person's sessions",
            known: true,
          },
          "person.disable": { text: "Disable an account", known: true },
          "person.enable": { text: "Enable an account", known: true },
          "api-key.revoke": { text: "Revoke an API key", known: true },
          "environment.suspend": {
            text: "Suspend an environment",
            known: true,
          },
          "environment.resume": { text: "Resume an environment", known: true },
          "environment.delete": { text: "Delete an environment", known: true },
        });
        // Nothing in the past tense, which would claim it was done.
        for (const { text } of Object.values(phrases)) {
          expect(text).not.toMatch(/^\w+ed\b/);
        }
      }),
  );

  it.effect(
    "links a person, a workspace or an environment to its screen, and nothing else",
    () =>
      Effect.sync(() => {
        expect(
          Actions.targetHref({
            kind: "user",
            id: "usr_01M8E3EC4TV8ZV9Y0EM9DK4200",
          }),
        ).toBe("/people/usr_01M8E3EC4TV8ZV9Y0EM9DK4200");
        expect(
          Actions.targetHref({
            kind: "environment",
            id: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
            label: "k3v8q2x9",
          }),
        ).toBe("/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC");
        expect(
          Actions.targetHref({
            kind: "workspace",
            id: "wsp_01M8E3EC4TV8ZV9Y0EM9DK4200",
          }),
        ).toBe("/workspaces/wsp_01M8E3EC4TV8ZV9Y0EM9DK4200");
        expect(Actions.targetHref({ kind: "api-key", id: "key_1" })).toBeNull();
        expect(
          Actions.targetHref({ kind: "sign-up-address", id: "a@example.test" }),
        ).toBeNull();
        // An identifier that is not one leads nowhere.
        expect(
          Actions.targetHref({ kind: "environment", id: "nobody" }),
        ).toBeNull();
      }),
  );

  it.effect("names a target by its label when the log kept one", () =>
    Effect.sync(() => {
      expect(
        Actions.target({ kind: "environment", id: "env_1", label: "k3v8q2x9" }),
      ).toEqual({ kind: "Environment", name: "k3v8q2x9" });
      expect(Actions.target({ kind: "user", id: "usr_1" })).toEqual({
        kind: "Person",
        name: "usr_1",
      });
      expect(Actions.target({ kind: "gadget", id: "g_1" }).kind).toBe("gadget");
    }),
  );
});

describe("LogPage", () => {
  it.effect(
    "shows each entry: what, to what, who, why, how it ended, when",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("page", {
          items: [
            entry(3, {
              action: ActionName.make("environment.suspend"),
              target: { kind: "environment", id: "env_1", label: "k3v8q2x9" },
              reason: "Sending spam to a customer",
            }),
            entry(2, {
              action: ActionName.make("sign-up.allow"),
              target: { kind: "sign-up-address", id: "mara@example.test" },
              outcome: "failed",
            }),
            entry(1),
          ],
          next: null,
        });

        s.expect(HtmlLocator.role("row")).toHaveCount(4);
        s.expect(Locator.text("Suspend an environment")).toExist();
        s.expect(Locator.text("k3v8q2x9")).toExist();
        // In its column, and on a line of its own where a phone shows it.
        s.expect(Locator.text("Sending spam to a customer")).toHaveCount(2);
        s.expect(Locator.attr("data-slot", "reason")).toHaveText(
          "Sending spam to a customer",
        );
        s.expect(Locator.text("Allow an address to sign up")).toExist();
        s.expect(Locator.text("mara@example.test")).toExist();
        s.expect(Locator.text("Sign in")).toExist();
        s.expect(Locator.text("operator@example.test")).toHaveCount(3);
        s.expect(Locator.text("Succeeded")).toHaveCount(2);
        s.expect(Locator.text("Failed")).toExist();
        // In its column, and under the action where a phone shows it.
        s.expect(Locator.text("3m ago")).toHaveCount(6);
        // The newest page: no way to newer, and it is kept up to date.
        s.expect(Locator.text("Live")).toExist();
      }),
  );

  it.effect(
    "links what an action was done to, where it has a screen of its own",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("page", {
          items: [
            entry(3, {
              action: ActionName.make("environment.suspend"),
              target: {
                kind: "environment",
                id: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
                label: "k3v8q2x9",
              },
              reason: "Spam",
            }),
            entry(2, {
              action: ActionName.make("person.disable"),
              target: { kind: "user", id: "usr_01M8E3EC4TV8ZV9Y0EM9DK4201" },
              reason: "Abuse",
            }),
            entry(1, {
              action: ActionName.make("api-key.revoke"),
              target: { kind: "api-key", id: "key_01M8E3EC4TV8ZV9Y0EM9DK4201" },
              reason: "Leaked",
            }),
          ],
          next: null,
        });

        s.expect(
          HtmlLocator.role("link", { name: "k3v8q2x9" }),
        ).toHaveAttribute(
          "href",
          "/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
        );
        s.expect(
          HtmlLocator.role("link", { name: "usr_01M8E3EC4TV8ZV9Y0EM9DK4201" }),
        ).toHaveAttribute("href", "/people/usr_01M8E3EC4TV8ZV9Y0EM9DK4201");
        // A key has no screen of its own.
        s.expect(Locator.text("key_01M8E3EC4TV8ZV9Y0EM9DK4201")).toExist();
        s.expect(
          HtmlLocator.role("link", { name: "key_01M8E3EC4TV8ZV9Y0EM9DK4201" }),
        ).toBeAbsent();
      }),
  );

  it.effect(
    "never says a refused action happened: a failed sign-in reads as a sign-in that failed",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("page", {
          items: [entry(1, { outcome: "failed", operatorUserId: null })],
          next: null,
        });

        s.expect(Locator.text("Sign in")).toExist();
        s.expect(Locator.text("Signed in")).toBeAbsent();
        s.expect(Locator.text("Failed")).toExist();
      }),
  );

  it.effect("sets an action that never ended apart from one that did", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("page", {
        items: [
          entry(2, {
            action: ActionName.make("environment.delete"),
            target: { kind: "environment", id: "env_1" },
            reason: "Asked to by its owner",
            outcome: "started",
            endedAt: null,
          }),
          entry(1, { outcome: "interrupted" }),
        ],
        next: null,
      });

      s.expect(Locator.text("Never ended")).toExist();
      s.expect(Locator.attr("data-outcome", "started")).toHaveAttribute(
        "title",
        /may or may not have taken effect/,
      );
      s.expect(Locator.attr("data-tone", "warning")).toExist();
      s.expect(Locator.text("Interrupted")).toExist();
      s.expect(Locator.text("Succeeded")).toBeAbsent();
    }),
  );

  it.effect(
    "shows an action it does not know by the name the server gave",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("page", {
          items: [entry(1, { action: ActionName.make("billing.refund") })],
          next: null,
        });

        s.expect(Locator.tag("code")).toHaveText("billing.refund");
      }),
  );

  it.effect("pages back through the log, newest first", () =>
    Effect.gen(function* () {
      const first = yield* open();
      first.loaded("page", { items: [entry(2), entry(1)], next: actionId(1) });
      first
        .expect(HtmlLocator.role("link", { name: "Older" }))
        .toHaveAttribute("href", `/log?before=${actionId(1)}`);
      first.expect(HtmlLocator.role("link", { name: "Newest" })).toBeAbsent();

      const older = yield* open(actionId(1));
      older.loaded("page", { items: [entry(0)], next: null });
      older
        .expect(HtmlLocator.role("link", { name: "Newest" }))
        .toHaveAttribute("href", "/log");
      older.expect(HtmlLocator.role("link", { name: "Older" })).toBeAbsent();
      older.expect(Locator.text("Live")).toBeAbsent();
    }),
  );

  it.effect("says when there is nothing, and when it could not be read", () =>
    Effect.gen(function* () {
      const empty = yield* open();
      empty.loaded("page", { items: [], next: null });
      empty.expect(Locator.text("Nothing in the log yet")).toExist();

      const loading = yield* open();
      loading.keepPending("page");
      loading.expect(Locator.text("Loading…")).toExist();

      const failed = yield* open();
      failed.loadFailed(
        "page",
        new Failure({
          reason: "unreachable",
          message: "The service could not be reached. Try again.",
        }),
      );
      failed
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          /This could not be loaded.*The service could not be reached/,
        );

      const refused = yield* open();
      refused.loadFailed(
        "page",
        new Failure({
          reason: "forbidden",
          message: "This account is not an operator.",
        }),
      );
      refused
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/This account is not an operator/);

      const signedOut = yield* open();
      signedOut.loadFailed(
        "page",
        new Failure({ reason: "signed-out", message: "Sign in." }),
      );
      signedOut
        .expect(HtmlLocator.role("link", { name: "Sign in again" }))
        .toExist();
    }),
  );
});
