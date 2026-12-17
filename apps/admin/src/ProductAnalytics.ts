/** Export one immutable UTC hour per tick. PostHog sees only the fixed metric,
 * its count, the hour and fresh event IDs, never an account or a request. */
import * as Cloudflare from "@alchemy.run/cloudflare";
import type { ControlDatabase } from "@durablehooks/d1/ControlDatabase";
import * as Exports from "@durablehooks/d1/ProductExports";
import type { UsageDatabase } from "@durablehooks/d1/UsageDatabase";
import * as QueueBatchWait from "@durablehooks/notices-queue/QueueBatchWait";
import * as Counts from "@durablehooks/notices-queue/ProductCounts";
import {
  Cause,
  Config,
  DateTime,
  Duration,
  Effect,
  Option,
  Schema,
  Stream,
} from "effect";

export const payload = (
  key: string,
  at: number,
  events: readonly Exports.Event[],
) => ({
  api_key: key,
  batch: events.map(({ metric, count, uuid }) => ({
    event: metric,
    uuid,
    timestamp: DateTime.formatIso(DateTime.makeUnsafe(at)),
    properties: {
      distinct_id: "aggregate-" + uuid,
      $process_person_profile: false,
      $geoip_disable: true,
      source: "server",
      count,
    },
  })),
});

export const send = Effect.fn("ProductAnalytics.send")(function* (
  host: string,
  body: ReturnType<typeof payload>,
  request: (
    url: string,
    init: RequestInit,
  ) => Promise<Response> = globalThis.fetch,
) {
  if (body.batch.length === 0) return;
  const response = yield* Effect.tryPromise({
    try: async (signal) => {
      const response = await request(host + "/batch/", {
        method: "POST",
        headers: { "content-type": "application/json" },
        redirect: "manual",
        signal,
        body: JSON.stringify(body),
      });
      await response.body?.cancel();
      return response;
    },
    catch: () => "PostHog unavailable" as const,
  }).pipe(Effect.timeout("10 seconds"));
  if (!response.ok)
    return yield* Effect.fail(
      `PostHog returned HTTP ${response.status}` as const,
    );
});

export const install = Effect.fn("ProductAnalytics.install")(function* <E>(
  control: ControlDatabase["Service"],
  usage: UsageDatabase["Service"],
  audience: Effect.Effect<
    { operators: readonly string[]; excluded: readonly string[] },
    E
  >,
) {
  const key = yield* Counts.project;
  if (!key) return;
  const region = yield* Config.String("DURABLEHOOKS_POSTHOG_HOST").pipe(
    Config.withDefault(""),
  );
  const host = region.trim().replace(/\/+$/, "") || "https://eu.i.posthog.com";
  if (
    host !== "https://eu.i.posthog.com" &&
    host !== "https://us.i.posthog.com"
  )
    return yield* Effect.die(
      new Error("Invalid PostHog aggregate configuration"),
    );

  yield* Cloudflare.Queues.consumeQueueMessages(
    yield* Counts.queue,
    {
      batchSize: 100,
      maxRetries: 3,
      maxWaitTime: yield* QueueBatchWait.batchWait(Duration.seconds(5)),
    },
    (messages) =>
      Effect.gen(function* () {
        const batch = yield* Stream.runCollect(messages);
        const receipts = yield* Effect.forEach(batch, (message) =>
          Effect.gen(function* () {
            const label = yield* Schema.decodeUnknownEffect(Counts.Label)(
              message.body,
            );
            return {
              label,
              id: message.id,
              hour:
                Math.floor(message.timestamp.getTime() / Exports.hour) *
                Exports.hour,
            };
          }),
        );
        yield* Exports.record(usage, receipts);
      }),
  );
  yield* Cloudflare.Workers.cron("*/5 * * * *", () =>
    Effect.gen(function* () {
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const batch = yield* Exports.next(usage, now, (from) =>
        Effect.flatMap(audience, ({ operators, excluded }) =>
          Exports.totals(control, usage, from, operators, excluded),
        ),
      ).pipe(Effect.mapError(() => "batch preparation failed" as const));
      if (!batch) return;
      yield* send(host, payload(key, batch.hour, batch.events)).pipe(
        Effect.mapError((error) =>
          Cause.isTimeoutError(error) ? ("PostHog timed out" as const) : error,
        ),
      );
      yield* Exports.sent(usage, batch.hour).pipe(
        Effect.mapError(() => "checkpoint failed" as const),
      );
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logError(
          "Hourly product analytics pending",
          Option.getOrElse(
            Cause.findErrorOption(cause),
            () => "unexpected failure",
          ),
        ),
      ),
    ),
  );
});
