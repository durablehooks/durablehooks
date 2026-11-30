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
 */
import { Command, Component, Head, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Effect, Layer, Redacted, Schema } from "effect";
import { cn } from "#lib/cn";
import { Badge } from "#ui/badge";
import { Button } from "#ui/button";
import {
  Centered,
  CenteredMark,
  CenteredNote,
  CenteredText,
  CenteredTitle,
} from "#ui/centered";
import { inputVariants } from "#ui/input";
import { Hint, Label } from "#ui/label";
import { SessionTag } from "../../queries/tags.ts";
import { SignIn, type SignInRefused } from "../../services/SignIn.ts";

const Password = Schema.Redacted(Schema.String);

export const SignInPageMessage = UiSchema.TaggedEnum({
  SubmittedForm: { email: Schema.String, password: Password },
  FailedSignIn: { message: Schema.String },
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
  model: Schema.Struct({ error: Schema.NullOr(Schema.String) }),
  message: SignInPageMessage,
  restore: false,
}).make({
  init: () => ({ error: null }),
  update: {
    SubmittedForm: ($, credentials) =>
      $.evolve({ error: null }).run(SubmitCredentials.make(credentials)),
    FailedSignIn: ($, { message }) => $.evolve({ error: message }),
  },
  head: () => [Head.title("Sign in")],
  view: (h, model) => {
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
      CenteredNote(h).children(
        "This is not the dashboard. Only an operator's account can sign in here, and everything done here is recorded in the operator log.",
      ),
    );
  },
});

export const SignInPage = SignInPageNoDeps.pipe(
  Component.provide(SubmitCredentials.layer),
);
