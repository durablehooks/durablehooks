/**
 * The form of the way in: sign in with an email and a password, or make an
 * account. Which of the two is the way in's to say (`mode`); the form asks
 * for the other when the person switches.
 *
 * Unless the deployment opens sign-up to anyone, only an allowed or
 * invited address can make an account, and the sign-in system says so
 * when one is not. The form is the same either way: the server decides.
 *
 * On a deployment that sends mail, an address is confirmed before its
 * account is signed in: a sign-up, or a sign-in to an account not
 * confirmed yet, sends a code, and the form asks the way in for the step
 * that takes it. It also offers a reset of a forgotten password, which
 * only mail can carry.
 *
 * A link can name the address the form is for: an invitation's, or the
 * sign-up an operator mailed. The way in then gives it as `fixedEmail`,
 * and the form shows it, filled in and not to be changed there, with a
 * way to use a different one, which the way in decides where leads.
 *
 * Where the deployment offers passkeys and this browser can use one, the
 * way in says so (`passkeys`), and signing in (never making an account)
 * offers "Sign in with a passkey" below the password, set apart from it.
 * No address is asked for: the browser offers the passkeys it holds for
 * this site. What the browser's sheet answers goes straight from the
 * browser into the request that signs in, inside the Command, and is never
 * a message. Signed in, the session is read again, as after a password.
 */
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Redacted, Schema } from "effect";
import { cn } from "#lib/cn";
import { Button } from "#ui/button";
import {
  Centered,
  CenteredDivider,
  CenteredMark,
  CenteredNote,
  CenteredText,
  CenteredTitle,
} from "#ui/centered";
import { Hint } from "#ui/label";
import { field } from "../../domain/Form.ts";
import {
  common,
  Mode,
  passkeyRefusal,
  passkeySheetEnded,
  Step,
} from "../../domain/WayIn.ts";
import { SessionTag } from "../../queries/tags.ts";
import { SignIn, type SignInRefused } from "../../services/SignIn.ts";
import { WebAuthn } from "../../services/WebAuthn.ts";
import { Field, Problem, TextButton } from "./Fields.ts";

const Password = Schema.Redacted(Schema.String);

export const SignInFormEvents = UiSchema.TaggedEnum({
  /** The person switched between signing in and making an account. */
  RequestedMode: { mode: Mode },
  /**
   * The way in should move on: to a code, or to a forgotten password. To
   * a code, with the password just typed, which the code's step sends.
   */
  RequestedStep: { step: Step, password: Schema.optional(Password) },
  /** The person wants another address than the one the link named. */
  RequestedOtherAddress: {},
});

export const SignInFormMessage = UiSchema.TaggedEnum({
  SubmittedForm: {
    name: Schema.String,
    email: Schema.String,
    password: Password,
  },
  FailedSignIn: { message: Schema.String },
  /** The address is not confirmed yet, and a code went to it. */
  SucceededSendCode: { email: Schema.String, password: Password },
  ClickedSwitchMode: { mode: Mode },
  ClickedForgotPassword: {},
  ClickedOtherAddress: {},
  ClickedSignInWithPasskey: {},
  FailedPasskeySignIn: { message: Schema.String },
  // Signing in sends nothing: the session's query is read again, and the
  // dashboard shows what the person came for.
});

const refusal = (mode: Mode, error: SignInRefused): string =>
  (error.code === "MAIL_NOT_SENT" && mode === "sign-in"
    ? "Address not confirmed, and the code could not be mailed. Try again in a moment."
    : common(error)) ??
  error.message ??
  (mode === "sign-in"
    ? "That email and password did not work."
    : "The account could not be created.");

export class SubmitCredentials extends Command.Service<SubmitCredentials>()(
  "session/SubmitCredentials",
  {
    args: {
      mode: Mode,
      name: Schema.String,
      email: Schema.String,
      password: Password,
    },
    success: Schema.Union([SignInFormMessage, Component.Noop]),
    invalidates: () => [SessionTag],
  },
) {
  /** The work, given the sign-in system: a test gives a stand-in. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      const codeSent = (email: string, password: Redacted.Redacted<string>) =>
        SignInFormMessage.SucceededSendCode({ email, password });
      return ({ mode, name, email, password }) =>
        (mode === "sign-in"
          ? signIn.signIn({ email, password }).pipe(Effect.as(Component.noop))
          : signIn
              .signUp({ name, email, password })
              .pipe(
                Effect.map((signedUp) =>
                  signedUp === "confirm"
                    ? codeSent(email, password)
                    : Component.noop,
                ),
              )
        ).pipe(
          Effect.match({
            onSuccess: (outcome) => outcome,
            // Signing in to an account whose address is not confirmed sends
            // a code (or holds one back, when one went within the minute):
            // either way, the next step is to enter it.
            onFailure: (error) =>
              error.code === "EMAIL_NOT_VERIFIED"
                ? codeSent(email, password)
                : SignInFormMessage.FailedSignIn({
                    message: refusal(mode, error),
                  }),
          }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(Layer.provide(SignIn.layer));
}

/**
 * Signs in with a passkey: a challenge from the sign-in system, the
 * browser's sheet, and its answer sent back, all here, so the answer is
 * never a message, a Model or a prop.
 */
export class SignInWithPasskey extends Command.Service<SignInWithPasskey>()(
  "session/SignInWithPasskey",
  {
    success: Schema.Union([SignInFormMessage, Component.Noop]),
    invalidates: () => [SessionTag],
  },
) {
  /** The work, given the sign-in system and the browser: a test gives stand-ins. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      const webAuthn = yield* WebAuthn;
      const failed = (message: string) =>
        SignInFormMessage.FailedPasskeySignIn({ message });
      return () =>
        signIn.passkeyChallenge.pipe(
          Effect.flatMap(webAuthn.authenticate),
          Effect.flatMap(signIn.passkeySignIn),
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              failed(
                error._tag === "CeremonyFailed"
                  ? passkeySheetEnded(error.end)
                  : passkeyRefusal(error),
              ),
          }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide([SignIn.layer, WebAuthn.layer]),
  );
}

export const SignInFormNoDeps = Html.component({
  name: "SignInForm",
  props: Schema.Struct({
    mode: Mode,
    /** Shown above the form when the person was going somewhere else. */
    reason: Schema.optional(Schema.String),
    /** Whether the deployment sends mail, and so can reset a password. */
    mail: Schema.Boolean,
    /** Set after a reset: the new password is in place. */
    passwordChanged: Schema.Boolean,
    /**
     * The address a link named, shown filled in and not to be changed
     * here. Absent, the person types one.
     */
    fixedEmail: Schema.optional(Schema.String),
    /**
     * Whether a passkey can sign in: the deployment offers them and this
     * browser can use one.
     */
    passkeys: Schema.Boolean,
  }),
  // The fields are read when the form is submitted and never kept: a
  // password does not belong in the Model, the log or the history.
  model: Schema.Struct({
    error: Schema.NullOr(Schema.String),
    /** Why the last passkey did not sign in, shown beside its button. */
    passkeyError: Schema.NullOr(Schema.String),
  }),
  message: SignInFormMessage,
  events: SignInFormEvents,
  restore: false,
}).make({
  init: () => ({ error: null, passkeyError: null }),
  update: {
    SubmittedForm: ($, credentials) =>
      $.evolve({ error: null, passkeyError: null }).run(
        SubmitCredentials.make({ mode: $.props.mode, ...credentials }),
      ),
    FailedSignIn: ($, { message }) => $.evolve({ error: message }),
    SucceededSendCode: ($, { email, password }) =>
      $.emit(
        SignInFormEvents.RequestedStep({
          step: Step.Confirm({ email }),
          password,
        }),
      ),
    ClickedSwitchMode: ($, { mode }) =>
      $.evolve({ error: null, passkeyError: null }).emit(
        SignInFormEvents.RequestedMode({ mode }),
      ),
    ClickedForgotPassword: ($) =>
      $.emit(SignInFormEvents.RequestedStep({ step: Step.ForgotPassword() })),
    ClickedOtherAddress: ($) =>
      $.evolve({ error: null }).emit(SignInFormEvents.RequestedOtherAddress()),
    ClickedSignInWithPasskey: ($) =>
      $.props.passkeys && $.props.mode === "sign-in"
        ? $.evolve({ error: null, passkeyError: null }).run(
            SignInWithPasskey.make(),
          )
        : $.model,
    FailedPasskeySignIn: ($, { message }) =>
      $.evolve({ passkeyError: message }),
  },
  head: ({ props }) => [
    Head.title(props.mode === "sign-in" ? "Sign in" : "Create an account"),
  ],
  view: (h, model) => {
    const { reason, mode, mail, passwordChanged, fixedEmail, passkeys } =
      h.props;
    const signingUp = mode === "sign-up";
    const busy = h.isRunning(SubmitCredentials);
    const waitingForPasskey = h.isRunning(SignInWithPasskey);

    const switchTo = (other: Mode, label: string) =>
      TextButton(
        h,
        label,
        SignInFormMessage.ClickedSwitchMode({ mode: other }),
      );

    return Centered(h, {
      class: cn("max-w-96 rounded-xl border bg-card p-7 shadow-sm max-sm:p-5"),
    }).children(
      CenteredMark(h),
      // With nothing under it, the title keeps the line's space.
      CenteredTitle(h, { class: cn(reason === undefined && "mb-6") }).children(
        signingUp ? "Create your account" : "Sign in to Durablehooks",
      ),
      reason !== undefined && CenteredText(h).children(reason),
      passwordChanged &&
        !signingUp &&
        Hint(h, { class: cn("-mt-3 mb-4 text-sm text-foreground") })
          .attr("role", "status")
          .children("Your password was changed. Sign in with the new one."),
      h.form
        // A new form for each mode, so nothing typed in one is sent by
        // the other; and for a fixed address, which arrives once the way in
        // knows whether mail is sent.
        .key(`${mode}:${fixedEmail ?? ""}`)
        .class(cn("flex flex-col gap-4 text-left"))
        .on("submit", ({ entries }) =>
          SignInFormMessage.SubmittedForm({
            name: field(entries, "name"),
            email: field(entries, "email"),
            // Redacted the moment it is read, so no message carries it in
            // clear.
            password: Redacted.make(field(entries, "password")),
          }),
        )
        .children(
          signingUp &&
            Field(h, "name", "Name", { type: "text", autocomplete: "name" }),
          fixedEmail === undefined
            ? Field(h, "email", "Email", {
                type: "email",
                autocomplete: "email",
                placeholder: "you@company.com",
              })
            : // Read-only, so it is sent with the form and never typed over.
              Field(h, "email", "Email", {
                type: "email",
                autocomplete: "email",
                readonly: "",
                value: fixedEmail,
              }),
          Field(h, "password", "Password", {
            type: "password",
            autocomplete: signingUp ? "new-password" : "current-password",
            minlength: "8",
          }),
          ((mail && !signingUp) || fixedEmail !== undefined) &&
            h.div
              .key("below-email")
              .class(cn("-mt-1 flex gap-3 text-xs"))
              .children(
                fixedEmail !== undefined &&
                  TextButton(
                    h,
                    "Use a different address",
                    SignInFormMessage.ClickedOtherAddress(),
                  ),
                h.span.class(cn("flex-1")),
                mail &&
                  !signingUp &&
                  TextButton(
                    h,
                    "Forgot your password?",
                    SignInFormMessage.ClickedForgotPassword(),
                  ),
              ),
          signingUp &&
            h.p
              .class(cn("text-xs leading-relaxed text-muted-foreground"))
              .children(
                "By creating an account you agree to the ",
                h.a
                  .attrs({
                    href: "/terms",
                    target: "_blank",
                    rel: "noopener noreferrer",
                  })
                  .class(cn("underline"))
                  .children("Terms of service"),
                ". See our ",
                h.a
                  .attrs({
                    href: "/privacy",
                    target: "_blank",
                    rel: "noopener noreferrer",
                  })
                  .class(cn("underline"))
                  .children("Privacy notice"),
                ".",
              ),
          model.error !== null && Problem(h, model.error),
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
      passkeys &&
        !signingUp &&
        h.div
          .key("passkey")
          .class(cn("mt-3 flex flex-col gap-3 text-left"))
          .children(
            CenteredDivider(h, "or", { class: cn("my-1") }),
            Button(h, {
              variant: "outline",
              size: "lg",
              class: cn("w-full"),
              loading: waitingForPasskey,
              onPress: SignInFormMessage.ClickedSignInWithPasskey(),
            }).children(
              waitingForPasskey
                ? "Waiting for your passkey…"
                : "Sign in with a passkey",
            ),
            model.passkeyError !== null && Problem(h, model.passkeyError),
          ),
      CenteredNote(h).children(
        signingUp
          ? ["Already have an account? ", switchTo("sign-in", "Sign in")]
          : ["New here? ", switchTo("sign-up", "Create an account")],
      ),
    );
  },
});

export const SignInForm = SignInFormNoDeps.pipe(
  Component.provide([SubmitCredentials.layer, SignInWithPasskey.layer]),
);
