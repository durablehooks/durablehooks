/**
 * Where the dashboard opens: it goes to the first environment there is,
 * and gives a person with nowhere to work somewhere, once. Every
 * environment opens on its webhooks, received or not: there is nothing to
 * read before it opens.
 */
import { describe, expect } from "bun:test";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Story } from "@effect/ui/testing";
import { Effect } from "effect";
import { Viewer } from "../../src/app/domain/Viewer.ts";
import {
  HomePageMessage,
  HomePageNoDeps,
  SetUpFirstEnvironment,
} from "../../src/app/pages/home/HomePage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { environment, environmentId, signedIn, workspace } from "./fixtures.ts";

/** The next thing the page does is to open `route`. */
const opens = (
  story: { readonly pending: ReadonlyArray<unknown> },
  route: AppRoute,
) => expect(story.pending[0]).toMatchObject({ command: { args: { route } } });

const webhooks = (id: EnvironmentId.EnvironmentId) =>
  AppRoute.Requests({ params: { environmentId: id } });

describe("HomePage", () => {
  it.effect(
    "opens the local environment's webhooks at once when sign-in is off, reading nothing first",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(HomePageNoDeps, {
          viewer: Viewer.Local(),
        });
        expect(
          story.queryInfo.filter(({ args }) => args !== undefined),
        ).toEqual([]);
        story.expectExact(Router.Replace);
        opens(story, webhooks(EnvironmentId.local));
        story.resolve(Router.Replace, "navigated");
      }),
  );

  it.effect(
    "opens the webhooks of the first environment of the first place that has one",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(HomePageNoDeps, { viewer: signedIn });
        story
          .loaded("places", [
            { workspace: workspace("ws_0", "Empty"), environments: [] },
            { workspace: workspace(), environments: [environment()] },
          ])
          .expectExact(Router.Replace);
        opens(story, webhooks(environmentId));
        story.resolve(Router.Replace, "navigated");
        // The places read again (another tab) open nothing a second time.
        story.loaded("places", [
          { workspace: workspace(), environments: [environment()] },
        ]);
        expect(story.pending).toHaveLength(0);
      }),
  );

  it.effect(
    "sets up somewhere to work once, however often the list changes",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(HomePageNoDeps, { viewer: signedIn });
        const empty = [{ workspace: workspace(), environments: [] }];
        story.loaded("places", empty).expectExact(SetUpFirstEnvironment);
        expect(story.pending[0]?.command.args).toEqual({ workspaceId: "ws_1" });
        expect(story.model.settingUp).toBe(true);

        // The list changes while the set-up runs, and still has nowhere to
        // work: that is no reason for a second one.
        story.loaded("places", [
          ...empty,
          { workspace: workspace("ws_2", "Side project"), environments: [] },
        ]);
        expect(story.pending).toHaveLength(1);

        story
          .resolve(
            SetUpFirstEnvironment,
            HomePageMessage.SucceededSetUp({ environmentId }),
          )
          .expectExact(Router.Replace);
        // A new environment opens on its webhooks too, with the URL to
        // capture its first one.
        opens(story, webhooks(environmentId));
        story.resolve(Router.Replace, "navigated");
      }),
  );

  it.effect("says why it could not open, and may set up again later", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(HomePageNoDeps, { viewer: signedIn });
      s.loaded("places", []).expectExact(SetUpFirstEnvironment);
      s.resolve(
        SetUpFirstEnvironment,
        HomePageMessage.FailedSetUp({ message: "Nothing answered." }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText("Nothing answered.");
    }),
  );
});
