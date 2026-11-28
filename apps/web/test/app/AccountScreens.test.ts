/**
 * The screens that let someone in: the sign-in form, and the approval of a
 * `dh login` code. Each is sent what a person would do and asked what it
 * shows and what it asks for.
 */
import { describe, expect } from "bun:test";
import { it } from "@durablehooks/testing/it";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Effect, Redacted } from "effect";
import { normalize, pretty } from "../../src/app/domain/DeviceCode.ts";
import {
  Decide,
  DevicePageMessage,
  DevicePageNoDeps,
} from "../../src/app/pages/device/DevicePage.ts";
import { Review } from "../../src/app/queries/ReviewCode.ts";
import {
  SignInPageMessage,
  SignInPageNoDeps,
  SubmitCredentials,
} from "../../src/app/pages/signin/SignInPage.ts";
import { AppRoute } from "../../src/app/routes.ts";

describe("SignInPage", () => {
  const credentials = {
    name: "",
    email: "mara@acme.test",
    password: Redacted.make("correct-horse"),
  };

  it.effect("sends what was typed, and says so when it is refused", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SignInPageNoDeps, {
        initialMode: "sign-in",
      });
      story
        .send(SignInPageMessage.SubmittedForm(credentials))
        .expectExact(SubmitCredentials);
      expect(story.pending[0]?.command.args).toMatchObject({
        mode: "sign-in",
        email: "mara@acme.test",
      });
      story.resolve(
        SubmitCredentials,
        SignInPageMessage.FailedSignIn({
          message: "That email and password did not work.",
        }),
      );

      expect(story.model).toEqual({
        mode: "sign-in",
        error: "That email and password did not work.",
      });
    }),
  );

  it.effect("asks for a name only when making an account", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignInPageNoDeps, {
        initialMode: "sign-in",
        reason: "Sign in to approve the code from your terminal.",
      });
      s.expect(HtmlLocator.label("Name")).toBeAbsent();
      s.expect(
        Locator.text("Sign in to approve the code from your terminal."),
      ).toExist();

      // Switching is the page's own: the address, and so where the person
      // was going, stays as it is.
      s.click(HtmlLocator.role("button", { name: "Create an account" }));
      s.expect(HtmlLocator.label("Name")).toExist();
      s.expect(Locator.text("Create your account")).toExist();
      s.click(HtmlLocator.role("button", { name: "Sign in" }));
      s.expect(HtmlLocator.label("Name")).toBeAbsent();
    }),
  );

  it.effect("starts on the form the address names", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignInPageNoDeps, {
        initialMode: "sign-up",
      });

      s.expect(HtmlLocator.label("Name")).toExist();
    }),
  );
});

describe("DevicePage", () => {
  const open = (code?: string) =>
    HtmlScene.make(DevicePageNoDeps, {
      route: AppRoute.Device({
        search: code === undefined ? {} : { user_code: code },
      }),
      email: "mara@acme.test",
    });

  it.effect("reads a code however it was typed", () =>
    Effect.sync(() => {
      expect(normalize(" abcd-efgh ")).toBe("ABCDEFGH");
      expect(pretty("ABCDEFGH")).toBe("ABCD-EFGH");
      expect(pretty("ABC")).toBe("ABC");
    }),
  );

  it.effect("asks for the code when the address has none", () =>
    Effect.gen(function* () {
      const s = yield* open();

      s.expect(Locator.text("Enter the code from your terminal")).toExist();
      s.expect(HtmlLocator.label("Code")).toExist();
    }),
  );

  it.effect("shows the code and the account, and approves it", () =>
    Effect.gen(function* () {
      const s = yield* open("abcd-efgh");
      s.expect(Locator.text("Checking the code…")).toExist();

      s.loaded("review", Review.Ready());
      s.expect(Locator.attr("data-slot", "user-code")).toHaveText("ABCD-EFGH");
      s.expect(Locator.text("mara@acme.test")).toExist();

      s.click(HtmlLocator.role("button", { name: "Approve" })).expectExact(
        Decide,
      );
      expect(s.pending[0]?.command.args).toEqual({
        code: "ABCDEFGH",
        decision: "approve",
      });
      s.resolve(
        Decide,
        DevicePageMessage.SucceededDecide({ decision: "approve" }),
      );
      s.expect(Locator.text("The CLI is signed in")).toExist();
    }),
  );

  it.effect("says what is wrong with a code that cannot be approved", () =>
    Effect.gen(function* () {
      const s = yield* open("ABCDEFGH");
      s.loaded(
        "review",
        Review.Refused({
          trouble: {
            title: "This code has expired",
            text: "A code lasts 10 minutes.",
          },
        }),
      );

      s.expect(Locator.text("This code has expired")).toExist();
      s.expect(HtmlLocator.role("button", { name: "Approve" })).toBeAbsent();
      s.expect(
        HtmlLocator.role("link", { name: "Enter another code" }),
      ).toHaveAttribute("href", "/device");
    }),
  );
});
