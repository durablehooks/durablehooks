/**
 * Usage through the whole pipeline, on the stack as it is deployed
 * (docs/usage.md, "The pipeline"): webhooks in at ingest, counted in each
 * environment's object, reported on the usage queue, written to the ledger
 * by the meter Worker, and read back by an operator from the admin API's
 * usage endpoint. Sign-in on, so the ledger learns each environment's
 * workspace from the directory, and keeps it when the environment is
 * deleted.
 *
 * The totals asked for are exact: a report is an hour's whole totals, so
 * one sent twice, or after a newer one, changes nothing, and none is lost.
 *
 * Reports go every second here (`DURABLEHOOKS_USAGE_FLUSH_SECONDS`), and a
 * failing destination fails after two retries a second apart
 * (`DURABLEHOOKS_RETRY_SECONDS`). `usage-object.test.ts` checks the
 * object's side alone, with a stack of its own.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Duration, Effect, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import * as Stack from "./Stack.ts";

process.env["DURABLEHOOKS_AUTH"] = "true";
// Only the operator is on the deployment's list: the tenant is let in by
// the operator.
process.env["DURABLEHOOKS_SIGNUP_ALLOWLIST"] = "operator@example.test";
process.env["DURABLEHOOKS_OPERATORS"] = "operator@example.test";
// Reports within a second of a count.
process.env["DURABLEHOOKS_USAGE_FLUSH_SECONDS"] = "1";
// Three attempts, a second apart, before a delivery fails.
process.env["DURABLEHOOKS_RETRY_SECONDS"] = "1,1";

const { test, stack } = Stack.make();

const password = "correct horse battery staple";
const operatorEmail = "operator@example.test";
const timeout = { timeout: 180_000 };

/** Every webhook's body: its length is what `request_bytes` counts. */
const body = JSON.stringify({ type: "invoice.paid", amount: 4200 });
const bodyBytes = new TextEncoder().encode(body).length;

/** Answers `/ok/...` with 200 and anything else with 500. */
let destination: ReturnType<typeof Bun.serve>;

beforeAllBun(() => {
  destination = Bun.serve({
    port: 0,
    fetch: (request) =>
      new URL(request.url).pathname.startsWith("/ok/")
        ? new Response("thanks")
        : new Response("down", { status: 500 }),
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
    readonly headers?: Record<string, string>;
    readonly json?: object;
    readonly body?: string;
  } = {},
) =>
  Effect.promise(async (): Promise<Sent> => {
    const headers = new Headers(init.headers);
    const payload =
      init.body ??
      (init.json === undefined ? undefined : JSON.stringify(init.json));
    if (payload !== undefined) {
      headers.set("content-type", "application/json");
    }
    const response = await fetch(url, {
      method: payload === undefined ? "GET" : "POST",
      headers,
      redirect: "manual",
      ...(payload === undefined ? {} : { body: payload }),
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
const admin = (cookie: string, path: string, payload?: object) =>
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    return yield* send(`${adminUrl}${path}`, {
      headers: { cookie, origin: adminUrl },
      ...(payload === undefined ? {} : { json: payload }),
    });
  });

const signUp = (email: string) =>
  Effect.gen(function* () {
    const { apiUrl } = yield* stack;
    yield* Test.getWhenReady(`${apiUrl}/api/auth/ok`);
    return yield* send(`${apiUrl}/api/auth/sign-up/email`, {
      headers: { origin: apiUrl },
      json: { name: email.split("@")[0], email, password },
    });
  });

const signIn = (origin: string, email: string) =>
  send(`${origin}/api/auth/sign-in/email`, {
    headers: { origin },
    json: { email, password },
  });

const SignedIn = Schema.Struct({ token: Schema.String });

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
 * A tenant the operator let in, with a workspace of `count` environments,
 * each of whose source `stripe` goes to a destination that answers 200,
 * and `failing` to one that answers 500.
 */
const tenantWorkspace = (name: string, count: number) =>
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
    const environments = [];
    for (let n = 0; n < count; n++) {
      const environment = yield* api.environments.create({
        params: { workspaceId: workspace.id },
        payload: { name: `production-${n}` },
      });
      yield* api.routing.apply({
        params: { environmentId: environment.id },
        payload: Schema.decodeUnknownSync(RoutingDefinition)({
          destinations: {
            app: {
              url: `http://localhost:${destination.port}/ok/${environment.id}`,
            },
            broken: {
              url: `http://localhost:${destination.port}/broken/${environment.id}`,
            },
          },
          connections: [
            { source: "stripe", destination: "app" },
            { source: "failing", destination: "broken" },
          ],
        }),
      });
      environments.push(environment);
    }
    return { cookie, workspace, environments };
  });

/** Webhooks to an environment's address, as a sender posts them. */
const post = (slug: string, times: number, source = "stripe") =>
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    for (let n = 0; n < times; n++) {
      const sent = yield* send(`${ingestUrl}/in/${slug}/${source}`, { body });
      expect(sent.status).toBe(200);
    }
  });

const Meters = Schema.Record(Schema.String, Schema.Number);

/** The admin API's answer for one environment's usage, as sent. */
const Usage = Schema.Struct({
  environmentId: Schema.String,
  workspaceId: Schema.NullOr(Schema.String),
  window: Schema.String,
  grain: Schema.String,
  from: Schema.String,
  until: Schema.String,
  totals: Meters,
  series: Schema.Array(Schema.Struct({ start: Schema.String, meters: Meters })),
  storage: Schema.NullOr(
    Schema.Struct({ bytes: Schema.Number, readAt: Schema.String }),
  ),
  lastReportAt: Schema.NullOr(Schema.String),
  finalReportAt: Schema.NullOr(Schema.String),
});
type Usage = typeof Usage.Type;

const usagePath = (environmentId: string, window?: string) =>
  `/v1/directory/usage/environments/${environmentId}${window === undefined ? "" : `?window=${window}`}`;

/** One environment's usage, as the operator reads it. */
const usageOf = (cookie: string, environmentId: string, window?: string) =>
  Effect.gen(function* () {
    const sent = yield* admin(cookie, usagePath(environmentId, window));
    if (sent.status !== 200) {
      return yield* Effect.fail(`usage answered ${sent.status}: ${sent.text}`);
    }
    return yield* Effect.orDie(Schema.decodeUnknownEffect(Usage)(json(sent)));
  });

/** Asks again every 250 milliseconds until `until` holds, for 40 seconds. */
const eventually = (
  read: Effect.Effect<Usage, string>,
  until: (usage: Usage) => boolean,
) =>
  read.pipe(
    Effect.flatMap((usage) =>
      until(usage)
        ? Effect.succeed(usage)
        : Effect.fail(`not yet: ${JSON.stringify(usage.totals)}`),
    ),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 160 }),
  );

/** Whether two records of counts are the same, key for key. */
const same = (a: Record<string, number>, b: Record<string, number>) =>
  JSON.stringify(Object.entries(a).sort()) ===
  JSON.stringify(Object.entries(b).sort());

/** What `n` webhooks to `stripe`, each delivered at once, count. */
const delivered = (n: number) => ({
  requests: n,
  request_bytes: n * bodyBytes,
  attempts: n,
  delivered: n,
});

/** The sum of each meter over a series. */
const summed = (usage: Usage) => {
  const sums: Record<string, number> = {};
  for (const step of usage.series) {
    for (const [meter, count] of Object.entries(step.meters)) {
      sums[meter] = (sums[meter] ?? 0) + count;
    }
  }
  return sums;
};

test(
  "an operator reads the exact totals of what each environment counted, a second burst adds exactly, failures included, and environments are kept apart",
  Effect.gen(function* () {
    const { cookie, workspace, environments } = yield* tenantWorkspace(
      "counted",
      2,
    );
    const [first, second] = environments;
    if (first === undefined || second === undefined) {
      return yield* Effect.die("two environments were made");
    }

    yield* post(first.slug, 3);
    yield* post(second.slug, 1);
    const firstBurst = yield* eventually(usageOf(cookie, first.id), (usage) =>
      same(usage.totals, delivered(3)),
    );
    const other = yield* eventually(usageOf(cookie, second.id), (usage) =>
      same(usage.totals, delivered(1)),
    );
    const reading = yield* eventually(
      usageOf(cookie, first.id),
      (usage) => usage.storage !== null,
    );

    expect(firstBurst.environmentId).toBe(first.id);
    expect(firstBurst.workspaceId).toBe(workspace.id);
    expect(other.workspaceId).toBe(workspace.id);
    expect(firstBurst.window).toBe("24h");
    expect(firstBurst.grain).toBe("hour");
    expect(firstBurst.series).toHaveLength(24);
    expect(summed(firstBurst)).toEqual(firstBurst.totals);
    expect(firstBurst.lastReportAt).not.toBeNull();
    expect(firstBurst.finalReportAt).toBeNull();
    expect(reading.storage?.bytes).toBeGreaterThan(0);

    // A second burst, and a webhook whose destination fails: three
    // attempts and one failure.
    yield* post(first.slug, 2);
    yield* post(first.slug, 1, "failing");
    const expected = {
      requests: 6,
      request_bytes: 6 * bodyBytes,
      attempts: 5 + 3,
      delivered: 5,
      failed: 1,
    };
    const secondBurst = yield* eventually(usageOf(cookie, first.id), (usage) =>
      same(usage.totals, expected),
    );
    // Long enough for several reports more, had anything been counted
    // twice or the ledger been confused by a report sent again.
    yield* Effect.sleep(Duration.seconds(5));
    const later = yield* usageOf(cookie, first.id);
    const otherLater = yield* usageOf(cookie, second.id);
    const byDay = yield* usageOf(cookie, first.id, "7d");

    expect(secondBurst.totals).toEqual(expected);
    expect(later.totals).toEqual(expected);
    expect(summed(later)).toEqual(expected);
    expect(otherLater.totals).toEqual(delivered(1));
    expect(byDay.grain).toBe("day");
    expect(byDay.series).toHaveLength(7);
    expect(byDay.totals).toEqual(expected);
  }),
  timeout,
);

test(
  "a deleted environment's usage is still answered, attributed to its workspace, with what it counted in the moments before the delete",
  Effect.gen(function* () {
    const { cookie, workspace, environments } = yield* tenantWorkspace(
      "deleted",
      2,
    );
    const [reported, sudden] = environments;
    if (reported === undefined || sudden === undefined) {
      return yield* Effect.die("two environments were made");
    }
    const deleteEnvironment = (environment: { id: string; slug: string }) =>
      admin(cookie, `/v1/directory/environments/${environment.id}/delete`, {
        slug: environment.slug,
        reason: "tenant asked",
      });

    // One the ledger has heard from, which counts once more and is
    // deleted at once.
    yield* post(reported.slug, 2);
    yield* eventually(usageOf(cookie, reported.id), (usage) =>
      same(usage.totals, delivered(2)),
    );
    yield* post(reported.slug, 1);
    const deletedReported = yield* deleteEnvironment(reported);
    // One deleted the moment it counted: the ledger may hear of it first
    // from its final report.
    yield* post(sudden.slug, 4);
    const deletedSudden = yield* deleteEnvironment(sudden);

    const afterReported = yield* usageOf(cookie, reported.id);
    const afterSudden = yield* usageOf(cookie, sudden.id);
    // Deleting again purges again and records the same reports again.
    const again = yield* admin(
      cookie,
      `/v1/directory/environments/${sudden.id}/delete`,
      { reason: "making sure" },
    );
    const afterAgain = yield* usageOf(cookie, sudden.id);
    const gone = yield* admin(
      cookie,
      `/v1/directory/environments/${sudden.id}`,
    );

    expect(deletedReported.status).toBe(204);
    expect(deletedSudden.status).toBe(204);
    for (const [usage, environment, requests] of [
      [afterReported, reported, 3],
      [afterSudden, sudden, 4],
    ] as const) {
      expect(usage.environmentId).toBe(environment.id);
      expect(usage.workspaceId).toBe(workspace.id);
      expect(usage.finalReportAt).not.toBeNull();
      expect(usage.totals["requests"]).toBe(requests);
      expect(usage.totals["request_bytes"]).toBe(requests * bodyBytes);
    }
    expect(again.status).toBe(204);
    expect(afterAgain.totals).toEqual(afterSudden.totals);
    expect(afterAgain.workspaceId).toBe(workspace.id);
    expect(gone.status).toBe(404);
  }),
  timeout,
);

test(
  "an environment the ledger has never heard of is a 404, and only an operator may ask",
  Effect.gen(function* () {
    const cookie = yield* operatorCookie;
    const unheardOf = yield* Stack.newEnvironment;

    const unknown = yield* admin(cookie, usagePath(unheardOf));
    const signedOut = yield* admin("", usagePath(unheardOf));
    const badWindow = yield* admin(cookie, usagePath(unheardOf, "1y"));

    expect(unknown.status).toBe(404);
    expect(json(unknown)).toMatchObject({
      _tag: "EnvironmentUsageNotFound",
      environmentId: unheardOf,
    });
    expect(signedOut.status).toBe(401);
    expect(badWindow.status).toBe(400);
  }),
  timeout,
);
