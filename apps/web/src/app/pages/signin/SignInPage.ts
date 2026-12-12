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
 *
 * With mail, two links name an address: an invitation's
 * (`/invitations/<id>?email=`), whose screen is shown once the person is
 * in, and the sign-up an operator mailed (`/sign-up?email=`). The form
 * then has that address filled in and fixed, and an invitation's says
 * only that they were invited to a workspace (the server tells a
 * signed-out person nothing more, and nor does this). Using a different
 * address goes to the way in's own form, leaving the link behind. An
 * invitation is most often for someone with no account yet, so its form
 * starts on making one. Whether the address is fixed depends on whether
 * the deployment sends mail, so on such a link the form is not drawn until
 * that is known: drawn sooner, it would be replaced under the person's
 * hands, with whatever they had typed. An answer that cannot be read is
 * taken as no mail, and the form is the plain one.
 *
 * A code that confirms an address is sent with the password the account
 * is to have (the one given with the code is the one that counts). The
 * password just typed to sign up, or to sign in unconfirmed, is carried to
 * the code's step in the Model, as `Redacted`, for that address only:
 * never in the address, and never restored (a Model holding a `Redacted`
 * is left out of history and hydration). Where the step has none, after a
 * reload or from a link, it asks for the password itself.
 */
import { Command, Component, Router, UiSchema } from "@effect/ui";
import { Html } from "@effect/ui/html";
import { Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Mode, needsMail, Step, start } from "../../domain/WayIn.ts";
import { GetPasskeySupport } from "../../queries/GetPasskeySupport.ts";
import { GetSignInMethods } from "../../queries/GetSignInMethods.ts";
import { AppRoute } from "../../routes.ts";
import { Centered } from "#ui/centered";
import { Loading } from "#ui/state";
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
        ? AppRoute.SignUp({ search: {} })
        : AppRoute.SignIn({ search: {} });
  }
};

export const SignInPageMessage = UiSchema.TaggedEnum({
  /** The form switched between signing in and making an account. */
  RequestedMode: { mode: Mode },
  /**
   * A step asked for the next one: to a code, with the password just
   * typed, if it was.
   */
  RequestedStep: {
    step: Step,
    password: Schema.optional(Schema.Redacted(Schema.String)),
  },
  /** The form asked to use another address than the link's. */
  RequestedOtherAddress: {},
});

/** What an invitation's way in says, and nothing more. */
export const invitedReason =
  "You were invited to join a workspace. Sign up or sign in with this address.";

/**
 * The address a link names for the form, on a deployment that sends mail:
 * an invitation's, or the sign-up an operator mailed.
 */
export const fixedEmailOf = (route: AppRoute): string | undefined => {
  const email =
    route._tag === "Invitation" || route._tag === "SignUp"
      ? route.search.email?.trim()
      : undefined;
  return email === undefined || email === "" ? undefined : email;
};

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
    /**
     * The password typed for the address a code just went to, for the
     * code's step to send. Only ever `Redacted`, and only in memory.
     */
    carried: Schema.NullOr(
      Schema.Struct({
        email: Schema.String,
        password: Schema.Redacted(Schema.String),
      }),
    ),
  }),
  message: SignInPageMessage,
  queries: {
    methods: { query: GetSignInMethods, args: (_) => ({}) },
    passkeySupport: {
      query: GetPasskeySupport,
      // Asked only where the deployment offers passkeys.
      args: ({ queries }) =>
        AsyncResult.isSuccess(queries.methods) && queries.methods.value.passkeys
          ? {}
          : undefined,
    },
  },
  restore: false,
}).make({
  init: ($) => ({
    mode:
      $.props.route._tag === "SignUp" || $.props.route._tag === "Invitation"
        ? "sign-up"
        : "sign-in",
    step: start,
    carried: null,
  }),
  update: {
    RequestedMode: ($, { mode }) => $.evolve({ mode }),
    RequestedStep: ($, { step, password }) => {
      // A new password is used by signing in.
      const mode =
        step._tag === "Form" && step.passwordChanged ? "sign-in" : $.model.mode;
      const carried =
        step._tag === "Confirm" && password !== undefined
          ? { email: step.email, password }
          : step._tag === "Confirm" && $.model.carried?.email === step.email
            ? $.model.carried
            : null;
      if (!isWayIn($.props.route)) {
        return $.evolve({ mode, step, carried });
      }
      const to = addressOf(step, mode);
      // The reset is over once the password is set: Back does not return
      // to a code that has been used.
      return $.evolve({ mode, carried }).run(
        (step._tag === "Form" && step.passwordChanged
          ? Router.replace(AppRoute, to)
          : Router.push(AppRoute, to)
        ).pipe(Command.asNoop),
      );
    },
    // To the way in's own form, in the same mode: the link's address, and
    // the invitation with it, are left behind.
    RequestedOtherAddress: ($) =>
      $.evolve({ step: start, carried: null }).run(
        Router.push(AppRoute, addressOf(start, $.model.mode)).pipe(
          Command.asNoop,
        ),
      ),
  },
  view: (h, model) => {
    const { route, reason } = h.props;
    const mail = AsyncResult.isSuccess(h.queries.methods)
      ? h.queries.methods.value.mail
      : undefined;
    const asked = stepAt(route) ?? model.step;
    // A step only mail can carry waits to know whether mail is sent, and is
    // not offered where none is, nor where that could not be read: then the
    // form, as with mail off.
    if (needsMail(asked) && AsyncResult.isInitial(h.queries.methods)) {
      return Centered(h).children(Loading(h, { shape: "form" }));
    }
    const step = mail !== true && needsMail(asked) ? start : asked;
    const fixedEmail = mail === true ? fixedEmailOf(route) : undefined;
    const invited = mail === true && route._tag === "Invitation";
    const passkeys =
      AsyncResult.isSuccess(h.queries.methods) &&
      h.queries.methods.value.passkeys &&
      AsyncResult.isSuccess(h.queries.passkeySupport) &&
      h.queries.passkeySupport.value.supported;
    const shownReason = invited ? invitedReason : reason;
    const onEmit = {
      RequestedStep: ({
        step,
        password,
      }: {
        readonly step: Step;
        readonly password?: Redacted.Redacted<string> | undefined;
      }) =>
        SignInPageMessage.RequestedStep(
          password === undefined ? { step } : { step, password },
        ),
    };

    switch (step._tag) {
      case "Form":
        if (
          fixedEmailOf(route) !== undefined &&
          !AsyncResult.isSuccess(h.queries.methods) &&
          !AsyncResult.isFailure(h.queries.methods)
        ) {
          return Centered(h).children(Loading(h, { shape: "form" }));
        }
        return SignInForm(h, {
          props: {
            mode: model.mode,
            ...(shownReason === undefined ? {} : { reason: shownReason }),
            mail: mail === true,
            passwordChanged: step.passwordChanged,
            ...(fixedEmail === undefined ? {} : { fixedEmail }),
            passkeys,
          },
          onEmit: {
            ...onEmit,
            RequestedMode: ({ mode }) =>
              SignInPageMessage.RequestedMode({ mode }),
            RequestedOtherAddress: () =>
              SignInPageMessage.RequestedOtherAddress(),
          },
        });
      case "Confirm":
        return ConfirmEmailPage(h, {
          // A new address starts the step over.
          key: step.email,
          props: {
            email: step.email,
            password:
              model.carried?.email === step.email
                ? model.carried.password
                : null,
          },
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
  Component.provide([GetSignInMethods.layer, GetPasskeySupport.layer]),
);
