/**
 * Usage's reports travel the real usage queue, on the local runtime: the
 * object's alarm puts them there within the interval, sends them again
 * while unconfirmed, and the ledger's confirmation (`settleUsage`) reaches
 * the object (docs/usage.md, "The pipeline").
 *
 * In the full stack the meter Worker consumes the usage queue and settles
 * what it records, which would hide the reports and the re-sending this
 * file is about (`usage.test.ts` checks the whole pipeline). So this file
 * deploys a stack of its own: the object's host and the dispatcher, as the
 * full stack declares them, and `UsageProbe.ts`, which calls the object
 * through `EnvironmentClient` and is the usage queue's only consumer,
 * keeping every report as it came. It is named as the full stack is, so
 * the preload clears what it leaves, and its destroy removes the probe's
 * consumer before the next file deploys the meter's on the same queue.
 *
 * Reports go every 50 ms here (`DURABLEHOOKS_USAGE_FLUSH_SECONDS`), and
 * are sent again after twice that, growing to twelve times, while
 * unconfirmed.
 *
 * What the object counts and reports, and when (a replay's delivery, a
 * paused environment, the sweep's wake-up beside usage's, a purge's last
 * usage, held and released webhooks, test events, a paused environment
 * refusing before it checks), is `apps/environment/test/Usage.test.ts`'s,
 * on the object itself with the clock moved.
 */
import { expect } from "bun:test";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Test from "@alchemy.run/test/Bun";
import DispatcherWorker from "@durablehooks/dispatcher/DispatcherWorker";
import {
  MeterHoursWire,
  ReceivedWire,
  SettledHoursWire,
} from "@durablehooks/environment/EnvironmentRpc";
import DirectoryLive from "@durablehooks/directory/DirectoryLive";
import EnvironmentHostLive, {
  EnvironmentHost,
} from "@durablehooks/environment/EnvironmentHost";
import { UsageReportMessage } from "@durablehooks/environment/UsageReportQueueResource";
import { SettledHour } from "@durablehooks/usage/domain/SettledHour";
import type { UsageReport } from "@durablehooks/usage/domain/UsageReport";
import * as Alchemy from "alchemy";
import { Effect, Schema } from "effect";
import UsageProbe from "./UsageProbe.ts";
import * as Stack from "./Stack.ts";

// A stack of this file's own making, in a lane of its own (`Lanes.ts`),
// deployed with its settings: sign-in off, since the probe calls objects
// by their identifiers, and every wait near zero.

const UsageStack = Alchemy.Stack(
  "Durablehooks",
  { providers: Cloudflare.providers(), state: Alchemy.localState() },
  Effect.gen(function* () {
    yield* EnvironmentHost;
    yield* DispatcherWorker;
    const probe = yield* UsageProbe;
    return { probeUrl: probe.url.as<string>() };
  }).pipe(Effect.provide(EnvironmentHostLive), Effect.provide(DirectoryLive)),
);

const { test, beforeAll, afterAll, deploy, destroy } = Test.make({
  providers: Cloudflare.providers(),
  dev: true,
});
const stack = beforeAll(deploy(UsageStack));
afterAll(destroy(UsageStack));

const timeout = { timeout: 120_000 };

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

const { eventually } = Stack;

test(
  "webhooks are counted and reported within the interval, and sent again until the ledger settles them",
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
    // Unconfirmed, it is sent again after two intervals.
    yield* eventually(
      reportsOf(environmentId),
      (found) => found.filter(holdsBoth).length > withBoth,
      "the report was not sent again",
    );
    const hour = sent[0];
    const settled = yield* settle(environmentId, [
      new SettledHour({ hour: hour!.hour, version: 2 }),
    ]);
    // What the alarm reads to decide whether to send again: that it then
    // sends nothing more is the unit tests' (`adapters/sqlite/test/
    // Metering.test.ts`, "asks for nothing more once the ledger settles
    // what was sent", and `apps/environment/test/Usage.test.ts`), on a
    // clock they move.
    const after = yield* hours(environmentId);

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
    expect(after[0]?.sentVersion).toBe(2);
  }),
  timeout,
);
