/** Summarize managed deliveries and observe the first attempt of a new test. */
import { RequestId } from "@durablehooks/delivery/domain/RequestId";
import type { EnvironmentId } from "@durablehooks/kernel/EnvironmentId";
import type { Delivery } from "@durablehooks/delivery/domain/Delivery";
import { DeliveryId } from "@durablehooks/delivery/domain/DeliveryId";
import { Effect, Schema } from "effect";
import { type ApiClient, show } from "./Dh.ts";
export const Result = Schema.Struct({
  deliveryId: DeliveryId,
  requestId: RequestId,
  destination: Schema.String,
  status: Schema.String,
  attempts: Schema.Number,
  responseStatus: Schema.NullOr(Schema.Number),
  durationMs: Schema.NullOr(Schema.Number),
  outcome: Schema.NullOr(Schema.String),
});
// The API identifies a delivery, not the operation that advanced it. A
// cancellation and another replay can both occur between two reads.
const Observation = Schema.Struct({
  ...Result.fields,
  scope: Schema.Literal("delivery"),
  claimAttribution: Schema.Literal("unavailable"),
});
const observation = {
  scope: "delivery",
  claimAttribution: "unavailable",
} as const;
export const describe = (d: Delivery) => ({
  deliveryId: d.id,
  requestId: d.requestId,
  destination: d.destination,
  status: d.status,
  attempts: d.attemptCount,
  responseStatus: d.responseStatus,
  durationMs: d.lastDurationMillis,
  outcome: d.lastOutcome,
});
// A cancellation can settle a replay before dispatch. Only report a
// response if a new attempt has happened since the replay was requested.
export const afterAttempt = (delivery: Delivery, after: number) => {
  if (delivery.attemptCount > after)
    return { ...describe(delivery), ...observation };
  if (delivery.status === "pending") return undefined;
  return {
    ...describe(delivery),
    ...observation,
    responseStatus: null,
    durationMs: null,
    outcome: null,
  };
};
export const wait = Effect.fn("DeliveryResult.wait")(function* (
  api: ApiClient,
  environmentId: EnvironmentId,
  requestId: RequestId,
  deliveryId: DeliveryId,
) {
  const read = api.deliveries.get({ params: { environmentId, deliveryId } });
  return yield* Effect.gen(function* () {
    while (true) {
      const { delivery } = yield* read;
      const result = afterAttempt(delivery, 0);
      if (result) return result;
      yield* Effect.sleep("250 millis");
    }
  }).pipe(
    Effect.timeoutOrElse({
      duration: "12 seconds",
      orElse: () =>
        Effect.succeed({
          ...observation,
          deliveryId,
          requestId,
          destination: "",
          status: "timed-out",
          attempts: 0,
          responseStatus: null,
          durationMs: null,
          outcome: null,
        }),
    }),
  );
});
export const report = Effect.fn("DeliveryResult.report")(function* (
  id: string,
  results: readonly (typeof Observation.Type)[],
) {
  yield* show(
    Schema.Struct({ id: Schema.String, results: Schema.Array(Observation) }),
    { id, results },
    (r) =>
      [
        r.id,
        ...r.results.map((d) =>
          [
            d.destination,
            d.deliveryId,
            d.status,
            d.responseStatus ?? d.outcome,
            d.durationMs === null ? null : d.durationMs + "ms",
          ]
            .filter(Boolean)
            .join("  "),
        ),
        ...(r.results.length
          ? []
          : ["No connected destinations. Check dh routing."]),
      ].join("\n"),
  );
  if (results.length === 0 || results.some((d) => d.status !== "delivered"))
    process.exitCode = 1;
});
