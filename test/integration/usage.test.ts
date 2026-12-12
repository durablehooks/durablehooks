/**
 * Usage through the whole pipeline, on the stack as it is deployed
 * (docs/usage.md, "The pipeline"): webhooks in at ingest, counted in each
 * environment's object, reported on the usage queue, written to the ledger
 * by the meter Worker, and read back by an operator from the admin API's
 * usage endpoints: every tenant at once (the Overview), workspaces ranked
 * or listed, one workspace, one environment. Sign-in on, so the ledger
 * learns each environment's workspace from the directory, and keeps it
 * when the environment is deleted.
 *
 * The Overview is of every tenant on the stack, so its test runs first and
 * reads what it changes against what it read before it began.
 *
 * The totals asked for are exact: a report is an hour's whole totals, so
 * one sent twice, or after a newer one, changes nothing, and none is lost.
 *
 * A webhook held by verification reaches the ledger on its own meter,
 * `requests_rejected`, which the ledger, the meter Worker and the admin
 * API carry as any other name, and not on `requests`.
 *
 * Reports go every 50 ms here, and a failing destination fails after two
 * retries 20 ms apart (`Stack.nearZero`). `usage-object.test.ts` checks the
 * object's reports on the queue alone, with a stack of its own, and
 * `apps/environment/test/Usage.test.ts` what the object counts.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { Api } from "@durablehooks/api/Api";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { Effect, Schedule, Schema } from "effect";
import { HttpClient, HttpClientRequest } from "effect/http";
import { HttpApiClient } from "effect/http-api";
import { overviewWorkspaces } from "@durablehooks/api/AdminApi";
import * as Stack from "./Stack.ts";

const password = "correct horse battery staple";
const operatorEmail = "operator@usage.example.test";

// Sign-in on (the `hosted` lane, `Lanes.ts`). This file's operator is on the
// lane's list, and the tenant is let in by the operator. The lane's other
// files share the stack, so what this file reads of the directory, the log
// and usage is its own.
const { test, stack } = Stack.make({ operators: [operatorEmail] });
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

/** The operator's cookie, once signed in: one session serves the file. */
let operatorSession: string | undefined;

/** The operator, signed in on the admin origin: its cookie. */
const operatorCookie = Effect.gen(function* () {
  if (operatorSession !== undefined) return operatorSession;
  const { adminUrl } = yield* stack;
  yield* signUp(operatorEmail);
  yield* Test.getWhenReady(`${adminUrl}/v1/operator`);
  const signedIn = yield* signIn(adminUrl, operatorEmail);
  expect(signedIn.status).toBe(200);
  operatorSession = signedIn.cookie;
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
    // Signed up is signed in: the answer carries the session's token.
    const signedUp = yield* signUp(email);
    expect(signedUp.status).toBe(200);
    const { token } = yield* Schema.decodeUnknownEffect(SignedIn)(
      json(signedUp),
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
        query: {},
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
          // `forged` verifies, and has no secret: every webhook from it
          // is held.
          sources: { forged: { verify: "github" } },
          connections: [
            { source: "stripe", destination: "app" },
            { source: "failing", destination: "broken" },
            { source: "forged", destination: "app" },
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
  previousTotals: Meters,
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

/** Asks again every 20 milliseconds until `until` holds, for 40 seconds. */
const eventually = <A extends { readonly totals: Record<string, number> }>(
  read: Effect.Effect<A, string>,
  until: (usage: A) => boolean,
) =>
  read.pipe(
    Effect.flatMap((usage) =>
      until(usage)
        ? Effect.succeed(usage)
        : Effect.fail(`not yet: ${JSON.stringify(usage.totals)}`),
    ),
    Effect.retry({ schedule: Schedule.spaced("20 millis"), times: 2_000 }),
  );

/** A read of the admin API, decoded; anything but a 200 fails it. */
const read = <S extends Schema.Decoder<unknown>>(
  cookie: string,
  path: string,
  schema: S,
) =>
  Effect.gen(function* () {
    const sent = yield* admin(cookie, path);
    if (sent.status !== 200) {
      return yield* Effect.fail(
        `${path} answered ${sent.status}: ${sent.text}`,
      );
    }
    return yield* Effect.orDie(Schema.decodeUnknownEffect(schema)(json(sent)));
  });

const Window = {
  window: Schema.String,
  grain: Schema.String,
  from: Schema.String,
  until: Schema.String,
};

const Step = Schema.Struct({ start: Schema.String, meters: Meters });

const WorkspaceRow = Schema.Struct({
  workspaceId: Schema.NullOr(Schema.String),
  name: Schema.NullOr(Schema.String),
  meters: Meters,
  activeEnvironments: Schema.Number,
});

/** The admin API's Overview, as sent. */
const Overview = Schema.Struct({
  ...Window,
  totals: Meters,
  previousTotals: Meters,
  series: Schema.Array(Step),
  active: Schema.Struct({
    environments: Schema.Number,
    workspaces: Schema.Number,
  }),
  directory: Schema.Struct({
    workspaces: Schema.Number,
    workspacesCreated: Schema.Number,
    people: Schema.Number,
    peopleCreated: Schema.Number,
    environments: Schema.Number,
    suspendedEnvironments: Schema.Number,
  }),
  busiest: Schema.Array(WorkspaceRow),
  failing: Schema.Array(WorkspaceRow),
  storage: Schema.Struct({
    limitBytes: Schema.Number,
    largest: Schema.Array(
      Schema.Struct({
        environmentId: Schema.String,
        workspaceId: Schema.NullOr(Schema.String),
        name: Schema.NullOr(Schema.String),
        slug: Schema.NullOr(Schema.String),
        workspaceName: Schema.NullOr(Schema.String),
        bytes: Schema.Number,
        readAt: Schema.String,
      }),
    ),
  }),
  deadLetters: Schema.Struct({
    total: Schema.Number,
    recent: Schema.Array(Schema.Unknown),
  }),
});
type Overview = typeof Overview.Type;

const Workspaces = Schema.Struct({
  ...Window,
  workspaces: Schema.Array(WorkspaceRow),
});

const WorkspaceUsage = Schema.Struct({
  ...Window,
  workspaceId: Schema.String,
  name: Schema.NullOr(Schema.String),
  totals: Meters,
  previousTotals: Meters,
  series: Schema.Array(Step),
  environments: Schema.Array(
    Schema.Struct({
      environmentId: Schema.String,
      name: Schema.NullOr(Schema.String),
      slug: Schema.NullOr(Schema.String),
      meters: Meters,
      storage: Schema.NullOr(
        Schema.Struct({ bytes: Schema.Number, readAt: Schema.String }),
      ),
      lastReportAt: Schema.NullOr(Schema.String),
      finalReportAt: Schema.NullOr(Schema.String),
    }),
  ),
});

const overviewOf = (cookie: string) =>
  read(cookie, "/v1/directory/usage/overview", Overview);

const workspaceUsageOf = (cookie: string, workspaceId: string) =>
  read(cookie, `/v1/directory/usage/workspaces/${workspaceId}`, WorkspaceUsage);

/** Each meter of `a` plus the same of `b`. */
const plus = (a: Record<string, number>, b: Record<string, number>) => {
  const sums: Record<string, number> = { ...a };
  for (const [meter, count] of Object.entries(b)) {
    sums[meter] = (sums[meter] ?? 0) + count;
  }
  return sums;
};

/** The sum of each meter over some rows. */
const sumOf = (rows: ReadonlyArray<{ readonly meters: Meters }>) =>
  rows.reduce<Record<string, number>>(
    (sums, row) => plus(sums, row.meters),
    {},
  );

type Meters = typeof Meters.Type;

/** Whether two records of counts are the same, key for key. */
const same = (a: Record<string, number>, b: Record<string, number>) =>
  JSON.stringify(Object.entries(a).sort()) ===
  JSON.stringify(Object.entries(b).sort());

/** Whether `a` counts at least what `b` does, meter for meter. */
const atLeast = (a: Record<string, number>, b: Record<string, number>) =>
  Object.entries(b).every(([meter, count]) => (a[meter] ?? 0) >= count);

/** What `n` webhooks to `stripe`, each delivered at once, count. */
const delivered = (n: number) => ({
  requests: n,
  request_bytes: n * bodyBytes,
  deliveries: n,
  billable: n,
  attempts: n,
  delivered: n,
});

/** The sum of each meter over a series. */
const summed = (usage: {
  readonly series: ReadonlyArray<{ readonly meters: Meters }>;
}) => sumOf(usage.series);

test(
  "the Overview holds every tenant's totals and series, ranks the busier workspace first with its name, and the directory's counts move with it",
  Effect.gen(function* () {
    const cookie = yield* operatorCookie;
    const before = yield* overviewOf(cookie);

    // Made at once: each is a person signing up, which hashes a password.
    const [busy, quiet, idle] = yield* Effect.all(
      [
        tenantWorkspace("busy", 2),
        tenantWorkspace("quiet", 1),
        tenantWorkspace("idle", 0),
      ],
      { concurrency: "unbounded" },
    );
    const created = yield* overviewOf(cookie);

    // Three people, three workspaces and three environments more, all
    // made in the window.
    expect(created.directory).toEqual({
      workspaces: before.directory.workspaces + 3,
      workspacesCreated: before.directory.workspacesCreated + 3,
      people: before.directory.people + 3,
      peopleCreated: before.directory.peopleCreated + 3,
      environments: before.directory.environments + 3,
      suspendedEnvironments: before.directory.suspendedEnvironments,
    });

    const [busyFirst, busySecond] = busy.environments;
    const [quietOnly] = quiet.environments;
    if (
      busyFirst === undefined ||
      busySecond === undefined ||
      quietOnly === undefined
    ) {
      return yield* Effect.die("the environments were made");
    }
    yield* Effect.all(
      [
        post(busyFirst.slug, 3),
        post(busySecond.slug, 2),
        post(quietOnly.slug, 1),
      ],
      { concurrency: "unbounded" },
    );

    // Invalid queries need no usage data. Check them while the meter
    // writes the first reports instead of racing it with the Overview.
    for (const refused of [
      "/v1/directory/usage/workspaces",
      `/v1/directory/usage/workspaces?rank=requests&ids=${busy.workspace.id}`,
      `/v1/directory/usage/workspaces?ids=${busy.workspace.id}&limit=5`,
      "/v1/directory/usage/workspaces?rank=requests&limit=0",
    ]) {
      expect((yield* admin(cookie, refused)).status).toBe(400);
    }

    // Wait on the listing we need below. A late report from another
    // tenant could satisfy a wait on the stack-wide totals.
    const listed = yield* Stack.eventually(
      read(
        cookie,
        `/v1/directory/usage/workspaces?ids=${quiet.workspace.id},${idle.workspace.id},org_nobody,${busy.workspace.id}`,
        Workspaces,
      ),
      ({ workspaces }) => atLeast(sumOf(workspaces), delivered(6)),
      "all six deliveries to reach the workspace ledger",
    );

    // Every tenant's: the lane's other files' tenants share the stack, and
    // what they made may still be counted, so the Overview holds at least
    // these six more. That each is counted once is this workspace's own
    // totals, read exactly below.
    const expected = plus(before.totals, delivered(6));
    const after = yield* eventually(
      overviewOf(cookie),
      (overview) =>
        overview.storage.largest.some(
          (entry) => entry.environmentId === busyFirst.id,
        ) || overview.storage.largest.length === 5,
    );

    for (const [meter, count] of Object.entries(expected)) {
      expect(after.totals[meter] ?? 0, meter).toBeGreaterThanOrEqual(count);
    }
    expect(after.window).toBe("24h");
    expect(after.grain).toBe("hour");
    expect(after.series).toHaveLength(24);
    expect(summed(after)).toEqual(after.totals);
    expect(after.previousTotals).toEqual(before.previousTotals);
    expect(after.active.environments).toBeGreaterThanOrEqual(
      before.active.environments + 3,
    );
    expect(after.active.workspaces).toBeGreaterThanOrEqual(
      before.active.workspaces + 2,
    );
    // The busiest by requests, the busiest first: the busy workspace among
    // them, with its name, unless as many as the Overview lists made more.
    const requestsOf = after.busiest.map((row) => row.meters.requests ?? 0);
    expect(requestsOf).toEqual([...requestsOf].sort((a, b) => b - a));
    const busiest = after.busiest.find(
      (row) => row.workspaceId === busy.workspace.id,
    );
    if (busiest !== undefined || after.busiest.length < overviewWorkspaces) {
      expect(busiest).toEqual({
        workspaceId: busy.workspace.id,
        name: "busy Ltd",
        meters: delivered(5),
        activeEnvironments: 2,
      });
    }
    expect(after.storage.limitBytes).toBe(10_000_000_000);
    expect(after.storage.largest.length).toBeLessThanOrEqual(5);
    expect(after.deadLetters.recent.length).toBeLessThanOrEqual(5);
    expect(JSON.stringify(after.deadLetters)).not.toContain(`"message"`);

    // Ranked by a meter, the busier first, each with its name.
    const ranked = yield* read(
      cookie,
      "/v1/directory/usage/workspaces?rank=requests&limit=100",
      Workspaces,
    );
    const ours = ranked.workspaces.filter(
      (row) =>
        row.workspaceId === busy.workspace.id ||
        row.workspaceId === quiet.workspace.id,
    );
    expect(ours).toEqual([
      {
        workspaceId: busy.workspace.id,
        name: "busy Ltd",
        meters: delivered(5),
        activeEnvironments: 2,
      },
      {
        workspaceId: quiet.workspace.id,
        name: "quiet Ltd",
        meters: delivered(1),
        activeEnvironments: 1,
      },
    ]);

    // Listed: one row per id, in the order given, none for one with no
    // usage, and the same for one nobody has heard of.
    expect(listed.workspaces).toEqual([
      {
        workspaceId: quiet.workspace.id,
        name: "quiet Ltd",
        meters: delivered(1),
        activeEnvironments: 1,
      },
      {
        workspaceId: idle.workspace.id,
        name: "idle Ltd",
        meters: {},
        activeEnvironments: 0,
      },
      {
        workspaceId: "org_nobody",
        name: null,
        meters: {},
        activeEnvironments: 0,
      },
      {
        workspaceId: busy.workspace.id,
        name: "busy Ltd",
        meters: delivered(5),
        activeEnvironments: 2,
      },
    ]);

    // One workspace: each environment apart, and their sum.
    const busyUsage = yield* workspaceUsageOf(cookie, busy.workspace.id);
    expect(busyUsage.name).toBe("busy Ltd");
    expect(busyUsage.totals).toEqual(delivered(5));
    expect(busyUsage.previousTotals).toEqual({});
    expect(busyUsage.series).toHaveLength(24);
    expect(summed(busyUsage)).toEqual(busyUsage.totals);
    expect(
      busyUsage.environments.map((row) => [
        row.environmentId,
        row.name,
        row.slug,
        row.meters,
        row.finalReportAt,
      ]),
    ).toEqual(
      // By identifier.
      (busyFirst.id < busySecond.id ? [0, 1] : [1, 0]).map((n) =>
        n === 0
          ? [busyFirst.id, "production-0", busyFirst.slug, delivered(3), null]
          : [
              busySecond.id,
              "production-1",
              busySecond.slug,
              delivered(2),
              null,
            ],
      ),
    );
    expect(sumOf(busyUsage.environments)).toEqual(busyUsage.totals);
    // A workspace with no usage yet is answered, with nothing in it.
    const idleUsage = yield* workspaceUsageOf(cookie, idle.workspace.id);
    expect(idleUsage.name).toBe("idle Ltd");
    expect(idleUsage.totals).toEqual({});
    expect(idleUsage.environments).toEqual([]);
    const unknown = yield* admin(
      cookie,
      "/v1/directory/usage/workspaces/org_nobody",
    );
    expect(unknown.status).toBe(404);
    expect(json(unknown)).toMatchObject({
      _tag: "WorkspaceUsageNotFound",
      workspaceId: "org_nobody",
    });

    // The largest environments are named where the directory has them.
    for (const entry of after.storage.largest) {
      if (entry.environmentId === busyFirst.id) {
        expect(entry).toMatchObject({
          workspaceId: busy.workspace.id,
          name: "production-0",
          slug: busyFirst.slug,
          workspaceName: "busy Ltd",
        });
        expect(entry.bytes).toBeGreaterThan(0);
      }
    }

    // Suspending one is counted.
    const suspended = yield* admin(
      cookie,
      `/v1/directory/environments/${quietOnly.id}/suspend`,
      { reason: "checking the count" },
    );
    expect(suspended.status).toBe(200);
    const afterSuspend = yield* overviewOf(cookie);
    expect(afterSuspend.directory.suspendedEnvironments).toBe(
      before.directory.suspendedEnvironments + 1,
    );
  }),
  timeout,
);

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
    // The ledger writes a report's hours before when it was reported, in
    // statements of their own (D1 holds no transaction), so a read between
    // them sees the totals and no report yet: wait for both.
    const firstBurst = yield* eventually(
      usageOf(cookie, first.id),
      (usage) =>
        same(usage.totals, delivered(3)) && usage.lastReportAt !== null,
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
    expect(firstBurst.previousTotals).toEqual({});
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
      deliveries: 6,
      billable: 6,
      attempts: 5 + 3,
      delivered: 5,
      failed: 1,
    };
    const secondBurst = yield* eventually(usageOf(cookie, first.id), (usage) =>
      same(usage.totals, expected),
    );
    // One webhook more, whose report reaches the ledger after every report
    // sent before it, again or not: the totals then are exactly one more,
    // so nothing was counted twice, nor the ledger confused by a report
    // sent again.
    yield* post(first.slug, 1);
    const withOneMore = {
      ...expected,
      requests: expected.requests + 1,
      request_bytes: expected.request_bytes + bodyBytes,
      deliveries: expected.deliveries + 1,
      billable: expected.billable + 1,
      attempts: expected.attempts + 1,
      delivered: expected.delivered + 1,
    };
    const later = yield* eventually(usageOf(cookie, first.id), (usage) =>
      same(usage.totals, withOneMore),
    );
    const otherLater = yield* usageOf(cookie, second.id);
    const byDay = yield* usageOf(cookie, first.id, "7d");

    expect(secondBurst.totals).toEqual(expected);
    expect(later.totals).toEqual(withOneMore);
    expect(summed(later)).toEqual(withOneMore);
    expect(otherLater.totals).toEqual(delivered(1));
    expect(byDay.grain).toBe("day");
    expect(byDay.series).toHaveLength(7);
    expect(byDay.totals).toEqual(withOneMore);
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

    // Delete one after the ledger has seen its latest delivery.
    yield* post(reported.slug, 2);
    yield* eventually(usageOf(cookie, reported.id), (usage) =>
      same(usage.totals, delivered(2)),
    );
    yield* post(reported.slug, 1);
    const beforeDelete = yield* eventually(
      usageOf(cookie, reported.id),
      (usage) => same(usage.totals, delivered(3)),
    );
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
      expect(usage.totals["requests"]).toBe(requests);
      expect(usage.totals["request_bytes"]).toBe(requests * bodyBytes);
    }
    expect(afterReported.totals).toEqual(beforeDelete.totals);
    // The meter may settle the last hour before purge, leaving no final
    // report. Both views must agree on the timestamp in either ordering.
    const inWorkspace = yield* workspaceUsageOf(cookie, workspace.id);
    for (const [usage, environment] of [
      [afterReported, reported],
      [afterSudden, sudden],
    ] as const) {
      expect(
        inWorkspace.environments.find(
          (row) => row.environmentId === environment.id,
        ),
      ).toMatchObject({
        name: null,
        slug: null,
        meters: usage.totals,
        finalReportAt: usage.finalReportAt,
      });
    }
    expect(inWorkspace.name).toBe("deleted Ltd");
    expect(sumOf(inWorkspace.environments)).toEqual(inWorkspace.totals);
    expect(again.status).toBe(204);
    expect(afterAgain.totals).toEqual(afterSudden.totals);
    expect(afterAgain.finalReportAt).toBe(afterSudden.finalReportAt);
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

test(
  "a webhook held by verification reaches the ledger as rejected, and not as a request",
  Effect.gen(function* () {
    const { ingestUrl } = yield* stack;
    const { cookie, environments } = yield* tenantWorkspace("rejected", 1);
    const [environment] = environments;
    if (environment === undefined) {
      return yield* Effect.die("an environment was made");
    }

    const statuses: Array<number> = [];
    for (let n = 0; n < 2; n++) {
      const sent = yield* send(`${ingestUrl}/in/${environment.slug}/forged`, {
        body,
      });
      statuses.push(sent.status);
    }
    yield* post(environment.slug, 1);
    const expected = { ...delivered(1), requests_rejected: 2 };
    const usage = yield* eventually(usageOf(cookie, environment.id), (read) =>
      same(read.totals, expected),
    );

    expect(statuses).toEqual([401, 401]);
    expect(usage.totals).toEqual(expected);
    expect(summed(usage)).toEqual(expected);
  }),
  timeout,
);
