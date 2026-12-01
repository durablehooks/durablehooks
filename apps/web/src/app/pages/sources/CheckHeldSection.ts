/**
 * **Check N again**, on a source's screen: every webhook from it that is
 * held now, checked again with the secrets in force now
 * (docs/signatures.md, "Checking again"), and what came of it, in one
 * line: how many were delivered, how many stay held, and why most of
 * those are.
 *
 * The bulk endpoint takes a hundred a call and answers where to go on
 * from. This asks one batch at a time, each once the last has answered,
 * until the API says none is left or a batch moves nowhere
 * (`CheckAgain.nextFrom`), adding each to a tally kept in the Model,
 * since it is what the person's press did. Each batch changes verdicts and
 * makes deliveries, so it invalidates both, and every request's own page,
 * unless the page is Live: then each change is pushed, and read there.
 */
import { RequestCheck } from "@durablehooks/api/CheckAgain";
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
import { cn } from "#lib/cn";
import { Banner } from "#ui/banner";
import { Button } from "#ui/button";
import { Hint } from "#ui/label";
import { InfoTip } from "#ui/tooltip";
import { Copyable } from "../../components/Copyable.ts";
import * as CheckAgain from "../../domain/CheckAgain.ts";
import {
  DeliveriesTag,
  RequestTag,
  unlessPushed,
  VerificationTag,
} from "../../queries/tags.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

export const CheckHeldSectionMessage = UiSchema.TaggedEnum({
  ClickedCheckHeld: {},
  SucceededCheckHeldBatch: {
    checked: Schema.Array(RequestCheck),
    next: Schema.NullOr(RequestId),
  },
  FailedCheckHeldBatch: { message: Schema.String },
});

/** One batch of a source's held requests, checked again. */
export class CheckHeldBatch extends Command.Service<CheckHeldBatch>()(
  "requests/CheckHeldBatch",
  {
    args: {
      environmentId: EnvironmentId,
      source: Schema.String,
      before: Schema.optional(RequestId),
      /** The page is Live: what this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: CheckHeldSectionMessage,
    invalidates: ({ pushed }) =>
      unlessPushed(pushed, [VerificationTag, DeliveriesTag, RequestTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, source, before }) =>
        api.requests
          .verifyHeld({
            params: { environmentId },
            payload: { source, ...(before === undefined ? {} : { before }) },
          })
          .pipe(
            Effect.match({
              onSuccess: (batch) =>
                CheckHeldSectionMessage.SucceededCheckHeldBatch({
                  checked: batch.checked,
                  next: batch.next,
                }),
              onFailure: (error) =>
                CheckHeldSectionMessage.FailedCheckHeldBatch({
                  message: Failure.from(error).message,
                }),
            }),
          );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export const CheckHeldSectionNoDeps = Html.component({
  name: "CheckHeldSection",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    source: Schema.String,
    /** How many are held now, as the overview says it: "37", or "100+". */
    held: Schema.String,
    /** The page is Live: what a check changes is pushed to it. */
    pushed: Schema.Boolean,
    /** The command that does the same from the terminal, beside the button. */
    command: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    /** Batches are being asked for, one after another. */
    running: Schema.Boolean,
    /** Where the batch under way began. */
    before: Schema.optional(RequestId),
    /** What every batch so far did; `null` before the first press. */
    tally: Schema.NullOr(CheckAgain.Tally),
    error: Schema.NullOr(Schema.String),
  }),
  message: CheckHeldSectionMessage,
  restore: false,
}).make({
  init: () => ({ running: false, tally: null, error: null }),
  update: {
    ClickedCheckHeld: ($) =>
      $.model.running
        ? $.model
        : $.set({
            running: true,
            tally: CheckAgain.empty,
            error: null,
          }).run(
            CheckHeldBatch.make({
              environmentId: $.props.environmentId,
              source: $.props.source,
              pushed: $.props.pushed,
            }),
          ),
    SucceededCheckHeldBatch: ($, { checked, next }) => {
      const tally = CheckAgain.add($.model.tally ?? CheckAgain.empty, checked);
      const from = CheckAgain.nextFrom($.model.before, { checked, next });
      return from === null
        ? $.set({ running: false, tally, error: null })
        : $.set({ running: true, before: from, tally, error: null }).run(
            CheckHeldBatch.make({
              environmentId: $.props.environmentId,
              source: $.props.source,
              before: from,
              pushed: $.props.pushed,
            }),
          );
    },
    FailedCheckHeldBatch: ($, { message }) =>
      $.set({ running: false, tally: $.model.tally, error: message }),
  },
  view: (h, model) => {
    const { source, held, command } = h.props;
    const said =
      model.tally === null || model.running
        ? null
        : CheckAgain.summary(model.tally, source);
    // Drawn whether or not anything is held, so what the last press did
    // stays on screen once the count it read falls to none; with nothing
    // held and nothing done it is empty, and takes no room.
    const offered = model.running || held !== "0";
    const empty = !offered && said === null && model.error === null;
    return h.div
      .attr("data-slot", "check-held")
      .class(cn(!empty && "border-b px-4 py-3.5"))
      .children(
        offered &&
          h.div.class(cn("flex flex-wrap items-center gap-2")).children(
            Button(h, {
              loading: model.running,
              onPress: CheckHeldSectionMessage.ClickedCheckHeld(),
            }).children(
              model.running
                ? `Checking… ${model.tally?.checked ?? 0} so far`
                : `Check ${held} again`,
            ),
            InfoTip(h, {
              key: "how",
              props: {
                text: "Checked with the secret in force now, against when each arrived; those that pass are delivered",
                label: "How they are checked",
              },
            }),
          ),
        held !== "0" &&
          command !== undefined &&
          Copyable(h, {
            key: "command",
            text: command,
            label: "Copy the command that checks them again",
            class: cn("mt-3"),
          }),
        said !== null &&
          Banner(h, {
            variant: said.tone === "default" ? "default" : said.tone,
            class: cn("mt-3 mb-0 items-start"),
          })
            .attrs({ role: "status", "data-slot": "checked-held" })
            .children(
              h.div
                .class(cn("min-w-0 flex-1"))
                .children(
                  h.strong.class(cn("font-medium")).children(said.title),
                  said.text !== null &&
                    h.p
                      .class(cn("mt-0.5 text-muted-foreground"))
                      .children(said.text),
                ),
            ),
        model.error !== null &&
          Hint(h, { tone: "destructive", class: cn("mt-2") })
            .attr("role", "alert")
            .children(model.error),
      );
  },
});

export const CheckHeldSection = CheckHeldSectionNoDeps.pipe(
  Component.provide(CheckHeldBatch.layer),
);
