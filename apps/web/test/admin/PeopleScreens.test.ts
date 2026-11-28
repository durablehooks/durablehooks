/**
 * The People list and one person: what each shows, how honestly "last
 * active" is said, and what ending sessions, disabling and enabling ask
 * for. Each is given what its query would have had, and sent what an
 * operator would do.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect } from "effect";
import { lastActive } from "../../src/admin/domain/People.ts";
import {
  PeoplePageMessage,
  PeoplePageNoDeps,
} from "../../src/admin/pages/people/PeoplePage.ts";
import {
  DisablePerson,
  EnablePerson,
  EndSessions,
  PersonPageMessage,
  PersonPageNoDeps,
} from "../../src/admin/pages/people/PersonPage.ts";
import { LogTag, PeopleTag } from "../../src/admin/queries/tags.ts";
import { AdminRoute } from "../../src/admin/routes.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import { now, person, personDetail, tenant, workspaceId } from "./fixtures.ts";

const disabledAt = DateTime.makeUnsafe("2026-11-27T09:00:00Z");

describe("lastActive", () => {
  it.effect("never claims more than the day it is accurate to", () =>
    Effect.sync(() => {
      expect(lastActive(now, null)).toBe("No session");
      expect(lastActive(now, DateTime.makeUnsafe("2026-11-27T11:58:00Z"))).toBe(
        "Within the last day",
      );
      expect(lastActive(now, DateTime.makeUnsafe("2026-11-24T12:00:00Z"))).toBe(
        "3d ago",
      );
    }),
  );
});

describe("PeoplePage", () => {
  const list = (search: { email?: string } = {}) =>
    HtmlScene.make(PeoplePageNoDeps, {
      route: AdminRoute.People({ search }),
      now,
    });

  it.effect(
    "shows each person's address, name, workspaces and last activity, and marks a disabled one",
    () =>
      Effect.gen(function* () {
        const s = yield* list();
        s.loaded("page", {
          items: [
            person(),
            person({
              id: "usr_jo" as typeof tenant.userId,
              email: "jo@example.test",
              name: "Jo",
              disabledAt,
              lastActiveAt: null,
              workspaceCount: 0,
            }),
          ],
          next: null,
        });

        s.expect(HtmlLocator.role("row")).toHaveCount(3);
        s.expect(
          HtmlLocator.role("link", { name: "mara@example.test" }),
        ).toHaveAttribute("href", "/people/usr_mara");
        s.expect(Locator.text("Mara Lind")).toExist();
        // In its column, and under the name where a phone shows it.
        s.expect(Locator.text("Within the last day")).toExist();
        s.expect(Locator.text("No session")).toExist();
        s.expect(Locator.attr("data-slot", "disabled")).toHaveCount(1);
        s.expect(Locator.attr("data-disabled", "")).toHaveText(
          /jo@example\.test.*Disabled/,
        );
        s.expect(Locator.text("Last active")).toHaveAttribute(
          "title",
          /at most once a day/,
        );
      }),
  );

  it.effect("narrows by a fragment of the address, in the address bar", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(PeoplePageNoDeps, {
        route: AdminRoute.People({ search: {} }),
        now,
      });
      story.loaded("page", { items: [person()], next: null });
      story
        .send(PeoplePageMessage.SubmittedSearch({ text: " mara " }))
        .expectExact(Router.PatchSearch);
      expect(story.pending[0]?.command.args).toMatchObject({
        patch: { email: "mara", before: undefined },
      });
      story.resolve(Router.PatchSearch, "navigated");

      const s = yield* list({ email: "nobody" });
      s.loaded("page", { items: [], next: null });
      s.expect(Locator.text("Nobody matches")).toExist();
    }),
  );

  it.effect("says when there is nobody, while loading, and on failure", () =>
    Effect.gen(function* () {
      const empty = yield* list();
      empty.loaded("page", { items: [], next: null });
      empty.expect(Locator.text("Nobody has an account yet")).toExist();

      const loading = yield* list();
      loading.keepPending("page");
      loading.expect(Locator.text("Loading…")).toExist();

      const failed = yield* list();
      failed.loadFailed(
        "page",
        new Failure({ reason: "forbidden", message: "Not an operator." }),
      );
      failed
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/This account is not an operator/);
    }),
  );
});

describe("PersonPage", () => {
  const props = {
    route: AdminRoute.Person({ params: { userId: tenant.userId } }),
    now,
  };

  it.effect("shows the account, its workspaces and its sessions", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PersonPageNoDeps, props);
      s.loaded("person", personDetail());

      s.expect(
        HtmlLocator.role("heading", { name: "mara@example.test" }),
      ).toExist();
      s.expect(Locator.text("Active: can sign in")).toExist();
      s.expect(Locator.attr("data-slot", "disabled-banner")).toBeAbsent();
      s.expect(HtmlLocator.role("link", { name: "Acme" })).toHaveAttribute(
        "href",
        `/workspaces/${workspaceId}`,
      );
      // Two sessions: when each began and ends, and what holds it.
      s.expect(
        Locator.text("Mozilla/5.0 (Macintosh) Firefox/140.0"),
      ).toHaveCount(2);
      s.expect(Locator.text("4 Dec 2026")).toExist();
      s.expect(Locator.text("Not given")).toExist();
      s.expect(HtmlLocator.role("button", { name: "Disable" })).toExist();
      s.expect(HtmlLocator.role("button", { name: "Enable" })).toBeAbsent();
    }),
  );

  it.effect("marks a disabled account, and says what that does not stop", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PersonPageNoDeps, props);
      s.loaded("person", personDetail({ disabledAt }));

      s.expect(Locator.attr("data-slot", "disabled")).toHaveText("Disabled");
      s.expect(Locator.attr("data-slot", "disabled-banner")).toHaveText(
        /Disabled 3h ago.*cannot sign in.*keep receiving webhooks.*API keys keep working/,
      );
      s.expect(HtmlLocator.role("button", { name: "Enable" })).toExist();
      s.expect(HtmlLocator.role("button", { name: "Disable" })).toBeAbsent();
    }),
  );

  it.effect(
    "ends sessions with or without a reason, and says how many it ended",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(PersonPageNoDeps, props);
        story.loaded("person", personDetail());
        story
          .send(PersonPageMessage.ClickedEndSessions())
          .send(PersonPageMessage.SubmittedEndSessionsForm({}))
          .expectExact(EndSessions);
        expect(story.pending[0]?.command.args).toEqual({
          userId: tenant.userId,
        });
        expect(story.pending[0]?.command.invalidates).toEqual([
          PeopleTag,
          LogTag,
        ]);
        story.resolve(
          EndSessions,
          PersonPageMessage.SucceededEndSessions({ ended: 2 }),
        );
        expect(story.model.asking).toBeNull();
        expect(story.model.notice).toMatch(
          /Ended 2 sessions\. They are signed out everywhere, and can sign in again\./,
        );
      }),
  );

  it.effect("asks before ending sessions, and the reason is optional", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PersonPageNoDeps, props);
      s.loaded("person", personDetail());
      s.click(
        HtmlLocator.role("button", { name: "End sessions" }),
      ).expectNone();
      s.expect(
        Locator.text("Sign mara@example.test out everywhere?"),
      ).toExist();
      s.expect(Locator.attr("data-slot", "consequences")).toHaveText(
        /can sign in again.*not touched/,
      );
      s.expect(Locator.attr("name", "reason")).toHaveAttribute(
        "required",
        false,
      );
    }),
  );

  it.effect(
    "disables only with a reason, and shows the server's refusal in the dialog",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(PersonPageNoDeps, props);
        s.loaded("person", personDetail());
        s.click(HtmlLocator.role("button", { name: "Disable" })).expectNone();
        s.expect(Locator.text("Disable mara@example.test?")).toExist();
        s.expect(Locator.attr("data-slot", "consequences")).toHaveText(
          /no new one can begin.*keep receiving webhooks.*API keys keep working/,
        );
        s.expect(Locator.attr("name", "reason")).toHaveAttribute(
          "required",
          "",
        );

        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [["reason", ""]],
        }).expectNone();
        s.expect(HtmlLocator.role("alert")).toHaveText(/Give a reason/);

        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [["reason", "Abusing the free tier"]],
        }).expectExact(DisablePerson);
        expect(s.pending[0]?.command.args).toEqual({
          userId: tenant.userId,
          reason: "Abusing the free tier",
        });
        expect(s.pending[0]?.command.invalidates).toEqual([PeopleTag, LogTag]);
        // An operator's own account: the server's 409, in its words.
        s.resolve(
          DisablePerson,
          PersonPageMessage.FailedChangeAccount({
            message: "An operator's account cannot be disabled here.",
          }),
        );
        s.expect(Locator.text("Disable mara@example.test?")).toExist();
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "An operator's account cannot be disabled here.",
        );
      }),
  );

  it.effect("enables a disabled account with a reason", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(PersonPageNoDeps, props);
      story.loaded("person", personDetail({ disabledAt }));
      story
        .send(PersonPageMessage.ClickedEnable())
        .send(PersonPageMessage.SubmittedEnableForm({ reason: "Appealed" }))
        .expectExact(EnablePerson);
      expect(story.pending[0]?.command.args).toEqual({
        userId: tenant.userId,
        reason: "Appealed",
      });
      expect(story.pending[0]?.command.invalidates).toEqual([
        PeopleTag,
        LogTag,
      ]);
      story.resolve(EnablePerson, PersonPageMessage.SucceededChangeAccount());
      expect(story.model.asking).toBeNull();
    }),
  );

  it.effect("says when there is no such person", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PersonPageNoDeps, props);
      s.loadFailed(
        "person",
        new Failure({ reason: "not-found", message: "Not here." }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(/No such person/);

      const loading = yield* HtmlScene.make(PersonPageNoDeps, props);
      loading.keepPending("person");
      loading.expect(Locator.text("Loading…")).toExist();
    }),
  );
});
