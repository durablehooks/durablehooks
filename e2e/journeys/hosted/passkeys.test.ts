/**
 * Passkeys in a real browser, beside the password. A person signed in
 * adds a passkey in Settings, under Passkeys; signs out; and signs in with
 * the passkey alone, with no address typed, on the page `dh login`
 * printed, which then approves the terminal, as a password sign-in would.
 * They find it listed. They remove it, are told their password still
 * works, and the passkey then no longer signs them in, while the password
 * does.
 *
 * The documented promises (docs/definition.md, "Passkeys"; the docs'
 * "Signing in"): passkeys are offered where the deployment's addresses
 * allow one (every stack here is on `localhost`), they are discoverable,
 * so signing in names no address, a passkey is the person's own and is
 * listed, renamed and removed in Settings, and a removed passkey signs
 * nobody in.
 *
 * The browser's passkey device is Chrome's virtual authenticator
 * (`support/Chrome.ts`, `addAuthenticator`), which says yes to every sheet
 * at once. It is this page's, in this Chrome, so each journey here is one
 * browser throughout.
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import * as Chrome from "../../support/Chrome.ts";
import * as Dh from "../../support/Dh.ts";
import {
  addPasskey,
  inChrome,
  openedEnvironment,
  press,
  signInToDashboard,
  signOut,
  submit,
} from "../../support/InChrome.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

inChrome(
  "a person adds a passkey, signs in with it alone to approve dh login, and once it is removed it signs nobody in",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const { email } = yield* owner;
      const name = `Journey key ${yield* Names.word(6)}`;
      const page = yield* Chrome.launch(chromePath);
      const authenticator = yield* page.addAuthenticator;

      // Signed in with the password, they add a passkey in Settings.
      const environment = yield* signInToDashboard(page, hosted.webUrl, {
        email,
        password: Owner.password,
      });
      yield* addPasskey(page, hosted.webUrl, environment, name);
      expect(yield* authenticator.passkeys).toBe(1);

      // They sign out, and `dh login` sends them to sign in.
      yield* signOut(page);
      yield* page.says("Sign in to Durablehooks");
      const dh = yield* Dh.make({ local: yield* OpenStack });
      const login = yield* dh.start(
        "--api-url",
        hosted.apiUrl,
        "login",
        "--no-browser",
      );
      const [, address = ""] = yield* login.line(
        /(\S+\/device\?user_code=[A-Z0-9]+)/,
        "30 seconds",
      );
      yield* page.navigate(address);
      yield* page.says("Sign in to approve the code from your terminal.");

      // The passkey alone signs them in: no address, no password.
      yield* page.says("Sign in with a passkey");
      yield* press(page, "Sign in with a passkey");
      yield* page.says("Sign in the CLI?", "30 seconds");
      yield* page.says(email);
      yield* press(page, "Approve");
      yield* page.says("The CLI is signed in");
      expect(yield* login.finished).toBe(0);
      expect(yield* login.outputOf("stdout")).toContain(
        `Signed in to ${hosted.apiUrl} as ${email}.`,
      );

      // Their passkey is listed in Settings, by its name.
      yield* page.navigate(
        `${hosted.webUrl}/app/env/${environment}/settings?section=passkeys`,
      );
      yield* page.says(name, "30 seconds");

      // They remove it, after a question that says the password still works.
      yield* press(page, `Remove ${name}`);
      yield* page.says(
        "It will no longer sign you in. Your password still works",
      );
      yield* press(page, "Remove passkey");
      yield* page.says("No passkeys", "30 seconds");

      // The device still holds it, and it no longer signs anyone in.
      yield* signOut(page);
      yield* page.says("Sign in to Durablehooks");
      expect(yield* authenticator.passkeys).toBe(1);
      yield* page.says("Sign in with a passkey");
      yield* press(page, "Sign in with a passkey");
      yield* page.says(
        "That passkey was removed from its account, so it no longer signs in.",
        "30 seconds",
      );
      yield* page.says("Sign in to Durablehooks");

      // The password still does.
      yield* submit(page, { email, password: Owner.password });
      yield* openedEnvironment(page);
    }),
  { timeout: 120_000 },
);
