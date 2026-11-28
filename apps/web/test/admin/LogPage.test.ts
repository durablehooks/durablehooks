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
          text: "Suspended an environment",
          known: true,
        });
        expect(Actions.action("person.disable").text).toBe(
          "Disabled an account",
        );
        expect(Actions.action("operator.sign-in").text).toBe("Signed in");
        expect(Actions.action("billing.refund")).toEqual({
          text: "billing.refund",
          known: false,
        });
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
        s.expect(Locator.text("Suspended an environment")).toExist();
        s.expect(Locator.text("k3v8q2x9")).toExist();
        s.expect(Locator.text("Sending spam to a customer")).toExist();
        s.expect(Locator.text("Allowed an address to sign up")).toExist();
        s.expect(Locator.text("mara@example.test")).toExist();
        s.expect(Locator.text("Signed in")).toExist();
        s.expect(Locator.text("operator@example.test")).toHaveCount(3);
        s.expect(Locator.text("Succeeded")).toHaveCount(2);
        s.expect(Locator.text("Failed")).toExist();
        // In its column, and under the action where a phone shows it.
        s.expect(Locator.text("3m ago")).toHaveCount(6);
        // The newest page: no way to newer, and it is kept up to date.
        s.expect(Locator.text("Live")).toExist();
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
