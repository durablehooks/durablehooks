/**
 * A source's secret, on its screen: its state (which, when, by whom, and
 * each previous one still accepted), the form that sets it, or rolls it
 * once one is set, and **Remove**, behind a question.
 *
 * The secret is a provider's, and is never shown again: only its last four
 * characters. It is read from the form when the form is sent (a form here
 * is not controlled), straight into `Schema.Redacted`, so it is never a
 * plain string in a message, a Command's argument or the Model, all of
 * which the devtools show. The form is keyed by how many secrets this
 * section has set, so what was typed is gone once it is set, and the
 * section is never written to the browser's history (`restore: false`).
 *
 * The API's refusals are said plainly: a secret the source's scheme cannot
 * use (`InvalidSecret`), or one secret too many accepted at once
 * (`TooManySecrets`), with what to do instead (`services/Failure.ts`).
 */
import { SourceSecret, SourceVerify } from "@durablehooks/api/Sources";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { AlertDialog } from "@effect/ui-kit";
import { Effect, Layer, Redacted, Schema } from "effect";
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
import { Dot, Status } from "#ui/status";
import { Copyable } from "../../components/Copyable.ts";
import { field } from "../../domain/Form.ts";
import { defaultKeep, keepChoices, keepOf } from "../../domain/Rolling.ts";
import * as SignatureCommands from "../../domain/SignatureCommands.ts";
import * as SourceSetup from "../../domain/SourceSetup.ts";
import { unlessPushed, VerificationTag } from "../../queries/tags.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

/** The secret as typed: redacted wherever it travels. */
const TypedSecret = Schema.Redacted(Schema.String);

export const SecretSectionMessage = UiSchema.TaggedEnum({
  SubmittedSecretForm: { secret: TypedSecret, keepSeconds: Schema.Int },
  SucceededSetSecret: { summary: SecretSummary },
  FailedSetSecret: { message: Schema.String },
  ClickedRemoveSecret: {},
  CancelledRemoveSecret: {},
  ClickedConfirmRemoveSecret: {},
  CompletedRemoveSecret: { message: Schema.NullOr(Schema.String) },
  ClickedDismissSet: {},
});

const decodeSource = Schema.decodeUnknownEffect(SourceName);

/** Sets a source's secret; with a time to keep the old one, rolls it. */
export class SetSourceSecret extends Command.Service<SetSourceSecret>()(
  "secrets/SetSourceSecret",
  {
    args: {
      environmentId: EnvironmentId,
      source: Schema.String,
      secret: TypedSecret,
      keepPreviousSeconds: Schema.Int,
      /** The page is Live: what this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: SecretSectionMessage,
    invalidates: ({ pushed }) => unlessPushed(pushed, [VerificationTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, source, secret, keepPreviousSeconds }) =>
        Effect.flatMap(decodeSource(source), (name) =>
          api.secrets.setSource({
            params: { environmentId, source: name },
            payload: {
              secret,
              ...(keepPreviousSeconds > 0 ? { keepPreviousSeconds } : {}),
            },
          }),
        ).pipe(
          Effect.match({
            onSuccess: (summary) =>
              SecretSectionMessage.SucceededSetSecret({ summary }),
            onFailure: (error) =>
              SecretSectionMessage.FailedSetSecret({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** Removes a source's secret, and any previous one. */
export class RemoveSourceSecret extends Command.Service<RemoveSourceSecret>()(
  "secrets/RemoveSourceSecret",
  {
    args: {
      environmentId: EnvironmentId,
      source: Schema.String,
      /** The page is Live: what this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: SecretSectionMessage,
    invalidates: ({ pushed }) => unlessPushed(pushed, [VerificationTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, source }) =>
        Effect.flatMap(decodeSource(source), (name) =>
          api.secrets.removeSource({ params: { environmentId, source: name } }),
        ).pipe(
          Effect.match({
            onSuccess: () =>
              SecretSectionMessage.CompletedRemoveSecret({ message: null }),
            onFailure: (error) =>
              SecretSectionMessage.CompletedRemoveSecret({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/**
 * What the last set or remove came to, as the Model keeps it until it is
 * dismissed: of a set, only what the API's answer said that its sentence
 * needs (the name, last fours and times, never a secret), and whether the
 * source verified then. The view words it (`doneText`), so the Model holds
 * what happened and not a sentence about it.
 */
export const Done = Schema.Union([
  Schema.TaggedStruct("Set", {
    name: Schema.String,
    lastFour: Schema.String,
    previous: Schema.Array(
      Schema.Struct({
        lastFour: Schema.String,
        acceptedUntil: Schema.DateTimeUtc,
      }),
    ),
    verifies: Schema.Boolean,
  }),
  Schema.TaggedStruct("Removed", {}),
]);
export type Done = typeof Done.Type;

/** A set, as the Model keeps it, from the API's answer. */
export const setOf = (summary: SecretSummary, verifies: boolean): Done => ({
  _tag: "Set",
  name: summary.name,
  lastFour: summary.lastFour,
  previous: summary.previous.map(({ lastFour, acceptedUntil }) => ({
    lastFour,
    acceptedUntil,
  })),
  verifies,
});

/**
 * What a secret set or rolled now does, as `dh secrets set` says it, or
 * that it was removed.
 */
export const doneText = (done: Done, source: string): string => {
  if (done._tag === "Removed") {
    return `Removed ${source}'s secret.`;
  }
  const kept = done.previous.map(
    (previous) =>
      `the one ending ${previous.lastFour} is accepted until ${Format.moment(previous.acceptedUntil)}`,
  );
  const first = done.verifies
    ? `Set. ${done.name} now verifies with the secret ending ${done.lastFour}`
    : `${done.name} now has the secret ending ${done.lastFour}`;
  return `${[first, ...kept].join("; ")}.`;
};

/** What a typed secret is refused for before the API is asked, if anything. */
export const typedProblem = (secret: string): string | null =>
  secret === ""
    ? "Paste the secret first."
    : secret.trim() !== secret
      ? "The secret starts or ends with a space. Paste it without, exactly as the provider shows it."
      : null;

export const SecretSectionNoDeps = Html.component({
  name: "SecretSection",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    source: Schema.String,
    /** How routing verifies the source; `null` when it does not. */
    verify: Schema.NullOr(SourceVerify),
    secret: Schema.NullOr(SourceSecret),
    now: Schema.DateTimeUtc,
    /** Whether the stack runs with sign-in off: its commands say `--local`. */
    local: Schema.Boolean,
    /** The page is Live: what a set or a remove changes is pushed to it. */
    pushed: Schema.Boolean,
  }),
  model: Schema.Struct({
    /**
     * How many secrets this section has set. The form is keyed by it, so
     * what was typed is gone once a secret is set.
     */
    secretsSet: Schema.Int,
    /** What the last set or remove came to, until it is dismissed. */
    done: Schema.NullOr(Done),
    error: Schema.NullOr(Schema.String),
    /** The question before a remove is open. */
    removing: Schema.Boolean,
    /**
     * A set or a remove under way: while one is, the other is not run, so
     * a remove never lands after a set it was not meant for.
     */
    busy: Schema.NullOr(Schema.Literals(["setting", "removing"])),
  }),
  message: SecretSectionMessage,
  // A secret must never be written to the browser's history.
  restore: false,
}).make({
  init: () => ({
    secretsSet: 0,
    done: null,
    error: null,
    removing: false,
    busy: null,
  }),
  update: {
    SubmittedSecretForm: ($, { secret, keepSeconds }) => {
      if ($.model.busy !== null) {
        return $.evolve({});
      }
      const problem = typedProblem(Redacted.value(secret));
      return problem !== null
        ? $.evolve({ error: problem, done: null })
        : $.evolve({ error: null, done: null, busy: "setting" }).run(
            SetSourceSecret.make({
              environmentId: $.props.environmentId,
              source: $.props.source,
              secret,
              keepPreviousSeconds: keepSeconds,
              pushed: $.props.pushed,
            }),
          );
    },
    SucceededSetSecret: ($, { summary }) =>
      $.evolve({
        secretsSet: $.model.secretsSet + 1,
        done: setOf(summary, $.props.verify !== null),
        error: null,
        busy: null,
      }),
    FailedSetSecret: ($, { message }) =>
      $.evolve({ error: message, busy: null }),
    ClickedRemoveSecret: ($) =>
      $.model.busy !== null
        ? $.evolve({})
        : $.evolve({ removing: true, done: null }),
    CancelledRemoveSecret: ($) => $.evolve({ removing: false }),
    // The question may have been opened before a set began.
    ClickedConfirmRemoveSecret: ($) =>
      $.model.busy !== null
        ? $.evolve({ removing: false })
        : $.evolve({ removing: false, error: null, busy: "removing" }).run(
            RemoveSourceSecret.make({
              environmentId: $.props.environmentId,
              source: $.props.source,
              pushed: $.props.pushed,
            }),
          ),
    CompletedRemoveSecret: ($, { message }) =>
      $.evolve({
        error: message,
        done: message === null ? { _tag: "Removed" as const } : null,
        busy: null,
      }),
    ClickedDismissSet: ($) => $.evolve({ done: null }),
  },
  view: (h, model) => {
    const { source, now, local, environmentId, verify, secret } = h.props;
    const preset = verify?.preset ?? null;
    const label = SourceSetup.secretLabel(verify);
    const setting = h.isRunning(SetSourceSecret);
    const removingNow = model.busy === "removing";
    const rolling = secret !== null;
    const target = { signIn: !local, environmentId };

    const state =
      secret === null
        ? Status(h, {
            class: cn(
              verify === null ? "text-muted-foreground" : "text-foreground",
            ),
          }).children(
            Dot(h, { tone: verify === null ? "none" : "destructive" }),
            verify === null
              ? "No secret"
              : "No secret: every webhook from it fails verification",
          )
        : h.div.children(
            Status(h).children(
              Dot(h, { tone: "success" }),
              h.span.children(
                "Ending ",
                Code(h, { class: cn("font-medium") }).children(secret.lastFour),
              ),
            ),
            h.p
              .class(cn("mt-0.5 text-xs text-muted-foreground"))
              .attr("title", Format.moment(secret.setAt))
              .children(
                `Set ${Format.ago(now, secret.setAt)}${SourceSetup.byWhom(secret.setBy)}`,
              ),
            secret.previous.map((previous) =>
              h.p
                .key(previous.lastFour + Format.moment(previous.acceptedUntil))
                .class(cn("mt-0.5 text-xs text-muted-foreground"))
                .children(SourceSetup.previousText(previous)),
            ),
          );

    const form = h.form
      // A new form once a secret is set, so what was typed for it is gone.
      // Keyed by a count, never by the secret: a key is part of the
      // instance's path, which the devtools show.
      .key(`secret-form:${model.secretsSet}`)
      .attrs({ "data-slot": "secret-form", autocomplete: "off" })
      .class(cn("mt-4 flex flex-col gap-3"))
      .on("submit", ({ entries }) =>
        SecretSectionMessage.SubmittedSecretForm({
          secret: Redacted.make(field(entries, "secret")),
          keepSeconds: keepOf(field(entries, "keep")),
        }),
      )
      .children(
        Label(h).children(
          rolling ? `New ${label.toLowerCase()}` : label,
          h.input.class(inputVariants({ class: cn("font-mono") })).attrs({
            name: "secret",
            type: "password",
            // Only what reads as the start of one ("whsec_..."), never a
            // description of it.
            placeholder:
              preset?.secret.looksLike.endsWith("...") === true
                ? preset.secret.looksLike
                : "",
            autocomplete: "off",
            spellcheck: "false",
            "data-1p-ignore": "",
            required: "",
          }),
          preset !== null &&
            h.span
              .class(cn("text-xs font-normal text-muted-foreground"))
              .children(`${preset.title}: ${preset.secret.foundAt}.`),
        ),
        rolling &&
          Label(h, { class: cn("max-w-80") }).children(
            "Keep accepting the old one?",
            h.select
              .class(inputVariants())
              .attr("name", "keep")
              .children(
                keepChoices.map((choice) =>
                  h.option
                    .key(String(choice.seconds))
                    .attrs({
                      value: String(choice.seconds),
                      selected: choice.seconds === defaultKeep ? "" : undefined,
                    })
                    .children(choice.label),
                ),
              ),
            h.span
              .class(cn("text-xs font-normal text-muted-foreground"))
              .children(
                "While it is, a webhook signed with either passes, so the sender can change over without one held.",
              ),
          ),
        h.div.class(cn("flex flex-wrap items-center gap-2")).children(
          Button(h, {
            loading: setting,
            props: { type: "submit", disabled: removingNow },
          }).children(
            setting ? "Saving…" : rolling ? "Roll secret" : "Set secret",
          ),
          rolling &&
            model.busy !== "setting" &&
            Button(h, {
              variant: "destructive-outline",
              loading: removingNow,
              onPress: SecretSectionMessage.ClickedRemoveSecret(),
            }).children(removingNow ? "Removing…" : "Remove"),
        ),
      );

    return Card(h)
      .attrs({ id: "secret", "data-slot": "secret-section" })
      .children(
        CardHeader(h).children(CardTitle(h).children(label)),
        CardContent(h).children(
          state,
          model.done !== null &&
            Banner(h, {
              variant: "success",
              class: cn("mt-3 mb-0 flex-nowrap items-start"),
            })
              .attr("role", "status")
              .children(
                h.span
                  .class(cn("min-w-0 flex-1"))
                  .children(doneText(model.done, source)),
                Button(h, {
                  variant: "ghost",
                  size: "sm",
                  class: cn("-my-1"),
                  onPress: SecretSectionMessage.ClickedDismissSet(),
                }).children("Done"),
              ),
          form,
          model.error !== null &&
            Hint(h, { tone: "destructive", class: cn("mt-2") })
              .attr("role", "alert")
              .children(model.error),
          h.p
            .class(cn("mt-4 text-xs text-muted-foreground"))
            .children(
              "From the terminal, where it is asked for without echo and never kept in your shell's history:",
            ),
          Copyable(h, {
            key: "set-command",
            text: rolling
              ? SignatureCommands.rollSecret(target, source)
              : SignatureCommands.setSecret(target, source),
            label: "Copy the command that sets the secret",
          }),
        ),
        AlertDialog(h, {
          props: { open: model.removing },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => SecretSectionMessage.CancelledRemoveSecret(),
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
                        `Remove ${source}'s secret?`,
                      ),
                      AlertDialogDescription(h, alertDialog).children(
                        verify === null
                          ? "It and any previous one are deleted. It cannot be read back, so to use it again it must be set again."
                          : verify.mode === "enforce"
                            ? "It and any previous one are deleted, and every webhook from it is held from now on, until a secret is set again."
                            : "It and any previous one are deleted, and every webhook from it fails verification from now on, and is delivered anyway, until a secret is set again.",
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
                          SecretSectionMessage.ClickedConfirmRemoveSecret(),
                      }).children("Remove secret"),
                    ),
                  ),
                ),
              ),
            ),
        }),
      );
  },
});

export const SecretSection = SecretSectionNoDeps.pipe(
  Component.provide([SetSourceSecret.layer, RemoveSourceSecret.layer]),
);
