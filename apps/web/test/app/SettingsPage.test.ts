/**
 * Settings: the screen with its general and members sections, and the two
 * sections that change something, keys and environments, each a component
 * of its own. Each is sent what a person would do and asked what it shows
 * and what it asks for.
 */
import { describe, expect } from "bun:test";
import { SignInMethods } from "@durablehooks/api/Api";
import { it } from "@durablehooks/testing/it";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Member } from "@durablehooks/tenancy/domain/Member";
import { Component, Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect, Redacted, Schema } from "effect";
import {
  CreateEnvironment,
  EnvironmentsSectionMessage,
  EnvironmentsSectionNoDeps,
} from "../../src/app/pages/settings/EnvironmentsSection.ts";
import {
  IssueKey,
  KeysSectionMessage,
  KeysSectionNoDeps,
  RevokeKey,
} from "../../src/app/pages/settings/KeysSection.ts";
import {
  methodsUnread,
  ReadSettingsAgain,
  SettingsPageMessage,
  SettingsPageNoDeps,
} from "../../src/app/pages/settings/SettingsPage.ts";
import { SignInMethodsTag, UsageTag } from "../../src/app/queries/tags.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import { AppRoute, type SettingsSection } from "../../src/app/routes.ts";
import {
  billingOff,
  environment,
  environmentId,
  now,
  workspace,
} from "./fixtures.ts";

const params = { environmentId };
const ingest = "https://in.acme.test/in/k3v8q2x9";
const production = environment();
const staging = environment({
  id: "env_01JDK3V8Q2Z5X7W9B4N6M0R1TD",
  slug: "s7d2kq0vx9ab",
  name: "staging",
});

describe("SettingsPage", () => {
  const open = (section: SettingsSection) =>
    HtmlScene.make(SettingsPageNoDeps, {
      route: AppRoute.Settings({ params, search: { section } }),
      now,
      ingest,
      place: {
        workspace: workspace(),
        environment: production,
        environments: [production, staging],
      },
      viewerId: "user_1",
      // Billing off: Usage is its own file's (Usage.test.ts).
    }).pipe(
      Effect.tap((s) => Effect.sync(() => s.loaded("usage", billingOff))),
    );

  it.effect("lists the workspace's members with their roles", () =>
    Effect.gen(function* () {
      const s = yield* open("members");
      s.loaded("methods", new SignInMethods({ mail: false, passkeys: false }));
      s.loaded("members", [
        new Member({
          userId: Schema.decodeUnknownSync(Member.fields.userId)("user_1"),
          name: "Mara Lind",
          email: "mara@acme.test",
          role: "owner",
          joinedAt: DateTime.makeUnsafe("2026-11-03T09:00:00Z"),
        }),
      ]);

      s.expect(HtmlLocator.role("row")).toHaveCount(2);
      s.expect(Locator.text("Mara Lind")).toExist();
      s.expect(Locator.text("mara@acme.test")).toExist();
      s.expect(Locator.text("owner")).toExist();
      s.expect(Locator.text("ML")).toExist();
      s.expect(HtmlLocator.role("link", { name: "Members" })).toHaveAttribute(
        "aria-current",
        "page",
      );
    }),
  );

  it.effect(
    "says the environment's address, and not its workspace, which the bar names",
    () =>
      Effect.gen(function* () {
        const s = yield* open("general");
        s.loaded("members", []);
        s.loaded(
          "methods",
          new SignInMethods({ mail: false, passkeys: false }),
        );

        s.expect(Locator.text("production")).toExist();
        s.expect(
          HtmlLocator.role("link", { name: "Connected apps" }),
        ).toHaveAttribute("href", "/mcp/apps");
        s.expect(Locator.text(`${ingest}/<source>`)).toExist();
        s.expect(Locator.text("Acme")).toBeAbsent();
      }),
  );

  it.effect("on a stack with sign-in off, is the environment alone", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, {
        route: AppRoute.Settings({ params, search: { section: "keys" } }),
        now,
        ingest,
        place: null,
        viewerId: null,
      });

      s.expect(Locator.text("Local environment")).toExist();
      s.expect(
        HtmlLocator.role("link", { name: "Connected apps" }),
      ).toBeAbsent();
      s.expect(HtmlLocator.role("link", { name: "API keys" })).toBeAbsent();
      s.expect(Locator.text(`${ingest}/<source>`)).toExist();
      // Get started, once the sidebar has let it go, is found here.
      s.expect(
        HtmlLocator.role("link", { name: "Get started" }),
      ).toHaveAttribute("href", `/env/${params.environmentId}/setup`);
    }),
  );

  const owner = new Member({
    userId: Schema.decodeUnknownSync(Member.fields.userId)("user_1"),
    name: "Mara Lind",
    email: "mara@acme.test",
    role: "owner",
    joinedAt: DateTime.makeUnsafe("2026-11-03T09:00:00Z"),
  });
  const unreachable = new Failure({
    reason: "unreachable",
    message: "Durablehooks could not be reached. Try again.",
  });

  it.effect(
    "says so when what the deployment offers could not be read, and does not pretend it is off",
    () =>
      Effect.gen(function* () {
        const s = yield* open("members");
        s.loadFailed("methods", unreachable);
        s.loaded("members", [owner]);

        s.expect(HtmlLocator.role("alert")).toHaveText(
          new RegExp(methodsUnread),
        );
        s.expect(HtmlLocator.role("button", { name: "Try again" })).toExist();
        // The members are still listed; the invitations are not drawn.
        s.expect(Locator.text("Mara Lind")).toExist();
        s.expect(Locator.text("Your account")).toBeAbsent();
      }),
  );

  it.effect("says nothing of it when the answer is that both are off", () =>
    Effect.gen(function* () {
      const s = yield* open("members");
      s.loaded("methods", new SignInMethods({ mail: false, passkeys: false }));
      s.loaded("members", [owner]);

      s.expect(HtmlLocator.role("alert")).toBeAbsent();
      s.expect(HtmlLocator.role("button", { name: "Try again" })).toBeAbsent();
    }),
  );

  it.effect("reads it again when asked to", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SettingsPageNoDeps, {
        route: AppRoute.Settings({ params, search: { section: "members" } }),
        now,
        ingest,
        place: {
          workspace: workspace(),
          environment: production,
          environments: [production],
        },
        viewerId: "user_1",
      });
      story.loadFailed("methods", unreachable);
      story.loaded("usage", billingOff);
      story.loaded("members", [owner]);
      story
        .send(SettingsPageMessage.ClickedReadAgain())
        .expectExact(ReadSettingsAgain);
      expect(story.pending[0]?.command.invalidates).toEqual([
        SignInMethodsTag,
        UsageTag,
      ]);
      story.resolve(ReadSettingsAgain, Component.noop);
    }),
  );
});

describe("KeysSection", () => {
  const props = { environmentId, now };
  const key = new ApiKey({
    id: ApiKeyId.make("key_01M8E3EC4TV8ZV9Y0EM9DK4201"),
    environmentId,
    name: Schema.decodeUnknownSync(ApiKey.fields.name)("deploy pipeline"),
    hint: "dh_8fK2",
    createdAt: DateTime.makeUnsafe("2026-11-20T09:00:00Z"),
    lastUsedAt: DateTime.makeUnsafe("2026-11-27T11:56:00Z"),
    revokedAt: null,
  });

  it.effect("issues a key and shows its secret once", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(KeysSectionNoDeps, props);
      s.loaded("keys", [key]);
      s.expect(Locator.text("4m ago")).toExist();

      const story = yield* Story.make(KeysSectionNoDeps, props);
      // A message waits for the section's list of keys to have arrived.
      story.loaded("keys", [key]);
      story
        .send(KeysSectionMessage.SubmittedKeyForm({ name: "  ci  " }))
        .expectExact(IssueKey);
      expect(story.pending[0]?.command.args).toMatchObject({ name: "ci" });
      story.resolve(
        IssueKey,
        KeysSectionMessage.SucceededIssueKey({
          name: "ci",
          secret: Redacted.make("dh_secret"),
        }),
      );
      expect(story.model.issued?.name).toBe("ci");
      expect(story.model.keysIssued).toBe(1);
      // Redacted in the Model, so the message log never carries it in clear.
      const secret = story.model.issued?.secret;
      expect(Redacted.isRedacted(secret)).toBe(true);
      expect(secret === undefined ? null : Redacted.value(secret)).toBe(
        "dh_secret",
      );
      story.send(KeysSectionMessage.ClickedDismissSecret());
      expect(story.model.issued).toBeNull();
    }),
  );

  it.effect("refuses a name that is not one, without asking the API", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(KeysSectionNoDeps, props);
      story.loaded("keys", [key]);
      story.send(KeysSectionMessage.SubmittedKeyForm({ name: "   " }));

      expect(story.model.keyError).toMatch(/1 to 64 characters/);
      story.expectNone();
    }),
  );

  it.effect("revokes a key only once the person has confirmed", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(KeysSectionNoDeps, props);
      story.loaded("keys", [key]);
      story.send(KeysSectionMessage.ClickedRevokeKey({ keyId: key.id }));
      expect(story.model.revoking).toBe(key.id);
      story.expectNone();

      story.send(KeysSectionMessage.CancelledRevoke());
      expect(story.model.revoking).toBeNull();

      story
        .send(KeysSectionMessage.ClickedRevokeKey({ keyId: key.id }))
        .send(KeysSectionMessage.ClickedConfirmRevoke())
        .expectExact(RevokeKey);
      expect(story.pending[0]?.command.args).toEqual({
        environmentId,
        keyId: key.id,
      });
      story.resolve(
        RevokeKey,
        KeysSectionMessage.CompletedRevokeKey({ message: null }),
      );
    }),
  );

  it.effect("asks before it revokes, and names the key it asks about", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(KeysSectionNoDeps, props);
      s.loaded("keys", [key]);
      s.expect(HtmlLocator.role("alertdialog")).toBeAbsent();

      s.click(HtmlLocator.role("button", { name: "Revoke" })).expectNone();
      s.expect(Locator.text("Revoke key?")).toExist();
      s.expect(
        Locator.text('Apps using "deploy pipeline" stop working immediately.'),
      ).toExist();

      s.click(HtmlLocator.role("button", { name: "Revoke key" })).expectExact(
        RevokeKey,
      );
      s.resolve(
        RevokeKey,
        KeysSectionMessage.CompletedRevokeKey({
          message: "The key could not be revoked.",
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "The key could not be revoked.",
      );
    }),
  );

  it.effect("shows a new key's secret where a test and a person find it", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(KeysSectionNoDeps, props);
      s.loaded("keys", [key]);
      s.expect(Locator.attr("data-slot", "secret")).toBeAbsent();

      s.fire(Locator.attr("data-slot", "new-key-form"), "submit", {
        entries: [["name", "ci"]],
      }).expectExact(IssueKey);
      s.resolve(
        IssueKey,
        KeysSectionMessage.SucceededIssueKey({
          name: "ci",
          secret: Redacted.make("dh_secret"),
        }),
      );
      s.expect(Locator.attr("data-slot", "secret")).toHaveText("dh_secret");
      s.expect(HtmlLocator.role("status")).toHaveText(/Key "ci" created/);

      s.click(HtmlLocator.role("button", { name: "Done" }));
      s.expect(Locator.attr("data-slot", "secret")).toBeAbsent();
    }),
  );

  it.effect("says when there are no keys yet", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(KeysSectionNoDeps, props);
      s.loaded("keys", []);

      s.expect(Locator.text("No API keys")).toExist();
    }),
  );
});

describe("EnvironmentsSection", () => {
  const props = {
    workspace: workspace(),
    environmentId,
    environments: [production, staging],
  };

  it.effect("lists the workspace's environments, and marks this one", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(EnvironmentsSectionNoDeps, props);

      s.expect(HtmlLocator.role("row")).toHaveCount(3);
      s.expect(Locator.text("This one")).toHaveCount(1);
      s.expect(HtmlLocator.role("link", { name: "staging" })).toHaveAttribute(
        "href",
        `/env/${staging.id}/requests`,
      );
    }),
  );

  it.effect(
    "makes an environment from the name submitted, and opens its webhooks",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(EnvironmentsSectionNoDeps, props);
        s.fire(Locator.attr("data-slot", "new-environment-form"), "submit", {
          entries: [["name", " preview "]],
        }).expectExact(CreateEnvironment);
        expect(s.pending[0]?.command.args).toEqual({
          workspaceId: props.workspace.id,
          name: "preview",
        });
        s.resolve(
          CreateEnvironment,
          EnvironmentsSectionMessage.SucceededCreateEnvironment({
            environmentId: staging.id,
          }),
        ).expectExact(Router.Push);
        expect(s.pending[0]?.command.args).toMatchObject({
          route: AppRoute.Requests({ params: { environmentId: staging.id } }),
        });
        s.resolve(Router.Push, "navigated");
      }),
  );

  it.effect("says why an environment was not made", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(EnvironmentsSectionNoDeps, props);
      story.send(
        EnvironmentsSectionMessage.SubmittedEnvironmentForm({ name: "" }),
      );
      story.expectNone();
      expect(story.model.error).toMatch(/1 to 64 characters/);

      story
        .send(
          EnvironmentsSectionMessage.SubmittedEnvironmentForm({
            name: "preview",
          }),
        )
        .expectExact(CreateEnvironment);
      expect(story.model.error).toBeNull();
      story.resolve(
        CreateEnvironment,
        EnvironmentsSectionMessage.FailedCreateEnvironment({
          message: "You do not have access to this.",
        }),
      );
      expect(story.model.error).toBe("You do not have access to this.");
    }),
  );
});
