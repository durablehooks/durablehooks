/**
 * The way in: what a signed-out person sees at any address. It is one
 * screen at a time of a few steps (`domain/WayIn.ts`): the form that signs
 * in or makes an account (`SignInForm.ts`), and, on a deployment that sends
 * mail, the code that confirms an address (`confirm/`), asking for a code
 * to set a new password (`forgot-password/`), and the code with the new
 * password (`reset-password/`). Each step is a component of its own, which
 * asks this one for the next step; this one decides where that is.
 *
 * It asks how the deployment signs people in (`GetSignInMethods`) and
 * offers what only mail can do only when the answer says it sends mail.
 * Without mail the way in is the form alone, as it always was.
 *
 * Signing in leaves a person where they were going. So on an address that
 * is not the way in's own, such as `/device` with a code from `dh login`,
 * the address is left as it is and the step is this screen's own: once
 * they are in, the dashboard shows what they came for. On the way in's own
 * addresses (`/`, `/sign-in`, `/sign-up` and each step's), each step has
 * an address, so a reload keeps it: the address a code went to may be in
 * it, a code or a password never. Switching between signing in and making
 * an account does not change the address either way.
 */
import { Command, Component, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Mode, needsMail, Step, start } from "../../domain/WayIn.ts";
import { GetSignInMethods } from "../../queries/GetSignInMethods.ts";
import { AppRoute } from "../../routes.ts";
import { ConfirmEmailPage } from "./confirm/ConfirmEmailPage.ts";
import { ForgotPasswordPage } from "./forgot-password/ForgotPasswordPage.ts";
import { ResetPasswordPage } from "./reset-password/ResetPasswordPage.ts";
import { SignInForm } from "./SignInForm.ts";

/** The way in's own addresses, which each name a step. */
type WayInRoute = Extract<
  AppRoute,
  {
    readonly _tag:
      | "Home"
      | "SignIn"
      | "SignUp"
      | "ConfirmEmail"
      | "ForgotPassword"
      | "ResetPassword";
  }
>;

const isWayIn = (route: AppRoute): route is WayInRoute =>
  route._tag === "Home" ||
  route._tag === "SignIn" ||
  route._tag === "SignUp" ||
  route._tag === "ConfirmEmail" ||
  route._tag === "ForgotPassword" ||
  route._tag === "ResetPassword";

/**
 * The step an address names, or `undefined` for an address that is not
 * the way in's. A step's address that lacks the address its code went to
 * is the step before it.
 */
export const stepAt = (route: AppRoute): Step | undefined => {
  if (!isWayIn(route)) return undefined;
  switch (route._tag) {
    case "ConfirmEmail":
      return route.search.email === undefined || route.search.email === ""
        ? start
        : Step.Confirm({ email: route.search.email });
    case "ForgotPassword":
      return Step.ForgotPassword();
    case "ResetPassword":
      return route.search.email === undefined || route.search.email === ""
        ? Step.ForgotPassword()
        : Step.ResetPassword({ email: route.search.email });
    case "SignIn":
      return Step.Form({
        passwordChanged: route.search.password === "changed",
      });
    case "Home":
    case "SignUp":
      return start;
  }
};

/** The address of a step, with the form in `mode`. */
export const addressOf = (step: Step, mode: Mode): AppRoute => {
  switch (step._tag) {
    case "Confirm":
      return AppRoute.ConfirmEmail({ search: { email: step.email } });
    case "ForgotPassword":
      return AppRoute.ForgotPassword();
    case "ResetPassword":
      return AppRoute.ResetPassword({ search: { email: step.email } });
    case "Form":
      if (step.passwordChanged) {
        return AppRoute.SignIn({ search: { password: "changed" } });
      }
      return mode === "sign-up"
        ? AppRoute.SignUp()
        : AppRoute.SignIn({ search: {} });
  }
};

export const SignInPageMessage = UiSchema.TaggedEnum({
  /** The form switched between signing in and making an account. */
  RequestedMode: { mode: Mode },
  /** A step asked for the next one. */
  RequestedStep: { step: Step },
});

export const SignInPageNoDeps = Html.component({
  name: "SignInPage",
  props: Schema.Struct({
    /** Where the person was going, or the way in's own address. */
    route: AppRoute,
    /** Shown above the form when the person was going somewhere else. */
    reason: Schema.optional(Schema.String),
  }),
  model: Schema.Struct({
    mode: Mode,
    /**
     * The step, while the address is not the way in's own. On its own
     * addresses the address says.
     */
    step: Step,
  }),
  message: SignInPageMessage,
  queries: { methods: { query: GetSignInMethods, args: () => ({}) } },
  restore: false,
}).make({
  init: ($) => ({
    mode: $.props.route._tag === "SignUp" ? "sign-up" : "sign-in",
    step: start,
  }),
  update: {
    RequestedMode: ($, { mode }) => $.evolve({ mode }),
    RequestedStep: ($, { step }) => {
      // A new password is used by signing in.
      const mode =
        step._tag === "Form" && step.passwordChanged ? "sign-in" : $.model.mode;
      if (!isWayIn($.props.route)) {
        return $.evolve({ mode, step });
      }
      const to = addressOf(step, mode);
      // The reset is over once the password is set: Back does not return
      // to a code that has been used.
      return $.evolve({ mode }).run(
        (step._tag === "Form" && step.passwordChanged
          ? Router.replace(AppRoute, to)
          : Router.push(AppRoute, to)
        ).pipe(Command.asNoop),
      );
    },
  },
  view: (h, model) => {
    const { route, reason } = h.props;
    const mail = AsyncResult.isSuccess(h.queries.methods)
      ? h.queries.methods.value.mail
      : undefined;
    const asked = stepAt(route) ?? model.step;
    // A step only mail can carry is not offered where none is sent.
    const step = mail === false && needsMail(asked) ? start : asked;
    const onEmit = {
      RequestedStep: ({ step }: { readonly step: Step }) =>
        SignInPageMessage.RequestedStep({ step }),
    };

    switch (step._tag) {
      case "Form":
        return SignInForm(h, {
          props: {
            mode: model.mode,
            ...(reason === undefined ? {} : { reason }),
            mail: mail === true,
            passwordChanged: step.passwordChanged,
          },
          onEmit: {
            ...onEmit,
            RequestedMode: ({ mode }) =>
              SignInPageMessage.RequestedMode({ mode }),
          },
        });
      case "Confirm":
        return ConfirmEmailPage(h, {
          // A new address starts the step over.
          key: step.email,
          props: { email: step.email },
          onEmit,
        });
      case "ForgotPassword":
        return ForgotPasswordPage(h, { props: {}, onEmit });
      case "ResetPassword":
        return ResetPasswordPage(h, {
          key: step.email,
          props: { email: step.email },
          onEmit,
        });
    }
  },
});

export const SignInPage = SignInPageNoDeps.pipe(
  Component.provide(GetSignInMethods.layer),
);
