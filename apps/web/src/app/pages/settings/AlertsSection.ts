/**
 * Settings' Alerts section: who is told when one of the environment's
 * destinations starts failing and when it is resolved (docs/definition.md,
 * "Alerts"). Mail to the workspace's members, where the deployment offers
 * it, turned on and off; a webhook (a Slack incoming webhook's address, or
 * any endpoint that takes a JSON POST), set, replaced and removed (asked
 * first); and a test alert, sent the way every alert is.
 *
 * The webhook's address is a secret: a Slack incoming webhook's is its
 * credential. It is read from the form when the form is sent (a form here
 * is not controlled), straight into `Schema.Redacted`, so it is never a
 * plain string in a message, a Command's argument or the Model, all of
 * which the devtools show; the form is keyed by a count, so what was typed
 * is gone once it is saved; and the section is never written to the
 * browser's history (`restore: false`). Once set it is shown by its host
 * and last four alone, as the API answers it.
 *
 * Alerts are not in the environment's change log, so nothing about them is
 * pushed: each change invalidates `AlertsTag`, whatever the page's
 * freshness.
 */
import { AlertsChange, type AlertsView } from "@durablehooks/api/Alerts";
import { Channel } from "@durablehooks/alerts/domain/AlertSettings";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { AlertDialog } from "@effect/ui-kit";
import { Effect, Layer, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import * as Format from "#lib/format";
import {
  AlertDialogBackdrop,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogViewport,
} from "#ui/alert-dialog";
import { Banner } from "#ui/banner";
import { Button, buttonVariants } from "#ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "#ui/card";
import { Code } from "#ui/code";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";
import { Section, SectionHeader } from "#ui/page";
import { Loading } from "#ui/state";
import { Dot, Status } from "#ui/status";
import { failureOf, Problem } from "../../components/Parts.ts";
import * as Alerts from "../../domain/Alerts.ts";
import { field } from "../../domain/Form.ts";
import { byWhom } from "../../domain/SourceSetup.ts";
import { GetAlerts } from "../../queries/GetAlerts.ts";
import { AlertsTag } from "../../queries/tags.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

/** The address as typed: redacted wherever it travels. */
const TypedUrl = Schema.Redacted(Schema.String);

/**
 * What the last change came to, as the Model keeps it until it is
 * dismissed: never the address, only what happened.
 */
export const Done = Schema.Union([
  Schema.TaggedStruct("Saved", {}),
  Schema.TaggedStruct("Removed", {}),
  Schema.TaggedStruct("MailOn", {}),
  Schema.TaggedStruct("MailOff", {}),
  Schema.TaggedStruct("Tested", { channels: Schema.Array(Channel) }),
]);
export type Done = typeof Done.Type;

export const AlertsSectionMessage = UiSchema.TaggedEnum({
  SubmittedWebhookForm: { url: TypedUrl },
  ClickedReplaceWebhook: {},
  ClickedCancelReplace: {},
  ClickedRemoveWebhook: {},
  CancelledRemoveWebhook: {},
  ClickedConfirmRemoveWebhook: {},
  ClickedMail: { on: Schema.Boolean },
  ClickedTest: {},
  Succeeded: { done: Done },
  Failed: { message: Schema.String },
  ClickedDismiss: {},
});

/** Changes who is told: mail on or off, the webhook set or removed. */
export class SetAlerts extends Command.Service<SetAlerts>()(
  "alerts/SetAlerts",
  {
    args: { environmentId: EnvironmentId, change: AlertsChange, done: Done },
    success: AlertsSectionMessage,
    // Nothing about alerts is pushed: read again whatever the freshness.
    invalidates: () => [AlertsTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, change, done }) =>
        api.alerts.set({ params: { environmentId }, payload: change }).pipe(
          Effect.match({
            onSuccess: () => AlertsSectionMessage.Succeeded({ done }),
            onFailure: (error) =>
              AlertsSectionMessage.Failed({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** Sends a test alert to everyone who is told. */
export class SendTestAlert extends Command.Service<SendTestAlert>()(
  "alerts/SendTestAlert",
  { args: { environmentId: EnvironmentId }, success: AlertsSectionMessage },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId }) =>
        api.alerts.test({ params: { environmentId } }).pipe(
          Effect.match({
            onSuccess: ({ channels }) =>
              AlertsSectionMessage.Succeeded({
                done: { _tag: "Tested", channels },
              }),
            onFailure: (error) =>
              AlertsSectionMessage.Failed({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** What a change came to, in a sentence. */
export const doneText = (done: Done, view: AlertsView | undefined): string => {
  switch (done._tag) {
    case "Saved":
      return "Saved. Alerts are posted to the webhook from now on.";
    case "Removed":
      return "Removed. Nothing is posted to a webhook now.";
    case "MailOn":
      return "The members are mailed alerts from now on.";
    case "MailOff":
      return "The members are no longer mailed alerts.";
    case "Tested":
      return Alerts.testedText(done.channels, view?.webhook?.host ?? null);
  }
};

export const AlertsSectionNoDeps = Html.component({
  name: "AlertsSection",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    now: Schema.DateTimeUtc,
  }),
  model: Schema.Struct({
    /**
     * How many webhooks this section has saved. The form is keyed by it,
     * so what was typed is gone once it is saved.
     */
    saved: Schema.Int,
    /** The form is shown in place of a webhook already set. */
    replacing: Schema.Boolean,
    /** The question before a remove is open. */
    removing: Schema.Boolean,
    /** A change or a test under way: while one is, no other is run. */
    busy: Schema.Boolean,
    /** What the last change came to, until it is dismissed. */
    done: Schema.NullOr(Done),
    error: Schema.NullOr(Schema.String),
  }),
  message: AlertsSectionMessage,
  queries: {
    alerts: {
      query: GetAlerts,
      args: ({ props }) => ({ environmentId: props.environmentId }),
    },
  },
  // What is typed here is a secret: never written to the browser's history.
  restore: false,
}).make({
  init: () => ({
    saved: 0,
    replacing: false,
    removing: false,
    busy: false,
    done: null,
    error: null,
  }),
  update: {
    SubmittedWebhookForm: ($, { url }) => {
      if ($.model.busy) {
        return $.evolve({});
      }
      return Redacted.value(url).trim() === ""
        ? $.evolve({ error: "Give the address to post alerts to.", done: null })
        : $.evolve({ error: null, done: null, busy: true }).run(
            SetAlerts.make({
              environmentId: $.props.environmentId,
              change: { webhookUrl: url },
              done: { _tag: "Saved" },
            }),
          );
    },
    ClickedReplaceWebhook: ($) =>
      $.evolve({ replacing: true, done: null, error: null }),
    ClickedCancelReplace: ($) => $.evolve({ replacing: false, error: null }),
    ClickedRemoveWebhook: ($) =>
      $.model.busy ? $.evolve({}) : $.evolve({ removing: true, done: null }),
    CancelledRemoveWebhook: ($) => $.evolve({ removing: false }),
    ClickedConfirmRemoveWebhook: ($) =>
      $.model.busy
        ? $.evolve({ removing: false })
        : $.evolve({ removing: false, error: null, busy: true }).run(
            SetAlerts.make({
              environmentId: $.props.environmentId,
              change: { webhookUrl: null },
              done: { _tag: "Removed" },
            }),
          ),
    ClickedMail: ($, { on }) =>
      $.model.busy
        ? $.evolve({})
        : $.evolve({ error: null, done: null, busy: true }).run(
            SetAlerts.make({
              environmentId: $.props.environmentId,
              change: { mail: on },
              done: { _tag: on ? "MailOn" : "MailOff" },
            }),
          ),
    ClickedTest: ($) =>
      $.model.busy
        ? $.evolve({})
        : $.evolve({ error: null, done: null, busy: true }).run(
            SendTestAlert.make({ environmentId: $.props.environmentId }),
          ),
    Succeeded: ($, { done }) =>
      $.evolve({
        done,
        error: null,
        busy: false,
        replacing: false,
        saved: done._tag === "Saved" ? $.model.saved + 1 : $.model.saved,
      }),
    Failed: ($, { message }) => $.evolve({ error: message, busy: false }),
    ClickedDismiss: ($) => $.evolve({ done: null }),
  },
  view: (h, model) => {
    const { now } = h.props;
    const view = AsyncResult.isSuccess(h.queries.alerts)
      ? h.queries.alerts.value
      : undefined;

    const mail = (alerts: AlertsView) => {
      const notOffered = Alerts.mailNotOffered(alerts.mailOffered);
      return Card(h)
        .attr("data-slot", "alerts-mail")
        .children(
          CardHeader(h).children(CardTitle(h).children("By mail")),
          CardContent(h).children(
            notOffered !== null
              ? Hint(h).children(notOffered)
              : h.div
                  .class(
                    cn("flex flex-wrap items-center justify-between gap-3"),
                  )
                  .children(
                    Status(h).children(
                      Dot(h, { tone: alerts.mail ? "success" : "none" }),
                      alerts.mail
                        ? "The workspace's members are mailed"
                        : "Off: no one is mailed",
                    ),
                    Button(h, {
                      variant: "outline",
                      size: "sm",
                      loading: model.busy && h.isRunning(SetAlerts),
                      props: { disabled: model.busy },
                      onPress: AlertsSectionMessage.ClickedMail({
                        on: !alerts.mail,
                      }),
                    }).children(alerts.mail ? "Turn off" : "Turn on"),
                  ),
          ),
        );
    };

    const form = (replacing: boolean) =>
      h.form
        // A new form once one is saved, so what was typed for it is gone.
        // Keyed by a count, never by the address: a key is part of the
        // instance's path, which the devtools show.
        .key(`webhook-form:${model.saved}`)
        .attrs({ "data-slot": "webhook-form", autocomplete: "off" })
        .class(cn("flex flex-col gap-3"))
        .on("submit", ({ entries }) =>
          AlertsSectionMessage.SubmittedWebhookForm({
            url: Redacted.make(field(entries, "url")),
          }),
        )
        .children(
          Label(h).children(
            replacing ? "New webhook URL" : "Webhook URL",
            h.input.class(inputVariants({ class: cn("font-mono") })).attrs({
              name: "url",
              type: "password",
              placeholder: "https://hooks.slack.com/services/…",
              autocomplete: "off",
              spellcheck: "false",
              "data-1p-ignore": "",
              required: "",
            }),
            h.span
              .class(cn("text-xs font-normal text-muted-foreground"))
              .children(
                "A Slack incoming webhook works as it is; so does any endpoint that takes a JSON POST. It is kept encrypted and shown only by its host and last four.",
              ),
          ),
          h.div.class(cn("flex flex-wrap items-center gap-2")).children(
            Button(h, {
              loading: model.busy && h.isRunning(SetAlerts),
              props: { type: "submit", disabled: model.busy },
            }).children("Save webhook"),
            replacing &&
              Button(h, {
                variant: "ghost",
                onPress: AlertsSectionMessage.ClickedCancelReplace(),
              }).children("Cancel"),
          ),
        );

    const webhook = (alerts: AlertsView) =>
      Card(h)
        .attr("data-slot", "alerts-webhook")
        .children(
          CardHeader(h).children(CardTitle(h).children("Webhook")),
          CardContent(h).children(
            alerts.webhook === null
              ? form(false)
              : h.div.children(
                  h.div
                    .class(
                      cn("flex flex-wrap items-center justify-between gap-3"),
                    )
                    .children(
                      h.div.children(
                        Status(h).children(
                          Dot(h, { tone: "success" }),
                          h.span.children(
                            "Posting to ",
                            Code(h, { class: cn("font-medium") }).children(
                              alerts.webhook.host,
                            ),
                            ", ending ",
                            Code(h, { class: cn("font-medium") }).children(
                              alerts.webhook.lastFour,
                            ),
                          ),
                        ),
                        h.p
                          .class(cn("mt-0.5 text-xs text-muted-foreground"))
                          .attr("title", Format.moment(alerts.webhook.setAt))
                          .children(
                            `Set ${Format.ago(now, alerts.webhook.setAt)}${byWhom(alerts.webhook.setBy)}`,
                          ),
                      ),
                      !model.replacing &&
                        h.div
                          .class(cn("flex flex-wrap items-center gap-2"))
                          .children(
                            Button(h, {
                              variant: "outline",
                              size: "sm",
                              props: { disabled: model.busy },
                              onPress:
                                AlertsSectionMessage.ClickedReplaceWebhook(),
                            }).children("Replace"),
                            Button(h, {
                              variant: "destructive-outline",
                              size: "sm",
                              props: { disabled: model.busy },
                              onPress:
                                AlertsSectionMessage.ClickedRemoveWebhook(),
                            }).children("Remove"),
                          ),
                    ),
                  model.replacing &&
                    h.div.class(cn("mt-4")).key("replace").children(form(true)),
                ),
          ),
        );

    const body = (alerts: AlertsView) =>
      h.div.class(cn("flex flex-col gap-4")).children(
        mail(alerts),
        webhook(alerts),
        h.div.class(cn("flex flex-wrap items-center gap-3")).children(
          Button(h, {
            variant: "outline",
            loading: model.busy && h.isRunning(SendTestAlert),
            props: { disabled: model.busy },
            onPress: AlertsSectionMessage.ClickedTest(),
          }).children("Send a test alert"),
          h.span
            .class(cn("text-xs text-muted-foreground"))
            .children(
              "Sent the way every alert is, to everyone who is told, marked as a test.",
            ),
        ),
      );

    return Section(h)
      .attr("data-slot", "alerts-section")
      .children(
        SectionHeader(h, { title: "Alerts", description: Alerts.whatIsSent }),
        model.done !== null &&
          Banner(h, {
            variant: "success",
            class: cn("mb-3 flex-nowrap items-start"),
          })
            .attr("role", "status")
            .children(
              h.span
                .class(cn("min-w-0 flex-1"))
                .children(doneText(model.done, view)),
              Button(h, {
                variant: "ghost",
                size: "sm",
                class: cn("-my-1"),
                onPress: AlertsSectionMessage.ClickedDismiss(),
              }).children("Done"),
            ),
        model.error !== null &&
          Hint(h, { tone: "destructive", class: cn("mb-3") })
            .attr("role", "alert")
            .children(model.error),
        AsyncResult.match(h.queries.alerts, {
          onInitial: () => Loading(h),
          onFailure: (failed) => Problem(h, failureOf(failed)),
          onSuccess: ({ value }) => body(value),
        }),
        AlertDialog(h, {
          props: { open: model.removing },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => AlertsSectionMessage.CancelledRemoveWebhook(),
            Settled: () => undefined,
          },
          view: (alertDialog) =>
            h.div.children(
              alertDialog.portal(h.dialog)?.children(
                AlertDialogBackdrop(h, alertDialog, {
                  class: cn("data-[ending-style]:transition-none"),
                }),
                AlertDialogViewport(h, alertDialog).children(
                  AlertDialogPopup(h, alertDialog, {
                    size: "sm",
                    class: cn("data-[ending-style]:transition-none"),
                  }).children(
                    AlertDialogHeader(h).children(
                      AlertDialogTitle(h, alertDialog).children(
                        "Remove the webhook?",
                      ),
                      AlertDialogDescription(h, alertDialog).children(
                        "Nothing is posted to it from now on. It cannot be read back, so to use it again it must be given again.",
                      ),
                    ),
                    AlertDialogFooter(h).children(
                      // Focus starts on the answer that changes nothing.
                      alertDialog
                        .initialFocus(
                          alertDialog.close(
                            h.button.class(
                              buttonVariants({ variant: "outline" }),
                            ),
                          ),
                        )
                        .children("Keep it"),
                      Button(h, {
                        variant: "destructive",
                        onPress:
                          AlertsSectionMessage.ClickedConfirmRemoveWebhook(),
                      }).children("Remove webhook"),
                    ),
                  ),
                ),
              ),
            ),
        }),
      );
  },
});

export const AlertsSection = AlertsSectionNoDeps.pipe(
  Component.provide([GetAlerts.layer, SetAlerts.layer, SendTestAlert.layer]),
);
