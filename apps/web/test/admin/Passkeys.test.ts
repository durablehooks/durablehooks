/**
 * Signing in to the control plane with a passkey. The way in is given
 * whether the deployment offers passkeys (`GET /v1/operator-sign-in`) and
 * whether this browser can use one, and sent what a person would do; its
 * Command is run against stand-ins for the sign-in system and the browser.
 *
 * Where passkeys are not offered, or the browser cannot use one, the page
 * is the password alone, as it always was. A passkey that is not an
 * operator's is answered as one that could not be verified, and the page
 * says the same of both.
 */
import { describe, expect } from "bun:test";
import { OperatorSignInMethods } from "@durablehooks/api/AdminApi";
import { it } from "@durablehooks/testing/it";
import { Component } from "@effect/ui";
import { HtmlLocator, HtmlScene } from "@effect/ui/html/testing";
import { Locator, Story } from "@effect/ui/testing";
import { Effect, Layer, Option } from "effect";
import {
  passkeyRefusal,
  passkeyRefused,
  SignInPageMessage,
  SignInPageNoDeps,
  SignInWithPasskey,
  sheetEnded,
} from "../../src/admin/pages/signin/SignInPage.ts";
import { PasskeyRefused, SignIn } from "../../src/admin/services/SignIn.ts";
import {
  type Assertion,
  CeremonyFailed,
  type RequestOptions,
  WebAuthn,
} from "../../src/admin/services/WebAuthn.ts";

const offered = new OperatorSignInMethods({ passkeys: true });
const notOffered = new OperatorSignInMethods({ passkeys: false });
const button = HtmlLocator.role("button", { name: "Sign in with a passkey" });

const refused = (
  status: number,
  code: string | null = null,
  retryAfter: number | null = null,
) => new PasskeyRefused({ status, code, retryAfter });

describe("SignInPage, with passkeys", () => {
  it.effect("offers one where the deployment does and the browser can", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignInPageNoDeps, {});
      s.loaded("methods", offered);
      s.loaded("passkeySupport", true);
      s.expect(button).toExist();
      // Where one is added is the button's tooltip, not a line under it.
      s.expect(Locator.text("Add a passkey in the dashboard")).toBeAbsent();
      s.expect(button).toHaveAttribute(
        "title",
        "Add one in the dashboard: Settings, Passkeys",
      );

      s.click(button).expectExact(SignInWithPasskey);
      s.resolve(
        SignInWithPasskey,
        SignInPageMessage.FailedPasskeySignIn({ message: passkeyRefused }),
      );
      s.expect(HtmlLocator.role("alert")).toHaveText(passkeyRefused);
      s.expect(button).toExist();
    }),
  );

  it.effect("is the password alone where passkeys are not offered", () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(SignInPageNoDeps, {});
      // The browser is not asked.
      s.loaded("methods", notOffered);
      s.expect(button).toBeAbsent();
      s.expect(Locator.text("Add a passkey in the dashboard")).toBeAbsent();
      s.expect(HtmlLocator.label("Password")).toExist();
    }),
  );

  it.effect(
    "offers none to a browser that cannot use one, and says nothing of it",
    () =>
      Effect.gen(function* () {
        const s = yield* HtmlScene.make(SignInPageNoDeps, {});
        s.loaded("methods", offered);
        s.loaded("passkeySupport", false);
        s.expect(button).toBeAbsent();
        s.expect(Locator.text("passkey")).toBeAbsent();
      }),
  );

  it.effect("a passkey's failure does not linger over the password's", () =>
    Effect.gen(function* () {
      const story = yield* Story.make(SignInPageNoDeps, {});
      story.loaded("methods", offered);
      story.loaded("passkeySupport", true);
      story
        .send(SignInPageMessage.ClickedSignInWithPasskey())
        .expectExact(SignInWithPasskey);
      expect(story.pending[0]?.command.args).toEqual({});
      story.resolve(
        SignInWithPasskey,
        SignInPageMessage.FailedPasskeySignIn({
          message: sheetEnded("cancelled"),
        }),
      );
      expect(story.model).toEqual({
        error: null,
        passkeyError: sheetEnded("cancelled"),
      });
    }),
  );
});

describe("the control plane's passkey words", () => {
  it.effect(
    "one answer to a passkey that did not verify and to one not an operator's",
    () =>
      Effect.sync(() => {
        // The admin Worker answers a tenant's passkey as one that did not verify.
        expect(passkeyRefusal(refused(401, "AUTHENTICATION_FAILED"))).toBe(
          passkeyRefused,
        );
        expect(passkeyRefusal(refused(400, "AUTHENTICATION_FAILED"))).toBe(
          passkeyRefused,
        );
        expect(passkeyRefusal(refused(401, null))).toBe(passkeyRefused);
        expect(passkeyRefusal(refused(401, "PASSKEY_NOT_FOUND"))).toMatch(
          /removed from its account/,
        );
        expect(passkeyRefusal(refused(400, "CHALLENGE_NOT_FOUND"))).toMatch(
          /expired/,
        );
        expect(passkeyRefusal(refused(403, "ACCOUNT_DISABLED"))).toMatch(
          /disabled/,
        );
        expect(passkeyRefusal(refused(403, "EMAIL_NOT_VERIFIED"))).toMatch(
          /Sign in to the dashboard with your password to confirm it/,
        );
        expect(passkeyRefusal(refused(429, null, 90))).toBe(
          "Too many tries. Try again in 2 minutes.",
        );
        expect(passkeyRefusal(refused(0))).toMatch(/could not be reached/);
        expect(passkeyRefusal(refused(503))).toMatch(/not working just now/);
        expect(sheetEnded("cancelled")).toMatch(/^No passkey was used/);
      }),
  );
});

describe("SignInWithPasskey", () => {
  const unused = Effect.die("not used by this test");
  const options = { challenge: "Y2hhbGxlbmdl" } as RequestOptions;
  const assertion = { id: "cred" } as unknown as Assertion;

  const run = (
    signIn: Partial<SignIn["Service"]>,
    authenticate: WebAuthn["Service"]["authenticate"],
  ) =>
    SignInWithPasskey.make().effect.pipe(
      Effect.provide(
        SignInWithPasskey.layerNoDeps.pipe(
          Layer.provide([
            Layer.succeed(
              SignIn,
              SignIn.of({
                session: Effect.succeed(Option.none()),
                signIn: () => unused,
                signOut: unused,
                passkeyChallenge: Effect.succeed(options),
                passkeySignIn: () => unused,
                ...signIn,
              }),
            ),
            Layer.succeed(
              WebAuthn,
              WebAuthn.of({ supported: Effect.succeed(true), authenticate }),
            ),
          ]),
        ),
      ),
    );

  it.effect("hands the browser's answer straight to the sign-in", () =>
    Effect.gen(function* () {
      const seen: Array<unknown> = [];
      const outcome = yield* run(
        {
          passkeySignIn: (answer) => {
            seen.push(answer);
            return Effect.void;
          },
        },
        (given) => {
          seen.push(given);
          return Effect.succeed(assertion);
        },
      );
      expect(outcome).toEqual(Component.noop);
      expect(seen).toEqual([options, assertion]);
    }),
  );

  it.effect(
    "a tenant's passkey, as the admin Worker answers it, is said only to have not worked",
    () =>
      Effect.gen(function* () {
        // The admin Worker answers a passkey that is not an operator's as
        // the sign-in system answers one it could not verify: 401,
        // `AUTHENTICATION_FAILED` (`test/integration/passkeys.test.ts`).
        const ended = yield* run(
          {
            passkeySignIn: () =>
              Effect.fail(refused(401, "AUTHENTICATION_FAILED")),
          },
          () => Effect.succeed(assertion),
        );
        if (ended === Component.noop) throw new Error("it signed in");

        const s = yield* HtmlScene.make(SignInPageNoDeps, {});
        s.loaded("methods", offered);
        s.loaded("passkeySupport", true);
        s.click(
          HtmlLocator.role("button", { name: "Sign in with a passkey" }),
        ).expectExact(SignInWithPasskey);
        s.resolve(SignInWithPasskey, ended);

        s.expect(HtmlLocator.role("alert")).toHaveText(
          "That passkey did not work. Try again, or sign in with your password.",
        );
        s.expect(Locator.text("not an operator")).toBeAbsent();
      }),
  );

  it.effect("says why a passkey did not sign in", () =>
    Effect.gen(function* () {
      expect(
        yield* run({}, () =>
          Effect.fail(new CeremonyFailed({ end: "cancelled" })),
        ),
      ).toEqual(
        SignInPageMessage.FailedPasskeySignIn({
          message: sheetEnded("cancelled"),
        }),
      );
      expect(
        yield* run(
          {
            passkeySignIn: () =>
              Effect.fail(refused(401, "AUTHENTICATION_FAILED")),
          },
          () => Effect.succeed(assertion),
        ),
      ).toEqual(
        SignInPageMessage.FailedPasskeySignIn({ message: passkeyRefused }),
      );
    }),
  );
});
