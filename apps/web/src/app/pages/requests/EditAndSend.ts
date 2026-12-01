/**
 * **Edit and send**, on a request (its page and the panel beside a list):
 * a dialog with the request's body and the headers its receiver reads,
 * prefilled from what was stored, sent as a new test event to the
 * request's source through the test-event endpoint
 * (`POST .../sources/:source/test`, `packages/api/src/TestEvents.ts`).
 *
 * It is not a replay: a replay is another attempt of the same deliveries,
 * with the body as it came; this is a new request, which the service signs
 * with the source's own secret as its scheme signs, receives as any
 * webhook, marked as a test (every delivery of it carries
 * `x-durablehooks-test: true`), and sends where routing sends the source
 * now. So the dialog leaves out the headers a scheme makes, ours and those
 * of one hop (`domain/EditAndSend.ts`), and names them behind an ⓘ. A held
 * request is offered it too: a test event is checked as any webhook is.
 * A source routing no longer sends anywhere is said: the test event is
 * stored, and delivered nowhere, as a webhook to it would be.
 *
 * The body and headers are read from the form when it is sent, as every
 * form here is, and go from the message into the Command: never into the
 * Model, which holds only whether the dialog is open and why the last send
 * failed. A body that is not text, or more than the dialog edits, is not
 * offered: the dialog says why and offers Replay. Once sent, the new
 * request is opened (`Sent`): on its page, or in the panel beside a list.
 */
import { RequestDetail } from "@durablehooks/api/Verdicts";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { AlertDialog } from "@effect/ui-kit";
import { Effect, Layer, Result, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import {
  AlertDialogBackdrop,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
  AlertDialogViewport,
} from "#ui/alert-dialog";
import { Button } from "#ui/button";
import { Code } from "#ui/code";
import * as Icons from "#ui/icons";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";
import { Dot } from "#ui/status";
import { InfoTip } from "#ui/tooltip";
import { field } from "../../domain/Form.ts";
import * as Edit from "../../domain/EditAndSend.ts";
import * as Verdict from "../../domain/Verdict.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import {
  DeliveriesTag,
  unlessPushed,
  VerificationTag,
} from "../../queries/tags.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

export const EditAndSendMessage = UiSchema.TaggedEnum({
  ClickedEdit: {},
  ClosedEdit: {},
  /** The form was sent: its body and its headers, as typed. */
  SubmittedEdit: { body: Schema.String, headers: Schema.String },
  SucceededSendEdited: { requestId: RequestId },
  FailedSendEdited: { message: Schema.String },
  /** The body cannot be edited here: replay the request instead. */
  ClickedReplayInstead: {},
});

export const EditAndSendEvents = UiSchema.TaggedEnum({
  /** The test event was received as this request: open it. */
  Sent: { requestId: RequestId },
  /** Replay was chosen in its place. */
  ReplayInstead: {},
});

const decodeSource = Schema.decodeUnknownEffect(SourceName);

/**
 * Sends what was typed as a test event from the source: the service signs
 * it as the source's scheme signs, with its own secret, and receives it,
 * marked as a test. The request it makes is pushed to the lists while the
 * page is Live, and otherwise read again by what this invalidates.
 */
export class SendEdited extends Command.Service<SendEdited>()(
  "requests/SendEdited",
  {
    args: {
      environmentId: EnvironmentId,
      source: Schema.String,
      body: Schema.String,
      headers: Schema.Record(Schema.String, Schema.String),
      /** The page is Live: what this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: EditAndSendMessage,
    invalidates: ({ pushed }) =>
      unlessPushed(pushed, [DeliveriesTag, VerificationTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, source, body, headers }) =>
        decodeSource(source).pipe(
          Effect.flatMap((name) =>
            api.sources.test({
              params: { environmentId, source: name },
              payload: { body, headers },
            }),
          ),
          Effect.match({
            onSuccess: (received) =>
              EditAndSendMessage.SucceededSendEdited({
                requestId: received.id,
              }),
            onFailure: (error) =>
              EditAndSendMessage.FailedSendEdited({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** The routing in force, once it has been read. */
const routingOf = (
  result: AsyncResult.AsyncResult<AppliedRouting, unknown>,
): AppliedRouting | undefined =>
  AsyncResult.isSuccess(result) ? result.value : undefined;

export const EditAndSendNoDeps = Html.component({
  name: "EditAndSend",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    /** The request, with a source: a test event is sent from one. */
    request: RequestDetail,
    source: Schema.String,
    /** The page is Live: what a test event changes is pushed to it. */
    pushed: Schema.Boolean,
    /** Whether Replay may be offered in its place: not for a held request. */
    replayable: Schema.Boolean,
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    /** Why the last send could not be made, until another is. */
    error: Schema.NullOr(Schema.String),
  }),
  message: EditAndSendMessage,
  events: EditAndSendEvents,
  queries: {
    // How the source verifies now, which says what the service signs.
    routing: {
      query: GetRouting,
      args: ({ props }) => ({ environmentId: props.environmentId }),
    },
  },
  // A dialog left open is not worth reopening on Back.
  restore: false,
}).make({
  init: () => ({ open: false, error: null }),
  update: {
    ClickedEdit: ($) => $.evolve({ open: true, error: null }),
    ClosedEdit: ($) =>
      // A send under way finishes, and opens what it made.
      $.evolve({ open: false, error: null }),
    SubmittedEdit: ($, { body, headers }) => {
      const read = Result.all({
        body: Edit.readBody(body),
        headers: Edit.readHeaders(headers),
      });
      if (Result.isFailure(read)) {
        return $.evolve({ error: read.failure });
      }
      const { environmentId, source, pushed } = $.props;
      return $.evolve({ error: null }).run(
        SendEdited.make({
          environmentId,
          source,
          body: read.success.body,
          headers: read.success.headers,
          pushed,
        }),
      );
    },
    SucceededSendEdited: ($, { requestId }) =>
      $.evolve({ open: false, error: null }).emit(
        EditAndSendEvents.Sent({ requestId }),
      ),
    FailedSendEdited: ($, { message }) => $.evolve({ error: message }),
    ClickedReplayInstead: ($) =>
      $.evolve({ open: false }).emit(EditAndSendEvents.ReplayInstead()),
  },
  view: (h, model) => {
    const { request, source, replayable } = h.props;
    const routing = routingOf(h.queries.routing);
    const sending = h.isRunning(SendEdited);
    const body = Edit.editable(request.body);
    const made = Edit.madeHeaders({
      routing,
      source,
      checkedAs: request.verification?.scheme,
    });
    const prefill = Edit.prefill(request.headers, made);
    const verifies =
      routing === undefined
        ? undefined
        : Verdict.verifyOf(routing.definition.verifyOf(source as SourceName));
    const nowhere = Edit.routedNowhere(routing, source);
    const sentAs = Edit.sentAs({ ...request, source });

    // How it is signed, in a line; which headers that leaves out of the
    // form is the ⓘ's.
    const signing =
      verifies === undefined
        ? routing === undefined
          ? null
          : ["Sent unsigned: ", Code(h).children(source), " does not verify"]
        : [
            "Signed with ",
            Code(h).children(source),
            `'s secret, as ${Verdict.shownOf(verifies).title} signs`,
            prefill.made.length > 0 &&
              InfoTip(h, {
                key: "made",
                props: {
                  text: `Left out of the form, as signing makes ${prefill.made.length === 1 ? "it" : "them"}: ${prefill.made.join(", ")}`,
                  label: "Headers signing makes",
                },
              }),
          ];

    const form = (text: string) =>
      h.form
        .attr("data-slot", "edit-and-send-form")
        .attr("aria-label", "Edit and send")
        .class(cn("flex min-h-0 flex-col gap-4"))
        .on("submit", ({ entries }) =>
          EditAndSendMessage.SubmittedEdit({
            body: field(entries, "body"),
            headers: field(entries, "headers"),
          }),
        )
        .children(
          Label(h).children(
            "Body",
            h.textarea
              .class(
                inputVariants({
                  class: cn("h-auto min-h-40 py-2 font-mono text-xs"),
                }),
              )
              .attrs({
                name: "body",
                rows: "12",
                spellcheck: "false",
                autocomplete: "off",
              })
              .prop("defaultValue", text),
          ),
          Label(h).children(
            "Headers",
            h.textarea
              .class(
                inputVariants({
                  class: cn("h-auto min-h-20 py-2 font-mono text-xs"),
                }),
              )
              .attrs({
                name: "headers",
                rows: "5",
                spellcheck: "false",
                autocomplete: "off",
                "aria-describedby": "edit-and-send-headers",
              })
              .prop("defaultValue", prefill.text),
          ),
          Hint(h, { class: cn("-mt-2.5 flex items-center gap-1") })
            .attr("id", "edit-and-send-headers")
            .children(
              "One name: value a line.",
              prefill.dropped.length > 0 &&
                InfoTip(h, {
                  key: "dropped",
                  props: {
                    text: `Left out, as a delivery never sends them on: ${prefill.dropped.join(", ")}`,
                    label: "Headers left out",
                  },
                }),
            ),
          model.error !== null &&
            Hint(h, { tone: "destructive" })
              .attr("role", "alert")
              .children(model.error),
          AlertDialogFooter(h).children(
            Button(h, {
              variant: "outline",
              onPress: EditAndSendMessage.ClosedEdit(),
            }).children("Cancel"),
            Button(h, {
              loading: sending,
              props: { type: "submit" },
            }).children(sending ? "Sending…" : "Send test event"),
          ),
        );

    const cannot = (
      reason: Exclude<Edit.Editable, { readonly _tag: "Text" }>,
    ) => [
      h.p.attr("data-slot", "not-editable").children(
        Edit.notEditable(reason),
        // Replay, below, is the way on; a held request's is Check again.
        !replayable && " Check it again instead.",
      ),
      AlertDialogFooter(h).children(
        Button(h, {
          variant: "outline",
          onPress: EditAndSendMessage.ClosedEdit(),
        }).children("Close"),
        replayable &&
          Button(h, { onPress: EditAndSendMessage.ClickedReplayInstead() })
            .attr("aria-label", "Replay this request instead")
            .children(Icons.Replay(h), "Replay"),
      ),
    ];

    return h.span.attr("data-slot", "edit-and-send").children(
      Button(h, {
        variant: "outline",
        onPress: EditAndSendMessage.ClickedEdit(),
      })
        .attr("aria-label", "Edit and send this request as a test event")
        .children(Icons.Send(h, 14), "Edit and send"),
      AlertDialog(h, {
        props: { open: model.open },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => EditAndSendMessage.ClosedEdit(),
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
                  class: cn(
                    "max-w-2xl overflow-y-auto data-[ending-style]:transition-none",
                  ),
                })
                  .attr("data-slot", "edit-and-send-dialog")
                  .children(
                    AlertDialogHeader(h).children(
                      AlertDialogTitle(h, alertDialog).children(
                        "Edit and send",
                      ),
                      AlertDialogDescription(h, alertDialog).children(
                        "A new test event from ",
                        Code(h).children(source),
                        ", not a replay. ",
                        InfoTip(h, {
                          key: "test",
                          props: {
                            text: "A new request, sent where routing sends its source now. Its deliveries carry x-durablehooks-test: true",
                            label: "About test events",
                          },
                        }),
                      ),
                    ),
                    h.div.class(cn("flex flex-col gap-1 text-xs")).children(
                      signing !== null &&
                        h.p
                          .key("signing")
                          .attr("data-slot", "signing")
                          .class(cn("flex flex-wrap items-center gap-x-0"))
                          .children(signing),
                      nowhere === true &&
                        h.p
                          .key("nowhere")
                          .attr("data-slot", "routed-nowhere")
                          .class(cn("flex items-start gap-2"))
                          .children(
                            Dot(h, { tone: "warning", class: cn("mt-1") }),
                            h.span.children(
                              "No connection for ",
                              Code(h).children(source),
                              ": it will not be delivered.",
                            ),
                          ),
                      sentAs !== null &&
                        h.p
                          .key("sent-as")
                          .class(cn("text-muted-foreground"))
                          .children(sentAs),
                    ),
                    body._tag === "Text" ? form(body.text) : cannot(body),
                  ),
              ),
            ),
          ),
      }),
    );
  },
});

export const EditAndSend = EditAndSendNoDeps.pipe(
  Component.provide([GetRouting.layer, SendEdited.layer]),
);
