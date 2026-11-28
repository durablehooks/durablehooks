/**
 * The control plane, run as it is deployed: sign-in on, an operator's
 * address in `DURABLEHOOKS_OPERATORS`. An operator signs in on the admin
 * Worker's own origin and is told who they are, and the sign-in is in the
 * operator log. Everyone else is refused, and the admin API exists nowhere
 * but there. So does its app: the document at every address, under its
 * own policy, and its script, which the public origin does not serve.
 *
 * Requests are sent as a browser sends them, with `fetch` and the cookies
 * each origin set, so what is checked is what crosses the wire.
 */
import { expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import { Effect, Schema } from "effect";
import Stack from "../../alchemy.run.ts";

// Ports of their own, so the suite can run while `bun run dev` is up.
process.env["DURABLEHOOKS_DEV_INGEST_PORT"] ??= "4500";
process.env["DURABLEHOOKS_DEV_API_PORT"] ??= "4501";
process.env["DURABLEHOOKS_DEV_WEB_PORT"] ??= "4502";
process.env["DURABLEHOOKS_DEV_ADMIN_PORT"] ??= "4503";
process.env["DURABLEHOOKS_AUTH"] = "true";
// Built as a deploy builds it, whatever the shell running the tests says.
process.env["DURABLEHOOKS_DEVTOOLS"] = "false";
process.env["DURABLEHOOKS_SIGNUP_ALLOWLIST"] =
  "operator@example.test, tenant@example.test";
process.env["DURABLEHOOKS_OPERATORS"] = " Operator@Example.test ";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const stack = beforeAll(deploy(Stack));
afterAll(destroy(Stack));

const password = "correct horse battery staple";
const operatorEmail = "operator@example.test";
const tenantEmail = "tenant@example.test";

interface Sent {
  readonly status: number;
  readonly contentType: string | null;
  readonly text: string;
  readonly setCookies: ReadonlyArray<string>;
  /** The cookies set, as a `Cookie` header would carry them. */
  readonly cookie: string;
}

/** One request, as a browser or a program sends it. */
const send = (
  url: string,
  init: {
    readonly method?: string;
    readonly headers?: Record<string, string>;
    readonly json?: object;
  } = {},
) =>
  Effect.promise(async (): Promise<Sent> => {
    const headers = new Headers(init.headers);
    if (init.json !== undefined) {
      headers.set("content-type", "application/json");
    }
    const response = await fetch(url, {
      method: init.method ?? (init.json === undefined ? "GET" : "POST"),
      headers,
      redirect: "manual",
      ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
    });
    const setCookies = response.headers.getSetCookie();
    return {
      status: response.status,
      contentType: response.headers.get("content-type"),
      text: await response.text(),
      setCookies,
      cookie: setCookies.map((cookie) => cookie.split(";")[0]).join("; "),
    };
  });

const json = (sent: Sent): unknown => JSON.parse(sent.text);

/**
 * Signs in on an origin with these credentials, from that origin unless
 * `from` names another, or is `null` for a request with no `Origin`.
 */
const signIn = (
  origin: string,
  email: string,
  secret: string = password,
  from: string | null = origin,
) =>
  send(`${origin}/api/auth/sign-in/email`, {
    headers: from === null ? {} : { origin: from },
    json: { email, password: secret },
  });

/** Creates both accounts on the API, once; later calls change nothing. */
const accounts = Effect.gen(function* () {
  const { apiUrl, adminUrl } = yield* stack;
  yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
  yield* Test.getWhenReady(`${adminUrl}/v1/operator`);
  for (const [name, email] of [
    ["Operator", operatorEmail],
    ["Tenant", tenantEmail],
  ]) {
    yield* send(`${apiUrl}/api/auth/sign-up/email`, {
      headers: { origin: apiUrl },
      json: { name, email, password },
    });
  }
});

/** The operator, signed in on the admin origin: its cookie. */
const operatorCookie = Effect.gen(function* () {
  const { adminUrl } = yield* stack;
  yield* accounts;
  const signedIn = yield* signIn(adminUrl, operatorEmail);
  expect(signedIn.status).toBe(200);
  return signedIn.cookie;
});

const Operator = Schema.Struct({ userId: Schema.String, email: Schema.String });
const LogPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      action: Schema.String,
      operatorUserId: Schema.NullOr(Schema.String),
      operatorEmail: Schema.String,
      outcome: Schema.String,
    }),
  ),
  next: Schema.NullOr(Schema.String),
});

test(
  "an operator signs in on the admin origin, is told who they are, and the sign-in is logged",
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    const cookie = yield* operatorCookie;

    const whoami = yield* send(`${adminUrl}/v1/operator`, {
      headers: { cookie },
    });
    const me = yield* Schema.decodeUnknownEffect(Operator)(json(whoami));
    const log = yield* send(`${adminUrl}/v1/log?limit=5`, {
      headers: { cookie },
    });
    const page = yield* Schema.decodeUnknownEffect(LogPage)(json(log));

    expect(whoami.status).toBe(200);
    expect(me.email).toBe(operatorEmail);
    expect(cookie).toContain("better-auth.session_token=");
    expect(log.status).toBe(200);
    // The newest entry is the sign-in just made, ended with its account.
    expect(page.items[0]).toMatchObject({
      action: "operator.sign-in",
      operatorEmail,
      operatorUserId: me.userId,
      outcome: "succeeded",
    });
  }),
  { timeout: 120_000 },
);

test(
  "an operator's wrong password is logged as a failed sign-in",
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    const cookie = yield* operatorCookie;

    const refused = yield* signIn(adminUrl, operatorEmail, "not the password");
    const page = yield* Schema.decodeUnknownEffect(LogPage)(
      json(yield* send(`${adminUrl}/v1/log`, { headers: { cookie } })),
    );

    expect(refused.status).toBe(401);
    expect(page.items[0]).toMatchObject({
      action: "operator.sign-in",
      operatorUserId: null,
      outcome: "failed",
    });
  }),
  { timeout: 120_000 },
);

test(
  "signed out, the admin API answers 401",
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    yield* accounts;

    for (const path of ["/v1/operator", "/v1/log"]) {
      const sent = yield* send(`${adminUrl}${path}`);
      expect(sent.status).toBe(401);
      expect(json(sent)).toMatchObject({ _tag: "Unauthorized" });
    }
  }),
  { timeout: 120_000 },
);

test(
  "someone who is not an operator is answered as a wrong password, and given no session",
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    yield* accounts;

    const tenant = yield* signIn(adminUrl, tenantEmail);
    const nobody = yield* signIn(adminUrl, "nobody@example.test");
    const wrongPassword = yield* signIn(
      adminUrl,
      operatorEmail,
      "not the password",
    );

    expect(wrongPassword.status).toBe(401);
    for (const refused of [tenant, nobody]) {
      expect(refused.status).toBe(wrongPassword.status);
      expect(json(refused)).toEqual(json(wrongPassword));
      expect(refused.contentType).toBe(wrongPassword.contentType);
      expect(refused.setCookies).toEqual([]);
    }
  }),
  { timeout: 120_000 },
);

test(
  "a tenant's session from the web origin is refused 403 on the admin origin",
  Effect.gen(function* () {
    const { adminUrl, webUrl } = yield* stack;
    yield* accounts;

    const onWeb = yield* signIn(webUrl, tenantEmail);
    const presented = yield* send(`${adminUrl}/v1/operator`, {
      headers: { cookie: onWeb.cookie },
    });

    expect(onWeb.status).toBe(200);
    expect(presented.status).toBe(403);
    expect(json(presented)).toMatchObject({ _tag: "Forbidden" });
  }),
  { timeout: 120_000 },
);

test(
  "a bearer session token, even an operator's, is not accepted",
  Effect.gen(function* () {
    const { adminUrl, apiUrl } = yield* stack;
    yield* accounts;
    // A session token as `dh login` keeps one: the operator's own.
    const onApi = yield* signIn(apiUrl, operatorEmail);
    const { token } = yield* Schema.decodeUnknownEffect(
      Schema.Struct({ token: Schema.String }),
    )(json(onApi));

    const presented = yield* send(`${adminUrl}/v1/operator`, {
      headers: { authorization: `Bearer ${token}` },
    });
    const throughSession = yield* send(`${adminUrl}/api/auth/get-session`, {
      headers: { authorization: `Bearer ${token}` },
    });

    expect(presented.status).toBe(401);
    expect(throughSession.status).toBe(200);
    expect(json(throughSession)).toBeNull();
  }),
  { timeout: 120_000 },
);

test(
  "a request that changes something is refused without the admin origin's own Origin",
  Effect.gen(function* () {
    const { adminUrl, webUrl } = yield* stack;
    const cookie = yield* operatorCookie;

    // Sign-in and sign-out are the requests here that change something.
    const fromElsewhere = yield* signIn(
      adminUrl,
      operatorEmail,
      password,
      "https://elsewhere.example",
    );
    const fromWeb = yield* signIn(adminUrl, operatorEmail, password, webUrl);
    const fromNowhere = yield* signIn(adminUrl, operatorEmail, password, null);
    const signOutElsewhere = yield* send(`${adminUrl}/api/auth/sign-out`, {
      headers: { cookie, origin: "https://elsewhere.example" },
      json: {},
    });
    const stillIn = yield* send(`${adminUrl}/v1/operator`, {
      headers: { cookie },
    });

    const refusals = [fromElsewhere, fromWeb, fromNowhere, signOutElsewhere];
    expect(refusals.map((refused) => refused.status)).toEqual([
      403, 403, 403, 403,
    ]);
    for (const refused of refusals) {
      expect(json(refused)).toMatchObject({ _tag: "Forbidden" });
      expect(refused.setCookies).toEqual([]);
    }
    expect(stillIn.status).toBe(200);

    // From its own origin, sign-out ends the session.
    const signedOut = yield* send(`${adminUrl}/api/auth/sign-out`, {
      headers: { cookie, origin: adminUrl },
      json: {},
    });
    const afterwards = yield* send(`${adminUrl}/v1/operator`, {
      headers: { cookie },
    });
    expect(signedOut.status).toBe(200);
    expect(afterwards.status).toBe(401);
  }),
  { timeout: 120_000 },
);

test(
  "the public API and the web origin answer the admin API's paths as any unknown path",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* stack;
    const cookie = yield* operatorCookie;

    for (const origin of [apiUrl, webUrl]) {
      const unknown = yield* send(`${origin}/v1/no-such-path`, {
        headers: { cookie },
      });
      for (const path of ["/v1/operator", "/v1/log"]) {
        const sent = yield* send(`${origin}${path}`, { headers: { cookie } });
        expect(sent.status).toBe(unknown.status);
        expect(sent.text).toBe(unknown.text);
      }
      expect(unknown.status).toBe(404);
    }
  }),
  { timeout: 120_000 },
);

test(
  "the admin origin passes on no other sign-in endpoint, and no unknown path of its API",
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    yield* accounts;
    const fromHere = { origin: adminUrl };

    const refused = yield* Effect.all([
      send(`${adminUrl}/api/auth/sign-up/email`, {
        headers: fromHere,
        json: { name: "Late", email: tenantEmail, password },
      }),
      send(`${adminUrl}/api/auth/organization/create`, {
        headers: fromHere,
        json: { name: "Mine", slug: "mine" },
      }),
      send(`${adminUrl}/api/auth/device/code`, {
        headers: fromHere,
        json: { client_id: "durablehooks-cli" },
      }),
      send(`${adminUrl}/api/auth/ok`),
      send(`${adminUrl}/v1/no-such-path`),
      send(`${adminUrl}/assets/main.js`),
    ]);

    expect(refused.map((sent) => sent.status)).toEqual([
      404, 404, 404, 404, 404, 404,
    ]);
    for (const sent of refused) {
      expect(sent.contentType ?? "").not.toContain("text/html");
    }
  }),
  { timeout: 120_000 },
);

test(
  "the admin origin serves its app at every address, under its own policy, and the public origin does not",
  Effect.gen(function* () {
    const { adminUrl, webUrl } = yield* stack;
    yield* accounts;
    const headers = (url: string) =>
      Effect.promise(async () => {
        const response = await fetch(url, { redirect: "manual" });
        return {
          status: response.status,
          headers: Object.fromEntries(response.headers),
          text: await response.text(),
        };
      });

    // Signed out, as anyone who opens the address is at first: the page is
    // the same, and its script shows the way in.
    for (const path of ["/", "/log", "/workspaces/ws_1/environments/env_1"]) {
      const page = yield* headers(`${adminUrl}${path}`);
      expect(page.status).toBe(200);
      expect(page.headers["content-type"]).toBe("text/html; charset=utf-8");
      expect(page.headers["cache-control"]).toBe("no-store");
      expect(page.headers["x-robots-tag"]).toBe("noindex, nofollow");
      expect(page.headers["x-content-type-options"]).toBe("nosniff");
      expect(page.headers["x-frame-options"]).toBe("DENY");
      const policy = (page.headers["content-security-policy"] ?? "").split(
        "; ",
      );
      expect(policy).toContain("default-src 'none'");
      expect(policy).toContain("script-src 'self'");
      expect(policy).toContain("connect-src 'self'");
      expect(policy).toContain("frame-ancestors 'none'");
      expect(page.text).toContain(
        '<script type="module" src="/assets/admin.js"></script>',
      );
    }

    const script = yield* headers(`${adminUrl}/assets/admin.js`);
    const styles = yield* headers(`${adminUrl}/assets/admin.css`);
    expect(script.status).toBe(200);
    expect(script.headers["content-type"]).toContain("javascript");
    expect(script.text).toContain("Sign in to the control plane");
    expect(styles.status).toBe(200);
    expect(styles.headers["content-type"]).toContain("text/css");

    // The public origin has the dashboard's files, and none of these.
    const onWeb = yield* headers(`${webUrl}/assets/admin.js`);
    expect(onWeb.status).toBe(404);
    expect(onWeb.text).not.toContain("Sign in to the control plane");
    expect((yield* headers(`${webUrl}/assets/admin.css`)).status).toBe(404);
    const dashboard = yield* headers(`${webUrl}/assets/main.js`);
    expect(dashboard.status).toBe(200);
    expect(dashboard.text).not.toContain("Sign in to the control plane");
  }),
  { timeout: 120_000 },
);
