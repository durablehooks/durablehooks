/**
 * Where the dashboard opens: it goes to the first environment there is,
 * and gives a person with nowhere to work somewhere, once. An environment
 * that has received nothing opens on Get started, one that has on the
 * Overview, and one whose requests could not be read on the Overview too.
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
import { Failure } from "../../src/app/services/Failure.ts";
import {
  environment,
  environmentId,
  request,
  signedIn,
  workspace,
} from "./fixtures.ts";

/** The next thing the page does is to open `route`. */
const opens = (
  story: { readonly pending: ReadonlyArray<unknown> },
  route: AppRoute,
) => expect(story.pending[0]).toMatchObject({ command: { args: { route } } });

const overview = (id: EnvironmentId.EnvironmentId) =>
  AppRoute.Overview({ params: { environmentId: id } });
const setup = (id: EnvironmentId.EnvironmentId) =>
  AppRoute.Setup({ params: { environmentId: id } });

const nothing = { items: [], next: null };
const received = { items: [request(1)], next: null };

describe("HomePage", () => {
  it.effect(
    "opens the local environment when sign-in is off: Get started while it has received nothing",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(HomePageNoDeps, {
          viewer: Viewer.Local(),
        });
        expect(
          story.queryInfo.find(({ name }) => name === "first")?.args,
        ).toEqual({
          environmentId: EnvironmentId.local,
          since: "all",
          limit: 1,
        });
        story.loaded("first", nothing).expectExact(Router.Replace);
        opens(story, setup(EnvironmentId.local));
        story.resolve(Router.Replace, "navigated");
      }),
  );

  it.effect(
    "opens the Overview of an environment that has received a webhook",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(HomePageNoDeps, {
          viewer: Viewer.Local(),
        });
        story.loaded("first", received).expectExact(Router.Replace);
        opens(story, overview(EnvironmentId.local));
        story.resolve(Router.Replace, "navigated");
      }),
  );

  it.effect("opens the Overview when its requests could not be read", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(HomePageNoDeps, {
        viewer: Viewer.Local(),
      });
      story
        .loadFailed(
          "first",
          new Failure({ reason: "unreachable", message: "Nothing answered." }),
        )
        .expectExact(Router.Replace);
      opens(story, overview(EnvironmentId.local));
      story.resolve(Router.Replace, "navigated");
    }),
  );

  it.effect("opens the first environment of the first place that has one", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(HomePageNoDeps, { viewer: signedIn });
      story
        .loaded("places", [
          { workspace: workspace("ws_0", "Empty"), environments: [] },
          { workspace: workspace(), environments: [environment()] },
        ])
        .loaded("first", received)
        .expectExact(Router.Replace);
      opens(story, overview(environmentId));
      story.resolve(Router.Replace, "navigated");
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
          .loaded("first", nothing)
          .expectExact(Router.Replace);
        // A new environment has received nothing: it opens on Get started.
        opens(story, setup(environmentId));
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
