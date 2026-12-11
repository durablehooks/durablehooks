/**
 * Approving `dh login` in a real browser. An owner opens the address
 * `dh login` printed, which the API sends on to the dashboard; they create
 * their account there, are asked for the code mailed to their address and
 * enter it, approve the code, and the terminal is signed in. The address
 * stays the one `dh login` printed throughout, so once they are in they
 * are where they were going. Then the other ways a visit can go: a
 * stranger whose address is not on the allowlist, a person who denies the
 * code, a code that is not valid, and a person who signs out before
 * approving. And a person who has forgotten their password resets it with
 * a code from a mail, and signs in with the new one.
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
 * (AGENTS.md, "The dashboard runs under a content security policy"), so
 * apart from its font it must fetch nothing from anywhere else. It refuses
 * to be framed inside someone else's page, so its headers say so.
 *
 * Sign-up is closed: only allowlisted addresses can create an account
 * (docs/definition.md, "Sign-up"), and the page shows the server's own
 * refusal. Denying makes `dh login` stop and store nothing (RFC 8628,
 * `access_denied`).
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Effect } from "effect";
import * as Browser from "../../support/Browser.ts";
import * as Chrome from "../../support/Chrome.ts";
import * as Dh from "../../support/Dh.ts";
import * as Http from "../../support/Http.ts";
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
import { journey } from "../../support/Journey.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Owner from "../../support/Owner.ts";
import { Accounts } from "../../support/World.ts";

const owner = Owner.once();

/**
 * `dh login --no-browser`, and the address and code it printed. The `dh`
 * is a stranger's, with nothing remembered, so a journey can say a login
 * that did not happen stored nothing.
 */
const startLogin = Effect.gen(function* () {
  const hosted = yield* HostedStack;
  const dh = yield* Dh.make({ local: yield* OpenStack, hosted });
  const login = yield* dh.start(
    "--api-url",
    hosted.apiUrl,
    "login",
    "--no-browser",
  );
  const [, address = "", userCode = ""] = yield* login.line(
    /(\S+\/device\?user_code=([A-Z0-9]+))/,
    "30 seconds",
  );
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
  "an owner approves dh login in the dashboard, which talks to nobody else",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const email = yield* (yield* Accounts).next;
      const { login, address, userCode } = yield* startLogin;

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

      expect(yield* login.finished).toBe(0);
      expect(yield* login.outputOf("stdout")).toContain(
        `Logged in to ${hosted.apiUrl} as ${email}`,
      );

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

journey(
  "the page cannot be framed by another site, and may connect to nothing but its own origin",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { userCode } = yield* startLogin;
    // The address `dh login` prints is the API's, which sends on to the
    // dashboard: followed, it is the dashboard's document.
    const served = yield* Http.send(
      "GET",
      `${hosted.apiUrl}/device?user_code=${userCode}`,
    );
    expect(served.status).toBe(200);
    expect(served.headers["x-frame-options"]).toBe("DENY");
    const policy = (served.headers["content-security-policy"] ?? "")
      .split(";")
      .map((part) => part.trim());
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).toContain("default-src 'none'");
    expect(policy).toContain("script-src 'self'");
    expect(policy).toContain("connect-src 'self'");
    expect(policy).toContain("form-action 'self'");
  }),
);

inChrome(
  "a stranger's sign-up is refused, and the page shows what the server said",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const { address } = yield* startLogin;
      const stranger = {
        name: "Stranger",
        email: "stranger@example.com",
        password: Owner.password,
      };
      // What the server says to that address, asked directly.
      const answer = yield* (yield* Browser.make(hosted.apiUrl)).signUp(
        stranger,
      );
      expect(answer.status).toBe(403);
      const said = (answer.body as { readonly message?: string }).message ?? "";
      expect(said).toBe("Sign-up is closed.");

      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(address);
      yield* page.says("Sign in to Durablehooks");
      yield* press(page, "Create an account");
      yield* page.says("Create your account");
      yield* submit(page, {
        name: stranger.name,
        email: "another-stranger@example.com",
        password: stranger.password,
      });

      expect(yield* page.shows("[role=alert]")).toBe(said);
      // They are still where they were: nothing was made.
      yield* page.says("Create your account");
    }),
);

inChrome(
  "an owner who denies the code sees it was not signed in, and dh login stops and stores nothing",
  (chromePath) =>
    Effect.gen(function* () {
      const { dh, login, address } = yield* startLogin;
      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(address);
      yield* signInOnPage(page);
      yield* page.says("Sign in the CLI?");
      yield* press(page, "Deny");
      yield* page.says("The CLI was not signed in");

      expect(yield* login.finished).toBe(1);
      expect(yield* login.outputOf("stderr")).toContain(
        "Login denied in the browser. Nothing stored.",
      );
      expect(existsSync(join(dh.configDir, "credentials.json"))).toBe(false);
    }),
);

inChrome("a code that is not valid is said to be not valid", (chromePath) =>
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const page = yield* Chrome.launch(chromePath);
    yield* page.navigate(`${hosted.apiUrl}/device?user_code=ZZZZZZZZ`);
    yield* signInOnPage(page);
    yield* page.says("This code is not valid");
    yield* page.says("Run dh login again in your terminal for a new code.");
  }),
);

inChrome(
  "a person who signs out before approving leaves the code waiting",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const { address, userCode } = yield* startLogin;
      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(address);
      yield* signInOnPage(page);
      yield* page.says("Sign in the CLI?");

      // They go to the dashboard instead, and sign out from its menu.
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
