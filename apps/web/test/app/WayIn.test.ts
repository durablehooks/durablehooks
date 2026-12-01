/**
 * The way in: the form that signs in or makes an account, and, on a
 * deployment that sends mail, the code that confirms an address, asking
 * for a code to set a new password, and the code with the new password.
 * Each screen is sent what a person would do and asked what it shows and
 * what it asks for; the way in itself is asked which screen an address or
 * a step's request leads to; each Command is run against a stand-in for
 * the sign-in system, with each of its answers.
 *
 * With mail off the way in is the form alone, exactly as it was: no link
 * to reset a password, and no step that only mail can carry.
 */
import { describe, expect, test } from "bun:test";
import { SignInMethods } from "@durablehooks/api/Api";
import { it } from "@durablehooks/testing/it";
import { Component, Router } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Scene, Story } from "@effect/ui/testing";
import { Effect, Layer, Option, Redacted } from "effect";
import {
  codeRefusal,
  codeTriesUsed,
  common,
  sentAgain,
  Step,
  start,
  tooMany,
  wait,
} from "../../src/app/domain/WayIn.ts";
import {
  ConfirmEmail,
  ConfirmEmailPage,
  ConfirmEmailPageEvents,
  ConfirmEmailPageMessage,
  ConfirmEmailPageNoDeps,
  SendConfirmation,
} from "../../src/app/pages/signin/confirm/ConfirmEmailPage.ts";
import {
  ForgotPasswordPage,
  ForgotPasswordPageEvents,
  ForgotPasswordPageMessage,
  ForgotPasswordPageNoDeps,
  RequestReset,
} from "../../src/app/pages/signin/forgot-password/ForgotPasswordPage.ts";
import {
  ResetPassword,
  ResetPasswordPage,
  ResetPasswordPageEvents,
  ResetPasswordPageMessage,
  ResetPasswordPageNoDeps,
  SendReset,
} from "../../src/app/pages/signin/reset-password/ResetPasswordPage.ts";
import {
  SignInForm,
  SignInFormEvents,
  SignInFormMessage,
  SignInFormNoDeps,
  SubmitCredentials,
} from "../../src/app/pages/signin/SignInForm.ts";
import {
  addressOf,
  SignInPageMessage,
  SignInPageNoDeps,
  stepAt,
} from "../../src/app/pages/signin/SignInPage.ts";
import { AppRoute } from "../../src/app/routes.ts";
import { Failure } from "../../src/app/services/Failure.ts";
import { SignIn, SignInRefused } from "../../src/app/services/SignIn.ts";
import { environmentId } from "./fixtures.ts";

const email = "mara@acme.test";
const mailOn = new SignInMethods({ mail: true, passkeys: false });
const mailOff = new SignInMethods({ mail: false, passkeys: false });

const refused = (
  status: number,
  code: string | null = null,
  retryAfter: number | null = null,
  message: string | null = null,
) => new SignInRefused({ status, code, message, retryAfter });

describe("the way in's words", () => {
  test("a wait is said as a person would say it", () => {
    expect(wait(1)).toBe("a second");
    expect(wait(42)).toBe("42 seconds");
    expect(wait(60)).toBe("a minute");
    expect(wait(61)).toBe("2 minutes");
    expect(tooMany(null)).toBe(
      "Too many tries. Wait a moment, then try again.",
    );
    expect(tooMany(30)).toBe("Too many tries. Try again in 30 seconds.");
  });

  test("says what each refusal of a code means", () => {
    expect(codeRefusal(refused(400, "INVALID_OTP"))).toMatch(
      /^That code is not the one we sent/,
    );
    expect(codeRefusal(refused(400, "OTP_EXPIRED"))).toMatch(
      /expired: a code works for 10 minutes. Send a new one/,
    );
    expect(codeRefusal(refused(403, "TOO_MANY_ATTEMPTS"))).toMatch(
      /entered wrong three times, so it no longer works. Send a new one/,
    );
    expect(codeRefusal(refused(403, "ACCOUNT_DISABLED"))).toMatch(
      /this account is disabled/,
    );
    expect(codeRefusal(refused(503, "MAIL_NOT_SENT", 1))).toBe(
      "The mail with your code could not be sent. Try again in a moment.",
    );
    expect(codeRefusal(refused(429, null, 42))).toBe(
      "Too many tries. Try again in 42 seconds.",
    );
    // The address had its fifteen tries for the hour, whoever made them.
    expect(codeRefusal(refused(429, "TOO_MANY_CODE_TRIES", 2400))).toBe(
      "Too many codes have been tried for this address in the last hour, so none can be checked for now. Try again in 40 minutes, with the code in your newest mail, or send a new one if it has expired.",
    );
    expect(codeRefusal(refused(429, "TOO_MANY_CODE_TRIES"))).toMatch(
      /^Too many codes have been tried for this address in the last hour, so none can be checked for now. Try again later,/,
    );
    expect(codeRefusal(refused(0))).toMatch(/could not be reached/);
    expect(codeRefusal(refused(400, "PASSWORD_TOO_SHORT"))).toMatch(
      /at least 8 characters/,
    );
    // Anything else in the sign-in system's own words.
    expect(codeRefusal(refused(400, "ODD", null, "Something odd."))).toBe(
      "Something odd.",
    );
    expect(common(refused(401, "INVALID_EMAIL_OR_PASSWORD"))).toBeUndefined();
  });

  test("asking again never promises a mail", () => {
    expect(sentAgain(email)).toBe(
      `If a code can be sent, it is on its way to ${email}. Mail can take a minute, so wait that long before asking again.`,
    );
  });
});

describe("the way in's addresses", () => {
  test("each step has an address on the way in's own, and comes back from it", () => {
    for (const step of [
      Step.Confirm({ email }),
      Step.ForgotPassword(),
      Step.ResetPassword({ email }),
      Step.Form({ passwordChanged: true }),
      start,
    ]) {
      expect(stepAt(addressOf(step, "sign-in"))).toEqual(step);
    }
    expect(addressOf(start, "sign-up")).toEqual(
      AppRoute.SignUp({ search: {} }),
    );
    expect(AppRoute.print(addressOf(Step.Confirm({ email }), "sign-in"))).toBe(
      "/sign-in/confirm?email=mara%40acme.test",
    );
  });

  test("a step's address without the address its code went to is the step before", () => {
    expect(stepAt(AppRoute.ConfirmEmail({ search: {} }))).toEqual(start);
    expect(stepAt(AppRoute.ResetPassword({ search: {} }))).toEqual(
      Step.ForgotPassword(),
    );
  });

  test("any other address is where the person was going, and names no step", () => {
    expect(
      stepAt(AppRoute.Device({ search: { user_code: "ABCDEFGH" } })),
    ).toBeUndefined();
    expect(
      stepAt(AppRoute.Overview({ params: { environmentId }, search: {} })),
    ).toBeUndefined();
  });
});

describe("SignInPage", () => {
  const open = (route: AppRoute, reason?: string) =>
    HtmlScene.make(SignInPageNoDeps, {
      route,
      ...(reason === undefined ? {} : { reason }),
    });

  it.effect("with mail off, is the form alone, as it always was", () =>
    Effect.gen(function* () {
      const s = yield* open(AppRoute.SignIn({ search: {} }));
      s.loaded("methods", mailOff);
      expect(Scene.children(s.view, SignInForm)[0]?.props).toEqual({
        mode: "sign-in",
        mail: false,
        passwordChanged: false,
        passkeys: false,
      });

      // A step only mail can carry is not offered, whatever the address.
      for (const route of [
        AppRoute.ConfirmEmail({ search: { email } }),
        AppRoute.ForgotPassword(),
        AppRoute.ResetPassword({ search: { email } }),
      ]) {
        const other = yield* open(route);
        other.loaded("methods", mailOff);
        expect(Scene.children(other.view, SignInForm)).toHaveLength(1);
        expect(Scene.children(other.view, ConfirmEmailPage)).toEqual([]);
        expect(Scene.children(other.view, ForgotPasswordPage)).toEqual([]);
        expect(Scene.children(other.view, ResetPasswordPage)).toEqual([]);
      }
    }),
  );

  it.effect(
    "on a step only mail can carry, waits for the answer, and shows the form if it could not be read",
    () =>
      Effect.gen(function* () {
        for (const route of [
          AppRoute.ConfirmEmail({ search: { email } }),
          AppRoute.ForgotPassword(),
          AppRoute.ResetPassword({ search: { email } }),
        ]) {
          const pending = yield* open(route);
          pending.keepPending("methods");
          pending.expect(Locator.attr("data-slot", "loading")).toExist();
          expect(Scene.children(pending.view, SignInForm)).toEqual([]);
          expect(Scene.children(pending.view, ConfirmEmailPage)).toEqual([]);
          expect(Scene.children(pending.view, ForgotPasswordPage)).toEqual([]);
          expect(Scene.children(pending.view, ResetPasswordPage)).toEqual([]);

          const failed = yield* open(route);
          failed.loadFailed(
            "methods",
            new Failure({
              reason: "unreachable",
              message: "Nothing answered.",
            }),
          );
          expect(Scene.children(failed.view, SignInForm)[0]?.props).toEqual({
            mode: "sign-in",
            mail: false,
            passwordChanged: false,
            passkeys: false,
          });
          expect(Scene.children(failed.view, ConfirmEmailPage)).toEqual([]);
          expect(Scene.children(failed.view, ForgotPasswordPage)).toEqual([]);
          expect(Scene.children(failed.view, ResetPasswordPage)).toEqual([]);
        }
      }),
  );

  it.effect(
    "with mail on, offers a reset, and shows the step its address names",
    () =>
      Effect.gen(function* () {
        const s = yield* open(AppRoute.SignUp({ search: {} }));
        s.loaded("methods", mailOn);
        expect(Scene.children(s.view, SignInForm)[0]?.props).toEqual({
          mode: "sign-up",
          mail: true,
          passwordChanged: false,
          passkeys: false,
        });

        const confirm = yield* open(
          AppRoute.ConfirmEmail({ search: { email } }),
        );
        confirm.loaded("methods", mailOn);
        // Reached by its address, the step has no password: it asks.
        expect(
          Scene.children(confirm.view, ConfirmEmailPage)[0]?.props,
        ).toEqual({ email, password: null });

        const reset = yield* open(
          AppRoute.ResetPassword({ search: { email } }),
        );
        reset.loaded("methods", mailOn);
        expect(Scene.children(reset.view, ResetPasswordPage)[0]?.props).toEqual(
          {
            email,
          },
        );

        const changed = yield* open(
          AppRoute.SignIn({ search: { password: "changed" } }),
        );
        changed.loaded("methods", mailOn);
        expect(
          Scene.children(changed.view, SignInForm)[0]?.props,
        ).toMatchObject({ passwordChanged: true });
      }),
  );

  it.effect("on its own addresses, moves the address with each step", () =>
    Effect.gen(function* () {
      const s = yield* open(AppRoute.SignUp({ search: {} }));
      s.loaded("methods", mailOn);

      s.childEmit(
        SignInForm,
        SignInFormEvents.RequestedStep({ step: Step.Confirm({ email }) }),
      ).expectExact(Router.Push);
      expect(s.pending[0]?.command.args).toEqual({
        route: AppRoute.ConfirmEmail({ search: { email } }),
      });
      s.resolve(Router.Push, "navigated");
    }),
  );

  it.effect(
    "after a reset, replaces the address with the form's, saying the password changed",
    () =>
      Effect.gen(function* () {
        const s = yield* open(AppRoute.ResetPassword({ search: { email } }));
        s.loaded("methods", mailOn);

        s.childEmit(
          ResetPasswordPage,
          email,
          ResetPasswordPageEvents.RequestedStep({
            step: Step.Form({ passwordChanged: true }),
          }),
        ).expectExact(Router.Replace);
        expect(s.pending[0]?.command.args).toEqual({
          route: AppRoute.SignIn({ search: { password: "changed" } }),
        });
        s.resolve(Router.Replace, "navigated");
      }),
  );

  it.effect(
    "anywhere else, keeps the address, so once in they are where they were going",
    () =>
      Effect.gen(function* () {
        const device = AppRoute.Device({ search: { user_code: "ABCDEFGH" } });
        const s = yield* Story.make(SignInPageNoDeps, {
          route: device,
          reason: "Sign in to approve the code from your terminal.",
        });
        s.loaded("methods", mailOn);
        s.send(SignInPageMessage.RequestedMode({ mode: "sign-up" }));
        s.send(
          SignInPageMessage.RequestedStep({ step: Step.Confirm({ email }) }),
        ).expectNone();
        expect(s.model).toEqual({
          mode: "sign-up",
          step: Step.Confirm({ email }),
          carried: null,
        });

        // Back to the form, it is the one they left.
        s.send(SignInPageMessage.RequestedStep({ step: start })).expectNone();
        expect(s.model).toEqual({
          mode: "sign-up",
          step: start,
          carried: null,
        });
      }),
  );

  it.effect("shows the code's step anywhere else, from what it holds", () =>
    Effect.gen(function* () {
      const s = yield* open(
        AppRoute.Device({ search: { user_code: "ABCDEFGH" } }),
        "Sign in to approve the code from your terminal.",
      );
      s.loaded("methods", mailOn);
      expect(Scene.children(s.view, SignInForm)[0]?.props).toMatchObject({
        reason: "Sign in to approve the code from your terminal.",
      });

      const typed = Redacted.make("correct-horse");
      s.childEmit(
        SignInForm,
        SignInFormEvents.RequestedStep({
          step: Step.Confirm({ email }),
          password: typed,
        }),
      ).expectNone();
      // The password just typed goes to the code's step, redacted.
      expect(Scene.children(s.view, ConfirmEmailPage)[0]?.props).toEqual({
        email,
        password: typed,
      });
    }),
  );
});

describe("SignInForm", () => {
  const props = {
    mode: "sign-in" as const,
    mail: false,
    passwordChanged: false,
    passkeys: false,
  };
  const credentials = {
    name: "",
    email,
    password: Redacted.make("correct-horse"),
  };

  it.effect(
    "sends what was typed, the password redacted, and says so when it is refused",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(SignInFormNoDeps, props);
        story
          .send(SignInFormMessage.SubmittedForm(credentials))
          .expectExact(SubmitCredentials);
        const args = story.pending[0]?.command.args as {
          readonly password: unknown;
        };
        expect(args).toMatchObject({ mode: "sign-in", email });
        expect(Redacted.isRedacted(args.password)).toBe(true);
        story.resolve(
          SubmitCredentials,
          SignInFormMessage.FailedSignIn({
            message: "That email and password did not work.",
          }),
        );

        expect(story.model).toEqual({
          error: "That email and password did not work.",
          passkeyError: null,
        });
      }),
  );

  it.effect("asks for the code's step when a code went to the address", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SignInFormNoDeps, {
        ...props,
        mode: "sign-up",
      });
      story
        .send(SignInFormMessage.SubmittedForm(credentials))
        .expectExact(SubmitCredentials);
      story
        .resolve(
          SubmitCredentials,
          SignInFormMessage.SucceededSendCode({
            email,
            password: credentials.password,
          }),
        )
        .emitted(
          SignInFormEvents.RequestedStep({
            step: Step.Confirm({ email }),
            password: credentials.password,
          }),
        );
    }),
  );

  it.effect(
    "asks for a name only when making an account, and for the other form when switched",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignInFormNoDeps, {
          ...props,
          reason: "Sign in to approve the code from your terminal.",
        });
        s.expect(HtmlLocator.label("Name")).toBeAbsent();
        s.expect(
          Locator.text("Sign in to approve the code from your terminal."),
        ).toExist();
        s.click(HtmlLocator.role("button", { name: "Create an account" }));
        s.emitted(SignInFormEvents.RequestedMode({ mode: "sign-up" }));

        const up = yield* HtmlScene.make(SignInFormNoDeps, {
          ...props,
          mode: "sign-up",
        });
        up.expect(HtmlLocator.label("Name")).toExist();
        up.expect(Locator.text("Create your account")).toExist();
      }),
  );

  it.effect("with mail off, offers no reset", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignInFormNoDeps, props);
      s.expect(
        HtmlLocator.role("button", { name: "Forgot your password?" }),
      ).toBeAbsent();
    }),
  );

  it.effect(
    "with mail on, offers a reset, and says when the password was changed",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignInFormNoDeps, {
          ...props,
          mail: true,
          passwordChanged: true,
        });
        s.expect(HtmlLocator.role("status")).toHaveText(
          "Your password was changed. Sign in with the new one.",
        );
        s.click(HtmlLocator.role("button", { name: "Forgot your password?" }));
        s.emitted(
          SignInFormEvents.RequestedStep({ step: Step.ForgotPassword() }),
        );

        // Making an account has no password to forget.
        const up = yield* HtmlScene.make(SignInFormNoDeps, {
          ...props,
          mode: "sign-up",
          mail: true,
        });
        up.expect(
          HtmlLocator.role("button", { name: "Forgot your password?" }),
        ).toBeAbsent();
      }),
  );
});

describe("ConfirmEmailPage", () => {
  const typed = Redacted.make("correct-horse");

  it.effect(
    "without a password from the way in, asks for the one the account will have, and sends it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmEmailPageNoDeps, {
          email,
          password: null,
        });
        s.expect(HtmlLocator.label("Your account's password")).toHaveAttribute(
          "type",
          "password",
        );
        s.expect(
          Locator.text(
            "Whoever confirms the address chooses its password. If you already chose one, enter it again.",
          ),
        ).toExist();

        const story = yield* Story.make(ConfirmEmailPageNoDeps, {
          email,
          password: null,
        });
        const chosen = Redacted.make("chosen at the code");
        story
          .send(
            ConfirmEmailPageMessage.SubmittedCode({
              code: Redacted.make("123456"),
              password: chosen,
            }),
          )
          .expectExact(ConfirmEmail);
        expect(
          (story.pending[0]?.command.args as { readonly password: unknown })
            .password,
        ).toBe(chosen);
        story.resolve(ConfirmEmail, Component.noop);
      }),
  );

  it.effect("with a password from the way in, asks for none", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConfirmEmailPageNoDeps, {
        email,
        password: typed,
      });
      s.expect(HtmlLocator.label("Your account's password")).toBeAbsent();
      s.expect(
        Locator.text(
          ". Enter it to confirm your address and sign in with the password you just entered.",
        ),
      ).toExist();
    }),
  );

  it.effect("says where the code went, and takes it on the number pad", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConfirmEmailPageNoDeps, {
        email,
        password: typed,
      });
      s.expect(
        HtmlLocator.role("heading", { name: "Check your email" }),
      ).toExist();
      s.expect(Locator.text(email)).toExist();
      const code = HtmlLocator.label("Code");
      s.expect(code).toHaveAttribute("inputmode", "numeric");
      s.expect(code).toHaveAttribute("autocomplete", "one-time-code");
    }),
  );

  it.effect("sends the code redacted, and says what a refusal means", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(ConfirmEmailPageNoDeps, {
        email,
        password: typed,
      });
      story
        .send(
          ConfirmEmailPageMessage.SubmittedCode({
            code: Redacted.make("123456"),
          }),
        )
        .expectExact(ConfirmEmail);
      const args = story.pending[0]?.command.args as {
        readonly email: string;
        readonly code: unknown;
        readonly password: unknown;
      };
      expect(args.email).toBe(email);
      expect(Redacted.isRedacted(args.code)).toBe(true);
      // The password the way in carried, as it was given.
      expect(args.password).toBe(typed);
      const wrong = codeRefusal(refused(400, "INVALID_OTP"));
      story.resolve(
        ConfirmEmail,
        ConfirmEmailPageMessage.FailedConfirmEmail({ message: wrong }),
      );
      expect(story.model).toEqual({ error: wrong, sentAgain: false });
    }),
  );

  it.effect(
    "asks for the code again, and says where it went without promising it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmEmailPageNoDeps, {
          email,
          password: typed,
        });
        s.click(
          HtmlLocator.role("button", { name: "Send the code again" }),
        ).expectExact(SendConfirmation);
        expect(s.pending[0]?.command.args).toEqual({ email });
        s.resolve(
          SendConfirmation,
          ConfirmEmailPageMessage.SucceededSendConfirmation(),
        );
        s.expect(HtmlLocator.role("status")).toHaveText(sentAgain(email));
      }),
  );

  it.effect(
    "shows a refusal, and a code voided by three wrong tries says to send another",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ConfirmEmailPageNoDeps, {
          email,
          password: typed,
        });
        s.submit(HtmlLocator.label("Code")).expectExact(ConfirmEmail);
        s.resolve(
          ConfirmEmail,
          ConfirmEmailPageMessage.FailedConfirmEmail({
            message: codeRefusal(refused(403, "TOO_MANY_ATTEMPTS")),
          }),
        );
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "That code was entered wrong three times, so it no longer works. Send a new one below.",
        );
        s.expect(
          HtmlLocator.role("button", { name: "Send the code again" }),
        ).toExist();
      }),
  );

  it.effect("goes back to use a different address", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ConfirmEmailPageNoDeps, {
        email,
        password: typed,
      });
      s.click(HtmlLocator.role("button", { name: "Use a different one" }));
      s.emitted(
        ConfirmEmailPageEvents.RequestedStep({
          step: Step.Form({ passwordChanged: false }),
        }),
      );
    }),
  );
});

describe("ForgotPasswordPage", () => {
  it.effect(
    "asks for the address, and moves on to the code whatever the answer",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(ForgotPasswordPageNoDeps, {});
        story
          .send(
            ForgotPasswordPageMessage.SubmittedEmail({ email: ` ${email} ` }),
          )
          .expectExact(RequestReset);
        expect(story.pending[0]?.command.args).toEqual({ email });
        story
          .resolve(
            RequestReset,
            ForgotPasswordPageMessage.SucceededRequestReset({ email }),
          )
          .emitted(
            ForgotPasswordPageEvents.RequestedStep({
              step: Step.ResetPassword({ email }),
            }),
          );
      }),
  );

  it.effect(
    "says when the mail could not be sent, and goes back to sign in",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(ForgotPasswordPageNoDeps, {});
        s.expect(
          HtmlLocator.role("heading", { name: "Reset your password" }),
        ).toExist();
        s.given({ error: codeRefusal(refused(503, "MAIL_NOT_SENT")) });
        s.expect(HtmlLocator.role("alert")).toHaveText(
          "The mail with your code could not be sent. Try again in a moment.",
        );
        s.click(HtmlLocator.role("button", { name: "Back to sign in" }));
        s.emitted(
          ForgotPasswordPageEvents.RequestedStep({
            step: Step.Form({ passwordChanged: false }),
          }),
        );
      }),
  );
});

describe("ResetPasswordPage", () => {
  it.effect("says the same whether or not there is an account", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ResetPasswordPageNoDeps, { email });
      s.expect(
        Locator.text(
          `If there is an account for ${email}, a code is on its way to it. Enter the code and a new password.`,
        ),
      ).toExist();
      s.expect(HtmlLocator.label("Code")).toHaveAttribute(
        "autocomplete",
        "one-time-code",
      );
      s.expect(HtmlLocator.label("New password")).toHaveAttribute(
        "autocomplete",
        "new-password",
      );
    }),
  );

  it.effect(
    "sends the code and the password redacted, then asks for the form",
    () =>
      Effect.gen(function* () {
        const story = yield* Story.make(ResetPasswordPageNoDeps, { email });
        story
          .send(
            ResetPasswordPageMessage.SubmittedReset({
              code: Redacted.make("123456"),
              password: Redacted.make("a new password"),
            }),
          )
          .expectExact(ResetPassword);
        const args = story.pending[0]?.command.args as {
          readonly code: unknown;
          readonly password: unknown;
        };
        expect(Redacted.isRedacted(args.code)).toBe(true);
        expect(Redacted.isRedacted(args.password)).toBe(true);
        story
          .resolve(
            ResetPassword,
            ResetPasswordPageMessage.SucceededResetPassword(),
          )
          .emitted(
            ResetPasswordPageEvents.RequestedStep({
              step: Step.Form({ passwordChanged: true }),
            }),
          );
      }),
  );

  it.effect("asks for the code again, and shows why a code was refused", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ResetPasswordPageNoDeps, { email });
      s.click(
        HtmlLocator.role("button", { name: "Send the code again" }),
      ).expectExact(SendReset);
      s.resolve(SendReset, ResetPasswordPageMessage.SucceededSendReset());
      s.expect(HtmlLocator.role("status")).toHaveText(sentAgain(email));

      s.submit(HtmlLocator.label("Code")).expectExact(ResetPassword);
      s.resolve(
        ResetPassword,
        ResetPasswordPageMessage.FailedResetPassword({
          message: codeRefusal(refused(400, "OTP_EXPIRED")),
        }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(
        "That code has expired: a code works for 10 minutes. Send a new one below.",
      );
      s.click(HtmlLocator.role("button", { name: "Use a different one" }));
      s.emitted(
        ResetPasswordPageEvents.RequestedStep({ step: Step.ForgotPassword() }),
      );
    }),
  );
});

describe("the way in's Commands", () => {
  const unused = Effect.die("not used by this test");
  /** The sign-in system, answering as each test says. */
  const signIn = (answers: Partial<SignIn["Service"]>) =>
    Layer.succeed(
      SignIn,
      SignIn.of({
        session: Effect.succeed(Option.none()),
        signIn: () => unused,
        signUp: () => unused,
        signOut: unused,
        deviceCode: () => unused,
        decide: () => unused,
        confirmEmail: () => unused,
        sendConfirmation: () => unused,
        requestPasswordReset: () => unused,
        resetPassword: () => unused,
        passkeyChallenge: unused,
        passkeySignIn: () => unused,
        passkeyOptions: unused,
        addPasskey: () => unused,
        passkeys: unused,
        renamePasskey: () => unused,
        removePasskey: () => unused,
        ...answers,
      }),
    );
  const password = Redacted.make("correct-horse");
  const submit = (mode: "sign-in" | "sign-up") =>
    SubmitCredentials.make({ mode, name: "Mara", email, password }).effect;

  it.effect(
    "a sign-up with mail on, or a sign-in unconfirmed, goes on to the code",
    () =>
      Effect.gen(function* () {
        expect(
          yield* submit("sign-up").pipe(
            Effect.provide(
              SubmitCredentials.layerNoDeps.pipe(
                Layer.provide(
                  signIn({ signUp: () => Effect.succeed("confirm") }),
                ),
              ),
            ),
          ),
        ).toEqual(SignInFormMessage.SucceededSendCode({ email, password }));

        expect(
          yield* submit("sign-in").pipe(
            Effect.provide(
              SubmitCredentials.layerNoDeps.pipe(
                Layer.provide(
                  signIn({
                    signIn: () =>
                      Effect.fail(refused(403, "EMAIL_NOT_VERIFIED")),
                  }),
                ),
              ),
            ),
          ),
        ).toEqual(SignInFormMessage.SucceededSendCode({ email, password }));
      }),
  );

  it.effect("a sign-in refused says why, and when to try again", () =>
    Effect.gen(function* () {
      const refusedWith = (error: SignInRefused) =>
        submit("sign-in").pipe(
          Effect.provide(
            SubmitCredentials.layerNoDeps.pipe(
              Layer.provide(signIn({ signIn: () => Effect.fail(error) })),
            ),
          ),
        );
      expect(yield* refusedWith(refused(429, null, 30))).toEqual(
        SignInFormMessage.FailedSignIn({
          message: "Too many tries. Try again in 30 seconds.",
        }),
      );
      expect(yield* refusedWith(refused(503, "MAIL_NOT_SENT", 1))).toEqual(
        SignInFormMessage.FailedSignIn({
          message:
            "Your address is not confirmed yet, and the mail with a code to confirm it could not be sent. Try again in a moment.",
        }),
      );
      expect(
        yield* refusedWith(
          refused(403, "ACCOUNT_DISABLED", null, "This account is disabled."),
        ),
      ).toEqual(
        SignInFormMessage.FailedSignIn({
          message: "This account is disabled.",
        }),
      );
    }),
  );

  it.effect("the code's Commands pass the code on and say what came back", () =>
    Effect.gen(function* () {
      const seen: Array<string> = [];
      const layer = Layer.mergeAll(
        ConfirmEmail.layerNoDeps,
        SendConfirmation.layerNoDeps,
        RequestReset.layerNoDeps,
        ResetPassword.layerNoDeps,
        SendReset.layerNoDeps,
      ).pipe(
        Layer.provide(
          signIn({
            confirmEmail: ({ code, password }) => {
              seen.push(Redacted.value(code), Redacted.value(password));
              return Effect.fail(refused(400, "OTP_EXPIRED"));
            },
            sendConfirmation: () => Effect.void,
            requestPasswordReset: () => Effect.void,
            resetPassword: ({ code, password }) => {
              seen.push(Redacted.value(code), Redacted.value(password));
              return Effect.void;
            },
          }),
        ),
      );
      const code = Redacted.make("123456");
      const results = yield* Effect.all([
        ConfirmEmail.make({ email, code, password }).effect,
        SendConfirmation.make({ email }).effect,
        RequestReset.make({ email }).effect,
        ResetPassword.make({ email, code, password }).effect,
        SendReset.make({ email }).effect,
      ]).pipe(Effect.provide(layer));

      expect(results).toEqual([
        ConfirmEmailPageMessage.FailedConfirmEmail({
          message: codeRefusal(refused(400, "OTP_EXPIRED")),
        }),
        ConfirmEmailPageMessage.SucceededSendConfirmation(),
        ForgotPasswordPageMessage.SucceededRequestReset({ email }),
        ResetPasswordPageMessage.SucceededResetPassword(),
        ResetPasswordPageMessage.SucceededSendReset(),
      ]);
      expect(seen).toEqual([
        "123456",
        "correct-horse",
        "123456",
        "correct-horse",
      ]);
    }),
  );
  it.effect(
    "a code's step says when an address had its tries for the hour",
    () =>
      Effect.gen(function* () {
        const tries = refused(429, "TOO_MANY_CODE_TRIES", 600);
        const layer = Layer.mergeAll(
          ConfirmEmail.layerNoDeps,
          ResetPassword.layerNoDeps,
        ).pipe(
          Layer.provide(
            signIn({
              confirmEmail: () => Effect.fail(tries),
              resetPassword: () => Effect.fail(tries),
            }),
          ),
        );
        const code = Redacted.make("123456");
        const message = codeTriesUsed(600);
        expect(message).toMatch(/Try again in 10 minutes/);
        expect(
          yield* Effect.all([
            ConfirmEmail.make({ email, code, password }).effect,
            ResetPassword.make({ email, code, password }).effect,
          ]).pipe(Effect.provide(layer)),
        ).toEqual([
          ConfirmEmailPageMessage.FailedConfirmEmail({ message }),
          ResetPasswordPageMessage.FailedResetPassword({ message }),
        ]);
      }),
  );
});
