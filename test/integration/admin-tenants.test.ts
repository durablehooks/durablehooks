/**
 * The control plane's work across tenants, run as it is deployed: sign-in
 * on, an operator on `DURABLEHOOKS_OPERATORS`. An operator decides who may
 * sign up, sees and signs out people, disables and enables them, reads the
 * directory and an environment's counts and deliveries, and revokes keys;
 * each change is in the operator log. What tenants do is done through the
 * public API and ingest, as they do it.
 *
 * Nothing of a tenant's webhooks reaches an operator: a marker put in a
 * webhook's body, in one of its headers and in its destination's path and
 * query is looked for in every answer the admin origin gives.
 *
 * Requests to the admin origin are sent as a browser sends them, with the
 * cookie it set and its own `Origin`.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Effect, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import Stack from "../../alchemy.run.ts";

// Ports of their own, so the suite can run while `bun run dev` is up.
process.env["DURABLEHOOKS_DEV_INGEST_PORT"] ??= "4500";
process.env["DURABLEHOOKS_DEV_API_PORT"] ??= "4501";
process.env["DURABLEHOOKS_DEV_WEB_PORT"] ??= "4502";
process.env["DURABLEHOOKS_DEV_ADMIN_PORT"] ??= "4503";
process.env["DURABLEHOOKS_AUTH"] = "true";
// Built as a deploy builds it, whatever the shell running the tests says.
process.env["DURABLEHOOKS_DEVTOOLS"] = "false";
// Only the operator is on the deployment's list: everyone else in this
// file is let in by an operator.
process.env["DURABLEHOOKS_SIGNUP_ALLOWLIST"] = "operator@example.test";
process.env["DURABLEHOOKS_OPERATORS"] = "operator@example.test";

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});

const stack = beforeAll(deploy(Stack));
afterAll(destroy(Stack));

const password = "correct horse battery staple";
const operatorEmail = "operator@example.test";
const marker = "marker-c0ffee-5e";

/** What the destination server was sent. */
const received: Array<string> = [];
let destination: ReturnType<typeof Bun.serve>;

beforeAllBun(() => {
  destination = Bun.serve({
    port: 0,
    fetch: async (request) => {
      received.push(await request.text());
      return new Response("thanks");
    },
  });
});

afterAllBun(() => destination.stop(true));

/** A fresh address, so a test never meets an account another made. */
const fresh = (name: string) =>
  `${name}-${crypto.randomUUID().slice(0, 8)}@example.test`;

interface Sent {
  readonly status: number;
  readonly text: string;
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
    return {
      status: response.status,
      text: await response.text(),
      cookie: response.headers
        .getSetCookie()
        .map((cookie) => cookie.split(";")[0])
        .join("; "),
    };
  });

const json = (sent: Sent): unknown => JSON.parse(sent.text);

/** Every answer the admin origin gave in this file, for the marker. */
const adminAnswers: Array<string> = [];

/** A call to the admin API, from its own origin, with this cookie. */
const admin = (cookie: string, path: string, body?: object) =>
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    const sent = yield* send(`${adminUrl}${path}`, {
      headers: { cookie, origin: adminUrl },
      ...(body === undefined ? {} : { json: body }),
    });
    adminAnswers.push(sent.text);
    return sent;
  });

/** Signs up on the API. */
const signUp = (email: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    return yield* send(`${apiUrl}/api/auth/sign-up/email`, {
      headers: { origin: apiUrl },
      json: { name: email.split("@")[0], email, password },
    });
  });

/** Signs in on an origin with a password. */
const signIn = (origin: string, email: string) =>
  send(`${origin}/api/auth/sign-in/email`, {
    headers: { origin },
    json: { email, password },
  });

const Token = Schema.Struct({ token: Schema.String });
const SignedIn = Schema.Struct({
  token: Schema.String,
  user: Schema.Struct({ id: Schema.String }),
});

/** The operator, signed in on the admin origin: its cookie. */
const operatorCookie = Effect.gen(function* () {
  const { adminUrl } = yield* stack;
  yield* signUp(operatorEmail);
  yield* Test.getWhenReady(`${adminUrl}/v1/operator`);
  const signedIn = yield* signIn(adminUrl, operatorEmail);
  expect(signedIn.status).toBe(200);
  return signedIn.cookie;
});

/**
 * A tenant an operator let in, signed up and signed in on the API: their
 * address, account and bearer token.
 */
const tenant = (name: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    const email = fresh(name);
    const allowed = yield* admin(cookie, "/v1/sign-up/addresses", { email });
    expect(allowed.status).toBe(200);
    expect((yield* signUp(email)).status).toBe(200);
    const signedIn = yield* signIn(apiUrl, email);
    const { token, user } = yield* Schema.decodeUnknownEffect(SignedIn)(
      json(signedIn),
    );
    return { email, userId: user.id, token };
  });

/** The public API as someone holding this bearer token. */
const apiAs = (token: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    return yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(token),
      ),
    });
  });

/** Whether a bearer token still works on the public API. */
const works = (token: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const sent = yield* send(`${apiUrl}/v1/whoami`, {
      headers: { authorization: `Bearer ${token}` },
    });
    return sent.status;
  });

const LogPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      action: Schema.String,
      target: Schema.NullOr(
        Schema.Struct({ kind: Schema.String, id: Schema.String }),
      ),
      reason: Schema.NullOr(Schema.String),
      outcome: Schema.String,
    }),
  ),
});

/** The newest entries of the operator log. */
const logged = (cookie: string) =>
  Effect.gen(function* () {
    const page = yield* admin(cookie, "/v1/log?limit=100");
    return (yield* Schema.decodeUnknownEffect(LogPage)(json(page))).items;
  });

test(
  "an address an operator adds can sign up, and one they remove no longer can",
  Effect.gen(function* () {
    const cookie = yield* operatorCookie;
    const added = fresh("added");
    const removed = fresh("removed");

    const before = yield* signUp(added);
    yield* admin(cookie, "/v1/sign-up/addresses", {
      email: added,
      reason: "invited by sales",
    });
    yield* admin(cookie, "/v1/sign-up/addresses", { email: removed });
    const gone = yield* admin(cookie, "/v1/sign-up/addresses/remove", {
      email: removed,
      reason: "left the pilot",
    });
    const listed = yield* admin(cookie, "/v1/sign-up/addresses");
    const configured = yield* admin(cookie, "/v1/sign-up/addresses/remove", {
      email: operatorEmail,
    });

    expect(before.status).toBe(403);
    expect((yield* signUp(added)).status).toBe(200);
    expect(gone.status).toBe(204);
    expect((yield* signUp(removed)).status).toBe(403);
    expect(json(listed)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ email: added, configured: false }),
        expect.objectContaining({
          email: operatorEmail,
          configured: true,
          added: null,
        }),
      ]),
    );
    expect(JSON.stringify(json(listed))).not.toContain(removed);
    expect(configured.status).toBe(404);
    const log = yield* logged(cookie);
    expect(log).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "sign-up.allow",
          target: { kind: "sign-up-address", id: added },
          reason: "invited by sales",
          outcome: "succeeded",
        }),
        expect.objectContaining({
          action: "sign-up.disallow",
          target: { kind: "sign-up-address", id: removed },
          reason: "left the pilot",
          outcome: "succeeded",
        }),
      ]),
    );
  }),
  { timeout: 120_000 },
);

test(
  "a person is listed with their workspaces, and ending their sessions signs them out",
  Effect.gen(function* () {
    const cookie = yield* operatorCookie;
    const person = yield* tenant("listed");
    const api = yield* apiAs(person.token);
    yield* api.workspaces.create({ payload: { name: "Listed Ltd" } });

    const page = yield* admin(
      cookie,
      `/v1/people?email=${encodeURIComponent(person.email.toUpperCase())}`,
    );
    const detail = yield* admin(cookie, `/v1/people/${person.userId}`);
    const before = yield* works(person.token);
    const ended = yield* admin(
      cookie,
      `/v1/people/${person.userId}/end-sessions`,
      {},
    );
    const missing = yield* admin(cookie, "/v1/people/user_nobody");

    expect(page.status).toBe(200);
    expect(json(page)).toMatchObject({
      items: [
        {
          id: person.userId,
          email: person.email,
          workspaceCount: 1,
          disabledAt: null,
        },
      ],
      next: null,
    });
    expect(json(detail)).toMatchObject({
      person: { id: person.userId },
      workspaces: [{ name: "Listed Ltd", role: "owner" }],
    });
    const { sessions } = json(detail) as {
      sessions: ReadonlyArray<Record<string, unknown>>;
    };
    expect(sessions.length).toBeGreaterThan(0);
    expect(detail.text).not.toContain(person.token);
    expect(before).toBe(200);
    expect(json(ended)).toEqual({ ended: sessions.length });
    expect(yield* works(person.token)).toBe(401);
    expect(missing.status).toBe(404);
    expect(yield* logged(cookie)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "person.end-sessions",
          target: { kind: "user", id: person.userId },
          reason: null,
          outcome: "succeeded",
        }),
      ]),
    );
  }),
  { timeout: 120_000 },
);

test(
  "a disabled person is signed out at once and cannot sign in, until enabled",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    const person = yield* tenant("disabled");
    const onWeb = yield* signIn(webUrl, person.email);

    const disabled = yield* admin(
      cookie,
      `/v1/people/${person.userId}/disable`,
      { reason: "abuse report 12" },
    );
    const withToken = yield* works(person.token);
    const withCookie = yield* send(`${webUrl}/v1/whoami`, {
      headers: { cookie: onWeb.cookie },
    });
    const withPassword = yield* signIn(apiUrl, person.email);
    const withoutReason = yield* admin(
      cookie,
      `/v1/people/${person.userId}/enable`,
      {},
    );
    const enabled = yield* admin(cookie, `/v1/people/${person.userId}/enable`, {
      reason: "appeal upheld",
    });
    const again = yield* signIn(apiUrl, person.email);

    expect(onWeb.status).toBe(200);
    expect(disabled.status).toBe(200);
    expect(
      (json(disabled) as { disabledAt: unknown }).disabledAt,
    ).not.toBeNull();
    expect(withToken).toBe(401);
    expect(withCookie.status).toBe(401);
    expect(withPassword.status).toBe(403);
    expect(json(withPassword)).toMatchObject({ code: "ACCOUNT_DISABLED" });
    expect(withoutReason.status).toBe(400);
    expect(json(enabled)).toMatchObject({ disabledAt: null });
    expect(again.status).toBe(200);
    const { token } = yield* Schema.decodeUnknownEffect(Token)(json(again));
    expect(yield* works(token)).toBe(200);
    expect(yield* logged(cookie)).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "person.disable",
          target: { kind: "user", id: person.userId },
          reason: "abuse report 12",
          outcome: "succeeded",
        }),
        expect.objectContaining({
          action: "person.enable",
          target: { kind: "user", id: person.userId },
          reason: "appeal upheld",
          outcome: "succeeded",
        }),
      ]),
    );
  }),
  { timeout: 120_000 },
);

test(
  "an operator's account cannot be disabled",
  Effect.gen(function* () {
    const cookie = yield* operatorCookie;
    const me = (yield* Schema.decodeUnknownEffect(
      Schema.Struct({ userId: Schema.String }),
    )(json(yield* admin(cookie, "/v1/operator")))).userId;

    const refused = yield* admin(cookie, `/v1/people/${me}/disable`, {
      reason: "a slip of the hand",
    });

    expect(refused.status).toBe(409);
    expect(json(refused)).toMatchObject({ _tag: "OperatorAccount" });
    expect((yield* admin(cookie, "/v1/operator")).status).toBe(200);
    expect((yield* logged(cookie))[0]).toMatchObject({
      action: "person.disable",
      target: { kind: "user", id: me },
      outcome: "failed",
    });
  }),
  { timeout: 120_000 },
);

test(
  "the directory shows a tenant's workspace, environment and keys, and the webhooks' outcome but none of their content",
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    const owner = yield* tenant("owner");
    const api = yield* apiAs(owner.token);
    const name = `Marked ${crypto.randomUUID().slice(0, 8)}`;
    const workspace = yield* api.workspaces.create({ payload: { name } });
    const environment = yield* api.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    const issued = yield* api.keys.issue({
      params: { environmentId: environment.id },
      payload: { name: "ci" },
    });
    yield* api.routing.apply({
      params: { environmentId: environment.id },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          receiver: {
            url: `http://localhost:${destination.port}/hooks/${marker}?token=${marker}`,
          },
        },
        connections: [{ source: "stripe", destination: "receiver" }],
      }),
    });

    const posted = yield* send(`${ingestUrl}/in/${environment.slug}/stripe`, {
      headers: { "x-marker": marker },
      json: { secret: marker },
    });
    const view = yield* admin(
      cookie,
      `/v1/directory/environments/${environment.id}?window=1h`,
    ).pipe(
      Effect.flatMap((sent) => {
        const body = json(sent) as {
          deliveries: ReadonlyArray<{ status: string }>;
        };
        return body.deliveries[0]?.status === "delivered"
          ? Effect.succeed(sent)
          : Effect.fail("not yet delivered");
      }),
      Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 80 }),
    );
    const listed = yield* admin(
      cookie,
      `/v1/directory/workspaces?name=${encodeURIComponent(name.toLowerCase())}`,
    );
    const detail = yield* admin(
      cookie,
      `/v1/directory/workspaces/${workspace.id}`,
    );
    const people = yield* admin(cookie, "/v1/people?limit=100");
    const person = yield* admin(cookie, `/v1/people/${owner.userId}`);
    yield* logged(cookie);

    expect(posted.status).toBe(200);
    expect(received.some((body) => body.includes(marker))).toBe(true);
    expect(json(listed)).toMatchObject({
      items: [
        {
          id: workspace.id,
          name,
          memberCount: 1,
          environmentCount: 1,
        },
      ],
    });
    expect(json(detail)).toMatchObject({
      members: [{ userId: owner.userId, email: owner.email, role: "owner" }],
      environments: [{ id: environment.id, slug: environment.slug }],
    });
    expect(json(view)).toMatchObject({
      record: {
        environment: { id: environment.id, slug: environment.slug },
        workspace: { id: workspace.id, name },
        keys: [{ id: issued.key.id, hint: issued.key.hint, revokedAt: null }],
      },
      activity: { window: "1h", received: 1, delivered: 1 },
      deliveries: [
        {
          source: "stripe",
          status: "delivered",
          destinationHost: `localhost:${destination.port}`,
          attemptCount: 1,
          responseStatus: 200,
          lastOutcome: "Responded",
        },
      ],
      presence: { listening: false },
    });
    expect(view.text).not.toContain(issued.secret);
    for (const answer of [view, listed, detail, people, person]) {
      expect(answer.status).toBe(200);
    }
    for (const answer of adminAnswers) {
      expect(answer).not.toContain(marker);
    }
  }),
  { timeout: 120_000 },
);

test(
  "a key an operator revokes stops working on the public API",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    const owner = yield* tenant("keyholder");
    const api = yield* apiAs(owner.token);
    const workspace = yield* api.workspaces.create({
      payload: { name: "Keys" },
    });
    const environment = yield* api.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    const issued = yield* api.keys.issue({
      params: { environmentId: environment.id },
      payload: { name: "deploys" },
    });
    const withKey = () =>
      send(`${apiUrl}/v1/environments/${environment.id}`, {
        headers: { authorization: `Bearer ${issued.secret}` },
      });

    const before = yield* withKey();
    const withoutReason = yield* admin(
      cookie,
      `/v1/directory/keys/${issued.key.id}/revoke`,
      {},
    );
    const revoked = yield* admin(
      cookie,
      `/v1/directory/keys/${issued.key.id}/revoke`,
      { reason: "leaked in a public repository" },
    );
    const after = yield* withKey();

    expect(before.status).toBe(200);
    expect(withoutReason.status).toBe(400);
    expect(json(revoked)).toMatchObject({ id: issued.key.id });
    expect((json(revoked) as { revokedAt: unknown }).revokedAt).not.toBeNull();
    expect(after.status).toBe(401);
    expect((yield* logged(cookie))[0]).toMatchObject({
      action: "api-key.revoke",
      target: { kind: "api-key", id: issued.key.id },
      reason: "leaked in a public repository",
      outcome: "succeeded",
    });
  }),
  { timeout: 120_000 },
);

/** One endpoint of each of this slice's groups. */
const oneOfEach = [
  "/v1/sign-up/addresses",
  "/v1/people",
  "/v1/directory/workspaces",
];

test(
  "a signed-in person who is not an operator is refused 403, and nobody signed in 401",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    yield* operatorCookie;
    const person = yield* tenant("outsider");
    const onWeb = yield* signIn(webUrl, person.email);

    for (const path of oneOfEach) {
      expect((yield* admin(onWeb.cookie, path)).status).toBe(403);
      expect((yield* admin("", path)).status).toBe(401);
    }
    expect(
      (yield* admin(onWeb.cookie, `/v1/people/${person.userId}/disable`, {
        reason: "self",
      })).status,
    ).toBe(403);
  }),
  { timeout: 120_000 },
);

test(
  "the public API and the web origin answer this slice's paths as any unknown path",
  Effect.gen(function* () {
    const { apiUrl, webUrl } = yield* stack;
    const cookie = yield* operatorCookie;

    for (const origin of [apiUrl, webUrl]) {
      const unknown = yield* send(`${origin}/v1/no-such-path`, {
        headers: { cookie },
      });
      for (const path of [...oneOfEach, "/v1/people/user_x"]) {
        const sent = yield* send(`${origin}${path}`, { headers: { cookie } });
        expect(sent.status).toBe(unknown.status);
        expect(sent.text).toBe(unknown.text);
      }
    }
  }),
  { timeout: 120_000 },
);
