/**
 * The Settings screen's Slack section: what it says of the app in each
 * state the Worker can find it in (not set, refused, out of reach, without
 * the scopes to list channels, connected), the choice made or that none
 * is, the channels offered (one the app is not in shown and not pickable,
 * a list cut short), and choosing and saving them, asked first, with a
 * channel the Worker refuses said beside the drop-downs.
 */
import { describe, expect } from "bun:test";
import {
  OperatorSlackChannel,
  OperatorSlackChoice,
  OperatorSlackSettings,
} from "@durablehooks/api/AdminApi";
import type { OperatorLogPage } from "@durablehooks/tenancy/application/OperatorLog";
import { ActionName } from "@durablehooks/tenancy/domain/OperatorAction";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Select, SelectEvents } from "@effect/ui-kit";
import { Locator, Story } from "@effect/ui/testing";
import { Component } from "@effect/ui";
import { DateTime, Effect } from "effect";
import {
  ChannelSelect,
  ChannelSelectEvents,
} from "../../src/admin/components/ChannelSelect.ts";
import {
  optionalOptions,
  channelOptions,
} from "../../src/admin/domain/Slack.ts";
import {
  ChooseSlack,
  ReadSlackAgain,
  SettingsPageMessage,
  SettingsPageNoDeps,
} from "../../src/admin/pages/settings/SettingsPage.ts";
import { LogTag, SlackSettingsTag } from "../../src/admin/queries/tags.ts";
import { Failure } from "../../src/admin/services/Failure.ts";
import { entry, now } from "./fixtures.ts";

const props = { now };

const growth = new OperatorSlackChannel({
  id: "C0GROWTH01",
  name: "growth",
  private: false,
  member: true,
});
const alerts = new OperatorSlackChannel({
  id: "C0ALERTS01",
  name: "ops-alerts",
  private: true,
  member: true,
});
const outside = new OperatorSlackChannel({
  id: "C0OUTSIDE1",
  name: "random",
  private: false,
  member: false,
});

const connected = {
  _tag: "Connected" as const,
  team: "Acme",
  teamId: "T0ACME0001",
  url: "https://acme.slack.com/",
  bot: "durablehooks",
  botId: "B0BOT00001",
};

const listed = (
  channels: ReadonlyArray<OperatorSlackChannel> = [growth, alerts, outside],
  complete = true,
) => ({ _tag: "Listed" as const, channels, complete });

const settings = (
  fields: Partial<ConstructorParameters<typeof OperatorSlackSettings>[0]> = {},
) =>
  new OperatorSlackSettings({
    app: connected,
    channels: listed(),
    choice: null,
    ...fields,
  });

const choice = new OperatorSlackChoice({
  revision: 1,
  growth: { id: growth.id, name: growth.name },
  alerts: null,
  usage: null,
  deploys: null,
  chosenAt: DateTime.makeUnsafe("2026-11-27T11:57:00Z"),
  chosenBy: "operator@example.test",
});

const none: OperatorLogPage = { items: [], next: null };

/** The props a child was drawn with, found by its key. */
const childProps = (root: unknown, key: string): unknown => {
  const pending: Array<unknown> = [root];
  while (pending.length > 0) {
    const node = pending.pop() as {
      readonly _tag?: string;
      readonly key?: string;
      readonly props?: unknown;
      readonly children?: ReadonlyArray<unknown>;
    } | null;
    if (node === null || typeof node !== "object") continue;
    if (node._tag === "Child" && node.key === key) return node.props;
    pending.push(...(node.children ?? []));
  }
  return undefined;
};

describe("SettingsPage: the Slack app", () => {
  it.effect(
    "says when no app is set, how to set one, and that nothing is posted",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
        s.loaded(
          "settings",
          settings({
            app: { _tag: "NotSet" },
            channels: { _tag: "NotAsked" },
          }),
        );
        s.loaded("history", none);

        s.expect(Locator.attr("data-slot", "app")).toHaveText(
          /No Slack app is set.*run the bootstrap with its bot token in DURABLEHOOKS_SLACK_BOT_TOKEN, and deploy/,
        );
        s.expect(Locator.attr("data-slot", "no-choice")).toHaveText(
          "Not posting",
        );
        // Nothing to pick from, and nothing to save.
        s.expect(Locator.attr("data-slot", "channels")).toBeAbsent();
        s.expect(
          HtmlLocator.role("button", { name: "Save channels" }),
        ).toBeAbsent();
        s.expect(
          HtmlLocator.role("button", { name: "Try again" }),
        ).toBeAbsent();
      }),
  );

  it.effect("says when Slack refused the token: reinstall and bootstrap", () =>
    Effect.gen(function* () {
      const problem = { kind: "refused" as const, code: "invalid_auth" };
      const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
      s.loaded(
        "settings",
        settings({
          app: { _tag: "Failed", problem },
          channels: { _tag: "Failed", problem },
        }),
      );
      s.loaded("history", none);

      s.expect(Locator.attr("data-slot", "app")).toHaveText(
        /Slack refused the app's token.*invalid_auth.*Reinstall the app, run the bootstrap again/,
      );
      s.expect(HtmlLocator.role("button", { name: "Try again" })).toBeAbsent();
      s.expect(
        HtmlLocator.role("button", { name: "Save channels" }),
      ).toBeAbsent();
    }),
  );

  it.effect("says when Slack did not answer, and asks it again", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
      s.loaded(
        "settings",
        settings({
          app: {
            _tag: "Failed",
            problem: { kind: "unreachable", code: "timed out" },
          },
        }),
      );
      s.loaded("history", none);

      s.expect(Locator.attr("data-slot", "app")).toHaveText(
        /Slack did not answer.*\(timed out\).*Try again in a moment/,
      );
      s.click(HtmlLocator.role("button", { name: "Try again" })).expectExact(
        ReadSlackAgain,
      );
      expect(s.pending[0]?.command.invalidates).toEqual([SlackSettingsTag]);
      s.resolve(ReadSlackAgain, Component.noop);
    }),
  );

  it.effect(
    "says the app must be reinstalled when it cannot list the channels",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
        s.loaded(
          "settings",
          settings({
            channels: {
              _tag: "Failed",
              problem: { kind: "refused", code: "missing_scope" },
            },
          }),
        );
        s.loaded("history", none);

        s.expect(Locator.attr("data-slot", "app")).toHaveText(
          /WorkspaceAcme.*Bot@durablehooks/,
        );
        s.expect(Locator.attr("data-slot", "channels")).toHaveText(
          /missing_scope.*Paste docs\/slack-app\.yaml into the app's manifest, reinstall it/,
        );
        s.expect(
          HtmlLocator.role("button", { name: "Save channels" }),
        ).toBeAbsent();
      }),
  );

  it.effect("says why the settings could not be read at all", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
      s.loadFailed(
        "settings",
        new Failure({ reason: "unreachable", message: "Try again." }),
      );
      s.loaded("history", none);
      s.expect(HtmlLocator.role("alert")).toHaveText(
        /This could not be loaded/,
      );
    }),
  );
});

describe("SettingsPage: the channels", () => {
  it.effect(
    "connected with nothing chosen: names the workspace and bot, offers the channels, saves nothing yet",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
        s.loaded("settings", settings());
        s.loaded("history", none);

        s.expect(Locator.attr("data-slot", "app")).toHaveText(
          "WorkspaceAcmeBot@durablehooks",
        );
        s.expect(HtmlLocator.role("link", { name: "Acme" })).toHaveAttribute(
          "href",
          "https://acme.slack.com/",
        );
        s.expect(Locator.attr("data-slot", "no-choice")).toHaveText(
          "Not posting",
        );
        // What each channel carries is its drop-down's tooltip, not a hint
        // under it.
        s.expect(Locator.text("Checks that found something")).toBeAbsent();
        expect(childProps(s.root, "alerts")).toMatchObject({
          tip: "Checks that found something, and errors",
        });
        expect(childProps(s.root, "growth")).toMatchObject({
          label: "Default",
          tip: "Operator actions and sign-ins",
          value: "",
          options: channelOptions([growth, alerts, outside], null),
          invalid: false,
        });
        expect(childProps(s.root, "alerts")).toMatchObject({
          label: "Alerts",
          value: "same",
        });
        expect(childProps(s.root, "usage")).toMatchObject({
          label: "Usage",
          value: "same",
        });
        expect(childProps(s.root, "deploys")).toMatchObject({
          label: "Deploys",
          value: "off",
        });
        // Nothing is picked, so there is nothing to save.
        s.expect(
          HtmlLocator.role("button", { name: "Save channels" }),
        ).toHaveAttribute("disabled", "");
        s.expect(Locator.attr("data-slot", "incomplete")).toBeAbsent();
      }),
  );

  it.effect("shows the choice made, when and by whom, and its history", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
      s.loaded("settings", settings({ choice }));
      s.loaded("history", {
        items: [
          entry(1, {
            action: ActionName.make("slack.channels"),
            target: { kind: "slack", id: "channels", label: "#growth" },
            reason: "Launch",
          }),
        ],
        next: null,
      });

      // The drop-downs show the channels; the list says when and by whom.
      s.expect(Locator.attr("data-slot", "choice")).toHaveText(
        "Chosen3m ago by operator@example.test",
      );
      // With no drop-downs to show them, the channels are rows of their own.
      const unlisted = yield* HtmlScene.make(SettingsPageNoDeps, props);
      unlisted.loaded(
        "settings",
        settings({
          choice,
          channels: {
            _tag: "Failed",
            problem: { kind: "unreachable", code: "timed out" },
          },
        }),
      );
      unlisted.loaded("history", none);
      unlisted
        .expect(Locator.attr("data-slot", "choice"))
        .toHaveText(
          /Default#growth.*AlertsSame as default \(#growth\).*Chosen3m ago/,
        );
      s.expect(Locator.attr("data-slot", "no-choice")).toBeAbsent();
      s.expect(Locator.attr("data-slot", "history")).toHaveText(
        /Choose the Slack channels.*Launch/,
      );
      expect(childProps(s.root, "growth")).toMatchObject({
        value: growth.id,
      });
      expect(childProps(s.root, "alerts")).toMatchObject({ value: "same" });
      // As chosen, so there is nothing to save.
      s.expect(
        HtmlLocator.role("button", { name: "Save channels" }),
      ).toHaveAttribute("disabled", "");
      s.expect(
        HtmlLocator.role("link", { name: "Open in the Log" }),
      ).toHaveAttribute("href", "/log?targetKind=slack&targetId=channels");
    }),
  );

  it.effect(
    "offers a channel the app is not in, which cannot be picked, and says to invite it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
        s.loaded("settings", settings());
        s.loaded("history", none);

        expect(
          (
            childProps(s.root, "growth") as {
              readonly options: ReadonlyArray<unknown>;
            }
          ).options,
        ).toContainEqual({
          value: outside.id,
          label: "#random",
          disabled: true,
          private: false,
          note: "Invite the app first",
        });
        s.expect(Locator.attr("data-slot", "invite")).toHaveText(
          /To pick a greyed-out channel, type \/invite @durablehooks in it in Slack/,
        );
      }),
  );

  it.effect("says when Slack had more channels than were read", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
      s.loaded(
        "settings",
        settings({ channels: listed([growth, alerts], false) }),
      );
      s.loaded("history", none);

      s.expect(Locator.attr("data-slot", "incomplete")).toHaveText(
        /Only the first 2 channels are listed/,
      );
      s.expect(Locator.attr("data-slot", "invite")).toBeAbsent();
    }),
  );

  it.effect("still shows a chosen channel Slack no longer lists", () =>
    Effect.sync(() => {
      expect(
        optionalOptions("alerts", [growth], {
          id: "C0GONE0001",
          name: "old-alerts",
        }),
      ).toEqual([
        {
          value: "same",
          label: "Same as default",
          disabled: false,
          private: false,
          note: null,
        },
        {
          value: "C0GONE0001",
          label: "#old-alerts",
          disabled: true,
          private: false,
          note: "Not listed now",
        },
        {
          value: growth.id,
          label: "#growth",
          disabled: false,
          private: false,
          note: null,
        },
      ]);
    }),
  );
});

describe("SettingsPage: choosing the channels", () => {
  const withDeploys = new OperatorSlackChoice({
    ...choice,
    usage: { id: "C0USAGE001", name: "usage" },
    deploys: { id: "C0DEPLOY01", name: "deploys" },
  });
  const unavailable = (saved: OperatorSlackChoice | null) =>
    settings({
      choice: saved,
      channels: {
        _tag: "Failed",
        problem: { kind: "refused", code: "missing_scope" },
      },
    });
  const turnOff = HtmlLocator.role("button", { name: "Turn off Deploys" });

  it.effect(
    "a failed listing offers only a reasoned stop of the saved Deploys route",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
        s.loaded("settings", settings({ choice: withDeploys }));
        s.loaded("history", none);
        // A hidden, unsaved edit must never hitch a ride on this action.
        s.childEmit(
          ChannelSelect,
          "growth",
          ChannelSelectEvents.Picked({ value: alerts.id }),
        ).expectNone();
        s.loaded("settings", unavailable(withDeploys));
        s.expect(
          HtmlLocator.role("button", { name: "Save channels" }),
        ).toBeAbsent();
        s.click(turnOff).expectNone();
        s.expect(Locator.text("Turn off deploy notices?")).toExist();
        s.expect(Locator.attr("data-slot", "reason-form")).toHaveText(
          /History.*Slack/,
        );
        s.expect(Locator.attr("name", "reason")).toHaveAttribute(
          "required",
          "",
        );
        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [["reason", "Pause deploys"]],
        }).expectExact(ChooseSlack);
        expect(s.pending[0]?.command.args).toEqual({
          growth: growth.id,
          alerts: null,
          usage: withDeploys.usage?.id,
          deploys: null,
          expectedRevision: 1,
          reason: "Pause deploys",
        });
        const saved = new OperatorSlackChoice({
          ...withDeploys,
          revision: 2,
          deploys: null,
        });
        s.resolve(
          ChooseSlack,
          SettingsPageMessage.SucceededChooseSlack({ choice: saved }),
        );
        s.loaded("settings", unavailable(saved));
        s.loaded("history", none);
        s.expect(turnOff).toBeAbsent();
        s.expect(Locator.attr("data-slot", "choice")).toHaveText(/DeploysOff/);
        s.loaded("settings", unavailable(null));
        s.expect(turnOff).toBeAbsent();
      }),
  );

  it.effect(
    "a refresh during the stop question cannot silently change its revision",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
        s.loaded("settings", unavailable(withDeploys));
        s.loaded("history", none);
        s.click(turnOff).expectNone();
        const newer = unavailable(
          new OperatorSlackChoice({ ...withDeploys, revision: 2 }),
        );
        s.loaded("settings", newer);
        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [["reason", "Pause deploys"]],
        }).expectExact(ChooseSlack);
        expect(s.pending[0]?.command.args).toMatchObject({
          expectedRevision: 1,
          deploys: null,
        });
        s.resolve(
          ChooseSlack,
          SettingsPageMessage.StaleSlackChoice({
            message: "Review the latest channels.",
          }),
        );
        s.loaded("settings", newer);
        s.loaded("history", none);
        s.expect(Locator.attr("data-slot", "refused")).toHaveText(
          "Review the latest channels.",
        );
        s.expect(turnOff).toExist();
      }),
  );

  it.effect(
    "turning off Deploys submits the saved ID of an unlisted Usage channel",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(SettingsPageNoDeps, props);
        story.loaded(
          "settings",
          settings({
            choice: new OperatorSlackChoice({
              ...choice,
              usage: { id: "C0USAGE001", name: "usage" },
              deploys: { id: alerts.id, name: alerts.name },
            }),
          }),
        );
        story.loaded("history", none);
        story
          .send(
            SettingsPageMessage.PickedChannel({
              channel: "deploys",
              value: "off",
            }),
          )
          .send(SettingsPageMessage.ClickedSave())
          .send(
            SettingsPageMessage.SubmittedSaveForm({ reason: "Stop deploys" }),
          )
          .expectExact(ChooseSlack);
        expect(story.pending[0]?.command.args).toEqual({
          expectedRevision: 1,
          growth: growth.id,
          alerts: null,
          usage: "C0USAGE001",
          deploys: null,
          reason: "Stop deploys",
        });
        const saved = new OperatorSlackChoice({
          ...choice,
          revision: 2,
          usage: { id: "C0USAGE001", name: "usage" },
          deploys: null,
        });
        story.resolve(
          ChooseSlack,
          SettingsPageMessage.SucceededChooseSlack({ choice: saved }),
        );
        story.loaded("settings", settings({ choice: saved }));
        story.loaded("history", none);
        expect(story.model.asking).toBeNull();
      }),
  );

  it.effect(
    "asks first, with a reason, then saves the picks and reads them again",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(SettingsPageNoDeps, props);
        story.loaded("settings", settings());
        story.loaded("history", none);
        story
          .send(
            SettingsPageMessage.PickedChannel({
              channel: "growth",
              value: growth.id,
            }),
          )
          .send(
            SettingsPageMessage.PickedChannel({
              channel: "alerts",
              value: alerts.id,
            }),
          )
          .send(
            SettingsPageMessage.PickedChannel({
              channel: "usage",
              value: "C0USAGE001",
            }),
          )
          .send(
            SettingsPageMessage.PickedChannel({
              channel: "deploys",
              value: "C0DEPLOY01",
            }),
          )
          .send(SettingsPageMessage.ClickedSave())
          .expectNone();
        expect(story.model.asking).toEqual({ revision: 0, stopOnly: false });

        // A reason is required.
        story.send(SettingsPageMessage.SubmittedSaveForm({})).expectNone();
        expect(story.model.error).toMatch(/Enter a reason/);

        story
          .send(SettingsPageMessage.SubmittedSaveForm({ reason: "Launch" }))
          .expectExact(ChooseSlack);
        expect(story.pending[0]?.command.args).toEqual({
          growth: growth.id,
          alerts: alerts.id,
          usage: "C0USAGE001",
          deploys: "C0DEPLOY01",
          expectedRevision: 0,
          reason: "Launch",
        });
        expect(story.pending[0]?.command.invalidates).toEqual([
          LogTag,
          SlackSettingsTag,
        ]);

        story.resolve(
          ChooseSlack,
          SettingsPageMessage.SucceededChooseSlack({
            choice: new OperatorSlackChoice({
              revision: 1,
              growth: { id: growth.id, name: growth.name },
              alerts: { id: alerts.id, name: alerts.name },
              usage: { id: "C0USAGE001", name: "usage" },
              deploys: { id: "C0DEPLOY01", name: "dplo" },
              chosenAt: now,
              chosenBy: "operator@example.test",
            }),
          }),
        );
        // Its answer waits for the reads it invalidated.
        story.loaded("settings", settings({ choice }));
        story.loaded("history", none);
        // The picks follow the choice now read again.
        expect(story.model).toEqual({
          growth: null,
          alerts: null,
          usage: null,
          deploys: null,
          editingRevision: null,
          asking: null,
          error: null,
          refused: null,
        });
      }),
  );

  it.effect(
    "a refresh during editing cannot silently rebase a stale choice",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(SettingsPageNoDeps, props);
        story.loaded("settings", settings({ choice }));
        story.loaded("history", none);
        story.send(
          SettingsPageMessage.PickedChannel({
            channel: "deploys",
            value: alerts.id,
          }),
        );
        const latest = settings({
          choice: new OperatorSlackChoice({ ...choice, revision: 2 }),
        });
        story.loaded("settings", latest);
        story
          .send(SettingsPageMessage.ClickedSave())
          .send(SettingsPageMessage.SubmittedSaveForm({ reason: "Launch" }))
          .expectExact(ChooseSlack);
        expect(story.pending[0]?.command.args).toMatchObject({
          expectedRevision: 1,
        });
        story.resolve(
          ChooseSlack,
          SettingsPageMessage.StaleSlackChoice({ message: "Choose again." }),
        );
        story.loaded("settings", latest);
        story.loaded("history", none);
        expect(story.model).toMatchObject({
          editingRevision: null,
          deploys: null,
          asking: null,
          refused: { message: "Choose again." },
        });
      }),
  );

  it.effect("sends alerts as none when they go to the growth channel", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SettingsPageNoDeps, props);
      story.loaded("settings", settings());
      story.loaded("history", none);
      story
        .send(
          SettingsPageMessage.PickedChannel({
            channel: "growth",
            value: growth.id,
          }),
        )
        .send(SettingsPageMessage.ClickedSave())
        .send(SettingsPageMessage.SubmittedSaveForm({ reason: "Launch" }))
        .expectExact(ChooseSlack);
      expect(story.pending[0]?.command.args).toEqual({
        growth: growth.id,
        alerts: null,
        usage: null,
        deploys: null,
        expectedRevision: 0,
        reason: "Launch",
      });
      story.resolve(
        ChooseSlack,
        SettingsPageMessage.SucceededChooseSlack({ choice }),
      );
      story.loaded("settings", settings({ choice }));
      story.loaded("history", none);
    }),
  );

  it.effect(
    "closes the question on a refused channel, and says which beside the drop-downs",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SettingsPageNoDeps, props);
        s.loaded("settings", settings());
        s.loaded("history", none);

        s.childEmit(
          ChannelSelect,
          "growth",
          ChannelSelectEvents.Picked({ value: growth.id }),
        ).expectNone();
        s.childEmit(
          ChannelSelect,
          "alerts",
          ChannelSelectEvents.Picked({ value: alerts.id }),
        ).expectNone();
        s.click(
          HtmlLocator.role("button", { name: "Save channels" }),
        ).expectNone();
        s.expect(Locator.text("Save these Slack channels?")).toExist();
        s.expect(Locator.attr("name", "reason")).toHaveAttribute(
          "required",
          "",
        );
        s.fire(Locator.attr("data-slot", "reason-form"), "submit", {
          entries: [["reason", "Launch"]],
        }).expectExact(ChooseSlack);

        const message =
          "The app is not in #ops-alerts (alerts): invite it there first.";
        s.resolve(
          ChooseSlack,
          SettingsPageMessage.FailedChooseSlack({
            message,
            refusals: [
              {
                channel: "alerts",
                id: alerts.id,
                reason: "not-a-member",
                name: alerts.name,
              },
            ],
          }),
        );

        s.loaded("settings", settings());
        s.loaded("history", none);
        s.expect(Locator.text("Save these Slack channels?")).toBeAbsent();
        s.expect(Locator.attr("data-slot", "refused")).toHaveText(message);
        expect(childProps(s.root, "alerts")).toMatchObject({
          value: alerts.id,
          invalid: true,
        });
        expect(childProps(s.root, "growth")).toMatchObject({
          value: growth.id,
          invalid: false,
        });

        // Another pick is another try: the refusal goes.
        s.childEmit(
          ChannelSelect,
          "alerts",
          ChannelSelectEvents.Picked({ value: "same" }),
        ).expectNone();
        s.expect(Locator.attr("data-slot", "refused")).toBeAbsent();
      }),
  );

  it.effect("keeps any other failure in the question, to try again", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SettingsPageNoDeps, props);
      story.loaded("settings", settings());
      story.loaded("history", none);
      story
        .send(
          SettingsPageMessage.PickedChannel({
            channel: "growth",
            value: growth.id,
          }),
        )
        .send(SettingsPageMessage.ClickedSave())
        .send(SettingsPageMessage.SubmittedSaveForm({ reason: "Launch" }))
        .expectExact(ChooseSlack);
      story.resolve(
        ChooseSlack,
        SettingsPageMessage.FailedChooseSlack({
          message:
            "Slack could not be asked for the channels (timed out). Try again.",
          refusals: [],
        }),
      );
      story.loaded("settings", settings());
      story.loaded("history", none);
      expect(story.model.asking).toEqual({ revision: 0, stopOnly: false });
      expect(story.model.error).toMatch(/Try again/);
      expect(story.model.refused).toBeNull();
    }),
  );
});

describe("ChannelSelect", () => {
  const options = optionalOptions("alerts", [growth, alerts, outside], null);
  const open = (value: string) =>
    HtmlScene.make(ChannelSelect, {
      label: "Alerts",
      tip: "Checks that found something, and errors",
      value,
      placeholder: "Same as default",
      options,
      invalid: false,
    });

  it.effect(
    "names what it is for, marks a private channel, and one the app is not in",
    () =>
      Effect.gen(function* () {
        const s = yield* open("same");
        s.expect(HtmlLocator.role("combobox", { name: "Alerts" })).toHaveText(
          "Same as default",
        );
        s.expect(Locator.attr("data-channel", alerts.id)).toHaveText(
          /#ops-alerts.*Private/,
        );
        s.expect(Locator.attr("data-channel", outside.id)).toHaveText(
          /#random.*Invite the app first/,
        );
        s.expect(Locator.attr("data-channel", outside.id)).toHaveAttribute(
          "data-disabled",
          "",
        );
        s.expect(Locator.attr("data-channel", growth.id)).toHaveAttribute(
          "data-disabled",
          false,
        );
      }),
  );

  it.effect("reports another channel, and never one the app is not in", () =>
    Effect.gen(function* () {
      const s = yield* open("same");
      s.childEmit(
        Select,
        SelectEvents.Picked({ value: alerts.id, reason: "item-press" }),
      ).emitted(ChannelSelectEvents.Picked({ value: alerts.id }));

      const refused = yield* open("same");
      refused.childEmit(
        Select,
        SelectEvents.Picked({ value: outside.id, reason: "item-press" }),
      );
      expect(refused.current.emitted).toEqual([]);

      const same = yield* open("same");
      same.childEmit(
        Select,
        SelectEvents.Picked({ value: "same", reason: "item-press" }),
      );
      expect(same.current.emitted).toEqual([]);
    }),
  );
});
