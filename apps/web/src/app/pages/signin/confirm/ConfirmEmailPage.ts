/**
 * "Check your email": the step after a sign-up, or after signing in to an
 * account whose address is not confirmed yet, on a deployment that sends
 * mail. The person enters the six digits mailed to the address; the right
 * code confirms it and signs them in, and the dashboard shows what they
 * came for, as a sign-in does.
 *
 * A code works for 10 minutes and for three wrong tries. Asking for it
 * again sends the same code while it works, and at most one mail a minute
 * goes to an address, held back without a word to anyone. So asking again
 * never promises a new mail: the screen says where it would go, and to
 * wait a minute.
 *
 * The code is sent with the password the account is to have: whoever
 * proves the mailbox chooses it, so a sign-up someone else made for the
 * address keeps nothing of theirs. The way in hands this step the password
 * just typed (`password`, `Redacted`); after a reload, or from a link, the
 * step has none and asks for it, saying it is the one the account will
 * have.
 *
 * The code and a typed password are read from the form when it is sent,
 * as `Redacted`, and never kept. The address is not a secret: it is a
 * prop, so the screen can say where the code went.
 */
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Redacted, Schema } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import {
  Centered,
  CenteredMark,
  CenteredNote,
  CenteredText,
  CenteredTitle,
} from "#ui/centered";
import { field } from "../../../domain/Form.ts";
import { codeRefusal, sentAgain, Step } from "../../../domain/WayIn.ts";
import { SessionTag } from "../../../queries/tags.ts";
import { SignIn } from "../../../services/SignIn.ts";
import {
  CodeField,
  digits,
  Done,
  Field,
  Problem,
  TextButton,
} from "../Fields.ts";
import { Hint } from "#ui/label";

const Code = Schema.Redacted(Schema.String);

export const ConfirmEmailPageEvents = UiSchema.TaggedEnum({
  /** Back to the form, to use another address. */
  RequestedStep: { step: Step },
});

export const ConfirmEmailPageMessage = UiSchema.TaggedEnum({
  /** The code, and the password if the step asked for one. */
  SubmittedCode: { code: Code, password: Schema.optional(Code) },
  FailedConfirmEmail: { message: Schema.String },
  ClickedSendAgain: {},
  SucceededSendConfirmation: {},
  FailedSendConfirmation: { message: Schema.String },
  ClickedOtherAddress: {},
  // A right code sends nothing: the session's query is read again, and
  // the dashboard shows what the person came for.
});

/** Confirms the address with the code, which signs the person in. */
export class ConfirmEmail extends Command.Service<ConfirmEmail>()(
  "session/ConfirmEmail",
  {
    args: { email: Schema.String, code: Code, password: Code },
    success: Schema.Union([ConfirmEmailPageMessage, Component.Noop]),
    invalidates: () => [SessionTag],
  },
) {
  /** The work, given the sign-in system: a test gives a stand-in. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return ({ email, code, password }) =>
        signIn.confirmEmail({ email, code, password }).pipe(
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              ConfirmEmailPageMessage.FailedConfirmEmail({
                message: codeRefusal(error),
              }),
          }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(SignIn.layer));
}

/** Asks for the code to be mailed again. */
export class SendConfirmation extends Command.Service<SendConfirmation>()(
  "session/SendConfirmation",
  {
    args: { email: Schema.String },
    success: ConfirmEmailPageMessage,
  },
) {
  /** The work, given the sign-in system: a test gives a stand-in. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return ({ email }) =>
        signIn.sendConfirmation(email).pipe(
          Effect.match({
            onSuccess: () =>
              ConfirmEmailPageMessage.SucceededSendConfirmation(),
            onFailure: (error) =>
              ConfirmEmailPageMessage.FailedSendConfirmation({
                message: codeRefusal(error),
              }),
          }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(SignIn.layer));
}

export const ConfirmEmailPageNoDeps = Html.component({
  name: "ConfirmEmailPage",
  props: Schema.Struct({
    /** Where the code went. */
    email: Schema.String,
    /**
     * The password just typed for this address, which the code is sent
     * with; `null` when the step must ask for it.
     */
    password: Schema.NullOr(Code),
  }),
  model: Schema.Struct({
    error: Schema.NullOr(Schema.String),
    /** Whether the person asked for the code again, and it was asked. */
    sentAgain: Schema.Boolean,
  }),
  message: ConfirmEmailPageMessage,
  events: ConfirmEmailPageEvents,
  restore: false,
}).make({
  init: () => ({ error: null, sentAgain: false }),
  update: {
    SubmittedCode: ($, { code, password }) => {
      const given = password ?? $.props.password;
      return given === null
        ? $.evolve({ error: "Enter the password your account will have." })
        : $.evolve({ error: null, sentAgain: false }).run(
            ConfirmEmail.make({ email: $.props.email, code, password: given }),
          );
    },
    FailedConfirmEmail: ($, { message }) => $.evolve({ error: message }),
    ClickedSendAgain: ($) =>
      $.evolve({ error: null, sentAgain: false }).run(
        SendConfirmation.make({ email: $.props.email }),
      ),
    SucceededSendConfirmation: ($) => $.evolve({ sentAgain: true }),
    FailedSendConfirmation: ($, { message }) => $.evolve({ error: message }),
    ClickedOtherAddress: ($) =>
      $.emit(
        ConfirmEmailPageEvents.RequestedStep({
          step: Step.Form({ passwordChanged: false }),
        }),
      ),
  },
  head: () => [Head.title("Check your email")],
  view: (h, model) => {
    const { email, password } = h.props;
    const asks = password === null;
    const confirming = h.isRunning(ConfirmEmail);
    const sending = h.isRunning(SendConfirmation);

    return Centered(h).children(
      CenteredMark(h),
      CenteredTitle(h).children("Check your email"),
      CenteredText(h).children(
        "We sent a six-digit code to ",
        h.strong
          .class(cn("font-medium break-all text-foreground"))
          .children(email),
        asks
          ? ". Enter it, and the password your account will have, to confirm your address and sign in."
          : ". Enter it to confirm your address and sign in with the password you just entered.",
      ),
      h.form
        .class(cn("flex flex-col gap-3 text-left"))
        .on("submit", ({ entries }) =>
          ConfirmEmailPageMessage.SubmittedCode({
            // Redacted the moment they are read.
            code: Redacted.make(digits(field(entries, "code"))),
            ...(asks
              ? { password: Redacted.make(field(entries, "password")) }
              : {}),
          }),
        )
        .children(
          CodeField(h),
          asks &&
            Field(h, "password", "Your account's password", {
              type: "password",
              autocomplete: "new-password",
              minlength: "8",
            }),
          asks &&
            Hint(h).children(
              "Whoever confirms the address chooses its password. If you already chose one, enter it again.",
            ),
          model.error !== null && Problem(h, model.error),
          model.sentAgain && Done(h, sentAgain(email)),
          Button(h, {
            size: "lg",
            class: cn("mt-1 w-full"),
            loading: confirming,
            props: { type: "submit" },
          }).children(confirming ? "Confirming…" : "Confirm and sign in"),
          Button(h, {
            variant: "outline",
            size: "lg",
            class: cn("w-full"),
            loading: sending,
            props: { type: "button" },
            onPress: ConfirmEmailPageMessage.ClickedSendAgain(),
          }).children(sending ? "Asking…" : "Send the code again"),
        ),
      CenteredNote(h).children(
        "The code works for 10 minutes. No mail? Look in your spam folder. Wrong address? ",
        TextButton(
          h,
          "Use a different one",
          ConfirmEmailPageMessage.ClickedOtherAddress(),
        ),
        ".",
      ),
    );
  },
});

export const ConfirmEmailPage = ConfirmEmailPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(ConfirmEmail.layer, SendConfirmation.layer)),
);
