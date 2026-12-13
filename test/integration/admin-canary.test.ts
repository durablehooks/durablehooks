/**
 * The control plane reading a canary, and running it: the admin Worker
 * deployed with a canary's origin and token, as the hosted service is, and
 * a small server of this file's own standing in for the canary on a free
 * port, answering in the contract's shape (`@durablehooks/api/Canary`).
 *
 * What is checked is what crosses the wire: an operator signed in on the
 * admin origin reads the report, a page of events with its query passed
 * on, and one event, and the canary is sent the token and nothing of the
 * operator's request. An operator runs a round, or one scenario, and each
 * run is in the operator log with what was asked for; the canary's own
 * refusals of a run come back as they are, one naming an empty scenario
 * is refused before anything is logged or asked, and a canary from before
 * runs is said so. A canary that refuses the token, or does not answer, is said
 * so, as a 502. A tenant is refused, and someone signed out is told to
 * sign in, before the canary is ever asked.
 */
import { afterAll, expect } from "bun:test";
import * as Test from "@alchemy.run/test/Bun";
import { Effect } from "effect";
import * as Stack from "./Stack.ts";

const canaryToken = "canary-token-for-the-integration-tests";
const at = "2026-11-30T12:00:00.000Z";

const reportBody = {
  generatedAt: at,
  target: { api: "https://api.example.test", environmentId: "env_1" },
  from: "2026-11-29T12:00:00.000Z",
  until: at,
  lastSentAt: at,
  lastCheckedAt: at,
  sent: 3,
  right: 2,
  open: 1,
  wrong: 0,
  firstAttemptMillis: { median: 120, p99: 900 },
  repeats: 0,
  scenarios: [
    {
      name: "steady",
      expects: "Delivered once, within a minute.",
      sent: 3,
      right: 2,
      open: 1,
      wrong: 0,
      hours: [
        {
          from: "2026-11-30T11:00:00.000Z",
          sent: 3,
          right: 2,
          open: 1,
          wrong: 0,
        },
      ],
    },
  ],
};

const pageBody = {
  events: [
    {
      id: "evt_2",
      scenario: "steady",
      sentAt: at,
      verdict: "open",
      finding: null,
    },
  ],
  next: null,
};

const eventBody = {
  id: "evt_2",
  scenario: "steady",
  expects: "Delivered once, within a minute.",
  sentAt: at,
  source: "acme",
  requestId: "req_1",
  deadline: at,
  checkedAt: null,
  verdict: "open",
  finding: null,
  steps: [
    {
      name: "Sent",
      destination: null,
      expected: "Ingest accepts it.",
      expectedFrom: null,
      expectedBy: null,
      saw: "Accepted.",
      sawAt: at,
      said: null,
      verdict: "right",
      finding: null,
    },
  ],
};

/** The scenarios the stand-in has, in its order. */
const scenarioNames = ["steady", "retry"];

/**
 * What the stand-in was last asked, whether it refuses every token, and
 * whether it is a canary from before runs.
 */
const standIn = {
  polls: 0,
  refusing: false,
  withoutRuns: false,
  asked: [] as Array<{
    readonly url: URL;
    readonly headers: Headers;
    readonly body: string;
  }>,
};

/** A run, as the canary answers one: `broken` it cannot send. */
const run = (body: string): Response => {
  const asked: ReadonlyArray<string> =
    (JSON.parse(body) as { scenarios?: Array<string> }).scenarios ?? [];
  if (asked.includes("broken")) {
    return Response.json(
      {
        _tag: "CanaryCannotSend",
        message: "Acme could not confirm its routing. Nothing was sent.",
      },
      { status: 503 },
    );
  }
  const unknown = asked.filter((name) => !scenarioNames.includes(name));
  if (unknown.length > 0) {
    return Response.json(
      {
        _tag: "CanaryUnknownScenario",
        scenarios: unknown,
        message: `Acme has no scenario named ${unknown.join(", ")}, so it sent nothing.`,
      },
      { status: 400 },
    );
  }
  const chosen = asked.length === 0 ? scenarioNames : asked;
  return Response.json({
    sentAt: at,
    events: chosen.map((scenario) => ({ id: `evt_${scenario}`, scenario })),
    unsent: null,
  });
};

const answer = async (request: Request): Promise<Response> => {
  const url = new URL(request.url);
  const body = await request.text();
  // A scheduled probe can land during any assertion, including a refusal.
  // Keep every admin request observable, even an unexpected report read.
  if (
    url.pathname === "/report" &&
    request.headers.get("user-agent") === "Durablehooks-Notifier"
  ) {
    standIn.polls++;
  } else {
    standIn.asked.push({ url, headers: request.headers, body });
  }
  if (
    standIn.refusing ||
    request.headers.get("authorization") !== `Bearer ${canaryToken}`
  ) {
    return Response.json(
      { _tag: "CanaryUnauthorized", message: "Who are you?" },
      { status: 401 },
    );
  }
  if (url.pathname === "/report") {
    return Response.json(reportBody);
  }
  if (url.pathname === "/events") {
    return Response.json(pageBody);
  }
  if (
    url.pathname === "/runs" &&
    request.method === "POST" &&
    !standIn.withoutRuns
  ) {
    return run(body);
  }
  const event = /^\/events\/([^/]+)$/.exec(url.pathname);
  if (event?.[1] === "evt_2") {
    return Response.json(eventBody);
  }
  if (event?.[1] !== undefined) {
    return Response.json(
      { _tag: "CanaryEventNotFound", eventId: event[1] },
      { status: 404 },
    );
  }
  return new Response("Not Found", { status: 404 });
};

let canary = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
const canaryPort = canary.port;
if (canaryPort === undefined) {
  throw new Error("The stand-in canary is listening on no port.");
}
afterAll(() => canary.stop(true));

const password = "correct horse battery staple";
const operatorEmail = "operator@example.test";
const tenantEmail = "tenant@example.test";

// Sign-in on, in a lane of its own (`Lanes.ts`): the one stack that reads
// a canary.
const { test, stack } = Stack.make({
  canary: { url: `http://127.0.0.1:${canaryPort}`, token: canaryToken },
  operators: [operatorEmail],
  signUp: [tenantEmail],
});

interface Sent {
  readonly status: number;
  readonly text: string;
  /** The cookies set, as a `Cookie` header would carry them. */
  readonly cookie: string;
}

/** One request, as a browser sends it. */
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

/** Signs in on an origin, from that origin. */
const signIn = (origin: string, email: string) =>
  send(`${origin}/api/auth/sign-in/email`, {
    headers: { origin },
    json: { email, password },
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

/** Reads a path of the admin API as the signed-in operator. */
const asOperator = (path: string) =>
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    return yield* send(`${adminUrl}${path}`, {
      headers: { cookie, "x-operator-header": "mine" },
    });
  });

/** Asks for a run as the signed-in operator, from the admin origin. */
const runAsOperator = (payload: object) =>
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    return yield* send(`${adminUrl}/v1/canary/runs`, {
      headers: { cookie, origin: adminUrl, "x-operator-header": "mine" },
      json: payload,
    });
  });

/** The newest rows of the operator log for runs of the canary. */
const runsLogged = Effect.map(
  asOperator("/v1/log?action=canary.run&limit=10"),
  (sent) =>
    (
      json(sent) as {
        items: Array<{
          target: { kind: string; id: string; label?: string } | null;
          reason: string | null;
          outcome: string;
          operatorEmail: string;
        }>;
      }
    ).items,
);

test(
  "an operator reads the canary's report, and the canary is sent its token and nothing of the operator's",
  Effect.gen(function* () {
    standIn.asked.length = 0;
    const sent = yield* asOperator("/v1/canary");

    expect(sent.status).toBe(200);
    expect(json(sent)).toMatchObject({
      report: {
        sent: 3,
        right: 2,
        target: { environmentId: "env_1" },
        scenarios: [{ name: "steady", hours: [{ sent: 3 }] }],
      },
    });
    expect(standIn.asked).toHaveLength(1);
    const [asked] = standIn.asked;
    expect(asked?.url.pathname).toBe("/report");
    expect(asked?.headers.get("authorization")).toBe(`Bearer ${canaryToken}`);
    expect(asked?.headers.get("cookie")).toBeNull();
    expect(asked?.headers.get("x-operator-header")).toBeNull();
    expect(asked?.headers.get("traceparent")).toBeNull();
  }),
  Stack.timeout,
);

test(
  "an operator lists the canary's events, with the query passed on",
  Effect.gen(function* () {
    standIn.asked.length = 0;
    // The notifier reads the same canary on a five-minute schedule.
    // Exercise a poll inside the observation window without waiting for cron.
    const { notifierUrl } = yield* stack;
    const cron = new URLSearchParams({ cron: "*/5 * * * *" });
    const before = standIn.polls;
    const poll = yield* send(
      `${notifierUrl}/cdn-cgi/handler/scheduled?${cron}`,
    );
    expect(poll.status).toBe(200);
    expect(standIn.polls).toBeGreaterThan(before);
    const sent = yield* asOperator(
      "/v1/canary/events?limit=10&before=evt_9&scenario=steady&verdict=open",
    );

    expect(sent.status).toBe(200);
    expect(json(sent)).toEqual(pageBody);
    const asked = standIn.asked[0]?.url;
    expect(asked?.pathname).toBe("/events");
    expect(Object.fromEntries(asked?.searchParams ?? [])).toEqual({
      limit: "10",
      before: "evt_9",
      scenario: "steady",
      verdict: "open",
    });
  }),
  Stack.timeout,
);

test(
  "an operator reads one event, and an event the canary does not have is a 404",
  Effect.gen(function* () {
    const found = yield* asOperator("/v1/canary/events/evt_2");
    const missing = yield* asOperator("/v1/canary/events/evt_nope");

    expect(found.status).toBe(200);
    expect(json(found)).toMatchObject({
      id: "evt_2",
      requestId: "req_1",
      steps: [{ name: "Sent", verdict: "right" }],
    });
    expect(missing.status).toBe(404);
    expect(json(missing)).toEqual({
      _tag: "CanaryEventNotFound",
      eventId: "evt_nope",
    });
  }),
  Stack.timeout,
);

test(
  "an operator runs every scenario, the canary is sent the token and nothing else, and the run is logged",
  Effect.gen(function* () {
    standIn.asked.length = 0;
    const sent = yield* runAsOperator({});

    expect(sent.status).toBe(200);
    expect(json(sent)).toEqual({
      sentAt: at,
      events: [
        { id: "evt_steady", scenario: "steady" },
        { id: "evt_retry", scenario: "retry" },
      ],
      unsent: null,
    });
    expect(standIn.asked).toHaveLength(1);
    const [asked] = standIn.asked;
    expect(asked?.url.pathname).toBe("/runs");
    expect(JSON.parse(asked?.body ?? "null")).toEqual({});
    expect(asked?.headers.get("authorization")).toBe(`Bearer ${canaryToken}`);
    expect(asked?.headers.get("cookie")).toBeNull();
    expect(asked?.headers.get("x-operator-header")).toBeNull();
    expect(asked?.headers.get("traceparent")).toBeNull();

    const [logged] = yield* runsLogged;
    expect(logged).toMatchObject({
      target: { kind: "canary", id: "*", label: "Every scenario" },
      reason: null,
      outcome: "succeeded",
      operatorEmail: operatorEmail,
    });
  }),
  Stack.timeout,
);

test(
  "an operator sends one of a scenario, logged by its name",
  Effect.gen(function* () {
    standIn.asked.length = 0;
    const sent = yield* runAsOperator({ scenarios: ["retry"] });

    expect(sent.status).toBe(200);
    expect(json(sent)).toMatchObject({
      events: [{ id: "evt_retry", scenario: "retry" }],
    });
    expect(JSON.parse(standIn.asked[0]?.body ?? "null")).toEqual({
      scenarios: ["retry"],
    });
    const [logged] = yield* runsLogged;
    expect(logged).toMatchObject({
      target: { kind: "canary", id: "retry" },
      outcome: "succeeded",
    });
  }),
  Stack.timeout,
);

test(
  "the canary's refusals of a run come back as they are, and are logged as failed",
  Effect.gen(function* () {
    const unknown = yield* runAsOperator({ scenarios: ["nope"] });
    expect(unknown.status).toBe(400);
    expect(json(unknown)).toEqual({
      _tag: "CanaryUnknownScenario",
      scenarios: ["nope"],
      message: "Acme has no scenario named nope, so it sent nothing.",
    });
    const [refused] = yield* runsLogged;
    expect(refused).toMatchObject({
      target: { kind: "canary", id: "nope" },
      outcome: "failed",
    });

    const broken = yield* runAsOperator({ scenarios: ["broken"] });
    expect(broken.status).toBe(503);
    expect(json(broken)).toEqual({
      _tag: "CanaryCannotSend",
      message: "Acme could not confirm its routing. Nothing was sent.",
    });
  }),
  Stack.timeout,
);

test(
  "a run naming an empty scenario is refused as a 400, unlogged, and the canary is never asked",
  Effect.gen(function* () {
    const before = yield* runsLogged;
    standIn.asked.length = 0;
    const sent = yield* runAsOperator({ scenarios: ["retry", ""] });

    expect(sent.status).toBe(400);
    expect(standIn.asked).toHaveLength(0);
    expect(yield* runsLogged).toEqual(before);
  }),
  Stack.timeout,
);

test(
  "a canary from before runs is said so, as a 502",
  Effect.gen(function* () {
    yield* operatorCookie;
    standIn.withoutRuns = true;
    const sent = yield* runAsOperator({}).pipe(
      Effect.ensuring(Effect.sync(() => (standIn.withoutRuns = false))),
    );

    expect(sent.status).toBe(502);
    expect(json(sent)).toMatchObject({
      _tag: "CanaryUnreadable",
      reason: "unsupported",
    });
    expect(sent.text).not.toContain(canaryToken);
    const [logged] = yield* runsLogged;
    expect(logged?.outcome).toBe("failed");
  }),
  Stack.timeout,
);

test(
  "a run from another site is refused, and the canary is never asked",
  Effect.gen(function* () {
    const { adminUrl } = yield* stack;
    const cookie = yield* operatorCookie;
    standIn.asked.length = 0;
    const sent = yield* send(`${adminUrl}/v1/canary/runs`, {
      headers: { cookie, origin: "https://elsewhere.example.test" },
      json: {},
    });

    expect(sent.status).toBe(403);
    expect(standIn.asked).toHaveLength(0);
  }),
  Stack.timeout,
);

test(
  "Growth reads the canary target privately and fails closed when it cannot be checked",
  Effect.gen(function* () {
    standIn.asked.length = 0;
    const path = "/v1/directory/usage/growth";
    const growth = yield* asOperator(path);
    expect(growth.status).toBe(200);
    expect(standIn.asked.map(({ url }) => url.pathname)).toEqual(["/report"]);
    expect(growth.text).not.toContain(reportBody.target.environmentId);
    expect(growth.text).not.toContain(canaryToken);

    standIn.refusing = true;
    const failed = yield* asOperator(path).pipe(
      Effect.ensuring(Effect.sync(() => (standIn.refusing = false))),
    );
    expect(failed.status).toBe(502);
    expect(json(failed)).toMatchObject({
      _tag: "CanaryUnreadable",
      reason: "refused",
    });
    expect(failed.text).not.toContain(canaryToken);
  }),
  Stack.timeout,
);

test(
  "a canary that refuses the token is said so, as a 502",
  Effect.gen(function* () {
    yield* operatorCookie;
    standIn.refusing = true;
    const sent = yield* asOperator("/v1/canary").pipe(
      Effect.ensuring(Effect.sync(() => (standIn.refusing = false))),
    );

    expect(sent.status).toBe(502);
    expect(json(sent)).toMatchObject({
      _tag: "CanaryUnreadable",
      reason: "refused",
    });
    expect(sent.text).not.toContain(canaryToken);
  }),
  Stack.timeout,
);

test(
  "a canary that does not answer is said so, as a 502",
  Effect.gen(function* () {
    yield* operatorCookie;
    yield* Effect.promise(() => canary.stop(true));
    const sent = yield* asOperator("/v1/canary/events").pipe(
      Effect.ensuring(
        Effect.sync(() => {
          canary = Bun.serve({
            hostname: "127.0.0.1",
            port: canaryPort,
            fetch: answer,
          });
        }),
      ),
    );

    expect(sent.status).toBe(502);
    expect(json(sent)).toMatchObject({
      _tag: "CanaryUnreadable",
      reason: "unreachable",
    });
  }),
  Stack.timeout,
);

test(
  "a tenant is refused 403, and someone signed out 401, and the canary is never asked",
  Effect.gen(function* () {
    const { adminUrl, webUrl } = yield* stack;
    yield* accounts;
    const onWeb = yield* signIn(webUrl, tenantEmail);
    standIn.asked.length = 0;

    for (const [path, payload] of [
      ["/v1/canary", undefined],
      ["/v1/directory/usage/growth", undefined],
      ["/v1/canary/events", undefined],
      ["/v1/canary/events/evt_2", undefined],
      ["/v1/canary/runs", {}],
    ] as const) {
      const body = payload === undefined ? {} : { json: payload };
      const tenant = yield* send(`${adminUrl}${path}`, {
        headers: { cookie: onWeb.cookie, origin: adminUrl },
        ...body,
      });
      const nobody = yield* send(`${adminUrl}${path}`, {
        headers: { origin: adminUrl },
        ...body,
      });
      expect(tenant.status).toBe(403);
      expect(json(tenant)).toMatchObject({ _tag: "Forbidden" });
      expect(nobody.status).toBe(401);
      expect(json(nobody)).toMatchObject({ _tag: "Unauthorized" });
    }
    expect(standIn.asked).toHaveLength(0);
  }),
  Stack.timeout,
);
