/**
 * The Log screen and the words it reads the log with. It is given the
 * pages its query would have had, and asked what it shows.
 */
import { describe, expect } from "bun:test";
import { ActionName } from "@durablehooks/tenancy/domain/OperatorAction";
import { OperatorAddress } from "@durablehooks/tenancy/domain/OperatorAddress";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Effect } from "effect";
import * as Actions from "../../src/admin/domain/Actions.ts";
import { Filter, FilterEvents } from "#ui/filter";
import {
  LogPageMessage,
  LogPageNoDeps,
} from "../../src/admin/pages/log/LogPage.ts";
import { AdminRoute } from "../../src/admin/routes.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import { actionId, entry, environmentId, now, operator } from "./fixtures.ts";

type LogSearch = (typeof AdminRoute.Type & { _tag: "Log" })["search"];

/** The Log at an address, with the operators' list answered. */
const open = (search: LogSearch = {}) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(LogPageNoDeps, {
      route: AdminRoute.Log({ search }),
      now,
    });
    s.loaded("operators", [
      new OperatorAddress({ email: operator.email, person: null, you: true }),
      new OperatorAddress({
        email: "ana@example.test",
        person: null,
        you: false,
      }),
    ]);
    return s;
  });

/** Within the list itself, not the filters above it. */
const inList = (locator: Locator.Locator) =>
  Locator.inside(HtmlLocator.role("table"), locator);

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
            "sign-up.invite",
            "sign-up.invite-again",
            "person.end-sessions",
            "person.disable",
            "person.enable",
            "api-key.revoke",
            "environment.suspend",
            "environment.resume",
            "environment.delete",
            "canary.run",
            "slack.channels",
          ].map((name) => [name, Actions.action(name)]),
        );
        expect(phrases).toEqual({
          "operator.sign-in": { text: "Sign in", known: true },
          "sign-up.allow": { text: "Allow an address to sign up", known: true },
          "sign-up.disallow": {
            text: "Stop an address signing up",
            known: true,
          },
          "sign-up.invite": {
            text: "Mail an address that it may sign up",
            known: true,
          },
          "sign-up.invite-again": {
            text: "Mail an address again that it may sign up",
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
          "canary.run": { text: "Run the canary", known: true },
          "slack.channels": { text: "Choose the Slack channels", known: true },
        });
        // Nothing in the past tense, which would claim it was done.
        for (const { text } of Object.values(phrases)) {
          expect(text).not.toMatch(/^\w+ed\b/);
        }
      }),
  );

  it.effect(
    "links a person, a workspace, an environment or the canary to its screen, and nothing else",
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
        // A run of the canary: its screen, narrowed to the one scenario run.
        expect(
          Actions.targetHref({
            kind: "canary",
            id: "*",
            label: "Every scenario",
          }),
        ).toBe("/canary");
        expect(Actions.targetHref({ kind: "canary", id: "retry" })).toBe(
          "/canary?scenario=retry",
        );
        expect(
          Actions.targetHref({ kind: "canary", id: "retry, steady" }),
        ).toBe("/canary");
        // A choice of Slack channels: the Settings screen, where it is made.
        expect(
          Actions.targetHref({
            kind: "slack",
            id: "channels",
            label: "#growth",
          }),
        ).toBe("/settings");
        expect(
          Actions.target({ kind: "canary", id: "*", label: "Every scenario" }),
        ).toEqual({ kind: "Canary", name: "Every scenario" });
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
        s.expect(inList(Locator.text("Suspend an environment"))).toExist();
        s.expect(Locator.text("k3v8q2x9")).toExist();
        // In its column, and on a line of its own where a phone shows it.
        s.expect(Locator.text("Sending spam to a customer")).toHaveCount(2);
        s.expect(Locator.attr("data-slot", "reason")).toHaveText(
          "Sending spam to a customer",
        );
        s.expect(inList(Locator.text("Allow an address to sign up"))).toExist();
        s.expect(Locator.text("mara@example.test")).toExist();
        s.expect(inList(Locator.text("Sign in"))).toExist();
        s.expect(inList(Locator.text("operator@example.test"))).toHaveCount(3);
        s.expect(Locator.attr("data-outcome", "succeeded")).toHaveCount(2);
        s.expect(Locator.attr("data-outcome", "failed")).toHaveCount(1);
        // In its column, and under the action where a phone shows it.
        s.expect(Locator.text("3m ago")).toHaveCount(6);
        // The newest page: no way to newer, and it is kept up to date.
        s.expect(Locator.text("Live")).toExist();
      }),
  );

  it.effect(
    "narrows to what an action was done to, or who did it, when either is followed",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ outcome: "succeeded" });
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

        // Each keeps what the list is already narrowed by.
        s.expect(
          HtmlLocator.role("link", { name: "k3v8q2x9" }),
        ).toHaveAttribute(
          "href",
          "/log?outcome=succeeded&targetKind=environment&targetId=env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
        );
        s.expect(
          HtmlLocator.role("link", { name: "usr_01M8E3EC4TV8ZV9Y0EM9DK4201" }),
        ).toHaveAttribute(
          "href",
          "/log?outcome=succeeded&targetKind=user&targetId=usr_01M8E3EC4TV8ZV9Y0EM9DK4201",
        );
        s.expect(
          HtmlLocator.role("link", { name: "key_01M8E3EC4TV8ZV9Y0EM9DK4201" }),
        ).toHaveAttribute(
          "href",
          "/log?outcome=succeeded&targetKind=api-key&targetId=key_01M8E3EC4TV8ZV9Y0EM9DK4201",
        );
        s.expect(
          inList(HtmlLocator.role("link", { name: "operator@example.test" })),
        ).toHaveCount(3);
        // Every row's operator leads to the same narrowing.
        s.expect(
          HtmlLocator.role("link", {
            name: "operator@example.test",
          }),
        ).toHaveCount(3);
        s.expect(
          Locator.attr(
            "href",
            "/log?operator=operator%40example.test&outcome=succeeded",
          ),
        ).toHaveCount(3);
      }),
  );

  it.effect(
    "says what it is narrowed to, leads to that thing's screen, and clears it",
    () =>
      Effect.gen(function* () {
        const s = yield* open({
          targetKind: "environment",
          targetId: environmentId,
          action: ActionName.make("environment.suspend"),
        });
        s.loaded("page", {
          items: [
            entry(3, {
              action: ActionName.make("environment.suspend"),
              target: {
                kind: "environment",
                id: environmentId,
                label: "k3v8q2x9m4ab",
              },
              reason: "Spam",
            }),
          ],
          next: null,
        });

        const narrowed = Locator.attr("data-slot", "log-target");
        s.expect(narrowed).toHaveText(
          "Only what was done to environment k3v8q2x9m4abClear",
        );
        s.expect(
          Locator.inside(
            narrowed,
            HtmlLocator.role("link", { name: "k3v8q2x9m4ab" }),
          ),
        ).toHaveAttribute("href", `/environments/${environmentId}`);
        s.expect(
          HtmlLocator.role("link", {
            name: "Clear what the list is narrowed to",
          }),
        ).toHaveAttribute("href", "/log?action=environment.suspend");
      }),
  );

  it.effect(
    "narrows by outcome with links, and by action and operator with choices",
    () =>
      Effect.gen(function* () {
        const s = yield* open({ operator: "ana@example.test" });
        s.loaded("page", { items: [entry(1)], next: null });

        const outcomes = HtmlLocator.role("group", { name: "Outcome" });
        s.expect(outcomes).toExist();
        s.expect(
          Locator.inside(outcomes, HtmlLocator.role("link", { name: "All" })),
        ).toHaveAttribute("aria-current", "true");
        s.expect(
          Locator.inside(
            outcomes,
            HtmlLocator.role("link", { name: "Never ended" }),
          ),
        ).toHaveAttribute(
          "href",
          "/log?operator=ana%40example.test&outcome=started",
        );
        s.expect(
          Locator.inside(
            outcomes,
            HtmlLocator.role("link", { name: "Failed" }),
          ),
        ).toHaveAttribute(
          "href",
          "/log?operator=ana%40example.test&outcome=failed",
        );

        s.childEmit(
          Filter,
          "action",
          FilterEvents.Picked({ value: "person.disable" }),
        ).expectExact(Router.PatchSearch);
        expect(s.pending[0]?.command.args).toMatchObject({
          patch: { action: "person.disable", before: undefined },
        });
        s.resolve(Router.PatchSearch, "navigated");

        s.childEmit(
          Filter,
          "operator",
          FilterEvents.Picked({ value: "" }),
        ).expectExact(Router.PatchSearch);
        expect(s.pending[0]?.command.args).toMatchObject({
          patch: { operator: undefined, before: undefined },
        });
        s.resolve(Router.PatchSearch, "navigated");
      }),
  );

  it.effect("offers every known action and every operator to narrow by", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(LogPageNoDeps, {
        route: AdminRoute.Log({ search: { operator: "gone@example.test" } }),
        now,
      });
      story.loaded("operators", [
        new OperatorAddress({ email: operator.email, person: null, you: true }),
      ]);
      story.loaded("page", { items: [], next: null });
      story
        .send(LogPageMessage.PickedActionFilter({ value: "not an action" }))
        .expectExact(Router.PatchSearch);
      // Something that is no action's name narrows nothing.
      expect(story.pending[0]?.command.args).toMatchObject({
        patch: { action: undefined },
      });
      story.resolve(Router.PatchSearch, "navigated");
      expect(
        story.queryInfo.find((each) => each.name === "page")?.args,
      ).toEqual({
        before: undefined,
        operator: "gone@example.test",
        action: undefined,
        outcome: undefined,
        target: undefined,
      });
    }),
  );

  it.effect(
    "leaves the operator filter off a phone, unless the list is narrowed by one",
    () =>
      Effect.gen(function* () {
        /** The props the screen gives its operator filter. */
        const operatorFilter = (node: unknown): unknown => {
          if (typeof node !== "object" || node === null) {
            return undefined;
          }
          const each = node as {
            _tag?: string;
            key?: string;
            props?: unknown;
            children?: ReadonlyArray<unknown>;
          };
          if (each._tag === "Child" && each.key === "operator") {
            return each.props;
          }
          for (const child of each.children ?? []) {
            const found = operatorFilter(child);
            if (found !== undefined) {
              return found;
            }
          }
          return undefined;
        };

        const everything = yield* open();
        everything.loaded("page", { items: [], next: null });
        expect(operatorFilter(everything.root)).toMatchObject({
          value: "",
          hideBelow: "sm",
        });

        const narrowed = yield* open({ operator: "ana@example.test" });
        narrowed.loaded("page", { items: [], next: null });
        const props = operatorFilter(narrowed.root);
        expect(props).toMatchObject({ value: "ana@example.test" });
        expect(props).not.toHaveProperty("hideBelow");
      }),
  );

  it.effect("asks for a target only with both its kind and identifier", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(LogPageNoDeps, {
        route: AdminRoute.Log({ search: { targetKind: "environment" } }),
        now,
      });
      story.loaded("operators", []);
      story.loaded("page", { items: [], next: null });
      expect(
        story.queryInfo.find((each) => each.name === "page")?.args,
      ).toMatchObject({ target: undefined });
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

        s.expect(inList(Locator.text("Sign in"))).toExist();
        s.expect(Locator.text("Signed in")).toBeAbsent();
        s.expect(Locator.attr("data-outcome", "failed")).toHaveText("Failed");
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

      s.expect(Locator.attr("data-outcome", "started")).toHaveText(
        "Never ended",
      );
      s.expect(Locator.attr("data-outcome", "started")).toHaveAttribute(
        "title",
        /may or may not have taken effect/,
      );
      s.expect(inList(Locator.attr("data-tone", "warning"))).toExist();
      s.expect(Locator.attr("data-outcome", "interrupted")).toExist();
      s.expect(Locator.attr("data-outcome", "succeeded")).toBeAbsent();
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

        s.expect(inList(Locator.tag("code"))).toHaveText("billing.refund");
      }),
  );

  it.effect(
    "pages back through the log, newest first, keeping its filters",
    () =>
      Effect.gen(function* () {
        const first = yield* open({ outcome: "failed" });
        first.loaded("page", {
          items: [entry(2), entry(1)],
          next: actionId(1),
        });
        first
          .expect(HtmlLocator.role("link", { name: "Older" }))
          .toHaveAttribute("href", `/log?before=${actionId(1)}&outcome=failed`);
        first.expect(HtmlLocator.role("link", { name: "Newest" })).toBeAbsent();

        const older = yield* open({ before: actionId(1), outcome: "failed" });
        older.loaded("page", { items: [entry(0)], next: null });
        older
          .expect(HtmlLocator.role("link", { name: "Newest" }))
          .toHaveAttribute("href", "/log?outcome=failed");
        older.expect(HtmlLocator.role("link", { name: "Older" })).toBeAbsent();
        older.expect(Locator.text("Live")).toBeAbsent();
      }),
  );

  it.effect("says when there is nothing, and when it could not be read", () =>
    Effect.gen(function* () {
      const empty = yield* open();
      empty.loaded("page", { items: [], next: null });
      empty.expect(Locator.text("Nothing in the log yet")).toExist();

      const narrowed = yield* open({ outcome: "interrupted" });
      narrowed.loaded("page", { items: [], next: null });
      narrowed.expect(Locator.text("Nothing matches")).toExist();
      narrowed
        .expect(HtmlLocator.role("link", { name: "Show everything" }))
        .toHaveAttribute("href", "/log");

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
