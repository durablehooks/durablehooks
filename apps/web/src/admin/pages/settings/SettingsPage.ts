/**
 * The Settings screen: the deployment's own settings, which operators
 * change here with no bootstrap and no deploy. Today one, Slack: which
 * channels notices are posted to (docs/notices.md, "Channels and
 * settings").
 *
 * The Slack section says, as names and values, which workspace and bot
 * the app's token is, or why it is not connected and what to do about
 * it; when the channels were chosen and by whom, or a Not posting badge;
 * and drop-downs of the channels the app can see,
 * which show the choice made (the channels are named as rows only where
 * the drop-downs cannot be drawn). A channel the app is not in is offered
 * and cannot be picked, with the hint to invite the app there first: the
 * Worker would refuse it. If the listing fails, a saved Deploys route
 * can still be turned off without submitting any unsaved picks.
 *
 * Saving asks first, with a reason the log keeps, as every change does.
 * Unless only Deploys is being switched off, the Worker checks the
 * channels with Slack. A refusal appears beside the drop-downs, with the
 * one refused marked, and the question closed: the answer is another
 * channel, not another try. Any other failure stays in the question.
 *
 * The Model holds what the operator picked (`null`: as chosen), which
 * question is open, and the server's last answer to it. What Slack and the
 * control database said stays in the query's result.
 */
import {
  type OperatorSlackApp,
  OperatorSlackChoice,
  OperatorSlackDestination,
  type OperatorSlackSettings,
} from "@durablehooks/api/AdminApi";
import { Reason } from "@durablehooks/tenancy/domain/OperatorAction";
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Predicate, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Badge } from "#ui/badge";
import { Banner } from "#ui/banner";
import { Button } from "#ui/button";
import { Card, CardRow } from "#ui/card";
import { Code } from "#ui/code";
import { Detail, Details } from "#ui/details";
import { Hint } from "#ui/label";
import { TextLink } from "#ui/link";
import { Page, PageHeader, Section, SectionHeader } from "#ui/page";
import { Loading } from "#ui/state";
import { Dot } from "#ui/status";
import { ChannelSelect } from "../../components/ChannelSelect.ts";
import { History, historyLength } from "../../components/History.ts";
import { failureOf, Problem } from "../../components/Problem.ts";
import {
  maxReasonLength,
  ReasonDialog,
} from "../../components/ReasonDialog.ts";
import {
  optionalOptions,
  type Destination,
  destinations,
  noPicks,
  appSaid,
  changed,
  channelName,
  channelOptions,
  channelsSaid,
  picksOf,
  requestOf,
  type Said,
} from "../../domain/Slack.ts";
import { GetSlackSettings } from "../../queries/GetSlackSettings.ts";
import { ListLog } from "../../queries/ListLog.ts";
import { LogTag, SlackSettingsTag } from "../../queries/tags.ts";
import { historyHref } from "../../routes.ts";
import { AdminClient } from "../../services/AdminClient.ts";
import * as Failure from "../../services/Failure.ts";

/** What a choice of channels is recorded as done to in the operator log. */
export const slackTarget = { kind: "slack", id: "channels" } as const;

/** A channel the Worker refused, as it said so. */
export const SlackRefusal = Schema.Struct({
  channel: OperatorSlackDestination,
  id: Schema.String,
  reason: Schema.Literals(["not-found", "not-a-member"]),
  name: Schema.NullOr(Schema.String),
});

export const SettingsPageMessage = UiSchema.TaggedEnum({
  PickedChannel: { channel: OperatorSlackDestination, value: Schema.String },
  ClickedSave: {},
  ClickedStopDeploys: {},
  CancelledSave: {},
  SubmittedSaveForm: { reason: Schema.optional(Schema.String) },
  StaleSlackChoice: { message: Schema.String },
  SucceededChooseSlack: { choice: OperatorSlackChoice },
  /** `refusals` holds the channels refused, when that was why. */
  FailedChooseSlack: {
    message: Schema.String,
    refusals: Schema.Array(SlackRefusal),
  },
  ClickedReadAgain: {},
});

/**
 * Chooses the channels: logged, so it invalidates the log, and read again
 * after, so the choice shown is the one made.
 */
export class ChooseSlack extends Command.Service<ChooseSlack>()(
  "settings/ChooseSlack",
  {
    args: {
      expectedRevision: Schema.Int,
      growth: Schema.String,
      alerts: Schema.NullOr(Schema.String),
      usage: Schema.NullOr(Schema.String),
      deploys: Schema.NullOr(Schema.String),
      reason: Reason,
    },
    success: SettingsPageMessage,
    invalidates: () => [LogTag, SlackSettingsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return (payload) =>
        api.settings.chooseSlack({ payload }).pipe(
          Effect.match({
            onSuccess: (choice) =>
              SettingsPageMessage.SucceededChooseSlack({ choice }),
            onFailure: (error) =>
              Predicate.isTagged(error, "SlackChannelsChanged")
                ? SettingsPageMessage.StaleSlackChoice({
                    message: error.message,
                  })
                : Predicate.isTagged(error, "SlackChannelRefused")
                  ? SettingsPageMessage.FailedChooseSlack({
                      message: error.message,
                      refusals: error.refusals,
                    })
                  : SettingsPageMessage.FailedChooseSlack({
                      message: Failure.from(error).message,
                      refusals: [],
                    }),
          }),
        );
    }),
  ).pipe(Layer.provide(AdminClient.layer));
}

/** Asks Slack again: after inviting the app somewhere, or when it did not answer. */
export class ReadSlackAgain extends Command.Service<ReadSlackAgain>()(
  "settings/ReadSlackAgain",
  { invalidates: () => [SlackSettingsTag] },
) {
  static readonly layer = this.toLayer(Effect.succeed(() => Effect.void));
}

const isReason = Schema.is(Reason);

const tooLong = `Keep the reason to ${maxReasonLength} characters.`;
const missing = "Enter a reason.";

/** Each route has one label for both the picker and the read-only summary. */
const routes = {
  growth: { label: "Default", tip: "Operator actions and sign-ins" },
  alerts: { label: "Alerts", tip: "Checks that found something, and errors" },
  usage: {
    label: "Usage",
    tip: "Sign-ups, new workspaces, first webhooks, deliveries and machines, and the daily usage digest",
  },
  deploys: { label: "Deploys", tip: "Production deploys and their outcomes" },
} satisfies Record<Destination, { label: string; tip: string }>;

/** A list of names and values inside a card, ruled off from what follows. */
const inCard = cn("rounded-none border-0 border-b last:border-b-0");

export const SettingsPageNoDeps = Html.component({
  name: "SettingsPage",
  props: Schema.Struct({ now: Schema.DateTimeUtc }),
  model: Schema.Struct({
    /** Pin the revision on the first edit, even if the query refreshes. */
    editingRevision: Schema.NullOr(Schema.Int),
    /** The growth channel picked; `null` while it is as chosen. */
    growth: Schema.NullOr(Schema.String),
    /** The alerts channel picked, or `same`; `null` while it is as chosen. */
    alerts: Schema.NullOr(Schema.String),
    usage: Schema.NullOr(Schema.String),
    deploys: Schema.NullOr(Schema.String),
    /** A stop uses only the saved channels at the revision being confirmed. */
    asking: Schema.NullOr(
      Schema.Struct({ revision: Schema.Int, stopOnly: Schema.Boolean }),
    ),
    /** What went wrong with the last answer to it. */
    error: Schema.NullOr(Schema.String),
    /** The channels the Worker last refused, and what it said. */
    refused: Schema.NullOr(
      Schema.Struct({
        message: Schema.String,
        refusals: Schema.Array(SlackRefusal),
      }),
    ),
  }),
  message: SettingsPageMessage,
  // After Back, the question is closed and nothing waits on an answer.
  restore: (model) => ({ ...model, asking: null, error: null }),
  queries: {
    settings: { query: GetSlackSettings, args: (_) => ({}) },
    history: {
      query: ListLog,
      args: (_) => ({ target: slackTarget, limit: historyLength }),
    },
  },
}).make({
  init: () => ({
    ...noPicks,
    editingRevision: null,
    asking: null,
    error: null,
    refused: null,
  }),
  update: {
    PickedChannel: ($, { channel, value }) => {
      const settings = $.queries.settings;
      if (!AsyncResult.isSuccess(settings)) return $.model;
      return $.evolve({
        [channel]: value,
        refused: null,
        editingRevision:
          $.model.editingRevision ?? settings.value.choice?.revision ?? 0,
      });
    },
    ClickedSave: ($) => {
      const settings = $.queries.settings;
      if (
        !AsyncResult.isSuccess(settings) ||
        settings.value.channels._tag !== "Listed"
      )
        return $.model;
      return $.evolve({
        asking: {
          revision:
            $.model.editingRevision ?? settings.value.choice?.revision ?? 0,
          stopOnly: false,
        },
        error: null,
      });
    },
    ClickedStopDeploys: ($) => {
      const settings = $.queries.settings;
      if (
        !AsyncResult.isSuccess(settings) ||
        settings.value.channels._tag !== "Failed" ||
        !settings.value.choice?.deploys
      )
        return $.model;
      return $.evolve({
        asking: { revision: settings.value.choice.revision, stopOnly: true },
        refused: null,
        error: null,
      });
    },
    CancelledSave: ($) => $.evolve({ asking: null, error: null }),
    SubmittedSaveForm: ($, { reason }) => {
      const settings = $.queries.settings;
      if (!$.model.asking || !AsyncResult.isSuccess(settings)) {
        return $.model;
      }
      if (reason === undefined) {
        return $.evolve({ error: missing });
      }
      if (!isReason(reason)) {
        return $.evolve({ error: tooLong });
      }
      const { revision, stopOnly } = $.model.asking;
      const request = requestOf(
        picksOf(stopOnly ? noPicks : $.model, settings.value.choice),
      );
      if (request === null) {
        return $.evolve({ error: "Pick a default channel first." });
      }
      return $.evolve({ error: null }).run(
        ChooseSlack.make({
          ...request,
          deploys: stopOnly ? null : request.deploys,
          reason,
          expectedRevision: revision,
        }).pipe(Command.afterRefetch("10 seconds")),
      );
    },
    SucceededChooseSlack: ($) =>
      $.evolve({
        ...noPicks,
        editingRevision: null,
        asking: null,
        error: null,
        refused: null,
      }),
    StaleSlackChoice: ($, { message }) =>
      $.evolve({
        ...noPicks,
        editingRevision: null,
        asking: null,
        error: null,
        refused: { message, refusals: [] },
      }),
    FailedChooseSlack: ($, { message, refusals }) =>
      refusals.length > 0
        ? $.evolve({
            asking: null,
            error: null,
            refused: { message, refusals },
          })
        : $.evolve({ error: message }),
    ClickedReadAgain: ($) => $.run(ReadSlackAgain.make()),
  },
  head: () => [Head.title("Settings")],
  view: (h, model) => {
    const { now } = h.props;
    const settings = h.queries.settings;
    const saving = h.isRunning(ChooseSlack);
    const reading = AsyncResult.isWaiting(settings);
    const stopOnly = model.asking?.stopOnly === true;

    /** A name in a sentence: a variable, a file, a command. */
    const named = (text: string) =>
      Code(h, { class: cn("font-medium text-foreground") }).children(text);

    const readAgain = (label: string) =>
      Button(h, {
        variant: "outline",
        size: "sm",
        loading: reading,
        onPress: SettingsPageMessage.ClickedReadAgain(),
      }).children(label);

    /** What is wrong, said across the card's row, with what to do. */
    const trouble = (said: Said, slot: string) =>
      Banner(h, {
        variant: said.tone === "unset" ? "default" : said.tone,
        class: cn("mb-0 items-start"),
      })
        // Not set is how a stack without Slack is: said, not announced.
        .attr("role", said.tone === "unset" ? undefined : "alert")
        .attr("data-slot", slot)
        .children(
          Dot(h, {
            tone: said.tone === "unset" ? "none" : said.tone,
            class: cn("mt-1.5"),
          }),
          h.div
            .class(cn("min-w-0 flex-1"))
            .children(
              h.strong.class(cn("block font-medium")).children(said.title),
              h.p.class(cn("mt-0.5 text-muted-foreground")).children(said.text),
            ),
          said.retry && readAgain("Try again"),
        );

    const app = (value: typeof OperatorSlackApp.Type) => {
      const said = appSaid(value);
      if (value._tag !== "Connected" || said !== null) {
        return CardRow(h).children(
          said === null ? undefined : trouble(said, "app"),
        );
      }
      return Details(h, { class: inCard })
        .attr("data-slot", "app")
        .children(
          Detail(h, {
            label: "Workspace",
            value:
              value.url === null
                ? value.team
                : TextLink(h, { href: value.url })
                    .attr("rel", "noreferrer")
                    .attr("target", "_blank")
                    .children(value.team),
          }),
          Detail(h, { label: "Bot", value: `@${value.bot}` }),
        );
    };

    /**
     * When the channels were chosen, and by whom; the channels themselves
     * only when the drop-downs, which show them, are not drawn.
     */
    const current = (choice: OperatorSlackChoice | null, listed: boolean) =>
      choice === null
        ? Details(h, { class: inCard }).children(
            Detail(h, {
              label: "Posting",
              value: Badge(h, { variant: "warning" })
                .attr("data-slot", "no-choice")
                .children("Not posting"),
            }),
          )
        : Details(h, { class: inCard })
            .attr("data-slot", "choice")
            .children(
              !listed &&
                destinations.map((channel) => {
                  const selected = choice[channel];
                  return Detail(h, {
                    label: routes[channel].label,
                    value:
                      selected !== null
                        ? channelName(selected.name)
                        : channel === "deploys"
                          ? "Off"
                          : `Same as default (${channelName(choice.growth.name)})`,
                  });
                }),
              Detail(h, {
                label: "Chosen",
                value: `${Format.ago(now, choice.chosenAt)} by ${choice.chosenBy}`,
                title: Format.moment(choice.chosenAt),
              }),
            );

    const refusal =
      model.refused !== null &&
      Hint(h, { tone: "destructive" })
        .attr("role", "alert")
        .attr("data-slot", "refused")
        .children(model.refused.message);

    const form = (value: OperatorSlackSettings) => {
      const { channels, choice } = value;
      if (channels._tag === "NotAsked") {
        return undefined;
      }
      if (channels._tag === "Failed") {
        return CardRow(h, { class: cn("flex flex-col gap-4") }).children(
          trouble(channelsSaid(channels.problem), "channels"),
          refusal,
          choice?.deploys &&
            h.div.children(
              Button(h, {
                variant: "outline",
                loading: saving,
                onPress: SettingsPageMessage.ClickedStopDeploys(),
              }).children("Turn off Deploys"),
            ),
        );
      }
      const picks = picksOf(model, choice);
      const refusedFor = (channel: Destination) =>
        model.refused?.refusals.some((each) => each.channel === channel) ??
        false;
      const someOutside = channels.channels.some((each) => !each.member);
      const bot =
        value.app._tag === "Connected" ? `@${value.app.bot}` : "@Durablehooks";
      const canSave = requestOf(picks) !== null && changed(picks, choice);
      return CardRow(h, { class: cn("flex flex-col gap-4") })
        .attr("data-slot", "channels")
        .children(
          h.div.class(cn("grid grid-cols-2 gap-4 max-sm:grid-cols-1")).children(
            destinations.map((channel) => {
              const selected = choice?.[channel] ?? null;
              return ChannelSelect(h, {
                key: channel,
                props: {
                  ...routes[channel],
                  value: picks[channel],
                  placeholder: "Pick a channel",
                  options:
                    channel === "growth"
                      ? channelOptions(channels.channels, selected)
                      : optionalOptions(channel, channels.channels, selected),
                  invalid: refusedFor(channel),
                },
                onEmit: {
                  Picked: ({ value: picked }) =>
                    SettingsPageMessage.PickedChannel({
                      channel,
                      value: picked,
                    }),
                },
              });
            }),
          ),
          (someOutside || !channels.complete) &&
            h.div
              .class(cn("flex flex-col gap-1 text-xs text-muted-foreground"))
              .children(
                someOutside &&
                  h.p
                    .attr("data-slot", "invite")
                    .children(
                      "To pick a greyed-out channel, type ",
                      named(`/invite ${bot}`),
                      " in it in Slack, then read the channels again.",
                    ),
                !channels.complete &&
                  h.p
                    .attr("data-slot", "incomplete")
                    .children(
                      `Only the first ${Format.count(channels.channels.length)} channels are listed. Invite the app to another to list it first.`,
                    ),
              ),
          refusal,
          h.div.class(cn("flex flex-wrap items-center gap-2")).children(
            Button(h, {
              loading: saving,
              props: { disabled: !canSave },
              onPress: SettingsPageMessage.ClickedSave(),
            }).children(saving ? "Saving…" : "Save channels"),
            readAgain("Read the channels again"),
          ),
        );
    };

    return Page(h, { width: "readable" }).children(
      PageHeader(h, { title: "Settings" }),
      Section(h)
        .attr("data-slot", "slack")
        .children(
          SectionHeader(h, { title: "Slack" }),
          AsyncResult.match(settings, {
            onInitial: () => Card(h).children(Loading(h)),
            onFailure: (failed) =>
              Card(h).children(
                Problem(
                  h,
                  failureOf(failed),
                  SettingsPageMessage.ClickedReadAgain(),
                ),
              ),
            onSuccess: ({ value }) =>
              Card(h).children(
                app(value.app),
                current(value.choice, value.channels._tag === "Listed"),
                form(value),
              ),
          }),
        ),
      History(h, {
        result: h.queries.history,
        now,
        log: historyHref(slackTarget),
        noun: "setting",
      }),
      ReasonDialog(h, {
        key: "save",
        open: model.asking !== null,
        title: stopOnly
          ? "Turn off deploy notices?"
          : "Save these Slack channels?",
        description:
          "History records the change even if Slack cannot deliver the confirmation to Default.",
        points: stopOnly
          ? [
              "Default, Alerts and Usage stay as saved.",
              "A notice already on its way may still arrive.",
            ]
          : [
              "Turning off Deploys alone keeps the other channels as saved.",
              "For any other change, the app must be in every selected channel.",
              "Nothing already posted moves.",
            ],
        confirm: stopOnly ? "Turn off Deploys" : "Save channels",
        reason: "required",
        busy: saving,
        error: model.error,
        onSubmit: (reason) => SettingsPageMessage.SubmittedSaveForm({ reason }),
        onCancel: SettingsPageMessage.CancelledSave(),
      }),
    );
  },
});

export const SettingsPage = SettingsPageNoDeps.pipe(
  Component.provide([
    GetSlackSettings.layer,
    ListLog.layer,
    ChooseSlack.layer,
    ReadSlackAgain.layer,
  ]),
);
