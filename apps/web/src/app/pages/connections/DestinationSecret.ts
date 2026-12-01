/**
 * A destination's signing secret, in its row on Connections: what every
 * delivery to it is signed with (docs/signatures.md, "Signing, when a
 * delivery is handed out"). Ours, so it can always be read back:
 *
 * - **Reveal** reads it on demand and shows it as Settings shows a new API
 *   key, with a button that copies it, until the person says **Done**.
 * - **Roll** asks first, with how long the old one stays accepted beside
 *   the new one (signed deliveries carry both signatures meanwhile), then shows
 *   the new one the same way.
 *
 * The secret is `Schema.Redacted` in every message and in the Model, so
 * the devtools show a placeholder; the component is never written to the
 * browser's history (`restore: false`), and nothing of it is in the
 * address. It is shown only while this row is on screen.
 */
import { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import { DestinationName } from "@durablehooks/routing/domain/Names";
import { SecretSummary } from "@durablehooks/signatures/domain/SecretSummary";
import { Command, Component, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { AlertDialog } from "@effect/ui-kit";
import { DateTime, Duration, Effect, Layer, Redacted, Schema } from "effect";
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
import { Button, buttonVariants } from "#ui/button";
import { Code } from "#ui/code";
import * as Icons from "#ui/icons";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";
import { Secret, SecretValue } from "#ui/secret";
import { CopyButton } from "../../components/CopyButton.ts";
import { field } from "../../domain/Form.ts";
import { defaultKeep, keepChoices, keepOf } from "../../domain/Rolling.ts";
import { unlessPushed, VerificationTag } from "../../queries/tags.ts";
import { DashboardApi } from "../../services/DashboardApi.ts";
import * as Failure from "../../services/Failure.ts";

/** A signing secret as it travels: redacted. */
const SigningSecret = Schema.Redacted(Schema.String);

export const DestinationSecretMessage = UiSchema.TaggedEnum({
  ClickedReveal: {},
  SucceededRevealSecret: { secret: SigningSecret },
  FailedRevealSecret: { message: Schema.String },
  ClickedDoneSecret: {},
  ClickedRoll: {},
  CancelledRoll: {},
  SubmittedRoll: { keepSeconds: Schema.Int },
  SucceededRollSecret: {
    secret: SigningSecret,
    /** Until when the old one is accepted; `null` when it no longer is. */
    keptUntil: Schema.NullOr(Schema.DateTimeUtc),
  },
  FailedRollSecret: { message: Schema.String },
});

const decodeDestination = Schema.decodeUnknownEffect(DestinationName);

/** Reads a destination's signing secret, made the first time it is asked for. */
export class RevealDestinationSecret extends Command.Service<RevealDestinationSecret>()(
  "secrets/RevealDestinationSecret",
  {
    args: {
      environmentId: EnvironmentId,
      destination: Schema.String,
      /** The page is Live: what this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: DestinationSecretMessage,
    // A first reveal makes the secret, which the list of secrets then has:
    // pushed as `SecretSet` while the page is Live.
    invalidates: ({ pushed }) => unlessPushed(pushed, [VerificationTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, destination }) =>
        Effect.flatMap(decodeDestination(destination), (name) =>
          api.secrets.revealDestination({
            params: { environmentId, destination: name },
          }),
        ).pipe(
          Effect.match({
            onSuccess: (revealed) =>
              DestinationSecretMessage.SucceededRevealSecret({
                secret: revealed.secret,
              }),
            onFailure: (error) =>
              DestinationSecretMessage.FailedRevealSecret({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

/** Gives a destination a new signing secret, keeping the old one a while. */
export class RollDestinationSecret extends Command.Service<RollDestinationSecret>()(
  "secrets/RollDestinationSecret",
  {
    args: {
      environmentId: EnvironmentId,
      destination: Schema.String,
      keepPreviousSeconds: Schema.Int,
      /** The page is Live: what this changes is pushed to it. */
      pushed: Schema.Boolean,
    },
    success: DestinationSecretMessage,
    invalidates: ({ pushed }) => unlessPushed(pushed, [VerificationTag]),
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* DashboardApi;
      return ({ environmentId, destination, keepPreviousSeconds }) =>
        Effect.gen(function* () {
          const name = yield* decodeDestination(destination);
          const rolled = yield* api.secrets.rollDestination({
            params: { environmentId, destination: name },
            payload: keepPreviousSeconds > 0 ? { keepPreviousSeconds } : {},
          });
          return { rolled, now: yield* DateTime.now };
        }).pipe(
          Effect.match({
            onSuccess: ({ rolled, now }) =>
              DestinationSecretMessage.SucceededRollSecret({
                secret: rolled.secret,
                keptUntil:
                  keepPreviousSeconds > 0
                    ? DateTime.addDuration(
                        now,
                        Duration.seconds(keepPreviousSeconds),
                      )
                    : null,
              }),
            onFailure: (error) =>
              DestinationSecretMessage.FailedRollSecret({
                message: Failure.from(error).message,
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(DashboardApi.layer));
}

export const DestinationSecretNoDeps = Html.component({
  name: "DestinationSecret",
  props: Schema.Struct({
    environmentId: EnvironmentId,
    destination: Schema.String,
    /** Its secret's last four and when; `null` before it is first made. */
    summary: Schema.NullOr(SecretSummary),
    /**
     * Whether the secrets were read: `summary` is `null` for one not made
     * only once they were. Reveal works either way.
     */
    lookup: Schema.Literals(["reading", "failed", "read"]),
    now: Schema.DateTimeUtc,
    /** The page is Live: what a reveal or a roll changes is pushed to it. */
    pushed: Schema.Boolean,
  }),
  model: Schema.Struct({
    /** The secret, while it is shown: revealed or just rolled. */
    shown: Schema.NullOr(
      Schema.Struct({
        secret: SigningSecret,
        /** It was just rolled; and until when the old one is accepted. */
        rolled: Schema.Boolean,
        keptUntil: Schema.NullOr(Schema.DateTimeUtc),
      }),
    ),
    /** The question before a roll is open. */
    rolling: Schema.Boolean,
    error: Schema.NullOr(Schema.String),
  }),
  message: DestinationSecretMessage,
  // A secret must never be written to the browser's history.
  restore: false,
}).make({
  init: () => ({ shown: null, rolling: false, error: null }),
  update: {
    ClickedReveal: ($) =>
      $.evolve({ error: null }).run(
        RevealDestinationSecret.make({
          environmentId: $.props.environmentId,
          destination: $.props.destination,
          pushed: $.props.pushed,
        }),
      ),
    SucceededRevealSecret: ($, { secret }) =>
      $.evolve({
        shown: { secret, rolled: false, keptUntil: null },
        error: null,
      }),
    FailedRevealSecret: ($, { message }) => $.evolve({ error: message }),
    ClickedDoneSecret: ($) => $.evolve({ shown: null }),
    ClickedRoll: ($) => $.evolve({ rolling: true, error: null }),
    CancelledRoll: ($) => $.evolve({ rolling: false }),
    SubmittedRoll: ($, { keepSeconds }) =>
      $.evolve({ rolling: false, shown: null }).run(
        RollDestinationSecret.make({
          environmentId: $.props.environmentId,
          destination: $.props.destination,
          keepPreviousSeconds: keepSeconds,
          pushed: $.props.pushed,
        }),
      ),
    SucceededRollSecret: ($, { secret, keptUntil }) =>
      $.evolve({ shown: { secret, rolled: true, keptUntil }, error: null }),
    FailedRollSecret: ($, { message }) => $.evolve({ error: message }),
  },
  view: (h, model) => {
    const { destination, summary, now, lookup } = h.props;
    const revealing = h.isRunning(RevealDestinationSecret);
    const rollingNow = h.isRunning(RollDestinationSecret);

    // One line in its cell: which secret, by its last four; when it was
    // made is said on hover. The previous one, while a roll keeps it, is
    // a line of its own: it is what the app may still be checking with.
    const state =
      summary === null
        ? h.span
            .class(cn("text-xs text-muted-foreground"))
            .attr(
              "title",
              lookup === "failed"
                ? "Reveal still shows it."
                : "Made the first time a delivery is signed, or it is revealed.",
            )
            .children(
              lookup === "failed"
                ? "Could not be read just now"
                : lookup === "reading"
                  ? "…"
                  : "Not made yet",
            )
        : h.span
            .class(cn("text-xs whitespace-nowrap text-muted-foreground"))
            .attr("title", `Made ${Format.ago(now, summary.setAt)}`)
            .children(
              "Ending ",
              Code(h, { class: cn("text-foreground") }).children(
                summary.lastFour,
              ),
            );

    const previous =
      summary !== null &&
      summary.previous.map((each) =>
        // Two previous ones may end alike: their ends tell them apart.
        h.p
          .key(each.lastFour + Format.moment(each.acceptedUntil))
          .class(cn("mt-1 text-xs text-muted-foreground"))
          .children(
            `The previous one ending ${each.lastFour} is accepted until ${Format.moment(each.acceptedUntil)}.`,
          ),
      );

    const shown =
      model.shown !== null &&
      h.div
        .attrs({ role: "status", "data-slot": "signing-secret" })
        .class(
          cn(
            "mt-2.5 rounded-md border border-success/30 bg-success/5 px-3 py-2.5",
          ),
        )
        .children(
          h.p
            .class(cn("text-xs"))
            .children(
              model.shown.rolled
                ? model.shown.keptUntil === null
                  ? `${destination} has a new signing secret, and it is the only one in force: put it where your code reads it now.`
                  : `${destination} has a new signing secret. The old one stays in force beside it until ${Format.moment(model.shown.keptUntil)}: signed deliveries carry both signatures until then.`
                : `${destination}'s signing secret. Keep it where your code reads it, never in the code itself.`,
            ),
          h.div.class(cn("mt-2 flex items-center gap-2")).children(
            Secret(h, { class: cn("min-w-0 flex-1") }).children(
              SecretValue(h).children(Redacted.value(model.shown.secret)),
              CopyButton(h, {
                key: "secret",
                props: {
                  text: model.shown.secret,
                  label: `Copy ${destination}'s signing secret`,
                },
              }),
            ),
            Button(h, {
              variant: "outline",
              size: "sm",
              onPress: DestinationSecretMessage.ClickedDoneSecret(),
            }).children("Done"),
          ),
        );

    return h.div
      .attrs({
        "data-slot": "destination-secret",
        role: "group",
        "aria-label": `${destination}'s Durablehooks signing secret`,
      })
      .children(
        h.div.class(cn("flex flex-wrap items-center gap-2")).children(
          h.span.class(cn("min-w-0 flex-auto")).children(state),
          // The two buttons wrap together, under the secret's last four.
          h.span.class(cn("flex items-center gap-2")).children(
            model.shown === null &&
              Button(h, {
                variant: "outline",
                size: "sm",
                loading: revealing,
                onPress: DestinationSecretMessage.ClickedReveal(),
              })
                .attr("aria-label", `Reveal ${destination}'s signing secret`)
                .children(Icons.Eye(h, 13), "Reveal"),
            Button(h, {
              variant: "outline",
              size: "sm",
              loading: rollingNow,
              onPress: DestinationSecretMessage.ClickedRoll(),
            })
              .attr("aria-label", `Roll ${destination}'s signing secret`)
              .children(Icons.Refresh(h, 13), "Roll"),
          ),
        ),
        previous,
        shown,
        model.error !== null &&
          Hint(h, { tone: "destructive", class: cn("mt-2") })
            .attr("role", "alert")
            .children(model.error),
        AlertDialog(h, {
          props: { open: model.rolling },
          onEmit: {
            RequestedOpen: () => undefined,
            RequestedClose: () => DestinationSecretMessage.CancelledRoll(),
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
                    h.form
                      .attr("data-slot", "roll-form")
                      .on("submit", ({ entries }) =>
                        DestinationSecretMessage.SubmittedRoll({
                          keepSeconds: keepOf(field(entries, "keep")),
                        }),
                      )
                      .children(
                        AlertDialogHeader(h).children(
                          AlertDialogTitle(h, alertDialog).children(
                            `Roll ${destination}'s signing secret?`,
                          ),
                          AlertDialogDescription(h, alertDialog).children(
                            "A new secret is made and shown once here. While the old one is kept, every delivery we sign carries a signature for each, so your code can change over without one refused.",
                          ),
                        ),
                        Label(h, { class: cn("mt-4") }).children(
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
                                    selected:
                                      choice.seconds === defaultKeep
                                        ? ""
                                        : undefined,
                                  })
                                  .children(choice.label),
                              ),
                            ),
                        ),
                        AlertDialogFooter(h, { class: cn("mt-5") }).children(
                          // Focus starts on the answer that changes nothing.
                          alertDialog
                            .initialFocus(
                              alertDialog.close(
                                h.button
                                  .attr("type", "button")
                                  .class(
                                    buttonVariants({ variant: "outline" }),
                                  ),
                              ),
                            )
                            .children("Keep it"),
                          Button(h, { props: { type: "submit" } }).children(
                            "Roll secret",
                          ),
                        ),
                      ),
                  ),
                ),
              ),
            ),
        }),
      );
  },
});

export const DestinationSecret = DestinationSecretNoDeps.pipe(
  Component.provide([
    RevealDestinationSecret.layer,
    RollDestinationSecret.layer,
  ]),
);
