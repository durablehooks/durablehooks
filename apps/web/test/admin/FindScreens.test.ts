/**
 * The find: the field in the strip over the screens, and the screen it
 * opens. The field is
 * sent what an operator would paste; the screen is given what the API
 * would have answered. A whole API key is refused before anything is
 * asked, and never reaches the address.
 */
import { describe, expect } from "bun:test";
import {
  EnvironmentHit,
  PersonHit,
  WorkspaceHit,
} from "@durablehooks/tenancy/application/Find";
import { UserId } from "@durablehooks/tenancy/domain/UserId";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Effect, Redacted } from "effect";
import {
  ControlPlaneMessage,
  ControlPlaneNoDeps,
  secretRefused,
} from "../../src/admin/pages/ControlPlane.ts";
import {
  FindPageMessage,
  FindPageNoDeps,
} from "../../src/admin/pages/find/FindPage.ts";
import { AdminRoute } from "../../src/admin/routes.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import {
  environmentId,
  now,
  operator,
  slug,
  tenant,
  workspaceId,
} from "./fixtures.ts";

/** A whole API key, as its owner was once shown it. */
const secret = "dh_Ab3dE9qLm7Tz0Xw2Vn5Rk8Hs4Yc6";

const environmentHit = new EnvironmentHit({
  environmentId,
  slug,
  name: "production",
  workspaceId,
  workspaceName: "Acme",
  matched: "key",
});

const personHit = new PersonHit({
  userId: tenant.userId,
  email: tenant.email,
  name: "Mara Lind",
});

const workspaceHit = new WorkspaceHit({ workspaceId, name: "Acme" });

describe("The strip's find", () => {
  const bar = () =>
    HtmlScene.make(ControlPlaneNoDeps, {
      route: AdminRoute.Log({ search: {} }),
      operator,
      now,
    });

  it.effect(
    "opens the Find screen for what was pasted, sending only what it was read as",
    () =>
      Effect.gen(function* () {
        const s = yield* bar();
        s.expect(HtmlLocator.role("search", { name: "Find" })).toExist();

        // Of an ingest URL, the path to its slug: never a token in its
        // query, nor a password before its host.
        s.fire(Locator.attr("data-slot", "find-form"), "submit", {
          entries: [
            [
              "q",
              `  https://sender:hunter2@in.example.test/in/${slug}/stripe?token=t0p-s3cret `,
            ],
          ],
        }).expectExact(Router.Push);
        expect(s.pending[0]?.command.args).toEqual({
          route: AdminRoute.Find({ search: { q: `/in/${slug}` } }),
        });
        expect(JSON.stringify(s.pending[0]?.command.args)).not.toMatch(
          /hunter2|t0p-s3cret/,
        );
        s.resolve(Router.Push, "navigated");
      }),
  );

  it.effect(
    "refuses an API key: goes nowhere, says why by the field, and keeps none of it",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(ControlPlaneNoDeps, {
          route: AdminRoute.Log({ search: {} }),
          operator,
          now,
        });
        story.send(
          ControlPlaneMessage.SubmittedFind({ text: Redacted.make(secret) }),
        );
        // Nothing is asked and nothing is opened: no address carries it.
        story.expectNone();
        expect(story.model).toEqual({
          signOutFailed: false,
          findRefused: true,
          finds: 1,
          navOpenAt: null,
        });
        expect(JSON.stringify(story.model)).not.toContain("dh_");

        // Pasted with the header it came in, too.
        story.send(
          ControlPlaneMessage.SubmittedFind({
            text: Redacted.make(`Authorization: Bearer ${secret}`),
          }),
        );
        story.expectNone();
        expect(story.model.findRefused).toBe(true);

        story.send(ControlPlaneMessage.ClickedDismissFindRefusal());
        expect(story.model.findRefused).toBe(false);
      }),
  );

  it.effect("says so beside the field, in words that say what to paste", () =>
    Effect.gen(function* () {
      const s = yield* bar();
      s.fire(Locator.attr("data-slot", "find-form"), "submit", {
        entries: [["q", secret]],
      }).expectNone();

      s.expect(Locator.attr("data-slot", "find-refused")).toHaveText(
        secretRefused,
      );
      s.expect(Locator.attr("data-slot", "find-refused")).toHaveAttribute(
        "role",
        "alert",
      );
      expect(secretRefused).toMatch(/first nine characters/);
      s.expect(HtmlLocator.role("searchbox", { name: "Find" })).toHaveAttribute(
        "aria-describedby",
        "find-refused",
      );
      // Under the strip, beside the screen, where the field is: not in the
      // sidebar, which a narrow window folds away.
      s.expect(
        Locator.inside(
          Locator.tag("aside"),
          Locator.attr("data-slot", "find-refused"),
        ),
      ).toHaveCount(0);
    }),
  );

  it.effect("does nothing for an empty field, and passes a key's hint on", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(ControlPlaneNoDeps, {
        route: AdminRoute.Log({ search: {} }),
        operator,
        now,
      });
      story.send(
        ControlPlaneMessage.SubmittedFind({ text: Redacted.make("  ") }),
      );
      story.expectNone();

      story
        .send(
          ControlPlaneMessage.SubmittedFind({
            text: Redacted.make("dh_Ab3dE9…"),
          }),
        )
        .expectExact(Router.Push);
      expect(story.pending[0]?.command.args).toEqual({
        // The hint itself, without the ellipsis its owners are shown.
        route: AdminRoute.Find({ search: { q: "dh_Ab3dE9" } }),
      });
      story.resolve(Router.Push, "navigated");
    }),
  );
});

describe("FindPage", () => {
  const route = (q: string) => AdminRoute.Find({ search: { q } });

  it.effect(
    "goes straight to the one thing found, in place of the find in the history",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(FindPageNoDeps, { route: route(slug) });
        expect(
          story.queryInfo.find((each) => each.name === "found")?.args,
        ).toEqual({ q: slug });
        story.loaded("found", { reading: "Slug", hits: [environmentHit] });
        story.expectExact(Router.Replace);

        // An address made by hand with a whole ingest URL in it asks the
        // API about no more of it than the bar would have sent.
        const byHand = yield* Story.make(FindPageNoDeps, {
          route: route(`https://in.example.test/in/${slug}/stripe?token=t0p`),
        });
        expect(
          byHand.queryInfo.find((each) => each.name === "found")?.args,
        ).toEqual({ q: `/in/${slug}` });
        byHand.keepPending("found");
        expect(story.pending[0]?.command.args).toEqual({
          route: AdminRoute.Environment({
            params: { environmentId },
            search: {},
          }),
        });
        story.resolve(Router.Replace, "navigated");

        const person = yield* Story.make(FindPageNoDeps, {
          route: route("mara@"),
        });
        person.loaded("found", { reading: "Text", hits: [personHit] });
        person.expectExact(Router.Replace);
        expect(person.pending[0]?.command.args).toEqual({
          route: AdminRoute.Person({ params: { userId: tenant.userId } }),
        });
        person.resolve(Router.Replace, "navigated");
      }),
  );

  it.effect("lists several, by kind, each leading to its screen", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FindPageNoDeps, { route: route("acme") });
      s.loaded("found", {
        reading: "Text",
        hits: [
          environmentHit,
          personHit,
          new PersonHit({
            userId: UserId.make("usr_jo"),
            email: "jo@acme.test",
            name: "Jo",
          }),
          workspaceHit,
        ],
      });

      s.expect(Locator.text('"acme"')).toExist();
      s.expect(HtmlLocator.role("heading", { name: "Environments" })).toExist();
      s.expect(HtmlLocator.role("heading", { name: "People" })).toExist();
      s.expect(HtmlLocator.role("heading", { name: "Workspaces" })).toExist();
      s.expect(
        HtmlLocator.role("link", { name: "production" }),
      ).toHaveAttribute("href", `/environments/${environmentId}`);
      // An environment with its slug, its workspace and what matched.
      s.expect(Locator.text(slug)).toExist();
      s.expect(Locator.text("One of its API keys")).toExist();
      s.expect(
        HtmlLocator.role("link", { name: "mara@example.test" }),
      ).toHaveAttribute("href", `/people/${tenant.userId}`);
      s.expect(HtmlLocator.role("link", { name: "jo@acme.test" })).toExist();
      s.expect(HtmlLocator.role("link", { name: "Acme" })).toHaveAttribute(
        "href",
        `/workspaces/${workspaceId}`,
      );
    }),
  );

  it.effect("stays when several are found", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(FindPageNoDeps, { route: route("acme") });
      story.loaded("found", {
        reading: "Text",
        hits: [personHit, workspaceHit],
      });
      story.expectNone();
      story.send(FindPageMessage.ChangedHits());
      story.expectNone();
    }),
  );

  it.effect("says when nothing was found, and nothing more", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(FindPageNoDeps, {
        route: route("nobody"),
      });
      s.loaded("found", { reading: "Text", hits: [] });
      s.expect(Locator.text("Nothing found")).toExist();
      // What can be pasted is the find's own placeholder, not said again.
      s.expect(Locator.text("Paste an ID")).toBeAbsent();

      const failed = yield* HtmlScene.make(FindPageNoDeps, {
        route: route("nobody"),
      });
      failed.loadFailed(
        "found",
        new Failure({ reason: "unreachable", message: "Try again." }),
      );
      failed
        .expect(HtmlLocator.role("alert"))
        .toHaveText(/This could not be loaded/);
    }),
  );

  it.effect(
    "refuses a key that arrives in the address anyway, and asks nobody",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(FindPageNoDeps, {
          route: route(secret),
        });
        expect(
          story.queryInfo.find((each) => each.name === "found")?.args,
        ).toBeUndefined();
        story.expectNone();

        const s = yield* HtmlScene.make(FindPageNoDeps, {
          route: route(secret),
        });
        s.expect(HtmlLocator.role("alert")).toHaveText(
          /That looks like an API key.*Nothing was looked up.*first nine characters/,
        );
        // What was pasted is not shown back.
        s.expect(Locator.text(secret)).toBeAbsent();
      }),
  );
});
