/**
 * The control plane in a real browser, at its own address. A person with an
 * ordinary account cannot sign in there, and is told exactly what a wrong
 * password is told, so the door does not say who is an operator. The
 * operator signs in, is shown the control plane, finds their own sign-in in
 * the operator log, lets a new address sign up, which can then make an
 * account on the public site, and signs out.
 *
 * The documented promises: the control plane is its own Worker on its own
 * origin, for the operators `DURABLEHOOKS_OPERATORS` names; a sign-in for
 * an address that is not an operator's is answered as a wrong password;
 * every sign-in and every change is in the operator log; an operator can
 * let an address sign up with no deploy (docs/definition.md, "Control
 * plane", "Sign-up").
 *
 * The hosted stack's operator is `operator@example.test`
 * (`support/LocalStack.ts`), which the stack lets sign up. An operator is
 * an ordinary account, so it is made the way any account is, once: on a
 * stack that outlives runs it is already there.
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect } from "bun:test";
import { Effect } from "effect";
import * as Browser from "../../support/Browser.ts";
import * as Chrome from "../../support/Chrome.ts";
import {
  fontOrigins,
  inChrome,
  press,
  submit,
} from "../../support/InChrome.ts";
import { HostedStack, operatorAddress } from "../../support/LocalStack.ts";
import * as Names from "../../support/Names.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

/** The operator's account, made unless a run before this one made it. */
const operatorAccount = Effect.gen(function* () {
  const hosted = yield* HostedStack;
  const made = yield* (yield* Browser.make(hosted.apiUrl)).signUp({
    name: "Operator",
    email: operatorAddress,
    password: Owner.password,
  });
  // 422 is the sign-in system's "that account already exists".
  expect([200, 422]).toContain(made.status);
});

/** Signs in on the control plane's page, and says what the page said. */
const tryToSignIn = (page: Chrome.Page, email: string, password: string) =>
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    // A fresh page each time, so what it says is this try's answer.
    yield* page.navigate(`${hosted.adminUrl}/`);
    yield* page.says("Sign in to the control plane");
    yield* submit(page, { email, password });
    return yield* page.shows("[role=alert]");
  });

inChrome(
  "only an operator signs in to the control plane; they read their sign-in in the log, let an address sign up, and sign out",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      expect(hosted.adminUrl).not.toBe("");
      const tenant = yield* owner;
      yield* operatorAccount;
      const page = yield* Chrome.launch(chromePath);

      // An ordinary account, with its own right password, is turned away
      // with the very words a wrong password gets.
      const asTenant = yield* tryToSignIn(page, tenant.email, Owner.password);
      const wrongPassword = yield* tryToSignIn(
        page,
        operatorAddress,
        "not the password",
      );
      expect(asTenant).toBe(wrongPassword);
      expect(wrongPassword).toBe("That email and password did not work.");

      // The operator signs in, and is shown the control plane.
      yield* page.navigate(`${hosted.adminUrl}/`);
      yield* page.says("Sign in to the control plane");
      yield* submit(page, { email: operatorAddress, password: Owner.password });
      yield* page.says("Workspaces", "30 seconds");
      yield* page.says("Control plane");
      yield* page.says("Sign out");
      expect(yield* page.address).toBe("/workspaces");

      // The newest entry of the log is that sign-in, which succeeded.
      yield* page.click('a[href="/log"]');
      yield* page.says("Everything done in the control plane");
      const newest = yield* page.shows("main tbody tr");
      expect(newest).toContain("Signed in");
      expect(newest).toContain(operatorAddress);
      expect(newest).toContain("Succeeded");

      // An address nobody has allowed cannot make an account...
      const invited = `invited-${yield* Names.word(8)}@example.test`;
      const site = yield* Browser.make(hosted.webUrl);
      const account = {
        name: "Invited",
        email: invited,
        password: Owner.password,
      };
      expect((yield* site.signUp(account)).status).toBe(403);

      // ...until the operator allows it here, with a reason.
      yield* page.click('a[href="/sign-up"]');
      yield* page.says("Who may create an account");
      yield* submit(
        page,
        { email: invited, reason: "Starting on Monday" },
        "[data-slot=allow-form]",
      );
      yield* page.says(`${invited} can now create an account.`);
      yield* page.says(`Added by ${operatorAddress}`);
      expect((yield* site.signUp(account)).status).toBe(200);

      // Which the log records, with the reason given.
      yield* page.click('a[href="/log"]');
      yield* page.says("Allowed an address to sign up");
      const allowed = yield* page.shows("main tbody tr");
      expect(allowed).toContain(invited);
      expect(allowed).toContain("Starting on Monday");

      // Everything the page fetched came from its own origin, or the font.
      const allowedOrigins = new Set([
        new URL(hosted.adminUrl).origin,
        ...fontOrigins,
      ]);
      expect(
        (yield* page.requests).filter(
          (request) =>
            !request.url.startsWith("data:") &&
            !allowedOrigins.has(new URL(request.url).origin),
        ),
      ).toEqual([]);

      // Signed out, the control plane asks to sign in again.
      yield* press(page, "Sign out");
      yield* page.says("Sign in to the control plane");
    }),
);
