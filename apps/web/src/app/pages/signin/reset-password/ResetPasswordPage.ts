/**
 * The code and a new password, on one screen, after asking for a reset.
 * It says the same whether or not the address has an account ("If there is
 * an account for ..."), as the sign-in system answers the same. A right
 * code sets the password and ends every session the account had, so the
 * person is sent back to the form to sign in with the new one.
 *
 * As with the code that confirms an address, a code works for 10 minutes
 * and for three wrong tries, asking again sends the same code while it
 * works, and at most one mail a minute goes to an address: asking again
 * never promises a new mail.
 *
 * The code and the password are read from the form when it is sent, as
 * `Redacted`, and never kept.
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
import { SignIn } from "../../../services/SignIn.ts";
import {
  CodeField,
  digits,
  Done,
  Field,
  Problem,
  TextButton,
} from "../Fields.ts";

const Secret = Schema.Redacted(Schema.String);

export const ResetPasswordPageEvents = UiSchema.TaggedEnum({
  /** Back to the form once the password is set, or to another address. */
  RequestedStep: { step: Step },
});

export const ResetPasswordPageMessage = UiSchema.TaggedEnum({
  SubmittedReset: { code: Secret, password: Secret },
  SucceededResetPassword: {},
  FailedResetPassword: { message: Schema.String },
  ClickedSendAgain: {},
  SucceededSendReset: {},
  FailedSendReset: { message: Schema.String },
  ClickedOtherAddress: {},
});

/** Sets the new password with the code. */
export class ResetPassword extends Command.Service<ResetPassword>()(
  "session/ResetPassword",
  {
    args: { email: Schema.String, code: Secret, password: Secret },
    success: ResetPasswordPageMessage,
  },
) {
  /** The work, given the sign-in system: a test gives a stand-in. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return ({ email, code, password }) =>
        signIn.resetPassword({ email, code, password }).pipe(
          Effect.match({
            onSuccess: () => ResetPasswordPageMessage.SucceededResetPassword(),
            onFailure: (error) =>
              ResetPasswordPageMessage.FailedResetPassword({
                message: codeRefusal(error),
              }),
          }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(SignIn.layer));
}

/** Asks for the code to be mailed again. */
export class SendReset extends Command.Service<SendReset>()(
  "session/SendReset",
  {
    args: { email: Schema.String },
    success: ResetPasswordPageMessage,
  },
) {
  /** The work, given the sign-in system: a test gives a stand-in. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return ({ email }) =>
        signIn.requestPasswordReset(email).pipe(
          Effect.match({
            onSuccess: () => ResetPasswordPageMessage.SucceededSendReset(),
            onFailure: (error) =>
              ResetPasswordPageMessage.FailedSendReset({
                message: codeRefusal(error),
              }),
          }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(SignIn.layer));
}

export const ResetPasswordPageNoDeps = Html.component({
  name: "ResetPasswordPage",
  props: Schema.Struct({
    /** Where the code went, if there is an account for it. */
    email: Schema.String,
  }),
  model: Schema.Struct({
    error: Schema.NullOr(Schema.String),
    /** Whether the person asked for the code again, and it was asked. */
    sentAgain: Schema.Boolean,
  }),
  message: ResetPasswordPageMessage,
  events: ResetPasswordPageEvents,
  restore: false,
}).make({
  init: () => ({ error: null, sentAgain: false }),
  update: {
    SubmittedReset: ($, { code, password }) =>
      $.evolve({ error: null, sentAgain: false }).run(
        ResetPassword.make({ email: $.props.email, code, password }),
      ),
    SucceededResetPassword: ($) =>
      $.emit(
        ResetPasswordPageEvents.RequestedStep({
          step: Step.Form({ passwordChanged: true }),
        }),
      ),
    FailedResetPassword: ($, { message }) => $.evolve({ error: message }),
    ClickedSendAgain: ($) =>
      $.evolve({ error: null, sentAgain: false }).run(
        SendReset.make({ email: $.props.email }),
      ),
    SucceededSendReset: ($) => $.evolve({ sentAgain: true }),
    FailedSendReset: ($, { message }) => $.evolve({ error: message }),
    ClickedOtherAddress: ($) =>
      $.emit(
        ResetPasswordPageEvents.RequestedStep({
          step: Step.ForgotPassword(),
        }),
      ),
  },
  head: () => [Head.title("Set a new password")],
  view: (h, model) => {
    const { email } = h.props;
    const resetting = h.isRunning(ResetPassword);
    const sending = h.isRunning(SendReset);

    return Centered(h).children(
      CenteredMark(h),
      CenteredTitle(h).children("Set a new password"),
      CenteredText(h).children(
        "If there is an account for ",
        h.strong
          .class(cn("font-medium break-all text-foreground"))
          .children(email),
        ", a code is on its way to it. Enter the code and a new password.",
      ),
      h.form
        .class(cn("flex flex-col gap-3 text-left"))
        .on("submit", ({ entries }) =>
          ResetPasswordPageMessage.SubmittedReset({
            // Both redacted the moment they are read.
            code: Redacted.make(digits(field(entries, "code"))),
            password: Redacted.make(field(entries, "password")),
          }),
        )
        .children(
          CodeField(h),
          Field(h, "password", "New password", {
            type: "password",
            autocomplete: "new-password",
            minlength: "8",
          }),
          model.error !== null && Problem(h, model.error),
          model.sentAgain && Done(h, sentAgain(email)),
          Button(h, {
            size: "lg",
            class: cn("mt-1 w-full"),
            loading: resetting,
            props: { type: "submit" },
          }).children(resetting ? "Setting it…" : "Set new password"),
          Button(h, {
            variant: "outline",
            size: "lg",
            class: cn("w-full"),
            loading: sending,
            props: { type: "button" },
            onPress: ResetPasswordPageMessage.ClickedSendAgain(),
          }).children(sending ? "Asking…" : "Send the code again"),
        ),
      CenteredNote(h).children(
        "The code works for 10 minutes. Setting a new password signs you out everywhere. Wrong address? ",
        TextButton(
          h,
          "Use a different one",
          ResetPasswordPageMessage.ClickedOtherAddress(),
        ),
        ".",
      ),
    );
  },
});

export const ResetPasswordPage = ResetPasswordPageNoDeps.pipe(
  Component.provide(Layer.mergeAll(ResetPassword.layer, SendReset.layer)),
);
