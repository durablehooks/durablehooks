/**
 * The other screens, each drawn from the data a query would have given it:
 * what a person sees, and what a click or a choice asks for.
 */
import { describe, expect } from "bun:test";
import { DeliveryDetail } from "@durablehooks/delivery/application/Deliveries";
import { Attempt, Responded } from "@durablehooks/delivery/domain/Attempt";
import { AttemptId } from "@durablehooks/delivery/domain/AttemptId";
import { ReceivedRequest } from "@durablehooks/delivery/domain/ReceivedRequest";
import { it } from "@durablehooks/testing/it";
import { ApiKey, ApiKeyId } from "@durablehooks/tenancy/domain/ApiKey";
import { Environment } from "@durablehooks/tenancy/domain/Environment";
import { Workspace } from "@durablehooks/tenancy/domain/Workspace";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect, Redacted, Schema } from "effect";
import { responseText } from "../src/components/Parts.ts";
import { ConnectionsPageNoDeps } from "../src/pages/connections/ConnectionsPage.ts";
import { DeliveriesPageNoDeps } from "../src/pages/deliveries/DeliveriesPage.ts";
import {
  Decide,
  DevicePageMessage,
  DevicePageNoDeps,
  normalize,
  pretty,
  Review,
} from "../src/pages/device/DevicePage.ts";
import { OverviewPageNoDeps } from "../src/pages/overview/OverviewPage.ts";
import { RequestPageNoDeps } from "../src/pages/requests/RequestPage.ts";
import {
  IssueKey,
  RevokeKey,
  SettingsPageMessage,
  SettingsPageNoDeps,
} from "../src/pages/settings/SettingsPage.ts";
import {
  SignInPageMessage,
  SignInPageNoDeps,
  SubmitCredentials,
} from "../src/pages/signin/SignInPage.ts";
import { AppRoute } from "../src/routes.ts";
import {
  activity,
  delivery,
  deliveryId,
  environmentId,
  now,
  requestId,
  routing,
} from "./fixtures.ts";

const params = { environmentId };
const ingest = "https://in.acme.test/in/k3v8q2x9";
const bytes = (text: string) => new TextEncoder().encode(text);

describe("OverviewPage", () => {
  const open = () =>
    HtmlScene.make(OverviewPageNoDeps, {
      route: AppRoute.Overview({ params }),
      now,
      ingest,
    });

  it.effect("sums up the window: received, delivered, failed, response", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("activity", activity()).loaded("failed", {
        items: [delivery(1)],
        next: null,
      });

      s.expect(Locator.text("12,482")).toExist();
      s.expect(Locator.text("+8.1% on the day before")).toExist();
      s.expect(Locator.text("99.7%")).toExist();
      s.expect(Locator.text("13,904 of 13,944 deliveries")).toExist();
      s.expect(Locator.text("across 2 destinations")).toExist();
      s.expect(Locator.text("142 ms")).toExist();
      s.expect(Locator.text("p95 611 ms")).toExist();
    }),
  );

  it.effect(
    "draws a bar for each step, as tall as its share of the tallest",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("activity", activity()).loaded("failed", {
          items: [],
          next: null,
        });

        const bars = HtmlLocator.role("listitem");
        s.expect(bars).toHaveCount(2);
        s.expect(
          Locator.attr("aria-label", "11:00 UTC: 600 delivered, 14 failed"),
        ).toExist();
        // 614 is the tallest, so the axis ends at 1,000.
        s.expect(Locator.text("1.0k")).toExist();
      }),
  );

  it.effect("lists what failed, and each source's share delivered", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("activity", activity()).loaded("failed", {
        items: [
          delivery(1),
          delivery(2, {
            destination: "crm-import",
            lastOutcome: "TimedOut",
            lastDurationMillis: 30_000,
            responseStatus: null,
          }),
        ],
        next: null,
      });

      s.expect(Locator.text("Internal Server Error")).toExist();
      s.expect(Locator.text("Timed out after 30.0 s")).toExist();
      s.expect(Locator.text("6m ago")).toHaveCount(2);
      s.expect(HtmlLocator.role("link", { name: "user-sync" })).toHaveAttribute(
        "href",
        `/env/${environmentId}/requests/${requestId(1)}`,
      );
      s.expect(Locator.text("96.7%")).toExist();
      s.expect(Locator.text("Not routed")).toExist();
      s.expect(HtmlLocator.role("link", { name: "stripe" })).toHaveAttribute(
        "href",
        `/env/${environmentId}/requests?source=stripe`,
      );
    }),
  );

  it.effect("shows a new environment how to send its first webhook", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded(
        "activity",
        activity({
          received: 0,
          receivedBefore: 0,
          delivered: 0,
          failed: 0,
          pending: 0,
          responseMillis: null,
          steps: [],
          sources: [],
          destinations: [],
        }),
      ).loaded("failed", { items: [], next: null });

      s.expect(Locator.text("Send your first webhook")).toExist();
      s.expect(Locator.tag("pre")).toHaveText(
        /curl -X POST https:\/\/in\.acme\.test\/in\/k3v8q2x9\/hello/,
      );
      s.expect(Locator.text("Nothing failed")).toHaveCount(2);
    }),
  );
});

describe("DeliveriesPage", () => {
  it.effect("lists deliveries, and links each state with its count", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(DeliveriesPageNoDeps, {
        route: AppRoute.Deliveries({ params, search: { status: "failed" } }),
        now,
      });
      s.loaded("routing", routing())
        .loaded("day", activity())
        .loaded("page", {
          items: [
            delivery(1),
            delivery(2, {
              status: "pending",
              destination: "billing",
              completedAt: null,
              attemptCount: 0,
              lastOutcome: null,
              lastDurationMillis: null,
              responseStatus: null,
            }),
          ],
          next: deliveryId(2),
        });

      s.expect(Locator.text("Internal Server Error")).toExist();
      s.expect(Locator.text("Not sent yet")).toExist();
      s.expect(Locator.text("212 ms")).toExist();
      s.expect(HtmlLocator.role("link", { name: "Failed 40" })).toHaveAttribute(
        "aria-current",
        "true",
      );
      s.expect(HtmlLocator.role("link", { name: "Pending 3" })).toHaveAttribute(
        "href",
        `/env/${environmentId}/deliveries?status=pending`,
      );
      s.expect(HtmlLocator.role("link", { name: "Older" })).toHaveAttribute(
        "href",
        `/env/${environmentId}/deliveries?status=failed&before=${deliveryId(2)}`,
      );
      s.expect(
        Locator.inside(HtmlLocator.label("Destination"), Locator.tag("option")),
      ).toHaveCount(3);
    }),
  );
});

describe("RequestPage", () => {
  const received = new ReceivedRequest({
    id: requestId(1),
    environmentId,
    receivedAt: DateTime.makeUnsafe("2026-11-27T08:55:08Z"),
    method: "POST",
    path: "/stripe",
    query: "",
    source: "stripe",
    headers: {
      "content-type": "application/json",
      "stripe-signature": "t=1795769708,v1=5257",
    },
    body: bytes('{"type":"payment_intent.succeeded","amount":4900}'),
  });
  const attempt = (number: number, status: number, body = "") =>
    new Attempt({
      id: AttemptId.make(`att_01M8E3EC4TV8ZV9Y0EM9DK42${number}0`),
      deliveryId: deliveryId(1),
      number,
      startedAt: DateTime.makeUnsafe("2026-11-27T08:55:09Z"),
      durationMillis: 184,
      outcome: new Responded({
        status,
        contentType: "application/json",
        bodyExcerpt: bytes(body),
      }),
    });
  const open = () =>
    HtmlScene.make(RequestPageNoDeps, {
      route: AppRoute.Request({
        params: { ...params, requestId: requestId(1) },
      }),
      ingest,
    });

  it.effect(
    "shows the request as it arrived, and each delivery's attempts",
    () =>
      Effect.gen(function* () {
        const s = yield* open();
        s.loaded("request", received).loaded("deliveries", [
          new DeliveryDetail({
            delivery: delivery(1, {
              destination: "billing-api",
              status: "delivered",
              responseStatus: 200,
            }),
            attempts: [attempt(1, 200)],
          }),
          new DeliveryDetail({
            delivery: delivery(2, { destination: "user-sync" }),
            attempts: [attempt(1, 500, '{"error":"user not found"}\nmore')],
          }),
        ]);

        s.expect(Locator.text("27 Nov, 08:55:08 UTC")).toExist();
        s.expect(Locator.text("1 of 2 failed")).toExist();
        s.expect(Locator.text("49 B · application/json")).toExist();
        s.expect(Locator.text("billing-api")).toExist();
        s.expect(
          Locator.text('Internal Server Error · {"error":"user not found"}'),
        ).toExist();
        s.expect(Locator.tag("pre")).toHaveText(
          /"type": "payment_intent\.succeeded",\s+"amount": 4900/,
        );
      }),
  );

  it.effect("switches between the body and the headers", () =>
    Effect.gen(function* () {
      const s = yield* open();
      s.loaded("request", received).loaded("deliveries", []);

      s.expect(Locator.text("Sent nowhere")).toExist();
      s.click("Headers 2")
        .expect(Locator.text("t=1795769708,v1=5257"))
        .toExist();
      s.expect(Locator.tag("pre")).toBeAbsent();
      s.click("Body").expect(Locator.tag("pre")).toExist();
    }),
  );
});

describe("ConnectionsPage", () => {
  const open = (local: boolean) =>
    HtmlScene.make(ConnectionsPageNoDeps, {
      route: AppRoute.Connections({ params }),
      now,
      ingest,
      local,
    });

  it.effect(
    "shows where each source is sent, and the address it is sent to",
    () =>
      Effect.gen(function* () {
        const s = yield* open(false);
        s.loaded("routing", routing());

        s.expect(Locator.text("in.acme.test/in/k3v8q2x9/stripe")).toExist();
        s.expect(Locator.text("https://audit.acme.test/in")).toExist();
        s.expect(Locator.text("5 s to answer")).toExist();
        s.expect(Locator.text("Version 4 · applied 12m ago")).toExist();
        s.expect(Locator.text("durablehooks.config.ts")).toBeAbsent();
      }),
  );

  it.effect(
    "on a local stack, says the routing comes from the config file",
    () =>
      Effect.gen(function* () {
        const s = yield* open(true);
        s.loaded("routing", routing({ destinations: {}, connections: [] }));

        s.expect(Locator.text("durablehooks.config.ts")).toExist();
        s.expect(Locator.text("No connections")).toExist();
      }),
  );
});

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
          secret: "dh_secret",
        }),
      );
      expect(story.model.issued).toEqual({ name: "ci", secret: "dh_secret" });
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
      s.expect(Locator.text("ABCD-EFGH")).toExist();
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

describe("a delivery's last response", () => {
  it.effect("is said in a few words, whatever came of it", () =>
    Effect.sync(() => {
      expect(responseText(delivery(1))).toEqual({
        code: "500",
        text: "Internal Server Error",
      });
      expect(
        responseText(
          delivery(1, {
            lastOutcome: "Unreachable",
            responseStatus: null,
          }),
        ),
      ).toEqual({ code: null, text: "Could not connect" });
      expect(
        responseText(
          delivery(1, {
            status: "pending",
            lastOutcome: null,
            responseStatus: null,
          }),
        ),
      ).toEqual({ code: null, text: "Not sent yet" });
    }),
  );
});
