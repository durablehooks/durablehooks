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
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import {
  DestinationName,
  SourceName,
} from "@durablehooks/routing/domain/Names";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Effect, Redacted, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Stack from "./Stack.ts";

const password = "correct horse battery staple";
const operatorEmail = "operator@admin-tenants.example.test";

// Sign-in on (the `hosted` lane, `Lanes.ts`). This file's operator is on the
// lane's list, and everyone else in this file is let in by an operator. The
// lane's other files share the stack, so what this file reads of the
// directory, the log and usage is its own.
// Its address is also on the lane's sign-up list, where the control
// plane shows it as configured.
const { test, stack } = Stack.make({
  operators: [operatorEmail],
  signUp: [operatorEmail],
});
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

/**
 * The newest entries of the operator log that are this file's operator's:
 * the lane's other files have operators of their own on the same stack.
 */
const logged = (cookie: string) =>
  Effect.gen(function* () {
    const page = yield* admin(
      cookie,
      `/v1/log?limit=100&operator=${operatorEmail}`,
    );
    return (yield* Schema.decodeUnknownEffect(LogPage)(json(page))).items;
  });

test(
  "an address an operator adds can sign up, and one they remove no longer can",
  Effect.gen(function* () {
    const cookie = yield* operatorCookie;
    const added = fresh("added");
    const removed = fresh("removed");

    const before = yield* signUp(added);
    const allowed = yield* admin(cookie, "/v1/sign-up/addresses", {
      email: added,
      reason: "invited by sales",
    });
    // No mail on this stack: nothing is sent, and sending again is not there.
    const mailing = yield* admin(cookie, "/v1/sign-up/mail");
    const again = yield* admin(cookie, "/v1/sign-up/addresses/invite", {
      email: added,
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
    expect(json(mailing)).toEqual({ mail: false, open: false });
    expect(json(allowed)).toMatchObject({ email: added, mail: null });
    expect(again.status).toBe(404);
    expect(json(again)).toMatchObject({ _tag: "MailOff" });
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
  Stack.timeout,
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
  Stack.timeout,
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
  Stack.timeout,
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
  Stack.timeout,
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
      query: {},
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
    const deliveries = yield* admin(
      cookie,
      `/v1/directory/environments/${environment.id}/deliveries?status=delivered`,
    ).pipe(
      Effect.flatMap((sent) => {
        const body = json(sent) as {
          items: ReadonlyArray<{ status: string }>;
        };
        return body.items[0]?.status === "delivered"
          ? Effect.succeed(sent)
          : Effect.fail("not yet delivered");
      }),
      Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 1_000 }),
    );
    const view = yield* admin(
      cookie,
      `/v1/directory/environments/${environment.id}?window=1h`,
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
    const found = yield* admin(
      cookie,
      `/v1/directory/find?q=${encodeURIComponent(`${ingestUrl}/in/${environment.slug}/stripe`)}`,
    );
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
      members: [
        {
          userId: owner.userId,
          email: owner.email,
          role: "owner",
          disabledAt: null,
        },
      ],
      environments: [{ id: environment.id, slug: environment.slug }],
    });
    // Signed in, so active: the member's mark is the person's.
    expect(
      (json(detail) as { members: ReadonlyArray<{ lastActiveAt: unknown }> })
        .members[0]?.lastActiveAt,
    ).not.toBeNull();
    expect(json(person)).toMatchObject({
      workspaces: [
        {
          workspaceId: workspace.id,
          environments: [{ id: environment.id, slug: environment.slug }],
        },
      ],
    });
    expect(json(view)).toMatchObject({
      record: {
        environment: { id: environment.id, slug: environment.slug },
        workspace: { id: workspace.id, name },
        keys: [{ id: issued.key.id, hint: issued.key.hint, revokedAt: null }],
      },
      activity: {
        window: "1h",
        received: 1,
        delivered: 1,
        destinations: [
          {
            host: `localhost:${destination.port}`,
            delivered: 1,
            failed: 0,
            retried: 0,
          },
        ],
      },
      presence: { listening: false },
    });
    expect(json(view)).not.toHaveProperty("deliveries");
    expect(json(deliveries)).toMatchObject({
      items: [
        {
          source: "stripe",
          status: "delivered",
          destinationHost: `localhost:${destination.port}`,
          attemptCount: 1,
          responseStatus: 200,
          lastOutcome: "Responded",
        },
      ],
      next: null,
    });
    expect(json(found)).toMatchObject({
      reading: "IngestAddress",
      hits: [{ environmentId: environment.id, workspaceName: name }],
    });
    expect(view.text).not.toContain(Redacted.value(issued.secret));
    for (const answer of [
      view,
      listed,
      detail,
      people,
      person,
      deliveries,
      found,
    ]) {
      expect(answer.status).toBe(200);
    }
    for (const answer of adminAnswers) {
      expect(answer).not.toContain(marker);
    }
  }),
  Stack.timeout,
);

test(
  "an operator sees how each source verifies and whether it has a secret, and nothing of the secret or the check",
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    const owner = yield* tenant("verifier");
    const api = yield* apiAs(owner.token);
    const workspace = yield* api.workspaces.create({
      payload: { name: `Verifying ${crypto.randomUUID().slice(0, 8)}` },
    });
    const environment = yield* api.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    yield* api.routing.apply({
      query: {},
      params: { environmentId: environment.id },
      payload: Schema.decodeUnknownSync(RoutingDefinition)({
        sources: {
          stripe: { verify: "stripe" },
          github: { verify: { as: "github", mode: "report" } },
          billing: {
            verify: {
              as: "hmac",
              algorithm: "sha256",
              encoding: "hex",
              signature: { header: `x-${marker}` },
              signed: ["body"],
            },
          },
        },
        destinations: {
          [`app-${marker}`]: { url: `http://localhost:${destination.port}/` },
        },
        connections: [
          { source: "stripe", destination: `app-${marker}` },
          { source: "plain", destination: `app-${marker}` },
        ],
      }),
    });
    // A secret whose last four are unmistakable, set by the tenant.
    const lastFour = "q9z7";
    yield* api.secrets.setSource({
      params: {
        environmentId: environment.id,
        source: SourceName.make("stripe"),
      },
      payload: { secret: Redacted.make(`whsec_${marker}${lastFour}`) },
    });
    // The destination's signing secret is made, so it exists to leak.
    const signing = yield* api.secrets.revealDestination({
      params: {
        environmentId: environment.id,
        destination: DestinationName.make(`app-${marker}`),
      },
    });
    // Unsigned: Stripe's check fails, and under `enforce` it is held.
    const held = yield* send(`${ingestUrl}/in/${environment.slug}/stripe`, {
      json: { secret: marker },
    });

    const sources = yield* admin(
      cookie,
      `/v1/directory/environments/${environment.id}/sources`,
    );
    const missing = yield* admin(
      cookie,
      "/v1/directory/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC/sources",
    );

    expect(held.status).toBe(401);
    expect(sources.status).toBe(200);
    expect(missing.status).toBe(404);
    const body = json(sources) as {
      sources: ReadonlyArray<Record<string, unknown>>;
    };
    expect(body.sources).toEqual([
      {
        name: "billing",
        inRouting: true,
        verify: {
          scheme: "hmac",
          title: null,
          pattern: "hmac",
          mode: "enforce",
        },
        secretSet: false,
        counts: { received: 0, verified: 0, failed: 0, held: 0 },
        heldNow: { count: 0, more: false },
      },
      {
        name: "github",
        inRouting: true,
        verify: {
          scheme: "github",
          title: "GitHub",
          pattern: "hmac",
          mode: "report",
        },
        secretSet: false,
        counts: { received: 0, verified: 0, failed: 0, held: 0 },
        heldNow: { count: 0, more: false },
      },
      {
        name: "plain",
        inRouting: true,
        verify: null,
        secretSet: false,
        counts: { received: 0, verified: 0, failed: 0, held: 0 },
        heldNow: { count: 0, more: false },
      },
      {
        name: "stripe",
        inRouting: true,
        verify: {
          scheme: "stripe",
          title: "Stripe",
          pattern: "hmac",
          mode: "enforce",
        },
        secretSet: true,
        counts: { received: 1, verified: 0, failed: 1, held: 1 },
        heldNow: { count: 1, more: false },
      },
    ]);
    // Nothing of a secret (its last four, who set it, the destination's
    // signing secret), a check (its steps, its reason) or the tenant's
    // routing (a destination's name, a custom header's).
    for (const kept of [
      marker,
      lastFour,
      Redacted.value(signing.secret),
      signing.lastFour,
      owner.userId,
      "lastFour",
      "setBy",
      "steps",
      "lastFailure",
      "NoMatch",
      "MissingHeader",
      "destinations",
    ]) {
      expect(sources.text).not.toContain(kept);
    }
  }),
  Stack.timeout,
);

test(
  "an operator finds a person by a fragment of their address, a workspace by its name, and either by its identifier",
  Effect.gen(function* () {
    const cookie = yield* operatorCookie;
    const person = yield* tenant("findable");
    const api = yield* apiAs(person.token);
    const name = `Findable ${crypto.randomUUID().slice(0, 8)}`;
    const workspace = yield* api.workspaces.create({ payload: { name } });
    const find = (text: string) =>
      admin(cookie, `/v1/directory/find?q=${encodeURIComponent(text)}`);
    const personHit = {
      _tag: "Person",
      userId: person.userId,
      email: person.email,
    };
    const workspaceHit = {
      _tag: "Workspace",
      workspaceId: workspace.id,
      name,
    };

    const byAddress = yield* find(person.email.slice(0, 16).toUpperCase());
    const byName = yield* find(name.slice(-8));
    const byUserId = yield* find(person.userId);
    const byWorkspaceId = yield* find(workspace.id);
    const empty = yield* find("   ");
    const tooLong = yield* find("x".repeat(600));

    expect(json(byAddress)).toMatchObject({
      reading: "Text",
      hits: [personHit],
    });
    expect(json(byName)).toMatchObject({
      reading: "Text",
      hits: [workspaceHit],
    });
    expect(json(byUserId)).toMatchObject({ hits: [personHit] });
    expect(json(byWorkspaceId)).toMatchObject({ hits: [workspaceHit] });
    expect(json(empty)).toEqual({ reading: "Empty", hits: [] });
    expect(tooLong.status).toBe(400);
    // A read: nothing in the log names what was looked for.
    expect(
      (yield* logged(cookie)).some(
        (entry) =>
          entry.target?.id === person.userId ||
          entry.target?.id === workspace.id,
      ),
    ).toBe(false);
  }),
  Stack.timeout,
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
        headers: { authorization: `Bearer ${Redacted.value(issued.secret)}` },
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
  Stack.timeout,
);

/** One endpoint of each of this slice's groups. */
const oneOfEach = [
  "/v1/directory/usage/growth",
  "/v1/sign-up/addresses",
  "/v1/people",
  "/v1/directory/workspaces",
  "/v1/directory/find?q=acme",
  "/v1/directory/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC/deliveries",
  "/v1/directory/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC/sources",
  "/v1/directory/usage/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC",
  "/v1/directory/usage/overview",
  "/v1/directory/usage/workspaces?rank=requests",
  "/v1/directory/usage/workspaces/org_x",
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
  Stack.timeout,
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
  Stack.timeout,
);

test(
  "Growth gives operators only aggregate counts and window metadata",
  Effect.gen(function* () {
    const read = yield* admin(
      yield* operatorCookie,
      "/v1/directory/usage/growth",
    );
    expect(read.status).toBe(200);
    const report = json(read);
    expect(Object.keys(report as object).sort()).toEqual([
      "activated",
      "activePaid",
      "asOf",
      "converted",
      "day30",
      "day7",
      "exclusionsConfigured",
      "from",
      "medianHours",
      "mrrCents",
      "newWorkspaces",
      "platformBillable",
      "received",
      "recovered",
    ]);
    // Other files on the hosted stack can already have delivered verified
    // requests. None of the stack's workspaces is seven days old.
    const { activated, medianHours } = yield* Schema.decodeUnknownEffect(
      Schema.Struct({
        activated: Schema.Int,
        medianHours: Schema.NullOr(Schema.Number),
      }),
    )(report);
    if (activated === 0) expect(medianHours).toBeNull();
    else expect(medianHours).toBeGreaterThanOrEqual(0);
    expect(report).toMatchObject({
      day7: { mature: 0, returned: 0 },
      day30: { mature: 0, returned: 0 },
    });
  }),
  Stack.timeout,
);
