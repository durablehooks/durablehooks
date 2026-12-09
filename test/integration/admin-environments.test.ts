/**
 * An operator suspends, resumes and deletes an environment, on the stack as
 * it is deployed: sign-in on, an operator on `DURABLEHOOKS_OPERATORS`. What
 * the tenant sees is read the way a tenant reads it: webhooks through
 * ingest, everything else through the public API and the relay's socket.
 *
 * This reaches the object's paths for a pause (receive refused, `Take`
 * answered `Nothing`, a replay stored but sent nowhere, resume nudging the
 * machine and sending what waited) and for a purge (the
 * socket closed, then every call refused by an instance constructed again
 * from the marker alone).
 *
 * And it reads what an operator is shown of an environment's own data: its
 * counts step by step and by destination host (never a destination's
 * name), its deliveries narrowed and paged, and its history in the
 * operator log.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { Database } from "bun:sqlite";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { Api } from "@durablehooks/api/Api";
import {
  type Down,
  type Job,
  Outcome,
  Take,
  UpFrame,
} from "@durablehooks/api/Relay";
import { Responded } from "@durablehooks/delivery/domain/Attempt";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Duration, Effect, Redacted, Schedule, Schema } from "effect";
import { SecureRandom } from "effect/crypto";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as StageFiles from "../support/StageFiles.ts";
import * as RelaySocket from "./RelaySocket.ts";
import * as Stack from "./Stack.ts";

process.env["DURABLEHOOKS_AUTH"] = "true";
// Only the operator is on the deployment's list: everyone else in this
// file is let in by an operator.
process.env["DURABLEHOOKS_SIGNUP_ALLOWLIST"] = "operator@example.test";
process.env["DURABLEHOOKS_OPERATORS"] = "operator@example.test";
// A delivery to a destination that keeps failing fails in seconds, not a day.
process.env["DURABLEHOOKS_RETRY_SECONDS"] = "1,1";

const { test, stack } = Stack.make();

const password = "correct horse battery staple";
const operatorEmail = "operator@example.test";
const timeout = { timeout: 180_000 };

/** The paths the destination server was sent, in order. */
const received: Array<string> = [];
let destination: ReturnType<typeof Bun.serve>;

beforeAllBun(() => {
  destination = Bun.serve({
    port: 0,
    fetch: (request) => {
      const path = new URL(request.url).pathname;
      received.push(path);
      // A destination under `/fail` always fails.
      return path.startsWith("/fail")
        ? new Response("no", { status: 500 })
        : new Response("thanks");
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

/** A call to the admin API, from its own origin, with this cookie. */
const admin = (cookie: string, path: string, body?: object) =>
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    return yield* send(`${adminUrl}${path}`, {
      headers: { cookie, origin: adminUrl },
      ...(body === undefined ? {} : { json: body }),
    });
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
 * A tenant an operator let in, with a workspace and an environment whose
 * source `stripe` goes to a machine listening and to the destination
 * server: their bearer token, the public API as them, and the environment.
 */
const tenantEnvironment = (name: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    const email = fresh(name);
    expect(
      (yield* admin(cookie, "/v1/sign-up/addresses", { email })).status,
    ).toBe(200);
    expect((yield* signUp(email)).status).toBe(200);
    const { token } = yield* Schema.decodeUnknownEffect(SignedIn)(
      json(yield* signIn(apiUrl, email)),
    );
    const api = yield* HttpApiClient.make(Api, {
      baseUrl: apiUrl,
      transformClient: HttpClient.mapRequest(
        HttpClientRequest.bearerToken(token),
      ),
    });
    const workspace = yield* api.workspaces.create({
      payload: { name: `${name} Ltd` },
    });
    const environment = yield* api.environments.create({
      params: { workspaceId: workspace.id },
      payload: { name: "production" },
    });
    const routing = Schema.decodeUnknownSync(RoutingDefinition)({
      destinations: {
        app: { url: "http://localhost:3000/webhooks", via: "listen" },
        audit: { url: `http://localhost:${destination.port}/${name}` },
      },
      connections: [
        { source: "stripe", destination: "app" },
        { source: "stripe", destination: "audit" },
      ],
    });
    yield* api.routing.apply({
      query: {},
      params: { environmentId: environment.id },
      payload: routing,
    });
    return { cookie, token, api, workspace, environment, routing };
  });

/** A webhook to an ingest address, as a sender posts it. */
const post = (address: string) =>
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    return yield* send(`${ingestUrl}/in/${address}/stripe`, {
      json: { type: "invoice.paid" },
    });
  });

const Received = Schema.Struct({
  id: Schema.String,
  deliveries: Schema.Array(Schema.String),
});

const encodeUp = Schema.encodeSync(UpFrame);

/** A relay socket as `dh listen` opens one, welcomed. */
const listen = (environmentId: string, token: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const listener = yield* RelaySocket.newListener.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const socket = yield* RelaySocket.open(
      `${apiUrl.replace(/^http/, "ws")}/v1/environments/${environmentId}/relay?${RelaySocket.query(listener, "desk")}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect((yield* socket.nextFrame)._tag).toBe("Welcome");
    return socket;
  });

const LogPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      action: Schema.String,
      target: Schema.NullOr(
        Schema.Struct({
          kind: Schema.String,
          id: Schema.String,
          label: Schema.optionalKey(Schema.String),
        }),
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

const View = Schema.Struct({
  suspended: Schema.Boolean,
  suspendedAt: Schema.NullOr(Schema.String),
  record: Schema.Struct({
    environment: Schema.Struct({ suspendedAt: Schema.NullOr(Schema.String) }),
  }),
});
const decodeView = (sent: Sent) => Schema.decodeUnknownEffect(View)(json(sent));

test(
  "a suspended environment takes no webhook and sends nothing, its tenant can still read it, and once resumed what it held goes out",
  Effect.gen(function* () {
    const { cookie, token, api, workspace, environment, routing } =
      yield* tenantEnvironment("suspended");
    const params = { environmentId: environment.id };
    const path = `/v1/directory/environments/${environment.id}`;

    // Held for a machine: nobody is listening yet.
    const before = yield* post(environment.slug);
    const { deliveries } = yield* Schema.decodeUnknownEffect(Received)(
      json(before),
    );
    const [held] = deliveries;
    // The dispatcher's delivery of the first webhook, sent at once.
    const audited = yield* api.deliveries.list({ params, query: {} }).pipe(
      Effect.flatMap((page) => {
        const found = page.items.find(
          (item) => item.destination === "audit" && item.status === "delivered",
        );
        return found === undefined
          ? Effect.fail("not yet delivered")
          : Effect.succeed(found);
      }),
      Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 80 }),
    );
    const sentBefore = received.length;

    const withoutReason = yield* admin(cookie, `${path}/suspend`, {});
    const suspended = yield* admin(cookie, `${path}/suspend`, {
      reason: "runaway destination",
    });
    const again = yield* admin(cookie, `${path}/suspend`, {
      reason: "runaway destination",
    });
    const refused = yield* post(environment.slug);
    const requests = yield* api.requests.list({ params, query: {} });
    const pending = yield* api.deliveries.list({
      params,
      query: { status: "pending" },
    });
    const seen = yield* api.environments.get({ params });
    const listed = yield* api.environments.list({
      params: { workspaceId: workspace.id },
    });
    const reapplied = yield* api.routing.apply({
      query: {},
      params,
      payload: routing,
    });
    const socket = yield* listen(environment.id, token);
    yield* socket.send(encodeUp(new Take({})));
    const whileSuspended: Down = yield* socket.nextFrame;
    // A replay by hand is taken, and waits: nothing is sent while suspended.
    const replayed = yield* api.deliveries.replay({
      params: { ...params, deliveryId: audited.id },
    });
    yield* Effect.sleep(Duration.seconds(2));
    const replayedLater = yield* api.deliveries.get({
      params: { ...params, deliveryId: audited.id },
    });

    expect(before.status).toBe(200);
    expect(withoutReason.status).toBe(400);
    expect(suspended.status).toBe(200);
    const view = yield* decodeView(suspended);
    expect(view.suspended).toBe(true);
    expect(view.suspendedAt).not.toBeNull();
    expect(view.record.environment.suspendedAt).toBe(view.suspendedAt);
    expect((yield* decodeView(again)).suspendedAt).toBe(view.suspendedAt);
    expect(refused.status).toBe(403);
    expect(json(refused)).toEqual({ error: "This environment is suspended" });
    expect(requests.items).toHaveLength(1);
    expect(pending.items.map((item): string => item.id)).toEqual([held ?? ""]);
    expect(seen.suspendedAt).not.toBeNull();
    expect(
      listed.find((item) => item.id === environment.id)?.suspendedAt,
    ).not.toBeNull();
    expect(reapplied.version).toBe(2);
    expect(whileSuspended._tag).toBe("Nothing");
    expect(replayed.status).toBe("pending");
    expect(replayedLater.delivery.status).toBe("pending");
    expect(replayedLater.attempts).toHaveLength(1);
    expect(received.length).toBe(sentBefore);

    const resumed = yield* admin(cookie, `${path}/resume`, {
      reason: "destination fixed",
    });
    const nudged: Down = yield* socket.nextFrame;
    yield* socket.send(encodeUp(new Take({})));
    const given: Down = yield* socket.nextFrame;
    const job = (given as Job).job;
    yield* socket.send(
      encodeUp(
        new Outcome({
          deliveryId: job.deliveryId,
          durationMillis: 12,
          outcome: new Responded({
            status: 200,
            contentType: "text/plain",
            bodyExcerpt: new TextEncoder().encode("ok"),
          }),
        }),
      ),
    );
    const settled: Down = yield* socket.nextFrame;
    // The replay that waited goes out once resumed, before anything else
    // is received.
    const replayedOut = yield* api.deliveries
      .get({ params: { ...params, deliveryId: audited.id } })
      .pipe(
        Effect.flatMap((detail) =>
          detail.delivery.status === "delivered" && detail.attempts.length === 2
            ? Effect.succeed(detail)
            : Effect.fail("the replay has not gone out"),
        ),
        Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 80 }),
      );
    const sentOnResume = received.length;
    const after = yield* post(environment.slug);
    yield* Effect.suspend(() =>
      received.length > sentBefore ? Effect.void : Effect.fail("not yet sent"),
    ).pipe(
      Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 80 }),
    );

    expect(resumed.status).toBe(200);
    const resumedView = yield* decodeView(resumed);
    expect(resumedView.suspended).toBe(false);
    expect(resumedView.suspendedAt).toBeNull();
    expect(resumedView.record.environment.suspendedAt).toBeNull();
    expect(nudged._tag).toBe("Waiting");
    expect(given._tag).toBe("Job");
    expect(job.deliveryId as string).toBe(held ?? "");
    expect(settled).toMatchObject({ _tag: "Settled", status: "delivered" });
    expect(replayedOut.delivery.attemptCount).toBe(2);
    expect(sentOnResume).toBe(sentBefore + 1);
    expect(after.status).toBe(200);
    expect((yield* api.environments.get({ params })).suspendedAt).toBeNull();
    const log = yield* logged(cookie);
    expect(log).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "environment.suspend",
          target: {
            kind: "environment",
            id: environment.id,
            label: environment.slug,
          },
          reason: "runaway destination",
          outcome: "succeeded",
        }),
        expect.objectContaining({
          action: "environment.resume",
          target: {
            kind: "environment",
            id: environment.id,
            label: environment.slug,
          },
          reason: "destination fixed",
          outcome: "succeeded",
        }),
      ]),
    );
  }),
  timeout,
);

test(
  "a deleted environment is gone everywhere, its saved views too, and deleting it again succeeds",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { cookie, token, api, environment } =
      yield* tenantEnvironment("deleted");
    const params = { environmentId: environment.id };
    const path = `/v1/directory/environments/${environment.id}`;
    const issued = yield* api.keys.issue({
      params,
      payload: { name: "ci" },
    });
    // The owner's saved view of it, which the delete removes with it.
    yield* api.savedViews.create({
      params,
      payload: {
        name: "Failed",
        screen: "deliveries",
        search: { status: "failed" },
      },
    });
    const viewsBefore = savedViewsOf(environment.id);
    const warm = yield* post(environment.slug);
    const socket = yield* listen(environment.id, token);
    const asOwner = () =>
      send(`${apiUrl}/v1/environments/${environment.id}/requests`, {
        headers: { authorization: `Bearer ${token}` },
      });
    const neverExisted = yield* send(
      `${apiUrl}/v1/environments/env_01JDK3V8Q2Z5X7W9B4N6M0R1TC/requests`,
      { headers: { authorization: `Bearer ${token}` } },
    );

    const withoutSlug = yield* admin(cookie, `${path}/delete`, {
      reason: "tenant asked",
    });
    const wrongSlug = yield* admin(cookie, `${path}/delete`, {
      slug: "zzzzzzzzzzzz",
      reason: "tenant asked",
    });
    const stillThere = yield* asOwner();
    const deleted = yield* admin(cookie, `${path}/delete`, {
      slug: environment.slug,
      reason: "tenant asked",
    });
    const closed = yield* socket.closed;
    const refused = yield* asOwner();
    const withKey = yield* send(`${apiUrl}/v1/environments/${environment.id}`, {
      headers: { authorization: `Bearer ${Redacted.value(issued.secret)}` },
    });
    const afterDelete = yield* post(environment.slug);
    const unknown = yield* post("nosuchslug00");
    const view = yield* admin(cookie, path);
    const again = yield* admin(cookie, `${path}/delete`, {
      reason: "making sure",
    });
    const againWithSlug = yield* admin(cookie, `${path}/delete`, {
      slug: environment.slug,
      reason: "making sure",
    });
    const stillGone = yield* post(environment.slug);

    expect(viewsBefore).toBe(1);
    expect(savedViewsOf(environment.id)).toBe(0);
    expect(warm.status).toBe(200);
    expect(withoutSlug.status).toBe(409);
    expect(json(withoutSlug)).toMatchObject({
      _tag: "EnvironmentSlugMismatch",
    });
    expect(wrongSlug.status).toBe(409);
    expect(stillThere.status).toBe(200);
    expect(deleted.status).toBe(204);
    expect(closed.code).toBe(1001);
    expect(refused.status).toBe(neverExisted.status);
    expect(refused.text).toBe(neverExisted.text);
    expect(withKey.status).toBe(401);
    for (const answer of [afterDelete, stillGone]) {
      expect(answer.status).toBe(404);
      expect(answer.text).toBe(unknown.text);
    }
    expect(view.status).toBe(404);
    expect(again.status).toBe(204);
    expect(againWithSlug.status).toBe(204);
    const deletes = (yield* logged(cookie)).filter(
      (entry) =>
        entry.action === "environment.delete" &&
        entry.target?.id === environment.id,
    );
    expect(deletes.map((entry) => entry.outcome)).toEqual([
      "succeeded",
      "succeeded",
      "succeeded",
    ]);
    expect(deletes.at(-1)).toMatchObject({
      target: {
        kind: "environment",
        id: environment.id,
        label: environment.slug,
      },
      reason: "tenant asked",
    });
  }),
  timeout,
);

/**
 * How many saved views name an environment, read from outside, in the
 * stage's local control database: what the delete left, whoever's they
 * were. The stage's other database, the ledger, has no such table.
 */
const savedViewsOf = (environmentId: string): number => {
  const { databases } = StageFiles.remember(
    Test.defaultStage(),
    StageFiles.noNames(),
  );
  for (const id of databases) {
    const file = join(
      StageFiles.alchemy,
      "local",
      "d1",
      "cloudflare-runtime-D1DatabaseObject",
      `${StageFiles.durableObjectFile("cloudflare-runtime-D1DatabaseObject", id)}.sqlite`,
    );
    if (!existsSync(file)) continue;
    const db = new Database(file, { readonly: true });
    try {
      const row = db
        .query<{ count: number }, [string]>(
          `select count(*) as count from saved_views where environment_id = ?`,
        )
        .get(environmentId);
      return row?.count ?? 0;
    } catch {
      // The ledger, which has no saved views.
    } finally {
      db.close();
    }
  }
  throw new Error("the control database was not found");
};

/**
 * The tables in an environment object's own SQLite file, as the local
 * runtime keeps it (`test/support/StageFiles.ts`): read from outside, so
 * what a purge leaves is seen as it is, not as the object reports it.
 */
const tablesOf = (environmentId: string): ReadonlyArray<string> => {
  const { workers } = StageFiles.remember(
    Test.defaultStage(),
    StageFiles.noNames(),
  );
  const local = join(StageFiles.alchemy, "local");
  const namespace = readdirSync(local).find((name) =>
    [...workers].some((worker) => name === `${worker}-Environment`),
  );
  if (namespace === undefined) {
    throw new Error("the environment objects' storage was not found");
  }
  const file = join(
    local,
    namespace,
    `${StageFiles.durableObjectFile(namespace, environmentId)}.sqlite`,
  );
  if (!existsSync(file)) {
    throw new Error(`no storage at ${file}`);
  }
  const db = new Database(file, { readonly: true });
  try {
    return db
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name",
      )
      .all()
      .map((row) => row.name);
  } finally {
    db.close();
  }
};

test(
  "a deleted environment's object keeps only the marker, and does not build its tables again when it wakes",
  Effect.gen(function* () {
    const { cookie, environment } = yield* tenantEnvironment("evicted");
    const path = `/v1/directory/environments/${environment.id}`;
    const warm = yield* post(environment.slug);
    const before = tablesOf(environment.id);

    const deleted = yield* admin(cookie, `${path}/delete`, {
      slug: environment.slug,
      reason: "closing the account",
    });
    const purged = tablesOf(environment.id);
    // A timed wait is the point here: the local runtime evicts an idle
    // object after about 10 seconds (see `relay.test.ts`). The next call
    // then constructs a fresh instance from what storage holds: deleting
    // again, which purges the object again, is that call.
    yield* Effect.sleep(Duration.seconds(12));
    const again = yield* admin(cookie, `${path}/delete`, {
      reason: "making sure",
    });
    const afterWaking = tablesOf(environment.id);
    const woken = yield* post(environment.slug);
    const unknown = yield* post("nosuchslug00");

    expect(warm.status).toBe(200);
    expect(before).toEqual(
      expect.arrayContaining(["requests", "deliveries", "pause"]),
    );
    expect(deleted.status).toBe(204);
    expect(purged).not.toContain("requests");
    expect(woken.status).toBe(404);
    expect(woken.text).toBe(unknown.text);
    expect(afterWaking).not.toContain("requests");
    expect(afterWaking).not.toContain("deliveries");
    expect(afterWaking.some((name) => name.includes("migrations"))).toBe(false);
    expect(again.status).toBe(204);
  }),
  timeout,
);

test(
  "a signed-in person who is not an operator cannot suspend, resume or delete",
  Effect.gen(function* () {
    const { webUrl } = yield* stack;
    const { environment } = yield* tenantEnvironment("outsider");
    const email = fresh("outsider-person");
    const cookie = yield* operatorCookie;
    yield* admin(cookie, "/v1/sign-up/addresses", { email });
    yield* signUp(email);
    const onWeb = yield* signIn(webUrl, email);
    const path = `/v1/directory/environments/${environment.id}`;

    for (const action of ["suspend", "resume", "delete"]) {
      const sent = yield* admin(onWeb.cookie, `${path}/${action}`, {
        slug: environment.slug,
        reason: "self",
      });
      expect(sent.status).toBe(403);
    }
    expect((yield* post(environment.slug)).status).toBe(200);
  }),
  timeout,
);

test(
  "an operator is not told whose local environment one is: it reads as any other, by its name",
  Effect.gen(function* () {
    const { cookie, api, workspace } = yield* tenantEnvironment("local-env");
    const local = yield* api.environments.local({
      params: { workspaceId: workspace.id },
    });
    expect(local.localTo).not.toBeNull();

    const shown = yield* admin(
      cookie,
      `/v1/directory/environments/${local.id}`,
    );
    const listed = yield* admin(
      cookie,
      `/v1/directory/workspaces/${workspace.id}`,
    );
    for (const answer of [shown, listed]) {
      expect(answer.status).toBe(200);
      expect(answer.text).not.toContain('"localTo"');
    }
    // The environment's own answer names nobody. The workspace's lists its
    // members, as it always has, but no environment there says whose.
    expect(shown.text).not.toContain(local.localTo ?? "");
    expect(listed.text).toContain(local.id);
    expect(json(shown)).toMatchObject({
      record: { environment: { name: "local" } },
    });
  }),
  timeout,
);

test(
  "an operator is shown whether a machine is listening, never which: the tenant's list names it, the control plane does not",
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    const { cookie, token, api, workspace, environment } =
      yield* tenantEnvironment("linked");
    const machine = "Linked-Laptop-7f3a";
    const listener = yield* RelaySocket.newListener.pipe(
      Effect.provide(SecureRandom.layerWebCrypto),
    );
    const socket = yield* RelaySocket.open(
      `${apiUrl.replace(/^http/, "ws")}/v1/environments/${environment.id}/relay?${RelaySocket.query(listener, machine)}`,
      { headers: { authorization: `Bearer ${token}` } },
    );
    expect((yield* socket.nextFrame)._tag).toBe("Welcome");

    // The tenant's own list carries the machine's name.
    const listed = yield* api.environments.list({
      params: { workspaceId: workspace.id },
    });
    expect(listed.map((each) => each.machine?.name)).toEqual([machine]);

    // Every answer of the admin API that carries the environment: listening,
    // and nothing that names the machine.
    const path = `/v1/directory/environments/${environment.id}`;
    const shown = yield* admin(cookie, path);
    expect(shown.status).toBe(200);
    expect(json(shown)).toMatchObject({
      presence: { listening: true, online: true },
    });
    const answers = [
      shown,
      yield* admin(cookie, `/v1/directory/workspaces/${workspace.id}`),
      yield* admin(cookie, `${path}/suspend`, { reason: "checking" }),
      yield* admin(cookie, `${path}/resume`, { reason: "checking" }),
    ];
    for (const answer of answers) {
      expect(answer.status).toBe(200);
      expect(answer.text).not.toContain(machine);
      expect(answer.text).not.toContain('"machine"');
    }
  }).pipe(Effect.scoped),
  timeout,
);

const Hosts = Schema.Struct({
  activity: Schema.Struct({
    stepMillis: Schema.Number,
    steps: Schema.Array(
      Schema.Struct({ delivered: Schema.Number, failed: Schema.Number }),
    ),
    destinations: Schema.Array(
      Schema.Struct({
        host: Schema.NullOr(Schema.String),
        delivered: Schema.Number,
        failed: Schema.Number,
        retried: Schema.Number,
      }),
    ),
  }),
});

const DeliveryPage = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      status: Schema.String,
      destinationHost: Schema.NullOr(Schema.String),
    }),
  ),
  next: Schema.NullOr(Schema.String),
});

test(
  "an operator is shown an environment's counts step by step and by host, its failed deliveries a page at a time, and its history",
  Effect.gen(function* () {
    const { cookie, api, environment } = yield* tenantEnvironment("hosts");
    const params = { environmentId: environment.id };
    const path = `/v1/directory/environments/${environment.id}`;
    const named = "named-7f3a";
    const port = destination.port;
    // Two destinations on one host, and one on another that always fails.
    const routing = (withBroken: boolean) =>
      Schema.decodeUnknownSync(RoutingDefinition)({
        destinations: {
          [`${named}-a`]: { url: `http://localhost:${port}/ok/a?k=${named}` },
          [`${named}-b`]: { url: `http://localhost:${port}/ok/b` },
          ...(withBroken
            ? { [`${named}-broken`]: { url: `http://127.0.0.1:${port}/fail` } }
            : {}),
        },
        connections: [
          { source: "stripe", destination: `${named}-a` },
          { source: "stripe", destination: `${named}-b` },
          ...(withBroken
            ? [{ source: "stripe", destination: `${named}-broken` }]
            : []),
        ],
      });
    yield* api.routing.apply({ query: {}, params, payload: routing(true) });
    expect((yield* post(environment.slug)).status).toBe(200);
    expect((yield* post(environment.slug)).status).toBe(200);

    // Each delivery to the failing host fails once its two retries are used.
    const failedPage = (query: string) =>
      Effect.gen(function* () {
        const sent = yield* admin(cookie, `${path}/deliveries?${query}`);
        expect(sent.status).toBe(200);
        return yield* Schema.decodeUnknownEffect(DeliveryPage)(json(sent));
      });
    // And the four to the host that answers settle on their own: the
    // counts read below are exact only once every delivery has settled.
    yield* Effect.all([
      failedPage("status=failed"),
      failedPage("status=delivered&limit=100"),
    ]).pipe(
      Effect.flatMap(([failed, settled]) =>
        failed.items.length === 2 && settled.items.length === 4
          ? Effect.void
          : Effect.fail("not yet settled"),
      ),
      Effect.retry({ schedule: Schedule.spaced("500 millis"), times: 60 }),
    );
    const first = yield* failedPage("status=failed&limit=1");
    const second = yield* failedPage(
      `status=failed&limit=1&before=${first.next ?? ""}`,
    );
    const delivered = yield* failedPage("status=delivered&limit=100");
    const shown = yield* admin(cookie, path);
    const hosts = yield* Schema.decodeUnknownEffect(Hosts)(json(shown));

    expect(first.items).toHaveLength(1);
    expect(first.next).not.toBeNull();
    expect(second.items).toHaveLength(1);
    expect(second.next).toBeNull();
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
    for (const item of [...first.items, ...second.items]) {
      expect(item).toMatchObject({
        status: "failed",
        destinationHost: `127.0.0.1:${port}`,
      });
    }
    expect(delivered.items).toHaveLength(4);
    expect(hosts.activity.stepMillis).toBeGreaterThan(0);
    expect(hosts.activity.steps.length).toBeGreaterThan(1);
    expect(
      hosts.activity.steps.reduce((sum, step) => sum + step.delivered, 0),
    ).toBe(4);
    expect(
      hosts.activity.steps.reduce((sum, step) => sum + step.failed, 0),
    ).toBe(2);
    // Most failures first; the two destinations on one host together.
    expect(hosts.activity.destinations).toEqual([
      { host: `127.0.0.1:${port}`, delivered: 0, failed: 2, retried: 4 },
      { host: `localhost:${port}`, delivered: 4, failed: 0, retried: 0 },
    ]);
    expect(shown.text).not.toContain(named);
    expect(shown.text).not.toContain("/fail");
    expect(shown.text).not.toContain("/ok/");

    // A destination routing no longer has is counted under no host.
    yield* api.routing.apply({ query: {}, params, payload: routing(false) });
    const afterRemoval = yield* Schema.decodeUnknownEffect(Hosts)(
      json(yield* admin(cookie, path)),
    );
    expect(afterRemoval.activity.destinations).toEqual([
      { host: null, delivered: 0, failed: 2, retried: 4 },
      { host: `localhost:${port}`, delivered: 4, failed: 0, retried: 0 },
    ]);

    // Its history: what was done to it, and nothing done to anything else.
    yield* admin(cookie, `${path}/suspend`, { reason: "checking history" });
    yield* admin(cookie, `${path}/resume`, { reason: "checked" });
    const history = yield* admin(
      cookie,
      `/v1/log?targetKind=environment&targetId=${environment.id}&limit=1`,
    );
    const older = yield* admin(
      cookie,
      `/v1/log?targetKind=environment&targetId=${environment.id}&before=${
        (json(history) as { next: string }).next
      }`,
    );
    const halfNamed = yield* admin(cookie, `/v1/log?targetKind=environment`);
    const resumes = yield* admin(
      cookie,
      "/v1/log?action=environment.resume&outcome=succeeded&operator=OPERATOR@example.test",
    );

    expect(json(history)).toMatchObject({
      items: [
        {
          action: "environment.resume",
          target: { kind: "environment", id: environment.id },
        },
      ],
    });
    expect(json(older)).toMatchObject({
      items: [
        {
          action: "environment.suspend",
          target: { kind: "environment", id: environment.id },
        },
      ],
      next: null,
    });
    expect(halfNamed.status).toBe(400);
    const resumed = yield* Schema.decodeUnknownEffect(LogPage)(json(resumes));
    expect(resumed.items.length).toBeGreaterThan(0);
    expect(
      resumed.items.every(
        (item) =>
          item.action === "environment.resume" && item.outcome === "succeeded",
      ),
    ).toBe(true);
    expect(
      (yield* admin(
        cookie,
        `${path.replace(environment.id, "env_01JDK3V8Q2Z5X7W9B4N6M0R1TC")}/deliveries`,
      )).status,
    ).toBe(404);
  }),
  timeout,
);

test(
  "an operator finds an environment by its identifier, its slug, its ingest address and a key's hint",
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    const { cookie, api, environment, workspace } =
      yield* tenantEnvironment("found");
    const issued = yield* api.keys.issue({
      params: { environmentId: environment.id },
      payload: { name: "ci" },
    });
    const find = (text: string) =>
      admin(cookie, `/v1/directory/find?q=${encodeURIComponent(text)}`);
    const hit = {
      _tag: "Environment",
      environmentId: environment.id,
      slug: environment.slug,
      name: "production",
      workspaceId: workspace.id,
      workspaceName: workspace.name,
    };

    const byId = yield* find(environment.id);
    const bySlug = yield* find(environment.slug);
    const byUrl = yield* find(`${ingestUrl}/in/${environment.slug}/stripe`);
    const byHint = yield* find(`${issued.key.hint}…`);
    const bySecret = yield* find(Redacted.value(issued.secret));

    expect(json(byId)).toEqual({
      reading: "EnvironmentId",
      hits: [{ ...hit, matched: "id" }],
    });
    expect(json(bySlug)).toEqual({
      reading: "Slug",
      hits: [{ ...hit, matched: "slug" }],
    });
    expect(json(byUrl)).toEqual({
      reading: "IngestAddress",
      hits: [{ ...hit, matched: "ingest-address" }],
    });
    expect(json(byHint)).toMatchObject({
      reading: "KeyHint",
      hits: expect.arrayContaining([{ ...hit, matched: "key" }]),
    });
    expect(json(bySecret)).toEqual({ reading: "Secret", hits: [] });
  }),
  timeout,
);
