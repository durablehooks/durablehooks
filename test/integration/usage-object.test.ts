/**
 * Usage, from the environment object's side, on the local runtime: what it
 * counts, the reports its alarm puts on the usage queue, what the ledger's
 * confirmation (`settleUsage`) changes, and the last usage a purge puts on
 * the queue and answers (docs/usage.md, "The pipeline").
 *
 * The alarm, the calls and the queue are the object's real handlers, which
 * the types do not check, so they are reached here. In the full stack the
 * meter Worker consumes the usage queue and settles what it records, which
 * would hide the reports and the re-sending this file is about (`usage.test.ts`
 * checks the whole pipeline). So this file deploys a stack of its own: the
 * object's host and the dispatcher, as the full stack declares them, and
 * `UsageProbe.ts`, which calls the object through `EnvironmentClient` and
 * is the usage queue's only consumer, keeping every report as it came. It
 * is named as the full stack is, so the preload clears what it leaves, and
 * its destroy removes the probe's consumer before the next file deploys
 * the meter's on the same queue.
 *
 * Reports go every second here (`DURABLEHOOKS_USAGE_FLUSH_SECONDS`), and
 * are sent again after two seconds, growing to twelve, while unconfirmed.
 *
 * A webhook held by verification is counted on `requests_rejected` and not
 * on `requests`, and reported so; released when it is checked again, it is
 * counted on `requests` then. A test event's request is counted on no
 * meter, and the attempts made delivering it are counted as any. And a paused environment refuses a
 * webhook before it checks its signature: the object's log, captured as
 * `Stack.make` captures it, says when a check passed a secret over, which
 * a check that ran would.
 */
import {
  afterAll as afterAllBun,
  beforeAll as beforeAllBun,
  expect,
} from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import { captureResourceLog } from "@alchemy.run/test/Core";
import DispatcherWorker from "@durablehooks/dispatcher/DispatcherWorker";
import {
  CheckedAgainWire,
  DeliveryDetailWire,
  MeterHoursWire,
  ReceivedWire,
  RoutingDefinitionWire,
  SettledHoursWire,
  UsageReportsWire,
} from "@durablehooks/environment/Environment";
import EnvironmentHostLive, {
  EnvironmentHost,
} from "@durablehooks/environment/EnvironmentHost";
import { UsageReportMessage } from "@durablehooks/environment/UsageReportQueueResource";
import { RoutingDefinition } from "@durablehooks/routing/domain/RoutingDefinition";
import { SettledHour } from "@durablehooks/usage/domain/SettledHour";
import type { UsageReport } from "@durablehooks/usage/domain/UsageReport";
import * as Alchemy from "alchemy";
import { Duration, Effect, Schedule, Schema } from "effect";
import UsageProbe from "./UsageProbe.ts";
import * as Stack from "./Stack.ts";

// Sign-in off: the probe calls objects by their identifiers.
process.env["DURABLEHOOKS_AUTH"] = "false";
// One retry, a second after the first attempt.
Stack.setting("DURABLEHOOKS_RETRY_SECONDS", "1");
// Reports within a second of a count.
Stack.setting("DURABLEHOOKS_USAGE_FLUSH_SECONDS", "1");

const UsageStack = Alchemy.Stack(
  "Durablehooks",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    yield* EnvironmentHost;
    yield* DispatcherWorker;
    const probe = yield* UsageProbe;
    return { probeUrl: probe.url.as<string>() };
  }).pipe(Effect.provide(EnvironmentHostLive)),
);

// With the settings every local stack under test has: deliveries to
// `localhost` included, which the retries below are sent to.
const { test, beforeAll, afterAll, deploy, destroy } = Stack.harness();
const stack = beforeAll(
  Effect.gen(function* () {
    const objectLog = yield* captureResourceLog("EnvironmentHost");
    const urls = yield* deploy(UsageStack);
    return { ...urls, objectLog };
  }),
);
afterAll(destroy(UsageStack));

const timeout = { timeout: 120_000 };

/** The paths the destination server was sent, in order. */
const received: Array<string> = [];
/** Paths it has refused once already, and now answers 200. */
const refusedOnce = new Set<string>();
let destination: ReturnType<typeof Bun.serve>;

beforeAllBun(() => {
  destination = Bun.serve({
    port: 0,
    fetch: (request) => {
      const path = new URL(request.url).pathname;
      received.push(path);
      if (refusedOnce.has(path)) {
        return new Response("thanks");
      }
      refusedOnce.add(path);
      return new Response("not yet", { status: 500 });
    },
  });
});

afterAllBun(() => destination.stop(true));

/** One call to the probe: its status and JSON answer. */
const call = (path: string, body?: unknown) =>
  Effect.gen(function* () {
    const { probeUrl } = yield* stack;
    return yield* Effect.promise(async () => {
      const response = await fetch(`${probeUrl}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const text = await response.text();
      return {
        status: response.status,
        json: (): unknown => JSON.parse(text),
        text,
      };
    });
  });

/** A call that must succeed, its answer decoded with `schema`. */
const ok = <S extends Schema.Top>(
  schema: S,
  path: string,
  body?: unknown,
): Effect.Effect<S["Type"], never, never> =>
  Effect.gen(function* () {
    const answer = yield* call(path, body);
    if (answer.status !== 200) {
      return yield* Effect.die(`${path}: ${answer.status} ${answer.text}`);
    }
    return yield* Effect.orDie(
      Schema.decodeUnknownEffect(schema)(answer.json()),
    );
  }) as Effect.Effect<S["Type"], never, never>;

const environmentPath = (environmentId: string) =>
  `/environments/${environmentId}`;

const receive = (environmentId: string, path = "/stripe") =>
  ok(ReceivedWire, `${environmentPath(environmentId)}/receive`, {
    path,
    body: '{"type":"invoice.paid"}',
  });

const hours = (environmentId: string) =>
  ok(MeterHoursWire, `${environmentPath(environmentId)}/usage`);

const purge = (environmentId: string) =>
  ok(UsageReportsWire, `${environmentPath(environmentId)}/purge`, {});

const encodeSettled = Schema.encodeSync(SettledHoursWire);
const settle = (environmentId: string, settled: ReadonlyArray<SettledHour>) =>
  call(`${environmentPath(environmentId)}/settle`, encodeSettled(settled));

const decodeMessage = Schema.decodeUnknownSync(UsageReportMessage);

/** Every report the queue gave for one environment, oldest first. */
const reportsOf = (environmentId: string) =>
  Effect.map(call("/reports"), (answer) =>
    (answer.json() as ReadonlyArray<unknown>)
      .map((message): UsageReport => decodeMessage(message))
      .filter((report) => report.environmentId === environmentId),
  );

/**
 * Asks again every 250 milliseconds until `until` holds, for 15 seconds.
 * Failing, it says what it last read: a delivery's attempts say why it
 * was not sent, which "the retry did not go out" alone did not.
 */
const eventually = <A>(
  read: Effect.Effect<A>,
  until: (value: A) => boolean,
  what: string,
) =>
  read.pipe(
    Effect.flatMap((value) =>
      until(value)
        ? Effect.succeed(value)
        : Effect.fail(`${what}; last read: ${JSON.stringify(value)}`),
    ),
    Effect.retry({ schedule: Schedule.spaced("250 millis"), times: 60 }),
    Effect.orDie,
  );

test(
  "webhooks are counted and reported within the interval, sent again until settled, and not after",
  Effect.gen(function* () {
    const environmentId = yield* Stack.newEnvironment;
    yield* receive(environmentId);
    yield* receive(environmentId);
    const counted = yield* hours(environmentId);

    // Within the interval, with a little room for the runtime.
    const sent = yield* eventually(
      hours(environmentId),
      ([hour]) => hour?.sentVersion === 2,
      "the hour was not reported",
    );
    // The alarm may have fired between the two webhooks, so a report of
    // version 1 may come first: the one to read is the first with both.
    const holdsBoth = (report: UsageReport) =>
      report.hours.some((totals) => totals.version === 2);
    const reports = yield* eventually(
      reportsOf(environmentId),
      (found) => found.some(holdsBoth),
      "no report of both webhooks reached the queue",
    );
    const withBoth = reports.filter(holdsBoth).length;
    // Unconfirmed, it is sent again after two seconds.
    yield* eventually(
      reportsOf(environmentId),
      (found) => found.filter(holdsBoth).length > withBoth,
      "the report was not sent again",
    );
    const hour = sent[0];
    const settled = yield* settle(environmentId, [
      new SettledHour({ hour: hour!.hour, version: 2 }),
    ]);
    const after = yield* hours(environmentId);
    const reportedBefore = (yield* reportsOf(environmentId)).length;
    // Long enough for two more sends, had it not been settled.
    yield* Effect.sleep(Duration.seconds(5));
    const reportedAfter = (yield* reportsOf(environmentId)).length;

    expect(counted).toHaveLength(1);
    expect(counted[0]?.version).toBe(2);
    expect(counted[0]?.meters).toMatchObject({
      requests: 2,
      request_bytes: 2 * '{"type":"invoice.paid"}'.length,
      deliveries: 0,
      attempts: 0,
    });
    const first = reports.find(holdsBoth);
    expect(first?.final).toBe(false);
    expect(first?.hours.map((totals) => totals.version)).toEqual([2]);
    expect(first?.hours[0]?.meters).toEqual(counted[0]?.meters);
    expect(first?.storageBytes).toBeGreaterThan(0);
    expect(settled.status).toBe(200);
    expect(after[0]?.settledVersion).toBe(2);
    expect(reportedAfter).toBe(reportedBefore);
  }),
  timeout,
);

test(
  "a delivery a replay creates is reported within the interval, with nothing else to wake the object",
  Effect.gen(function* () {
    const environmentId = yield* Stack.newEnvironment;
    // Routed nowhere yet: one request, no delivery.
    const { request } = yield* receive(environmentId);
    const first = yield* eventually(
      hours(environmentId),
      ([hour]) => hour?.sentVersion === 1,
      "the webhook was not reported",
    );
    yield* settle(environmentId, [
      new SettledHour({ hour: first[0]!.hour, version: 1 }),
    ]);
    // Past the wake-up left from before it was settled, which would send
    // again after two seconds and report whatever was counted by then.
    yield* Effect.sleep(Duration.seconds(4));
    // Paused, the replay's delivery is stored and told to nobody: no
    // attempt follows it, so only the replay itself can ask for the report.
    yield* call(`${environmentPath(environmentId)}/pause`, {});
    yield* applyRouting(environmentId, {
      destinations: { app: { url: "http://localhost:3000/webhooks" } },
      connections: [{ source: "stripe", destination: "app" }],
    });
    const replayed = yield* call(
      `${environmentPath(environmentId)}/replay/${request.id}`,
      {},
    );

    const reported = yield* eventually(
      hours(environmentId),
      ([hour]) => hour?.sentVersion === 2,
      "the delivery the replay created was not reported",
    );

    expect(replayed.status).toBe(200);
    expect(reported[0]?.meters["deliveries"]).toBe(1);
  }),
  timeout,
);

test(
  "a paused environment still reports what it counted",
  Effect.gen(function* () {
    const environmentId = yield* Stack.newEnvironment;
    yield* receive(environmentId);
    const paused = yield* call(`${environmentPath(environmentId)}/pause`, {});

    const reported = yield* eventually(
      hours(environmentId),
      ([hour]) => hour?.sentVersion === 1,
      "a paused environment did not report",
    );
    const reports = yield* eventually(
      reportsOf(environmentId),
      (found) => found.length > 0,
      "no report reached the queue",
    );
    yield* call(`${environmentPath(environmentId)}/resume`, {});

    expect(paused.status).toBe(200);
    expect(reported[0]?.meters["requests"]).toBe(1);
    expect(reports[0]?.hours[0]?.meters["requests"]).toBe(1);
  }),
  timeout,
);

test(
  "the sweep's wake-up still works beside usage's: a retry goes out, and both attempts are counted and reported",
  Effect.gen(function* () {
    const environmentId = yield* Stack.newEnvironment;
    const path = `/${environmentId}`;
    yield* call(
      `${environmentPath(environmentId)}/routing`,
      Schema.encodeSync(RoutingDefinitionWire)(
        Schema.decodeUnknownSync(RoutingDefinition)({
          destinations: {
            app: { url: `http://localhost:${destination.port}${path}` },
          },
          connections: [{ source: "stripe", destination: "app" }],
        }),
      ),
    );
    const { deliveries } = yield* receive(environmentId);
    const deliveryId = deliveries[0] ?? "";

    const delivered = yield* eventually(
      ok(
        DeliveryDetailWire,
        `${environmentPath(environmentId)}/deliveries/${deliveryId}`,
      ),
      (detail) => detail.delivery.status === "delivered",
      "the retry did not go out",
    );
    const reported = yield* eventually(
      hours(environmentId),
      ([hour]) =>
        hour !== undefined &&
        hour.meters["delivered"] === 1 &&
        hour.sentVersion === hour.version,
      "the attempts were not reported",
    );

    expect(delivered.attempts).toHaveLength(2);
    expect(received.filter((sentTo) => sentTo === path)).toHaveLength(2);
    expect(reported[0]?.meters).toMatchObject({
      requests: 1,
      deliveries: 1,
      attempts: 2,
      delivered: 1,
      failed: 0,
    });
  }),
  timeout,
);

/** The final reports the queue gave for one environment, oldest first. */
const finalReportsOf = (environmentId: string) =>
  Effect.map(reportsOf(environmentId), (reports) =>
    reports.filter((report) => report.final),
  );

test(
  "a purge puts its last usage on the queue and answers the same, and purging again answers it and sends nothing",
  Effect.gen(function* () {
    const environmentId = yield* Stack.newEnvironment;
    yield* receive(environmentId);
    yield* receive(environmentId);
    const counted = yield* hours(environmentId);

    const purged = yield* purge(environmentId);
    // Handed to the queue before storage was emptied.
    const queued = yield* eventually(
      finalReportsOf(environmentId),
      (found) => found.length >= purged.length,
      "the final reports did not reach the queue",
    );
    const again = yield* purge(environmentId);
    const usage = yield* call(`${environmentPath(environmentId)}/usage`);
    const settled = yield* settle(environmentId, []);
    // Long enough for a second purge's reports to arrive, had it sent any:
    // it answers from the marker, and the reports already went.
    yield* Effect.sleep(Duration.seconds(3));
    const queuedAfter = yield* finalReportsOf(environmentId);

    expect(purged).toHaveLength(1);
    expect(purged[0]?.environmentId).toBe(environmentId);
    expect(purged[0]?.final).toBe(true);
    expect(purged[0]?.storageBytes).toBeNull();
    expect(purged[0]?.hours.map((totals) => totals.meters)).toEqual(
      counted.map((hour) => hour.meters),
    );
    expect(queued).toEqual([...purged]);
    expect(again).toEqual(purged);
    expect(queuedAfter).toEqual(queued);
    expect(usage.status).toBe(410);
    expect(settled.status).toBe(410);
  }),
  timeout,
);

test(
  "an environment that stored nothing has no last usage",
  Effect.gen(function* () {
    const environmentId = yield* Stack.newEnvironment;
    expect(yield* purge(environmentId)).toEqual([]);
    expect(yield* purge(environmentId)).toEqual([]);
    // And sends none.
    yield* Effect.sleep(Duration.seconds(2));
    expect(yield* reportsOf(environmentId)).toEqual([]);
  }),
  timeout,
);

/** Applies routing to an environment through the probe. */
const applyRouting = (environmentId: string, routing: unknown) =>
  ok(
    Schema.Unknown,
    `${environmentPath(environmentId)}/routing`,
    Schema.encodeSync(RoutingDefinitionWire)(
      Schema.decodeUnknownSync(RoutingDefinition)(routing),
    ),
  );

test(
  "a webhook held by verification is counted as rejected, not as a request, and reported so",
  Effect.gen(function* () {
    const environmentId = yield* Stack.newEnvironment;
    // `stripe` verifies, and has no secret: every webhook from it is held.
    yield* applyRouting(environmentId, {
      sources: { stripe: { verify: "stripe" } },
      destinations: { app: { url: "http://localhost:3000/webhooks" } },
      connections: [{ source: "stripe", destination: "app" }],
    });
    const held = yield* receive(environmentId);
    const delivered = yield* receive(environmentId, "/linear");
    const counted = yield* hours(environmentId);
    const reports = yield* eventually(
      reportsOf(environmentId),
      (found) =>
        found.some((report) =>
          report.hours.some((totals) => totals.version === 2),
        ),
      "no report of both webhooks reached the queue",
    );

    expect(held.deliveries).toEqual([]);
    expect(held.held).toBe(true);
    expect(delivered.held).toBe(false);
    expect(counted[0]?.meters).toMatchObject({
      requests: 1,
      request_bytes: '{"type":"invoice.paid"}'.length,
      requests_rejected: 1,
    });
    const both = reports.find((report) =>
      report.hours.some((totals) => totals.version === 2),
    );
    expect(both?.hours[0]?.meters).toEqual(counted[0]?.meters);
  }),
  timeout,
);

test(
  "a held webhook released when it is checked again is counted as a request then; its rejection stays",
  Effect.gen(function* () {
    const environmentId = yield* Stack.newEnvironment;
    const path = environmentPath(environmentId);
    yield* applyRouting(environmentId, {
      sources: { stripe: { verify: "stripe" } },
      destinations: {},
      connections: [],
    });
    const held = yield* receive(environmentId);
    // The source no longer verifies: checking it again releases it.
    yield* applyRouting(environmentId, {
      destinations: {},
      connections: [],
    });
    const checked = yield* ok(
      CheckedAgainWire,
      `${path}/verify/${held.request.id}`,
      {},
    );
    const again = yield* ok(
      CheckedAgainWire,
      `${path}/verify/${held.request.id}`,
      {},
    );
    const counted = yield* hours(environmentId);

    expect(held.held).toBe(true);
    expect(checked.outcome).toBe("released");
    expect(checked.verification).toBeNull();
    expect(again.outcome).toBe("notHeld");
    expect(counted[0]?.meters).toMatchObject({
      requests: 1,
      request_bytes: '{"type":"invoice.paid"}'.length,
      requests_rejected: 1,
    });
  }),
  timeout,
);

test(
  "a test event's request is counted on no meter; delivering it is counted as any attempt",
  Effect.gen(function* () {
    const environmentId = yield* Stack.newEnvironment;
    const path = environmentPath(environmentId);
    yield* applyRouting(environmentId, {
      destinations: {
        app: { url: `http://localhost:${destination.port}/test-event` },
      },
      connections: [{ source: "stripe", destination: "app" }],
    });
    const sent = yield* ok(ReceivedWire, `${path}/test`, {
      source: "stripe",
      body: '{"type":"invoice.paid"}',
    });
    // Refused once, then delivered on its retry a second later.
    yield* eventually(
      hours(environmentId),
      ([hour]) => (hour?.meters["delivered"] ?? 0) === 1,
      "the test event was not delivered",
    );
    const counted = yield* hours(environmentId);

    expect(sent.request.test).toBe(true);
    expect(sent.deliveries).toHaveLength(1);
    expect(counted[0]?.meters).toMatchObject({
      requests: 0,
      request_bytes: 0,
      requests_rejected: 0,
      attempts: 2,
      delivered: 1,
    });
  }),
  timeout,
);

/** How the object says a check passed over a secret its scheme cannot use. */
const passedOver = "secrets the source's scheme cannot use were passed over";

test(
  "a paused environment refuses a webhook from a verifying source before it checks it",
  Effect.gen(function* () {
    const { objectLog } = yield* stack;
    const environmentId = yield* Stack.newEnvironment;
    const path = environmentPath(environmentId);
    // The line says no environment: no other test of this file sets a
    // secret its source's scheme cannot use.
    const mentions = Effect.map(
      objectLog,
      (log) =>
        log.split("\n").filter((line) => line.includes(passedOver)).length,
    );
    // A secret Standard Webhooks cannot make a key of, set while `signed`
    // did not verify; then routing has it verify so. A check of a webhook
    // from it passes the secret over, and says so.
    yield* ok(Schema.Unknown, `${path}/secret`, {
      source: "signed",
      secret: "not base64 at all!",
    });
    yield* applyRouting(environmentId, {
      sources: { signed: { verify: "standard-webhooks" } },
      destinations: {},
      connections: [],
    });
    const before = yield* mentions;
    yield* ok(Schema.Unknown, `${path}/pause`, {});

    const refused = yield* call(`${path}/receive`, {
      path: "/signed",
      body: "{}",
    });
    // Long enough for the object's log of the call to reach the capture.
    yield* Effect.sleep(Duration.seconds(1));
    const whilePaused = yield* mentions;
    yield* ok(Schema.Unknown, `${path}/resume`, {});
    const checked = yield* receive(environmentId, "/signed");
    const afterResume = yield* eventually(
      mentions,
      (count) => count > before,
      "a webhook from the source was not checked once resumed",
    );

    expect(refused.status).toBe(500);
    expect(refused.text).toContain("EnvironmentPaused");
    // Nothing was checked, so nothing was decrypted, while paused.
    expect(whilePaused).toBe(before);
    expect(checked.held).toBe(true);
    expect(afterResume).toBeGreaterThan(before);
    // Nothing was stored while paused: the one counted is the one after.
    expect((yield* hours(environmentId))[0]?.meters).toMatchObject({
      requests: 0,
      requests_rejected: 1,
    });
  }),
  timeout,
);
