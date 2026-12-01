/**
 * The Settings screen: the deployment's own settings, which operators
 * change here with no bootstrap and no deploy. Today one, Slack: which
 * channels notices are posted to (docs/notices.md, "Channels and
 * settings").
 *
 * The Slack section says which workspace and bot the app's token is, or
 * why it is not connected and what to do about it; what is chosen now,
 * when and by whom, or plainly that nothing is posted until channels are
 * chosen; and two drop-downs of the channels the app can see, growth and
 * alerts. A channel the app is not in is offered and cannot be picked,
 * with the hint to invite the app there first: the Worker would refuse it.
 *
 * Saving asks first, with a reason the log keeps, as every change does.
 * The Worker asks Slack for the channels again before it records the
 * choice, and a channel it refuses is said beside the drop-downs, with the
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
  type OperatorSlackSettings,
} from "@durablehooks/api/AdminApi";
import { Reason } from "@durablehooks/tenancy/domain/OperatorAction";
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Predicate, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import { Banner } from "#ui/banner";
import { Button } from "#ui/button";
import { Card, CardRow } from "#ui/card";
import { Code } from "#ui/code";
import { Hint } from "#ui/label";
import { TextLink } from "#ui/link";
import { Fact, Facts } from "#ui/list";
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
  alertsOptions,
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
  channel: Schema.Literals(["growth", "alerts"]),
  id: Schema.String,
  reason: Schema.Literals(["not-found", "not-a-member"]),
  name: Schema.NullOr(Schema.String),
});

export const SettingsPageMessage = UiSchema.TaggedEnum({
  PickedGrowthChannel: { value: Schema.String },
  PickedAlertsChannel: { value: Schema.String },
  ClickedSave: {},
  CancelledSave: {},
  SubmittedSaveForm: { reason: Schema.optional(Schema.String) },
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
      growth: Schema.String,
      alerts: Schema.NullOr(Schema.String),
      reason: Reason,
    },
    success: SettingsPageMessage,
    invalidates: () => [LogTag, SlackSettingsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* AdminClient;
      return ({ growth, alerts, reason }) =>
        api.settings.chooseSlack({ payload: { growth, alerts, reason } }).pipe(
          Effect.match({
            onSuccess: (choice) =>
              SettingsPageMessage.SucceededChooseSlack({ choice }),
            onFailure: (error) =>
              Predicate.isTagged(error, "SlackChannelRefused")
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

const tooLong = `A reason is at most ${maxReasonLength} characters.`;
const missing = "Give a reason. It is kept in the log with the choice.";

/** What is posted to each channel. */
const growthCarries =
  "Sign-ups, workspaces and their first steps, operators' actions, the daily digest, deploys.";
const alertsCarries = "Checks that found something, and errors.";

export const SettingsPageNoDeps = Html.component({
  name: "SettingsPage",
  props: Schema.Struct({ now: Schema.DateTimeUtc }),
  model: Schema.Struct({
    /** The growth channel picked; `null` while it is as chosen. */
    growth: Schema.NullOr(Schema.String),
    /** The alerts channel picked, or `same`; `null` while it is as chosen. */
    alerts: Schema.NullOr(Schema.String),
    /** Whether the question before saving is open. */
    asking: Schema.Boolean,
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
  restore: (model) => ({ ...model, asking: false, error: null }),
  queries: {
    settings: { query: GetSlackSettings, args: () => ({}) },
    history: {
      query: ListLog,
      args: () => ({ target: slackTarget, limit: historyLength }),
    },
  },
}).make({
  init: () => ({
    growth: null,
    alerts: null,
    asking: false,
    error: null,
    refused: null,
  }),
  update: {
    PickedGrowthChannel: ($, { value }) =>
      $.evolve({ growth: value, refused: null }),
    PickedAlertsChannel: ($, { value }) =>
      $.evolve({ alerts: value, refused: null }),
    ClickedSave: ($) => $.evolve({ asking: true, error: null }),
    CancelledSave: ($) => $.evolve({ asking: false, error: null }),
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
      const request = requestOf(picksOf($.model, settings.value.choice));
      if (request === null) {
        return $.evolve({ error: "Pick a growth channel first." });
      }
      return $.evolve({ error: null }).run(
        ChooseSlack.make({ ...request, reason }).pipe(
          Command.afterRefetch("10 seconds"),
        ),
      );
    },
    SucceededChooseSlack: ($) =>
      $.evolve({
        growth: null,
        alerts: null,
        asking: false,
        error: null,
        refused: null,
      }),
    FailedChooseSlack: ($, { message, refusals }) =>
      refusals.length > 0
        ? $.evolve({
            asking: false,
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
      return CardRow(h, { class: cn("flex flex-wrap items-center gap-2") })
        .attr("data-slot", "app")
        .children(
          Dot(h, { tone: "success" }),
          h.span.children(
            "Connected to ",
            value.url === null
              ? h.strong.class(cn("font-medium")).children(value.team)
              : TextLink(h, { href: value.url, class: cn("font-medium") })
                  .attr("rel", "noreferrer")
                  .attr("target", "_blank")
                  .children(value.team),
            " as ",
            h.strong.class(cn("font-medium")).children(`@${value.bot}`),
          ),
        );
    };

    const current = (choice: OperatorSlackChoice | null) =>
      choice === null
        ? CardRow(h).children(
            Banner(h, { variant: "warning", class: cn("mb-0") })
              .attr("data-slot", "no-choice")
              .children(
                Dot(h, { tone: "warning" }),
                h.p
                  .class(cn("min-w-0 flex-1"))
                  .children(
                    "Nothing is posted to Slack until channels are chosen.",
                  ),
              ),
          )
        : CardRow(h, { class: cn("p-0") })
            .attr("data-slot", "choice")
            .children(
              Facts(h, { class: cn("mb-0 rounded-none border-0") }).children(
                Fact(h, {
                  label: "Growth",
                  value: channelName(choice.growth.name),
                }),
                Fact(h, {
                  label: "Alerts",
                  value:
                    choice.alerts === null
                      ? `Same as growth (${channelName(choice.growth.name)})`
                      : channelName(choice.alerts.name),
                }),
                Fact(h, {
                  label: "Chosen",
                  value: h.span
                    .attr("title", Format.moment(choice.chosenAt))
                    .children(
                      `${Format.ago(now, choice.chosenAt)} by ${choice.chosenBy}`,
                    ),
                }),
              ),
            );

    const form = (value: OperatorSlackSettings) => {
      const { channels, choice } = value;
      if (channels._tag === "NotAsked") {
        return undefined;
      }
      if (channels._tag === "Failed") {
        return CardRow(h).children(
          trouble(channelsSaid(channels.problem), "channels"),
        );
      }
      const picks = picksOf(model, choice);
      const refusedFor = (channel: "growth" | "alerts") =>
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
            h.div.children(
              ChannelSelect(h, {
                key: "growth",
                props: {
                  label: "Growth",
                  value: picks.growth,
                  placeholder: "Pick a channel",
                  options: channelOptions(
                    channels.channels,
                    choice?.growth ?? null,
                  ),
                  invalid: refusedFor("growth"),
                },
                onEmit: {
                  Picked: ({ value: picked }) =>
                    SettingsPageMessage.PickedGrowthChannel({ value: picked }),
                },
              }),
              Hint(h, { class: cn("mt-1.5") }).children(growthCarries),
            ),
            h.div.children(
              ChannelSelect(h, {
                key: "alerts",
                props: {
                  label: "Alerts",
                  value: picks.alerts,
                  placeholder: "Same as growth",
                  options: alertsOptions(
                    channels.channels,
                    choice?.alerts ?? null,
                  ),
                  invalid: refusedFor("alerts"),
                },
                onEmit: {
                  Picked: ({ value: picked }) =>
                    SettingsPageMessage.PickedAlertsChannel({ value: picked }),
                },
              }),
              Hint(h, { class: cn("mt-1.5") }).children(alertsCarries),
            ),
          ),
          (someOutside || !channels.complete) &&
            h.div
              .class(cn("flex flex-col gap-1 text-xs text-muted-foreground"))
              .children(
                someOutside &&
                  h.p
                    .attr("data-slot", "invite")
                    .children(
                      "A channel the app is not in is listed but cannot be picked. In Slack, type ",
                      named(`/invite ${bot}`),
                      " in it first, then read the channels again.",
                    ),
                !channels.complete &&
                  h.p
                    .attr("data-slot", "incomplete")
                    .children(
                      `Slack has more channels than the ${Format.count(channels.channels.length)} read here. One not listed cannot be picked: invite the app to it, and it is listed first.`,
                    ),
              ),
          model.refused !== null &&
            Hint(h, { tone: "destructive" })
              .attr("role", "alert")
              .attr("data-slot", "refused")
              .children(model.refused.message),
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
      PageHeader(h, {
        title: "Settings",
        description:
          "The deployment's own settings, changed here with no deploy.",
      }),
      Section(h)
        .attr("data-slot", "slack")
        .children(
          SectionHeader(h, {
            title: "Slack",
            description:
              "Where notices about the service are posted: who signs up and what operators do in one channel, what goes wrong in another.",
          }),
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
                current(value.choice),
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
        open: model.asking,
        title: "Post notices to these channels?",
        description:
          "Slack is asked for the channels again first: one it does not list, or that the app is not in, is refused, and nothing changes.",
        points: [
          "The notifier posts to them within 30 seconds, starting with the notice of this change in the growth channel.",
          "Nothing already posted moves, and no tenant sees anything.",
        ],
        confirm: "Save channels",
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
