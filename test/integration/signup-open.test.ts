/**
 * Sign-up open to anyone (`DURABLEHOOKS_SIGNUP_OPEN=true`), on a stack
 * that sends mail, which open sign-up needs: as a stranger finds it, with
 * an address on no list, no invitation and not an operator's.
 *
 * Anyone may make an account, and it has no session until the code mailed
 * to the address is entered; it is given no workspace, and makes its first
 * one as any account does; the account is no operator, so the control
 * plane refuses it; an operator can still disable it, and then it is
 * refused a session; and signing up is still limited per client address.
 * The control plane says sign-up is open, and the site's header offers
 * Sign up, which the web Worker reads from the same setting. Every other
 * lane leaves the setting unset, and their files see a stranger refused
 * (`accounts-mail`, `admin-tenants`).
 */
import { expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { Effect, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Lanes from "./Lanes.ts";
import * as Mailbox from "./Mailbox.ts";
import * as Stack from "./Stack.ts";

/** An address no other file or run used. */
const address = (who: string) => Lanes.person("signup-open", who);
const operatorEmail = address("operator");

const { test, stack } = Stack.make({ operators: [operatorEmail] });
const { timeout } = Stack;

const password = "correct horse battery staple";

interface Sent {
  readonly status: number;
  readonly cookie: string;
  readonly body: Record<string, unknown> | null;
}

/** One request, as a browser or a program sends it. */
const send = (
  url: string,
  init: {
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
      method: init.json === undefined ? "GET" : "POST",
      headers,
      redirect: "manual",
      ...(init.json === undefined ? {} : { body: JSON.stringify(init.json) }),
    });
    const text = await response.text();
    return {
      status: response.status,
      cookie: response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0])
        .join("; "),
      body: text === "" ? null : (JSON.parse(text) as Record<string, unknown>),
    };
  });

/** Calls one of the sign-in system's own endpoints on an origin. */
const auth = (
  origin: string,
  path: string,
  body: Record<string, string>,
  headers: Record<string, string> = {},
) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    return yield* send(`${origin}/api/auth${path}`, {
      headers: { origin, ...headers },
      json: body,
    });
  });

const signUp = (email: string, headers: Record<string, string> = {}) =>
  Effect.flatMap(stack, ({ apiUrl }) =>
    auth(
      apiUrl,
      "/sign-up/email",
      { name: email.split("@")[0]!, email, password },
      headers,
    ),
  );

const signIn = (origin: string, email: string) =>
  auth(origin, "/sign-in/email", { email, password });

const verify = (email: string) =>
  Effect.flatMap(stack, ({ apiUrl }) =>
    auth(apiUrl, "/email-otp/verify-email", {
      email,
      otp: Mailbox.newest(email, "verification").code,
      password,
    }),
  );

const SignedIn = Schema.Struct({
  token: Schema.String,
  user: Schema.Struct({ id: Schema.String }),
});

/** The typed API client, as the holder of a bearer token. */
const apiAs = (token: string) =>
  Effect.flatMap(stack, ({ apiUrl }) =>
    HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(token),
      ),
    }),
  );

/** Who the API says a bearer token stands for, or how it refuses. */
const whoami = (token: string) =>
  Effect.gen(function* () {
    const api = yield* apiAs(token);
    return yield* api.session.whoami().pipe(
      Effect.map((who) => who._tag),
      Effect.catchTag("Unauthorized", (refused) =>
        Effect.succeed(refused._tag),
      ),
    );
  });

/** A call to the admin API, from its own origin, with this cookie. */
const admin = (cookie: string, path: string, json?: object) =>
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    yield* Test.getWhenReady(`${adminUrl}/v1/operator`);
    return yield* send(`${adminUrl}${path}`, {
      headers: { cookie, origin: adminUrl },
      ...(json === undefined ? {} : { json }),
    });
  });

/** The operator, confirmed and signed in on the admin origin: its cookie. */
const operatorCookie = Effect.runSync(
  Effect.cached(
    Effect.gen(function* () {
      const { adminUrl } = yield* stack;
      expect((yield* signUp(operatorEmail)).status).toBe(200);
      expect((yield* verify(operatorEmail)).status).toBe(200);
      const signedIn = yield* signIn(adminUrl, operatorEmail);
      expect(signedIn.status).toBe(200);
      return signedIn.cookie;
    }),
  ),
);

test(
  "a stranger may sign up, and is signed in only once the code mailed to the address is entered",
  Effect.gen(function* () {
    const email = address("stranger");

    const signedUp = yield* signUp(email);
    const before = yield* Effect.flatMap(stack, ({ apiUrl }) =>
      signIn(apiUrl, email),
    );
    const confirmed = yield* verify(email);

    expect(signedUp.status).toBe(200);
    expect(signedUp.body?.["token"]).toBeNull();
    expect(before.status).toBe(403);
    expect(before.body?.["code"]).toBe("EMAIL_NOT_VERIFIED");
    expect(confirmed.status).toBe(200);
    const { token } = Schema.decodeUnknownSync(SignedIn)(confirmed.body);
    expect(yield* whoami(token)).toBe("SignedInUser");
  }),
  timeout,
);

test(
  "an account open sign-up made starts in no workspace, and makes its first one and its environment as their owner",
  Effect.gen(function* () {
    const email = address("newcomer");
    expect((yield* signUp(email)).status).toBe(200);
    const confirmed = yield* verify(email);
    const { token } = Schema.decodeUnknownSync(SignedIn)(confirmed.body);
    const api = yield* apiAs(token);

    // As the dashboard and `dh login` do for an account with nowhere to work.
    const before = yield* api.workspaces.list();
    const personal = yield* api.workspaces.create({
      payload: { name: "Personal" },
    });
    yield* api.environments.create({
      params: { workspaceId: personal.id },
      payload: { name: "production" },
    });
    const after = yield* api.workspaces.list();
    const members = yield* api.workspaces.members({
      params: { workspaceId: personal.id },
    });
    const environments = yield* api.environments.list({
      params: { workspaceId: personal.id },
    });

    expect(before).toEqual([]);
    expect(after.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: personal.id, name: "Personal" },
    ]);
    expect(members.map(({ email, role }) => ({ email, role }))).toEqual([
      { email, role: "owner" },
    ]);
    expect(environments.map(({ name }) => name)).toEqual(["production"]);
  }),
  timeout,
);

test(
  "an account open sign-up made is no operator: the control plane refuses it",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    const email = address("outsider");
    expect((yield* signUp(email)).status).toBe(200);
    expect((yield* verify(email)).status).toBe(200);
    const onWeb = yield* signIn(webUrl, email);

    expect(onWeb.status).toBe(200);
    for (const path of ["/v1/operator", "/v1/sign-up/addresses"]) {
      expect((yield* admin(onWeb.cookie, path)).status).toBe(403);
    }
  }),
  timeout,
);

test(
  "the control plane says sign-up is open, and an operator can still disable an account it made",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    const email = address("disabled");
    expect((yield* signUp(email)).status).toBe(200);
    const confirmed = yield* verify(email);
    const { user } = Schema.decodeUnknownSync(SignedIn)(confirmed.body);

    const mailing = yield* admin(cookie, "/v1/sign-up/mail");
    const disabled = yield* admin(cookie, `/v1/people/${user.id}/disable`, {
      reason: "abuse report 7",
    });
    const refused = yield* signIn(apiUrl, email);

    expect(mailing.body).toEqual({ mail: true, open: true });
    expect(disabled.status).toBe(200);
    expect(refused.status).toBe(403);
    expect(refused.body).toMatchObject({ code: "ACCOUNT_DISABLED" });
  }),
  timeout,
);

test(
  "the site's header offers Sign up, and the home page still starts locally",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    for (const path of ["/", "/pricing", "/docs/quickstart"]) {
      const page = yield* Effect.promise(() =>
        fetch(`${webUrl}${path}`).then((response) => response.text()),
      );
      const header = /<header[\s\S]*?<\/header>/.exec(page)?.[0] ?? "";
      expect({ path, signUp: header.includes('href="/app/sign-up"') }).toEqual({
        path,
        signUp: true,
      });
    }
    const home = yield* Effect.promise(() =>
      fetch(webUrl).then((response) => response.text()),
    );
    expect(home).toContain("npx durablehooks@latest demo");
  }),
  timeout,
);

test(
  "signing up is still limited per client address",
  Effect.gen(function* () {
    // A client address of this test's own: the limit counts per address.
    const from = { "cf-connecting-ip": "203.0.113.41" };

    const answers = [];
    for (const n of [1, 2, 3, 4]) {
      answers.push((yield* signUp(address(`limited-${n}`), from)).status);
    }

    expect(answers).toEqual([200, 200, 200, 429]);
  }),
  timeout,
);
