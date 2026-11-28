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
import * as Icons from "../../components/Icons.ts";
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
      h.label
        .key(name)
        .class("labelled")
        .children(
          h.span.children(label),
          h.input.class("input lg").attrs({ name, required: "", ...attrs }),
        );

    return h.main.class("signin").children(
      h.div.class("box").children(
        h.div.class("mark").children(Icons.Hook(h, 22)),
        h.h1.children(
          signingUp ? "Create your account" : "Sign in to Durablehooks",
        ),
        h.p.children(reason ?? "Webhooks on Durable Objects."),
        h.form
          // A new form for each mode, so nothing typed in one is sent by
          // the other.
          .key(mode)
          .on("submit", ({ entries }) => {
            const value = (field: string) =>
              entries.find(([name]) => name === field)?.[1] ?? "";
            return SignInPageMessage.SubmittedForm({
              name: value("name"),
              email: value("email"),
              password: Redacted.make(value("password")),
            });
          })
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
              h.p.class("error").attr("role", "alert").children(model.error),
            h.button
              .class("btn primary")
              .attr("type", "submit")
              .disabled(busy)
              .children(
                busy
                  ? signingUp
                    ? "Creating your account…"
                    : "Signing in…"
                  : signingUp
                    ? "Create account"
                    : "Sign in",
              ),
          ),
        h.small.children(
          signingUp
            ? [
                "Already have an account? ",
                h.button
                  .class("textlink")
                  .attr("type", "button")
                  .on(
                    "click",
                    SignInPageMessage.ClickedSwitchMode({ mode: "sign-in" }),
                  )
                  .children("Sign in"),
              ]
            : [
                "New here? ",
                h.button
                  .class("textlink")
                  .attr("type", "button")
                  .on(
                    "click",
                    SignInPageMessage.ClickedSwitchMode({ mode: "sign-up" }),
                  )
                  .children("Create an account"),
              ],
        ),
      ),
    );
  },
});

export const SignInPage = SignInPageNoDeps.pipe(
  Component.provide(SubmitCredentials.layer),
);
