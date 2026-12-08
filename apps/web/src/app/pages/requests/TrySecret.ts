/**
 * **Test a secret**, on a request's Verification card (docs/signatures.md,
 * "The dashboard"): a secret pasted here is checked against this request's
 * body and headers in the browser, with the signatures context's own check
 * (`Scheme.verify` on WebCrypto), so it says exactly what the service
 * would, and the secret goes nowhere. Its timestamp is read against when
 * the request arrived, never now, as checking it again reads it.
 *
 * Once a secret passes, and the request is held, the same form offers the
 * next step: **Set as <source>'s secret and check again**. That sends the
 * form again, with the secret read from it again and tried again first,
 * so a secret changed after it passed is never set unseen; set, the card
 * is told (`Saved`) and checks the request again, as **Check again** does.
 * It is offered only once routing is read, so the secret is tried with
 * the scheme the source verifies with now, never only with the one the
 * request was checked as. The secret it replaces stays accepted for a day
 * beside it (`Rolling.defaultKeep`), as a roll's would: one request
 * passing says the new secret is this sender's, not that no other sender
 * signs with the old one.
 *
 * The secret is read from the form when it is sent (a form here is not
 * controlled), straight into `Schema.Redacted`, so it is never a plain
 * string in a message, a Command's argument, the Model or a key, all of
 * which the devtools show. What a trial came to is kept as the check,
 * which names a key only by its last four characters, and the section is
 * never written to the browser's history (`restore: false`).
 *
 * Setting is a Command of its own here, beside the source screen's: the
 * two screens share the API's endpoint, not a Command (Effect UI's rule,
 * "A command belongs in the file of the component that runs it").
 */
import { RequestDetail } from "@durablehooks/api/Verdicts";
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { AppliedRouting } from "@durablehooks/routing/domain/AppliedRouting";
import { SourceName } from "@durablehooks/routing/domain/Names";
import { Check } from "@durablehooks/signatures/domain/Check";
import * as Presets from "@durablehooks/signatures/domain/Presets";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Option, Redacted, Result, Schema } from "effect";
import { Mac, SecureRandom } from "effect/crypto";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";
import { Dot, Status } from "#ui/status";
import { InfoTip } from "#ui/tooltip";
import { CheckSteps } from "../../components/Verification.ts";
import { field } from "../../domain/Form.ts";
import * as Rolling from "../../domain/Rolling.ts";
import * as Trial from "../../domain/TrySecret.ts";
import { GetRouting } from "../../queries/GetRouting.ts";
import { unlessPushed, VerificationTag } from "../../queries/tags.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

/** The secret as typed: redacted wherever it travels. */
const TypedSecret = Schema.Redacted(Schema.String);

export const TrySecretEvents = UiSchema.TaggedEnum({
  /** The source now has the secret that passed: check the request again. */
  Saved: {},
});

export const TrySecretMessage = UiSchema.TaggedEnum({
  SubmittedTrySecretForm: {
    secret: TypedSecret,
    intent: Schema.Literals(["try", "set"]),
  },
  CompletedTrySecret: { check: Check },
  FailedTrySecret: { message: Schema.String },
  SucceededSetTriedSecret: {},
  FailedSetTriedSecret: { message: Schema.String },
});

/** WebCrypto, as the browser has it, for the check's HMAC. */
const Crypto = Mac.layerWebCrypto.pipe(
  Layer.provide(SecureRandom.layerWebCrypto),
);

/**
 * The service's own check of `request` with `secret`, as the current
 * secret, under the scheme `verify` resolves to, with the time read
 * against its arrival. A secret the scheme can make no key of is the
 * pattern's refusal, whose message never quotes it.
 */
export const trial = (
  verify: Presets.Verify,
  secret: Redacted.Redacted<string>,
  request: RequestDetail,
): Effect.Effect<Result.Result<Check, string>, never, Mac.Mac> => {
  const scheme = Presets.resolve(verify);
  const key = scheme.key(secret, "current");
  if (Result.isFailure(key)) {
    return Effect.succeed(Result.fail(key.failure.message));
  }
  return scheme
    .verify(
      { headers: request.headers, body: request.body, query: request.query },
      [key.success],
      request.receivedAt,
    )
    .pipe(Effect.map(Result.succeed));
};

const onTrial = {
  verify: Presets.Verify,
  secret: TypedSecret,
  request: RequestDetail,
};

const said = (outcome: Result.Result<Check, string>) =>
  Result.match(outcome, {
    onSuccess: (check) => TrySecretMessage.CompletedTrySecret({ check }),
    onFailure: (message) => TrySecretMessage.FailedTrySecret({ message }),
  });

/** Tries a secret against the request, in the browser: nothing is sent. */
export class TrySecretOnRequest extends Command.Service<TrySecretOnRequest>()(
  "requests/TrySecretOnRequest",
  { args: onTrial, success: TrySecretMessage },
) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ verify, secret, request }) =>
      trial(verify, secret, request).pipe(
        Effect.map(said),
        Effect.provide(Crypto),
      ),
    ),
  );
}

const decodeSource = Schema.decodeUnknownEffect(SourceName);

/**
 * Tries the secret again, and only if it passes sets it as the source's
 * secret, keeping the one it replaces accepted for `keepPreviousSeconds`.
 * One that no longer passes is said as a trial is, and nothing is set.
 */
export class SetTriedSecret extends Command.Service<SetTriedSecret>()(
  "requests/SetTriedSecret",
  {
    args: {
      ...onTrial,
      environmentId: EnvironmentId,
      source: Schema.String,
      /** How long the secret it replaces stays accepted beside it. */
      keepPreviousSeconds: Schema.Int,
      /** The page is Live: what this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: TrySecretMessage,
    invalidates: ({ pushed }) => unlessPushed(pushed, [VerificationTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({
        verify,
        secret,
        request,
        environmentId,
        source,
        keepPreviousSeconds,
      }) =>
        Effect.gen(function* () {
          const outcome = yield* trial(verify, secret, request).pipe(
            Effect.provide(Crypto),
          );
          if (Result.isFailure(outcome) || !outcome.success.verified) {
            return said(outcome);
          }
          return yield* decodeSource(source).pipe(
            Effect.flatMap((name) =>
              api.secrets.setSource({
                params: { environmentId, source: name },
                payload: { secret, keepPreviousSeconds },
              }),
            ),
            Effect.match({
              onSuccess: () => TrySecretMessage.SucceededSetTriedSecret(),
              onFailure: (error) =>
                TrySecretMessage.FailedSetTriedSecret({
                  message: Failure.from(error).message,
                }),
            }),
          );
        });
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/**
 * The scheme a secret is tried with, from routing as it is now once read,
 * and before then, or where routing no longer verifies the source, from
 * the scheme the request was checked as.
 */
const verifyOf = (
  props: { readonly source: string; readonly scheme: string },
  routing: AsyncResult.AsyncResult<AppliedRouting, unknown>,
): Presets.Verify | null =>
  Trial.verifyFor({
    routing: AsyncResult.isSuccess(routing) ? routing.value : undefined,
    source: props.source,
    scheme: props.scheme,
  });

/**
 * Whether a secret that passed may be set: the request is held, and
 * routing has been read, so the trial used the scheme the source verifies
 * with now.
 */
const settable = (
  props: { readonly offerSet: boolean },
  routing: AsyncResult.AsyncResult<AppliedRouting, unknown>,
): boolean => props.offerSet && AsyncResult.isSuccess(routing);

export const TrySecretNoDeps = Html.component({
  name: "TrySecret",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    source: Schema.String,
    /** The scheme the request was checked as. */
    scheme: Schema.String,
    request: RequestDetail,
    /** The request is held, so a secret that passes may be set and checked again. */
    offerSet: Schema.Boolean,
    /** The page is Live: what a set changes is pushed to it. */
    pushed: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** What the last trial found, until another is made. */
    tried: Schema.NullOr(Check),
    /** Why the last trial or set could not be made. */
    error: Schema.NullOr(Schema.String),
  }),
  message: TrySecretMessage,
  events: TrySecretEvents,
  queries: {
    // How the source verifies now, which checking it again would use.
    routing: {
      query: GetRouting,
      args: ({ props }) => ({ environmentId: props.environmentId }),
    },
  },
  // A secret must never be written to the browser's history.
  restore: false,
}).make({
  init: () => ({ tried: null, error: null }),
  update: {
    SubmittedTrySecretForm: ($, { secret, intent }) => {
      const problem = Trial.typedProblem(Redacted.value(secret));
      if (problem !== null) {
        return $.evolve({ tried: null, error: problem });
      }
      const { request, environmentId, source, pushed } = $.props;
      const verify = verifyOf($.props, $.queries.routing);
      if (verify === null) {
        return $.evolve({});
      }
      return intent === "set" && settable($.props, $.queries.routing)
        ? $.evolve({ error: null }).run(
            SetTriedSecret.make({
              verify,
              secret,
              request,
              environmentId,
              source,
              keepPreviousSeconds: Rolling.defaultKeep,
              pushed,
            }),
          )
        : $.evolve({ tried: null, error: null }).run(
            TrySecretOnRequest.make({ verify, secret, request }),
          );
    },
    CompletedTrySecret: ($, { check }) =>
      $.evolve({ tried: check, error: null }),
    FailedTrySecret: ($, { message }) =>
      $.evolve({ tried: null, error: message }),
    SucceededSetTriedSecret: ($) =>
      $.evolve({ error: null }).emit(TrySecretEvents.Saved()),
    FailedSetTriedSecret: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const { source } = h.props;
    const offerSet = settable(h.props, h.queries.routing);
    const verify = verifyOf(h.props, h.queries.routing);
    // Nothing to try with: the card keeps its commands for the terminal.
    if (verify === null) {
      return h.div.attr("data-slot", "try-secret-section");
    }
    const scheme = Presets.resolve(verify);
    const trying = h.isRunning(TrySecretOnRequest);
    const setting = h.isRunning(SetTriedSecret);
    const line =
      model.tried === null ? null : Trial.trialLine(model.tried, scheme.name);
    const preset = Option.getOrUndefined(scheme.preset);

    return h.div
      .attr("data-slot", "try-secret-section")
      .class(cn("mt-4"))
      .children(
        h.form
          .attrs({ "data-slot": "try-secret", autocomplete: "off" })
          .class(cn("flex flex-col gap-2"))
          .on("submit", ({ entries }) =>
            TrySecretMessage.SubmittedTrySecretForm({
              secret: Redacted.make(field(entries, "secret")),
              intent: Trial.intentOf(field(entries, Trial.intentField)),
            }),
          )
          .children(
            // The label names the field alone, with where the secret goes
            // behind the ⓘ beside it: the button is no part of the
            // field's name.
            h.div.class(cn("flex flex-col gap-1.5")).children(
              h.div.class(cn("flex items-center gap-1")).children(
                Label(h).attr("for", "try-secret").children("Test a secret"),
                InfoTip(h, {
                  key: "where",
                  props: {
                    text: "Checked in your browser against this request. The secret is not sent anywhere",
                    label: "Where the secret goes",
                  },
                }),
              ),
              h.div
                .class(
                  cn(
                    "flex items-center gap-2 max-sm:flex-col max-sm:items-stretch",
                  ),
                )
                .children(
                  h.input
                    .class(
                      inputVariants({ class: cn("min-w-0 flex-1 font-mono") }),
                    )
                    .attrs({
                      id: "try-secret",
                      name: "secret",
                      type: "password",
                      // Only what reads as the start of one ("whsec_...").
                      placeholder:
                        preset?.secret.looksLike.endsWith("...") === true
                          ? preset.secret.looksLike
                          : "",
                      autocomplete: "off",
                      spellcheck: "false",
                      "data-1p-ignore": "",
                    }),
                  Button(h, {
                    variant: "outline",
                    loading: trying,
                    props: { type: "submit", disabled: setting },
                  })
                    .attrs({ name: Trial.intentField, value: "try" })
                    .children(trying ? "Testing…" : "Test secret"),
                ),
            ),
            // What comes and goes is keyed, so the field above keeps what
            // was typed in it.
            model.error !== null &&
              Hint(h, { tone: "destructive" })
                .key("error")
                .attr("role", "alert")
                .children(model.error),
            line !== null &&
              model.tried !== null &&
              h.div
                .key("tried")
                .attrs({
                  "data-slot": "tried",
                  "data-passed": String(line.passed),
                })
                .class(cn("mt-1 flex flex-col gap-2.5"))
                .children(
                  Status(h, {
                    class: cn(
                      "font-medium",
                      line.passed ? "text-success" : "text-destructive",
                    ),
                  })
                    .attr("role", "status")
                    .children(
                      Dot(h, { tone: line.passed ? "success" : "destructive" }),
                      line.text,
                    ),
                  // The steps, folded: the line above is what a person
                  // needs, and the card's own steps sit beside it.
                  h.details
                    .class(cn("group text-xs"))
                    .children(
                      h.summary
                        .class(
                          cn(
                            "w-fit cursor-pointer text-muted-foreground select-none hover:text-foreground",
                          ),
                        )
                        .children("Each step"),
                      CheckSteps(h, model.tried, { class: cn("mt-2 text-sm") }),
                    ),
                  line.passed &&
                    offerSet &&
                    h.div
                      .key("set")
                      .class(cn("flex items-center gap-1.5"))
                      .children(
                        Button(h, {
                          loading: setting,
                          props: { type: "submit", disabled: trying },
                        })
                          .attrs({ name: Trial.intentField, value: "set" })
                          .children(
                            setting
                              ? "Setting…"
                              : `Set as ${source}'s secret and check again`,
                          ),
                        InfoTip(h, {
                          key: "keeps",
                          props: {
                            text: "The secret it replaces is still accepted for a day",
                            label: "About the secret it replaces",
                          },
                        }),
                      ),
                ),
          ),
      );
  },
});

export const TrySecret = TrySecretNoDeps.pipe(
  Component.provide([
    GetRouting.layer,
    TrySecretOnRequest.layer,
    SetTriedSecret.layer,
  ]),
);
