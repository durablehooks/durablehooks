/**
 * An owner's `dh login` when something is not the usual first login: they
 * deny it, the code is approved twice, a code is used by another client,
 * they are signed in already, or the stack has sign-in off.
 *
 * The documented promise (docs/definition.md, "CLI sign-in"): `dh login` is
 * OAuth device authorization (RFC 8628) for the client `durablehooks-cli`
 * (AGENTS.md, "Signing in"). A denied code signs nothing in: RFC 8628 has
 * the client stop with `access_denied`, and `dh` says so and stores nothing.
 * A code is approved once. A device code is the CLI's alone: another
 * client id is refused (RFC 8628, section 3.4; `invalid_client`). On a stack
 * with sign-in off there is nothing to sign in to (README: the local stack
 * runs with sign-in off, and commands work without it).
 *
 * "Sign-in has no email. Addresses are not verified and a password cannot
 * be reset" (docs/definition.md, "Known gaps"): asking for a reset is an
 * expected failure.
 */
import { expect } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { Effect, Schema } from "effect";
import * as Browser from "../../support/Browser.ts";
import * as Dh from "../../support/Dh.ts";
import * as Http from "../../support/Http.ts";
import { gap, journey } from "../../support/Journey.ts";
import { HostedStack, OpenStack } from "../../support/LocalStack.ts";
import * as Owner from "../../support/Owner.ts";

const owner = Owner.once();

const DeviceCode = Schema.Struct({
  device_code: Schema.String,
  user_code: Schema.String,
});

const Refusal = Schema.Struct({ error: Schema.String });

/** `dh login --no-browser` started, with the code it printed. */
const startLogin = (dh: Dh.Dh, apiUrl: string) =>
  Effect.gen(function* () {
    const login = yield* dh.start("--api-url", apiUrl, "login", "--no-browser");
    const [, userCode = ""] = yield* login.line(
      /\/device\?user_code=([A-Z0-9]+)/,
      "30 seconds",
    );
    return { login, userCode };
  });

/** The owner at the page, signed in with their password. */
const ownerAtPage = Effect.gen(function* () {
  const hosted = yield* HostedStack;
  const { email } = yield* owner;
  const browser = yield* Browser.make(hosted.apiUrl);
  const signedIn = yield* browser.signIn({ email, password: Owner.password });
  expect(signedIn.status).toBe(200);
  return browser;
});

journey(
  "denying the code in the browser makes dh login exit with a clear message, and stores nothing",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const dh = yield* Dh.make({ local: yield* OpenStack });
    const { login, userCode } = yield* startLogin(dh, hosted.apiUrl);
    const browser = yield* ownerAtPage;
    yield* browser.claim(userCode);
    expect((yield* browser.deny(userCode)).status).toBe(200);

    expect(yield* login.finished).toBe(1);
    expect(yield* login.outputOf("stderr")).toContain(
      "Sign-in was denied in the browser. Nothing was stored.",
    );
    expect(existsSync(join(dh.configDir, "credentials.json"))).toBe(false);
    // Plain commands still go to the local stack.
    const who = yield* dh.run("whoami");
    expect(who.stdout).toContain("(the local stack)");
    // With no address given and none remembered, it asks for one.
    const unknown = yield* dh.run("login", "--no-browser");
    expect(unknown.code).toBe(1);
    expect(unknown.stderr).toContain(
      "Which API? Give its address once, as --api-url",
    );
  }),
);

journey(
  "a code is approved once: approving it again is refused, and the login it made stands",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { email } = yield* owner;
    const dh = yield* Dh.make({ local: yield* OpenStack });
    const { login, userCode } = yield* startLogin(dh, hosted.apiUrl);
    const browser = yield* ownerAtPage;
    yield* browser.claim(userCode);
    expect((yield* browser.approve(userCode)).status).toBe(200);
    expect(yield* login.finished).toBe(0);

    const again = yield* browser.approve(userCode);
    expect(again.status).toBeGreaterThanOrEqual(400);
    expect(again.status).toBeLessThan(500);
    // Opened again, it is no longer waiting for anyone.
    const reopened = yield* browser.claim(userCode);
    expect(JSON.stringify(reopened.body)).not.toContain('"status":"pending"');

    const who = yield* dh.run("whoami");
    expect(who.code).toBe(0);
    expect(who.stdout).toContain(`Signed in as ${email}`);
  }),
);

journey(
  "a device code is the CLI's alone: another client id can neither ask for one nor redeem one",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const device = (path: string, json: unknown) =>
      Http.send("POST", `${hosted.apiUrl}/api/auth/device/${path}`, { json });

    const asked = yield* device("code", { client_id: "someone-else" });
    expect(asked.status).toBe(400);
    expect(Http.json(asked)).toMatchObject({ error: "invalid_client" });

    const issued = yield* device("code", { client_id: "durablehooks-cli" });
    expect(issued.status).toBe(200);
    const code = yield* Schema.decodeUnknownEffect(
      Schema.fromJsonString(DeviceCode),
    )(issued.text);
    // Approved by the owner, so only the client check stands in the way.
    const browser = yield* ownerAtPage;
    yield* browser.claim(code.user_code);
    expect((yield* browser.approve(code.user_code)).status).toBe(200);

    const redeemed = yield* device("token", {
      grant_type: "urn:ietf:params:oauth:grant-type:device_code",
      device_code: code.device_code,
      client_id: "someone-else",
    });
    expect(redeemed.status).toBe(400);
    expect(
      yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Refusal))(
        redeemed.text,
      ),
    ).toMatchObject({ error: "invalid_client" });
    expect(redeemed.text).not.toContain("access_token");
  }),
);

journey(
  "dh login when already signed in signs in again and keeps the environment chosen",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { email, environment, cli } = yield* owner;
    const dh = yield* cli();
    const staging = yield* environment("staging");
    expect((yield* dh.run("use", staging.id)).code).toBe(0);
    const before = yield* Owner.storedToken(dh, hosted.apiUrl);

    const { login, userCode } = yield* startLogin(dh, hosted.apiUrl);
    const browser = yield* ownerAtPage;
    yield* browser.claim(userCode);
    yield* browser.approve(userCode);
    expect(yield* login.finished).toBe(0);
    expect(yield* login.outputOf("stdout")).toContain(
      `Signed in to ${hosted.apiUrl} as ${email}.`,
    );

    const after = yield* Owner.storedToken(dh, hosted.apiUrl);
    expect(after._tag).toBe("Some");
    expect(after).not.toEqual(before);
    const who = yield* dh.json(
      Schema.Struct({ environmentId: Schema.NullOr(Schema.String) }),
      "whoami",
    );
    expect(who.environmentId).toBe(staging.id);
    // Back to production for the file's other journeys.
    expect((yield* dh.run("use", "production")).code).toBe(0);
  }),
);

journey(
  "dh login against a stack with sign-in off says there is nothing to sign in to",
  Effect.gen(function* () {
    const open = yield* OpenStack;
    const dh = yield* Dh.make({ local: open });
    const result = yield* dh.run(
      "--api-url",
      open.apiUrl,
      "login",
      "--no-browser",
    );
    expect(result.code).toBe(0);
    expect(result.stdout).toContain(
      `Sign-in is off on ${open.apiUrl}: there is nothing to sign in to. Commands work without it.`,
    );
    expect(result.stderr).not.toContain("/device?user_code=");
    expect(existsSync(join(dh.configDir, "credentials.json"))).toBe(false);
  }),
);

journey(
  "a person who has forgotten their password can ask for a reset",
  Effect.gen(function* () {
    const hosted = yield* HostedStack;
    const { email } = yield* owner;
    const asked = yield* Http.send(
      "POST",
      `${hosted.apiUrl}/api/auth/request-password-reset`,
      {
        headers: { origin: hosted.apiUrl },
        json: { email, redirectTo: "/device" },
      },
    );
    yield* gap(() => expect(asked.status).toBe(200));
  }),
  {
    failing:
      "known gap: it answers 400 `Reset password isn't enabled` (RESET_PASSWORD_DISABLED)",
  },
);
