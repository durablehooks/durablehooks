/**
 * **On my machine** on Get started, as a developer on a hosted environment
 * sees it and as it asks: what it says (`dh listen` through the local
 * environment, `dh dev` offline), that it opens the person's own local
 * environment in this workspace and lands on its Get started with only
 * the way and a known provider kept, why it could not, and where it is
 * offered: a shared environment of a signed-in person, and nowhere else.
 */
import { describe, expect, test } from "bun:test";
import * as EnvironmentId from "@durablehooks/kernel/EnvironmentId";
import { it } from "@durablehooks/testing/it";
import { WorkspaceId } from "@durablehooks/tenancy/domain/Workspace";
import { Component, Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene, Story } from "@effect/ui/testing";
import { Effect } from "effect";
import { Viewer } from "../../src/app/domain/Viewer.ts";
import { EnvironmentPageNoDeps } from "../../src/app/pages/EnvironmentPage.ts";
import {
  SetupPage,
  SetupPageNoDeps,
} from "../../src/app/pages/setup/SetupPage.ts";
import {
  docsPage,
  OpenLocalSetup,
  searchOf,
  SetupTarget,
  SetupTargetMessage,
  SetupTargetNoDeps,
} from "../../src/app/pages/setup/SetupTarget.ts";
import { AppRoute } from "../../src/app/routes.ts";
import {
  delivery,
  environment,
  environmentId,
  noIssues,
  now,
  person,
  routing,
  signedIn,
  workspace,
} from "./fixtures.ts";

const workspaceId = WorkspaceId.make(workspace().id);
const localId = EnvironmentId.EnvironmentId.make(
  "env_01JDK3V8Q2Z5X7W9B4N6M0R1TF",
);
const target = Locator.attr("data-slot", "setup-target");
const onMyMachine = HtmlLocator.role("button", { name: "On my machine" });

describe("the search it keeps", () => {
  test.each([
    ["provider", "polar", { provider: "polar" }],
    ["provider", "other", { provider: "other" }],
    ["provider", "stripe", { provider: "stripe" }],
    ["test", "stripe", { way: "test", provider: "stripe" }],
    ["provider", undefined, { way: "provider" }],
    ["provider", "acme-internal", { way: "provider" }],
    ["provider", "https://in.acme.test/in/k3v8q2x9", { way: "provider" }],
    ["curl", "whsec_c2VjcmV0", { way: "curl" }],
    // No way in the address: none carried, so the local one goes on from
    // where it is, as this one would.
    [undefined, undefined, {}],
    [undefined, "polar", { provider: "polar" }],
  ] as const)("%s and %p keep %p", (way, provider, expected) => {
    expect(searchOf(way, provider)).toEqual(expected);
  });
});

describe("On my machine", () => {
  const props = {
    workspaceId,
    way: "provider",
    provider: "polar",
  } as const;

  it.effect(
    "says how an app on localhost is reached, and that dh dev needs no account",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SetupTargetNoDeps, props);
        s.expect(target).toHaveText(/App on localhost\?/);
        s.expect(target).toHaveText(/dh listen/);
        s.expect(HtmlLocator.role("link", { name: "dh dev" })).toHaveAttribute(
          "href",
          docsPage,
        );
        s.expect(onMyMachine).toHaveCount(1);
        s.expect(HtmlLocator.role("alert")).toBeAbsent();
      }),
  );

  for (const provider of ["polar", "stripe"] as const) {
    it.effect(
      `opens the person's own local environment in this workspace and lands on its Get started, with ${provider} kept`,
      () =>
        Effect.gen(function* () {
          const story = yield* Story.make(SetupTargetNoDeps, {
            ...props,
            provider,
          });
          story
            .send(SetupTargetMessage.ClickedOnMyMachine())
            .expectExact(OpenLocalSetup);
          expect(story.pending[0]?.command.args).toEqual({ workspaceId });

          story
            .resolve(
              OpenLocalSetup,
              SetupTargetMessage.OpenedLocal({ environmentId: localId }),
            )
            .expectExact(Router.Push);
          expect(story.pending[0]?.command.args).toMatchObject({
            route: AppRoute.Setup({
              params: { environmentId: localId },
              search: { provider },
            }),
          });
          story.resolve(Router.Push, "navigated");
          expect(story.model.error).toBeNull();
        }),
    );
  }

  it.effect("drops a provider the address names that no preset is", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SetupTargetNoDeps, {
        ...props,
        provider: "https://example.com/?token=secret",
      });
      story
        .send(SetupTargetMessage.ClickedOnMyMachine())
        .expectExact(OpenLocalSetup);
      story
        .resolve(
          OpenLocalSetup,
          SetupTargetMessage.OpenedLocal({ environmentId: localId }),
        )
        .expectExact(Router.Push);
      const { route } = story.pending[0]?.command.args as {
        readonly route: { readonly search: unknown };
      };
      expect(route.search).toEqual({ way: "provider" });
      story.resolve(Router.Push, "navigated");
    }),
  );

  it.effect("says why, when it could not be opened, and stays here", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SetupTargetNoDeps, props);
      story
        .send(SetupTargetMessage.ClickedOnMyMachine())
        .expectExact(OpenLocalSetup);
      story
        .resolve(
          OpenLocalSetup,
          SetupTargetMessage.FailedOpenLocal({
            message: "Nothing answered. Try again.",
          }),
        )
        .expectNone();
      expect(story.model.error).toBe("Nothing answered. Try again.");

      const s = yield* HtmlScene.make(SetupTargetNoDeps, props);
      s.given({ error: story.model.error });
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "Couldn’t open your local environment. Nothing answered. Try again.",
      );
    }),
  );
});

describe("where Get started offers it", () => {
  const ingest = "https://in.acme.test/in/k3v8q2x9";
  const route = AppRoute.Setup({
    params: { environmentId },
    search: { way: "provider", provider: "stripe" },
  });

  const setup = (localWorkspace: WorkspaceId | undefined) =>
    Effect.map(
      HtmlScene.make(SetupPageNoDeps, {
        route,
        now,
        ingest,
        freshness: "live",
        signIn: true,
        local: null,
        localWorkspace,
      }),
      (s) =>
        s
          .loaded("newest", { items: [], next: null })
          .loaded("latest", { items: [], next: null })
          .loaded("delivered", { items: [], next: null })
          .loaded("routing", routing({ destinations: {}, connections: [] }))
          .loaded("methods", { mail: false, passkeys: false }),
    );

  it.effect(
    "draws it above the steps with the address's way and provider",
    () =>
      Effect.gen(function* () {
        const s = yield* setup(workspaceId);
        expect(Scene.children(s.view, SetupTarget)[0]?.props).toEqual({
          workspaceId,
          way: "provider",
          provider: "stripe",
        });
      }),
  );

  it.effect("draws nothing of it when not offered", () =>
    Effect.gen(function* () {
      const s = yield* setup(undefined);
      expect(Scene.children(s.view, SetupTarget)).toEqual([]);
    }),
  );

  const production = environment();
  const mine = environment({
    id: localId,
    slug: "m1n3k0ca1abc",
    name: "local",
    localTo: person.id,
  });
  const theirs = environment({
    id: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TG",
    slug: "th31r5k0ca1x",
    name: "local",
    localTo: "user_2",
  });
  const places = [
    { workspace: workspace(), environments: [production, mine, theirs] },
  ];

  /** What `EnvironmentPage` gives Get started of the environment shown. */
  const offered = (viewer: Viewer, shown: EnvironmentId.EnvironmentId) =>
    Effect.map(
      HtmlScene.make(EnvironmentPageNoDeps, {
        route: AppRoute.Setup({
          params: { environmentId: shown },
          search: { way: "provider", provider: "polar" },
        }),
        viewer,
        now,
      }),
      (s) => {
        s.given((model) => ({ ...model, open: true }))
          .loaded("addresses", {
            ingest: "https://in.acme.test",
            api: "https://api.acme.test",
          })
          .loaded("failed", { count: 0, more: false })
          .loaded("issues", noIssues)
          .loaded("delivered", {
            items: [delivery(1, { status: "failed" })],
            next: null,
          });
        if (viewer._tag === "SignedIn") {
          s.loaded("places", places);
        }
        const [page] = Scene.children(s.view, SetupPage);
        expect(page).toBeDefined();
        const props = page?.props as
          Component.Props<typeof SetupPageNoDeps> | undefined;
        return props?.localWorkspace;
      },
    );

  it.effect(
    "on a shared environment of a signed-in person: its workspace",
    () =>
      Effect.gen(function* () {
        expect(yield* offered(signedIn, environmentId)).toBe(workspaceId);
      }),
  );

  it.effect("not on the person's own local environment", () =>
    Effect.gen(function* () {
      expect(yield* offered(signedIn, localId)).toBeUndefined();
    }),
  );

  it.effect("not on another member's local environment", () =>
    Effect.gen(function* () {
      expect(yield* offered(signedIn, theirs.id)).toBeUndefined();
    }),
  );

  it.effect("not with sign-in off, where the one environment is local", () =>
    Effect.gen(function* () {
      expect(
        yield* offered(Viewer.Local(), EnvironmentId.local),
      ).toBeUndefined();
    }),
  );
});
