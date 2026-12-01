/**
 * Settings' Alerts section: what it shows with nobody told, with mail and
 * a webhook set (by its host and last four alone), and where mail is not
 * offered; the webhook set, replaced and removed (asked first); a test
 * sent, and one with nobody to send it to; and the address typed never a
 * plain string in a message, a Command or the Model.
 */
import { describe, expect, test } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { DateTime, Effect, Redacted } from "effect";
import * as Alerts from "../../src/app/domain/Alerts.ts";
import {
  AlertsSectionMessage,
  AlertsSectionNoDeps,
  doneText,
  SendTestAlert,
  SetAlerts,
} from "../../src/app/pages/settings/AlertsSection.ts";
import { SettingsPageNoDeps } from "../../src/app/pages/settings/SettingsPage.ts";
import { AlertsTag } from "../../src/app/queries/tags.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { alertsView, environmentId, noAlerts, now } from "./fixtures.ts";

const url = "https://hooks.slack.com/services/T000/B000/secretpartWXYZ";
const props = { environmentId, now };
const webhook = {
  host: "hooks.slack.com",
  lastFour: "WXYZ",
  setAt: DateTime.makeUnsafe("2026-11-27T11:56:00Z"),
  setBy: "user_1",
};
const everyone = alertsView({ mail: true, webhook });

/** Whatever a Story holds, as text: where a typed address must not be. */
const heldText = (value: unknown) =>
  JSON.stringify(value, (_key, each: unknown) =>
    Redacted.isRedacted(each) ? "<redacted>" : each,
  );

describe("alerts in words", () => {
  test.each([
    [noAlerts, false, "No one is alerted when a destination fails."],
    [alertsView({ mail: true }), true, "Alerts go to the members by mail."],
    [
      alertsView({ mail: true, mailOffered: "mail-off" }),
      false,
      "No one is alerted when a destination fails.",
    ],
    [
      everyone,
      true,
      "Alerts go to the members by mail and to hooks.slack.com.",
    ],
  ])("%#: who is told", (view, on, text) => {
    expect(Alerts.summaryOf(view)).toEqual({ on, text });
  });

  test("how a test left", () => {
    expect(Alerts.testedText(["mail", "webhook"], "hooks.slack.com")).toBe(
      "A test alert is on its way by mail to the members and to hooks.slack.com.",
    );
    expect(doneText({ _tag: "Tested", channels: ["webhook"] }, everyone)).toBe(
      "A test alert is on its way to hooks.slack.com.",
    );
  });
});

describe("AlertsSection", () => {
  it.effect(
    "with nobody told: mail off and offered, and the webhook's form",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AlertsSectionNoDeps, props);
        s.expect(Locator.text("Loading…")).toExist();
        s.loaded("alerts", noAlerts);
        s.expect(HtmlLocator.role("heading", { name: "Alerts" })).toExist();
        s.expect(Locator.attr("data-slot", "alerts-mail")).toHaveText(
          /^Email membersOff/,
        );
        s.expect(HtmlLocator.role("button", { name: "Turn on" })).toExist();
        s.expect(Locator.attr("data-slot", "webhook-form")).toExist();
        s.expect(HtmlLocator.role("button", { name: "Remove" })).toBeAbsent();
      }),
  );

  it.effect("with both set: the webhook by its host and last four alone", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AlertsSectionNoDeps, props);
      s.loaded("alerts", everyone);
      s.expect(Locator.attr("data-slot", "alerts-mail")).toHaveText(
        /^Email membersOn/,
      );
      s.expect(HtmlLocator.role("button", { name: "Turn off" })).toExist();
      s.expect(Locator.attr("data-slot", "alerts-webhook")).toHaveText(
        /Posting to hooks\.slack\.com, ending WXYZ/,
      );
      s.expect(Locator.text("Set 4m ago by a member")).toExist();
      s.expect(Locator.attr("data-slot", "webhook-form")).toBeAbsent();
      s.expect(HtmlLocator.role("button", { name: "Replace" })).toExist();
    }),
  );

  it.effect("says why mail is not offered, and offers no switch", () =>
    Effect.gen(function* () {
      for (const [offered, says] of [
        ["mail-off", "Not available: this deployment sends no mail"],
        ["sign-in-off", "Not available with sign-in off"],
      ] as const) {
        const s = yield* HtmlScene.make(AlertsSectionNoDeps, props);
        s.loaded("alerts", alertsView({ mailOffered: offered }));
        s.expect(Locator.attr("data-slot", "alerts-mail")).toHaveText(
          new RegExp(says),
        );
        s.expect(HtmlLocator.role("button", { name: "Turn on" })).toBeAbsent();
      }
    }),
  );

  it.effect(
    "sets the webhook from the form, never holding the address in clear",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AlertsSectionNoDeps, props);
        s.loaded("alerts", noAlerts);
        s.fire(Locator.attr("data-slot", "webhook-form"), "submit", {
          entries: [["url", url]],
        }).expectExact(SetAlerts);
        s.resolve(
          SetAlerts,
          AlertsSectionMessage.Succeeded({ done: { _tag: "Saved" } }),
        );
        s.expect(HtmlLocator.role("status")).toHaveText(/Webhook saved/);

        const story = yield* Story.make(AlertsSectionNoDeps, props);
        story.loaded("alerts", noAlerts);
        story
          .send(
            AlertsSectionMessage.SubmittedWebhookForm({
              url: Redacted.make(url),
            }),
          )
          .expectExact(SetAlerts);
        const command = story.pending[0]?.command;
        expect(command?.invalidates).toEqual([AlertsTag]);
        const change = (command?.args as { change: { webhookUrl: unknown } })
          .change;
        expect(Redacted.isRedacted(change.webhookUrl)).toBe(true);
        expect(heldText(command?.args)).not.toContain("secretpart");
        expect(heldText(story.model)).not.toContain("secretpart");
        story.resolve(
          SetAlerts,
          AlertsSectionMessage.Succeeded({ done: { _tag: "Saved" } }),
        );
        expect(story.model.saved).toBe(1);
        expect(heldText(story.model)).not.toContain("hooks.slack");
      }),
  );

  it.effect(
    "refuses an empty address without asking, and says the API's refusal",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(AlertsSectionNoDeps, props);
        story.loaded("alerts", noAlerts);
        story.send(
          AlertsSectionMessage.SubmittedWebhookForm({
            url: Redacted.make("   "),
          }),
        );
        story.expectNone();
        expect(story.model.error).toBe("Enter a webhook URL.");

        const s = yield* HtmlScene.make(AlertsSectionNoDeps, props);
        s.loaded("alerts", noAlerts);
        s.fire(Locator.attr("data-slot", "webhook-form"), "submit", {
          entries: [["url", "http://localhost:9/x"]],
        }).expectExact(SetAlerts);
        s.resolve(
          SetAlerts,
          AlertsSectionMessage.Failed({
            message: "Alerts are posted only to a public address.",
          }),
        );
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "Alerts are posted only to a public address.",
        );
      }),
  );

  it.effect(
    "replaces the webhook in a form of its own, which can be put away",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(AlertsSectionNoDeps, props);
        s.loaded("alerts", everyone);
        s.click(HtmlLocator.role("button", { name: "Replace" })).expectNone();
        s.expect(Locator.text("New webhook URL")).toExist();
        s.click(HtmlLocator.role("button", { name: "Cancel" })).expectNone();
        s.expect(Locator.attr("data-slot", "webhook-form")).toBeAbsent();

        s.click(HtmlLocator.role("button", { name: "Replace" })).expectNone();
        s.fire(Locator.attr("data-slot", "webhook-form"), "submit", {
          entries: [["url", url]],
        }).expectExact(SetAlerts);
        s.resolve(
          SetAlerts,
          AlertsSectionMessage.Succeeded({ done: { _tag: "Saved" } }),
        );
        s.expect(Locator.attr("data-slot", "webhook-form")).toBeAbsent();
      }),
  );

  it.effect("removes the webhook only once asked", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AlertsSectionNoDeps, props);
      s.loaded("alerts", everyone);
      s.click(HtmlLocator.role("button", { name: "Remove" })).expectNone();
      s.expect(Locator.text("Remove webhook?")).toExist();
      s.click(
        HtmlLocator.role("button", { name: "Remove webhook" }),
      ).expectExact(SetAlerts);
      s.resolve(
        SetAlerts,
        AlertsSectionMessage.Succeeded({ done: { _tag: "Removed" } }),
      );
      s.expect(HtmlLocator.role("status")).toHaveText(/Webhook removed/);

      const story = yield* Story.make(AlertsSectionNoDeps, props);
      story.loaded("alerts", everyone);
      story.send(AlertsSectionMessage.ClickedRemoveWebhook());
      story.expectNone();
      story.send(AlertsSectionMessage.CancelledRemoveWebhook());
      expect(story.model.removing).toBe(false);
      story
        .send(AlertsSectionMessage.ClickedRemoveWebhook())
        .send(AlertsSectionMessage.ClickedConfirmRemoveWebhook())
        .expectExact(SetAlerts);
      expect(story.pending[0]?.command.args).toMatchObject({
        change: { webhookUrl: null },
      });
      story.resolve(
        SetAlerts,
        AlertsSectionMessage.Succeeded({ done: { _tag: "Removed" } }),
      );
      expect(story.model.done).toEqual({ _tag: "Removed" });
    }),
  );

  it.effect("turns mail on", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(AlertsSectionNoDeps, props);
      story.loaded("alerts", noAlerts);
      story
        .send(AlertsSectionMessage.ClickedMail({ on: true }))
        .expectExact(SetAlerts);
      expect(story.pending[0]?.command.args).toMatchObject({
        change: { mail: true },
      });
      story.resolve(
        SetAlerts,
        AlertsSectionMessage.Succeeded({ done: { _tag: "MailOn" } }),
      );
    }),
  );

  it.effect("sends a test, and says where it went or that nobody is told", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(AlertsSectionNoDeps, props);
      s.loaded("alerts", everyone);
      s.click(
        HtmlLocator.role("button", { name: "Send a test alert" }),
      ).expectExact(SendTestAlert);
      s.resolve(
        SendTestAlert,
        AlertsSectionMessage.Succeeded({
          done: { _tag: "Tested", channels: ["mail", "webhook"] },
        }),
      );
      s.expect(HtmlLocator.role("status")).toHaveText(
        /A test alert is on its way by mail to the members and to hooks\.slack\.com\./,
      );

      const none = yield* HtmlScene.make(AlertsSectionNoDeps, props);
      none.loaded("alerts", noAlerts);
      none
        .click(HtmlLocator.role("button", { name: "Send a test alert" }))
        .expectExact(SendTestAlert);
      none.resolve(
        SendTestAlert,
        AlertsSectionMessage.Failed({
          message:
            "No one is alerted yet. Turn on email or set a webhook first.",
        }),
      );
      none
        .expect(HtmlLocator.role("alert"))
        .toHaveText(
          "No one is alerted yet. Turn on email or set a webhook first.",
        );
    }),
  );
});

describe("Settings' Alerts", () => {
  it.effect("is in the side list, with sign-in off too", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, {
        route: AppRoute.Settings({
          params: { environmentId },
          search: { section: "alerts" },
        }),
        now,
        ingest: "https://in.acme.test/in/k3v8q2x9",
        place: null,
        viewerId: null,
      });
      s.expect(HtmlLocator.role("link", { name: "Alerts" })).toHaveAttribute(
        "aria-current",
        "page",
      );
      s.expect(HtmlLocator.role("link", { name: "API keys" })).toBeAbsent();
    }),
  );
});
