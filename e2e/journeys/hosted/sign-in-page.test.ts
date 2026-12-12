/**
 * An owner signs in for the first time, approving `dh login` in a real
 * browser. Told nothing, `dh login` prints an address on the hosted
 * service with a code in it, which the API sends on to the dashboard; they
 * create their account there, are asked for the code mailed to their
 * address and enter it, approve the code, and the terminal is signed in.
 * The address stays the one `dh login` printed throughout, so once they
 * are in they are where they were going. The first login creates a
 * workspace, Personal, with an environment, production, and selects it,
 * and says where to send webhooks, host and all; after that, commands need
 * no flags (README, "Against a deployed stack"; docs/definition.md, "First
 * login", "Worker addresses").
 *
 * Then the other ways a visit can go: a person who signs out before
 * approving leaves the code waiting, and one who denies it signs nothing
 * in: RFC 8628 has the client stop with `access_denied`, and `dh` says so
 * and stores nothing. And a person who has forgotten their password resets
 * it with a code from a mail, and signs in with the new one.
 *
 * The hosted stack sends account mail (docs/definition.md, "Account
 * mail"): a code confirms an address before its account is signed in, and
 * a password is reset by a code. A deployed stage sends no address more
 * than one code a minute; the stack under test sends one however soon
 * after the last (`DURABLEHOOKS_CODE_MAIL_INTERVAL`), so a reset asked for
 * straight after signing up is mailed at once. Should one not come, the
 * person asks again, as the page says to.
 *
 * The page is the dashboard's, which may connect only to its own origin
 * (docs/pitfalls.md, "The dashboard runs under a content security policy"), so
 * apart from its font it must fetch nothing from anywhere else.
 *
 * Proven a layer down: the page's headers refuse framing and its policy
 * (`test/integration/hosted.test.ts`, `apps/web/test/worker/AppShell.test.ts`);
 * a sign-up for an address that may not sign up refused with the server's
 * words, mailed nothing (`test/integration/accounts-mail.test.ts`), which
 * the way in shows as they are (`apps/web/test/app/WayIn.test.ts`); a code
 * that is not valid (`apps/web/test/app/AccountScreens.test.ts`, and a
 * code never issued in `hosted.test.ts`); a code approved once, and a
 * device code that is the CLI's alone (`hosted.test.ts`).
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import * as Accepted from "../../support/Accepted.ts";
import { Acme } from "../../support/Acme.ts";
import * as Browser from "../../support/Browser.ts";
import * as Chrome from "../../support/Chrome.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually } from "../../support/Eventually.ts";
import {
  confirmOnPage,
  fontOrigins,
  inChrome,
  press,
  signOut,
  submit,
} from "../../support/InChrome.ts";
import * as Mailbox from "../../support/Mailbox.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Owner from "../../support/Owner.ts";
import { Accounts } from "../../support/World.ts";

const owner = Owner.once();

/**
 * `dh login --no-browser`, told nothing, and the address and code it
 * printed: on the hosted service, with the code in it. The `dh` is a
 * stranger's, with nothing remembered, so a journey can say a login that
 * did not happen stored nothing.
 */
const startLogin = Effect.gen(function* () {
  const hosted = yield* HostedStack;
  const dh = yield* Dh.make({ local: yield* OpenStack, hosted });
  const login = yield* dh.start("login", "--no-browser");
  const [, address = "", userCode = ""] = yield* login.line(
    /(\S+\/device\?user_code=([A-Z0-9]+))/,
    "30 seconds",
  );
  expect(address).toBe(`${hosted.apiUrl}/device?user_code=${userCode}`);
  return { dh, login, address, userCode };
});

/** Signs in on the page's own form, as the file's owner. */
const signInOnPage = (page: Chrome.Page) =>
  Effect.gen(function* () {
    const { email } = yield* owner;
    yield* page.says("Sign in to Durablehooks");
    yield* submit(page, { email, password: Owner.password });
  });

inChrome(
  "an owner signs in for the first time, approving dh login in the dashboard, which talks to nobody else, and webhooks reach the environment it made",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const acme = yield* Acme;
      const email = yield* (yield* Accounts).next;
      const { dh, login, address, userCode } = yield* startLogin;

      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(address);

      // Signed out, the page asks to sign in, and says what for; there is a
      // way to make an account instead.
      yield* page.says("Sign in to approve the code from your terminal.");
      yield* press(page, "Create an account");
      yield* page.says("Create your account");
      yield* submit(page, { name: "Owner", email, password: Owner.password });

      // They are asked for the code mailed to them, on the same address.
      yield* page.says("Check your email");
      expect(yield* page.address).toBe(`/app/device?user_code=${userCode}`);
      yield* confirmOnPage(page, email);

      // Signed in, they are asked about the code the terminal printed.
      yield* page.says("Sign in the CLI?");
      expect(
        (yield* page.shows("[data-slot=user-code]")).replace("-", ""),
      ).toBe(userCode);
      yield* page.says(email);
      yield* press(page, "Approve");
      yield* page.says("The CLI is signed in");

      // The CLI says who signed in, and what it made.
      expect(yield* login.finished).toBe(0);
      const said = yield* login.outputOf("stdout");
      expect(said).toContain(`Logged in to ${hosted.apiUrl} as ${email}`);
      expect(said).toContain(
        "Created workspace Personal and environment production.",
      );
      const sendTo = /send to\s+(\S*\/in\/[^/\s]+)\/<source>/.exec(said)?.[1];
      expect(sendTo?.slice(0, hosted.ingestUrl.length)).toBe(hosted.ingestUrl);
      expect(sendTo?.slice(hosted.ingestUrl.length)).toMatch(
        /^\/in\/[a-z0-9]+$/,
      );

      // A provider sends to the address it printed, on the ingest Worker,
      // and a plain command, with no flags, shows it.
      const emitted = yield* acme.emitStripe({ to: `${sendTo}/stripe` });
      const accepted = yield* Accepted.of(emitted);
      const listed = yield* dh.run("requests", "list");
      expect(listed.code).toBe(0);
      expect(listed.stdout).toContain(accepted.id);
      expect(listed.stdout).toContain("/stripe");

      // Everything the page fetched came from the address `dh` printed, the
      // dashboard's own origin, or the font its policy allows.
      const requests = yield* page.requests;
      const allowed = new Set([
        new URL(hosted.apiUrl).origin,
        new URL(hosted.webUrl).origin,
        ...fontOrigins,
      ]);
      expect(requests.length).toBeGreaterThan(1);
      expect(
        requests.filter(
          (request) =>
            !request.url.startsWith("data:") &&
            !allowed.has(new URL(request.url).origin),
        ),
      ).toEqual([]);
      // And every call it made for data was to the dashboard's origin.
      expect(
        requests
          .filter((request) => /\/(v1|api\/auth)\//.test(request.url))
          .filter(
            (request) =>
              new URL(request.url).origin !== new URL(hosted.webUrl).origin,
          ),
      ).toEqual([]);
    }),
);

inChrome(
  "a person who signs out before approving leaves the code waiting; one who denies it is told so, and dh login stops and stores nothing",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const { dh, login, address, userCode } = yield* startLogin;
      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(address);
      yield* signInOnPage(page);
      yield* page.says("Sign in the CLI?");

      // 1. They go to the dashboard instead, and sign out from its menu.
      yield* page.navigate(`${hosted.webUrl}/app`);
      yield* signOut(page);
      yield* page.says("Sign in to Durablehooks");
      // The browser's session is over: the code's address asks to sign in.
      yield* page.navigate(address);
      yield* page.says("Sign in to approve the code from your terminal.");
      // And nothing was decided: the code still waits for an approval.
      const browser = yield* Browser.make(hosted.apiUrl);
      const { email } = yield* owner;
      yield* browser.signIn({ email, password: Owner.password });
      expect(yield* browser.claim(userCode)).toMatchObject({
        status: 200,
        body: { status: "pending" },
      });

      // 2. Signed in again, they deny it.
      yield* signInOnPage(page);
      yield* page.says("Sign in the CLI?");
      yield* press(page, "Deny");
      yield* page.says("The CLI was not signed in");

      expect(yield* login.finished).toBe(1);
      expect(yield* login.outputOf("stderr")).toContain(
        "Login denied in the browser. Nothing stored.",
      );
      expect(existsSync(join(dh.configDir, "credentials.json"))).toBe(false);
      // Plain commands go to the hosted service, signed out.
      const who = yield* dh.run("requests", "list");
      expect(who.code).toBe(1);
      expect(who.stderr).toBe(
        `Not logged in to ${hosted.apiUrl}.\nLog in: dh login (or pass --api-key)\n`,
      );
    }),
);

inChrome(
  "a person who has forgotten their password resets it with a mailed code, and signs in with the new one",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const email = yield* (yield* Accounts).next;
      // An account of its own: a reset ends every session it has.
      const made = yield* Browser.signUpConfirmed(
        yield* Browser.make(hosted.apiUrl),
        { name: "Forgetful", email, password: Owner.password },
      );
      expect(made.status).toBe(200);
      const asked = Date.now();

      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(`${hosted.webUrl}/app/sign-in`);
      yield* page.says("Forgot your password?");
      yield* press(page, "Forgot your password?");
      yield* page.says("Reset your password");
      yield* submit(page, { email });

      // The page says the same whether or not there is an account.
      yield* page.says(`If ${email} has an account`);
      // A deployed stage would send none within a minute of the mail that
      // confirmed the address, and say nothing of it; this stack sends it
      // at once. Should it not come, the person asks again, as the page
      // says to.
      const code = yield* eventually(
        Effect.gen(function* () {
          const mailed = Mailbox.to(email).filter(
            (mail) => mail.kind === "reset" && mail.at >= asked,
          );
          const last = mailed[mailed.length - 1];
          if (last === undefined) {
            yield* press(page, "Send the code again");
            yield* page.says("If a code can be sent, it is on its way");
            return yield* Effect.fail("no reset mail yet");
          }
          return last.code;
        }),
        {
          what: "a mail with a reset code",
          within: "20 seconds",
          every: "1 second",
        },
      );
      yield* submit(page, { code, password: "a new password, quite long" });

      // Back on the form, which says the password changed.
      yield* page.says("Your password was changed. Sign in with the new one.");
      expect(yield* page.address).toBe("/app/sign-in?password=changed");
      const browser = yield* Browser.make(hosted.apiUrl);
      expect(
        (yield* browser.signIn({ email, password: Owner.password })).status,
      ).toBe(401);
      yield* submit(page, { email, password: "a new password, quite long" });
      yield* page.says("Waiting for a webhook…", "30 seconds");
    }),
);
