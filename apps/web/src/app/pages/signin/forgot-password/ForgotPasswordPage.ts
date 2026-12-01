/**
 * A forgotten password, on a deployment that sends mail: the person gives
 * the address of their account, and a code to set a new password is
 * mailed to it. The next step says the same whether or not the address
 * has an account, as the sign-in system answers the same, so this screen
 * never tells anyone who has one.
 */
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Schema } from "effect";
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
import { codeRefusal, Step } from "../../../domain/WayIn.ts";
import { SignIn } from "../../../services/SignIn.ts";
import { Field, Problem, TextButton } from "../Fields.ts";

export const ForgotPasswordPageEvents = UiSchema.TaggedEnum({
  /** On to the code and the new password, or back to the form. */
  RequestedStep: { step: Step },
});

export const ForgotPasswordPageMessage = UiSchema.TaggedEnum({
  SubmittedEmail: { email: Schema.String },
  SucceededRequestReset: { email: Schema.String },
  FailedRequestReset: { message: Schema.String },
  ClickedBack: {},
});

/** Asks for a code to set a new password to be mailed to the address. */
export class RequestReset extends Command.Service<RequestReset>()(
  "session/RequestReset",
  {
    args: { email: Schema.String },
    success: ForgotPasswordPageMessage,
  },
) {
  /** The work, given the sign-in system: a test gives a stand-in. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return ({ email }) =>
        signIn.requestPasswordReset(email).pipe(
          Effect.match({
            onSuccess: () =>
              ForgotPasswordPageMessage.SucceededRequestReset({ email }),
            onFailure: (error) =>
              ForgotPasswordPageMessage.FailedRequestReset({
                message: codeRefusal(error),
              }),
          }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(SignIn.layer));
}

export const ForgotPasswordPageNoDeps = Html.component({
  name: "ForgotPasswordPage",
  props: Schema.Struct({}),
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: ForgotPasswordPageMessage,
  events: ForgotPasswordPageEvents,
  restore: false,
}).make({
  init: () => ({ error: null }),
  update: {
    SubmittedEmail: ($, { email }) =>
      email.trim() === ""
        ? $.model
        : $.evolve({ error: null }).run(
            RequestReset.make({ email: email.trim() }),
          ),
    SucceededRequestReset: ($, { email }) =>
      $.emit(
        ForgotPasswordPageEvents.RequestedStep({
          step: Step.ResetPassword({ email }),
        }),
      ),
    FailedRequestReset: ($, { message }) => $.evolve({ error: message }),
    ClickedBack: ($) =>
      $.emit(
        ForgotPasswordPageEvents.RequestedStep({
          step: Step.Form({ passwordChanged: false }),
        }),
      ),
  },
  head: () => [Head.title("Reset your password")],
  view: (h, model) => {
    const busy = h.isRunning(RequestReset);
    return Centered(h).children(
      CenteredMark(h),
      CenteredTitle(h).children("Reset your password"),
      CenteredText(h).children(
        "Enter the email address of your account, and we will mail it a code to set a new password.",
      ),
      h.form
        .class(cn("flex flex-col gap-3 text-left"))
        .on("submit", ({ entries }) =>
          ForgotPasswordPageMessage.SubmittedEmail({
            email: field(entries, "email"),
          }),
        )
        .children(
          Field(h, "email", "Email", {
            type: "email",
            autocomplete: "email",
            placeholder: "you@company.com",
          }),
          model.error !== null && Problem(h, model.error),
          Button(h, {
            size: "lg",
            class: cn("mt-1 w-full"),
            loading: busy,
            props: { type: "submit" },
          }).children(busy ? "Sending…" : "Send a code"),
        ),
      CenteredNote(h).children(
        "Remembered it? ",
        TextButton(
          h,
          "Back to sign in",
          ForgotPasswordPageMessage.ClickedBack(),
        ),
      ),
    );
  },
});

export const ForgotPasswordPage = ForgotPasswordPageNoDeps.pipe(
  Component.provide(RequestReset.layer),
);
