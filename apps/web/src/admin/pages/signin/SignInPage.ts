/**
 * The way in to the control plane: an operator's address and password. It
 * is what someone signed out sees at any address, so signing in leaves them
 * where they were going.
 *
 * There is no way to make an account here: an operator signs up on the
 * public site, like anyone, and is an operator because their address is on
 * the deployment's list. A wrong password and an address that is not an
 * operator's get one answer, by design, so this page never says who is
 * one.
 *
 * On a deployment that offers passkeys (`GET /v1/operator-sign-in`), and
 * in a browser that can use one, the page also offers "Sign in with a
 * passkey", below the password. An operator adds theirs in the
 * dashboard's Settings; here it only signs in. A passkey that is not an
 * operator's is answered by the server exactly as one it could not
 * verify, and this page says the same of both. What the browser's sheet
 * answers goes straight into the request inside the Command, never into a
 * message or the Model.
 */
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Button } from "#ui/button";
import {
  Centered,
  CenteredDivider,
  CenteredMark,
  CenteredNote,
  CenteredText,
  CenteredTitle,
} from "#ui/centered";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";
import { GetOperatorSignIn } from "../../queries/GetOperatorSignIn.ts";
import { GetPasskeySupport } from "../../queries/GetPasskeySupport.ts";
import { SessionTag } from "../../queries/tags.ts";
import {
  type PasskeyRefused,
  SignIn,
  type SignInRefused,
} from "../../services/SignIn.ts";
import { type CeremonyEnd, WebAuthn } from "../../services/WebAuthn.ts";

const Password = Schema.Redacted(Schema.String);

export const SignInPageMessage = UiSchema.TaggedEnum({
  SubmittedForm: { email: Schema.String, password: Password },
  FailedSignIn: { message: Schema.String },
  ClickedSignInWithPasskey: {},
  FailedPasskeySignIn: { message: Schema.String },
  // Success sends nothing: who is looking is asked again, and the control
  // plane shows what the person came for.
});

/** The one answer to a wrong password and to an address that is not an operator's. */
export const refused = "That email and password did not work.";

/** What the page says when the sign-in system said no. */
export const refusal = (error: SignInRefused): string => {
  if (error.status === 0) {
    return "The control plane could not be reached. Check your connection and try again.";
  }
  if (error.status === 429) {
    return "Too many tries. Wait a moment, then try again.";
  }
  if (error.status >= 500) {
    return "Signing in is not working just now. Try again in a moment.";
  }
  return refused;
};

/** A wait of so many seconds, in words. */
const wait = (seconds: number): string =>
  seconds <= 1
    ? "a second"
    : seconds < 60
      ? `${Math.ceil(seconds)} seconds`
      : Math.ceil(seconds / 60) === 1
        ? "a minute"
        : `${Math.ceil(seconds / 60)} minutes`;

/** The one answer to a passkey that did not sign an operator in. */
export const passkeyRefused =
  "That passkey did not work. Try again, or sign in with your password.";

/** What the page says when the browser's sheet ended without a passkey. */
export const sheetEnded = (end: CeremonyEnd): string => {
  switch (end) {
    // Closed, timed out, or none here: nothing alarming.
    case "cancelled":
      return "No passkey was used. If this device has none for Durablehooks, sign in with your password.";
    case "unsupported":
      return "This browser cannot sign in with a passkey. Sign in with your password.";
    case "failed":
      return "The passkey could not be used. Try again, or sign in with your password.";
  }
};

/** What the page says when the sign-in system refused a passkey. */
export const passkeyRefusal = (error: PasskeyRefused): string => {
  if (error.status === 0) {
    return "The control plane could not be reached. Check your connection and try again.";
  }
  if (error.status === 429) {
    return error.retryAfter === null || error.retryAfter <= 0
      ? "Too many tries. Wait a moment, then try again."
      : `Too many tries. Try again in ${wait(error.retryAfter)}.`;
  }
  if (error.status >= 500) {
    return "Signing in is not working just now. Try again in a moment.";
  }
  switch (error.code) {
    case "CHALLENGE_NOT_FOUND":
      return "That took too long, and the request expired. Try again.";
    case "PASSKEY_NOT_FOUND":
      return "That passkey was removed from its account, so it no longer signs in. Sign in with your password.";
    case "ACCOUNT_DISABLED":
      return "This account is disabled, so it cannot be signed in to.";
    case "EMAIL_NOT_VERIFIED":
      return "Your address is not confirmed yet. Sign in to the dashboard with your password to confirm it.";
    default:
      return passkeyRefused;
  }
};

/**
 * Signs in with a passkey: a challenge, the browser's sheet, and its
 * answer sent back, all here, so the answer is never a message.
 */
export class SignInWithPasskey extends Command.Service<SignInWithPasskey>()(
  "session/SignInWithPasskey",
  {
    success: Schema.Union([SignInPageMessage, Component.Noop]),
    invalidates: () => [SessionTag],
  },
) {
  /** The work, given the sign-in system and the browser: a test gives stand-ins. */
  static readonly layerNoDeps = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      const webAuthn = yield* WebAuthn;
      return () =>
        signIn.passkeyChallenge.pipe(
          Effect.flatMap(webAuthn.authenticate),
          Effect.flatMap(signIn.passkeySignIn),
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              SignInPageMessage.FailedPasskeySignIn({
                message:
                  error._tag === "CeremonyFailed"
                    ? sheetEnded(error.end)
                    : passkeyRefusal(error),
              }),
          }),
        );
    }),
  );

  static readonly layer = this.layerNoDeps.pipe(
    Layer.provide([SignIn.layer, WebAuthn.layer]),
  );
}

export class SubmitCredentials extends Command.Service<SubmitCredentials>()(
  "session/SubmitCredentials",
  {
    args: { email: Schema.String, password: Password },
    success: Schema.Union([SignInPageMessage, Component.Noop]),
    invalidates: () => [SessionTag],
  },
) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const signIn = yield* SignIn;
      return (credentials) =>
        signIn.signIn(credentials).pipe(
          Effect.match({
            onSuccess: () => Component.noop,
            onFailure: (error) =>
              SignInPageMessage.FailedSignIn({ message: refusal(error) }),
          }),
        );
    }),
  ).pipe(Layer.provide(SignIn.layer));
}

export const SignInPageNoDeps = Html.component({
  name: "SignInPage",
  props: Schema.Struct({}),
  // The fields are read when the form is submitted and never kept: a
  // password does not belong in the Model, the log or the history.
  model: Schema.Struct({
    error: Schema.NullOr(Schema.String),
    /** Why the last passkey did not sign in, shown beside its button. */
    passkeyError: Schema.NullOr(Schema.String),
  }),
  message: SignInPageMessage,
  restore: false,
  queries: {
    methods: { query: GetOperatorSignIn, args: () => ({}) },
    passkeySupport: {
      query: GetPasskeySupport,
      // Asked only where the deployment offers passkeys.
      args: ({ queries }) =>
        AsyncResult.isSuccess(queries.methods) && queries.methods.value.passkeys
          ? {}
          : undefined,
    },
  },
}).make({
  init: () => ({ error: null, passkeyError: null }),
  update: {
    SubmittedForm: ($, credentials) =>
      $.evolve({ error: null, passkeyError: null }).run(
        SubmitCredentials.make(credentials),
      ),
    FailedSignIn: ($, { message }) => $.evolve({ error: message }),
    ClickedSignInWithPasskey: ($) =>
      $.evolve({ error: null, passkeyError: null }).run(
        SignInWithPasskey.make(),
      ),
    FailedPasskeySignIn: ($, { message }) =>
      $.evolve({ passkeyError: message }),
  },
  head: () => [Head.title("Sign in")],
  view: (h, model) => {
    const busy = h.isRunning(SubmitCredentials);
    const waitingForPasskey = h.isRunning(SignInWithPasskey);
    const passkeys =
      AsyncResult.isSuccess(h.queries.methods) &&
      h.queries.methods.value.passkeys &&
      AsyncResult.isSuccess(h.queries.passkeySupport) &&
      h.queries.passkeySupport.value;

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

    return Centered(h).children(
      CenteredMark(h),
      h.div
        .class(cn("mb-3"))
        .children(Badge(h, { variant: "solid" }).children("Control plane")),
      CenteredTitle(h).children("Sign in to the control plane"),
      CenteredText(h).children(
        "For the people who run Durablehooks. Sign in with your own account.",
      ),
      h.form
        .class(cn("flex flex-col gap-3 text-left"))
        .on("submit", ({ entries }) => {
          const value = (field: string) =>
            entries.find(([name]) => name === field)?.[1] ?? "";
          return SignInPageMessage.SubmittedForm({
            email: value("email"),
            password: Redacted.make(value("password")),
          });
        })
        .children(
          input("email", "Email", { type: "email", autocomplete: "email" }),
          input("password", "Password", {
            type: "password",
            autocomplete: "current-password",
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
          }).children(busy ? "Signing in…" : "Sign in"),
        ),
      passkeys &&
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
              onPress: SignInPageMessage.ClickedSignInWithPasskey(),
            }).children(
              waitingForPasskey
                ? "Waiting for your passkey…"
                : "Sign in with a passkey",
            ),
            model.passkeyError !== null &&
              Hint(h, { tone: "destructive" })
                .attr("role", "alert")
                .children(model.passkeyError),
            Hint(h).children(
              "Add a passkey in the dashboard, under Settings, then Passkeys.",
            ),
          ),
      CenteredNote(h).children(
        "This is not the dashboard. Only an operator's account can sign in here, and everything done here is recorded in the operator log.",
      ),
    );
  },
});

export const SignInPage = SignInPageNoDeps.pipe(
  Component.provide([
    SubmitCredentials.layer,
    SignInWithPasskey.layer,
    GetOperatorSignIn.layer,
    GetPasskeySupport.layer,
  ]),
);
