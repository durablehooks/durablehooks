/**
 * The `/device` page in a real browser: an owner opens the address
 * `dh login` printed, creates their account, approves the code, and the
 * terminal is signed in. Then the other ways a visit can go: a stranger
 * whose address is not on the allowlist, a person who denies the code, a
 * code that is not valid, and signing out from the approval screen.
 *
 * The page runs under a policy that lets it connect only to its own origin
 * (AGENTS.md, "The /device page runs under a strict content security
 * policy"), so it must make no request anywhere else: no font, no image,
 * no script from another host. It refuses to be framed inside someone
 * else's page (`apps/api` serves it with `frame-ancestors 'none'`, stated
 * in AGENTS.md as the page keeping to itself), so its headers say so.
 *
 * Sign-up is closed: only allowlisted addresses can create an account
 * (docs/definition.md, "Sign-up"), and the page shows the server's own
 * refusal. Denying makes `dh login` stop and store nothing (RFC 8628,
 * `access_denied`).
 *
 * It needs Chrome (`support/Chrome.ts`). Without it, it is skipped, unless
 * `DURABLEHOOKS_E2E_REQUIRE_CHROME=1`.
 */
import { expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Effect, type Scope } from "effect";
import * as Browser from "../../support/Browser.ts";
import * as Chrome from "../../support/Chrome.ts";
import * as Dh from "../../support/Dh.ts";
import { eventually, holds } from "../../support/Eventually.ts";
import * as Http from "../../support/Http.ts";
import { journey, type WorldServices } from "../../support/Journey.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Owner from "../../support/Owner.ts";
import { Accounts } from "../../support/World.ts";

const chrome = Chrome.find();
const owner = Owner.once();

/** A journey in Chrome: skipped without it, failed without it if required. */
const inChrome = (
  name: string,
  effect: (
    path: string,
  ) => Effect.Effect<void, unknown, WorldServices | Scope.Scope>,
) => {
  if (chrome._tag === "Missing" && Chrome.required()) {
    test(name, () => {
      throw new Error(`DURABLEHOOKS_E2E_REQUIRE_CHROME=1: ${chrome.reason}`);
    });
    return;
  }
  journey(
    name,
    chrome._tag === "Missing"
      ? Effect.die(new Error(chrome.reason))
      : effect(chrome.path),
    { skip: chrome._tag === "Missing" ? chrome.reason : undefined },
  );
};

/** `dh login --no-browser`, and the address and code it printed. */
const startLogin = Effect.gen(function* () {
  const hosted = yield* HostedStack;
  const dh = yield* Dh.make({ local: yield* OpenStack });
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
    yield* page.screen("signin");
    yield* page.fill("#signin-email", email);
    yield* page.fill("#signin-password", Owner.password);
    yield* page.click("#signin-form button[type=submit]");
  });

inChrome(
  "an owner approves dh login on the sign-in page, which talks to nobody else",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const email = yield* (yield* Accounts).next;
      const { login, address, userCode } = yield* startLogin;

      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(address);

      // Signed out, the page asks to sign in; there is a way to sign up.
      yield* page.screen("signin");
      yield* page.click("#to-signup");
      yield* page.screen("signup");
      yield* page.fill("#signup-name", "Owner");
      yield* page.fill("#signup-email", email);
      yield* page.fill("#signup-password", Owner.password);
      yield* page.click("#signup-form button[type=submit]");

      // It shows the code the terminal printed, and who is approving.
      yield* page.screen("confirm");
      expect((yield* page.text("#shown-code")).replace("-", "")).toBe(userCode);
      expect(yield* page.text("#account")).toBe(email);
      yield* page.click("#approve");
      yield* page.screen("done");
      expect(yield* page.text("#done-title")).toBe("The CLI is signed in");

      expect(yield* login.finished).toBe(0);
      expect(yield* login.outputOf("stdout")).toContain(
        `Signed in to ${hosted.apiUrl} as ${email}.`,
      );

      // Everything the page fetched came from its own origin.
      const requests = yield* page.requests;
      const origin = new URL(hosted.apiUrl).origin;
      expect(requests.length).toBeGreaterThan(1);
      expect(
        requests.filter((request) => new URL(request.url).origin !== origin),
      ).toEqual([]);
    }),
);

journey(
  "the page cannot be framed by another site, and may load nothing from elsewhere",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { userCode } = yield* startLogin;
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
      yield* page.screen("signin");
      yield* page.click("#to-signup");
      yield* page.screen("signup");
      yield* page.fill("#signup-name", stranger.name);
      yield* page.fill("#signup-email", "another-stranger@example.com");
      yield* page.fill("#signup-password", stranger.password);
      yield* page.click("#signup-form button[type=submit]");
      const shown = yield* eventually(
        Effect.flatMap(page.text("#signup-error"), (text) =>
          holds("the refusal to show", text, (t) => t !== ""),
        ),
        {
          what: "the refusal to show",
          within: "10 seconds",
          every: "50 millis",
        },
      );
      expect(shown).toBe(said);
      yield* page.screen("signup");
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
      yield* page.screen("confirm");
      yield* page.click("#deny");
      yield* page.screen("done");
      expect(yield* page.text("#done-title")).toBe("The CLI was not signed in");

      expect(yield* login.finished).toBe(1);
      expect(yield* login.outputOf("stderr")).toContain(
        "Sign-in was denied in the browser. Nothing was stored.",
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
    yield* page.screen("problem");
    expect(yield* page.text("#problem-title")).toBe("This code is not valid");
    expect(yield* page.text("#problem-text")).toContain(
      "Run dh login again in your terminal for a new code.",
    );
  }),
);

inChrome(
  "signing out from the approval screen goes back to signing in, and the code is still waiting",
  (chromePath) =>
    Effect.gen(function* () {
      const hosted = yield* HostedStack;
      const { address, userCode } = yield* startLogin;
      const page = yield* Chrome.launch(chromePath);
      yield* page.navigate(address);
      yield* signInOnPage(page);
      yield* page.screen("confirm");
      yield* page.click("#sign-out");
      yield* page.screen("signin");

      // The browser's session is over: a fresh load asks to sign in again.
      yield* page.navigate(address);
      yield* page.screen("signin");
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
