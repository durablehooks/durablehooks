/**
 * The screens that change something or let someone in: Settings, the
 * sign-in form, and the approval of a `dh login` code. Each is sent what a
 * person would do and asked what it shows and what it asks for.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { Workspace } from "@durablehooks/tenancy/domain/Workspace";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect, Redacted, Schema } from "effect";
import {
  Decide,
  DevicePageMessage,
  DevicePageNoDeps,
  normalize,
  pretty,
  Review,
} from "../../src/app/pages/device/DevicePage.ts";
import {
  IssueKey,
  RevokeKey,
  SettingsPageMessage,
  SettingsPageNoDeps,
} from "../../src/app/pages/settings/SettingsPage.ts";
import {
  SignInPageMessage,
  SignInPageNoDeps,
  SubmitCredentials,
} from "../../src/app/pages/signin/SignInPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { environmentId, now } from "./fixtures.ts";

const params = { environmentId };
const ingest = "https://in.acme.test/in/k3v8q2x9";

describe("SettingsPage", () => {
  const route = AppRoute.Settings({ params, search: { section: "keys" } });
  const workspace = Schema.decodeUnknownSync(Schema.toCodecJson(Workspace))({
    id: "ws_1",
    name: "Acme",
  });
  const environment = Schema.decodeUnknownSync(Schema.toCodecJson(Environment))(
    {
      id: environmentId,
      workspaceId: "ws_1",
      slug: "p561ts4k0erc",
      name: "production",
      createdAt: "2026-11-03T09:00:00.000Z",
    },
  );
  const props = {
    route,
    now,
    ingest,
    place: { workspace, environment, environments: [environment] },
  };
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
      const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
      s.loaded("keys", [key]);
      s.expect(Locator.text("4m ago")).toExist();

      const story = yield* Story.make(SettingsPageNoDeps, props);
      // A message waits for the screen's list of keys to have arrived.
      story.loaded("keys", [key]);
      story
        .send(SettingsPageMessage.SubmittedKeyForm({ name: "  ci  " }))
        .expectExact(IssueKey);
      expect(story.pending[0]?.command.args).toMatchObject({ name: "ci" });
      story.resolve(
        IssueKey,
        SettingsPageMessage.SucceededIssueKey({
          name: "ci",
          secret: Redacted.make("dh_secret"),
        }),
      );
      expect(story.model.issued?.name).toBe("ci");
      // Redacted in the Model, so the message log never carries it in clear.
      const secret = story.model.issued?.secret;
      expect(Redacted.isRedacted(secret)).toBe(true);
      expect(secret === undefined ? null : Redacted.value(secret)).toBe(
        "dh_secret",
      );
      story.send(SettingsPageMessage.ClickedDismissSecret());
      expect(story.model.issued).toBeNull();
    }),
  );

  it.effect("refuses a name that is not one, without asking the API", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SettingsPageNoDeps, props);
      // A message waits for the screen's list of keys to have arrived.
      story.loaded("keys", [key]);
      story.send(SettingsPageMessage.SubmittedKeyForm({ name: "   " }));

      expect(story.model.keyError).toMatch(/1 to 64 characters/);
      story.expectNone();
    }),
  );

  it.effect("revokes a key only once the person has confirmed", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SettingsPageNoDeps, props);
      // A message waits for the screen's list of keys to have arrived.
      story.loaded("keys", [key]);
      story.send(SettingsPageMessage.ClickedRevokeKey({ keyId: key.id }));
      expect(story.model.revoking).toBe(key.id);
      story.expectNone();

      story.send(SettingsPageMessage.CancelledRevoke());
      expect(story.model.revoking).toBeNull();

      story
        .send(SettingsPageMessage.ClickedRevokeKey({ keyId: key.id }))
        .send(SettingsPageMessage.ClickedConfirmRevoke())
        .expectExact(RevokeKey);
      expect(story.pending[0]?.command.args).toEqual({
        environmentId,
        keyId: key.id,
      });
      story.resolve(
        RevokeKey,
        SettingsPageMessage.CompletedRevokeKey({ message: null }),
      );
    }),
  );

  it.effect("asks before it revokes, and names the key it asks about", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
      s.loaded("keys", [key]);
      s.expect(HtmlLocator.role("alertdialog")).toBeAbsent();

      s.click(HtmlLocator.role("button", { name: "Revoke" })).expectNone();
      s.expect(Locator.text('Revoke "deploy pipeline"?')).toExist();

      s.click(HtmlLocator.role("button", { name: "Revoke key" })).expectExact(
        RevokeKey,
      );
      s.resolve(
        RevokeKey,
        SettingsPageMessage.CompletedRevokeKey({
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
      const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
      s.loaded("keys", [key]);
      s.expect(Locator.attr("data-slot", "secret")).toBeAbsent();

      s.fire(Locator.attr("data-slot", "new-key-form"), "submit", {
        entries: [["name", "ci"]],
      }).expectExact(IssueKey);
      s.resolve(
        IssueKey,
        SettingsPageMessage.SucceededIssueKey({
          name: "ci",
          secret: Redacted.make("dh_secret"),
        }),
      );
      s.expect(Locator.attr("data-slot", "secret")).toHaveText("dh_secret");
      s.expect(HtmlLocator.role("status")).toHaveText(/"ci" was created/);

      s.click(HtmlLocator.role("button", { name: "Done" }));
      s.expect(Locator.attr("data-slot", "secret")).toBeAbsent();
    }),
  );

  it.effect("on a stack with sign-in off, is the environment alone", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, {
        ...props,
        place: null,
      });

      s.expect(Locator.text("Local environment")).toExist();
      s.expect(HtmlLocator.role("link", { name: "API keys" })).toBeAbsent();
      s.expect(
        Locator.text("https://in.acme.test/in/k3v8q2x9/<source>"),
      ).toExist();
    }),
  );
});

describe("SignInPage", () => {
  const credentials = {
    name: "",
    email: "mara@acme.test",
    password: Redacted.make("correct-horse"),
  };

  it.effect("sends what was typed, and says so when it is refused", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SignInPageNoDeps, {
        initialMode: "sign-in",
      });
      story
        .send(SignInPageMessage.SubmittedForm(credentials))
        .expectExact(SubmitCredentials);
      expect(story.pending[0]?.command.args).toMatchObject({
        mode: "sign-in",
        email: "mara@acme.test",
      });
      story.resolve(
        SubmitCredentials,
        SignInPageMessage.FailedSignIn({
          message: "That email and password did not work.",
        }),
      );

      expect(story.model).toEqual({
        mode: "sign-in",
        error: "That email and password did not work.",
      });
    }),
  );

  it.effect("asks for a name only when making an account", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignInPageNoDeps, {
        initialMode: "sign-in",
        reason: "Sign in to approve the code from your terminal.",
      });
      s.expect(HtmlLocator.label("Name")).toBeAbsent();
      s.expect(
        Locator.text("Sign in to approve the code from your terminal."),
      ).toExist();

      // Switching is the page's own: the address, and so where the person
      // was going, stays as it is.
      s.click(HtmlLocator.role("button", { name: "Create an account" }));
      s.expect(HtmlLocator.label("Name")).toExist();
      s.expect(Locator.text("Create your account")).toExist();
      s.click(HtmlLocator.role("button", { name: "Sign in" }));
      s.expect(HtmlLocator.label("Name")).toBeAbsent();
    }),
  );

  it.effect("starts on the form the address names", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignInPageNoDeps, {
        initialMode: "sign-up",
      });

      s.expect(HtmlLocator.label("Name")).toExist();
    }),
  );
});

describe("DevicePage", () => {
  const open = (code?: string) =>
    HtmlScene.make(DevicePageNoDeps, {
      route: AppRoute.Device({
        search: code === undefined ? {} : { user_code: code },
      }),
      email: "mara@acme.test",
    });

  it.effect("reads a code however it was typed", () =>
    Effect.sync(() => {
      expect(normalize(" abcd-efgh ")).toBe("ABCDEFGH");
      expect(pretty("ABCDEFGH")).toBe("ABCD-EFGH");
      expect(pretty("ABC")).toBe("ABC");
    }),
  );

  it.effect("asks for the code when the address has none", () =>
    Effect.gen(function* () {
      const s = yield* open();

      s.expect(Locator.text("Enter the code from your terminal")).toExist();
      s.expect(HtmlLocator.label("Code")).toExist();
    }),
  );

  it.effect("shows the code and the account, and approves it", () =>
    Effect.gen(function* () {
      const s = yield* open("abcd-efgh");
      s.expect(Locator.text("Checking the code…")).toExist();

      s.loaded("review", Review.Ready());
      s.expect(Locator.attr("data-slot", "user-code")).toHaveText("ABCD-EFGH");
      s.expect(Locator.text("mara@acme.test")).toExist();

      s.click(HtmlLocator.role("button", { name: "Approve" })).expectExact(
        Decide,
      );
      expect(s.pending[0]?.command.args).toEqual({
        code: "ABCDEFGH",
        decision: "approve",
      });
      s.resolve(
        Decide,
        DevicePageMessage.SucceededDecide({ decision: "approve" }),
      );
      s.expect(Locator.text("The CLI is signed in")).toExist();
    }),
  );

  it.effect("says what is wrong with a code that cannot be approved", () =>
    Effect.gen(function* () {
      const s = yield* open("ABCDEFGH");
      s.loaded(
        "review",
        Review.Refused({
          trouble: {
            title: "This code has expired",
            text: "A code lasts 10 minutes.",
          },
        }),
      );

      s.expect(Locator.text("This code has expired")).toExist();
      s.expect(HtmlLocator.role("button", { name: "Approve" })).toBeAbsent();
      s.expect(
        HtmlLocator.role("link", { name: "Enter another code" }),
      ).toHaveAttribute("href", "/device");
    }),
  );
});
