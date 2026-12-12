/**
 * The control plane, run as it is deployed: sign-in on, an operator's
 * address on the operators' list. Locally that list is the
 * `DURABLEHOOKS_OPERATORS` secret the stack makes in the simulator from the
 * variable its lane sets (`Lanes.ts`), read by the Workers through the same binding a
 * deployed stack has. The operators are on no sign-up list: an operator's
 * address may always sign up. An operator signs in on the admin
 * Worker's own origin and is told who they are, and who the operators
 * are, and the sign-in is in the operator log. Everyone else is refused, and the admin API exists nowhere
 * but there. So does its app: the document at every address, under its
 * own policy, and its script, which the public origin does not serve.
 *
 * Requests are sent as a browser sends them, with `fetch` and the cookies
 * each origin set, so what is checked is what crosses the wire.
 */
import { expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { Effect, Schema } from "effect";
import * as Stack from "./Stack.ts";

const password = "correct horse battery staple";
const operatorEmail = "operator@example.test";
const founderEmail = "founder@example.test";
const tenantEmail = "tenant@example.test";

// Sign-in on (the `hosted` lane, `Lanes.ts`, whose operators' list starts
// ` Operator@Example.test , founder@example.test`, as a person might write
// it). The lane's other files are on the same stack, so what this file
// reads of the operators' list and the log is narrowed to its own.
const { test, stack } = Stack.make({
  operators: [operatorEmail, founderEmail],
  signUp: [tenantEmail],
});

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
    const log = yield* send(
      `${adminUrl}/v1/log?limit=5&operator=${operatorEmail}`,
      { headers: { cookie } },
    );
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
  Stack.timeout,
);

test(
  "an operator's address may sign up though no sign-up list names it, and a stranger's may not",
  Effect.gen(function* () {
    const { apiUrl, adminUrl } = yield* stack;
    yield* accounts;

    const founder = yield* send(`${apiUrl}/api/auth/sign-up/email`, {
      headers: { origin: apiUrl },
      json: { name: "Founder", email: "Founder@Example.test", password },
    });
    const stranger = yield* send(`${apiUrl}/api/auth/sign-up/email`, {
      headers: { origin: apiUrl },
      json: { name: "Stranger", email: "stranger@example.test", password },
    });
    const signedIn = yield* signIn(adminUrl, founderEmail);

    expect(founder.status).toBe(200);
    expect(stranger.status).toBe(403);
    expect(signedIn.status).toBe(200);
  }),
  Stack.timeout,
);

const OperatorAddresses = Schema.Array(
  Schema.Struct({
    email: Schema.String,
    person: Schema.NullOr(
      Schema.Struct({ id: Schema.String, email: Schema.String }),
    ),
    you: Schema.Boolean,
  }),
);

test(
  "an operator is shown who the operators are, each with their account, and anyone else is refused",
  Effect.gen(function* () {
    const { apiUrl, adminUrl, webUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    // The founder signs up, if no test has yet: an operator's address may.
    yield* send(`${apiUrl}/api/auth/sign-up/email`, {
      headers: { origin: apiUrl },
      json: { name: "Founder", email: founderEmail, password },
    });
    // The newest row of this operator's, who reads below.
    const newest = `${adminUrl}/v1/log?limit=1&operator=${operatorEmail}`;
    const before = yield* Schema.decodeUnknownEffect(LogPage)(
      json(yield* send(newest, { headers: { cookie } })),
    );

    const listed = yield* send(`${adminUrl}/v1/operators`, {
      headers: { cookie },
    });
    const operators = yield* Schema.decodeUnknownEffect(OperatorAddresses)(
      json(listed),
    );
    const me = yield* Schema.decodeUnknownEffect(Operator)(
      json(yield* send(`${adminUrl}/v1/operator`, { headers: { cookie } })),
    );
    const after = yield* Schema.decodeUnknownEffect(LogPage)(
      json(yield* send(newest, { headers: { cookie } })),
    );

    expect(listed.status).toBe(200);
    // In the secret's order, as compared: trimmed and in lower case. The
    // list starts with this file's two; the lane's other files' follow.
    expect(operators.slice(0, 2).map((entry) => entry.email)).toEqual([
      operatorEmail,
      founderEmail,
    ]);
    // Only the operator asking is `you`.
    expect(operators.map((entry) => entry.you)).toEqual(
      operators.map((_, index) => index === 0),
    );
    expect(operators[0]?.person?.id).toBe(me.userId);
    expect(operators[1]?.person?.email.toLowerCase()).toBe(founderEmail);
    // A read: nothing is logged.
    expect(after.items[0]?.id).toBe(before.items[0]?.id);

    // A tenant signed in on the web origin is refused, as everywhere here.
    const onWeb = yield* signIn(webUrl, tenantEmail);
    const tenant = yield* send(`${adminUrl}/v1/operators`, {
      headers: { cookie: onWeb.cookie },
    });
    expect(tenant.status).toBe(403);
    expect(json(tenant)).toMatchObject({ _tag: "Forbidden" });
    expect(tenant.text).not.toContain(founderEmail);
  }),
  Stack.timeout,
);

test(
  "an operator's wrong password is logged as a failed sign-in",
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    const cookie = yield* operatorCookie;

    const refused = yield* signIn(adminUrl, operatorEmail, "not the password");
    const page = yield* Schema.decodeUnknownEffect(LogPage)(
      json(
        yield* send(`${adminUrl}/v1/log?operator=${operatorEmail}`, {
          headers: { cookie },
        }),
      ),
    );

    expect(refused.status).toBe(401);
    expect(page.items[0]).toMatchObject({
      action: "operator.sign-in",
      operatorUserId: null,
      outcome: "failed",
    });
  }),
  Stack.timeout,
);

test(
  "signed out, the admin API answers 401",
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    yield* accounts;

    for (const path of [
      "/v1/operator",
      "/v1/operators",
      "/v1/log",
      "/v1/settings/slack",
    ]) {
      const sent = yield* send(`${adminUrl}${path}`);
      expect(sent.status).toBe(401);
      expect(json(sent)).toMatchObject({ _tag: "Unauthorized" });
    }
  }),
  Stack.timeout,
);

test(
  "with no canary, its report is null, it has no events, and there is nothing to run",
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    const cookie = yield* operatorCookie;

    const report = yield* send(`${adminUrl}/v1/canary`, {
      headers: { cookie },
    });
    const events = yield* send(`${adminUrl}/v1/canary/events`, {
      headers: { cookie },
    });
    const event = yield* send(`${adminUrl}/v1/canary/events/evt_1`, {
      headers: { cookie },
    });

    const run = yield* send(`${adminUrl}/v1/canary/runs`, {
      headers: { cookie, origin: adminUrl },
      json: {},
    });
    const logged = yield* send(`${adminUrl}/v1/log?action=canary.run`, {
      headers: { cookie },
    });

    expect(report.status).toBe(200);
    expect(json(report)).toEqual({ report: null });
    for (const sent of [events, event, run]) {
      expect(sent.status).toBe(404);
      expect(json(sent)).toMatchObject({ _tag: "CanaryNotConfigured" });
    }
    // Nothing was attempted, so nothing is in the log.
    expect(json(logged)).toMatchObject({ items: [] });
  }),
  Stack.timeout,
);

test(
  "with no Slack app, the settings say so and nothing can be chosen, and a choice must come from the admin origin",
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    const choice = {
      expectedRevision: 0,
      usage: null,
      deploys: null,
      growth: "C0GROWTH01",
      alerts: null,
      reason: "where notices go",
    };

    const shown = yield* send(`${adminUrl}/v1/settings/slack`, {
      headers: { cookie },
    });
    const chosen = yield* send(`${adminUrl}/v1/settings/slack`, {
      method: "PUT",
      headers: { cookie, origin: adminUrl },
      json: choice,
    });
    const fromElsewhere = yield* send(`${adminUrl}/v1/settings/slack`, {
      method: "PUT",
      headers: { cookie, origin: "https://elsewhere.example" },
      json: choice,
    });
    const byName = yield* send(`${adminUrl}/v1/settings/slack`, {
      method: "PUT",
      headers: { cookie, origin: adminUrl },
      json: { ...choice, growth: "#growth" },
    });
    const logged = yield* send(`${adminUrl}/v1/log?action=slack.channels`, {
      headers: { cookie },
    });

    expect(shown.status).toBe(200);
    expect(json(shown)).toEqual({
      app: { _tag: "NotSet" },
      channels: { _tag: "NotAsked" },
      choice: null,
    });
    expect(chosen.status).toBe(409);
    expect(json(chosen)).toMatchObject({ _tag: "SlackNotSet" });
    expect(fromElsewhere.status).toBe(403);
    expect(json(fromElsewhere)).toMatchObject({ _tag: "Forbidden" });
    // A channel is given by its ID, never its name.
    expect(byName.status).toBe(400);
    // Nothing was attempted, so nothing is in the log.
    expect(json(logged)).toMatchObject({ items: [] });
  }),
  Stack.timeout,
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
  Stack.timeout,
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
  Stack.timeout,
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
  Stack.timeout,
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
  Stack.timeout,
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
      for (const path of [
        "/v1/operator",
        "/v1/operators",
        "/v1/operator-sign-in",
        "/v1/log",
        "/v1/canary",
        "/v1/canary/events",
        "/v1/canary/events/x",
        "/v1/canary/runs",
        "/v1/log?targetKind=environment&targetId=env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
        "/v1/directory/find?q=acme",
        "/v1/directory/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC/deliveries",
        "/v1/settings/slack",
      ]) {
        const sent = yield* send(`${origin}${path}`, { headers: { cookie } });
        expect(sent.status).toBe(unknown.status);
        expect(sent.text).toBe(unknown.text);
      }
      expect(unknown.status).toBe(404);
    }
  }),
  Stack.timeout,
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
  Stack.timeout,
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
  Stack.timeout,
);
