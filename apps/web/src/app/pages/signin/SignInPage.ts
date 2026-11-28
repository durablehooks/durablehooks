/**
 * The way in: sign in with an email and a password, or make an account.
 * It is what a signed-out person sees at any address, so signing in leaves
 * them where they were going. Switching between signing in and making an
 * account does not change the address either, for the same reason: someone
 * sent here by `dh login` must still be there once they have an account.
 *
 * Sign-up is closed: only an address on the deployment's allowlist can
 * make an account, and the sign-in system says so when one is not.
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
  textLink,
} from "#ui/centered";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";
import { field } from "../../domain/Form.ts";
import { SessionTag } from "../../queries/tags.ts";
import { SignIn, type SignInRefused } from "../../services/SignIn.ts";

const Mode = Schema.Literals(["sign-in", "sign-up"]);

const Password = Schema.Redacted(Schema.String);

export const SignInPageMessage = UiSchema.TaggedEnum({
  SubmittedForm: {
    name: Schema.String,
    email: Schema.String,
    password: Password,
  },
  FailedSignIn: { message: Schema.String },
  ClickedSwitchMode: { mode: Mode },
  // Success sends nothing: the session's query is read again, and the
  // dashboard shows what the person came for.
});

const refusal = (mode: typeof Mode.Type, error: SignInRefused): string => {
  if (error.status === 0) {
    return "Durablehooks could not be reached. Check your connection and try again.";
  }
  if (error.status === 429) {
    return "Too many tries. Wait a moment, then try again.";
  }
  return (
    error.message ??
    (mode === "sign-in"
      ? "That email and password did not work."
      : "The account could not be created.")
  );
};

export class SubmitCredentials extends Command.Service<SubmitCredentials>()(
  "session/SubmitCredentials",
  {
    args: {
      mode: Mode,
      name: Schema.String,
      email: Schema.String,
      password: Password,
    },
    success: Schema.Union([SignInPageMessage, Component.Noop]),
    invalidates: () => [SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return ({ mode, name, email, password }) =>
        (mode === "sign-in"
          ? signIn.signIn({ email, password })
          : signIn.signUp({ name, email, password })
        ).pipe(
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              SignInPageMessage.FailedSignIn({
                message: refusal(mode, error),
              }),
          }),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}

export const SignInPageNoDeps = Html.component({
  name: "SignInPage",
  props: Schema.Struct({
    /** Which form to show first. The person may switch to the other. */
    initialMode: Mode,
    /** Shown above the form when the person was going somewhere else. */
    reason: Schema.optional(Schema.String),
  }),
  // The fields are read when the form is submitted and never kept: a
  // password does not belong in the Model, the log or the history.
  model: Schema.Struct({ mode: Mode, error: Schema.NullOr(Schema.String) }),
  message: SignInPageMessage,
  restore: false,
}).make({
  init: ($) => ({ mode: $.props.initialMode, error: null }),
  update: {
    SubmittedForm: ($, credentials) =>
      $.evolve({ error: null }).run(
        SubmitCredentials.make({ mode: $.model.mode, ...credentials }),
      ),
    FailedSignIn: ($, { message }) => $.evolve({ error: message }),
    ClickedSwitchMode: ($, { mode }) => $.evolve({ mode, error: null }),
  },
  head: ({ model }) => [
    Head.title(model.mode === "sign-in" ? "Sign in" : "Create an account"),
  ],
  view: (h, model) => {
    const { reason } = h.props;
    const { mode } = model;
    const signingUp = mode === "sign-up";
    const busy = h.isRunning(SubmitCredentials);

    const input = (
      name: string,
      label: string,
      attrs: Record<string, string>,
    ) =>
      Label(h)
        .key(name)
        .children(
          label,
          h.input
            .class(inputVariants({ size: "lg", class: cn("font-normal") }))
            .attrs({ name, required: "", ...attrs }),
        );

    const switchTo = (other: typeof Mode.Type, label: string) =>
      h.button
        .class(cn(textLink))
        .attr("type", "button")
        .on("click", SignInPageMessage.ClickedSwitchMode({ mode: other }))
        .children(label);

    return Centered(h).children(
      CenteredMark(h),
      CenteredTitle(h).children(
        signingUp ? "Create your account" : "Sign in to Durablehooks",
      ),
      CenteredText(h).children(reason ?? "Webhooks on Durable Objects."),
      h.form
        // A new form for each mode, so nothing typed in one is sent by
        // the other.
        .key(mode)
        .class(cn("flex flex-col gap-3 text-left"))
        .on("submit", ({ entries }) =>
          SignInPageMessage.SubmittedForm({
            name: field(entries, "name"),
            email: field(entries, "email"),
            // Redacted the moment it is read, so no message carries it in
            // clear.
            password: Redacted.make(field(entries, "password")),
          }),
        )
        .children(
          signingUp &&
            input("name", "Name", { type: "text", autocomplete: "name" }),
          input("email", "Email", {
            type: "email",
            autocomplete: "email",
            placeholder: "you@company.com",
          }),
          input("password", "Password", {
            type: "password",
            autocomplete: signingUp ? "new-password" : "current-password",
            minlength: "8",
          }),
          model.error !== null &&
            Hint(h, { tone: "destructive" })
              .attr("role", "alert")
              .children(model.error),
          Button(h, {
            size: "lg",
            class: cn("mt-1 w-full"),
            loading: busy,
            props: { type: "submit" },
          }).children(
            busy
              ? signingUp
                ? "Creating your account…"
                : "Signing in…"
              : signingUp
                ? "Create account"
                : "Sign in",
          ),
        ),
      CenteredNote(h).children(
        signingUp
          ? ["Already have an account? ", switchTo("sign-in", "Sign in")]
          : ["New here? ", switchTo("sign-up", "Create an account")],
      ),
    );
  },
});

export const SignInPage = SignInPageNoDeps.pipe(
  Component.provide(SubmitCredentials.layer),
);
